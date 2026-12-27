# run-kept-queries-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-r3-memory: the kept-query keys
# (slot 808: the last query and recent queries of every search box, per slot, per user, on the server), as THREE users, against a real
# workbench and database.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-kept-queries-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>] [-Red]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16); -Evidence must be absent or
# empty. -Red runs THIS tree's integration test against a database built from the chain WITHOUT slot 808 (the workbench code is unchanged
# by this item: the routes are slot 400's generic ones): every case that needs the keys must FAIL there. -Quick runs 5a only. -Prebuilt
# uses images already built under this run's :wt-<id> tags.
#
# LAB DOCKER SHIM (as run-notify-prefs-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network
# other than this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x address,
# any ai-stack_* / open-brain_* name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix]. Everything is
# labelled ai-stack.harness.owner=<Id> and removed at the end.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (the 808 slot included) and, for 5b and -Red, the same chain WITHOUT 808
#   2. one internal network on the pinned /25; 3. builds openbrain-workbench:wt-<id> (its build test gate) and its test stage
#   4. the lab: database (chain + fixtures.sql; the workbench as ob_workbench, the production login), stub embedder, stub research
#      service, PostgREST + the OB1 rest Caddy, ONE workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub
#   5a. the kept-query integration test (src/settings/kept_queries_integration_test.ts: K1-K8) with a planted marker, then the marker is
#       searched for in the workbench log, the database log, and a data dump of the whole database (it may be in user_settings only)
#   5b. the migration round trip: the registry rows and the schema compared with a second database built WITHOUT 808: forward x2, revert x2
#       (equal to the chain without 808: schema dump AND the settings_keys rows AND no kept-query row left in user_settings or the
#       tombstones), forward again (equal to the original); check-kept-queries.sql reports every check true
#   6. teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red: the key cases FAILED).
param(
  [string]$Id = 'wt-rwr-r3-memory',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [switch]$Red,
  [switch]$Quick,
  [string[]]$WbMount = @(),   # a mutant: 'src/<path>=<host file>' mounted read-only over the lab workbench's copy (no image build; as run-workspace-tests.ps1)
  [string]$InitOverride = '', # a mutant of slot 808 itself: this file is staged as 808-init-kept-queries.sql instead of the tree's
  [switch]$SkipGate,   # build the workbench image with WORKBENCH_TEST_GATE=skipped: its unit gate tests server code this item does not change (the landing run runs the full gate)
  [switch]$Prebuilt,
  [switch]$KeepImages
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
if ($Evidence -and (Test-Path $Evidence) -and @(Get-ChildItem -Force $Evidence).Count) { Write-Host "REFUSED: -Evidence $Evidence is not empty"; exit 2 }

$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$viewerDir = Join-Path $dockerDir 'wiki-viewer'
$short = ($Id -replace '^wt-', '')
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwkq-$rand"
$net = "$P-net"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$wsKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
$evStage = Join-Path $env:TEMP "$P-evstage"; New-Item -ItemType Directory -Force $evStage | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$vault = Join-Path $env:TEMP "$P-vault"; New-Item -ItemType Directory -Force $vault | Out-Null
foreach ($fx in @(@('content/tool/tool-fixture', 'Tool Fixture', 'An entity page about contract retrieval fixtures.'),
    @('content/source/11111111-1111-4111-8111-111111111111', 'Active fixture source', 'Leaf.'),
    @('content/source/22222222-2222-4222-8222-222222222222', 'Suppressed fixture source', 'Leaf.'))) {
  $fxPath = Join-Path $vault ($fx[0] + '.md')
  New-Item -ItemType Directory -Force (Split-Path -Parent $fxPath) | Out-Null
  [System.IO.File]::WriteAllText($fxPath, "---`ntitle: $($fx[1])`n---`n$($fx[2])`n", (New-Object System.Text.UTF8Encoding $false))
}
. (Join-Path $PSScriptRoot 'evidence-gate.ps1')

$script:fail = 0
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @($evStage, $stage, $vault) }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) {
  $t = $text -replace [regex]::Escape($key), '<key>' -replace [regex]::Escape($wsKey), '<ws-key>'
  [System.IO.File]::WriteAllText((Join-Path $evStage $name), $t, (New-Object System.Text.UTF8Encoding $false))
}

# -- the lab docker shim (as run-workspace-tests.ps1) ---------------------------------------
function Test-LabDockerArgs([string[]]$a) {
  $all = ($a -join ' ')
  if ($a.Count -and $a[0] -eq 'compose') { return 'docker compose is never used by the lab' }
  if ($all -match '192\.168\.') { return 'a 192.168.x address' }
  if ($all -match '(^|[\s=:/])(ai-stack_|open-brain_)') { return 'an ai-stack_* / open-brain_* name' }
  for ($i = 0; $i -lt $a.Count; $i++) {
    $x = $a[$i]
    if ($x -match '^(-p|-P|--publish|--publish-all)$' -or $x -match '^--publish(-all)?=' -or $x -match '^-p\d') { return "a published port ($x)" }
    if ($x -match '^--net(work)?$') { $v = $a[$i + 1]; if ($v -ne $net -and $v -ne 'none') { return "network '$v' is not this run's" } }
    if ($x -match '^--net(work)?=(.+)$') { if ($Matches[2] -ne $net -and $Matches[2] -ne 'none') { return "network '$($Matches[2])' is not this run's" } }
    if ($x -match '^(-d|--driver)$' -and $a[0] -eq 'network' -and $a[$i + 1] -match 'macvlan|ipvlan') { return 'a macvlan / ipvlan driver' }
    if ($x -match '(^|[/=])[^ ]*:local$' -and $a[0] -notin @('images', 'image')) { return "a :local image ($x)" }
  }
  if ($all -match 'macvlan|ipvlan') { return 'a macvlan / ipvlan driver' }
  if ($a.Count -ge 2 -and $a[0] -eq 'network' -and $a[1] -eq 'create') {
    if ($a -notcontains '--internal') { return 'a network that is not --internal' }
    if (($a -join ' ') -notmatch [regex]::Escape("--subnet $($subnets.run)")) { return 'a network not on the pinned subnet' }
  }
  if ($a.Count -and $a[0] -eq 'build') {
    for ($i = 0; $i -lt $a.Count; $i++) {
      if ($a[$i] -eq '-t' -and $a[$i + 1] -notmatch ":wt-$([regex]::Escape($short))(-[a-z0-9]+)?$") { return "a build tag that is not :wt-$short ($($a[$i + 1]))" }
    }
  }
  return ''
}
# rw-lab-engine-retry: the process call and the engine retry are shared (lab-docker.ps1)
. (Join-Path $PSScriptRoot 'lab-docker.ps1')
function Lab-Docker([int]$TimeoutSec, [string[]]$a) {
  $why = Test-LabDockerArgs $a
  if ($why) { Write-Host "  SHIM REFUSED: $why :: docker $($a -join ' ')"; $script:rc = 2; $script:fail++; return "REFUSED: $why" }
  return (Invoke-LabDockerProc $TimeoutSec $a)
}
# rw-lab-build-timeout: image builds run under the shared bound (Get-LabBuildTimeoutSec), not a literal one
. (Join-Path $PSScriptRoot 'lab-throughput.ps1')
$mount = Get-LabWbMountArgs $WbMount $wb
if ($mount.refused) { Write-Host "REFUSED: $($mount.refused)"; exit 2 }
foreach ($l in $mount.lines) { Write-Host "  $l" }
function Dk { Lab-Docker 300 ([string[]]@($args | ForEach-Object { $_ })) }
function DkLong { Lab-Docker (Get-LabBuildTimeoutSec) ([string[]]@($args | ForEach-Object { $_ })) }

$shimCases = @(
  @('run', '-p', '8080:8080', 'x'), @('run', '--network', 'ai-stack_llm-net', 'x'), @('network', 'create', '--driver', 'macvlan', 'n'),
  @('network', 'create', 'n'), @('run', 'openbrain-workbench:local'), @('run', '-e', 'X=192.168.1.20', 'x'), @('compose', 'up'),
  @('build', '-t', 'openbrain-workbench:local', '.'), @('run', '--publish=1:1', 'x'))
$shimRefused = @($shimCases | Where-Object { Test-LabDockerArgs $_ }).Count
Check ($shimRefused -eq $shimCases.Count) "the lab docker shim refuses every forbidden shape ($shimRefused / $($shimCases.Count))"

function LocalSnapshot { (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim() -split "`n" | Sort-Object }
$localBefore = LocalSnapshot

function Run-Detached([string]$name, [string[]]$extra) {
  $o = Dk run -d --name $name --label $label --network $net @extra
  if ($script:rc -ne 0) { Fail "$name did not start: $o"; return $false }
  $script:made.containers += $name
  return $true
}
function Wait-Http([string]$url, [int]$tries = 60) {
  for ($i = 0; $i -lt $tries; $i++) {
    $null = Dk run --rm --label $label --network $net --entrypoint deno $wbTestTag eval "try { const r = await fetch('$url'); Deno.exit(r.status < 500 ? 0 : 1) } catch { Deno.exit(1) }"
    if ($script:rc -eq 0) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

try {
  Write-Host "== rwr-r3-memory lab run  owner=$Id  net=$net  red=$([bool]$Red)  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  if ($InitOverride) { Copy-Item -Force $InitOverride (Join-Path $stage '808-init-kept-queries.sql'); Write-Host "  MUTANT SQL: slot 808 staged from $InitOverride" }
  Check (@($chain | Where-Object { $_[1] -eq '808-init-kept-queries.sql' }).Count -eq 1) "the chain mounts 808-init-kept-queries.sql ($($chain.Count) migrations)"
  $stage0 = Join-Path $env:TEMP "$P-initdb0"; New-Item -ItemType Directory -Force $stage0 | Out-Null; $script:made.dirs += $stage0
  foreach ($m in $chain) { if ($m[1] -ne '808-init-kept-queries.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage0 $m[1]) } }

  Write-Host '[2] the internal network'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true

  Write-Host '[3] images'
  if ($Prebuilt) {
    foreach ($t in @($wbTag, $wbTestTag)) {
      $null = Dk image inspect $t
      Check ($script:rc -eq 0) "prebuilt image $t is present"
      if ($script:rc -ne 0) { throw "prebuilt $t" }
      $script:made.images += $t
    }
  } else {
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" --build-arg "WORKBENCH_TEST_GATE=$(if ($SkipGate) { 'skipped' } else { 'full' })" -t $wbTag $wb
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
  }
  if (-not $Prebuilt) {
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" --build-arg "WORKBENCH_TEST_GATE=$(if ($SkipGate) { 'skipped' } else { 'full' })" --target test -t $wbTestTag $wb; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 20 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (this tree's test stage) built"
    $script:made.images += $wbTestTag
  }

  Write-Host '[4] the lab'
  $db = "$P-db"
  $dbStage = if ($Red) { $stage0 } else { $stage }   # -Red: the chain WITHOUT 808, so the keys do not exist
  if (-not (Run-Detached $db @('--network-alias', 'openbrain-db', '-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${dbStage}:/docker-entrypoint-initdb.d:ro", $PgImage))) { throw 'db' }
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  # The workbench logs in as ob_workbench, as in production and as run-workspace-tests.ps1 / run-contract-tests.ps1 do (the shared
  # ob-workbench-role.ps1): slot 730 grants settings_user_ceilings and its writer functions to ob_workbench only, so a workbench
  # running as ob_app_memory is refused them. It runs 480 again now that ob_app_memory exists and sets the lab password.
  . (Join-Path $ct 'ob-workbench-role.ps1')
  $wbLogin = Use-ObWorkbenchRole $appPw
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  # rw-inlet-stamp (slot 470): fixtures.sql is legacy-shaped; the LAB switches 470's guards off around this load only
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"

  $ctMount = "${ct}:/ct:ro"
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-embed.ts')
  $null = Run-Detached "$P-research" @('--network-alias', 'stub-research', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw",
      '-e', "STUB_CALLERS=workspace=workspace:$wsKey", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research.ts')
  $null = Run-Detached "$P-postgrest" @('--network-alias', 'openbrain-postgrest', '-e', "PGRST_DB_URI=postgres://postgres:$pw@openbrain-db:5432/openbrain",
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_DB_POOL=4', '-e', 'PGRST_SERVER_PORT=3000', $PgrstImage)
  $null = Run-Detached "$P-rest" @('--network-alias', 'openbrain-rest', '-v', "$(Join-Path $dockerDir 'Caddyfile'):/etc/caddy/Caddyfile:ro", $CaddyImage)
  $wbArgs = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbLogin.role)", '-e', "DB_PASSWORD=$($wbLogin.pw)", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub',
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro") + $mount.args
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up"

  Write-Host '[5a] the kept-query integration test (K1-K8)'
  $marker = 'KQMARK' + (-join ((48..57 + 97..102) | Get-Random -Count 12 | ForEach-Object { [char]$_ }))
  $o = Lab-Docker 1200 @('run', '--rm', '--label', $label, '--network', $net,
    '-e', "DOCS_TEST_BASE=http://$P-wb:8000", '-e', "DOCS_TEST_KEY=$key", '-e', "KQ_MARKER=$marker",
    '-v', "$(Join-Path $wb 'src\settings\kept_queries_integration_test.ts'):/app/src/settings/kept_queries_integration_test.ts:ro",   # this tree's test file, whatever the image was built from
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/settings/kept_queries_integration_test.ts')
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save 'kept-queries-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^K\d+:|error:|Assertion|=> ' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Red) { Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 6) "RED: the key cases fail on the chain without 808 ($($sum.Value))" }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 8) "the kept-query integration test ($($sum.Value))" }

  if (-not $Red) {
    # the stored query text never reaches a log or a shared table: the planted marker may be in user_settings and nowhere else
    Check ((Dk logs "$P-wb" | Out-String) -notmatch [regex]::Escape($marker)) 'the planted query text is not in the workbench log'
    Check ((Dk logs $db | Out-String) -notmatch [regex]::Escape($marker)) 'the planted query text is not in the database log'
    $dump = (Dk exec $db pg_dump -U postgres -d openbrain --data-only --no-owner) -split "`n"
    $hits = @($dump | Where-Object { $_ -match [regex]::Escape($marker) })
    $outside = @($hits | Where-Object { $_ -notmatch 'ui\.kept_query\.' })
    Check ($hits.Count -ge 6) "the planted query text is in the data dump as the kept rows ($($hits.Count) lines)"
    Check ($outside.Count -eq 0) "every dump line holding the planted text is a ui.kept_query.* row of user_settings (no log table, shared table or ops corpus: $($outside.Count) elsewhere)"
    Save 'marker-scan.log' "marker lines: $($hits.Count); elsewhere: $($outside.Count)"
  }

  if (-not $Red -and -not $Quick) {
    Write-Host '[5b] the migration round trip (revert = the pre-808 catalog; forward x2; revert x2; forward; schema AND rows compare)'
    $dump = 'pg_dump -U postgres -d openbrain --schema-only --no-owner --no-privileges -n public'
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    $rowsSql = "select coalesce(md5(string_agg(k::text, ',' order by key)), '-') || ' ' || count(*)::text from public.settings_keys k"
    $rowsOf = { param($c) (Dk exec $c psql -U postgres -d openbrain -tAc $rowsSql).Trim() }
    $nkeys = { (Dk exec $db psql -U postgres -d openbrain -tAc "select count(*) from public.settings_keys where key like 'ui.kept_query.%'").Trim() }
    $leftRows = { (Dk exec $db psql -U postgres -d openbrain -tAc "select (select count(*) from public.user_settings where key like 'ui.kept_query.%') + (select count(*) from public.user_setting_tombstones where key like 'ui.kept_query.%') + (select count(*) from public.settings_keys where key like 'ui.kept_query.%')").Trim() }
    $db0 = "$P-db0"
    if (-not (Run-Detached $db0 @('-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${stage0}:/docker-entrypoint-initdb.d:ro", $PgImage))) { throw 'db0' }
    for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db0) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
    for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db0 pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
    $norm = "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE TRIGGER USER; ALTER TABLE public.sources ENABLE TRIGGER USER; END IF; END `$`$"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -c $norm
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -c $norm
    $dPre = & $dumpF (Get-Dump $db0 $dump)
    $rPre = & $rowsOf $db0
    Check ($dPre.Length -gt 1000) 'the chain built without 808: its schema dumped'
    $null = Dk cp (Join-Path $dockerDir 'init-kept-queries.sql') "${db}:/tmp/init-kept-queries.sql"
    $null = Dk cp (Join-Path $dockerDir 'revert-kept-queries.sql') "${db}:/tmp/revert-kept-queries.sql"
    $null = Dk cp (Join-Path $dockerDir 'check-kept-queries.sql') "${db}:/tmp/check-kept-queries.sql"
    $dOrig = & $dumpF (Get-Dump $db $dump)
    $rOrig = & $rowsOf $db
    Check ((& $nkeys) -eq '8') 'eight kept-query keys after the chain'
    Check ($dOrig -ne $dPre) 'slot 808 changes the schema (the type CHECK, kept_query_problem(), setting_problem())'
    Check ($rOrig -ne $rPre) 'slot 808 changes the registry rows (they differ from the chain without 808)'
    $co = @((Dk exec $db psql -U postgres -d openbrain -X -tA -F '|' -v ON_ERROR_STOP=1 -f /tmp/check-kept-queries.sql) -split "`n" | Where-Object { $_ -ne '' })
    Save 'check-kept-queries.log' ($co -join "`n")
    Check ($script:rc -eq 0 -and @($co | Where-Object { $_ -match '\|t$' }).Count -eq 12 -and @($co | Where-Object { $_ -match '\|f$' }).Count -eq 0) '[5b] check-kept-queries.sql (read-only) reports twelve checks, all true'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-kept-queries.sql
    Check ($script:rc -eq 0) 'init-kept-queries.sql re-run on a migrated database: no error'
    Check ((& $rowsOf $db) -eq $rOrig -and (& $dumpF (Get-Dump $db $dump)) -eq $dOrig) 'forward twice changes nothing (rows and schema identical)'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.user_settings (owner_sub, key, value) VALUES ('kq-rv-$rand', 'ui.kept_query.runs', '{`"slots`":{`"general`":{`"q`":`"scratch`",`"recent`":[]}}}')"
    Check ($script:rc -eq 0) 'a stored kept query for a scratch owner is inserted'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "SELECT public.user_setting_clear('kq-rv-$rand', 'ui.kept_query.runs'); INSERT INTO public.user_settings (owner_sub, key, value) VALUES ('kq-rv-$rand', 'ui.kept_query.library', '{`"slots`":{}}')"
    Check ($script:rc -eq 0) 'a deleted one (a tombstone) and a second stored one exist'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-kept-queries.sql
    Check ($script:rc -eq 0) 'revert-kept-queries.sql applied'
    Check ((& $leftRows) -eq '0') 'the revert leaves no row behind: no kept-query key, no stored value, no tombstone'
    Check ((& $rowsOf $db) -eq $rPre) 'forward then revert: the settings_keys rows are byte-identical to the chain without 808'
    Check ((& $dumpF (Get-Dump $db $dump)) -eq $dPre) 'forward then revert: the schema dump is byte-identical to the chain without 808 (function bodies included)'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-kept-queries.sql
    Check ($script:rc -eq 0 -and (& $rowsOf $db) -eq $rPre -and (& $leftRows) -eq '0') 'revert twice: no error, nothing changes, still no row'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-kept-queries.sql
    Check ((& $rowsOf $db) -eq $rOrig -and (& $dumpF (Get-Dump $db $dump)) -eq $dOrig) 'forward after the revert restores the rows and the schema exactly'
    # rwr-search-scope (V9): the scope word s. Slot 808 was changed IN PLACE, so its own revert (above) is the one past 808; the revert of the scope alone
    # puts the PREVIOUS 808 back. The previous 808 is contract-test/kept-queries-pre-scope.sql (the file as it was before this item); it is applied over the
    # migrated database (every statement is CREATE OR REPLACE or an upsert, so the result is exactly the pre-scope catalog) and dumped as the baseline.
    $null = Dk cp (Join-Path $dockerDir 'revert-kept-queries-scope.sql') "${db}:/tmp/revert-kept-queries-scope.sql"
    $null = Dk cp (Join-Path $ct 'kept-queries-pre-scope.sql') "${db}:/tmp/kept-queries-pre-scope.sql"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/kept-queries-pre-scope.sql
    Check ($script:rc -eq 0) '[scope] the pre-scope slot 808 applied over the migrated database'
    $dPrev = & $dumpF (Get-Dump $db $dump)
    $rPrev = & $rowsOf $db
    Check ($dPrev -ne $dOrig -and $rPrev -ne $rOrig) '[scope] the scope change is visible in the schema (kept_query_problem) and in the registry rows (the Ctrl K validation)'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-kept-queries.sql
    Check ((& $rowsOf $db) -eq $rOrig -and (& $dumpF (Get-Dump $db $dump)) -eq $dOrig) '[scope] the new slot 808 over the pre-scope one: the rows and the schema are exactly the new catalog (forward is idempotent over either)'
    $ctl = '{"slots":{"general":{"q":"keep this","recent":["keep this","older"],"s":"library+mine"},"documents/a.md":{"q":"","recent":[],"s":"document"},"documents/b.md":{"q":"plain","recent":[]}}}'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.user_settings (owner_sub, key, value) VALUES ('kq-sc-a-$rand', 'ui.kept_query.ctrl_k', '$ctl'), ('kq-sc-b-$rand', 'ui.kept_query.ctrl_k', '{`"slots`":{`"general`":{`"q`":`"no scope`",`"recent`":[]}}}'), ('kq-sc-c-$rand', 'ui.kept_query.library', '{`"slots`":{`"general`":{`"q`":`"lib`",`"recent`":[]}}}')"
    Check ($script:rc -eq 0) '[scope] two stored Ctrl K values (one carries s on two slots, one does not) and a Library one'
    $vOf = { param($o, $k) (Dk exec $db psql -U postgres -d openbrain -tAc "select version || ' ' || value::text from public.user_settings where owner_sub = '$o' and key = '$k'").Trim() }
    $vA0 = & $vOf "kq-sc-a-$rand" 'ui.kept_query.ctrl_k'; $vB0 = & $vOf "kq-sc-b-$rand" 'ui.kept_query.ctrl_k'; $vC0 = & $vOf "kq-sc-c-$rand" 'ui.kept_query.library'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-kept-queries-scope.sql
    Check ($script:rc -eq 0) '[scope] revert-kept-queries-scope.sql applied'
    Check ((& $rowsOf $db) -eq $rPrev) '[scope] the settings_keys rows are byte-identical to the pre-scope slot 808'
    Check ((& $dumpF (Get-Dump $db $dump)) -eq $dPrev) '[scope] the schema dump is byte-identical to the pre-scope slot 808 (function bodies included)'
    $vA1 = & $vOf "kq-sc-a-$rand" 'ui.kept_query.ctrl_k'; $vB1 = & $vOf "kq-sc-b-$rand" 'ui.kept_query.ctrl_k'; $vC1 = & $vOf "kq-sc-c-$rand" 'ui.kept_query.library'
    $wantA = '{"slots": {"general": {"q": "keep this", "recent": ["keep this", "older"]}, "documents/a.md": {"q": "", "recent": []}, "documents/b.md": {"q": "plain", "recent": []}}}'
    Check ($vA1 -eq "2 $wantA") "[scope] the stored value that carried s is stripped of it (the queries, the recent ones and the slots stay), version + 1: $vA1"
    Check ($vB1 -eq $vB0 -and $vC1 -eq $vC0) '[scope] a value with no s, and another box, are not touched (same text, same version)'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-kept-queries-scope.sql
    Check ($script:rc -eq 0 -and (& $rowsOf $db) -eq $rPrev -and (& $dumpF (Get-Dump $db $dump)) -eq $dPrev -and (& $vOf "kq-sc-a-$rand" 'ui.kept_query.ctrl_k') -eq $vA1) '[scope] a second revert changes nothing (rows, schema and the stripped value, version unchanged)'
    $o = Dk exec $db psql -U postgres -d openbrain -tAc "select public.setting_problem('x', 'ui.kept_query.ctrl_k', '{`"slots`":{`"general`":{`"q`":`"`",`"recent`":[],`"s`":`"library`"}}}'::jsonb)"
    Check ($o.Trim() -ne '') '[scope] after the revert the previous validator refuses s again'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-kept-queries.sql
    Check ($script:rc -eq 0 -and (& $rowsOf $db) -eq $rOrig -and (& $dumpF (Get-Dump $db $dump)) -eq $dOrig) '[scope] forward after the scope revert restores the new catalog exactly'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "DELETE FROM public.user_settings WHERE owner_sub IN ('kq-sc-a-$rand', 'kq-sc-b-$rand', 'kq-sc-c-$rand')"
    # rwr-doc-find-tool (V17): the Find sources box, ui.kept_query.find, added to slot 808 IN PLACE. (1) a forward re-run over a database that holds people's
    # find values loses nothing (same text, same version); (2) revert-kept-queries-find.sql removes this key alone: its stored values, tombstones and registry
    # row go, every other key's registry row, the others' stored values and the schema stay byte for byte; (3) it is idempotent; (4) forward restores the catalog.
    $null = Dk cp (Join-Path $dockerDir 'revert-kept-queries-find.sql') "${db}:/tmp/revert-kept-queries-find.sql"
    $fv = '{"slots":{"documents/a.md":{"q":"vrm thermals","recent":["vrm thermals"],"u":3},"documents/old.md":{"q":"no order","recent":[]}}}'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.user_settings (owner_sub, key, value) VALUES ('kq-fd-a-$rand', 'ui.kept_query.find', '$fv'), ('kq-fd-b-$rand', 'ui.kept_query.find', '$fv'), ('kq-fd-a-$rand', 'ui.kept_query.library', '{`"slots`":{`"general`":{`"q`":`"lib`",`"recent`":[]}}}'); SELECT public.user_setting_clear('kq-fd-b-$rand', 'ui.kept_query.find')"
    Check ($script:rc -eq 0) '[find] two stored find values, one deleted again (a tombstone), and a Library value'
    $fA0 = & $vOf "kq-fd-a-$rand" 'ui.kept_query.find'; $fL0 = & $vOf "kq-fd-a-$rand" 'ui.kept_query.library'
    $tomb = { (Dk exec $db psql -U postgres -d openbrain -tAc "select count(*) from public.user_setting_tombstones where key = 'ui.kept_query.find' and owner_sub like 'kq-fd-%-$rand'").Trim() }
    $t0 = & $tomb
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-kept-queries.sql
    Check ($script:rc -eq 0 -and (& $vOf "kq-fd-a-$rand" 'ui.kept_query.find') -eq $fA0 -and (& $vOf "kq-fd-a-$rand" 'ui.kept_query.library') -eq $fL0 -and (& $tomb) -eq $t0) '[find] a forward re-run loses nothing: the stored find value, the library value and the tombstone keep their text and version'
    $rNoFind = { (Dk exec $db psql -U postgres -d openbrain -tAc "select coalesce(md5(string_agg(k::text, ',' order by key)), '-') || ' ' || count(*)::text from public.settings_keys k where key <> 'ui.kept_query.find'").Trim() }
    $rn0 = & $rNoFind
    $dNoFind0 = & $dumpF (Get-Dump $db $dump)
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-kept-queries-find.sql
    Check ($script:rc -eq 0) '[find] revert-kept-queries-find.sql applied'
    Check ((& $nkeys) -eq '7' -and (& $rNoFind) -eq $rn0) '[find] the find key is gone and the other seven registry rows are byte-identical'
    Check ((& $vOf "kq-fd-a-$rand" 'ui.kept_query.find') -eq '' -and (& $tomb) -eq '0') '[find] every stored find value and find tombstone is gone'
    Check ((& $vOf "kq-fd-a-$rand" 'ui.kept_query.library') -eq $fL0) '[find] another box of the same person is untouched (same text, same version)'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-kept-queries-find.sql
    Check ($script:rc -eq 0 -and (& $nkeys) -eq '7' -and (& $rNoFind) -eq $rn0) '[find] a second revert changes nothing'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-kept-queries.sql
    Check ($script:rc -eq 0 -and (& $rowsOf $db) -eq $rOrig -and (& $dumpF (Get-Dump $db $dump)) -eq $dOrig) '[find] forward after the find revert restores the rows and the schema exactly'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "DELETE FROM public.user_settings WHERE owner_sub LIKE 'kq-fd-%-$rand'"
    $findRev = Get-Content -Raw (Join-Path $dockerDir 'revert-kept-queries-find.sql')
    Check ($findRev -notmatch '(?i)DROP (TABLE|TRIGGER|COLUMN|FUNCTION)' -and $findRev -match "key = 'ui\.kept_query\.find'" -and $findRev -notmatch 'ui\.kept_query\.(ctrl_k|library|documents|podcasts|imports|shifting|runs)') '[find] the revert names this key alone and drops no table, trigger, column or function'
    $scopeRev = Get-Content -Raw (Join-Path $dockerDir 'revert-kept-queries-scope.sql')
    Check ($scopeRev -match 'STRIPS the scope word' -and $scopeRev -match 'Idempotent' -and $scopeRev -notmatch '(?i)DROP (TABLE|TRIGGER|COLUMN|FUNCTION)') '[scope] the revert note says how a stored s is handled (stripped, version + 1) and the file drops no table, trigger, column or function'
    $revTxt = Get-Content -Raw (Join-Path $dockerDir 'revert-kept-queries.sql')
    Check ($revTxt -notmatch '(?i)DROP (TABLE|TRIGGER|COLUMN)' -and $revTxt -notmatch '(?i)DELETE FROM public\.(sources|claims|thoughts|research_notifications)') 'the revert drops no table, trigger or column and deletes nothing of the shared knowledge'
    Save 'schema-roundtrip.log' "808 changes the schema: $($dOrig -ne $dPre); revert restores it: true"
  }
  Save 'workbench.log' (Dk logs --tail 120 "$P-wb")
} catch {
  Fail "the run stopped: $_"
} finally {
  Write-Host '[6] teardown'
  foreach ($c in $script:made.containers) { $null = Dk rm -f -v $c }
  if ($script:made.net) { $null = Dk network rm $net }
  if (-not $KeepImages) { foreach ($i in $script:made.images) { $null = Dk rmi -f $i } }
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  Check (-not $left) "no container labelled $Id is left ($left)"
  $leftNet = (Dk network ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check (-not $leftNet) "no network labelled $Id is left ($leftNet)"
  $leftVol = (Dk volume ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check (-not $leftVol) "no volume labelled $Id is left ($leftVol)"
  if (-not $KeepImages) {
    $leftImg = @($script:made.images | Where-Object { $null = Dk image inspect $_; $script:rc -eq 0 })
    Check ($leftImg.Count -eq 0) "no image of this run is left ($($leftImg -join ', '))"
  }
  $localAfter = LocalSnapshot
  Check ((($localBefore -join "`n") -eq ($localAfter -join "`n"))) 'no :local image changed'
  $uuids = Get-FixtureUuids (Get-Content -Raw (Join-Path $ct 'fixtures.sql'))
  $ftext = Get-FixtureText @((Join-Path $ct 'fixtures.sql'))
  $pub = Publish-Evidence $evStage $Evidence @() { param($d, $c) @() } $uuids $ftext
  Write-Host "  evidence: published=$($pub.published) files=$($pub.files) dropped=$(@($pub.dropped).Count) -> $Evidence"
  foreach ($d in $script:made.dirs) { if (Test-Path $d) { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue } }
}
Write-Host "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASSED' })"
exit $(if ($script:fail) { 1 } else { 0 })

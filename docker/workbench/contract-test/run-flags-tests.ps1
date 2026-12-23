# run-flags-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-flags-api: flag for
# cleanup (user_flags, slot 500) as TWO users and an admin, against a real workbench and database.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-flags-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>] [-Red] [-BaseSha <sha>]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16);
# -Evidence must be absent or empty. -Red runs THIS tree's flags integration test against a workbench built from
# -BaseSha (the development pin before rwr-flags-api): every case must FAIL there (the chain is this tree's, so the
# table exists; the base workbench has no routes over it).
# -Prebuilt uses images already built under this run's :wt-<id> tags (so a plane lease is held only while the lab
# runs): openbrain-workbench:wt-<id> (or -base with -Red) and its -test tag. Removed at the end unless -KeepImages.
#
# LAB DOCKER SHIM (as run-room-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published
# port, a network other than this run's, a network create that is not --internal on the pinned subnet, a macvlan /
# ipvlan driver, any 192.168.x address, any ai-stack_* / open-brain_* name, any :local image, docker compose, and a
# build tag that is not :wt-<id>[-suffix]. Everything is labelled ai-stack.harness.owner=<Id> and removed at the
# end; the run checks nothing labelled <Id> is left and no :local image changed.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (the 500 flags slot included)
#   2. one internal network on the pinned /25; 3. builds openbrain-workbench:wt-<id> (its build test gate runs
#      src/contracts/ incl. flags_test.ts) and its test stage
#   4. the lab: database (chain + fixtures.sql; the workbench as ob_app_memory, non-superuser), stub embedder, stub
#      research service, PostgREST + the OB1 rest Caddy, ONE workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub
#   5a. the flags integration test (src/contracts/flags_integration_test.ts: F1-F8)
#   5b. the migration round trip: forward x2 (idempotent), revert, the schema is back to its pre-flags dump, forward
#       again; the schema dump after the second forward equals the first; revert.sql carries no other object
#   6. the evidence gate, then teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red: every case FAILED).
param(
  [string]$Id = 'wt-rwr-flags-api',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseSha = 'ea41dd8',
  [switch]$Red,
  [string]$Mutant = '',   # rw-flag-once lab mutants: M1b (no index), M3b (the first note overwritten), M4c (owner out of the index key); runs F9-F15 only and demands the named case FAILS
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
$mutantKiller = @{ M1b = 'F9'; M3b = 'F10'; M4c = 'F13' }
if ($Mutant -and -not $mutantKiller.ContainsKey($Mutant)) { Write-Host "REFUSED: -Mutant is one of $($mutantKiller.Keys -join ', ')"; exit 2 }
if ($Mutant -and $Red) { Write-Host 'REFUSED: -Mutant and -Red do not go together'; exit 2 }
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$viewerDir = Join-Path $dockerDir 'wiki-viewer'
$short = ($Id -replace '^wt-', '')
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwflag-$rand"
$net = "$P-net"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
if ($Red) { $wbTag = "openbrain-workbench:wt-$short-base" }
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

# S6 (review 1, B1): B's LEGACY vault files named after the caller's key plus a stop character (the flags integration test's
# fixed caller s6akey), each with a marker, so the test can prove B's content is never served, not only that the answer matches.
$s6docs = Join-Path $vault 'documents'; New-Item -ItemType Directory -Force $s6docs | Out-Null
$s6tails = @(' notes.md', ',old.md', '#1.md', ' (copy).md', ')x.md', "'s.md", '&x.md', ([string][char]0xA0) + 'notes.md')
$s6n = 0
foreach ($tl in $s6tails) { $s6n++; [System.IO.File]::WriteAllText((Join-Path $s6docs ('s6akey' + $tl)), "---`ntitle: b`n---`nS6-B-SECRET-$s6n`n", (New-Object System.Text.UTF8Encoding $false)) }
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
  Write-Host "== rwr-flags-api lab run  owner=$Id  net=$net  red=$([bool]$Red)  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  # rw-flag-once -Red: the base has no slot 823, so the base database has no rule either (several open flags on the base are the red)
  if ($Mutant -eq 'M1b') {
    $f = Join-Path $stage '823-init-flag-once.sql'
    $t = [System.IO.File]::ReadAllText($f); $t2 = [regex]::Replace($t, "CREATE UNIQUE INDEX IF NOT EXISTS uq_user_flags_one_open\s+ON public\.user_flags \(owner_sub, item_kind, item_id\) WHERE state = 'open';", 'SELECT 1;')
    Check ($t2 -ne $t) 'M1b: the index is left out of the staged slot 823'; [System.IO.File]::WriteAllText($f, $t2, (New-Object System.Text.UTF8Encoding $false))
  }
  if ($Mutant -eq 'M4c') {
    $f = Join-Path $stage '823-init-flag-once.sql'
    $t = [System.IO.File]::ReadAllText($f); $t2 = $t.Replace("ON public.user_flags (owner_sub, item_kind, item_id) WHERE state = 'open'", "ON public.user_flags (item_kind, item_id) WHERE state = 'open'")
    Check ($t2 -ne $t) 'M4c: the owner is left out of the staged index key'; [System.IO.File]::WriteAllText($f, $t2, (New-Object System.Text.UTF8Encoding $false))
  }
  if ($Red) { $chain = @($chain | Where-Object { $_[1] -ne '823-init-flag-once.sql' }); Remove-Item -Force (Join-Path $stage '823-init-flag-once.sql') -ErrorAction SilentlyContinue }
  Check (@($chain | Where-Object { $_[1] -eq '500-init-flags.sql' }).Count -eq 1) "the chain mounts 500-init-flags.sql ($($chain.Count) migrations)"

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
  } elseif ($Red) {
    $tree = Join-Path $env:TEMP "$P-tree-$BaseSha"
    New-Item -ItemType Directory -Force $tree | Out-Null
    $script:made.dirs += $tree
    $tar = Join-Path $env:TEMP "$P-$BaseSha.tar"
    & git -C $ob1 archive --format=tar -o $tar $BaseSha
    & tar -xf $tar -C $tree
    Remove-Item -Force $tar
    $o = DkLong build --label $label --build-arg "OB1_SHA=$BaseSha" -t $wbTag (Join-Path $tree 'docker/workbench'); Save 'build-workbench-base.log' ($o -split "`n" | Select-Object -Last 40 | Out-String)
    Check ($script:rc -eq 0) "RED: $wbTag built from OB1 $BaseSha"
    $script:made.images += $wbTag
  } else {
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" -t $wbTag $wb
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'flags|ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed, src/contracts/flags_test.ts included)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
  }
  if (-not $Prebuilt) {
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" --target test -t $wbTestTag $wb; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 20 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (this tree's test stage) built"
    $script:made.images += $wbTestTag
  }

  Write-Host '[4] the lab'
  $db = "$P-db"
  if (-not (Run-Detached $db @('--network-alias', 'openbrain-db', '-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${stage}:/docker-entrypoint-initdb.d:ro", $PgImage))) { throw 'db' }
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  $tables = (Dk exec $db psql -U postgres -d openbrain -tAc "select string_agg(c.relname || ':' || c.relrowsecurity::text, ',' order by c.relname) from pg_class c where c.relname = 'user_flags'").Trim()
  Check ($tables -eq 'user_flags:true') "the flags store exists with row-level security on ($tables)"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $PSScriptRoot 'run-owner-slot.ps1'); Use-RunOwnerSlot $db $dockerDir
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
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
      '-e', "DB_HOST=$db", '-e', 'DB_USER=ob_app_memory', '-e', "DB_PASSWORD=$appPw", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub',
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
  if ($Mutant -eq 'M3b') {
    $src = [System.IO.File]::ReadAllText((Join-Path $wb 'src\contracts\repo\flags.ts'))
    $mut = $src.Replace('DO NOTHING RETURNING', 'DO UPDATE SET note = EXCLUDED.note, reason = EXCLUDED.reason RETURNING')
    Check ($mut -ne $src) 'M3b: the conflict overwrites the first flag (mutated repo/flags.ts)'
    $mf = Join-Path $env:TEMP "$P-flags-mutant.ts"; [System.IO.File]::WriteAllText($mf, $mut, (New-Object System.Text.UTF8Encoding $false)); $script:made.dirs += $mf
    $wbArgs += @('-v', "${mf}:/app/src/contracts/repo/flags.ts:ro")
  }
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up"

  if (-not $Mutant) {
  Write-Host '[5a] the flags integration test (F1-F8)'
  $o = Lab-Docker 900 @('run', '--rm', '--label', $label, '--network', $net,
    '-e', "FLAGS_TEST_BASE=http://$P-wb:8000", '-e', "FLAGS_TEST_KEY=$key",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/contracts/flags_integration_test.ts')
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save 'flags-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^F\d:|error:|Assertion|=> ' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  # rw-flag-once: the base already has the flags routes (rwr-flags-api is long merged), so F1-F8 PASS on it; the red of THIS item is F9-F15 (step 5a2)
  if ($Red) { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0) "the base passes the existing cases F1-F8 and the others of this file ($($sum.Value)): the new rule is not in them" }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 9) "the flags integration test ($($sum.Value))" }

  }
  Write-Host '[5a2] the flag-once integration test (F9-F15: the race, the answer, withdrawn, reopen, two people, the list, the index)'
  $o = Lab-Docker 900 @('run', '--rm', '--label', $label, '--network', $net,
    '-e', "FLAGS_TEST_BASE=http://$P-wb:8000", '-e', "FLAGS_TEST_KEY=$key",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/contracts/flag_once_integration_test.ts')
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save 'flag-once-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^F\d+:|error:|Assertion|=> ' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Red) { Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 7) "RED: F9-F15 fail on the base $BaseSha with the base database ($($sum.Value)): the same-moment flags leave several open rows there" }
  elseif ($Mutant) {
    $k = $mutantKiller[$Mutant]
    Check ($clean -match "(?m)^$k[: ].*\.\.\. FAILED") "MUTANT $Mutant is KILLED: the named case $k ran and failed ($($sum.Value))"
  }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 7) "the flag-once integration test ($($sum.Value))" }

  if (-not $Red -and -not $Mutant) {
    Write-Host '[5b] the migration round trip (forward x2, revert, forward; the schema dump compares)'
    $dump = 'pg_dump -U postgres -d openbrain --schema-only --no-owner --no-privileges -n public'
    $null = Dk cp (Join-Path $dockerDir 'init-flags.sql') "${db}:/tmp/init-flags.sql"
    $null = Dk cp (Join-Path $dockerDir 'revert-flags.sql') "${db}:/tmp/revert-flags.sql"
    $regSql = "select count(*) from public.contract_registry_entries where registry like 'flag\_%'"
    # slot 500 seeds 11 flag registry entries; every later slot adds the rows it inserts (680: the reasons outdated, broken_link)
    $base500 = 11
    $rows680 = @([regex]::Matches((Get-Content -Raw (Join-Path $dockerDir 'init-flag-reasons-six.sql')), "\('flag_[a-z_]+'\s*,")).Count
    $full = $base500 + $rows680
    $reg = { (Dk exec $db psql -U postgres -d openbrain -tAc $regSql).Trim() }
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    $d1 = & $dumpF (Get-Dump $db $dump)
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-flags.sql
    Check ($script:rc -eq 0) 'init-flags.sql re-run on a migrated database: no error'
    $d1b = & $dumpF (Get-Dump $db $dump)
    Check ($d1 -eq $d1b) 'forward twice changes nothing (schema dump identical)'
    Check ((& $reg) -eq "$full") "$full flag registry entries after the forward (500 seeds $base500, 680 adds $rows680)"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-flags.sql
    Check ($script:rc -eq 0) 'revert-flags.sql applied'
    $gone = (Dk exec $db psql -U postgres -d openbrain -tAc "select to_regclass('public.user_flags') is null").Trim()
    Check (($gone -eq 't') -and ((& $reg) -eq '0')) 'the revert removes user_flags and every flag registry entry'
    $d0 = & $dumpF (Get-Dump $db $dump)
    Check ($d0 -notmatch 'user_flags' -and $d0 -ne $d1) 'the reverted schema has no flags object'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-flags.sql
    Check ($script:rc -eq 0) 'revert twice: no error'
    # rw-flag-once: slot 823 refuses (nothing changed) while slot 500's table is missing, then runs on the empty table after it
    $null = Dk cp (Join-Path $dockerDir 'init-flag-once.sql') "${db}:/tmp/init-823.sql"
    $o = Dk exec $db sh -c 'psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -f /tmp/init-823.sql 2>&1'
    Check (($script:rc -ne 0) -and ($o -match 'user_flags is missing')) 'slot 823 refuses without slot 500 (the table is gone)'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-flags.sql
    $o = Dk exec $db sh -c 'psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -f /tmp/init-823.sql 2>&1'
    Check (($script:rc -eq 0) -and ($o -match '0 person/item group\(s\).*0 extra open flag\(s\) withdrawn.*open flags before 0 after 0')) "slot 823 on an empty table: runs, prints 0 / 0 ($($o -replace '\s+',' '))"
    $d2 = & $dumpF (Get-Dump $db $dump)
    if ($d2 -ne $d1) { Save 'schema-diff.log' ((Compare-Object ($d1 -split "`n") ($d2 -split "`n") | Out-String)) }
    if ($d1 -ne $d1b) { Save 'schema-diff-twice.log' ((Compare-Object ($d1 -split "`n") ($d1b -split "`n") | Out-String)) }
    Check ($d2 -eq $d1) 'forward after the revert restores the schema exactly (dump identical to the first)'
    Check ((& $reg) -eq "$base500") "and the $base500 registry entries of slot 500 alone"
    # slot 680 on top of 500: apply, check, refuse-guard, revert, check
    $null = Dk cp (Join-Path $dockerDir 'init-flag-reasons-six.sql') "${db}:/tmp/init-680.sql"
    $null = Dk cp (Join-Path $dockerDir 'revert-flag-reasons-six.sql') "${db}:/tmp/revert-680.sql"
    $null = Dk cp (Join-Path $dockerDir 'check-flag-reasons-six.sql') "${db}:/tmp/check-680.sql"
    $chk = { (Dk exec $db psql -U postgres -d openbrain -X -tA -f /tmp/check-680.sql) -join "`n" }
    $psqlF = { param($f) $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f $f }
    Check ((& $chk) -match 'check: FAIL reasons_missing') 'slot 680 check fails on slot 500 alone (two reasons missing)'
    & $psqlF /tmp/init-680.sql
    Check ($script:rc -eq 0) 'init-flag-reasons-six.sql applied'
    & $psqlF /tmp/init-680.sql
    Check (($script:rc -eq 0) -and ((& $reg) -eq "$full")) "680 twice: no error, still $full entries"
    Check ((& $chk) -match 'check: OK') 'slot 680 check passes with the six reasons'
    $dumpFull = & $dumpF (Get-Dump $db $dump)
    $plant = "insert into public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, from_kind, from_ref) select 'lab-owner', 'lab-owner', (select key from public.contract_registry_entries where registry = 'flag_item_kinds' limit 1), gen_random_uuid(), 'broken_link', (select key from public.contract_registry_entries where registry = 'flag_from_kinds' limit 1), 'lab-guard'"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $plant
    Check ($script:rc -eq 0) 'planted a flag with reason broken_link'
    $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-680.sql
    Check (($script:rc -ne 0) -and ($o -match 'not reverting') -and ((& $reg) -eq "$full")) 'the 680 revert REFUSES while a broken_link flag exists (registry untouched)'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "update public.user_flags set reason = 'outdated' where from_ref = 'lab-guard'"
    $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-680.sql
    Check (($script:rc -ne 0) -and ($o -match 'not reverting') -and ((& $reg) -eq "$full")) 'the 680 revert REFUSES while an outdated flag exists (registry untouched)'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "delete from public.user_flags where from_ref = 'lab-guard'"
    & $psqlF /tmp/revert-680.sql
    Check (($script:rc -eq 0) -and ((& $reg) -eq "$base500")) "the 680 revert with no such flag: back to $base500 entries"
    Check ((& $chk) -match 'check: FAIL reasons_missing') 'slot 680 check fails again after its revert'
    & $psqlF /tmp/revert-680.sql
    Check ($script:rc -eq 0) 'revert 680 twice: no error'
    & $psqlF /tmp/init-680.sql
    Check ((($dumpFull) -eq (& $dumpF (Get-Dump $db $dump))) -and ((& $reg) -eq "$full")) '680 forward after its revert restores the schema and the entries'
    $revObjs = (Get-Content -Raw (Join-Path $dockerDir 'revert-flags.sql'))
    Check (($revObjs -notmatch '(?i)DROP (TABLE|FUNCTION|TRIGGER)[^;]*(sources|claims|reference)') ) 'the revert drops nothing of the shared knowledge'
    Save 'schema-roundtrip.log' "forward-twice identical: $($d1 -eq $d1b); revert-removes: $($d0 -notmatch 'user_flags'); forward-after-revert identical: $($d2 -eq $d1)"
  }
  if (-not $Red -and -not $Mutant) {
    Write-Host '[5d] slot 823 on doubled open flags; the new server before, just after and well after the slot'
    $psqlF2 = { param($f) $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f $f }
    $null = Dk cp (Join-Path $dockerDir 'revert-flag-once.sql') "${db}:/tmp/revert-823.sql"
    $null = Dk cp (Join-Path $dockerDir 'check-flag-once.sql') "${db}:/tmp/check-823.sql"
    $chk823 = { (Dk exec $db psql -U postgres -d openbrain -X -tA -f /tmp/check-823.sql) -join "`n" }
    $idxDef = { (Dk exec $db psql -U postgres -d openbrain -tAc "select pg_get_indexdef(c.oid) from pg_class c where c.relname = 'uq_user_flags_one_open'").Trim() }
    Check ((& $chk823) -match 'check: OK') 'slot 823 check passes after the slot'
    $idx1 = & $idxDef
    & $psqlF2 /tmp/init-823.sql
    Check (($script:rc -eq 0) -and ((& $idxDef) -eq $idx1)) 'slot 823 twice: no error, the index is the same'
    & $psqlF2 /tmp/revert-823.sql
    Check (($script:rc -eq 0) -and ((& $chk823) -match 'check: FAIL index_missing_or_wrong')) 'the 823 revert drops the index; the check says so'
    & $psqlF2 /tmp/revert-823.sql
    Check ($script:rc -eq 0) 'revert 823 twice: no error'
    # doubled open flags: owner X holds three open flags on item I (and one withdrawn); owner Y one on I; X one on J
    $I = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'; $J = 'f2000000-0000-4000-8000-000000000001'
    $row = { param($id, $own, $item, $st, $at, $note) "insert into public.user_flags (id, owner_sub, actor_sub, item_kind, item_id, reason, note, from_kind, from_ref, state, created_at, updated_at) values ('$id', '$own', '$own', 'claim', '$item', 'other', '$note', 'source', '11111111-1111-4111-8111-111111111111', '$st', '$at', '$at');" }
    $plant = (@(
      (& $row 'd0000000-0000-4000-8000-000000000001' 'dbl-x' $I 'withdrawn' '2026-12-01 10:00:00+00' 'older withdrawn'),
      (& $row 'd0000000-0000-4000-8000-000000000002' 'dbl-x' $I 'open' '2026-12-02 10:00:00+00' 'OLDEST open'),
      (& $row 'd0000000-0000-4000-8000-000000000003' 'dbl-x' $I 'open' '2026-12-03 10:00:00+00' 'middle'),
      (& $row 'd0000000-0000-4000-8000-000000000004' 'dbl-x' $I 'open' '2026-12-04 10:00:00+00' 'newest'),
      (& $row 'd0000000-0000-4000-8000-000000000005' 'dbl-y' $I 'open' '2026-12-05 10:00:00+00' 'other person'),
      (& $row 'd0000000-0000-4000-8000-000000000006' 'dbl-x' $J 'open' '2026-12-06 10:00:00+00' 'other item')) -join ' ')
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $plant
    Check ($script:rc -eq 0) 'planted 6 flags: three open on one item for one person, one withdrawn, one for another person, one for another item'
    Check ((& $chk823) -match 'check: FAIL index_missing_or_wrong,doubled_open_flags') 'the check names both faults before the slot'
    $stateSql = "select string_agg(id::text || ':' || state || ':' || note, ',' order by id) from public.user_flags where owner_sub like 'dbl-%'"
    $textSql = "select string_agg(id::text || ':' || note || ':' || reason || ':' || from_ref, ',' order by id) from public.user_flags where owner_sub like 'dbl-%'"
    $textBefore = (Dk exec $db psql -U postgres -d openbrain -tAc $textSql).Trim()
    $o = Dk exec $db sh -c 'psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -f /tmp/init-823.sql 2>&1'
    Save 'slot-823-doubled.log' $o
    Check (($script:rc -eq 0) -and ($o -match '1 person/item group\(s\) held more than one open flag; 2 extra open flag\(s\) withdrawn \(none deleted\); open flags before 5 after 3')) "the numbers are printed: $((($o -split "`n") | Where-Object { $_ -match 'flag-once' }) -join ' ')"
    $st = (Dk exec $db psql -U postgres -d openbrain -tAc $stateSql).Trim()
    $want = 'd0000000-0000-4000-8000-000000000001:withdrawn:older withdrawn,d0000000-0000-4000-8000-000000000002:open:OLDEST open,d0000000-0000-4000-8000-000000000003:withdrawn:middle,d0000000-0000-4000-8000-000000000004:withdrawn:newest,d0000000-0000-4000-8000-000000000005:open:other person,d0000000-0000-4000-8000-000000000006:open:other item'
    Check ($st -eq $want) "the oldest open stays open, the others are withdrawn, the rest is untouched ($st)"
    Check ((Dk exec $db psql -U postgres -d openbrain -tAc "select count(*) from public.user_flags where owner_sub like 'dbl-%'").Trim() -eq '6') 'none was deleted (6 rows)'
    Check ((Dk exec $db psql -U postgres -d openbrain -tAc $textSql).Trim() -eq $textBefore) 'no note, reason or place changed'
    Check ((& $chk823) -match 'check: OK') 'the check passes after the slot ran on the doubled rows'
    $o = Dk exec $db sh -c 'psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -f /tmp/init-823.sql 2>&1'
    Check (($script:rc -eq 0) -and ($o -match '0 person/item group\(s\).*0 extra open flag\(s\) withdrawn')) 'a second run on the folded rows: 0 / 0'
    Check ((Dk exec $db psql -U postgres -d openbrain -tAc $stateSql).Trim() -eq $st) '...and the rows are the same'
    # the new server, running, before the slot: drop the index under it
    & $psqlF2 /tmp/revert-823.sql
    $preEnv = @('-e', "FLAGS_TEST_BASE=http://$P-wb:8000", '-e', "FLAGS_TEST_KEY=$key", '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw", '-e', "PRESLOT_WHO=preslot-$rand")
    $pre = { param($phase) Lab-Docker 300 (@('run', '--rm', '--label', $label, '--network', $net) + $preEnv + @('-e', "PRESLOT_PHASE=$phase", $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/contracts/flag_once_preslot_test.ts')) }
    $o = (& $pre 'before') -replace '\x1b\[[0-9;]*m', ''
    Save 'preslot-before.log' $o
    Check (($script:rc -eq 0) -and ($o -match 'ok \| 1 passed \| 0 failed')) 'the new server before slot 823: a flag is made as before, no error, no rule'
    # the slot applied under the running server: fold the two open flags the server just made, create the index, and ask at once
    & $psqlF2 /tmp/init-823.sql
    Check ($script:rc -eq 0) 'slot 823 applied under the running server (the doubled flags of the step before are folded)'
    $o = (& $pre 'inside') -replace '\x1b\[[0-9;]*m', ''
    Save 'preslot-inside.log' $o
    Check (($script:rc -eq 0) -and ($o -match 'ok \| 1 passed \| 0 failed')) 'at once after the slot, with no restart: a repeat is the existing flag (200), a new item is new (201)'
    Start-Sleep -Seconds 35
    $o = (& $pre 'after') -replace '\x1b\[[0-9;]*m', ''
    Save 'preslot-after.log' $o
    Check (($script:rc -eq 0) -and ($o -match 'ok \| 1 passed \| 0 failed')) 'after the retry window: the same through the normal path'
    Check ((& $chk823) -match 'check: OK') 'the 823 check passes at the end'
  }
  if (-not $Red -and -not $Mutant) {
    Write-Host '[5c] Dredd over the flag routes (generated/openapi.json against the lab workbench; hooks as the contract run)'
    $dreddTag = "rw-dredd:wt-$short"
    $null = Dk image inspect $dreddTag
    if ($script:rc -ne 0) {
      $o = Dk build --label $label -t $dreddTag -f (Join-Path $ct 'dredd.Dockerfile') $ct
      Check ($script:rc -eq 0) "built $dreddTag"
      $script:made.images += $dreddTag
    } else { $script:made.images += $dreddTag }
    $gen = Join-Path $wb 'src\contracts\generated'
    $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://$P-wb:8000", '--names')
    $flagNames = @(($names -replace '\[[0-9;]*m', '' -split "`n") | Where-Object { $_ -match '^info: (/workbench/contract/flags.*)$' } | ForEach-Object { $Matches[1].Trim() })
    Save 'dredd-flag-names.log' ($flagNames -join "`n")
    foreach ($l in ($names -split "`n") | Where-Object { $_ -match 'flag' } | Select-Object -First 8) { Write-Host "    names: $l" }
    $onlyArgs = @(); foreach ($n in $flagNames) { $onlyArgs += @('--only', $n) }
    $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${ct}:/ct:ro", $dreddTag,
        '/spec/openapi.json', "http://$P-wb:8000", '--header', "X-Brain-Key: $key", '--hookfiles=/ct/dredd-hooks.js') + $onlyArgs)
    $clean = ($o -replace $key, '***') -replace '\x1b\[[0-9;]*m', ''
    Save 'dredd-flags.log' $clean
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^(fail|error):|Transaction:.*flag|^\s+(expected|real|body)' } | Select-Object -First 40) { Write-Host "    $l" }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    # 4 operations; GET/PATCH by id are skipped by the hooks (FLAG_BY_ID), create and list must PASS
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and $flagNames.Count -ge 4 -and [int]$dm.Groups[1].Value -eq 2) "Dredd over the flag routes: $($dm.Value) (flag transactions: $($flagNames.Count), only those were run; by-id GET/PATCH are skipped by the hooks)"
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

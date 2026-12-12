# run-settings-labels-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-set-labels-api: the settings
# registry's labels, units and limits in words (slot 811), over a real workbench and database, as TWO users and the admin.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-settings-labels-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>] [-Red] [-BaseSha <sha>]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16);
# -Evidence must be absent or empty. -Red runs THIS tree's integration test against a workbench built from -BaseSha (the OB1 pin
# before rwr-set-labels-api) over the chain WITHOUT slot 811: the registry walk and the limits-in-words cases must FAIL there.
# -Quick runs 5a only. -Prebuilt uses images already built under this run's :wt-<id> tags.
#
# LAB DOCKER SHIM (as run-notify-prefs-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network
# other than this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x
# address, any ai-stack_* / open-brain_* name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix].
# Everything is labelled ai-stack.harness.owner=<Id> and removed at the end.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (the 811 slot included) and the same chain WITHOUT 811
#   2. one internal network on the pinned /25; 3. builds openbrain-workbench:wt-<id> (its build test gate) and its test stage
#   4. the lab: database (chain + fixtures.sql; the workbench as ob_workbench, the production login), stub embedder, stub research
#      service, PostgREST + the OB1 rest Caddy, ONE workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub
#   5a. the integration test (src/settings/settings_labels_integration_test.ts: L1-L9)
#   5b. the migration round trip against a second database built WITHOUT 811: schema dump (WITH privileges), the settings_keys rows and
#       the role / ACL / membership dump compared: forward x2, revert x2 (all byte-identical to the chain without 811), forward again
#       (identical to the first forward); a role and ACL diff showing only 811's own objects are new; existing values (24, 12, 1, a
#       how-far-out of 3) move to the nearest option and come back on the revert, a value changed since stays; check-settings-labels.sql
#   6. teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red: the cases FAILED).
param(
  [string]$Id = 'wt-rwr-set-labels-api',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseSha = '4c0b452c',
  [switch]$Red,
  [switch]$Quick,
  [switch]$Prebuilt,
  [switch]$KeepImages,
  # dev iteration only: bind-mount the working tree's src over the test image's, so a changed test file runs without a rebuild (the evidence says so)
  [switch]$MountSrc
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
$P = "rwsl-$rand"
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
function Lab-Docker([int]$TimeoutSec, [string[]]$a) {
  $why = Test-LabDockerArgs $a
  if ($why) { Write-Host "  SHIM REFUSED: $why :: docker $($a -join ' ')"; $script:rc = 2; $script:fail++; return "REFUSED: $why" }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'docker'
  $psi.Arguments = ($a | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false
  $p = [System.Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit($TimeoutSec * 1000)) {
    try { $p.Kill() } catch { }
    $script:rc = 124
    return "TIMEOUT after ${TimeoutSec}s: docker $($a[0..([Math]::Min(3, $a.Count - 1))] -join ' ')"
  }
  $p.WaitForExit()
  $script:rc = $p.ExitCode
  return (($out.Result + $err.Result) -replace "`r", '').TrimEnd()
}
# rw-lab-build-timeout: image builds run under the shared bound (Get-LabBuildTimeoutSec), not a literal one
. (Join-Path $PSScriptRoot 'lab-throughput.ps1')
function Dk { Lab-Docker 300 ([string[]]$args) }
function DkLong { Lab-Docker (Get-LabBuildTimeoutSec) ([string[]]$args) }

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
  Write-Host "== rwr-set-labels-api lab run  owner=$Id  net=$net  red=$([bool]$Red)  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check (@($chain | Where-Object { $_[1] -eq '811-init-settings-labels.sql' }).Count -eq 1) "the chain mounts 811-init-settings-labels.sql ($($chain.Count) migrations)"
  $stage0 = Join-Path $env:TEMP "$P-initdb0"; New-Item -ItemType Directory -Force $stage0 | Out-Null; $script:made.dirs += $stage0
  foreach ($m in $chain) { if ($m[1] -ne '811-init-settings-labels.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage0 $m[1]) } }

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
    & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $tar -C $tree   # Windows' bsdtar: under Git Bash the first tar on PATH is MSYS tar, which reads C:\... as a remote host
    Remove-Item -Force $tar
    $o = DkLong build --label $label --build-arg "OB1_SHA=$BaseSha" --build-arg 'WORKBENCH_TEST_GATE=skipped' -t $wbTag (Join-Path $tree 'docker/workbench')   # a red-base image: the gate is skipped (stamped on the image), the green run ran it; Save 'build-workbench-base.log' ($o -split "`n" | Select-Object -Last 40 | Out-String)
    Check ($script:rc -eq 0) "RED: $wbTag built from OB1 $BaseSha"
    $script:made.images += $wbTag
  } else {
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" -t $wbTag $wb
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
  }
  if (-not $Prebuilt) {
    $testGate = if ($Red) { @('--build-arg', 'WORKBENCH_TEST_GATE=skipped') } else { @() }   # red: the gate of the test image is skipped too (the green run ran it)
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" @testGate --target test -t $wbTestTag $wb; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 20 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (this tree's test stage) built"
    $script:made.images += $wbTestTag
  }

  Write-Host '[4] the lab'
  $db = "$P-db"
  if (-not (Run-Detached $db @('--network-alias', 'openbrain-db', '-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${stage0}:/docker-entrypoint-initdb.d:ro", $PgImage))) { throw 'db' }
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

  # The lab database is built from the chain WITHOUT 811 and 811 is applied over it by psql -f: the live deploy's shape. The
  # pre-811 snapshot (schema WITH privileges, the registry rows, every ACL / role / membership fact) is taken here, after the
  # lab's own set-up (login roles, fixtures), so the round trip in [5b] compares a database with itself.
  $dump = 'pg_dump -U postgres -d openbrain --schema-only --no-owner -n public'   # WITH privileges: the grants are part of the comparison
  $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
  $rowsSql = "select coalesce(md5(string_agg(k::text, ',' order by key)), '-') || ' ' || count(*)::text from public.settings_keys k"
  $rowsOf = { param($c) (Dk exec $c psql -U postgres -d openbrain -tAc $rowsSql).Trim() }
  $aclSql = @"
select x from (
  select 'rel ' || c.relname || ' ' || c.relkind::text || ' ' || coalesce(c.relacl::text, '-') || ' rls=' || c.relrowsecurity::text || '/' || c.relforcerowsecurity::text as x
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','m','S','p')
  union all select 'col ' || c.relname || '.' || a.attname || ' ' || a.attacl::text from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and a.attacl is not null
  union all select 'fn ' || p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, '-') || ' secdef=' || p.prosecdef::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
  union all select 'policy ' || schemaname || '.' || tablename || ' ' || policyname || ' ' || roles::text || ' ' || cmd from pg_policies where schemaname = 'public'
  union all select 'defacl ' || pg_get_userbyid(defaclrole) || ' ' || defaclobjtype::text || ' ' || defaclacl::text from pg_default_acl
  union all select 'member ' || r.rolname || ' in ' || g.rolname from pg_auth_members m join pg_roles r on r.oid = m.member join pg_roles g on g.oid = m.roleid
  union all select 'role ' || rolname || ' super=' || rolsuper::text || ' login=' || rolcanlogin::text || ' bypassrls=' || rolbypassrls::text from pg_roles where rolname !~ '^pg_'
) t order by x
"@
  $aclOf = { param($c) ((Dk exec $c psql -U postgres -d openbrain -tA -c $aclSql) -split "`n" | Where-Object { $_ -ne '' }) }
  foreach ($f in @('init', 'revert', 'check')) { $null = Dk cp (Join-Path $dockerDir "$f-settings-labels.sql") "${db}:/tmp/$f-settings-labels.sql" }
  if (-not $Red) {
    $dPre = & $dumpF (Dk exec $db sh -c "$dump")
    $rPre = & $rowsOf $db
    $aPre = & $aclOf $db
    Check ($dPre.Length -gt 1000 -and $aPre.Count -gt 50 -and $rPre -match ' [0-9]+$') "the database without 811: its schema (with privileges), $($rPre.Split(' ')[1]) registry rows and $($aPre.Count) ACL / role facts dumped"
    $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-settings-labels.sql
    Check ($script:rc -eq 0 -and $o -notmatch 'ERROR') 'init-settings-labels.sql applied over the live-shaped database (psql -v ON_ERROR_STOP=1 -q -f)'
    Save 'init-apply.log' $o
  }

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
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up"

  Write-Host '[5a] the settings labels integration test (L1-L9)'
  $o = Lab-Docker 1200 (@('run', '--rm', '--label', $label, '--network', $net) + $(if ($MountSrc) { @('-v', "$(Join-Path $wb 'src'):/app/src:ro") } else { @() }) + @(
    '-e', "DOCS_TEST_BASE=http://$P-wb:8000", '-e', "DOCS_TEST_KEY=$key",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/settings/settings_labels_integration_test.ts'))
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save 'settings-labels-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^L\d+:|error:|Assertion|=> |^\s+[-+] ' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Red) { Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 6) "RED: the labels / limits cases fail on the base $BaseSha over the chain without 811 ($($sum.Value))" }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 9) "the settings labels integration test ($($sum.Value))" }

  if (-not $Red) {
    # the suites that share the registry, over this same lab (the ones this item had to change, and their neighbours): settings store (I1-I7),
    # defaults and limits (D1-D8), tags and the registry catalog, appearance, UI state, notification preferences
    Write-Host '[5a2] the neighbouring settings suites over the same lab (store, defaults + limits, tags, appearance, ui state, notify prefs)'
    $o = Lab-Docker 2400 (@('run', '--rm', '--label', $label, '--network', $net) + $(if ($MountSrc) { @('-v', "$(Join-Path $wb 'src'):/app/src:ro") } else { @() }) + @(
      '-e', "DOCS_TEST_BASE=http://$P-wb:8000", '-e', "DOCS_TEST_KEY=$key",
      '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw", '-e', "IDEAS_TEST_APP_ROLE=ob_app_memory",
      $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--no-prompt',
      'src/settings/settings_integration_test.ts', 'src/settings/settings_defaults_integration_test.ts', 'src/settings/settings_tags_integration_test.ts',
      'src/settings/appearance_integration_test.ts', 'src/settings/ui_state_integration_test.ts', 'src/settings/notify_prefs_integration_test.ts'))
    $clean = ($o -replace '\[[0-9;]*m', '')
    Save 'settings-neighbours-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||error:|Assertion|=> |^\s+[-+] ' }) -join "`n")
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' }) { Write-Host "    $l" }
    $sum2 = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
    Check ($sum2.Success -and $sum2.Groups[1].Value -eq 'ok' -and [int]$sum2.Groups[3].Value -eq 0 -and [int]$sum2.Groups[2].Value -ge 40) "the neighbouring settings suites pass over the labelled registry ($($sum2.Value))"
  }

  if (-not $Red -and -not $Quick) {
    Write-Host '[5b] the migration round trip (revert = the pre-811 catalog; forward x2; revert x2; forward; schema, rows, grants compare)'
    # a FRESH volume (the whole chain with 811 in its place, as compose mounts it): no ERROR, and its registry rows equal the live-applied ones
    $dbf = "$P-dbf"
    if (-not (Run-Detached $dbf @('-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${stage}:/docker-entrypoint-initdb.d:ro", $PgImage))) { throw 'dbf' }
    for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $dbf) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
    for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $dbf pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
    $flogs = Dk logs $dbf
    Check ($flogs -match 'PostgreSQL init process complete' -and @(($flogs -split "`n") | Where-Object { $_ -match 'ERROR:' }).Count -eq 0) 'a fresh volume built from the chain with 811 in its place (compose mount): initdb completes with no ERROR'
    $rFresh = & $rowsOf $dbf
    $dOrig = & $dumpF (Dk exec $db sh -c "$dump")
    $rOrig = & $rowsOf $db
    $aOrig = & $aclOf $db
    Check ($dOrig -ne $dPre) 'slot 811 changes the schema (the dump differs from the database without 811)'
    Check ($rOrig -ne $rPre) 'slot 811 changes the registry rows'
    Check ($rOrig -eq $rFresh) "the live-applied registry rows equal a fresh volume's (psql -f over the old chain = initdb with 811: $rOrig)"
    # the grants: every ACL / role / membership line that exists without 811 is unchanged with it; every new line belongs to 811's own objects
    $removed = @($aPre | Where-Object { $aOrig -notcontains $_ })
    $added = @($aOrig | Where-Object { $aPre -notcontains $_ })
    Save 'acl-diff.log' ("pre-811 facts: $($aPre.Count); with 811: $($aOrig.Count)`n-- removed or changed ($($removed.Count)):`n$($removed -join "`n")`n-- added ($($added.Count)):`n$($added -join "`n")")
    Check ($removed.Count -eq 0) "grants unchanged: no ACL, policy, role or membership fact of the chain without 811 was removed or changed ($($removed.Count))"
    $foreign = @($added | Where-Object { $_ -notmatch 'settings_labels_|setting_limits_|setting_human_list|trg_user_settings_0_limits|trg_contract_settings_0_limits' })
    Check ($foreign.Count -eq 0) "every new ACL fact belongs to 811's own objects ($($added.Count) new, $($foreign.Count) foreign: $($foreign -join ' ; '))"
    Check (@($added | Where-Object { $_ -match 'service_role' -and $_ -match 'rel public\.|rel settings_labels' }).Count -eq 0) 'the two bookkeeping tables are not granted to service_role'
    $co = @((Dk exec $db psql -U postgres -d openbrain -X -A -t -q -f /tmp/check-settings-labels.sql) -split "`n" | Where-Object { $_ -ne '' })
    Save 'check-settings-labels.log' ($co -join "`n")
    Check ($script:rc -eq 0 -and $co[-1] -eq 'check: OK' -and @($co | Where-Object { $_ -match '=[1-9]' }).Count -eq 0 -and $co.Count -eq 17) "[5b] check-settings-labels.sql (read-only) prints 16 rules at 0 and check: OK ($($co.Count - 1) rules)"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-settings-labels.sql
    Check ($script:rc -eq 0) 'init-settings-labels.sql re-run on a migrated database: no error'
    Check ((& $rowsOf $db) -eq $rOrig -and (& $dumpF (Dk exec $db sh -c "$dump")) -eq $dOrig -and ((& $aclOf $db) -join "`n") -eq ($aOrig -join "`n")) 'forward twice changes nothing (rows, schema with privileges, ACL facts identical)'
    # revert -> the chain without 811, byte for byte; twice
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-settings-labels.sql
    Check ($script:rc -eq 0) 'revert-settings-labels.sql applied'
    Check ((& $rowsOf $db) -eq $rPre) 'forward then revert: the settings_keys rows are byte-identical to the chain without 811'
    Check ((& $dumpF (Dk exec $db sh -c "$dump")) -eq $dPre) 'forward then revert: the schema dump (with privileges) is byte-identical to the chain without 811'
    Check (((& $aclOf $db) -join "`n") -eq ($aPre -join "`n")) 'forward then revert: every ACL, policy, role and membership fact is identical to the chain without 811'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-settings-labels.sql
    Check ($script:rc -eq 0 -and (& $rowsOf $db) -eq $rPre -and (& $dumpF (Dk exec $db sh -c "$dump")) -eq $dPre) 'revert twice: no error, nothing changes'
    # existing values: planted on the pre-811 registry (1 to 24; 1 to 3), moved by init, put back by revert
    $q = { param($x) (Dk exec $db psql -U postgres -d openbrain -X -tAc $x).Trim() }
    $null = & $q "INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ('lbl-t-$rand', 'lbl-team-$rand', 'Kept team $rand')"
    $plant = "INSERT INTO public.user_settings (owner_sub, key, value) VALUES ('lbl-24-$rand', 'library.recent_size', '24'), ('lbl-12-$rand', 'library.recent_size', '12'), ('lbl-1-$rand', 'library.recent_size', '1'), ('lbl-7-$rand', 'library.recent_size', '7'), ('lbl-8-$rand', 'library.recent_size', '8'), ('lbl-10-$rand', 'library.recent_size', '10'), ('lbl-3-$rand', 'library.how_far_out', '3'), ('lbl-2-$rand', 'library.how_far_out', '2'), ('lbl-chg-$rand', 'library.recent_size', '20'), ('lbl-team-$rand', 'podcast.team', '""lbl-t-$rand""')"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $plant
    Check ($script:rc -eq 0) 'ten values planted on the pre-811 registry (24, 12, 1, 7, 8, 10; how-far-out 3 and 2; 20 to be changed later; a podcast team)'
    $vals = { (& $q "SELECT string_agg(split_part(owner_sub, '-', 2) || '=' || value::text || '@' || version::text, ' ' ORDER BY owner_sub) FROM public.user_settings WHERE owner_sub LIKE 'lbl-%-$rand'") }
    $before = & $vals
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-settings-labels.sql
    $after = & $vals
    Save 'values-mapping.log' "before 811: $before`nafter init:  $after"
    Check ($after -match '(^| )24=15@2' -and $after -match '(^| )12=10@2' -and $after -match '(^| )1=5@2' -and $after -match '(^| )7=8@2' -and $after -match '(^| )3=2@2' -and $after -match '(^| )8=8@1' -and $after -match '(^| )10=10@1' -and $after -match '(^| )2=2@1' -and $after -match '(^| )chg=15@2' -and $after -match ('team="lbl-t-' + $rand + '"@1')) "the stored values after init: $after"
    $null = & $q "UPDATE public.user_settings SET value = '10', version = version + 1 WHERE owner_sub = 'lbl-chg-$rand' AND key = 'library.recent_size'"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-settings-labels.sql
    Check ((& $vals) -match 'chg=10@3' -and (& $vals) -match '(^| )24=15@2') 'init again: the moved values stay, a value changed since is untouched'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-settings-labels.sql
    $reverted = & $vals
    Save 'values-mapping.log' "before 811: $before`nafter init:  $after`nafter revert: $reverted"
    Check ($reverted -match '(^| )24=24@3' -and $reverted -match '(^| )12=12@3' -and $reverted -match '(^| )1=1@3' -and $reverted -match '(^| )7=7@3' -and $reverted -match '(^| )3=3@3' -and $reverted -match '(^| )8=8@1' -and $reverted -match '(^| )chg=10@3' -and $reverted -match ('team="lbl-t-' + $rand + '"@1')) "the revert puts each moved value back and leaves a value changed since: $reverted"
    Check ((& $q "SELECT count(*) FROM public.user_settings WHERE key = 'research.strictness'") -eq '0') 'the revert removes the strictness key and any value of it'
    Check ((& $rowsOf $db) -eq $rPre -and (& $dumpF (Dk exec $db sh -c "$dump")) -eq $dPre) 'with values planted, the revert still leaves registry rows and schema equal to the chain without 811'
    $null = & $q "DELETE FROM public.user_settings WHERE owner_sub LIKE 'lbl-%-$rand'"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-settings-labels.sql
    Check ($script:rc -eq 0 -and (& $rowsOf $db) -eq $rOrig -and (& $dumpF (Dk exec $db sh -c "$dump")) -eq $dOrig -and ((& $aclOf $db) -join "`n") -eq ($aOrig -join "`n")) 'forward after the revert restores the rows, the schema and the ACL facts exactly (as the first forward)'
    $co2 = @((Dk exec $db psql -U postgres -d openbrain -X -A -t -q -f /tmp/check-settings-labels.sql) -split "`n" | Where-Object { $_ -ne '' })
    Check ($co2[-1] -eq 'check: OK') 'check-settings-labels.sql prints check: OK after the cycle'
    $revTxt = Get-Content -Raw (Join-Path $dockerDir 'revert-settings-labels.sql')
    Check ($revTxt -notmatch '(?i)DELETE FROM public\.(sources|claims|thoughts|research_notifications|contract_settings)' -and $revTxt -notmatch '(?i)TRUNCATE') 'the revert deletes nothing of the shared knowledge or of the admin store'
    Save 'schema-roundtrip.log' "811 changes the schema: $($dOrig -ne $dPre); revert equal: true; acl facts pre=$($aPre.Count) with=$($aOrig.Count)"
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

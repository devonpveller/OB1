# run-pod-pins-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-pod-pins-api: a person pins a moment of an
# episode and finds their pins again, and nobody else can see them - as TWO users (and a third) against a real workbench and database,
# with the migration (slot 810) rehearsed twice forward and twice back on a database whose chain stops before it, and the lab's MUTANTS.
#
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-pod-pins-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>] [-Prebuilt] [-KeepImages] [-Red] [-NoMutants]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16);
# -Evidence must be absent or empty. -Prebuilt uses images already built under this run's :wt-<id> tags (openbrain-workbench:wt-<id> + -test).
# -Red: the workbench is built with its build test gate SKIPPED, from a copy of the base with only the tests laid over it: used once, to show
# every case failing before the code exists (the migration, its check and the routes are absent there, so the steps that need them are skipped).
# -NoMutants: skip step [7] (the lab mutants).
#
# LAB DOCKER SHIM (as run-pod-script-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network other
# than this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x address, any
# ai-stack_* / open-brain_* name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix]. Everything is labelled
# ai-stack.harness.owner=<Id> and removed at the end; the run checks nothing labelled <Id> is left and no :local image changed.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (810 included) and a second chain that stops before 810
#   2. one internal network on the pinned /24; 3. builds openbrain-workbench:wt-<id> (its build test gate runs src/contracts/ incl.
#      pod_pins_test.ts) and its test stage
#   4. the lab database (chain + fixtures.sql; the workbench as ob_workbench, non-superuser), check-podcast-pins.sql = PASS, and the
#      two-cycle rehearsal on the pre-810 database: forward, forward again, revert, revert again, twice, the schema dump byte for byte
#   5. ONE workbench (WORKSPACE_IDENTITY_HEADER=X-Test-Sub); the integration test (src/contracts/pod_pins_integration_test.ts: P1-P7 over HTTP,
#      R1-R7 over the repository as ob_workbench, D1-D2 the database's rights as service_role / anon / ob_app_memory / a plain login)
#   6. the planted markers are in no container log of the lab; Dredd over the pin routes
#   7. the MUTANTS: each repository mutant mounted over its file in the test image and R1-R7 run (must fail); each SQL mutant applied to
#      the lab database, the check and D1-D2 must both go red, then the real init heals it
#   8. the evidence gate, then teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rwr-pod-pins-api',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [switch]$Prebuilt,
  [switch]$Red,
  [switch]$NoMutants,
  [switch]$KeepImages
)
$ErrorActionPreference = 'Continue'
$redArgs = @(); if ($Red) { $redArgs = @('--build-arg', 'WORKBENCH_TEST_GATE=skipped') }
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
$short = ($Id -replace '^wt-', '')
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwppn-$rand"
$net = "$P-net"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$wsKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$svcKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
$evStage = Join-Path $env:TEMP "$P-evstage"; New-Item -ItemType Directory -Force $evStage | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$stage0 = Join-Path $env:TEMP "$P-initdb-pre810"
$outDir = Join-Path $env:TEMP "$P-out"; New-Item -ItemType Directory -Force $outDir | Out-Null
$archDir = Join-Path $env:TEMP "$P-archive"; New-Item -ItemType Directory -Force $archDir | Out-Null
$vault = Join-Path $env:TEMP "$P-vault"; New-Item -ItemType Directory -Force $vault | Out-Null
foreach ($fx in @(@('content/tool/tool-fixture', 'Tool Fixture', 'An entity page about contract retrieval fixtures.'),
    @('content/source/11111111-1111-4111-8111-111111111111', 'Active fixture source', 'Leaf.'))) {
  $fxPath = Join-Path $vault ($fx[0] + '.md')
  New-Item -ItemType Directory -Force (Split-Path -Parent $fxPath) | Out-Null
  [System.IO.File]::WriteAllText($fxPath, "---`ntitle: $($fx[1])`n---`n$($fx[2])`n", (New-Object System.Text.UTF8Encoding $false))
}
. (Join-Path $PSScriptRoot 'evidence-gate.ps1')

$script:fail = 0
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @($evStage, $stage, $stage0, $outDir, $vault, $archDir) }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) {
  $t = $text -replace [regex]::Escape($key), '<key>' -replace [regex]::Escape($wsKey), '<ws-key>'
  [System.IO.File]::WriteAllText((Join-Path $evStage $name), $t, (New-Object System.Text.UTF8Encoding $false))
}

# -- the lab docker shim (as run-flags-tests.ps1) ---------------------------------------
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
. (Join-Path $PSScriptRoot 'lab-throughput.ps1')
. (Join-Path $PSScriptRoot 'rest-door-lab.ps1') # the /rest/v1 door the renderer's REST client calls (Write-LabLegacyCaddyfile)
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
function Start-Db([string]$name, [string]$initdir, [string[]]$alias) {
  if (-not (Run-Detached $name (@($alias) + @('-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${initdir}:/docker-entrypoint-initdb.d:ro", $PgImage)))) { return $false }
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $name) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $name pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $name
  Check ($logs -match 'PostgreSQL init process complete') "$name ran its initdb chain"
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "$name initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save "initdb-errors-$name.log" ($errs -join "`n") }
  return $true
}
function Psql([string]$dbc, [string]$sqlText) { (Dk exec $dbc psql -U postgres -d openbrain -X -A -t -q -v ON_ERROR_STOP=1 -c $sqlText | Out-String).Trim() }

try {
  Write-Host "== rwr-pod-pins-api lab run  owner=$Id  net=$net  red=$([bool]$Red)  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  New-Item -ItemType Directory -Force $stage0 | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) {
    Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1])
    if ($m[1] -ne '810-init-podcast-pins.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage0 $m[1]) }
  }
  $order = @($chain | ForEach-Object { $_[1] })
  if (-not $Red) {
    Check (@($chain | Where-Object { $_[1] -eq '810-init-podcast-pins.sql' }).Count -eq 1) "the chain mounts 810-init-podcast-pins.sql ($($chain.Count) migrations)"
    foreach ($dep in @('330-init-podcasts.sql', '480-init-owner-private-view.sql', '802-init-cleanup-suggestions.sql')) {
      $di = [array]::IndexOf($order, $dep)
      if ($di -ge 0) { Check (([array]::IndexOf($order, '810-init-podcast-pins.sql')) -gt $di) "and 810 runs after $dep" }
    }
    $before990 = [array]::IndexOf($order, '990-init-rest-door-auth-final.sql')
    Check (($before990 -lt 0) -or ($before990 -gt [array]::IndexOf($order, '810-init-podcast-pins.sql'))) 'and 810 runs before the final 990 door map'
  }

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
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" @redArgs -t $wbTag $wb }
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'pin|ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed, src/contracts/pod_pins_test.ts included)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
    $gm = Dk run --rm --label $label --entrypoint sh $wbTag -c 'cd /app && ls .test-gate-passed .test-gate-skipped 2>&1'
    Save 'gate-markers.log' $gm
    if (-not $Red) { Check (($gm -match '(?m)^\.test-gate-passed') -and ($gm -match 'cannot access .\.test-gate-skipped')) 'the image carries the passed-gate marker and not the skipped one' }
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" @redArgs --target test -t $wbTestTag $wb }; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 20 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (this tree's test stage) built"
    $script:made.images += $wbTestTag
  }

  Write-Host '[4] the lab database, the check, and the two-cycle rehearsal'
  $db = "$P-db"
  if (-not (Start-Db $db $stage @('--network-alias', 'openbrain-db'))) { throw 'db' }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role)'
  . (Join-Path $PSScriptRoot 'ob-workbench-role.ps1'); $wbDb = Use-ObWorkbenchRole $appPw # rw-owner-private-view: the workbench's own role
  # the other roles PostgREST-style callers use (the live database has them; the lab chain may not): D1 asks the database about each
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF; END `$`$"
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  # rw-inlet-stamp (slot 470): fixtures.sql is legacy-shaped; the LAB switches 470's guards off around this load only
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"

  if (-not $Red) {
    foreach ($f in @('init', 'revert', 'check')) { $null = Dk cp (Join-Path $dockerDir "$f-podcast-pins.sql") "${db}:/tmp/$f.sql" }
    $chk = (Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/check.sql | Out-String).Trim()
    Save 'check-810.log' $chk
    Check ($chk -match 'podcast pins check: PASS' -and $chk -notmatch '(?m)^FAIL') 'check-podcast-pins.sql: PASS on the lab chain'

    $db0 = "$P-db0"
    if (-not (Start-Db $db0 $stage0 @())) { throw 'db0' }
    $errs0 = @(((Dk logs $db0) -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Check ($errs0.Count -eq 0) "the pre-810 chain ran with no ERROR ($($errs0.Count))"
    $dump = 'pg_dump -U postgres -d openbrain --schema-only -n public'
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    foreach ($f in @('init', 'revert', 'check')) { $null = Dk cp (Join-Path $dockerDir "$f-podcast-pins.sql") "${db0}:/tmp/$f.sql" }
    $pre = & $dumpF (Dk exec $db0 sh -c "$dump")
    Check ($pre -notmatch 'podcast_pins') 'the pre-810 schema has no pins table'
    $chk0 = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
    Check ($chk0 -match 'podcast pins check: FAIL') 'before the init the check says FAIL (the table is not there)'
    # restore-shaped: episodes (and a registry-bearing neighbour) exist before the init and must survive every cycle
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.podcast_episodes (id, owner_sub, shared, title, audio_format, seconds, archive_dir) VALUES ('e7000000-0000-4000-8000-0000000000a1', 'rehearsal-a', true, 'Rehearsal one', 'mp3', 60, '/x/a1'), ('e7000000-0000-4000-8000-0000000000a2', 'rehearsal-b', false, 'Rehearsal two', 'mp3', 30, '/x/a2')"
    Check ($script:rc -eq 0) 'two episodes exist before the init'
    $regPre = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select (select count(*) from public.contract_registries) || '/' || (select count(*) from public.contract_registry_entries)" | Out-String).Trim()
    $d1 = $null
    for ($cycle = 1; $cycle -le 2; $cycle++) {
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: init-podcast-pins.sql forward: no error"
      $dF = & $dumpF (Dk exec $db0 sh -c "$dump")
      if ($cycle -eq 1) { $d1 = $dF } else { Check ($dF -eq $d1) "cycle ${cycle}: the forward schema equals cycle 1's (dump with grants identical)" }
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ((& $dumpF (Dk exec $db0 sh -c "$dump")) -eq $dF) "cycle ${cycle}: forward twice changes nothing"
      $c0 = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($c0 -match 'podcast pins check: PASS') "cycle ${cycle}: check-podcast-pins.sql PASS after the forward"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.podcast_pins (owner_sub, episode_id, position_ms, note) VALUES ('rehearsal-a', 'e7000000-0000-4000-8000-0000000000a1', 1500, 'one'), ('rehearsal-b', 'e7000000-0000-4000-8000-0000000000a1', 2500, 'two')"
      Check ($script:rc -eq 0) "cycle ${cycle}: two pins planted (one is on someone else's shared episode)"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: revert-podcast-pins.sql applied (with pins present)"
      $r1 = & $dumpF (Dk exec $db0 sh -c "$dump")
      if ($r1 -ne $pre) { Save "revert-diff-$cycle.log" ((Compare-Object ($pre -split "`n") ($r1 -split "`n") | Out-String)) }
      Check ($r1 -eq $pre) "cycle ${cycle}: the revert restores the pre-810 schema byte for byte (dump with grants identical)"
      $regNow = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select (select count(*) from public.contract_registries) || '/' || (select count(*) from public.contract_registry_entries)" | Out-String).Trim()
      Check ($regNow -eq $regPre) "cycle ${cycle}: the registries are as before ($regNow = $regPre)"
      $left = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select count(*) from public.podcast_episodes where owner_sub like 'rehearsal-%'" | Out-String).Trim()
      Check ($left -eq '2') "cycle ${cycle}: the episodes are untouched ($left)"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check (($script:rc -eq 0) -and ((& $dumpF (Dk exec $db0 sh -c "$dump")) -eq $pre)) "cycle ${cycle}: revert twice: no error, the pre-810 schema byte for byte"
      $cR = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($cR -match 'podcast pins check: FAIL') "cycle ${cycle}: after the revert the check says FAIL (the table is gone)"
    }
    # the cascade: an episode removed takes its pins with it (forward once more, on the rehearsal database)
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.podcast_pins (owner_sub, episode_id, position_ms) VALUES ('rehearsal-a', 'e7000000-0000-4000-8000-0000000000a2', 100); DELETE FROM public.podcast_episodes WHERE id = 'e7000000-0000-4000-8000-0000000000a2'"
    $cas = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select count(*) from public.podcast_pins where episode_id = 'e7000000-0000-4000-8000-0000000000a2'" | Out-String).Trim()
    Check ($cas -eq '0') 'an episode removed takes its pins with it'
    Save 'schema-roundtrip.log' "two cycles; forward schema identical across cycles; revert restores the pre-810 dump each time`n$chk`n$chk0"
  }

  $ctMount = "${ct}:/ct:ro"
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-embed.ts')
  $null = Run-Detached "$P-research" @('--network-alias', 'stub-research', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw",
      '-e', "STUB_CALLERS=workspace=workspace:$wsKey", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research.ts')

  $wbArgs = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbDb.role)", '-e', "DB_PASSWORD=$($wbDb.pw)", '-e', 'OPEN_BRAIN_URL=http://unreachable.invalid',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', "WORKSPACE_SERVICE_KEYS=svc=$svcKey",
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro", '-v', "${archDir}:/mounts/podcast-archive:ro")
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up (DB role $($wbDb.role))"

  Write-Host '[5] the integration test (P1-P7 over HTTP, R1-R7 over the repository, D1-D2 the database rights)'
  # the test file is mounted from this tree (it is not part of the runtime image; a changed test needs no rebuild)
  $testMount = @('-v', "$(Join-Path $wb 'src\contracts\pod_pins_integration_test.ts'):/app/src/contracts/pod_pins_integration_test.ts:ro")
  $testEnv = @('-e', "PPA_TEST_BASE=http://$P-wb:8000", '-e', "PPA_TEST_KEY=$key", '-e', "PPA_SERVICE_KEY=$svcKey", '-e', "PPA_WB_DB_USER=$($wbDb.role)", '-e', "PPA_WB_DB_PASSWORD=$($wbDb.pw)",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw")
  $o = Lab-Docker 900 (@('run', '--rm', '--label', $label, '--network', $net) + $testEnv + $testMount + @('-e', 'PPA_TEST_MARKER_OUT=/out/markers.txt', '-v', "${outDir}:/out",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write=/out', 'src/contracts/pod_pins_integration_test.ts'))
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  $clean = $clean -replace [regex]::Escape($svcKey), '<svc-key>' -replace [regex]::Escape($key), '<key>' -replace [regex]::Escape($pw), '<pw>' -replace [regex]::Escape($appPw), '<pw>' -replace [regex]::Escape($wbDb.pw), '<pw>'
  Save 'pod-pins-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED|ignored)|^(ok|FAILED) \||^[PRD]\d+:|error:|Assertion|=> |^\s+at |Error' } | Select-Object -First 300) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED|ignored)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed(?: \| (\d+) ignored)?').Match($clean)
  Save 'lab-totals.txt' $sum.Value
  Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 16 -and (-not $sum.Groups[4].Success -or $sum.Groups[4].Value -eq '0')) "the integration test: P1-P7, R1-R7, D1-D2, none ignored ($($sum.Value))"
  if ($Red) { Write-Host "  (red run: $($sum.Value))" }

  Write-Host '[6] the planted markers are in no log of the lab; Dredd over the pin routes'
  $markerFile = Join-Path $outDir 'markers.txt'
  $markers = @()
  if (Test-Path $markerFile) { $markers = @((Get-Content $markerFile) | Where-Object { $_.Trim() }) }
  Check ($markers.Count -ge 4) "the integration test planted $($markers.Count) markers"
  $logHits = @()
  foreach ($c in @("$P-wb", $db, "$P-research", "$P-embed")) {
    $lg = Dk logs $c
    foreach ($mk in $markers) { if ($lg.Contains($mk)) { $logHits += "${c}:$mk" } }
  }
  Check ($logHits.Count -eq 0) "no planted marker in the workbench, database, research or embedder log ($($logHits.Count) hits)"
  if ($logHits.Count) { Save 'log-marker-hits.log' ($logHits -join "`n") }

  if (-not $Red) {
    $dreddTag = "rw-dredd:wt-$short"
    $null = Dk image inspect $dreddTag
    if ($script:rc -ne 0) {
      $o = Dk build --label $label -t $dreddTag -f (Join-Path $ct 'dredd.Dockerfile') $ct
      Check ($script:rc -eq 0) "built $dreddTag"
    }
    $script:made.images += $dreddTag
    $gen = Join-Path $wb 'src\contracts\generated'
    $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://$P-wb:8000", '--names')
    $sNames = @(($names -replace '\x1b\[[0-9;]*m', '' -split '\r?\n') | Where-Object { $_ -match '^info: (/workbench/contract/(podcast-pins|podcasts/\{id\}/pins).*)$' } | ForEach-Object { $Matches[1].Trim() })
    Save 'dredd-pin-names.log' ($sNames -join "`n")
    Check ($sNames.Count -ge 5 -and $sNames.Count -lt 60) "Dredd names: $($sNames.Count) transactions of the pin routes selected (--only; the 5 success ones run, the documented error shapes are skipped by the hooks); an empty selection would run the whole contract"
    $onlyArgs = @(); foreach ($n in $sNames) { $onlyArgs += @('--only', $n) }
    $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${ct}:/ct:ro", $dreddTag,
        '/spec/openapi.json', "http://$P-wb:8000", '--header', "X-Brain-Key: $key", '--header', 'X-Test-Sub: lab-podcaster-0001', '--hookfiles=/ct/dredd-hooks.js') + $onlyArgs)
    $clean = ($o -replace $key, '***') -replace '\x1b\[[0-9;]*m', ''
    Save 'dredd-pins.log' $clean
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^(fail|error):|^\s+(expected|real|body)' } | Select-Object -First 40) { Write-Host "    $l" }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and [int]$dm.Groups[1].Value -eq 5) "Dredd over the pin routes: $($dm.Value) (all five checked, none skipped: PATCH and DELETE run on a pin the hook seeds)"
  }

  if (-not $Red -and -not $NoMutants) {
    Write-Host '[7] the lab mutants'
    $mutDir = Join-Path $env:TEMP "$P-mutants"; New-Item -ItemType Directory -Force $mutDir | Out-Null
    $script:made.dirs += $mutDir
    $null = & python (Join-Path $ct 'run-pod-pins-mutants.py') --emit $mutDir
    Check ($LASTEXITCODE -eq 0) 'the mutants were emitted from the real source (every mutant text found)'
    $man = Get-Content -Raw (Join-Path $mutDir 'manifest.json') | ConvertFrom-Json
    $mlines = @()
    foreach ($m in @($man | Where-Object { $_.kind -eq 'repo' })) {
      $mf = Join-Path $mutDir $m.file
      $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net) + $testEnv + $testMount + @('-v', "${mf}:$($m.target):ro",
        $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--filter', '/^R[0-9]/', 'src/contracts/pod_pins_integration_test.ts'))
      $c2 = ($o -replace '\x1b\[[0-9;]*m', '')
      $s2 = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($c2)
      $compiled = ($c2 -notmatch 'TS\d{4}') -and ($c2 -notmatch 'Type checking failed')
      $by = @(($c2 -split "`n") | Where-Object { $_ -match '^R\d+:.*\.\.\. FAILED' } | ForEach-Object { ($_ -split ':')[0] }) -join ', '
      $killed = $s2.Success -and [int]$s2.Groups[3].Value -gt 0 -and $compiled
      $mlines += "$($m.id) $(if ($killed) { "KILLED by $by" } else { 'NOT KILLED' })  - $($m.what)"
      Check $killed "lab mutant $($m.id) (repository layer) is killed: $by - $($m.what)"
    }
    foreach ($m in @($man | Where-Object { $_.kind -eq 'sql' })) {
      $null = Dk cp (Join-Path $mutDir $m.file) "${db}:/tmp/mut.sql"
      $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/mut.sql
      $applied = ($script:rc -eq 0)
      $cm = (Dk exec $db psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      $o = Lab-Docker 300 (@('run', '--rm', '--label', $label, '--network', $net) + $testEnv + $testMount + @($wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--filter', '/^D[0-9]/', 'src/contracts/pod_pins_integration_test.ts'))
      $c2 = ($o -replace '\x1b\[[0-9;]*m', '')
      $s2 = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($c2)
      $checkRed = ($cm -match 'podcast pins check: FAIL')
      $caseRed = $s2.Success -and [int]$s2.Groups[3].Value -gt 0
      $mlines += "$($m.id) $(if ($applied -and $checkRed) { 'KILLED by the check' } else { 'NOT KILLED by the check' })$(if ($caseRed) { ' and by D1/D2' } else { '' })  - $($m.what)"
      Check ($applied -and $checkRed) "lab mutant $($m.id) (database layer): the check goes FAIL$(if ($caseRed) { ', D1/D2 go red too' } else { ' (D1/D2 stay green: this edge is the check file''s)' }) - $($m.what)"
      $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      $healed = (Dk exec $db psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($healed -match 'podcast pins check: PASS') "after $($m.id) the real init heals the table: the check is PASS again"
    }
    Save 'lab-mutants.txt' ($mlines -join "`n")
  }
  Save 'workbench.log' (Dk logs --tail 120 "$P-wb")
} catch {
  Fail "the run stopped: $_"
} finally {
  Write-Host '[6] teardown'
  foreach ($c in $script:made.containers) { $null = Dk rm -f -v $c }
  if ($script:made.net) { $null = Dk network rm $net }
  if (-not $KeepImages) { foreach ($i in ($script:made.images | Select-Object -Unique)) { $null = Dk rmi -f $i } }
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  Check (-not $left) "no container labelled $Id is left ($left)"
  $leftNet = (Dk network ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check (-not $leftNet) "no network labelled $Id is left ($leftNet)"
  $leftVol = (Dk volume ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check (-not $leftVol) "no volume labelled $Id is left ($leftVol)"
  if (-not $KeepImages) {
    $leftImg = @($script:made.images | Select-Object -Unique | Where-Object { $null = Dk image inspect $_; $script:rc -eq 0 })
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

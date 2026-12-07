# run-trail-doors-scope-tests.ps1 - the disposable lab run for rw-trail-doors-scope: no cleanup door lets one person act on, count or
# learn about another person's private research work. Copied from run-cleanup-scope-tests.ps1 (same lab shim). Two WORLDS: the lab database is
# copied (a template) into a second one before any service touches it; src/contracts/trail_doors_scope_integration_test.ts builds the same
# cases in both (B's private work only in the first) and compares every non-owner's answer byte for byte, as the repository code running as
# the workbench's own role AND through two workbenches (one per world). Then the route-wide isolation sweep.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-trail-doors-scope-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>] [-Red] [-Dev] [-Mutants all|M1,M4]
#
# -Red runs THIS tree's test file against a test image and workbenches built from -BaseSha (00741215: V5 plus rw-cleanup-doors-scope, before this item); the cases about the
# new behaviour must FAIL there. -Dev builds with the test gate skipped, mounts the working tree's src over the images, and skips the sweep (a
# development loop, never evidence). -Mutants applies each mutant of contract-test/trail-doors-scope-mutants.json to a copy of src and runs the
# in-process cases against it in the same lab (each in its own pair of databases); every mutant must make a case FAIL.
# The lab shim (as run-cleanup-scope-tests.ps1): refused published ports, networks other than this run's, a non --internal network, macvlan,
# 192.168.x, ai-stack_* / open-brain_* names, :local images, docker compose, build tags other than :wt-<id>[-suffix]. Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rw-trail-doors-scope',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseSha = '00741215',
  [switch]$Red,
  [string]$RedCases = '',
  [switch]$Dev,
  [string]$TestFiles = 'trail_doors_scope_integration_test.ts',   # comma list under src/contracts (a tester's probe file can be run beside it)
  [string]$RedMust = '',   # -Red: the case-name prefixes that must FAIL (default: the list below)
  [switch]$Quick,   # the full run with the workbench build's test gate SKIPPED (a development shortcut; the gate is the build's own unit tests)
  [string]$Mutants = '',
  [switch]$SkipSweep,
  [switch]$KeepImages
)
$ErrorActionPreference = 'Continue'
$WalkOff = $false
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
if ($Dev) { $SkipSweep = $true }
if ($Evidence -and (Test-Path $Evidence) -and @(Get-ChildItem -Force $Evidence).Count) { Write-Host "REFUSED: -Evidence $Evidence is not empty"; exit 2 }

$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$viewerDir = Join-Path $dockerDir 'wiki-viewer'
$short = ($Id -replace '^wt-', '')
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwp3b-$rand"
$net = "$P-net"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
# the test stage has no CMD (only the runtime stage does): a DEV workbench runs the runtime's command over the mounted src
$wbEntry = if ($Dev) { @('--entrypoint', 'deno') } else { @() }
$wbCmd = if ($Dev) { @('run', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-run', 'src/main.ts') } else { @() }
$srcMount = if ($Dev) { @('-v', "$(Join-Path $wb 'src'):/app/src:ro") } else { @() }
$viewerTag = "openbrain-wiki-viewer:wt-$short"
if ($Red) { $wbTag = "openbrain-workbench:wt-$short-base"; $viewerTag = "openbrain-wiki-viewer:wt-$short-base"; $wbTestTag = "openbrain-workbench:wt-$short-basetest" }
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$wsKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$svcKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
$evStage = Join-Path $env:TEMP "$P-evstage"; New-Item -ItemType Directory -Force $evStage | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$vault = Join-Path $env:TEMP "$P-vault"; New-Item -ItemType Directory -Force $vault | Out-Null
$vault2 = Join-Path $env:TEMP "$P-vault2"; New-Item -ItemType Directory -Force $vault2 | Out-Null
foreach ($fx in @(@('content/tool/tool-fixture', 'Tool Fixture', 'An entity page about contract retrieval fixtures.'),
    @('content/source/11111111-1111-4111-8111-111111111111', 'Active fixture source', 'Leaf.'),
    @('content/source/22222222-2222-4222-8222-222222222222', 'Suppressed fixture source', 'Leaf.'))) {
  $fxPath = Join-Path $vault ($fx[0] + '.md')
  New-Item -ItemType Directory -Force (Split-Path -Parent $fxPath) | Out-Null
  [System.IO.File]::WriteAllText($fxPath, "---`ntitle: $($fx[1])`n---`n$($fx[2])`n", (New-Object System.Text.UTF8Encoding $false))
  $fxPath2 = Join-Path $vault2 ($fx[0] + '.md')
  New-Item -ItemType Directory -Force (Split-Path -Parent $fxPath2) | Out-Null
  [System.IO.File]::WriteAllText($fxPath2, "---`ntitle: $($fx[1])`n---`n$($fx[2])`n", (New-Object System.Text.UTF8Encoding $false))
}
. (Join-Path $PSScriptRoot 'evidence-gate.ps1')

$script:fail = 0
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @($evStage, $stage, $vault, $vault2) }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $evStage $name), $text, (New-Object System.Text.UTF8Encoding $false)) }

# -- the lab docker shim (as run-workspace-tests.ps1) -------------------------------------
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
# Positional only: a docker flag such as -t or -a must never bind to a parameter of this function.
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
function Dk { Lab-Docker 300 ([string[]]$args) }
# builds: the workbench's test gate renders PDFs; with other lab runs sharing the daemon it can pass 40 min
function DkLong { Lab-Docker 5400 ([string[]]$args) }

# the shim's own RED: each refused shape is refused before docker runs
$shimCases = @(
  @('run', '-p', '8080:8080', 'x'), @('run', '--network', 'ai-stack_app-net', 'x'), @('network', 'create', '--driver', 'macvlan', 'n'),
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
    $null = Dk run --rm --label $label --network $net --entrypoint node $viewerTag -e "fetch('$url').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
    if ($script:rc -eq 0) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}
function Build-At([string]$sha, [string]$tag, [string]$target, [string]$what) {
  # a pristine tree of OB1 at $sha (git archive): the RED images, never the working tree
  $tree = Join-Path $env:TEMP "$P-tree-$sha"
  if (-not (Test-Path $tree)) {
    New-Item -ItemType Directory -Force $tree | Out-Null
    $script:made.dirs += $tree
    $tar = Join-Path $env:TEMP "$P-$sha.tar"
    & git -C $ob1 archive --format=tar -o $tar $sha
    $tarExe = Join-Path $env:SystemRoot 'System32\tar.exe'; if (-not (Test-Path $tarExe)) { $tarExe = 'tar' }  # Git for Windows tar reads C: as a remote host
    & $tarExe -xf $tar -C $tree
    Remove-Item -Force $tar
  }
  $ctx = if ($what -eq 'workbench') { Join-Path $tree 'docker/workbench' } else { Join-Path $tree 'docker/wiki-viewer' }
  $args2 = @('build', '--label', $label, '--build-arg', "OB1_SHA=$sha", '--build-arg', 'WORKBENCH_TEST_GATE=skipped', '-t', $tag)
  if ($target) { $args2 += @('--target', $target) }
  if ($what -eq 'viewer') { $args2 += @('--build-context', "recipes=$(Join-Path $tree 'recipes')") }
  return DkLong @args2 $ctx
}

try {
  Write-Host "== rw-trail-doors-scope lab run  owner=$Id  net=$net  red=$([bool]$Red)  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check ($chain.Count -gt 20) "the chain stages $($chain.Count) migrations"

  Write-Host '[2] the internal network'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true

  Write-Host '[3] images'
  if ($Red) {
    $o = Build-At $BaseSha $wbTag '' 'workbench'; Save 'build-workbench-base.log' ($o -split "`n" | Select-Object -Last 40 | Out-String)
    Check ($script:rc -eq 0) "RED: $wbTag built from OB1 $BaseSha (gate skipped: a lab red-base image)"
    $script:made.images += $wbTag
    $o = Build-At $BaseSha $viewerTag '' 'viewer'; Save 'build-viewer-base.log' ($o -split "`n" | Select-Object -Last 40 | Out-String)
    Check ($script:rc -eq 0) "RED: $viewerTag built from OB1 $BaseSha"
    $script:made.images += $viewerTag
    $o = Build-At $BaseSha $wbTestTag 'test' 'workbench'; Save 'build-workbench-basetest.log' ($o -split "`n" | Select-Object -Last 30 | Out-String)
    Check ($script:rc -eq 0) "RED: $wbTestTag (the test stage of the BASE) built"
    $script:made.images += $wbTestTag
  } elseif ($Dev) {
    # development loop: the test stage with the gate skipped, built once; the working tree's src is mounted over it (never evidence)
    $have = (Dk images -q $wbTestTag | Out-String).Trim()
    if (-not $have) {
      $o = DkLong build --label $label --build-arg 'WORKBENCH_TEST_GATE=skipped' --build-arg "OB1_SHA=$sha" --target test -t $wbTestTag $wb; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 30 | Out-String)
      Check ($script:rc -eq 0) "$wbTestTag built (gate skipped: DEV)"
    } else { Pass "$wbTestTag reused (DEV)" }
    $wbTag = $wbTestTag
    $viewerTag = if ((Dk images -q 'openbrain-wiki-viewer:wt-rw-trail-doors-scope' | Out-String).Trim()) { 'openbrain-wiki-viewer:wt-rw-trail-doors-scope' } else { $null }
    if (-not $viewerTag) {
      $viewerTag = 'openbrain-wiki-viewer:wt-rw-trail-doors-scope'
      $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" --build-context "recipes=$(Join-Path $ob1 'recipes')" -t $viewerTag $viewerDir
      Check ($script:rc -eq 0) "$viewerTag built (DEV)"
    }
  } else {
    $gateArg = if ($Quick) { @('--build-arg', 'WORKBENCH_TEST_GATE=skipped') } else { @() }
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" @gateArg -t $wbTag $wb; Save 'build-workbench.log' ($o -split "`n" | Select-Object -Last 60 | Out-String)
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its test gate passed: src/contracts/ incl. every unit test)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" --build-context "recipes=$(Join-Path $ob1 'recipes')" -t $viewerTag $viewerDir
    Save 'build-viewer.log' ($o -split "`n" | Select-Object -Last 80 | Out-String)
    Check ($script:rc -eq 0) "$viewerTag built (its build gate: the renderer's node tests)"
    if ($script:rc -ne 0) { throw 'build viewer' }
    $script:made.images += $viewerTag
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" @gateArg --target test -t $wbTestTag $wb; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 30 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (the test stage of THIS tree) built"
    $script:made.images += $wbTestTag
  }

  Write-Host '[4] the lab'
  $db = "$P-db"
  if (-not (Run-Detached $db @('--network-alias', 'openbrain-db', '-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${stage}:/docker-entrypoint-initdb.d:ro", $PgImage,
      # rw-p3b-trust2 round 4: T7 records the plans of the verdict query the workbench ITSELF runs (auto_explain,
      # switched on by T7 for its own calls only; the log is read back with pg_read_file)
      'postgres', '-c', 'shared_preload_libraries=auto_explain', '-c', 'logging_collector=on', '-c', 'log_directory=log', '-c', 'log_filename=pg.log'))) { throw 'db' }
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $PSScriptRoot 'run-owner-slot.ps1'); Use-RunOwnerSlot $db $dockerDir
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  # rw-inlet-stamp (slot 470): fixtures.sql is legacy-shaped (an unowned idea thought); the LAB switches 470's guards off
  # around this load only and on again right after (the migration has no escape hatch)
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $stampState = "$(Dk exec $db psql -U postgres -d openbrain -X -A -t -c "SELECT CASE WHEN to_regclass('public.inlet_connections') IS NULL THEN 'absent' WHEN (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_inlet_stamp_thoughts', 'trg_inlet_stamp_sources') AND tgenabled = 'A') = 2 THEN 'on' ELSE 'off' END")".Trim()
  Check ($stampState -eq 'on' -or ($stampState -eq 'absent' -and @($chain | Where-Object { $_[1] -eq '470-init-inlet-stamp.sql' }).Count -eq 0)) "rw-inlet-stamp: slot 470's guards are PRESENT and ALWAYS-enabled again after the fixture load ($stampState; absent passes only on a chain without slot 470)"

  # the two worlds: the starting state (chain + fixtures) is copied BEFORE any service connects; openbrain_tpl is the pristine
  # template (a mutant run makes its own pair from it), openbrain_null is the null world the second workbench serves
  $null = Dk exec $db psql -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE openbrain_tpl TEMPLATE openbrain"
  Check ($script:rc -eq 0) 'the pristine template openbrain_tpl'
  $null = Dk exec $db psql -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE openbrain_null TEMPLATE openbrain_tpl"
  Check ($script:rc -eq 0) 'the null world openbrain_null'
  $ctMount = "${ct}:/ct:ro"
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '--entrypoint', 'deno', $wbTag, 'run', '--allow-net', '/ct/stub-embed.ts')
  $null = Run-Detached "$P-research" @('--network-alias', 'stub-research', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw",
      '-e', "STUB_CALLERS=workspace=workspace:$wsKey", '--entrypoint', 'deno', $wbTag, 'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research.ts')
  $null = Run-Detached "$P-proxy" @('--network-alias', 'stub-proxy', '-v', $ctMount, '--entrypoint', 'deno', $wbTag, 'run', '--allow-net', '/ct/stub-proxy.ts')
  # rw-rest-door-auth: the REST door as compose stands it up (slot 450: per-caller tokens, no anonymous role); a -Red
  # run's base images send no token, so it gets the old posture (anon = service_role, credentials stripped)
  . (Join-Path $PSScriptRoot 'rest-door-lab.ps1')
  $door = if ($Red) { Start-LabRestDoor -Db $db -Pw $pw -Legacy } else { Start-LabRestDoor -Db $db -Pw $pw }
  $viewerRestToken = if ($door.Tokens.ContainsKey('VIEWER')) { $door.Tokens['VIEWER'] } else { '' }
  $null = Run-Detached "$P-viewer" @('--network-alias', 'openbrain-wiki-viewer', '-e', 'OPEN_BRAIN_URL=http://openbrain-rest', '-e', "OPEN_BRAIN_REST_TOKEN=$viewerRestToken", '-e', 'WIKI_NAV_MIN_ROWS=0',
      '-e', 'WIKI_BUILDER=0', '-e', 'WIKI_DB_TCP=openbrain-db:5432', '-e', 'WIKI_DB_PROBE_MS=1000', '-e', 'WIKI_RECONCILE_INTERVAL_MS=5000',
      '-e', 'NODE_OPTIONS=--max-old-space-size=2048', '-e', 'WORKBENCH_URL=http://openbrain-workbench:8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "WIKI_VIEWER_ALLOWED_HOSTS=$P-viewer", '-v', "${vault}:/wiki:ro", $viewerTag)
  $wbArgs = @('--network-alias', 'openbrain-workbench', '-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', 'DB_USER=ob_app_memory', '-e', "DB_PASSWORD=$appPw", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'FETCH_PROXY_URL=http://stub-proxy:3128', '-e', "VIEWER_NAV_URL=http://$P-viewer:8082",
      '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub',
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
  $wbArgs += @('-e', "WORKSPACE_SERVICE_KEYS=svc=$svcKey")
  $wbArgs2 = @($wbArgs | ForEach-Object { if ($_ -eq "${vault}:/wiki") { "${vault2}:/wiki" } else { $_ } }) + @('-e', 'DB_NAME=openbrain_null')
  $null = Run-Detached "$P-wb" ($wbArgs + $srcMount + $wbEntry + @($wbTag) + $wbCmd)
  Check (Wait-Http "http://$P-wb:8000/health" 90) 'the workbench (world 1) is up'
  $wb2Args = @('--network-alias', 'openbrain-workbench-null') + @($wbArgs2 | Where-Object { $_ -ne 'openbrain-workbench' -and $_ -ne '--network-alias' }) 
  $null = Run-Detached "$P-wb2" ($wb2Args + $srcMount + $wbEntry + @($wbTag) + $wbCmd)
  Check (Wait-Http "http://$P-wb2:8000/health" 90) 'the workbench (the null world) is up'
  Check (Wait-Http "http://$P-viewer:8080/workspace/" 90) 'the viewer is up'

  # no migration: the diff adds no docker/init-*.sql or revert-*.sql
  $newSql = @(& git -C $ob1 diff --name-only $BaseSha -- 'docker/init-*.sql' 'docker/revert-*.sql' 'docker/docker-compose.yml')
  Check ($newSql.Count -eq 0) "no migration: the diff adds no docker/init-*.sql, revert-*.sql, nor edits the initdb chain ($($newSql -join ', '))"

  Write-Host '[5a] src/contracts/trail_doors_scope_integration_test.ts (THIS tree, against the two lab workbenches and the two worlds)'
  $testEnv = @('-e', "DOCS_TEST_BASE=http://$P-wb:8000", '-e', "DOCS_TEST_BASE2=http://$P-wb2:8000", '-e', "DOCS_TEST_KEY=$key", '-e', "CLEANUP_TEST_SERVICE_KEY=$svcKey",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    '-e', 'CONTRACT_TEST_DB2_NAME=openbrain_null', '-e', 'CONTRACT_TEST_APP_USER=ob_app_memory', '-e', "CONTRACT_TEST_APP_PASSWORD=$appPw")
  $redMount = @(); $noCheck = @()
  $tfiles = @($TestFiles -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  if ($Red) { $redMount = @($tfiles | ForEach-Object { @('-v', "$(Join-Path $wb "src/contracts/$_"):/app/src/contracts/$($_):ro") }); $noCheck = @('--no-check') }
  $denoArgs = @('deno', 'test') + $noCheck + @('--allow-net', '--allow-env', '--allow-read', '--allow-write') + @($tfiles | ForEach-Object { "src/contracts/$_" })
  $o = Lab-Docker 2400 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${vault}:/vault") + $testEnv + $srcMount + $redMount + @($wbTestTag) + $denoArgs)
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save 'doors-scope-full.log' $clean
  if ($Dev) { [System.IO.File]::WriteAllText((Join-Path $env:TEMP 'doors-last-full.log'), $clean) }
  Save 'doors-scope.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||passed|failed|^error|AssertionError|Values are not equal|\[Diff\]|^\s+[-+] ' } | Select-Object -First 240) -join "`n")
  $lines = @(($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' })
  foreach ($l in $lines) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Red) {
    $nFail = if ($sum.Success) { [int]$sum.Groups[3].Value } else { -1 }
    $failed = @($lines | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -split ' \.\.\. ')[0].Trim() })
    Save 'red-failed-cases.txt' ($failed -join "`n")
    $must = @('TM A:', 'TM admin', 'TM default subject', 'TM service', 'TM anonymous', "TM A's own severed events", "TM A's own severed session", "TM the 'unlinked'", 'DS A:', 'DS admin', 'DS default subject', 'DS service', 'DS anonymous', "DS the timeline's", 'DS a caller whose scoped', 'DS evidenceOnly', 'HT the HTTP doors', 'HT GET trail', 'ST no read door')
    # not expected red on the base: 'TM B, signed in' and 'TM read-time only' (the owner always read its own; nothing is rewritten), 'DS a source nothing holds' and 'DS no caller argument' (the stored state)
    if ($RedMust) { $must = @($RedMust -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
    $notRed = @($must | Where-Object { $m = $_; -not (@($failed | Where-Object { $_.StartsWith($m) }).Count) })
    Check ($notRed.Count -eq 0) "RED: every case about the new behaviour FAILED on the base ($($must.Count - $notRed.Count) of $($must.Count); $nFail failed$(if ($notRed.Count) { '; not failed: ' + ($notRed -join ', ') }))"
  } else {
    Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0) "trail_doors_scope_integration_test.ts, every case ok ($($sum.Value))"
  }
  if (-not $sum.Success -or [int]$sum.Groups[3].Value -gt 0) { Save 'doors-scope-tail.log' (($clean -split "`n" | Select-Object -Last 120) -join "`n") }

  # the mutants: each applied to a COPY of src (one line each), the in-process cases run against it in a fresh pair of databases
  # V7 landing fix round 1: a mutant is judged only against a GREEN in-process baseline. Against a red one every mutant "dies" of the cases that are
  # already red (attempt 1 of the V7 landing reported "killed 29 of 29" over 9 red cases), which proves nothing: refuse, say so, judge none.
  $baseGreen = ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0)
  if ($Mutants -and -not $Red -and -not $baseGreen) {
    Fail "INVALID: the mutants were NOT judged - the in-process baseline is red ($($sum.Value)); a kill against a red baseline proves nothing"
    Save 'mutants-summary.txt' 'INVALID: baseline red, no mutant judged'
  }
  if ($Mutants -and -not $Red -and $baseGreen) {
    $mut = Get-Content -Raw (Join-Path $ct 'trail-doors-scope-mutants.json') | ConvertFrom-Json
    $want = if ($Mutants -eq 'all') { @($mut | ForEach-Object { $_.name }) } else { @($Mutants -split ',' | ForEach-Object { $_.Trim() }) }
    $killed = 0; $survived = @()
    foreach ($m in @($mut | Where-Object { $want -contains $_.name })) {
      $mdir = Join-Path $env:TEMP "$P-mut-$($m.name)"; $script:made.dirs += $mdir
      Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $mdir 'src')
      $applied = $true
      foreach ($e in $m.edits) {
        $f = Join-Path $mdir ('src/' + $e.file)
        $text = [System.IO.File]::ReadAllText($f)
        $n = ([regex]::Matches($text, [regex]::Escape($e.find))).Count
        if ($n -ne 1) { Fail "mutant $($m.name): '$($e.find)' occurs $n times in $($e.file)"; $applied = $false; break }
        [System.IO.File]::WriteAllText($f, $text.Replace($e.find, $e.replace), (New-Object System.Text.UTF8Encoding $false))
      }
      if (-not $applied) { continue }
      $d1 = ('m_' + ($m.name -replace '[^A-Za-z0-9]', '') + '_1').ToLower(); $d2 = ('m_' + ($m.name -replace '[^A-Za-z0-9]', '') + '_2').ToLower()
      foreach ($d in @($d1, $d2)) { $null = Dk exec $db psql -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE $d TEMPLATE openbrain_tpl" }
      $menv = @($testEnv | ForEach-Object { if ($_ -eq 'CONTRACT_TEST_DB2_NAME=openbrain_null') { "CONTRACT_TEST_DB2_NAME=$d2" } else { $_ } }) + @('-e', "CONTRACT_TEST_DB1_NAME=$d1")
      $mo = Lab-Docker 1500 (@('run', '--rm', '--label', $label, '--network', $net) + $menv + @('-v', "$(Join-Path $mdir 'src'):/app/src:ro", $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--filter', '/^([^H]|H[^T])/', 'src/contracts/trail_doors_scope_integration_test.ts'))
      $mclean = ($mo -replace '\x1b\[[0-9;]*m', '')
      $msum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($mclean)
      $mfailed = @(($mclean -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -split ' \.\.\. ')[0].Trim() })
      Save "mutant-$($m.name).log" (($mfailed -join "`n") + "`n" + $msum.Value)
      if ($Dev) { [System.IO.File]::WriteAllText((Join-Path $env:TEMP "doors-mutant-$($m.name).log"), $mclean) }
      if ($msum.Success -and [int]$msum.Groups[3].Value -gt 0) { $killed++; Pass "mutant $($m.name) ($($m.what)) KILLED by $($mfailed.Count) case(s): $(($mfailed | Select-Object -First 3) -join ' | ')" }
      else { $survived += $m.name; Fail "mutant $($m.name) ($($m.what)) SURVIVED: $($msum.Value)" }
    }
    Save 'mutants-summary.txt' "killed $killed of $(@($mut | Where-Object { $want -contains $_.name }).Count); survived: $($survived -join ', ')"
  }

  if (-not $SkipSweep) {
    foreach ($walk in @('on', 'off')) {
      if ($walk -eq 'off') {
        $null = Dk rm -f "$P-wb"
        $restart = $wbArgs + @('-e', 'WORKSPACE_RESPONSE_WALK=off', $wbTag)
        $null = Dk run -d --name "$P-wb" --label $label --network $net @restart
        Check (($script:rc -eq 0) -and (Wait-Http "http://$P-wb:8000/health" 90)) 'the workbench restarted with the response walk off'
      }
      Write-Host "[5b] the route-wide isolation sweep (as user A, every registered route, both doors; response walk $walk)"
      $o = Lab-Docker 1800 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${vault}:/vault",
        '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro",
        '-e', "SWEEP_BASE=http://$P-wb:8000", '-e', "SWEEP_VIEWER=http://$P-viewer:8080", '-e', "DOCS_TEST_KEY=$key", '-e', 'DOCS_TEST_VAULT=/vault',
        '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
        '-e', "DB_HOST=$db", '-e', 'DB_USER=postgres', '-e', "DB_PASSWORD=$pw", '-e', 'WIKI_GIT_DIR=/vault', '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
        $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-run', 'src/documents/isolation_sweep_test.ts')
      $clean = ($o -replace '\x1b\[[0-9;]*m', '')
      Save "isolation-sweep-walk-$walk.log" ((($clean -split "`n") | Where-Object { $_ -match '^sweep:|HIT |\.\.\. (ok|FAILED)|^(ok|FAILED) \||error:' }) -join "`n")
      foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^sweep:|HIT ' } | Select-Object -First 60) { Write-Host "    $l" }
      $trustHits = @(($clean -split "`n") | Where-Object { $_ -match 'HIT .*(/cleanup/)' }).Count
      $sw = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
      Check ($trustHits -eq 0) "the sweep finds nothing of B's on the cleanup routes, response walk $walk ($trustHits hits)"
      if (-not $Red) { Check ($sw.Success -and $sw.Groups[1].Value -eq 'ok' -and [int]$sw.Groups[3].Value -eq 0 -and $clean -match 'sweep: \d+ routes') "the route-wide isolation sweep, response walk $walk ($($sw.Value))" }
    }
  }
  Save 'workbench.log' ((Dk logs --tail 120 "$P-wb") -replace [regex]::Escape($key), '<key>')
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
    $leftImg = @($script:made.images | Where-Object { (Dk image inspect $_ 2>$null) -and $script:rc -eq 0 })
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

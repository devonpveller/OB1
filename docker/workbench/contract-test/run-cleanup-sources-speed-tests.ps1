# run-cleanup-sources-speed-tests.ps1 - the disposable lab run for rw-cleanup-sources-speed: GET contract/cleanup/sources does work that
# does not grow with the number of sources set aside, and answers what the per-row path answered (src/contracts/cleanup_sources_speed_integration_test.ts).
# The repository code runs IN PROCESS over a lab database as the workbench's own role (ob_app_memory); no workbench or viewer is started, so the
# lab is one database container and one test container on one internal network. The test image is the workbench's `app` stage (Deno and its
# dependency cache; NO test gate - the full gate runs in the room and cleanup labs), with the source tree mounted read-only over /app/src.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-cleanup-sources-speed-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>]
#       [-Trees 'green=<path to a src tree>;red=<path>;m1=<path>'] [-Expect 'green=pass;red=fail']
#
# -Trees: one run per entry, each against a fresh database copied from the loaded template (so each run sees only its own 312 sources). The
# default is the working tree's src as 'green'. A RED run points at a tree whose repo/cleanup.ts is the base's; a mutant run at a copy of src with
# one mutation (contract-test/cleanup-sources-speed-mutants.json, applied by the caller). -Expect says what each run must do (pass | fail).
# -PerPlan 1 -Filter '/^T /' plants 13 sources instead of 312 and runs only the timing case (the sweep's scale: a handful of rows at limit=500).
# -Red adds the run 'red': the working tree's src with repo/cleanup.ts and repo/derived_unlinked.ts as they were at -BaseSha (4c0b452c, the per-row
# path); the cases about bounded work must FAIL there. -Mutants <json> (contract-test/cleanup-sources-speed-mutants.json, or 'all') adds one run per
# mutant: a copy of src with ONE mutation applied (its `find` must occur exactly once); each must make a case FAIL.
# The lab shim as run-cleanup-scope-tests.ps1: refused published ports, networks other than this run's, a non --internal network, macvlan,
# 192.168.x, ai-stack_* / open-brain_* names, :local images, docker compose, build tags other than :wt-<id>[-suffix]. Exit 0 = every expectation met.
param(
  [string]$Id = 'wt-rw-cleanup-sources-speed',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$Trees = '',
  [string]$Expect = '',
  [switch]$Red,
  [string]$BaseSha = '4c0b452c',
  [string]$Mutants = '',
  [int]$PerPlan = 0,
  [string]$Filter = '',
  [string]$MutantFilter = '/^((E|K)  |pool close)/',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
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
$short = ($Id -replace '^wt-', '')
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwss-$rand"
$net = "$P-net"
$appTag = "openbrain-workbench-app:wt-$short"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
New-Item -ItemType Directory -Force $Evidence | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$runs = @()
if ($Trees) { foreach ($t in ($Trees -split ';')) { if ($t) { $k, $v = $t -split '=', 2; $runs += , @($k, $v) } } } else { $runs += , @('green', (Join-Path $wb 'src')) }
$expectOf = @{}
if ($Expect) { foreach ($t in ($Expect -split ';')) { if ($t) { $k, $v = $t -split '=', 2; $expectOf[$k] = $v } } }

$script:fail = 0
$treesDir = Join-Path $env:TEMP "$P-trees"
function New-Tree([string]$name) { $d = Join-Path $treesDir $name; New-Item -ItemType Directory -Force $d | Out-Null; Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $d 'src'); return (Join-Path $d 'src') }
$ob1root = Split-Path -Parent $dockerDir
if ($Red) {
  $t = New-Tree 'red'
  foreach ($f in @('repo/cleanup.ts', 'repo/derived_unlinked.ts')) {
    $txt = (& git -C $ob1root show "${BaseSha}:docker/workbench/src/contracts/$f") -join "`n"
    [System.IO.File]::WriteAllText((Join-Path $t "contracts/$f"), $txt + "`n", (New-Object System.Text.UTF8Encoding $false))
  }
  $runs += , @('red', $t); $expectOf['red'] = 'fail'
}
$mutantIds = @()
if ($Mutants) {
  $mj = Get-Content -Raw (Join-Path $ct 'cleanup-sources-speed-mutants.json') | ConvertFrom-Json
  foreach ($m in $mj.mutants) {
    if ($Mutants -ne 'all' -and (($Mutants -split ',') -notcontains $m.id)) { continue }
    $t = New-Tree $m.id
    $f = Join-Path $t $m.file
    $txt = [System.IO.File]::ReadAllText($f)
    $cnt = ([regex]::Matches($txt, [regex]::Escape($m.find))).Count
    if ($cnt -ne 1) { Write-Host "  FAIL  mutant $($m.id): its find text occurs $cnt times (must be exactly 1)"; $script:fail++; continue }
    [System.IO.File]::WriteAllText($f, $txt.Replace($m.find, $m.replace), (New-Object System.Text.UTF8Encoding $false))
    $runs += , @($m.id, $t); $expectOf[$m.id] = 'fail'; $mutantIds += $m.id
  }
}
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @($stage, $treesDir) }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }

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
  if (-not $p.WaitForExit($TimeoutSec * 1000)) { try { $p.Kill() } catch { }; $script:rc = 124; return "TIMEOUT after ${TimeoutSec}s" }
  $p.WaitForExit()
  $script:rc = $p.ExitCode
  return (($out.Result + $err.Result) -replace "`r", '').TrimEnd()
}
function Dk { Lab-Docker 300 ([string[]]$args) }
function DkLong { Lab-Docker 3600 ([string[]]$args) }
$shimCases = @(@('run', '-p', '8080:8080', 'x'), @('run', '--network', 'ai-stack_app-net', 'x'), @('network', 'create', 'n'), @('run', 'openbrain-workbench:local'), @('compose', 'up'), @('build', '-t', 'openbrain-workbench:local', '.'))
$shimRefused = @($shimCases | Where-Object { Test-LabDockerArgs $_ }).Count
Check ($shimRefused -eq $shimCases.Count) "the lab docker shim refuses every forbidden shape ($shimRefused / $($shimCases.Count))"
function LocalSnapshot { (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim() -split "`n" | Sort-Object }
$localBefore = LocalSnapshot

try {
  Write-Host "== rw-cleanup-sources-speed lab run  owner=$Id  net=$net  runs=$(($runs | ForEach-Object { $_[0] }) -join ',')"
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

  Write-Host '[3] the test image (the workbench app stage: Deno + dependency cache)'
  $o = DkLong build --label $label --target app -t $appTag $wb
  $o -split "`n" | Select-Object -Last 15 | Set-Content (Join-Path $Evidence 'build-app.log')
  Check ($script:rc -eq 0) "$appTag built"
  if ($script:rc -ne 0) { throw 'build' }
  $script:made.images += $appTag

  Write-Host '[4] the database'
  $db = "$P-db"
  $o = Dk run -d --name $db --label $label --network $net --network-alias openbrain-db -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage postgres -c track_functions=all
  if ($script:rc -ne 0) { Fail "db did not start: $o"; throw 'db' }
  $script:made.containers += $db
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $PSScriptRoot 'run-owner-slot.ps1'); Use-RunOwnerSlot $db $dockerDir
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"

  $n = 0
  foreach ($r in $runs) {
    $n++; $name = $r[0]; $src = $r[1]
    $dbn = "run$n"
    Write-Host "[5.$n] run '$name' against $src"
    $null = Dk exec $db psql -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE $dbn TEMPLATE openbrain"
    Check ($script:rc -eq 0) "database $dbn copied from the loaded template"
    $o = Lab-Docker 1500 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${src}:/app/src:ro",
      '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', "CONTRACT_TEST_DB_NAME=$dbn", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
      '-e', 'SSPEED_EXPLAIN=1', '-e', "SSPEED_PER_PLAN=$(if ($PerPlan -gt 0) { $PerPlan } else { 24 })", '-e', 'CONTRACT_TEST_APP_USER=ob_app_memory', '-e', "CONTRACT_TEST_APP_PASSWORD=$appPw",
      $appTag) + @('deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write') + $(if ($mutantIds -contains $name) { @('--filter', $MutantFilter) } elseif ($Filter) { @('--filter', $Filter) } else { @() }) + @('src/contracts/cleanup_sources_speed_integration_test.ts'))
    $clean = ($o -replace '\x1b\[[0-9;]*m', '').Replace($appPw, '<pw>').Replace($pw, '<pw>')
    $clean | Set-Content (Join-Path $Evidence "$name.log")
    $lines = @(($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^[QT] |passed|failed|error:|Values are not equal|differs|\[Diff\]|^\s+[-+] ' } | Select-Object -First 70)
    foreach ($l in $lines) { Write-Host "    $l" }
    $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
    $want = if ($expectOf.ContainsKey($name)) { $expectOf[$name] } else { 'pass' }
    if ($want -eq 'pass') {
      Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0) "run '$name': every case passed ($($sum.Value))"
    } else {
      Check ($sum.Success -and [int]$sum.Groups[3].Value -gt 0) "run '$name': expected RED, and cases failed ($($sum.Value))"
    }
  }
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
  $localAfter = LocalSnapshot
  Check ((($localBefore -join "`n") -eq ($localAfter -join "`n"))) 'no :local image changed'
  foreach ($d in $script:made.dirs) { if (Test-Path $d) { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue } }
  Write-Host "  evidence: $Evidence"
}
Write-Host "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASSED' })"
exit $(if ($script:fail) { 1 } else { 0 })

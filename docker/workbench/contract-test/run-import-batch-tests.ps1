# run-import-batch-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-import-batch-api: many links and many
# files at once (POST /workbench/intake/batch, /batch/files), the batch record (slot 794), the Library-only landing and "who sees it",
# against a real workbench (logging in as ob_workbench), database, stub search gate, stub target site, stub D15 scorer and stub extractor.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-import-batch-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>]
#     [-Red] [-BaseSha <sha>] [-Prebuilt] [-KeepImages] [-Mutant <name>]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16);
# -Evidence must be absent or empty. -Red runs THIS tree's integration test against a workbench built from -BaseSha (the V5 tree this item
# builds on): every case must FAIL there (the chain is this tree's, so the tables exist; the base workbench has no routes over them).
# -Prebuilt uses images already built under this run's :wt-<id> tags (so a plane lease is held only while the lab runs).
# -Mutant <name> mounts ONE mutated source file over the lab workbench (no build) and runs the integration test: it must FAIL. The mutants
# are listed in contract-test/import-batch-mutants.txt; the unit-level ones are run by run-import-batch-mutants.ps1.
#
# LAB DOCKER SHIM (as run-uploads-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network other
# than this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x address, any
# ai-stack_* / open-brain_* name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix]. Everything is labelled
# ai-stack.harness.owner=<Id> and removed at the end; the run checks nothing labelled <Id> is left and no :local image changed.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (the 794 slot included) and a second chain that stops before 794
#   2. one internal network on the pinned /24; 3. builds openbrain-workbench:wt-<id> (its build test gate runs src/batch/) and its test stage
#   4. the lab: database (chain + fixtures.sql; the workbench as ob_workbench), stub embedder, stub research service (the D15 scorer: a URL
#      holding score=high clears the floor), stub extractor, stub target site and stub search gate, PostgREST + the OB1 rest Caddy, ONE
#      workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub
#   5a. the integration test (src/batch/import_batch_integration_test.ts B1-B10)
#   5b. what the workbench logged names no planted marker (the only-me page text)
#   5c. slot 794: check PASS; the TWO-cycle rehearsal on a database whose chain stops before 794 (the true pre-794 schema), with a
#       non-batch import job and a batch's rows planted: forward, forward again, revert, revert again, forward, revert, forward, revert -
#       every schema dump (with grants) compared, the non-batch job kept, the batch rows discarded
#   5d. Dredd over the four batch operations (the hooks seed the by-id read and build the multipart body)
#   6. the evidence gate, then teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red: every case FAILED).
param(
  [string]$Id = 'wt-rwr-import-batch-api',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseSha = '73e0c92f',
  [string]$Mutant = '',
  [int]$RedMin = 8,   # -Red: how many override cases must fail on the base (rw-override-pool-fix runs it against 6d2fb269 with the cases that are red there)
  [switch]$Red,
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
$short = ($Id -replace '^wt-', '')
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwibx-$rand"
$net = "$P-net"
$nodeTag = 'node:22-slim'  # the viewer's runtime family; present locally (the lab pulls nothing)
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
if ($Red) { $wbTag = "openbrain-workbench:wt-$short-base" }
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$svcKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$wsKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$gateKey = -join ((48..57 + 97..102) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
$evStage = Join-Path $env:TEMP "$P-evstage"; New-Item -ItemType Directory -Force $evStage | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$stage0 = Join-Path $env:TEMP "$P-initdb-pre794"
$stage1 = Join-Path $env:TEMP "$P-initdb-pre799"
$stage2 = Join-Path $env:TEMP "$P-initdb-pre806"
$ovMutant = $Mutant -like 'lab-ov*'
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
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @($evStage, $stage, $stage0, $stage1, $stage2, $vault) }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) {
  $t = $text -replace [regex]::Escape($key), '<key>' -replace [regex]::Escape($wsKey), '<ws-key>' -replace [regex]::Escape($svcKey), '<svc-key>'
  [System.IO.File]::WriteAllText((Join-Path $evStage $name), $t, (New-Object System.Text.UTF8Encoding $false))
}

# -- the lab docker shim (as run-inlets-tests.ps1) ------------------------------------------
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
function Dk { Lab-Docker 300 ([string[]]$args) }
function DkLong { Lab-Docker 14400 ([string[]]$args) }

$shimCases = @(
  @('run', '-p', '8080:8080', 'x'), @('run', '--network', 'ai-stack_llm-net', 'x'), @('network', 'create', '--driver', 'macvlan', 'n'),
  @('network', 'create', 'n'), @('run', 'openbrain-workbench:local'), @('run', '-e', 'X=192.168.1.20', 'x'), @('compose', 'up'),
  @('build', '-t', 'openbrain-workbench:local', '.'), @('run', '--publish=1:1', 'x'), @('run', '-v', 'open-brain_openbrain-uploads:/uploads', 'x'))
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
function Start-Db([string]$name, [string]$dir, [string]$alias) {
  $a = @('-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${dir}:/docker-entrypoint-initdb.d:ro", $PgImage)
  if ($alias) { $a = @('--network-alias', $alias) + $a }
  if (-not (Run-Detached $name $a)) { return $false }
  for ($i = 0; $i -lt 200; $i++) { if ((Dk logs $name) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $name pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  return $true
}


# builds hold one slot of the harness 'build' lease class (lab-throughput.ps1; OB1_LAB_BUILD_LEASE=off is never set)
. (Join-Path $ct 'lab-throughput.ps1')
# the lab mutants: contract-test/import-batch-mutants.txt, the rows named lab-* (name, file, text, replacement, killed by; tab separated).
# A src/ file is mounted over the lab workbench (no build); an init-*.sql file is changed in the STAGED initdb copy before the database starts.
# decoded by import-batch-lab-mutants.ps1 (a two-character backslash-n is a newline; shared with check-import-batch-lab-mutants.ps1)
. (Join-Path $PSScriptRoot 'import-batch-lab-mutants.ps1')
$labMutants = Read-LabMutants (Join-Path $PSScriptRoot 'import-batch-mutants.txt')
$mutFile = $null
if ($Mutant) {
  if (-not $labMutants.ContainsKey($Mutant)) { Write-Host "REFUSED: unknown lab mutant '$Mutant' ($($labMutants.Keys -join ', '))"; exit 2 }
  $m = $labMutants[$Mutant]
  $orig = Get-Content -Raw $(if ($m.file -like 'src/*') { Join-Path $wb $m.file } else { Join-Path $dockerDir $m.file })
  $origN = $orig -replace "`r`n", "`n"
  if (-not $origN.Contains($m.from)) { Write-Host "REFUSED: mutant $Mutant does not apply to $($m.file)"; exit 2 }
  if ($m.file -like 'src/*') {
    $mutFile = Join-Path $env:TEMP "$P-mutant-$Mutant.ts"
    [System.IO.File]::WriteAllText($mutFile, $origN.Replace($m.from, $m.to), (New-Object System.Text.UTF8Encoding $false))
  }
  Write-Host "MUTANT $Mutant : $($m.file)"
}

try {
  Write-Host "== rwr-import-batch-api lab run  owner=$Id  net=$net  red=$([bool]$Red)  mutant=$Mutant  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  New-Item -ItemType Directory -Force $stage0 | Out-Null
  New-Item -ItemType Directory -Force $stage1 | Out-Null
  New-Item -ItemType Directory -Force $stage2 | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) {
    Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1])
    if ($m[1] -ne '794-init-import-batch.sql' -and $m[1] -ne '799-init-file-score.sql' -and $m[1] -ne '806-init-import-override.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage0 $m[1]) }
    if ($m[1] -ne '799-init-file-score.sql' -and $m[1] -ne '806-init-import-override.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage1 $m[1]) }
    if ($m[1] -ne '806-init-import-override.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage2 $m[1]) }
  }
  if ($Mutant -and $labMutants[$Mutant].file -like 'init-*') {
    $sf = Join-Path $stage $(if ($labMutants[$Mutant].file -eq 'init-file-score.sql') { '799-init-file-score.sql' } elseif ($labMutants[$Mutant].file -eq 'init-import-override.sql') { '806-init-import-override.sql' } else { '794-init-import-batch.sql' })
    $t = (Get-Content -Raw $sf) -replace "`r`n", "`n"
    [System.IO.File]::WriteAllText($sf, $t.Replace($labMutants[$Mutant].from, $labMutants[$Mutant].to), (New-Object System.Text.UTF8Encoding $false))
    Write-Host "  the staged 794 init carries the mutant"
  }
  Check (@($chain | Where-Object { $_[1] -eq '799-init-file-score.sql' }).Count -eq 1) 'the chain mounts 799-init-file-score.sql once'
  Check (([array]::IndexOf(@($chain | ForEach-Object { $_[1] }), '799-init-file-score.sql')) -gt ([array]::IndexOf(@($chain | ForEach-Object { $_[1] }), '794-init-import-batch.sql'))) 'and 799 runs after 794'
  Check (@($chain | Where-Object { $_[1] -eq '806-init-import-override.sql' }).Count -eq 1) 'the chain mounts 806-init-import-override.sql once'
  Check (([array]::IndexOf(@($chain | ForEach-Object { $_[1] }), '806-init-import-override.sql')) -gt ([array]::IndexOf(@($chain | ForEach-Object { $_[1] }), '799-init-file-score.sql'))) 'and 806 runs after 799'
  Check (@($chain | Where-Object { $_[1] -eq '794-init-import-batch.sql' }).Count -eq 1) "the chain mounts 794-init-import-batch.sql ($($chain.Count) migrations)"
  $order = @($chain | ForEach-Object { $_[1] })
  foreach ($dep in @('360-init-intake-queue.sql', '480-init-owner-private-view.sql', '610-init-upload-sessions.sql')) {
    Check (([array]::IndexOf($order, '794-init-import-batch.sql')) -gt ([array]::IndexOf($order, $dep))) "and 794 runs after $dep"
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
  } elseif ($Red) {
    $tree = Join-Path $env:TEMP "$P-tree-$BaseSha"
    New-Item -ItemType Directory -Force $tree | Out-Null
    $script:made.dirs += $tree
    $tar = Join-Path $env:TEMP "$P-$BaseSha.tar"
    & git -C $ob1 archive --format=tar -o $tar $BaseSha
    & (Get-LabTar) -xf $tar -C $tree
    Remove-Item -Force $tar
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$BaseSha" --build-arg WORKBENCH_TEST_GATE=skipped -t $wbTag (Join-Path $tree 'docker/workbench') }; Save 'build-workbench-base.log' ($o -split "`n" | Select-Object -Last 40 | Out-String)
    Check ($script:rc -eq 0) "RED: $wbTag built from OB1 $BaseSha"
    $script:made.images += $wbTag
  } else {
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" -t $wbTag $wb }
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'batch|ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed, src/batch/ included)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
  }
  $null = Dk image inspect $wbTestTag
  $haveTest = ($script:rc -eq 0)
  if (-not $Prebuilt -and -not ($Red -and $haveTest)) {
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" --target test -t $wbTestTag $wb }; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 20 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (this tree's test stage) built"
    $script:made.images += $wbTestTag
  }

  Write-Host '[4] the lab'
  $db = "$P-db"
  if (-not (Start-Db $db $stage 'openbrain-db')) { throw 'db' }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  $tx = (Dk exec $db psql -U postgres -d openbrain -tAc "select to_regclass('public.import_batches') is not null and to_regclass('public.import_batch_items') is not null and to_regclass('public.library_private_items') is not null").Trim()
  Check ($tx -eq 't') 'slot 794 ran: the three tables exist'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $PSScriptRoot 'run-owner-slot.ps1'); Use-RunOwnerSlot $db $dockerDir
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  . (Join-Path $ct 'ob-workbench-role.ps1')
  $wbr = Use-ObWorkbenchRole $appPw
  Check ($wbr.role -eq 'ob_workbench') 'the workbench logs in as ob_workbench, as compose does (slot 480)'
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"

  $ctMount = "${ct}:/ct:ro"
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-embed.ts')
  $null = Run-Detached "$P-research" @('--network-alias', 'stub-research', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw",
      '-e', "STUB_CALLERS=workspace=workspace:$wsKey", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research.ts')
  $null = Run-Detached "$P-extract" @('--network-alias', 'stub-extract', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-extract.ts')
  $null = Run-Detached "$P-target" @('--network-alias', 'stub-target', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-target.ts')
  $null = Run-Detached "$P-gate" @('--network-alias', 'stub-gate', '-v', $ctMount, '-e', "STUB_GATE_KEY=$gateKey", '-e', 'STUB_GATE_ALLOW=stub-target:8080',
      '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '/ct/stub-gate.ts')
  $null = Run-Detached "$P-postgrest" @('--network-alias', 'openbrain-postgrest', '-e', "PGRST_DB_URI=postgres://postgres:$pw@openbrain-db:5432/openbrain",
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_DB_POOL=4', '-e', 'PGRST_SERVER_PORT=3000', $PgrstImage)
  $null = Run-Detached "$P-rest" @('--network-alias', 'openbrain-rest', '-v', "$(Join-Path $dockerDir 'Caddyfile'):/etc/caddy/Caddyfile:ro", $CaddyImage)
  $wbArgs = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbr.role)", '-e', "DB_PASSWORD=$($wbr.pw)", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://stub-extract:8000', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'RESEARCH_SCORER_URL=http://stub-research:8000', '-e', "RESEARCH_SCORER_KEY=$wsKey",
      '-e', 'WORKBENCH_GATE_URL=http://stub-gate:8080', '-e', "WORKBENCH_GATE_KEY=$gateKey",
      '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', "WORKSPACE_SERVICE_KEYS=svc=$svcKey", '-e', 'UPLOAD_DIR=/tmp/uploads',
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
  if ($mutFile) {
    $mfile = $labMutants[$Mutant].file
    $wbArgs += @('-v', "${mutFile}:/app/${mfile}:ro")
  }
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up"

  if (-not $Red -and -not $ovMutant) {
  Write-Host '[5a] the integration test (B1-B10, F1-F9)'
  # the working tree's test file is mounted over the image's copy, so a test-only change needs no rebuild (a landing builds the committed tree)
  $o = Lab-Docker 1800 @('run', '--rm', '--label', $label, '--network', $net, '-v', "$(Join-Path $wb 'src/batch/import_batch_integration_test.ts'):/app/src/batch/import_batch_integration_test.ts:ro",
    '-e', "IBX_TEST_BASE=http://$P-wb:8000", '-e', "IBX_TEST_KEY=$key", '-e', "IBX_TEST_SERVICE_KEY=$svcKey",
    '-e', 'IBX_TEST_TARGET=http://stub-target:8080', '-e', 'IBX_TEST_GATE=http://stub-gate:8080', '-e', 'IBX_TEST_RESEARCH=http://stub-research:8000',
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', 'src/batch/import_batch_integration_test.ts')
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save 'import-batch-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^[BF]\d|error:|Assertion|=> ' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^B5:' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Red -or $Mutant) { Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 1) "$(if ($Red) { "RED: the cases fail on the base $BaseSha" } else { "MUTANT $Mutant is killed" }) ($($sum.Value))" }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 10) "the integration test ($($sum.Value))" }
  }

  if (-not $Mutant -or $ovMutant) {
    Write-Host '[5e] the override integration test (O0-O9, src/batch/override_integration_test.ts): a SIGN-IN workbench (forward-auth), uploader A, user B, admin C, the service key, the default subject, anonymous'
    $door = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
    $faSecret = -join ((48..57 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
    $faIssuer = 'https://authentik.lab.invalid/application/o/import-override/'; $faClient = "ov-client-$rand"
    $wbs = "$P-wbs"
    $wbsArgs = @()
    for ($i = 0; $i -lt $wbArgs.Count; $i++) {
      if ($wbArgs[$i] -eq '-e' -and $wbArgs[$i + 1] -like 'WORKSPACE_IDENTITY_HEADER=*') { $i++; continue }
      $wbsArgs += $wbArgs[$i]
    }
    $wbsArgs += @('-e', "WORKSPACE_DOOR_KEY=$door", '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$faIssuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient",
      '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret", '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=research-admins', '-e', "WORKSPACE_DEFAULT_SUB=ovdefault-$rand")
    $null = Run-Detached $wbs (@('--network-alias', $wbs) + $wbsArgs + @($wbTag))
    $sUp = Wait-Http "http://${wbs}:8000/health" 90
    Check $sUp "$wbs (sign-in, forward-auth, the same database and stubs) is up"
    if ($sUp) {
      $o = Lab-Docker 1800 @('run', '--rm', '--label', $label, '--network', $net, '-v', "$(Join-Path $wb 'src/batch/override_integration_test.ts'):/app/src/batch/override_integration_test.ts:ro",
        '-e', "OVR_WB=http://${wbs}:8000", '-e', "OVR_DOOR=$door", '-e', "OVR_SVC=$svcKey", '-e', "OVR_PLAIN=http://$P-wb:8000", '-e', "OVR_PLAIN_KEY=$key",
        '-e', "OVR_FA_ISSUER=$faIssuer", '-e', "OVR_FA_CLIENT=$faClient", '-e', "OVR_FA_SECRET=$faSecret",
        '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
        $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', 'src/batch/override_integration_test.ts')
      $clean = ($o -replace '\x1b\[[0-9;]*m', '')
      foreach ($x in @($key, $door, $svcKey, $wsKey, $faSecret)) { $clean = $clean -replace [regex]::Escape($x), '<redacted>' }
      Save 'override-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^O\d|error:|Assertion|=> ' }) -join "`n")
      foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
      $osum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
      if ($Red) { Check ($osum.Success -and [int]$osum.Groups[3].Value -ge $RedMin) "RED: the override cases fail on the base $BaseSha ($($osum.Value))" }
      elseif ($ovMutant) { Check ($osum.Success -and [int]$osum.Groups[3].Value -ge 1) "MUTANT $Mutant is killed ($($osum.Value))" }
      else { Check ($osum.Success -and $osum.Groups[1].Value -eq 'ok' -and [int]$osum.Groups[3].Value -eq 0 -and [int]$osum.Groups[2].Value -ge 10) "the override integration test ($($osum.Value))" }
      if (-not $Red -and -not $Mutant) {
        $slog = Dk logs --tail 4000 $wbs
        Save 'workbench-signin.log' ($slog -replace [regex]::Escape($door), '<door>' -replace [regex]::Escape($faSecret), '<fa>')
        Check ($slog -notmatch 'OVRMARK|OVRPLANT|OVRDBL|OVRRACE|OVRCHG|OVRNEW|OVRBURST') 'the sign-in workbench log names no planted marker (no override text reaches a log)'
        Check ($slog -notmatch 'low-[0-9a-f]{10}') "nor a file's name"
        $wlog2 = Dk logs --tail 4000 "$P-wb"
        Check ($wlog2 -notmatch 'OVRMARK|OVRPLANT|OVRDBL|OVRRACE|OVRCHG|OVRNEW|OVRBURST') 'the header-mode workbench log names none either'
      }
    }
  }


  if (-not $Red -and -not $Mutant) {
    Write-Host '[5b] the workbench log names no planted marker; the gate logged every link'
    $wlog = Dk logs --tail 2000 "$P-wb"
    Save 'workbench.log' $wlog
    Check ($wlog -notmatch 'ONLYMEMARKER') 'the workbench log holds no only-me marker (the page text and the planted address)'
    Check ($wlog -notmatch 'raw page b1-') 'nor a fetched page of a batch'
    $gl = (Lab-Docker 60 @('run', '--rm', '--label', $label, '--network', $net, '--entrypoint', 'deno', $wbTestTag, 'eval', "const r = await (await fetch('http://stub-gate:8080/__log')).json(); console.log(r.length, r.every((x) => x.auth_ok))"))
    Check ($gl -match '^\d+ true') "the stub gate saw every batch request with the workbench's own key ($gl)"
  }

  if (-not $Red -and -not $Mutant) {
    Write-Host '[5c] slot 794: the check, then the two-cycle rehearsal on a database whose chain stops before 794'
    $null = Dk cp (Join-Path $dockerDir 'check-import-batch.sql') "${db}:/tmp/c794.sql"
    $chk = (Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/c794.sql | Out-String).Trim()
    Save 'check-794.log' $chk
    Check ($chk -match 'import batch check: PASS' -and $chk -notmatch '(?m)^FAIL') 'check-import-batch.sql: PASS on the lab chain'
    $anon = (Dk exec $db psql -U postgres -d openbrain -tAc "select has_table_privilege('service_role', 'public.import_batches', 'SELECT') or has_table_privilege('ob_app_memory', 'public.library_private_items', 'SELECT') or has_table_privilege('service_role', 'public.library_private_items', 'SELECT') or has_table_privilege('ob_app_memory', 'public.import_batch_items', 'SELECT')" | Out-String).Trim()
    Check ($anon -eq 'f') 'service_role (PostgREST) and ob_app_memory cannot read any of the three tables'
    $db0 = "$P-db0"
    if (-not (Start-Db $db0 $stage0 '')) { throw 'db0' }
    $errs0 = @(((Dk logs $db0) -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Check ($errs0.Count -eq 0) "the pre-794 chain ran with no ERROR ($($errs0.Count))"
    $dump = 'pg_dump -U postgres -d openbrain --schema-only -n public'
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    foreach ($f in @('init', 'revert', 'check')) { $null = Dk cp (Join-Path $dockerDir "$f-import-batch.sql") "${db0}:/tmp/$f.sql" }
    $pre = & $dumpF (Dk exec $db0 sh -c "$dump")
    Check ($pre -notmatch 'import_batches' -and $pre -notmatch 'batch_id') 'the pre-794 schema has no batch tables and no import_jobs.batch_id'
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -c "INSERT INTO public.import_jobs (status, mode, owner_sub, url, refinery_id) VALUES ('held', 'add', 'keep-me', 'http://keep.example/a', gen_random_uuid()), ('done', 'import', 'keep-me', NULL, NULL)"
    $keep = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select count(*) from public.import_jobs where owner_sub = 'keep-me'" | Out-String).Trim()
    Check ($keep -eq '2') 'two ordinary import jobs planted (they must survive every cycle)'
    $plant = "WITH b AS (INSERT INTO public.import_batches (owner_sub, actor_sub, kind, who_sees) VALUES ('rehearsal', 'rehearsal', 'links', 'only_me') RETURNING id), j AS (INSERT INTO public.import_jobs (status, mode, owner_sub, url, batch_id) SELECT 'done', 'add', 'rehearsal', 'http://rehearsal.example/x', id FROM b RETURNING id, batch_id), i AS (INSERT INTO public.import_batch_items (batch_id, position, outcome, input, job_id) SELECT batch_id, 1, 'job', 'http://rehearsal.example/x', id FROM j RETURNING batch_id) INSERT INTO public.library_private_items (owner_sub, batch_id, url, url_key, title, content, content_type, content_hash) SELECT 'rehearsal', batch_id, 'http://rehearsal.example/x', 'http://rehearsal.example/x', 't', 'c', 'web_article', md5('c') FROM i"
    $d1 = $null
    for ($cycle = 1; $cycle -le 2; $cycle++) {
      $lk = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: init-import-batch.sql forward: no error"
      $dF = & $dumpF (Dk exec $db0 sh -c "$dump")
      if ($cycle -eq 1) { $d1 = $dF } else { Check ($dF -eq $d1) "cycle ${cycle}: the forward schema equals cycle 1's (dump with grants identical)" }
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ((& $dumpF (Dk exec $db0 sh -c "$dump")) -eq $dF) "cycle ${cycle}: forward twice changes nothing"
      $c0 = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($c0 -match 'import batch check: PASS') "cycle ${cycle}: check-import-batch.sql PASS after the forward"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $plant
      Check ($script:rc -eq 0) "cycle ${cycle}: a batch, its job, item and private item planted"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: revert-import-batch.sql applied (with batch rows present)"
      $r1 = & $dumpF (Dk exec $db0 sh -c "$dump")
      if ($r1 -ne $pre) { Save "revert-diff-$cycle.log" ((Compare-Object ($pre -split "`n") ($r1 -split "`n") | Out-String)) }
      Check ($r1 -eq $pre) "cycle ${cycle}: the revert restores the pre-794 schema byte for byte (dump with grants identical)"
      $left = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select (select count(*) from public.import_jobs where owner_sub = 'keep-me') || '/' || (select count(*) from public.import_jobs where owner_sub = 'rehearsal')" | Out-String).Trim()
      Check ($left -eq '2/0') "cycle ${cycle}: the ordinary import jobs are kept and the batch job is gone ($left)"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check (($script:rc -eq 0) -and ((& $dumpF (Dk exec $db0 sh -c "$dump")) -eq $pre)) "cycle ${cycle}: revert twice: no error, the pre-794 schema byte for byte"
      $cR = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($cR -match 'import batch check: FAIL') "cycle ${cycle}: after the revert the check says FAIL (the tables are gone)"
    }
    Save 'schema-roundtrip.log' "two cycles; forward schema identical across cycles: $($true)`n$chk"
  }

  if (-not $Red -and -not $Mutant) {
    Write-Host '[5c2] slot 799: the check, then the two-cycle rehearsal on a database whose chain stops before 799 (794 applied)'
    $null = Dk cp (Join-Path $dockerDir 'check-file-score.sql') "${db}:/tmp/c799.sql"
    $chk9 = (Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/c799.sql | Out-String).Trim()
    Save 'check-799.log' $chk9
    Check ($chk9 -match 'file score check: PASS' -and $chk9 -notmatch '(?m)^FAIL') 'check-file-score.sql: PASS on the lab chain'
    $chk4 = (Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/c794.sql | Out-String).Trim()
    Check ($chk4 -match 'import batch check: PASS') 'check-import-batch.sql (794) still PASSES with 799 applied (the one named function is allowed)'
    $db1 = "$P-db1"
    if (-not (Start-Db $db1 $stage1 '')) { throw 'db1' }
    $errs1 = @(((Dk logs $db1) -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Check ($errs1.Count -eq 0) "the pre-799 chain ran with no ERROR ($($errs1.Count))"
    $dump = 'pg_dump -U postgres -d openbrain --schema-only -n public'
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    foreach ($f in @('init', 'revert', 'check')) { $null = Dk cp (Join-Path $dockerDir "$f-file-score.sql") "${db1}:/tmp/$f.sql" }
    $pre9 = & $dumpF (Dk exec $db1 sh -c "$dump")
    Check ($pre9 -notmatch 'norm_hash' -and $pre9 -notmatch 'reason_code') 'the pre-799 schema has no norm_hash and no decision columns'
    $regBefore = (Dk exec $db1 psql -U postgres -d openbrain -tAc "select count(*) from public.contract_registry_entries where registry = 'credibility_terms'" | Out-String).Trim()
    $plant9 = "WITH b AS (INSERT INTO public.import_batches (owner_sub, actor_sub, kind, who_sees) VALUES ('rehearsal', 'rehearsal', 'files', 'everyone') RETURNING id), i AS (INSERT INTO public.import_batch_items (batch_id, position, outcome, input, reason) SELECT id, 1, 'left_out', 'x.pdf', 'r' FROM b RETURNING batch_id) INSERT INTO public.library_private_items (owner_sub, batch_id, title, content, content_type, content_hash) SELECT 'rehearsal', batch_id, 't', 'planted text', 'pdf', md5('planted text') FROM i"
    $d1 = $null
    for ($cycle = 1; $cycle -le 2; $cycle++) {
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: init-file-score.sql forward: no error"
      $dF = & $dumpF (Dk exec $db1 sh -c "$dump")
      if ($cycle -eq 1) { $d1 = $dF } else { Check ($dF -eq $d1) "cycle ${cycle}: the forward schema equals cycle 1's (dump with grants identical)" }
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ((& $dumpF (Dk exec $db1 sh -c "$dump")) -eq $dF) "cycle ${cycle}: forward twice changes nothing"
      $c1 = (Dk exec $db1 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($c1 -match 'file score check: PASS') "cycle ${cycle}: check-file-score.sql PASS after the forward"
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $plant9
      Check ($script:rc -eq 0) "cycle ${cycle}: a batch, an item and a private item planted"
      $nh = (Dk exec $db1 psql -U postgres -d openbrain -tAc "select (norm_hash = public.text_norm_hash('planted text'))::text from public.library_private_items where owner_sub = 'rehearsal'" | Out-String).Trim()
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -c "UPDATE public.import_batch_items SET decision = 'kept_private', reason_code = 'kept_private', score_value = 0.3 WHERE input = 'x.pdf'"
      Check ($script:rc -eq 0) "cycle ${cycle}: a decision recorded on the item"
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: revert-file-score.sql applied (with decision rows present)"
      $r1 = & $dumpF (Dk exec $db1 sh -c "$dump")
      if ($r1 -ne $pre9) { Save "revert799-diff-$cycle.log" ((Compare-Object ($pre9 -split "`n") ($r1 -split "`n") | Out-String)) }
      Check ($r1 -eq $pre9) "cycle ${cycle}: the revert restores the pre-799 schema byte for byte (dump with grants identical)"
      $regAfter = (Dk exec $db1 psql -U postgres -d openbrain -tAc "select count(*) from public.contract_registry_entries where registry = 'credibility_terms'" | Out-String).Trim()
      Check ($regAfter -eq $regBefore) "cycle ${cycle}: the two registry rows are gone again ($regBefore rows)"
      $kept = (Dk exec $db1 psql -U postgres -d openbrain -tAc "select count(*) from public.library_private_items where owner_sub = 'rehearsal'" | Out-String).Trim()
      Check ($kept -eq '1') "cycle ${cycle}: the private item itself is kept by the revert"
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check (($script:rc -eq 0) -and ((& $dumpF (Dk exec $db1 sh -c "$dump")) -eq $pre9)) "cycle ${cycle}: revert twice: no error, the pre-799 schema byte for byte"
      $cR = (Dk exec $db1 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($cR -match 'file score check: FAIL') "cycle ${cycle}: after the revert the check says FAIL"
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -c "DELETE FROM public.import_batch_items WHERE input = 'x.pdf'"
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -c "DELETE FROM public.library_private_items WHERE owner_sub = 'rehearsal'"
      $null = Dk exec $db1 psql -U postgres -d openbrain -X -q -c "DELETE FROM public.import_batches WHERE owner_sub = 'rehearsal'"
    }
    Save 'schema-roundtrip-799.log' "two cycles; forward schema identical across cycles; norm hash of the planted row matched: $nh`n$chk9"
  }

  if (-not $Red -and -not $Mutant) {
    Write-Host '[5c3] slot 806: the check, then the two-cycle rehearsal on a database whose chain stops before 806 (799 applied)'
    $null = Dk cp (Join-Path $dockerDir 'check-import-override.sql') "${db}:/tmp/c806.sql"
    $chk6 = (Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/c806.sql | Out-String).Trim()
    Save 'check-806.log' $chk6
    Check ($chk6 -match 'import override check: PASS' -and $chk6 -notmatch '(?m)^FAIL') 'check-import-override.sql: PASS on the lab chain'
    $db2 = "$P-db2"
    if (-not (Start-Db $db2 $stage2 '')) { throw 'db2' }
    $errs2 = @(((Dk logs $db2) -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Check ($errs2.Count -eq 0) "the pre-806 chain ran with no ERROR ($($errs2.Count))"
    $dump = 'pg_dump -U postgres -d openbrain --schema-only -n public'
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    foreach ($f in @('init', 'revert', 'check')) { $null = Dk cp (Join-Path $dockerDir "$f-import-override.sql") "${db2}:/tmp/$f.sql" }
    $pre6 = & $dumpF (Dk exec $db2 sh -c "$dump")
    Check ($pre6 -notmatch 'override_requested_by') 'the pre-806 schema has no request columns'
    $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.import_batches (owner_sub, actor_sub, kind, who_sees) VALUES ('rehearsal', 'rehearsal', 'files', 'everyone')"
    $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.import_batch_items (batch_id, position, outcome, input, reason) SELECT id, p, 'left_out', 'x' || p || '.pdf', 'r' FROM public.import_batches, generate_series(1, 2) p WHERE owner_sub = 'rehearsal'"
    $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "UPDATE public.import_batch_items SET decision = 'kept_private', reason_code = 'kept_private', score_value = 0.3 WHERE input = 'x1.pdf'"
    $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "UPDATE public.import_batch_items SET decision = 'kept_private', reason_code = 'kept_private', score_value = 0.3 WHERE input = 'x2.pdf'"
    $plant6a = "UPDATE public.import_batch_items SET override_requested_by = 'admin-x', override_requested_at = now(), override_requests = 1 WHERE input = 'x1.pdf'"
    $plant6b = "UPDATE public.import_batch_items SET decision = 'shared', reason_code = 'override', promoted_at = now(), override_requested_by = 'admin-x', override_requested_at = now(), override_requests = 1, override_answer = 'accepted', override_answered_at = now() WHERE input = 'x2.pdf'"
    $d1 = $null
    for ($cycle = 1; $cycle -le 2; $cycle++) {
      $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: init-import-override.sql forward: no error"
      $dF = & $dumpF (Dk exec $db2 sh -c "$dump")
      if ($cycle -eq 1) { $d1 = $dF } else { Check ($dF -eq $d1) "cycle ${cycle}: the forward schema equals cycle 1's (dump with grants identical)" }
      $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ((& $dumpF (Dk exec $db2 sh -c "$dump")) -eq $dF) "cycle ${cycle}: forward twice changes nothing"
      $c2 = (Dk exec $db2 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($c2 -match 'import override check: PASS') "cycle ${cycle}: check-import-override.sql PASS after the forward"
      $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $plant6a
      Check ($script:rc -eq 0) "cycle ${cycle}: a pending request planted"
      $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $plant6b
      Check ($script:rc -eq 0) "cycle ${cycle}: an accepted request (reason code override) planted"
      $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: revert-import-override.sql applied (with request rows present)"
      $r1 = & $dumpF (Dk exec $db2 sh -c "$dump")
      if ($r1 -ne $pre6) { Save "revert806-diff-$cycle.log" ((Compare-Object ($pre6 -split "`n") ($r1 -split "`n") | Out-String)) }
      Check ($r1 -eq $pre6) "cycle ${cycle}: the revert restores the pre-806 schema byte for byte (dump with grants identical)"
      $kept = (Dk exec $db2 psql -U postgres -d openbrain -tAc "select string_agg(input || ':' || decision || ':' || reason_code, ',' order by input) from public.import_batch_items where input in ('x1.pdf', 'x2.pdf')" | Out-String).Trim()
      Check ($kept -eq 'x1.pdf:kept_private:kept_private,x2.pdf:shared:cleared') "cycle ${cycle}: both items are kept; the override-shared one reads cleared again ($kept)"
      $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check (($script:rc -eq 0) -and ((& $dumpF (Dk exec $db2 sh -c "$dump")) -eq $pre6)) "cycle ${cycle}: revert twice: no error, the pre-806 schema byte for byte"
      $cR = (Dk exec $db2 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($cR -match 'import override check: FAIL') "cycle ${cycle}: after the revert the check says FAIL"
      $null = Dk exec $db2 psql -U postgres -d openbrain -X -q -c "UPDATE public.import_batch_items SET decision = 'kept_private', reason_code = 'kept_private', promoted_at = NULL WHERE input = 'x2.pdf'"
    }
    Save 'schema-roundtrip-806.log' "two cycles; forward schema identical across cycles; revert byte for byte the pre-806 schema`n$chk6"
  }

  if (-not $Red -and -not $Mutant) {
    Write-Host '[5d] Dredd over the four batch operations (generated/openapi.json against the lab workbench; hooks as the contract run)'
    $dreddTag = "rw-dredd:wt-$short"
    $null = Dk image inspect $dreddTag
    if ($script:rc -ne 0) {
      $o = Dk build --label $label -t $dreddTag -f (Join-Path $ct 'dredd.Dockerfile') $ct
      Check ($script:rc -eq 0) "built $dreddTag"
    }
    $script:made.images += $dreddTag
    $gen = Join-Path $wb 'src\contracts\generated'
    $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://$P-wb:8000", '--names')
    $bNames = @(($names -replace '\x1b\[[0-9;]*m', '' -split '\r?\n') | Where-Object { $_ -match '^info: (/workbench/intake/batch(?:es)?(?:[ /].*))$' } | ForEach-Object { $Matches[1].Trim() })
    Save 'dredd-batch-names.log' ($bNames -join "`n")
    Check ($bNames.Count -ge 8) "Dredd names: $($bNames.Count) transactions of the four batch operations selected (--only); an empty selection would run the whole contract"
    $onlyArgs = @(); foreach ($n in $bNames) { $onlyArgs += @('--only', $n) }
    $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${ct}:/ct:ro", $dreddTag,
        '/spec/openapi.json', "http://$P-wb:8000", '--header', "X-Brain-Key: $key", '--header', 'X-Test-Sub: lab-batcher-0001', '--hookfiles=/ct/dredd-hooks.js') + $onlyArgs)
    $clean = ($o -replace $key, '***') -replace '\x1b\[[0-9;]*m', ''
    Save 'dredd-import-batch.log' $clean
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^(fail|error):|^\s+(expected|real|body)' } | Select-Object -First 40) { Write-Host "    $l" }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    $ran = if ($dm.Success) { [int]$dm.Groups[1].Value + [int]$dm.Groups[2].Value + [int]$dm.Groups[3].Value } else { 0 }
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and $ran -ge 5 -and [int]$dm.Groups[1].Value -eq $ran) "Dredd over the batch routes ran $ran transactions: $($dm.Value) (all four operations passing; none failing or erroring)"
    $pl = @(($clean -split '\r?\n') | Where-Object { $_ -match '^pass: ' })
    foreach ($e in @(@('POST', 202, 'links', '^/workbench/intake/batch(\?\S*)?(\s|$)'), @('POST', 202, 'files', '^/workbench/intake/batch/files'),
        @('GET', 200, 'list', '^/workbench/intake/batches(\?\S*)?(\s|$)'), @('GET', 200, 'by id', '^/workbench/intake/batches/[0-9a-f-]{36}(\s|$)'), @('POST', 200, 'rescore', '^/workbench/intake/batches/[0-9a-f-]{36}/items/\d+/rescore'))) {
      $hit = @($pl | Where-Object { $_ -match "^pass: $($e[0]) \($($e[1])\) " } | Where-Object { ($_ -replace '^pass: \S+ \(\d+\) ', '') -match $e[3] })
      Check ($hit.Count -ge 1) "Dredd passed the $($e[2]) transaction ($($e[0]) $($e[1]))"
    }
  }
  if (-not $Red -and -not $Mutant -and $sUp) {
    Write-Host '[5e2] Dredd over the uploader accept / decline operations (generated/openapi.json against the SIGN-IN workbench; the hooks seed a file kept as Only me and an administrator request with lab tokens)'
    $gen = Join-Path $wb 'src\contracts\generated'
    $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://${wbs}:8000", '--names')
    $oNames = @(($names -replace '\x1b\[[0-9;]*m', '' -split '\r?\n') | Where-Object { $_ -match '^info: (/workbench/intake/batches/\{id\}/items/\{position\}/override/(?:accept|decline) .*)$' } | ForEach-Object { $Matches[1].Trim() })
    Save 'dredd-override-names.log' ($oNames -join "`n")
    Check ($oNames.Count -ge 2) "Dredd names: $($oNames.Count) transactions of the accept and decline operations selected (--only)"
    $onlyO = @(); foreach ($n in $oNames) { $onlyO += @('--only', $n) }
    $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${ct}:/ct:ro",
        '-e', "DREDD_FA_SECRET=$faSecret", '-e', "DREDD_FA_ISSUER=$faIssuer", '-e', "DREDD_FA_CLIENT=$faClient", $dreddTag,
        '/spec/openapi.json', "http://${wbs}:8000", '--header', "X-Brain-Key: $door", '--hookfiles=/ct/dredd-hooks.js') + $onlyO)
    $clean = (($o -replace [regex]::Escape($door), '***') -replace [regex]::Escape($faSecret), '***') -replace '\x1b\[[0-9;]*m', ''
    Save 'dredd-override.log' $clean
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^(fail|error):|^\s+(expected|real|body)' } | Select-Object -First 40) { Write-Host "    $l" }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and [int]$dm.Groups[1].Value -ge 2) "Dredd over accept and decline: $($dm.Value) (both passing; none failing or erroring)"
    $pl = @(($clean -split '\r?\n') | Where-Object { $_ -match '^pass: ' })
    foreach ($w in @('accept', 'decline')) {
      Check (@($pl | Where-Object { $_ -match "^pass: POST \(200\) /workbench/intake/batches/[0-9a-f-]{36}/items/\d+/override/$w" }).Count -ge 1) "Dredd passed the $w transaction (POST 200)"
    }
  }
  if (-not (Test-Path (Join-Path $evStage 'workbench.log'))) { Save 'workbench.log' (Dk logs --tail 200 "$P-wb") }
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
  if ($mutFile -and (Test-Path $mutFile)) { Remove-Item -Force $mutFile -ErrorAction SilentlyContinue }
}
Write-Host "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASSED' })"
exit $(if ($script:fail) { 1 } else { 0 })

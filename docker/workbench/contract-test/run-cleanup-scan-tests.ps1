# run-cleanup-scan-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-cleanup-scan: the cleanup scan (duplicate sources,
# near-duplicate claims, orphans, dead links, sources below the bar, empty topics; PROPOSALS only; slot 802) as TWO people and the nightly person,
# against a real workbench (logging in as ob_workbench), database, stub search gate, stub target site, stub D15 scorer and a stub embedder that counts
# calls by key.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-cleanup-scan-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>]
#     [-Red] [-BaseSha <sha>] [-Prebuilt] [-KeepImages] [-Mutant <name>] [-Quick]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16);
# -Evidence must be absent or empty. -Red runs THIS tree's integration test against a workbench built from -BaseSha (the V6 integration this item builds
# on): every case must FAIL there (the chain is this tree's, so the table exists; the base workbench has no routes over it).
# -Prebuilt uses images already built under this run's :wt-<id> tags. -Mutant <name> mounts ONE mutated source file over the lab workbenches (no build) and
# runs the integration test: it must FAIL. The mutants are listed in contract-test/cleanup-scan-mutants.txt; the unit-level ones are run by
# run-cleanup-scan-mutants.ps1. -Quick skips the migration rehearsal and Dredd stages.
#
# LAB DOCKER SHIM (as run-import-batch-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network other than this
# run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x address, any ai-stack_* / open-brain_*
# name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix]. Everything is labelled ai-stack.harness.owner=<Id> and removed
# at the end; the run checks nothing labelled <Id> is left and no :local image changed.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (the 802 slot included) and a second chain that stops before 802
#   2. one internal network on the pinned /24; 3. builds openbrain-workbench:wt-<id> (its build test gate runs src/contracts/) and its test stage
#   4. the lab: database (chain + fixtures.sql + scan-plant.sql; the workbench as ob_workbench), stub embedder (counts by key), stub research service (the
#      D15 scorer), stub target site and stub search gate, PostgREST + the OB1 rest Caddy, THREE workbenches (WORKSPACE_IDENTITY_HEADER=X-Test-Sub): the
#      main one (nightly job off), one with the nightly job on and a window that holds now, one with it on and a window that does not
#   5a. the integration test (src/contracts/suggestions_integration_test.ts K1-K10)
#   5b. what the workbenches logged names no planted marker
#   5c. slot 802: check PASS; the TWO-cycle rehearsal on a database whose chain stops before 802: forward, forward again, revert, revert again, forward,
#       revert, forward - every schema dump (with grants) compared, the neighbouring dismissals untouched
#   5d. Dredd over the suggestion routes
#   6. the evidence gate, then teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red: every case FAILED).
param(
  [string]$Id = 'wt-rwr-cleanup-scan',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseSha = '90527cb3',
  [string]$Mutant = '',
  [switch]$Red,
  [switch]$Prebuilt,
  [switch]$KeepImages,
  [switch]$Quick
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
$P = "rwscn-$rand"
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
$embPriv = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$embMcp = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
$evStage = Join-Path $env:TEMP "$P-evstage"; New-Item -ItemType Directory -Force $evStage | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$stage0 = Join-Path $env:TEMP "$P-initdb-pre802"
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
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @($evStage, $stage, $stage0, $vault) }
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
function DkLong { Lab-Docker 6000 ([string[]]$args) }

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
# the lab mutants: contract-test/cleanup-scan-mutants.txt, the rows named lab-* (name, file, text, replacement, killed by; tab separated).
# A src/ file is mounted over the lab workbench (no build); an init-*.sql file is changed in the STAGED initdb copy before the database starts.
$labMutants = @{}
foreach ($ln in (Get-Content (Join-Path $PSScriptRoot 'cleanup-scan-mutants.txt'))) {
  if ($ln -match '^lab-') {
    $c = $ln -split "`t"
    $labMutants[$c[0]] = @{ file = $c[1]; from = $c[2].Replace('\n', "`n"); to = $c[3].Replace('\n', "`n") }
  }
}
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
  Write-Host "== rwr-cleanup-scan lab run  owner=$Id  net=$net  red=$([bool]$Red)  mutant=$Mutant  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  New-Item -ItemType Directory -Force $stage0 | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) {
    Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1])
    if ($m[1] -ne '802-init-cleanup-suggestions.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage0 $m[1]) }
  }
  if ($Mutant -and $labMutants[$Mutant].file -like 'init-*') {
    $sf = Join-Path $stage '802-init-cleanup-suggestions.sql'
    $t = (Get-Content -Raw $sf) -replace "`r`n", "`n"
    [System.IO.File]::WriteAllText($sf, $t.Replace($labMutants[$Mutant].from, $labMutants[$Mutant].to), (New-Object System.Text.UTF8Encoding $false))
    Write-Host "  the staged 802 init carries the mutant"
  }
  Check (@($chain | Where-Object { $_[1] -eq '802-init-cleanup-suggestions.sql' }).Count -eq 1) "the chain mounts 802-init-cleanup-suggestions.sql ($($chain.Count) migrations)"
  $order = @($chain | ForEach-Object { $_[1] })
  foreach ($dep in @('480-init-owner-private-view.sql', '710-init-cleanup-dismissals.sql', '794-init-import-batch.sql')) {
    Check (([array]::IndexOf($order, '802-init-cleanup-suggestions.sql')) -gt ([array]::IndexOf($order, $dep))) "and 802 runs after $dep"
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
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'suggest|ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed, src/contracts/ included)"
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
  $tx = (Dk exec $db psql -U postgres -d openbrain -tAc "select to_regclass('public.cleanup_suggestions') is not null").Trim()
  Check ($tx -eq 't') 'slot 802 ran: cleanup_suggestions exists'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $PSScriptRoot 'run-owner-slot.ps1'); Use-RunOwnerSlot $db $dockerDir
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  . (Join-Path $ct 'ob-workbench-role.ps1')
  $wbr = Use-ObWorkbenchRole $appPw
  Check ($wbr.role -eq 'ob_workbench') 'the workbench logs in as ob_workbench, as compose does (slot 480)'
  $gr = (Dk exec $db psql -U postgres -d openbrain -tAc "select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where table_name = 'cleanup_suggestions' and grantee = 'ob_workbench'").Trim()
  Check ($gr -eq 'INSERT,SELECT,UPDATE') "ob_workbench holds exactly SELECT, INSERT, UPDATE on the suggestions table ($gr)"
  $trg = "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $trgOn = "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  $null = Dk cp (Join-Path $ct 'scan-plant.sql') "${db}:/tmp/scan-plant.sql"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c $trg
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/scan-plant.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) "the scan fixtures applied ($(($o | Out-String).Trim()))"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c $trgOn
  $plant = (Dk exec $db psql -U postgres -d openbrain -tAc "select (select count(*) from public.sources where id::text like '5ca00000-%') || '/' || (select count(*) from public.claims where id::text like '5ca00000-%') || '/' || (select count(*) from public.claims) || '/' || (select count(*) from public.sources)").Trim()
  Write-Host "  sources/claims planted, all claims, all sources: $plant"
  Save 'plant-counts.log' $plant

  $ctMount = "${ct}:/ct:ro"
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '-e', "STUB_PRIVATE_KEY=$embPriv", '-e', "STUB_MCP_KEY=$embMcp", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '/ct/stub-embed-private.ts')
  $null = Run-Detached "$P-research" @('--network-alias', 'stub-research', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw",
      '-e', "STUB_CALLERS=workspace=workspace:$wsKey", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research.ts')
  $null = Run-Detached "$P-target" @('--network-alias', 'stub-target', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-target.ts')
  $null = Run-Detached "$P-gate" @('--network-alias', 'stub-gate', '-v', $ctMount, '-e', "STUB_GATE_KEY=$gateKey", '-e', 'STUB_GATE_ALLOW=stub-target:8080',
      '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '/ct/stub-gate.ts')
  $null = Run-Detached "$P-postgrest" @('--network-alias', 'openbrain-postgrest', '-e', "PGRST_DB_URI=postgres://postgres:$pw@openbrain-db:5432/openbrain",
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_DB_POOL=4', '-e', 'PGRST_SERVER_PORT=3000', $PgrstImage)
  $null = Run-Detached "$P-rest" @('--network-alias', 'openbrain-rest', '-v', "$(Join-Path $dockerDir 'Caddyfile'):/etc/caddy/Caddyfile:ro", $CaddyImage)
  $wbArgs = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbr.role)", '-e', "DB_PASSWORD=$($wbr.pw)", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', "EMBEDDING_API_KEY=$embMcp", '-e', "PRIVATE_EMBEDDING_API_KEY=$embPriv",
      '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'RESEARCH_SCORER_URL=http://stub-research:8000', '-e', "RESEARCH_SCORER_KEY=$wsKey",
      '-e', 'WORKBENCH_GATE_URL=http://stub-gate:8080', '-e', "WORKBENCH_GATE_KEY=$gateKey",
      '-e', 'WORKBENCH_CLEANUP_SCAN_LINK_CHECKS=500', '-e', 'WORKBENCH_CLEANUP_SCAN_RESCORES=500',
      '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', "WORKSPACE_SERVICE_KEYS=svc=$svcKey", '-e', 'UPLOAD_DIR=/tmp/uploads',
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
  if ($mutFile) {
    $mfile = $labMutants[$Mutant].file
    $wbArgs += @('-v', "${mutFile}:/app/${mfile}:ro")
  }
  # the nightly windows are in the CONTAINER's local time (UTC): one that holds now (three hours around it), one six hours away
  $hr = [DateTime]::UtcNow.Hour
  $winNow = '{0:00}-{1:00}' -f ((($hr + 23) % 24)), ((($hr + 2) % 24))
  $winAway = '{0:00}-{1:00}' -f ((($hr + 6) % 24)), ((($hr + 8) % 24))
  $nightSub = 'lab-scan-n-0001'; $daySub = 'lab-scan-d-0001'
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  $null = Run-Detached "$P-wb-night" (@('--network-alias', 'wb-night', '-e', 'WORKBENCH_CLEANUP_SCAN=on', '-e', "WORKBENCH_CLEANUP_SCAN_WINDOW=$winNow", '-e', "WORKSPACE_DEFAULT_SUB=$nightSub") + $wbArgs + @($wbTag))
  $null = Run-Detached "$P-wb-day" (@('--network-alias', 'wb-day', '-e', 'WORKBENCH_CLEANUP_SCAN=on', '-e', "WORKBENCH_CLEANUP_SCAN_WINDOW=$winAway", '-e', "WORKSPACE_DEFAULT_SUB=$daySub") + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up (the nightly job off)"
  Check (Wait-Http "http://$P-wb-night:8000/health" 90) "$P-wb-night is up (the nightly job on, window $winNow UTC)"
  Check (Wait-Http "http://$P-wb-day:8000/health" 90) "$P-wb-day is up (the nightly job on, window $winAway UTC, not now)"
  # rwr-cleanup-scan-r2 (K20): three more workbenches that differ ONLY in NEAR_DUP_DISTANCE (0.3, 0.15, and a rejected value), the nightly job off
  $badNd = 'nd-bad-value-zz9'
  $null = Run-Detached "$P-wb-nd3" (@('--network-alias', 'wb-nd3', '-e', 'NEAR_DUP_DISTANCE=0.3') + $wbArgs + @($wbTag))
  $null = Run-Detached "$P-wb-nd15" (@('--network-alias', 'wb-nd15', '-e', 'NEAR_DUP_DISTANCE=0.15') + $wbArgs + @($wbTag))
  $null = Run-Detached "$P-wb-ndbad" (@('--network-alias', 'wb-ndbad', '-e', "NEAR_DUP_DISTANCE=$badNd") + $wbArgs + @($wbTag))
  foreach ($n in @('nd3', 'nd15', 'ndbad')) { Check (Wait-Http "http://$P-wb-${n}:8000/health" 90) "$P-wb-$n is up (NEAR_DUP_DISTANCE set)" }
  # attempt 2 (K19, acting as another person): a SIGN-IN workbench (forward-auth, a lab HS256 signer); the same database, the same stubs, the nightly job off
  $faDoor = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
  $faSecret = -join ((48..57 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
  $faIssuer = 'https://authentik.lab.invalid/application/o/scan/'; $faClient = "scan-client-$rand"
  $faArgs = @('-e', "WORKSPACE_DOOR_KEY=$faDoor", '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$faIssuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient",
      '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret", '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=research-admins', '-e', 'WORKSPACE_FORWARD_AUTH_SIGN_OUT_URL=http://lab.invalid/sign_out')
  $null = Run-Detached "$P-wb-fa" (@('--network-alias', 'wb-fa') + $wbArgs + $faArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb-fa:8000/health" 90) "$P-wb-fa is up (sign-in: forward-auth, admin group research-admins)"
  Start-Sleep -Seconds 20   # the in-window workbench scans at start-up; give it its time before the test reads
  $ips = @(foreach ($n in @("$P-wb", "$P-wb-night", "$P-wb-day", "$P-wb-fa")) { (Dk inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $n).Trim() })
  $gateIp = (Dk inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$P-gate").Trim()
  Write-Host "  workbench addresses $($ips -join ', '), gate $gateIp"

  Write-Host '[5a] the integration test (K1-K20)'
  # the working tree's test file is mounted over the image's copy, so a test-only change needs no rebuild (a landing builds the committed tree)
  $o = Lab-Docker 1800 @('run', '--rm', '--label', $label, '--network', $net, '-v', "$(Join-Path $wb 'src/contracts/suggestions_integration_test.ts'):/app/src/contracts/suggestions_integration_test.ts:ro",
    '-e', "SCAN_TEST_BASE=http://$P-wb:8000", '-e', "SCAN_TEST_KEY=$key", '-e', "SCAN_TEST_SERVICE_KEY=$svcKey",
    '-e', 'SCAN_TEST_GATE=http://stub-gate:8080', '-e', 'SCAN_TEST_TARGET=http://stub-target:8080', '-e', 'SCAN_TEST_EMBED=http://stub-embed:8080',
    '-e', "SCAN_TEST_ND3_BASE=http://$P-wb-nd3:8000", '-e', "SCAN_TEST_ND15_BASE=http://$P-wb-nd15:8000", '-e', "SCAN_TEST_NDBAD_BASE=http://$P-wb-ndbad:8000",
    '-e', "SCAN_TEST_FA_BASE=http://$P-wb-fa:8000", '-e', "SCAN_TEST_FA_DOOR=$faDoor", '-e', "SCAN_TEST_FA_ISSUER=$faIssuer", '-e', "SCAN_TEST_FA_CLIENT=$faClient", '-e', "SCAN_TEST_FA_SECRET=$faSecret",
    '-e', "SCAN_TEST_WB_IPS=$($ips -join ',')", '-e', "SCAN_TEST_GATE_IP=$gateIp", '-e', "SCAN_TEST_NIGHT_SUB=$nightSub", '-e', "SCAN_TEST_DAY_SUB=$daySub",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', 'src/contracts/suggestions_integration_test.ts')
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  foreach ($x in @($key, $svcKey, $faDoor, $faSecret)) { $clean = $clean -replace [regex]::Escape($x), '<redacted>' }
  Save 'suggestions-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^K\d|error:|Assertion|=> ' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^K\d' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Mutant) {
    # a kill is VALID only when a case failed on an ANSWER, not because the mutant broke the workbench: an internal error, a SQL error or a bind error in a
    # workbench log makes the run INVALID (attempt 1 found three such invalid kills)
    $mlog = (Dk logs --tail 3000 "$P-wb") + "`n" + (Dk logs --tail 3000 "$P-wb-fa")
    Save 'mutant-workbench.log' $mlog
    $bad = @(($mlog -split "`n") | Where-Object { $_ -match '\[contract\] error:|\[contract\] response violates|syntax error|bind message|could not determine data type|ReferenceError|TypeError' })
    Write-Host "  failed cases: $((($clean -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -replace ' \.\.\. FAILED.*$', '').Trim() }) -join ' | ')"
    Check ($bad.Count -eq 0) "the mutant did not break the workbench: $($bad.Count) internal-error line(s) in its logs$(if ($bad.Count) { ' - INVALID KILL: ' + $bad[0].Trim().Substring(0, [Math]::Min(160, $bad[0].Trim().Length)) })"
  }
  if ($Red -or $Mutant) { Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 1) "$(if ($Red) { "RED: the cases fail on the base $BaseSha" } else { "MUTANT $Mutant is killed" }) ($($sum.Value))" }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 20) "the integration test ($($sum.Value))" }

  if (-not $Red -and -not $Mutant) {
    Write-Host '[5b] the workbench logs name no planted marker, address or title'
    $wlog = (Dk logs --tail 3000 "$P-wb") + "`n" + (Dk logs --tail 3000 "$P-wb-night") + "`n" + (Dk logs --tail 3000 "$P-wb-day") + "`n" + (Dk logs --tail 3000 "$P-wb-fa")
    Save 'workbench.log' $wlog
    foreach ($mk in @('AMARKER', 'BMARKER', 'NMARKER', 'HIDDENCLAIM', 'shared.example.org', 'Hidden twin', 'orphan.example.org')) { Check ($wlog -notmatch $mk) "the workbench logs hold no $mk" }
    $ndlog = (Dk logs --tail 3000 "$P-wb-ndbad")
    Save 'workbench-ndbad.log' $ndlog
    Check ((@(($ndlog -split "`n") | Where-Object { $_ -match 'NEAR_DUP_DISTANCE is not a decimal' }).Count) -eq 1) 'a rejected NEAR_DUP_DISTANCE logs ONE line at boot, naming the variable and the fallback'
    Check ((($wlog + $ndlog) -notmatch [regex]::Escape($badNd))) 'no workbench log carries the rejected NEAR_DUP_DISTANCE value'
    Check ($wlog -match 'nightly: 1/1 scanned') 'the in-window workbench logged its nightly run (1 of 1 people)'
    Check ($wlog -notmatch 'nightly: [0-9]+/[0-9]+ scanned, [1-9][0-9]* failed') 'no nightly scan failed'
  }

  if (-not $Red -and -not $Mutant -and -not $Quick) {
    Write-Host '[5c] slot 802: the check, then the two-cycle rehearsal on a database whose chain stops before 802'
    $null = Dk cp (Join-Path $dockerDir 'check-cleanup-suggestions.sql') "${db}:/tmp/c802.sql"
    $chk = (Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/c802.sql | Out-String).Trim()
    Save 'check-802.log' $chk
    Check ($chk -match 'cleanup suggestions check: PASS' -and $chk -notmatch '(?m)^FAIL') 'check-cleanup-suggestions.sql: PASS on the lab chain'
    $anon = (Dk exec $db psql -U postgres -d openbrain -tAc "select has_table_privilege('service_role', 'public.cleanup_suggestions', 'SELECT') or has_table_privilege('ob_app_memory', 'public.cleanup_suggestions', 'SELECT') or has_table_privilege('service_role', 'public.cleanup_suggestions', 'INSERT')").Trim()
    Check ($anon -eq 'f') 'service_role (PostgREST) and ob_app_memory cannot read or write the table'
    $db0 = "$P-db0"
    if (-not (Start-Db $db0 $stage0 '')) { throw 'db0' }
    $errs0 = @(((Dk logs $db0) -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Check ($errs0.Count -eq 0) "the pre-802 chain ran with no ERROR ($($errs0.Count))"
    $dump = 'pg_dump -U postgres -d openbrain --schema-only -n public'
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    foreach ($f in @('init', 'revert', 'check')) { $null = Dk cp (Join-Path $dockerDir "$f-cleanup-suggestions.sql") "${db0}:/tmp/$f.sql" }
    $pre = & $dumpF (Dk exec $db0 sh -c "$dump")
    Check ($pre -notmatch 'cleanup_suggestions') 'the pre-802 schema has no suggestions table'
    $regPre = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select (select count(*) from public.contract_registries) || '/' || (select count(*) from public.contract_registry_entries)" | Out-String).Trim()
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -c "INSERT INTO public.cleanup_dismissals (owner_sub, kind, ref) VALUES ('keep-me', 'suggestion', 'dup:keep')"
    $d1 = $null
    for ($cycle = 1; $cycle -le 2; $cycle++) {
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: init-cleanup-suggestions.sql forward: no error"
      $dF = & $dumpF (Dk exec $db0 sh -c "$dump")
      if ($cycle -eq 1) { $d1 = $dF } else { Check ($dF -eq $d1) "cycle ${cycle}: the forward schema equals cycle 1's (dump with grants identical)" }
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check ((& $dumpF (Dk exec $db0 sh -c "$dump")) -eq $dF) "cycle ${cycle}: forward twice changes nothing"
      $c0 = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($c0 -match 'cleanup suggestions check: PASS') "cycle ${cycle}: check-cleanup-suggestions.sql PASS after the forward"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.cleanup_suggestions (owner_sub, kind, key, subjects, preview) VALUES ('rehearsal', 'orphan_source', 'orphan:x', '[]', '{}'), ('rehearsal', 'dead_link', 'dead:x', '[]', '{}')"
      Check ($script:rc -eq 0) "cycle ${cycle}: two suggestions planted"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: revert-cleanup-suggestions.sql applied (with suggestions present)"
      $r1 = & $dumpF (Dk exec $db0 sh -c "$dump")
      if ($r1 -ne $pre) { Save "revert-diff-$cycle.log" ((Compare-Object ($pre -split "`n") ($r1 -split "`n") | Out-String)) }
      Check ($r1 -eq $pre) "cycle ${cycle}: the revert restores the pre-802 schema byte for byte (dump with grants identical)"
      $regNow = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select (select count(*) from public.contract_registries) || '/' || (select count(*) from public.contract_registry_entries)" | Out-String).Trim()
      Check ($regNow -eq $regPre) "cycle ${cycle}: the two registries and their nine entries are gone ($regNow = $regPre)"
      $left = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select count(*) from public.cleanup_dismissals where owner_sub = 'keep-me'" | Out-String).Trim()
      Check ($left -eq '1') "cycle ${cycle}: the neighbouring dismissals are untouched ($left)"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check (($script:rc -eq 0) -and ((& $dumpF (Dk exec $db0 sh -c "$dump")) -eq $pre)) "cycle ${cycle}: revert twice: no error, the pre-802 schema byte for byte"
      $cR = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($cR -match 'cleanup suggestions check: FAIL') "cycle ${cycle}: after the revert the check says FAIL (the table is gone)"
    }
    Save 'schema-roundtrip.log' "two cycles; forward schema identical across cycles; revert restores the pre-802 dump each time`n$chk"
  }

  if (-not $Red -and -not $Mutant -and -not $Quick) {
    Write-Host '[5d] Dredd over the suggestion routes (generated/openapi.json against the lab workbench; hooks as the contract run)'
    $dreddTag = "rw-dredd:wt-$short"
    $null = Dk image inspect $dreddTag
    if ($script:rc -ne 0) {
      $o = Dk build --label $label -t $dreddTag -f (Join-Path $ct 'dredd.Dockerfile') $ct
      Check ($script:rc -eq 0) "built $dreddTag"
    }
    $script:made.images += $dreddTag
    $gen = Join-Path $wb 'src\contracts\generated'
    $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://$P-wb:8000", '--names')
    $sNames = @(($names -replace '\x1b\[[0-9;]*m', '' -split '\r?\n') | Where-Object { $_ -match '^info: (/workbench/contract/cleanup/(suggestions|scan).*)$' } | ForEach-Object { $Matches[1].Trim() })
    Save 'dredd-suggestion-names.log' ($sNames -join "`n")
    Check ($sNames.Count -ge 3) "Dredd names: $($sNames.Count) transactions of the suggestion routes selected (--only); an empty selection would run the whole contract"
    $onlyArgs = @(); foreach ($n in $sNames) { $onlyArgs += @('--only', $n) }
    $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${ct}:/ct:ro", $dreddTag,
        '/spec/openapi.json', "http://$P-wb:8000", '--header', "X-Brain-Key: $key", '--header', 'X-Test-Sub: lab-scan-dredd-0001', '--hookfiles=/ct/dredd-hooks.js') + $onlyArgs)
    $clean = ($o -replace $key, '***') -replace '\x1b\[[0-9;]*m', ''
    Save 'dredd-suggestions.log' $clean
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^(fail|error):|^\s+(expected|real|body)' } | Select-Object -First 40) { Write-Host "    $l" }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    # three operations; GET by id is skipped by the hooks (SUGGESTION_BY_ID), the list and Scan again are checked
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and [int]$dm.Groups[1].Value -eq 2) "Dredd over the suggestion routes: $($dm.Value) (list and Scan again pass; by id is skipped by the hooks)"
    $pl = @(($clean -split '\r?\n') | Where-Object { $_ -match '^pass: ' })
    Check (@($pl | Where-Object { $_ -match '^pass: GET \(200\) .*cleanup/suggestions(\?\S*)?(\s|$)' }).Count -ge 1) 'Dredd passed the list transaction (GET 200)'
    Check (@($pl | Where-Object { $_ -match '^pass: POST \(200\) .*cleanup/scan' }).Count -ge 1) 'Dredd passed the Scan again transaction (POST 200)'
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

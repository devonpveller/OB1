# run-import-outcome-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-import-joinup: what an import turned into and
# what it connected to (GET /workbench/intake/outcomes/jobs/{id} and /outcomes/batches/{id}). NO migration: nothing is cached or stored, every
# figure is counted from the pipeline's rows at the moment of the read, so the initdb chain is the real one unchanged.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-import-outcome-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>]
#     [-Prebuilt] [-KeepImages] [-Mutant <name>] [-AllLabMutants]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16); -Evidence must be absent or empty.
# -Prebuilt uses images already built under this run's :wt-<id> tags (so a plane lease is held only while the lab runs).
# -Mutant <name> mounts ONE mutated source file over the lab workbench (no build) and runs the integration test: it must FAIL. The names are the
# rows of contract-test/outcome-mutants.json (the ones with "lab": true need the real database; the others are also killed by the unit tests,
# run-outcome-mutants.py). Mutant "route-not-registered" is the RED run: the base has no outcome route, so every case must fail.
#
# LAB DOCKER SHIM (as run-import-batch-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network other than
# this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x address, any ai-stack_* /
# open-brain_* name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix]. Everything is labelled
# ai-stack.harness.owner=<Id> and removed at the end; the run checks nothing labelled <Id> is left and no :local image changed.
#
# -AllLabMutants: after the green run, every row with "lab": true is run against the SAME database (only the two workbench containers are restarted,
# with the mutated file mounted over their copy) and each must fail the integration test; the RED run (route-not-registered) is one of them.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml     2. one internal network on the pinned /24
#   3. builds openbrain-workbench:wt-<id> (its FULL build test gate: ai-stack.lab.gate=full) and its test stage
#   4. the lab: database (chain + fixtures.sql; the workbench as ob_workbench), stubs, PostgREST + the OB1 rest Caddy, ONE header-mode workbench
#      (WORKSPACE_IDENTITY_HEADER=X-Test-Sub) and ONE sign-in workbench (forward-auth, for an administrator acting as a person)
#   5a. the integration test src/outcome/outcome_integration_test.ts (OJ0-OJ7)    5b. the workbench logs name no planted marker
#   5c. no table, column or function was added by this item (the schema equals the chain's), and the contract has no cache of counts
#   5d. Dredd over the two outcome operations (the hooks seed a batch of the caller's own)
#   6. the evidence gate, then teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Mutant: the run went red as it must).
param(
  [string]$Id = 'wt-rwr-import-joinup',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$Mutant = '',
  [switch]$AllLabMutants,
  [switch]$Prebuilt,
  [switch]$KeepImages
)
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
$P = "rwoj-$rand"
$net = "$P-net"
$nodeTag = 'node:22-slim'  # the viewer's runtime family; present locally (the lab pulls nothing)
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$svcKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$wsKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$gateKey = -join ((48..57 + 97..102) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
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
function Start-Db([string]$name, [string]$dir, [string]$alias, [string[]]$PgArgs = @()) {
  $a = @('-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${dir}:/docker-entrypoint-initdb.d:ro", $PgImage) + $PgArgs
  if ($alias) { $a = @('--network-alias', $alias) + $a }
  if (-not (Run-Detached $name $a)) { return $false }
  for ($i = 0; $i -lt 200; $i++) { if ((Dk logs $name) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $name pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  return $true
}


# builds hold one slot of the harness 'build' lease class (lab-throughput.ps1; OB1_LAB_BUILD_LEASE=off is never set)
. (Join-Path $ct 'lab-throughput.ps1')
# the mutants: contract-test/outcome-mutants.json (file, from, to). A src/ file is mounted over the lab workbench (no build).
$mutFile = $null
$mutRow = $null
if ($Mutant) {
  $all = Get-Content -Raw (Join-Path $PSScriptRoot 'outcome-mutants.json') | ConvertFrom-Json
  $mutRow = @($all | Where-Object { $_.name -eq $Mutant })[0]
  if (-not $mutRow) { Write-Host "REFUSED: unknown mutant '$Mutant' ($(@($all | ForEach-Object { $_.name }) -join ', '))"; exit 2 }
  $orig = Get-Content -Raw (Join-Path $wb $mutRow.file)
  $origN = $orig -replace "`r`n", "`n"
  if (-not $origN.Contains($mutRow.from)) { Write-Host "REFUSED: mutant $Mutant does not apply to $($mutRow.file)"; exit 2 }
  $mutFile = Join-Path $env:TEMP "$P-mutant-$Mutant.ts"
  [System.IO.File]::WriteAllText($mutFile, $origN.Replace($mutRow.from, $mutRow.to), (New-Object System.Text.UTF8Encoding $false))
  Write-Host "MUTANT $Mutant : $($mutRow.file)"
}

function Run-OjTests {
  $o = Lab-Docker 3000 @('run', '--rm', '--label', $label, '--network', $net, '-v', "$(Join-Path $wb 'src/outcome/outcome_integration_test.ts'):/app/src/outcome/outcome_integration_test.ts:ro",
    '-e', "OJ_BASE=http://$P-wb:8000", '-e', "OJ_KEY=$key", '-e', "OJ_SVC=$svcKey", '-e', "OJ_WB=http://${wbs}:8000", '-e', "OJ_DOOR=$door", '-e', 'OJ_PGSS=1',
    '-e', "OJ_FA_ISSUER=$faIssuer", '-e', "OJ_FA_CLIENT=$faClient", '-e', "OJ_FA_SECRET=$faSecret",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', 'src/outcome/outcome_integration_test.ts')
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  foreach ($x in @($key, $door, $svcKey, $wsKey, $faSecret)) { $clean = $clean -replace [regex]::Escape($x), '<redacted>' }
  return $clean
}
# (re)start the two workbenches, optionally with ONE mutated source file mounted over their copy
function Start-OjWorkbenches([string]$mutPath = '', [string]$mfile = '') {
  foreach ($n in @("$P-wb", $wbs)) { $null = Dk rm -f -v $n }
  $mount = @(); if ($mutPath) { $mount = @('-v', "${mutPath}:/app/${mfile}:ro") }
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + $mount + @($wbTag))
  $null = Run-Detached $wbs (@('--network-alias', $wbs) + $wbsArgs + $mount + @($wbTag))
  return ((Wait-Http "http://$P-wb:8000/health" 90) -and (Wait-Http "http://${wbs}:8000/health" 90))
}

try {
  Write-Host "== rwr-import-joinup lab run  owner=$Id  net=$net  mutant=$Mutant  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  $order = @($chain | ForEach-Object { $_[1] })
  Check ($chain.Count -gt 50) "the chain is the real one ($($chain.Count) migrations)"
  foreach ($need in @('794-init-import-batch.sql', '799-init-file-score.sql', '804-init-jobs-owner-scope.sql', '806-init-import-override.sql', '650-init-document-gaps.sql')) {
    Check ($order -contains $need) "the chain mounts $need (this item adds no migration of its own: nothing is cached)"
  }
  Check (-not (@($order | Where-Object { $_ -match 'outcome|joinup' }).Count)) 'and no outcome / joinup migration is mounted'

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
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" -t $wbTag $wb }
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'outcome|ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its FULL build test gate passed, src/outcome/ included)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" --target test -t $wbTestTag $wb }; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 20 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (this tree's test stage) built"
    $script:made.images += $wbTestTag
  }
  $gl = (Dk image inspect --format '{{ index .Config.Labels "ai-stack.lab.gate" }}' $wbTag | Out-String).Trim()
  Check ($gl -ne 'skipped') "the workbench image's gate label is '$gl' (not skipped)"

  Write-Host '[4] the lab'
  $db = "$P-db"
  # rwr-joinup-gate-r2: the LAB database (never prod) preloads pg_stat_statements so OJ7 can count the candidate read over the served route
  if (-not (Start-Db $db $stage 'openbrain-db' @('postgres', '-c', 'shared_preload_libraries=pg_stat_statements'))) { throw 'db' }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA lab_pgss' -c 'CREATE EXTENSION pg_stat_statements SCHEMA lab_pgss'
  Check ($script:rc -eq 0) 'the lab database counts statements (pg_stat_statements in the lab-only schema lab_pgss): OJ7 counts the candidate read on the served route'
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
    $mfile = $mutRow.file
    $wbArgs += @('-v', "${mutFile}:/app/${mfile}:ro")
  }
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up"


  # the sign-in workbench (forward-auth), for an administrator acting as a person
  $door = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
  $faSecret = -join ((48..57 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
  $faIssuer = 'https://authentik.lab.invalid/application/o/import-outcome/'; $faClient = "oj-client-$rand"
  $wbs = "$P-wbs"
  $wbsArgs = @()
  for ($i = 0; $i -lt $wbArgs.Count; $i++) {
    if ($wbArgs[$i] -eq '-e' -and $wbArgs[$i + 1] -like 'WORKSPACE_IDENTITY_HEADER=*') { $i++; continue }
    $wbsArgs += $wbArgs[$i]
  }
  $wbsArgs += @('-e', "WORKSPACE_DOOR_KEY=$door", '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$faIssuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient",
    '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret", '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=research-admins', '-e', "WORKSPACE_DEFAULT_SUB=ojdefault-$rand")
  $null = Run-Detached $wbs (@('--network-alias', $wbs) + $wbsArgs + @($wbTag))
  $sUp = Wait-Http "http://${wbs}:8000/health" 90
  Check $sUp "$wbs (sign-in, forward-auth, the same database and stubs) is up"

  Write-Host '[5a] the integration test (OJ0-OJ7, src/outcome/outcome_integration_test.ts)'
  $dumpCmd = 'pg_dump -U postgres -d openbrain --schema-only -n public'
  $dumpFilter = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
  $schemaBefore = & $dumpFilter (Dk exec $db sh -c "$dumpCmd")
  $clean = Run-OjTests
  Save 'outcome-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^OJ\d|error:|Assertion|=> |^\s+(left|right|expected)' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Mutant) { Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 1) "MUTANT $Mutant is killed ($($sum.Value))" }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 8) "the integration test ($($sum.Value))" }

  if ($AllLabMutants -and -not $Mutant) {
    Write-Host '[5e] every lab mutant, against the same database (the two workbenches restart with ONE mutated file mounted)'
    $allRows = Get-Content -Raw (Join-Path $PSScriptRoot 'outcome-mutants.json') | ConvertFrom-Json
    foreach ($row in @($allRows | Where-Object { $_.lab })) {
      $origM = ((Get-Content -Raw (Join-Path $wb $row.file)) -replace "`r`n", "`n")
      if (-not $origM.Contains($row.from)) { Fail "mutant $($row.name) does not apply to $($row.file)"; continue }
      $mf = Join-Path $env:TEMP "$P-m-$($row.name).ts"
      [System.IO.File]::WriteAllText($mf, $origM.Replace($row.from, $row.to), (New-Object System.Text.UTF8Encoding $false))
      $script:made.dirs += $mf
      if (-not (Start-OjWorkbenches $mf $row.file)) { Fail "mutant $($row.name): the mutated workbench did not start"; continue }
      $mc = Run-OjTests
      $ms = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($mc)
      $failedCases = @(($mc -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -split ' \.\.\. ')[0].Trim() -replace '^(OJ\d+).*', '$1' } | Select-Object -Unique)
      Save "mutant-$($row.name).log" ((($mc -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \|' }) -join "`n")
      Check ($ms.Success -and [int]$ms.Groups[3].Value -ge 1) "MUTANT $($row.name) is killed ($($ms.Value); fails: $($failedCases -join ' '))"
    }
    $null = Start-OjWorkbenches
  }

  if (-not $Mutant) {
    Write-Host '[5b] the workbench logs name no planted marker'
    foreach ($n in @("$P-wb", $wbs)) {
      $wlog = Dk logs --tail 4000 $n
      Save "$n.log" ($wlog -replace [regex]::Escape($door), '<door>' -replace [regex]::Escape($faSecret), '<fa>')
      Check ($wlog -notmatch 'OJPRIV|OJBPRIV|OJSHARED|OJSIGNIN|OJCLAIM|PRIVATEOFB|oj2[a-z]-|oj5') "$n log names no planted marker, text, title or file name"
    }
    Write-Host '[5c] this item changed no schema'
    $schemaAfter = & $dumpFilter (Dk exec $db sh -c "$dumpCmd")
    Check ($schemaBefore.Length -gt 1000 -and $schemaAfter -eq $schemaBefore) "the lab database's schema (tables, columns, functions, grants, policies) after the integration tests, the mutant restarts and every read equals the schema before them ($($schemaBefore.Length) characters): this item added nothing"
    Save 'schema-compare.log' "equal=$($schemaAfter -eq $schemaBefore) chars=$($schemaBefore.Length)"
    if ($schemaAfter -ne $schemaBefore) { Save 'schema-diff.log' ((Compare-Object ($schemaBefore -split "`n") ($schemaAfter -split "`n") | Select-Object -First 60 | ForEach-Object { "$($_.SideIndicator) $($_.InputObject)" }) -join "`n") }
    $nm = (Dk exec $db psql -U postgres -d openbrain -tAc "select count(*) from information_schema.columns where table_schema='public' and (column_name ~ '(outcome|passage|claim|topic|name|match|duplicate)s?_(count|total|cache)$' or table_name ~ 'outcome')").Trim()
    Check ($nm -eq '0') "no cache of counts exists (a column or table named like one: $nm)"
  }

  if (-not $Mutant) {
    Write-Host '[5d] Dredd over the two outcome operations (generated/openapi.json against the lab workbench; the hooks seed a batch of the caller)'
    $dreddTag = "rw-dredd:wt-$short"
    $null = Dk image inspect $dreddTag
    if ($script:rc -ne 0) {
      $o = Dk build --label $label -t $dreddTag -f (Join-Path $ct 'dredd.Dockerfile') $ct
      Check ($script:rc -eq 0) "built $dreddTag"
    }
    $script:made.images += $dreddTag
    $gen = Join-Path $wb 'src\contracts\generated'
    $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://$P-wb:8000", '--names')
    $bNames = @(($names -replace '\x1b\[[0-9;]*m', '' -split '\r?\n') | Where-Object { $_ -match '^info: (/workbench/intake/outcomes/(?:jobs|batches)/\{id\}.*)$' } | ForEach-Object { $Matches[1].Trim() })
    Save 'dredd-outcome-names.log' ($bNames -join "`n")
    Check ($bNames.Count -ge 2) "Dredd names: $($bNames.Count) transactions of the two outcome operations selected (--only); an empty selection would run the whole contract"
    $onlyArgs = @(); foreach ($n in $bNames) { $onlyArgs += @('--only', $n) }
    $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${ct}:/ct:ro", $dreddTag,
        '/spec/openapi.json', "http://$P-wb:8000", '--header', "X-Brain-Key: $key", '--header', 'X-Test-Sub: lab-outcome-0001', '--hookfiles=/ct/dredd-hooks.js') + $onlyArgs)
    $clean = ($o -replace $key, '***') -replace '\x1b\[[0-9;]*m', ''
    Save 'dredd-import-outcome.log' $clean
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^(fail|error):|^\s+(expected|real|body)' } | Select-Object -First 40) { Write-Host "    $l" }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and [int]$dm.Groups[1].Value -ge 2) "Dredd over the outcome routes: $($dm.Value) (both 200 transactions passing; none failing or erroring)"
    $pl = @(($clean -split '\r?\n') | Where-Object { $_ -match '^pass: ' })
    Check (@($pl | Where-Object { $_ -match '^pass: GET \(200\) /workbench/intake/outcomes/jobs/[0-9a-f-]{36}' }).Count -ge 1) 'Dredd passed the job outcome transaction (GET 200)'
    Check (@($pl | Where-Object { $_ -match '^pass: GET \(200\) /workbench/intake/outcomes/batches/[0-9a-f-]{36}' }).Count -ge 1) 'Dredd passed the batch outcome transaction (GET 200)'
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


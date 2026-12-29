# run-any-place-tests.ps1 - the disposable lab run for rw-imports-any-place: an import into the library, a document or an idea, for one person or
# for everyone. NO migration: the initdb chain is the real one unchanged, and [5c] proves the schema is the same after the run.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-any-place-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>]
#     [-Prebuilt] [-KeepImages] [-Mutant <name>] [-AllLabMutants] [-Src <dir>] [-RsSrc <dir>] [-Filter <regex>]
#
# -Subnet is REQUIRED (harness-subnet.ps1); -Evidence must be absent or empty. -Prebuilt uses images built before under this run's :wt-<id> tags.
# -Src <dir> mounts ANOTHER src folder over the workbenches' own (the test file stays this tree's). With the base commit's src it is the RED run.
# -MutantNames <regex>, with -AllLabMutants: only the lab mutants whose name matches.
# -RsSrc <dir> runs ANOTHER research-service folder instead of this tree's (AP10). With the base commit's it is that case's RED run.
# -Mutant / -AllLabMutants: contract-test/any-place-mutants.json (file, from, to); one mutated file is mounted over the workbench's copy and the
# integration test must FAIL.
#
# Every docker call goes through Lab-Docker, which refuses a published port, a network other than this run's, a network that is not --internal
# on the pinned subnet, macvlan / ipvlan, any 192.168.x address, any ai-stack_* / open-brain_* name, any :local image, docker compose and a
# build tag that is not :wt-<id>[-suffix]. Everything is labelled ai-stack.harness.owner=<Id> and removed at the end.
# It never touches the live stack. Exit 0 = every check passed (with -Mutant: the run went red as it must).
param(
  [string]$Id = 'wt-rw-imports-any-place',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$Mutant = '',
  [switch]$AllLabMutants,
  [string]$MutantNames = '',
  [string]$Src = '',
  [string]$RsSrc = '',
  [string]$Filter = '',
  [string]$TestFile = '',   # another test file to run in this lab instead of the integration test (a measurement)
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
$P = "rwap-$rand"
$net = "$P-net"
$nodeTag = 'node:22-slim'  # the viewer's runtime family; present locally (the lab pulls nothing)
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
$rsTag = "openbrain-research:wt-$short-test"; $rsDir = Join-Path $ob1 'integrations\research-service'
$rsKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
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
# rw-lab-runners-shared: the process call and the engine retry are shared (lab-docker.ps1)
. (Join-Path $PSScriptRoot 'lab-docker.ps1')
function Lab-Docker([int]$TimeoutSec, [string[]]$a) {
  $why = Test-LabDockerArgs $a
  if ($why) { Write-Host "  SHIM REFUSED: $why :: docker $($a -join ' ')"; $script:rc = 2; $script:fail++; return "REFUSED: $why" }
  return (Invoke-LabDockerProc $TimeoutSec $a)
}
function Dk { Lab-Docker 300 ([string[]]@($args | ForEach-Object { $_ })) }
function DkLong { Lab-Docker 14400 ([string[]]@($args | ForEach-Object { $_ })) }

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
# the mutants: contract-test/any-place-mutants.json (file, from, to). A src/ file is mounted over the lab workbench (no build).
$mutFile = $null
$mutRow = $null
if ($Mutant) {
  $all = Get-Content -Raw (Join-Path $PSScriptRoot 'any-place-mutants.json') | ConvertFrom-Json
  $mutRow = @($all | Where-Object { $_.name -eq $Mutant })[0]
  if ($mutRow -and $mutRow.service) { Write-Host "REFUSED: $Mutant is in the research service; use -AllLabMutants -MutantNames $Mutant"; exit 2 }
  if (-not $mutRow) { Write-Host "REFUSED: unknown mutant '$Mutant' ($(@($all | ForEach-Object { $_.name }) -join ', '))"; exit 2 }
  $orig = Get-Content -Raw (Join-Path $wb $mutRow.file)
  $origN = $orig -replace "`r`n", "`n"
  if (-not $origN.Contains($mutRow.from)) { Write-Host "REFUSED: mutant $Mutant does not apply to $($mutRow.file)"; exit 2 }
  $mutFile = Join-Path $env:TEMP "$P-mutant-$Mutant.ts"
  [System.IO.File]::WriteAllText($mutFile, $origN.Replace($mutRow.from, $mutRow.to), (New-Object System.Text.UTF8Encoding $false))
  Write-Host "MUTANT $Mutant : $($mutRow.file)"
}

$script:testMount = if ($mutFile) { @('-v', "${mutFile}:/app/$($mutRow.file):ro") } else { @() } # a mutated workbench file, for what the test itself calls (the sweep that a restart makes)
function Run-ApTests {
  $o = Lab-Docker 3000 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "$(if ($TestFile) { $TestFile } else { Join-Path $wb 'src/batch/any_place_integration_test.ts' }):/app/src/batch/any_place_integration_test.ts:ro",
    '-e', "AP_WB=http://${wbs}:8000", '-e', "AP_RS=http://$P-rs:8000", '-e', "AP_RS_KEY=$rsKey", '-e', "AP_DOOR=$door", '-e', "AP_FA_ISSUER=$faIssuer", '-e', "AP_FA_CLIENT=$faClient", '-e', "AP_FA_SECRET=$faSecret",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw") + $script:testMount + @($wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write') + $(if ($Filter) { @('--filter', "/$Filter/") } else { @() }) + @('src/batch/any_place_integration_test.ts'))
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  foreach ($x in @($key, $door, $svcKey, $wsKey, $faSecret, $rsKey)) { $clean = $clean -replace [regex]::Escape($x), '<redacted>' }
  return $clean
}
# (re)start the research service, optionally with ONE mutated source file mounted over its copy, or from another folder (-RsSrc)
function Start-ApResearch([string]$mutPath = '', [string]$mfile = '') {
  $null = Dk rm -f -v "$P-rs"
  $a = @('--network-alias', 'openbrain-research', '-e', 'PORT=8000', '-e', "DB_HOST=$db", '-e', 'DB_USER=ob_app_memory', '-e', "DB_PASSWORD=$appPw", '-e', "MCP_ACCESS_KEY=$key",
    '-e', "RESEARCH_CALLERS=owui-tool=owui:$rsKey", '-e', 'CHAT_API_BASE=http://stub-seams:8080/v1', '-e', 'EMBEDDING_API_BASE=http://stub-seams:8080/v1',
    '-e', 'CURATOR_URL=http://stub-seams:8080', '-e', 'SEARCH_API_BASE=http://stub-seams:8080', '-e', 'CHAT_API_KEY=lab-stub-key', '-e', 'RESEARCH_BRANCH_LLM_KEY=lab-stub-branch-key',
    '-e', "WORKBENCH_URL=http://$P-wb:8000", '-e', "WORKBENCH_KEY=$key", '-e', 'FETCH_PROXY_URL=', '-e', 'OWUI_BASE_URL=', '-e', 'CALLBACK_MIN_AGE_MS=0', '-e', 'CURATOR_FILE_ATTEMPTS=1',
    '-e', 'BOUNDARY_IDEA_DRAIN_MS=86400000', '-e', 'RESEARCH_LANE_REFRESH_MS=1000', '-e', 'WORKSPACE_DEFAULT_SUB=', '-e', 'NO_COLOR=1')
  if ($mutPath) { $a += @('-v', "${mutPath}:/app/${mfile}:ro") }
  elseif ($RsSrc) { $a += @('-v', "$((Resolve-Path $RsSrc).Path):/rs:ro", '-w', '/rs') }
  $null = Run-Detached "$P-rs" ($a + @($rsTag, 'deno', 'run', '--no-lock', '--unstable-net', '--allow-net', '--allow-env', 'index.ts'))
  return (Wait-Http "http://$P-rs:8000/health" 60)
}
# (re)start the two workbenches, optionally with ONE mutated source file mounted over their copy
function Start-ApWorkbenches([string]$mutPath = '', [string]$mfile = '') {
  foreach ($n in @("$P-wb", $wbs)) { $null = Dk rm -f -v $n }
  $mount = @(); if ($mutPath) { $mount = @('-v', "${mutPath}:/app/${mfile}:ro") }
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + $mount + @($wbTag))
  $null = Run-Detached $wbs (@('--network-alias', $wbs) + $wbsArgs + $mount + @($wbTag))
  return ((Wait-Http "http://$P-wb:8000/health" 90) -and (Wait-Http "http://${wbs}:8000/health" 90))
}

try {
  Write-Host "== rw-imports-any-place lab run  owner=$Id  net=$net  mutant=$Mutant  evidence=$Evidence"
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
    Check ($order -contains $need) "the chain mounts $need (this item adds no migration)"
  }

  Write-Host '[2] the internal network'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true


  Write-Host '[3] images'
  if ($Prebuilt) {
    foreach ($t in @($wbTag, $wbTestTag, $rsTag)) {
      $null = Dk image inspect $t
      Check ($script:rc -eq 0) "prebuilt image $t is present"
      if ($script:rc -ne 0) { throw "prebuilt $t" }
      $script:made.images += $t
    }
  } else {
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" -t $wbTag $wb }
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'any_place|ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its FULL build test gate passed, src/batch/ included)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" --target test -t $wbTestTag $wb }; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 20 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (this tree's test stage) built"
    $script:made.images += $wbTestTag
    # the research service's own test stage: its build runs that service's offline suite, and it holds index.ts as it ships
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --no-cache --progress=plain --label $label --target test -t $rsTag $rsDir }
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-research.log' ((($clean -split "`n") | Where-Object { $_ -match 'ok \||FAILED|error|held source' } | Select-Object -Last 60) -join "`n")
    $rg = ([regex]'ok \| (\d+) passed \| 0 failed').Match($clean)
    Check ($script:rc -eq 0 -and $rg.Success) "$rsTag built: the research service's offline suite ($($rg.Value))"
    if ($script:rc -ne 0) { throw 'build research' }
    $script:made.images += $rsTag
  }
  $gl = (Dk image inspect --format '{{ index .Config.Labels "ai-stack.lab.gate" }}' $wbTag | Out-String).Trim()
  Check ($gl -ne 'skipped') "the workbench image's gate label is '$gl' (not skipped)"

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
  # the boundary slots grant to ob_app_memory only once it exists (as the restore runbook re-applies them); 796 after 420, whose rule it replaces
  foreach ($f in @('init-request-boundary.sql', 'init-boundary-digest.sql', 'init-boundary-ideas.sql', 'init-personal-reports-private.sql')) {
    $null = Dk cp (Join-Path $dockerDir $f) "${db}:/tmp/again.sql"
    $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/again.sql
    Check ($script:rc -eq 0) "$f again, now that ob_app_memory exists"
  }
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
  $null = Run-Detached "$P-target" @('--network-alias', 'stub-target', '--network-alias', 'agency.lab.gov', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-target.ts')
  $null = Run-Detached "$P-gate" @('--network-alias', 'stub-gate', '-v', $ctMount, '-e', "STUB_GATE_KEY=$gateKey", '-e', 'STUB_GATE_ALLOW=stub-target:8080,agency.lab.gov:8080',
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
  if ($Src) { $wbArgs += @('-v', "$((Resolve-Path $Src).Path):/app/src:ro"); Write-Host "  the workbenches run the src folder $Src" }
  if ($mutFile) {
    $mfile = $mutRow.file
    $wbArgs += @('-v', "${mutFile}:/app/${mfile}:ro")
  }
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up"


  # the sign-in workbench (forward-auth), for an administrator acting as a person
  $door = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
  $faSecret = -join ((48..57 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
  $faIssuer = 'https://authentik.lab.invalid/application/o/any-place/'; $faClient = "ap-client-$rand"
  $wbs = "$P-wbs"
  $wbsArgs = @()
  for ($i = 0; $i -lt $wbArgs.Count; $i++) {
    if ($wbArgs[$i] -eq '-e' -and $wbArgs[$i + 1] -like 'WORKSPACE_IDENTITY_HEADER=*') { $i++; continue }
    $wbsArgs += $wbArgs[$i]
  }
  $wbsArgs += @('-e', "WORKSPACE_DOOR_KEY=$door", '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$faIssuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient",
    '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret", '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=research-admins', '-e', "WORKSPACE_DEFAULT_SUB=apdefault-$rand")
  $null = Run-Detached $wbs (@('--network-alias', $wbs) + $wbsArgs + @($wbTag))
  $sUp = Wait-Http "http://${wbs}:8000/health" 90
  Check $sUp "$wbs (sign-in, forward-auth, the same database and stubs) is up"

  # the REAL research service over the same database, its model, search and curator stubbed (AP10); it fetches nothing
  $null = Run-Detached "$P-seams" @('--network-alias', 'stub-seams', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw", '--entrypoint', 'deno', $wbTestTag,
    'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research-seams.ts')
  Check (Start-ApResearch) "$P-rs (the research service$(if ($RsSrc) { ', from ' + $RsSrc })) is up"

  Write-Host '[5a] the integration test (AP0-AP13, src/batch/any_place_integration_test.ts)'
  $dumpCmd = 'pg_dump -U postgres -d openbrain --schema-only -n public'
  $dumpFilter = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
  $schemaBefore = & $dumpFilter (Dk exec $db sh -c "$dumpCmd")
  $clean = Run-ApTests
  if ($env:AP_RAW) { [System.IO.File]::WriteAllText($env:AP_RAW, $clean) }
  Save 'any-place-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^AP\d|AP5TABLE|^AP10|error:|Assertion|=> |^\s+(left|right|expected)' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Mutant) { Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 1) "MUTANT $Mutant is killed ($($sum.Value))" }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge $(if ($Filter) { 1 } else { 17 })) "the integration test ($($sum.Value))" }

  if ($AllLabMutants -and -not $Mutant -and -not $Src) {
    Write-Host '[5e] every lab mutant, against the same database (the two workbenches restart with ONE mutated file mounted)'
    $allRows = Get-Content -Raw (Join-Path $PSScriptRoot 'any-place-mutants.json') | ConvertFrom-Json
    # the control: the same tests with nothing mutated, on this used database. Each run plants its own people and texts, so it must pass here before
    # the first mutant and after the last one; if it did not, a red mutant would prove nothing.
    $control = {
      param([string]$when)
      $Filter = ''; $script:testMount = @()
      $cc = Run-ApTests
      $cs = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($cc)
      Save "control-$when.log" ((($cc -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||error:|Assertion' }) -join "`n")
      Check ($cs.Success -and $cs.Groups[1].Value -eq 'ok' -and [int]$cs.Groups[2].Value -ge 17) "CONTROL $when the mutants, nothing mutated: green ($($cs.Value))"
    }
    & $control 'before'
    $rsMutated = $false # the research service's rows are the last in the file
    foreach ($row in @($allRows | Where-Object { $_.lab -and ($_.name -match $MutantNames) })) {
      $ofRs = $row.service -eq 'research'
      $origM = ((Get-Content -Raw (Join-Path $(if ($ofRs) { $rsDir } else { $wb }) $row.file)) -replace "`r`n", "`n")
      if (-not $origM.Contains($row.from)) { Fail "mutant $($row.name) does not apply to $($row.file)"; continue }
      $mf = Join-Path $env:TEMP "$P-m-$($row.name).ts"
      [System.IO.File]::WriteAllText($mf, $origM.Replace($row.from, $row.to), (New-Object System.Text.UTF8Encoding $false))
      $script:made.dirs += $mf
      if ($ofRs -and -not $rsMutated) { $null = Start-ApWorkbenches; $rsMutated = $true } # the workbenches as they are, beside the mutated service
      $upM = if ($ofRs) { Start-ApResearch $mf $row.file } else { Start-ApWorkbenches $mf $row.file }
      if (-not $upM) { Fail "mutant $($row.name): the mutated workbench did not start"; continue }
      $script:testMount = if ($ofRs) { @() } else { @('-v', "${mf}:/app/$($row.file):ro") }
      $Filter = [string]$row.filter   # the case that must go red (and AP0, the sign-in)
      $mc = Run-ApTests
      $Filter = ''
      $ms = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($mc)
      $failedCases = @(($mc -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -split ' \.\.\. ')[0].Trim() -replace '^(AP\d+).*', '$1' } | Select-Object -Unique)
      Save "mutant-$($row.name).log" ((($mc -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \|' }) -join "`n")
      Check ($ms.Success -and [int]$ms.Groups[3].Value -ge 1) "MUTANT $($row.name) is killed ($($ms.Value); fails: $($failedCases -join ' '))"
    }
    $script:testMount = @()
    $null = Start-ApWorkbenches; $null = Start-ApResearch
    & $control 'after'
  }

  if (-not $Mutant -and -not $Src) {
    Write-Host '[5b] the workbench logs name no planted marker'
    foreach ($n in @("$P-wb", $wbs, "$P-rs")) {
      $wlog = Dk logs --tail 4000 $n
      Save "$n.log" ($wlog -replace [regex]::Escape($door), '<door>' -replace [regex]::Escape($faSecret), '<fa>')
      Check ($wlog -notmatch 'apx[0-9a-f]{10}|apr[0-9a-f]{10}|ap1(library|idea|document)|AP[1-8] ') "$n log names no planted marker, text, title or file name"
    }
    Write-Host '[5c] this item changed no schema'
    $schemaAfter = & $dumpFilter (Dk exec $db sh -c "$dumpCmd")
    Check ($schemaBefore.Length -gt 1000 -and $schemaAfter -eq $schemaBefore) "the lab database's schema (tables, columns, functions, grants, policies) after the integration tests, the mutant restarts and every read equals the schema before them ($($schemaBefore.Length) characters): this item added nothing"
    Save 'schema-compare.log' "equal=$($schemaAfter -eq $schemaBefore) chars=$($schemaBefore.Length)"
    if ($schemaAfter -ne $schemaBefore) { Save 'schema-diff.log' ((Compare-Object ($schemaBefore -split "`n") ($schemaAfter -split "`n") | Select-Object -First 60 | ForEach-Object { "$($_.SideIndicator) $($_.InputObject)" }) -join "`n") }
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


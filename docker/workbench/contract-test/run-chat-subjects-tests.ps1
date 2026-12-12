# run-chat-subjects-tests.ps1 - the disposable lab run for rwr-chat-subjects-api (research workbench redesign): a chat (room) about a document,
# the library, a choice a run stopped at, or a source (slot 800: the room table's subject kind check), with two identities, planted private
# markers and a STUB gateway named llama-cpp (never the live gateway, never a real LiteLLM key).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-chat-subjects-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>] [-Red] [-NoSweep]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16); -Evidence must be absent or empty.
# -Red runs THIS tree's integration test against a workbench built from -BaseSha (the OB1 base before this item): the chat cases must FAIL there.
# -NoSweep skips the viewer build and the route-wide isolation sweep.
#
# LAB DOCKER SHIM (as run-doc-changes-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network other than
# this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x address, any ai-stack_* /
# open-brain_* name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix]. Everything is labelled
# ai-stack.harness.owner=<Id> and removed at the end; the run checks nothing labelled <Id> is left and no :local image changed.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (slot 800 included)
#   2. one internal network on the pinned subnet
#   3. builds openbrain-workbench:wt-<id> (its build test gate runs src/rooms/, subjects_test.ts included) and its test stage (and the viewer, for the sweep)
#   4. the lab: database (chain + fixtures.sql; the workbench logs in as ob_workbench, the production shape), a stub embedder (counts calls by key),
#      stub research service, PostgREST + the OB1 rest Caddy, the STUB GATEWAY (aliases llama-cpp and llama-cpp-upstream), the workbench (vault = a real
#      git repo; WORKSPACE_DEFAULT_SUB = A, so A is the identity that may see its private views; B comes by the identity header and never may) and a
#      second workbench whose chat URL is the upstream host (a bypass)
#   5. src/rooms/subjects_integration_test.ts (S0-S9); the migration case (check-chat-subjects.sql; revert, revert, init, init, revert, init with a
#      schema-only pg_dump byte-compared); the planted markers searched in the workbench log; then the isolation sweep, response walk on and off
#   6. the evidence gate, then teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red: the chat cases FAILED).
param(
  [string]$Id = 'wt-rwr-chat-subjects-api',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseSha = '4c0b452c',
  [string]$WorkRoot = '',
  [switch]$Red,
  [switch]$Prebuilt,
  [switch]$NoSweep,
  [switch]$KeepImages,
  [string]$SkipCases = '',
  [switch]$MountTests,
  [switch]$NoSignIn,
  [string]$BaseRoomsFrom = ''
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
$P = "rwcs-$rand"
# run-private working folder: NOT directly in %TEMP% (an outside sweep removed the stage dirs mid-build); -WorkRoot overrides
if (-not $WorkRoot) { $WorkRoot = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'ai-stack-lab' }
$RunDir = Join-Path $WorkRoot $P
New-Item -ItemType Directory -Force $RunDir | Out-Null
$net = "$P-net"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"; $viewerTag = "openbrain-wiki-viewer:wt-$short"
if ($Red) { $wbTag = "openbrain-workbench:wt-$short-base" }
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$wsKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$chatKey = 'lab-chat-' + (-join ((48..57 + 97..102) | Get-Random -Count 24 | ForEach-Object { [char]$_ }))
$privKey = 'lab-priv-' + (-join ((48..57 + 97..102) | Get-Random -Count 24 | ForEach-Object { [char]$_ }))
$aSub = 'subj-alice-' + $rand
$chatModel = 'lab-chat-model'
if (-not $Evidence) { $Evidence = Join-Path $WorkRoot "$P-evidence" }
$evStage = Join-Path $RunDir "evstage"; New-Item -ItemType Directory -Force $evStage | Out-Null
$stage = Join-Path $RunDir "initdb"
$vault = Join-Path $RunDir "vault"; New-Item -ItemType Directory -Force $vault | Out-Null
# the vault the workbench and the tests share is a NAMED VOLUME (seeded from this temp dir below), not a bind mount of it: on a busy Windows
# host the bind mount made every git call tens of seconds slow (a `git log` of a 300-commit vault took 22 s) and the integration step
# timed out (rwr-doc-versions-api attempt 6)
$vaultVol = "$P-vault"
foreach ($fx in @(@('content/tool/tool-fixture', 'Tool Fixture', 'An entity page about contract retrieval fixtures.'),
    @('content/source/11111111-1111-4111-8111-111111111111', 'Active fixture source', 'Leaf.'),
    @('content/source/22222222-2222-4222-8222-222222222222', 'Suppressed fixture source', 'Leaf.'))) {
  $fxPath = Join-Path $vault ($fx[0] + '.md')
  New-Item -ItemType Directory -Force (Split-Path -Parent $fxPath) | Out-Null
  [System.IO.File]::WriteAllText($fxPath, "---`ntitle: $($fx[1])`n---`n$($fx[2])`n", (New-Object System.Text.UTF8Encoding $false))
}
. (Join-Path $PSScriptRoot 'evidence-gate.ps1')

$script:fail = 0
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @($evStage, $stage, $vault, $RunDir) }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) {
  $t = $text -replace [regex]::Escape($key), '<key>' -replace [regex]::Escape($wsKey), '<ws-key>' -replace [regex]::Escape($chatKey), '<chat-key>' -replace [regex]::Escape($privKey), '<priv-key>'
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
function Dk { Lab-Docker 300 ([string[]]$args) }
# every image build holds one slot of the harness 'build' lease class (lab-throughput.ps1 Invoke-LabBuildLease; never set OB1_LAB_BUILD_LEASE=off)
. (Join-Path $PSScriptRoot 'lab-throughput.ps1')
function DkLong { $a = [string[]]$args; Invoke-LabBuildLease $Id $ob1 { Lab-Docker (Get-LabBuildTimeoutSec) $a } }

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
  Write-Host "== rwr-chat-subjects-api lab run  owner=$Id  net=$net  red=$([bool]$Red)  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check (@($chain | Where-Object { $_[1] -eq '800-init-chat-subjects.sql' }).Count -eq 1) "the chain mounts 800-init-chat-subjects.sql ($($chain.Count) migrations)"

  Write-Host '[2] the internal network'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true

  Write-Host '[3] images'
  if ($Prebuilt) {
    foreach ($t in @($wbTag, $wbTestTag) + $(if ($Red -or $NoSweep) { @() } else { @($viewerTag) })) {
      $null = Dk image inspect $t
      Check ($script:rc -eq 0) "prebuilt image $t is present"
      if ($script:rc -ne 0) { throw "prebuilt $t" }
      $script:made.images += $t
    }
  } elseif ($Red) {
    $tree = Join-Path $RunDir "tree-$BaseSha"
    New-Item -ItemType Directory -Force $tree | Out-Null
    $script:made.dirs += $tree
    $tar = Join-Path $RunDir "$BaseSha.tar"
    & git -C $ob1 archive --format=tar -o $tar $BaseSha
    & (Join-Path $env:SystemRoot 'System32/tar.exe') -xf $tar -C $tree # the Windows tar (a PATH with Git's tar first reads a C: path as a remote host)
    Remove-Item -Force $tar
    $o = DkLong build --label $label --build-arg "OB1_SHA=$BaseSha" -t $wbTag (Join-Path $tree 'docker/workbench'); Save 'build-workbench-base.log' ($o -split "`n" | Select-Object -Last 40 | Out-String)
    Check ($script:rc -eq 0) "RED: $wbTag built from OB1 $BaseSha"
    $script:made.images += $wbTag
  } else {
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" -t $wbTag $wb
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'rooms/|ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed, src/rooms/ included)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
  if (-not $NoSweep) {
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" --build-context "recipes=$(Join-Path $ob1 'recipes')" -t $viewerTag $viewerDir
    $vclean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'build-viewer.log' ((($vclean -split "`n") | Where-Object { $_ -match 'room|Test Files|Tests |FAIL|notices' } | Select-Object -Last 80) -join "`n")
    Check ($script:rc -eq 0) "$viewerTag built (its workspace stage: vitest incl. test/room.test.tsx, the D9 notices check, tsc + vite build)"
    if ($script:rc -ne 0) { throw 'build viewer' }
    $script:made.images += $viewerTag
    $vt = ([regex]'Tests\s+(\d+) passed').Match($vclean)
    if ($vt.Success) { Pass "workspace unit tests in the image build: $($vt.Groups[1].Value) passed" }
  }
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
  $kindDef = (Dk exec $db psql -U postgres -d openbrain -tAc "select pg_get_constraintdef(c.oid) from pg_constraint c where c.conrelid = 'public.workspace_rooms'::regclass and c.conname = 'workspace_rooms_subject_kind_check'").Trim()
  Check (($kindDef -match 'document') -and ($kindDef -match 'library') -and ($kindDef -match 'choice') -and ($kindDef -match 'source')) "slot 800: the room table's subject kind check is the wide one ($kindDef)"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  . (Join-Path $PSScriptRoot 'ob-workbench-role.ps1'); $wbRole = Use-ObWorkbenchRole $appPw
  Check ($wbRole.role -eq 'ob_workbench') "the workbench logs in as $($wbRole.role) (slot 480: the owner-scoped private reads are executable by it alone)"
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  # rw-inlet-stamp (slot 470): fixtures.sql is legacy-shaped (an unowned idea thought); the LAB switches 470's guards off
  # around this load only and on again right after (the migration has no escape hatch)
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $stampState = "$(Dk exec $db psql -U postgres -d openbrain -X -A -t -c "SELECT CASE WHEN to_regclass('public.inlet_connections') IS NULL THEN 'absent' WHEN (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_inlet_stamp_thoughts', 'trg_inlet_stamp_sources') AND tgenabled = 'A') = 2 THEN 'on' ELSE 'off' END")".Trim()
  Check ($stampState -eq 'on' -or ($stampState -eq 'absent' -and @($chain | Where-Object { $_[1] -eq '470-init-inlet-stamp.sql' }).Count -eq 0)) "rw-inlet-stamp: slot 470's guards are PRESENT and ALWAYS-enabled again after the fixture load ($stampState; absent passes only on a chain without slot 470)"

  $null = Dk volume create --label $label $vaultVol
  $null = Dk run --rm --label $label --network none --user root -v "${vault}:/src:ro" -v "${vaultVol}:/dst" --entrypoint sh $wbTestTag -c 'cp -a /src/. /dst/'
  Check ($script:rc -eq 0) "the vault volume $vaultVol is seeded"
  $ctMount = "${ct}:/ct:ro"
  # the embedder answers a one-hot vector (index 7 for a text with "nearest probe", else 1023) and counts calls by key; the private-search key is the workbench's own
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '-e', "STUB_PRIVATE_KEY=$privKey", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '/ct/stub-embed-private.ts')
  # the stub gateway: `llama-cpp` (the LiteLLM alias) AND `llama-cpp-upstream` (a model server nothing may call), every request logged with its Host
  $null = Run-Detached "$P-llm" @('--network-alias', 'llama-cpp', '--network-alias', 'llama-cpp-upstream', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-chat.ts')
  $null = Run-Detached "$P-research" @('--network-alias', 'stub-research', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw",
      '-e', "STUB_CALLERS=workspace=workspace:$wsKey", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research.ts')
  $null = Run-Detached "$P-postgrest" @('--network-alias', 'openbrain-postgrest', '-e', "PGRST_DB_URI=postgres://postgres:$pw@openbrain-db:5432/openbrain",
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_DB_POOL=4', '-e', 'PGRST_SERVER_PORT=3000', $PgrstImage)
  $null = Run-Detached "$P-rest" @('--network-alias', 'openbrain-rest', '-v', "$(Join-Path $dockerDir 'Caddyfile'):/etc/caddy/Caddyfile:ro", $CaddyImage)
  if (-not $Red -and -not $NoSweep) {
    $null = Run-Detached "$P-viewer" @('--network-alias', 'openbrain-wiki-viewer', '-e', 'OPEN_BRAIN_URL=http://openbrain-rest', '-e', 'WIKI_NAV_MIN_ROWS=0',
        '-e', 'WIKI_BUILDER=0', '-e', 'WIKI_DB_TCP=openbrain-db:5432', '-e', 'WIKI_DB_PROBE_MS=1000', '-e', 'WIKI_RECONCILE_INTERVAL_MS=5000',
        '-e', 'NODE_OPTIONS=--max-old-space-size=2048', '-e', 'WORKBENCH_URL=http://openbrain-workbench:8000', '-e', "WORKBENCH_KEY=$key",
        '-e', "WIKI_VIEWER_ALLOWED_HOSTS=$P-viewer", '-v', "${vaultVol}:/wiki:ro", $viewerTag)
  }
  $wbArgs = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbRole.role)", '-e', "DB_PASSWORD=$($wbRole.pw)", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', "WORKSPACE_DEFAULT_SUB=$aSub",
      '-e', "WORKBENCH_CHAT_MODEL=$chatModel", '-e', "PRIVATE_EMBEDDING_API_KEY=$privKey",
      '-v', "${vaultVol}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
  # -BaseRoomsFrom <sha> (an ablation, with -Prebuilt): EVERY workbench of the run runs THIS image with src/rooms/{repo,subjects}.ts and routes/rooms.ts of that
  # commit mounted over it, i.e. the base behaviour without a base build. The integration step then expects exactly AL1-AL5 to fail (the red), and a sweep that
  # fails here too is not this item's.
  if ($BaseRoomsFrom) {
    foreach ($f in @('rooms/repo.ts', 'rooms/subjects.ts', 'routes/rooms.ts')) {
      $dst = Join-Path $RunDir ('base-' + ($f -replace '/', '-'))
      $txt = (& git -C $ob1 show "${BaseRoomsFrom}:docker/workbench/src/$f") -join "`n"
      [System.IO.File]::WriteAllText($dst, $txt + "`n", (New-Object System.Text.UTF8Encoding $false))
      $wbArgs += @('-v', "${dst}:/app/src/${f}:ro")
    }
  }
  $chatEnv = @('-e', "WORKBENCH_CHAT_KEY=$chatKey")
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $chatEnv + $wbArgs + @($wbTag))
  $null = Run-Detached "$P-wb-mis" ($chatEnv + $wbArgs + @('-e', 'WORKBENCH_CHAT_URL=http://llama-cpp-upstream:8080/v1', $wbTag))
  # rwr-chat-actas-refuse (cases AL1-AL7): a SIGN-IN workbench (forward-auth, a lab HS256 signer, admin group research-admins) on the same database, vault and
  # stub gateway, so an admin can start a real audited impersonation of A. No default subject (sign-in on); it is never given the header identity's key.
  $faDoor = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
  $faSecret = -join ((48..57 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
  $faIssuer = 'https://authentik.lab.invalid/application/o/actas/'; $faClient = "actas-client-$rand"
  $wbArgsFa = @(); for ($i = 0; $i -lt $wbArgs.Count; $i++) { if ($wbArgs[$i] -eq '-e' -and $wbArgs[$i + 1] -like 'WORKSPACE_DEFAULT_SUB=*') { $i++ } else { $wbArgsFa += $wbArgs[$i] } }
  $faArgs = @('-e', "WORKSPACE_DOOR_KEY=$faDoor", '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$faIssuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient",
      '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret", '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=research-admins', '-e', 'WORKSPACE_FORWARD_AUTH_SIGN_OUT_URL=http://lab.invalid/sign_out')
  if (-not $NoSignIn) { $null = Run-Detached "$P-wb-fa" (@('--network-alias', 'wb-fa') + $chatEnv + $wbArgsFa + $faArgs + @($wbTag)) }
  Check (Wait-Http "http://$P-wb:8000/health" 90) 'the workbench is up'
  Check (Wait-Http "http://$P-wb-mis:8000/health" 90) 'the bypass workbench (chat URL = the upstream host) is up'
  if (-not $NoSignIn) { Check (Wait-Http "http://$P-wb-fa:8000/health" 90) 'the sign-in workbench (forward-auth, admin group research-admins) is up' }
  Check (Wait-Http "http://$P-llm:8080/_log" 30) 'the stub gateway answers'
  if (-not $Red -and -not $NoSweep) { Check (Wait-Http "http://$P-viewer:8080/workspace/" 90) 'the front door (the viewer) answers' }

  Write-Host '[5a] the chat subjects integration test (S0-S9): library, document, choice, source; two identities; planted markers; the stub gateway; the migration check'
  # -MountTests: this working tree's test file over the image's copy (a test-only change then needs no rebuild; a landing builds the committed tree)
  $mt = @(); if ($MountTests) { $mt = @('-v', "$(Join-Path $wb 'src/rooms/subjects_integration_test.ts'):/app/src/rooms/subjects_integration_test.ts:ro") }
  $o = Lab-Docker 3600 (@('run', '--rm', '--label', $label, '--network', $net) + $mt + @(
    '-e', "SUBJ_TEST_BASE=http://$P-wb:8000", '-e', "SUBJ_TEST_MIS_BASE=http://$P-wb-mis:8000", '-e', "SUBJ_TEST_STUB=http://$P-llm:8080", '-e', "SUBJ_TEST_KEY=$key", '-e', "SUBJ_TEST_A_SUB=$aSub",
    '-e', "SUBJ_TEST_SKIP=$SkipCases", '-e', "SUBJ_TEST_FA_BASE=http://$P-wb-fa:8000", '-e', "SUBJ_TEST_FA_DOOR=$faDoor", '-e', "SUBJ_TEST_FA_ISSUER=$faIssuer", '-e', "SUBJ_TEST_FA_CLIENT=$faClient", '-e', "SUBJ_TEST_FA_SECRET=$faSecret",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/rooms/subjects_integration_test.ts'))
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  foreach ($x in @($faDoor, $faSecret)) { $clean = $clean -replace [regex]::Escape($x), '<redacted>' }
  Save 'subjects-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||error:|Assertion|=> ' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Red -or $BaseRoomsFrom) {
    # rwr-chat-actas-refuse: the base (-BaseSha 4c0b452c) already has the subjects; every act-as case (AL1-AL7) must FAIL there and every other case pass
    $failedCases = @(($clean -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -split ' ')[0] })
    Write-Host "  failed on the base: $($failedCases -join ' ')"
    Check ($sum.Success -and (($failedCases | Sort-Object) -join ' ') -eq 'AL1 AL2 AL3 AL4 AL5') "RED: the act-as cases AL1-AL5 fail on the base $BaseSha and nothing else does (AL6 and AL7 are guards that hold on both: nothing private on a shared surface, the library room unchanged) ($($sum.Value))"
  } else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 17) "the chat subjects integration test, AL1-AL7 included ($($sum.Value))" }
  if (-not $sum.Success -or $sum.Groups[1].Value -ne 'ok') { Save 'subjects-integration-tail.log' (($clean -split "`n" | Select-Object -Last 60) -join "`n") }

  # the sign-in workbench served only AL1-AL7: it goes before the sweep and the migration steps, which run on the header-mode workbench alone
  $null = Dk rm -f "$P-wb-fa"
  if (-not $Red) {
    # the planted markers are fixed prefixes in the test: none may reach the workbench's log
    $wlog = Dk logs "$P-wb"
    $hits = @($wlog -split "`n" | Where-Object { $_ -match 'SUBJMARK-' })
    Check ($hits.Count -eq 0) "no planted private marker (document, source, thought, choice, run prompt) in the workbench log ($($hits.Count) hits)"

    # slot 800: pg_dump 16.x prints a random restrict key on every run (two lines, dropped before the compare); the check script; revert, revert, init, init, revert, init - a schema-only pg_dump after each step
    Write-Host '[5b] check-chat-subjects.sql, then revert / init / revert in turn with a schema-only pg_dump byte-compared, init again (slot 800)'
    $q = { param($x) (Dk exec $db psql -U postgres -d openbrain -X -tAc $x).Trim() }
    $run800 = { param($f) $null = Dk cp (Join-Path $dockerDir $f) "${db}:/tmp/rv800.sql"; $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/rv800.sql; [pscustomobject]@{ rc = $script:rc; out = $o } }
    $dump = { $null = Dk exec $db sh -c 'pg_dump -U postgres -d openbrain --schema-only --no-owner | grep -v -E "^.(un)?restrict " > /tmp/schema.sql'; ((Dk exec $db sh -c 'md5sum < /tmp/schema.sql; wc -c < /tmp/schema.sql') -split "`n" | ForEach-Object { ($_ -split '\s+')[0] }) -join '/' }
    $kindSql = "SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = 'public.workspace_rooms'::regclass AND c.conname = 'workspace_rooms_subject_kind_check'"
    $null = Dk cp (Join-Path $dockerDir 'check-chat-subjects.sql') "${db}:/tmp/check800.sql"
    $chk = Dk exec $db psql -X -A -t -q -U postgres -d openbrain -f /tmp/check800.sql
    Save 'check-chat-subjects.log' $chk
    Check (($chk -match 'check: OK') -and ($chk -notmatch 'FAIL')) 'check-chat-subjects.sql: OK on the chain-built table (with the rooms this run made)'
    $dChain = & $dump
    $mine0 = & $q $kindSql
    $roomsBefore = & $q "SELECT count(*) FILTER (WHERE subject_kind NOT IN ('idea','session')) || '/' || count(*) FILTER (WHERE subject_kind IN ('idea','session')) FROM public.workspace_rooms"
    $steps = @()
    foreach ($f in @('revert-chat-subjects.sql', 'revert-chat-subjects.sql', 'init-chat-subjects.sql', 'init-chat-subjects.sql', 'revert-chat-subjects.sql', 'init-chat-subjects.sql')) {
      $r = & $run800 $f
      $steps += [pscustomobject]@{ f = $f; rc = $r.rc; err = [bool]($r.out -match 'ERROR'); kind = (& $q $kindSql); dump = (& $dump); rooms = (& $q "SELECT count(*) FILTER (WHERE subject_kind NOT IN ('idea','session')) || '/' || count(*) FILTER (WHERE subject_kind IN ('idea','session')) FROM public.workspace_rooms") }
    }
    $mine2 = & $q $kindSql
    $rv = @("chain-built: dump $dChain | $mine0 | rooms (new kinds / idea+session) $roomsBefore")
    foreach ($s in $steps) { $rv += "[$($s.f)] exit $($s.rc) error=$($s.err) rooms=$($s.rooms) kind=$($s.kind) dump=$($s.dump)" }
    $rv += "after the last init: $mine2"
    Save 'migration-800.log' ($rv -join "`n")
    foreach ($l in $rv) { Write-Host "    $l" }
    Check (@($steps | Where-Object { $_.rc -eq 0 -and -not $_.err }).Count -eq 6) 'slot 800: revert, revert, init, init, revert, init all exit 0 with no ERROR (each idempotent)'
    # the narrow state (slot 340's check: idea, session): after the first revert, after the second, and after init-then-revert - byte-identical; and it holds no room of a new kind
    Check (($steps[0].kind -notmatch 'library') -and ($steps[0].kind -match 'idea') -and ($steps[0].rooms -match '^0/') -and ($steps[0].dump -eq $steps[1].dump) -and ($steps[0].dump -eq $steps[4].dump) -and ($steps[0].dump -match '^[0-9a-f]{32}/\d+$')) "slot 800: the schema-only dump with the slot reverted is byte-identical after revert, revert again and init-then-revert, the check is slot 340's again and no new-kind room is left ($($steps[0].dump))"
    Check (($steps[2].dump -eq $steps[3].dump) -and ($steps[2].dump -eq $steps[5].dump) -and ($steps[2].dump -eq $dChain) -and ($steps[2].dump -ne $steps[0].dump)) "slot 800: init is idempotent and rebuilds exactly the chain-built schema, byte for byte ($($steps[2].dump))"
    Check (($mine0 -eq $mine2) -and $mine2) 'slot 800: the check definition is the same after the last init as the chain built it'
    $chk2 = Dk exec $db psql -X -A -t -q -U postgres -d openbrain -f /tmp/check800.sql
    Check ($chk2 -match 'check: OK') 'check-chat-subjects.sql: OK after the last init'
    # the revert of a slot that holds new-kind rooms discarded them (stated in the revert's header) and left the idea / session rooms
    Check (($steps[0].rooms -split '/')[1] -eq ($roomsBefore -split '/')[1]) "slot 800: the revert left every idea and session room ($($roomsBefore -split '/' | Select-Object -Last 1))"
  }

  if (-not $Red -and -not $NoSweep) {
    # the sweep runs the workbench as every other sweep lab does: the default identity is the seam's placeholder (no WORKSPACE_DEFAULT_SUB). The private-view
    # cases above needed a default subject; the sweep is about route isolation between A and B, which a default subject changes for the cleanup routes
    $wbArgsSweep = @(); for ($i = 0; $i -lt $wbArgs.Count; $i++) { if ($wbArgs[$i] -eq '-e' -and $wbArgs[$i + 1] -like 'WORKSPACE_DEFAULT_SUB=*') { $i++ } else { $wbArgsSweep += $wbArgs[$i] } }
    $null = Dk rm -f "$P-wb"
    $restart0 = @('--network-alias', 'openbrain-workbench') + $chatEnv + $wbArgsSweep + @($wbTag)
    $null = Dk run -d --name "$P-wb" --label $label --network $net @restart0
    Check (($script:rc -eq 0) -and (Wait-Http "http://$P-wb:8000/health" 90)) 'the workbench restarted for the sweep without a default subject'
    foreach ($walk in @('on', 'off')) {
      if ($walk -eq 'off') {
        $null = Dk rm -f "$P-wb"
        $restart = @('--network-alias', 'openbrain-workbench') + $chatEnv + $wbArgsSweep + @('-e', 'WORKSPACE_RESPONSE_WALK=off', $wbTag)
        $null = Dk run -d --name "$P-wb" --label $label --network $net @restart
        Check (($script:rc -eq 0) -and (Wait-Http "http://$P-wb:8000/health" 90)) 'the workbench restarted with the response walk off'
      }
      Write-Host "[5c] the route-wide isolation sweep (as user A, every registered route - the new ones included - both doors; B's data planted; response walk $walk)"
      $o = Lab-Docker 1800 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${vaultVol}:/vault",
        '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro",
        '-e', "SWEEP_BASE=http://$P-wb:8000", '-e', "SWEEP_VIEWER=http://$P-viewer:8080", '-e', "DOCS_TEST_KEY=$key", '-e', 'DOCS_TEST_VAULT=/vault',
        '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
        '-e', "DB_HOST=$db", '-e', 'DB_USER=postgres', '-e', "DB_PASSWORD=$pw", '-e', 'WIKI_GIT_DIR=/vault', '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
        $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-run', 'src/documents/isolation_sweep_test.ts')
      $clean = ($o -replace '\x1b\[[0-9;]*m', '')
      Save "isolation-sweep-walk-$walk.log" ((($clean -split "`n") | Where-Object { $_ -match '^sweep:|HIT |\.\.\. (ok|FAILED)|^(ok|FAILED) \||error:' }) -join "`n")
      foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^sweep:|HIT ' } | Select-Object -First 60) { Write-Host "    $l" }
      $sw = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
      Check ($sw.Success -and $sw.Groups[1].Value -eq 'ok' -and [int]$sw.Groups[3].Value -eq 0 -and $clean -match 'sweep: \d+ routes') "the two-user isolation sweep, response walk $walk ($($sw.Value))"
      if (-not $sw.Success -or $sw.Groups[1].Value -ne 'ok') { Save "isolation-sweep-walk-$walk-tail.log" (($clean -split "`n" | Select-Object -Last 40) -join "`n") }
    }
  }
  Save 'workbench.log' (Dk logs --tail 120 "$P-wb")
} catch {
  Fail "the run stopped: $_"
} finally {
  Write-Host '[6] teardown'
  foreach ($c in $script:made.containers) { $null = Dk rm -f -v $c }
  if ($script:made.net) { $null = Dk network rm $net }
  $null = Dk volume rm -f $vaultVol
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

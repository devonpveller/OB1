# run-uploads-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-upload-sessions: upload sessions
# (slot 610, /workbench/contract/uploads) - a 200 MB file in pieces across a cut connection, the refusals, two identities,
# the quotas, the 24 h sweep (measured), the slot-610 round trip and check, and Dredd - against a real workbench (logging in
# as ob_workbench) and database.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-uploads-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>] [-Red] [-BaseSha <sha>]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16);
# -Evidence must be absent or empty. -Red runs THIS tree's uploads integration test against a workbench built from -BaseSha
# (aa7ba928, rw-upload-store-offthread, the tree this item builds on): every case must FAIL there (the chain is this tree's, so the tables
# exist; the base workbench has no routes over them).
# -Prebuilt uses images already built under this run's :wt-<id> tags (so a plane lease is held only while the lab runs):
# openbrain-workbench:wt-<id> (or -base with -Red) and its -test tag. Removed at the end unless -KeepImages.
#
# LAB DOCKER SHIM (as run-inlets-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a
# network other than this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver,
# any 192.168.x address, any ai-stack_* / open-brain_* name, any :local image, docker compose, and a build tag that is not
# :wt-<id>[-suffix]. Everything is labelled ai-stack.harness.owner=<Id> (the upload volume too) and removed at the end; the
# run checks nothing labelled <Id> is left and no :local image changed.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (the 610 slot included)
#   2. one internal network on the pinned /24; 3. builds openbrain-workbench:wt-<id> (its build test gate runs src/uploads/)
#      and its test stage
#   4. the lab: database (chain + fixtures.sql; the workbench as ob_workbench), stub embedder, stub research service, stub
#      extractor, PostgREST + the OB1 rest Caddy, ONE workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub, the upload
#      volume (a labelled docker volume at /uploads) and UPLOAD_SWEEP_MS=2000, UPLOAD_PIECE_READ_MS=8000 (U11, rw-upload-inflight-cap)
#   5a. the uploads integration test (src/uploads/uploads_integration_test.ts U1-U9), with the upload volume mounted
#   5b. slot 610: check-upload-sessions.sql PASS; the round trip on a SECOND database whose chain stops before 610 (the
#       true pre-610 schema): dump, forward, forward again, revert, revert again, forward - every dump compared
#   5c. Dredd over the upload routes (all six operations checked; the hooks seed the by-id ones, D9)
#   6. the evidence gate, then teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red: every case FAILED).
param(
  [string]$Id = 'wt-rwr-upload-sessions',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseSha = 'aa7ba928',
  [int]$BigMb = 200,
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
$P = "rwupl-$rand"
$net = "$P-net"
$vol = "$P-uploads"
$nodeTag = 'node:22-slim'  # the viewer's runtime family; present locally (the lab pulls nothing)
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
if ($Red) { $wbTag = "openbrain-workbench:wt-$short-base" }
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$svcKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$wsKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
$evStage = Join-Path $env:TEMP "$P-evstage"; New-Item -ItemType Directory -Force $evStage | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$stage0 = Join-Path $env:TEMP "$P-initdb-pre610"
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
$script:made = @{ net = $false; vol = $false; containers = @(); images = @(); dirs = @($evStage, $stage, $stage0, $vault) }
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

try {
  Write-Host "== rwr-upload-sessions lab run  owner=$Id  net=$net  red=$([bool]$Red)  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  New-Item -ItemType Directory -Force $stage0 | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) {
    Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1])
    if ($m[1] -ne '610-init-upload-sessions.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage0 $m[1]) }
  }
  Check (@($chain | Where-Object { $_[1] -eq '610-init-upload-sessions.sql' }).Count -eq 1) "the chain mounts 610-init-upload-sessions.sql ($($chain.Count) migrations)"
  $order = @($chain | ForEach-Object { $_[1] })
  Check (([array]::IndexOf($order, '610-init-upload-sessions.sql')) -gt ([array]::IndexOf($order, '480-init-owner-private-view.sql'))) 'and runs after 480 (ob_workbench)'

  Write-Host '[2] the internal network and the upload volume'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true
  $null = Dk volume create --label $label $vol
  Check ($script:rc -eq 0) "volume $vol (labelled $Id)"
  $script:made.vol = ($script:rc -eq 0)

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
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'upload|ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed, src/uploads/ included)"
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
  if (-not (Start-Db $db $stage 'openbrain-db')) { throw 'db' }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  $tx = (Dk exec $db psql -U postgres -d openbrain -tAc "select to_regclass('public.upload_sessions') is not null and to_regclass('public.upload_session_pieces') is not null").Trim()
  Check ($tx -eq 't') 'slot 610 ran: upload_sessions and upload_session_pieces exist'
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
  $null = Run-Detached "$P-postgrest" @('--network-alias', 'openbrain-postgrest', '-e', "PGRST_DB_URI=postgres://postgres:$pw@openbrain-db:5432/openbrain",
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_DB_POOL=4', '-e', 'PGRST_SERVER_PORT=3000', $PgrstImage)
  $null = Run-Detached "$P-rest" @('--network-alias', 'openbrain-rest', '-v', "$(Join-Path $dockerDir 'Caddyfile'):/etc/caddy/Caddyfile:ro", $CaddyImage)
  $wbArgs = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbr.role)", '-e', "DB_PASSWORD=$($wbr.pw)", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://stub-extract:8000', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', "WORKSPACE_SERVICE_KEYS=svc=$svcKey",
      '-e', 'UPLOAD_DIR=/uploads', '-e', 'UPLOAD_SWEEP_MS=2000', '-e', 'UPLOAD_PIECE_READ_MS=8000',
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro", '-v', "${vol}:/uploads")
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up"

  Write-Host "[5a] the uploads integration test (U1-U13; the large file is $BigMb MB)"
  $o = Lab-Docker 2400 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${vol}:/uploads",
    '-e', "UPLOADS_TEST_BASE=http://$P-wb:8000", '-e', "UPLOADS_TEST_KEY=$key", '-e', "UPLOADS_TEST_SERVICE_KEY=$svcKey",
    '-e', 'UPLOADS_TEST_EXTRACT=http://stub-extract:8000', '-e', 'UPLOADS_TEST_DIR=/uploads', '-e', "UPLOADS_TEST_BIG_MB=$BigMb",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', 'src/uploads/uploads_integration_test.ts')
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save 'uploads-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^U\d|error:|Assertion|=> |measured|timing' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|U\d (measured|timing)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Red) { Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 9) "RED: every upload case fails on the base $BaseSha ($($sum.Value))" }
  else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 9) "the uploads integration test ($($sum.Value))" }
  if (-not $Red) {
    Write-Host '[5a3] pieces through the viewer''s REAL forwarder on REAL Node (rw-upload-inflight-cap B1; S1 whole 16 MiB pieces, S2 two people stalling with a length, S3 chunked = the old U12)'
    $fwdN = "$P-fwd"
    $started = Run-Detached $fwdN @('--network-alias', $fwdN, '-v', "$(Join-Path $dockerDir 'wiki-viewer/lib'):/vw:ro", '-v', "$(Join-Path $ct 'fwd-lab'):/fw:ro",
      '-e', "WORKBENCH_URL=http://$P-wb:8000", '-e', "WORKBENCH_KEY=$key", '-e', "WIKI_VIEWER_ALLOWED_HOSTS=$fwdN", $nodeTag, 'node', '/fw/fwd-server.mjs')
    Check ($started -and (Wait-Http "http://${fwdN}:8080/" 60)) "the real forwarder is up on node ($nodeTag)"
    $o = Lab-Docker 900 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${vol}:/uploads", '-v', "$(Join-Path $ct 'fwd-lab'):/fw:ro",
      '-e', "FWD=http://${fwdN}:8080", '-e', "WB=http://$P-wb:8000", '-e', "KEY=$key", '-e', 'SCEN=S1,S2,S3', $nodeTag, 'node', '/fw/fwd-client.mjs')
    $cleanF = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'forwarder-node.log' $cleanF
    foreach ($l in ($cleanF -split "`n") | Where-Object { $_ -match '^(PASS|FAIL|S2 |S3 |\[client\])' }) { Write-Host "    $l" }
    Check (($cleanF -match '== FWD CHECK ALL PASSED') -and ($cleanF -notmatch '(?m)^FAIL ')) 'the node forwarder checks S1-S3 all passed'
  }
  if (-not $Red) {
    Write-Host '[5a2] a restart strands nothing: U13 planted a t-* file in a live session; the workbench restarts; the file is gone, the session stays (rw-upload-inflight-cap D2)'
    $null = Dk restart -t 2 "$P-wb"
    Check (($script:rc -eq 0) -and (Wait-Http "http://$P-wb:8000/health" 90)) "$P-wb restarted and is up"
    $o = Lab-Docker 600 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${vol}:/uploads",
      '-e', "UPLOADS_TEST_BASE=http://$P-wb:8000", '-e', "UPLOADS_TEST_KEY=$key", '-e', 'UPLOADS_TEST_DIR=/uploads', '-e', 'UPLOADS_TEST_PHASE=after',
      '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
      $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', 'src/uploads/uploads_integration_test.ts')
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'uploads-after-restart.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||error:|Assertion' }) -join "`n")
    $sum2 = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
    Check ($sum2.Success -and $sum2.Groups[1].Value -eq 'ok' -and [int]$sum2.Groups[3].Value -eq 0 -and [int]$sum2.Groups[2].Value -ge 1) "U13 after the restart ($($sum2.Value))"
  }
  $wlog = Dk logs --tail 400 "$P-wb"
  if (-not $Red) { Check ($wlog -match '\[uploads\] sweep removed \d+ abandoned upload\(s\) and \d+ orphan folder\(s\), freeing \d+ bytes') 'the workbench logged what its sweep removed and the bytes it freed' }

  if (-not $Red) {
    Write-Host '[5b] slot 610: the check, then the round trip on a database whose chain stops before 610'
    $null = Dk cp (Join-Path $dockerDir 'check-upload-sessions.sql') "${db}:/tmp/c610.sql"
    $chk = (Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/c610.sql | Out-String).Trim()
    Save 'check-610.log' $chk
    Check ($chk -match 'upload sessions check: PASS' -and $chk -notmatch '(?m)^FAIL') "check-upload-sessions.sql: PASS on the lab chain"
    $anon = (Dk exec $db psql -U postgres -d openbrain -tAc "select has_table_privilege('service_role', 'public.upload_sessions', 'SELECT') or has_table_privilege('ob_app_memory', 'public.upload_sessions', 'SELECT') or has_table_privilege('ob_app_memory', 'public.upload_session_pieces', 'SELECT')" | Out-String).Trim()
    Check ($anon -eq 'f') 'service_role (PostgREST) and ob_app_memory cannot read either table'
    $db0 = "$P-db0"
    if (-not (Start-Db $db0 $stage0 '')) { throw 'db0' }
    $errs0 = @(((Dk logs $db0) -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Check ($errs0.Count -eq 0) "the pre-610 chain ran with no ERROR ($($errs0.Count))"
    $dump = 'pg_dump -U postgres -d openbrain --schema-only -n public'
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    $null = Dk cp (Join-Path $dockerDir 'init-upload-sessions.sql') "${db0}:/tmp/i610.sql"
    $null = Dk cp (Join-Path $dockerDir 'revert-upload-sessions.sql') "${db0}:/tmp/r610.sql"
    $null = Dk cp (Join-Path $dockerDir 'check-upload-sessions.sql') "${db0}:/tmp/c610.sql"
    $pre = & $dumpF (Dk exec $db0 sh -c "$dump")
    Check ($pre -notmatch 'upload_sessions') 'the pre-610 schema has no upload tables'
    $lk = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/i610.sql
    Check ($script:rc -eq 0) "init-upload-sessions.sql forward on the pre-610 database: no error"
    $d1 = & $dumpF (Dk exec $db0 sh -c "$dump")
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/i610.sql
    $d1b = & $dumpF (Dk exec $db0 sh -c "$dump")
    Check ($d1 -eq $d1b) 'forward twice changes nothing (schema dump with grants identical)'
    $c0 = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/c610.sql | Out-String).Trim()
    Check ($c0 -match 'upload sessions check: PASS') 'check-upload-sessions.sql: PASS after the forward'
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/r610.sql
    Check ($script:rc -eq 0) 'revert-upload-sessions.sql applied'
    $r1 = & $dumpF (Dk exec $db0 sh -c "$dump")
    if ($r1 -ne $pre) { Save 'revert-diff.log' ((Compare-Object ($pre -split "`n") ($r1 -split "`n") | Out-String)) }
    Check ($r1 -eq $pre) 'the revert restores the pre-610 schema byte for byte (dump with grants identical to before the forward)'
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/r610.sql
    Check ($script:rc -eq 0) 'revert twice: no error'
    Check (((& $dumpF (Dk exec $db0 sh -c "$dump"))) -eq $pre) 'revert x2 leaves the pre-610 schema byte for byte'
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/i610.sql
    $d2 = & $dumpF (Dk exec $db0 sh -c "$dump")
    Check ($d2 -eq $d1) 'forward after the revert restores the 610 schema exactly (dump identical to the first forward)'
    $c2 = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/c610.sql | Out-String).Trim()
    Check ($c2 -match 'upload sessions check: PASS') 'and the check passes again'
    $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/r610.sql
    $cR = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/c610.sql | Out-String).Trim()
    Check ($cR -match 'upload sessions check: FAIL') 'after the revert the check says FAIL (the tables are gone)'
    Save 'schema-roundtrip.log' "pre==revert: $($r1 -eq $pre); forward x2 identical: $($d1 -eq $d1b); forward-after-revert identical: $($d2 -eq $d1)`n$c0"
  }
  if (-not $Red) {
    Write-Host '[5c] Dredd over the upload routes (generated/openapi.json against the lab workbench; hooks as the contract run)'
    $dreddTag = "rw-dredd:wt-$short"
    $null = Dk image inspect $dreddTag
    if ($script:rc -ne 0) {
      $o = Dk build --label $label -t $dreddTag -f (Join-Path $ct 'dredd.Dockerfile') $ct
      Check ($script:rc -eq 0) "built $dreddTag"
    }
    $script:made.images += $dreddTag
    $gen = Join-Path $wb 'src\contracts\generated'
    $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://$P-wb:8000", '--names')
    # fix round 1 (D3): strip the ESC of Dredd's colour codes (the old pattern left it, so no name matched and the run was the WHOLE
    # contract, 15 unrelated failures) and a trailing CR; the step is only valid with this item's operations selected.
    # fix round 2 (D9): the name is "/workbench/contract/uploads > start ..." (a space) or "/workbench/contract/uploads/{id}..." - the
    # round 1 pattern (uploads then a non-space) dropped start and list, kept only the by-id ones, and the hooks skipped those: Dredd ran 0.
    $upNames = @(($names -replace '\x1b\[[0-9;]*m', '' -split '\r?\n') | Where-Object { $_ -match '^info: (/workbench/contract/uploads(?:[ /].*))$' } | ForEach-Object { $Matches[1].Trim() })
    Save 'dredd-upload-names.log' ($upNames -join "`n")
    Check ($upNames.Count -ge 12) "Dredd names: $($upNames.Count) transactions of the six upload operations selected (--only); an empty selection would run the whole contract"
    Check (@($upNames | Where-Object { $_ -match '^/workbench/contract/uploads > .* > 201 ' }).Count -eq 1 -and @($upNames | Where-Object { $_ -match '^/workbench/contract/uploads > .* > 200 ' }).Count -eq 1) 'Dredd names include the start (201) and the list (200) of /workbench/contract/uploads'
    $onlyArgs = @(); foreach ($n in $upNames) { $onlyArgs += @('--only', $n) }
    $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${ct}:/ct:ro", $dreddTag,
        '/spec/openapi.json', "http://$P-wb:8000", '--header', "X-Brain-Key: $key", '--header', 'X-Test-Sub: lab-uploader-0001', '--hookfiles=/ct/dredd-hooks.js') + $onlyArgs)
    $clean = ($o -replace $key, '***') -replace '\x1b\[[0-9;]*m', ''
    Save 'dredd-uploads.log' $clean
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^(fail|error):|^\s+(expected|real|body)' } | Select-Object -First 40) { Write-Host "    $l" }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    # fix round 2 (D9): what must hold is what RAN, not what was selected: the six operations' success transactions each passed
    $ran = if ($dm.Success) { [int]$dm.Groups[1].Value + [int]$dm.Groups[2].Value + [int]$dm.Groups[3].Value } else { 0 }
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and $ran -ge 6 -and [int]$dm.Groups[1].Value -eq $ran) "Dredd over the upload routes ran $ran transactions: $($dm.Value) (all six operations, by id included, passing; none failing or erroring)"
    $pl = @(($clean -split '\r?\n') | Where-Object { $_ -match '^pass: ' })
    foreach ($e in @(@('POST', 201, 'start', '^/workbench/contract/uploads(\?\S*)?(\s|$)'), @('GET', 200, 'list', '^/workbench/contract/uploads(\?\S*)?(\s|$)'),
        @('GET', 200, 'status', '^/workbench/contract/uploads/[0-9a-f-]{36}(\s|$)'), @('PUT', 200, 'piece', '^/workbench/contract/uploads/[0-9a-f-]{36}/pieces'),
        @('POST', 202, 'finish', '^/workbench/contract/uploads/[0-9a-f-]{36}/finish'), @('DELETE', 200, 'cancel', '^/workbench/contract/uploads/[0-9a-f-]{36}(\s|$)'))) {
      $hit = @($pl | Where-Object { $_ -match "^pass: $($e[0]) \($($e[1])\) " } | Where-Object { ($_ -replace '^pass: \S+ \(\d+\) ', '') -match $e[3] })
      Check ($hit.Count -ge 1) "Dredd passed the $($e[2]) transaction ($($e[0]) $($e[1]))"
    }
  }
  Save 'workbench.log' (Dk logs --tail 200 "$P-wb")
} catch {
  Fail "the run stopped: $_"
} finally {
  Write-Host '[6] teardown'
  foreach ($c in $script:made.containers) { $null = Dk rm -f -v $c }
  if ($script:made.vol) { $null = Dk volume rm -f $vol }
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

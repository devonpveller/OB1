# run-data-export-tests.ps1 - the disposable lab run for the research workbench redesign item rwr-data-export: "export everything that is
# mine as a zip" (data_export_jobs / data_export_files, slot 793) as TWO users with a planted marker in every kind, against a real
# workbench and database.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-data-export-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>] [-Red] [-NoSweep]
#     [-Landing] [-Sweep] [-Mutant] [-WbMount 'src/<path>=<host file>'] [-SkipGate] [-NoReuse] [-NoDbTemplate]
#
# THROUGHPUT (rw-lab-throughput, lab-throughput.ps1): the isolation sweep runs once per LANDING - developer, mutant and red runs skip it by
# default and say so; -Landing always sweeps and refuses -NoSweep; -Sweep opts a developer run in. Images are tagged by OB1 tree + build
# args and reused by the next run on the same tree; the database is cloned from a template of the same chain at the same pin; builds hold
# one slot of the harness 'build' lease class.
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16); -Evidence must be absent or
# empty. -Red runs THIS tree's integration test against a workbench built from -BaseSha (the OB1 pin before rwr-data-export): every case
# that reads the routes must FAIL there (the chain is this tree's, so the tables exist; the base workbench has no routes over them; E10 and
# E11 read only the database grants and the function).
#
# LAB DOCKER SHIM (as run-workspace-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network other
# than this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x address, any
# ai-stack_* / open-brain_* name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix]. Everything is labelled
# ai-stack.harness.owner=<Id> and removed at the end; the run checks nothing labelled <Id> is left and no :local image changed.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (the 793 data-export slot included)
#   2. one internal network on the pinned /25; 3. builds openbrain-workbench:wt-<id> (its build test gate runs src/contracts/ incl.
#      data_export_test.ts) and its test stage (and the viewer, for the sweep)
#   4. the lab: database (chain + fixtures.sql; the workbench as ob_workbench, non-superuser), stub embedder, stub research service,
#      PostgREST + the OB1 rest Caddy, ONE workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub, a vault
#   5a. the data-export integration test (src/contracts/data_export_integration_test.ts: E1-E12)
#   5d. the sign-in probes P0-P5 (src/contracts/data_export_signin_test.ts): forward-auth, an admin who is not the owner, act-as, spoofed headers
#   5b. the migration round trip: forward x2 (idempotent), revert x2, the schema is back to its pre-data-export dump, forward again
#   5c. Dredd over the data-export routes; 5e. the route-wide isolation sweep (-Sweep / -Landing)
#   6. the evidence gate, then teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red: every case FAILED).
param(
  [string]$Id = 'wt-rwr-data-export',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseSha = '412d8766',
  [switch]$Red,
  [switch]$Prebuilt,
  [switch]$NoSweep,
  [switch]$KeepImages,
  [switch]$Landing,
  [switch]$Sweep,
  [switch]$Mutant,
  [string[]]$WbMount = @(),
  [switch]$SkipGate,
  [switch]$NoReuse,
  [switch]$NoDbTemplate,
  [string]$TestMount = ''   # DEBUG ONLY: a host copy of data_export_integration_test.ts mounted over the test image's (a -Prebuilt -Mutant run; never evidence)
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
if ($Evidence -and (Test-Path $Evidence) -and @(Get-ChildItem -Force $Evidence).Count) { Write-Host "REFUSED: -Evidence $Evidence is not empty"; exit 2 }
. (Join-Path $PSScriptRoot 'lab-throughput.ps1')
$run = Resolve-LabRun -Red $Red -Landing $Landing -NoSweep $NoSweep -Sweep $Sweep -Mutant $Mutant -WbMount $WbMount -SkipGate $SkipGate -Prebuilt $Prebuilt
if ($run.refused) { Write-Host "REFUSED: $($run.refused)"; exit 2 }
if ($Prebuilt -and $SkipGate) { Write-Host 'REFUSED: -SkipGate builds an image; -Prebuilt uses images already built'; exit 2 }
$NoSweep = -not $run.sweep

$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$viewerDir = Join-Path $dockerDir 'wiki-viewer'
$short = ($Id -replace '^wt-', '')
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwdx-$rand"
$net = "$P-net"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"; $viewerTag = "openbrain-wiki-viewer:wt-$short"
$mount = Get-LabWbMountArgs $WbMount $wb
if ($mount.refused) { Write-Host "REFUSED: $($mount.refused)"; exit 2 }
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
  if (-not (Test-Path -LiteralPath $evStage)) { New-Item -ItemType Directory -Force $evStage | Out-Null }   # a long image build outlived a temp cleaner once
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
      if ($a[$i] -eq '-t' -and -not (Test-LabBuildTag $a[$i + 1] $short)) { return "a build tag that is not :wt-$short or a :wt-tree- reuse tag ($($a[$i + 1]))" }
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
  Write-Host "== rwr-data-export lab run  owner=$Id  net=$net  red=$([bool]$Red)  evidence=$Evidence"
  Write-Host "  $($run.note)"
  foreach ($l in $mount.lines) { Write-Host "  $l" }
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check (@($chain | Where-Object { $_[1] -eq '793-init-data-export.sql' }).Count -eq 1) "the chain mounts 793-init-data-export.sql ($($chain.Count) migrations)"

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
  } else {
    $img = Invoke-LabWorkbenchImages -Run $run -Ob1 $ob1 -Wb $wb -Sha $sha -BaseSha $BaseSha -Short $short -Owner $Id -P $P `
      -SkipGate $SkipGate -NoReuse $NoReuse -Viewer (-not $Red -and -not $NoSweep) -ViewerDir $viewerDir -GateNote ', src/contracts/data_export_test.ts included'
    if (-not $img.ok) { throw 'images' }
    $wbTag = $img.wb; $wbTestTag = $img.test; if ($img.viewer) { $viewerTag = $img.viewer }
  }
  if ($Prebuilt) {
    # rw-lab-throughput attempt 3 (test attempt 2, A6/A6b/A7): a prebuilt image is resolved to its ID once and the run uses
    # that ID; a green run takes it only when it is this tree's full-gate image (tree label, gate markers, /app/src)
    if ($run.mode -eq 'green' -or $run.mode -eq 'landing') { $wbTag = Assert-LabGreenImage $wbTag $run.mode $ob1 'runtime'; $wbTestTag = Assert-LabGreenImage $wbTestTag $run.mode $ob1 'test' }
    else {
      $wbTag = Resolve-LabImageId $wbTag; $wbTestTag = Resolve-LabImageId $wbTestTag
      if (-not $wbTag -or -not $wbTestTag) { throw 'could not resolve the prebuilt images to image IDs' }
    }
    # attempt 4 (test attempt 3, X3): the prebuilt viewer is tree-bound and ID-pinned like the workbench
    if (-not $Red -and -not $NoSweep) {
        if ($run.mode -eq 'green' -or $run.mode -eq 'landing') { $viewerTag = Assert-LabViewerImage $viewerTag $run.mode $ob1 }
        else { $viewerTag = Resolve-LabImageId $viewerTag; if (-not $viewerTag) { throw 'could not resolve the prebuilt viewer to an image ID' } }
    }
  }

  # a build can queue for the build lease and run for over an hour; the temp cleaner has removed this run's empty temp dirs
  # in that time once, so stage again whatever is gone before the lab uses it
  if (-not (Test-Path -LiteralPath $stage) -or -not (Test-Path -LiteralPath $vault)) {
    Write-Host '  a temp directory of this run was removed during the image build: staging it again'
    New-Item -ItemType Directory -Force $stage | Out-Null
    foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) -Force }
    New-Item -ItemType Directory -Force $vault | Out-Null
    foreach ($fx in @(@('content/tool/tool-fixture', 'Tool Fixture', 'An entity page about contract retrieval fixtures.'),
        @('content/source/11111111-1111-4111-8111-111111111111', 'Active fixture source', 'Leaf.'),
        @('content/source/22222222-2222-4222-8222-222222222222', 'Suppressed fixture source', 'Leaf.'))) {
      $fxPath = Join-Path $vault ($fx[0] + '.md')
      New-Item -ItemType Directory -Force (Split-Path -Parent $fxPath) | Out-Null
      [System.IO.File]::WriteAllText($fxPath, "---`ntitle: $($fx[1])`n---`n$($fx[2])`n", (New-Object System.Text.UTF8Encoding $false))
    }
  }

  Write-Host '[4] the lab'
  $db = "$P-db"
  $dbStart = Start-LabDb -Name $db -PgImage $PgImage -Stage $stage -Pin $sha -Pw $pw -Extra @('--network-alias', 'openbrain-db') -NoTemplate $NoDbTemplate -LabVol "$P-dbvol"
  if (-not $dbStart.ok) { throw 'db' }
  $logs = $dbStart.logs
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  $tables = (Dk exec $db psql -U postgres -d openbrain -tAc "select string_agg(c.relname || ':' || c.relrowsecurity::text, ',' order by c.relname) from pg_class c where c.relname in ('data_export_jobs', 'data_export_files')").Trim()
  Check ($tables -eq 'data_export_files:true,data_export_jobs:true') "the data-export tables exist with row-level security on ($tables)"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role)'
  . (Join-Path $PSScriptRoot 'ob-workbench-role.ps1'); $wbDb = Use-ObWorkbenchRole $appPw # rw-owner-private-view: the workbench's own role (live compose DB_USER: ob_workbench)
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  # rw-inlet-stamp (slot 470): fixtures.sql is legacy-shaped (an unowned idea thought); the LAB switches 470's guards off
  # around this load only and on again right after (the migration has no escape hatch)
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $stampState = "$(Dk exec $db psql -U postgres -d openbrain -X -A -t -c "SELECT CASE WHEN to_regclass('public.inlet_connections') IS NULL THEN 'absent' WHEN (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_inlet_stamp_thoughts', 'trg_inlet_stamp_sources') AND tgenabled = 'A') = 2 THEN 'on' ELSE 'off' END")".Trim()
  Check ($stampState -eq 'on' -or ($stampState -eq 'absent' -and @($chain | Where-Object { $_[1] -eq '470-init-inlet-stamp.sql' }).Count -eq 0)) "rw-inlet-stamp: slot 470's guards are PRESENT and ALWAYS-enabled again after the fixture load ($stampState; absent passes only on a chain without slot 470)"

  $ctMount = "${ct}:/ct:ro"
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-embed.ts')
  $null = Run-Detached "$P-research" @('--network-alias', 'stub-research', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw",
      '-e', "STUB_CALLERS=workspace=workspace:$wsKey", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research.ts')
  $null = Run-Detached "$P-postgrest" @('--network-alias', 'openbrain-postgrest', '-e', "PGRST_DB_URI=postgres://postgres:$pw@openbrain-db:5432/openbrain",
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_DB_POOL=4', '-e', 'PGRST_SERVER_PORT=3000', $PgrstImage)
  $null = Run-Detached "$P-rest" @('--network-alias', 'openbrain-rest', '-v', "$(Join-Path $dockerDir 'Caddyfile'):/etc/caddy/Caddyfile:ro", $CaddyImage)
  if (-not $Red -and -not $NoSweep) {
    $null = Run-Detached "$P-viewer" @('--network-alias', 'openbrain-wiki-viewer', '-e', 'OPEN_BRAIN_URL=http://openbrain-rest', '-e', 'WIKI_NAV_MIN_ROWS=0',
        '-e', 'WIKI_BUILDER=0', '-e', 'WIKI_DB_TCP=openbrain-db:5432', '-e', 'WIKI_DB_PROBE_MS=1000', '-e', 'WIKI_RECONCILE_INTERVAL_MS=5000',
        '-e', 'NODE_OPTIONS=--max-old-space-size=2048', '-e', 'WORKBENCH_URL=http://openbrain-workbench:8000', '-e', "WORKBENCH_KEY=$key",
        '-e', "WIKI_VIEWER_ALLOWED_HOSTS=$P-viewer", '-v', "${vault}:/wiki:ro", $viewerTag)
  }
  $wbArgs = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbDb.role)", '-e', "DB_PASSWORD=$($wbDb.pw)", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub',
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro") + $mount.args
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) 'the workbench is up'
  if (-not $Red -and -not $NoSweep) { Check (Wait-Http "http://$P-viewer:8080/workspace/" 90) 'the front door (the viewer) answers' }

  Write-Host '[5a] the data-export integration test (E1-E12)'
  $tm = @(); if ($TestMount) { $tm = @('-v', "${TestMount}:/app/src/contracts/data_export_integration_test.ts:ro") }
  $o = Lab-Docker 900 (@('run', '--rm', '--label', $label, '--network', $net) + $tm + @(
    '-e', "DX_TEST_BASE=http://$P-wb:8000", '-e', "DX_TEST_KEY=$key",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/contracts/data_export_integration_test.ts'))
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save 'data-export-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^F\d:|error:|Assertion|=> ' }) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
  if ($Red) {
    $okNames = @(($clean -split "`n") | Where-Object { $_ -match '^E(\d+b?) .*\.\.\. ok' } | ForEach-Object { ([regex]'^(E\d+b?) ').Match($_).Groups[1].Value })
    Check ($sum.Success -and [int]$sum.Groups[3].Value -ge 11 -and (@($okNames | Where-Object { $_ -notin @('E10', 'E11') }).Count -eq 0)) "RED: every route case fails on the base $BaseSha ($($sum.Value); only E10 and E11, which read the database grants, may pass: $($okNames -join ','))"
  } else { Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 13) "the data-export integration test ($($sum.Value))" }

  if (-not $Red) {
    Write-Host '[5d] the sign-in probes P0-P5 (src/contracts/data_export_signin_test.ts): a SIGN-IN workbench, ob_workbench, forward-auth, admin act-as, service key'
    $door = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
    $svc = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
    $faSecret = -join ((48..57 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
    $faIssuer = 'https://authentik.lab.invalid/application/o/data-export/'; $faClient = "dx-client-$rand"
    $wbS = "$P-wbs"
    $wbSArgs = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key",
      '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbDb.role)", '-e', "DB_PASSWORD=$($wbDb.pw)", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://unreachable.invalid',
      '-e', "WORKSPACE_DOOR_KEY=$door", '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$faIssuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient",
      '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret", '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=research-admins',
      '-e', "WORKSPACE_SERVICE_KEYS=probe=$svc", '-e', "WORKSPACE_DEFAULT_SUB=pdefault-$rand",
      '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
    $null = Run-Detached $wbS (@('--network-alias', $wbS) + $wbSArgs + @($wbTag))
    $sUp = Wait-Http "http://${wbS}:8000/health" 90
    Check $sUp "$wbS (sign-in) is up (DB role $($wbDb.role))"
    if ($sUp) {
      $o = Lab-Docker 900 @('run', '--rm', '--label', $label, '--network', $net,
        '-e', "PB_WB=http://${wbS}:8000", '-e', "PB_DOOR=$door", '-e', "PB_SVC=$svc", '-e', "PB_INTERNAL=$key",
        '-e', "PB_FA_ISSUER=$faIssuer", '-e', "PB_FA_CLIENT=$faClient", '-e', "PB_FA_SECRET=$faSecret",
        '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
        $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/contracts/data_export_signin_test.ts')
      $clean = ($o -replace '\[[0-9;]*m', '')
      foreach ($x in @($key, $door, $svc, $faSecret)) { $clean = $clean -replace [regex]::Escape($x), '<redacted>' }
      Save 'data-export-signin.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||error:|Assertion|=> ' }) -join "`n")
      foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
      $sm = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
      Check ($sm.Success -and $sm.Groups[1].Value -eq 'ok' -and [int]$sm.Groups[3].Value -eq 0 -and [int]$sm.Groups[2].Value -ge 6) "the sign-in probes P0-P5 ($($sm.Value))"
    }
  }
  if (-not $Red) {
    Write-Host '[5b] the migration round trip (forward x2, revert, forward; the schema dump compares)'
    $dump = 'pg_dump -U postgres -d openbrain --schema-only --no-owner --no-privileges -n public'
    $null = Dk cp (Join-Path $dockerDir 'init-data-export.sql') "${db}:/tmp/init-data-export.sql"
    $null = Dk cp (Join-Path $dockerDir 'revert-data-export.sql') "${db}:/tmp/revert-data-export.sql"
    # the expected count is DERIVED from the migration: its registry INSERT rows (value tuples), not a literal
    $initSql = Get-Content -Raw (Join-Path $dockerDir 'init-data-export.sql')
    $regBlock = [regex]::Match($initSql, '(?s)INSERT INTO public\.contract_registry_entries.*?ON CONFLICT \(registry, key\)').Value
    $script:regExpected = @([regex]::Matches($regBlock, "(?m)^\s*\('(data_export_scopes|data_export_formats)',")).Count
    $regSql = "select count(*) from public.contract_registry_entries where registry IN ('data_export_scopes', 'data_export_formats')"
    $reg = { (Dk exec $db psql -U postgres -d openbrain -tAc $regSql).Trim() }
    $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
    $d1 = & $dumpF (Dk exec $db sh -c "$dump")
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-data-export.sql
    Check ($script:rc -eq 0) 'init-data-export.sql re-run on a migrated database: no error'
    $d1b = & $dumpF (Dk exec $db sh -c "$dump")
    Check ($d1 -eq $d1b) 'forward twice changes nothing (schema dump identical)'
    $regWant = [string]$script:regExpected
    Check ($regWant -ne '0' -and (& $reg) -eq $regWant) "the $regWant data_export_scopes / data_export_formats registry entries after the forward (counted from the migration)"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-data-export.sql
    Check ($script:rc -eq 0) 'revert-data-export.sql applied'
    $gone = (Dk exec $db psql -U postgres -d openbrain -tAc "select to_regclass('public.data_export_jobs') is null and to_regclass('public.data_export_files') is null and to_regprocedure('public.owner_private_export_sources(text,uuid,integer)') is null").Trim()
    Check (($gone -eq 't') -and ((& $reg) -eq '0')) 'the revert removes both tables, the function and the registry entries'
    $d0 = & $dumpF (Dk exec $db sh -c "$dump")
    Check ($d0 -notmatch 'data_export' -and $d0 -ne $d1) 'the reverted schema has no data_export object'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-data-export.sql
    Check ($script:rc -eq 0) 'revert twice: no error'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-data-export.sql
    $d2 = & $dumpF (Dk exec $db sh -c "$dump")
    if ($d2 -ne $d1) { Save 'schema-diff.log' ((Compare-Object ($d1 -split "`n") ($d2 -split "`n") | Out-String)) }
    if ($d1 -ne $d1b) { Save 'schema-diff-twice.log' ((Compare-Object ($d1 -split "`n") ($d1b -split "`n") | Out-String)) }
    Check ($d2 -eq $d1) 'forward after the revert restores the schema exactly (dump identical to the first)'
    Check ((& $reg) -eq $regWant) "and the $regWant registry entries are back after the forward"
    $revObjs = (Get-Content -Raw (Join-Path $dockerDir 'revert-data-export.sql'))
    Check (($revObjs -notmatch '(?i)DROP (TABLE|FUNCTION|TRIGGER)(?![^;]*(data_export|owner_private_export_sources))[^;]*(sources|claims|reference|inlet_private)') ) 'the revert drops nothing of the shared knowledge'
    Save 'schema-roundtrip.log' "forward-twice identical: $($d1 -eq $d1b); revert-removes: $($d0 -notmatch 'data_export'); forward-after-revert identical: $($d2 -eq $d1)"
  }
  if (-not $Red) {
    Write-Host '[5c] Dredd over the data-export routes (generated/openapi.json against the lab workbench; hooks as the contract run)'
    $dreddTag = "rw-dredd:wt-$short"
    $null = Dk image inspect $dreddTag
    if ($script:rc -ne 0) {
      $o = Dk build --label $label -t $dreddTag -f (Join-Path $ct 'dredd.Dockerfile') $ct
      Check ($script:rc -eq 0) "built $dreddTag"
      $script:made.images += $dreddTag
    } else { $script:made.images += $dreddTag }
    $gen = Join-Path $wb 'src\contracts\generated'
    $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://$P-wb:8000", '--names')
    $flagNames = @(($names -replace '\[[0-9;]*m', '' -split "`n") | Where-Object { $_ -match '^info: (/workbench/contract/data-exports.*)$' } | ForEach-Object { $Matches[1].Trim() })
    Save 'dredd-data-export-names.log' ($flagNames -join "`n")
    foreach ($l in ($names -split "`n") | Where-Object { $_ -match '/data-exports' } | Select-Object -First 8) { Write-Host "    names: $l" }
    $onlyArgs = @(); foreach ($n in $flagNames) { $onlyArgs += @('--only', $n) }
    $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${ct}:/ct:ro", $dreddTag,
        '/spec/openapi.json', "http://$P-wb:8000", '--header', "X-Brain-Key: $key", '--hookfiles=/ct/dredd-hooks.js') + $onlyArgs)
    $clean = ($o -replace $key, '***') -replace '\x1b\[[0-9;]*m', ''
    Save 'dredd-data-export.log' $clean
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '^(fail|error):|Transaction:.*data-exports|^\s+(expected|real|body)' } | Select-Object -First 40) { Write-Host "    $l" }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    # 4 operations; GET by id and GET file are skipped by the hooks (EXPORT_BY_ID); the list (200) and the ask (202) must PASS
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and $flagNames.Count -ge 4 -and [int]$dm.Groups[1].Value -eq 2) "Dredd over the data-export routes: $($dm.Value) (data-export transactions: $($flagNames.Count), only those were run; by-id GET and the file are skipped by the hooks)"
  }
  if (-not $Red -and -not $NoSweep) {
    foreach ($walk in @('on', 'off')) {
      if ($walk -eq 'off') {
        $null = Dk rm -f "$P-wb"
        $restart = @('--network-alias', 'openbrain-workbench') + $wbArgs + @('-e', 'WORKSPACE_RESPONSE_WALK=off', $wbTag)
        $null = Dk run -d --name "$P-wb" --label $label --network $net @restart
        Check (($script:rc -eq 0) -and (Wait-Http "http://$P-wb:8000/health" 90)) 'the workbench restarted with the response walk off'
      }
      Write-Host "[5e] the route-wide isolation sweep (as user A, every registered route - the new ones included - both doors; B's data planted; response walk $walk)"
      $o = Lab-Docker 1800 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${vault}:/vault",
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
  if ($script:made.ContainsKey('vols')) { foreach ($v in $script:made.vols) { $null = Dk volume rm -f $v } }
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

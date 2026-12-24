# run-jobs-owner-scope-tests.ps1 - the disposable lab run for the research workbench redesign item rw-jobs-owner-scope (slot 804): import_jobs and
# import_job_payloads are ob_workbench's alone (RLS enabled and forced, one ob_workbench policy, a direct grant, every other grantee revoked), and
# GET /workbench/jobs (F7) answers the caller's own newest 50 however much other people uploaded.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-jobs-owner-scope-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>]
#     [-Red] [-BaseRef <sha>] [-Prebuilt] [-KeepImages] [-Mutant <name>]
#
# -Subnet is REQUIRED (harness-subnet.ps1: exactly a /24 outside Docker's default pools and 192.168.0.0/16); -Evidence must be absent or empty.
# -Red runs THIS tree's integration test against the pre-804 world: the initdb chain WITHOUT slot 804 (the base grants: service_role and ob_app_memory
# read both tables) and the workbench's route and repository files of -BaseRef mounted over the build (the global newest-200 read). Every case must FAIL.
# -Prebuilt uses images already built under this run's :wt-<id> tags (so a plane lease is held only while the lab runs).
# -Mutant <name> applies ONE mutant (a staged init / revert file, or a mounted source file) and the run must go red; the names are in $mutants below.
#
# LAB DOCKER SHIM (as run-import-batch-tests.ps1): every docker call goes through Lab-Docker, which REFUSES a published port, a network other than
# this run's, a network create that is not --internal on the pinned subnet, a macvlan / ipvlan driver, any 192.168.x address, any ai-stack_* /
# open-brain_* name, any :local image, docker compose, and a build tag that is not :wt-<id>[-suffix]. Everything is labelled
# ai-stack.harness.owner=<Id> and removed at the end; the run checks nothing labelled <Id> is left and no :local image changed.
#
# What it does:
#   1. stages the REAL initdb chain from docker-compose.yml (804 mounted once, after 360 / 480 / 794 / 799 / 802), and a second chain without 804
#   2. one internal network on the pinned /24; 3. builds openbrain-workbench:wt-<id> (+ its test stage)
#   4. the lab database (chain + the production role shape: ob_app_memory a member of service_role, ob_workbench a member of ob_app_memory, the workbench
#      logging in as ob_workbench), stubs, PostgREST + the OB1 rest Caddy, ONE workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub
#   4b. hand-made grants (ob_app_memory, anon, PUBLIC, a column grant) planted on the live shape, then slot 804 applied AGAIN
#   5a. check-jobs-owner-scope.sql PASS; 5b. the integration test (J1 grants as every role, J2 planted rows, J3 F7)
#   5c. the workbench log names no planted marker
#   5d. the slot cycle on a database whose chain stops before 804, in the production role shape: init, init, revert, revert, init, revert (two cycles);
#       every schema and globals dump compared BYTE FOR BYTE with the pre-804 dump; init refused (nothing changed) without slot 360 or 480; a held
#       lock fails the migration inside lock_timeout; init timed on 1000 job rows and 20 payloads of 1 MiB (catalog only, no row read or written)
#   6. teardown and the leftover checks
# It never touches the live stack. Exit 0 = every check passed (with -Red / -Mutant: the run went red as it must).
param(
  [string]$Id = 'wt-rw-jobs-owner-scope',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [string]$BaseRef = '4c0b452c',
  [string]$Mutant = '',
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
$P = "rwjos-$rand"
$net = "$P-net"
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
$stage0 = Join-Path $env:TEMP "$P-initdb-pre804"
$vault = Join-Path $env:TEMP "$P-vault"; New-Item -ItemType Directory -Force $vault | Out-Null
$baseDir = Join-Path $env:TEMP "$P-base"; New-Item -ItemType Directory -Force $baseDir | Out-Null
foreach ($fx in @(@('content/tool/tool-fixture', 'Tool Fixture', 'An entity page about contract retrieval fixtures.'),
    @('content/source/11111111-1111-4111-8111-111111111111', 'Active fixture source', 'Leaf.'),
    @('content/source/22222222-2222-4222-8222-222222222222', 'Suppressed fixture source', 'Leaf.'))) {
  $fxPath = Join-Path $vault ($fx[0] + '.md')
  New-Item -ItemType Directory -Force (Split-Path -Parent $fxPath) | Out-Null
  [System.IO.File]::WriteAllText($fxPath, "---`ntitle: $($fx[1])`n---`n$($fx[2])`n", (New-Object System.Text.UTF8Encoding $false))
}
. (Join-Path $PSScriptRoot 'evidence-gate.ps1')

$script:fail = 0
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @($evStage, $stage, $stage0, $vault, $baseDir) }
# rw-mutant-runner-align: a mutant is killed by a named failing case or the SQL check's own FAIL line, never by a crash
. (Join-Path $PSScriptRoot 'mutant-verdict.ps1')
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) {
  $t = $text -replace [regex]::Escape($key), '<key>' -replace [regex]::Escape($wsKey), '<ws-key>' -replace [regex]::Escape($svcKey), '<svc-key>'
  [System.IO.File]::WriteAllText((Join-Path $evStage $name), $t, (New-Object System.Text.UTF8Encoding $false))
}

# -- the lab docker shim (as run-import-batch-tests.ps1) ------------------------------------------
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
# rw-lab-engine-retry: the process call and the engine retry are shared (lab-docker.ps1)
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

# -- the mutants. Each is killed when the run goes red (a failed check, a failed case, or a refused step). kind: init | revert (the staged slot-804 file,
# text replaced before the database starts) | src (the named workbench source file, mounted over the build) | base-src (the base's files, mounted).
$mutants = @{
  'no-direct-grant'        = @{ kind = 'init'; from = "GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_jobs, public.import_job_payloads TO ob_workbench;"; to = "SELECT 1;" }
  'keep-service-role'      = @{ kind = 'init'; from = "AND ro.rolname <> 'ob_workbench' LOOP`n        EXECUTE format('REVOKE ALL ON public.%I FROM %I', r.relname, r.grantee);"; to = "AND ro.rolname NOT IN ('ob_workbench', 'service_role') LOOP`n        EXECUTE format('REVOKE ALL ON public.%I FROM %I', r.relname, r.grantee);" }
  'keep-app-memory'        = @{ kind = 'init'; from = "AND ro.rolname <> 'ob_workbench' LOOP`n        EXECUTE format('REVOKE ALL ON public.%I FROM %I', r.relname, r.grantee);"; to = "AND ro.rolname NOT IN ('ob_workbench', 'ob_app_memory') LOOP`n        EXECUTE format('REVOKE ALL ON public.%I FROM %I', r.relname, r.grantee);" }
  'no-revoke-public'       = @{ kind = 'init'; from = "REVOKE ALL ON public.import_jobs, public.import_job_payloads FROM PUBLIC;"; to = "NULL;" }
  'no-column-revoke'       = @{ kind = 'init'; from = "EXECUTE format('REVOKE ALL (%I) ON public.%I FROM %I', r.attname, r.relname, r.grantee);"; to = "EXECUTE format('SELECT 1 /* %I %I %I */', r.attname, r.relname, r.grantee);" }
  'no-force'               = @{ kind = 'init'; from = "ALTER TABLE public.import_jobs FORCE ROW LEVEL SECURITY;`nALTER TABLE public.import_job_payloads ENABLE ROW LEVEL SECURITY;`nALTER TABLE public.import_job_payloads FORCE ROW LEVEL SECURITY;"; to = "ALTER TABLE public.import_job_payloads ENABLE ROW LEVEL SECURITY;" }
  'policy-public'          = @{ kind = 'init'; from = "CREATE POLICY import_jobs_workbench ON public.import_jobs FOR ALL TO ob_workbench"; to = "CREATE POLICY import_jobs_workbench ON public.import_jobs FOR ALL TO PUBLIC" }
  'policy-missing'         = @{ kind = 'init'; from = "CREATE POLICY import_job_payloads_workbench ON public.import_job_payloads FOR ALL TO ob_workbench USING (true) WITH CHECK (true);"; to = "SELECT 1;" }
  'revert-keeps-policy'    = @{ kind = 'revert'; from = "DROP POLICY IF EXISTS import_jobs_workbench ON public.import_jobs;"; to = "SELECT 1;" }
  'revert-no-regrant'      = @{ kind = 'revert'; from = "GRANT ALL ON public.import_jobs, public.import_job_payloads TO service_role;"; to = "SELECT 1;" }
  'f7-nofilter'            = @{ kind = 'src'; file = 'src/repositories/import.ts'; from = "AND `${MINE(`"j`", `"`$1`", `"`$2`")}"; to = "AND (`$1::text IS NOT NULL AND `$2::boolean IS NOT NULL)" }
  'f7-global200'           = @{ kind = 'base-src' }
}
$mut = $null
if ($Mutant) {
  if (-not $mutants.ContainsKey($Mutant)) { Write-Host "REFUSED: unknown mutant '$Mutant' ($(($mutants.Keys | Sort-Object) -join ', '))"; exit 2 }
  $mut = $mutants[$Mutant]
  Write-Host "MUTANT $Mutant ($($mut.kind))"
}
function Replace-Once([string]$path, [string]$from, [string]$to) {
  $t = (Get-Content -Raw $path) -replace "`r`n", "`n"
  if (-not $t.Contains($from)) { Write-Host "REFUSED: the mutant text is not in $path"; exit 2 }
  [System.IO.File]::WriteAllText($path, $t.Replace($from, $to), (New-Object System.Text.UTF8Encoding $false))
}
# the base's own files (OB1 $BaseRef), for -Red and the f7-global200 mutant
$baseFiles = @('src/routes/import.ts', 'src/repositories/import.ts')
if ($Red -or ($mut -and $mut.kind -eq 'base-src')) {
  foreach ($f in $baseFiles) {
    $dst = Join-Path $baseDir ($f -replace '/', '_')
    $txt = (& git -C $ob1 show "${BaseRef}:docker/workbench/$f") -join "`n"
    if (-not $txt) { Write-Host "REFUSED: cannot read $f at $BaseRef"; exit 2 }
    [System.IO.File]::WriteAllText($dst, $txt + "`n", (New-Object System.Text.UTF8Encoding $false))
  }
}
$srcMounts = @()
if ($Red -or ($mut -and $mut.kind -eq 'base-src')) { foreach ($f in $baseFiles) { $srcMounts += @('-v', "$(Join-Path $baseDir ($f -replace '/', '_')):/app/${f}:ro") } }
if ($mut -and $mut.kind -eq 'src') {
  $mf = Join-Path $baseDir 'mutant.ts'
  Copy-Item (Join-Path $wb $mut.file) $mf
  Replace-Once $mf $mut.from $mut.to
  $srcMounts += @('-v', "${mf}:/app/$($mut.file):ro")
}
$runCycle = (-not $Red) -and ((-not $mut) -or $mut.kind -eq 'revert')
$runMain = (-not $mut) -or $mut.kind -ne 'revert'

function Dump-Schema([string]$c) {
  $f = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
  return (& $f (Dk exec $c sh -c 'pg_dump -U postgres -d openbrain --schema-only -n public; pg_dumpall -U postgres --globals-only'))
}
function Psql([string]$c, [string]$sql) { Dk exec $c psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $sql }
function Live-Roles([string]$c) {
  # the production role shape: ob_app_memory (a service_role member, non-superuser), ob_workbench (480) a member of ob_app_memory, a stand-in other role
  $script:db = $c
  $null = Dk exec $c psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $ct 'run-owner-slot.ps1'); Use-RunOwnerSlot $c $dockerDir
  . (Join-Path $ct 'ob-workbench-role.ps1')
  return (Use-ObWorkbenchRole $appPw)
}
$privSql = "select string_agg(r || '=' || has_table_privilege(r, t, 'SELECT')::text, ' ' order by r, t) from (values ('service_role'), ('ob_app_memory'), ('anon'), ('ob_workbench')) a(r), (values ('public.import_jobs'), ('public.import_job_payloads')) b(t)"

try {
  Write-Host "== rw-jobs-owner-scope lab run  owner=$Id  net=$net  red=$([bool]$Red)  mutant=$Mutant  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  New-Item -ItemType Directory -Force $stage0 | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) {
    Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1])
    if ($m[1] -ne '804-init-jobs-owner-scope.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage0 $m[1]) }
  }
  $order = @($chain | ForEach-Object { $_[1] })
  Check (@($order | Where-Object { $_ -eq '804-init-jobs-owner-scope.sql' }).Count -eq 1) "the chain mounts 804-init-jobs-owner-scope.sql exactly once ($($chain.Count) migrations)"
  $i804 = [array]::IndexOf($order, '804-init-jobs-owner-scope.sql')
  foreach ($dep in @('360-init-intake-queue.sql', '480-init-owner-private-view.sql', '794-init-import-batch.sql', '799-init-file-score.sql', '802-init-cleanup-suggestions.sql')) {
    Check ($i804 -gt [array]::IndexOf($order, $dep)) "and 804 runs after $dep"
  }
  Check ($i804 -lt [array]::IndexOf($order, '990-init-rest-door-auth-final.sql')) 'and 804 runs before the final rest-door pass (990)'
  $rolesBefore = ''
  if ($mut -and $mut.kind -in @('init', 'revert')) {
    $sf = if ($mut.kind -eq 'init') { Join-Path $stage '804-init-jobs-owner-scope.sql' } else { $null }
    if ($sf) { Replace-Once $sf $mut.from $mut.to; Write-Host '  the staged 804 init carries the mutant' }
  }
  if ($Red) { $stageRun = $stage0 } else { $stageRun = $stage }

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
    Save 'build-workbench.log' ((($clean -split "`n") | Where-Object { $_ -match 'ok \||FAILED|passed|error' } | Select-Object -Last 120) -join "`n")
    Check ($script:rc -eq 0) "$wbTag built at OB1 $($sha.Substring(0, 7)) (its build test gate passed)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $gate = ([regex]'ok \| (\d+) passed \| (\d+) failed').Matches($clean)
    if ($gate.Count) { Pass "the workbench build test gate: $($gate[$gate.Count - 1].Value)" }
    $o = Invoke-LabBuildLease $Id $ob1 { DkLong build --label $label --build-arg "OB1_SHA=$sha" --target test -t $wbTestTag $wb }; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 20 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (this tree's test stage) built"
    $script:made.images += $wbTestTag
  }
  $ctMount = "${ct}:/ct:ro"
  $testFile = Join-Path $wb 'src/intake/jobs_owner_scope_integration_test.ts'

  if ($runMain) {
    Write-Host '[4] the lab (database in the production role shape, stubs, PostgREST, the rest door, the workbench as ob_workbench)'
    $db = "$P-db"
    if (-not (Start-Db $db $stageRun 'openbrain-db')) { throw 'db' }
    $logs = Dk logs $db
    Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
    $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
    if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
    $wbr = Live-Roles $db
    Check ($wbr.role -eq 'ob_workbench') 'the workbench logs in as ob_workbench, as compose does (slot 480)'
    $null = Dk cp (Join-Path $ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
    $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
    Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
    $null = Psql $db "CREATE ROLE jos_nobody NOLOGIN"
    $privBefore = (Dk exec $db psql -U postgres -d openbrain -tAc $privSql | Out-String).Trim()
    Save 'privileges-after-chain.txt' $privBefore
    Write-Host "    has_table_privilege SELECT after the chain: $privBefore"

    if (-not $Red) {
      Write-Host '[4b] hand-made grants on the live shape (ob_app_memory, anon, PUBLIC, a column grant), then slot 804 applied AGAIN'
      $null = Psql $db "GRANT SELECT ON public.import_jobs TO ob_app_memory; GRANT SELECT, INSERT ON public.import_job_payloads TO anon; GRANT SELECT ON public.import_jobs TO PUBLIC; GRANT SELECT (url) ON public.import_jobs TO jos_nobody"
      $hand = (Dk exec $db psql -U postgres -d openbrain -tAc "select has_table_privilege('ob_app_memory','public.import_jobs','SELECT') and has_table_privilege('anon','public.import_job_payloads','INSERT')" | Out-String).Trim()
      Check ($hand -eq 't') 'the hand-made grants are in place before the re-apply'
      $null = Dk cp (Join-Path $stage '804-init-jobs-owner-scope.sql') "${db}:/tmp/i804.sql"
      $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/i804.sql
      Check ($script:rc -eq 0) 'slot 804 (the staged copy) applied again over the hand-made grants: no error'
      $null = Dk cp (Join-Path $dockerDir 'check-jobs-owner-scope.sql') "${db}:/tmp/c804.sql"
      $chk = (Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/c804.sql | Out-String).Trim()
      Save 'check-804.log' $chk
      foreach ($l in ($chk -split "`n")) { Write-Host "    $l" }
      Check ($chk -match 'jobs owner scope check: PASS' -and $chk -notmatch '(?m)^FAIL') 'check-jobs-owner-scope.sql: PASS on the lab chain'
      $privAfter = (Dk exec $db psql -U postgres -d openbrain -tAc $privSql | Out-String).Trim()
      Save 'privileges-after-804.txt' $privAfter
      Write-Host "    has_table_privilege SELECT after 804: $privAfter"
    }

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
        '-v', "${vault}:/wiki", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro") + $srcMounts
    $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $wbArgs + @($wbTag))
    Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb is up"

    Write-Host '[5b] the integration test (J1 grants as every role, J2 planted rows, J3 F7)'
    $o = Lab-Docker 1800 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${testFile}:/app/src/intake/jobs_owner_scope_integration_test.ts:ro",
      '-e', "JOS_TEST_BASE=http://$P-wb:8000", '-e', "JOS_TEST_KEY=$key", '-e', "JOS_TEST_SERVICE_KEY=$svcKey", '-e', 'JOS_TEST_TARGET=http://stub-target:8080',
      '-e', 'JOS_TEST_PGRST=http://openbrain-postgrest:3000', '-e', 'JOS_TEST_REST=http://openbrain-rest',
      '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
      $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', '--allow-write', 'src/intake/jobs_owner_scope_integration_test.ts')
    $clean = ($o -replace '\x1b\[[0-9;]*m', '')
    Save 'jobs-owner-scope-integration.log' ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^(ok|FAILED) \||^J\d|error:|Assertion|=> |^\s+(left|right|\[)|^\s*[-+] ' }) -join "`n")
    foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)|^error:|^\s+[-+] ' } | Select-Object -First 60) { Write-Host "    $l" }
    $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean)
    $cases = @{}
    foreach ($m in ([regex]'(?m)^(J\d)[: ][^\r\n]*? \.\.\. (ok|FAILED)').Matches($clean)) { $cases[$m.Groups[1].Value] = $m.Groups[2].Value }
    $cases.Keys | Sort-Object | ForEach-Object { Write-Host "    $_ : $($cases[$_])" }
    if ($Red) {
      foreach ($j in @('J1', 'J2', 'J3')) { Check ($cases[$j] -eq 'FAILED') "RED: $j fails on the pre-804 world (base grants, the global newest-200 read)" }
    } elseif ($mut) {
      $chk2 = ''
      if ($mut.kind -eq 'init') {
        $chk2 = (Dk exec $db psql -U postgres -d openbrain -X -A -t -f /tmp/c804.sql | Out-String).Trim()
        Save "mutant-$Mutant-check.log" $chk2
      }
      # rw-mutant-runner-align: killed = a NAMED failing case (the deno summary says >= 1 failed) or the named SQL check saying FAIL. It used to be
      # killed also on any earlier failed Check and on a missing summary, so a workbench that did not start or a run that crashed 'killed' every mutant.
      $killed = (Get-LabKillVerdict $sum.Success $(if ($sum.Success) { [int]$sum.Groups[3].Value } else { 0 }) $chk2 'jobs owner scope check: FAIL') -eq 'killed'
      if (-not $killed -and -not $sum.Success -and $chk2 -notmatch 'jobs owner scope check: (PASS|FAIL)') { Write-Host "    MUTANT ERROR $Mutant : the run broke with no test summary and no SQL check answer; this is not a kill" }
      Write-Host "    mutant $Mutant : cases failing=$(($cases.Keys | Where-Object { $cases[$_] -eq 'FAILED' }) -join ',') check=$(if ($chk2 -match 'FAIL') { 'FAIL' } elseif ($chk2) { 'PASS' } else { 'n/a' }) ($($sum.Value))"
      $script:fail = 0
      Check $killed "MUTANT $Mutant is killed"
    } else {
      Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0 -and [int]$sum.Groups[2].Value -ge 3) "the integration test ($($sum.Value))"
    }

    if (-not $Red -and -not $mut) {
      Write-Host '[5c] the workbench log names no planted marker'
      $wlog = Dk logs --tail 3000 "$P-wb"
      Save 'workbench.log' $wlog
      Check ($wlog -notmatch 'JOSMARK') 'the workbench log holds no planted marker (the link, the file name, the bytes)'
      $dlog = Dk logs --tail 3000 $db
      Check ($dlog -notmatch 'JOSMARK') 'nor does the database log'
    }
  }

  if ($runCycle) {
    Write-Host '[5d] the slot cycle on a database whose chain stops before 804, in the production role shape'
    $dbMain = $db
    $db0 = "$P-db0"
    if (-not (Start-Db $db0 $stage0 '')) { throw 'db0' }
    $errs0 = @(((Dk logs $db0) -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Check ($errs0.Count -eq 0) "the pre-804 chain ran with no ERROR ($($errs0.Count))"
    $r0 = Live-Roles $db0
    $db = $dbMain
    $failBefore = $script:fail
    $initF = Join-Path $dockerDir 'init-jobs-owner-scope.sql'
    $revF = Join-Path $baseDir 'revert-jobs-owner-scope.sql'
    Copy-Item (Join-Path $dockerDir 'revert-jobs-owner-scope.sql') $revF
    if ($mut -and $mut.kind -eq 'revert') { Replace-Once $revF $mut.from $mut.to; Write-Host '  the revert file carries the mutant' }
    $null = Dk cp $initF "${db0}:/tmp/init.sql"
    $null = Dk cp $revF "${db0}:/tmp/revert.sql"
    $null = Dk cp (Join-Path $dockerDir 'check-jobs-owner-scope.sql') "${db0}:/tmp/check.sql"
    $pre = Dump-Schema $db0
    Check ($pre -notmatch 'import_jobs_workbench' -and $pre -notmatch 'import_job_payloads_workbench' -and $pre -match 'import_job_payloads_service_role_all') 'the pre-804 schema has no 804 policy and still has the slot-360 service_role policy'
    $p0 = (Dk exec $db0 psql -U postgres -d openbrain -tAc $privSql | Out-String).Trim()
    Save 'privileges-pre-804.txt' $p0
    Check ($p0 -match 'service_role=true' -and $p0 -match 'ob_app_memory=true') "RED on the pre-804 schema: service_role and ob_app_memory can SELECT both tables ($p0)"
    # rows: 1000 jobs and 20 payloads of 1 MiB, planted before any migration so the migration's cost on a table with data is measured
    $null = Psql $db0 "INSERT INTO public.import_jobs (id, status, mode, owner_sub, url, filename, created_at) SELECT gen_random_uuid(), 'failed', 'import', 'lock-' || (g % 7), 'http://lock.example/' || g, 'f' || g || '.pdf', now() - (g || ' seconds')::interval FROM generate_series(1, 1000) g"
    $null = Psql $db0 "INSERT INTO public.import_job_payloads (job_id, filename, bytes) SELECT id, filename, decode(repeat('ab', 1048576), 'hex') FROM public.import_jobs ORDER BY created_at LIMIT 20"
    $rowSql = "select (select count(*) from public.import_jobs) || '/' || (select count(*) from public.import_job_payloads) || ' ' || (select md5(string_agg(j::text, ',' order by id)) from public.import_jobs j) || ' ' || (select md5(string_agg(p.job_id::text || md5(p.bytes), ',' order by p.job_id)) from public.import_job_payloads p)"
    $rows0 = (Dk exec $db0 psql -U postgres -d openbrain -tAc $rowSql | Out-String).Trim()
    Check ($rows0 -match '^1000/20 ') "1000 job rows and 20 payload rows of 1 MiB planted ($rows0)"
    $sz = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select pg_size_pretty(pg_total_relation_size('public.import_jobs')) || ' + ' || pg_size_pretty(pg_total_relation_size('public.import_job_payloads'))" | Out-String).Trim()
    $timed = Join-Path $baseDir 'timed.sql'
    [System.IO.File]::WriteAllText($timed, "\set ON_ERROR_STOP on`nSELECT clock_timestamp() AS t0 \gset`n\i /tmp/init.sql`nSELECT 'init took ' || round(extract(epoch FROM clock_timestamp() - :'t0'::timestamptz) * 1000)::int || ' ms';`n", (New-Object System.Text.UTF8Encoding $false))
    $null = Dk cp $timed "${db0}:/tmp/timed.sql"
    $d1 = $null
    $ms = @()
    for ($cycle = 1; $cycle -le 2; $cycle++) {
      $o = Dk exec $db0 psql -U postgres -d openbrain -X -q -t -A -f /tmp/timed.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: init-jobs-owner-scope.sql forward: no error"
      $mm = ([regex]'init took (\d+) ms').Match($o); if ($mm.Success) { $ms += [int]$mm.Groups[1].Value }
      $dF = Dump-Schema $db0
      if ($cycle -eq 1) { $d1 = $dF } else { Check ($dF -eq $d1) "cycle ${cycle}: the forward schema equals cycle 1's (dump with grants, policies, flags, comments and roles identical)" }
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
      Check (($script:rc -eq 0) -and ((Dump-Schema $db0) -eq $dF)) "cycle ${cycle}: init again (idempotent): no error, nothing changes"
      $c0 = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($c0 -match 'jobs owner scope check: PASS') "cycle ${cycle}: check-jobs-owner-scope.sql PASS after the forward"
      $px = (Dk exec $db0 psql -U postgres -d openbrain -tAc $privSql | Out-String).Trim()
      Check ($px -match 'service_role=false' -and $px -match 'ob_app_memory=false' -and $px -match 'anon=false' -and $px -match 'ob_workbench=true') "cycle ${cycle}: after init only ob_workbench can SELECT ($px)"
      Check ((Dk exec $db0 psql -U postgres -d openbrain -tAc $rowSql | Out-String).Trim() -eq $rows0) "cycle ${cycle}: init read and changed no row (count and content hashes equal)"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check ($script:rc -eq 0) "cycle ${cycle}: revert-jobs-owner-scope.sql applied"
      $r1 = Dump-Schema $db0
      if ($r1 -ne $pre) { Save "revert-diff-$cycle.log" ((Compare-Object ($pre -split "`n") ($r1 -split "`n") | Out-String)) }
      Check ($r1 -eq $pre) "cycle ${cycle}: the revert restores the pre-804 schema and roles byte for byte (dump with grants, policies, flags, comments)"
      $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert.sql
      Check (($script:rc -eq 0) -and ((Dump-Schema $db0) -eq $pre)) "cycle ${cycle}: revert twice: no error, the pre-804 schema byte for byte"
      Check ((Dk exec $db0 psql -U postgres -d openbrain -tAc $rowSql | Out-String).Trim() -eq $rows0) "cycle ${cycle}: the revert read and changed no row"
      $cR = (Dk exec $db0 psql -U postgres -d openbrain -X -A -t -f /tmp/check.sql | Out-String).Trim()
      Check ($cR -match 'jobs owner scope check: FAIL') "cycle ${cycle}: after the revert the check says FAIL"
    }
    Write-Host "    init lock time on $sz ($rows0): $($ms -join ', ') ms (server-side, the whole transaction)"
    Check ($ms.Count -eq 2 -and ($ms | Measure-Object -Maximum).Maximum -lt 2000) "init holds its locks for $($ms -join ' and ') ms on a copy with 1000 job rows and 20 payloads of 1 MiB ($sz): catalog only, no scan"
    Save 'init-lock-time.txt' "init-jobs-owner-scope.sql on a lab copy: $rows0 rows, $sz; server-side transaction time per run (ms): $($ms -join ', ')"

    # guards: refused (nothing changed) without slot 480 or slot 360
    $null = Psql $db0 "ALTER ROLE ob_workbench RENAME TO ob_workbench_x"
    $o = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
    $rcG = $script:rc
    $stillOpen = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select has_table_privilege('service_role','public.import_jobs','SELECT') and (select count(*) from pg_policy where polrelid = 'public.import_jobs'::regclass) = 0" | Out-String).Trim()
    $null = Psql $db0 "ALTER ROLE ob_workbench_x RENAME TO ob_workbench"
    Check ($rcG -ne 0 -and $o -match 'slot 480' -and $stillOpen -eq 't') 'init is refused without slot 480 (no ob_workbench): exit non-zero, nothing changed'
    $null = Psql $db0 "ALTER TABLE public.import_jobs RENAME COLUMN mode TO mode_x"
    $o = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
    $rcG = $script:rc
    $stillOpen = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select has_table_privilege('service_role','public.import_jobs','SELECT') and (select count(*) from pg_policy where polrelid = 'public.import_jobs'::regclass) = 0" | Out-String).Trim()
    $null = Psql $db0 "ALTER TABLE public.import_jobs RENAME COLUMN mode_x TO mode"
    Check ($rcG -ne 0 -and $o -match 'slot 360' -and $stillOpen -eq 't') 'init is refused without slot 360 (no import_jobs.mode): exit non-zero, nothing changed'
    Check ((Dump-Schema $db0) -eq $pre) 'after both refusals and the renames undone the schema equals the pre-804 dump'
    # a held lock fails the migration inside lock_timeout (10 s) and changes nothing
    $null = Dk exec -d $db0 psql -U postgres -d openbrain -X -q -c "BEGIN; LOCK TABLE public.import_jobs IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(40); COMMIT;"
    Start-Sleep -Seconds 3
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $o = Dk exec $db0 psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init.sql
    $rcL = $script:rc; $sw.Stop()
    Check ($rcL -ne 0 -and $o -match 'lock timeout' -and $sw.Elapsed.TotalSeconds -gt 8 -and $sw.Elapsed.TotalSeconds -lt 30) "a held ACCESS EXCLUSIVE lock fails init with 'lock timeout' after $([int]$sw.Elapsed.TotalSeconds) s (lock_timeout 10 s), not a hang"
    for ($i = 0; $i -lt 40; $i++) { $busy = (Dk exec $db0 psql -U postgres -d openbrain -tAc "select count(*) from pg_stat_activity where query like '%pg_sleep(40)%' and pid <> pg_backend_pid()" | Out-String).Trim(); if ($busy -eq '0') { break }; Start-Sleep -Seconds 2 }
    Check ((Dump-Schema $db0) -eq $pre) 'the timed-out init changed nothing (the schema equals the pre-804 dump)'
    Save 'schema-roundtrip.log' "two cycles; forward schema identical across cycles; revert byte-identical to the pre-804 dump (schema + globals); guards and lock timeout; init ms: $($ms -join ', ')"
    if ($mut) {
      $killed = $script:fail -gt $failBefore
      $script:fail = $failBefore
      Check $killed "MUTANT $Mutant is killed (the cycle went red)"
    }
  }
  if (-not (Test-Path (Join-Path $evStage 'workbench.log')) -and $runMain) { Save 'workbench.log' (Dk logs --tail 200 "$P-wb") }
} catch {
  Fail "the run stopped: $_"
} finally {
  Write-Host '[6] teardown'
  foreach ($c in $script:made.containers) { $null = Dk rm -f -v $c }
  foreach ($c in @("$P-db", "$P-db0")) { $null = Dk rm -f -v $c }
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

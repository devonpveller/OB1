# run-library-topics-volume-lab.ps1 - rw-discover-topics-speed: GET contract/library/topics at LIVE-LIKE size in a disposable DB lab.
# Stages the real initdb chain, starts ONE postgres (pg_stat_statements loaded) on ONE internal network, applies the roles and fixtures as
# run-library-topics-lab.ps1 does, seeds library-topics-seed.sql (-Entities 75000 -Sources 17500 by default: 1.25x live; the anchor's floor is 60k / 14k), then runs
# src/contracts/library_topics_volume_test.ts as ob_app_memory (the app role) in the workbench TEST image (:wt-<id>-test):
#   -Mode base   the src of -BaseRef (default 4e983b8d, the pre-fix tree) with the volume test copied in: 3 timed reads at the route, the
#                base EXPLAIN; PASS = the base PLAN has the live failure's shape (a spilling UNION sort and per-pair lifecycle probes;
#                fix round 2: host-independent - the timings are reported, not judged)
#   -Mode fix    this tree: the first route call (on a cache the statement runs before it warmed) < 4 s, 5 warm < 2 s, 20 in a row +
#                5 parallel = ONE statement (pg_stat_statements), the same answer as the base statement at volume, the new EXPLAIN, staleness
#   -Mode both   base then fix on the SAME seeded database (default), then the cold rounds
#   -Mode cold   only the cold rounds
# Cold rounds (fix round 1, tester attempt 1): for each tree in -ColdRefs ('WORKTREE' = this working tree, or a git ref whose src is
#   mounted), for each of -ColdScenarios (boot, running), -ColdRuns times: `docker restart` of THIS LAB'S postgres container only (empty
#   shared_buffers), wait until it answers, then the volume test in TOPICS_VOLUME_MODE=cold: a workbench app starts (as src/app.ts builds
#   it) and ONE route call is timed - at once (boot: bound 4000 ms, the anchor's) or 10 s later (running: bound -ColdBoundMs, default
#   2500). Red first: -Mode cold -ColdRefs 633a3927,WORKTREE (633a3927 = attempt 1's tip).
#
#   powershell -NoProfile -File run-library-topics-volume-lab.ps1 -Subnet <x.y.z.0/24> [-Id wt-rw-discover-topics-speed] [-Mode both] [-Evidence <file>]
#
# Same lab rules as run-library-topics-lab.ps1: one --internal labelled network, :wt tags only, nothing of ai-stack_* / open-brain_*, no
# published ports, no :local image, every container and the database volume removed at the end. Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rw-discover-topics-speed',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [ValidateSet('base', 'fix', 'both', 'cold')][string]$Mode = 'both',
  [string[]]$ColdRefs = @('WORKTREE'),
  [int]$ColdRuns = 3,
  [int]$ColdBoundMs = 2500,
  [string[]]$ColdScenarios = @('boot', 'running'),
  [string]$BaseRef = '4e983b8d',
  [int]$Entities = 75000, # the seed's size (library-topics-seed.sql: ent, src); the anchor's floor is 60,000 / 14,000
  [int]$Sources = 17500
)
$ColdRefs = @($ColdRefs | ForEach-Object { $_ -split ',' } | Where-Object { $_ }) # -File passes '-ColdRefs a,b' as one string
$ColdScenarios = @($ColdScenarios | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
if ($Entities -lt 60000 -or $Sources -lt 14000) { throw 'the anchor asks at least 60,000 entity and 14,000 source pages' }
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$net = "rwtv-net-$rand"; $dbA = "rwtv-db-$rand"
$short = ($Id -replace '^wt-', '')
$testTag = "openbrain-workbench:wt-$short-test"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$stage = Join-Path $env:TEMP "rwtv-initdb-$rand"
$script:fail = 0
$log = @()
function Note([string]$m) { Write-Host $m; $script:log += $m }
function Pass([string]$m) { Note "  PASS  $m" }
function Fail([string]$m) { Note "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
. (Join-Path $PSScriptRoot 'lab-docker.ps1')  # rw-lab-engine-retry
function Dk { $a = [string[]]@($args | ForEach-Object { $_ }); Invoke-LabEngineRetry $a { $o = (& docker @a 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o } }
function Clean([string]$s) { return ($s -replace '\x1b\[[0-9;]*m', '') }
if ($testTag -match ':local$') { throw 'refusing a :local tag' }
$null = Dk version --format '{{.Server.Version}}'
if ($script:rc -ne 0) { Write-Host 'docker is not reachable'; exit 2 }
$made = @{ net = $false; containers = @() }
$mdirs = @()
try {
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check ($chain.Count -ge 30) "staged $($chain.Count) migrations"
  $null = Dk image inspect $PgImage
  if ($script:rc -ne 0) { Fail "$PgImage is not on the host"; throw 'pg image' }
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net created (internal, labelled, subnet $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $made.net = $true

  $null = Dk image inspect $testTag
  if ($script:rc -ne 0 -or -not $env:LAB_REUSE_IMAGE) {
    $sha = (& git -C $ob1 rev-parse HEAD).Trim()
    Note "build the test stage $testTag at OB1 $($sha.Substring(0, 7))"
    $o = Dk build --build-arg "OB1_SHA=$sha" --label $label --target test -t $testTag $wb
    Check ($script:rc -eq 0) "test stage $testTag built"
    if ($script:rc -ne 0) { Write-Host (Clean $o | Select-Object -Last 1); throw 'build test stage' }
  }

  # no -v name: the image's anonymous data volume goes with `rm -v` at the end
  $o = Dk run -d --name $dbA --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage postgres -c shared_preload_libraries=pg_stat_statements -c pg_stat_statements.track=all
  if ($script:rc -ne 0) { Fail "postgres did not start: $o"; throw 'db' }
  $made.containers += $dbA
  for ($i = 0; $i -lt 150; $i++) {
    $logs = Dk logs $dbA
    if ($logs -match 'PostgreSQL init process complete') { break }
    if ((Dk inspect -f '{{.State.Running}}' $dbA) -ne 'true') { break }
    Start-Sleep -Seconds 2
  }
  $logs = Dk logs $dbA
  Check ($logs -match 'PostgreSQL init process complete') 'the initdb chain ran to completion'
  Check (@(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' }).Count -eq 0) 'initdb logged no ERROR'
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $dbA pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) 'ob_app_memory exists (non-superuser, service_role member)'
  . (Join-Path $PSScriptRoot 'run-owner-slot.ps1'); Use-RunOwnerSlot $dbA $dockerDir
  $db = $dbA
  . (Join-Path $ct 'ob-workbench-role.ps1')
  $null = Use-ObWorkbenchRole $appPw
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${dbA}:/tmp/fixtures.sql"
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $dbA psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"

  # the live-like seed, timed, with its row counts in the evidence
  # LF only (a CRLF checkout would put a carriage return into psql's \set / \if lines)
  $seedLf = Join-Path $stage 'seed-lf.sql'
  [System.IO.File]::WriteAllText($seedLf, ([System.IO.File]::ReadAllText((Join-Path $ct 'library-topics-seed.sql')) -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding $false))
  $null = Dk cp $seedLf "${dbA}:/tmp/seed.sql"
  $t0 = Get-Date
  $o = Dk exec $dbA psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -v "ent=$Entities" -v "src=$Sources" -f /tmp/seed.sql
  $secs = [int]((Get-Date) - $t0).TotalSeconds
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) "live-like seed ($Entities entity, $Sources source pages) applied in $secs s"
  (Clean $o) -split "`n" | Where-Object { $_ -match '\|' -or $_ -match 'rows\)' } | ForEach-Object { Note "  seed: $_" }
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
  Check ($script:rc -eq 0) 'pg_stat_statements available'

  $testFile = 'src/contracts/library_topics_volume_test.ts'
  function Run-Volume([string]$mount, [string]$mode) {
    $a = @('run', '--rm', '--label', $label, '--network', $net, '-e', "CONTRACT_TEST_DB_HOST=$dbA", '-e', 'CONTRACT_TEST_DB_USER=ob_app_memory',
      '-e', "CONTRACT_TEST_DB_PASSWORD=$appPw", '-e', 'TOPICS_VOLUME=1', '-e', "TOPICS_VOLUME_MODE=$mode", '-e', "TOPICS_COLD_BOUND_MS=$ColdBoundMs", '-e', "TOPICS_COLD_SCENARIO=$script:scenario", '-v', "${mount}:/app/src:ro",
      $testTag, 'deno', 'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', $testFile)
    $o = Dk @a
    return @{ rc = $script:rc; out = (Clean $o) }
  }
  function Keep([string]$out) { $on = $false; foreach ($l in ($out -split "`n")) { if ($l -match '^VOL ') { $on = $true }; if ($l -match '^(topics at live-like volume|ok \||FAILED \||error:|\s+at )') { $on = $false; if ($l -match '^(ok|FAILED) \||error:') { Note "  $l" } }; if ($on) { Note "  $l" } } }

  # the src of a git ref (or 'WORKTREE': this working tree), with THIS tree's volume test copied in
  function Tree-Of([string]$ref) {
    $d = Join-Path $env:TEMP ("rwtv-src-$rand-" + ($ref -replace '[^A-Za-z0-9]', '')); $script:mdirs += $d
    if (Test-Path $d) { Remove-Item -Recurse -Force $d }
    New-Item -ItemType Directory -Force $d | Out-Null
    if ($ref -eq 'WORKTREE') {
      Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $d 'src'); $src = Join-Path $d 'src'
    } else {
      $tar = Join-Path $d 'src.tar'
      & git -C $ob1 archive --format=tar -o $tar $ref docker/workbench/src
      & tar -xf $tar -C $d
      $src = Join-Path $d 'docker\workbench\src'
    }
    Copy-Item -Force (Join-Path $wb $testFile.Replace('/', '\')) (Join-Path $src 'contracts\library_topics_volume_test.ts')
    return $src
  }

  if ($Mode -in @('base', 'both')) {
    $btSrc = Tree-Of $BaseRef
    Note "== base: the src of $BaseRef (pre-fix) with the volume test copied in"
    $r = Run-Volume $btSrc 'base'
    Keep $r.out
    Check ($r.rc -eq 0) 'RED reproduced on the base: its plan spills the UNION sort to disk and probes the lifecycle per pair'
  }
  if ($Mode -in @('fix', 'both')) {
    $tree = Join-Path $env:TEMP "rwtv-tree-$rand"; $mdirs += $tree
    Copy-Item -Recurse -Force (Join-Path $wb 'src') $tree
    Note "== fix: this tree (OB1 $((& git -C $ob1 rev-parse --short HEAD).Trim()), working tree src)"
    $r = Run-Volume $tree 'fix'
    Keep $r.out
    Check ($r.rc -eq 0) 'the fix at volume: first call < 4 s, warm < 2 s, one statement per bound period, same answer as the base, staleness within the bound'
  }
  if ($Mode -in @('both', 'cold')) {
    foreach ($ref in $ColdRefs) {
      $cs = Tree-Of $ref
      $what = if ($ref -eq 'WORKTREE') { "this working tree (OB1 HEAD $((& git -C $ob1 rev-parse --short HEAD).Trim()) plus any uncommitted src)" } else { "the src of $ref" }
      foreach ($script:scenario in $ColdScenarios) {
        $bound = if ($script:scenario -eq 'boot') { 4000 } else { $ColdBoundMs }
        Note "== cold ($($script:scenario)): $what, $ColdRuns run(s), each after a restart of the lab postgres (bound $bound ms)"
        $over = 0
        for ($k = 1; $k -le $ColdRuns; $k++) {
          $null = Dk restart $dbA
          for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $dbA pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 1 }
          $r = Run-Volume $cs 'cold'
          Keep $r.out
          if ($r.rc -ne 0) { $over++ }
        }
        Note "  cold ($($script:scenario)) ${ref}: $over of $ColdRuns run(s) at or over $bound ms (or failed)"
        if ($ref -eq 'WORKTREE') { Check ($over -eq 0) "cold ($($script:scenario)) first route call on this tree under $bound ms in $ColdRuns of $ColdRuns runs after a postgres restart" }
        else { Note "  (red-first reference ${ref}: reported, not a check of this run)" }
      }
    }
  }
} catch { Fail "aborted: $_" } finally {
  foreach ($c in $made.containers) { $null = Dk rm -f -v $c }
  if ($made.net) { $null = Dk network rm $net }
  Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
  foreach ($d in $mdirs) { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue }
  $left = Dk ps -a -q --filter "label=$label"
  Check (-not ($left -match '\S')) 'nothing labelled for this owner is left running'
  if ($Evidence) {
    New-Item -ItemType Directory -Force (Split-Path -Parent $Evidence) | Out-Null
    [System.IO.File]::WriteAllText($Evidence, ($log -join "`n") + "`n", (New-Object System.Text.UTF8Encoding $false))
  }
}
Write-Host "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASS' })"
exit $(if ($script:fail) { 1 } else { 0 })

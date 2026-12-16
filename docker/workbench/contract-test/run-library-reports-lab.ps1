# run-library-reports-lab.ps1 - rwr-lib-reports-api: the disposable DB lab for GET contract/library/reports, .../reports/linked and
# .../reports/{id}. Stages the real initdb chain, starts ONE postgres on ONE internal network, builds the workbench TEST stage as
# :wt-<id>-test (its build runs the unit gate, library_reports_test.ts included), and runs src/contracts/library_reports_integration_test.ts:
# the routes in-process over a pool logged in as ob_workbench (as compose runs the workbench), the rows planted as the superuser.
# The existing src/contracts/library_integration_test.ts runs too, unchanged, as ob_app_memory (as run-library-topics-lab.ps1 runs it).
#
#   powershell -NoProfile -File run-library-reports-lab.ps1 -Subnet <x.y.z.0/24> [-Id wt-rwr-lib-reports-api] [-Evidence <file>]
#       [-Mutants [-MutantsFile library-reports-mutants.json]] [-RedRef <OB1 ref> [-RedMin N]] [-Volume [-VolumeBaseRef <OB1 ref>]]
#
# -Volume (fix round 1, D3): seeds library-reports-seed.sql at a live-like size (the live counts of 2026-12-15 or more) and runs
#   src/contracts/library_reports_volume_test.ts (timings at the route + EXPLAIN ANALYZE / BUFFERS, plan-shape assertion). With
#   -VolumeBaseRef the same test first runs against docker/workbench/src at that ref (the tree before the fix) on the SAME database: it
#   must FAIL there (the reproduction), and then pass on this tree. The planted-cast tests are not run in a -Volume run.
#
# -RedRef mounts docker/workbench/src as it is at <ref> (the red-tests commit, before the routes existed) with THIS tree's integration
#   test file over it: the reports cases must FAIL there (red first). The existing library cases are not judged in a red run.
# -Mutants applies each mutant of the mutants file to a COPY of src, mounts the copy over the image's (no rebuild), and the reports file
#   must go red for each.
# Same lab rules as run-contract-tests.ps1: one --internal labelled network (-Subnet, /24, harness-subnet.ps1), :wt tags only, nothing of
# ai-stack_* / open-brain_*, no published ports, no :local image. Set LAB_REUSE_IMAGE=1 to reuse an existing :wt test image.
# Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rwr-lib-reports-api',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [switch]$Mutants,
  [string]$MutantsFile = 'library-reports-mutants.json',
  [string]$RedRef = '',
  [int]$RedMin = 8,
  [switch]$Volume,
  [string]$VolumeBaseRef = '',
  [int]$VolSources = 17500, [int]$VolSyntheses = 1900, [int]$VolJobs = 2550, [int]$VolEvents = 52000, [int]$VolClaims = 18100
)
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
$net = "rwlr-net-$rand"; $dbA = "rwlr-db-$rand"
$short = ($Id -replace '^wt-', '')
$testTag = "openbrain-workbench:wt-$short-test"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$stage = Join-Path $env:TEMP "rwlr-initdb-$rand"
$script:fail = 0
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
. (Join-Path $PSScriptRoot 'lab-docker.ps1')  # rw-lab-engine-retry
function Dk { $a = [string[]]@($args | ForEach-Object { $_ }); Invoke-LabEngineRetry $a { $o = (& docker @a 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o } }
function Clean([string]$s) { return ($s -replace '\x1b\[[0-9;]*m', '') }
$log = @()
function Note([string]$m) { Write-Host $m; $script:log += $m }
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
    Write-Host "build the test stage $testTag at OB1 $($sha.Substring(0, 7)) (its build runs the unit gate)"
    $o = Dk build --build-arg "OB1_SHA=$sha" --label $label --target test -t $testTag $wb
    Check ($script:rc -eq 0) "test stage $testTag built (unit gate passed)"
    if ($script:rc -ne 0) { Write-Host ((Clean $o) -split "`n" | Select-Object -Last 30 | Out-String); throw 'build test stage' }
    $g = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Matches((Clean $o)) | ForEach-Object { $_.Value }
    if ($g) { Note ("unit gate: " + ($g -join ' ; ')) }
  } else { Note "reusing $testTag (LAB_REUSE_IMAGE)" }

  $o = Dk run -d --name $dbA --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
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
  $wbRole = Use-ObWorkbenchRole $appPw
  Check ($wbRole.role -eq 'ob_workbench') "the routes run as $($wbRole.role)"
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${dbA}:/tmp/fixtures.sql"
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $dbA psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"

  $reportsFile = 'src/contracts/library_reports_integration_test.ts'
  $libraryFile = 'src/contracts/library_integration_test.ts'
  $envWb = @('-e', "CONTRACT_TEST_DB_HOST=$dbA", '-e', "CONTRACT_TEST_DB_USER=$($wbRole.role)", '-e', "CONTRACT_TEST_DB_PASSWORD=$($wbRole.pw)",
    '-e', 'LRA_FIX_DB_USER=postgres', '-e', "LRA_FIX_DB_PASSWORD=$pw")
  $envApp = @('-e', "CONTRACT_TEST_DB_HOST=$dbA", '-e', 'CONTRACT_TEST_DB_USER=ob_app_memory', '-e', "CONTRACT_TEST_DB_PASSWORD=$appPw")
  function Run-Test([string]$mount, [string]$file, [string[]]$envs) {
    $a = @('run', '--rm', '--label', $label, '--network', $net) + $envs
    if ($mount) { $a += @('-v', "${mount}:/app/src:ro") }
    $a += @($testTag, 'deno', 'test') + $(if ($mount) { @('--no-check') } else { @() }) + @('--allow-net', '--allow-env', '--allow-read', $file)
    $o = Dk @a
    return @{ rc = $script:rc; out = (Clean $o) }
  }
  function Sum([string]$o) { return ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($o) }
  function Failed-Names([string]$o) { return @(($o -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -replace ' \.\.\. FAILED.*$', '').Trim() }) }
  function Why([string]$o, [int]$n) { $o -split "`n" | Where-Object { $_ -match 'AssertionError|Values are not equal|error: |library_reports_integration_test.ts:\d+' } | Select-Object -First $n | ForEach-Object { Note "    $_" } }

  $tree = Join-Path $env:TEMP "rwlr-tree-$rand"; $mdirs += $tree
  function Src-At([string]$ref, [string]$into, [string[]]$copyIn) {
    $tar = Join-Path $env:TEMP "rwlr-ref-$rand.tar"; $script:mdirs += $tar; $script:mdirs += $into
    New-Item -ItemType Directory -Force $into | Out-Null
    & git -C $ob1 archive --format=tar -o $tar $ref docker/workbench/src
    & tar -xf $tar -C $into
    $s = Join-Path $into 'docker\workbench\src'
    foreach ($f in $copyIn) { Copy-Item -Force (Join-Path $wb $f) (Join-Path $s (($f -replace '^src/', '') -replace '/', '\')) }
    return $s
  }
  function Show-Run([string]$out) {
    $out -split "`n" | Where-Object { $_ -match '^\[time\]|AssertionError|per-row sequential' } | ForEach-Object { Note "    $_" }
    $out -split "`n" | Where-Object { $_ -match 'Seq Scan|Index Scan|Index Only|Hash Join|Nested Loop|loops=|Execution Time|Planning Time|Buffers:|^\[plan\]|^\[/plan\]|CTE Scan|SubPlan|Function Scan' } | ForEach-Object { Note "    $_" }
  }
  if ($Volume) {
    $volFile = 'src/contracts/library_reports_volume_test.ts'
    $null = Dk cp (Join-Path $ct 'library-reports-seed.sql') "${dbA}:/tmp/seed.sql"
    $t0 = Get-Date
    $o = Dk exec $dbA psql -U postgres -d openbrain -X -A -v ON_ERROR_STOP=1 -v "src=$VolSources" -v "syn=$VolSyntheses" -v "jobs=$VolJobs" -v "events=$VolEvents" -v "claims=$VolClaims" -f /tmp/seed.sql
    Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) "volume seeded in $([int]((Get-Date) - $t0).TotalSeconds) s"
    Note ("seeded counts (sources|syntheses|jobs|events|claims|private_reports): " + ((Clean $o) -split "`n" | Where-Object { $_ -match '^\d+\|' } | Select-Object -Last 1))
    if ($script:rc -ne 0) { Note ((Clean $o) -split "`n" | Select-Object -Last 5 | Out-String); throw 'seed' }
    $envVol = $envWb + @('-e', 'LRV_SEEDED=1')
    if ($VolumeBaseRef) {
      $bt = Src-At $VolumeBaseRef (Join-Path $env:TEMP "rwlr-base-$rand") @($volFile)
      $b = Run-Test $bt $volFile $envVol
      Note ("VOLUME BASE ($VolumeBaseRef): " + (Sum $b.out).Value + " (exit $($b.rc))")
      Show-Run $b.out
      Check ($b.rc -ne 0) "RED at the base: the volume test fails before the fix (time and / or plan)"
    }
    Copy-Item -Recurse -Force (Join-Path $wb 'src') $tree
    $f = Run-Test $tree $volFile $envVol
    Note ("VOLUME FIX (this tree): " + (Sum $f.out).Value + " (exit $($f.rc))")
    Show-Run $f.out
    Check (($f.rc -eq 0) -and (Sum $f.out).Success -and (Sum $f.out).Groups[3].Value -eq '0') "volume test green on this tree: $((Sum $f.out).Value)"
  } elseif ($RedRef) {
    # the src of the red-tests commit (no routes yet), with this tree's reports test over it
    $tar = Join-Path $env:TEMP "rwlr-red-$rand.tar"; $mdirs += $tar
    New-Item -ItemType Directory -Force $tree | Out-Null
    & git -C $ob1 archive --format=tar -o $tar $RedRef docker/workbench/src
    & tar -xf $tar -C $tree
    $tree = Join-Path $tree 'docker\workbench\src'
    Copy-Item -Force (Join-Path $wb $reportsFile) (Join-Path $tree 'contracts\library_reports_integration_test.ts')
    if ($RedMin -ge 8) { Check (-not (Test-Path (Join-Path $tree 'contracts\routes\library_reports.ts'))) "red tree at $RedRef has no routes/library_reports.ts" }
    $r = Run-Test $tree $reportsFile $envWb
    $s = Sum $r.out; $fn = Failed-Names $r.out
    Note ("RED reports cases at ${RedRef}: " + $s.Value + " (exit $($r.rc))")
    Note ("  FAILED cases: " + ($fn -join ' | '))
    Why $r.out 20
    Check (($r.rc -ne 0) -and $fn.Count -ge $RedMin) "RED first: at least $RedMin reports case(s) fail on the tree at $RedRef ($($fn.Count) red)"
  } else {
    Copy-Item -Recurse -Force (Join-Path $wb 'src') $tree
    $r = Run-Test $tree $reportsFile $envWb
    $s = Sum $r.out
    Note ("reports integration tests (routes as $($wbRole.role)): " + $s.Value + " (exit $($r.rc))")
    if ($r.rc -ne 0) { Note ("  FAILED cases: " + ((Failed-Names $r.out) -join ' | ')); Why $r.out 30 }
    Check (($r.rc -eq 0) -and $s.Success -and $s.Groups[3].Value -eq '0') "reports integration tests green on the tree: $($s.Value)"
    $l = Run-Test $tree $libraryFile $envApp
    $ls = Sum $l.out
    Note ("existing library integration tests (as ob_app_memory, unchanged): " + $ls.Value + " (exit $($l.rc))")
    if ($l.rc -ne 0) { Note ("  FAILED cases: " + ((Failed-Names $l.out) -join ' | ')) }
    Check (($l.rc -eq 0) -and $ls.Success -and $ls.Groups[3].Value -eq '0') "existing library integration tests green: $($ls.Value)"
    if ($Mutants) {
      if ($r.rc -ne 0) { Fail 'the tree is not green, so no mutant can be judged' } else {
        $muts = Get-Content -Raw (Join-Path $ct $MutantsFile) | ConvertFrom-Json
        foreach ($m in $muts) {
          $md = Join-Path $env:TEMP "rwlr-mut-$rand"; $mdirs += $md
          if (Test-Path $md) { Remove-Item -Recurse -Force $md }
          Copy-Item -Recurse -Force (Join-Path $wb 'src') $md
          $applied = $true
          foreach ($e in $m.edits) {
            $f = Join-Path $md ($e.file -replace '/', '\')
            $txt = ([System.IO.File]::ReadAllText($f)) -replace "`r`n", "`n"
            if (-not $txt.Contains($e.find)) { $applied = $false; break }
            [System.IO.File]::WriteAllText($f, $txt.Replace($e.find, $e.replace), (New-Object System.Text.UTF8Encoding $false))
          }
          if (-not $applied) { Fail "$($m.name): the mutation did not apply"; continue }
          $rm = Run-Test $md $reportsFile $envWb
          $fn = Failed-Names $rm.out
          Note "$($m.name) => exit $($rm.rc); killed by: $($fn -join ' | ')"
          if ($rm.rc -ne 0) { Why $rm.out 6 }
          Check (($rm.rc -ne 0) -and $fn.Count -gt 0) "mutant killed - $($m.name) ($($fn.Count) case(s) went red)"
          Remove-Item -Recurse -Force $md
        }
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

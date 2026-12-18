# run-library-topics-lab.ps1 - rwr-lib-discover fix round 2 (F2): the disposable DB lab for GET contract/library/topics only.
# Stages the real initdb chain, starts ONE postgres on ONE internal network, builds the workbench TEST stage as :wt-<id>-test, and runs
# src/contracts/library_integration_test.ts as ob_app_memory (the role that runs it in run-contract-tests.ps1 step 4). With -Mutants it then applies
# each mutant of library-topics-mutants.json to a COPY of src, mounts the copy over the image's, and the same file must go red.
#
#   powershell -NoProfile -File run-library-topics-lab.ps1 -Subnet <x.y.z.0/24> [-Id wt-rwr-lib-discover] [-Evidence <dir>] [-Mutants] [-Base]
#
# -Base [-BaseRef <ref>] mounts library.ts as it is at <ref> (default HEAD; pass the commit before the fix), i.e. WITHOUT this round's fix, to show the new case red.
# Same lab rules as run-contract-tests.ps1: one --internal labelled network (-Subnet, /24, harness-subnet.ps1), :wt tags only, nothing
# of ai-stack_* / open-brain_*, no published ports, no :local image. Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rwr-lib-discover',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [switch]$Mutants,
  [switch]$Base,
  [string]$MutantsFile = 'library-topics-mutants.json', # rwr-lib-discover-fid: -MutantsFile library-joined-mutants.json runs the joined-days / joined mutants over the same integration file
  [string]$BaseRef = 'HEAD'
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
$net = "rwlt-net-$rand"; $dbA = "rwlt-db-$rand"
$short = ($Id -replace '^wt-', '')
$testTag = "openbrain-workbench:wt-$short-test"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$stage = Join-Path $env:TEMP "rwlt-initdb-$rand"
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
    Write-Host "build the test stage $testTag at OB1 $($sha.Substring(0, 7))"
    $o = Dk build --build-arg "OB1_SHA=$sha" --label $label --target test -t $testTag $wb
    Check ($script:rc -eq 0) "test stage $testTag built"
    if ($script:rc -ne 0) { Write-Host (Clean $o | Select-Object -Last 1); throw 'build test stage' }
  }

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
  $null = Use-ObWorkbenchRole $appPw
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${dbA}:/tmp/fixtures.sql"
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $dbA psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"

  # rw-discover-follow-r2: the structural writers test (no DB) runs beside the integration file
  $testFiles = @('src/contracts/library_integration_test.ts', 'src/contracts/topics_writers_test.ts')
  $envA = @('-e', "CONTRACT_TEST_DB_HOST=$dbA", '-e', 'CONTRACT_TEST_DB_USER=ob_app_memory', '-e', "CONTRACT_TEST_DB_PASSWORD=$appPw")
  function Run-Test([string]$mount) {
    $a = @('run', '--rm', '--label', $label, '--network', $net) + $envA
    if ($mount) { $a += @('-v', "${mount}:/app/src:ro") }
    $a += @($testTag, 'deno', 'test') + $(if ($mount) { @('--no-check') } else { @() }) + @('--allow-net', '--allow-env', '--allow-read') + $testFiles
    $o = Dk @a
    return @{ rc = $script:rc; out = (Clean $o) }
  }
  function Sum([string]$o) { return ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($o) }
  function Failed-Names([string]$o) { return @(($o -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -replace ' \.\.\. FAILED.*$', '').Trim() }) }

  # the tree under test: the working tree's src (or, with -Base, the src with library.ts as at HEAD, the pre-fix text)
  $tree = Join-Path $env:TEMP "rwlt-tree-$rand"; $mdirs += $tree
  Copy-Item -Recurse -Force (Join-Path $wb 'src') $tree
  if ($Base) {
    $old = (& git -C $ob1 show "${BaseRef}:docker/workbench/src/contracts/repo/library.ts") -join "`n"
    [System.IO.File]::WriteAllText((Join-Path $tree 'contracts\repo\library.ts'), $old + "`n", (New-Object System.Text.UTF8Encoding $false))
    Note "-Base: library.ts is the text at $BaseRef (no F2 fix)"
  }
  $r = Run-Test $tree
  $s = Sum $r.out
  Note ("library integration tests as ob_app_memory: " + $s.Value + " (exit $($r.rc))")
  Note ("  FAILED cases: " + ((Failed-Names $r.out) -join ' | '))
  if ($r.rc -ne 0) { $r.out -split "`n" | Where-Object { $_ -match 'AssertionError|Values are not equal|\[Diff\]|^\s+[-+] |onlyhidden|onlycut|onlyerased|library_integration_test.ts:\d+|^error: |Download ' } | Select-Object -First 20 | ForEach-Object { Note "    $_" } }
  if ($Base) {
    Check (($r.rc -ne 0) -and (Failed-Names $r.out).Count -gt 0) 'RED on the pre-fix library.ts: the new case fails'
  } else {
    Check (($r.rc -eq 0) -and $s.Success -and $s.Groups[3].Value -eq '0') "library integration tests green on the tree: $($s.Value)"
    if ($Mutants) {
      if ($r.rc -ne 0) { Fail 'the tree is not green, so no mutant can be judged' } else {
        $muts = Get-Content -Raw (Join-Path $ct $MutantsFile) | ConvertFrom-Json
        foreach ($m in $muts) {
          $md = Join-Path $env:TEMP "rwlt-mut-$rand"; $mdirs += $md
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
          $rm = Run-Test $md
          $fn = Failed-Names $rm.out
          Note "$($m.name) => exit $($rm.rc); killed by: $($fn -join ' | ')"
          if ($rm.rc -ne 0) { $rm.out -split "`n" | Where-Object { $_ -match 'AssertionError|Values are not equal|took \d+|error: |library_integration_test.ts:\d+' } | Select-Object -First 8 | ForEach-Object { Note "    $_" } } # fix round 1: say WHY a case went red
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

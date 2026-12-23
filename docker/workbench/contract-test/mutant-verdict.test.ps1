# mutant-verdict.test.ps1 - hermetic check of mutant-verdict.ps1 (rw-ref-title-private, landing fix round 1). No docker, no database.
#   powershell -NoProfile -File mutant-verdict.test.ps1 [-Impl <path to a mutant-verdict.ps1 to judge instead>]
# A mutant run is KILLED only when it exited non-zero AND at least one named test reported FAILED. An exit with no failing test is a
# MUTANT ERROR (the container died, an import failed): it must never read as a kill. Exit 0 with no failure = SURVIVED.
param([string]$Impl = (Join-Path $PSScriptRoot 'mutant-verdict.ps1'))
$ErrorActionPreference = 'Continue'
$bad = 0
function Expect([bool]$ok, [string]$m) { if ($ok) { Write-Host "  PASS  $m" } else { Write-Host "  FAIL  $m"; $script:bad++ } }
if (-not (Test-Path $Impl)) { Write-Host "  FAIL  $Impl does not exist"; exit 1 }
. $Impl
if (-not (Get-Command Get-MutantVerdict -ErrorAction SilentlyContinue)) { Write-Host '  FAIL  Get-MutantVerdict is not defined'; exit 1 }
$esc = [char]27
$red = "RT2 after the move ... ${esc}[0;31mFAILED${esc}[0m (33ms)`nsome other test ... ok (1ms)`nFAILED | 66 passed | 2 failed"
$v = Get-MutantVerdict 1 $red
Expect ($v.Kind -eq 'killed' -and $v.Failed.Count -eq 1 -and $v.Failed[0] -eq 'RT2 after the move') 'exit 1 with a named FAILED test (colour codes in the output) is KILLED, naming the test'
$v = Get-MutantVerdict 1 "error: Failed to pull image`nerror: container exited"
Expect ($v.Kind -eq 'error' -and $v.Failed.Count -eq 0) 'exit 1 with NO failing test is a MUTANT ERROR, not a kill'
$v = Get-MutantVerdict 125 ''
Expect ($v.Kind -eq 'error') 'a docker error exit (125) with no output is a MUTANT ERROR'
$v = Get-MutantVerdict 0 "all ... ok (1ms)`nok | 68 passed | 0 failed"
Expect ($v.Kind -eq 'survived') 'exit 0 and no failing test: the mutant SURVIVED'
$v = Get-MutantVerdict 0 'x ... FAILED (1ms)'
Expect ($v.Kind -ne 'killed') 'a FAILED line with exit 0 is not a kill (the exit code and the report must agree)'
# the runner uses it, and says so
$runner = Get-Content -Raw (Join-Path $PSScriptRoot 'run-contract-tests.ps1')
Expect ($runner.Contains('Get-MutantVerdict') -and $runner.Contains('MUTANT ERROR')) 'run-contract-tests.ps1 judges the [4a3] mutants with Get-MutantVerdict and reports MUTANT ERROR'
# rw-mutant-runner-align N4: a -MutantFilter that matches no mutant must fail loudly, before any docker work
if (-not (Get-Command Get-MutantFilterProblem -ErrorAction SilentlyContinue)) { Expect $false 'Get-MutantFilterProblem is not defined' } else {
  $mj = Join-Path $PSScriptRoot 'hidden-source-mutants.json'
  Expect ($null -eq (Get-MutantFilterProblem '*' $mj)) "the default filter '*' matches the [4a3] mutants (no problem)"
  Expect ($null -eq (Get-MutantFilterProblem 'RT-*' $mj)) "'RT-*' matches the RT mutants (no problem)"
  $p = Get-MutantFilterProblem 'RT-TYPO*' $mj
  Expect (($null -ne $p) -and $p.Contains('RT-TYPO*') -and $p.Contains('matches no')) "a filter that matches nothing is a problem and the message names the filter: $p"
  $p = Get-MutantFilterProblem '*' (Join-Path $PSScriptRoot 'no-such-file.json')
  Expect ($null -ne $p) 'an unreadable mutants file is a problem, not a silent empty run'
}
Expect ($runner.Contains('Get-MutantFilterProblem $MutantFilter') -and $runner.Contains("REFUSED: `$mfp")) 'run-contract-tests.ps1 refuses (exit 2) before any docker call when the filter matches no mutant'
# rw-mutant-runner-align N5: the workbench image test gate runs the ref-title unit test
$df = Get-Content -Raw (Join-Path $PSScriptRoot '..\Dockerfile')
$gateLine = ($df -split "`r?`n" | Where-Object { $_ -match '^\s+full\) deno test ' } | Select-Object -First 1)
Expect (($null -ne $gateLine) -and $gateLine.Contains('src/routes/documents_ref_title_private_test.ts')) 'the Dockerfile test gate (WORKBENCH_TEST_GATE=full) names src/routes/documents_ref_title_private_test.ts'
# rw-mutant-runner-align round 2: the lab-runner helpers (Get-LabKillVerdict, Get-InitRefusalVerdict) and the runners that use them
if (-not (Get-Command Get-LabKillVerdict -ErrorAction SilentlyContinue)) { Expect $false 'Get-LabKillVerdict is not defined' } else {
  $sqlFail = 'jobs owner scope check: FAIL'
  Expect ((Get-LabKillVerdict $true 2 '' $sqlFail) -eq 'killed') 'lab: a read summary with >= 1 failed case is killed'
  Expect ((Get-LabKillVerdict $false 0 '' $sqlFail) -eq 'error') 'lab: NO summary (a crash) is an error, not a kill'
  Expect ((Get-LabKillVerdict $true 0 '' $sqlFail) -eq 'error') 'lab: a summary with 0 failed (the mutant is green) is not a kill'
  Expect ((Get-LabKillVerdict $false 0 "x`n$sqlFail`ny" $sqlFail) -eq 'killed') 'lab: the SQL check printing its own FAIL line is a kill even with no summary'
  Expect ((Get-LabKillVerdict $false 0 'jobs owner scope check: PASS' $sqlFail) -eq 'error') 'lab: the SQL check saying PASS is not a kill'
}
if (-not (Get-Command Get-InitRefusalVerdict -ErrorAction SilentlyContinue)) { Expect $false 'Get-InitRefusalVerdict is not defined' } else {
  Expect ((Get-InitRefusalVerdict 0 '' 'refused, nothing changed') -eq 'applied') 'init: exit 0 means the mutant applied (judge it by the tests)'
  Expect ((Get-InitRefusalVerdict 3 'ERROR refused, nothing changed: drift' 'refused, nothing changed') -eq 'killed') "init: non-zero WITH the migration's own refusal message is a kill"
  Expect ((Get-InitRefusalVerdict 3 'ERROR syntax error at or near "ELSE"' 'refused, nothing changed') -eq 'error') 'init: non-zero from a SQL syntax error is an error, not a kill'
  Expect ((Get-InitRefusalVerdict 125 '' 'refused, nothing changed') -eq 'error') 'init: a docker failure (125, no message) is an error'
}
$jobsR = Get-Content -Raw (Join-Path $PSScriptRoot 'run-jobs-owner-scope-tests.ps1')
Expect ($jobsR.Contains('Get-LabKillVerdict $sum.Success') -and -not $jobsR.Contains('-or ($script:fail -gt 0) -or (-not $sum.Success)')) 'run-jobs-owner-scope-tests.ps1 judges a mutant with Get-LabKillVerdict (no longer killed by any failed check or a missing summary)'
$prR = Get-Content -Raw (Join-Path $PSScriptRoot 'run-personal-reports-lab.ps1')
Expect ($prR.Contains('Get-InitRefusalVerdict $mi.rc $mi.msg') -and -not $prR.Contains('if ($mi.rc -ne 0) {')) 'run-personal-reports-lab.ps1: an init exit is a kill only with the migration''s own refusal message'
$upR = Get-Content -Raw (Join-Path $PSScriptRoot 'run-uploads-db-unit.ps1')
Expect ($upR.Contains('Get-MutantJudgement $m.rc') -and $upR.Contains('Get-BaselineProblem') -and $upR.Contains('--junit-path=/out/junit.xml') -and -not $upR.Contains('tail -40') -and $upR.Contains('MUTANT ERROR')) 'run-uploads-db-unit.ps1 -Mutant runs the unmutated tree first, judges from deno''s junit report and no longer cuts the output to 40 lines (a real kill with several failures was read as an error)'
$hbR = Get-Content -Raw (Join-Path $PSScriptRoot '..\..\handback-caller-lab\run-handback-caller-lab.ps1')
Expect ($hbR.Contains('$ml.Count -gt 0 -and -not $same')) 'run-handback-caller-lab.ps1: a lab that printed nothing does not count as differing from green'
$dxR = Get-Content -Raw (Join-Path $PSScriptRoot 'data-export-mutants.ps1')
Expect ($dxR.Contains('STALE MUTANT: the text to replace was NOT FOUND')) 'data-export-mutants.ps1 says plainly that a stale mutant''s text was not found'
# rw-mutant-runner-align round 4: the structured judge, against the SHARED table of cases (mutant-judge-cases.json, also run by test_mutant_verdict.py and
# mutant-verdict.test.mjs), the junit parser, and a real deno run through Invoke-DenoJunit
$tbl = Get-Content -Raw (Join-Path $PSScriptRoot 'mutant-judge-cases.json') | ConvertFrom-Json
foreach ($c in $tbl.judge) {
  $rep = if ($null -eq $c.report) { $null } else { [pscustomobject]@{ ran = [int]$c.report.ran; failed = @($c.report.failed); incomplete = [int]$c.report.incomplete } }
  $got = Get-MutantJudgement ([int]$c.exit) ([bool]$c.timed_out) $rep $c.baseline_ran ([string]$c.allow) ([int]$c.baseline_incomplete)
  Expect ($got -eq $c.expect) "judge: $($c.name) -> $($c.expect)$(if ($got -ne $c.expect) { " (got $got)" })"
}
foreach ($c in $tbl.baseline) {
  $rep = if ($null -eq $c.report) { $null } else { [pscustomobject]@{ ran = [int]$c.report.ran; failed = @($c.report.failed); incomplete = [int]$c.report.incomplete } }
  $got = if ($null -eq (Get-BaselineProblem ([int]$c.exit) ([bool]$c.timed_out) $rep)) { 'ok' } else { 'refuse' }
  Expect ($got -eq $c.expect) "baseline: $($c.name) -> $($c.expect)$(if ($got -ne $c.expect) { " (got $got)" })"
}
$jt = Join-Path ([System.IO.Path]::GetTempPath()) ("mvt-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $jt | Out-Null
try {
  $xml = '<?xml version="1.0"?><testsuites name="deno test" tests="4"><testsuite name="./a_test.ts"><testcase name="good one" classname="./a_test.ts"></testcase><testcase name="bad one" classname="./a_test.ts"><failure message="x">Error: assert</failure></testcase><testcase name="passes but says ... FAILED" classname="./a_test.ts"></testcase><testcase name="hang" classname="./a_test.ts"><skipped/></testcase></testsuite></testsuites>'
  [System.IO.File]::WriteAllText((Join-Path $jt 'j.xml'), $xml)
  $pr = ConvertFrom-JunitReport (Join-Path $jt 'j.xml')
  Expect ($pr.ran -eq 3 -and @($pr.failed).Count -eq 1 -and $pr.failed[0] -eq 'bad one' -and $pr.incomplete -eq 1) 'junit: a failure is named, a passing test whose NAME says FAILED is not one, a skipped (never finished) test is incomplete'
  [System.IO.File]::WriteAllText((Join-Path $jt 'esc.xml'), ('<?xml version="1.0"?><testsuites><testsuite name="a"><testcase name="ok"></testcase><testcase name="M16"><failure message="x">' + [char]27 + '[31mAssertionError' + [char]27 + '[0m</failure></testcase></testsuite></testsuites>'))
  $er = ConvertFrom-JunitReport (Join-Path $jt 'esc.xml')
  Expect ($er.ran -eq 2 -and @($er.failed).Count -eq 1 -and $er.failed[0] -eq 'M16') "junit: a failure message with deno's colour codes (a real ESC character) still parses (it did not: the uploads kill read as an error)"
  [System.IO.File]::WriteAllText((Join-Path $jt 'e.xml'), '')
  Expect (($null -eq (ConvertFrom-JunitReport (Join-Path $jt 'e.xml'))) -and ($null -eq (ConvertFrom-JunitReport (Join-Path $jt 'none.xml')))) 'junit: an empty or missing report is $null, not an empty run'
  if (Get-Command deno -ErrorAction SilentlyContinue) {
    $deno = (Get-Command deno).Source
    $okd = Join-Path $jt 'ok'; $faild = Join-Path $jt 'fail'; $sync = Join-Path $jt 'syn'
    foreach ($d in $okd, $faild, $sync) { New-Item -ItemType Directory -Force $d | Out-Null }
    [System.IO.File]::WriteAllText((Join-Path $okd 'a_test.ts'), "Deno.test('good', () => {}); Deno.test('says ... FAILED but passes', () => {});`n")
    [System.IO.File]::WriteAllText((Join-Path $faild 'a_test.ts'), "Deno.test('good', () => {}); Deno.test('bad', () => { throw new Error('assert'); });`n")
    [System.IO.File]::WriteAllText((Join-Path $sync 'a_test.ts'), "Deno.test('good', () => {}); const x = ;;; +*`n")
    $r1 = Invoke-DenoJunit $deno $okd @('--no-check', 'a_test.ts')
    Expect ((Get-BaselineProblem $r1.rc $r1.timedOut $r1.report) -eq $null -and $r1.report.ran -eq 2) 'real deno run: a green tree is a green baseline with 2 tests (the exit code is read, a name with FAILED is no failure)'
    $r2 = Invoke-DenoJunit $deno $faild @('--no-check', 'a_test.ts')
    Expect ((Get-MutantJudgement $r2.rc $r2.timedOut $r2.report 2) -eq 'killed' -and $r2.report.failed[0] -eq 'bad') 'real deno run: a test that ran and failed is KILLED, named'
    $r3 = Invoke-DenoJunit $deno $sync @('--no-check', 'a_test.ts')
    Expect ((Get-MutantJudgement $r3.rc $r3.timedOut $r3.report 2) -eq 'error') 'real deno run: a syntax error (no report at all) is an error, never a kill'
    $r4 = Invoke-DenoJunit $deno $okd @('--no-check', 'a_test.ts') 1
    Expect ($r4.rc -ne $null) 'real deno run: Invoke-DenoJunit hands back an exit code'
  }
} finally { Remove-Item -Recurse -Force $jt -ErrorAction SilentlyContinue }
foreach ($rn in 'run-topics-cache-unit-mutants.ps1', 'data-export-mutants.ps1', 'run-chat-subjects-mutants.ps1', 'run-pod-progress-mutants.ps1', 'run-cleanup-scan-mutants.ps1', 'run-import-batch-mutants.ps1', 'run-private-sources-list-mutants.ps1', 'run-personal-reports-mutants.ps1') {
  $rt = Get-Content -Raw (Join-Path $PSScriptRoot $rn)
  Expect ($rt.Contains('Get-BaselineProblem') -and $rt.Contains('Get-MutantJudgement') -and $rt.Contains('Invoke-DenoJunit') -and -not $rt.Contains('Get-MutantVerdict')) "$rn runs the unmutated tree first and judges from deno's junit report"
}
# round 6: Read-MutantList reads AND checks a list; a single entry stays an array of one (the caller wraps it in @())
$lt = Join-Path ([System.IO.Path]::GetTempPath()) ("mvl-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $lt | Out-Null
try {
  [System.IO.File]::WriteAllText((Join-Path $lt 'one.json'), '[{"name":"a","edits":[{"file":"x","find":"y","replace":"z"}]}]')
  [System.IO.File]::WriteAllText((Join-Path $lt 'two.json'), '[{"name":"a","edits":[1]},{"name":"b","edits":[2]}]')
  [System.IO.File]::WriteAllText((Join-Path $lt 'unit.json'), '{"unit":[{"id":"U1","find":"a"}]}')
  $one = @(Read-MutantList (Join-Path $lt 'one.json') 'test' -ChangeKeys @('edits'))
  $two = @(Read-MutantList (Join-Path $lt 'two.json') 'test' -ChangeKeys @('edits'))
  $un = @(Read-MutantList (Join-Path $lt 'unit.json') 'test' -Property 'unit' -NameKey 'id' -ChangeKeys @('find'))
  Expect ($one.Count -eq 1 -and $one[0].name -eq 'a' -and $two.Count -eq 2 -and $two[1].name -eq 'b' -and $un.Count -eq 1 -and $un[0].id -eq 'U1') 'Read-MutantList: one entry stays one, two stay two, a list under a property is read (the refusals are tested per runner in test_mutants_selected.py)'
} finally { Remove-Item -Recurse -Force $lt -ErrorAction SilentlyContinue }
# round 7: the uploads runner's stand-in public.import_jobs must carry EVERY column the code under test reads or writes (round 4 had dropped `status`, the
# baseline went red and the runner refused), and the ob_workbench grant
$standIn = [regex]::Match($upR, 'CREATE TABLE public\.import_jobs \((.*?)\);').Groups[1].Value
$sessSrc = Get-Content -Raw (Join-Path $PSScriptRoot '..\src\uploads\sessions.ts')
$sessTest = Get-Content -Raw (Join-Path $PSScriptRoot '..\src\uploads\sessions_db_test.ts')
$usedCols = @([regex]::Matches($sessSrc, '\bj\.(\w+)') | ForEach-Object { $_.Groups[1].Value }) + @([regex]::Matches($sessTest, 'import_jobs \((\w+)') | ForEach-Object { $_.Groups[1].Value }) + @([regex]::Matches($sessTest, 'import_jobs SET (\w+) =') | ForEach-Object { $_.Groups[1].Value }) | Sort-Object -Unique
$missingCols = @($usedCols | Where-Object { $standIn -notmatch "\b$_\b" })
Expect (($usedCols.Count -ge 2) -and ($missingCols.Count -eq 0) -and $upR.Contains('GRANT SELECT, INSERT, UPDATE ON public.import_jobs TO ob_workbench')) "run-uploads-db-unit.ps1: the stand-in import_jobs has every column sessions.ts and sessions_db_test.ts use ($($usedCols -join ', ')) and the ob_workbench grant$(if ($missingCols.Count) { ' - MISSING: ' + ($missingCols -join ', ') })"
if ($bad) { Write-Host "$bad check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'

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
Expect ($upR.Contains('Get-MutantVerdict $rc $unitText') -and $upR.Contains('MUTANT ERROR')) 'run-uploads-db-unit.ps1 -Mutant judges with Get-MutantVerdict (a crash is a MUTANT ERROR, exit 3)'
$hbR = Get-Content -Raw (Join-Path $PSScriptRoot '..\..\handback-caller-lab\run-handback-caller-lab.ps1')
Expect ($hbR.Contains('$ml.Count -gt 0 -and -not $same')) 'run-handback-caller-lab.ps1: a lab that printed nothing does not count as differing from green'
$dxR = Get-Content -Raw (Join-Path $PSScriptRoot 'data-export-mutants.ps1')
Expect ($dxR.Contains('STALE MUTANT: the text to replace was NOT FOUND')) 'data-export-mutants.ps1 says plainly that a stale mutant''s text was not found'
if ($bad) { Write-Host "$bad check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'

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
if ($bad) { Write-Host "$bad check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'

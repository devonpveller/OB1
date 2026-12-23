# judge-table-runner.ps1 -Impl <path to a mutant-verdict.ps1> - runs the shared table of cases against that judge and prints the number of rows it gets
# wrong (used by test_judge_mutants.py, which feeds it mechanically mutated copies of the judge).
param([Parameter(Mandatory = $true)][string]$Impl)
$ErrorActionPreference = 'Stop'
. $Impl
$tbl = Get-Content -Raw (Join-Path $PSScriptRoot 'mutant-judge-cases.json') | ConvertFrom-Json
$wrong = 0
foreach ($c in $tbl.judge) {
  $rep = if ($null -eq $c.report) { $null } else { [pscustomobject]@{ ran = [int]$c.report.ran; failed = @($c.report.failed); incomplete = [int]$c.report.incomplete } }
  if ((Get-MutantJudgement ([int]$c.exit) ([bool]$c.timed_out) $rep $c.baseline_ran ([string]$c.allow) ([int]$c.baseline_incomplete)) -ne $c.expect) { $wrong++ }
}
foreach ($c in $tbl.baseline) {
  $rep = if ($null -eq $c.report) { $null } else { [pscustomobject]@{ ran = [int]$c.report.ran; failed = @($c.report.failed); incomplete = [int]$c.report.incomplete } }
  $got = if ($null -eq (Get-BaselineProblem ([int]$c.exit) ([bool]$c.timed_out) $rep)) { 'ok' } else { 'refuse' }
  if ($got -ne $c.expect) { $wrong++ }
}
Write-Output $wrong

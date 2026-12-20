# mutant-verdict.ps1 - how run-contract-tests.ps1 [4a3] judges one mutant run (rw-ref-title-private, landing fix round 1). Dot-sourced; no side effects.
#   killed   exit non-zero AND at least one test reported "... FAILED" (the tests named are returned in .Failed)
#   survived exit 0 (nothing failed): the mutant is not caught
#   error    exit non-zero but NO test reported FAILED: the run itself broke (container, pull, import). It proves nothing about the mutant,
#            so it is never a kill: the runner prints "MUTANT ERROR: <name>", keeps the raw output and fails the run.
# An exit 0 that still printed a FAILED line is an inconsistent report and is called an error, not a kill.
function Get-MutantVerdict([int]$ExitCode, [string]$Output) {
  $clean = [regex]::Replace([string]$Output, "$([char]27)\[[0-9;]*m", '')
  $failed = @(($clean -split "`r?`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -replace ' \.\.\. FAILED.*$', '').Trim() })
  $kind = if ($ExitCode -ne 0 -and $failed.Count -gt 0) { 'killed' }
          elseif ($ExitCode -eq 0 -and $failed.Count -eq 0) { 'survived' }
          else { 'error' }
  [pscustomobject]@{ Kind = $kind; Failed = $failed; Clean = $clean }
}
# A -MutantFilter that matches no mutant judges zero mutants and the section passes silently (rw-mutant-runner-align, N4). Returns the
# message to refuse with, or $null when the filter keeps at least one mutant of the file.
# (The doubled parentheses below enumerate the array on PS 5.1.)
function Get-MutantFilterProblem([string]$Filter, [string]$JsonPath) {
  try { $all = @(((Get-Content -Raw -ErrorAction Stop $JsonPath) | ConvertFrom-Json)) } catch { return "the mutants file $JsonPath cannot be read: $($_.Exception.Message)" }
  $hit = @($all | Where-Object { $_.name -like $Filter })
  if ($hit.Count -eq 0) { return "-MutantFilter '$Filter' matches no mutant in $(Split-Path -Leaf $JsonPath) (of $($all.Count)); nothing would be judged" }
  return $null
}

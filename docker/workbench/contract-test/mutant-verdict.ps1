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
# A lab mutant that is killed by a test summary or by an SQL check (rw-mutant-runner-align round 2). Killed only when a NAMED failing case is
# counted (the deno summary was read AND says >= 1 failed) or the SQL check printed its own FAIL line. A missing summary, an earlier failed
# Check, a crash: never a kill. Returns 'killed' or 'error' (a lab runner that gets 'error' prints MUTANT ERROR and fails the run).
function Get-LabKillVerdict([bool]$SummaryRead, [int]$FailedCount, [string]$SqlCheck, [string]$SqlFailPattern) {
  if ($SummaryRead -and $FailedCount -ge 1) { return 'killed' }
  if ($SqlFailPattern -and $SqlCheck -and ($SqlCheck -match $SqlFailPattern)) { return 'killed' }
  return 'error'
}
# A mutated migration (init) that is killed by REFUSING: only the migration's own refusal message counts (e.g. 'refused, nothing changed'),
# never any non-zero exit (a syntax error in the mutated SQL, a psql or docker failure also exits non-zero and proves nothing).
# Returns 'applied' (exit 0: judge it by the tests), 'killed' (non-zero AND the message matches) or 'error'.
function Get-InitRefusalVerdict([int]$ExitCode, [string]$Message, [string]$RefusalPattern) {
  if ($ExitCode -eq 0) { return 'applied' }
  if ($RefusalPattern -and $Message -and ($Message -match $RefusalPattern)) { return 'killed' }
  return 'error'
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

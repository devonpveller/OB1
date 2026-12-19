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

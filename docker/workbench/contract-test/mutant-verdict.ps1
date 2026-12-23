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

# ---- rw-mutant-runner-align round 4: judge from the test tool's STRUCTURED report, not from printed text ------------------------------------
# Printed text can look like a failing test when no test ran, can be cut, and can carry 'FAILED' in a test's name. The runners that run deno on
# the host write deno's junit report to a FILE and judge it here; the same table of cases (mutant-judge-cases.json) is run against the python
# judge (mutant_verdict.py) and the node judge (workbench-app/scripts/mutant-verdict.mjs). Get-MutantVerdict above stays only for the runners
# whose deno runs inside a lab container (run-contract-tests.ps1 [4a3], the lab runners), where the report cannot be read without a lab.
#   killed   exit non-zero, >= 1 test RAN and failed (named), none missing or unfinished, as many tests ran as on the baseline
#   survived exit 0, every test ran and passed, as many as on the baseline
#   error    anything else: no readable report, a suite that did not load, a crash, a time-out, fewer / more tests than the baseline, an
#            uncaught module error, a test that never finished. -Allow 'hang' / 'uncaught' only for a mutant the RUNNER names.
function ConvertFrom-JunitReport([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  # deno puts the colour codes of a failure message into the report: ESC (0x1B) and the other control characters are not legal in XML
  try { [xml]$x = ((Get-Content -Raw -LiteralPath $Path -Encoding UTF8) -replace '[\x00-\x08\x0B\x0C\x0E-\x1F]', '') } catch { return $null }
  if ($null -eq $x -or $null -eq $x.testsuites) { return $null }
  $ran = 0; $inc = 0; $failed = @(); $incNames = @()
  foreach ($tc in @($x.SelectNodes('//testcase'))) {
    if ($tc.SelectSingleNode('failure') -or $tc.SelectSingleNode('error')) { $ran++; $failed += [string]$tc.GetAttribute('name') }
    elseif ($tc.SelectSingleNode('skipped')) { $inc++; $incNames += ([string]$tc.GetAttribute('classname') + ' :: ' + [string]$tc.GetAttribute('name')) }
    else { $ran++ }
  }
  [pscustomobject]@{ ran = $ran; failed = @($failed); incomplete = $inc; incompleteNames = @($incNames) }
}
function Get-MutantJudgement([int]$ExitCode, [bool]$TimedOut, $Report, $BaselineRan = $null, [string]$Allow = '', [int]$BaselineIncomplete = 0) {
  $hasBase = ($null -ne $BaselineRan)
  if ($hasBase -and [int]$BaselineRan -le 0) { return 'error' }
  if ($TimedOut) { if ($Allow -eq 'hang') { return 'killed' } else { return 'error' } }
  if ($null -eq $Report) { return 'error' }
  $ran = [int]$Report.ran; $nf = @($Report.failed).Count; $inc = [int]$Report.incomplete - $BaselineIncomplete  # tests the unmutated tree already skipped are not unfinished
  if ($inc -lt 0) { return 'error' }
  if ($ExitCode -eq 0) {
    if ($nf -gt 0 -or $inc -gt 0 -or $ran -eq 0) { return 'error' }
    if ($hasBase -and $ran -ne [int]$BaselineRan) { return 'error' }
    return 'survived'
  }
  if ($Allow -eq 'hang' -and $inc -gt 0) { return 'killed' }
  if ($inc -gt 0) { return 'error' }
  if ($hasBase -and $ran -ne [int]$BaselineRan) { if ($Allow -eq 'uncaught' -and $ran -lt [int]$BaselineRan) { return 'killed' } else { return 'error' } }
  if ($Allow -eq 'uncaught') { return 'killed' }  # exit non-zero, nothing unfinished, as many tests ran as on the baseline: the run itself died of an uncaught error
  if ($nf -gt 0) { return 'killed' }
  return 'error'
}
# $null when the unmutated tree is green (exit 0, tests ran, none failed or unfinished); else the reason to refuse to go on
function Get-BaselineProblem([int]$ExitCode, [bool]$TimedOut, $Report) {
  if ($TimedOut) { return 'the unmutated tree timed out' }
  if ($null -eq $Report) { return 'the unmutated tree produced no readable test report' }
  if ($ExitCode -ne 0) { return "the unmutated tree is not green (exit $ExitCode, $(@($Report.failed).Count) failed, $($Report.incomplete) skipped or unfinished)" }
  if (@($Report.failed).Count -gt 0) { return 'the unmutated tree reported failed tests' }
  if ([int]$Report.ran -eq 0) { return 'no test ran on the unmutated tree' }
  return $null
}
# deno test <DenoArgs> in $Dir with a junit report in a temp file; killed (by its recorded PID) after $TimeoutSec. -> @{ rc; timedOut; report; out }
function Invoke-DenoJunit([string]$DenoExe, [string]$Dir, [string[]]$DenoArgs, [int]$TimeoutSec = 600) {
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("mutant-junit-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Force $tmp | Out-Null
  $rep = Join-Path $tmp 'junit.xml'; $so = Join-Path $tmp 'out.txt'; $se = Join-Path $tmp 'err.txt'
  try {
    $all = @('test', '--reporter=junit', "--junit-path=$rep") + $DenoArgs
    $argLine = ($all | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $p = Start-Process -FilePath $DenoExe -ArgumentList $argLine -WorkingDirectory $Dir -NoNewWindow -PassThru -RedirectStandardOutput $so -RedirectStandardError $se
    $null = $p.Handle  # keeps the process handle, so ExitCode is readable after the exit (a Start-Process -PassThru quirk on 5.1)
    $timedOut = $false
    if (-not $p.WaitForExit($TimeoutSec * 1000)) { $timedOut = $true; try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { } }
    $p.WaitForExit()
    $rc = if ($timedOut) { 124 } else { $p.ExitCode }
    $text = ((Get-Content -Raw -ErrorAction SilentlyContinue $se) + (Get-Content -Raw -ErrorAction SilentlyContinue $so)) -replace "$([char]27)\[[0-9;]*m", ''
    return @{ rc = $rc; timedOut = $timedOut; report = (ConvertFrom-JunitReport $rep); out = [string]$text }
  } finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
}

# rw-mutant-runner-align round 5: an EMPTY mutant list, or a filter that keeps none, judges nothing and must never read as a pass (the same hole as the
# -MutantFilter that matched nothing, N4). Every converted runner calls this right after it has chosen its mutants and BEFORE it runs the baseline.
function Assert-MutantsSelected([int]$Count, [string]$Runner) {
  if ($Count -gt 0) { return }
  Write-Host "REFUSED: no mutant was selected in $Runner (an empty list, or a filter that keeps none): nothing would be judged, and that is not a pass"
  exit 2
}
# (the PowerShell runners mutate a COPY of the tree: a hard kill leaves nothing mutated in the source; the runners that mutate the real tree are the python and node ones, which keep a marker)

# round 6: read AND check a mutant list in ONE place (the same function exists in python: mutant_verdict.read_mutant_list). A missing file, unreadable
# JSON, `{}` (no list), an empty list, and an entry without a name or without a change are all REFUSED (exit 2): in Windows PowerShell 5.1 `@($null).Count`
# is 1, so a list that failed to parse used to count as one selected mutant and the run ended 'ALL KILLED' / exit 0 having judged nothing.
# -Property: the JSON object holds the list under this key (else the file is the list). -NameKey / -ChangeKeys: what an entry must carry.
function Read-MutantList([string]$Path, [string]$Runner, [string]$Property = '', [string]$NameKey = 'name', [string[]]$ChangeKeys = @('edits')) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Write-Host "REFUSED: $Runner - the mutant list $Path does not exist"; exit 2 }
  $data = $null
  try { $data = Get-Content -Raw -LiteralPath $Path -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop } catch { Write-Host "REFUSED: $Runner - the mutant list $Path cannot be read as JSON ($($_.Exception.Message))"; exit 2 }
  if ($null -eq $data) { Write-Host "REFUSED: $Runner - the mutant list $Path is empty"; exit 2 }
  $items = $data
  if ($Property) {
    if (-not ($data.PSObject.Properties.Name -contains $Property)) { Write-Host "REFUSED: $Runner - the mutant list $Path has no '$Property' list"; exit 2 }
    $items = $data.$Property
  }
  $list = New-Object System.Collections.ArrayList
  foreach ($i in $items) { if ($null -ne $i) { [void]$list.Add($i) } }
  if ($list.Count -eq 0) { Write-Host "REFUSED: $Runner - the mutant list $Path is empty"; exit 2 }
  $n = 0
  foreach ($m in $list) {
    $n++
    $nm = if ($m -is [string]) { '' } else { [string]$m.$NameKey }
    if ([string]::IsNullOrWhiteSpace($nm)) { Write-Host "REFUSED: $Runner - the mutant list ${Path}: entry $n has no '$NameKey'"; exit 2 }
    $hasChange = $false
    foreach ($k in $ChangeKeys) { $v = $m.$k; if ($null -ne $v -and -not ($v -is [string] -and $v -eq '') -and @($v).Count -gt 0) { $hasChange = $true } }
    if (-not $hasChange) { Write-Host "REFUSED: $Runner - the mutant list ${Path}: entry $n ($nm) has no change ($($ChangeKeys -join ' / '))"; exit 2 }
  }
  return $list.ToArray()  # (unrolled: the caller wraps it in @(), which keeps a single entry an array of one)
}
# the tab-separated lists (cleanup-scan-mutants.txt, import-batch-mutants.txt): a missing file is refused (exit 2); a file with no usable row is refused by
# Assert-MutantsSelected right after the rows are parsed
function Assert-MutantFile([string]$Path, [string]$Runner) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Write-Host "REFUSED: $Runner - the mutant list $Path does not exist"; exit 2 }
}

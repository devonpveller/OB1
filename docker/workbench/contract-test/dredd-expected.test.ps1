# dredd-expected.test.ps1 - rw-flag-once landing: the expected Dredd summary of a whole-document run (dredd-skip-ops.ps1: Get-DreddExpected, Test-DreddSummary)
# against the PRESENT contract, with no lab and no docker:  powershell -NoProfile -File dredd-expected.test.ps1
#   - the count leaves out the transactions the hooks skip on purpose (POST /flags 200); the old way (every 2xx/501 of the run operations) is one too many
#   - the skipped and total numbers are checked as well: a hook that skips one more transaction goes red
#   - both whole-document runners (run-contract-tests.ps1, run-references-tests.ps1) use the shared count, and every skipped transaction names its hook
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
. (Join-Path $here 'dredd-skip-ops.ps1')
$fail = 0
function Ok([bool]$c, [string]$m) { if ($c) { Write-Host "  PASS  $m" } else { Write-Host "  FAIL  $m"; $script:fail++ } }
$doc = Get-Content -Raw (Join-Path $here '..\src\contracts\generated\openapi.json') | ConvertFrom-Json
$exp = Get-DreddExpected $doc
Write-Host "  present contract: $($exp.Ops) operations ($($exp.OpsSkipped) skipped by the hooks), expected $($exp.Passing) passing, $($exp.Skipped) skipped, $($exp.Total) total"
Ok ($exp.Total -gt 0 -and $exp.Passing -gt 0 -and ($exp.Passing + $exp.Skipped) -eq $exp.Total) 'the expectation adds up: passing + skipped = total'

# the old way: every documented 2xx/501 answer of every operation the hooks run
$old = 0
foreach ($p in $doc.paths.PSObject.Properties) { foreach ($op in $p.Value.PSObject.Properties) {
  $s = $false; foreach ($e in $skipOps) { if ($p.Name -match $e.re -and (-not $e.methods -or $e.methods -contains $op.Name)) { $s = $true } }
  if (-not $s) { $old += @($op.Value.responses.PSObject.Properties | Where-Object { $_.Name -match '^2\d\d$' -or $_.Name -eq '501' }).Count }
} }
$hooked = 0
foreach ($t in $skipTransactions) { foreach ($p in $doc.paths.PSObject.Properties) { if ($p.Name -match $t.re -and $p.Value.PSObject.Properties.Name -contains $t.method -and $p.Value.($t.method).responses.PSObject.Properties.Name -contains $t.code) { $hooked++ } } }
Ok ($hooked -ge 1 -and $old -eq ($exp.Passing + $hooked)) "the old count ($old) is the new one ($($exp.Passing)) plus the $hooked transaction(s) the hooks skip on purpose"

# a run as Dredd reports it when the hooks skip exactly what is listed
function Summary([int]$pass, [int]$skip, [int]$total) { ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match("complete: $pass passing, 0 failing, 0 errors, $skip skipped, $total total") }
$real = Summary $exp.Passing $exp.Skipped $exp.Total
Ok (Test-DreddSummary $real $exp) 'the real run (as the hooks skip today) is accepted'
$oldExp = [pscustomobject]@{ Passing = $old; Skipped = $exp.Total - $old; Total = $exp.Total }
Ok (-not (Test-DreddSummary $real $oldExp)) 'the old way is RED against the same real run (expects one passing too many)'
Ok (-not (Test-DreddSummary (Summary ($exp.Passing - 1) ($exp.Skipped + 1) $exp.Total) $exp)) 'a hook that skips one more transaction is RED (one passing fewer, one skipped more)'
Ok (-not (Test-DreddSummary (Summary $exp.Passing ($exp.Skipped + 1) $exp.Total) $exp)) 'a skipped count that is off alone is RED'
Ok (-not (Test-DreddSummary (Summary $exp.Passing $exp.Skipped ($exp.Total + 1)) $exp)) 'a total that is off alone is RED'
$withFailure = [regex]::Match("complete: $($exp.Passing) passing, 1 failing, 0 errors, $($exp.Skipped) skipped, $($exp.Total) total", 'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total')
Ok (-not (Test-DreddSummary $withFailure $exp)) 'a failing transaction is RED'
Ok (-not (Test-DreddSummary ([regex]::Match('nothing', 'x(\d)')) $exp)) 'no summary line is RED'

# every transaction skipped on purpose names the hook that skips it, and that hook is in dredd-hooks.js; the runners use the shared count
$hooks = [System.IO.File]::ReadAllText((Join-Path $here 'dredd-hooks.js'))
foreach ($t in $skipTransactions) {
  $m = [regex]::Match($t.why, '(is[A-Z]\w+) in dredd-hooks\.js')
  Ok ($m.Success -and $hooks.Contains("const $($m.Groups[1].Value) =")) "the transaction skip '$($t.method) $($t.re) $($t.code)' names a hook that exists ($($m.Groups[1].Value))"
}
foreach ($r in @('run-contract-tests.ps1', 'run-references-tests.ps1')) {
  $src = [System.IO.File]::ReadAllText((Join-Path $here $r))
  Ok ($src.Contains('Get-DreddExpected $docJson') -and $src.Contains('Test-DreddSummary $dm $exp') -and -not $src.Contains('$expected +=')) "$r counts with the shared helper, not with a loop of its own"
}
if ($fail) { Write-Host "$fail check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'
exit 0

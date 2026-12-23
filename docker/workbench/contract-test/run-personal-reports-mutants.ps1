# run-personal-reports-mutants.ps1 - rw-personal-reports-private: the UNIT mutants of personal-reports-mutants.json.
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-personal-reports-mutants.ps1 [-Evidence <dir>]
# Each mutant copies its module directory to a temp dir, applies ONE edit (refused if the text is not found exactly once),
# runs the named deno test there and requires it to FAIL; the unmutated copy must PASS first. No docker, nothing shared.
# (The SQL mutants run inside the DB lab: run-personal-reports-lab.ps1 -Mutants.) Exit 0 = every mutant killed.
param([string]$Evidence = '')
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'mutant-verdict.ps1')  # rw-mutant-runner-align: judged from deno's junit report, after the unmutated copy ran green
$ob1 = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$unitList = @(Read-MutantList (Join-Path $PSScriptRoot 'personal-reports-mutants.json') 'run-personal-reports-mutants.ps1' -Property 'unit' -NameKey 'id' -ChangeKeys @('find'))  # read AND checked: missing / garbage / {} / an entry without an id or a change is refused (exit 2)
Assert-MutantsSelected $unitList.Count 'run-personal-reports-mutants.ps1'
$fail = 0; $lines = @()
function Run-Deno([string]$dir, [string]$test) {
  $d = Invoke-DenoJunit (Get-Command deno).Source $dir @('--allow-read', '--no-check', $test) 900
  return @{ rc = $d.rc; timedOut = $d.timedOut; report = $d.report; out = $d.out }
}
foreach ($m in $unitList) {
  $src = Join-Path $ob1 $m.dir
  $tmp = Join-Path $env:TEMP ("prp-mut-" + $m.id + "-" + [guid]::NewGuid().ToString('N').Substring(0, 6))
  New-Item -ItemType Directory -Force $tmp | Out-Null
  Copy-Item (Join-Path $src '*.ts') $tmp; Copy-Item (Join-Path $src 'deno.json') $tmp -ErrorAction SilentlyContinue
  $base = Run-Deno $tmp $m.test
  $f = Join-Path $tmp $m.file
  $text = ([System.IO.File]::ReadAllText($f)) -replace "`r`n", "`n"
  $n = ([regex]::Matches($text, [regex]::Escape($m.find))).Count
  if ($n -ne 1) { $lines += "$($m.id) NOT APPLIED (found $n times)"; $fail++; continue }
  [System.IO.File]::WriteAllText($f, $text.Replace($m.find, $m.replace))
  $mut = Run-Deno $tmp $m.test
  $bp = Get-BaselineProblem $base.rc $base.timedOut $base.report
  $kind = if ($bp) { 'error' } else { Get-MutantJudgement $mut.rc $mut.timedOut $mut.report $base.report.ran "" $base.report.incomplete }
  # killed = the judge says so AND the test the mutant names (kills) is among the tests that ran and failed
  $killed = ($kind -eq 'killed') -and (@($mut.report.failed | Where-Object { $_.Contains($m.kills) }).Count -ge 1)
  $lines += "$($m.id) $(if ($killed) { 'KILLED' } else { 'SURVIVED' }) (unmutated: $(if ($bp) { "NOT GREEN - $bp" } else { "green, $($base.report.ran) tests" }); mutant rc $($mut.rc), verdict $kind) by: $($m.kills)"
  if (-not $killed) { $fail++ }
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
$lines | ForEach-Object { Write-Host $_ }
if ($Evidence) { New-Item -ItemType Directory -Force $Evidence | Out-Null; [System.IO.File]::WriteAllText((Join-Path $Evidence 'unit-mutants.txt'), ($lines -join "`n")) }
exit $fail

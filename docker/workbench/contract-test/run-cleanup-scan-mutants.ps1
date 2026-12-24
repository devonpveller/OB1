# run-cleanup-scan-mutants.ps1 - rwr-cleanup-scan: the UNIT mutants of contract-test/cleanup-scan-mutants.txt (every row not named lab-*).
# Each mutant is one text replacement in a COPY of the workbench tree (an init-*.sql row: of the docker directory beside it); the unit tests
# (src/contracts/suggestions_test.ts and suggestions_logic_test.ts, which hold the contract document, user-only and migration cases) are run on the copy and
# every mutant must make at least one of them FAIL (killed). Nothing in the real tree changes.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-cleanup-scan-mutants.ps1 [-Only <name>] [-Evidence <file>]
#
# Needs deno on the PATH (the tests run with --no-check: the type check is the image build's). No docker, no network beyond deno's own cache.
# Exit 0 = every mutant was killed (and the unmutated copy passes).
param([string]$Only = '', [string]$Evidence = '')
$ErrorActionPreference = 'Continue'
$wb = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'mutant-verdict.ps1')  # rw-mutant-runner-align: killed = non-zero AND a named failing test; a crash is a MUTANT ERROR
Assert-MutantFile (Join-Path $PSScriptRoot 'cleanup-scan-mutants.txt') 'run-cleanup-scan-mutants.ps1'
$rows = @()
foreach ($ln in (Get-Content (Join-Path $PSScriptRoot 'cleanup-scan-mutants.txt'))) {
  if ($ln -match '^#' -or -not $ln.Trim() -or $ln -match '^lab-') { continue }
  $c = $ln -split "`t"
  $rows += , @{ name = $c[0]; file = $c[1]; from = $c[2].Replace('\n', "`n"); to = $c[3].Replace('\n', "`n"); by = $c[4] }
}
if ($Only) { $rows = @($rows | Where-Object { $_.name -eq $Only }) }
Assert-MutantsSelected @($rows).Count 'run-cleanup-scan-mutants.ps1'  # an empty list or a filter that keeps none judges nothing: refused before the baseline
$tests = @('src/contracts/suggestions_logic_test.ts', 'src/contracts/suggestions_test.ts')
$work = Join-Path $env:TEMP "rwscn-mut-$(Get-Random)"
$out = @()
$bad = 0
function Run-Tests($dir) {
  $denoArgs = @('--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write') + $tests
  $d = Invoke-DenoJunit (Get-Command deno).Source $dir $denoArgs
  $bp = Get-BaselineProblem $d.rc $d.timedOut $d.report
  return @{ rc = $d.rc; out = $d.out; timedOut = $d.timedOut; report = $d.report; ok = ($null -eq $bp); problem = $bp; line = $(if ($d.report) { "ran $($d.report.ran), failed $(@($d.report.failed).Count), unfinished $($d.report.incomplete)" } else { 'no report' }); failed = @($(if ($d.report) { $d.report.failed })) }
}
try {
  New-Item -ItemType Directory -Force $work | Out-Null
  # a copy of what the tests need, laid out as in the repo (the static tests read ../../../ from src/contracts: the docker directory)
  $docker = Split-Path -Parent $wb
  $tree = Join-Path $work 'docker/workbench'
  New-Item -ItemType Directory -Force $tree | Out-Null
  Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $tree 'src')
  Copy-Item -Force (Join-Path $wb 'deno.json'), (Join-Path $wb 'deno.lock') $tree
  foreach ($f in @('docker-compose.yml', 'init-cleanup-suggestions.sql', 'revert-cleanup-suggestions.sql', 'check-cleanup-suggestions.sql')) {
    $p = Join-Path $docker $f
    if (Test-Path $p) { Copy-Item -Force $p (Join-Path $work "docker/$f") }
  }
  $base = Run-Tests $tree
  Write-Host "unmutated copy: $($base.line)"
  if (-not $base.ok) { Write-Host "REFUSED: $($base.problem); no mutant can be judged: $($base.failed -join '; ')"; $out += "unmutated copy FAILED: $($base.failed -join '; ')"; $bad++ }
  elseif ($rows.Count) {
    foreach ($m in $rows) {
      $path = if ($m.file -like 'src/*') { Join-Path $tree $m.file } else { Join-Path (Join-Path $work 'docker') $m.file }
      $orig = [System.IO.File]::ReadAllText($path)
      $n = $orig -replace "`r`n", "`n"
      if (-not $n.Contains($m.from)) { Write-Host "NOT APPLIED  $($m.name): the text is not in $($m.file)"; $out += "NOT APPLIED $($m.name)"; $bad++; continue }
      [System.IO.File]::WriteAllText($path, $n.Replace($m.from, $m.to), (New-Object System.Text.UTF8Encoding $false))
      $r = Run-Tests $tree
      [System.IO.File]::WriteAllText($path, $orig, (New-Object System.Text.UTF8Encoding $false))
      $vd = [pscustomobject]@{ Kind = (Get-MutantJudgement $r.rc $r.timedOut $r.report $base.report.ran "" $base.report.incomplete); Clean = $r.out }
      if ($vd.Kind -eq 'survived') { Write-Host "SURVIVED     $($m.name)  ($($m.file))"; $out += "SURVIVED $($m.name)"; $bad++ }
      elseif ($vd.Kind -eq 'error') { Write-Host "MUTANT ERROR $($m.name)  ($($m.file)): the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline (exit $($r.rc)); not a kill: $(($vd.Clean -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 3) -join ' || ')"; $out += "MUTANT ERROR $($m.name)"; $bad++ }
      else { Write-Host "killed       $($m.name)  by: $(($r.failed | Select-Object -First 2) -join ' | ')"; $out += "killed $($m.name) by $(($r.failed | Select-Object -First 3) -join ' | ')" }
    }
  }
} finally {
  if (Test-Path $work) { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue }
}
if ($Evidence) { [System.IO.File]::WriteAllText($Evidence, ($out -join "`n") + "`n", (New-Object System.Text.UTF8Encoding $false)) }
Write-Host "== $(if ($bad) { "$bad mutant(s) not killed" } else { "all $($rows.Count) unit mutants killed" })"
exit $(if ($bad) { 1 } else { 0 })

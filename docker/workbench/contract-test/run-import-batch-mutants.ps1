# run-import-batch-mutants.ps1 - rwr-import-batch-api: the UNIT mutants of contract-test/import-batch-mutants.txt (every row not named lab-*).
# Each mutant is one text replacement in a COPY of the workbench tree; the unit tests (src/batch/batch_test.ts, which holds the contract document and user-only cases, and the
# body-limit tests) are run on the copy and every mutant must make at least one of them FAIL (killed). Nothing in the real tree changes.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-import-batch-mutants.ps1 [-Only <name>] [-Evidence <file>]
#
# Needs deno on the PATH (the tests run with --no-check: the type check is the image build's). No docker, no network beyond deno's own cache.
# Exit 0 = every mutant was killed (and the unmutated copy passes).
param([string]$Only = '', [string]$Evidence = '')
$ErrorActionPreference = 'Continue'
$wb = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'mutant-verdict.ps1')  # rw-mutant-runner-align: killed = non-zero AND a named failing test; a crash is a MUTANT ERROR
Assert-MutantFile (Join-Path $PSScriptRoot 'import-batch-mutants.txt') 'run-import-batch-mutants.ps1'
$rows = @()
foreach ($ln in (Get-Content (Join-Path $PSScriptRoot 'import-batch-mutants.txt'))) {
  if ($ln -match '^#' -or -not $ln.Trim() -or $ln -match '^lab-') { continue }
  $c = $ln -split "`t"
  $rows += , @{ name = $c[0]; file = $c[1]; from = $c[2].Replace('\n', "`n"); to = $c[3].Replace('\n', "`n"); by = $c[4] }
}
if ($Only) { $rows = @($rows | Where-Object { $_.name -eq $Only }) }
Assert-MutantsSelected @($rows).Count 'run-import-batch-mutants.ps1'  # an empty list or a filter that keeps none judges nothing: refused before the baseline
$tests = @('src/batch/batch_test.ts', 'src/batch/file_score_test.ts', 'src/batch/override_test.ts', 'src/middleware/body_limit_test.ts')
# rw-import-file-score: rows whose file starts with rs/ mutate the research service's copy and run its file-score.test.ts
$rsTests = @('file-score.test.ts')
$work = Join-Path $env:TEMP "rwibx-mut-$(Get-Random)"
$out = @()
$bad = 0
function Run-Tests($dir, [switch]$Rs) {
  if ($Rs) { $denoArgs = @('--no-check', '--config', 'deno.json', '--allow-net', '--allow-env', '--allow-read', '--allow-write') + $rsTests }
  else { $denoArgs = @('--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write') + $tests }
  $d = Invoke-DenoJunit (Get-Command deno).Source $dir $denoArgs
  $bp = Get-BaselineProblem $d.rc $d.timedOut $d.report
  return @{ rc = $d.rc; out = $d.out; timedOut = $d.timedOut; report = $d.report; ok = ($null -eq $bp); problem = $bp; line = $(if ($d.report) { "ran $($d.report.ran), failed $(@($d.report.failed).Count), unfinished $($d.report.incomplete)" } else { 'no report' }); failed = @($(if ($d.report) { $d.report.failed })) }
}
try {
  New-Item -ItemType Directory -Force $work | Out-Null
  # a copy of what the tests need, laid out as in the repo (the static tests read ../../../ from src/batch: the docker directory)
  $docker = Split-Path -Parent $wb
  $tree = Join-Path $work 'docker/workbench'
  New-Item -ItemType Directory -Force $tree | Out-Null
  Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $tree 'src')
  Copy-Item -Force (Join-Path $wb 'deno.json'), (Join-Path $wb 'deno.lock') $tree
  foreach ($f in @('docker-compose.yml', 'init-import-batch.sql', 'revert-import-batch.sql', 'check-import-batch.sql', 'init-file-score.sql', 'revert-file-score.sql', 'check-file-score.sql', 'init-import-override.sql', 'revert-import-override.sql', 'check-import-override.sql', 'init-intake-queue.sql', 'init-research-contract.sql', 'init-references.sql', 'init-research-credibility.sql', 'init-flags.sql', 'init-cast.sql', 'init-document-gaps.sql', 'init-cleanup-dismissals.sql')) {
    $p = Join-Path $docker $f
    if (Test-Path $p) { Copy-Item -Force $p (Join-Path $work "docker/$f") }
  }
  $rsTree = Join-Path $work 'integrations/research-service'
  New-Item -ItemType Directory -Force $rsTree | Out-Null
  Get-ChildItem (Join-Path $docker '../integrations/research-service') -Force | Where-Object { $_.Name -ne 'archive' } | ForEach-Object { Copy-Item -Recurse -Force $_.FullName $rsTree }
  $base = Run-Tests $tree
  $baseRs = Run-Tests $rsTree -Rs
  Write-Host "unmutated research-service copy: $($baseRs.line)"
  if (-not $baseRs.ok) { Write-Host "REFUSED: $($baseRs.problem): the unmutated research-service copy; its mutants cannot be judged: $($baseRs.failed -join '; ')"; $bad++ }
  Write-Host "unmutated copy: $($base.line)"
  if (-not $base.ok) { Write-Host "REFUSED: $($base.problem); no mutant can be judged: $($base.failed -join '; ')"; $out += "unmutated copy FAILED: $($base.failed -join '; ')"; $bad++ }
  elseif ($rows.Count) {
    foreach ($m in $rows) {
      $isRs = $m.file -like 'rs/*'
      if ($isRs -and -not $baseRs.ok) { Write-Host "NOT JUDGED   $($m.name): the unmutated research-service copy is not green"; $out += "NOT JUDGED $($m.name)"; $bad++; continue }
      $path = if ($isRs) { Join-Path $rsTree ($m.file -replace '^rs/', '') } else { Join-Path $tree $m.file }
      $orig = [System.IO.File]::ReadAllText($path)
      $n = $orig -replace "`r`n", "`n"
      if (-not $n.Contains($m.from)) { Write-Host "NOT APPLIED  $($m.name): the text is not in $($m.file)"; $out += "NOT APPLIED $($m.name)"; $bad++; continue }
      [System.IO.File]::WriteAllText($path, $n.Replace($m.from, $m.to), (New-Object System.Text.UTF8Encoding $false))
      $r = if ($isRs) { Run-Tests $rsTree -Rs } else { Run-Tests $tree }
      [System.IO.File]::WriteAllText($path, $orig, (New-Object System.Text.UTF8Encoding $false))
      $vd = [pscustomobject]@{ Kind = (Get-MutantJudgement $r.rc $r.timedOut $r.report $(if ($isRs) { $baseRs.report.ran } else { $base.report.ran }) "" $(if ($isRs) { $baseRs.report.incomplete } else { $base.report.incomplete })); Clean = $r.out }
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

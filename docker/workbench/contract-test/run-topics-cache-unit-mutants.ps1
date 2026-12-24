# run-topics-cache-unit-mutants.ps1 - rw-discover-topics-speed fix round 2: the unit mutants of logic/topics_cache.ts (no database, no
# docker). Each mutant of topics-cache-unit-mutants.json is applied to a COPY of the workbench's src (with deno.json / deno.lock), and
# topics_cache_test.ts + topics_cache_attack_test.ts must go red on it. The tree itself must be green first.
#   powershell -NoProfile -File run-topics-cache-unit-mutants.ps1 [-DenoImage denoland/deno:2.3.3] [-Evidence <file>]
# -DenoImage (fix round 3, tester attempt 3): run every test inside that image - the workbench image's own Deno; the host's newer Deno
# does not report a leaked timer, 2.3.3 does - with the copy mounted read-only, --rm, labelled, default network (it fetches
# jsr:@std/assert). Without it, the host's deno. Exit 0 = the tree is green and every mutant is killed.
param([string]$Evidence = '', [string]$DenoImage = '')
$ErrorActionPreference = 'Continue'
$ct = $PSScriptRoot
. (Join-Path $ct 'mutant-verdict.ps1')
$wb = Split-Path -Parent $ct
$deno = (Get-Command deno -ErrorAction SilentlyContinue)
if (-not $DenoImage -and -not $deno) { Write-Host 'deno is not on the PATH (or give -DenoImage)'; exit 2 }
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$work = Join-Path $env:TEMP "rwtc-unit-$rand"
$log = @()
function Note([string]$m) { Write-Host $m; $script:log += $m }
$script:fail = 0
# rw-topics-pool-bound: the pool bound (db_abandon_test), the error-path clear per site family (topics_clear_on_error_test) and the structural scan
# (topics_writers_test) join the cache tests; a mutant may edit any file under src/ (each edit names its file)
$tests = @('src/contracts/topics_cache_test.ts', 'src/contracts/topics_cache_attack_test.ts', 'src/contracts/db_abandon_test.ts', 'src/contracts/topics_clear_on_error_test.ts', 'src/contracts/topics_writers_test.ts')
# rw-mutant-runner-align round 4: deno's JUNIT report (a file) is what is judged, never printed text. The runner NAMES the mutants that are expected
# to die by a hang (U1: the time limit is never armed, the awaited read never answers: deno ends 'Promise resolution is still pending') or by an
# uncaught module error (U14, P-1, P-4: a dangling rejection or timer in a test module): any other mutant that does so is a MUTANT ERROR.
$mutsAll = @(Read-MutantList (Join-Path $ct 'topics-cache-unit-mutants.json') 'run-topics-cache-unit-mutants.ps1' -NameKey 'name' -ChangeKeys @('edits'))  # (ConvertFrom-Json hands an array over as ONE object on 5.1: enumerate it, so an empty list counts 0)
Assert-MutantsSelected $mutsAll.Count 'run-topics-cache-unit-mutants.ps1'  # an empty list judges nothing: refused before the baseline
# Measured on the real mutants (round 5): U1 hangs a test in topics_cache_test.ts; P-1 and P-4 hang the FIRST test of db_abandon_test.ts ("a silent connection
# hangs for good" is the very behaviour that test exists to catch: the mutant removes the abandon, so the test never finishes and deno ends the run with
# 'Promise resolution is still pending'; 99 tests of that file never run). That is the HANG shape, not an uncaught error. A hang is accepted only if the
# FIRST unfinished test is in the file that guards it (the report names it). U14 (an unhandled rejection on a background tick) is the one UNCAUGHT mutant:
# deno ends the run with exit 1 although every test passed (or with that module's tests missing); the junit report cannot name the error (deno prints
# only 'error: Test failed'), so it is accepted only as exit non-zero + nothing failed + nothing unfinished, and only for U14.
$expectHang = @('U1', 'P-1', 'P-4')
$expectHangIn = @{ 'U1' = 'topics_cache_test.ts'; 'P-1' = 'db_abandon_test.ts'; 'P-4' = 'db_abandon_test.ts' }
$expectUncaught = @('U14')
function Run-Units([string]$dir) {
  if ($DenoImage) {
    $jd = Join-Path $env:TEMP "rwtc-junit-$rand"; New-Item -ItemType Directory -Force $jd | Out-Null
    Remove-Item -Force (Join-Path $jd 'junit.xml') -ErrorAction SilentlyContinue
    $o = (& docker run --rm --label ai-stack.harness.owner=wt-rw-discover-topics-speed -v "${dir}:/w:ro" -v "${jd}:/out" -w /w $DenoImage deno test --no-check --no-lock --allow-read --allow-env --reporter=junit --junit-path=/out/junit.xml @tests 2>&1 | ForEach-Object { "$_" }) -join "`n"
    $rc = $LASTEXITCODE
    return @{ rc = $rc; timedOut = $false; report = (ConvertFrom-JunitReport (Join-Path $jd 'junit.xml')); out = ($o -replace '\x1b\[[0-9;]*m', '') }
  }
  return (Invoke-DenoJunit $deno.Source $dir (@('--no-check', '--allow-read', '--allow-env') + $tests) 900)
}
try {
  New-Item -ItemType Directory -Force $work | Out-Null
  Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $work 'src')
  foreach ($f in @('deno.json', 'deno.lock')) { if (Test-Path (Join-Path $wb $f)) { Copy-Item -Force (Join-Path $wb $f) $work } }
  $r = Run-Units $work
  $bp = Get-BaselineProblem $r.rc $r.timedOut $r.report
  Note "deno: $(if ($DenoImage) { "image $DenoImage" } else { 'host' }); tree: $(if ($r.report) { "ran $($r.report.ran), failed $(@($r.report.failed).Count), unfinished $($r.report.incomplete)" } else { 'no report' }) (exit $($r.rc))"
  if ($bp) { Note "  FAIL  ${bp}: no mutant can be judged"; $script:fail++ } else {
    $baselineRan = $r.report.ran; $baselineInc = $r.report.incomplete
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $origs = @{}
    function Orig([string]$rel) {
      if (-not $script:origs.ContainsKey($rel)) { $script:origs[$rel] = [System.IO.File]::ReadAllText((Join-Path $work ('src\' + ($rel -replace '/', '\')))) -replace "`r`n", "`n" }
      return $script:origs[$rel]
    }
    $muts = $mutsAll
    foreach ($m in $muts) {
      $new = @{}
      $ok = $true
      foreach ($e in $m.edits) {
        $txt = if ($new.ContainsKey($e.file)) { $new[$e.file] } else { Orig $e.file }
        if (-not $txt.Contains($e.find)) { $ok = $false; break }
        $new[$e.file] = $txt.Replace($e.find, $e.replace)
      }
      if (-not $ok) { Note "  FAIL  $($m.name): the mutation did not apply"; $script:fail++; continue }
      foreach ($f in $new.Keys) { [System.IO.File]::WriteAllText((Join-Path $work ('src\' + ($f -replace '/', '\'))), $new[$f], $utf8) }
      $rm = Run-Units $work
      $mid = ($m.name -split ' ')[0]
      $allow = if ($expectHang -contains $mid) { 'hang' } elseif ($expectUncaught -contains $mid) { 'uncaught' } else { '' }
      $kind = Get-MutantJudgement $rm.rc $rm.timedOut $rm.report $baselineRan $allow $baselineInc
      $evidenceProblem = ''
      if ($kind -eq 'killed' -and $allow -eq 'hang') {
        $firstUnfinished = if ($rm.report -and @($rm.report.incompleteNames).Count) { @($rm.report.incompleteNames)[0] } else { '' }
        if (-not $firstUnfinished.Contains($expectHangIn[$mid])) { $kind = 'error'; $evidenceProblem = "the first unfinished test is not in $($expectHangIn[$mid]) (it is: '$firstUnfinished')" }
      }
      if ($kind -eq 'killed') { Note "  PASS  killed - $($m.name) (red: $(if ($rm.report -and @($rm.report.failed).Count) { (@($rm.report.failed) | Select-Object -Unique) -join ' | ' } else { "expected $allow, as named by the runner" }))" }
      elseif ($kind -eq 'survived') { Note "  FAIL  SURVIVED - $($m.name)"; $script:fail++ }
      else {
        $raw = Join-Path $env:TEMP "topics-cache-mutant-$($m.name -replace '[^A-Za-z0-9]+', '-')-$rand.log"
        [System.IO.File]::WriteAllText($raw, $rm.out, $utf8)
        Note "  FAIL  MUTANT ERROR - $($m.name) (exit $($rm.rc), $(if ($rm.report) { "ran $($rm.report.ran) of $baselineRan, failed $(@($rm.report.failed).Count), unfinished $($rm.report.incomplete)" } else { 'no report' })): the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline; this is not a kill$(if ($evidenceProblem) { "; $evidenceProblem" }); raw output kept: $raw"
        foreach ($ln in @(($rm.out -split "`n") | Select-Object -Last 30)) { Note "    | $ln" }
        $script:fail++
      }
      foreach ($f in $new.Keys) { [System.IO.File]::WriteAllText((Join-Path $work ('src\' + ($f -replace '/', '\'))), (Orig $f), $utf8) }
    }
  }
} finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
  if ($Evidence) {
    New-Item -ItemType Directory -Force (Split-Path -Parent $Evidence) | Out-Null
    [System.IO.File]::WriteAllText($Evidence, ($log -join "`n") + "`n", (New-Object System.Text.UTF8Encoding $false))
  }
}
Write-Host "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASS' })"
exit $(if ($script:fail) { 1 } else { 0 })

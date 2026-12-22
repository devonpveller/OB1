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
function Run-Units([string]$dir) {
  if ($DenoImage) {
    $o = (& docker run --rm --label ai-stack.harness.owner=wt-rw-discover-topics-speed -v "${dir}:/w:ro" -w /w $DenoImage deno test --no-check --no-lock --allow-read --allow-env @tests 2>&1 | ForEach-Object { "$_" }) -join "`n"
    return @{ rc = $LASTEXITCODE; out = ($o -replace '\x1b\[[0-9;]*m', '') }
  }
  Push-Location $dir
  try {
    $o = (& $deno.Source test --no-check --allow-read --allow-env @tests 2>&1 | ForEach-Object { "$_" }) -join "`n"
    return @{ rc = $LASTEXITCODE; out = ($o -replace '\x1b\[[0-9;]*m', '') }
  } finally { Pop-Location }
}
try {
  New-Item -ItemType Directory -Force $work | Out-Null
  Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $work 'src')
  foreach ($f in @('deno.json', 'deno.lock')) { if (Test-Path (Join-Path $wb $f)) { Copy-Item -Force (Join-Path $wb $f) $work } }
  $r = Run-Units $work
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($r.out).Value
  Note "deno: $(if ($DenoImage) { "image $DenoImage" } else { 'host' }); tree: $sum (exit $($r.rc))"
  if ($r.rc -ne 0) { Note '  FAIL  the tree is not green: no mutant can be judged'; $script:fail++ } else {
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $origs = @{}
    function Orig([string]$rel) {
      if (-not $script:origs.ContainsKey($rel)) { $script:origs[$rel] = [System.IO.File]::ReadAllText((Join-Path $work ('src\' + ($rel -replace '/', '\')))) -replace "`r`n", "`n" }
      return $script:origs[$rel]
    }
    $muts = Get-Content -Raw (Join-Path $ct 'topics-cache-unit-mutants.json') | ConvertFrom-Json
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
      $red = @(($rm.out -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -replace ' \.\.\. FAILED.*$', '').Trim() })
      if ($rm.rc -ne 0) { Note "  PASS  killed - $($m.name) (red: $(if ($red.Count) { $red -join ' | ' } else { 'the run errored: ' + ((($rm.out -split "`n") | Where-Object { $_ -match 'error' } | Select-Object -First 1)) }))" }
      else { Note "  FAIL  SURVIVED - $($m.name)"; $script:fail++ }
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

# run-private-sources-list-mutants.ps1 - rw-private-sources-list: the in-process mutants. Each mutant of private-sources-list-mutants.json is applied to a
# COPY of src (CRLF folded to LF for the match, exactly one occurrence required) and src/contracts/private_sources_list_test.ts is run against it
# with the host's deno; every mutant must turn it red. No docker, no database. (The database mutants are the lab's: run-private-sources-list-tests.ps1.)
#   powershell -NoProfile -File run-private-sources-list-mutants.ps1 [-Out <dir>] [-Only M3,M5]
param([string]$Out = (Join-Path $env:TEMP 'psl-mutants-out'), [string]$Only = '')
$ErrorActionPreference = 'Continue'
$ct = $PSScriptRoot
. (Join-Path $ct 'mutant-verdict.ps1')  # rw-mutant-runner-align: judged from deno's junit report, after the unmutated tree ran green
$wb = Split-Path -Parent $ct
New-Item -ItemType Directory -Force $Out | Out-Null
$mut = @(Read-MutantList (Join-Path $ct 'private-sources-list-mutants.json') 'run-private-sources-list-mutants.ps1' -NameKey 'name' -ChangeKeys @('edits'))  # read AND checked: missing / garbage / {} / an entry without a name or a change is refused (exit 2)
$want = if ($Only) { @($Only -split ',' | ForEach-Object { $_.Trim() }) } else { @($mut | ForEach-Object { $_.name }) }
$killed = 0; $survived = @(); $bad = @()
Assert-MutantsSelected @($mut | Where-Object { $want -contains $_.name }).Count 'run-private-sources-list-mutants.ps1'  # an empty list or a filter that keeps none judges nothing: refused before the baseline
$stage = Join-Path $env:TEMP ("psl-mut-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$pslTests = @('src/contracts/private_sources_list_test.ts', 'src/contracts/private_cursor_forged_test.ts', 'src/middleware/private_no_store_test.ts', 'src/middleware/private_no_store_app_test.ts')
try {
  # the UNMUTATED copy first: a red tree, or no test run, and no mutant can be judged
  $bd = Join-Path $stage 'baseline'
  New-Item -ItemType Directory -Force $bd | Out-Null
  Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $bd 'src')
  Copy-Item -Force (Join-Path $wb 'deno.json') $bd
  if (Test-Path (Join-Path $wb 'deno.lock')) { Copy-Item -Force (Join-Path $wb 'deno.lock') $bd }
  $br = Invoke-DenoJunit (Get-Command deno).Source $bd (@('--allow-read', '--allow-env', '--allow-net') + $pslTests) 900
  $bp = Get-BaselineProblem $br.rc $br.timedOut $br.report
  if ($bp) { Write-Host "REFUSED: $bp; no mutant can be judged"; exit 2 }
  $baselineRan = $br.report.ran; $baselineInc = $br.report.incomplete
  Write-Host "baseline: green, $baselineRan test(s) ran"
  foreach ($m in @($mut | Where-Object { $want -contains $_.name })) {
    $d = Join-Path $stage $m.name
    New-Item -ItemType Directory -Force $d | Out-Null
    Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $d 'src')
    Copy-Item -Force (Join-Path $wb 'deno.json') $d
    if (Test-Path (Join-Path $wb 'deno.lock')) { Copy-Item -Force (Join-Path $wb 'deno.lock') $d }
    $ok = $true
    foreach ($e in $m.edits) {
      $f = Join-Path $d ('src/' + $e.file)
      $text = [System.IO.File]::ReadAllText($f).Replace("`r`n", "`n")
      $n = ([regex]::Matches($text, [regex]::Escape($e.find))).Count
      if ($n -ne 1) { Write-Host "  BAD   $($m.name): '$($e.find.Substring(0, [Math]::Min(60, $e.find.Length)))' occurs $n times in $($e.file)"; $bad += $m.name; $ok = $false; break }
      [System.IO.File]::WriteAllText($f, $text.Replace($e.find, $e.replace), (New-Object System.Text.UTF8Encoding $false))
    }
    if (-not $ok) { continue }
    $rr = Invoke-DenoJunit (Get-Command deno).Source $d (@('--allow-read', '--allow-env', '--allow-net') + $pslTests) 900
    [System.IO.File]::WriteAllText((Join-Path $Out "mutant-$($m.name).log"), $rr.out)
    $kind = Get-MutantJudgement $rr.rc $rr.timedOut $rr.report $baselineRan "" $baselineInc
    $red = if ($rr.report) { @($rr.report.failed | Select-Object -Unique) } else { @() }
    if ($kind -eq 'killed') { $killed++; Write-Host "  KILLED   $($m.name) ($($m.what)) by $($red.Count) case(s): $(($red | Select-Object -First 2) -join ' | ')" }
    elseif ($kind -eq 'survived') { $survived += $m.name; Write-Host "  SURVIVED $($m.name) ($($m.what))" }
    else { $bad += $m.name; Write-Host "  MUTANT ERROR $($m.name) ($($m.what)): the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline (exit $($rr.rc)); not a kill" }
  }
} finally { if (Test-Path $stage) { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue } }
$line = "killed $killed of $(@($mut | Where-Object { $want -contains $_.name }).Count); survived: $($survived -join ', '); not applied: $($bad -join ', ')"
Write-Host "== $line"
[System.IO.File]::WriteAllText((Join-Path $Out 'mutants-summary.txt'), $line)
exit $(if ($survived.Count -or $bad.Count) { 1 } else { 0 })

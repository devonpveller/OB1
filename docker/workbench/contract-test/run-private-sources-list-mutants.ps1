# run-private-sources-list-mutants.ps1 - rw-private-sources-list: the in-process mutants. Each mutant of private-sources-list-mutants.json is applied to a
# COPY of src (CRLF folded to LF for the match, exactly one occurrence required) and src/contracts/private_sources_list_test.ts is run against it
# with the host's deno; every mutant must turn it red. No docker, no database. (The database mutants are the lab's: run-private-sources-list-tests.ps1.)
#   powershell -NoProfile -File run-private-sources-list-mutants.ps1 [-Out <dir>] [-Only M3,M5]
param([string]$Out = (Join-Path $env:TEMP 'psl-mutants-out'), [string]$Only = '')
$ErrorActionPreference = 'Continue'
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
New-Item -ItemType Directory -Force $Out | Out-Null
$mut = Get-Content -Raw (Join-Path $ct 'private-sources-list-mutants.json') | ConvertFrom-Json
$want = if ($Only) { @($Only -split ',' | ForEach-Object { $_.Trim() }) } else { @($mut | ForEach-Object { $_.name }) }
$killed = 0; $survived = @(); $bad = @()
$stage = Join-Path $env:TEMP ("psl-mut-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
try {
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
    Push-Location $d
    $o = (& deno test --allow-read --allow-env --allow-net src/contracts/private_sources_list_test.ts src/contracts/private_cursor_forged_test.ts src/middleware/private_no_store_test.ts src/middleware/private_no_store_app_test.ts 2>&1 | Out-String) -replace '\x1b\[[0-9;]*m', ''
    Pop-Location
    [System.IO.File]::WriteAllText((Join-Path $Out "mutant-$($m.name).log"), $o)
    $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($o)
    $red = @(($o -split "`n") | Where-Object { $_ -match ' => ' -and $_ -notmatch '^\s' } | ForEach-Object { ($_ -split ' => ')[0].Trim() } | Select-Object -Unique)
    if ($sum.Success -and [int]$sum.Groups[3].Value -gt 0) { $killed++; Write-Host "  KILLED   $($m.name) ($($m.what)) by $($red.Count) case(s): $(($red | Select-Object -First 2) -join ' | ')" }
    else { $survived += $m.name; Write-Host "  SURVIVED $($m.name) ($($m.what)): $($sum.Value)" }
  }
} finally { if (Test-Path $stage) { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue } }
$line = "killed $killed of $(@($mut | Where-Object { $want -contains $_.name }).Count); survived: $($survived -join ', '); not applied: $($bad -join ', ')"
Write-Host "== $line"
[System.IO.File]::WriteAllText((Join-Path $Out 'mutants-summary.txt'), $line)
exit $(if ($survived.Count -or $bad.Count) { 1 } else { 0 })

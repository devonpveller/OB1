# run-private-sources-list-app-mutants.ps1 - rw-private-sources-list: the app's mutants. Each mutant of private-sources-list-mutants.json is applied to a
# COPY of the app (CRLF folded to LF for the match, exactly one occurrence required) and test/private.test.tsx is run against it with vitest; every
# mutant must turn it red. node_modules comes from -NodeModules (a directory made once with `npm ci` in a copy of this app; never inside the repo).
#   powershell -NoProfile -File e2e\run-private-sources-list-app-mutants.ps1 -NodeModules <dir> [-Out <dir>] [-Only A1,A3]
param([Parameter(Mandatory = $true)][string]$NodeModules, [string]$Out = (Join-Path $env:TEMP 'psl-app-mutants-out'), [string]$Only = '')
$ErrorActionPreference = 'Continue'
$app = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force $Out | Out-Null
$mut = Get-Content -Raw (Join-Path $PSScriptRoot 'private-sources-list-mutants.json') | ConvertFrom-Json
$want = if ($Only) { @($Only -split ',' | ForEach-Object { $_.Trim() }) } else { @($mut | ForEach-Object { $_.name }) }
$killed = 0; $survived = @(); $bad = @()
$stage = Join-Path $env:TEMP ("psl-app-mut-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
try {
  foreach ($m in @($mut | Where-Object { $want -contains $_.name })) {
    $d = Join-Path $stage $m.name
    New-Item -ItemType Directory -Force $d | Out-Null
    foreach ($x in @('src', 'test', 'e2e')) { Copy-Item -Recurse -Force (Join-Path $app $x) (Join-Path $d $x) }
    foreach ($x in @('package.json', 'tsconfig.json', 'vite.config.ts', 'index.html')) { Copy-Item -Force (Join-Path $app $x) $d }
    cmd /c mklink /J (Join-Path $d 'node_modules') $NodeModules | Out-Null
    $ok = $true
    foreach ($e in $m.edits) {
      $f = Join-Path $d $e.file
      $text = [System.IO.File]::ReadAllText($f).Replace("`r`n", "`n")
      $n = ([regex]::Matches($text, [regex]::Escape($e.find))).Count
      if ($n -ne 1) { Write-Host "  BAD   $($m.name): occurs $n times in $($e.file)"; $bad += $m.name; $ok = $false; break }
      [System.IO.File]::WriteAllText($f, $text.Replace($e.find, $e.replace), (New-Object System.Text.UTF8Encoding $false))
    }
    if (-not $ok) { continue }
    Push-Location $d
    $o = (& npx vitest run test/private.test.tsx 2>&1 | Out-String) -replace '\x1b\[[0-9;]*m', ''
    Pop-Location
    [System.IO.File]::WriteAllText((Join-Path $Out "mutant-$($m.name).log"), $o)
    $failed = @(($o -split "`n") | Where-Object { $_ -match '^\s*(FAIL|×)\s' } | ForEach-Object { $_.Trim() } | Select-Object -Unique)
    $sum = ([regex]'Tests\s+(\d+) failed').Match($o)
    if ($sum.Success -and [int]$sum.Groups[1].Value -gt 0) { $killed++; Write-Host "  KILLED   $($m.name) ($($m.what)) by $($sum.Groups[1].Value) test(s): $(($failed | Select-Object -First 2) -join ' | ')" }
    else { $survived += $m.name; Write-Host "  SURVIVED $($m.name) ($($m.what))" }
    cmd /c rmdir (Join-Path $d 'node_modules') | Out-Null
  }
} finally { if (Test-Path $stage) { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue } }
$line = "killed $killed of $(@($mut | Where-Object { $want -contains $_.name }).Count); survived: $($survived -join ', '); not applied: $($bad -join ', ')"
Write-Host "== $line"
[System.IO.File]::WriteAllText((Join-Path $Out 'mutants-summary.txt'), $line)
exit $(if ($survived.Count -or $bad.Count) { 1 } else { 0 })

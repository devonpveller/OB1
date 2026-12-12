# run-discover-app-mutants.ps1 - rwr-lib-discover fix round 2 (F3): the app's mutants. Each mutant of discover-topics-mutants.json is applied to a COPY of
# src/ (CRLF folded to LF for the match, exactly one occurrence required), mounted over a build-stage image's /app/src, and test/discover.test.tsx is run
# with vitest inside the image; every mutant must turn it red. The image is the app's own `build` stage (node_modules from npm ci), tagged :wt-<id>-build;
# no host node is needed. The unmutated copy must be green first (a red baseline kills every mutant).
#   powershell -NoProfile -File e2e\run-discover-app-mutants.ps1 -Image openbrain-workbench-app:wt-rwr-lib-discover-build [-Out <dir>] [-Only F3-M1]
param([Parameter(Mandatory = $true)][string]$Image, [string]$Out = (Join-Path $env:TEMP 'discover-app-mutants-out'), [string]$Only = '')
$ErrorActionPreference = 'Continue'
if ($Image -notmatch ':wt-') { throw "refusing: the image must be a :wt-<id> tag, got $Image" }
$app = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force $Out | Out-Null
$mut = Get-Content -Raw (Join-Path $PSScriptRoot 'discover-topics-mutants.json') | ConvertFrom-Json
$want = if ($Only) { @($Only -split ',' | ForEach-Object { $_.Trim() }) } else { @($mut | ForEach-Object { $_.name }) }
$stage = Join-Path $env:TEMP ("discover-app-mut-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
function Run-Vitest([string]$srcDir) {
  $o = (& docker run --rm --label ai-stack.harness.owner=wt-rwr-lib-discover --network none -v "${srcDir}:/app/src:ro" $Image npx vitest run test/discover.test.tsx 2>&1 | ForEach-Object { "$_" }) -join "`n"
  return ($o -replace '\x1b\[[0-9;]*m', '')
}
$killed = 0; $survived = @(); $bad = @()
try {
  $base = Join-Path $stage 'base'; New-Item -ItemType Directory -Force $base | Out-Null
  Copy-Item -Recurse -Force (Join-Path $app 'src\*') $base
  $o = Run-Vitest $base
  [System.IO.File]::WriteAllText((Join-Path $Out 'baseline.log'), $o)
  $b = ([regex]'Tests\s+(?:(\d+) failed \| )?(\d+) passed').Match($o)
  Write-Host "  baseline: $($b.Value)"
  if (-not $b.Success -or $b.Groups[1].Success) { Write-Host '  BASELINE RED: no mutant can be judged'; exit 2 }
  foreach ($m in @($mut | Where-Object { $want -contains $_.name })) {
    $d = Join-Path $stage $m.name
    New-Item -ItemType Directory -Force $d | Out-Null
    Copy-Item -Recurse -Force (Join-Path $app 'src\*') $d
    $ok = $true
    foreach ($e in $m.edits) {
      $f = Join-Path $d ($e.file -replace '^src/', '' -replace '/', '\')
      $text = [System.IO.File]::ReadAllText($f).Replace("`r`n", "`n")
      $n = ([regex]::Matches($text, [regex]::Escape($e.find))).Count
      if ($n -ne 1) { Write-Host "  BAD   $($m.name): occurs $n times in $($e.file)"; $bad += $m.name; $ok = $false; break }
      [System.IO.File]::WriteAllText($f, $text.Replace($e.find, $e.replace), (New-Object System.Text.UTF8Encoding $false))
    }
    if (-not $ok) { continue }
    $o = Run-Vitest $d
    [System.IO.File]::WriteAllText((Join-Path $Out "mutant-$($m.name).log"), $o)
    $failed = @(($o -split "`n") | Where-Object { $_ -match '^\s*(FAIL|×)\s' } | ForEach-Object { $_.Trim() } | Select-Object -Unique)
    $sum = ([regex]'Tests\s+(\d+) failed').Match($o)
    if ($sum.Success -and [int]$sum.Groups[1].Value -gt 0) { $killed++; Write-Host "  KILLED   $($m.name) ($($m.what)) by $($sum.Groups[1].Value) test(s): $(($failed | Select-Object -First 2) -join ' | ')" }
    else { $survived += $m.name; Write-Host "  SURVIVED $($m.name) ($($m.what))" }
  }
} finally { if (Test-Path $stage) { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue } }
$line = "killed $killed of $(@($mut | Where-Object { $want -contains $_.name }).Count); survived: $($survived -join ', '); not applied: $($bad -join ', ')"
Write-Host "== $line"
[System.IO.File]::WriteAllText((Join-Path $Out 'mutants-summary.txt'), $line)
exit $(if ($survived.Count -or $bad.Count) { 1 } else { 0 })

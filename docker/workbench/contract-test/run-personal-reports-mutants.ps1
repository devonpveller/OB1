# run-personal-reports-mutants.ps1 - rw-personal-reports-private: the UNIT mutants of personal-reports-mutants.json.
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-personal-reports-mutants.ps1 [-Evidence <dir>]
# Each mutant copies its module directory to a temp dir, applies ONE edit (refused if the text is not found exactly once),
# runs the named deno test there and requires it to FAIL; the unmutated copy must PASS first. No docker, nothing shared.
# (The SQL mutants run inside the DB lab: run-personal-reports-lab.ps1 -Mutants.) Exit 0 = every mutant killed.
param([string]$Evidence = '')
$ErrorActionPreference = 'Continue'
$ob1 = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$spec = Get-Content -Raw (Join-Path $PSScriptRoot 'personal-reports-mutants.json') | ConvertFrom-Json
$fail = 0; $lines = @()
function Run-Deno([string]$dir, [string]$test) {
  Push-Location $dir
  $o = (& deno test --allow-read --no-check $test 2>&1 | ForEach-Object { "$_" }) -join "`n"
  $rc = $LASTEXITCODE
  Pop-Location
  return @{ rc = $rc; out = ($o -replace '\x1b\[[0-9;]*m', '') }
}
foreach ($m in $spec.unit) {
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
  $killed = ($base.rc -eq 0) -and ($mut.rc -ne 0) -and ($mut.out -match [regex]::Escape($m.kills) + '[^\n]*FAILED')
  $lines += "$($m.id) $(if ($killed) { 'KILLED' } else { 'SURVIVED' }) (unmutated rc $($base.rc), mutant rc $($mut.rc)) by: $($m.kills)"
  if (-not $killed) { $fail++ }
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
$lines | ForEach-Object { Write-Host $_ }
if ($Evidence) { New-Item -ItemType Directory -Force $Evidence | Out-Null; [System.IO.File]::WriteAllText((Join-Path $Evidence 'unit-mutants.txt'), ($lines -join "`n")) }
exit $fail

# lab-secrets-mutants.ps1 - rw-lab-mask-wbrole: the mutants lab-secrets.test.ps1 must kill (no Docker).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\lab-secrets-mutants.ps1
#
# Each mutant is a scratch copy of lab-secrets.ps1 (and, for the wiring ones, of the two runners) with ONE change; lab-secrets.test.ps1 is
# run over it and must go red (exit 1). A mutant the test passes SURVIVED and fails this script. The real files are never touched.
$ErrorActionPreference = 'Stop'
$ct = $PSScriptRoot
$root = Join-Path $env:TEMP ('lab-secrets-mut-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $root | Out-Null
$fail = 0
function Read-Lf([string]$p) { return ([System.IO.File]::ReadAllText($p) -replace "`r`n", "`n") }
function Write-Lf([string]$p, [string]$t) { [System.IO.File]::WriteAllText($p, $t, (New-Object System.Text.UTF8Encoding $false)) }
$helperSrc = Read-Lf (Join-Path $ct 'lab-secrets.ps1')
$refSrc = Read-Lf (Join-Path $ct 'run-references-tests.ps1')
$conSrc = Read-Lf (Join-Path $ct 'run-contract-tests.ps1')
$roleSrc = Read-Lf (Join-Path $ct 'ob-workbench-role.ps1')
# name, target (helper|references|contract), the text to find (must occur once), the replacement
$mutants = @(
  @('M1 the wbRole password dropped from the mask list', 'helper', 'foreach ($r in $wr.Value.Values) {', 'foreach ($r in @()) {'),
  @('M2 mask applied to Save but not to Save-Full (the full-log writer writes raw text)', 'helper', 'try { Write-LabLog $Dir $Name $Text -Append -Extra $Extra } catch { }', 'try { [System.IO.File]::AppendAllText((Join-Path $Dir $Name), $Text + "`n") } catch { }'),
  @('M3 the end-of-run scan disabled (finds nothing)', 'helper', '$h = @(Find-LabSecretHits $Dirs $Extra)', '$h = @()'),
  @('M4 a short secret treated as unmaskable without failing', 'helper', 'Write-LabSecretFail "lab secret ''$Name'' is', '$null = "lab secret ''$Name'' is'),
  @('M5 the masking by value dropped (shapes only)', 'helper', 'foreach ($s in (Get-LabSecretList $Extra)) { $t = $t.Replace($s, $script:LabMask) }', ''),
  @('M6 the shape scan blind (by value only)', 'helper', 'if (-not (Test-LabMaskedValue $m.Groups[''val''].Value)) { [void]$hits.Add(@{ File = $f.FullName; Line = $i; Rule = $sh.Rule }) }', ''),
  @('M7 references runner: Save-Full back to a hand-kept list', 'references', 'function Save-Full([string]$name, [string]$text) { Write-LabFullLog $fullDir $name $text }', 'function Save-Full([string]$name, [string]$text) { foreach ($sec in @($pw, $appPw, $key, $fsKey)) { if ($sec) { $text = $text.Replace($sec, ''***'') } }; [System.IO.File]::AppendAllText((Join-Path $fullDir $name), $text + "`n") }'),
  @('M8 references runner: the end-of-run scan removed', 'references', '$null = Assert-LabLogsClean @($fullDir, $Evidence)', ''),
  @('M9 contract runner: Save writes raw text to the staging directory', 'contract', '  Write-LabLog $evStage $name $text', '  [System.IO.File]::WriteAllText((Join-Path $evStage $name), $text, (New-Object System.Text.UTF8Encoding $false))'),
  @('M10 contract runner: the end-of-run scan removed', 'contract', '$null = Assert-LabLogsClean @($Evidence)', ''),
  @('M11 the PASSWORD-literal shape made case-sensitive', 'helper', '(?i:\bPASSWORD\s+)', '\bPASSWORD\s+'),
  @('M12 the bearer shape made case-sensitive', 'helper', '(?i:\bbearer\s+)', '\bbearer\s+'),
  @('M13 the x-brain-key shape made case-sensitive', 'helper', '(?i:x-brain-key)', 'x-brain-key'),
  @('M14 the NAME_PASSWORD= shape made case-sensitive', 'helper', '(?i:\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:password|secret|key|token)=)', '\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:password|secret|key|token)='),
  @('M15 the end scan does not recurse', 'helper', 'Get-ChildItem -LiteralPath $d -Recurse -File -Force', 'Get-ChildItem -LiteralPath $d -File -Force'),
  @('M16 the end scan reads only the first 200 lines', 'helper', 'foreach ($l in [System.IO.File]::ReadLines($f.FullName)) {', 'foreach ($l in ([System.IO.File]::ReadLines($f.FullName) | Select-Object -First 200)) {'),
  @('M17 masking skipped for a text over 4000 characters', 'helper', 'if ($null -eq $Text) { return '''' }', 'if ($null -eq $Text) { return '''' }; if ($Text.Length -gt 4000) { return $Text }'),
  @('M18 the scan no longer joins part files (a value split across parts goes unseen)', 'helper', 'foreach ($s in $secrets) { if ($joined.Contains($s))', 'foreach ($s in @()) { if ($joined.Contains($s))'),
  @('M19 D2: SaveParts splits before it masks', 'contract', '$plain = Protect-LabText ([regex]::Replace($text, "$([char]27)\[[0-9;]*m", ''''))', '$plain = [regex]::Replace($text, "$([char]27)\[[0-9;]*m", '''')'),
  @('M20 D1: a generated key made without the helper (unregistered)', 'contract', '$kAo = New-LabSecret ''RESEARCH_E2E_AO_KEY'' 32 hex', '$kAo = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })'),
  @('M21 D3: the raw mutant log written without the mask', 'contract', 'Write-LabLog (Split-Path -Parent $rawPath) (Split-Path -Leaf $rawPath) $vd.Clean', '[System.IO.File]::WriteAllText($rawPath, $vd.Clean, (New-Object System.Text.UTF8Encoding $false))'),
  @('M22 references Snap-Engine writes the full log raw', 'references', 'Save-Full ''engine-snapshots.log'' ("== $(Get-Date -Format o) $when', '[System.IO.File]::AppendAllText((Join-Path $fullDir ''engine-snapshots.log''), "== $(Get-Date -Format o) $when'),
  @('M23 Use-ObWorkbenchRole generates the role password without the helper', 'role', 'New-LabSecret ''DB_PASSWORD (ob_workbench)'' 24 } else', '-join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ }) } else'),
  @('M24 a hand-kept -replace of a key comes back in the contract runner', 'contract', "  Save 'dredd.log' `$o`n", "  Save 'dredd.log' (`$o -replace `$key, '***')`n"),
  @('M25 a registered role password generated plainly in the contract runner', 'contract', '$appPw = New-LabSecret ''DB_PASSWORD (ob_app_memory)'' 24', '$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })')
)
$n = 0
foreach ($m in $mutants) {
  $n++
  $d = Join-Path $root "m$n"; New-Item -ItemType Directory -Force $d | Out-Null
  $h = $helperSrc; $r = $refSrc; $c = $conSrc; $ro = $roleSrc
  $target = switch ($m[1]) { 'helper' { 'h' } 'references' { 'r' } 'contract' { 'c' } 'role' { 'ro' } }
  $text = Get-Variable -Name $target -ValueOnly
  $idx = $text.IndexOf($m[2])
  if ($idx -lt 0 -or $text.IndexOf($m[2], $idx + 1) -ge 0) { Write-Host "  FAIL  $($m[0]): the text to mutate was not found exactly once (the mutant is stale)"; $fail++; continue }
  $text = $text.Substring(0, $idx) + $m[3] + $text.Substring($idx + $m[2].Length)
  Set-Variable -Name $target -Value $text
  Write-Lf (Join-Path $d 'lab-secrets.ps1') $h; Write-Lf (Join-Path $d 'run-references-tests.ps1') $r; Write-Lf (Join-Path $d 'run-contract-tests.ps1') $c; Write-Lf (Join-Path $d 'ob-workbench-role.ps1') $ro
  $o = & powershell -NoProfile -File (Join-Path $ct 'lab-secrets.test.ps1') -Helper (Join-Path $d 'lab-secrets.ps1') -Dir $d 2>&1 | Out-String
  $rc = $LASTEXITCODE
  $failed = @(($o -split "`n") | Where-Object { $_ -match '^\s+FAIL\s' }).Count
  if ($rc -ne 0) { Write-Host "  KILLED    $($m[0]) (exit $rc, $failed failing check line(s))" } else { Write-Host "  SURVIVED  $($m[0])"; $fail++ }
}
Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
if ($fail) { Write-Host "$fail mutant problem(s)"; exit 1 }
Write-Host "all $($mutants.Count) mutants killed"
exit 0

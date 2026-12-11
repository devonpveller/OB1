# check-import-batch-lab-mutants.ps1 - self-check for the import lab's mutant rows (rw-v8-chores, chore 4). No docker, no lease.
# Decodes import-batch-mutants.txt with the SAME code the lab runner uses (import-batch-lab-mutants.ps1) and fails when:
#   - a backslash-n is not decoded to a real newline, or the decode changes a row that has none;
#   - any lab-* row's text is not found in its target file (the lab would REFUSE it: 'does not apply');
#   - no lab row spans lines (the decode would then be unproven).
#   check-import-batch-lab-mutants.ps1
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'import-batch-lab-mutants.ps1')
$wb = Split-Path -Parent $PSScriptRoot
$dockerDir = Split-Path -Parent $wb
$fail = 0
function Check([bool]$ok, [string]$what) { if ($ok) { Write-Host "  ok    $what" } else { Write-Host "  FAIL  $what"; $script:fail++ } }
Check ((ConvertFrom-LabMutantText 'a\nb') -eq "a`nb") 'a two-character backslash-n decodes to a real newline'
Check ((ConvertFrom-LabMutantText "a`nb") -eq "a`nb") 'a real newline is left as it is'
Check ((ConvertFrom-LabMutantText 'a b/c') -eq 'a b/c') 'text with no backslash-n is unchanged'
$rows = Read-LabMutants (Join-Path $PSScriptRoot 'import-batch-mutants.txt')
Check ($rows.Count -gt 0) "lab rows read ($($rows.Count))"
$multi = 0
foreach ($k in $rows.Keys) {
  $m = $rows[$k]
  $path = if ($m.file -like 'src/*') { Join-Path $wb $m.file } else { Join-Path $dockerDir $m.file }
  if (-not (Test-Path -LiteralPath $path)) { Check $false "$k : target file $($m.file) exists"; continue }
  $t = (Get-Content -Raw -LiteralPath $path) -replace "`r`n", "`n"
  Check ($t.Contains($m.from)) "$k : its text is found in $($m.file)"
  if ($m.from.Contains("`n")) { $multi++ }
}
Check ($multi -ge 1) "at least one lab row spans lines ($multi): the decode is proven on a real multi-line text"
if ($fail) { Write-Host "check-import-batch-lab-mutants: FAIL ($fail)"; exit 1 }
Write-Host 'check-import-batch-lab-mutants: PASS'
exit 0

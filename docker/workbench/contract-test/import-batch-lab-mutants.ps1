# import-batch-lab-mutants.ps1 - decodes the lab-* rows of import-batch-mutants.txt for run-import-batch-tests.ps1 (-Mutant) and for
# check-import-batch-lab-mutants.ps1 (the self-check). Dot-source it. A literal backslash-n (the two characters) in the text or replacement
# column is a newline, as in run-import-batch-mutants.ps1 (the unit rows). rw-v8-chores: the runner used to look for a REAL line break
# there, so a multi-line lab row was never found.
function ConvertFrom-LabMutantText([string]$Text) { return $Text.Replace('\n', "`n") }
function Read-LabMutants([string]$Path) {
  $rows = @{}
  foreach ($ln in (Get-Content $Path)) {
    if ($ln -match '^lab-') {
      $c = $ln -split "`t"
      $rows[$c[0]] = @{ file = $c[1]; from = (ConvertFrom-LabMutantText $c[2]); to = (ConvertFrom-LabMutantText $c[3]) }
    }
  }
  return $rows
}

# check-run-owner-slot.ps1 - rw-research-run-steer (review 2, R2): every lab runner in this OB1 tree that CREATEs the ob_app_memory role
# must run slot 780 (init-run-owner.sql) again once the role exists, because 780 grants run_started_by / run_owned_by /
# run_private_to_other to ob_app_memory only if the role is already there, and initdb runs it before the role exists; a service or
# workbench running as ob_app_memory then answers 42501 on every research / session read. Grep-derived: it walks every *.ps1 under OB1
# and passes a creator only when the file (a) calls Use-RunOwnerSlot or Use-ObWorkbenchRole (which calls it), (b) names the slot's
# file (init-run-owner.sql, as the rest-door lab's $namedSlots does), or (c) carries the line
#   # run-owner-slot: not-needed - <reason>     (a runner that never runs a service or the workbench as ob_app_memory)
# Exit 0 = every creator is covered; 1 = the uncovered runners are listed. No docker, no lease.
#   check-run-owner-slot.ps1 [-Root <OB1 dir>]
param([string]$Root = '')
$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) }
$create = 'CREATE\s+(ROLE|USER)\s+ob_app_memory'
$covered = 'Use-RunOwnerSlot|Use-ObWorkbenchRole|init-run-owner\.sql|run-owner-slot:\s*not-needed'
$files = Get-ChildItem -LiteralPath $Root -Recurse -Filter *.ps1 -File | Where-Object { $_.FullName -notmatch '[\/](node_modules|\.git)[\/]' }
$creators = @(); $bad = @()
foreach ($f in $files) {
  $t = [System.IO.File]::ReadAllText($f.FullName)
  if ($t -notmatch $create) { continue }
  $creators += $f.FullName
  # the helper and the role wrapper define the re-run; they are covered by construction
  if ($f.Name -in @('run-owner-slot.ps1', 'check-run-owner-slot.ps1')) { continue }
  if ($t -notmatch $covered) { $bad += $f.FullName.Substring($Root.Length).TrimStart('\', '/') }
}
Write-Host "check-run-owner-slot: $($creators.Count) runner(s) create ob_app_memory; $($bad.Count) without the slot-780 re-run"
foreach ($b in $bad) { Write-Host "  UNCOVERED  $b" }
if ($bad.Count -gt 0) { exit 1 }
Write-Host 'check-run-owner-slot: PASS'
exit 0

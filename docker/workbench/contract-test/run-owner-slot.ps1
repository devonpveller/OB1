# run-owner-slot.ps1 - rw-research-run-steer (slot 780): the grants of run_started_by / run_owned_by / run_private_to_other go to
# ob_workbench and ob_app_memory ONLY IF each role exists, and initdb runs the slot before ob_app_memory exists (the fresh-volume shape), so
# the slot runs again once the role exists - as production does (the restore runbook's re-apply list, before 450) and as the boundary
# slots 420 / 460 / 580 do in the same runners. Without it every research-service read (scopeOf, LISTED_FOR, steer, cancel) and every workbench
# card / session / jobs / timeline / coverage / credibility / room read answers 42501 permission denied. Dot-sourced by every lab runner that
# creates ob_app_memory, right after it does; uses the runner's Dk and Check. Skips when the chain has no slot 780 (a base, a partial chain).
#   Use-RunOwnerSlot <db container> <docker dir>
function Use-RunOwnerSlot([string]$Container, [string]$DockerDir) {
  $f = Join-Path $DockerDir 'init-run-owner.sql'
  if (-not (Test-Path -LiteralPath $f)) { return }
  $has = ((Dk exec $Container psql -U postgres -d openbrain -X -A -t -c "SELECT to_regprocedure('public.run_owned_by(uuid,text)') IS NOT NULL") | Out-String).Trim()
  if ($has -ne 't') { return }
  $null = Dk cp $f "${Container}:/tmp/i780.sql"
  $null = Dk exec $Container psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/i780.sql
  $rc = $script:rc
  $ok = ((Dk exec $Container psql -U postgres -d openbrain -X -A -t -c "SELECT has_function_privilege('ob_app_memory', 'public.run_owned_by(uuid,text)', 'EXECUTE')") | Out-String).Trim()
  Check ($rc -eq 0 -and $ok -eq 't') "[780] run again after ob_app_memory exists: ob_app_memory executes run_owned_by (exit $rc, $ok)"
}

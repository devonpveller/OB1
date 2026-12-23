# data-export-mutants.ps1 - mutation proofs for rwr-data-export: one mutant per guard or rule, each KILLED by a test in
# src/contracts/data_export_test.ts (no database, no Docker). Each mutant is applied to a COPY of src/, the unit test runs against
# the copy, and it must FAIL; the unmutated copy must PASS first. Exit 0 = every mutant killed.
#
#   powershell -NoProfile -File data-export-mutants.ps1 [-Evidence <file>]
#
# The mutants the unit test cannot see (the route's own-self rule, the 7-day default over a real clock, the SQL's behaviour) are killed by the
# lab cases named in the last column of test-plans/rwr-data-export.md (E1-E12, P0-P5), not here.
param([string]$Evidence = '', [string]$Only = '')
$ErrorActionPreference = 'Continue'
$wb = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'mutant-verdict.ps1')  # rw-mutant-runner-align: killed = non-zero AND a named failing test; a crash is a MUTANT ERROR
$src = Join-Path $wb 'src'
$mutants = @(
  @{ id = 'M1'; guard = 'the catalog lists every kind the acceptance names (saved items)'; file = 'data_export/catalog.ts'; find = 'kind: "saved_items", label'; repl = 'kind: "saved_items_x", label' },
  @{ id = 'M2'; guard = 'the file read filters on the owner'; file = 'data_export/jobs.ts'; find = 'WHERE j.id = $1 AND j.owner_sub = $2 AND j.state = ''ready'''; repl = 'WHERE j.id = $1 AND $2::text IS NOT NULL AND j.state = ''ready''' },
  @{ id = 'M3'; guard = 'the file read checks the expiry itself'; file = 'data_export/jobs.ts'; find = 'AND j.expires_at > now()`'; repl = '`' },
  @{ id = 'M4'; guard = 'the job read filters on the owner'; file = 'data_export/jobs.ts'; find = 'WHERE id = $1 AND owner_sub = $2`, [id, who.sub]))[0] ?? null;'; repl = 'WHERE id = $1 AND $2::text IS NOT NULL`, [id, who.sub]))[0] ?? null;' },
  @{ id = 'M5'; guard = 'scope private holds the private kinds only'; file = 'data_export/catalog.ts'; find = 'if (scope === "private" || scope === "shared") return kinds.filter((k) => k.scope === scope);'; repl = 'if (scope === "private" || scope === "shared") return kinds;' },
  @{ id = 'M6'; guard = 'a zip entry name cannot leave its folder'; file = 'data_export/zip.ts'; find = '!name.split("/").some((s) => s === ".." || s === "." || s === "");'; repl = 'true;' },
  @{ id = 'M7'; guard = 'every collector is keyed by the subject (settings)'; file = 'data_export/catalog.ts'; find = 'FROM public.user_settings WHERE owner_sub = $1 ORDER BY key`, [ctx.sub]);'; repl = 'FROM public.user_settings WHERE owner_sub = $1 ORDER BY key`, []);' },
  @{ id = 'M8'; guard = 'one export at a time per person'; file = 'data_export/jobs.ts'; find = 'if (busy.length) throw'; repl = 'if (false) throw' },
  @{ id = 'M9'; guard = 'the sweep deletes the bytes of an expired export'; file = 'data_export/jobs.ts'; find = 'DELETE FROM public.data_export_files f USING'; repl = 'SELECT 1 FROM public.data_export_files f, ' },
  @{ id = 'M10'; guard = 'the retention default is seven days'; file = 'data_export/jobs.ts'; find = 'n <= 30 ? n : 7;'; repl = 'n <= 30 ? n : 30;' },
  @{ id = 'M11'; guard = 'a scope is a registry key'; file = 'data_export/jobs.ts'; find = 'await requireRegistered(deps.registry, REGISTRY.dataExportScopes, b.scope);'; repl = '' },
  @{ id = 'M12'; guard = 'a user-shaped field in the body is refused'; file = 'contracts/schemas/data_export.ts'; find = '}).strict().openapi("DataExportCreate")'; repl = '}).openapi("DataExportCreate")' },
  @{ id = 'M13'; guard = 'a service key has no data exports'; file = 'middleware/identity.ts'; find = 'own-thoughts|saved|data-exports)'; repl = 'own-thoughts|saved)' },
  @{ id = 'M15'; guard = 'a lost race on the one-active-export index is the 409'; file = 'data_export/jobs.ts'; find = '=== "23505") throw new Conflict'; repl = '=== "00000") throw new Conflict' },
  @{ id = 'M16'; guard = 'the tables are not given to service_role (the shared login)'; file = '../init-data-export.sql'; find = 'TO ob_workbench USING (true)'; repl = 'TO service_role USING (true)' },
  @{ id = 'M17'; guard = 'row-level security is forced on the export tables'; file = '../init-data-export.sql'; find = 'FORCE ROW LEVEL SECURITY'; repl = 'ENABLE ROW LEVEL SECURITY' },
  @{ id = 'M18'; guard = 'one active export per person is a unique index'; file = '../init-data-export.sql'; find = 'CREATE UNIQUE INDEX IF NOT EXISTS uq_data_export_jobs_active'; repl = 'CREATE INDEX IF NOT EXISTS uq_data_export_jobs_active' },
  @{ id = 'M14'; guard = 'the migration refuses without slot 480'; file = '../init-data-export.sql'; find = 'ERRCODE = ''55000'''; repl = 'ERRCODE = ''00000''' }
)
if ($Only) { $wantIds = @($Only -split ',' | ForEach-Object { $_.Trim() }); $mutants = @($mutants | Where-Object { $wantIds -contains $_.id }) }
Assert-MutantsSelected @($mutants).Count 'data-export-mutants.ps1'  # an empty list or a filter that keeps none judges nothing: refused before the baseline
$out = @(); $survived = 0
function Run-Unit([string]$tree) {
  Push-Location (Join-Path $tree 'workbench')
  try { $d = Invoke-DenoJunit (Get-Command deno).Source (Get-Location).Path @('--allow-read', '--allow-env', '--allow-net', 'src/contracts/data_export_test.ts'); return @{ rc = $d.rc; out = $d.out; timedOut = $d.timedOut; report = $d.report } } finally { Pop-Location }
}
function Copy-Tree([string]$to) {
  New-Item -ItemType Directory -Force (Join-Path $to 'workbench') | Out-Null
  Copy-Item -Recurse -Force $src (Join-Path $to 'workbench\src')
  foreach ($f in 'deno.json', 'deno.lock') { Copy-Item (Join-Path $wb $f) (Join-Path $to "workbench\$f") -ErrorAction SilentlyContinue }
  foreach ($f in 'init-data-export.sql', 'revert-data-export.sql', 'check-data-export.sql', 'docker-compose.yml') { Copy-Item (Join-Path (Split-Path -Parent $wb) $f) (Join-Path $to $f) }
}
$base = Join-Path $env:TEMP "dx-mutants-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
Copy-Tree $base
$r = Run-Unit $base
$bp = Get-BaselineProblem $r.rc $r.timedOut $r.report
$line = "BASE: unmutated unit test " + $(if ($null -eq $bp) { "PASSES ($($r.report.ran) tests ran)" } else { "REFUSED: $bp (the proof is void)" })
Write-Host $line; $out += $line
if ($bp) { Remove-Item -Recurse -Force $base -ErrorAction SilentlyContinue; Write-Host 'no mutant is judged on a tree that is not green'; exit 2 }
$baselineRan = $r.report.ran; $baselineInc = $r.report.incomplete
Remove-Item -Recurse -Force $base -ErrorAction SilentlyContinue
foreach ($m in $mutants) {
  $d = Join-Path $env:TEMP "dx-mutant-$($m.id)-$([guid]::NewGuid().ToString('N').Substring(0, 6))"
  Copy-Tree $d
  $target = Join-Path (Join-Path $d 'workbench\src') $m.file
  if ($m.file.StartsWith('../')) { $target = Join-Path $d ($m.file.Substring(3)) }
  $text = [System.IO.File]::ReadAllText($target)
  if (-not $text.Contains($m.find)) { $line = "$($m.id): STALE MUTANT: the text to replace was NOT FOUND in $($m.file) (nothing was mutated, so nothing is proven; the mutant's find text needs fixing: a counted problem, the run fails)"; Write-Host $line; $out += $line; $survived++; Remove-Item -Recurse -Force $d; continue }
  [System.IO.File]::WriteAllText($target, $text.Replace($m.find, $m.repl))
  $r = Run-Unit $d
  $killedBy = if ($r.report) { (@($r.report.failed) | Select-Object -First 2) -join ' | ' } else { '' }
  $vd = [pscustomobject]@{ Kind = (Get-MutantJudgement $r.rc $r.timedOut $r.report $baselineRan "" $baselineInc); Clean = $r.out; Failed = @($(if ($r.report) { $r.report.failed })) }
  if ($vd.Kind -eq 'killed') { $line = "$($m.id) KILLED  [$($m.guard)]  by: $killedBy" }
  elseif ($vd.Kind -eq 'survived') { $line = "$($m.id) SURVIVED [$($m.guard)]"; $survived++ }
  else { $line = "$($m.id) MUTANT ERROR [$($m.guard)] the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline (exit $($r.rc), report $(if ($r.report) { "ran $($r.report.ran), failed $(@($r.report.failed).Count), unfinished $($r.report.incomplete)" } else { 'missing' })); this is not a kill: $(($vd.Clean -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 3) -join ' || ')"; $survived++ }
  Write-Host $line; $out += $line
  Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
}
$summary = "mutants: $($mutants.Count); survived or stale: $survived"
Write-Host $summary; $out += $summary
if ($Evidence) { New-Item -ItemType Directory -Force (Split-Path -Parent $Evidence) | Out-Null; [System.IO.File]::WriteAllText($Evidence, ($out -join "`n") + "`n", (New-Object System.Text.UTF8Encoding $false)) }
exit $(if ($survived) { 1 } else { 0 })

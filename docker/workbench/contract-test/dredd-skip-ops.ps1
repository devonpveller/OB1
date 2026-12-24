# rw-lab-scan-drift: the ONE list of operations dredd-hooks.js skips, dot-sourced by run-contract-tests.ps1 and run-references-tests.ps1 so the
# two runners' expected-transaction counts cannot drift apart (the references runner had lost 11 entries). A new hook skip is added HERE and only here.
# Dot-sourced for $skipOps. Each entry is a path pattern and, when only some of its operations are skipped, their methods.
$skipOps = @(
  @{ re = '/sessions/\{id\}/(steer|cancel)$' },
  @{ re = '/cleanup/(sources/\{id\}/(sever|erase)|process-all|tombstones/\{id\}/lift|actions/\{id\})$' },
  @{ re = '/cleanup/suggestions/\{id\}$' },  # rwr-cleanup-scan: GET /cleanup/suggestions/{id} (SUGGESTION_BY_ID in dredd-hooks.js)
  @{ re = '/cleanup/dismissals/\{id\}$' },  # rwr-cleanup: DELETE /cleanup/dismissals/{id} (DISMISSAL_BY_ID in dredd-hooks.js)
  @{ re = '/private/(claims|jobs)/\{id\}$' },  # rw-owner-private-view: the owner-only by-id reads (PRIVATE_BY_ID)
  @{ re = '/research/runs/\{id\}/document$' },  # rwr-research-runs: POST .../document writes a vault file the lab does not mount (RUN_DOCUMENT in dredd-hooks.js)
  @{ re = '/documents/pending-refs/\{id\}(/place)?$' },  # rwr-doc-toplace-api: DELETE and POST .../place by id (PENDING_BY_ID in dredd-hooks.js)
  @{ re = '/cast/voices/\{id\}/sample$' },  # rwr-voices: the voice sample needs openbrain-podcast (isSampleSkipped in dredd-hooks.js)
  @{ re = '^/workbench/research(/preview)?$' },  # rwr-research-start-api (isResearchStart in dredd-hooks.js)
  @{ re = '/saved/\{id\}$' },  # rwr-saved: PATCH and DELETE /saved/{id} (SAVED_BY_ID in dredd-hooks.js)
  @{ re = '/data-exports/\{id\}(/file)?$' },  # rwr-data-export: GET /data-exports/{id} and /{id}/file (EXPORT_BY_ID in dredd-hooks.js)
  @{ re = '/flags/\{id\}$' },  # rwr-flags-api: GET and PATCH /flags/{id} (FLAG_BY_ID)
  @{ re = '/gaps/research$' }, @{ re = '/gaps/\{id\}$' }, @{ re = '/gaps$'; methods = @('post') },  # rwr-doc-gaps-api: only the list GET is run (isGapSkipped in dredd-hooks.js)
  @{ re = '/items/\{position\}/override/(accept|decline)$' }  # rw-import-admin-override: the uploader's answer needs an administrator's request, which this header-mode workbench cannot seed; run-import-batch-tests.ps1 step 5e2 checks both on a sign-in workbench (BATCH_OVERRIDE in dredd-hooks.js)
)

# rw-flag-once landing: the SECOND list - transactions of an operation that is run, which dredd-hooks.js skips on purpose. Each entry: method, path pattern, the
# documented status the hook skips. A new hook skip of one answer is added HERE (the hook is dredd-hooks.js; this file is the one place the runners count from).
$skipTransactions = @(
  @{ method = 'post'; re = '/flags$'; code = '200'; why = 'POST /flags 200 (the person''s own open flag was there before) can only be true after the 201 one; isFlagAlready in dredd-hooks.js' }
)
# Expected Dredd summary of a whole-document run (no --only): documented 2xx/501 answers of the operations the hooks run, minus the transactions they skip on purpose.
# Skipped = every other transaction (non-2xx answers, skipped operations, skipped answers): Dredd's own "N skipped" must equal it, so a hook that skips one more goes red.
function Get-DreddExpected($Doc) {
  $pass = 0; $total = 0; $ops = 0; $opsSkipped = 0
  foreach ($p in $Doc.paths.PSObject.Properties) {
    foreach ($op in $p.Value.PSObject.Properties) {
      $ops++; $codes = @($op.Value.responses.PSObject.Properties.Name); $total += $codes.Count
      $skip = $false
      foreach ($e in $skipOps) { if ($p.Name -match $e.re -and (-not $e.methods -or $e.methods -contains $op.Name)) { $skip = $true } }
      if ($skip) { $opsSkipped++; continue }
      foreach ($c in $codes) {
        if ($c -notmatch '^2\d\d$' -and $c -ne '501') { continue }
        $on = $false; foreach ($t in $skipTransactions) { if ($op.Name -eq $t.method -and $p.Name -match $t.re -and $c -eq $t.code) { $on = $true } }
        if (-not $on) { $pass++ }
      }
    }
  }
  [pscustomobject]@{ Passing = $pass; Skipped = $total - $pass; Total = $total; Ops = $ops; OpsSkipped = $opsSkipped }
}
# True only when Dredd's own summary line says exactly the expected passing, skipped and total, with no failure and no error.
function Test-DreddSummary($Match, $Expected) {
  $Match.Success -and $Match.Groups[2].Value -eq '0' -and $Match.Groups[3].Value -eq '0' -and [int]$Match.Groups[1].Value -eq $Expected.Passing -and [int]$Match.Groups[4].Value -eq $Expected.Skipped -and [int]$Match.Groups[5].Value -eq $Expected.Total
}

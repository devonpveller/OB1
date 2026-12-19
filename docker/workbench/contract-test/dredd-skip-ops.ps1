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

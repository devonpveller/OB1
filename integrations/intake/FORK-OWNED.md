# FORK-OWNED: what this fork owns for intake

Operator decision D23 (2026-10-15): intake lives in OB1 on the condition that upstream OB1
(NateBJones-Projects/OB1) can never overwrite or collide with it. On 2026-10-15 upstream/main
had no `intake` path, file, schema or role and no `docker/` directory at all.

Everything intake adds is namespaced:

| What | Name |
|---|---|
| code | `integrations/intake/` (this directory) |
| I2 screening library | `intake/{pipeline,envelope,revisions,cdr,htmlscan,invisible,rules,result,limits,deadline}.py`, the rules file `intake/rules.toml`, `requirements.txt` / `requirements-dev.txt` (hash-pinned), `tests/fixtures/` (corpus snapshots), `tests/adversarial.py` (bound-test generators) - all inside the path below |
| I3 classifier stage | `intake/classifier.py`, the classifier settings in `intake/config.py`, `tools/fetch_classifier.py`, `requirements-classifier.txt`, `tests/fixtures/classifier_eval.json` and `classifier_corpus_scores.json` (the frozen eval fixtures), `tests/test_classifier*.py`, `tests/classifier_support.py`, `tests/adversarial_i3.py`, `tests/adversarial_r3.py`, `.gitignore` (the fetched model under `models/` is never committed) - all inside the path below |
| I4 second opinion, D2, purge, stats | `intake/{d2,second_opinion,fence,purge,stats}.py`, the second-opinion settings in `intake/config.py`, `transport/` (the one HTTP module), `tests/test_{d2,second_opinion,purge_stats,i4_carryins,i4_round2,i4_round3}.py`, `tests/db/run_i4_db_tests.py` - all inside the path below |
| I5 service and container | `intake_service/` (the HTTP service, worker pool, store, loops, relay), `Dockerfile`, `.dockerignore`, `requirements-container.txt` (hash-pinned Linux wheel set), `tests/test_service_*.py`, `tests/service_support.py`, `tests/service_memory.py`, `tests/e2e/` - all inside the path below; and in `docker/docker-compose.yml` the services `openbrain-intake`, `openbrain-intake-dbrelay`, `openbrain-intake-llmrelay` and `openbrain-intake-callrelay` (profile `intake`), the network `intake-net`, the external network reference `intake-callers` (`search_intake-callers`, owned by ai-stack's search plane; intake-gate-relay), and `docker/intake.env.example` (identifiers below) |
| connector kit (security plan step 2) | `integrations/connectors/` (the whole directory: `connector_kit/` - the connector contract, envelope builder, provenance, intake client and the test kit; `reference/` - the reference connector; `connector_tests/`; `roundtrip/`; `README.md`). It adds no SQL, schema, role, column or compose service |
| migration | `integrations/intake/sql/init-intake.sql`, revert `sql/revert-intake.sql`, mounted as `220-init-intake.sql` by `docker/docker-compose.yml` and `docker/docker-compose.preview.yml` (the whole `220-` initdb slot is ours) |
| SQL schema | `intake` (`intake.raw_items`, `intake.items`, `intake.discards`, `intake.migration_ledger`, `intake.enforce_screen_verdict_authority()`) |
| DB role | `intake` (no members, a member of nothing) |
| database setting | `intake.backfill_done_at` (the one-shot backfill record; survives a revert on purpose) |
| columns on upstream tables | `public.sources.screen_verdict`, `public.sources.intake_item_id`, `public.thoughts.screen_verdict`, `public.thoughts.intake_item_id` (added `IF NOT EXISTS` by the migration) |
| constraints, triggers, policies, indexes | `sources_screen_verdict_check`, `thoughts_screen_verdict_check`, `sources_intake_item_id_fkey`, `thoughts_intake_item_id_fkey`, `zzz_intake_screen_verdict_authority` (AFTER ROW, both tables), `thoughts_intake_label_select`, `thoughts_intake_label_update`, `idx_sources_intake_item_id`, `idx_thoughts_intake_item_id` |
| privileges on upstream tables | TRIGGER and REFERENCES on `sources`/`thoughts` are revoked from every non-owner (recorded in `intake.migration_ledger`, restored by the revert) |

## The check

`tools/check_fork_owned.py` reads the block below and FAILS (exit 1) when an upstream change
touches a listed path, or adds or removes a line naming a listed identifier (in any letter
case: unquoted SQL identifiers fold) or matching a listed pattern, in any file. Exit 2 means
it could not check, and is a failure too.

- Before merging upstream into the fork:
  `python integrations/intake/tools/check_fork_owned.py --upstream upstream/main`
- On every OB1 gitlink bump in ai-stack, the pre-commit gate `ob1-fork-owned`
  (`scripts/checks/check-ob1-fork-owned.ps1`) runs `--range <old pin>..<new pin>`, which checks
  what each merge commit's upstream parent brought in, plus this directory's unit tests.

A hit is not an automatic "no": it means a human reviews the upstream change against this list.
Once reviewed, add `reviewed-upstream: <full sha of the upstream parent>` to the block and
commit it; that merge is then accepted. There is no flag that skips the check.

Adding to what intake owns? Add it to the table AND the block in the same commit.

```fork-owned
# paths (a directory ends in "/"); path-glob is an fnmatch over the repo path
path: integrations/intake/
# the connector kit (security plan step 2): connectors build on it, intake is their only sink
path: integrations/connectors/
# the initdb slot our migration is mounted at - an upstream file or mount there collides
path-glob: docker/220-*
pattern: docker-entrypoint-initdb\.d/220-

# names intake adds - any added/removed line naming one, in any file, in any letter case
identifier: screen_verdict
identifier: intake_item_id
identifier: init-intake.sql
identifier: revert-intake.sql
identifier: zzz_intake_screen_verdict_authority
identifier: thoughts_intake_label_select
identifier: thoughts_intake_label_update
identifier: backfill_done_at
# intake I5: the compose services and network (docker/docker-compose.yml)
identifier: openbrain-intake
identifier: intake-net
# intake-gate-relay: the callers' network (the search plane owns it; this file joins it)
identifier: intake-callers

# the schema and the role: the bare word "intake" is ordinary English, so only SQL forms count
pattern: \bintake\."?[a-z_]
pattern: "intake"\.
pattern: \bSCHEMA\s+(IF\s+(NOT\s+)?EXISTS\s+)?"?intake"?\b
pattern: \bROLE\s+(IF\s+(NOT\s+)?EXISTS\s+)?"?intake"?\b
pattern: \b(TO|FROM)\s+"?intake"?(\s*(;|,|$)|\s+WITH\b)
pattern: \bGRANT\s+"?intake"?\s*(,|\bTO\b)
pattern: \bREVOKE\s+"?intake"?\s*(,|\bFROM\b)
pattern: \bOWNED\s+BY\s+"?intake"?\b
pattern: \bAUTHORIZATION\s+"?intake"?\b
# rw-p5a-intake (2026-11-02): reviewed. Not upstream - the fork's own work/rw-p5a-intake, merged onto development as
# work/rw-p5a-intake-int (the merge's second parent). The hit is metadata.intake.fetched_by in the workbench's intake panel
# test: the held source's provenance key, not the intake schema, role or service; nothing of the list above changes.
reviewed-upstream: e90f78649567389b6804690b7158a0ce33be76a6
# rw-p5a-intake round 4 (2026-11-02): reviewed. Not upstream either - the same fork branch (round 4, 63fd32f) merged
# onto a8b65b9 (rw-p8a2-cleanup landed) as work/rw-p5a-intake-int2. The hits are the same metadata.intake.fetched_by
# test line and this file's own round-3 entry above; nothing of the list above changes.
reviewed-upstream: 63fd32f338f417e3c2200fbc83c84ef6b8f22339
# rw-mcp-identity round 4 (2026-11-08): reviewed. Not upstream - the fork's own work/rw-inlet-owner (PD1 final, 54e34e4)
# merged into work/rw-mcp-identity as the merge's second parent. The one hit is init-inlet-owner.sql's pg_temp.io_code_name
# list of code-like column NAMES its sweep skips (screen_verdict among them): a read-only name match, the same hit
# rw-inlet-stamp reviewed; not the intake schema, role or service; nothing of the list above changes.
# rw-inlet-stamp round 4 (2026-11-08): reviewed. Not upstream - the fork's own work/rw-inlet-owner (PD1 final, 54e34e4)
# merged into work/rw-inlet-stamp as the merge's second parent. The hit is init-inlet-owner.sql's pg_temp.io_code_name list
# of code-like column NAMES its sweep skips (screen_verdict among them): a read-only name match, not the intake schema,
# role or service; nothing of the list above changes.
reviewed-upstream: 54e34e4eed076f13e52d647a9051f19bb30b359b
# rw-inlet-stamp round 5 (2026-11-08): reviewed. Not upstream - the fork's own work/rw-inlet-stamp (PD2, 1d78973) merged onto
# work/rw-mcp-identity as work/rw-inlet-stamp-int (the merge's second parent). The hits are this file's own review entries
# above (PD2's round-4 note naming screen_verdict); nothing of the list above changes.
reviewed-upstream: 1d78973e021e7280108b50897590dc2d3b47890c
# rw-rest-door-auth round 6 (2026-11-20): reviewed. Not upstream - the fork's own work/rw-inlet-stamp-int (5566c18:
# development's pin, 440 + 470 + mcp-identity) merged into work/rw-rest-door-auth-int2 as the merge's second parent. The hits
# are init-inlet-owner.sql's io_code_name list (screen_verdict, the read-only name match reviewed above) and this file's own
# review entries; nothing of the list above changes.
reviewed-upstream: 5566c18355140fad0e058874187ca09d8b662ed0
# rw-rest-door-auth int3 (2026-11-21): reviewed. Not upstream - the fork's own work/rw-rest-door-auth-int2 (fc4bc78) merged
# onto work/rw-owner-private-view-int3 (b22befd) as work/rw-rest-door-auth-int3 (the merge's second parent). The hits are
# this file's own round-6 review entry above (naming screen_verdict); nothing of the list above changes.
reviewed-upstream: fc4bc786878007911c7bb11c54132d39311b145f
# rw-wiki-guarded-pages stack layer 1 (2026-11-22): reviewed. Not upstream - the fork's own work/rw-wiki-guarded-pages (b44c4ea)
# merged onto development pin 58bbc30 (the merge's second parent). The hit is run-wiki-guarded-lab.ps1, a lab fixture INSERT
# that names screen_verdict as a column of idea_thought_archive (read-only name match); nothing of the list above changes.
reviewed-upstream: b44c4ea0f2d9c47858eefb6df382ebe97ba80502
# rw-wiki-guarded-pages-r2 int2 (2026-11-22): reviewed. Not upstream - the fork's own work/rw-wiki-guarded-pages-r2 (defeb8a)
# merged onto development pin 6008fd5 (the merge's second parent). The hits are the same lab fixture INSERT naming
# screen_verdict in run-wiki-guarded-lab.ps1 (round 1's, already reviewed as b44c4ea; defeb8a's own diff names no
# screen_verdict) and this file's own b44c4ea entry; nothing of the list above changes.
reviewed-upstream: defeb8a02c439af9c8c73b6c4f3ac8387e028ae2
# rwr-upload-sessions in the V4 integration (2026-11-30): 6 hits from merge 53aba9bd (5 deps.intake.fileType/target/insertJob/run
# in src/uploads/sessions.ts, 1 metadata.intake.upload in uploads_integration_test.ts) are JS property / metadata-key matches, not
# the intake schema, roles or paths listed above. Accepted by the V4 integrator and confirmed by an independent reviewer
# (reviews/v4-int-gate-edits-review1.md, plan store); operator sign-off pending.
reviewed-upstream: 33c07f4774ff8b7fc672fd6f2d72ab04c9874e9a
# rw-db-query-timeout in the V16 integration (2026-12-26): 2 hits from merge 15f3d32d: query-timing-measure.ts names the
# string "intake.chunkRows(50)" (a label of a timed JS call, IR.chunkRows) and src/db/outcome_test.ts reads a local variable
# `intake.match(...)` (the text of a source file called intake). Both are JS names in the fork's own work/rw-db-query-timeout
# (877787b5), not the intake schema, role, service or path listed above; nothing of the list above changes. Accepted by the V16
# integrator; independent testers follow.
reviewed-upstream: 877787b5be0b917a5b8f6b9218b5a652dc55541d
# rw-own-runs-complete (2026-12-27): reviewed by the item's developer, to be confirmed by its tester / reviewer. Not upstream -
# the fork's own work/rw-leads-one-source (846c52c7) merged into work/rw-own-runs-complete (the merge's second parent). Its 3
# hits are all this file and the V16 integrator's review note just above (the path, and two of its lines), which that branch
# carries from the other of the two merge bases; nothing of the list above changes.
reviewed-upstream: 846c52c72bbd244a02ed06e09c2e76419930aee5
```

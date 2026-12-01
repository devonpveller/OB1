-- ============================================================
-- Slot 668: an index for the withheld-claim lookup (research-workbench rw-withheld-archive-idx; continues
-- rw-withheld-owner-view, slot 660, and the review of rw-570-derived-question-guard, FU1).
-- A FORWARD migration on top of slot 570 (it reads 570's archive table) and 660 (whose function it serves). No function body
-- changes: 660's, 665's and 667's definitions stay byte for byte.
--   * THE COST. private_report_claims_withheld_of(sub) (slot 660, init-private-report-claims-withheld.sql) joins a subject's
--     private-report claim links to the archive on  a.action = 'x' AND a.restored_at IS NULL AND a.ref = pc.claim_id::text.
--     The archive's only index is idx_private_report_claims_archive_batch (batch, restored_at) (slot 570), which serves none of
--     that, so every call scanned the whole archive. Every own-sentence check (a note, a structured note, and slot 667's
--     derived hand-back) pays it.
--   * THE CHANGE. One partial index, the predicate the join already carries:
--         idx_private_report_claims_archive_withheld ON public.private_report_claims_archive (ref)
--         WHERE action = 'x' AND restored_at IS NULL
--     It holds only the live withheld rows, so it is small and costs the archive's writers (570 / 575 re-runs; nothing at
--     runtime) nothing worth naming. No row, column or function changes: what is refused and what is allowed is exactly what
--     it was.
-- BUILD SAFETY: CREATE INDEX CONCURRENTLY. A plain CREATE INDEX takes a SHARE lock on the archive for the whole build
-- (writers blocked; short at 42k rows, but it grows with the archive and nothing here needs it). CONCURRENTLY takes only
-- SHARE UPDATE EXCLUSIVE, so reads and writes go on; the price is that it cannot run inside a transaction block, so this
-- file has no BEGIN / COMMIT: psql -f (and initdb, which runs each .sql with psql -f) sends each statement on its own. A
-- build that aborts leaves an INVALID index behind; the statement below drops an invalid one and builds again, so a re-run
-- repairs it (the check reports it). lock_timeout 10s bounds the wait for the brief locks it does take.
-- Re-runnable: a second run finds the valid index and does nothing. Fresh volume: initdb runs it after 570 / 660 (668 sorts
-- after both, and after 667). Live: psql -f AFTER 570 and 660, no window needed (no data moves). Revert:
-- revert-private-report-claims-withheld-idx.sql (drops the index, nothing else). Check:
-- check-private-report-claims-withheld-idx.sql.
-- ============================================================
\set ON_ERROR_STOP on
SET lock_timeout = '10s';
SET client_min_messages = notice;

DO $$
BEGIN
    IF to_regclass('public.private_report_claims_archive') IS NULL THEN
        RAISE EXCEPTION 'private report claims withheld idx: refused, nothing changed - slot 570 (init-private-report-claims.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

-- an INVALID index of this name (an aborted CONCURRENTLY build) or one that is not this slot's index (another definition) is
-- dropped so the build below makes the right one; a valid correct one is left alone
SELECT format('DROP INDEX CONCURRENTLY public.%I', c.relname)
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'idx_private_report_claims_archive_withheld'
   AND (NOT i.indisvalid OR NOT i.indisready
        OR pg_get_indexdef(i.indexrelid) <> 'CREATE INDEX idx_private_report_claims_archive_withheld ON public.private_report_claims_archive USING btree (ref) WHERE ((action = ''x''::text) AND (restored_at IS NULL))')
\gexec

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_private_report_claims_archive_withheld
    ON public.private_report_claims_archive (ref) WHERE action = 'x' AND restored_at IS NULL;

COMMENT ON INDEX public.idx_private_report_claims_archive_withheld IS
  'rw-withheld-archive-idx (slot 668): the live withheld rows of the claims archive by claim id - serves private_report_claims_withheld_of (slot 660). Revert: revert-private-report-claims-withheld-idx.sql.';
DO $$
BEGIN
    RAISE NOTICE 'private report claims withheld idx: % live withheld row(s) indexed (of % archive row(s))',
        (SELECT count(*) FROM public.private_report_claims_archive WHERE action = 'x' AND restored_at IS NULL),
        (SELECT count(*) FROM public.private_report_claims_archive);
END $$;

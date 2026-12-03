-- ============================================================
-- Revert of slot 668 (init-private-report-claims-withheld-idx.sql, research-workbench rw-withheld-archive-idx).
-- Drops the index and nothing else: no row, column or function is touched, so 570's, 575's, 660's, 665's and 667's checks are
-- unchanged (the own-sentence check is slower again, never different). DROP INDEX CONCURRENTLY, as the forward built it, so
-- no lock beyond SHARE UPDATE EXCLUSIVE; it cannot run in a transaction block, so no BEGIN / COMMIT here. A second run is a
-- no-op. Revert order: any (it depends on nothing).
-- ============================================================
\set ON_ERROR_STOP on
SET lock_timeout = '10s';
SET client_min_messages = notice;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_private_report_claims_archive_withheld;
DO $$
BEGIN
    RAISE NOTICE 'private report claims withheld idx revert: the index is %', CASE WHEN to_regclass('public.idx_private_report_claims_archive_withheld') IS NULL THEN 'gone' ELSE 'STILL THERE' END;
END $$;

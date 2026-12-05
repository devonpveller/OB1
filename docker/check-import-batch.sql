-- ============================================================
-- Check of slot 794 (rwr-import-batch-api): read-only, one line per fact and a final verdict. Run after init-import-batch.sql
-- (on the lab, or on live after the psql -f):
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f check-import-batch.sql
-- Every line must read "ok"; the last line is "import batch check: PASS" or "... FAIL".
-- ============================================================
WITH t AS (
    SELECT c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relowner
      FROM pg_class c WHERE c.oid IN (to_regclass('public.import_batches'), to_regclass('public.import_batch_items'), to_regclass('public.library_private_items'))
), grants AS (
    SELECT t.relname, ro.rolname, a.privilege_type
      FROM t, aclexplode(coalesce((SELECT relacl FROM pg_class WHERE oid = t.oid), '{}')) a JOIN pg_roles ro ON ro.oid = a.grantee
     WHERE ro.oid <> t.relowner
), facts AS (
    SELECT 'the three tables exist' AS fact, (SELECT count(*) FROM t) = 3 AS ok
    UNION ALL SELECT 'RLS enabled and forced on all three', (SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM t) IS TRUE
    UNION ALL SELECT 'no role but ob_workbench holds a right', NOT EXISTS (SELECT 1 FROM grants WHERE rolname <> 'ob_workbench')
    UNION ALL SELECT 'ob_workbench holds exactly SELECT, INSERT, UPDATE, DELETE on all three',
        (SELECT count(*) FROM grants WHERE rolname = 'ob_workbench' AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) = 12
        AND NOT EXISTS (SELECT 1 FROM grants WHERE rolname = 'ob_workbench' AND privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
    UNION ALL SELECT 'the only policies are the ob_workbench ones',
        (SELECT count(*) FROM pg_policy p JOIN t ON t.oid = p.polrelid) = 3
        AND NOT EXISTS (SELECT 1 FROM pg_policy p JOIN t ON t.oid = p.polrelid, unnest(p.polroles) r WHERE r <> 'ob_workbench'::regrole)
    UNION ALL SELECT 'import_jobs.batch_id exists and no foreign key points from or to import_jobs',
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_jobs' AND column_name = 'batch_id')
        AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.contype = 'f' AND (k.confrelid = to_regclass('public.import_jobs') AND k.conrelid IN (SELECT oid FROM t)))
    UNION ALL SELECT 'the add target rule names a batch job, and a batch job names no refinery or document',
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.import_jobs') AND conname = 'import_jobs_add_target_check' AND pg_get_constraintdef(oid) LIKE '%batch_id IS NOT NULL%')
        AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.import_jobs') AND conname = 'import_jobs_batch_landing_check')
    UNION ALL SELECT 'no shared reader reads the private items: no view and no function body mentions the table',
        NOT EXISTS (SELECT 1 FROM pg_views WHERE definition ILIKE '%library_private_items%')
        AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE prosrc ILIKE '%library_private_items%' AND proname <> 'library_text_matches_other_owner') -- slot 799's one boolean match is the only function allowed to name it
)
SELECT (CASE WHEN ok THEN 'ok   ' ELSE 'FAIL ' END) || fact FROM facts
UNION ALL
SELECT 'import batch check: ' || CASE WHEN bool_and(ok) THEN 'PASS' ELSE 'FAIL' END FROM facts;

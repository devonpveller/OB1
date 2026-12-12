-- ============================================================
-- Revert of init-jobs-owner-scope.sql (rw-jobs-owner-scope, slot 804): puts import_jobs and import_job_payloads back as slots 360 and
-- init-grants.sql left them: every right to service_role, no direct right to ob_workbench, no policy of slot 804's, import_jobs without
-- row level security, import_job_payloads enabled (not forced) with its service_role policy, no table comment.
-- No row of either table is read or changed, and no other table, role or grant is touched. Re-runnable.
-- Only the privileges the slot took away are given back (the default shape); a hand-made grant to some other role, if the live
-- database had one, is not restored: keep the live \dp of both tables from before the init.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-jobs-owner-scope.sql
-- Order: put the previous workbench image back FIRST (the new one reads the jobs list by the owner rule; the previous one still works
-- under ob_workbench), then this file. One transaction, lock_timeout 10s.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regclass('public.import_jobs') IS NULL OR to_regclass('public.import_job_payloads') IS NULL THEN
        RAISE NOTICE 'jobs owner scope revert: the two tables do not exist, nothing to do';
        RETURN;
    END IF;
    DROP POLICY IF EXISTS import_jobs_workbench ON public.import_jobs;
    DROP POLICY IF EXISTS import_job_payloads_workbench ON public.import_job_payloads;
    ALTER TABLE public.import_jobs NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE public.import_jobs DISABLE ROW LEVEL SECURITY;
    ALTER TABLE public.import_job_payloads NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE public.import_job_payloads ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS import_job_payloads_service_role_all ON public.import_job_payloads;
    CREATE POLICY import_job_payloads_service_role_all ON public.import_job_payloads FOR ALL TO service_role USING (true) WITH CHECK (true);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        REVOKE ALL ON public.import_jobs, public.import_job_payloads FROM ob_workbench;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT ALL ON public.import_jobs, public.import_job_payloads TO service_role;
    END IF;
    COMMENT ON TABLE public.import_jobs IS NULL;
    COMMENT ON TABLE public.import_job_payloads IS NULL;
END $$;
COMMIT;
NOTIFY pgrst, 'reload schema';

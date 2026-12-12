-- ============================================================
-- The import job rows and the stored file bytes are the workbench's alone (research-workbench-redesign rw-jobs-owner-scope,
-- review 1 F1 of rwr-import-batch-api). Slot 804, after 799 (init-file-score) and before 806.
--
-- Why: import_jobs holds an upload's link (url), file name and state, and import_job_payloads holds a FAILED file's bytes (kept so
-- Retry can run). Both were created before the workbench had its own login role, so slot 360 and init-grants.sql's default privileges
-- left them to service_role, and ob_app_memory (which the workbench's ob_workbench is a member of) reaches them through the
-- membership too. An only-me upload's link, name and bytes were therefore readable through PostgREST's service role and every
-- other login that is a service_role member. Slot 794 closed the same door on its own three tables; this closes it on these two.
--
-- What this file does, and only this, on public.import_jobs and public.import_job_payloads:
--   * ENABLE and FORCE row level security on both (import_jobs had none; import_job_payloads had it enabled, not forced);
--   * ONE policy per table, for ob_workbench, USING (true) WITH CHECK (true) - exactly slot 794's shape (one login role serves every
--     person, so there is nothing for a policy to key on: the owner scoping is the workbench's SQL, importRows' MINE rule). The old
--     import_job_payloads_service_role_all policy is dropped (nothing may use it once service_role holds no right);
--   * a DIRECT grant of SELECT, INSERT, UPDATE, DELETE to ob_workbench, made BEFORE the revoke (ob_workbench held these rights only by
--     inheriting service_role's);
--   * every other non-owner, non-superuser grantee revoked, PUBLIC included: service_role, anon, ob_app_memory (a direct grant) and
--     any other, by the same DO-block loop as slot 794. service_role's loss also closes the path ob_app_memory had by membership.
--   * a table comment on each.
-- No table, column, function, role or row is created, changed or read.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-jobs-owner-scope.sql
-- Refused (nothing changed) unless 480 (ob_workbench) and 360 (import_jobs.mode, import_job_payloads) are applied. Idempotent. One
-- transaction, lock_timeout 10s: ENABLE/FORCE RLS and the grants take a short ACCESS EXCLUSIVE lock on each table and scan
-- nothing (catalog changes only), but the staged-job runner and uploads write these tables, so run it with the workbench's writers
-- quiet; a held lock fails the migration rather than blocking the workbench. Live: a fresh DB backup, \dp of both tables kept, psql -f
-- BEFORE the new workbench image, then check-jobs-owner-scope.sql (read-only). Revert: revert-jobs-owner-scope.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'jobs owner scope: slot 480 (init-owner-private-view.sql, the ob_workbench role) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regclass('public.import_jobs') IS NULL OR to_regclass('public.import_job_payloads') IS NULL
       OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_jobs' AND column_name = 'mode') THEN
        RAISE EXCEPTION 'jobs owner scope: slot 360 (init-intake-queue.sql, import_jobs.mode and import_job_payloads) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

-- the direct grant FIRST: ob_workbench must never be without a right the workbench uses
GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_jobs, public.import_job_payloads TO ob_workbench;

ALTER TABLE public.import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.import_job_payloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_job_payloads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS import_job_payloads_service_role_all ON public.import_job_payloads;
DROP POLICY IF EXISTS import_jobs_workbench ON public.import_jobs;
CREATE POLICY import_jobs_workbench ON public.import_jobs FOR ALL TO ob_workbench USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS import_job_payloads_workbench ON public.import_job_payloads;
CREATE POLICY import_job_payloads_workbench ON public.import_job_payloads FOR ALL TO ob_workbench USING (true) WITH CHECK (true);

DO $$
DECLARE r RECORD;
BEGIN
    REVOKE ALL ON public.import_jobs, public.import_job_payloads FROM PUBLIC;
    FOR r IN SELECT DISTINCT c.relname, ro.rolname AS grantee
               FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE c.oid IN ('public.import_jobs'::regclass, 'public.import_job_payloads'::regclass)
                AND NOT ro.rolsuper AND ro.oid <> c.relowner AND ro.rolname <> 'ob_workbench' LOOP
        EXECUTE format('REVOKE ALL ON public.%I FROM %I', r.relname, r.grantee);
    END LOOP;
    -- a column-level grant to anyone but ob_workbench would read around the table-level revoke
    FOR r IN SELECT DISTINCT c.relname, a.attname, ro.rolname AS grantee
               FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attacl IS NOT NULL AND NOT a.attisdropped,
                    aclexplode(a.attacl) x JOIN pg_roles ro ON ro.oid = x.grantee
              WHERE c.oid IN ('public.import_jobs'::regclass, 'public.import_job_payloads'::regclass)
                AND NOT ro.rolsuper AND ro.oid <> c.relowner AND ro.rolname <> 'ob_workbench' LOOP
        EXECUTE format('REVOKE ALL (%I) ON public.%I FROM %I', r.attname, r.relname, r.grantee);
    END LOOP;
END $$;
COMMENT ON TABLE public.import_jobs IS
  'rw-jobs-owner-scope (slot 804): one row per link or file a person added or imported (url, file name, state). ob_workbench only; RLS forced.';
COMMENT ON TABLE public.import_job_payloads IS
  'rw-jobs-owner-scope (slot 804): the bytes of a file whose job has not ended well (kept for Retry). ob_workbench only; RLS forced.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'jobs owner scope: import_jobs and import_job_payloads are ob_workbench alone (RLS forced)'; END $$;
COMMIT;
NOTIFY pgrst, 'reload schema';

-- ============================================================
-- The finished brainstorm-gap result's visibility check (research-workbench-redesign rw-boundary-brainstorm). SLOT 798
-- (compose mounts it as 798-init-handback-result.sql); it reads slot 420's research_handbacks and research_jobs and changes
-- none of it, and needs the research service's ob_app_memory role to grant to.
--
-- Why: the refinery reads a finished brainstorm-gap job through the research service's GET /research/derived/result/:id.
-- Slot 780 makes that run a missing id (404) for every viewer but its owner, so the service answers it by ONE rule: the
-- asking caller opened the job's hand-back, the hand-back is still queued and its purpose is brainstorm-gap. Answering it
-- from handback_deliverables (a list, oldest first, hard cap 500) starved every newer job once 500 queued rows were
-- orphaned (a refinery restart, a door timeout, a failed delivery record, another key's rows). This function answers for
-- EXACTLY ONE job, so no list and no cap:
--
--   * handback_result_visible(p_job_id, p_caller) -> boolean
--       true only when the job is finished (done / error / cancelled) AND a hand-back of purpose 'brainstorm-gap', state
--       'queued', names it AND that hand-back's deliver.caller (stamped by the research service's door from the key, never
--       the caller's word) is exactly p_caller (case-sensitive; a blank caller is false). It returns no row, no id, no owner,
--       no text: a boolean.
--   SECURITY DEFINER, search_path public, pg_temp; EXECUTE for ob_app_memory ONLY (not PUBLIC, not service_role - init-grants'
--   default privileges hand every new function to it, taken back here - not anon / authenticated, not ob_workbench); no table
--   right is granted.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-handback-result.sql
-- Refused (nothing changed) unless slot 420 is applied. Idempotent. One transaction, lock_timeout 10s. The grant to
-- ob_app_memory is SKIPPED while that role does not exist (the fresh-volume shape: initdb runs this before the role), so run
-- it again after creating the role, as 420 / 460 / 580 / 780. Live: psql -f AFTER 420 and BEFORE the new research image, a fresh DB
-- backup first. Revert: revert-handback-result.sql (after the previous research image is back). Check: check-handback-result.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regclass('public.research_handbacks') IS NULL OR to_regclass('public.research_jobs') IS NULL THEN
        RAISE EXCEPTION 'handback result: slot 420 (init-request-boundary.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.handback_result_visible(p_job_id UUID, p_caller TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT p_job_id IS NOT NULL AND btrim(coalesce(p_caller, '')) <> ''
       AND EXISTS (SELECT 1 FROM public.research_handbacks h JOIN public.research_jobs j ON j.id = h.job_id
                    WHERE h.job_id = p_job_id AND h.purpose = 'brainstorm-gap' AND h.state = 'queued'
                      AND j.status IN ('done', 'error', 'cancelled')
                      AND h.deliver ->> 'caller' = p_caller)
$$;

DO $$
DECLARE r RECORD;
BEGIN
    EXECUTE 'REVOKE ALL ON FUNCTION public.handback_result_visible(uuid,text) FROM PUBLIC';
    FOR r IN SELECT DISTINCT ro.rolname AS grantee
               FROM pg_proc pr, aclexplode(pr.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE pr.oid = 'public.handback_result_visible(uuid,text)'::regprocedure AND NOT ro.rolsuper AND ro.oid <> pr.proowner
                AND ro.rolname <> 'ob_app_memory' LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.handback_result_visible(uuid,text) FROM %I', r.grantee);
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION public.handback_result_visible(uuid,text) TO ob_app_memory';
    END IF;
END $$;
COMMENT ON FUNCTION public.handback_result_visible(UUID, TEXT) IS
    'rw-boundary-brainstorm (slot 798): whether the finished job p_job_id has a queued brainstorm-gap hand-back opened by exactly p_caller (deliver.caller). A boolean for ONE job: no list, no cap. ob_app_memory only.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'handback result: handback_result_visible is in place (ob_app_memory executes it; no table right was granted)'; END $$;
COMMIT;

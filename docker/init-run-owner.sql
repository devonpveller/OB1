-- ============================================================
-- Who started a research run (research-workbench-redesign rw-research-run-steer). SLOT 780 (compose mounts it as
-- 780-init-run-owner.sql); it reads slot 420's research_handbacks and changes
-- none of it, and needs slot 480's ob_workbench role and the research service's ob_app_memory role to grant to.
--
-- Why: a run started from the Start dialog is a DERIVED job with no research_prompts row (slot 420: its question is public),
-- so "whose run is this" was answered by research_prompts alone - and a signed-in person other than the default subject
-- could not steer or stop their own started run, while the default subject could steer anyone's. The owner of a started run
-- is its user-start hand-back's owner_sub, a table no app role can read. These two functions are the ONE way both services
-- (the research service's may-act check, the workbench's card and the run list) read it, so the rule cannot drift:
--
--   * run_started_by(p_job, p_sub) -> 'mine' | 'other' | 'none'
--       the user-start hand-back of p_job's ROOT: 'mine' when p_sub started it, 'other' when someone else did, 'none' when
--       the root has no user-start hand-back. It names no person and no id: the caller only learns whether it is theirs.
--   * run_private_to_other(p_job, p_sub) -> boolean
--       the root's research was formed from someone else's personal inlet: an IDEA, DOCUMENT, Gmail item, Google activity item or
--       BRAINSTORM (a hand-back of that kind, owned by another person than p_sub). Digest research (purposes digest-article,
--       digest-gap) is general knowledge and stays shared. Reads of a session / its flow answer "not found" for it (operator
--       decision 2026-11-29, option A).
--   * run_owned_by(p_job, p_sub) -> 'mine' | 'other' | 'none'
--       who may ACT on the run: the user-start OR personal-inlet hand-back's owner (so an idea-research or brainstorm-gap run is
--       acted on by its owner alone, not by the default subject). The steer, cancel and card read this one.
--   All SECURITY DEFINER, search_path public, pg_temp; EXECUTE for ob_workbench and ob_app_memory only; no table right is granted.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-run-owner.sql
-- Refused (nothing changed) unless slot 420 is applied. Idempotent. One transaction. Live: psql -f BEFORE the new workbench and
-- research images, a fresh DB backup first. Revert: revert-run-owner.sql (after the previous images are back).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regclass('public.research_handbacks') IS NULL OR to_regclass('public.research_jobs') IS NULL THEN
        RAISE EXCEPTION 'run owner: slot 420 (init-request-boundary.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.run_started_by(p_job UUID, p_sub TEXT)
RETURNS TEXT
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT CASE
             WHEN p_job IS NULL OR p_sub IS NULL OR btrim(p_sub) = '' THEN 'none'
             WHEN EXISTS (SELECT 1 FROM public.research_handbacks h
                           WHERE h.purpose = 'user-start' AND h.owner_sub = p_sub
                             AND h.job_id = (SELECT coalesce(j.root_job_id, j.id) FROM public.research_jobs j WHERE j.id = p_job)) THEN 'mine'
             WHEN EXISTS (SELECT 1 FROM public.research_handbacks h
                           WHERE h.purpose = 'user-start'
                             AND h.job_id = (SELECT coalesce(j.root_job_id, j.id) FROM public.research_jobs j WHERE j.id = p_job)) THEN 'other'
             ELSE 'none'
           END
$$;

CREATE OR REPLACE FUNCTION public.run_private_to_other(p_job UUID, p_sub TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT p_job IS NOT NULL AND coalesce(btrim(p_sub), '') <> ''
       AND EXISTS (SELECT 1 FROM public.research_handbacks h
                    WHERE h.inlet_kind IN ('idea', 'document', 'gmail', 'google_activity', 'brainstorm')
                      AND h.purpose NOT IN ('digest-article', 'digest-gap') AND h.owner_sub <> p_sub
                      AND h.job_id = (SELECT coalesce(j.root_job_id, j.id) FROM public.research_jobs j WHERE j.id = p_job))
$$;

-- who OWNS a root run for acting on it (steer, cancel): its user-start hand-back's owner, OR the owner of the personal-inlet
-- hand-back it was formed from (idea, document, Gmail, Google activity, brainstorm - never a digest purpose). A derived run
-- of a private purpose (idea-research, brainstorm-gap) has no user-start hand-back, and without this it fell to the ownerless
-- default-subject rule: the default subject could act on another person's idea run. 'none' only when neither exists.
CREATE OR REPLACE FUNCTION public.run_owned_by(p_job UUID, p_sub TEXT)
RETURNS TEXT
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH r AS (SELECT coalesce(j.root_job_id, j.id) AS root FROM public.research_jobs j WHERE j.id = p_job),
         o AS (SELECT h.owner_sub FROM public.research_handbacks h JOIN r ON h.job_id = r.root
                WHERE h.purpose = 'user-start'
                   OR (h.inlet_kind IN ('idea', 'document', 'gmail', 'google_activity', 'brainstorm')
                       AND h.purpose NOT IN ('digest-article', 'digest-gap')))
    SELECT CASE
             WHEN p_job IS NULL OR p_sub IS NULL OR btrim(p_sub) = '' THEN 'none'
             WHEN EXISTS (SELECT 1 FROM o WHERE o.owner_sub = p_sub) THEN 'mine'
             WHEN EXISTS (SELECT 1 FROM o) THEN 'other'
             ELSE 'none'
           END
$$;

DO $$
DECLARE r RECORD; f TEXT;
BEGIN
    FOREACH f IN ARRAY ARRAY['run_started_by(uuid,text)', 'run_private_to_other(uuid,text)', 'run_owned_by(uuid,text)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);
        FOR r IN SELECT DISTINCT ro.rolname AS grantee
                   FROM pg_proc pr, aclexplode(pr.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
                  WHERE pr.oid = ('public.' || f)::regprocedure AND NOT ro.rolsuper AND ro.oid <> pr.proowner
                    AND ro.rolname NOT IN ('ob_workbench', 'ob_app_memory') LOOP
            EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM %I', f, r.grantee);
        END LOOP;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO ob_workbench', f);
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO ob_app_memory', f);
        END IF;
    END LOOP;
END $$;
COMMENT ON FUNCTION public.run_started_by(UUID, TEXT) IS 'rw-research-run-steer: whether p_sub started the root run of p_job from the Start dialog: mine | other | none (names no one). ob_workbench and ob_app_memory only.';
COMMENT ON FUNCTION public.run_owned_by(UUID, TEXT) IS 'rw-research-run-steer: who may act on the root run of p_job: its user-start hand-back owner or its personal-inlet hand-back owner (mine | other | none; names no one). ob_workbench and ob_app_memory only.';
COMMENT ON FUNCTION public.run_private_to_other(UUID, TEXT) IS 'rw-research-run-steer: the root run of p_job was formed from another person''s idea or document (a hand-back of that kind owned by someone else than p_sub). ob_workbench and ob_app_memory only.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'run owner: run_started_by, run_owned_by and run_private_to_other are in place (ob_workbench and ob_app_memory execute them; no table right was granted)'; END $$;
COMMIT;

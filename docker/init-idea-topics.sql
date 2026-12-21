-- ============================================================
-- An idea researched TOPICS FIRST (research-workbench-redesign rw-idea-topics-first, operator 2026-12-20). SLOT 822 (compose
-- mounts it as 822-init-idea-topics.sql); a FORWARD slot on slot 580 (init-boundary-ideas.sql): it creates two functions and one trigger (and its function) and
-- changes no existing object, row, table, trigger or grant.
--
-- Why: the research service now breaks an idea into its topics and queues ONE derived job per topic (at most 3). Slot 580's
-- hand-back names one job (research_handbacks.job_id, settled by idea_handback_settle, which stamps the idea); the idea's
-- other jobs are tied to the SAME hand-back here, in its owner-only verdict, and read back for the owner's research line:
--
--   * idea_handback_add_jobs(p_id, p_revision, p_jobs uuid[]) -> boolean
--       In the drain's transaction, AFTER idea_handback_settle(..., 'queued') named the first job: under the idea's lock the
--       row must be an idea-research hand-back, QUEUED on p_revision, and every job a queued DERIVED job (not the first one);
--       each job's question passes the derived-question guard of slots 570 / 667 exactly as the first did through its
--       trigger (private_report_claims_own_text_shows(owner, query, anchor) -> 23514, the same refusal) - when that check
--       exists. The ids are appended to verdict.more_jobs (at most 2 more; ids only, never text). False = the row moved on.
--   * idea_handback_jobs(p_owner, p_idea) -> (job_id, request_kind, status, question, position)
--       The OWNER's latest idea hand-back (the same row idea_handback_review answers): its job and its more_jobs, in order,
--       with each job's status; `question` is the DERIVED job's public question (a shared row's own text) and NULL for the
--       idea's 'personal' private run (the owner's words are not repeated here). Another user, or no such idea: no row.
--   * trg_idea_handback_withdraw_more (trigger on research_handbacks, AFTER INSERT OR UPDATE OF state): slot 580's rule
--       "an edit wins over a QUEUED job" for the idea's OTHER jobs too. When an idea hand-back becomes PENDING (an edit or a
--       research-now re-queued it: the same row back to pending, or a new pending follow-up next to a running one), every
--       still-QUEUED job in more_jobs of that idea's queued / delivered / pending hand-backs (the same owner) is cancelled
--       exactly as 580 cancels the first ('cancelled: superseded by a newer revision of its request'). A running or
--       finished job is never touched. No text is read or written.
--   SECURITY DEFINER, search_path public, pg_temp; EXECUTE for ob_app_memory ONLY (the research service and the workbench
--   connect as it; not PUBLIC, not service_role - init-grants' default privileges are taken back here); no table right.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-idea-topics.sql
-- Refused (nothing changed) unless slot 580 is applied. Idempotent. One transaction, lock_timeout 10s. The grant to
-- ob_app_memory is SKIPPED while that role does not exist (the fresh-volume shape), so run it again after creating the
-- role, as 420 / 460 / 580 / 798. Live: psql -f AFTER 580 (and 667), BEFORE the new research-service and workbench images,
-- a fresh DB backup first. Revert: put the previous research-service and workbench images back FIRST, then
-- revert-idea-topics.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regprocedure('public.idea_handback_settle(uuid,integer,uuid,text,jsonb,jsonb)') IS NULL
       OR to_regprocedure('public.idea_handback_review(text,uuid)') IS NULL THEN
        RAISE EXCEPTION 'idea topics: slot 580 (init-boundary-ideas.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.idea_handback_add_jobs(p_id UUID, p_revision INT, p_jobs UUID[])
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_idea TEXT; v RECORD; j RECORD; v_guard BOOLEAN := to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)') IS NOT NULL;
    v_more JSONB;
BEGIN
    IF p_jobs IS NULL OR cardinality(p_jobs) = 0 THEN RETURN true; END IF;
    IF cardinality(p_jobs) > 2 OR EXISTS (SELECT 1 FROM unnest(p_jobs) x WHERE x IS NULL)
       OR (SELECT count(DISTINCT x) FROM unnest(p_jobs) x) <> cardinality(p_jobs) THEN
        RAISE EXCEPTION 'idea_handback_add_jobs: at most 2 more distinct jobs' USING ERRCODE = '22023';
    END IF;
    SELECT h.inlet_id INTO v_idea FROM public.research_handbacks h WHERE h.id = p_id AND h.purpose = 'idea-research';
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('research_idea:' || v_idea));
    SELECT h.* INTO v FROM public.research_handbacks h WHERE h.id = p_id FOR UPDATE;
    IF v.state <> 'queued' OR v.inlet_revision IS DISTINCT FROM p_revision OR v.job_id IS NULL OR v.job_id = ANY (p_jobs)
       OR coalesce(jsonb_array_length(v.verdict -> 'more_jobs'), 0) > 0 THEN
        RETURN false;
    END IF;
    FOR j IN SELECT rj.id, rj.query, rj.anchor, rj.status, to_jsonb(rj) ->> 'request_kind' AS kind
               FROM unnest(p_jobs) WITH ORDINALITY AS x(id, n) LEFT JOIN public.research_jobs rj ON rj.id = x.id ORDER BY x.n LOOP
        IF j.id IS NULL OR j.kind IS DISTINCT FROM 'derived' OR j.status <> 'queued' THEN
            RAISE EXCEPTION 'idea_handback_add_jobs: an idea''s more jobs are queued derived jobs' USING ERRCODE = '22023';
        END IF;
        -- slots 570 / 667: the requester's own private-report sentence never goes out in a derived question
        IF v_guard AND public.private_report_claims_own_text_shows(v.owner_sub, j.query, j.anchor) THEN
            RAISE EXCEPTION 'private report claims: a derived question carries a private report''s claim' USING ERRCODE = '23514';
        END IF;
    END LOOP;
    SELECT jsonb_agg(x::text ORDER BY n) INTO v_more FROM unnest(p_jobs) WITH ORDINALITY AS t(x, n);
    UPDATE public.research_handbacks
       SET verdict = coalesce(verdict, '{}'::jsonb) || jsonb_build_object('more_jobs', v_more), updated_at = now()
     WHERE id = p_id;
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.idea_handback_jobs(p_owner TEXT, p_idea UUID)
RETURNS TABLE (job_id UUID, request_kind TEXT, status TEXT, question TEXT, "position" INT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH h AS (
        SELECT h.job_id, h.verdict
          FROM public.research_handbacks h JOIN public.ideas i ON i.id::text = h.inlet_id AND i.owner_sub = h.owner_sub
         WHERE btrim(coalesce(p_owner, '')) <> '' AND h.owner_sub = p_owner AND i.id = p_idea
           AND h.purpose = 'idea-research' AND h.inlet_kind = 'idea'
         ORDER BY h.updated_at DESC, h.created_at DESC LIMIT 1),
    ids AS (
        SELECT h.job_id AS id, 0 AS n FROM h WHERE h.job_id IS NOT NULL
        UNION ALL
        SELECT m.x::uuid, m.n::int FROM h, jsonb_array_elements_text(CASE WHEN jsonb_typeof(h.verdict -> 'more_jobs') = 'array' THEN h.verdict -> 'more_jobs' ELSE '[]'::jsonb END) WITH ORDINALITY AS m(x, n)
         WHERE m.x ~ '^[0-9a-fA-F-]{36}$')
    SELECT j.id, to_jsonb(j) ->> 'request_kind', j.status,
           CASE WHEN to_jsonb(j) ->> 'request_kind' = 'derived' THEN j.query END, ids.n
      FROM ids JOIN public.research_jobs j ON j.id = ids.id
     ORDER BY ids.n;
$$;

CREATE OR REPLACE FUNCTION public.trg_idea_handback_withdraw_more()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE public.research_jobs j
       SET status = 'cancelled', finished_at = now(), error = 'cancelled: superseded by a newer revision of its request',
           progress = jsonb_build_object('phase', 'cancelled', 'code', 'superseded', 'message', 'superseded by a newer revision of its request')
     WHERE j.status = 'queued'
       AND j.id IN (SELECT m.x::uuid
                      FROM public.research_handbacks h,
                           jsonb_array_elements_text(CASE WHEN jsonb_typeof(h.verdict -> 'more_jobs') = 'array' THEN h.verdict -> 'more_jobs' ELSE '[]'::jsonb END) AS m(x)
                     WHERE h.purpose = 'idea-research' AND h.inlet_kind = 'idea' AND h.inlet_id = NEW.inlet_id AND h.owner_sub = NEW.owner_sub
                       AND h.state IN ('queued', 'delivered', 'pending') AND m.x ~ '^[0-9a-fA-F-]{36}$');
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.trg_idea_handback_withdraw_more() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_idea_handback_withdraw_more ON public.research_handbacks;
CREATE TRIGGER trg_idea_handback_withdraw_more AFTER INSERT OR UPDATE OF state ON public.research_handbacks
    FOR EACH ROW WHEN (NEW.purpose = 'idea-research' AND NEW.state = 'pending')
    EXECUTE FUNCTION public.trg_idea_handback_withdraw_more();
DO $$
DECLARE r RECORD;
BEGIN
    -- the trigger function runs as its owner only (no role executes it directly; 580's grant rule for its own trigger)
    FOR r IN SELECT DISTINCT ro.rolname AS grantee FROM pg_proc pr, aclexplode(pr.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE pr.oid = 'public.trg_idea_handback_withdraw_more()'::regprocedure AND NOT ro.rolsuper AND ro.oid <> pr.proowner LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.trg_idea_handback_withdraw_more() FROM %I', r.grantee);
    END LOOP;
END $$;

DO $$
DECLARE f TEXT; r RECORD;
BEGIN
    FOREACH f IN ARRAY ARRAY['public.idea_handback_add_jobs(uuid,integer,uuid[])', 'public.idea_handback_jobs(text,uuid)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
        FOR r IN SELECT DISTINCT ro.rolname AS grantee
                   FROM pg_proc pr, aclexplode(pr.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
                  WHERE pr.oid = f::regprocedure AND NOT ro.rolsuper AND ro.oid <> pr.proowner AND ro.rolname <> 'ob_app_memory' LOOP
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.grantee);
        END LOOP;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO ob_app_memory', f);
        END IF;
    END LOOP;
END $$;
COMMENT ON FUNCTION public.idea_handback_add_jobs(UUID, INT, UUID[]) IS
    'rw-idea-topics-first (slot 822): ties an idea''s 2nd and 3rd derived job (one per topic) to its queued hand-back (verdict.more_jobs, ids only), each through the 570/667 derived-question guard. ob_app_memory only.';
COMMENT ON FUNCTION public.idea_handback_jobs(TEXT, UUID) IS
    'rw-idea-topics-first (slot 822): the owner''s latest idea hand-back''s jobs (job_id, then more_jobs) with status; a derived job''s public question, never the private run''s. ob_app_memory only.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'idea topics: idea_handback_add_jobs, idea_handback_jobs and the withdraw trigger are in place (ob_app_memory executes them; no table right was granted)'; END $$;
COMMIT;

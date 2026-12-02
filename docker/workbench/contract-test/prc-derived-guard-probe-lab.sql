-- prc-derived-guard-probe-lab.sql - a COPY of slot 667's probe file (rw-570-derived-question-guard, prc-derived-guard-unit.sql, work/rw-570-derived-q-r2) for the withheld-idx lab: the real chain's research_private_reports has research_key NOT NULL (the unit stub did not), so the two plant inserts below give one. Nothing else is changed; 667's own file is not edited (another item's).
-- prc-derived-guard-unit.sql - the derived-question guard slot's unit probes (run-private-report-claims-derived-guard-unit.ps1), on
-- the runner's STUB schema (570's / 575's functions copied verbatim from their files, 660 applied from its file). Never against a
-- real database. Prints "key=value" lines: states only ('accepted' or the SQLSTATE of the refusal), never a text.
-- The plant: subjects A, B, C (valid); no report of C links anything.
--   s - withheld, two owners: A's report and B's report both link it (570's several-owners case; an archive x row)
--   r - withheld then restored: linked by A's and B's reports, nobody's any more
--   k - one owner: in A's store, linked to A's report (570's move; unchanged behaviour)
CREATE TABLE IF NOT EXISTS public.lab_prcdg (k TEXT PRIMARY KEY, v TEXT NOT NULL);
DO $$
DECLARE
    v_a TEXT := 'prcdg-ay-' || substr(md5(random()::text), 1, 8);
    v_b TEXT := 'prcdg-bee-' || substr(md5(random()::text), 1, 8);
    v_c TEXT := 'prcdg-cee-' || substr(md5(random()::text), 1, 8);
    w   TEXT := 'prcdg' || substr(md5(random()::text), 1, 6);
    ra UUID; rb UUID;
    s UUID := gen_random_uuid(); r UUID := gen_random_uuid(); kk UUID := gen_random_uuid();
    bt UUID := gen_random_uuid();
BEGIN
    IF EXISTS (SELECT 1 FROM public.lab_prcdg) THEN RETURN; END IF;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id) VALUES ('rk-prcdg-a-' || substr(md5(random()::text), 1, 8), v_a, gen_random_uuid()) RETURNING id INTO ra;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id) VALUES ('rk-prcdg-b-' || substr(md5(random()::text), 1, 8), v_b, gen_random_uuid()) RETURNING id INTO rb;
    INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES (ra, s), (rb, s), (ra, r), (rb, r), (ra, kk);
    INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data, restored_at) VALUES
        (bt, 'public.claims', 'x', s::text, jsonb_build_object('id', s, 'text', 'The ' || w || ' delta result appeared in both private reports alike.', 'confidence', 0.6), NULL),
        (bt, 'public.claims', 'x', r::text, jsonb_build_object('id', r, 'text', 'The ' || w || ' restored result went back to the shared table later.', 'confidence', 0.3), now());
    INSERT INTO public.inlet_private_claims (id, text, inlet_owner_sub, confidence)
    VALUES (kk, 'The ' || w || ' alpha result reproduced in twelve trials across two labs.', v_a, 0.8);
    INSERT INTO public.lab_prcdg (k, v) VALUES ('a', v_a), ('b', v_b), ('c', v_c), ('w', w);
END $$;

BEGIN;
CREATE FUNCTION pg_temp.v(p_k TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $$ SELECT v FROM public.lab_prcdg WHERE k = p_k $$;
-- the sentences (the plant's texts, rebuilt from the word w)
CREATE FUNCTION pg_temp.sent(p_which TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $$
    SELECT CASE p_which
        WHEN 's' THEN 'The ' || pg_temp.v('w') || ' delta result appeared in both private reports alike.'
        WHEN 'r' THEN 'The ' || pg_temp.v('w') || ' restored result went back to the shared table later.'
        WHEN 'k' THEN 'The ' || pg_temp.v('w') || ' alpha result reproduced in twelve trials across two labs.'
        WHEN 'nobody' THEN 'The ' || pg_temp.v('w') || ' zebra result was seen by nobody at all in any report.'
        WHEN 'short' THEN 'The delta result' END
$$;
-- one hand-back for (who) given a derived (or other) job carrying (query, anchor); the answer: 'accepted' or the SQLSTATE.
-- A sentinel exception ends each attempt's sub-transaction, so every attempt starts from the plant.
CREATE FUNCTION pg_temp.try_ins(p_who TEXT, p_q TEXT, p_a TEXT, p_kind TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE j UUID := gen_random_uuid();
BEGIN
    INSERT INTO public.research_jobs (id, query, anchor, request_kind) VALUES (j, p_q, p_a, p_kind);
    INSERT INTO public.research_handbacks (owner_sub, job_id, state) VALUES (pg_temp.v(p_who), j, 'queued');
    RAISE EXCEPTION 'sentinel' USING ERRCODE = 'P0001';
EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = 'P0001' AND SQLERRM = 'sentinel' THEN RETURN 'accepted'; END IF;
    RETURN SQLSTATE;
END $$;
-- the same through an UPDATE: a hand-back created with no job, then given the job (UPDATE of job_id)
CREATE FUNCTION pg_temp.try_upd_job(p_who TEXT, p_q TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE j UUID := gen_random_uuid(); h UUID := gen_random_uuid();
BEGIN
    INSERT INTO public.research_jobs (id, query, anchor, request_kind) VALUES (j, p_q, NULL, 'derived');
    INSERT INTO public.research_handbacks (id, owner_sub, job_id, state) VALUES (h, pg_temp.v(p_who), NULL, 'pending');
    UPDATE public.research_handbacks SET job_id = j WHERE id = h;
    RAISE EXCEPTION 'sentinel' USING ERRCODE = 'P0001';
EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = 'P0001' AND SQLERRM = 'sentinel' THEN RETURN 'accepted'; END IF;
    RETURN SQLSTATE;
END $$;
-- a clean derived job bound to C; then the job's question is changed (the hand-back is not touched); then (state) an unrelated
-- column of the hand-back is updated (the trigger must not fire), or (owner) the owner is changed to A (it must fire)
CREATE FUNCTION pg_temp.try_upd_other(p_step TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE j UUID := gen_random_uuid(); h UUID := gen_random_uuid();
BEGIN
    INSERT INTO public.research_jobs (id, query, anchor, request_kind) VALUES (j, 'a clean question about something else entirely', NULL, 'derived');
    INSERT INTO public.research_handbacks (id, owner_sub, job_id, state) VALUES (h, pg_temp.v('c'), j, 'queued');
    UPDATE public.research_jobs SET query = pg_temp.sent('s') WHERE id = j;
    IF p_step = 'state' THEN UPDATE public.research_handbacks SET state = 'delivered' WHERE id = h;
    ELSE UPDATE public.research_handbacks SET owner_sub = pg_temp.v('a') WHERE id = h; END IF;
    RAISE EXCEPTION 'sentinel' USING ERRCODE = 'P0001';
EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = 'P0001' AND SQLERRM = 'sentinel' THEN RETURN 'accepted'; END IF;
    RETURN SQLSTATE;
END $$;
-- a derived job with no hand-back names no requester: nothing to refuse
CREATE FUNCTION pg_temp.try_job_only() RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO public.research_jobs (id, query, anchor, request_kind) VALUES (gen_random_uuid(), pg_temp.sent('s'), pg_temp.sent('k'), 'derived');
    RAISE EXCEPTION 'sentinel' USING ERRCODE = 'P0001';
EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = 'P0001' AND SQLERRM = 'sentinel' THEN RETURN 'accepted'; END IF;
    RETURN SQLSTATE;
END $$;
SELECT line FROM (
    -- the withheld two-owner sentence: A and B are party (the question, the anchor, a sentence split across the two)
              SELECT 1 AS o, 'a_s_question=' || pg_temp.try_ins('a', pg_temp.sent('s'), NULL, 'derived') AS line
    UNION ALL SELECT 2, 'a_s_anchor=' || pg_temp.try_ins('a', 'a clean question', pg_temp.sent('s'), 'derived')
    UNION ALL SELECT 3, 'a_s_split=' || pg_temp.try_ins('a', left(pg_temp.sent('s'), 30), substr(pg_temp.sent('s'), 31), 'derived')
    UNION ALL SELECT 4, 'b_s_question=' || pg_temp.try_ins('b', pg_temp.sent('s'), NULL, 'derived')
    UNION ALL SELECT 5, 'b_s_anchor=' || pg_temp.try_ins('b', 'a clean question', pg_temp.sent('s'), 'derived')
    -- C holds no report linking s: accepted (the guard is no existence oracle)
    UNION ALL SELECT 6, 'c_s_question=' || pg_temp.try_ins('c', pg_temp.sent('s'), NULL, 'derived')
    UNION ALL SELECT 7, 'c_s_anchor=' || pg_temp.try_ins('c', 'a clean question', pg_temp.sent('s'), 'derived')
    -- a sentence nobody holds, a restored claim's sentence, a sentence shorter than 24 letters: accepted for A
    UNION ALL SELECT 8, 'a_nobody=' || pg_temp.try_ins('a', pg_temp.sent('nobody'), NULL, 'derived')
    UNION ALL SELECT 9, 'a_restored=' || pg_temp.try_ins('a', pg_temp.sent('r'), NULL, 'derived')
    UNION ALL SELECT 10, 'b_restored=' || pg_temp.try_ins('b', pg_temp.sent('r'), NULL, 'derived')
    UNION ALL SELECT 11, 'a_short=' || pg_temp.try_ins('a', pg_temp.sent('short'), NULL, 'derived')
    -- the one-owner case (A's moved claim in A's store): refused as before, for the question, the anchor, and a split; not for B or C
    UNION ALL SELECT 12, 'a_k_question=' || pg_temp.try_ins('a', pg_temp.sent('k'), NULL, 'derived')
    UNION ALL SELECT 13, 'a_k_anchor=' || pg_temp.try_ins('a', 'a clean question', pg_temp.sent('k'), 'derived')
    UNION ALL SELECT 14, 'a_k_split=' || pg_temp.try_ins('a', left(pg_temp.sent('k'), 30), substr(pg_temp.sent('k'), 31), 'derived')
    UNION ALL SELECT 15, 'b_k_question=' || pg_temp.try_ins('b', pg_temp.sent('k'), NULL, 'derived')
    UNION ALL SELECT 16, 'c_k_question=' || pg_temp.try_ins('c', pg_temp.sent('k'), NULL, 'derived')
    -- a non-derived job is never refused
    UNION ALL SELECT 17, 'a_s_nonderived=' || pg_temp.try_ins('a', pg_temp.sent('s'), NULL, 'standard')
    UNION ALL SELECT 18, 'a_k_nonderived=' || pg_temp.try_ins('a', pg_temp.sent('k'), NULL, 'standard')
    -- when the trigger fires: a hand-back given a derived job (UPDATE of job_id; UPDATE of owner_sub), not an unrelated UPDATE; a job alone matches nothing
    UNION ALL SELECT 19, 'upd_job_a_s=' || pg_temp.try_upd_job('a', pg_temp.sent('s'))
    UNION ALL SELECT 20, 'upd_job_c_s=' || pg_temp.try_upd_job('c', pg_temp.sent('s'))
    UNION ALL SELECT 21, 'upd_state_unrelated=' || pg_temp.try_upd_other('state')
    UNION ALL SELECT 22, 'upd_owner_to_a=' || pg_temp.try_upd_other('owner')
    UNION ALL SELECT 23, 'job_only=' || pg_temp.try_job_only()
    -- the catalog: the guard is still 570's by name, signature, definer flag, search_path and trigger
    UNION ALL SELECT 24, 'sig=' || (SELECT pg_get_function_identity_arguments(p.oid) || '->' || pg_get_function_result(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.trg_private_report_claims_derived_guard()'))
    UNION ALL SELECT 25, 'definer=' || (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('public.trg_private_report_claims_derived_guard()'))
    UNION ALL SELECT 26, 'config=' || (SELECT array_to_string(proconfig, ';') FROM pg_proc WHERE oid = to_regprocedure('public.trg_private_report_claims_derived_guard()'))
    UNION ALL SELECT 27, 'acl=' || (SELECT coalesce(proacl::text, 'default') FROM pg_proc WHERE oid = to_regprocedure('public.trg_private_report_claims_derived_guard()'))
    UNION ALL SELECT 28, 'trigger=' || (SELECT count(*) FROM pg_trigger t WHERE t.tgname = 'trg_private_report_claims_derived_guard' AND t.tgrelid = 'public.research_handbacks'::regclass AND NOT t.tgisinternal)
) x ORDER BY o;
ROLLBACK;

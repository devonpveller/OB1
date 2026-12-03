-- prc-withheld-list-unit.sql - slot 665's unit probes (run-private-report-claims-withheld-list-unit.ps1), on the runner's STUB
-- schema (570's / 575's functions copied verbatim from their files, 660 applied from its file). Never against a real
-- database. Prints "key=value" lines: states and counts only, never a text. Run as a superuser session (the read's caller rule).
-- The plant: subjects A, B, C (valid), the report owners NULL and 'operator' (not valid subjects); ideas
--   IA, IA2 (A's), IB, IB2 (B's), IC (C's, no report)
--   s  - withheld, two owners: A's report on IA and B's report on IB both link it (570's several-owners case); archived confidence 0.6
--   s2 - withheld, two owners: A's report on IA2 and B's report on IB2 link it (another idea's withheld claim); archived confidence 0.7
--   n  - withheld, no valid owner: linked by a NULL-owner and an 'operator' report of IA
--   d  - withheld, linked by no report (570's duplicate rule: nobody party)
--   r  - withheld then restored, linked by A's and B's reports of IA / IB: nobody's any more
--   k  - one owner: in A's store (confidence 0.8), linked to A's report of IA (570's move; unchanged behaviour)
CREATE TABLE IF NOT EXISTS public.lab_prcwl (k TEXT PRIMARY KEY, v TEXT NOT NULL);
DO $$
DECLARE
    v_a TEXT := 'prcwl-ay-' || substr(md5(random()::text), 1, 8);
    v_b TEXT := 'prcwl-bee-' || substr(md5(random()::text), 1, 8);
    v_c TEXT := 'prcwl-cee-' || substr(md5(random()::text), 1, 8);
    w   TEXT := 'prcwl' || substr(md5(random()::text), 1, 6);
    ia UUID := gen_random_uuid(); ia2 UUID := gen_random_uuid(); ib UUID := gen_random_uuid(); ib2 UUID := gen_random_uuid(); ic UUID := gen_random_uuid();
    ra UUID; ra2 UUID; rb UUID; rb2 UUID; rn UUID; ro UUID;
    s UUID := gen_random_uuid(); s2 UUID := gen_random_uuid(); n UUID := gen_random_uuid(); d UUID := gen_random_uuid(); r UUID := gen_random_uuid(); kk UUID := gen_random_uuid();
    bt UUID := gen_random_uuid();
BEGIN
    IF EXISTS (SELECT 1 FROM public.lab_prcwl) THEN RETURN; END IF;   -- planted once per run; every probe reads the same plant
    INSERT INTO public.research_private_reports (owner_sub, idea_id) VALUES (v_a, ia) RETURNING id INTO ra;
    INSERT INTO public.research_private_reports (owner_sub, idea_id) VALUES (v_a, ia2) RETURNING id INTO ra2;
    INSERT INTO public.research_private_reports (owner_sub, idea_id) VALUES (v_b, ib) RETURNING id INTO rb;
    INSERT INTO public.research_private_reports (owner_sub, idea_id) VALUES (v_b, ib2) RETURNING id INTO rb2;
    INSERT INTO public.research_private_reports (owner_sub, idea_id) VALUES (NULL, ia) RETURNING id INTO rn;
    INSERT INTO public.research_private_reports (owner_sub, idea_id) VALUES ('operator', ia) RETURNING id INTO ro;
    INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES
        (ra, s), (rb, s), (ra2, s2), (rb2, s2), (rn, n), (ro, n), (ra, r), (rb, r), (ra, kk);
    INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data, restored_at) VALUES
        (bt, 'public.claims', 'x', s::text,  jsonb_build_object('id', s,  'text', 'The ' || w || ' delta result appeared in both private reports alike.', 'confidence', 0.6), NULL),
        (bt, 'public.claims', 'x', s2::text, jsonb_build_object('id', s2, 'text', 'The ' || w || ' sigma result was recorded by both private reports too.', 'confidence', 0.7), NULL),
        (bt, 'public.claims', 'x', n::text,  jsonb_build_object('id', n,  'text', 'The ' || w || ' ownerless result came from an idea that is gone now.', 'confidence', 0.5), NULL),
        (bt, 'public.claims', 'x', d::text,  jsonb_build_object('id', d,  'text', 'The ' || w || ' restated result was carried by a shared synthesis.', 'confidence', 0.4), NULL),
        (bt, 'public.claims', 'x', r::text,  jsonb_build_object('id', r,  'text', 'The ' || w || ' restored result went back to the shared table later.', 'confidence', 0.3), now()),
        (bt, 'public.claim_sources', 'e', s::text, jsonb_build_object('claim_id', s, 'source_id', gen_random_uuid()), NULL);
    INSERT INTO public.inlet_private_claims (id, text, inlet_owner_sub, confidence)
    VALUES (kk, 'The ' || w || ' alpha result reproduced in twelve trials across two labs.', v_a, 0.8);
    INSERT INTO public.lab_prcwl (k, v) VALUES ('a', v_a), ('b', v_b), ('c', v_c), ('ia', ia), ('ia2', ia2), ('ib', ib), ('ib2', ib2), ('ic', ic),
        ('s', s), ('s2', s2), ('n', n), ('d', d), ('r', r), ('k', kk);
END $$;

BEGIN;
CREATE FUNCTION pg_temp.v(p_k TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $$ SELECT v FROM public.lab_prcwl WHERE k = p_k $$;
-- the list of an idea for a subject: rows as jsonb (id, text, confidence), nothing printed
CREATE FUNCTION pg_temp.lst(p_idea TEXT, p_who TEXT) RETURNS SETOF JSONB LANGUAGE sql AS $$
    SELECT to_jsonb(o) FROM public.private_report_claims_of_idea(pg_temp.v(p_idea)::uuid, CASE p_who WHEN 'null' THEN NULL ELSE coalesce(pg_temp.v(p_who), p_who) END) o
$$;
CREATE FUNCTION pg_temp.tot(p_idea TEXT, p_who TEXT) RETURNS TEXT LANGUAGE sql AS $$ SELECT count(*)::text FROM pg_temp.lst(p_idea, p_who) $$;
CREATE FUNCTION pg_temp.has(p_idea TEXT, p_who TEXT, p_claim TEXT) RETURNS TEXT LANGUAGE sql AS $$
    SELECT count(*)::text FROM pg_temp.lst(p_idea, p_who) j WHERE j ->> 'id' = pg_temp.v(p_claim) $$;
CREATE FUNCTION pg_temp.conf(p_idea TEXT, p_who TEXT, p_claim TEXT) RETURNS TEXT LANGUAGE sql AS $$
    SELECT coalesce((SELECT (j ->> 'confidence')::numeric::text FROM pg_temp.lst(p_idea, p_who) j WHERE j ->> 'id' = pg_temp.v(p_claim)), 'none') $$;
SELECT line FROM (
    -- A's list of A's idea IA: s (withheld, two owners) and k (one owner), as one list
              SELECT 1 AS o, 'a_ia_has_s=' || pg_temp.has('ia', 'a', 's') AS line
    UNION ALL SELECT 2, 'a_ia_has_k=' || pg_temp.has('ia', 'a', 'k')
    UNION ALL SELECT 3, 'a_ia_total=' || pg_temp.tot('ia', 'a')
    -- another idea's withheld claim does not show on IA, and shows on IA2
    UNION ALL SELECT 4, 'a_ia_has_s2=' || pg_temp.has('ia', 'a', 's2')
    UNION ALL SELECT 5, 'a_ia2_has_s2=' || pg_temp.has('ia2', 'a', 's2')
    UNION ALL SELECT 6, 'a_ia2_total=' || pg_temp.tot('ia2', 'a')
    -- B's lists
    UNION ALL SELECT 7, 'b_ib_has_s=' || pg_temp.has('ib', 'b', 's')
    UNION ALL SELECT 8, 'b_ib_total=' || pg_temp.tot('ib', 'b')
    UNION ALL SELECT 9, 'b_ib_has_s2=' || pg_temp.has('ib', 'b', 's2')
    UNION ALL SELECT 10, 'b_ib2_has_s2=' || pg_temp.has('ib2', 'b', 's2')
    -- the third user C: nothing of it, on her own idea and on A's and B's
    UNION ALL SELECT 11, 'c_ic_total=' || pg_temp.tot('ic', 'c')
    UNION ALL SELECT 12, 'c_ia_total=' || pg_temp.tot('ia', 'c')
    UNION ALL SELECT 13, 'c_ib_total=' || pg_temp.tot('ib', 'c')
    -- an owner asking for another user's idea: nothing
    UNION ALL SELECT 14, 'a_ib_total=' || pg_temp.tot('ib', 'a')
    UNION ALL SELECT 15, 'b_ia_total=' || pg_temp.tot('ia', 'b')
    -- the other withheld kinds list for nobody: no valid owner, unlinked, restored
    UNION ALL SELECT 16, 'a_ia_has_n=' || pg_temp.has('ia', 'a', 'n')
    UNION ALL SELECT 17, 'a_ia_has_d=' || pg_temp.has('ia', 'a', 'd')
    UNION ALL SELECT 18, 'a_ia_has_r=' || pg_temp.has('ia', 'a', 'r')
    UNION ALL SELECT 19, 'operator_ia_total=' || pg_temp.tot('ia', 'operator')
    UNION ALL SELECT 20, 'blank_ia_total=' || pg_temp.tot('ia', '')
    UNION ALL SELECT 21, 'null_ia_total=' || pg_temp.tot('ia', 'null')
    -- the shape: a withheld row and a one-owner row have the same fields, and the confidence is the archived claim's (no marker)
    UNION ALL SELECT 22, 'sig=' || pg_get_function_result(to_regprocedure('public.private_report_claims_of_idea(uuid,text)'))
    UNION ALL SELECT 23, 'keys_withheld=' || coalesce((SELECT string_agg(k, ',' ORDER BY k) FROM pg_temp.lst('ia', 'a') j, jsonb_object_keys(j) k WHERE j ->> 'id' = pg_temp.v('s')), 'none')
    UNION ALL SELECT 24, 'keys_one_owner=' || coalesce((SELECT string_agg(k, ',' ORDER BY k) FROM pg_temp.lst('ia', 'a') j, jsonb_object_keys(j) k WHERE j ->> 'id' = pg_temp.v('k')), 'none')
    UNION ALL SELECT 25, 'conf_s=' || pg_temp.conf('ia', 'a', 's')
    UNION ALL SELECT 26, 'conf_s_for_b=' || pg_temp.conf('ib', 'b', 's')
    UNION ALL SELECT 27, 'conf_k=' || pg_temp.conf('ia', 'a', 'k')
    UNION ALL SELECT 28, 'conf_in_unit_range=' || coalesce((SELECT bool_and(j ->> 'confidence' IS NOT NULL AND (j ->> 'confidence')::numeric BETWEEN 0 AND 1) FROM pg_temp.lst('ia', 'a') j)::text, 'none')
    UNION ALL SELECT 29, 'dups=' || (SELECT count(*) - count(DISTINCT j ->> 'id') FROM pg_temp.lst('ia', 'a') j)
    -- ACL, definer, search_path: the function's grants (names; PUBLIC shows as PUBLIC), SECURITY DEFINER, its config
    UNION ALL SELECT 30, 'acl=' || (SELECT coalesce(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE ro.rolname END, ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE ro.rolname END), 'none')
                                      FROM pg_proc p, aclexplode(p.proacl) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
                                     WHERE p.oid = to_regprocedure('public.private_report_claims_of_idea(uuid,text)') AND a.grantee <> p.proowner)
    UNION ALL SELECT 31, 'definer=' || (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('public.private_report_claims_of_idea(uuid,text)'))
    UNION ALL SELECT 32, 'config=' || (SELECT array_to_string(proconfig, ';') FROM pg_proc WHERE oid = to_regprocedure('public.private_report_claims_of_idea(uuid,text)'))
    -- an app role the schema's default privileges would have granted: it holds no EXECUTE on the list
    UNION ALL SELECT 33, 'app_role_has_execute=' || (
        SELECT CASE WHEN has_function_privilege('prcw_app', to_regprocedure('public.private_report_claims_of_idea(uuid,text)'), 'EXECUTE') THEN 'granted' ELSE 'no_execute' END)
) x ORDER BY o;
ROLLBACK;

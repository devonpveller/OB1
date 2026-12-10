-- handback-caller-lab.sql (rw-brainstorm-gap-caller, slot 805): the hijack scenarios, run on a LAB database as the superuser;
-- every call to handback_open runs as ob_app_memory (SET ROLE: the production grants). Synthetic data only. Prints one
-- line per fact:  LAB <case> <value>  (the runner reads them; it expects HIJACK values on slot 420's function, none on 805's).
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
SET client_min_messages = warning;
CREATE TEMP TABLE lab_out (n SERIAL, line TEXT);
-- a clean slate (lab rows only)
DELETE FROM public.research_handbacks WHERE inlet_id LIKE 'LAB-%';
DELETE FROM public.research_jobs WHERE query LIKE 'lab hb %';

CREATE FUNCTION pg_temp.try_open(p_owner TEXT, p_kind TEXT, p_inlet TEXT, p_purpose TEXT, p_state TEXT, p_deliver JSONB, p_job UUID DEFAULT NULL)
RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE d TEXT; h TEXT;
BEGIN
    SET LOCAL ROLE ob_app_memory;
    BEGIN
        PERFORM public.handback_open(p_owner, p_kind, p_inlet, 1, p_purpose, p_job, p_state, '{}'::jsonb, NULL, p_deliver);
        RESET ROLE;
        RETURN 'OK';
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS d = PG_EXCEPTION_DETAIL, h = PG_EXCEPTION_HINT;
        RESET ROLE;
        RETURN 'ERR ' || SQLSTATE || ' [' || SQLERRM || '] detail=' || coalesce(nullif(d, ''), '-') || ' hint=' || coalesce(nullif(h, ''), '-');
    END;
END $$;
CREATE FUNCTION pg_temp.snap(p_inlet TEXT, p_purpose TEXT) RETURNS TEXT LANGUAGE sql AS $$
    SELECT coalesce(string_agg(md5(row_to_json(h)::text), ',' ORDER BY h.created_at, h.id), 'none') FROM public.research_handbacks h WHERE h.inlet_id = p_inlet AND h.purpose = p_purpose
$$;
CREATE FUNCTION pg_temp.mkjob(p_tag TEXT, p_age_s INT) RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE j UUID; stamp JSONB := jsonb_build_object('version', 'pd0a-2', 'lexicon', repeat('a', 64), 'verdict_id', repeat('b', 64));
BEGIN
    INSERT INTO public.research_jobs (status, origin, caller, query, anchor, request_kind, boundary, options)
    VALUES ('done', 'manual', 'boundary', 'lab hb ' || p_tag, 'lab hb ' || p_tag, 'derived', stamp, '{"public_links":[],"queue_origin":"manual"}')
    RETURNING id INTO j;
    UPDATE public.research_jobs SET finished_at = now() - make_interval(secs => p_age_s) WHERE id = j;
    RETURN j;
END $$;
CREATE FUNCTION pg_temp.say(p_case TEXT, p_val TEXT) RETURNS VOID LANGUAGE sql AS $$ INSERT INTO lab_out (line) VALUES ('LAB ' || p_case || ' ' || p_val) $$;
CREATE FUNCTION pg_temp.visible(p_job UUID, p_caller TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE r BOOLEAN;
BEGIN SET LOCAL ROLE ob_app_memory; r := public.handback_result_visible(p_job, p_caller); RESET ROLE; RETURN r::text; END $$;

DO $$
DECLARE
    jx UUID := pg_temp.mkjob('x1', 100);
    s0 TEXT; s1 TEXT; res TEXT; row_ RECORD; hb RECORD; n INT; hidden INT; orphan UUID; jy UUID;
    xdeliver JSONB := '{"caller":"workspace","mm_channel":"C1","mm_root":"T1"}';
    ydeliver JSONB := '{"caller":"second-key","mm_channel":"C2","mm_root":"T2"}';
BEGIN
    -- 1. X opens a brainstorm-gap hand-back (channel C1, thread T1)
    PERFORM pg_temp.say('open-x', pg_temp.try_open('sub-x', 'brainstorm', 'LAB-1', 'brainstorm-gap', 'queued', xdeliver, jx));
    s0 := pg_temp.snap('LAB-1', 'brainstorm-gap');
    -- 2. Y (another named caller) opens the SAME inlet and purpose naming its own channel and thread and owner
    res := pg_temp.try_open('sub-y', 'brainstorm', 'LAB-1', 'brainstorm-gap', 'queued', ydeliver, jx);
    s1 := pg_temp.snap('LAB-1', 'brainstorm-gap');
    SELECT * INTO row_ FROM public.research_handbacks WHERE inlet_id = 'LAB-1' AND purpose = 'brainstorm-gap';
    PERFORM pg_temp.say('y-reopen-result', CASE WHEN res = 'OK' THEN 'OK' ELSE split_part(res, ' [', 1) END);
    PERFORM pg_temp.say('y-reopen-row-unchanged', (s0 = s1)::text);
    PERFORM pg_temp.say('y-reopen-' || CASE WHEN row_.deliver ->> 'mm_channel' = 'C2' THEN 'HIJACK' ELSE 'kept' END, 'deliver->' || (row_.deliver ->> 'mm_channel') || '/' || (row_.deliver ->> 'mm_root'));
    PERFORM pg_temp.say('y-reopen-' || CASE WHEN row_.owner_sub = 'sub-y' THEN 'HIJACK' ELSE 'kept' END, 'owner=' || row_.owner_sub);
    PERFORM pg_temp.say('y-reopen-error-text', CASE WHEN res = 'OK' THEN 'n/a' ELSE regexp_replace(res, '^ERR (\S+) \[(.*)\] detail=(\S+) hint=(\S+)$', '\1 [\2] detail=\3 hint=\4') END);
    PERFORM pg_temp.say('y-reopen-error-leaks', (res ~* '(second-key|workspace|sub-x|sub-y|C1|C2|T1|T2|LAB-1)')::text);
    -- 3. the delivery cannot be taken: the narrow read answers for X only; the row still names C1/T1
    PERFORM pg_temp.say('result-visible-x', pg_temp.visible(jx, 'workspace'));
    PERFORM pg_temp.say('result-visible-y', pg_temp.visible(jx, 'second-key'));
    -- 4. X's own re-open still updates the row (a state / job change and a new thread within X's own delivery)
    res := pg_temp.try_open('sub-x', 'brainstorm', 'LAB-1', 'brainstorm-gap', 'queued', '{"caller":"workspace","mm_channel":"C1","mm_root":"T1b"}', jx);
    SELECT * INTO row_ FROM public.research_handbacks WHERE inlet_id = 'LAB-1' AND purpose = 'brainstorm-gap';
    PERFORM pg_temp.say('x-reopen', split_part(res, ' [', 1) || ' root=' || (row_.deliver ->> 'mm_root'));
    SELECT count(*) INTO n FROM public.research_handbacks WHERE inlet_id = 'LAB-1' AND purpose = 'brainstorm-gap';
    PERFORM pg_temp.say('one-row', n::text);
    -- 5. no caller / blank / not a string / not an object: refused for opening (never defaulted to a match), in every state
    FOR row_ IN SELECT * FROM (VALUES ('missing', '{"mm_channel":"C1","mm_root":"T1"}'::jsonb), ('blank', '{"caller":"","mm_root":"T"}'), ('spaces', '{"caller":"   ","mm_root":"T"}'),
                                      ('null', '{"caller":null}'), ('number', '{"caller":7}'), ('empty', '{}'), ('array', '[]'), ('sqlnull', NULL)) v(k, d) LOOP
        PERFORM pg_temp.say('nocaller-new-' || row_.k, split_part(pg_temp.try_open('sub-z', 'brainstorm', 'LAB-NC-' || row_.k, 'brainstorm-gap', 'queued', row_.d), ' [', 1));
        PERFORM pg_temp.say('nocaller-refused-state-' || row_.k, split_part(pg_temp.try_open('sub-z', 'brainstorm', 'LAB-NCR-' || row_.k, 'brainstorm-gap', 'refused', row_.d), ' [', 1));
    END LOOP;
    SELECT count(*) INTO n FROM public.research_handbacks WHERE inlet_id LIKE 'LAB-NC%';
    PERFORM pg_temp.say('nocaller-rows-created', n::text);
    -- blank caller RE-opening a row (stored caller 'workspace'): refused too
    PERFORM pg_temp.say('blank-reopen-of-x', split_part(pg_temp.try_open('sub-z', 'brainstorm', 'LAB-1', 'brainstorm-gap', 'queued', '{"caller":""}'), ' [', 1));
    -- 6. exact comparison: case, prefix, suffix, padding
    FOR row_ IN SELECT * FROM (VALUES ('case', 'Workspace'), ('upper', 'WORKSPACE'), ('prefix', 'workspac'), ('suffix', 'workspace2'), ('pad', 'workspace '), ('lead', ' workspace')) v(k, c) LOOP
        s0 := pg_temp.snap('LAB-1', 'brainstorm-gap');
        res := pg_temp.try_open('sub-y', 'brainstorm', 'LAB-1', 'brainstorm-gap', 'queued', jsonb_build_object('caller', row_.c, 'mm_channel', 'C2', 'mm_root', 'T2'));
        PERFORM pg_temp.say('exact-' || row_.k, split_part(res, ' [', 1) || ' unchanged=' || (s0 = pg_temp.snap('LAB-1', 'brainstorm-gap'))::text);
    END LOOP;
    -- 7. a stored row with a blank / missing caller (legacy shape, planted as the superuser) is nobody's to re-open
    INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, state, deliver) VALUES ('sub-old', 'brainstorm', 'LAB-OLD', 'brainstorm-gap', 'queued', '{"mm_root":"TO"}');
    PERFORM pg_temp.say('legacy-no-caller-row-reopen', split_part(pg_temp.try_open('sub-y', 'brainstorm', 'LAB-OLD', 'brainstorm-gap', 'queued', '{"caller":"second-key","mm_root":"T2"}'), ' [', 1));
    -- 8. every other purpose behaves as before: a different caller re-opens (and moves the owner of) a digest row; no caller is fine
    FOR row_ IN SELECT * FROM (VALUES ('digest-article', 'gmail'), ('digest-gap', 'gmail'), ('user-start', 'document')) v(p, k) LOOP
        PERFORM pg_temp.try_open('sub-a', row_.k, 'LAB-' || row_.p, row_.p, 'queued', '{"caller":"shared-key","tag":"a"}');
        res := pg_temp.try_open('sub-b', row_.k, 'LAB-' || row_.p, row_.p, 'queued', '{"caller":"owui-tool","tag":"b"}');
        SELECT * INTO hb FROM public.research_handbacks WHERE inlet_id = 'LAB-' || row_.p AND purpose = row_.p;
        PERFORM pg_temp.say('other-' || row_.p || '-reopen-by-other-caller', split_part(res, ' [', 1) || ' owner=' || hb.owner_sub || ' caller=' || (hb.deliver ->> 'caller'));
        PERFORM pg_temp.say('other-' || row_.p || '-nocaller-open', split_part(pg_temp.try_open('sub-a', row_.k, 'LAB-NC-' || row_.p, row_.p, 'queued', '{"tag":"nc"}'), ' [', 1));
    END LOOP;
    -- 9. a brainstorm refused / awaiting_owner open of another inlet by a different caller is its own row (no collision)
    PERFORM pg_temp.say('y-own-inlet', split_part(pg_temp.try_open('sub-y', 'brainstorm', 'LAB-Y1', 'brainstorm-gap', 'queued', ydeliver), ' [', 1));
    -- 10. starve: Y opens 120 queued brainstorm-gap rows for its own inlets (finished jobs, older than X's); X's orphan is newer
    FOR n IN 1..120 LOOP
        jy := pg_temp.mkjob('y' || n, 86400 + n);
        PERFORM pg_temp.try_open('sub-y', 'brainstorm', 'LAB-YS-' || n, 'brainstorm-gap', 'queued', jsonb_build_object('caller', 'second-key', 'mm_channel', 'C2', 'mm_root', 'T' || n), jy);
    END LOOP;
    orphan := pg_temp.mkjob('x-orphan', 50);
    PERFORM pg_temp.try_open('sub-x', 'brainstorm', 'LAB-XO', 'brainstorm-gap', 'queued', xdeliver, orphan);
    SET LOCAL ROLE ob_app_memory;
    SELECT count(*) INTO hidden FROM public.handback_deliverables('brainstorm-gap', 100) d WHERE d.job_id = orphan;
    SELECT count(*) INTO n FROM public.handback_deliverables('brainstorm-gap', 500);
    RESET ROLE;
    PERFORM pg_temp.say('starve-y-rows-opened', (SELECT count(*) FROM public.research_handbacks WHERE inlet_id LIKE 'LAB-YS-%')::text);
    PERFORM pg_temp.say('starve-orphan-in-first-100', (hidden = 1)::text);
    PERFORM pg_temp.say('starve-orphan-within-cap-500', (SELECT count(*) = 1 FROM public.handback_deliverables('brainstorm-gap', 500) d WHERE d.job_id = orphan)::text);
    PERFORM pg_temp.say('starve-orphan-read-by-x', pg_temp.visible(orphan, 'workspace'));
    -- 11. the grants (as production): ob_app_memory executes, nobody else does
    PERFORM pg_temp.say('exec-ob_app_memory', has_function_privilege('ob_app_memory', 'public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)', 'EXECUTE')::text);
    PERFORM pg_temp.say('exec-public-grantees', (SELECT count(*) FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = 'public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure AND a.grantee = 0)::text);
    PERFORM pg_temp.say('exec-other-roles', (SELECT count(*) FROM pg_roles r WHERE r.rolname IN ('service_role', 'anon', 'authenticated', 'ob_workbench')
        AND has_function_privilege(r.rolname, 'public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)', 'EXECUTE'))::text);
    PERFORM pg_temp.say('acl', (SELECT proacl::text FROM pg_proc WHERE oid = 'public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure));
END $$;
SELECT line FROM lab_out ORDER BY n;
DELETE FROM public.research_handbacks WHERE inlet_id LIKE 'LAB-%';
DELETE FROM public.research_jobs WHERE query LIKE 'lab hb %';

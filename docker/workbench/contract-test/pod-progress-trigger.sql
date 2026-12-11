-- rwr-pod-progress-api, slot 809's trigger in a real database (run-pod-progress-tests.ps1 [5b]): a rendering request does not go backwards, a
-- start-over is allowed, an unknown stage text lands as written, and out-of-range values are refused. Prints one 'P9 ok:' notice per rule and
-- raises 'P9 FAIL:' on the first broken one. Leaves no row behind.
\set ON_ERROR_STOP on
DO $$
DECLARE
    tid TEXT;
    rid UUID;
    s TEXT;
    p REAL;
BEGIN
    SELECT id INTO tid FROM public.podcast_teams ORDER BY id LIMIT 1;
    IF tid IS NULL THEN RAISE EXCEPTION 'P9 FAIL: no team in the lab database'; END IF;
    INSERT INTO public.podcast_render_requests (requester_sub, actor_sub, team_id, title, input, state, stage, stage_progress)
        VALUES ('lab-p9', 'lab-p9', tid, 'p9 trigger', '{}'::jsonb, 'rendering', 'voices', 0.5) RETURNING id INTO rid;

    UPDATE public.podcast_render_requests SET stage = 'script', stage_progress = 0.1 WHERE id = rid;
    SELECT stage, stage_progress INTO s, p FROM public.podcast_render_requests WHERE id = rid;
    IF s <> 'voices' OR abs(p - 0.5) > 0.0001 THEN RAISE EXCEPTION 'P9 FAIL: an earlier stage moved a rendering request (%:%)', s, p; END IF;
    RAISE NOTICE 'P9 ok: an update to an earlier stage (script 0.1) leaves voices 0.5';

    UPDATE public.podcast_render_requests SET stage_progress = 0.2 WHERE id = rid;
    SELECT stage_progress INTO p FROM public.podcast_render_requests WHERE id = rid;
    IF abs(p - 0.5) > 0.0001 THEN RAISE EXCEPTION 'P9 FAIL: a smaller fraction moved the bar back (%)', p; END IF;
    RAISE NOTICE 'P9 ok: a smaller fraction of the same stage leaves the larger';

    UPDATE public.podcast_render_requests SET stage_progress = 0.9 WHERE id = rid;
    SELECT stage_progress INTO p FROM public.podcast_render_requests WHERE id = rid;
    IF abs(p - 0.9) > 0.0001 THEN RAISE EXCEPTION 'P9 FAIL: a larger fraction was refused (%)', p; END IF;
    RAISE NOTICE 'P9 ok: a larger fraction is taken';

    UPDATE public.podcast_render_requests SET stage = 'mixing', stage_progress = 0 WHERE id = rid;
    SELECT stage, stage_progress INTO s, p FROM public.podcast_render_requests WHERE id = rid;
    IF s <> 'mixing' OR p <> 0 THEN RAISE EXCEPTION 'P9 FAIL: the next stage was refused (%:%)', s, p; END IF;
    RAISE NOTICE 'P9 ok: the next stage is taken, at 0';

    UPDATE public.podcast_render_requests SET state = 'queued', stage = NULL, stage_progress = NULL WHERE id = rid;
    UPDATE public.podcast_render_requests SET state = 'rendering', stage = 'script', stage_progress = 0 WHERE id = rid;
    SELECT stage INTO s FROM public.podcast_render_requests WHERE id = rid;
    IF s <> 'script' THEN RAISE EXCEPTION 'P9 FAIL: a request that started over was held to its old stage (%)', s; END IF;
    RAISE NOTICE 'P9 ok: a request that left rendering and started over starts at script';

    UPDATE public.podcast_render_requests SET stage = 'something-new', stage_progress = 0.9 WHERE id = rid;
    SELECT stage INTO s FROM public.podcast_render_requests WHERE id = rid;
    IF s <> 'something-new' THEN RAISE EXCEPTION 'P9 FAIL: an unknown stage did not land (%)', s; END IF;
    RAISE NOTICE 'P9 ok: a stage the trigger does not know is stored as written';

    BEGIN
        UPDATE public.podcast_render_requests SET stage = repeat('x', 41) WHERE id = rid;
        RAISE EXCEPTION 'P9 FAIL: a 41-character stage was accepted';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'P9 ok: a stage of 41 characters is refused';
    END;
    BEGIN
        UPDATE public.podcast_render_requests SET stage_progress = 1.5 WHERE id = rid;
        RAISE EXCEPTION 'P9 FAIL: a fraction above 1 was accepted';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'P9 ok: a fraction above 1 is refused';
    END;
    BEGIN
        UPDATE public.podcast_render_requests SET stage_durations = '[1]'::jsonb WHERE id = rid;
        RAISE EXCEPTION 'P9 FAIL: stage_durations accepted a non-object';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'P9 ok: stage_durations must be an object';
    END;
    DELETE FROM public.podcast_render_requests WHERE id = rid;
END $$;

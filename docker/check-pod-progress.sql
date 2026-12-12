-- Read-only check of slot 809 (rwr-pod-progress-api): run after init-pod-progress.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-pod-progress.sql
-- Prints one row per check; ok = t. Changes nothing (no INSERT, UPDATE, DELETE or DDL).
SELECT 'the four columns exist on podcast_render_requests' AS check,
       (SELECT count(*) = 4 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'podcast_render_requests'
           AND column_name IN ('stage', 'stage_progress', 'stage_started_at', 'stage_durations')) AS ok
UNION ALL SELECT 'stage has no value list (an unknown stage lands; the workbench maps it)',
       NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
                    WHERE r.relname = 'podcast_render_requests' AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%stage%script%')
UNION ALL SELECT 'stage_durations is NOT NULL, default {}',
       (SELECT is_nullable = 'NO' AND column_default LIKE '''{}''%' FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'podcast_render_requests' AND column_name = 'stage_durations')
UNION ALL SELECT 'the forward-only trigger exists',
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_podcast_request_stage_forward' AND tgrelid = 'public.podcast_render_requests'::regclass AND NOT tgisinternal)
UNION ALL SELECT 'no request has a stage outside rendering that is a lie (a queued row has no stage)',
       (SELECT count(*) = 0 FROM public.podcast_render_requests WHERE state = 'queued' AND stage IS NOT NULL)
UNION ALL SELECT 'the podcast door role can update the columns (ob_rest_podcast; table-level UPDATE from slot 450)',
       (SELECT count(*) = 4 FROM information_schema.columns c
         WHERE c.table_schema = 'public' AND c.table_name = 'podcast_render_requests'
           AND c.column_name IN ('stage', 'stage_progress', 'stage_started_at', 'stage_durations')
           AND has_column_privilege('ob_rest_podcast', 'public.podcast_render_requests', c.column_name, 'UPDATE'))
UNION ALL SELECT 'the table keeps row level security',
       (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.podcast_render_requests'::regclass);

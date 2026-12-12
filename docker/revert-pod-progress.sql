-- Revert init-pod-progress.sql (research-workbench-redesign rwr-pod-progress-api; slot 809).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-pod-progress.sql
--
-- Put the previous openbrain-workbench and openbrain-podcast images back FIRST (the new ones read and write these columns).
-- THIS DISCARDS every stored stage, fraction, stage start and stage duration (the basis of "ready in about N min"; take a pg_dump first if
-- any of it matters). Requests, episodes and slot 330's columns are untouched; the schema afterwards is the one before 809.
\set ON_ERROR_STOP on
BEGIN;

DROP TRIGGER IF EXISTS trg_podcast_request_stage_forward ON public.podcast_render_requests;
DROP FUNCTION IF EXISTS public.podcast_request_stage_forward();
ALTER TABLE public.podcast_render_requests
    DROP COLUMN IF EXISTS stage,
    DROP COLUMN IF EXISTS stage_progress,
    DROP COLUMN IF EXISTS stage_started_at,
    DROP COLUMN IF EXISTS stage_durations;

COMMIT;
NOTIFY pgrst, 'reload schema';

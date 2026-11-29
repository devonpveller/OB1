-- Read-only check of slot 770 (rwr-voices-last-episode): run after init-last-episode-notes.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-last-episode-notes.sql
-- Prints one row per check; ok = t. Changes nothing (no INSERT, UPDATE, DELETE or DDL).
SELECT 'the six columns exist on podcast_presenters' AS check,
       (SELECT count(*) = 6 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'podcast_presenters'
           AND column_name IN ('last_episode_notes', 'last_episode_notes_at', 'last_episode_id', 'last_digest_notes', 'last_digest_notes_at', 'last_digest_id')) AS ok
UNION ALL SELECT 'last_episode_notes is NOT NULL, default empty',
       (SELECT is_nullable = 'NO' AND column_default LIKE '''''%' FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'podcast_presenters' AND column_name = 'last_episode_notes')
UNION ALL SELECT 'the length is capped at 1000',
       EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
                WHERE r.relname = 'podcast_presenters' AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%last_episode_notes%1000%')
UNION ALL SELECT 'no presenter has notes before an episode wrote them (every row is none or has a timestamp)',
       (SELECT count(*) = 0 FROM public.podcast_presenters p
         WHERE coalesce(to_jsonb(p) ->> 'last_episode_notes', '') <> '' AND to_jsonb(p) ->> 'last_episode_notes_at' IS NULL)   -- to_jsonb: prints, never errors, on a reverted schema
UNION ALL SELECT 'the podcast door role can update exactly the six columns (ob_rest_podcast; slot 450 re-run after 770)',
       (SELECT count(*) = 6 FROM information_schema.columns c
         WHERE c.table_schema = 'public' AND c.table_name = 'podcast_presenters'
           AND c.column_name IN ('last_episode_notes', 'last_episode_notes_at', 'last_episode_id', 'last_digest_notes', 'last_digest_notes_at', 'last_digest_id')
           AND has_column_privilege('ob_rest_podcast', 'public.podcast_presenters', c.column_name, 'UPDATE'))
UNION ALL SELECT 'the podcast door role can NOT update any other column of the table',
       (SELECT count(*) = 0 FROM information_schema.columns c
         WHERE c.table_schema = 'public' AND c.table_name = 'podcast_presenters'
           AND c.column_name NOT IN ('last_episode_notes', 'last_episode_notes_at', 'last_episode_id', 'last_digest_notes', 'last_digest_notes_at', 'last_digest_id')
           AND has_column_privilege('ob_rest_podcast', 'public.podcast_presenters', c.column_name, 'UPDATE'))
UNION ALL SELECT 'the table keeps row level security',
       (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.podcast_presenters'::regclass);

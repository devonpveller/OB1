-- Read-only check of slot 770 (rwr-voices-last-episode): run after init-last-episode-notes.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-last-episode-notes.sql
-- Prints one row per check; ok = t. Changes nothing (no INSERT, UPDATE, DELETE or DDL).
SELECT 'the three columns exist on podcast_presenters' AS check,
       (SELECT count(*) = 3 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'podcast_presenters'
           AND column_name IN ('last_episode_notes', 'last_episode_notes_at', 'last_episode_id')) AS ok
UNION ALL SELECT 'last_episode_notes is NOT NULL, default empty',
       (SELECT is_nullable = 'NO' AND column_default LIKE '''''%' FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'podcast_presenters' AND column_name = 'last_episode_notes')
UNION ALL SELECT 'the length is capped at 1000',
       EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
                WHERE r.relname = 'podcast_presenters' AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%last_episode_notes%1000%')
UNION ALL SELECT 'no presenter has notes before an episode wrote them (every row is none or has a timestamp)',
       (SELECT count(*) = 0 FROM public.podcast_presenters WHERE last_episode_notes <> '' AND last_episode_notes_at IS NULL)
UNION ALL SELECT 'the table keeps row level security',
       (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.podcast_presenters'::regclass);

-- Revert init-last-episode-notes.sql (research-workbench-redesign rwr-voices-last-episode; slot 770).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-last-episode-notes.sql
--
-- Put the previous openbrain-workbench and openbrain-podcast images back FIRST (the new ones read these columns).
-- THIS DISCARDS every presenter's stored notes from last episode (take a pg_dump first if any of it matters). Presenters, voices,
-- teams and slot 560's columns are untouched; the schema afterwards is the one before 770.
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE public.podcast_presenters
    DROP COLUMN IF EXISTS last_episode_notes,
    DROP COLUMN IF EXISTS last_episode_notes_at,
    DROP COLUMN IF EXISTS last_episode_id,
    DROP COLUMN IF EXISTS last_digest_notes,
    DROP COLUMN IF EXISTS last_digest_notes_at,
    DROP COLUMN IF EXISTS last_digest_id;

COMMIT;
NOTIFY pgrst, 'reload schema';

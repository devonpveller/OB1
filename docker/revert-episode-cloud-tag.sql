-- Revert init-episode-cloud-tag.sql (rwr-episode-cloud-tag, slot 761).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-episode-cloud-tag.sql
-- ORDER: put the PREVIOUS workbench image back FIRST (the new image calls these functions; without them it lists every input as
-- unreachable and tags nothing, but it is cleaner to roll the image back), then this file.
-- Drops the three functions and the record table (THIS DISCARDS the record of which tags a share added).
-- The cloud tags already written on ideas, private reports and claims (metadata.share = 'cloud') STAY: they are the owner's data,
-- and a tag that may already have let a cloud provider read the text cannot be taken back by dropping a table. To clear them by
-- hand: take a pg_dump first, then for each kind
--   UPDATE public.ideas SET metadata = metadata - 'share' WHERE metadata ->> 'share' = 'cloud';
-- (and research_private_reports, inlet_private_claims) - but that also clears tags the owner set before any share: only do it
-- when no cloud route is in use. Nothing else changes. Idempotent: a second run changes nothing.
\set ON_ERROR_STOP on
BEGIN;
DROP FUNCTION IF EXISTS public.episode_cloud_untag(TEXT, UUID);
DROP FUNCTION IF EXISTS public.episode_cloud_tag(TEXT, UUID, JSONB);
DROP FUNCTION IF EXISTS public.episode_cloud_state(TEXT, JSONB);
DROP TABLE IF EXISTS public.podcast_episode_cloud_tags;
COMMIT;
NOTIFY pgrst, 'reload schema';

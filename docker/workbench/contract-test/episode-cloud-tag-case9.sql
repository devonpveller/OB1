-- rwr-episode-cloud-tag, test plan Case 9: slot 761 in a real database. Lab only (run-episode-from-tests.ps1 [5d]), run as
-- the superuser; the three functions are called as ob_workbench (SET ROLE). Every assertion RAISEs on failure; each success
-- emits "C9 ok: <what>". Plants its own rows (owner subs c9-a, c9-b); the lab database is discarded.
\set ON_ERROR_STOP on
CREATE SCHEMA IF NOT EXISTS c9h;
GRANT USAGE ON SCHEMA c9h TO PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA c9h GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
CREATE OR REPLACE FUNCTION c9h.ok(p_cond BOOLEAN, p_what TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'C9 FAIL: %', p_what; END IF;
  RAISE NOTICE 'C9 ok: %', p_what;
END $$;
CREATE OR REPLACE FUNCTION c9h.refused(p_sql TEXT, p_what TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'C9 ok: refused (42501): %', p_what; RETURN; END;
  RAISE EXCEPTION 'C9 FAIL: not refused: %', p_what;
END $$;

GRANT EXECUTE ON FUNCTION c9h.ok(BOOLEAN, TEXT), c9h.refused(TEXT, TEXT) TO PUBLIC;

-- the claims below are copied from a row of public.claims: if the lab's fixtures left none, seed one (a missing row would plant
-- no claim and every claim assertion would fail with a message about a count, not about this)
INSERT INTO public.claims (text, content_hash) SELECT 'C9 seed claim', md5('c9-seed') WHERE NOT EXISTS (SELECT 1 FROM public.claims);
SELECT c9h.ok(EXISTS (SELECT 1 FROM public.claims), 'public.claims has a row to copy the private claims from');

-- plant
INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub) VALUES
  ('c9000000-0000-4000-8000-0000000000a1', 'C9 A idea', 'x', 'new', 1, 'c9-a', 'c9-a'),
  ('c9000000-0000-4000-8000-0000000000b1', 'C9 B idea', 'x', 'new', 1, 'c9-b', 'c9-b');
INSERT INTO public.inlet_private_claims
SELECT (jsonb_populate_record(NULL::public.inlet_private_claims, to_jsonb(c) || jsonb_build_object(
          'id', 'c9000000-0000-4000-8000-0000000000a2'::uuid, 'text', 'C9 A claim', 'text_hash', md5('c9a'),
          'inlet_owner_sub', 'c9-a', 'inlet_batch', gen_random_uuid(), 'metadata', '{}'::jsonb))).*
  FROM public.claims c ORDER BY c.id LIMIT 1;
INSERT INTO public.inlet_private_claims
SELECT (jsonb_populate_record(NULL::public.inlet_private_claims, to_jsonb(c) || jsonb_build_object(
          'id', 'c9000000-0000-4000-8000-0000000000a3'::uuid, 'text', 'C9 A claim already cloud', 'text_hash', md5('c9a3'),
          'inlet_owner_sub', 'c9-a', 'inlet_batch', gen_random_uuid(), 'metadata', '{"share":"cloud"}'::jsonb))).*
  FROM public.claims c ORDER BY c.id LIMIT 1;
INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES
  ('c9000000-0000-4000-8000-0000000000a4', 'c9-rk', 'c9-a', 'C9 A report', 'x');
INSERT INTO public.podcast_episodes (id, owner_sub, shared, title, audio_format, seconds, archive_dir) VALUES
  ('c9000000-0000-4000-8000-0000000000e1', 'c9-a', false, 'C9 episode A', 'mp3', 1, '/c9/a'),
  ('c9000000-0000-4000-8000-0000000000e2', 'c9-b', false, 'C9 episode B', 'mp3', 1, '/c9/b');

SELECT c9h.ok((SELECT count(*) FROM public.ideas WHERE metadata ? 'share' AND id::text LIKE 'c9000000%') = 0, 'planted ideas carry no tag');

-- the items a share lists: A's idea, B's idea, A's claim, A's already-cloud claim, A's report, a run (no column)
\set items '''[{"type":"idea","id":"c9000000-0000-4000-8000-0000000000a1"},{"type":"idea","id":"c9000000-0000-4000-8000-0000000000b1"},{"type":"claim","id":"c9000000-0000-4000-8000-0000000000a2"},{"type":"claim","id":"c9000000-0000-4000-8000-0000000000a3"},{"type":"report","id":"c9000000-0000-4000-8000-0000000000a4"},{"type":"run","id":"c9000000-0000-4000-8000-0000000000f1"}]'''

SET ROLE ob_workbench;
SELECT c9h.ok((SELECT count(*) FROM public.episode_cloud_state('c9-a', :items::jsonb)) = 4, 'episode_cloud_state returns A''s four rows, none for B''s idea or the run');
SELECT c9h.ok((SELECT count(*) FROM public.episode_cloud_state('c9-a', :items::jsonb) WHERE state = 'cloud') = 1, 'exactly the already-cloud claim is cloud');
SELECT c9h.ok((SELECT count(*) FROM public.episode_cloud_tag('c9-a', 'c9000000-0000-4000-8000-0000000000e1', :items::jsonb)) = 3, 'episode_cloud_tag returns exactly the three listed-not-yet-cloud rows');
SELECT c9h.ok((SELECT count(*) FROM public.episode_cloud_tag('c9-a', 'c9000000-0000-4000-8000-0000000000e1', :items::jsonb)) = 0, 'a second call tags nothing');
SELECT c9h.refused($$SELECT * FROM public.episode_cloud_tag('c9-a', 'c9000000-0000-4000-8000-0000000000e2', '[]')$$, 'tagging for another user''s episode');
SELECT c9h.refused($$SELECT * FROM public.episode_cloud_untag('c9-a', 'c9000000-0000-4000-8000-0000000000e2')$$, 'untagging another user''s episode');
SELECT c9h.refused($$SELECT count(*) FROM public.podcast_episode_cloud_tags$$, 'SELECT of the record table as ob_workbench');
SELECT c9h.refused($$DELETE FROM public.podcast_episode_cloud_tags$$, 'DELETE on the record table as ob_workbench');
RESET ROLE;

SELECT c9h.ok((SELECT metadata ->> 'share' FROM public.ideas WHERE id = 'c9000000-0000-4000-8000-0000000000a1') = 'cloud', 'A idea is tagged cloud');
SELECT c9h.ok((SELECT metadata ->> 'share' FROM public.ideas WHERE id = 'c9000000-0000-4000-8000-0000000000b1') IS NULL, 'B idea keeps its marker (untagged)');
SELECT c9h.ok((SELECT metadata ->> 'share' FROM public.inlet_private_claims WHERE id = 'c9000000-0000-4000-8000-0000000000a2') = 'cloud', 'A claim is tagged cloud');
SELECT c9h.ok((SELECT metadata ->> 'share' FROM public.research_private_reports WHERE id = 'c9000000-0000-4000-8000-0000000000a4') = 'cloud', 'A report is tagged cloud');
SELECT c9h.ok((SELECT count(*) FROM public.podcast_episode_cloud_tags WHERE episode_id = 'c9000000-0000-4000-8000-0000000000e1') = 3, 'three records: the already-cloud claim has none');
SELECT c9h.ok((SELECT status FROM public.ideas WHERE id = 'c9000000-0000-4000-8000-0000000000a1') = 'new', 'tagging left the idea''s other fields alone (write guard did not trip)');

-- the other app roles: the three functions are refused
DO $$ DECLARE r TEXT; BEGIN
  FOREACH r IN ARRAY ARRAY['service_role', 'authenticated', 'anon'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('SET ROLE %I', r);
      PERFORM c9h.refused($q$SELECT * FROM public.episode_cloud_state('c9-a', '[]')$q$, 'episode_cloud_state as ' || r);
      PERFORM c9h.refused($q$SELECT * FROM public.episode_cloud_tag('c9-a', 'c9000000-0000-4000-8000-0000000000e1', '[]')$q$, 'episode_cloud_tag as ' || r);
      PERFORM c9h.refused($q$SELECT * FROM public.episode_cloud_untag('c9-a', 'c9000000-0000-4000-8000-0000000000e1')$q$, 'episode_cloud_untag as ' || r);
      RESET ROLE;
    END IF;
  END LOOP;
END $$;

-- unshare: removes exactly the three this episode added; the already-cloud claim keeps its tag
SET ROLE ob_workbench;
SELECT c9h.ok((SELECT count(*) FROM public.episode_cloud_untag('c9-a', 'c9000000-0000-4000-8000-0000000000e1')) = 3, 'episode_cloud_untag removes exactly the three it added');
RESET ROLE;
SELECT c9h.ok((SELECT metadata ->> 'share' FROM public.inlet_private_claims WHERE id = 'c9000000-0000-4000-8000-0000000000a3') = 'cloud', 'the claim that was cloud before the share keeps its tag');
SELECT c9h.ok(NOT (SELECT metadata ? 'share' FROM public.ideas WHERE id = 'c9000000-0000-4000-8000-0000000000a1'), 'A idea tag removed');
SELECT c9h.ok((SELECT count(*) FROM public.podcast_episode_cloud_tags WHERE episode_id = 'c9000000-0000-4000-8000-0000000000e1') = 0, 'records removed with the unshare');

-- share-path rollback on a real database: the tag function's writes (the metadata tag AND the record) live in the caller's
-- transaction, so a share refused after tagging (setShared's cloud-tag-mismatch is thrown inside that transaction) leaves
-- nothing behind. Here the real function runs inside BEGIN ... ROLLBACK.
BEGIN;
SET LOCAL ROLE ob_workbench;
SELECT c9h.ok((SELECT count(*) FROM public.episode_cloud_tag('c9-a', 'c9000000-0000-4000-8000-0000000000e1',
  '[{"type":"idea","id":"c9000000-0000-4000-8000-0000000000a1"}]'::jsonb)) = 1, 'inside the transaction the idea is tagged and recorded');
RESET ROLE;
SELECT c9h.ok((SELECT metadata ->> 'share' FROM public.ideas WHERE id = 'c9000000-0000-4000-8000-0000000000a1') = 'cloud', '(control) the tag is visible inside the transaction');
ROLLBACK;
SELECT c9h.ok(NOT (SELECT metadata ? 'share' FROM public.ideas WHERE id = 'c9000000-0000-4000-8000-0000000000a1'), 'after ROLLBACK the idea is not tagged');
SELECT c9h.ok((SELECT count(*) FROM public.podcast_episode_cloud_tags WHERE episode_id = 'c9000000-0000-4000-8000-0000000000e1') = 0, 'after ROLLBACK no record was left');

-- stale records are a legitimate state and the check file must not call them wrong: share again, then the owner clears a tag by
-- hand and deletes an input. The runner runs check-episode-cloud-tag.sql right after this file, with the episode still shared.
SET ROLE ob_workbench;
SELECT c9h.ok((SELECT count(*) FROM public.episode_cloud_tag('c9-a', 'c9000000-0000-4000-8000-0000000000e1',
  '[{"type":"idea","id":"c9000000-0000-4000-8000-0000000000a1"},{"type":"report","id":"c9000000-0000-4000-8000-0000000000a4"}]'::jsonb)) = 2, 'a second share tags the idea and the report again');
RESET ROLE;
UPDATE public.podcast_episodes SET shared = true WHERE id = 'c9000000-0000-4000-8000-0000000000e1';
UPDATE public.ideas SET metadata = metadata - 'share' WHERE id = 'c9000000-0000-4000-8000-0000000000a1';
DELETE FROM public.research_private_reports WHERE id = 'c9000000-0000-4000-8000-0000000000a4';
SELECT c9h.ok((SELECT count(*) FROM public.podcast_episode_cloud_tags WHERE episode_id = 'c9000000-0000-4000-8000-0000000000e1') = 2, 'two stale records stand (one tag cleared by hand, one input deleted)');

-- ============================================================
-- Notes from last episode (research-workbench-redesign rwr-voices-last-episode). Slot 770.
-- A presenter's "notes from last episode": plain text cut from what the presenter said in their previous episode, stored on the
-- presenter's own row after the episode is voiced, read into the next script's cast block, shown to the owner on the Cast and
-- voices screen, and cleared by the owner. Three columns on slot 330/560's podcast_presenters, nothing else:
--   last_episode_notes     TEXT, '' = none (a person clearing it writes ''); at most 1000 characters (the writer cuts at 800)
--   last_episode_notes_at  TIMESTAMPTZ, when it was written (NULL = never)
--   last_episode_id        TEXT, the podcast_episodes id it came from (a plain reference, not a key: deleting an episode keeps the text)
--   last_episode_kind      TEXT, what kind of episode wrote it: 'topic' (shared-knowledge material: any later episode of the owner's may read it)
--                          or 'digest' (built from the owner's mail and links: ONLY a later daily digest reads it, which is private, local-model
--                          and not shareable); '' = none. A reader that is not the digest never reads 'digest' notes (operator 2026-11-29).
-- Privacy: the text is the owner's alone. The workbench's presenter read returns it only where p.owner_sub is the caller (null for
-- anyone else, a shared presenter included); a copy never carries it (copyPresenterRow lists its columns); the podcast service
-- writes it only under owner_sub = the episode's owner and reads it only where the row's owner is the one rendering. No model is
-- asked for it (it is cut from the transcript), so nothing here adds an egress path or a key.
-- Every default reads as "none", so every existing presenter renders exactly as before. No row is changed, moved or deleted.
-- Rights: the columns inherit slot 330's table rights (service_role ALL, RLS on); this file grants and revokes nothing itself. The podcast
-- service writes through the REST door as ob_rest_podcast, which holds only SELECT on podcast_presenters: its UPDATE of exactly these
-- four columns is a line in slot 450's door map (init-rest-door-auth.sql, "objects of LATER slots", slot 770). On a fresh volume the
-- chain's last mount (990, 450 again) grants it. ON LIVE, RE-RUN init-rest-door-auth.sql (slot 450) AFTER THIS FILE: until it has run
-- the podcast service's write is refused (permission denied) and no presenter gets notes. check-last-episode-notes.sql shows both.
-- Idempotent (IF NOT EXISTS). Fresh-volume slot 770 (after 560); live: a fresh DB backup, then psql -f BEFORE the new workbench and
-- openbrain-podcast images (both fall back to the old columns while it is missing), then init-rest-door-auth.sql again. Check: check-last-episode-notes.sql (read-only).
-- Revert: put the previous workbench and podcast images back FIRST, then revert-last-episode-notes.sql (discards every stored note).
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE public.podcast_presenters
    ADD COLUMN IF NOT EXISTS last_episode_notes    TEXT NOT NULL DEFAULT '' CHECK (char_length(last_episode_notes) <= 1000),
    ADD COLUMN IF NOT EXISTS last_episode_notes_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_episode_id       TEXT,
    ADD COLUMN IF NOT EXISTS last_episode_kind     TEXT NOT NULL DEFAULT '' CHECK (last_episode_kind IN ('', 'topic', 'digest'));

COMMIT;
NOTIFY pgrst, 'reload schema';

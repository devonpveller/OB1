-- ============================================================
-- Podcast pins (research-workbench redesign, rwr-pod-pins-api; plan 02-BUILD-PLAN.md, V8). Slot 810.
--
-- What this file adds, and only this:
--   podcast_pins   one person's mark on one moment of one episode, with an optional note.
--                    owner_sub     the identity seam's subject_sub of the PINNER (not the episode's owner). Every read and every write
--                                  filters by it; another person's pin is never selected, counted, edited or removed. A pin on a SHARED
--                                  episode is the pinner's own row: the episode's owner never sees it.
--                    episode_id    the podcast_episodes row (ON DELETE CASCADE: no episode, no pin). Whether the pinner may still OPEN the
--                                  episode (their own, or shared now) is decided on every read by the workbench's SQL, so an episode
--                                  unshared later stops returning the pinner's pins, and sharing it again brings them back.
--                    position_ms   the moment, in whole milliseconds from the start (the workbench refuses one past the episode's end).
--                    note          the pinner's text, '' = none, at most 500 characters. PRIVATE text: nothing but the pinner's own reads
--                                  and their data export reads it (no view, no function, no shared search, no corpus).
--
-- ob_workbench ALONE reads or writes the table (slot 480's role; RLS enabled and FORCED, ONE policy). init-grants.sql's default privileges
-- hand a new table to service_role (and ob_app_memory inherits service_role, which ob_workbench is a member of), so every other right is
-- taken back, PUBLIC and column-level grants included, exactly as slots 794 / 802 / 804 do: service_role, anon, ob_app_memory and any
-- other login reach nothing (PostgREST included). ob_workbench holds SELECT, INSERT, UPDATE, DELETE (a person removes their own pin).
-- Needs slot 480 (the role) and slot 330 (podcast_episodes, init-podcasts.sql). Nothing else is created, changed, moved or read.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-podcast-pins.sql
-- Refused (nothing changed) unless those slots are applied. Idempotent; one transaction, lock_timeout 10s (a new table and a reference
-- to podcast_episodes: a short SHARE ROW EXCLUSIVE lock on it, no scan). Live: a fresh DB backup, psql -f BEFORE the new workbench image,
-- then check-podcast-pins.sql (read-only). Revert: put the previous workbench image back FIRST, then revert-podcast-pins.sql (discards
-- every pin and note).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'podcast pins: slot 480 (init-owner-private-view.sql, the ob_workbench role) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regclass('public.podcast_episodes') IS NULL
       OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'podcast_episodes' AND column_name = 'shared')
       OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'podcast_episodes' AND column_name = 'owner_sub') THEN
        RAISE EXCEPTION 'podcast pins: slot 330 (init-podcasts.sql, podcast_episodes with owner_sub and shared) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.podcast_pins (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_sub   TEXT NOT NULL CHECK (owner_sub <> ''),
    episode_id  UUID NOT NULL REFERENCES public.podcast_episodes (id) ON DELETE CASCADE,
    position_ms INTEGER NOT NULL CHECK (position_ms >= 0),
    note        TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_podcast_pins_owner_episode ON public.podcast_pins (owner_sub, episode_id, position_ms);
CREATE INDEX IF NOT EXISTS idx_podcast_pins_owner_created ON public.podcast_pins (owner_sub, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_podcast_pins_episode ON public.podcast_pins (episode_id);

-- the direct grant FIRST: ob_workbench must never be without a right the workbench uses
GRANT SELECT, INSERT, UPDATE, DELETE ON public.podcast_pins TO ob_workbench;

ALTER TABLE public.podcast_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.podcast_pins FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS podcast_pins_workbench ON public.podcast_pins;
CREATE POLICY podcast_pins_workbench ON public.podcast_pins FOR ALL TO ob_workbench USING (true) WITH CHECK (true);

DO $$
DECLARE r RECORD;
BEGIN
    REVOKE ALL ON public.podcast_pins FROM PUBLIC;
    FOR r IN SELECT DISTINCT ro.rolname AS grantee
               FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE c.oid = 'public.podcast_pins'::regclass
                AND NOT ro.rolsuper AND ro.oid <> c.relowner AND ro.rolname <> 'ob_workbench' LOOP
        EXECUTE format('REVOKE ALL ON public.podcast_pins FROM %I', r.grantee);
    END LOOP;
    -- a column-level grant to anyone but ob_workbench would read around the table-level revoke
    FOR r IN SELECT DISTINCT a.attname, ro.rolname AS grantee
               FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attacl IS NOT NULL AND NOT a.attisdropped,
                    aclexplode(a.attacl) x JOIN pg_roles ro ON ro.oid = x.grantee
              WHERE c.oid = 'public.podcast_pins'::regclass
                AND NOT ro.rolsuper AND ro.oid <> c.relowner AND ro.rolname <> 'ob_workbench' LOOP
        EXECUTE format('REVOKE ALL (%I) ON public.podcast_pins FROM %I', r.attname, r.grantee);
    END LOOP;
END $$;
COMMENT ON TABLE public.podcast_pins IS
  'rwr-pod-pins-api (slot 810): one person''s pins on episode moments (owner_sub = the pinner, also on a shared episode), with a private note. ob_workbench only; RLS forced.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'podcast pins: podcast_pins is in place (ob_workbench alone; RLS forced)'; END $$;
COMMIT;
NOTIFY pgrst, 'reload schema';

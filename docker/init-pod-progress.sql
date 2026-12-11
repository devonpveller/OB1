-- ============================================================
-- Which step an episode is on (research-workbench-redesign rwr-pod-progress-api). Slot 809.
-- openbrain-podcast reports a stage into the render request's own row while it renders; the workbench reads it back to the
-- requester's list ("Writing the script - step 1 of 3", a progress bar, "ready in about N min"). Four columns on slot 330's
-- podcast_render_requests, nothing else:
--   stage            TEXT, NULL = no stage reported (queued, or an old render service). The service writes 'script' | 'voices' | 'mixing';
--                    NO CHECK on the value on purpose: a stage the app does not know must still land, and the workbench maps it to a
--                    generic line (it never passes this text on). At most 40 characters.
--   stage_progress   REAL 0..1, how far through THAT stage (the turns voiced so far); NULL = not known.
--   stage_started_at TIMESTAMPTZ, when the current stage began (the time left in it is read from this).
--   stage_durations  JSONB object {"script": ms, "voices": ms, "mixing": ms} of the stages this request has finished. A done request's
--                    durations are the basis of "ready in about N min" for that requester's later requests (their own median; never
--                    another person's, never a guess: fewer than 3 past renders = no estimate).
-- A trigger keeps a rendering request from going backwards: an update that names an earlier stage, or a smaller fraction of the same
-- stage, keeps the stored one (a late or out-of-order report cannot move the bar back). A stage the trigger does not know is stored as is.
-- Privacy: nothing here is text of the person's: a stage name, two numbers and a timestamp. The row stays the requester's alone (slot 330's
-- requester_sub filter on every read; the workbench's list never reads another subject's row).
-- Every default reads as "none", so every existing request reads exactly as before. No row is changed, moved or deleted.
-- Rights: the columns inherit slot 330's table rights (service_role ALL, RLS on); the podcast door role (ob_rest_podcast) already holds
-- table-level UPDATE on podcast_render_requests (slot 450), so no door-map line is added and none must be re-run.
-- Idempotent (IF NOT EXISTS / OR REPLACE / DROP TRIGGER IF EXISTS). Fresh-volume slot 809 (after 330); live: a fresh DB backup, then psql -f
-- BEFORE the new workbench and openbrain-podcast images (both fall back to "no stage" while it is missing). Check: check-pod-progress.sql
-- (read-only). Revert: put the previous images back FIRST, then revert-pod-progress.sql (discards every stored stage and duration).
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE public.podcast_render_requests
    ADD COLUMN IF NOT EXISTS stage            TEXT CHECK (char_length(stage) <= 40),
    ADD COLUMN IF NOT EXISTS stage_progress   REAL CHECK (stage_progress >= 0 AND stage_progress <= 1),
    ADD COLUMN IF NOT EXISTS stage_started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS stage_durations  JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(stage_durations) = 'object');

CREATE OR REPLACE FUNCTION public.podcast_request_stage_forward() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    o INT;
    n INT;
BEGIN
    IF OLD.state = 'rendering' AND NEW.state = 'rendering' THEN
        o := CASE OLD.stage WHEN 'script' THEN 1 WHEN 'voices' THEN 2 WHEN 'mixing' THEN 3 ELSE 0 END;
        n := CASE NEW.stage WHEN 'script' THEN 1 WHEN 'voices' THEN 2 WHEN 'mixing' THEN 3 ELSE 0 END;
        IF o > 0 AND n > 0 THEN
            IF n < o THEN
                NEW.stage := OLD.stage;
                NEW.stage_progress := OLD.stage_progress;
                NEW.stage_started_at := OLD.stage_started_at;
            ELSIF n = o AND NEW.stage_progress IS NOT NULL AND OLD.stage_progress IS NOT NULL AND NEW.stage_progress < OLD.stage_progress THEN
                NEW.stage_progress := OLD.stage_progress;
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_podcast_request_stage_forward ON public.podcast_render_requests;
CREATE TRIGGER trg_podcast_request_stage_forward BEFORE UPDATE ON public.podcast_render_requests
    FOR EACH ROW EXECUTE FUNCTION public.podcast_request_stage_forward();

COMMIT;
NOTIFY pgrst, 'reload schema';

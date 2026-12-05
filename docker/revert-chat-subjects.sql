-- Revert init-chat-subjects.sql (rwr-chat-subjects-api; slot 800).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-chat-subjects.sql
--
-- Put the pre-800 workbench image back FIRST (the new image opens rooms of the new kinds). THIS DISCARDS every room whose subject
-- is a document, the library, a choice or a source, with its transcript (the entries go with the room: ON DELETE CASCADE): the
-- narrow check cannot hold them. Take a pg_dump first if any of it matters. Idea and session rooms are not touched. The check
-- goes back to exactly slot 340's: subject_kind IN ('idea', 'session'). Re-runnable (a second run finds nothing to discard and
-- the check already narrow).
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE
    v_def TEXT;
BEGIN
    IF to_regclass('public.workspace_rooms') IS NULL THEN
        RETURN; -- slot 340 itself was reverted: nothing to narrow
    END IF;
    DELETE FROM public.workspace_rooms WHERE subject_kind NOT IN ('idea', 'session');
    SELECT pg_get_constraintdef(c.oid) INTO v_def
      FROM pg_constraint c
     WHERE c.conrelid = 'public.workspace_rooms'::regclass AND c.conname = 'workspace_rooms_subject_kind_check';
    IF v_def IS NULL OR position('library' IN v_def) > 0 THEN
        ALTER TABLE public.workspace_rooms DROP CONSTRAINT IF EXISTS workspace_rooms_subject_kind_check;
        ALTER TABLE public.workspace_rooms ADD CONSTRAINT workspace_rooms_subject_kind_check
            CHECK (subject_kind IN ('idea', 'session'));
    END IF;
END $$;
COMMIT;
NOTIFY pgrst, 'reload schema';

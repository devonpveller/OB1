-- ============================================================
-- Chat subjects (research-workbench-redesign rwr-chat-subjects-api). Slot 800, after slot 340's room store.
-- A chat (a room) can be about a document, the library, a choice a run stopped at, or a source, as well as an idea or a
-- research session. The only schema change is the room's subject kind check:
--     workspace_rooms.subject_kind IN ('idea', 'session')
--  -> workspace_rooms.subject_kind IN ('idea', 'session', 'document', 'library', 'choice', 'source')
-- Nothing else moves: no table, column, index, function, grant or policy is added, and no existing row changes. Which
-- subject a person may open, and what a chat about it may read, is decided in the workbench for the request's subject
-- (src/rooms/repo.ts, src/rooms/context.ts), never here: the room store stays service-role only, like slot 340.
--   * document: subject_id = the person's own document (its listing record id).
--   * library:  subject_id = the nil uuid (00000000-0000-0000-0000-000000000000): one library room per person (the table's
--               (owner_sub, subject_kind, subject_id) key makes it one).
--   * choice:   subject_id = the research run a choice belongs to.
--   * source:   subject_id = a source (a shared one, or the person's own private one).
-- Idempotent: the check is dropped and re-created only when it is not already the wide one; a re-run changes nothing.
-- Refused (nothing changed) unless slot 340 is applied. One transaction, lock_timeout 10s.
-- Fresh volume: slot 800 (after 340). Live: a fresh DB backup, then psql -f BEFORE the new workbench image (the old image never
-- writes a new kind; the new one fails a new-kind chat with a 5xx until this is applied), then check-chat-subjects.sql (read-only).
-- Revert: put the previous workbench image back FIRST, then revert-chat-subjects.sql (it DISCARDS every room of a new kind and
-- its transcript, then restores the narrow check).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-chat-subjects.sql
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE
    v_def TEXT;
BEGIN
    IF to_regclass('public.workspace_rooms') IS NULL THEN
        RAISE EXCEPTION 'chat subjects: slot 340 (init-rooms.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
    SELECT pg_get_constraintdef(c.oid) INTO v_def
      FROM pg_constraint c
     WHERE c.conrelid = 'public.workspace_rooms'::regclass AND c.conname = 'workspace_rooms_subject_kind_check';
    IF v_def IS NULL OR position('library' IN v_def) = 0 THEN
        ALTER TABLE public.workspace_rooms DROP CONSTRAINT IF EXISTS workspace_rooms_subject_kind_check;
        ALTER TABLE public.workspace_rooms ADD CONSTRAINT workspace_rooms_subject_kind_check
            CHECK (subject_kind IN ('idea', 'session', 'document', 'library', 'choice', 'source'));
    END IF;
END $$;
COMMIT;
NOTIFY pgrst, 'reload schema';

-- ============================================================
-- Which version of a document an export came from (research-workbench-redesign, rwr-doc-details-export). Slot 819.
--
-- What this file adds, and only this: three columns on export_runs (slot 310) that say which VERSION of a user document a gated
-- export was made from, so "export this version again" re-exports that version's text and not the current one:
--   doc_version INT   the version number (derived from git by rwr-doc-versions-api; counted from v1, never shifts)
--   doc_commit  TEXT  the vault commit that is that version
--   doc_blob    TEXT  the document's text in that commit
-- The three are all set or all NULL (a run of an older export, of a page that is not a user document, or of a document in the trash or
-- archive with text not yet saved as a version, has none). Nothing here is text of the person's, a path or a name. The rows keep
-- their owner (owner_sub) and their RLS as slot 310 made them; no grant changes.
--
-- Idempotent (IF NOT EXISTS / guarded constraint); re-running it changes nothing. Fresh-volume slot 819 (after 818; 816 and 817 stay
-- empty; runs after 310); live: a fresh DB backup, docker cp the file, psql -v ON_ERROR_STOP=1 -q -f BEFORE the new workbench image;
-- then check-export-version.sql (read-only). Revert: put the previous workbench image back FIRST, then revert-export-version.sql,
-- which discards every recorded version (the exports and their files are kept).
-- ============================================================

BEGIN;
-- ACCESS EXCLUSIVE on export_runs: give up after 10 s rather than queue behind a long reader (as slot 801 does)
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.export_runs
    ADD COLUMN IF NOT EXISTS doc_version INT,
    ADD COLUMN IF NOT EXISTS doc_commit  TEXT,
    ADD COLUMN IF NOT EXISTS doc_blob    TEXT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.export_runs'::regclass AND conname = 'export_runs_doc_version_shape') THEN
        ALTER TABLE public.export_runs ADD CONSTRAINT export_runs_doc_version_shape CHECK (
            (doc_version IS NULL AND doc_commit IS NULL AND doc_blob IS NULL)
            OR (doc_version IS NOT NULL AND doc_commit IS NOT NULL AND doc_blob IS NOT NULL
                AND doc_version >= 1 AND doc_commit ~ '^[0-9a-f]{40}$' AND doc_blob ~ '^[0-9a-f]{40}$')
        );
    END IF;
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';

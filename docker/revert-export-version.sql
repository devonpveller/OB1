-- Revert init-export-version.sql (rwr-doc-details-export; slot 819).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-export-version.sql
-- Drops the three version columns of export_runs (THIS DISCARDS which version each past export came from; the exports, their files and
-- their findings are kept). Put the workbench image from before this item back FIRST (the new image writes and reads the columns).
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE public.export_runs DROP CONSTRAINT IF EXISTS export_runs_doc_version_shape;
ALTER TABLE public.export_runs
    DROP COLUMN IF EXISTS doc_version,
    DROP COLUMN IF EXISTS doc_commit,
    DROP COLUMN IF EXISTS doc_blob;
COMMIT;
NOTIFY pgrst, 'reload schema';

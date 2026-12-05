-- ============================================================
-- Revert of init-import-batch.sql (rwr-import-batch-api, slot 794): puts import_jobs back as slot 360 left it and drops the three
-- tables the slot added.
-- THIS DISCARDS every batch, every batch item, every "only me" Library item and every import_jobs row that belongs to a batch
-- (with its stored file bytes, by the payload table's own cascade). A shared source a batch landed is NOT touched: it is a
-- `sources` row like any other import. The slot changed no other table, role or grant. Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-import-batch.sql
-- Order: deploy the previous workbench image FIRST (it does not read these tables), then this file.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_jobs' AND column_name = 'batch_id') THEN
        DELETE FROM public.import_jobs WHERE batch_id IS NOT NULL;
    END IF;
END $$;
ALTER TABLE public.import_jobs DROP CONSTRAINT IF EXISTS import_jobs_batch_landing_check;
ALTER TABLE public.import_jobs DROP CONSTRAINT IF EXISTS import_jobs_add_target_check;
ALTER TABLE public.import_jobs ADD CONSTRAINT import_jobs_add_target_check
    CHECK (mode <> 'add' OR ((refinery_id IS NOT NULL) <> (doc_path IS NOT NULL)));
DROP INDEX IF EXISTS public.idx_import_jobs_batch;
ALTER TABLE public.import_jobs DROP COLUMN IF EXISTS batch_id;
DROP TABLE IF EXISTS public.library_private_items;
DROP TABLE IF EXISTS public.import_batch_items;
DROP TABLE IF EXISTS public.import_batches;
COMMIT;

-- ============================================================
-- Many links, many files, Library-only landing (research-workbench-redesign rwr-import-batch-api). Slot 794, after
-- rwr-upload-sessions' 610 (the ob_workbench role, 480; import_jobs' owner and add columns, 360).
--
-- What this file adds, and only this:
--   import_batches        one row per batch a person pasted or dropped: kind (links | files), WHO SEES what lands
--                         (only_me | everyone: asked of the person every time, never defaulted) and the person. owner_sub is the
--                         identity seam's subject_sub, actor_sub who acted; neither is ever caller-supplied.
--   import_batch_items    one row per line or file of a batch: left_out (not a link / a file type the intake does not take;
--                         the fixed reason), skipped (a repeat in the paste, or already imported: the existing copy it is linked
--                         to), or job (the import_jobs row it made). When a job lands, where (landed_kind / landed_id).
--   library_private_items the "only me" landing: a page or file kept for its owner alone, in no refinery and no document. No
--                         shared reader (search, claims, the wiki, the research knowledge base) reads this table: it is not
--                         a view of `sources`, so nothing needs a filter to stay out of them.
--   import_jobs           gains batch_id (a plain uuid, no foreign key: the batch tables are new, this one is live), and
--                         its add target rule gains "or a batch job" (which names neither a refinery nor a document).
-- The three new tables are the workbench's alone: RLS enabled and FORCED, one policy for ob_workbench, every right any other
-- role held (init-grants.sql's default privileges hand every new table to service_role) revoked.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-import-batch.sql
-- Refused (nothing changed) unless 480 (ob_workbench) and 360 (import_jobs' add columns) are applied. Idempotent. One
-- transaction, lock_timeout 10s: the two ALTERs on import_jobs take its lock for a moment (the table is small), so stop the
-- workbench's writers first or run it when no import is moving. Live: a fresh DB backup, psql -f BEFORE the new workbench image,
-- then check-import-batch.sql. Revert: revert-import-batch.sql (the previous workbench image first); it DISCARDS the batch
-- rows, the private items and the batch jobs.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'import batch: slot 480 (init-owner-private-view.sql, the ob_workbench role) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regclass('public.import_jobs') IS NULL
       OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_jobs' AND column_name = 'mode') THEN
        RAISE EXCEPTION 'import batch: slot 360 (init-intake-queue.sql, import_jobs.mode) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.import_batches (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_sub   TEXT NOT NULL CHECK (owner_sub <> ''),
    actor_sub   TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('links', 'files')),
    who_sees    TEXT NOT NULL CHECK (who_sees IN ('only_me', 'everyone')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_import_batches_owner ON public.import_batches (owner_sub, created_at DESC);

CREATE TABLE IF NOT EXISTS public.import_batch_items (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id       UUID NOT NULL REFERENCES public.import_batches (id) ON DELETE CASCADE,
    position       INT NOT NULL CHECK (position >= 1),
    outcome        TEXT NOT NULL CHECK (outcome IN ('job', 'left_out', 'skipped')),
    input          TEXT NOT NULL,
    url_key        TEXT,
    reason         TEXT,
    job_id         UUID,
    existing_kind  TEXT CHECK (existing_kind IN ('shared', 'own', 'held', 'batch_item')),
    existing_id    UUID,
    landed_kind    TEXT CHECK (landed_kind IN ('shared', 'own_private')),
    landed_id      UUID,
    UNIQUE (batch_id, position),
    CONSTRAINT import_batch_items_job_shape CHECK ((outcome = 'job') = (job_id IS NOT NULL)),
    CONSTRAINT import_batch_items_skipped_shape CHECK ((outcome = 'skipped') = (existing_kind IS NOT NULL AND existing_id IS NOT NULL)),
    CONSTRAINT import_batch_items_reason_shape CHECK (outcome = 'job' OR reason IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_import_batch_items_job ON public.import_batch_items (job_id) WHERE job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.library_private_items (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_sub    TEXT NOT NULL CHECK (owner_sub <> ''),
    batch_id     UUID NOT NULL REFERENCES public.import_batches (id) ON DELETE RESTRICT,
    url          TEXT,
    url_key      TEXT,
    title        TEXT NOT NULL DEFAULT '',
    content      TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL REFERENCES public.content_types (value),
    content_hash TEXT NOT NULL,
    metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_library_private_items_owner ON public.library_private_items (owner_sub, url_key);

ALTER TABLE public.import_jobs ADD COLUMN IF NOT EXISTS batch_id UUID;
CREATE INDEX IF NOT EXISTS idx_import_jobs_batch ON public.import_jobs (batch_id) WHERE batch_id IS NOT NULL;
ALTER TABLE public.import_jobs DROP CONSTRAINT IF EXISTS import_jobs_add_target_check;
ALTER TABLE public.import_jobs ADD CONSTRAINT import_jobs_add_target_check
    CHECK (mode <> 'add' OR batch_id IS NOT NULL OR ((refinery_id IS NOT NULL) <> (doc_path IS NOT NULL)));
ALTER TABLE public.import_jobs DROP CONSTRAINT IF EXISTS import_jobs_batch_landing_check;
ALTER TABLE public.import_jobs ADD CONSTRAINT import_jobs_batch_landing_check
    CHECK (batch_id IS NULL OR (mode = 'add' AND refinery_id IS NULL AND doc_path IS NULL));

ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE public.import_batch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_batch_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.library_private_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.library_private_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS import_batches_workbench ON public.import_batches;
CREATE POLICY import_batches_workbench ON public.import_batches FOR ALL TO ob_workbench USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS import_batch_items_workbench ON public.import_batch_items;
CREATE POLICY import_batch_items_workbench ON public.import_batch_items FOR ALL TO ob_workbench USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS library_private_items_workbench ON public.library_private_items;
CREATE POLICY library_private_items_workbench ON public.library_private_items FOR ALL TO ob_workbench USING (true) WITH CHECK (true);

DO $$
DECLARE r RECORD;
BEGIN
    REVOKE ALL ON public.import_batches, public.import_batch_items, public.library_private_items FROM PUBLIC;
    FOR r IN SELECT DISTINCT c.relname, ro.rolname AS grantee
               FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE c.oid IN ('public.import_batches'::regclass, 'public.import_batch_items'::regclass, 'public.library_private_items'::regclass)
                AND NOT ro.rolsuper AND ro.oid <> c.relowner AND ro.rolname <> 'ob_workbench' LOOP
        EXECUTE format('REVOKE ALL ON public.%I FROM %I', r.relname, r.grantee);
    END LOOP;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_batches, public.import_batch_items, public.library_private_items TO ob_workbench;
END $$;
COMMENT ON TABLE public.import_batches IS
  'rwr-import-batch-api (slot 794): a batch of links or files a person pasted or dropped, and who sees what lands. ob_workbench only.';
COMMENT ON TABLE public.import_batch_items IS
  'rwr-import-batch-api (slot 794): one line or file of a batch: left out, skipped (the existing copy linked) or a job. ob_workbench only.';
COMMENT ON TABLE public.library_private_items IS
  'rwr-import-batch-api (slot 794): the "only me" landing, a page or file kept for its owner alone (no refinery, no document). Read by no shared reader. ob_workbench only.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'import batch: import_batches, import_batch_items, library_private_items and import_jobs.batch_id are in place (ob_workbench alone; RLS forced)'; END $$;
COMMIT;

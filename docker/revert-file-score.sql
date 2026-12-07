-- ============================================================
-- Revert of init-file-score.sql (rw-import-file-score, slot 799). DISCARDS every decision record (score, reason, the uploader's
-- argument, the promotion markers) and the two registry rows. A shared source a promotion landed is NOT touched. Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-file-score.sql
-- Order: deploy the previous workbench and research service images FIRST (they do not read these), then this file.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DROP FUNCTION IF EXISTS public.library_text_matches_other_owner(TEXT, TEXT, TEXT);
DROP INDEX IF EXISTS public.idx_library_private_items_hashes;
ALTER TABLE public.library_private_items DROP COLUMN IF EXISTS promoted_at;
ALTER TABLE public.library_private_items DROP COLUMN IF EXISTS promoted_source_id;
ALTER TABLE public.library_private_items DROP COLUMN IF EXISTS norm_hash;
DROP FUNCTION IF EXISTS public.text_norm_hash(TEXT);
ALTER TABLE public.import_batch_items DROP CONSTRAINT IF EXISTS import_batch_items_decision_check;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS promoted_at;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS rescored;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS uploader_reason;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS screened_at;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS factors;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS score_version;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS score_floor;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS score_value;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS reason_code;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS decision;
DELETE FROM public.contract_registry_entries WHERE registry = 'credibility_terms' AND key IN ('file_score', 'file_score_floor');
COMMIT;

-- ============================================================
-- Revert of init-import-override.sql (rw-import-admin-override, slot 806). DISCARDS every override request and answer. An item an override shared
-- keeps its shared decision and the shared source it landed (reason code 'override' becomes 'cleared', the code slot 799 knows). Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-import-override.sql
-- Order: deploy the previous workbench image FIRST (it does not read these), then this file.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
ALTER TABLE public.import_batch_items DROP CONSTRAINT IF EXISTS import_batch_items_override_check;
ALTER TABLE public.import_batch_items DROP CONSTRAINT IF EXISTS import_batch_items_decision_check;
UPDATE public.import_batch_items SET reason_code = 'cleared' WHERE reason_code = 'override';
ALTER TABLE public.import_batch_items ADD CONSTRAINT import_batch_items_decision_check CHECK (
    (decision IS NULL) = (reason_code IS NULL)
    AND (decision IS NULL OR decision IN ('shared', 'kept_private'))
    AND (reason_code IS NULL OR reason_code IN ('cleared', 'kept_private', 'kept_checks'))
    AND (uploader_reason IS NULL OR char_length(uploader_reason) <= 1000)
    AND rescored BETWEEN 0 AND 3
    AND (promoted_at IS NULL OR decision = 'shared')
    AND (jsonb_typeof(factors) = 'array'));
COMMENT ON COLUMN public.import_batch_items.override_requested_by IS NULL;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS override_answered_at;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS override_answer;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS override_requests;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS override_requested_at;
ALTER TABLE public.import_batch_items DROP COLUMN IF EXISTS override_requested_by;
COMMIT;

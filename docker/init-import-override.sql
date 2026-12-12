-- ============================================================
-- The admin override request on a kept-private file (research-workbench-redesign rw-import-admin-override). Slot 806, after rw-import-file-score's
-- 799 (the decision record on import_batch_items).
--
-- What this file adds, and only this:
--   import_batch_items.override_requested_by   the REQUESTING administrator's subject. Never read by any route that answers the uploader.
--   import_batch_items.override_requested_at   when it was asked.
--   import_batch_items.override_requests       how many times an administrator has asked about this item (the limit is 2: one request and
--                                              one more after a decline; the CHECK pins it).
--   import_batch_items.override_answer         accepted | declined (NULL while the request is pending or none was made).
--   import_batch_items.override_answered_at    when the uploader answered.
--   the decision CHECK                         gains the reason code 'override' (a file the uploader agreed to share after an administrator's
--                                              request); the score, floor, version and factors of such an item are the ones its own scoring wrote.
-- No new table, no new function, no grant: import_batch_items stays ob_workbench alone (slot 794). The request is a REQUEST: nothing here
-- shares anything; the workbench does that only when the uploader accepts, through the same landing as a re-judged file. admin_audit is not
-- changed (its CHECK is append-only history): the request and the answers are written there as action 'request' with a fixed reason.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-import-override.sql
-- Refused (nothing changed) unless slot 799 is applied. Idempotent. One transaction, lock_timeout 10s.
-- Live: a fresh DB backup, psql -f BEFORE the new workbench image, then check-import-override.sql (read-only).
-- Revert: revert-import-override.sql (the previous workbench image first); it DISCARDS the request records and turns an item that was shared
-- by an override back into reason code 'cleared' (the shared source it landed is NOT touched).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regclass('public.import_batch_items') IS NULL
       OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_batch_items' AND column_name = 'reason_code') THEN
        RAISE EXCEPTION 'import override: slot 799 (init-file-score.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS override_requested_by TEXT;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS override_requested_at TIMESTAMPTZ;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS override_requests     INT NOT NULL DEFAULT 0;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS override_answer       TEXT;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS override_answered_at  TIMESTAMPTZ;

ALTER TABLE public.import_batch_items DROP CONSTRAINT IF EXISTS import_batch_items_decision_check;
ALTER TABLE public.import_batch_items ADD CONSTRAINT import_batch_items_decision_check CHECK (
    (decision IS NULL) = (reason_code IS NULL)
    AND (decision IS NULL OR decision IN ('shared', 'kept_private'))
    AND (reason_code IS NULL OR reason_code IN ('cleared', 'kept_private', 'kept_checks', 'override'))
    AND (uploader_reason IS NULL OR char_length(uploader_reason) <= 1000)
    AND rescored BETWEEN 0 AND 3
    AND (promoted_at IS NULL OR decision = 'shared')
    AND (jsonb_typeof(factors) = 'array'));

-- the request record: asked by someone, at a time; answered at most once per request, by accepting or declining; shared only when accepted
ALTER TABLE public.import_batch_items DROP CONSTRAINT IF EXISTS import_batch_items_override_check;
ALTER TABLE public.import_batch_items ADD CONSTRAINT import_batch_items_override_check CHECK (
    override_requests BETWEEN 0 AND 2
    AND (override_requested_by IS NULL) = (override_requested_at IS NULL)
    AND (override_requested_at IS NULL) = (override_requests = 0)
    AND (override_requested_by IS NULL OR char_length(override_requested_by) BETWEEN 1 AND 256)
    AND (override_answer IS NULL OR override_answer IN ('accepted', 'declined'))
    AND (override_answer IS NULL) = (override_answered_at IS NULL)
    AND (override_answer IS NULL OR override_requested_at IS NOT NULL)
    AND ((COALESCE(reason_code, '') = 'override') = (COALESCE(override_answer, '') = 'accepted'))
    AND (reason_code IS DISTINCT FROM 'override' OR (decision = 'shared' AND promoted_at IS NOT NULL)));

COMMENT ON COLUMN public.import_batch_items.override_requested_by IS
  'rw-import-admin-override (slot 806): the administrator who asked to share this kept-private file with Everyone. Never shown to the uploader.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'import override: the request columns and the override reason code are in place'; END $$;
COMMIT;

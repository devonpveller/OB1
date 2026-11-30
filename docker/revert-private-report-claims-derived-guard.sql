-- ============================================================
-- Revert of the derived-question guard slot (init-private-report-claims-derived-guard.sql, research-workbench-redesign
-- rw-570-derived-question-guard).
--   * slot 570's trg_private_report_claims_derived_guard comes back byte for byte (the requester's own STORE only: a
--     claim 570 withheld is again no refusal) - while 570's derived-guard trigger is installed on research_handbacks; when
--     570 was reverted already (its revert drops the trigger and the function) it is not left behind. Name, signature,
--     owner, SECURITY DEFINER, search_path and ACL are unchanged by both directions (CREATE OR REPLACE keeps the ACL).
-- No row is written and no table is locked (the forward moved nothing). A second run is the same. Revert ORDER: this file
-- FIRST, then 660's, 575's, 570's.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = notice;
-- (when 570 was reverted first, its helpers are gone: the body below is not resolved now)
SET LOCAL check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.trg_private_report_claims_derived_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_q TEXT;
BEGIN
    IF NEW.job_id IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND NEW.job_id IS NOT DISTINCT FROM OLD.job_id AND NEW.owner_sub IS NOT DISTINCT FROM OLD.owner_sub THEN
        RETURN NEW;
    END IF;
    SELECT public.private_report_claim_norm(coalesce(j.query, '') || ' ' || coalesce(j.anchor, '')) INTO v_q
      FROM public.research_jobs j WHERE j.id = NEW.job_id AND to_jsonb(j) ->> 'request_kind' = 'derived';
    IF v_q IS NULL THEN RETURN NEW; END IF;
    IF EXISTS (SELECT 1 FROM public.inlet_private_claims c
                WHERE c.inlet_owner_sub = NEW.owner_sub
                  AND EXISTS (SELECT 1 FROM public.research_private_report_claims pc WHERE pc.claim_id = c.id)
                  AND length(public.private_report_claim_norm(c.text)) >= 24
                  AND position(public.private_report_claim_norm(c.text) IN v_q) > 0) THEN
        RAISE EXCEPTION 'private report claims: a derived question carries a private report''s claim' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trg_private_report_claims_derived_guard() FROM PUBLIC;
-- (only while slot 570's trigger is installed: when 570 was reverted first, its function is not left behind)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_private_report_claims_derived_guard' AND NOT tgisinternal) THEN
        DROP FUNCTION IF EXISTS public.trg_private_report_claims_derived_guard();
        RAISE NOTICE 'private report claims derived guard revert: slot 570 is not installed - its derived-question guard is not put back';
    ELSE
        RAISE NOTICE 'private report claims derived guard revert: slot 570''s derived-question guard is back (the requester''s store only)';
    END IF;
END $$;
COMMIT;

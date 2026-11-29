-- ============================================================
-- Revert of slot 665 (init-private-report-claims-withheld-list.sql, research-workbench rw-claims-list-withheld).
--   * slot 570's private_report_claims_of_idea comes back text for text (the owner's store only: a claim 570 withheld is
--     again missing from its owners' lists) - while 570 is installed; when 570 was reverted already (its revert drops the
--     function) it is not left behind. Name, signature, owner, SECURITY DEFINER, search_path and grants are unchanged by
--     both directions (CREATE OR REPLACE keeps the ACL).
-- No row is written and no table is locked (the forward moved nothing). A second run is the same. Revert ORDER: this file
-- FIRST, then 660's, 575's, 570's.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = notice;
-- (when 570 was reverted first, 570's helpers are gone: the body below is not resolved now)
SET LOCAL check_function_bodies = off;

-- The owner's read of the claims drawn from their idea's private reports (the workbench's idea dossier): a row only when
-- the subject owns both the report and the claim; nothing for a blank, service, system or anonymous subject.
CREATE OR REPLACE FUNCTION public.private_report_claims_of_idea(p_idea_id UUID, p_sub TEXT)
RETURNS TABLE (id UUID, text TEXT, confidence REAL)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
    IF NOT public.private_report_claims_reader_ok() THEN
        RAISE EXCEPTION 'private report claims: not for this caller' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT DISTINCT c.id, c.text, c.confidence
      FROM public.inlet_private_claims c
      JOIN public.research_private_report_claims pc ON pc.claim_id = c.id
      JOIN public.research_private_reports p ON p.id = pc.report_id
     WHERE public.private_report_claim_subject_ok(p_sub)
       AND p.idea_id = p_idea_id AND p.owner_sub = p_sub AND c.inlet_owner_sub = p_sub;
END;
$$;
-- (only while slot 570 is installed: when 570 was reverted first, its function is not left behind)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_private_report_claims_wiki_guard' AND NOT tgisinternal) THEN
        DROP FUNCTION IF EXISTS public.private_report_claims_of_idea(UUID, TEXT);
        RAISE NOTICE 'private report claims withheld list revert: slot 570 is not installed - its claim list is not put back';
    ELSE
        COMMENT ON FUNCTION public.private_report_claims_of_idea(UUID, TEXT) IS
          'rw-private-report-claims (slot 570): the subject''s claims drawn from their idea''s private reports; nothing for any other subject. Granted to service_role; callable by the ob_app_memory login or a superuser session only, never through PostgREST.';
        RAISE NOTICE 'private report claims withheld list revert: slot 570''s claim list is back (the subject''s store only)';
    END IF;
END $$;
COMMIT;

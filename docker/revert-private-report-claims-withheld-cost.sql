-- ============================================================
-- Revert of slot 669 (init-private-report-claims-withheld-cost.sql, research-workbench rw-withheld-archive-idx, the cost change).
-- Puts private_report_claims_own_text_shows back to slot 660's definition, byte for byte (source, ACL, definer, comment) while
-- slot 660 is installed (private_report_claims_withheld_of exists). When 660 was reverted first (its revert put 570's store-only
-- function back) 570's function comes back instead, and when 570's wiki guard is gone too the function is dropped, as 660's own
-- revert does. No row is written, no table is locked. A second run is the same. Revert order: this file BEFORE 660's revert (the
-- other order still ends right: 660's revert replaces the function, then this file restores what that left).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = notice;
-- (when 570 was reverted first, its helpers are gone: the body below is not resolved now)
SET LOCAL check_function_bodies = off;

DO $do$
BEGIN
    IF to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)') IS NULL
       AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_private_report_claims_wiki_guard' AND NOT tgisinternal) THEN
        RAISE NOTICE 'private report claims withheld cost revert: slot 570 is not installed - nothing to put back';
    ELSIF to_regprocedure('public.private_report_claims_withheld_of(text)') IS NOT NULL THEN
        EXECUTE $f660$CREATE OR REPLACE FUNCTION public.private_report_claims_own_text_shows(p_sub TEXT, p_title TEXT, p_body TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH page AS (SELECT public.private_report_claim_norm(coalesce(p_title, '') || ' ' || coalesce(p_body, '')) AS t),
    own AS (
        SELECT c.text FROM public.inlet_private_claims c
         WHERE c.inlet_owner_sub = p_sub
           AND EXISTS (SELECT 1 FROM public.research_private_report_claims pc WHERE pc.claim_id = c.id)
        UNION ALL
        SELECT w.text FROM public.private_report_claims_withheld_of(p_sub) w)
    SELECT coalesce(btrim(p_sub), '') <> '' AND EXISTS (
        SELECT 1 FROM own o, page
         WHERE length(public.private_report_claim_norm(o.text)) >= 24
           AND position(public.private_report_claim_norm(o.text) IN page.t) > 0)
$$;$f660$;
        EXECUTE 'REVOKE ALL ON FUNCTION public.private_report_claims_own_text_shows(TEXT, TEXT, TEXT) FROM PUBLIC';
        EXECUTE $c$
COMMENT ON FUNCTION public.private_report_claims_own_text_shows(TEXT, TEXT, TEXT) IS
  'rw-withheld-owner-view (slot 660): does the text carry a private-report claim of this ONE subject - their own store, or a claim slot 570 withheld that one of their own private reports links. Nothing for any other subject. Called by the wiki guard and private_report_claims_note_refused only.';
        $c$;
        RAISE NOTICE 'private report claims withheld cost revert: slot 660''s own-sentence check is back';
    ELSIF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_private_report_claims_wiki_guard' AND NOT tgisinternal) THEN
        EXECUTE $f570$CREATE OR REPLACE FUNCTION public.private_report_claims_own_text_shows(p_sub TEXT, p_title TEXT, p_body TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH page AS (SELECT public.private_report_claim_norm(coalesce(p_title, '') || ' ' || coalesce(p_body, '')) AS t)
    SELECT coalesce(btrim(p_sub), '') <> '' AND EXISTS (
        SELECT 1 FROM public.inlet_private_claims c, page
         WHERE c.inlet_owner_sub = p_sub
           AND EXISTS (SELECT 1 FROM public.research_private_report_claims pc WHERE pc.claim_id = c.id)
           AND length(public.private_report_claim_norm(c.text)) >= 24
           AND position(public.private_report_claim_norm(c.text) IN page.t) > 0)
$$;$f570$;
        EXECUTE 'REVOKE ALL ON FUNCTION public.private_report_claims_own_text_shows(TEXT, TEXT, TEXT) FROM PUBLIC';
        EXECUTE 'COMMENT ON FUNCTION public.private_report_claims_own_text_shows(TEXT, TEXT, TEXT) IS NULL';
        RAISE NOTICE 'private report claims withheld cost revert: slot 660 is not installed - 570''s own-sentence check is back (the subject''s store only)';
    ELSE
        DROP FUNCTION IF EXISTS public.private_report_claims_own_text_shows(TEXT, TEXT, TEXT);
        RAISE NOTICE 'private report claims withheld cost revert: slots 660 and 570 are not installed - the function is not left behind';
    END IF;
END $do$;
COMMIT;

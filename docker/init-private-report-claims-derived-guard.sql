-- ============================================================
-- Slot (to be assigned by the coordinator; sorts after 660 and 665, before 990): a derived research question is refused when
-- it carries a private-report sentence its requester is party to, including a sentence slot 660 WITHHELD because two owners
-- held it (research-workbench-redesign rw-570-derived-question-guard; origin: rw-withheld-owner-view, coordinator ruling Q3).
-- A FORWARD migration on top of slots 570 (init-private-report-claims.sql) and 660 (init-private-report-claims-withheld.sql):
-- 570's, 575's and 660's files stay as they ran; this slot replaces ONE 570 function and creates nothing.
--   * THE GAP. 570's trg_private_report_claims_derived_guard (trigger of the same name on research_handbacks) matched the
--     requester's question with an inline query over the requester's own STORE (inlet_private_claims rows a private report
--     links). A claim 570 withheld because two owners (A and B) held it is in nobody's store, so a derived question from A
--     (or B) carrying that sentence was accepted, while one carrying a one-owner claim was refused.
--   * THE CHANGE. The same function (same name, signature, owner, SECURITY DEFINER, search_path; CREATE OR REPLACE keeps the
--     ACL) asks public.private_report_claims_own_text_shows(NEW.owner_sub, <query>, <anchor>) instead of the inline query:
--     the requester's store (570's branch) UNION the withheld claims the requester is party to (660's helper), matched on
--     the same skeleton (private_report_claim_norm, 24 letters or more). The question and the anchor are joined with one
--     space and normalised together, exactly as the inline query did, so the match is the same. The refusal is the same
--     (23514, the same message); the firing rule is unchanged (a hand-back given a derived job: INSERT, or UPDATE of job_id
--     or owner_sub; a derived job with no hand-back matches nothing; a non-derived job is never refused).
--   * THE RULE IT KEEPS (the existence-oracle rule): only the REQUESTER's own sentences refuse a question. A third user C,
--     party to nothing, gets the same question accepted as a sentence nobody holds.
--   * NOT CHANGED: 570's own SQL. This file does not edit init-private-report-claims.sql; it replaces the function 570
--     created. A 570 re-run puts 570's function back: RE-RUN THIS SLOT AFTER ANY 570 RE-RUN (the check says so).
-- LOCKS: none on any public table - no table, column, constraint, index or trigger is created, altered or dropped (the
-- trigger on research_handbacks stays as 570 made it); CREATE OR REPLACE FUNCTION locks only the function's catalog row.
-- Re-runnable (a second run is the same). ORDER: after 570 and 660. Fresh volume: initdb runs it after 660 / 665. Live:
-- psql -f AFTER 660, no window needed (no data moves). Revert: revert-private-report-claims-derived-guard.sql FIRST, before
-- 660's, 575's and 570's. Check: check-private-report-claims-derived-guard.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = notice;

DO $$
BEGIN
    IF to_regprocedure('public.trg_private_report_claims_derived_guard()') IS NULL
       OR to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)') IS NULL
       OR to_regprocedure('public.private_report_claims_withheld_of(text)') IS NULL
       OR to_regclass('public.research_handbacks') IS NULL
       OR to_regclass('public.research_jobs') IS NULL THEN
        RAISE EXCEPTION 'private report claims derived guard: refused, nothing changed - slot 570 (init-private-report-claims.sql) and slot 660 (init-private-report-claims-withheld.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

-- A derived root (slot 420: its report is shared) carrying one of the REQUESTER's OWN private-report sentences - in their
-- store, or withheld because two owners held it (slot 660) - is refused (23514). The requester is the hand-back's owner.
CREATE OR REPLACE FUNCTION public.trg_private_report_claims_derived_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_found BOOLEAN;
    v_query TEXT;
    v_anchor TEXT;
BEGIN
    IF NEW.job_id IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND NEW.job_id IS NOT DISTINCT FROM OLD.job_id AND NEW.owner_sub IS NOT DISTINCT FROM OLD.owner_sub THEN
        RETURN NEW;
    END IF;
    SELECT true, j.query, j.anchor INTO v_found, v_query, v_anchor
      FROM public.research_jobs j WHERE j.id = NEW.job_id AND to_jsonb(j) ->> 'request_kind' = 'derived';
    IF v_found IS NOT TRUE THEN RETURN NEW; END IF;
    IF public.private_report_claims_own_text_shows(NEW.owner_sub, v_query, v_anchor) THEN
        RAISE EXCEPTION 'private report claims: a derived question carries a private report''s claim' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trg_private_report_claims_derived_guard() FROM PUBLIC;
-- 570's grant rule: nobody but the owner; take back anything the schema's default privileges handed out (counts only)
DO $$
DECLARE f TEXT := 'public.trg_private_report_claims_derived_guard()'; r RECORD; n INT := 0;
BEGIN
    FOR r IN SELECT DISTINCT ro.rolname AS grantee
               FROM pg_proc p, aclexplode(p.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE p.oid = f::regprocedure AND NOT ro.rolsuper AND ro.oid <> p.proowner LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f::regprocedure, r.grantee);
        n := n + 1;
    END LOOP;
    RAISE NOTICE 'private report claims derived guard: the derived-question guard now asks the own-sentence check (% stray grant(s) taken back); % derived hand-back(s) on file',
        n, (SELECT count(*) FROM public.research_handbacks h JOIN public.research_jobs j ON j.id = h.job_id WHERE to_jsonb(j) ->> 'request_kind' = 'derived');
END $$;
COMMIT;

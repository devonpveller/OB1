-- ============================================================
-- Slot 665: the owner's claim list of an idea includes the claims a sentence they hold was WITHHELD for (held by two owners)
-- (research-workbench rw-claims-list-withheld; continues rw-withheld-owner-view, Review 1 FU-2).
-- A FORWARD migration on top of slots 570 (init-private-report-claims.sql) and 660 (init-private-report-claims-withheld.sql):
-- 570's and 660's files stay as they ran; this slot replaces one 570 function and creates nothing.
--   * THE GAP. 570's private_report_claims_of_idea(p_idea_id, p_sub) - the owner's read of the claims drawn from their idea's
--     private reports, called by the workbench's idea dossier (workbench/src/contracts/repo/ideas.ts, ownPrivateReportClaims,
--     the only product caller) - lists only the owner's STORE (inlet_private_claims, inlet_owner_sub = the subject). A sentence
--     two valid owners both hold is withheld into the archive (570) and is in nobody's store, so it vanished from each owner's
--     list while their own report text still showed it. The gap told the owner that ANOTHER valid user holds the sentence
--     (570 withholds a linked claim only when it has two or more valid owners): an existence oracle.
--   * THE CHANGE. The same function (same name, signature, return columns, owner, SECURITY DEFINER, search_path, reader
--     check, subject check and grants: CREATE OR REPLACE keeps the ACL, and the check script verifies it) UNIONs the
--     subject's OWN withheld claims, read through slot 660's private_report_claims_withheld_of(p_sub) (the withheld claims one
--     of the subject's own private reports links; granted to nobody, so only this definer function reaches it), restricted to
--     the requested idea: withheld_of has no idea filter, so a claim is listed only when a private report of THIS idea
--     (p.idea_id = p_idea_id) owned by the subject links it. Nothing for any other subject, nothing for another idea.
--   * THE CONFIDENCE (the design choice). A withheld claim has no store row, so no store confidence. It gets the confidence
--     its archived row kept: 570 archives the shared claim whole (to_jsonb(claims row)), so row_data ->> 'confidence' is the
--     claim's own computed confidence - a REAL of the same kind as a one-owner store row's, with no marker. max() over the
--     claim's archive rows (a re-run archives the same claim again) and coalesce to 0, the claims column's default, when the
--     row has none. NOT NULL, not a fixed sentinel, not a flag: nothing in a row, a column or an order tells a withheld claim
--     from a one-owner one. The result list has no ORDER BY, as in 570 (the dossier sorts by text).
--   * THE RULE IT KEEPS (A1, the existence-oracle rule): the SUBJECT's own sentences only. A third user, or the subject
--     asking for another user's idea, sees nothing of it. Read-only: no row moves, no table lock, no archive row restored.
-- LOCKS: none on any public table - no table, column, constraint, index or trigger is created, altered or dropped; CREATE OR
-- REPLACE FUNCTION locks only the function's catalog row. Re-runnable (a second run is the same).
-- ORDER: after 570 and 660 (665 sorts after 660 and before 690: it touches no function 690 or 700 defines). Fresh volume:
-- initdb runs it after 660. Live: psql -f AFTER 660, no window needed (no data moves). RE-RUN IT AFTER ANY 570 OR 660 RE-RUN
-- (570 puts its own of_idea back; the check says so). Revert: revert-private-report-claims-withheld-list.sql FIRST, before
-- 660's, 575's and 570's. Check: check-private-report-claims-withheld-list.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = notice;

DO $$
BEGIN
    IF to_regprocedure('public.private_report_claims_of_idea(uuid,text)') IS NULL
       OR to_regprocedure('public.private_report_claims_withheld_of(text)') IS NULL
       OR to_regprocedure('public.private_report_claims_reader_ok()') IS NULL
       OR to_regprocedure('public.private_report_claim_subject_ok(text)') IS NULL
       OR to_regclass('public.private_report_claims_archive') IS NULL
       OR to_regclass('public.research_private_report_claims') IS NULL
       OR to_regclass('public.research_private_reports') IS NULL
       OR to_regclass('public.inlet_private_claims') IS NULL THEN
        RAISE EXCEPTION 'private report claims withheld list: refused, nothing changed - slot 570 (init-private-report-claims.sql) and slot 660 (init-private-report-claims-withheld.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

-- The owner's read of the claims drawn from their idea's private reports (the workbench's idea dossier): the subject's own
-- store (570's branch, unchanged) and the withheld claims one of the subject's own private reports of THIS idea links; a row
-- only when the subject owns the report; nothing for a blank, service, system or anonymous subject.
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
    SELECT DISTINCT u.id, u.text, u.confidence FROM (
        SELECT c.id, c.text, c.confidence
          FROM public.inlet_private_claims c
          JOIN public.research_private_report_claims pc ON pc.claim_id = c.id
          JOIN public.research_private_reports p ON p.id = pc.report_id
         WHERE public.private_report_claim_subject_ok(p_sub)
           AND p.idea_id = p_idea_id AND p.owner_sub = p_sub AND c.inlet_owner_sub = p_sub
        UNION ALL
        -- slot 665: the subject's own withheld claims, for this idea's reports only; the confidence is the archived claim's
        SELECT w.claim_id, w.text, coalesce(cf.conf, 0)::real
          FROM public.private_report_claims_withheld_of(p_sub) w
          LEFT JOIN (SELECT a.ref, max((a.row_data ->> 'confidence')::real) AS conf
                       FROM public.private_report_claims_archive a
                      WHERE a.action = 'x' AND a.restored_at IS NULL GROUP BY a.ref) cf ON cf.ref = w.claim_id::text
         WHERE public.private_report_claim_subject_ok(p_sub)
           AND EXISTS (SELECT 1 FROM public.research_private_report_claims pc
                         JOIN public.research_private_reports p ON p.id = pc.report_id
                        WHERE pc.claim_id = w.claim_id AND p.idea_id = p_idea_id AND p.owner_sub = p_sub)
    ) u;
END;
$$;
-- 570's grants stay as CREATE OR REPLACE kept them (service_role, ob_app_memory, ob_workbench; never PUBLIC); take back
-- anything the schema's default privileges handed out to another role, and say so (counts only, never a text or an id).
DO $$
DECLARE f TEXT := 'public.private_report_claims_of_idea(uuid,text)'; r RECORD;
BEGIN
    FOR r IN SELECT DISTINCT ro.rolname AS grantee
               FROM pg_proc p, aclexplode(p.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE p.oid = f::regprocedure AND NOT ro.rolsuper AND ro.oid <> p.proowner
                AND ro.rolname NOT IN ('service_role', 'ob_app_memory', 'ob_workbench') LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f::regprocedure, r.grantee);
    END LOOP;
    RAISE NOTICE 'private report claims withheld list: % withheld claim(s) now listed for an owner (% owner-idea-claim triple(s))',
        (SELECT count(DISTINCT pc.claim_id) FROM public.research_private_report_claims pc JOIN public.research_private_reports p ON p.id = pc.report_id
          WHERE p.idea_id IS NOT NULL AND public.private_report_claim_subject_ok(p.owner_sub)
            AND EXISTS (SELECT 1 FROM public.private_report_claims_archive a WHERE a.action = 'x' AND a.restored_at IS NULL AND a.ref = pc.claim_id::text)),
        (SELECT count(*) FROM (SELECT DISTINCT p.owner_sub, p.idea_id, pc.claim_id FROM public.research_private_report_claims pc JOIN public.research_private_reports p ON p.id = pc.report_id
                                WHERE p.idea_id IS NOT NULL AND public.private_report_claim_subject_ok(p.owner_sub)
                                  AND EXISTS (SELECT 1 FROM public.private_report_claims_archive a WHERE a.action = 'x' AND a.restored_at IS NULL AND a.ref = pc.claim_id::text)) z);
END $$;
COMMENT ON FUNCTION public.private_report_claims_of_idea(UUID, TEXT) IS
  'rw-private-report-claims (slot 570) + rw-claims-list-withheld (slot 665): the subject''s claims drawn from their idea''s private reports - their own store and the claims slot 570 withheld that one of their own private reports of the idea links (confidence: the archived claim''s); nothing for any other subject. Granted to service_role; callable by the ob_app_memory login or a superuser session only, never through PostgREST.';
COMMIT;

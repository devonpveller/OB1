-- check-private-report-claims-withheld-cost.sql - slot 669 (init-private-report-claims-withheld-cost.sql, research-workbench
-- rw-withheld-archive-idx, the cost change): is the cheaper own-sentence check in place, and does it answer exactly as slot 660's
-- body does? Read-only on the data (it calls the STABLE check and creates pg_temp helpers, gone with the session); counts and
-- states only, never a text, an id or a subject.
--   psql -X -A -t -q -f check-private-report-claims-withheld-cost.sql
-- Lines "withheld-cost: <what>=<value>", then "withheld-cost: OK" or "withheld-cost: FAIL". OK = slot 660 applied, slot 669 in
-- place (a 570 or 660 re-run puts 660's / 570's function back: re-run 669), the function granted to nobody, and over a sample
-- (up to 8 owners party to a withheld claim and one stranger, against up to 40 withheld texts, a short text and a text nobody
-- holds) its answer equals slot 660's formula computed inline, every time.
CREATE OR REPLACE FUNCTION pg_temp.prcc_lines() RETURNS SETOF TEXT
LANGUAGE plpgsql VOLATILE
AS $f$
BEGIN
    IF to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)') IS NULL
       OR to_regprocedure('public.private_report_claims_withheld_of(text)') IS NULL
       OR to_regprocedure('public.private_report_claim_norm(text)') IS NULL
       OR to_regclass('public.private_report_claims_archive') IS NULL THEN
        RETURN NEXT 'withheld-cost: slot 660 applied=false';
        RETURN NEXT 'withheld-cost: FAIL';
        RETURN;
    END IF;
    RETURN QUERY EXECUTE $q$
WITH
s669 AS (
    SELECT coalesce((SELECT p.prosrc LIKE '%-- slot 669: cost-only rewrite%' FROM pg_proc p
                      WHERE p.oid = to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)')), false) AS in_place,
           coalesce((SELECT p.prosrc LIKE '%private_report_claims_withheld_of(p_sub)%' FROM pg_proc p
                      WHERE p.oid = to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)')), false) AS reads_withheld),
grants AS (
    SELECT count(*) AS n FROM pg_proc p, aclexplode(p.proacl) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
     WHERE p.oid = to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)')
       AND a.grantee <> p.proowner AND (a.grantee = 0 OR NOT ro.rolsuper)),
subjects AS MATERIALIZED (
    SELECT p.owner_sub AS sub FROM public.private_report_claims_archive a
      JOIN public.research_private_report_claims pc ON pc.claim_id::text = a.ref
      JOIN public.research_private_reports p ON p.id = pc.report_id
     WHERE a.action = 'x' AND a.restored_at IS NULL AND public.private_report_claim_subject_ok(p.owner_sub)
     GROUP BY p.owner_sub ORDER BY md5(p.owner_sub) LIMIT 8),
texts AS MATERIALIZED (
    SELECT x.t FROM (SELECT DISTINCT a.row_data ->> 'text' AS t FROM public.private_report_claims_archive a
                      WHERE a.action = 'x' AND a.restored_at IS NULL AND a.row_data ->> 'text' IS NOT NULL) x
     ORDER BY md5(x.t) LIMIT 40),
probes AS MATERIALIZED (
    SELECT s.sub, t.t FROM (SELECT sub FROM subjects UNION ALL SELECT 'withheld-cost-check-' || md5(random()::text)) s,
         (SELECT t FROM texts UNION ALL SELECT 'too short' UNION ALL SELECT 'A sentence about nothing that any private report holds anywhere.') t),
judged AS MATERIALIZED (
    SELECT pr.sub, pr.t,
           public.private_report_claims_own_text_shows(pr.sub, '', pr.t) AS got,
           -- slot 660's formula, inline: each text normalised twice per row
           (coalesce(btrim(pr.sub), '') <> '' AND EXISTS (
               SELECT 1 FROM (SELECT c.text FROM public.inlet_private_claims c
                               WHERE c.inlet_owner_sub = pr.sub
                                 AND EXISTS (SELECT 1 FROM public.research_private_report_claims pc WHERE pc.claim_id = c.id)
                              UNION ALL SELECT w.text FROM public.private_report_claims_withheld_of(pr.sub) w) o
                WHERE length(public.private_report_claim_norm(o.text)) >= 24
                  AND position(public.private_report_claim_norm(o.text) IN public.private_report_claim_norm(coalesce('', '') || ' ' || coalesce(pr.t, ''))) > 0)) AS want
      FROM probes pr),
counts AS (
    SELECT (SELECT in_place FROM s669) AS in_place, (SELECT reads_withheld FROM s669) AS reads_withheld, (SELECT n FROM grants) AS grants,
           (SELECT count(*) FROM subjects) AS subjects, (SELECT count(*) FROM texts) AS texts,
           (SELECT count(*) FROM judged) AS calls, (SELECT count(*) FROM judged WHERE want) AS refused,
           (SELECT count(*) FROM judged WHERE got IS DISTINCT FROM want) AS differ)
SELECT l FROM counts, LATERAL (VALUES
    (1, 'withheld-cost: slot 660 applied=true (withheld_of exists)'),
    (2, 'withheld-cost: slot 669 in place=' || in_place || CASE WHEN NOT in_place THEN ' (a 570 or 660 re-run put an older own_text_shows back - re-run 669)' ELSE '' END
        || ', reads private_report_claims_withheld_of(p_sub)=' || reads_withheld),
    (3, 'withheld-cost: grants on own_text_shows to anyone but its owner=' || grants),
    (4, 'withheld-cost: sample owners party to a withheld claim=' || subjects || ', withheld texts=' || texts || ', calls=' || calls || ', refused=' || refused),
    (5, 'withheld-cost: answers that differ from slot 660''s formula=' || differ),
    (9, CASE WHEN in_place AND reads_withheld AND grants = 0 AND differ = 0 THEN 'withheld-cost: OK' ELSE 'withheld-cost: FAIL' END)
) v(o, l) ORDER BY o
$q$;
END;
$f$;
SELECT l FROM pg_temp.prcc_lines() l;

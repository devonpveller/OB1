-- check-private-report-claims-withheld-list.sql - slot 665 (init-private-report-claims-withheld-list.sql, research-workbench
-- rw-claims-list-withheld): is slot 665 in place, is the claim list's ACL still 570's, and does the list show every owner
-- the withheld claims of their own idea (and no one else)? Read-only on the data (it calls the STABLE read and creates one
-- pg_temp helper, gone with the session); counts only, never a text, an id or a subject. Run as a superuser session (the
-- read's own caller rule): psql -X -A -t -q -f check-private-report-claims-withheld-list.sql
-- Lines "withheld-list: <what>=<value>", then "withheld-list: OK" or "withheld-list: FAIL". OK = slots 570 and 660 applied,
-- slot 665 applied and in place (a 570 or 660 re-run puts 570's of_idea back: re-run 665), the ACL exactly 570's (service_role,
-- ob_app_memory and ob_workbench where they exist; never PUBLIC; the owner), the function SECURITY DEFINER with 570's
-- search_path, every (owner, idea, withheld claim) the data names listed for that owner, and a stranger shown none.
CREATE OR REPLACE FUNCTION pg_temp.prcwl_lines() RETURNS SETOF TEXT
LANGUAGE plpgsql VOLATILE
AS $f$
BEGIN
    IF to_regprocedure('public.private_report_claims_of_idea(uuid,text)') IS NULL
       OR to_regprocedure('public.private_report_claims_withheld_of(text)') IS NULL
       OR to_regprocedure('public.private_report_claim_subject_ok(text)') IS NULL
       OR to_regclass('public.private_report_claims_archive') IS NULL THEN
        RETURN NEXT 'withheld-list: slots 570 and 660 applied=false';
        RETURN NEXT 'withheld-list: FAIL';
        RETURN;
    END IF;
    RETURN QUERY EXECUTE $q$
WITH
fn AS (SELECT p.oid, p.proowner, p.prosecdef, p.proconfig, p.proacl,
              p.prosrc LIKE '%private_report_claims_withheld_of(p_sub)%' AS in_place
         FROM pg_proc p WHERE p.oid = to_regprocedure('public.private_report_claims_of_idea(uuid,text)')),
-- who holds EXECUTE: names (PUBLIC = 0 shows as 'PUBLIC'); the owner is not counted
grantees AS (
    SELECT coalesce(array_agg(DISTINCT (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE ro.rolname END)::text), ARRAY[]::text[]) AS names
      FROM fn, aclexplode(fn.proacl) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
     WHERE a.grantee <> fn.proowner AND a.privilege_type = 'EXECUTE'),
-- 570 grants service_role (and the login ob_app_memory / ob_workbench where they existed when 570 ran; a login created later reaches it
-- through service_role): service_role must hold it, nobody outside the three, never PUBLIC
expected AS (SELECT ARRAY['ob_app_memory', 'ob_workbench', 'service_role']::text[] AS names),
-- (owner, idea, withheld claim) triples the data names: an x row not restored, linked by a valid owner's report of an idea
triples AS MATERIALIZED (
    SELECT DISTINCT p.owner_sub, p.idea_id, pc.claim_id
      FROM public.research_private_report_claims pc
      JOIN public.research_private_reports p ON p.id = pc.report_id
     WHERE p.idea_id IS NOT NULL AND public.private_report_claim_subject_ok(p.owner_sub)
       AND EXISTS (SELECT 1 FROM public.private_report_claims_archive a WHERE a.action = 'x' AND a.restored_at IS NULL AND a.ref = pc.claim_id::text)),
pairs AS MATERIALIZED (SELECT DISTINCT owner_sub, idea_id FROM triples),
listed AS MATERIALIZED (
    SELECT p.owner_sub, p.idea_id, o.id FROM pairs p, LATERAL public.private_report_claims_of_idea(p.idea_id, p.owner_sub) o
     WHERE (SELECT in_place FROM fn)),
counts AS (
    SELECT (SELECT in_place FROM fn) AS in_place,
           (SELECT prosecdef FROM fn) AS definer,
           coalesce((SELECT 'search_path=public, pg_temp' = ANY (proconfig) FROM fn), false) AS path_ok,
           (SELECT names FROM grantees) AS got,
           (SELECT names FROM expected) AS want,
           (SELECT count(*) FROM triples) AS triples,
           (SELECT count(DISTINCT owner_sub) FROM triples) AS owners,
           -- one call per (owner, idea) pair: every triple of the pair must be in that list
           (SELECT count(*) FROM triples t WHERE (SELECT in_place FROM fn)
               AND NOT EXISTS (SELECT 1 FROM listed l WHERE l.owner_sub = t.owner_sub AND l.idea_id = t.idea_id AND l.id = t.claim_id)) AS not_listed,
           -- a subject party to nothing (a fresh random subject, valid in shape): the list of every idea named holds nothing (one call per idea)
           (SELECT count(*) FROM (SELECT DISTINCT idea_id FROM triples) i WHERE (SELECT in_place FROM fn)
               AND EXISTS (SELECT 1 FROM public.private_report_claims_of_idea(i.idea_id, 'withheld-list-check-' || md5(random()::text)) o)) AS stranger_listed,
           -- an owner asking for an idea none of their reports belong to (a sample of 200 combinations): nothing listed
           (SELECT count(*) FROM (SELECT i.idea_id, w.owner_sub FROM (SELECT DISTINCT idea_id FROM triples) i, (SELECT DISTINCT owner_sub FROM triples) w
                                   WHERE NOT EXISTS (SELECT 1 FROM triples t WHERE t.idea_id = i.idea_id AND t.owner_sub = w.owner_sub) LIMIT 200) c
             WHERE (SELECT in_place FROM fn) AND EXISTS (SELECT 1 FROM public.private_report_claims_of_idea(c.idea_id, c.owner_sub) o)) AS cross_listed)
SELECT line FROM (
    SELECT 1 AS o, 'withheld-list: slot 665 in place=' || in_place
                   || CASE WHEN NOT in_place THEN ' (the claim list does not read private_report_claims_withheld_of: not applied, or a 570 / 660 re-run put 570''s back - re-run 665)' ELSE '' END AS line FROM counts
    UNION ALL SELECT 2, 'withheld-list: SECURITY DEFINER=' || definer || ', search_path as 570=' || path_ok FROM counts
    UNION ALL SELECT 3, 'withheld-list: EXECUTE held by ' || array_to_string(got, ',') || ' (allowed: ' || array_to_string(want, ',') || '; service_role required)' FROM counts
    UNION ALL SELECT 4, 'withheld-list: (owner, idea, withheld claim) triples=' || triples || ', owners=' || owners FROM counts
    UNION ALL SELECT 5, 'withheld-list: triples not listed for their owner=' || not_listed FROM counts
    UNION ALL SELECT 6, 'withheld-list: withheld claims listed for a subject party to nothing=' || stranger_listed FROM counts
    UNION ALL SELECT 7, 'withheld-list: a withheld claim listed for its owner on another owner''s idea=' || cross_listed FROM counts
    UNION ALL SELECT 9, CASE WHEN in_place AND definer AND path_ok AND 'service_role' = ANY(got) AND got <@ want AND not_listed = 0 AND stranger_listed = 0 AND cross_listed = 0
                             THEN 'withheld-list: OK' ELSE 'withheld-list: FAIL' END FROM counts
) x ORDER BY o
$q$;
END;
$f$;
SELECT l FROM pg_temp.prcwl_lines() l;

-- check-private-report-claims-derived-guard.sql - the derived-question guard slot (init-private-report-claims-derived-guard.sql,
-- research-workbench-redesign rw-570-derived-question-guard): is the slot in place, is the guard's ACL still 570's, and
-- is 570's trigger still wired to it? Read-only (catalog reads only); counts and states only, never a text, an id or a subject.
--   psql -X -A -t -q -f check-private-report-claims-derived-guard.sql
-- Lines "derived-guard: <what>=<value>", then "derived-guard: OK" or "derived-guard: FAIL". OK = slots 570 and 660 applied,
-- the guard asks private_report_claims_own_text_shows (a 570 re-run puts 570's inline query back: re-run the slot), the
-- function SECURITY DEFINER with 570's search_path, granted to nobody but its owner, and the trigger on research_handbacks
-- enabled and firing it (BEFORE, row level, INSERT and UPDATE).
CREATE OR REPLACE FUNCTION pg_temp.prcdg_lines() RETURNS SETOF TEXT
LANGUAGE plpgsql VOLATILE
AS $f$
BEGIN
    IF to_regprocedure('public.trg_private_report_claims_derived_guard()') IS NULL
       OR to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)') IS NULL
       OR to_regprocedure('public.private_report_claims_withheld_of(text)') IS NULL THEN
        RETURN NEXT 'derived-guard: slots 570 and 660 applied=false';
        RETURN NEXT 'derived-guard: FAIL';
        RETURN;
    END IF;
    RETURN QUERY EXECUTE $q$
WITH
fn AS (SELECT p.oid, p.proowner, p.prosecdef, p.proconfig, p.proacl,
              p.prosrc LIKE '%private_report_claims_own_text_shows(NEW.owner_sub%' AS in_place
         FROM pg_proc p WHERE p.oid = to_regprocedure('public.trg_private_report_claims_derived_guard()')),
own AS (SELECT coalesce((SELECT p.prosrc LIKE '%private_report_claims_withheld_of(p_sub)%' FROM pg_proc p
                          WHERE p.oid = to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)')), false) AS reads_withheld),
grants AS (
    SELECT count(*) AS n FROM fn, aclexplode(fn.proacl) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
     WHERE a.grantee <> fn.proowner AND (a.grantee = 0 OR NOT ro.rolsuper)),
trg AS (
    SELECT count(*) AS n FROM pg_trigger t, fn
     WHERE t.tgname = 'trg_private_report_claims_derived_guard' AND NOT t.tgisinternal
       AND t.tgrelid = to_regclass('public.research_handbacks') AND t.tgfoid = fn.oid
       AND t.tgenabled <> 'D' AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4 AND (t.tgtype & 16) = 16),
counts AS (
    SELECT (SELECT in_place FROM fn) AS in_place, (SELECT prosecdef FROM fn) AS definer,
           coalesce((SELECT 'search_path=public, pg_temp' = ANY (proconfig) FROM fn), false) AS path_ok,
           (SELECT n FROM grants) AS grants, (SELECT n FROM trg) AS trg, (SELECT reads_withheld FROM own) AS reads_withheld)
SELECT line FROM (
    SELECT 1 AS o, 'derived-guard: slot in place=' || in_place
                   || CASE WHEN NOT in_place THEN ' (the guard does not ask the own-sentence check: not applied, or a 570 re-run put 570''s inline query back - re-run the slot)' ELSE '' END AS line FROM counts
    UNION ALL SELECT 2, 'derived-guard: the own-sentence check reads the withheld claims (slot 660)=' || reads_withheld
                        || CASE WHEN NOT reads_withheld THEN ' (a 570 re-run put 570''s own_text_shows back - re-run 660)' ELSE '' END FROM counts
    UNION ALL SELECT 3, 'derived-guard: SECURITY DEFINER=' || definer || ', search_path as 570=' || path_ok FROM counts
    UNION ALL SELECT 4, 'derived-guard: grants on the guard to anyone but its owner=' || grants FROM counts
    UNION ALL SELECT 5, 'derived-guard: enabled BEFORE INSERT OR UPDATE row trigger on research_handbacks firing it=' || trg FROM counts
    UNION ALL SELECT 9, CASE WHEN in_place AND reads_withheld AND definer AND path_ok AND grants = 0 AND trg = 1
                             THEN 'derived-guard: OK' ELSE 'derived-guard: FAIL' END FROM counts
) x ORDER BY o
$q$;
END;
$f$;
SELECT l FROM pg_temp.prcdg_lines() l;

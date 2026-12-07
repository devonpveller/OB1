-- ============================================================
-- Check of slot 802 (rwr-cleanup-scan): read-only, one line per fact and a final verdict. Run after init-cleanup-suggestions.sql
-- (on the lab, or on live after the psql -f):
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f check-cleanup-suggestions.sql
-- Every line must read "ok"; the last line is "cleanup suggestions check: PASS" or "... FAIL".
-- ============================================================
WITH t AS (
    SELECT c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relowner FROM pg_class c WHERE c.oid = to_regclass('public.cleanup_suggestions')
), grants AS (
    SELECT ro.rolname, a.privilege_type
      FROM t, aclexplode(coalesce((SELECT relacl FROM pg_class WHERE oid = t.oid), '{}')) a JOIN pg_roles ro ON ro.oid = a.grantee
     WHERE ro.oid <> t.relowner
), facts AS (
    SELECT 'the table exists' AS fact, (SELECT count(*) FROM t) = 1 AS ok
    UNION ALL SELECT 'RLS enabled and forced', (SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM t) IS TRUE
    UNION ALL SELECT 'no role but ob_workbench holds a right', NOT EXISTS (SELECT 1 FROM grants WHERE rolname <> 'ob_workbench')
    UNION ALL SELECT 'ob_workbench holds exactly SELECT, INSERT, UPDATE (no DELETE)',
        (SELECT count(*) FROM grants WHERE rolname = 'ob_workbench' AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE')) = 3
        AND NOT EXISTS (SELECT 1 FROM grants WHERE rolname = 'ob_workbench' AND privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE'))
    UNION ALL SELECT 'the only policy is the ob_workbench one',
        (SELECT count(*) FROM pg_policy p JOIN t ON t.oid = p.polrelid) = 1
        AND NOT EXISTS (SELECT 1 FROM pg_policy p JOIN t ON t.oid = p.polrelid, unnest(p.polroles) r WHERE r <> 'ob_workbench'::regrole)
    UNION ALL SELECT 'the six kinds and three states are registered',
        (SELECT count(*) FROM public.contract_registry_entries WHERE registry = 'suggestion_kinds') = 6
        AND (SELECT count(*) FROM public.contract_registry_entries WHERE registry = 'suggestion_states') = 3
    UNION ALL SELECT 'one open-or-watching suggestion per owner, kind and key (the partial unique index)',
        EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_cleanup_suggestions_live' AND indexdef ILIKE '%UNIQUE%')
    UNION ALL SELECT 'no shared reader reads the table: no view and no function body mentions it',
        NOT EXISTS (SELECT 1 FROM pg_views WHERE definition ILIKE '%cleanup_suggestions%')
        AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE prosrc ILIKE '%cleanup_suggestions%')
)
SELECT (CASE WHEN ok THEN 'ok   ' ELSE 'FAIL ' END) || fact FROM facts
UNION ALL
SELECT 'cleanup suggestions check: ' || CASE WHEN bool_and(ok) THEN 'PASS' ELSE 'FAIL' END FROM facts;

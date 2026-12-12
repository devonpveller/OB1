-- ============================================================
-- Check of slot 804 (rw-jobs-owner-scope): read-only, one line per fact and a final verdict. Run after init-jobs-owner-scope.sql
-- (on the lab, or on live after the psql -f):
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f check-jobs-owner-scope.sql
-- Every line must read "ok"; the last line is "jobs owner scope check: PASS" or "... FAIL".
-- ============================================================
WITH t AS (
    SELECT c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relowner
      FROM pg_class c WHERE c.oid IN (to_regclass('public.import_jobs'), to_regclass('public.import_job_payloads'))
), grants AS (
    -- table-level grantees, PUBLIC (grantee 0) included
    SELECT t.relname, coalesce(ro.rolname, 'PUBLIC') AS rolname, a.privilege_type
      FROM t, aclexplode(coalesce((SELECT relacl FROM pg_class WHERE oid = t.oid), '{}')) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
     WHERE a.grantee <> t.relowner AND NOT coalesce(ro.rolsuper, false)
), colgrants AS (
    SELECT t.relname, a.attname, coalesce(ro.rolname, 'PUBLIC') AS rolname
      FROM t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attacl IS NOT NULL AND NOT a.attisdropped,
           aclexplode(a.attacl) x LEFT JOIN pg_roles ro ON ro.oid = x.grantee
     WHERE x.grantee <> t.relowner AND coalesce(ro.rolname, 'PUBLIC') <> 'ob_workbench'
), eff AS (
    -- the EFFECTIVE right of every other role (inheritance included: ob_app_memory reaches the tables through service_role)
    SELECT t.relname, ro.rolname
      FROM t, pg_roles ro
     WHERE ro.oid <> t.relowner AND NOT ro.rolsuper AND ro.rolname <> 'ob_workbench' AND ro.rolname !~ '^pg_'
       AND has_table_privilege(ro.oid, t.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
), pol AS (
    SELECT t.relname, p.polcmd, p.polroles, p.polpermissive, pg_get_expr(p.polqual, p.polrelid) AS qual, pg_get_expr(p.polwithcheck, p.polrelid) AS chk
      FROM pg_policy p JOIN t ON t.oid = p.polrelid
), facts AS (
    SELECT 'both tables exist' AS fact, (SELECT count(*) FROM t) = 2 AS ok
    UNION ALL SELECT 'RLS enabled and forced on both', (SELECT count(*) FROM t WHERE relrowsecurity AND relforcerowsecurity) = 2
    UNION ALL SELECT 'no grantee but ob_workbench holds a table right (PUBLIC, service_role, anon, ob_app_memory, any other)',
        NOT EXISTS (SELECT 1 FROM grants WHERE rolname <> 'ob_workbench')
    UNION ALL SELECT 'no column-level grant to anyone but ob_workbench', NOT EXISTS (SELECT 1 FROM colgrants)
    UNION ALL SELECT 'no other role holds an effective right (membership inheritance included)', NOT EXISTS (SELECT 1 FROM eff)
    UNION ALL SELECT 'ob_workbench holds SELECT, INSERT, UPDATE, DELETE directly on both, and nothing else',
        (SELECT count(*) FROM grants WHERE rolname = 'ob_workbench' AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) = 8
        AND NOT EXISTS (SELECT 1 FROM grants WHERE rolname = 'ob_workbench' AND privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
    UNION ALL SELECT 'each table has exactly one policy: FOR ALL, TO ob_workbench alone, USING (true) WITH CHECK (true)',
        (SELECT count(*) FROM pol) = 2 AND (SELECT count(DISTINCT relname) FROM pol) = 2
        AND NOT EXISTS (SELECT 1 FROM pol WHERE polcmd <> '*' OR NOT polpermissive OR polroles <> ARRAY['ob_workbench'::regrole::oid] OR qual <> 'true' OR chk <> 'true')
)
SELECT (CASE WHEN ok THEN 'ok   ' ELSE 'FAIL ' END) || fact FROM facts
UNION ALL
SELECT 'jobs owner scope check: ' || CASE WHEN bool_and(ok) THEN 'PASS' ELSE 'FAIL' END FROM facts;

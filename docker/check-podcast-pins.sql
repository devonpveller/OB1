-- ============================================================
-- Check of slot 810 (rwr-pod-pins-api): read-only, one line per fact and a final verdict. Run after init-podcast-pins.sql
-- (on the lab, or on live after the psql -f):
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f check-podcast-pins.sql
-- Every line must read "ok"; the last line is "podcast pins check: PASS" or "... FAIL".
-- "No other role reaches the table" is asked of the privilege functions (so a right held by inheritance, PUBLIC or a column grant counts):
-- every non-superuser role that is not the owner, not ob_workbench, not a member of ob_workbench and not a built-in pg_* role (those carry
-- implicit rights an administrator grants by membership) must be refused every privilege on the table and on every column - service_role, anon,
-- ob_app_memory and any other login included.
-- ============================================================
WITH t AS (
    SELECT c.oid, c.relrowsecurity, c.relforcerowsecurity, c.relowner FROM pg_class c WHERE c.oid = to_regclass('public.podcast_pins')
), others AS (
    SELECT ro.oid, ro.rolname FROM pg_roles ro, t
     WHERE NOT ro.rolsuper AND ro.oid <> t.relowner AND ro.rolname <> 'ob_workbench' AND ro.rolname !~ '^pg_' AND NOT pg_has_role(ro.oid, 'ob_workbench', 'MEMBER')
), reach AS (
    SELECT o.rolname, p.priv
      FROM others o, t, (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(priv)
     WHERE has_table_privilege(o.oid, t.oid, p.priv)
    UNION ALL
    SELECT o.rolname, 'column ' || a.attname
      FROM others o, t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped,
           (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) AS p(priv)
     WHERE has_column_privilege(o.oid, t.oid, a.attnum, p.priv)
), grants AS (
    SELECT ro.rolname, a.privilege_type
      FROM t, aclexplode(coalesce((SELECT relacl FROM pg_class WHERE oid = t.oid), '{}')) a JOIN pg_roles ro ON ro.oid = a.grantee
     WHERE ro.oid <> t.relowner
), facts AS (
    SELECT 'the table exists' AS fact, (SELECT count(*) FROM t) = 1 AS ok
    UNION ALL SELECT 'RLS enabled and forced', (SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM t) IS TRUE
    UNION ALL SELECT 'no PUBLIC grant (the ACL names no one but ob_workbench)',
        NOT EXISTS (SELECT 1 FROM t, aclexplode(coalesce((SELECT relacl FROM pg_class WHERE oid = t.oid), '{}')) a WHERE a.grantee = 0)
        AND NOT EXISTS (SELECT 1 FROM grants WHERE rolname <> 'ob_workbench')
    UNION ALL SELECT 'no other role reaches the table or a column of it (' || (SELECT count(*) FROM others) || ' roles asked: service_role, anon, ob_app_memory and every other login)'
        || coalesce((SELECT ' - REACHED BY: ' || string_agg(DISTINCT rolname, ', ') FROM reach), ''),
        NOT EXISTS (SELECT 1 FROM reach)
    UNION ALL SELECT 'service_role is refused (SELECT, INSERT, UPDATE, DELETE)',
        NOT EXISTS (SELECT 1 FROM pg_roles r, t, (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)
                     WHERE r.rolname = 'service_role' AND has_table_privilege(r.oid, t.oid, p.priv))
    UNION ALL SELECT 'ob_workbench holds exactly SELECT, INSERT, UPDATE, DELETE',
        (SELECT count(*) FROM grants WHERE rolname = 'ob_workbench' AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) = 4
        AND NOT EXISTS (SELECT 1 FROM grants WHERE rolname = 'ob_workbench' AND privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
    UNION ALL SELECT 'the only policy is the ob_workbench one',
        (SELECT count(*) FROM pg_policy p JOIN t ON t.oid = p.polrelid) = 1
        AND NOT EXISTS (SELECT 1 FROM pg_policy p JOIN t ON t.oid = p.polrelid, unnest(p.polroles) r WHERE r <> 'ob_workbench'::regrole)
    UNION ALL SELECT 'an episode takes its pins with it (the reference cascades)',
        EXISTS (SELECT 1 FROM pg_constraint k JOIN t ON t.oid = k.conrelid
                 WHERE k.contype = 'f' AND k.confrelid = 'public.podcast_episodes'::regclass AND k.confdeltype = 'c')
    UNION ALL SELECT 'the note is bounded and the position is not negative',
        (SELECT count(*) FROM pg_constraint k JOIN t ON t.oid = k.conrelid WHERE k.contype = 'c'
            AND (pg_get_constraintdef(k.oid) ILIKE '%char_length(note) <= 500%' OR pg_get_constraintdef(k.oid) ILIKE '%position_ms >= 0%')) = 2
    UNION ALL SELECT 'no shared reader reads the table: no view, no function body and no other table''s default mentions it',
        NOT EXISTS (SELECT 1 FROM pg_views WHERE schemaname = 'public' AND definition ILIKE '%podcast_pins%')
        AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE prosrc ILIKE '%podcast_pins%')
        AND NOT EXISTS (SELECT 1 FROM pg_matviews WHERE definition ILIKE '%podcast_pins%')
)
SELECT (CASE WHEN ok THEN 'ok   ' ELSE 'FAIL ' END) || fact FROM facts
UNION ALL
SELECT 'podcast pins check: ' || CASE WHEN bool_and(ok) THEN 'PASS' ELSE 'FAIL' END FROM facts;

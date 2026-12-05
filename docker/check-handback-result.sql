-- check-handback-result.sql (rw-boundary-brainstorm, slot 798): run as the superuser after init (and after the role exists).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f check-handback-result.sql
-- Prints one line per fact; exits nonzero (RAISE) when the function is missing, not a SECURITY DEFINER boolean with the pinned
-- search_path, or executable by anyone but ob_app_memory (PUBLIC, service_role, anon, authenticated, ob_workbench).
DO $$
DECLARE p pg_proc%ROWTYPE; r TEXT; bad TEXT := '';
BEGIN
    SELECT * INTO p FROM pg_proc WHERE oid = to_regprocedure('public.handback_result_visible(uuid,text)');
    IF p.oid IS NULL THEN RAISE EXCEPTION 'check 798: handback_result_visible(uuid,text) is missing'; END IF;
    IF NOT p.prosecdef THEN RAISE EXCEPTION 'check 798: not SECURITY DEFINER'; END IF;
    IF p.prorettype <> 'boolean'::regtype OR p.proretset THEN RAISE EXCEPTION 'check 798: not a plain boolean'; END IF;
    IF p.proconfig IS NULL OR NOT (p.proconfig::text ~ 'search_path=public, pg_temp') THEN RAISE EXCEPTION 'check 798: search_path not pinned (%)', p.proconfig; END IF;
    FOREACH r IN ARRAY ARRAY['service_role', 'anon', 'authenticated', 'ob_workbench'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) AND has_function_privilege(r, p.oid, 'EXECUTE') THEN bad := bad || ' ' || r; END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) THEN bad := bad || ' PUBLIC'; END IF;
    IF bad <> '' THEN RAISE EXCEPTION 'check 798: executable by%', bad; END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') AND NOT has_function_privilege('ob_app_memory', p.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'check 798: ob_app_memory cannot execute it (re-run init after creating the role)';
    END IF;
END $$;
SELECT 'check 798: ok';

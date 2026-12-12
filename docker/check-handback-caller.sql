-- check-handback-caller.sql (rw-brainstorm-gap-caller, slot 805): run as the superuser after init (and after ob_app_memory exists).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f check-handback-caller.sql
-- Read-only. Prints 'check 805: ok' or RAISEs when handback_open is missing, not SECURITY DEFINER, its search_path is not
-- pinned, it returns anything but uuid, it is executable by anyone but the postgres owner and ob_app_memory (PUBLIC, service_role,
-- anon, authenticated, ob_workbench), or the brainstorm-gap caller rule is not in its body.
DO $$
DECLARE p pg_proc%ROWTYPE; r TEXT; bad TEXT := ''; d TEXT;
BEGIN
    SELECT * INTO p FROM pg_proc WHERE oid = to_regprocedure('public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)');
    IF p.oid IS NULL THEN RAISE EXCEPTION 'check 805: handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb) is missing'; END IF;
    IF NOT p.prosecdef THEN RAISE EXCEPTION 'check 805: not SECURITY DEFINER'; END IF;
    IF p.prorettype <> 'uuid'::regtype OR p.proretset THEN RAISE EXCEPTION 'check 805: does not return one uuid'; END IF;
    IF p.proconfig IS NULL OR NOT (p.proconfig::text ~ 'search_path=public, pg_temp') THEN RAISE EXCEPTION 'check 805: search_path not pinned (%)', p.proconfig; END IF;
    FOREACH r IN ARRAY ARRAY['service_role', 'anon', 'authenticated', 'ob_workbench'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) AND has_function_privilege(r, p.oid, 'EXECUTE') THEN bad := bad || ' ' || r; END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) THEN bad := bad || ' PUBLIC'; END IF;
    IF bad <> '' THEN RAISE EXCEPTION 'check 805: executable by%', bad; END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') AND NOT has_function_privilege('ob_app_memory', p.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'check 805: ob_app_memory cannot execute it (re-run init after creating the role)';
    END IF;
    d := pg_get_functiondef(p.oid);
    IF d NOT LIKE '%''brainstorm-gap''%' OR d NOT LIKE '%RW805%' OR d NOT LIKE '%IS DISTINCT FROM v_caller%' THEN
        RAISE EXCEPTION 'check 805: the brainstorm-gap caller rule is not in the function (slot 420 re-run? run init-handback-caller.sql again)';
    END IF;
    IF to_regclass('public.research_handback_caller_saved') IS NULL THEN RAISE EXCEPTION 'check 805: the saved copy of 420''s definition is missing (a revert would refuse)'; END IF;
END $$;
SELECT 'check 805: ok';

-- check-document-changes.sql - rwr-doc-changes-api (slot 790): are the proposed-changes tables in the shape the workbench relies on?
-- Read-only; prints counts only, never a path, an id, a title, a text or an owner.
--   psql -X -A -t -q -f check-document-changes.sql
-- Lines: "check: <what>=<count>" for each rule, then "check: OK" or "check: FAIL (<rules>)".
-- Rules: 790 is applied (both tables, row-level security on); the changes' foreign key to the listing record cascades on update
-- and delete and the parts' foreign key to their change cascades on delete; the direct grants are exactly SELECT, INSERT (and no
-- DELETE, no table-wide UPDATE) to service_role, with UPDATE on only the columns the app edits; no orphan row; every part
-- belongs to the owner of its change; every change's part_count is its number of parts; every change is open or has a closed
-- shape (the table's own check).
DO $$
DECLARE
  bad TEXT[] := ARRAY[]::TEXT[];
  n BIGINT;
  acl TEXT;
  want_c TEXT := 'service_role:INSERT,service_role:SELECT';
BEGIN
  IF to_regclass('public.document_changes') IS NULL OR to_regclass('public.document_change_parts') IS NULL THEN
    RAISE NOTICE 'check: slot 790 is not applied';
    RAISE NOTICE 'check: FAIL (790 not applied)';
    RETURN;
  END IF;

  SELECT count(*) INTO n FROM pg_class WHERE oid IN ('public.document_changes'::regclass, 'public.document_change_parts'::regclass) AND relrowsecurity;
  RAISE NOTICE 'check: rls_on=%', n; IF n <> 2 THEN bad := array_append(bad, 'rls_on'); END IF;

  SELECT count(*) INTO n FROM pg_constraint c
   WHERE c.conrelid = 'public.document_changes'::regclass AND c.contype = 'f'
     AND c.confrelid = 'public.user_document_listings'::regclass AND c.confupdtype = 'c' AND c.confdeltype = 'c';
  RAISE NOTICE 'check: listing_fk_cascade=%', n; IF n <> 1 THEN bad := array_append(bad, 'listing_fk_cascade'); END IF;

  SELECT count(*) INTO n FROM pg_constraint c
   WHERE c.conrelid = 'public.document_change_parts'::regclass AND c.contype = 'f'
     AND c.confrelid = 'public.document_changes'::regclass AND c.confdeltype = 'c';
  RAISE NOTICE 'check: change_fk_cascade=%', n; IF n <> 1 THEN bad := array_append(bad, 'change_fk_cascade'); END IF;

  -- table-level grants (PUBLIC shows as no role)
  SELECT string_agg(coalesce(ro.rolname, 'PUBLIC') || ':' || a.privilege_type, ',' ORDER BY coalesce(ro.rolname, 'PUBLIC'), a.privilege_type)
    INTO acl
    FROM pg_class cl, aclexplode(cl.relacl) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
   WHERE cl.oid = 'public.document_changes'::regclass AND (ro.oid IS NULL OR ro.oid <> cl.relowner);
  RAISE NOTICE 'check: changes_grants_exact=%', CASE WHEN acl = want_c THEN 1 ELSE 0 END;
  IF acl IS DISTINCT FROM want_c THEN bad := array_append(bad, 'changes_grants_exact'); END IF;
  SELECT string_agg(coalesce(ro.rolname, 'PUBLIC') || ':' || a.privilege_type, ',' ORDER BY coalesce(ro.rolname, 'PUBLIC'), a.privilege_type)
    INTO acl
    FROM pg_class cl, aclexplode(cl.relacl) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
   WHERE cl.oid = 'public.document_change_parts'::regclass AND (ro.oid IS NULL OR ro.oid <> cl.relowner);
  RAISE NOTICE 'check: parts_grants_exact=%', CASE WHEN acl = want_c THEN 1 ELSE 0 END;
  IF acl IS DISTINCT FROM want_c THEN bad := array_append(bad, 'parts_grants_exact'); END IF;

  -- column-level UPDATE: exactly the edited columns, to service_role only
  SELECT string_agg(at.attname || ':' || coalesce(ro.rolname, 'PUBLIC') || ':' || a.privilege_type, ',' ORDER BY at.attname)
    INTO acl
    FROM pg_attribute at, aclexplode(at.attacl) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
   WHERE at.attrelid = 'public.document_changes'::regclass AND at.attacl IS NOT NULL AND (ro.oid IS NULL OR ro.rolname <> 'postgres');
  RAISE NOTICE 'check: changes_update_columns_exact=%',
    CASE WHEN acl = 'closed_at:service_role:UPDATE,merged_hash:service_role:UPDATE,merged_version:service_role:UPDATE,state:service_role:UPDATE' THEN 1 ELSE 0 END;
  IF acl IS DISTINCT FROM 'closed_at:service_role:UPDATE,merged_hash:service_role:UPDATE,merged_version:service_role:UPDATE,state:service_role:UPDATE'
    THEN bad := array_append(bad, 'changes_update_columns_exact'); END IF;
  SELECT string_agg(at.attname || ':' || coalesce(ro.rolname, 'PUBLIC') || ':' || a.privilege_type, ',' ORDER BY at.attname)
    INTO acl
    FROM pg_attribute at, aclexplode(at.attacl) a LEFT JOIN pg_roles ro ON ro.oid = a.grantee
   WHERE at.attrelid = 'public.document_change_parts'::regclass AND at.attacl IS NOT NULL AND (ro.oid IS NULL OR ro.rolname <> 'postgres');
  RAISE NOTICE 'check: parts_update_columns_exact=%',
    CASE WHEN acl = 'comment:service_role:UPDATE,decided_at:service_role:UPDATE,decision:service_role:UPDATE' THEN 1 ELSE 0 END;
  IF acl IS DISTINCT FROM 'comment:service_role:UPDATE,decided_at:service_role:UPDATE,decision:service_role:UPDATE'
    THEN bad := array_append(bad, 'parts_update_columns_exact'); END IF;

  SELECT count(*) INTO n FROM public.document_changes c WHERE NOT EXISTS (SELECT 1 FROM public.user_document_listings l WHERE l.path = c.path);
  RAISE NOTICE 'check: orphan_changes=%', n; IF n > 0 THEN bad := array_append(bad, 'orphan_changes'); END IF;

  SELECT count(*) INTO n FROM public.document_changes c JOIN public.user_document_listings l ON l.path = c.path WHERE l.owner_sub <> c.owner_sub;
  RAISE NOTICE 'check: cross_owner_changes=%', n; IF n > 0 THEN bad := array_append(bad, 'cross_owner_changes'); END IF;

  SELECT count(*) INTO n FROM public.document_change_parts p JOIN public.document_changes c ON c.id = p.change_id WHERE c.owner_sub <> p.owner_sub;
  RAISE NOTICE 'check: cross_owner_parts=%', n; IF n > 0 THEN bad := array_append(bad, 'cross_owner_parts'); END IF;

  SELECT count(*) INTO n FROM public.document_changes c
   WHERE c.part_count <> (SELECT count(*) FROM public.document_change_parts p WHERE p.change_id = c.id);
  RAISE NOTICE 'check: part_count_mismatch=%', n; IF n > 0 THEN bad := array_append(bad, 'part_count_mismatch'); END IF;

  IF array_length(bad, 1) IS NULL THEN
    RAISE NOTICE 'check: OK';
  ELSE
    RAISE NOTICE 'check: FAIL (%)', array_to_string(bad, ', ');
  END IF;
END $$;

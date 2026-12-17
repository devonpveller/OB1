-- check-export-version.sql - rwr-doc-details-export (slot 819): is export_runs in the shape the workbench relies on?
-- Read-only; prints counts and rule names only, never a path, an owner or a hash.
--   psql -X -A -t -q -f check-export-version.sql
-- Lines: "check: <what>=<count>" for each rule, then "check: OK" or "check: FAIL (<rules>)".
-- Rules: the three columns and the shape constraint exist; no row has a version with a malformed commit or blob, or only some of the
-- three; and no PUBLIC grant exists on the table. (It does not compare service_role's grants: the columns add none, and the lab's schema
-- dump compare covers them.)
DO $$
DECLARE
  bad TEXT[] := ARRAY[]::TEXT[];
  n BIGINT;
BEGIN
  IF to_regclass('public.export_runs') IS NULL THEN
    RAISE NOTICE 'check: FAIL (310 not applied)';
    RETURN;
  END IF;
  SELECT count(*) INTO n FROM (VALUES ('doc_version'), ('doc_commit'), ('doc_blob')) c(col)
   WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns i WHERE i.table_schema = 'public' AND i.table_name = 'export_runs' AND i.column_name = c.col);
  RAISE NOTICE 'check: columns_missing=%', n; IF n > 0 THEN bad := array_append(bad, 'columns_missing'); END IF;
  SELECT count(*) INTO n FROM (SELECT 1) x WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.export_runs'::regclass AND conname = 'export_runs_doc_version_shape');
  RAISE NOTICE 'check: constraint_missing=%', n; IF n > 0 THEN bad := array_append(bad, 'constraint_missing'); END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'export_runs' AND column_name = 'doc_blob') THEN
    RAISE NOTICE 'check: FAIL (%)', array_to_string(bad, ', ');
    RETURN;
  END IF;
  EXECUTE $q$SELECT count(*) FROM public.export_runs
     WHERE (doc_version IS NULL) <> (doc_commit IS NULL) OR (doc_commit IS NULL) <> (doc_blob IS NULL)
        OR doc_commit !~ '^[0-9a-f]{40}$' OR doc_blob !~ '^[0-9a-f]{40}$' OR doc_version < 1$q$ INTO n;
  RAISE NOTICE 'check: malformed_versions=%', n; IF n > 0 THEN bad := array_append(bad, 'malformed_versions'); END IF;
  SELECT count(*) INTO n FROM (SELECT 1 FROM pg_class cl, aclexplode(cl.relacl) a
     WHERE cl.oid = 'public.export_runs'::regclass AND a.grantee = 0) x;
  RAISE NOTICE 'check: public_grants=%', n; IF n > 0 THEN bad := array_append(bad, 'public_grants'); END IF;
  IF array_length(bad, 1) IS NULL THEN RAISE NOTICE 'check: OK'; ELSE RAISE NOTICE 'check: FAIL (%)', array_to_string(bad, ', '); END IF;
END $$;

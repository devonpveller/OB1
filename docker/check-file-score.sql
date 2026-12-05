-- ============================================================
-- Check of slot 799 (rw-import-file-score): read-only, one line per fact and a final verdict. Run after init-file-score.sql:
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f check-file-score.sql
-- Every line must read "ok"; the last line is "file score check: PASS" or "... FAIL".
-- ============================================================
WITH f AS (
    SELECT to_regprocedure('public.library_text_matches_other_owner(text,text,text)') AS fn
), facts AS (
    SELECT 'the two registry rows exist, active, with a term_version and a unit-interval floor' AS fact,
        (SELECT count(*) FROM public.contract_registry_entries WHERE registry = 'credibility_terms' AND key IN ('file_score', 'file_score_floor') AND retired_at IS NULL
            AND (definition ->> 'term_version') ~ '^[1-9][0-9]*$') = 2
        AND COALESCE((SELECT (definition ->> 'floor')::float8 BETWEEN 0 AND 1 FROM public.contract_registry_entries WHERE registry = 'credibility_terms' AND key = 'file_score_floor'), FALSE) AS ok
    UNION ALL SELECT 'the file score weights sum to 1',
        COALESCE((SELECT abs((SELECT sum(value::float8) FROM jsonb_each_text(definition -> 'weights')) - 1) < 1e-9
                    FROM public.contract_registry_entries WHERE registry = 'credibility_terms' AND key = 'file_score'), FALSE)
    UNION ALL SELECT 'the decision record columns exist on import_batch_items',
        (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_batch_items'
            AND column_name IN ('decision', 'reason_code', 'score_value', 'score_floor', 'score_version', 'factors', 'screened_at', 'uploader_reason', 'rescored', 'promoted_at')) = 10
        AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.import_batch_items'::regclass AND conname = 'import_batch_items_decision_check')
    UNION ALL SELECT 'norm_hash and the promotion marker exist on library_private_items',
        (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'library_private_items'
            AND column_name IN ('norm_hash', 'promoted_source_id', 'promoted_at')) = 3
    UNION ALL SELECT 'the match function is SECURITY DEFINER, returns boolean, and pins its search_path',
        (SELECT p.prosecdef AND p.prorettype = 'boolean'::regtype AND p.proconfig::text LIKE '%search_path=pg_catalog, public%' FROM pg_proc p, f WHERE p.oid = f.fn) IS TRUE
    UNION ALL SELECT 'EXECUTE on the match function: ob_workbench and the owner alone (no PUBLIC, no other role)',
        has_function_privilege('ob_workbench', (SELECT fn FROM f), 'EXECUTE')
        AND NOT EXISTS (SELECT 1 FROM pg_roles ro, f WHERE ro.rolname <> 'ob_workbench' AND NOT ro.rolsuper AND ro.oid <> (SELECT proowner FROM pg_proc WHERE oid = f.fn)
                           AND has_function_privilege(ro.oid, f.fn, 'EXECUTE'))
        AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a, f WHERE p.oid = f.fn AND a.grantee = 0)
    UNION ALL SELECT 'the three tables stay ob_workbench alone (no right for any other role)',
        NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
                     WHERE c.oid IN ('public.import_batches'::regclass, 'public.import_batch_items'::regclass, 'public.library_private_items'::regclass)
                       AND NOT ro.rolsuper AND ro.oid <> c.relowner AND ro.rolname <> 'ob_workbench')
)
SELECT (CASE WHEN ok THEN 'ok   ' ELSE 'FAIL ' END) || fact FROM facts
UNION ALL
SELECT 'file score check: ' || CASE WHEN bool_and(ok) THEN 'PASS' ELSE 'FAIL' END FROM facts;

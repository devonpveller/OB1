-- ============================================================
-- Check of slot 806 (rw-import-admin-override): read-only, one line per fact and a final verdict. Run after init-import-override.sql:
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f check-import-override.sql
-- Every line must read "ok"; the last line is "import override check: PASS" or "... FAIL".
-- ============================================================
WITH facts AS (
    SELECT 'the five request columns exist on import_batch_items' AS fact,
        (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_batch_items'
            AND column_name IN ('override_requested_by', 'override_requested_at', 'override_requests', 'override_answer', 'override_answered_at')) = 5 AS ok
    UNION ALL SELECT 'the request CHECK exists and pins the limit of 2 requests and the answers',
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.import_batch_items'::regclass AND conname = 'import_batch_items_override_check'
                  AND pg_get_constraintdef(oid) LIKE '%override_requests >= 0%' AND pg_get_constraintdef(oid) LIKE '%override_requests <= 2%'
                  AND pg_get_constraintdef(oid) LIKE '%accepted%' AND pg_get_constraintdef(oid) LIKE '%declined%')
    UNION ALL SELECT 'the decision CHECK knows the reason code override',
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.import_batch_items'::regclass AND conname = 'import_batch_items_decision_check'
                  AND pg_get_constraintdef(oid) LIKE '%override%')
    UNION ALL SELECT 'override_requests is NOT NULL with default 0, and the answer columns are nullable',
        (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_batch_items'
            AND ((column_name = 'override_requests' AND is_nullable = 'NO' AND column_default = '0')
              OR (column_name IN ('override_requested_by', 'override_requested_at', 'override_answer', 'override_answered_at') AND is_nullable = 'YES'))) = 5
    UNION ALL SELECT 'the table stays ob_workbench alone (no right for any other role)',
        NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
                     WHERE c.oid = 'public.import_batch_items'::regclass AND NOT ro.rolsuper AND ro.oid <> c.relowner AND ro.rolname <> 'ob_workbench')
    UNION ALL SELECT 'no item is shared by an override without an accepted request (read-only scan of the rows)',
        NOT EXISTS (SELECT 1 FROM public.import_batch_items i
                     WHERE to_jsonb(i) ->> 'reason_code' = 'override' AND (to_jsonb(i) ->> 'override_answer' IS DISTINCT FROM 'accepted' OR to_jsonb(i) ->> 'promoted_at' IS NULL))
)
SELECT (CASE WHEN ok THEN 'ok   ' ELSE 'FAIL ' END) || fact FROM facts
UNION ALL
SELECT 'import override check: ' || CASE WHEN bool_and(ok) THEN 'PASS' ELSE 'FAIL' END FROM facts;

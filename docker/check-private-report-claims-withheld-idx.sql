-- check-private-report-claims-withheld-idx.sql - slot 668 (init-private-report-claims-withheld-idx.sql, research-workbench
-- rw-withheld-archive-idx): is the withheld-claim index in place and valid? Read-only; counts and states only, never a
-- text, an id or a subject.
--   psql -X -A -t -q -f check-private-report-claims-withheld-idx.sql
-- Lines "withheld-idx: <what>=<value>", then "withheld-idx: OK" or "withheld-idx: FAIL". OK = the archive table exists and
-- idx_private_report_claims_archive_withheld exists, is valid and ready, and is a btree on (ref) with the predicate
-- action = 'x' AND restored_at IS NULL (the predicate of the join in 660's private_report_claims_withheld_of).
WITH facts AS (
    SELECT to_regclass('public.private_report_claims_archive') IS NOT NULL AS archive,
           EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'idx_private_report_claims_archive_withheld') AS present,
           coalesce((SELECT i.indisvalid AND i.indisready FROM pg_index i WHERE i.indexrelid = to_regclass('public.idx_private_report_claims_archive_withheld')), false) AS valid,
           coalesce((SELECT pg_get_indexdef(i.indexrelid) = 'CREATE INDEX idx_private_report_claims_archive_withheld ON public.private_report_claims_archive USING btree (ref) WHERE ((action = ''x''::text) AND (restored_at IS NULL))'
                       FROM pg_index i WHERE i.indexrelid = to_regclass('public.idx_private_report_claims_archive_withheld')), false) AS shape,
           coalesce(pg_relation_size(to_regclass('public.idx_private_report_claims_archive_withheld')), 0) AS bytes)
SELECT l FROM facts, LATERAL (VALUES
    (1, 'withheld-idx: slot 570 applied (the archive table exists)=' || archive),
    (2, 'withheld-idx: index present=' || present || ', valid and ready=' || valid || CASE WHEN present AND NOT valid THEN ' (an aborted CONCURRENTLY build: re-run the slot)' ELSE '' END),
    (3, 'withheld-idx: definition is btree (ref) WHERE action = ''x'' AND restored_at IS NULL=' || shape),
    (4, 'withheld-idx: index bytes=' || bytes),
    (9, CASE WHEN archive AND present AND valid AND shape THEN 'withheld-idx: OK' ELSE 'withheld-idx: FAIL' END)
) v(o, l) ORDER BY o;

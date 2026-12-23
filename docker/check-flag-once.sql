-- check-flag-once.sql - rw-flag-once (slot 823): does the database hold the "one open flag per person and item" rule?
-- Read-only; prints counts only, never a flag's note, owner or item.
--   psql -X -A -t -q -f check-flag-once.sql
-- Lines: "check: <what>=<count>" per rule (0 = good), then "check: OK" or "check: FAIL <rules>".
-- Rules: the index exists, is UNIQUE, is valid and has the exact key and predicate; no person holds two open flags on one item.
WITH r AS (
  SELECT 'index_missing_or_wrong' AS what, (
      SELECT CASE WHEN count(*) = 1 THEN 0 ELSE 1 END
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        JOIN pg_class t ON t.oid = i.indrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = 'public' AND t.relname = 'user_flags' AND c.relname = 'uq_user_flags_one_open'
         AND i.indisunique AND i.indisvalid AND i.indisready
         AND pg_get_indexdef(c.oid) ~ '\(owner_sub, item_kind, item_id\) WHERE \(state = ''open''::text\)$') AS n
  UNION ALL
  SELECT 'doubled_open_flags', (
      SELECT count(*) FROM (
        SELECT 1 FROM public.user_flags WHERE state = 'open'
         GROUP BY owner_sub, item_kind, item_id HAVING count(*) > 1) d)
)
SELECT 'check: ' || what || '=' || n FROM r
UNION ALL
SELECT CASE WHEN (SELECT sum(n) FROM r) = 0 THEN 'check: OK'
            ELSE 'check: FAIL ' || (SELECT string_agg(what, ',') FROM r WHERE n <> 0) END;

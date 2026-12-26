-- Revert the Find sources box of init-kept-queries.sql (rwr-doc-find-tool, V17; slot 808 stays, only ui.kept_query.find goes).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-kept-queries-find.sql
-- What it does, in this order, in one transaction:
--   1. deletes every person's stored value of ui.kept_query.find (their last Find sources search per document) and its tombstones;
--   2. deletes the key's registry row.
-- The other seven kept-query keys, kept_query_problem() and setting_problem() are not touched: no other person's value, version or row changes.
-- ORDER: put the previous workbench-app image back FIRST (the new one writes the key: with the row gone a write is answered 404 and the query is
-- just not kept, so nothing breaks, but the previous image never reads it), then this file. Independent of revert-kept-queries-scope.sql;
-- revert-kept-queries.sql (slot 808 whole) also removes this key, so run that one INSTEAD of this one to go back past slot 808.
-- Idempotent: a second run changes nothing.
\set ON_ERROR_STOP on
BEGIN;
DELETE FROM public.user_settings WHERE key = 'ui.kept_query.find';
DO $$ BEGIN
    IF to_regclass('public.user_setting_tombstones') IS NOT NULL THEN
        DELETE FROM public.user_setting_tombstones WHERE key = 'ui.kept_query.find';
    END IF;
END $$;
DELETE FROM public.settings_keys WHERE key = 'ui.kept_query.find';
COMMIT;
NOTIFY pgrst, 'reload schema';

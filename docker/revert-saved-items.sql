-- Revert init-saved-items.sql (research-workbench-redesign, rwr-saved; slot 791).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-saved-items.sql
--
-- THIS DISCARDS every saved item (every person's reading list and favourites): take a pg_dump first if any of it matters.
-- Nothing else is touched (a saved item never changed the item). Put the previous workbench image back FIRST: the new
-- image reads this table.
\set ON_ERROR_STOP on
BEGIN;

DROP TABLE IF EXISTS public.saved_items;

DELETE FROM public.contract_registry_entries WHERE registry IN ('saved_kinds', 'saved_item_kinds');
DELETE FROM public.contract_registries WHERE name IN ('saved_kinds', 'saved_item_kinds');

COMMIT;
NOTIFY pgrst, 'reload schema';

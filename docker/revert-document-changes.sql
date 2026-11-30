-- Revert init-document-changes.sql (research-workbench redesign, rwr-doc-changes-api; slot 790).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-document-changes.sql
--
-- THIS DISCARDS every proposed change and every decision on its parts (open, merged and discarded alike): take a pg_dump
-- first if any of it matters. Nothing else is touched: the slot added two tables (their indexes, constraints, policies and the
-- foreign key's triggers on the listing table go with them) and no function, registry entry, role or grant on any other object.
-- Put the pre-790 workbench image back FIRST (the new image reads these tables). Re-runnable.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS public.document_change_parts;
DROP TABLE IF EXISTS public.document_changes;
COMMIT;
NOTIFY pgrst, 'reload schema';

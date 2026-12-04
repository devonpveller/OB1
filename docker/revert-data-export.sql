-- Revert init-data-export.sql (research-workbench-redesign, rwr-data-export; slot 793).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-data-export.sql
--
-- THIS DISCARDS every export job and every stored zip (every person's): the files are copies of data that lives elsewhere, but a
-- person's ready download is lost. Nothing else is touched (an export never changed anything it read). Put the previous workbench
-- image back FIRST: the new image reads these tables.
\set ON_ERROR_STOP on
BEGIN;

DROP FUNCTION IF EXISTS public.owner_private_export_sources(TEXT, UUID, INT);
DROP TABLE IF EXISTS public.data_export_files;
DROP TABLE IF EXISTS public.data_export_jobs;

DELETE FROM public.contract_registry_entries WHERE registry IN ('data_export_scopes', 'data_export_formats');
DELETE FROM public.contract_registries WHERE name IN ('data_export_scopes', 'data_export_formats');

COMMIT;
NOTIFY pgrst, 'reload schema';

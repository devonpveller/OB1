-- Revert init-documents-sort.sql (rwr-docs-fid, slot 813).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-documents-sort.sql
-- Removes the key ui.documents_sort, every person's stored value of it and its tombstones. Nothing else changes: no type, function or
-- constraint was added by slot 813. ORDER: put the PREVIOUS workbench-app image back FIRST (it would otherwise write a key that is gone: a 404 on the
-- sort, and the list falls back to Edited), THEN run this file. Idempotent: a second run changes nothing.
\set ON_ERROR_STOP on
BEGIN;
DELETE FROM public.user_settings WHERE key = 'ui.documents_sort';
DELETE FROM public.user_setting_tombstones WHERE key = 'ui.documents_sort';
DELETE FROM public.settings_keys WHERE key = 'ui.documents_sort';
COMMIT;
NOTIFY pgrst, 'reload schema';

-- Revert init-show-suggestions.sql (rwr-suggest-key, slot 815).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-show-suggestions.sql
-- Removes the key library.show_suggestions, every person's stored value of it and its tombstones. Nothing else changes: no type, function or
-- constraint was added by slot 815. ORDER: put the PREVIOUS workbench-app image back FIRST (it would otherwise write a key that is gone: a 404 on the
-- switch), THEN run this file. Suggestions show again for everyone (the default). Idempotent: a second run changes nothing.
\set ON_ERROR_STOP on
BEGIN;
DELETE FROM public.user_setting_tombstones WHERE key = 'library.show_suggestions';
DELETE FROM public.user_settings WHERE key = 'library.show_suggestions';
DELETE FROM public.settings_keys WHERE key = 'library.show_suggestions';
COMMIT;
NOTIFY pgrst, 'reload schema';

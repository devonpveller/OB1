-- Revert init-podcasts-tab.sql (rwr-pod-listen, slot 814).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-podcasts-tab.sql
-- Removes the key ui.podcasts_tab, every person's stored value of it and its tombstones. Nothing else changes: no type, function or
-- constraint was added by slot 814. ORDER: put the PREVIOUS workbench-app image back FIRST (it would otherwise write a key that is gone: a 404 on the
-- tab, and the list falls back to All), THEN run this file. Idempotent: a second run changes nothing.
\set ON_ERROR_STOP on
BEGIN;
DELETE FROM public.user_setting_tombstones WHERE key = 'ui.podcasts_tab';
DELETE FROM public.user_settings WHERE key = 'ui.podcasts_tab';
DELETE FROM public.settings_keys WHERE key = 'ui.podcasts_tab';
COMMIT;
NOTIFY pgrst, 'reload schema';

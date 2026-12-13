-- Read-only check of slot 814 (rwr-pod-listen): run after init-podcasts-tab.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-podcasts-tab.sql
-- Prints one row per check; ok = t. Changes nothing. The probe values are literals judged for a throwaway owner 'check'; no user_settings row is read.
SELECT 'ui.podcasts_tab: one key, user tier, section ui, type enum, tag only_you, editable, store settings' AS check,
       (SELECT count(*) = 1 FROM public.settings_keys
         WHERE key = 'ui.podcasts_tab' AND tier = 'user' AND section = 'ui' AND type = 'enum' AND tag = 'only_you' AND editable AND store = 'settings') AS ok
UNION ALL SELECT 'the offered values are exactly all, radios, episodes, progress, failed, pinned',
       coalesce((SELECT validation->'enum' = '["all","radios","episodes","progress","failed","pinned"]'::jsonb FROM public.settings_keys WHERE key = 'ui.podcasts_tab'), false)
UNION ALL SELECT 'setting_problem accepts each of the six',
       public.setting_problem('check', 'ui.podcasts_tab', '"all"'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.podcasts_tab', '"radios"'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.podcasts_tab', '"episodes"'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.podcasts_tab', '"progress"'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.podcasts_tab', '"failed"'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.podcasts_tab', '"pinned"'::jsonb) IS NULL
UNION ALL SELECT 'setting_problem refuses another word, a number, an object and an empty value (and knows the key)',
       EXISTS (SELECT 1 FROM public.settings_keys WHERE key = 'ui.podcasts_tab')
       AND public.setting_problem('check', 'ui.podcasts_tab', '"mine"'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.podcasts_tab', '3'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.podcasts_tab', '{"a":1}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.podcasts_tab', 'null'::jsonb) IS NOT NULL
UNION ALL SELECT 'every offered value has its words (validation.labels, slot 811''s rule; V8 landing R10)',
       coalesce((SELECT validation->'labels' = '{"all":"All","radios":"Radios","episodes":"Episodes","progress":"In progress","failed":"Failed","pinned":"Pinned"}'::jsonb FROM public.settings_keys WHERE key = 'ui.podcasts_tab'), false);

-- Read-only check of slot 815 (rwr-suggest-key): run after init-show-suggestions.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-show-suggestions.sql
-- Prints one row per check; ok = t. Changes nothing. The probe values are literals judged for a throwaway owner 'check'; no user_settings row is read.
SELECT 'library.show_suggestions: one key, user tier, section ui, type boolean, tag only_you, editable, store settings, position 135' AS check,
       (SELECT count(*) = 1 FROM public.settings_keys
         WHERE key = 'library.show_suggestions' AND tier = 'user' AND section = 'ui' AND type = 'boolean' AND tag = 'only_you' AND editable AND store = 'settings' AND position = 135 AND NOT retired) AS ok
UNION ALL SELECT 'the default is true (a person who never set it sees the suggestions)',
       coalesce((SELECT default_value = 'true'::jsonb FROM public.settings_keys WHERE key = 'library.show_suggestions'), false)
UNION ALL SELECT 'setting_problem accepts true and false',
       public.setting_problem('check', 'library.show_suggestions', 'true'::jsonb) IS NULL
       AND public.setting_problem('check', 'library.show_suggestions', 'false'::jsonb) IS NULL
UNION ALL SELECT 'setting_problem refuses the text false, a number, an object, a list and an empty value (and knows the key)',
       EXISTS (SELECT 1 FROM public.settings_keys WHERE key = 'library.show_suggestions')
       AND public.setting_problem('check', 'library.show_suggestions', '"false"'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'library.show_suggestions', '"true"'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'library.show_suggestions', '0'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'library.show_suggestions', '1'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'library.show_suggestions', '{"a":1}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'library.show_suggestions', '[true]'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'library.show_suggestions', 'null'::jsonb) IS NOT NULL
UNION ALL SELECT 'the label and help are plain words (no variable name, plan number or cron: slot 811''s rule) and the row carries no "kept now" note',
       coalesce((SELECT label = 'Show suggestions' AND label !~ '[A-Z]{2,}_[A-Z0-9_]+' AND label !~ '\(' AND btrim(help) <> ''
                        AND help !~ '[A-Z]{2,}_[A-Z0-9_]+' AND help !~* '\mplan [0-9]' AND help !~* '\mcron\M' AND help !~ 'PD[0-9]'
                        AND read_by !~* 'kept now, applied when'
                   FROM public.settings_keys WHERE key = 'library.show_suggestions'), false);

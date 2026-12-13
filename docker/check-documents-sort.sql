-- Read-only check of slot 813 (rwr-docs-fid): run after init-documents-sort.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-documents-sort.sql
-- Prints one row per check; ok = t. Changes nothing. The probe values are literals judged for a throwaway owner 'check'; no user_settings row is read.
SELECT 'ui.documents_sort: one key, user tier, section ui, type enum, tag only_you, editable, store settings' AS check,
       (SELECT count(*) = 1 FROM public.settings_keys
         WHERE key = 'ui.documents_sort' AND tier = 'user' AND section = 'ui' AND type = 'enum' AND tag = 'only_you' AND editable AND store = 'settings') AS ok
UNION ALL SELECT 'the offered values are exactly edited, title, folder',
       coalesce((SELECT validation->'enum' = '["edited","title","folder"]'::jsonb FROM public.settings_keys WHERE key = 'ui.documents_sort'), false)
UNION ALL SELECT 'setting_problem accepts each of the three',
       public.setting_problem('check', 'ui.documents_sort', '"edited"'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.documents_sort', '"title"'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.documents_sort', '"folder"'::jsonb) IS NULL
UNION ALL SELECT 'setting_problem refuses another word, a number, an object and an empty value (and knows the key)',
       EXISTS (SELECT 1 FROM public.settings_keys WHERE key = 'ui.documents_sort')
       AND public.setting_problem('check', 'ui.documents_sort', '"size"'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.documents_sort', '3'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.documents_sort', '{"a":1}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.documents_sort', 'null'::jsonb) IS NOT NULL
UNION ALL SELECT 'every offered value has its words (validation.labels, slot 811''s rule; V8 landing R10)',
       coalesce((SELECT validation->'labels' = '{"edited":"Edited","title":"Title","folder":"Folder"}'::jsonb FROM public.settings_keys WHERE key = 'ui.documents_sort'), false);

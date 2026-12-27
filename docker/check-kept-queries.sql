-- Read-only check of slot 808 (rwr-r3-memory): run after init-kept-queries.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-kept-queries.sql
-- Prints one row per check; ok = t. Changes nothing (no INSERT, UPDATE, DELETE or DDL). The probe values are literals judged for a
-- throwaway owner 'check'; no user_settings row is read.
SELECT 'eight keys, user tier, section ui, type kept_query, tag only_you, editable' AS check,
       (SELECT count(*) = 8 FROM public.settings_keys
         WHERE key IN ('ui.kept_query.ctrl_k', 'ui.kept_query.library', 'ui.kept_query.documents', 'ui.kept_query.podcasts',
                       'ui.kept_query.imports', 'ui.kept_query.shifting', 'ui.kept_query.runs', 'ui.kept_query.find')
           AND tier = 'user' AND section = 'ui' AND type = 'kept_query' AND tag = 'only_you' AND editable) AS ok
UNION ALL SELECT 'type CHECK holds kept_query',
       (SELECT pg_get_constraintdef(oid) LIKE '%kept_query%' FROM pg_constraint WHERE conname = 'settings_keys_type_check')
UNION ALL SELECT 'the caps are 4 slots, 5 recent, 80 characters',
       (SELECT count(*) = 8 FROM public.settings_keys WHERE type = 'kept_query'
          AND (validation->>'max_slots')::int = 4 AND (validation->>'max_recent')::int = 5 AND (validation->>'max_len')::int = 80)
UNION ALL SELECT 'setting_problem has the kept_query branch and the other branches stay (theme_list, ref_list)',
       (SELECT prosrc LIKE '%WHEN ''kept_query''%' AND prosrc LIKE '%WHEN ''theme_list''%' AND prosrc LIKE '%WHEN ''ref_list''%'
          FROM pg_proc WHERE proname = 'setting_problem' AND pronamespace = 'public'::regnamespace)
UNION ALL SELECT 'setting_problem accepts a general slot and a cleared slot with chips',
       public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"x299 vrm","recent":["a","b"]},"documents/d.md":{"q":"","recent":["c"]}}}'::jsonb) IS NULL
UNION ALL SELECT 'setting_problem refuses a fifth slot',
       public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"","recent":[]},"documents/a":{"q":"","recent":[]},"documents/b":{"q":"","recent":[]},"documents/c":{"q":"","recent":[]},"documents/d":{"q":"","recent":[]}}}'::jsonb) IS NOT NULL
UNION ALL SELECT 'setting_problem refuses a sixth recent query, a long query, an extra field and a credential-shaped query',
       public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"","recent":["1","2","3","4","5","6"]}}}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.kept_query.ctrl_k', jsonb_build_object('slots', jsonb_build_object('general', jsonb_build_object('q', repeat('x', 81), 'recent', '[]'::jsonb)))) IS NOT NULL
       AND public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"","recent":[],"results":[]}}}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"sk-abcdef","recent":[]}}}'::jsonb) IS NOT NULL
UNION ALL SELECT 'rwr-search-scope: Ctrl K accepts s with each of the three scope words; an unknown word, a non-string and a non-Ctrl-K box are refused',
       public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"","recent":[],"s":"document"},"documents/d.md":{"q":"a","recent":["a"],"s":"library+mine"}}}'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"","recent":[],"s":"library"}}}'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"","recent":[],"s":"everything"}}}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"general":{"q":"","recent":[],"s":3}}}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.kept_query.library', '{"slots":{"general":{"q":"","recent":[],"s":"library"}}}'::jsonb) IS NOT NULL
UNION ALL SELECT 'rwr-search-scope: Ctrl K lists its three scope words and no other box lists any',
       (SELECT validation->'scopes' = '["document","library","library+mine"]'::jsonb FROM public.settings_keys WHERE key = 'ui.kept_query.ctrl_k')
       AND (SELECT count(*) = 0 FROM public.settings_keys WHERE type = 'kept_query' AND key <> 'ui.kept_query.ctrl_k' AND validation ? 'scopes')
UNION ALL SELECT 'setting_problem refuses a slot that is neither general nor a documents/ path',
       public.setting_problem('check', 'ui.kept_query.ctrl_k', '{"slots":{"other":{"q":"","recent":[]}}}'::jsonb) IS NOT NULL
UNION ALL SELECT 'rwr-doc-find-tool: ui.kept_query.find is a box with no scopes (position 68) whose slots are ordered, keeps a document slot, and refuses "s"',
       (SELECT validation = '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200,"ordered":true}'::jsonb AND "position" = 68 FROM public.settings_keys WHERE key = 'ui.kept_query.find')
       AND public.setting_problem('check', 'ui.kept_query.find', '{"slots":{"documents/d.md":{"q":"vrm thermals","recent":["vrm thermals"]},"general":{"q":"","recent":[]}}}'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.kept_query.find', '{"slots":{"documents/d.md":{"q":"","recent":[],"s":"library"}}}'::jsonb) IS NOT NULL
UNION ALL SELECT 'rwr-doc-find-tool: the find box keeps the order of use "u" (a whole number, optional); no other box takes it',
       public.setting_problem('check', 'ui.kept_query.find', '{"slots":{"documents/d.md":{"q":"a","recent":["a"],"u":7},"documents/e.md":{"q":"","recent":[]}}}'::jsonb) IS NULL
       AND public.setting_problem('check', 'ui.kept_query.find', '{"slots":{"documents/d.md":{"q":"","recent":[],"u":-1}}}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.kept_query.find', '{"slots":{"documents/d.md":{"q":"","recent":[],"u":1.5}}}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.kept_query.find', '{"slots":{"documents/d.md":{"q":"","recent":[],"u":"7"}}}'::jsonb) IS NOT NULL
       AND public.setting_problem('check', 'ui.kept_query.library', '{"slots":{"documents/d.md":{"q":"","recent":[],"u":7}}}'::jsonb) IS NOT NULL;

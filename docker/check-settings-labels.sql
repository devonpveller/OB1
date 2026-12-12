-- check-settings-labels.sql - rwr-set-labels-api (slot 811): is the settings registry in the shape the Settings screen relies on?
-- Read-only; prints counts only, never a value of a person.
--   psql -X -A -t -q -f check-settings-labels.sql
-- Lines: "check: <rule>=<n>" (n = violations; 0 is good), then "check: OK" or "check: FAIL".
WITH r AS (
  SELECT 'columns_missing' AS what, 3 - (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'settings_keys'
      AND column_name IN ('unit', 'unit_divisor', 'retired')) AS n
  UNION ALL SELECT 'number_row_without_unit', (SELECT count(*) FROM public.settings_keys WHERE type IN ('integer', 'number') AND NOT retired AND (unit IS NULL OR btrim(unit) = ''))
  UNION ALL SELECT 'enum_token_without_label', (SELECT count(*) FROM public.settings_keys k, jsonb_array_elements_text(k.validation -> 'enum') e
      WHERE k.type = 'enum' AND NOT retired AND COALESCE(btrim(k.validation -> 'labels' ->> e), '') = '')
  UNION ALL SELECT 'label_names_a_variable_or_unit', (SELECT count(*) FROM public.settings_keys WHERE NOT retired AND (label ~ '[A-Z]{2,}_[A-Z0-9_]+' OR label ~ '\(' OR btrim(label) = ''))
  UNION ALL SELECT 'help_names_a_variable_plan_or_cron', (SELECT count(*) FROM public.settings_keys WHERE NOT retired AND (help ~ '[A-Z]{2,}_[A-Z0-9_]+' OR help ~* '\mplan [0-9]' OR help ~* '\mcron\M' OR help ~ 'PD[0-9]'))
  UNION ALL SELECT 'retired_keys_wrong', (SELECT count(*) FROM public.settings_keys WHERE retired) - 2 + (SELECT count(*) FROM public.settings_keys WHERE retired AND key NOT IN ('podcast.team', 'digest.send_time'))
  UNION ALL SELECT 'strictness_wrong', 1 - (SELECT count(*) FROM public.settings_keys WHERE key = 'research.strictness' AND tier = 'user' AND type = 'enum' AND default_value = '"balanced"'::jsonb
      AND validation -> 'enum' = '["loose","balanced","strict"]'::jsonb AND tag = 'only_you' AND NOT retired)
  UNION ALL SELECT 'recent_size_wrong', 1 - (SELECT count(*) FROM public.settings_keys WHERE key = 'library.recent_size' AND default_value = '8'::jsonb
      AND validation -> 'options' = '[5,8,10,15]'::jsonb AND (validation ->> 'min') = '5' AND (validation ->> 'max') = '15')
  UNION ALL SELECT 'how_far_out_wrong', 1 - (SELECT count(*) FROM public.settings_keys WHERE key = 'library.how_far_out' AND default_value = '2'::jsonb
      AND validation -> 'options' = '[1,2]'::jsonb AND (validation ->> 'max') = '2')
  UNION ALL SELECT 'dormancy_wrong', 1 - (SELECT count(*) FROM public.settings_keys WHERE key = 'refinery.dormancy_days' AND (validation ->> 'min') = '0'
      AND validation -> 'labels' ->> '0' = 'Never')
  UNION ALL SELECT 'wall_time_not_minutes', 1 - (SELECT count(*) FROM public.settings_keys WHERE key = 'research.max_wall_ms' AND unit = 'minutes' AND unit_divisor = 60000)
  UNION ALL SELECT 'stored_user_value_refused', (SELECT count(*) FROM public.user_settings u WHERE public.setting_limits_problem(u.key, u.value) IS NOT NULL)
  UNION ALL SELECT 'stored_admin_value_refused', (SELECT count(*) FROM public.contract_settings c JOIN public.settings_keys k ON k.key = c.key
      WHERE k.tier = 'admin' AND k.store = 'settings' AND public.setting_limits_problem(c.key, c.value) IS NOT NULL)
  UNION ALL SELECT 'triggers_missing', 2 - (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
      AND ((tgrelid = 'public.user_settings'::regclass AND tgname = 'trg_user_settings_0_limits')
        OR (tgrelid = 'public.contract_settings'::regclass AND tgname = 'trg_contract_settings_0_limits')))
  UNION ALL SELECT 'function_reachable_by_public_or_not_service_role', (SELECT count(*) FROM unnest(ARRAY['public.setting_limits_problem(text,jsonb)',
      'public.setting_limits_phrase(text)', 'public.setting_human_list(text[])']) f
      WHERE has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') OR NOT has_function_privilege('service_role', f, 'EXECUTE'))
  UNION ALL SELECT 'bookkeeping_tables_readable', (SELECT count(*) FROM unnest(ARRAY['public.settings_labels_prior', 'public.settings_labels_remap']) t,
      unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege('service_role', t, p) OR has_table_privilege('ob_workbench', t, p) OR has_table_privilege('anon', t, p))
)
SELECT 'check: ' || what || '=' || n FROM r
UNION ALL SELECT 'check: ' || CASE WHEN (SELECT sum(abs(n)) FROM r) = 0 THEN 'OK' ELSE 'FAIL' END;

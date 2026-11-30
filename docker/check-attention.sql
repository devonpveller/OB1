-- Read-only check of slot 792 (rwr-attention-api): run after init-attention.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-attention.sql
-- Prints one row per check; ok = t. Changes nothing (no INSERT, UPDATE, DELETE or DDL).
SELECT 'three tables exist with row security on' AS check,
       (SELECT count(*) = 3 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relrowsecurity
          AND relname IN ('attention_prefs', 'attention_untracked', 'attention_events')) AS ok
UNION ALL SELECT 'attention_events columns are exactly id, owner_sub, topic, kind, count, at',
       (SELECT array_agg(column_name::text ORDER BY ordinal_position) = ARRAY['id','owner_sub','topic','kind','count','at']
          FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'attention_events')
UNION ALL SELECT 'no event column can hold free text: topic, kind and count carry shape CHECKs',
       (SELECT count(*) = 3 FROM pg_constraint WHERE conrelid = 'public.attention_events'::regclass AND contype = 'c'
          AND conname IN ('attention_events_topic_ck', 'attention_events_kind_ck', 'attention_events_count_ck'))
UNION ALL SELECT 'events have no UPDATE right for the app roles',
       NOT has_table_privilege('service_role', 'public.attention_events', 'UPDATE')
       AND NOT has_table_privilege('ob_workbench', 'public.attention_events', 'UPDATE')
UNION ALL SELECT 'an UPDATE trigger refuses on events',
       (SELECT count(*) = 1 FROM pg_trigger WHERE tgrelid = 'public.attention_events'::regclass AND tgname = 'attention_events_no_update' AND NOT tgisinternal)
UNION ALL SELECT 'seven kinds and three states are registered',
       (SELECT count(*) FROM public.contract_registry_entries WHERE registry = 'attention_kinds') = 7
       AND (SELECT count(*) FROM public.contract_registry_entries WHERE registry = 'attention_states') = 3;

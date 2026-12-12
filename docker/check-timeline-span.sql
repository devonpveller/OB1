-- Read-only check of slot 807 (rwr-lib-timeline): run after init-timeline-span.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-timeline-span.sql
-- Prints one row per check; ok = t. Changes nothing (no INSERT, UPDATE, DELETE or DDL).
SELECT 'the key: user tier, string, section ui, tag only_you, editable, default "this_week"' AS check,
       (SELECT count(*) = 1 FROM public.settings_keys
         WHERE key = 'library.timeline_span' AND tier = 'user' AND type = 'string' AND section = 'ui' AND tag = 'only_you'
           AND editable AND default_value = '"this_week"'::jsonb) AS ok
UNION ALL SELECT 'the guard trigger is on user_settings',
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_timeline_span_guard' AND tgrelid = 'public.user_settings'::regclass AND NOT tgisinternal)
UNION ALL SELECT 'a good span is accepted',
       public.timeline_span_problem('"this_week"') IS NULL AND public.timeline_span_problem('"this_month;hidden"') IS NULL
       AND public.timeline_span_problem('"custom:2026-10-10..2026-12-04"') IS NULL
UNION ALL SELECT 'a reversed range, an unknown preset, an impossible day and a non-text value are refused',
       public.timeline_span_problem('"custom:2026-12-04..2026-10-10"') IS NOT NULL AND public.timeline_span_problem('"last_year"') IS NOT NULL
       AND public.timeline_span_problem('"custom:2026-02-31..2026-03-04"') IS NOT NULL AND public.timeline_span_problem('42') IS NOT NULL
UNION ALL SELECT 'setting_problem takes a good span and refuses one longer than 64 characters',
       public.setting_problem('check', 'library.timeline_span', '"this_week"'::jsonb) IS NULL
       AND public.setting_problem('check', 'library.timeline_span', to_jsonb(repeat('x', 65))) IS NOT NULL;

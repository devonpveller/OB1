-- Revert init-timeline-span.sql (rwr-lib-timeline, slot 807).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-timeline-span.sql
-- Removes the key library.timeline_span, every person's stored span and tombstone, the guard trigger and its two functions.
-- Nothing else changes: the catalog is exactly as it was before slot 807 (the strip then starts on This week).
-- ORDER: put the PREVIOUS workbench-app image back FIRST, then this file, BEFORE revert-settings-defaults.sql / revert-settings-tags.sql
-- and revert-ui-state.sql (the row sits in section 'ui'). Take a pg_dump of public.user_settings first if any of it matters.
-- Idempotent: a second run changes nothing.
\set ON_ERROR_STOP on
BEGIN;
DROP TRIGGER IF EXISTS trg_timeline_span_guard ON public.user_settings;
DROP FUNCTION IF EXISTS public.trg_timeline_span_guard();
DROP FUNCTION IF EXISTS public.timeline_span_problem(JSONB);
DELETE FROM public.user_settings WHERE key = 'library.timeline_span';
DO $$ BEGIN
    IF to_regclass('public.user_setting_tombstones') IS NOT NULL THEN
        DELETE FROM public.user_setting_tombstones WHERE key = 'library.timeline_span';
    END IF;
END $$;
DELETE FROM public.settings_keys WHERE key = 'library.timeline_span';
COMMIT;
NOTIFY pgrst, 'reload schema';

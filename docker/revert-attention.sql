-- Revert init-attention.sql (research-workbench redesign, rwr-attention-api; slot 792).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-attention.sql
--
-- THIS DISCARDS every attention event, every "don't track" topic and every person's attention switch (they are
-- asked again): take a pg_dump first if any of it matters. Nothing else is touched. Put the previous workbench
-- image back FIRST: the new image reads these tables.
\set ON_ERROR_STOP on
BEGIN;

DROP TABLE IF EXISTS public.attention_events;
DROP TABLE IF EXISTS public.attention_untracked;
DROP TABLE IF EXISTS public.attention_prefs;
DROP FUNCTION IF EXISTS public.attention_events_append_only();

DELETE FROM public.contract_registry_entries WHERE registry IN ('attention_kinds', 'attention_states');
DELETE FROM public.contract_registries WHERE name IN ('attention_kinds', 'attention_states');

COMMIT;
NOTIFY pgrst, 'reload schema';

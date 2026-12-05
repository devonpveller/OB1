-- ============================================================
-- Revert of init-cleanup-suggestions.sql (rwr-cleanup-scan, slot 802): drops cleanup_suggestions and the two registries the slot added.
-- THIS DISCARDS every suggestion (a scan proposes them again). Nothing else is touched: no source, claim, dismissal or trail row.
-- Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-cleanup-suggestions.sql
-- Order: deploy the previous workbench image FIRST (it does not read this table), then this file.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS public.cleanup_suggestions;
DELETE FROM public.contract_registry_entries WHERE registry IN ('suggestion_kinds', 'suggestion_states');
DELETE FROM public.contract_registries WHERE name IN ('suggestion_kinds', 'suggestion_states');
COMMIT;
NOTIFY pgrst, 'reload schema';

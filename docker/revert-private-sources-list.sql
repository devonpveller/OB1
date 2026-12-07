-- ============================================================
-- Revert of init-private-sources-list.sql (research-workbench-redesign, rw-private-sources-list, slot 801).
-- Takes away exactly the one owner read function slot 801 added. Slot 801 changed no table, column, index, row or other
-- grant, so there is nothing to restore. Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-private-sources-list.sql
-- Order: after the workbench image that calls it is rolled back (the list route then answers an empty page - 42883 reads as
-- nothing, the fail-closed answer); no ordering against 440 / 480.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.private_sources_list_of(TEXT, TEXT, TIMESTAMPTZ, UUID, INT);
SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'private sources list: private_sources_list_of is gone'; END $$;
COMMIT;

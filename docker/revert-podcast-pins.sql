-- ============================================================
-- Revert of init-podcast-pins.sql (rwr-pod-pins-api, slot 810): drops podcast_pins (its indexes, policy, grants and comment go with it).
-- THIS DISCARDS every pin and every pin note. Nothing else is touched: no episode, request, source, claim or document row; the slot added no
-- registry row, function or role, so a pg_dump --schema-only of the database after this file is byte-identical to the one before the init.
-- Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-podcast-pins.sql
-- Order: deploy the previous workbench image FIRST (it does not read this table), then this file.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS public.podcast_pins;
COMMIT;
NOTIFY pgrst, 'reload schema';

-- ============================================================
-- Revert of init-handback-result.sql (rw-boundary-brainstorm, slot 798): drops the one function. It changed no existing
-- object, so nothing else is restored. Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-handback-result.sql
-- Order: put the previous research image back FIRST (it does not call the function), then this file.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.handback_result_visible(UUID, TEXT);
COMMIT;

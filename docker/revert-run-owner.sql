-- ============================================================
-- Revert of init-run-owner.sql (rw-research-run-steer): drops the two functions. It changed no existing object, so nothing
-- else is restored. Re-runnable.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-run-owner.sql
-- Order: deploy the previous workbench and research images FIRST (they do not call the functions), then this file.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.run_started_by(UUID, TEXT);
DROP FUNCTION IF EXISTS public.run_private_to_other(UUID, TEXT);
DROP FUNCTION IF EXISTS public.run_owned_by(UUID, TEXT);
COMMIT;

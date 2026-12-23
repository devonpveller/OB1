-- Revert init-flag-once.sql (research-workbench-redesign rw-flag-once; slot 823).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-flag-once.sql
--
-- Drops the unique partial index and nothing else. Flags that slot 823 withdrew while folding doubled open flags stay
-- withdrawn (a revert does not guess which ones to reopen). The running workbench server notices the missing index by
-- itself (within about 30 seconds) and flags as it did before slot 823.
\set ON_ERROR_STOP on
BEGIN;
DROP INDEX IF EXISTS public.uq_user_flags_one_open;
COMMIT;
NOTIFY pgrst, 'reload schema';

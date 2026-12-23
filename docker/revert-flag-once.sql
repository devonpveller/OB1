-- Revert init-flag-once.sql (research-workbench-redesign rw-flag-once; slot 823).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-flag-once.sql
--
-- WAY BACK, in this order: 1. this file (drop the index), 2. only then roll the workbench image back to the one before
-- rw-flag-once. The other way round (old server, index still there) turns a doubled press into a 500: the old insert has no
-- ON CONFLICT and the index refuses the second open flag. The new server needs nothing done when the index goes: it notices
-- within about 30 seconds and flags without the rule.
--
-- RUN IT WITH A LOCK TIMEOUT too: `docker exec -e PGOPTIONS='-c lock_timeout=5s' openbrain-db psql -X -v ON_ERROR_STOP=1 -U postgres -d openbrain
-- -f /tmp/revert-flag-once.sql` (docker cp the file in first). DROP INDEX waits for every open reader or writer of user_flags
-- (a running pg_dump counts) and everything on the table queues behind it meanwhile; a time-out changes nothing and can be repeated.
-- Flags the slot folded: see the header of init-flag-once.sql (their saved ids, and the UPDATE that reopens them after this file).
--
-- Drops the unique partial index and nothing else. Flags that slot 823 withdrew while folding doubled open flags stay
-- withdrawn (a revert does not guess which ones to reopen). The running workbench server notices the missing index by
-- itself (within about 30 seconds) and flags as it did before slot 823.
\set ON_ERROR_STOP on
BEGIN;
DROP INDEX IF EXISTS public.uq_user_flags_one_open;
COMMIT;
NOTIFY pgrst, 'reload schema';

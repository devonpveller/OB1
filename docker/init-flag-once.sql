-- ============================================================
-- Flag once (research-workbench-redesign rw-flag-once). SLOT 823 (compose mounts it as 823-init-flag-once.sql):
-- a FORWARD slot on slot 500 (init-flags.sql, whose file is applied live and is not edited).
--
-- The rule: a person has at most ONE OPEN flag on one item (owner_sub + item_kind + item_id). A withdrawn flag does not
-- count, so the item can be flagged again later and the history stays. The database holds the rule (a unique partial
-- index), so a double press, a second tab and an answer that came back late can never leave two open flags.
--
-- What this file does, and only this:
--   1. refuses (nothing changed) when slot 500's table is missing;
--   2. takes SHARE ROW EXCLUSIVE on user_flags for the length of the file, so no flag is made or changed between step 3
--      and step 4 (reads go on; the table is small and the lock is held for well under a second at 10,000 rows);
--   3. where one person holds several OPEN flags on one item, keeps the OLDEST open (created_at, then id) and WITHDRAWS
--      the others (state = 'withdrawn', updated_at = now()); nothing is deleted, no reason, note or place is changed,
--      and the numbers are printed as NOTICE lines (groups, flags withdrawn, open flags before and after);
--   4. creates uq_user_flags_one_open ON user_flags (owner_sub, item_kind, item_id) WHERE state = 'open'.
-- A flag changes nothing about the flagged item; no table of the shared knowledge is touched.
--
-- DEPLOY ORDER (found by the test of rw-flag-once, attempt 1): the NEW workbench image (the one that inserts with ON CONFLICT)
-- must be LIVE BEFORE this slot is applied. With this slot applied and the OLD workbench still running, the second equal
-- flag of a person hits the new index and the old insert answers 500 (a doubled press: one 201, the rest 500). The new server
-- works before the slot (it flags as it did, without the rule, and picks the index up within about 30 seconds, no restart).
-- So: 1. deploy the new workbench image, 2. apply this slot. The way back is the other way round: revert-flag-once.sql
-- (drop the index) FIRST, then roll the workbench image back.
--
-- RUN IT WITH A LOCK TIMEOUT: `docker exec -e PGOPTIONS='-c lock_timeout=5s' openbrain-db psql -X -v ON_ERROR_STOP=1 -U postgres -d openbrain
-- -f /tmp/init-flag-once.sql` (the file is copied in with docker cp first, never piped). The slot waits for every open write
-- transaction on user_flags, and while it waits new flags wait behind it; with the timeout it gives up with an error, the whole
-- transaction is rolled back (nothing changed) and it can simply be run again.
--
-- WHICH FLAGS THE SLOT FOLDED (only if rows are doubled; the table was empty on 2026-12-23): they are exactly the extra open flags,
-- and all of them share the ONE updated_at this run wrote (now() of the run). That tells them apart afterwards only until a row is
-- edited again, so SAVE THEIR IDS BEFORE THE SLOT RUNS (one line; the ids are the undo list, they carry no text):
--   docker exec openbrain-db psql -U postgres -d openbrain -X -A -t -c "SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY owner_sub, item_kind, item_id ORDER BY created_at, id) AS rn FROM public.user_flags WHERE state = 'open') x WHERE rn > 1" > folded-flag-ids.txt
-- To put them back (only AFTER revert-flag-once.sql has dropped the index, else the index refuses it):
--   UPDATE public.user_flags SET state = 'open' WHERE id IN (<the saved ids>);
--
-- Idempotent: a second run finds no doubled group, prints 0 / 0, and the CREATE INDEX IF NOT EXISTS changes nothing.
-- Works on an empty table (prints 0 / 0) and on one with doubled open flags. Fresh-volume and live end the same.
-- The live DB gets it by hand (docker cp the file, psql -f in the container, a fresh backup first; the new workbench image
-- FIRST, see DEPLOY ORDER above). The new workbench server finds out the index is missing from Postgres' own refusal and flags
-- as it did before, without the rule, and picks the rule up within about 30 seconds of the index being there, with no restart.
-- Revert: revert-flag-once.sql. Check: check-flag-once.sql.
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.user_flags') IS NULL THEN
    RAISE EXCEPTION 'init-flag-once (slot 823): public.user_flags is missing; apply slot 500 (init-flags.sql) first; nothing changed';
  END IF;
END $$;

LOCK TABLE public.user_flags IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  open_before bigint;
  open_after  bigint;
  withdrawn   bigint;
  grp         bigint;
BEGIN
  SELECT count(*) INTO open_before FROM public.user_flags WHERE state = 'open';
  WITH ranked AS (
    SELECT id,
           row_number() OVER (PARTITION BY owner_sub, item_kind, item_id ORDER BY created_at, id) AS rn
      FROM public.user_flags
     WHERE state = 'open'
  ), w AS (
    UPDATE public.user_flags f
       SET state = 'withdrawn', updated_at = now()
      FROM ranked r
     WHERE f.id = r.id AND r.rn > 1
    RETURNING f.owner_sub, f.item_kind, f.item_id
  )
  SELECT count(*), count(DISTINCT (owner_sub, item_kind, item_id)) INTO withdrawn, grp FROM w;
  SELECT count(*) INTO open_after FROM public.user_flags WHERE state = 'open';
  RAISE NOTICE 'flag-once: % person/item group(s) held more than one open flag; % extra open flag(s) withdrawn (none deleted); open flags before % after %',
    grp, withdrawn, open_before, open_after;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_flags_one_open
    ON public.user_flags (owner_sub, item_kind, item_id) WHERE state = 'open';

COMMIT;
NOTIFY pgrst, 'reload schema';

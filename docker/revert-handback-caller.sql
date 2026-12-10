-- ============================================================
-- Revert of init-handback-caller.sql (rw-brainstorm-gap-caller, slot 805): puts slot 420's handback_open back EXACTLY (the
-- definition saved by the init, with its comment; CREATE OR REPLACE keeps owner and EXECUTE), then drops the saved-copy table.
-- Re-runnable: with no saved copy (already reverted) it changes nothing. Refuses, changing nothing, if the saved copy is
-- missing while the 805 function is installed (restore slot 420's definition by re-running init-request-boundary.sql then).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-handback-caller.sql
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE r RECORD;
BEGIN
    IF to_regclass('public.research_handback_caller_saved') IS NOT NULL THEN
        FOR r IN SELECT fn, def, comment FROM public.research_handback_caller_saved ORDER BY fn LOOP
            EXECUTE r.def;
            EXECUTE format('COMMENT ON FUNCTION %s IS %L', r.fn, r.comment);
        END LOOP;
        DROP TABLE public.research_handback_caller_saved;
    ELSIF to_regprocedure('public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)') IS NOT NULL
      AND pg_get_functiondef('public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure) LIKE '%rw-brainstorm-gap-caller%' THEN
        RAISE EXCEPTION 'revert 805: the saved copy of slot 420''s handback_open is missing; re-run init-request-boundary.sql to restore it' USING ERRCODE = '55000';
    END IF;
END $$;
COMMIT;

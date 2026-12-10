-- ============================================================
-- A brainstorm's hand-back belongs to the caller that opened it (research-workbench-redesign rw-brainstorm-gap-caller; reviews
-- rw-boundary-brainstorm review 2 FU1). SLOT 805 (compose mounts it as 805-init-handback-caller.sql). It REPLACES one function,
-- public.handback_open, with the same signature, SECURITY DEFINER, pinned search_path and EXECUTE as slot 420 gave it; slot
-- 420's file is untouched. It creates no table of the service's and grants nothing.
--
-- THE HOLE (420): when an open row (pending / queued) of the same inlet_kind + inlet_id + purpose exists, handback_open
-- UPDATEs it for ANY caller: deliver (the channel and thread the refinery posts the result into), owner_sub, job_id, state and
-- verdict. A second caller that knows a brainstorm-gap inlet id could redirect another caller's finished result to its own
-- thread and take over its owner.
--
-- THE RULE (purpose 'brainstorm-gap' only; every other purpose runs the 420 statements unchanged):
--   * the opener names itself in p_deliver ->> 'caller' (the research service's door stamps it from the key's name, never the
--     caller's word; slot 798 already compares it). No caller, a blank one, or one that is not a JSON string: refused, for an
--     open and for a re-open, in every state.
--   * a re-open of an open row whose stored deliver ->> 'caller' is not EXACTLY the opener's (case-sensitive, no prefix, no
--     trimming; a stored blank is nobody's) is refused, and nothing is written: owner_sub, deliver, job_id, state, verdict,
--     updated_at all stay. The caller that opened the row re-opens it as before.
--   * the refusal is a fixed error (SQLSTATE RW805, text 'handback_open: not available') that names no owner, channel, thread,
--     caller or row; the research service's door turns it into its own fixed answer.
--   The binding is the caller NAME: every holder of one key is one caller (the refinery's key is MCP_ACCESS_KEY, 'shared-key').
--   Giving the refinery its own research key (RESEARCH_CALLERS entry + its env) makes the binding strict for it: a deploy step.
--
-- The definition this file replaces is saved ONCE in public.research_handback_caller_saved (as slot 580 does) so the revert
-- restores it byte-identically. Re-run this file after any re-run of slot 420 (which re-creates the old function).
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-handback-caller.sql
-- Refused (nothing changed) unless slots 420 and 798 are applied. Idempotent. One transaction, lock_timeout 10s. Live: psql -f
-- AFTER 420 and 798, a fresh DB backup first (it replaces one function and creates one small private table: no rehearsal on a
-- live-size restore is needed). Revert: revert-handback-caller.sql. Check: check-handback-caller.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regprocedure('public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)') IS NULL
       OR to_regclass('public.research_handbacks') IS NULL THEN
        RAISE EXCEPTION 'handback caller: slot 420 (init-request-boundary.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regprocedure('public.handback_result_visible(uuid,text)') IS NULL THEN
        RAISE EXCEPTION 'handback caller: slot 798 (init-handback-result.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

-- ── archive first: the definition this file replaces, as the database holds it (once; a re-run keeps the copy) ──
CREATE TABLE IF NOT EXISTS public.research_handback_caller_saved (
    fn       TEXT PRIMARY KEY,
    def      TEXT NOT NULL,
    comment  TEXT,
    saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.research_handback_caller_saved ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.research_handback_caller_saved FROM PUBLIC;
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT DISTINCT ro.rolname AS grantee
               FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE c.oid = 'public.research_handback_caller_saved'::regclass AND NOT ro.rolsuper AND ro.oid <> c.relowner
    LOOP
        EXECUTE format('REVOKE ALL ON public.research_handback_caller_saved FROM %I', r.grantee);
    END LOOP;
END $$;
-- not when the installed function is already this file's (the saved copy was lost): never save our own text as "the old one"
INSERT INTO public.research_handback_caller_saved (fn, def, comment)
SELECT 'public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)',
       pg_get_functiondef('public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure),
       obj_description('public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure, 'pg_proc')
 WHERE pg_get_functiondef('public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure) NOT LIKE '%rw-brainstorm-gap-caller%'
ON CONFLICT (fn) DO NOTHING;

-- ── the replacement: 420's body, plus the brainstorm-gap caller rule ──
CREATE OR REPLACE FUNCTION public.handback_open(
    p_owner_sub TEXT, p_inlet_kind TEXT, p_inlet_id TEXT, p_inlet_revision INT, p_purpose TEXT, p_job_id UUID,
    p_state TEXT, p_verdict JSONB, p_owner_view JSONB, p_deliver JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_id UUID; v_caller TEXT; v_stored TEXT;
BEGIN
    IF p_state NOT IN ('pending', 'queued', 'refused', 'awaiting_owner') THEN
        RAISE EXCEPTION 'handback_open: state % is not an opening state', p_state USING ERRCODE = '22023';
    END IF;
    IF p_job_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.research_jobs j WHERE j.id = p_job_id AND j.request_kind = 'derived') THEN
        RAISE EXCEPTION 'handback_open: a hand-back names a derived job only' USING ERRCODE = '22023';
    END IF;
    -- rw-brainstorm-gap-caller (slot 805): a brainstorm hand-back is opened, re-opened and delivered by one caller
    IF p_purpose = 'brainstorm-gap' THEN
        IF p_deliver IS NULL OR jsonb_typeof(p_deliver) <> 'object' OR jsonb_typeof(p_deliver -> 'caller') IS DISTINCT FROM 'string' THEN
            RAISE EXCEPTION 'handback_open: not available' USING ERRCODE = 'RW805';
        END IF;
        v_caller := p_deliver ->> 'caller';
        IF btrim(v_caller) = '' THEN
            RAISE EXCEPTION 'handback_open: not available' USING ERRCODE = 'RW805';
        END IF;
    END IF;
    IF p_state IN ('pending', 'queued') THEN
        SELECT h.id, h.deliver ->> 'caller' INTO v_id, v_stored FROM public.research_handbacks h
         WHERE h.inlet_kind = p_inlet_kind AND h.inlet_id = p_inlet_id AND h.purpose = p_purpose AND h.state IN ('pending', 'queued')
         FOR UPDATE;
        IF v_id IS NOT NULL AND p_purpose = 'brainstorm-gap' AND v_stored IS DISTINCT FROM v_caller THEN
            RAISE EXCEPTION 'handback_open: not available' USING ERRCODE = 'RW805';
        END IF;
    END IF;
    IF v_id IS NULL THEN
        INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, inlet_revision, purpose, job_id, state, verdict, owner_view, deliver)
        VALUES (p_owner_sub, p_inlet_kind, p_inlet_id, p_inlet_revision, p_purpose, p_job_id, p_state,
                coalesce(p_verdict, '{}'::jsonb), p_owner_view, coalesce(p_deliver, '{}'::jsonb))
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.research_handbacks
           SET inlet_revision = p_inlet_revision, job_id = coalesce(p_job_id, job_id), state = p_state,
               verdict = coalesce(p_verdict, verdict), owner_view = p_owner_view, deliver = coalesce(p_deliver, deliver),
               owner_sub = p_owner_sub, updated_at = now()
         WHERE id = v_id;
    END IF;
    RETURN v_id;
END;
$$;
COMMENT ON FUNCTION public.handback_open(TEXT, TEXT, TEXT, INT, TEXT, UUID, TEXT, JSONB, JSONB, JSONB) IS
    'rw-brainstorm-gap-caller (slot 805): slot 420''s handback_open; a brainstorm-gap hand-back is opened and re-opened only by the caller that first opened it (deliver.caller, exact), else RW805 and nothing changes.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'handback caller: handback_open binds brainstorm-gap to its opening caller (signature, SECURITY DEFINER, search_path and EXECUTE unchanged)'; END $$;
COMMIT;

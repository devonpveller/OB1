-- ============================================================
-- Attention tracking (research-workbench redesign, rwr-attention-api; plan 02-BUILD-PLAN.md phase 8; Q7).
--
-- What this file adds, and only this:
--   attention_prefs      one row per person who has been ASKED: state on | paused | off (no row = never asked = off).
--   attention_untracked  topics a person said "don't track" for.
--   attention_events     the append-only event table: owner, topic (a short slug, never text), kind, count, at.
--   attention_kinds / attention_states   registries (D18, never a closed list in a schema).
--
-- Private by construction: owner_sub is the identity seam's subject_sub, never caller-supplied; no shared view,
-- function or trail reads these tables and no model call does. There is NO free-text column: topic is a slug
-- (CHECK, at most 80 characters of [a-z0-9_.:-]), kind a short key, count a small integer. The text of a private
-- source or of anything the person typed has nowhere to go. attention_events has no UPDATE right and a trigger
-- refuses one (append-only); rows leave only by the person's Clear history or the 12-week retention job.
--
-- Idempotent (IF NOT EXISTS / ON CONFLICT DO NOTHING / CREATE OR REPLACE). Fresh-volume slot 792 (assigned by the
-- coordinator; fresh-volume: runs after 480, which creates ob_workbench); live: a fresh DB backup, psql -f AFTER 480,
-- BEFORE the new workbench image; check: check-attention.sql (read-only); revert: put the previous workbench image
-- back FIRST, then revert-attention.sql (discards every attention row and preference).
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'attention: slot 480 (init-owner-private-view.sql, the ob_workbench role) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

INSERT INTO public.contract_registries (name, owner, description) VALUES
    ('attention_kinds',  'rwr-attention-api', 'what attention tracking counts, per topic'),
    ('attention_states', 'rwr-attention-api', 'a person''s attention tracking switch')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.contract_registry_entries (registry, key, label, definition) VALUES
    ('attention_kinds', 'open',     'opens',       '{"unit":"times a topic was opened"}'),
    ('attention_kinds', 'minutes',  'minutes',     '{"unit":"minutes spent on a topic"}'),
    ('attention_kinds', 'cite',     'cites',       '{"unit":"times something from a topic was cited"}'),
    ('attention_kinds', 'search',   'searches',    '{"unit":"searches within a topic"}'),
    ('attention_kinds', 'research', 'research',    '{"unit":"research runs started on a topic"}'),
    ('attention_kinds', 'discuss',  'discussion',  '{"unit":"discussions about a topic"}'),
    ('attention_kinds', 'save',     'saves',       '{"unit":"items from a topic saved"}'),
    ('attention_states', 'off',     'off',         '{}'),
    ('attention_states', 'on',      'on',          '{}'),
    ('attention_states', 'paused',  'paused',      '{}')
ON CONFLICT (registry, key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.attention_prefs (
    owner_sub   TEXT PRIMARY KEY,
    state       TEXT NOT NULL DEFAULT 'off',          -- registry attention_states
    asked_at    TIMESTAMPTZ NOT NULL DEFAULT now(),   -- the one time the question was answered
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT attention_prefs_state_ck CHECK (state ~ '^[a-z_]{1,16}$')
);

CREATE TABLE IF NOT EXISTS public.attention_untracked (
    owner_sub   TEXT NOT NULL,
    topic       TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_sub, topic),
    CONSTRAINT attention_untracked_topic_ck CHECK (topic ~ '^[a-z0-9][a-z0-9_.:-]{0,79}$')
);

CREATE TABLE IF NOT EXISTS public.attention_events (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_sub   TEXT NOT NULL,
    topic       TEXT NOT NULL,                        -- a reference (slug) to a topic, never text
    kind        TEXT NOT NULL,                        -- registry attention_kinds
    count       INTEGER NOT NULL DEFAULT 1,
    at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT attention_events_topic_ck CHECK (topic ~ '^[a-z0-9][a-z0-9_.:-]{0,79}$'),
    CONSTRAINT attention_events_kind_ck  CHECK (kind ~ '^[a-z_]{1,16}$'),
    CONSTRAINT attention_events_count_ck CHECK (count BETWEEN 1 AND 1440)
);
CREATE INDEX IF NOT EXISTS idx_attention_events_owner ON public.attention_events (owner_sub, at DESC);
CREATE INDEX IF NOT EXISTS idx_attention_events_at ON public.attention_events (at);

CREATE OR REPLACE FUNCTION public.attention_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'attention_events is append-only' USING ERRCODE = '55000';
END $$;
DROP TRIGGER IF EXISTS attention_events_no_update ON public.attention_events;
CREATE TRIGGER attention_events_no_update BEFORE UPDATE ON public.attention_events
    FOR EACH ROW EXECUTE FUNCTION public.attention_events_append_only();

-- ── RLS + grants (the slot 500 shape; ob_workbench is the workbench's own login role) ──
DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['attention_prefs', 'attention_untracked', 'attention_events'] LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_service_role_all', t);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t || '_service_role_all', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_ob_workbench_all', t);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO ob_workbench USING (true) WITH CHECK (true)', t || '_ob_workbench_all', t);
        -- init-grants.sql's default privileges give every new table ALL; a GRANT only adds, so take it back first.
        EXECUTE format('REVOKE ALL ON public.%I FROM service_role, ob_workbench', t);
    END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON public.attention_prefs TO service_role, ob_workbench;
GRANT SELECT, INSERT, DELETE ON public.attention_untracked TO service_role, ob_workbench;
GRANT SELECT, INSERT, DELETE ON public.attention_events TO service_role, ob_workbench;   -- no UPDATE: append-only

COMMIT;
NOTIFY pgrst, 'reload schema';

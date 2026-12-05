-- ============================================================
-- Cleanup suggestions (research-workbench redesign, rwr-cleanup-scan; plan 02-BUILD-PLAN.md phase 5). Slot 802.
--
-- What this file adds, and only this:
--   cleanup_suggestions   what the nightly scan (and "Scan again") PROPOSES to one person: a duplicate source, a near-duplicate
--                         claim, an orphan source, a dead link, a source below the bar, an empty topic. A proposal only: nothing
--                         in this table changes any other table, and no scan writes anywhere else.
--                           owner_sub   the identity seam's subject_sub of the person the scan ran for. Every read and every write
--                                       filters by it; another person's row is never selected, counted or updated.
--                           kind / state  registry values (suggestion_kinds / suggestion_states, D18: never a closed list).
--                                       'watching' = a dead-link candidate with fewer than three failed checks in the week (not shown).
--                           key         the scan's stable name for the thing, also the ref a dismissal (slot 710, kind 'suggestion')
--                                       carries. One OPEN or WATCHING row per (owner, kind, key): a second scan never duplicates it.
--                           subjects    [{kind: source|private_item|claim|topic, id}] - re-checked on every read (a subject that has
--                                       since been hidden, erased or removed drops the suggestion out; nothing stored is served as is).
--                           has_private true when a subject is the owner's own private material (an "only me" item, a private-report claim).
--                           preview / dependence / evidence   what the person sees: a short preview, the connection counts (the
--                                       caller's scoped view, as the cleanup doors give them) and the scan's own facts (distance, checks).
--   suggestion_kinds / suggestion_states   the registries.
--
-- ob_workbench ALONE reads or writes the table (slot 480's role; RLS enabled and FORCED, one policy; init-grants.sql's default
-- privileges hand a new table to service_role, so every other right is taken back, as slot 794 does). No DELETE: a suggestion that
-- stops being true is marked 'resolved', never removed. Needs slot 480 (the role) and slot 710 (the dismissal kind).
--
-- Idempotent. Fresh-volume slot 802; the live DB gets it by hand (a fresh DB backup, psql -f BEFORE the new workbench image, then
-- check-cleanup-suggestions.sql). Revert: revert-cleanup-suggestions.sql (discards every suggestion; put the previous image back first).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'cleanup suggestions: slot 480 (init-owner-private-view.sql, the ob_workbench role) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.contract_registries WHERE name = 'dismissal_kinds') THEN
        RAISE EXCEPTION 'cleanup suggestions: slot 710 (init-cleanup-dismissals.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

INSERT INTO public.contract_registries (name, owner, description) VALUES
    ('suggestion_kinds',  'rwr-cleanup-scan', 'what the cleanup scan can propose'),
    ('suggestion_states', 'rwr-cleanup-scan', 'where a cleanup suggestion stands')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.contract_registry_entries (registry, key, label, definition) VALUES
    ('suggestion_kinds', 'duplicate_source',       'duplicate source',       '{"rule":"the same normalised address, or the same text, as another source"}'),
    ('suggestion_kinds', 'near_duplicate_claim',   'near-duplicate claim',   '{"rule":"two claims whose embeddings are closer than the threshold and that share a source"}'),
    ('suggestion_kinds', 'orphan_source',          'orphan source',          '{"rule":"no claim, document, idea or podcast uses it (as the caller sees it)"}'),
    ('suggestion_kinds', 'dead_link',              'dead link',              '{"rule":"three failed checks through the search gateway in a week"}'),
    ('suggestion_kinds', 'below_the_bar',          'below the bar',          '{"rule":"a credibility re-score under the floor"}'),
    ('suggestion_kinds', 'empty_topic',            'empty topic',            '{"rule":"a topic with no source, claim or page"}'),
    ('suggestion_states', 'watching', 'watching', '{"shown":false}'),
    ('suggestion_states', 'open',     'open',     '{"shown":true}'),
    ('suggestion_states', 'resolved', 'resolved', '{"shown":false}')
ON CONFLICT (registry, key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.cleanup_suggestions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_sub     TEXT NOT NULL CHECK (owner_sub <> ''),
    kind          TEXT NOT NULL,                       -- registry suggestion_kinds
    key           TEXT NOT NULL CHECK (key <> ''),     -- the scan's stable name; also the dismissal ref
    state         TEXT NOT NULL DEFAULT 'open',        -- registry suggestion_states
    subjects      JSONB NOT NULL DEFAULT '[]'::jsonb,
    has_private   BOOLEAN NOT NULL DEFAULT false,
    preview       JSONB NOT NULL DEFAULT '{}'::jsonb,
    dependence    JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence      JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at   TIMESTAMPTZ,
    CONSTRAINT cleanup_suggestions_subjects_array CHECK (jsonb_typeof(subjects) = 'array')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cleanup_suggestions_live ON public.cleanup_suggestions (owner_sub, kind, key) WHERE state IN ('open', 'watching');
CREATE INDEX IF NOT EXISTS idx_cleanup_suggestions_owner ON public.cleanup_suggestions (owner_sub, state, first_seen_at DESC);

ALTER TABLE public.cleanup_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cleanup_suggestions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cleanup_suggestions_workbench ON public.cleanup_suggestions;
CREATE POLICY cleanup_suggestions_workbench ON public.cleanup_suggestions FOR ALL TO ob_workbench USING (true) WITH CHECK (true);

DO $$
DECLARE r RECORD;
BEGIN
    REVOKE ALL ON public.cleanup_suggestions FROM PUBLIC;
    FOR r IN SELECT DISTINCT ro.rolname AS grantee
               FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE c.oid = 'public.cleanup_suggestions'::regclass
                AND NOT ro.rolsuper AND ro.oid <> c.relowner AND ro.rolname <> 'ob_workbench' LOOP
        EXECUTE format('REVOKE ALL ON public.cleanup_suggestions FROM %I', r.grantee);
    END LOOP;
    GRANT SELECT, INSERT, UPDATE ON public.cleanup_suggestions TO ob_workbench;
END $$;
COMMENT ON TABLE public.cleanup_suggestions IS
  'rwr-cleanup-scan (slot 802): what the cleanup scan proposes to one person (owner_sub). Proposals only; no other table is written by a scan. ob_workbench only.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'cleanup suggestions: cleanup_suggestions is in place (ob_workbench alone; RLS forced)'; END $$;
COMMIT;
NOTIFY pgrst, 'reload schema';

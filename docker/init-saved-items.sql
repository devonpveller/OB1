-- ============================================================
-- Saved items: the reading list and favourites (research-workbench-redesign rwr-saved; plan 02-BUILD-PLAN.md phase 2). Slot 791.
--
-- What this file adds, and only this:
--   saved_items   one row per thing a person keeps: a source, a claim or a reference, saved either for reading (kind
--                 'reading': it has a read_at, empty until the person marks it read) or as a favourite (kind 'favourite').
--                 owner_sub is the identity seam's subject_sub, never caller-supplied. The row holds a REFERENCE (the item's
--                 kind and id) and nothing else of the item: no title, no text, no topic is copied here, so a private
--                 source or a claim from a private report puts none of its words in this table or any shared surface.
--                 A saved item never drops off: nothing in the database expires, trims or evicts a row (Recently viewed
--                 is a different list, kept in the account's settings).
--   two registries (D18, never a closed list in a schema): saved_kinds (reading | favourite) and
--                 saved_item_kinds (source | claim | reference).
--
-- A saved item changes NOTHING about the item: no shared table is touched, no trigger is placed on one, and the item_id is
-- NOT checked here against any shared table (the route checks the caller may see it, and a later read shows the item's
-- current state, e.g. hidden or erased, instead of removing the row). One row per person, kind and item (UNIQUE): saving
-- the same thing twice is the same row. Another person never sees, counts or deletes a row of yours: every statement is
-- keyed by owner_sub. The role the workbench connects as may read, insert and delete rows and set read_at, and nothing else
-- (no UPDATE of any other column, no TRUNCATE).
--
-- Idempotent (IF NOT EXISTS / ON CONFLICT DO NOTHING); re-running it changes nothing. Fresh-volume slot 791 (assigned by
-- the coordinator); the live DB gets it by hand (a fresh DB backup first, psql -f BEFORE the new workbench image).
-- Revert: revert-saved-items.sql (put the previous workbench image back FIRST).
-- ============================================================

INSERT INTO public.contract_registries (name, owner, description) VALUES
    ('saved_kinds',      'rwr-saved', 'why a person saved an item: to read later (reading) or to keep it close (favourite)'),
    ('saved_item_kinds', 'rwr-saved', 'what can be saved: a source, a claim or a reference')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.contract_registry_entries (registry, key, label, definition) VALUES
    ('saved_kinds', 'reading',   'reading list', '{"meaning":"saved to read later; has a read mark"}'),
    ('saved_kinds', 'favourite', 'favourite',    '{"meaning":"kept close, grouped by topic"}'),
    ('saved_item_kinds', 'source',    'a source',    '{}'),
    ('saved_item_kinds', 'claim',     'a claim',     '{}'),
    ('saved_item_kinds', 'reference', 'a reference', '{}')
ON CONFLICT (registry, key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.saved_items (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_sub   TEXT NOT NULL,
    item_kind   TEXT NOT NULL,                  -- registry saved_item_kinds
    item_id     UUID NOT NULL,                  -- the source / claim / reference record id: a reference, never a copy of anything
    kind        TEXT NOT NULL,                  -- registry saved_kinds
    read_at     TIMESTAMPTZ,                    -- NULL = unread; only a 'reading' row is ever marked
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (owner_sub, kind, item_kind, item_id)
);
CREATE INDEX IF NOT EXISTS idx_saved_items_owner ON public.saved_items (owner_sub, kind, created_at DESC);

ALTER TABLE public.saved_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS saved_items_service_role_all ON public.saved_items;
CREATE POLICY saved_items_service_role_all ON public.saved_items FOR ALL TO service_role USING (true) WITH CHECK (true);
-- init-grants.sql's ALTER DEFAULT PRIVILEGES hands every new table GRANT ALL to service_role, and a GRANT only adds:
-- take back what a saved item never needs (only read_at ever changes; TRUNCATE is not RLS-filterable).
REVOKE ALL ON public.saved_items FROM service_role;
GRANT SELECT, INSERT, DELETE ON public.saved_items TO service_role;
GRANT UPDATE (read_at) ON public.saved_items TO service_role;

NOTIFY pgrst, 'reload schema';

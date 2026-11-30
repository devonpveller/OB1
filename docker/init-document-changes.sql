-- ============================================================
-- Proposed changes to a user document (research-workbench redesign, rwr-doc-changes-api; plan 02-BUILD-PLAN.md phase 1).
--
-- What this file adds, and only this:
--   document_changes       one row per change someone (chat, research, Refine) proposed to ONE of a person's documents:
--                          the document's vault path, a title, where it came from (origin_kind + origin_ref, and
--                          origin_class local | cloud: a change a cloud model wrote stays marked cloud, it is never
--                          rewritten), its state (open | merged | discarded), the version the proposal was written
--                          against (base_version) and the text's sha256 (base_hash). A change is never deleted by the
--                          app: discard and merge close it and it stays readable for History.
--   document_change_parts  the change split into parts (hunks of lines against the base text): where each starts, the
--                          lines it replaces (old_text), the lines it puts there (new_text), up to three lines of
--                          context either side (so a part can be found again in a text that has moved on), the
--                          person's decision (undecided | accepted | rejected | sent_back) and an optional comment.
--
-- A change and its parts are the owner's own context (07-MULTI-USER): owner_sub is the identity seam's subject_sub and
-- actor_sub who acted (an admin while impersonating); neither is ever caller-supplied. Every part row carries owner_sub as
-- well, so each statement filters by it and no row is reached through its parent alone. No shared view, function, trail or
-- search reads either table, and nothing here touches another table, except that merging a change that removes a citation
-- adds the citation to the document's "to place" queue (document_pending_refs, slot 630) through the app.
--
-- The change follows its document by the database: path is a FOREIGN KEY to the document's listing record
-- (user_document_listings.path) with ON UPDATE CASCADE ON DELETE CASCADE, as slot 630's queue does. A move, a trash and a
-- restore carry the changes with the document in the same statement; delete forever, empty trash and the nightly removal
-- delete the listing row and the changes go with it (parts follow their change by ON DELETE CASCADE).
--
-- Roles: depends on service_role and ob_workbench (slot 480) and on the listing table (slot 270) and on nothing else.
-- Rights: document_changes SELECT, INSERT and UPDATE of only (state, closed_at, merged_version, merged_hash);
-- document_change_parts SELECT, INSERT and UPDATE of only (decision, comment, decided_at). No DELETE and no other column
-- is ever updated by the app. Every other direct grant (PUBLIC, the schema default privileges) is taken back first. RLS on,
-- one service_role policy each.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-document-changes.sql
-- Refused (nothing changed) unless the listing table, service_role and ob_workbench exist. Idempotent: a second run has
-- nothing to do. One transaction, lock_timeout 10s. Fresh-volume slot 790; the live DB gets it by hand (psql -f, BEFORE
-- the new workbench image, a fresh DB backup first). Revert: revert-document-changes.sql. Check: check-document-changes.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;

DO $$
BEGIN
    IF to_regclass('public.user_document_listings') IS NULL THEN
        RAISE EXCEPTION 'document changes: the document listing table (slot 270) must exist first' USING ERRCODE = '55000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        RAISE EXCEPTION 'document changes: the service_role role must exist first' USING ERRCODE = '55000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'document changes: slot 480 (init-owner-private-view.sql, the ob_workbench role) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.document_changes (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_sub      TEXT NOT NULL,                  -- whose change it is: the identity seam's subject_sub
    actor_sub      TEXT NOT NULL,                  -- who acted (an admin while impersonating)
    path           TEXT NOT NULL REFERENCES public.user_document_listings (path) ON UPDATE CASCADE ON DELETE CASCADE,
    title          TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
    origin_kind    TEXT NOT NULL CHECK (origin_kind ~ '^[a-z][a-z0-9_.:-]{0,31}$'),   -- chat | research | refine | ... (a label, not an enum)
    origin_ref     TEXT NOT NULL DEFAULT '' CHECK (char_length(origin_ref) <= 200),   -- the chat, run or preview it came from
    origin_class   TEXT NOT NULL DEFAULT 'local' CHECK (origin_class IN ('local', 'cloud')),
    state          TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'merged', 'discarded')),
    base_version   INTEGER CHECK (base_version IS NULL OR base_version >= 1),      -- the version the proposal was written against
    base_hash      TEXT NOT NULL CHECK (base_hash ~ '^[0-9a-f]{64}$'),             -- sha256 of that text
    part_count     INTEGER NOT NULL CHECK (part_count BETWEEN 1 AND 500),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at      TIMESTAMPTZ,                    -- when it was merged or discarded
    merged_version INTEGER CHECK (merged_version IS NULL OR merged_version >= 1),
    merged_hash    TEXT CHECK (merged_hash IS NULL OR merged_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT document_changes_closed_shape CHECK (
        (state = 'open' AND closed_at IS NULL AND merged_version IS NULL AND merged_hash IS NULL)
        OR (state = 'merged' AND closed_at IS NOT NULL AND merged_version IS NOT NULL AND merged_hash IS NOT NULL)
        OR (state = 'discarded' AND closed_at IS NOT NULL AND merged_version IS NULL AND merged_hash IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_document_changes_doc ON public.document_changes (owner_sub, path, created_at, id);
CREATE INDEX IF NOT EXISTS idx_document_changes_path ON public.document_changes (path);

CREATE TABLE IF NOT EXISTS public.document_change_parts (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    change_id   UUID NOT NULL REFERENCES public.document_changes (id) ON DELETE CASCADE,
    owner_sub   TEXT NOT NULL,                     -- the change's owner (every statement filters by it)
    idx         INTEGER NOT NULL CHECK (idx >= 0), -- the part's order in the text
    base_start  INTEGER NOT NULL CHECK (base_start >= 0),   -- first line of the part in the base text (0-based)
    old_text    TEXT NOT NULL DEFAULT '',          -- the lines the part replaces ('' = a pure insertion)
    new_text    TEXT NOT NULL DEFAULT '',          -- the lines it puts there ('' = a pure deletion)
    ctx_before  TEXT NOT NULL DEFAULT '',          -- up to three lines before it in the base text
    ctx_after   TEXT NOT NULL DEFAULT '',          -- up to three lines after it in the base text
    decision    TEXT NOT NULL DEFAULT 'undecided' CHECK (decision IN ('undecided', 'accepted', 'rejected', 'sent_back')),
    comment     TEXT NOT NULL DEFAULT '' CHECK (char_length(comment) <= 2000),
    decided_at  TIMESTAMPTZ,
    CONSTRAINT document_change_parts_nonempty CHECK (old_text <> '' OR new_text <> ''),
    CONSTRAINT document_change_parts_order UNIQUE (change_id, idx)
);
CREATE INDEX IF NOT EXISTS idx_document_change_parts_owner ON public.document_change_parts (owner_sub, change_id, idx);

-- -- RLS + grants (the P0 shape, then exactly what the app needs) -------------------------------------------
ALTER TABLE public.document_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_change_parts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS document_changes_service_role_all ON public.document_changes;
CREATE POLICY document_changes_service_role_all ON public.document_changes FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS document_change_parts_service_role_all ON public.document_change_parts;
CREATE POLICY document_change_parts_service_role_all ON public.document_change_parts FOR ALL TO service_role USING (true) WITH CHECK (true);

-- The schema's default privileges (init-grants.sql) hand every new table ALL to service_role: take every direct grant back
-- first (PUBLIC, service_role, any other role; revoking on a table also revokes its column privileges), then grant exactly
-- what the app needs. Re-running converges to the same ACL.
REVOKE ALL ON public.document_changes FROM PUBLIC;
REVOKE ALL ON public.document_change_parts FROM PUBLIC;
DO $$
DECLARE r RECORD;
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['document_changes', 'document_change_parts'] LOOP
        FOR r IN SELECT DISTINCT ro.rolname AS grantee
                   FROM pg_class cl, aclexplode(cl.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
                  WHERE cl.oid = ('public.' || t)::regclass AND NOT ro.rolsuper AND ro.oid <> cl.relowner
        LOOP
            EXECUTE format('REVOKE ALL ON public.%I FROM %I', t, r.grantee);
        END LOOP;
    END LOOP;
END $$;
GRANT SELECT, INSERT ON public.document_changes TO service_role;
GRANT UPDATE (state, closed_at, merged_version, merged_hash) ON public.document_changes TO service_role;
GRANT SELECT, INSERT ON public.document_change_parts TO service_role;
GRANT UPDATE (decision, comment, decided_at) ON public.document_change_parts TO service_role;

COMMENT ON TABLE public.document_changes IS
  'rwr-doc-changes-api (slot 790): a proposed change to one of a person''s own documents (state open | merged | discarded; never deleted by the app). Per user; follows its document by FK (path ON UPDATE/DELETE CASCADE).';
COMMENT ON TABLE public.document_change_parts IS
  'rwr-doc-changes-api (slot 790): the parts (line hunks) of a proposed change and the person''s decision on each. Per user; follows its change by FK.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'document changes: document_changes and document_change_parts are in place (SELECT, INSERT and column-limited UPDATE to service_role; they follow their document by FK)'; END $$;
COMMIT;
NOTIFY pgrst, 'reload schema';

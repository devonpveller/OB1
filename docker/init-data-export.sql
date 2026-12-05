-- ============================================================
-- Data export: "export everything that is mine as a zip" (research-workbench-redesign rwr-data-export). Slot 793.
--
-- What this file adds, and only this:
--   data_export_jobs   one row per export a person asked for: owner_sub (the identity seam's subject, never caller-supplied),
--                      scope (registry data_export_scopes), format (registry data_export_formats), state, when it was asked,
--                      when it is ready and when it expires. It holds NO content: the zip is in data_export_files.
--   data_export_files  the zip's bytes, one row per ready job (ON DELETE CASCADE). Gone the moment the job expires: the expiry
--                      sweep deletes the row, so "expired" means the bytes are not here any more, not just hidden.
--   two registries (D18, never a closed list in a schema): data_export_scopes (all | private | shared) and
--                      data_export_formats (markdown_json | csl_json).
--   data_export_private_sources(p_sub, p_after, p_limit)
--                      the subject's own private (inlet) sources WITH their text, paged. SECURITY DEFINER, executable by
--                      ob_workbench ALONE (slot 480's rule: the owner-argument functions are never executable by the ten services
--                      that log in as ob_app_memory). Answers nothing unless the subject is usable (slot 480's
--                      owner_private_subject_ok) and every row is filtered on ITS OWN inlet_owner_sub. Slot 480's reads search; an export
--                      has to list, so this is the one read added.
--
-- Another person never sees, counts, lists or downloads a row of yours: every statement over the two tables is keyed by owner_sub.
-- ONLY the role the workbench connects as (ob_workbench) can touch the two tables at all: it may read, insert and delete rows and set the
-- job's progress columns, and nothing else (no TRUNCATE, no UPDATE of owner_sub / scope / format / created_at). The shared service login
-- (ob_app_memory, via service_role) has no right on them.
--
-- Idempotent (IF NOT EXISTS / ON CONFLICT DO NOTHING / CREATE OR REPLACE); re-running it changes nothing. Refused (nothing changed)
-- unless slot 480 (owner_private_subject_ok) is applied. Fresh-volume slot 793 (assigned by the coordinator); the live DB gets it
-- by hand (a fresh DB backup first, psql -f BEFORE the new workbench image, after 480).
-- Revert: revert-data-export.sql (put the previous workbench image back FIRST). Check: check-data-export.sql (read-only).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regprocedure('public.owner_private_subject_ok(text)') IS NULL OR to_regclass('public.inlet_private_sources') IS NULL THEN
        RAISE EXCEPTION 'data export: slot 480 (init-owner-private-view.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

INSERT INTO public.contract_registries (name, owner, description) VALUES
    ('data_export_scopes',  'rwr-data-export', 'which of a person''s own data an export holds: all of it, only what is private, or only what they added that is shared'),
    ('data_export_formats', 'rwr-data-export', 'what an export is made of: Markdown + JSON of everything, or CSL JSON references only')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.contract_registry_entries (registry, key, label, definition) VALUES
    ('data_export_scopes', 'all',     'all mine',                 '{"meaning":"every kind of data that is yours"}'),
    ('data_export_scopes', 'private', 'only what is private',     '{"meaning":"what only you can see; nothing you added to the shared library"}'),
    ('data_export_scopes', 'shared',  'what I added that is shared', '{"meaning":"the sources you added that now sit in the shared library"}'),
    ('data_export_formats', 'markdown_json', 'Markdown and JSON',  '{"ext":"zip"}'),
    ('data_export_formats', 'csl_json',      'CSL JSON references only', '{"ext":"zip"}')
ON CONFLICT (registry, key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.data_export_jobs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_sub     TEXT NOT NULL CHECK (btrim(owner_sub) <> ''),
    scope         TEXT NOT NULL,                 -- registry data_export_scopes
    format        TEXT NOT NULL,                 -- registry data_export_formats
    state         TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'ready', 'failed', 'expired')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at    TIMESTAMPTZ,
    ready_at      TIMESTAMPTZ,
    expires_at    TIMESTAMPTZ,                   -- set when the zip is ready: ready_at + the retention days
    size_bytes    BIGINT,
    entries       INT,
    problem       TEXT                           -- a fixed phrase of the workbench's own, never an error text
);
CREATE INDEX IF NOT EXISTS idx_data_export_jobs_owner ON public.data_export_jobs (owner_sub, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_export_jobs_expiry ON public.data_export_jobs (expires_at) WHERE state = 'ready';

CREATE TABLE IF NOT EXISTS public.data_export_files (
    job_id  UUID PRIMARY KEY REFERENCES public.data_export_jobs (id) ON DELETE CASCADE,
    bytes   BYTEA NOT NULL,
    sha256  TEXT NOT NULL
);

-- THE WORKBENCH'S OWN ROLE ALONE (attempt 1, F1). A zip holds private inlet text, private claims and reports and vault documents: the
-- very material slots 440 / 480 keep from the ten services that log in as ob_app_memory (a member of service_role). So neither table is
-- given to service_role (whose default privileges and an allow-all policy would hand every service every person's zip): RLS is on AND
-- FORCED, the only policy names ob_workbench, and the only grants are ob_workbench's. ob_app_memory, service_role, anon, authenticated and
-- PUBLIC have none (42501), as for data_export_private_sources below.
DO $$
DECLARE t TEXT; r TEXT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'data export: the ob_workbench role (slot 480) must exist' USING ERRCODE = '55000';
    END IF;
    FOREACH t IN ARRAY ARRAY['data_export_jobs', 'data_export_files'] LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_service_role_all', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_workbench_all', t);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO ob_workbench USING (true) WITH CHECK (true)', t || '_workbench_all', t);
        EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
        FOREACH r IN ARRAY ARRAY['service_role', 'ob_app_memory', 'anon', 'authenticated'] LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
                EXECUTE format('REVOKE ALL ON public.%I FROM %I', t, r);
            END IF;
        END LOOP;
    END LOOP;
    -- init-grants.sql's default privileges give service_role everything on a new table and a GRANT only adds: what the workbench needs,
    -- and no more (TRUNCATE is not RLS-filterable; owner_sub, scope, format and created_at never change).
    GRANT SELECT, INSERT, DELETE ON public.data_export_jobs TO ob_workbench;
    GRANT UPDATE (state, started_at, ready_at, expires_at, size_bytes, entries, problem) ON public.data_export_jobs TO ob_workbench;
    GRANT SELECT, INSERT, DELETE ON public.data_export_files TO ob_workbench;
END $$;

-- one export being made per person, enforced by the database (attempt 1, F2: a check-then-insert let five simultaneous asks make five jobs)
CREATE UNIQUE INDEX IF NOT EXISTS uq_data_export_jobs_active ON public.data_export_jobs (owner_sub) WHERE state IN ('queued', 'running');

CREATE OR REPLACE FUNCTION public.data_export_private_sources(p_sub TEXT, p_after UUID DEFAULT NULL, p_limit INT DEFAULT 50)
RETURNS TABLE (id UUID, title TEXT, kind TEXT, url TEXT, content TEXT, created_at TIMESTAMPTZ)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT s.id, coalesce(s.title, ''), public.owner_private_source_kind(s.url, s.content_type, s.metadata), coalesce(s.url, ''),
           coalesce(s.content, ''), s.created_at
      FROM public.inlet_private_sources s
     WHERE s.inlet_owner_sub = p_sub AND public.owner_private_subject_ok(p_sub)
       AND (p_after IS NULL OR s.id > p_after)
     ORDER BY s.id
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
$$;
REVOKE ALL ON FUNCTION public.data_export_private_sources(TEXT, UUID, INT) FROM PUBLIC;
DO $$
BEGIN
    -- every other role loses it explicitly (the default PUBLIC EXECUTE is revoked above; ob_app_memory and service_role get none)
    EXECUTE 'REVOKE ALL ON FUNCTION public.data_export_private_sources(TEXT, UUID, INT) FROM service_role';
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN
        EXECUTE 'REVOKE ALL ON FUNCTION public.data_export_private_sources(TEXT, UUID, INT) FROM ob_app_memory';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION public.data_export_private_sources(TEXT, UUID, INT) TO ob_workbench';
    END IF;
END $$;
COMMENT ON FUNCTION public.data_export_private_sources(TEXT, UUID, INT) IS
  'rwr-data-export (slot 793): the subject''s own private sources with their text, paged by id; nothing for any other subject. ob_workbench only.';

NOTIFY pgrst, 'reload schema';
COMMIT;

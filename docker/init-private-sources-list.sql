-- ============================================================
-- The owner's paged list of their moved private sources (research-workbench-redesign, rw-private-sources-list). Slot 801.
--
-- Slot 440 moved the email-body and podcast-transcript sources into owner-private tables no app role can read; slot 480's
-- owner_private_source_text / _knn SEARCH them, and nothing LISTS them, so the Library's "Only me" tab showed nothing until a
-- search and at most 50 matching places. This slot adds exactly ONE read function, built the way 480 builds owner_private_* (a different name on purpose: 480's check and lab list every owner_private_% function):
--   private_sources_list_of(p_sub, p_kind, p_before, p_before_id, p_limit)
--       one row per moved SOURCE of p_sub (id, title, kind, created_at, a short snippet), newest first, keyset-paged on
--       (created_at, id) like owner_private_jobs / owner_private_claims. p_kind: 'all' | 'email' | 'podcast' (480's
--       owner_private_source_kind; 'all' includes 'other', as the search does). The limit is clamped to 1..200 inside.
-- SECURITY DEFINER, STABLE, search_path public, pg_temp; the subject rule is 480's owner_private_subject_ok() (a usable
-- subject's shape; never service: / system: / anonymous:, never the literal 'operator'); every row is filtered on the source's
-- OWN owner column (inlet_private_sources.inlet_owner_sub), never on the inlet_owner singleton. For any other subject it
-- returns NO rows - the same as for an owner with none: no count, no total, no flag. EXECUTE is revoked from PUBLIC and from
-- every other role and granted to ob_workbench ALONE (ten services log in as ob_app_memory; an owner-argument function
-- executable by it would be executable, with any subject, by all of them).
-- No table, column, index, row or other grant changes; 440 and 480 are not touched (480's function-by-name revoke loop and
-- its drift check do not list this function, and a 480 re-run leaves it alone). Refused (nothing changed) unless slot 440 (the
-- private stores) and slot 480 (ob_workbench, owner_private_subject_ok, owner_private_source_kind) are applied.
--
-- Fresh-volume slot 801: after 480. LIVE ORDER: after 440 and 480 (psql -f, a fresh backup first; a gated deploy, BEFORE the
-- new workbench image: without it the list route answers an empty page - fail closed, 42883 reads as nothing).
-- Re-runnable: CREATE OR REPLACE and an idempotent grant fix-up. Revert: revert-private-sources-list.sql (drops the one
-- function; nothing else changed). Check (read-only): check-private-sources-list.sql.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-private-sources-list.sql
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
    IF to_regclass('public.inlet_private_sources') IS NULL THEN
        RAISE EXCEPTION 'private sources list: slot 440 (init-inlet-owner.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regprocedure('public.owner_private_subject_ok(text)') IS NULL OR to_regprocedure('public.owner_private_source_kind(text,text,jsonb)') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'private sources list: slot 480 (init-owner-private-view.sql: ob_workbench, owner_private_subject_ok, owner_private_source_kind) must be applied first' USING ERRCODE = '55000';
    END IF;

    EXECUTE $f$
    CREATE OR REPLACE FUNCTION public.private_sources_list_of(
        p_sub TEXT, p_kind TEXT DEFAULT 'all', p_before TIMESTAMPTZ DEFAULT NULL, p_before_id UUID DEFAULT NULL, p_limit INT DEFAULT 50)
    RETURNS TABLE (source_id UUID, title TEXT, kind TEXT, created_at TIMESTAMPTZ, snippet TEXT)
    LANGUAGE sql STABLE
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $b$
        WITH page AS (
            SELECT s.id, coalesce(s.title, '') AS title, public.owner_private_source_kind(s.url, s.content_type, s.metadata) AS kind,
                   s.created_at, s.content
              FROM public.inlet_private_sources s
             WHERE public.owner_private_subject_ok(p_sub) AND s.inlet_owner_sub = p_sub
               AND coalesce(p_kind, 'all') IN ('all', public.owner_private_source_kind(s.url, s.content_type, s.metadata))
               AND (p_before IS NULL OR (s.created_at, s.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
             ORDER BY s.created_at DESC, s.id DESC
             LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
        )
        -- the snippet is made after the limit: the first 160 characters of the body, white space collapsed
        SELECT g.id, g.title, g.kind, g.created_at, left(btrim(regexp_replace(coalesce(g.content, ''), '\s+', ' ', 'g')), 160)
          FROM page g
         ORDER BY g.created_at DESC, g.id DESC
    $b$ $f$;

    -- who may run it: ob_workbench alone (480's pattern): PUBLIC and every other non-superuser, non-owner role revoked
    DECLARE f TEXT; r RECORD;
    BEGIN
        f := 'public.private_sources_list_of(text,text,timestamptz,uuid,integer)';
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
        FOR r IN SELECT DISTINCT ro.rolname AS grantee
                   FROM pg_proc pr, aclexplode(pr.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
                  WHERE pr.oid = f::regprocedure AND NOT ro.rolsuper AND ro.oid <> pr.proowner AND ro.rolname <> 'ob_workbench' LOOP
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.grantee);
        END LOOP;
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO ob_workbench', f);
    END;
END $$;

COMMENT ON FUNCTION public.private_sources_list_of(TEXT, TEXT, TIMESTAMPTZ, UUID, INT) IS
  'rw-private-sources-list (slot 801): the subject''s own moved sources, newest first, keyset-paged; nothing for any other subject. ob_workbench only.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'private sources list: private_sources_list_of is in place (ob_workbench alone executes it)'; END $$;
COMMIT;

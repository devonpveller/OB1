-- ============================================================
-- Which app a thought was captured from (research-workbench redesign, rwr-search-source). Slot 818.
-- LIVE ORDER: AFTER slot 530 (init-own-thoughts-search.sql) - it replaces that file's function and is refused (nothing changed)
-- without it.
--
-- owner_private_thoughts_search(p_sub, p_q, p_limit) gains ONE column, source: the thought's own metadata->>'source' (the app that
-- captured it: 'Claude', an Open WebUI chat, ...), trimmed, cut to 60 characters, NULL when absent, blank or not a JSON string (an object or array under that key never leaves). Everything else is
-- slot 530's, unchanged: SECURITY DEFINER, STABLE, search_path public, pg_temp; rows filtered `user_id = p_sub` on the thought's
-- own owner column; nothing for an unusable subject; the same title, window, order and limit; EXECUTE for ob_workbench ALONE.
-- The result type changes, so the function is dropped and created again (CREATE OR REPLACE refuses a new column list); the
-- grants and the comment are put back as 530 left them. Only metadata->>'source' is read from the metadata: no other key leaves.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-own-thoughts-source.sql
-- Writes and moves NO row. Idempotent. One transaction, lock_timeout 10s. Fresh volume: slot 818 (after 530 by name).
-- Revert: revert-own-thoughts-source.sql (puts slot 530's function back byte for byte). Deploy the workbench image that reads
-- `source` AFTER this file; the previous image (no source) keeps working against the new function (it names its columns).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regprocedure('public.owner_private_thoughts_search(text,text,integer)') IS NULL
       OR to_regprocedure('public.owner_private_subject_ok(text)') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'own thoughts source: slot 530 (init-own-thoughts-search.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

DROP FUNCTION IF EXISTS public.owner_private_thoughts_search(TEXT, TEXT, INT);
CREATE FUNCTION public.owner_private_thoughts_search(p_sub TEXT, p_q TEXT, p_limit INT DEFAULT 25)
RETURNS TABLE (thought_id BIGINT, title TEXT, snippet_src TEXT, created_at TIMESTAMPTZ, source TEXT)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH q AS (SELECT btrim(coalesce(p_q, '')) AS t
                WHERE public.owner_private_subject_ok(p_sub) AND length(btrim(coalesce(p_q, ''))) >= 2)
    SELECT th.id,
           left(btrim(split_part(btrim(th.content, E' \t\r\n'), E'\n', 1), E' \t\r'), 120),
           substr(th.content, greatest(1, strpos(lower(th.content), lower(q.t)) - 250), 600),
           th.created_at,
           CASE WHEN jsonb_typeof(th.metadata->'source') = 'string' THEN nullif(btrim(left(th.metadata->>'source', 60)), '') END
      FROM public.thoughts th CROSS JOIN q
     WHERE th.user_id = p_sub
       AND strpos(lower(th.content), lower(q.t)) > 0
     ORDER BY th.created_at DESC, th.id DESC
     LIMIT least(greatest(coalesce(p_limit, 25), 1), 50)
$$;

DO $$
DECLARE f CONSTANT TEXT := 'public.owner_private_thoughts_search(text,text,integer)'; r RECORD;
BEGIN
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT DISTINCT ro.rolname AS grantee
               FROM pg_proc pr, aclexplode(pr.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE pr.oid = f::regprocedure AND NOT ro.rolsuper AND ro.oid <> pr.proowner AND ro.rolname <> 'ob_workbench' LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.grantee);
    END LOOP;
    GRANT EXECUTE ON FUNCTION public.owner_private_thoughts_search(TEXT, TEXT, INT) TO ob_workbench;
END $$;
COMMENT ON FUNCTION public.owner_private_thoughts_search(TEXT, TEXT, INT) IS
  'rwr-own-thoughts-search-api (slot 530) + rwr-search-source (slot 818): the subject''s own thoughts (both planes) matching a text, with the capture app label; nothing for any other subject or an unusable one. ob_workbench only.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'own thoughts source: owner_private_thoughts_search now returns source (ob_workbench alone executes it)'; END $$;
COMMIT;

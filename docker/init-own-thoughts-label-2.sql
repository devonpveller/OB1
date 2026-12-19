-- ============================================================
-- Slot 821: the source-label blank rule also blanks U+2065, U+FFF0-FFF8 and U+13430-1343F (research-workbench redesign, rwr-label-drift-gate;
-- follow-up A4 of rwr-search-label-r2). A FORWARD slot on top of slot 820 (init-own-thoughts-label.sql, applied live; its file is not edited).
-- SLOT NUMBER: 821 (mounted in docker-compose.yml as 821-init-own-thoughts-label-2.sql; named in run-private-sources-list-tests.ps1 knownLater).
-- LIVE ORDER: AFTER slot 820 - refused (nothing changed) unless 820's function body is live (its text for the soft hyphen is in the body).
--
-- owner_private_thoughts_search keeps its signature, result type, grants, comment and every rule of 820. ONE change: the visibility class
-- (the characters that do not make a label visible) gains U+2065 (unassigned, between the word joiners and the isolates), U+FFF0-FFF8
-- (unassigned; with U+FFF9-FFFB the class now reads U+FFF0-FFFB) and U+13430-1343F (Egyptian hieroglyph format controls). The route and the
-- e2e fake already blank them (own_thoughts_label_cases.json has a blank case for each and a kept case with a letter beside them).
-- The result type is the same, so CREATE OR REPLACE keeps the owner and the grants.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-own-thoughts-label-2.sql
-- Writes and moves NO row. Idempotent. One transaction, lock_timeout 10s.
-- Revert: revert-own-thoughts-label-2.sql (puts slot 820's function back, byte for byte). check-own-thoughts-search.sql fails with '821 not applied' while 820 alone is live.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regprocedure('public.owner_private_thoughts_search(text,text,integer)') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.owner_private_thoughts_search(text,text,integer)')
                         AND 'source' = ANY(coalesce(p.proargnames, ARRAY[]::text[]))
                         AND strpos(p.prosrc, chr(92) || 'u00ad') > 0)
       OR to_regprocedure('public.owner_private_subject_ok(text)') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'own thoughts label 2: slot 820 (init-own-thoughts-label.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.owner_private_thoughts_search(p_sub TEXT, p_q TEXT, p_limit INT DEFAULT 25)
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
           CASE WHEN jsonb_typeof(th.metadata->'source') = 'string'
                 AND left(s.v, 60) ~ '[^[:space:]\u0080-\u009f\u00a0\u00ad\u0300-\u036f\u0378\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2000-\u200a\u2028\u2029\u202f\u205f\u2065\u206a-\u206f\u2800\u3000\u3164\ue000-\uf8ff\ufe00-\ufe0f\uffa0\ufff0-\ufffb\ufffe\uffff\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff\U000f0000-\U0010ffff]'
                THEN btrim(left(s.v, 60)) END
      FROM public.thoughts th CROSS JOIN q
      CROSS JOIN LATERAL (SELECT btrim(regexp_replace(regexp_replace(th.metadata->>'source',
                 '[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]', '', 'g'),
                 '[\u0001-\u001f\u007f]+', ' ', 'g')) AS v) s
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
  'rwr-own-thoughts-search-api (slot 530) + rwr-search-source (slot 818) + rwr-search-label-r2 (label slot): the subject''s own thoughts (both planes) matching a text, with the capture app label; nothing for any other subject or an unusable one. ob_workbench only.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'own thoughts label 2: a source label of U+2065, U+FFF0-FFF8 or U+13430-1343F alone is NULL (ob_workbench alone executes the function)'; END $$;
COMMIT;

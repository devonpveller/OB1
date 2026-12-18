-- ============================================================
-- A source label with nothing visible is no label (research-workbench redesign, rwr-search-label-r2; follow-up F-G to rwr-search-source, slot 818).
-- SLOT NUMBER: the operator picks it (draft: the next free one after 818); the file name carries none.
-- LIVE ORDER: AFTER slot 818 (init-own-thoughts-source.sql) - it replaces that file's function body and is refused (nothing changed) without it.
--
-- owner_private_thoughts_search keeps its signature, result type, grants and every rule of 818. ONE change: besides spaces, a label whose
-- every character is one of NEL (U+0085), soft hyphen (U+00AD), CGJ (U+034F), ALM (U+061C), the Hangul fillers (U+115F, U+1160, U+3164,
-- U+FFA0), Mongolian vowel separator (U+180E), braille blank (U+2800), VS16 (U+FE0F) or a tag character (U+E0000-E007F) is NULL, as one
-- with no letter, number, punctuation or symbol is in the route (routes/own_thoughts.ts sourceLabel keeps the same list). A label with
-- one visible character plus these is returned as before. The result type is the same, so CREATE OR REPLACE keeps the owner and the grants.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-own-thoughts-label.sql
-- Writes and moves NO row. Idempotent. One transaction, lock_timeout 10s.
-- Revert: revert-own-thoughts-label.sql (puts slot 818's function back). The route's own rule ships without this file and does not need it.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regprocedure('public.owner_private_thoughts_search(text,text,integer)') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.owner_private_thoughts_search(text,text,integer)')
                         AND 'source' = ANY(coalesce(p.proargnames, ARRAY[]::text[])))
       OR to_regprocedure('public.owner_private_subject_ok(text)') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'own thoughts label: slot 818 (init-own-thoughts-source.sql) must be applied first' USING ERRCODE = '55000';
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
                 AND s.v ~ '[^[:space:]\u0085\u00a0\u00ad\u034f\u061c\u115f\u1160\u180e\u2000-\u200a\u2028\u2029\u202f\u205f\u2800\u3000\u3164\ufe0f\uffa0\U000e0000-\U000e007f]'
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
DO $$ BEGIN RAISE NOTICE 'own thoughts label: a source label with no visible character is NULL (ob_workbench alone executes the function)'; END $$;
COMMIT;

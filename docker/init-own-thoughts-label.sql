-- ============================================================
-- A source label with nothing visible is no label (research-workbench redesign, rwr-search-label-r2; follow-up F-G to rwr-search-source, slot 818).
-- SLOT NUMBER: 820 (mounted in docker-compose.yml as 820-init-own-thoughts-label.sql; named in run-private-sources-list-tests.ps1 knownLater; the file name carries none).
-- LIVE ORDER: AFTER slot 818 (init-own-thoughts-source.sql) - it replaces that file's function body and is refused (nothing changed) without it.
--
-- owner_private_thoughts_search keeps its signature, result type, grants and every rule of 818. TWO changes:
-- (1) the visibility test runs on the CUT text (left(s.v, 60), the 60 characters that would be returned), so a visible character beyond
--     the cap never makes 60 invisible ones a label;
-- (2) the test wants one character that is NOT a space and NOT in this blank-looking list: C1 controls (U+0080-009F, incl. NEL), no-break
--     space, soft hyphen, combining diacriticals (U+0300-036F; CGJ is U+034F), U+0378, ALM, the Hangul fillers (U+115F, U+1160, U+3164,
--     U+FFA0), U+17B4-17B5, Mongolian free variation selectors and vowel separator (U+180B-180F), format characters U+206A-206F, braille
--     blank (U+2800), private use (U+E000-F8FF, planes 15-16), variation selectors (U+FE00-FE0F, U+E0100-E01EF via the tag block
--     U+E0000-E0FFF), U+2065, U+FFF0-FFFB (rwr-label-drift-gate: FFF0-FFF8 are unassigned, FFF9-FFFB the interlinear marks), U+FFFE-FFFF,
--     U+13430-1343F (Egyptian hieroglyph format controls), U+1BCA0-1BCA3, U+1D173-1D17A and the tag characters. The route (routes/own_thoughts.ts
--     sourceLabel) blanks by Unicode class (no letter, number, punctuation or symbol); Postgres has no \p classes, so this list is the
--     SQL side. It is at least as strict as the route for every listed code point; a lone combining mark of another script (e.g. U+0902)
--     or another unassigned code point cannot be listed and passes here, and the route (the last wall) blanks it.
-- A label with one visible character plus these is returned as before. The result type is the same, so CREATE OR REPLACE keeps the owner and the grants.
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
DO $$ BEGIN RAISE NOTICE 'own thoughts label: a source label with no visible character is NULL (ob_workbench alone executes the function)'; END $$;
COMMIT;

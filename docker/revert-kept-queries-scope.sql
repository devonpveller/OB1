-- Revert the scope word of init-kept-queries.sql (rwr-search-scope, V9; slot 808 stays, only its "s" goes).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-kept-queries-scope.sql
-- What it does, in this order, in one transaction:
--   1. STRIPS the scope word "s" from every stored value of ui.kept_query.ctrl_k, in every person's row: the query, the recent queries and
--      the slot ids stay as they were; only the scope is forgotten (Ctrl K then opens on today's default again: the locked document's topics,
--      else the whole library). A row that changed gets version + 1 (a stale write from another browser is refused and re-read, never merged
--      over a value the old validator would refuse). The tombstones are not touched.
--   2. puts the previous kept_query_problem() back verbatim (a slot holds only "q" and "recent"; every box is judged the same).
--   3. puts the Ctrl K key's registry row back to its pre-scope validation (no "scopes") and help text.
-- ORDER: put the previous workbench-app image back FIRST (the new one writes "s"; the previous one never reads it and, with this file run, a
-- write that carried one would be refused 400), then this file. It is independent of revert-kept-queries.sql, which removes slot 808 whole
-- (and with it every kept query and the function); run that one INSTEAD of this one to go back past slot 808, never after it is needed.
-- Idempotent: a second run changes nothing (no row has an "s" left, the function and the row are already the old ones).
\set ON_ERROR_STOP on
BEGIN;
UPDATE public.user_settings us
   SET value = jsonb_build_object('slots', (SELECT COALESCE(jsonb_object_agg(e.key, e.value - 's'), '{}'::jsonb) FROM jsonb_each(us.value->'slots') e)),
       version = us.version + 1,
       updated_at = now()
 WHERE us.key = 'ui.kept_query.ctrl_k'
   AND EXISTS (SELECT 1 FROM jsonb_each(us.value->'slots') e WHERE e.value ? 's');

CREATE OR REPLACE FUNCTION public.kept_query_problem(p_value JSONB, v JSONB)
RETURNS TEXT
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    badchar CONSTANT TEXT := '[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]';
    cred    CONSTANT TEXT := '(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)';
    mx_slots  INT := COALESCE((v->>'max_slots')::int, 4);
    mx_recent INT := COALESCE((v->>'max_recent')::int, 5);
    mx_len    INT := COALESCE((v->>'max_len')::int, 80);
    mx_slot   INT := COALESCE((v->>'max_slot_len')::int, 200);
    s   RECORD;
    r   JSONB;
    txt TEXT;
    seen TEXT[];
BEGIN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'object' THEN RETURN 'must be {"slots": {...}}'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_value) k WHERE k <> 'slots') THEN RETURN 'nothing but "slots" is kept'; END IF;
    IF jsonb_typeof(p_value->'slots') IS DISTINCT FROM 'object' THEN RETURN '"slots" must be an object'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(p_value->'slots')) > mx_slots THEN
        RETURN format('at most %s slots are kept', mx_slots);
    END IF;
    FOR s IN SELECT key, value FROM jsonb_each(p_value->'slots') LOOP
        IF s.key <> 'general' THEN
            IF length(s.key) > mx_slot THEN RETURN 'a slot id is too long'; END IF;
            IF s.key !~ '^documents/.' THEN RETURN 'a slot is "general" or a document path starting with documents/'; END IF;
            IF s.key ~ badchar OR position(chr(92) in s.key) > 0 THEN RETURN 'a slot id has no control, invisible or direction characters'; END IF;
            IF s.key ~ '(^|/)[.][.]?(/|$)' THEN RETURN 'a slot id has no dot segments'; END IF;
            IF s.key ~ cred OR s.key ~* '(^|[^a-z0-9])bearer\s' THEN RETURN 'a slot id looks like a credential'; END IF;
        END IF;
        IF jsonb_typeof(s.value) IS DISTINCT FROM 'object' THEN RETURN 'every slot is {"q": text, "recent": [text]}'; END IF;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(s.value) k WHERE k NOT IN ('q', 'recent')) THEN RETURN 'a slot holds only "q" and "recent"'; END IF;
        IF jsonb_typeof(s.value->'q') IS DISTINCT FROM 'string' THEN RETURN 'every slot has a "q" (text, empty when cleared)'; END IF;
        IF jsonb_typeof(s.value->'recent') IS DISTINCT FROM 'array' THEN RETURN 'every slot has a "recent" list'; END IF;
        IF jsonb_array_length(s.value->'recent') > mx_recent THEN RETURN format('at most %s recent queries are kept per slot', mx_recent); END IF;
        seen := ARRAY[]::TEXT[];
        FOR r IN SELECT x FROM jsonb_array_elements(jsonb_build_array(s.value->'q') || (s.value->'recent')) x LOOP
            IF jsonb_typeof(r) <> 'string' THEN RETURN 'a query is text'; END IF;
            txt := r #>> '{}';
            IF length(txt) > mx_len THEN RETURN format('a query is at most %s characters', mx_len); END IF;
            IF txt ~ badchar THEN RETURN 'a query has no control, invisible or direction characters'; END IF;
            IF txt ~ cred OR txt ~* '(^|[^a-z0-9])bearer\s' THEN RETURN 'a query that looks like a credential is not kept'; END IF;
        END LOOP;
        FOR r IN SELECT x FROM jsonb_array_elements(s.value->'recent') x LOOP
            txt := lower(btrim(r #>> '{}'));
            IF txt = '' THEN RETURN 'a recent query is not empty'; END IF;
            IF txt = ANY (seen) THEN RETURN 'a recent query is listed once'; END IF;
            seen := seen || txt;
        END LOOP;
    END LOOP;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.kept_query_problem(JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.kept_query_problem(JSONB, JSONB) TO service_role;

UPDATE public.settings_keys
   SET validation = '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200}'::jsonb,
       help = 'The last search and the recent searches of the Ctrl K box, for the locked document and for no document. Typed text, yours only; results are never kept.'
 WHERE key = 'ui.kept_query.ctrl_k';

COMMIT;
NOTIFY pgrst, 'reload schema';

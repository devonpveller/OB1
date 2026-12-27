-- ============================================================
-- Kept queries (research-workbench-redesign rwr-r3-memory, R3). Slot 808.
-- Every search or filter box in the workbench keeps the person's last query and their recent queries, per SLOT (a slot is the
-- LOCKED document when one is locked, else the one "general" slot), on the SERVER and nowhere in the browser. Seven per-user
-- settings keys, one per box, section 'ui', tag only_you, in slot 400's store (one value per owner_sub, versioned writes, read and
-- written only for the identity seam's subject through /workbench/settings/:key; no route change):
--   ui.kept_query.ctrl_k  ui.kept_query.library  ui.kept_query.documents  ui.kept_query.podcasts
--   ui.kept_query.imports ui.kept_query.shifting ui.kept_query.runs  ui.kept_query.find
-- Each holds  {"slots": {"general": {"q": "<last query>", "recent": ["<older>", ...]}, "documents/<path>": {...}}}  and nothing else
--   (rwr-search-scope, V9: a box whose validation carries "scopes" - today only ui.kept_query.ctrl_k - may add ONE more field to a slot,
--   "s", one of its offered scope words: the scope chip last chosen in that slot; a box without "scopes" refuses an s):
--   * at most 4 slots, at most 5 recent queries per slot, a query at most 80 characters; a slot id is "general" or a documents/ path
--     (at most 200 characters, the same identifier rule as ui.last_document). The stored value is at most 4096 characters (slot 400's cap).
--     (rwr-doc-find-tool: a box whose validation says "ordered" - only ui.kept_query.find - may also carry "u" on a slot, a whole number: the order
--     of use. The database does not keep the order of the keys, so the app drops the slot with the lowest "u" when a fifth is used. Optional: a slot
--     without it is accepted and counts as the oldest.)
--   * a query is typed text and can be private: it is stored for its owner only, shown only to its owner (the settings routes answer for the
--     identity seam's subject; a read of anyone else's row is a missing row), never written to a log (the registry and the audit log are
--     admin-tier only) and never indexed. RESULTS ARE NEVER STORED: not their text, not their titles, not their ids, not a count - they are
--     fetched again when the box opens.
--   * a query shaped like a credential, or holding a control, bidi or zero-width character, is refused (400, nothing stored; the message never
--     repeats the text). An empty "q" is allowed: it is "cleared", with the recent queries kept (the x on the box).
--   (rwr-doc-find-tool, V17: an EIGHTH key, ui.kept_query.find, the Find sources box of the open document's tool list. Its slot is the OPEN
--   document's path (not the locked one): the person's last search for each of the four documents used last. Same caps, no "scopes". Added in
--   place, following the rwr-search-scope precedent: a plain INSERT ... ON CONFLICT DO UPDATE on settings_keys, so a re-run changes no stored
--   value, version or tombstone of any person. Revert of this key alone: revert-kept-queries-find.sql.)
-- New type: settings_keys.type gains 'kept_query'; setting_problem() (slot 700's text) gains one branch that calls the new
-- kept_query_problem(). Every other branch is unchanged. The Settings screen does not list these keys (the app treats the type as app state).
-- Slot 808 sits ON slots 400 + 490 + 550 + 700. Additive and idempotent. Fresh-volume slot 808; live: after 400 + 490 + 550 + 700 and a fresh DB
-- backup, psql -f BEFORE the new workbench-app image. RE-RUN IT AFTER ANY RE-RUN OF SLOT 400, 490 OR 700 (they replace setting_problem and the type
-- CHECK; a re-run puts their text back). Check: check-kept-queries.sql (read-only).
-- rwr-search-scope (V9) changed this slot IN PLACE (no new slot): kept_query_problem() and the Ctrl K row's validation ("scopes") only. Live: re-run this
-- file (idempotent; no later slot redefines setting_problem or kept_query_problem) BEFORE the new workbench-app image. Revert of the scope alone:
-- revert-kept-queries-scope.sql (strips every stored "s", puts the previous validator and row back; schema-dump compared in the lab).
-- rwr-doc-find-tool (V17) changed this slot IN PLACE again (no new slot): one more registry row. Live: re-run this file (idempotent: it rewrites registry
-- rows and functions only, never user_settings or user_setting_tombstones, so no kept query of anyone is lost) BEFORE the new workbench-app image.
-- An image that runs before it still works: a write of the find box is answered 404 ("not a setting"), the query is used for the search and is not kept.
-- Revert of this key alone: revert-kept-queries-find.sql.
-- Revert, in this order: previous workbench-app image back FIRST, then revert-kept-queries.sql (BEFORE revert-appearance.sql, revert-settings-tags.sql and
-- revert-ui-state.sql: it narrows the type CHECK and restores slot 700's setting_problem, and discards every person's kept queries).
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE public.settings_keys DROP CONSTRAINT IF EXISTS settings_keys_type_check;
ALTER TABLE public.settings_keys ADD CONSTRAINT settings_keys_type_check
    CHECK (type IN ('boolean', 'integer', 'number', 'string', 'time', 'enum', 'string_list', 'destination', 'ref_list', 'theme_list', 'kept_query'));

-- the judge of a kept-query value: NULL = acceptable, else a reason that never repeats the text it judged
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
        -- rwr-search-scope: "s" (the scope last chosen) is allowed only where the key's validation lists its "scopes"
        -- rwr-doc-find-tool: "u" (the order of use) is allowed only where the key's validation says "ordered"
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(s.value) k WHERE k NOT IN ('q', 'recent') AND NOT (k = 's' AND v ? 'scopes')
                   AND NOT (k = 'u' AND COALESCE(v->'ordered' = 'true'::jsonb, false))) THEN
            RETURN CASE WHEN v ? 'scopes' THEN 'a slot holds only "q", "recent" and "s"' ELSE 'a slot holds only "q" and "recent"' END;
        END IF;
        IF s.value ? 's' AND (jsonb_typeof(s.value->'s') IS DISTINCT FROM 'string' OR jsonb_typeof(v->'scopes') IS DISTINCT FROM 'array' OR NOT ((v->'scopes') ? (s.value->>'s'))) THEN
            RETURN 'a slot''s scope "s" is one of the offered scope words';
        END IF;
        IF s.value ? 'u' THEN
            -- the nested CASE: a text "u" must be answered, not cast
            IF NOT (CASE WHEN jsonb_typeof(s.value->'u') = 'number'
                         THEN (s.value->>'u')::numeric BETWEEN 0 AND 9007199254740991 AND (s.value->>'u')::numeric = trunc((s.value->>'u')::numeric)
                         ELSE false END) THEN   -- the brackets: plpgsql ends an IF's condition at the first THEN outside them
                RETURN 'a slot''s order "u" is a whole number';
            END IF;
        END IF;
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

-- slot 700's setting_problem() with one more branch (kept_query); CREATE OR REPLACE keeps owner and grants
CREATE OR REPLACE FUNCTION public.setting_problem(p_owner TEXT, p_key TEXT, p_value JSONB)
RETURNS TEXT
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    k   public.settings_keys%ROWTYPE;
    t   TEXT := jsonb_typeof(p_value);
    v   JSONB;
    n   NUMERIC;
    s   TEXT;
    mx  INT;
    kp  TEXT;
BEGIN
    SELECT * INTO k FROM public.settings_keys WHERE key = p_key;
    IF NOT FOUND THEN RETURN format('%s is not a setting', p_key); END IF;
    v := k.validation;
    IF p_value IS NULL OR t = 'null' THEN RETURN 'a value is required (delete the setting to go back to the default)'; END IF;
    IF length(p_value::text) > 4096 THEN RETURN 'the value is too large'; END IF;
    CASE k.type
    WHEN 'boolean' THEN
        IF t <> 'boolean' THEN RETURN 'must be true or false'; END IF;
    WHEN 'integer', 'number' THEN
        IF t <> 'number' THEN RETURN 'must be a number'; END IF;
        n := (p_value #>> '{}')::numeric;
        IF k.type = 'integer' AND n <> trunc(n) THEN RETURN 'must be a whole number'; END IF;
        IF v ? 'min' AND n < (v->>'min')::numeric THEN RETURN format('must be at least %s', v->>'min'); END IF;
        IF v ? 'max' AND n > (v->>'max')::numeric THEN RETURN format('must be at most %s', v->>'max'); END IF;
    WHEN 'time' THEN
        IF t <> 'string' OR (p_value #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN RETURN 'must be a time HH:MM (24-hour)'; END IF;
    WHEN 'enum' THEN
        IF t <> 'string' OR NOT (COALESCE(v->'enum', '[]'::jsonb) ? (p_value #>> '{}')) THEN
            RETURN format('must be one of %s', COALESCE(v->'enum', '[]'::jsonb)::text);
        END IF;
    WHEN 'string' THEN
        IF t <> 'string' THEN RETURN 'must be text'; END IF;
        s := p_value #>> '{}';
        mx := COALESCE((v->>'max_len')::int, 200);
        IF btrim(s) = '' THEN RETURN 'must not be empty (delete the setting to go back to the default)'; END IF;
        IF length(s) > mx THEN RETURN format('must be at most %s characters', mx); END IF;
        IF s ~ '[[:cntrl:]]' THEN RETURN 'must not hold control characters'; END IF;
        -- no secret is stored here (anchor): a value shaped like a credential is refused - anywhere in the text,
        -- not only at its start (round 2, review A3: a leading space no longer slips past)
        IF s ~ '(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)' OR s ~* '(^|[^a-z0-9])bearer\s' THEN
            RETURN 'this looks like a credential; secrets are not stored in settings';
        END IF;
        IF v->>'ref' = 'podcast_team' AND NOT EXISTS (
            SELECT 1 FROM public.podcast_teams pt WHERE pt.owner_sub = p_owner AND (pt.id = s OR pt.name = s)) THEN
            RETURN 'no podcast team of yours has this id or name';
        END IF;
        -- rwr-ui-state-keys (slot 490): a document is an identifier - a path under documents/, no dot segments, no
        -- control (C0, DEL, C1 such as U+0085), bidi or zero-width character, no backslash
        IF v->>'ref' = 'doc_path' THEN
            IF s !~ '^documents/.' THEN RETURN 'a document path starts with documents/'; END IF;
            IF s ~ '[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]' OR position(chr(92) in s) > 0 THEN RETURN 'a document path has no control, invisible or direction characters'; END IF;
            IF s ~ '(^|/)[.][.]?(/|$)' THEN RETURN 'a document path has no dot segments'; END IF;
        END IF;
    WHEN 'string_list' THEN
        IF t <> 'array' THEN RETURN 'must be a list of text'; END IF;
        IF jsonb_array_length(p_value) > COALESCE((v->>'max_items')::int, 20) THEN RETURN 'the list is too long'; END IF;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_value) e WHERE jsonb_typeof(e) <> 'string' OR length(e #>> '{}') > COALESCE((v->>'max_len')::int, 200)) THEN
            RETURN 'every item must be text, and short';
        END IF;
    WHEN 'ref_list' THEN
        -- rwr-ui-state-keys (slot 490): a capped list of {kind, id[, locked]} - identifiers only, never text. kind is one
        -- of the key's registered kinds; a document id is a documents/ path, any other id an opaque identifier
        IF t <> 'array' THEN RETURN 'must be a list'; END IF;
        IF jsonb_array_length(p_value) > COALESCE((v->>'max_items')::int, 24) THEN RETURN 'the list is too long'; END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_value) e
             WHERE CASE WHEN jsonb_typeof(e) <> 'object' THEN true ELSE (
                      EXISTS (SELECT 1 FROM jsonb_object_keys(e) ek WHERE ek NOT IN ('kind', 'id', 'locked'))
                   OR jsonb_typeof(e->'kind') IS DISTINCT FROM 'string'
                   OR jsonb_typeof(e->'id') IS DISTINCT FROM 'string'
                   OR (e ? 'locked' AND jsonb_typeof(e->'locked') <> 'boolean')
                   OR NOT (COALESCE(v->'kinds', '[]'::jsonb) ? (e->>'kind'))
                   OR btrim(e->>'id') = ''
                   OR length(e->>'id') > COALESCE((v->>'max_len')::int, 120)
                   OR (e->>'id') ~ '[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]'
                   OR position(chr(92) in (e->>'id')) > 0
                   OR (e->>'id') ~ '(^|/)[.][.]?(/|$)' OR (e->>'id') LIKE '%..%'
                   OR (e->>'id') ~ '(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)' OR (e->>'id') ~* '(^|[^a-z0-9])bearer\s'
                   OR CASE WHEN e->>'kind' = 'document' THEN (e->>'id') !~ '^documents/.'
                           ELSE (e->>'id') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$' END
                 ) END
        ) THEN
            RETURN 'every item must be {"kind": one of the allowed kinds, "id": an identifier[, "locked": true or false]}';
        END IF;
    WHEN 'theme_list' THEN
        -- rwr-appearance (slot 700): saved themes - a capped list of {name, theme, accent, density, text_size}. Every
        -- choice is one of the key's offered lists; the name is short text; nothing else can ride in an item.
        IF t <> 'array' THEN RETURN 'must be a list'; END IF;
        IF jsonb_array_length(p_value) > COALESCE((v->>'max_items')::int, 10) THEN
            RETURN format('you can keep at most %s saved themes', COALESCE((v->>'max_items')::int, 10));
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_value) e
             WHERE CASE WHEN jsonb_typeof(e) <> 'object' THEN true ELSE (
                      EXISTS (SELECT 1 FROM jsonb_object_keys(e) ek WHERE ek NOT IN ('name', 'theme', 'accent', 'density', 'text_size'))
                   OR jsonb_typeof(e->'name') IS DISTINCT FROM 'string'
                   OR btrim(e->>'name') = ''
                   OR length(e->>'name') > COALESCE((v->>'max_name')::int, 40)
                   OR (e->>'name') ~ '[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]'
                   OR (e->>'name') ~ '(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)' OR (e->>'name') ~* '(^|[^a-z0-9])bearer\s'
                   OR jsonb_typeof(e->'theme') IS DISTINCT FROM 'string' OR NOT (COALESCE(v->'themes', '[]'::jsonb) ? (e->>'theme'))
                   OR jsonb_typeof(e->'accent') IS DISTINCT FROM 'string' OR NOT (COALESCE(v->'accents', '[]'::jsonb) ? (e->>'accent'))
                   OR jsonb_typeof(e->'density') IS DISTINCT FROM 'string' OR NOT (COALESCE(v->'densities', '[]'::jsonb) ? (e->>'density'))
                   OR jsonb_typeof(e->'text_size') IS DISTINCT FROM 'string' OR NOT (COALESCE(v->'text_sizes', '[]'::jsonb) ? (e->>'text_size'))
                 ) END
        ) THEN
            RETURN 'every saved theme is {"name": short text, "theme", "accent", "density", "text_size"} using the offered choices';
        END IF;
        IF (SELECT count(DISTINCT lower(btrim(e->>'name'))) FROM jsonb_array_elements(p_value) e) <> jsonb_array_length(p_value) THEN
            RETURN 'two saved themes cannot have the same name';
        END IF;
    WHEN 'kept_query' THEN
        -- rwr-r3-memory (slot 808): the last query and recent queries of one search box, per slot; judged by kept_query_problem()
        kp := public.kept_query_problem(p_value, v);
        IF kp IS NOT NULL THEN RETURN kp; END IF;
    WHEN 'destination' THEN
        -- the contract store's own validation judges a destination (the workbench, contracts/repo/system.ts)
        IF t <> 'object' THEN RETURN 'must be an object'; END IF;
    ELSE
        RETURN format('%s has a type this store cannot hold', p_key);
    END CASE;
    RETURN NULL;
END;
$$;

INSERT INTO public.settings_keys (key, tier, type, section, position, label, help, default_value, env_name, read_by, validation, editable, store, tag) VALUES
    ('ui.kept_query.ctrl_k', 'user', 'kept_query', 'ui', 60, 'Kept search: Ctrl K',
        'The last search, the recent searches and the scope you last chose in the Ctrl K box, for the locked document and for no document. Typed text and a scope word, yours only; results are never kept.',
        NULL, NULL, 'openbrain-workbench-app, when the box opens and when you search', '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200,"scopes":["document","library","library+mine"]}', true, 'settings', 'only_you'),
    ('ui.kept_query.library', 'user', 'kept_query', 'ui', 61, 'Kept search: Library',
        'The last search and the recent searches of the Library box, per locked document. Typed text, yours only; results are never kept.',
        NULL, NULL, 'openbrain-workbench-app, when the box opens and when you search', '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200}', true, 'settings', 'only_you'),
    ('ui.kept_query.documents', 'user', 'kept_query', 'ui', 62, 'Kept search: Documents',
        'The last filter and the recent filters of the Documents box. Typed text, yours only.',
        NULL, NULL, 'openbrain-workbench-app, when the box opens and when you search', '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200}', true, 'settings', 'only_you'),
    ('ui.kept_query.podcasts', 'user', 'kept_query', 'ui', 63, 'Kept search: Podcasts',
        'The last search and the recent searches of the Podcasts box. Typed text, yours only.',
        NULL, NULL, 'openbrain-workbench-app, when the box opens and when you search', '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200}', true, 'settings', 'only_you'),
    ('ui.kept_query.imports', 'user', 'kept_query', 'ui', 64, 'Kept search: Imports',
        'The last search and the recent searches of the Imports box. Typed text, yours only.',
        NULL, NULL, 'openbrain-workbench-app, when the box opens and when you search', '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200}', true, 'settings', 'only_you'),
    ('ui.kept_query.shifting', 'user', 'kept_query', 'ui', 65, 'Kept search: What''s shifting',
        'The last search and the recent searches of the What''s shifting box. Typed text, yours only.',
        NULL, NULL, 'openbrain-workbench-app, when the box opens and when you search (kept now, applied when What''s shifting opens)', '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200}', true, 'settings', 'only_you'),
    ('ui.kept_query.runs', 'user', 'kept_query', 'ui', 66, 'Kept search: Find a run',
        'The last search and the recent searches of the Find a run box. Typed text, yours only.',
        NULL, NULL, 'openbrain-workbench-app, when the box opens and when you search', '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200}', true, 'settings', 'only_you'),
    ('ui.kept_query.find', 'user', 'kept_query', 'ui', 68, 'Kept search: Find sources',
        'The last search and the recent searches of the Find sources tool of a document, per open document (the four used last). Typed text, yours only; results are never kept.',
        NULL, NULL, 'openbrain-workbench-app, when the Find sources tool opens and when you search', '{"max_slots":4,"max_recent":5,"max_len":80,"max_slot_len":200,"ordered":true}', true, 'settings', 'only_you')
ON CONFLICT (key) DO UPDATE SET
    tier = EXCLUDED.tier, type = EXCLUDED.type, section = EXCLUDED.section, position = EXCLUDED.position,
    label = EXCLUDED.label, help = EXCLUDED.help, default_value = EXCLUDED.default_value, env_name = EXCLUDED.env_name,
    read_by = EXCLUDED.read_by, validation = EXCLUDED.validation, editable = EXCLUDED.editable, store = EXCLUDED.store,
    tag = EXCLUDED.tag;

COMMIT;
NOTIFY pgrst, 'reload schema';

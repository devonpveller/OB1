-- ============================================================
-- Settings labels, units and limits in words (research-workbench-redesign rwr-set-labels-api, V8 fidelity cut). Slot 811.
-- The canvas shows no raw token and no bare number, so the registry now says it:
--   * settings_keys gains three columns: unit (text: "pages", "minutes", "items"...; NULL on a row with no number), unit_divisor
--     (what a stored number is divided by to show it in that unit: wall time is stored in milliseconds and shown in minutes,
--     divisor 60000; 1 otherwise) and retired (true = the row is no longer a setting: it is not listed and not writable, its
--     stored values and the services that read them stay as they are).
--   * validation.labels maps each value (an enum token, or a special number such as 0) to the words the screen shows;
--     validation.options lists the only numbers a choice-type number accepts (Recently viewed: 5, 8, 10, 15).
--   * every number key has a unit; every enum key has a label for each of its tokens; labels and help carry no env name, plan id
--     or cron (a registry-walk test, settings_labels_integration_test.ts, fails on any new row that does not).
--   * the registry fixes the canvas calls for (decisions D4, D5, D7, operator 2026-12-09):
--       library.recent_size   options 5 / 8 / 10 / 15, default 8 (D4; was 1 to 24, default 24)
--       library.how_far_out   1 or 2 steps, never 3 (D5; was 1 to 3)
--       refinery.dormancy_days  0 = never (D7; was 1 to 365), shown as "Never"
--       research.strictness   NEW enum loose | balanced | strict, default balanced (D7)
--       research.max_wall_ms  shown in minutes (1 to 30), label "Time limit per run"
--       podcast.team and digest.send_time are RETIRED (a radio's team is set per radio; the daily time is fixed); the stored
--       values stay in user_settings, the podcast service keeps reading them. podcast.default_format becomes a picker
--       (validation.picker = "podcast_format"; the person's own formats are the choices).
--   * a value the registry refuses is refused IN WORDS, whoever writes it: setting_limits_problem(key, value) answers "must be 5,
--     8, 10 or 15 items (24 is not allowed)"; a trigger on user_settings and on contract_settings raises it (22023) BEFORE
--     slot 400/730's own guards, so the route, PostgREST and psql all say the same thing. setting_limits_phrase(key) is the same
--     limits as one phrase ("3 to 30 minutes"), listed in the settings API as `limits`.
--   * EXISTING VALUES SURVIVE a default change: a person who stored a Recently-viewed size outside 5/8/10/15 gets the NEAREST option
--     (the lower one on a tie: 24 -> 15, 12 -> 10, 1 -> 5); a how-far-out of 3 becomes 2. The old value and version are kept in
--     settings_labels_remap, so the revert puts them back (only where the person has not changed it since). A value in range is
--     never touched; a person who never stored one gets the new default (8).
--   * the registry's previous text of every row this file changes is kept in settings_labels_prior (written once; a re-run never
--     overwrites it), so the revert puts the exact old rows back.
-- slot 400's setting_problem() / user_setting_set() and slot 730's triggers are NOT replaced (no clash with later slots that
-- replace setting_problem, e.g. kept_query's slot 808): the new rules are a function and two triggers of their own.
-- Slot 811 sits ON slots 400 + 490 + 550 + 700 + 720 + 730 + 750. Additive and idempotent; RE-RUN IT AFTER ANY RE-RUN OF SLOT
-- 400, 700, 720, 730 OR 750 (their upserts put the old label / help / validation text back; this file puts ours back).
-- Live: fresh DB backup, psql -v ON_ERROR_STOP=1 -q -f BEFORE the new workbench image (the image selects the new columns), and
-- AFTER the idea-refinery image that reads dormancy 0 as never (otherwise a person who picks Never would rest every idea),
-- then check-settings-labels.sql. Revert: previous workbench image back FIRST, then revert-settings-labels.sql, BEFORE
-- revert-settings-defaults.sql and the reverts of 750, 720, 700, 550, 490, 400.
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.settings_keys WHERE key IN ('library.recent_size', 'library.how_far_out', 'podcast.default_format')
                   HAVING count(*) = 3) THEN
        RAISE EXCEPTION 'settings labels: slot 730 (init-settings-defaults.sql, the Library and Podcast keys) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

-- ── 1. the columns ───────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.settings_keys ADD COLUMN IF NOT EXISTS unit TEXT;
ALTER TABLE public.settings_keys ADD COLUMN IF NOT EXISTS unit_divisor NUMERIC NOT NULL DEFAULT 1;
ALTER TABLE public.settings_keys ADD COLUMN IF NOT EXISTS retired BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.settings_keys DROP CONSTRAINT IF EXISTS settings_keys_unit_divisor_check;
ALTER TABLE public.settings_keys ADD CONSTRAINT settings_keys_unit_divisor_check CHECK (unit_divisor > 0);
ALTER TABLE public.settings_keys DROP CONSTRAINT IF EXISTS settings_keys_unit_check;
ALTER TABLE public.settings_keys ADD CONSTRAINT settings_keys_unit_check CHECK (unit IS NULL OR (btrim(unit) <> '' AND length(unit) <= 40));

-- ── 2. the two bookkeeping tables (owner only: no role but the owner and a superuser reads or writes them) ──────────
CREATE TABLE IF NOT EXISTS public.settings_labels_prior (
    key           TEXT PRIMARY KEY,
    label         TEXT NOT NULL,
    help          TEXT NOT NULL,
    default_value JSONB,
    validation    JSONB NOT NULL,
    editable      BOOLEAN NOT NULL
);
CREATE TABLE IF NOT EXISTS public.settings_labels_remap (
    owner_sub   TEXT NOT NULL,
    key         TEXT NOT NULL,
    old_value   JSONB NOT NULL,
    old_version INT NOT NULL,
    new_value   JSONB NOT NULL,
    new_version INT NOT NULL,
    PRIMARY KEY (owner_sub, key)
);
DO $$
DECLARE r RECORD; t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['public.settings_labels_prior', 'public.settings_labels_remap'] LOOP
        EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', t);
        FOR r IN SELECT DISTINCT ro.rolname AS grantee
                   FROM pg_class cl, aclexplode(cl.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
                  WHERE cl.oid = t::regclass AND NOT ro.rolsuper AND ro.oid <> cl.relowner
        LOOP
            EXECUTE format('REVOKE ALL ON %s FROM %I', t, r.grantee);
        END LOOP;
        EXECUTE format('REVOKE ALL ON %s FROM service_role', t);
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    END LOOP;
END $$;

-- ── 3. the registry text: label, help, unit and the words of each value ─────────────────────────────────────────
-- (key, label, help, unit, unit_divisor, validation merged over the row's own)
CREATE TEMP TABLE slot811_rows (key TEXT PRIMARY KEY, label TEXT NOT NULL, help TEXT NOT NULL, unit TEXT, divisor NUMERIC NOT NULL, merge JSONB NOT NULL) ON COMMIT DROP;
INSERT INTO slot811_rows (key, label, help, unit, divisor, merge) VALUES
    ('digest.window_hours', 'Mail in the digest', 'How far back the daily digest looks for mail.', 'hours', 1, '{}'),
    ('podcast.default_format', 'Starting format for a new episode',
        'The format the new-episode form starts with. You can still choose another one for each episode.', NULL, 1, '{"picker":"podcast_format"}'),
    ('podcast.episode_minutes', 'Episode length', 'About how long a new episode runs.', 'minutes', 1, '{}'),
    ('refinery.brainstorm', 'Suggest angles on my ideas',
        'After research on one of your ideas, add a short reply suggesting angles to try. Off: no suggestions on your ideas. The service-wide switch stays the master: this can turn it off for you, not on.', NULL, 1, '{}'),
    ('refinery.dormancy_days', 'A quiet idea rests after',
        'A researched idea you have not touched goes to rest after this long; editing it brings it back. Never: your ideas do not rest on their own.', 'days', 1,
        '{"min":0,"max":365,"labels":{"0":"Never"}}'),
    ('refinery.resurface_max_dist', 'What brings a resting idea back',
        'How closely related a resting idea of yours must be to the research on a new idea to be named there. Smaller is stricter; 0 is identical.', 'distance', 1, '{}'),
    ('research.default_depth', 'How deep a run goes',
        'The depth the Start research dialog offers first. You can still choose another depth for each run.', NULL, 1,
        '{"labels":{"quick":"Quick","standard":"Standard","deep":"Deep"}}'),
    ('research.ask_over_fetch', 'Ask me before a run reads more than',
        'The Start research dialog asks you to confirm when a run may read more pages than this. It cannot be higher than the most pages a run may read at all (set by an admin).', 'pages', 1, '{}'),
    ('research.sources_default', 'Sources for my research',
        'Credible sources only: research reads no forums, Q&A sites or social posts. With community sources: they are read too, labelled, and never make a claim credible on their own.', NULL, 1,
        '{"labels":{"credible":"Credible sources only","community":"Credible and community sources"}}'),
    ('library.how_far_out', 'How far out the Library looks',
        'How many steps from what you open the Library follows to show related items: 1 is direct relations only, 2 adds the relations of those.', 'steps', 1,
        '{"min":1,"max":2,"options":[1,2],"labels":{"1":"1 step","2":"2 steps"}}'),
    ('library.recent_size', 'Recently viewed keeps',
        'How many opened items Recently viewed keeps, newest first.', 'items', 1,
        '{"min":5,"max":15,"options":[5,8,10,15],"labels":{"5":"5 items","8":"8 items","10":"10 items","15":"15 items"}}'),
    ('library.clear_on_signout', 'Clear Recently viewed when I sign out',
        'On: Recently viewed starts empty the next time you sign in. Off: it is kept between visits.', NULL, 1, '{}'),
    ('ui.theme', 'Theme', 'Light, dark, or follow the device you are using.', NULL, 1,
        '{"labels":{"light":"Light","dark":"Dark","system":"Follow my device"}}'),
    ('ui.accent', 'Accent colour', 'The colour used for links, buttons and highlights.', NULL, 1,
        '{"labels":{"teal":"Teal","indigo":"Indigo","amber":"Amber","rose":"Rose","slate":"Slate"}}'),
    ('ui.density', 'Density', 'How much room there is between rows and controls.', NULL, 1,
        '{"labels":{"comfortable":"Comfortable","compact":"Compact"}}'),
    ('ui.text_size', 'Text size', 'The size of body text, in pixels.', NULL, 1,
        '{"labels":{"13":"13 px","14":"14 px","15":"15 px","16":"16 px","18":"18 px"}}'),
    ('ui.start_screen', 'Start screen', 'The screen the workbench opens on.', NULL, 1,
        '{"labels":{"home":"Home","research":"Research","chat":"Chat","documents":"Documents","ideas":"Ideas","podcasts":"Podcasts","library":"Library"}}'),
    ('notify.sign_in_new_device', 'Sign-in from a new device', 'Not detected yet. When it is, this alert is always on and cannot be switched off.', NULL, 1,
        '{"labels":{"on":"Always on"}}'),
    ('research.max_fetch', 'Pages a run may read', 'The most pages one research run may read.', 'pages', 1, '{}'),
    ('research.max_fetch_timeouts', 'Timed-out pages before a run stops', 'A run stops after this many pages fail to load in time. 0 means no limit.', 'pages', 1, '{}'),
    ('research.max_rounds', 'Follow-up rounds', 'The most follow-up rounds a run may make while it looks for more.', 'rounds', 1, '{}'),
    ('research.relevant_target', 'Relevant pages a run aims for', 'A run keeps gathering below this many relevant pages while it has searches left.', 'pages', 1, '{}'),
    ('research.max_wall_ms', 'Time limit per run', 'The longest a research run may take. The value is stored in milliseconds and shown in minutes.', 'minutes', 60000, '{}'),
    ('research.search_k', 'Search results per query', 'How many results each search query brings back.', 'results', 1, '{}'),
    ('research.confidence_floor', 'Confidence floor', 'Below this confidence a hit is only a lead and is never kept as a finding.', 'confidence', 1, '{}'),
    ('research.reuse_max_distance', 'How close a stored claim must be to be reused', 'Stored claims farther than this from the question are not reused. Smaller is stricter.', 'distance', 1, '{}'),
    ('research.kb_sources_k', 'Stored sources folded in per run', 'How many sources already stored are read into a run. 0 means none.', 'sources', 1, '{}'),
    ('curator.shortlist_k', 'Candidate threads considered', 'How many existing threads the curator weighs for each new claim.', 'threads', 1, '{}'),
    ('curator.new_thread_min_confidence', 'Confidence needed to start a new thread', 'Below this confidence a claim joins the closest existing thread instead.', 'confidence', 1, '{}'),
    ('curator.merge_floor_distance', 'How alike two threads must be to merge', 'Threads closer than this are candidates to merge.', 'distance', 1, '{}'),
    ('curator.conflict_distance', 'How alike two claims must be to be checked for a contradiction', 'A new claim this close to a claim in a thread is checked for contradiction.', 'distance', 1, '{}');

-- the previous text, written once (a re-run never overwrites it)
INSERT INTO public.settings_labels_prior (key, label, help, default_value, validation, editable)
SELECT k.key, k.label, k.help, k.default_value, k.validation, k.editable
  FROM public.settings_keys k
 WHERE k.key IN (SELECT key FROM slot811_rows UNION ALL SELECT 'digest.send_time' UNION ALL SELECT 'podcast.team')
ON CONFLICT (key) DO NOTHING;

UPDATE public.settings_keys k
   SET label = r.label, help = r.help, unit = r.unit, unit_divisor = r.divisor, validation = k.validation || r.merge
  FROM slot811_rows r
 WHERE k.key = r.key
   AND (k.label IS DISTINCT FROM r.label OR k.help IS DISTINCT FROM r.help OR k.unit IS DISTINCT FROM r.unit
        OR k.unit_divisor IS DISTINCT FROM r.divisor OR k.validation IS DISTINCT FROM (k.validation || r.merge));

-- D4: Recently viewed defaults to 8 (a person who never stored a value follows the new default; one who did keeps it)
UPDATE public.settings_keys SET default_value = '8'::jsonb WHERE key = 'library.recent_size' AND default_value IS DISTINCT FROM '8'::jsonb;

-- retired: no longer a setting (the stored values stay; the services that read them keep reading)
UPDATE public.settings_keys SET retired = true WHERE key IN ('podcast.team', 'digest.send_time') AND NOT retired;

-- D7: the strictness key (loose lets more leads through, strict keeps only the well supported)
INSERT INTO public.settings_keys (key, tier, type, section, position, label, help, default_value, env_name, read_by, validation, editable, store, tag, unit, unit_divisor, retired) VALUES
    ('research.strictness', 'user', 'enum', 'research', 15, 'How strict a run is',
        'Loose lets more leads through; Strict keeps only well-supported ones. A starting point: you can still choose another for each run.',
        '"balanced"', NULL, 'openbrain-workbench, when the Start research dialog opens (kept now, applied when the Start research dialog opens)',
        '{"enum":["loose","balanced","strict"],"labels":{"loose":"Loose","balanced":"Balanced","strict":"Strict"}}', true, 'settings', 'only_you', NULL, 1, false)
ON CONFLICT (key) DO UPDATE SET tier = EXCLUDED.tier, type = EXCLUDED.type, section = EXCLUDED.section, position = EXCLUDED.position,
    label = EXCLUDED.label, help = EXCLUDED.help, default_value = EXCLUDED.default_value, env_name = EXCLUDED.env_name,
    read_by = EXCLUDED.read_by, validation = EXCLUDED.validation, editable = EXCLUDED.editable, store = EXCLUDED.store, tag = EXCLUDED.tag,
    unit = EXCLUDED.unit, unit_divisor = EXCLUDED.unit_divisor, retired = EXCLUDED.retired;

-- ── 4. what a registry limit says, in words ─────────────────────────────────────────────────────────────────────
-- setting_human_list: 'a', 'a or b', 'a, b or c'
CREATE OR REPLACE FUNCTION public.setting_human_list(p_items TEXT[])
RETURNS TEXT
LANGUAGE sql IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT CASE WHEN array_length(p_items, 1) IS NULL THEN ''
                WHEN array_length(p_items, 1) = 1 THEN p_items[1]
                ELSE array_to_string(p_items[1:array_length(p_items, 1) - 1], ', ') || ' or ' || p_items[array_length(p_items, 1)] END
$$;

-- setting_limits_phrase: the key's limits as one phrase, in its unit: "3 to 30 minutes", "5, 8, 10 or 15 items", "at least 1 page";
-- NULL for a key with no number or no limit
CREATE OR REPLACE FUNCTION public.setting_limits_phrase(p_key TEXT)
RETURNS TEXT
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    k  public.settings_keys%ROWTYPE;
    v  JSONB;
    u  TEXT;
    d  NUMERIC;
    xs TEXT[];
BEGIN
    SELECT * INTO k FROM public.settings_keys WHERE key = p_key;
    IF NOT FOUND OR k.type NOT IN ('integer', 'number') THEN RETURN NULL; END IF;
    v := k.validation; d := k.unit_divisor; u := COALESCE(' ' || k.unit, '');
    IF jsonb_typeof(v -> 'options') = 'array' AND jsonb_array_length(v -> 'options') > 0 THEN
        SELECT array_agg(trim_scale(e::numeric / d)::text ORDER BY e::numeric) INTO xs FROM jsonb_array_elements_text(v -> 'options') e;
        RETURN public.setting_human_list(xs) || u;
    ELSIF v ? 'min' AND v ? 'max' THEN
        RETURN trim_scale((v ->> 'min')::numeric / d)::text || ' to ' || trim_scale((v ->> 'max')::numeric / d)::text || u;
    ELSIF v ? 'min' THEN
        RETURN 'at least ' || trim_scale((v ->> 'min')::numeric / d)::text || u;
    ELSIF v ? 'max' THEN
        RETURN 'at most ' || trim_scale((v ->> 'max')::numeric / d)::text || u;
    END IF;
    RETURN NULL;
END;
$$;

-- setting_limits_problem: NULL = nothing to say (another rule may still refuse the value); else the refusal in words with the
-- limits. Judges a number against its options / range and an enum against its tokens; any other type is left to setting_problem().
CREATE OR REPLACE FUNCTION public.setting_limits_problem(p_key TEXT, p_value JSONB)
RETURNS TEXT
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    k  public.settings_keys%ROWTYPE;
    v  JSONB;
    n  NUMERIC;
    ph TEXT;
    ok BOOLEAN := true;
    xs TEXT[];
BEGIN
    SELECT * INTO k FROM public.settings_keys WHERE key = p_key;
    IF NOT FOUND OR p_value IS NULL THEN RETURN NULL; END IF;
    v := k.validation;
    IF k.type IN ('integer', 'number') AND jsonb_typeof(p_value) = 'number' THEN
        n := (p_value #>> '{}')::numeric;
        IF k.type = 'integer' AND n <> trunc(n) THEN RETURN NULL; END IF;   -- "must be a whole number": setting_problem's words
        IF jsonb_typeof(v -> 'options') = 'array' AND jsonb_array_length(v -> 'options') > 0 THEN
            ok := EXISTS (SELECT 1 FROM jsonb_array_elements_text(v -> 'options') e WHERE e::numeric = n);
        END IF;
        IF ok AND v ? 'min' AND n < (v ->> 'min')::numeric THEN ok := false; END IF;
        IF ok AND v ? 'max' AND n > (v ->> 'max')::numeric THEN ok := false; END IF;
        IF ok THEN RETURN NULL; END IF;
        ph := public.setting_limits_phrase(p_key);
        IF ph ~ '^[0-9.]+ to [0-9.]+' THEN ph := 'between ' || replace(ph, ' to ', ' and '); END IF;   -- a range reads "between 3 and 30 minutes"
        RETURN format('must be %s (%s is not allowed)', COALESCE(ph, 'within its limits'), trim_scale(round(n / k.unit_divisor, 1))::text);
    ELSIF k.type = 'enum' AND jsonb_typeof(p_value) = 'string' AND jsonb_typeof(v -> 'enum') = 'array' THEN
        IF v -> 'enum' ? (p_value #>> '{}') THEN RETURN NULL; END IF;
        SELECT array_agg(COALESCE(v -> 'labels' ->> e, e) ORDER BY ord) INTO xs FROM jsonb_array_elements_text(v -> 'enum') WITH ORDINALITY AS t (e, ord);
        RETURN format('must be one of: %s (%s is not a choice)', public.setting_human_list(xs), left(p_value #>> '{}', 40));
    END IF;
    RETURN NULL;
END;
$$;

-- the two triggers: the words are the same whoever writes (the route, PostgREST, psql). They fire BEFORE slot 400's guard and
-- slot 730's rules / bounds (a trigger name sorts before "trg_user_settings_guard" / "trg_contract_settings_bounds").
CREATE OR REPLACE FUNCTION public.trg_user_settings_0_limits()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE why TEXT; gone BOOLEAN; kt TEXT; ed BOOLEAN;
BEGIN
    SELECT retired, tier, editable INTO gone, kt, ed FROM public.settings_keys WHERE key = NEW.key;
    IF gone THEN RAISE EXCEPTION '% is not a setting any more', NEW.key USING ERRCODE = '42501'; END IF;
    -- an unknown key, an admin key, a read-only key: slot 400's guard answers those (its own SQLSTATE), not this trigger
    IF kt IS DISTINCT FROM 'user' OR NOT COALESCE(ed, false) THEN RETURN NEW; END IF;
    why := public.setting_limits_problem(NEW.key, NEW.value);
    IF why IS NOT NULL THEN RAISE EXCEPTION '%: %', NEW.key, why USING ERRCODE = '22023'; END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_user_settings_0_limits ON public.user_settings;
CREATE TRIGGER trg_user_settings_0_limits BEFORE INSERT OR UPDATE ON public.user_settings
    FOR EACH ROW EXECUTE FUNCTION public.trg_user_settings_0_limits();

CREATE OR REPLACE FUNCTION public.trg_contract_settings_0_limits()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE why TEXT;
BEGIN
    IF EXISTS (SELECT 1 FROM public.settings_keys k WHERE k.key = NEW.key AND k.tier = 'admin' AND k.store = 'settings') THEN
        why := public.setting_limits_problem(NEW.key, NEW.value);
        IF why IS NOT NULL THEN RAISE EXCEPTION '%: %', NEW.key, why USING ERRCODE = '22023'; END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_contract_settings_0_limits ON public.contract_settings;
CREATE TRIGGER trg_contract_settings_0_limits BEFORE INSERT OR UPDATE ON public.contract_settings
    FOR EACH ROW EXECUTE FUNCTION public.trg_contract_settings_0_limits();

REVOKE ALL ON FUNCTION public.setting_human_list(TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.setting_limits_phrase(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.setting_limits_problem(TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.trg_user_settings_0_limits() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.trg_contract_settings_0_limits() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.setting_human_list(TEXT[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.setting_limits_phrase(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.setting_limits_problem(TEXT, JSONB) TO service_role;

-- ── 5. existing values survive: the nearest option (the lower on a tie), the old value kept for the revert ──────────
INSERT INTO public.settings_labels_remap (owner_sub, key, old_value, old_version, new_value, new_version)
SELECT u.owner_sub, u.key, u.value, u.version, to_jsonb(m.pick), u.version + 1
  FROM public.user_settings u
  JOIN (VALUES ('library.recent_size', ARRAY[5, 8, 10, 15]), ('library.how_far_out', ARRAY[1, 2])) AS o (key, opts) ON o.key = u.key
  CROSS JOIN LATERAL (SELECT x AS pick FROM unnest(o.opts) AS x ORDER BY abs(x - (u.value #>> '{}')::numeric), x LIMIT 1) m
 WHERE jsonb_typeof(u.value) = 'number' AND NOT ((u.value #>> '{}')::numeric = ANY (o.opts::numeric[]))
ON CONFLICT (owner_sub, key) DO NOTHING;

UPDATE public.user_settings u
   SET value = r.new_value, version = r.new_version, updated_at = now(), updated_by = 'migration slot 811'
  FROM public.settings_labels_remap r
 WHERE r.owner_sub = u.owner_sub AND r.key = u.key AND u.value = r.old_value AND u.version = r.old_version;

COMMIT;
NOTIFY pgrst, 'reload schema';

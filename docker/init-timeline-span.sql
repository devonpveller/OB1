-- ============================================================
-- The Library time strip's remembered span (research-workbench-redesign rwr-lib-timeline). Slot 807.
-- One per-user settings key in slot 400's store (user tier, section 'ui', tag only_you; one value per owner_sub, versioned
-- writes, read and written only for the identity seam's subject through /workbench/settings/:key; no route change, no new
-- table, no new type, no change to setting_problem()):
--   library.timeline_span  string (max 64)  default "this_week"
--     "this_week" | "this_month" | "custom:YYYY-MM-DD..YYYY-MM-DD", optionally followed by ";hidden" (the strip is
--     collapsed to its one-line chip). A custom range is two real calendar days, from <= to, years 2000 to 2100.
--     Identifiers and dates only, never text from a document.
-- The registry's string rules (text, at most 64 characters, no control characters, no credential shape) judge every write
-- through the workbench; a trigger on user_settings applies the span's own shape to ANY writer (the workbench, PostgREST,
-- psql as the app role): a reversed range, an impossible day or an unknown preset is refused with SQLSTATE 22023 and a
-- clean message (the workbench answers 400 with it).
-- Rights: nothing is granted or revoked; user_settings keeps slot 400's rights (service_role). The row sits in section 'ui',
-- which slot 490 owns, so 807 depends on 490 at ROLLBACK: revert 807 BEFORE revert-ui-state.sql (and before revert-settings-tags.sql).
-- Additive and idempotent: a re-run restores exactly what is written here. Fresh-volume slot 807 (after 400, 490, 550, 730);
-- live: after those and a fresh DB backup, psql -f BEFORE the new workbench-app image (without the row the strip cannot
-- remember a span: the app says so and starts on This week). Check: check-timeline-span.sql (read-only).
-- Revert: put the previous workbench-app image back FIRST, then revert-timeline-span.sql (discards every person's stored span
-- and tombstone and the trigger; the catalog is then exactly as before slot 807).
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

CREATE OR REPLACE FUNCTION public.timeline_span_problem(p_value JSONB)
RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    s TEXT;
    body TEXT;
    d_from DATE;
    d_to DATE;
BEGIN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN RETURN 'a span is text such as this_week'; END IF;
    s := p_value #>> '{}';
    body := regexp_replace(s, ';hidden$', '');
    IF body IN ('this_week', 'this_month') THEN RETURN NULL; END IF;
    IF body !~ '^custom:[0-9]{4}-[0-9]{2}-[0-9]{2}\.\.[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RETURN 'a span is this_week, this_month or custom:YYYY-MM-DD..YYYY-MM-DD, optionally followed by ;hidden';
    END IF;
    BEGIN
        d_from := substr(body, 8, 10)::date;
        d_to := substr(body, 20, 10)::date;
    EXCEPTION WHEN others THEN
        RETURN 'a custom span needs two real calendar days';
    END;
    IF to_char(d_from, 'YYYY-MM-DD') <> substr(body, 8, 10) OR to_char(d_to, 'YYYY-MM-DD') <> substr(body, 20, 10) THEN
        RETURN 'a custom span needs two real calendar days';
    END IF;
    IF d_from > d_to THEN RETURN 'a custom span starts on or before the day it ends'; END IF;
    IF d_from < DATE '2000-01-01' OR d_to > DATE '2100-12-31' THEN RETURN 'a custom span lies between 2000 and 2100'; END IF;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_timeline_span_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    why TEXT;
BEGIN
    why := public.timeline_span_problem(NEW.value);
    IF why IS NOT NULL THEN RAISE EXCEPTION 'library.timeline_span: %', why USING ERRCODE = '22023'; END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_timeline_span_guard ON public.user_settings;
CREATE TRIGGER trg_timeline_span_guard BEFORE INSERT OR UPDATE ON public.user_settings
    FOR EACH ROW WHEN (NEW.key = 'library.timeline_span') EXECUTE FUNCTION public.trg_timeline_span_guard();

INSERT INTO public.settings_keys (key, tier, type, section, position, label, help, default_value, env_name, read_by, validation, editable, store, tag) VALUES
    ('library.timeline_span', 'user', 'string', 'ui', 150, 'Library time span',
        'The span the Library time strip shows (This week, This month or a custom range) and whether the strip is hidden. Dates only, never text. Unset: This week.',
        '"this_week"', NULL, 'openbrain-workbench-app, when the Library opens and whenever the span changes', '{"max_len":64,"ref":"timeline_span"}', true, 'settings', 'only_you')
ON CONFLICT (key) DO UPDATE SET
    tier = EXCLUDED.tier, type = EXCLUDED.type, section = EXCLUDED.section, position = EXCLUDED.position,
    label = EXCLUDED.label, help = EXCLUDED.help, default_value = EXCLUDED.default_value, env_name = EXCLUDED.env_name,
    read_by = EXCLUDED.read_by, validation = EXCLUDED.validation, editable = EXCLUDED.editable, store = EXCLUDED.store,
    tag = EXCLUDED.tag;

COMMIT;
NOTIFY pgrst, 'reload schema';

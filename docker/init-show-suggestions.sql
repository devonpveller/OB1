-- ============================================================
-- Show suggestions (research-workbench-redesign rwr-suggest-key, V9). Slot 815.
-- Insights part B offers two suggestion cards, Next to your interests and Edges warming up. The person turns both off in Settings > Library, and
-- they stay off: ONE per-user settings key in slot 400's store, tag only_you, written and read only for the identity seam's subject through
-- /workbench/settings/:key (no route change, no new type, no new function):
--   library.show_suggestions   boolean, default true   (a person who never set it sees the suggestions)
-- The generic boolean branch of setting_problem() judges it: only true or false is stored; null, the text "false", a number, an object or a list is
-- refused (400, nothing stored), and a stale version is refused (409). The Settings screen lists it with the other Library keys (a key of the
-- library. prefix is the Library section); the Insights screen reads it (SUGGESTIONS_KEY in insights-b-data.ts) and, with it false, shows neither
-- card and reads neither list. Nothing about it is kept in the browser. Under act-as it is an ordinary setting.
-- Position 135: between library.clear_on_signout (130) and library.hidden_suggestions (140). read_by names the screen that applies it NOW (it is not
-- one of the "kept now, applied when ... opens" keys of slot 730, so the row carries no "Kept now" note).
-- Slot 815 sits ON slots 400 + 490 + 550 + 730 (section 'ui', the tag column, the Library keys). Additive and idempotent: one row, upserted by key.
-- Fresh-volume slot 815; live: after those, a fresh DB backup, psql -f BEFORE the new workbench-app image. Check: check-show-suggestions.sql
-- (read-only). Revert: previous workbench-app image back FIRST, then revert-show-suggestions.sql (deletes the key and every person's stored
-- choice, so suggestions show again for everyone; nothing else changes).
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO public.settings_keys (key, tier, type, section, position, label, help, default_value, env_name, read_by, validation, editable, store, tag) VALUES
    ('library.show_suggestions', 'user', 'boolean', 'ui', 135, 'Show suggestions',
        'On: Insights offers Next to your interests and Edges warming up. Off: both are hidden and Insights says so. Kept with your account, so it stays as you set it in any browser.',
        'true', NULL, 'openbrain-workbench-app Insights (Next to your interests, Edges warming up)', '{}', true, 'settings', 'only_you')
ON CONFLICT (key) DO UPDATE SET
    tier = EXCLUDED.tier, type = EXCLUDED.type, section = EXCLUDED.section, position = EXCLUDED.position,
    label = EXCLUDED.label, help = EXCLUDED.help, default_value = EXCLUDED.default_value, env_name = EXCLUDED.env_name,
    read_by = EXCLUDED.read_by, validation = EXCLUDED.validation, editable = EXCLUDED.editable, store = EXCLUDED.store,
    tag = EXCLUDED.tag;

COMMIT;
NOTIFY pgrst, 'reload schema';

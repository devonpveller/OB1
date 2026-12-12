-- ============================================================
-- Podcasts tab (research-workbench-redesign rwr-pod-listen, V8 fidelity). Slot 814.
-- The Podcasts Listen view has six tabs (All / Radios / Episodes / In progress / Failed / Pinned). The chosen tab is kept for the person on the
-- SERVER (and nowhere in the browser), so it survives a reload and follows them to any browser: ONE per-user settings key in slot 400's store,
-- tag only_you, written and read only for the identity seam's subject through /workbench/settings/:key (no route change, no new type, no new function):
--   ui.podcasts_tab   enum  all | radios | episodes | progress | failed | pinned   (unset = the default, all)
-- It holds a word from a fixed list and nothing else; the generic enum branch of setting_problem() judges it, so any other value is
-- refused (400, nothing stored). The Settings screen does not list it (the app treats it as app state, settings-data.ts isAppState).
-- Under act-as it behaves like ui.start_screen: an ordinary setting (only the kept_query type is withheld).
-- Position 67: slot 808's kept queries use 60-66, slot 813's ui.documents_sort 70, slot 811 only reshapes existing rows.
-- Slot 814 sits ON slots 400 + 490 + 550 (section 'ui', the tag column). Additive and idempotent: one row, upserted by key.
-- Fresh-volume slot 814; live: after those, a fresh DB backup, psql -f BEFORE the new workbench-app image. Check: check-podcasts-tab.sql
-- (read-only). Revert: previous workbench-app image back FIRST, then revert-podcasts-tab.sql (deletes the key and every person's stored
-- tab; nothing else changes).
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO public.settings_keys (key, tier, type, section, position, label, help, default_value, env_name, read_by, validation, editable, store, tag) VALUES
    ('ui.podcasts_tab', 'user', 'enum', 'ui', 67, 'Podcasts tab',
        'Which tab of the Podcasts list you have open: All, Radios, Episodes, In progress, Failed or Pinned. Unset: All.',
        NULL, NULL, 'openbrain-workbench-app, when Podcasts opens and when you pick a tab', '{"enum":["all","radios","episodes","progress","failed","pinned"]}', true, 'settings', 'only_you')
ON CONFLICT (key) DO UPDATE SET
    tier = EXCLUDED.tier, type = EXCLUDED.type, section = EXCLUDED.section, position = EXCLUDED.position,
    label = EXCLUDED.label, help = EXCLUDED.help, default_value = EXCLUDED.default_value, env_name = EXCLUDED.env_name,
    read_by = EXCLUDED.read_by, validation = EXCLUDED.validation, editable = EXCLUDED.editable, store = EXCLUDED.store,
    tag = EXCLUDED.tag;

COMMIT;
NOTIFY pgrst, 'reload schema';

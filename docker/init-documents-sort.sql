-- ============================================================
-- Documents sort (research-workbench-redesign rwr-docs-fid, V8 fidelity). Slot 813.
-- The Documents screen draws a segmented "Sort by Edited / Title / Folder". The choice is kept for the person on the SERVER (and nowhere
-- in the browser), so it survives a reload and follows them to any browser: ONE per-user settings key in slot 400's store, tag only_you,
-- written and read only for the identity seam's subject through /workbench/settings/:key (no route change, no new type, no new function):
--   ui.documents_sort   enum  edited | title | folder   (unset = the default, edited)
-- It holds a word from a fixed list and nothing else; the generic enum branch of setting_problem() judges it, so any other value is
-- refused (400, nothing stored). The Settings screen does not list it (the app treats it as app state, settings-data.ts isAppState).
-- Slot 813 sits ON slots 400 + 490 + 550 (section 'ui', the tag column). Additive and idempotent: one row, upserted by key.
-- Fresh-volume slot 813; live: after those, a fresh DB backup, psql -f BEFORE the new workbench-app image. Check: check-documents-sort.sql
-- (read-only). Revert: previous workbench-app image back FIRST, then revert-documents-sort.sql (deletes the key and every person's stored
-- sort; nothing else changes).
-- ============================================================
\set ON_ERROR_STOP on
-- V8 landing R10: every enum token carries its words in validation.labels (slot 811's rule, check-settings-labels.sql
-- enum_token_without_label): Edited / Title / Folder, as the Documents screen says them (docs-data.ts SORTS). They sit in this row's own validation value, so this file needs nothing of 811 and
-- applies the same with or without it, in any order; 811's init and revert touch only their own key list, never this row.
BEGIN;

INSERT INTO public.settings_keys (key, tier, type, section, position, label, help, default_value, env_name, read_by, validation, editable, store, tag) VALUES
    ('ui.documents_sort', 'user', 'enum', 'ui', 70, 'Documents sort',
        'How the Documents list is ordered: by when it was edited, by title or by folder. Unset: edited.',
        NULL, NULL, 'openbrain-workbench-app, when Documents opens and when you pick a sort', '{"enum":["edited","title","folder"],"labels":{"edited":"Edited","title":"Title","folder":"Folder"}}', true, 'settings', 'only_you')
ON CONFLICT (key) DO UPDATE SET
    tier = EXCLUDED.tier, type = EXCLUDED.type, section = EXCLUDED.section, position = EXCLUDED.position,
    label = EXCLUDED.label, help = EXCLUDED.help, default_value = EXCLUDED.default_value, env_name = EXCLUDED.env_name,
    read_by = EXCLUDED.read_by, validation = EXCLUDED.validation, editable = EXCLUDED.editable, store = EXCLUDED.store,
    tag = EXCLUDED.tag;

COMMIT;
NOTIFY pgrst, 'reload schema';

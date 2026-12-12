-- Revert init-settings-labels.sql (rwr-set-labels-api, slot 811).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-settings-labels.sql
-- Puts every registry row slot 811 changed back to the text it had (settings_labels_prior), gives the people whose Recently-viewed size
-- or how-far-out was moved to the nearest option their own value back (settings_labels_remap; only where they have not changed it
-- since), removes research.strictness and every stored value of it, drops the three columns, the two bookkeeping tables, the three
-- functions and the two triggers. After it the catalog is as after slot 730 + 750: byte-identical (schema and registry rows).
-- ORDER: put the PREVIOUS workbench image back FIRST (the new one selects unit, unit_divisor and calls setting_limits_phrase), then
-- run this file, before revert-settings-defaults.sql and the reverts of 750 / 720 / 700 / 550 / 490 / 400.
-- Idempotent: a second run (or a run on a database that never had slot 811) changes nothing.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS trg_user_settings_0_limits ON public.user_settings;
DROP TRIGGER IF EXISTS trg_contract_settings_0_limits ON public.contract_settings;
DROP FUNCTION IF EXISTS public.trg_user_settings_0_limits();
DROP FUNCTION IF EXISTS public.trg_contract_settings_0_limits();
DROP FUNCTION IF EXISTS public.setting_limits_problem(TEXT, JSONB);
DROP FUNCTION IF EXISTS public.setting_limits_phrase(TEXT);
DROP FUNCTION IF EXISTS public.setting_human_list(TEXT[]);

-- the registry rows first (so the old values are valid again), then the people's own values
DO $$
BEGIN
    IF to_regclass('public.settings_labels_prior') IS NOT NULL THEN
        UPDATE public.settings_keys k
           SET label = p.label, help = p.help, default_value = p.default_value, validation = p.validation, editable = p.editable
          FROM public.settings_labels_prior p
         WHERE k.key = p.key;
    END IF;
    IF to_regclass('public.settings_labels_remap') IS NOT NULL THEN
        UPDATE public.user_settings u
           SET value = r.old_value, version = u.version + 1, updated_at = now(), updated_by = 'revert slot 811'
          FROM public.settings_labels_remap r
         WHERE r.owner_sub = u.owner_sub AND r.key = u.key AND u.value = r.new_value AND u.version = r.new_version;
    END IF;
END $$;

DELETE FROM public.user_settings WHERE key = 'research.strictness';
DELETE FROM public.user_setting_tombstones WHERE key = 'research.strictness';
DELETE FROM public.settings_keys WHERE key = 'research.strictness';

DROP TABLE IF EXISTS public.settings_labels_remap;
DROP TABLE IF EXISTS public.settings_labels_prior;

ALTER TABLE public.settings_keys DROP CONSTRAINT IF EXISTS settings_keys_unit_check;
ALTER TABLE public.settings_keys DROP CONSTRAINT IF EXISTS settings_keys_unit_divisor_check;
ALTER TABLE public.settings_keys DROP COLUMN IF EXISTS retired;
ALTER TABLE public.settings_keys DROP COLUMN IF EXISTS unit_divisor;
ALTER TABLE public.settings_keys DROP COLUMN IF EXISTS unit;

COMMIT;
NOTIFY pgrst, 'reload schema';

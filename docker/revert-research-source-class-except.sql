-- ============================================================
-- Revert slot 760 (rw-source-class-except). Run it BEFORE revert-research-sources.sql (that file drops source_class_of).
-- Restores source_class_of and source_class_def_ok from the copies slot 760 saved, puts the forum-paths row back as slot 750 seeded
-- it (/u/ and /c/ on any host), removes the credible-exceptions and community-user-paths rows, re-classifies every source ONCE
-- (the registry statement triggers are off inside the transaction) and asserts drift 0. Same lock and off-hours rule as slot 760.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
    IF to_regclass('public.research_source_class_except_saved') IS NULL THEN
        RAISE EXCEPTION 'revert-research-source-class-except: research_source_class_except_saved is missing - slot 760 was not applied here';
    END IF;
END $$;

ALTER TABLE public.contract_registry_entries DISABLE TRIGGER trg_source_classes_changed_ins;
ALTER TABLE public.contract_registry_entries DISABLE TRIGGER trg_source_classes_changed_upd;
ALTER TABLE public.contract_registry_entries DISABLE TRIGGER trg_source_classes_changed_del;

DELETE FROM public.contract_registry_entries
 WHERE registry = 'source_classes' AND key IN ('credible-exceptions', 'community-user-paths');
UPDATE public.contract_registry_entries r SET definition = s.def::jsonb
  FROM public.research_source_class_except_saved s
 WHERE s.fn = 'row:forum-paths' AND r.registry = 'source_classes' AND r.key = 'forum-paths';

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT fn, def FROM public.research_source_class_except_saved WHERE fn NOT LIKE 'row:%' LOOP
        EXECUTE r.def;
    END LOOP;
END $$;

SELECT public.source_classes_reclassify();
ALTER TABLE public.contract_registry_entries ENABLE TRIGGER trg_source_classes_changed_ins;
ALTER TABLE public.contract_registry_entries ENABLE TRIGGER trg_source_classes_changed_upd;
ALTER TABLE public.contract_registry_entries ENABLE TRIGGER trg_source_classes_changed_del;
DO $$
DECLARE d BIGINT := public.source_community_drift();
BEGIN
    IF d <> 0 THEN
        RAISE EXCEPTION 'revert-research-source-class-except: % source(s) carry a stored class that differs from source_class_of - rolled back', d;
    END IF;
END $$;

DROP TABLE public.research_source_class_except_saved;
COMMIT;

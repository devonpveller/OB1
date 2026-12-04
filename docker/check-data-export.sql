-- Read-only check of slot 793 (rwr-data-export): run after init-data-export.sql (or on the live DB after it).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-data-export.sql
-- Prints one row per check; ok = t. Changes nothing.
SELECT 'both tables exist with row-level security on' AS check,
       (SELECT count(*) = 2 FROM pg_class WHERE relname IN ('data_export_jobs', 'data_export_files') AND relrowsecurity) AS ok
UNION ALL SELECT 'service_role has no TRUNCATE and cannot UPDATE owner_sub',
       NOT has_table_privilege('service_role', 'public.data_export_jobs', 'TRUNCATE')
       AND NOT has_column_privilege('service_role', 'public.data_export_jobs', 'owner_sub', 'UPDATE')
       AND has_column_privilege('service_role', 'public.data_export_jobs', 'state', 'UPDATE')
UNION ALL SELECT 'five registry entries',
       (SELECT count(*) = 5 FROM public.contract_registry_entries WHERE registry IN ('data_export_scopes', 'data_export_formats'))
UNION ALL SELECT 'the private-sources list function is executable by ob_workbench alone',
       NOT has_function_privilege('service_role', 'public.owner_private_export_sources(text,uuid,int)', 'EXECUTE')
       AND NOT has_function_privilege('public', 'public.owner_private_export_sources(text,uuid,int)', 'EXECUTE')
       AND (NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench')
            OR has_function_privilege('ob_workbench', 'public.owner_private_export_sources(text,uuid,int)', 'EXECUTE'));

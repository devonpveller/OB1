-- check-research-source-class-except.sql - rw-source-class-except (slot 760): is the classifier in the shape the slot leaves it?
-- Also catches a later re-run of an OLDER slot 750 that put back a source_class_of without the credible branch (rule classifier_has_no_credible_branch).
-- Read-only (run as the table owner: source_community_drift() is owner-only); prints counts only.
--   psql -X -A -t -q -f check-research-source-class-except.sql
-- Lines: "check: <rule>=<n>" (n = violations; 0 is good), then "check: OK" or "check: FAIL".
WITH r AS (
  SELECT 'exception_row_missing' AS what, 1 - (SELECT count(*) FROM public.contract_registry_entries
      WHERE registry = 'source_classes' AND key = 'credible-exceptions' AND retired_at IS NULL
        AND definition ->> 'kind' = 'credible' AND (definition ->> 'order')::int = 0
        AND definition -> 'host_patterns' @> '"(^|\\.)weforum\\.org$"'::jsonb) AS n
  UNION ALL SELECT 'user_paths_row_missing', 1 - (SELECT count(*) FROM public.contract_registry_entries
      WHERE registry = 'source_classes' AND key = 'community-user-paths' AND retired_at IS NULL AND definition ->> 'kind' = 'forum')
  UNION ALL SELECT 'forum_paths_still_any_host_u_c', (SELECT count(*) FROM public.contract_registry_entries
      WHERE registry = 'source_classes' AND key = 'forum-paths' AND (definition -> 'path_patterns')::text LIKE '%(u|c)%')
  UNION ALL SELECT 'credible_entry_not_first', (SELECT count(*) FROM public.contract_registry_entries c
      WHERE c.registry = 'source_classes' AND c.retired_at IS NULL AND c.definition ->> 'kind' = 'credible'
        AND EXISTS (SELECT 1 FROM public.contract_registry_entries o WHERE o.registry = 'source_classes' AND o.retired_at IS NULL
                      AND o.definition ->> 'kind' <> 'credible' AND (o.definition ->> 'order')::int <= (c.definition ->> 'order')::int))
  UNION ALL SELECT 'weforum_not_credible', (SELECT count(*) FROM unnest(ARRAY['https://www.weforum.org/agenda/x', 'https://weforum.org/']) u
      WHERE public.source_class_of(u, NULL) IS NOT NULL)
  UNION ALL SELECT 'slash_c_u_on_other_host_community', (SELECT count(*) FROM unnest(ARRAY['https://www.nist.gov/c/x', 'https://www.nist.gov/u/x']) u
      WHERE public.source_class_of(u, NULL) IS NOT NULL)
  UNION ALL SELECT 'reddit_user_path_not_community', (SELECT count(*) FROM unnest(ARRAY['https://www.reddit.com/u/x']) u
      WHERE public.source_class_of(u, NULL) IS NULL)
  UNION ALL SELECT 'classifier_has_no_credible_branch', 1 - (SELECT count(*) FROM pg_proc
      WHERE oid = 'public.source_class_of(text,text)'::regprocedure AND pg_get_functiondef(oid) LIKE '%''credible''%')
  UNION ALL SELECT 'definition_check_refuses_credible', (SELECT count(*) FROM (SELECT 1) x WHERE NOT public.source_class_def_ok(
      '{"order":0,"kind":"credible","host_patterns":["a"]}'::jsonb))
  UNION ALL SELECT 'stored_class_drift', public.source_community_drift()
)
SELECT 'check: ' || what || '=' || n FROM r
UNION ALL SELECT 'check: ' || CASE WHEN (SELECT sum(n) FROM r) = 0 THEN 'OK' ELSE 'FAIL' END;

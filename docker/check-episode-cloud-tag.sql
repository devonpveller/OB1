-- Read-only check of slot 761 (rwr-episode-cloud-tag): run after init-episode-cloud-tag.sql (or on the live DB after it).
--   psql -X -A -t -q -v ON_ERROR_STOP=1 -U postgres -d openbrain -f check-episode-cloud-tag.sql
-- Prints one row per rule: check, ok (t / f). Counts only, never a text, an id or an owner. Changes nothing.
SELECT 'the record table exists, has row-level security, and no app role can touch it' AS check,
       to_regclass('public.podcast_episode_cloud_tags') IS NOT NULL
       AND coalesce((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.podcast_episode_cloud_tags')), false)
       AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('service_role', 'authenticated', 'anon', 'ob_workbench', 'ob_app_memory')
                        AND has_table_privilege(r.rolname, 'public.podcast_episode_cloud_tags', 'SELECT,INSERT,UPDATE,DELETE')) AS ok
UNION ALL SELECT 'the three functions exist and are SECURITY DEFINER',
       (SELECT count(*) = 3 FROM pg_proc WHERE oid IN (
            to_regprocedure('public.episode_cloud_state(text,jsonb)'), to_regprocedure('public.episode_cloud_tag(text,uuid,jsonb)'),
            to_regprocedure('public.episode_cloud_untag(text,uuid)')) AND prosecdef)
UNION ALL SELECT 'ob_workbench may execute them; PUBLIC, service_role, authenticated and anon may not',
       coalesce((SELECT bool_and(has_function_privilege('ob_workbench', f, 'EXECUTE')) FROM unnest(ARRAY[
            to_regprocedure('public.episode_cloud_state(text,jsonb)'), to_regprocedure('public.episode_cloud_tag(text,uuid,jsonb)'),
            to_regprocedure('public.episode_cloud_untag(text,uuid)')]) f), false)
       AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY[
            to_regprocedure('public.episode_cloud_state(text,jsonb)'), to_regprocedure('public.episode_cloud_tag(text,uuid,jsonb)'),
            to_regprocedure('public.episode_cloud_untag(text,uuid)')]) f, pg_roles r
            WHERE r.rolname IN ('service_role', 'authenticated', 'anon') AND has_function_privilege(r.rolname, f, 'EXECUTE'))
       AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY[
            to_regprocedure('public.episode_cloud_state(text,jsonb)'), to_regprocedure('public.episode_cloud_tag(text,uuid,jsonb)'),
            to_regprocedure('public.episode_cloud_untag(text,uuid)')]) f WHERE has_function_privilege('public', f, 'EXECUTE'))
UNION ALL SELECT 'every record belongs to the owner of the episode it names',
       (SELECT count(*) = 0 FROM public.podcast_episode_cloud_tags t JOIN public.podcast_episodes e ON e.id = t.episode_id WHERE e.owner_sub <> t.owner_sub)
UNION ALL SELECT 'no record is held by an episode that is not shared (an unshare takes them back)',
       (SELECT count(*) = 0 FROM public.podcast_episode_cloud_tags t JOIN public.podcast_episodes e ON e.id = t.episode_id WHERE NOT e.shared)
-- NOT rules (they would false-alarm on live data): a record whose row has since lost its tag (the owner cleared it by hand) or
-- whose row is gone (the input was deleted) is a legitimate state. Such a record is stale, harmless, and removed by that
-- episode's unshare; this check reports no `f` for it.
UNION ALL SELECT 'no record names a row that belongs to another owner (a record is only ever written for the owner''s own row)',
       (SELECT count(*) = 0 FROM public.podcast_episode_cloud_tags t
         WHERE (t.kind = 'idea' AND EXISTS (SELECT 1 FROM public.ideas s WHERE s.id = t.row_id AND s.owner_sub IS DISTINCT FROM t.owner_sub))
            OR (t.kind = 'report' AND EXISTS (SELECT 1 FROM public.research_private_reports s WHERE s.id = t.row_id AND s.owner_sub IS DISTINCT FROM t.owner_sub))
            OR (t.kind = 'claim' AND EXISTS (SELECT 1 FROM public.inlet_private_claims s WHERE s.id = t.row_id AND s.inlet_owner_sub IS DISTINCT FROM t.owner_sub)))
UNION ALL SELECT 'no row is recorded by two different owners',
       (SELECT count(*) = 0 FROM public.podcast_episode_cloud_tags a JOIN public.podcast_episode_cloud_tags b
          ON a.kind = b.kind AND a.row_id = b.row_id AND a.owner_sub <> b.owner_sub);

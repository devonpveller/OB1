-- ============================================================
-- Check of slot 796 (init-personal-reports-private.sql, rw-personal-reports-private). READ-ONLY; counts only, never content.
--   psql -X -A -t -U postgres -d openbrain -f check-personal-reports-private.sql
-- Before the slot it also says what the move WOULD touch (the rehearsal's count); after it, everything must be 0.
-- The last line is "check: OK" or "check: FAIL".
-- ============================================================
\set ON_ERROR_STOP on
BEGIN READ ONLY;
WITH
rule AS (
    SELECT coalesce(position('rw-personal-reports-private' IN pg_get_functiondef('public.research_job_report_owner(uuid)'::regprocedure)) > 0, false) AS on796),
pjobs AS (
    SELECT j.id FROM public.research_jobs j JOIN public.research_jobs r ON r.id = coalesce(j.root_job_id, j.id)
     WHERE r.request_kind = 'personal'),
links AS (
    SELECT x.job_id, x.sid FROM (
        SELECT j.id AS job_id, j.result -> 'curator' -> 'persist' ->> 'synthesis_id' AS sid FROM public.research_jobs j
         WHERE j.id IN (SELECT id FROM pjobs) AND jsonb_typeof(j.result) = 'object'
        UNION ALL
        SELECT e.job_id, e.payload ->> 'synthesis_id' FROM public.research_job_events e
         WHERE e.type = 'filed' AND e.job_id IN (SELECT id FROM pjobs)) x
     WHERE x.sid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
shared AS (
    SELECT DISTINCT s.id FROM public.sources s JOIN links l ON l.sid::uuid = s.id WHERE s.content_type = 'research_synthesis'),
-- a personal report still shared although no shared job filed it (what the move takes): every job that filed it is
-- personal-rooted or has a report owner (before the slot the rule does not know the personal ones: the root kind decides)
filers AS (
    SELECT j.id AS job_id, j.result -> 'curator' -> 'persist' ->> 'synthesis_id' AS sid FROM public.research_jobs j
     WHERE jsonb_typeof(j.result) = 'object' AND j.result -> 'curator' -> 'persist' ->> 'synthesis_id' IN (SELECT id::text FROM shared)
    UNION ALL
    SELECT e.job_id, e.payload ->> 'synthesis_id' FROM public.research_job_events e
     WHERE e.type = 'filed' AND e.payload ->> 'synthesis_id' IN (SELECT id::text FROM shared)),
movable AS (
    SELECT s.id FROM shared s
     WHERE NOT EXISTS (SELECT 1 FROM filers f
                        WHERE f.sid = s.id::text AND f.job_id NOT IN (SELECT id FROM pjobs)
                          AND NOT EXISTS (SELECT 1 FROM public.research_job_report_owner(f.job_id)))),
c AS (
    SELECT
      (SELECT count(*) FROM pjobs) AS personal_jobs,
      (SELECT count(*) FROM pjobs p WHERE NOT EXISTS (SELECT 1 FROM public.research_job_report_owner(p.id))) AS personal_jobs_without_owner_rule,
      (SELECT count(*) FROM shared) AS personal_reports_in_sources,
      (SELECT count(*) FROM movable) AS personal_reports_to_move,
      (SELECT count(*) FROM public.claims cl WHERE cl.synthesis_id IN (SELECT id FROM movable)) AS their_claims_in_claims,
      (SELECT count(*) FROM public.claim_sources cs WHERE cs.claim_id IN (SELECT cl.id FROM public.claims cl WHERE cl.synthesis_id IN (SELECT id FROM movable))) AS their_edges,
      (SELECT count(*) FROM public.wiki_pages w WHERE w.slug IN (SELECT 'content/source/' || id::text FROM movable)) AS their_leaf_pages,
      (SELECT count(*) FROM public.research_private_reports p WHERE p.idea_id IS NULL AND p.job_id IN (SELECT id FROM pjobs)) AS personal_private_reports,
      (SELECT count(*) FROM public.research_private_reports p WHERE p.idea_id IS NULL AND p.job_id IN (SELECT id FROM pjobs) AND p.migrated_source_id IS NOT NULL) AS personal_private_reports_moved,
      (SELECT count(*) FROM public.research_private_report_claims pc JOIN public.claims cl ON cl.id = pc.claim_id) AS links_to_a_shared_claim,
      -- (the slot's own tables may not exist yet: read through query_to_xml, only when they do)
      CASE WHEN to_regclass('public.personal_reports_batches') IS NULL THEN 0 ELSE
        (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.personal_reports_batches WHERE restored_at IS NULL', false, true, '')))[1]::text::int END AS batches_applied,
      CASE WHEN to_regclass('public.personal_reports_saved') IS NULL THEN 0 ELSE
        (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.personal_reports_saved', false, true, '')))[1]::text::int END AS rule_saved,
      (SELECT count(*) FROM pg_class cl, aclexplode(cl.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
        WHERE cl.relnamespace = 'public'::regnamespace AND cl.relname IN ('personal_reports_saved', 'personal_reports_batches')
          AND NOT ro.rolsuper AND ro.oid <> cl.relowner) AS app_grants_on_796_tables)
SELECT line FROM (
    SELECT 1 AS o, 'slot 796 rule in place=' || (SELECT on796 FROM rule) AS line
    UNION ALL SELECT 2, 'personal jobs=' || personal_jobs FROM c
    UNION ALL SELECT 3, 'personal jobs the report rule does not cover=' || personal_jobs_without_owner_rule FROM c
    UNION ALL SELECT 4, 'personal reports in sources (any filer)=' || personal_reports_in_sources FROM c
    UNION ALL SELECT 5, 'personal reports in sources that the move takes=' || personal_reports_to_move FROM c
    UNION ALL SELECT 6, 'their claims in the shared claims table=' || their_claims_in_claims FROM c
    UNION ALL SELECT 7, 'their claims'' edges=' || their_edges FROM c
    UNION ALL SELECT 8, 'their wiki leaf pages=' || their_leaf_pages FROM c
    UNION ALL SELECT 9, 'personal private reports (no idea)=' || personal_private_reports FROM c
    UNION ALL SELECT 10, 'of them moved by the slot=' || personal_private_reports_moved FROM c
    UNION ALL SELECT 11, 'private-report links naming a shared claim=' || links_to_a_shared_claim FROM c
    UNION ALL SELECT 12, 'move batches applied=' || batches_applied FROM c
    UNION ALL SELECT 13, 'saved rule text=' || rule_saved FROM c
    UNION ALL SELECT 14, 'app-role grants on the slot''s tables=' || app_grants_on_796_tables FROM c
    UNION ALL SELECT 99, 'check: ' || CASE WHEN (SELECT on796 FROM rule) AND personal_jobs_without_owner_rule = 0 AND personal_reports_to_move = 0
                                             AND their_claims_in_claims = 0 AND links_to_a_shared_claim = 0 AND rule_saved = 1
                                             AND app_grants_on_796_tables = 0
                                        THEN 'OK' ELSE 'FAIL' END FROM c
) z ORDER BY o;
ROLLBACK;

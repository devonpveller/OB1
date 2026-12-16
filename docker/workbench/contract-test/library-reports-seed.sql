-- library-reports-seed.sql - rwr-lib-reports-api fix round 1 (D3): a LIVE-LIKE volume for the reports reads, in a disposable lab only.
-- Live (review 1, 2026-12-15): 17,424 sources, 1,888 syntheses, 2,517 jobs, 51,954 job events, 18,080 claims, 25 private reports.
-- Seeded here at or above those counts (psql -v): :src sources, :syn syntheses each citing 5 sources (and carrying a ~3 KB readable
-- prose in metadata, so the metadata is TOASTed as live), :jobs root jobs (owned by 40 people; 60 % filed a synthesis by the curator's
-- hand-off), :events job events, :claims claims (2/3 produced by a synthesis), 25 private reports of lab-vol-owner. Every row is
-- marked 'vol ' (titles / text / query) or lab-vol-*; the lab database is thrown away after the run.
\set ON_ERROR_STOP on
BEGIN;
INSERT INTO public.sources (id, url, title, content, content_type, created_at)
SELECT gen_random_uuid(), 'https://example.org/vol/' || g, 'vol src ' || g, 'body ' || g, 'web_article', now() - make_interval(mins => g)
  FROM generate_series(1, :src) g;
CREATE TEMP TABLE vol_src AS SELECT row_number() OVER () AS n, id FROM public.sources WHERE title LIKE 'vol src %';
CREATE INDEX ON vol_src (n);
INSERT INTO public.sources (id, url, title, content, content_type, research_query, researched_on, created_at, metadata)
SELECT gen_random_uuid(), NULL, 'vol report ' || g, 'Synthesis body ' || g, 'research_synthesis', 'vol query ' || g, CURRENT_DATE,
       now() - make_interval(mins => g),
       jsonb_build_object('source_ids', (SELECT jsonb_agg(v.id::text) FROM vol_src v
                                          WHERE v.n IN (1 + (g * 7) % :src, 1 + (g * 13) % :src, 1 + (g * 31) % :src, 1 + (g * 101) % :src, 1 + (g % 50))),
                          'prose_synthesis', repeat('Readable prose of the report. ', 100))
  FROM generate_series(1, :syn) g;
CREATE TEMP TABLE vol_syn AS SELECT row_number() OVER () AS n, id FROM public.sources WHERE title LIKE 'vol report %';
CREATE INDEX ON vol_syn (n);
INSERT INTO public.research_jobs (id, status, origin, query, result, caller, request_kind, started_at, finished_at, created_at)
SELECT gen_random_uuid(), 'done', 'owui', 'vol job ' || g,
       CASE WHEN g % 10 < 6 THEN jsonb_build_object('curator', jsonb_build_object('persist', jsonb_build_object('synthesis_id',
                 (SELECT s.id::text FROM vol_syn s WHERE s.n = 1 + g % :syn))), 'prose', repeat('job prose ', 50))
            ELSE jsonb_build_object('prose', repeat('job prose ', 50)) END,
       'owui-tool', 'direct', now(), now(), now() - make_interval(mins => g)
  FROM generate_series(1, :jobs) g;
CREATE TEMP TABLE vol_job AS SELECT row_number() OVER () AS n, id FROM public.research_jobs WHERE query LIKE 'vol job %';
CREATE INDEX ON vol_job (n);
INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt)
SELECT j.id, 'lab-vol-user-' || (j.n % 40), 'lab-vol-user-' || (j.n % 40), 'vol prompt ' || j.n FROM vol_job j;
INSERT INTO public.research_job_events (job_id, root_job_id, step_id, type, kind, payload)
SELECT j.id, j.id, 's' || g, 'stage', 'steering', jsonb_build_object('n', g)
  FROM generate_series(1, :events) g JOIN vol_job j ON j.n = 1 + g % :jobs;
INSERT INTO public.claims (id, text, synthesis_id)
SELECT gen_random_uuid(), 'vol claim ' || g, CASE WHEN g % 3 < 2 THEN (SELECT s.id FROM vol_syn s WHERE s.n = 1 + g % :syn) END
  FROM generate_series(1, :claims) g;
INSERT INTO public.research_private_reports (research_key, owner_sub, title, content, research_query, researched_on, metadata)
SELECT 'vol-pr-' || g, 'lab-vol-owner', 'vol private ' || g, 'Private body.', 'vol private question ' || g, CURRENT_DATE,
       jsonb_build_object('source_ids', (SELECT jsonb_agg(v.id::text) FROM vol_src v WHERE v.n IN (1 + g, 2 + g, 3 + g, 4 + g, 5 + g)),
                          'prose_synthesis', repeat('Private prose. ', 200))
  FROM generate_series(1, 25) g;
COMMIT;
ANALYZE public.sources;
ANALYZE public.research_jobs;
ANALYZE public.research_job_events;
ANALYZE public.claims;
ANALYZE public.research_private_reports;
SELECT (SELECT count(*) FROM public.sources) AS sources,
       (SELECT count(*) FROM public.sources WHERE content_type = 'research_synthesis') AS syntheses,
       (SELECT count(*) FROM public.research_jobs) AS jobs,
       (SELECT count(*) FROM public.research_job_events) AS events,
       (SELECT count(*) FROM public.claims) AS claims,
       (SELECT count(*) FROM public.research_private_reports) AS private_reports;

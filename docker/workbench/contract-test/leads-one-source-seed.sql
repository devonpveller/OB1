-- leads-one-source-seed.sql (rw-leads-one-source): INVENTED data at live size for leads() (repo/knowledge.ts).
-- Only for a disposable database built from the initdb chain; never a live one. Deterministic (ids are md5 of a name).
--
--   psql -v ON_ERROR_STOP=1 -d openbrain -f leads-one-source-seed.sql
--
-- Size: 2,600 research jobs, 20,000 admission-trail entries, 60,000 job events (20,000 of type 'source'),
-- 6,000 sources, 300 tombstones. No ANALYZE here: the caller measures with and without statistics
-- (autovacuum is switched off on the seeded tables so that "without" stays without).
--
-- The sources under test (uid('source:<n>')):
--   1  500 leads of its own (trail entries 1..500)        2  a few (entries 501..505, with found_via)
--   3  no lead at all                                     4  tombstoned (no sources row), met by id and by URL
--   5  hidden (retraction committed), with leads          6  unlinked, with leads
\set ON_ERROR_STOP on
-- the live size by default; -v ntrail=2100 -v njobs=400 -v nsources=800 gives the same branches small (old against new, row for row)
\if :{?ntrail}
\else
  \set ntrail 20000
  \set njobs 2600
  \set nsources 6000
\endif
BEGIN;
SET LOCAL session_replication_role = replica; -- no triggers, no FK checks: this is raw invented history

CREATE OR REPLACE FUNCTION pg_temp.uid(t text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3) || '-8' || substr(h, 18, 3) || '-' || substr(h, 21, 12))::uuid
    FROM (SELECT md5(t) AS h) x $$;

ALTER TABLE public.research_jobs SET (autovacuum_enabled = false);
ALTER TABLE public.research_job_events SET (autovacuum_enabled = false);
ALTER TABLE public.research_admission_trail SET (autovacuum_enabled = false);
ALTER TABLE public.research_prompts SET (autovacuum_enabled = false);
ALTER TABLE public.sources SET (autovacuum_enabled = false);
ALTER TABLE public.source_tombstones SET (autovacuum_enabled = false);

-- ideas of another user: their research is private (refinery_id / inlet_ref)
INSERT INTO public.ideas (id, title, owner_sub)
SELECT pg_temp.uid('idea:' || i), 'invented idea ' || i, CASE WHEN i <= 5 THEN 'user-b' ELSE 'user-a' END FROM generate_series(1, 10) i;

-- jobs. n % 20: 0-10 user-a's, 11-12 user-b's, 13 the digest service on a 'service' job, 14 the shared key (hidden),
-- 15 ownerless, 16 derived (nobody's), 17 user-a's but of user-b's idea, 18 user-a's with user-b's refinery inlet,
-- 19 no prompt row, a user-start hand-back of user-a (n % 40 = 19) or an idea hand-back of user-b
INSERT INTO public.research_jobs (id, status, origin, query, request_kind, refinery_id, inlet_ref, branch_kind, parent_job_id, root_job_id, rooted_step_id, anchor, created_at)
SELECT pg_temp.uid('job:' || n), 'done', 'owui', 'invented question ' || n,
       CASE n % 20 WHEN 13 THEN 'service' WHEN 16 THEN 'derived' ELSE 'unclassified' END,
       CASE WHEN n % 20 = 17 THEN pg_temp.uid('idea:' || (1 + n % 5)) END,
       CASE WHEN n % 20 = 18 THEN jsonb_build_object('kind', 'refinery', 'id', pg_temp.uid('idea:' || (1 + n % 5))) END,
       -- every 50th is a branch of another run's tree
       CASE WHEN n % 50 = 7 THEN 'steer' ELSE 'root' END, CASE WHEN n % 50 = 7 THEN pg_temp.uid('job:' || (n - 3)) END,
       CASE WHEN n % 50 = 7 THEN pg_temp.uid('job:' || (n - 3)) END, CASE WHEN n % 50 = 7 THEN 'step-1' END,
       CASE WHEN n % 50 = 7 THEN 'an invented anchor' END,
       timestamptz '2026-01-01' + n * interval '1 hour'
  FROM generate_series(0, :njobs - 1) n;
INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt)
SELECT pg_temp.uid('job:' || n), o, o, 'invented' FROM generate_series(0, :njobs - 1) n,
  LATERAL (SELECT CASE WHEN n % 20 <= 10 OR n % 20 IN (17, 18) THEN 'user-a' WHEN n % 20 IN (11, 12) THEN 'user-b'
                       WHEN n % 20 = 13 THEN 'service:digest' WHEN n % 20 = 14 THEN 'service:shared' END AS o) x
 WHERE o IS NOT NULL;
INSERT INTO public.research_handbacks (id, job_id, purpose, inlet_kind, inlet_id, state, owner_sub)
SELECT pg_temp.uid('handback:' || n), pg_temp.uid('job:' || n),
       CASE WHEN n % 40 = 19 THEN 'user-start' ELSE 'idea-research' END,
       CASE WHEN n % 40 = 19 THEN 'chat' ELSE 'idea' END, 'invented-' || n, 'delivered',
       CASE WHEN n % 40 = 19 THEN 'user-a' ELSE 'user-b' END
  FROM generate_series(0, :njobs - 1) n WHERE n % 20 = 19;
-- and runs under user-a's own prompt that another person's idea formed: private by the hand-back alone
INSERT INTO public.research_handbacks (id, job_id, purpose, inlet_kind, inlet_id, state, owner_sub)
SELECT pg_temp.uid('handback:' || n), pg_temp.uid('job:' || n), 'idea-research', 'idea', 'invented-' || n, 'delivered', 'user-b'
  FROM generate_series(0, :njobs - 1) n WHERE n % 60 = 3;

-- sources: 1..6000 (4 is left out: tombstoned); url https://invented.example/s/<n>
INSERT INTO public.sources (id, url, title, content, content_type, domain, retraction_committed_at, unlinked_at)
SELECT pg_temp.uid('source:' || n), 'https://invented.example/s/' || n, 'invented source ' || n, 'text', 'article', 'general',
       CASE WHEN n = 5 OR (n > 100 AND n % 97 = 0) THEN timestamptz '2026-06-01' END,
       CASE WHEN n = 6 OR (n > 100 AND n % 89 = 0) THEN timestamptz '2026-06-02' END
  FROM generate_series(1, :nsources) n WHERE n <> 4;
INSERT INTO public.source_tombstones (source_id, url, url_key, reason_type, eraser_kind)
SELECT pg_temp.uid('source:' || n), u, public.contract_url_key(u), 'debunked', 'automation'
  FROM (SELECT n, 'https://invented.example/s/' || n AS u FROM generate_series(7000, 7298) n
        UNION ALL SELECT 4, 'https://invented.example/s/4') t;

-- the admission trail: entry i. Its URL is its own, except where it repeats a source's (url_key matches, also in
-- another letter case of scheme and host) or a tombstone's. found_via: an earlier entry.
INSERT INTO public.research_admission_trail (id, job_id, url, url_key, kind, family, score, floor, reasons, found_via, path, source_id, created_at)
SELECT pg_temp.uid('adm:' || i), pg_temp.uid('job:' || (i % :njobs)), u, public.contract_url_key(u),
       (ARRAY['lead', 'lead_path', 'lead_dropped', 'admitted', 'rejected'])[1 + i % 5], 'general', (i % 100) / 100.0, 0.4,
       jsonb_build_array('reason ' || (i % 7)),
       CASE WHEN i IN (501, 502) THEN pg_temp.uid('adm:' || (i + 100)) -- the few-lead source was found via two other entries
            WHEN i BETWEEN 2001 AND 2010 THEN pg_temp.uid('adm:' || (500 + i - 2000)) -- found via the few / others
            WHEN i % 11 = 0 AND i > 20 THEN pg_temp.uid('adm:' || (i - 13)) END,
       CASE WHEN i % 13 = 0 THEN jsonb_build_array('a', 'b') ELSE '[]'::jsonb END,
       CASE WHEN i <= 500 THEN pg_temp.uid('source:1')
            WHEN i BETWEEN 501 AND 505 THEN pg_temp.uid('source:2')
            WHEN i BETWEEN 506 AND 515 THEN pg_temp.uid('source:4')
            WHEN i BETWEEN 516 AND 525 THEN pg_temp.uid('source:5')
            WHEN i BETWEEN 526 AND 535 THEN pg_temp.uid('source:6')
            WHEN i % 3 = 0 THEN pg_temp.uid('source:' || (100 + i % (:nsources - 100)))
            WHEN i % 997 = 0 THEN pg_temp.uid('source:gone:' || i) END, -- a source with neither row nor tombstone
       timestamptz '2026-02-01' + i * interval '5 minutes'
  FROM generate_series(1, :ntrail) i,
  LATERAL (SELECT CASE WHEN i BETWEEN 600 AND 604 THEN 'HTTPS://Invented.Example/s/2'
                       WHEN i BETWEEN 605 AND 624 THEN 'https://invented.example/s/4'
                       WHEN i BETWEEN 625 AND 629 THEN 'https://invented.example/s/1'
                       WHEN i % 101 = 0 THEN 'https://invented.example/s/' || (7000 + i % 299)
                       WHEN i % 103 = 0 THEN 'https://invented.example/s/' || (97 * (2 + i % 50))
                       ELSE 'https://invented.example/p/' || i END AS u) x;

-- events: 60,000; every third is of type 'source' (20,000), newest = highest id. Source event s carries trail entry s,
-- except the odd ones below (ids that are not uuids, other spellings, no id, several events for one entry).
INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, trail, payload, created_at)
SELECT j, j, CASE WHEN n % 3 = 0 THEN 'source' ELSE 'topic' END, CASE WHEN n % 3 = 0 THEN 'due_process' ELSE 'steering' END,
       CASE WHEN n % 3 = 0 THEN t END,
       CASE WHEN n % 3 = 0 THEN jsonb_build_object('url', 'https://invented.example/p/' || s, 'outcome', 'lead') ELSE '{}'::jsonb END,
       timestamptz '2026-02-01' + s * interval '5 minutes' + interval '1 second'
  FROM generate_series(1, 3 * :ntrail) n,
  LATERAL (SELECT (n + 2) / 3 AS s) a,
  LATERAL (SELECT pg_temp.uid('job:' || (s % :njobs)) AS j, pg_temp.uid('adm:' || s)::text AS aid) b,
  LATERAL (SELECT jsonb_strip_nulls(jsonb_build_object(
             'id', CASE s % 500
                     WHEN 1 THEN to_jsonb('not-a-uuid-' || s)
                     -- other spellings of entry 1, which has a source: none of them is how id::text writes it
                     WHEN 2 THEN to_jsonb(upper(pg_temp.uid('adm:1')::text))
                     WHEN 3 THEN to_jsonb('{' || pg_temp.uid('adm:1')::text || '}')
                     WHEN 4 THEN to_jsonb(''::text)
                     WHEN 5 THEN NULL
                     WHEN 6 THEN to_jsonb(s)
                     WHEN 7 THEN to_jsonb(replace(pg_temp.uid('adm:1')::text, '-', ''))
                     WHEN 8 THEN to_jsonb(aid || 'x')
                     WHEN 9 THEN to_jsonb(pg_temp.uid('adm:' || (s - 8))::text) -- a second event for an earlier entry
                     ELSE to_jsonb(aid) END,
             'kind', CASE WHEN s % 4 <> 0 THEN 'lead' END,
             'url', CASE WHEN s % 6 <> 0 THEN 'https://invented.example/p/' || s END,
             'score', CASE WHEN s % 9 = 0 THEN to_jsonb('high'::text) ELSE to_jsonb((s % 100) / 100.0) END,
             'floor', 0.4, 'family', 'general',
             'reasons', jsonb_build_array('r', s % 3),
             'found_via', CASE WHEN s % 11 = 0 AND s > 20 THEN pg_temp.uid('adm:' || (s - 13))::text END,
             'path', CASE WHEN s % 13 = 0 THEN jsonb_build_array('a') WHEN s % 17 = 0 THEN to_jsonb('not-an-array'::text) END)) AS t) c;
-- removal history of the sources, so that the whole trail read has entries of its own
INSERT INTO public.source_trail_events (source_id, kind, detail, actor, created_at)
SELECT pg_temp.uid('source:' || (1 + i % 600)), (ARRAY['unlinked', 'severed', 'reopen_attempt'])[1 + i % 3], '{}'::jsonb, 'invented',
       timestamptz '2026-03-01' + i * interval '1 minute'
  FROM generate_series(1, 3000) i;
COMMIT;
SELECT (SELECT count(*) FROM public.research_jobs) AS jobs, (SELECT count(*) FROM public.research_admission_trail) AS trail,
       (SELECT count(*) FROM public.research_job_events) AS events,
       (SELECT count(*) FROM public.research_job_events WHERE type = 'source') AS source_events,
       (SELECT count(*) FROM public.sources) AS sources, (SELECT count(*) FROM public.source_tombstones) AS tombstones;

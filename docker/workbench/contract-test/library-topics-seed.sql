-- library-topics-seed.sql - rw-discover-topics-speed: a LIVE-LIKE synthetic library for the topics read, for a DISPOSABLE lab database
-- only (contract-test/run-library-topics-volume-lab.ps1 runs it as postgres after the initdb chain). Never run it against a live
-- database: it writes ~95k wiki pages and ~17k sources at the default size.
--
-- Live (2026-12-15 pre-flight): wiki_pages entity 58,358 (232,630 links), source 13,472, note 353, root 3; the topics UNION had 98,377 rows.
-- This seed (at ent=60,000, src=14,000): 60,000 entity pages with 4 links each (240,000 links: a leaf link on 3 of 4 pages, the rest to
-- other entities), 14,000 source leaf pages with 4 topic links each (one to one of 500 popular topics, so the top of the list is meaningful),
-- 1,000 thought pages, 353 note pages, 3 root pages. Every page has a ~1.3 kB body (live pages carry bodies; the seq scan reads them).
-- The sources by lifecycle (i % 50): 0-39 active (80%), 40-43 hidden (8%: retraction committed), 44-45 cut loose (4%:
-- retraction + unlinked_at), 46-48 erased (6%: a source_tombstones row, no sources row), 49 no row at all (2%).
-- Deterministic (ids are md5 of the index), so two runs build the same library.
\set ON_ERROR_STOP on
-- the size: psql -v ent=<entity pages> -v src=<source pages>; default 75,000 and 17,500 (1.25x live: at 60,000 / 14,000 the base read
-- took 7.6-7.9 s on the lab host, just under the 8 s timeout, where live took 10.1-14.6 s; findings, "Red first")
\if :{?ent}
\else
  \set ent 75000
\endif
\if :{?src}
\else
  \set src 17500
\endif
SET session_replication_role = replica; -- a synthetic bulk load: the per-row guards and stamps are for real writes, not this seed

-- the source rows
INSERT INTO public.sources (id, url, title, content, retraction_committed_at, unlinked_at)
SELECT md5('vol-src-' || i)::uuid, 'https://vol.example.org/s/' || i, 'Vol source ' || i, 'body ' || i,
       CASE WHEN i % 50 BETWEEN 40 AND 45 THEN now() - interval '1 day' END,
       CASE WHEN i % 50 BETWEEN 44 AND 45 THEN now() - interval '1 day' END
  FROM generate_series(0, :src - 1) i
 WHERE i % 50 < 46;
INSERT INTO public.source_tombstones (source_id, url, url_key, title, reason_type, eraser_kind)
SELECT md5('vol-src-' || i)::uuid, 'https://vol.example.org/s/' || i, public.contract_url_key('https://vol.example.org/s/' || i), 'Vol erased ' || i, 'deliberate', 'user'
  FROM generate_series(0, :src - 1) i
 WHERE i % 50 BETWEEN 46 AND 48;

-- a body of ~1.3 kB per page
CREATE TEMP TABLE vol_body AS SELECT string_agg(md5('vol-body-' || k), ' ') AS b FROM generate_series(1, 40) k;

-- the entity pages: 4 links each; pages with i % 4 <> 0 link one leaf (spread over the 14,000 sources) and 3 entities
INSERT INTO public.wiki_pages (slug, page_class, entity_type, title, body, links)
SELECT 'content/tool/vol-ent-' || i, 'entity', 'tool', 'Vol entity ' || i, (SELECT b FROM vol_body) || ' ' || i,
       CASE WHEN i % 4 <> 0 THEN
         jsonb_build_array('content/source/' || md5('vol-src-' || ((i * 7919) % :src))::uuid::text,
                           'content/tool/vol-ent-' || ((i * 31 + 1) % :ent), 'content/tool/vol-ent-' || ((i * 37 + 2) % :ent),
                           'content/tool/vol-ent-' || ((i * 41 + 3) % :ent))
       ELSE
         jsonb_build_array('content/tool/vol-ent-' || ((i * 31 + 1) % :ent), 'content/tool/vol-ent-' || ((i * 37 + 2) % :ent),
                           'content/tool/vol-ent-' || ((i * 41 + 3) % :ent), 'content/tool/vol-ent-' || ((i * 43 + 4) % :ent))
       END
  FROM generate_series(0, :ent - 1) i;

-- the source leaf pages: 4 topic links each, the first to one of 500 popular topics
INSERT INTO public.wiki_pages (slug, page_class, title, body, links)
SELECT 'content/source/' || md5('vol-src-' || i)::uuid::text, 'source', 'Vol source ' || i, (SELECT b FROM vol_body) || ' s' || i,
       jsonb_build_array('content/tool/vol-ent-' || (i % 500), 'content/tool/vol-ent-' || ((i * 13 + 500) % :ent),
                         'content/tool/vol-ent-' || ((i * 17 + 1000) % :ent), 'content/tool/vol-ent-' || ((i * 19 + 1500) % :ent))
  FROM generate_series(0, :src - 1) i;

-- other page classes (never topics; a thought links a leaf, which must not count)
INSERT INTO public.wiki_pages (slug, page_class, title, body, links)
SELECT 'content/thought/' || (900000 + i), 'thought', 'Vol thought ' || i, (SELECT b FROM vol_body),
       jsonb_build_array('content/source/' || md5('vol-src-' || (i * 11 % :src))::uuid::text)
  FROM generate_series(0, 999) i;
INSERT INTO public.wiki_pages (slug, page_class, title, body, links)
SELECT 'notes/vol-note-' || i, 'note', 'Vol note ' || i, (SELECT b FROM vol_body), '[]'::jsonb FROM generate_series(0, 352) i;
INSERT INTO public.wiki_pages (slug, page_class, title, body, links)
VALUES ('vol-root-a', 'root', 'Vol root a', 'r', '["content/tool/vol-ent-1"]'::jsonb),
       ('vol-root-b', 'root', 'Vol root b', 'r', '[]'::jsonb),
       ('vol-root-c', 'root', 'Vol root c', 'r', '[]'::jsonb);

SET session_replication_role = origin;
VACUUM ANALYZE public.wiki_pages;
VACUUM ANALYZE public.sources;
VACUUM ANALYZE public.source_tombstones;

-- the row counts (the evidence)
SELECT 'wiki_pages ' || page_class AS what, count(*) AS n FROM public.wiki_pages GROUP BY page_class
UNION ALL SELECT 'wiki_pages links (entity)', sum(jsonb_array_length(links)) FROM public.wiki_pages WHERE page_class = 'entity'
UNION ALL SELECT 'wiki_pages links (source)', sum(jsonb_array_length(links)) FROM public.wiki_pages WHERE page_class = 'source'
UNION ALL SELECT 'sources active', count(*) FROM public.sources WHERE url LIKE 'https://vol.example.org/%' AND public.source_lifecycle_state(retraction_committed_at, unlinked_at) = 'active'
UNION ALL SELECT 'sources hidden', count(*) FROM public.sources WHERE url LIKE 'https://vol.example.org/%' AND retraction_committed_at IS NOT NULL AND unlinked_at IS NULL
UNION ALL SELECT 'sources cut loose', count(*) FROM public.sources WHERE url LIKE 'https://vol.example.org/%' AND unlinked_at IS NOT NULL
UNION ALL SELECT 'source_tombstones (erased)', count(*) FROM public.source_tombstones WHERE url LIKE 'https://vol.example.org/%'
UNION ALL SELECT 'leaf pages with no row', count(*) FROM generate_series(0, :src - 1) i WHERE i % 50 = 49
ORDER BY 1;

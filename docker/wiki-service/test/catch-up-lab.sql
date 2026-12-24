-- rw-wiki-compile-portions lab: synthetic rows only, on top of the viewer's fixture schema
-- (docker/wiki-viewer/test/fixtures/db). Columns the service reads and that schema lacks, then the entities.
-- psql -v n=<entities>
ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS user_id text, ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT '2026-10-01T00:00:00Z';
ALTER TABLE sources ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT '2026-10-02T00:00:00Z';
CREATE INDEX IF NOT EXISTS lab_te ON thought_entities (entity_id);
CREATE INDEX IF NOT EXISTS lab_se ON source_entities (entity_id);
DELETE FROM source_entities; DELETE FROM thought_entities; DELETE FROM thread_sources; DELETE FROM threads; DELETE FROM sources; DELETE FROM entities; DELETE FROM thoughts;

-- entity i: one thought that names its version; changed i seconds after 09:00, from 1000 to 1399 all at one time
INSERT INTO entities (id, canonical_name, normalized_name, entity_type, metadata, updated_at, last_seen_at)
SELECT 10000 + i, 'Lab ' || i, 'lab ' || i, 'person', jsonb_build_object('wiki_slug', 'person-lab-' || i),
       timestamptz '2026-12-23T09:00:00Z' + CASE WHEN i BETWEEN 1000 AND 1399 THEN 1000 ELSE i END * interval '1 second',
       timestamptz '2026-12-23T09:00:00Z' + (random() * 1000) * interval '1 second'
  FROM generate_series(1, :n) i;
INSERT INTO thoughts (id, content, metadata) SELECT 10000 + i, 'Lab ' || i || ' is at version=2.', '{"type":"observation"}' FROM generate_series(1, :n) i;
INSERT INTO thought_entities (thought_id, entity_id, mention_role, confidence, source) SELECT 10000 + i, 10000 + i, 'subject', 0.9, 'lab' FROM generate_series(1, :n) i;
-- every 50th entity cites a source of its own, created that day; no such page exists yet
INSERT INTO sources (id, url, title, content, content_type, created_at)
SELECT ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'https://lab.example/' || i, 'LABSOURCE' || i || ' title', 'Source body ' || i, 'web_article', '2026-12-23T09:00:00Z'
  FROM generate_series(50, :n, 50) i;
INSERT INTO source_entities (source_id, entity_id, confidence) SELECT ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 10000 + i, 0.9 FROM generate_series(50, :n, 50) i;
UPDATE sources SET updated_at = '2026-12-23T09:00:00Z';

-- one change of an entity, the way the worker makes it: the evidence, then the stamp
CREATE OR REPLACE FUNCTION lab_change(p_id bigint) RETURNS void LANGUAGE sql AS $$
  UPDATE thoughts SET content = regexp_replace(content, 'version=(\d+)', 'version=' || ((regexp_match(content, 'version=(\d+)'))[1]::int + 1)) WHERE id = p_id;
  UPDATE entities SET updated_at = clock_timestamp() WHERE id = p_id;
$$;

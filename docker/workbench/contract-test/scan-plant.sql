-- Fixtures for the cleanup scan lab (rwr-cleanup-scan): ONE of each kind of thing the scan proposes, controls that must NOT be proposed, and
-- the private material of two people (A = lab-scan-a-0001, B = lab-scan-b-0001). Applied ONLY to the disposable lab database
-- (run-cleanup-scan-tests.ps1), after the initdb chain and contract-test/fixtures.sql, BEFORE the workbenches start (the in-window nightly
-- job scans at start-up). Never against a live database. Every id is 5ca00000-0000-4000-8000-0000000000NN.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.onehot(k int) RETURNS vector LANGUAGE sql AS
$$ SELECT array_agg(CASE WHEN g = k THEN 1.0::real ELSE 0.0::real END ORDER BY g)::vector FROM generate_series(1, 1024) g $$;
-- a one-hot vector at (1-based) position k with a tiny, distinct nudge at 100 + j: near-identical, never identical (HNSW answers badly over ties)
CREATE FUNCTION pg_temp.near(k int, j int) RETURNS vector LANGUAGE sql AS
$$ SELECT array_agg(CASE WHEN g = k THEN 1.0::real WHEN g = 100 + j THEN 0.01::real ELSE 0.0::real END ORDER BY g)::vector FROM generate_series(1, 1024) g $$;
CREATE FUNCTION pg_temp.u(n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('5ca00000-0000-4000-8000-' || lpad(to_hex(n), 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.ago(d int) RETURNS timestamptz LANGUAGE sql AS $$ SELECT now() - make_interval(days => d) $$;

-- ── sources ──────────────────────────────────────────────────────────────────────────────────────
INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata, created_at) VALUES
  -- duplicate by ADDRESS (same normalised address, different text): keeper is the earlier one, 01
  (pg_temp.u(1), 'https://dup.example.org/Article?utm_source=news&id=7', 'Dup by address (first)', 'First copy: the quarterly tide tables for the northern harbour, with notes on the lighthouse schedule and the ferry timetable.', 'web_article', 'dup.example.org', '{}', pg_temp.ago(20)),
  (pg_temp.u(2), 'http://www.dup.example.org/Article/?id=7#top', 'Dup by address (second)', 'Second copy: a rewrite of the harbour page with different words about the shipping forecast and the weather station readings.', 'web_article', 'dup.example.org', '{}', pg_temp.ago(19)),
  -- duplicate by TEXT (same text, different address): keeper 03
  (pg_temp.u(3), 'https://text-one.example.org/p', 'Dup by text (first)', 'The identical text of a page that two sites both carry word for word about glaciers, moraines and the long retreat of the ice.', 'web_article', 'text-one.example.org', '{}', pg_temp.ago(20)),
  (pg_temp.u(4), 'https://text-two.example.org/p', 'Dup by text (second)', 'The identical text of a page that two sites both carry word for word about glaciers, moraines and the long retreat of the ice.', 'web_article', 'text-two.example.org', '{}', pg_temp.ago(19)),
  -- orphan: nothing uses it, old enough
  (pg_temp.u(5), 'https://orphan.example.org/o', 'Orphan source', 'A page about orchard grafting that no claim, document, idea or podcast has ever used. Plenty of text so it is a real source.', 'web_article', 'orphan.example.org', '{}', pg_temp.ago(30)),
  -- control: used by a shared claim (06 is that claim's source) -> not an orphan
  (pg_temp.u(6), 'https://used.example.org/u', 'Used source', 'A page about kiln temperatures that a shared claim cites. Plenty of text so it is a real source and not a stub.', 'web_article', 'used.example.org', '{}', pg_temp.ago(30)),
  -- control: an orphan younger than the grace period -> not proposed yet
  (pg_temp.u(7), 'https://young.example.org/y', 'Young orphan', 'A page about beekeeping that arrived yesterday and has no use yet. Plenty of text so it is a real source.', 'web_article', 'young.example.org', '{}', pg_temp.ago(1)),
  -- B's PRIVATE document links this one: for A it is an orphan (the cleanup doors' scoped view), for B it is not
  (pg_temp.u(8), 'https://bdoc.example.org/b', 'Linked only by B''s document', 'A page about slow-cooked stews that only B''s own private document links. Plenty of text so it is a real source.', 'web_article', 'bdoc.example.org', '{}', pg_temp.ago(30)),
  -- B's PRIVATE-report claim cites this one: for A it is an orphan, for B it is not
  (pg_temp.u(9), 'https://bclaim.example.org/c', 'Cited only by B''s private claim', 'A page about desert irrigation that only B''s private report claim cites. Plenty of text so it is a real source.', 'web_article', 'bclaim.example.org', '{}', pg_temp.ago(30)),
  -- dead links (through the stub gate: /error/* is a 404 at the target): 0a has two earlier failures, 0b one, 0c one and then a page that is fine
  (pg_temp.u(10), 'http://stub-target:8080/error/dead-a', 'Dead link A', 'A page that is gone, with two failed checks already on record. Plenty of text so it is a real source here.', 'web_article', 'stub-target', '{}', pg_temp.ago(30)),
  (pg_temp.u(11), 'http://stub-target:8080/error/dead-b', 'Dead link B', 'A page that is gone, with one failed check already on record. Plenty of text so it is a real source here.', 'web_article', 'stub-target', '{}', pg_temp.ago(30)),
  (pg_temp.u(12), 'http://stub-target:8080/page/back-again', 'Back again', 'A page that failed once and answers now, so the watch on it is dropped. Plenty of text so it is a real source here.', 'web_article', 'stub-target', '{}', pg_temp.ago(30)),
  -- the source the near-duplicate claims cite (shared, live)
  (pg_temp.u(13), 'https://claimsrc.example.org/c', 'Source of the claim pairs', 'A page of tide facts that several claims cite. Plenty of text so it is a real source and not a stub.', 'web_article', 'claimsrc.example.org', '{}', pg_temp.ago(30)),
  -- shared source that A's and B's own "only me" items both duplicate
  (pg_temp.u(14), 'https://shared.example.org/s', 'Shared page', 'A shared page about the history of canals, locks and the engineers who built them over two hundred years.', 'web_article', 'shared.example.org', '{}', pg_temp.ago(30)),
  -- a below-the-bar candidate needs nothing special: the lab's scorer gives every address without score=high 0.2 (floor 0.5); this one scores 0.9
  (pg_temp.u(15), 'https://good.example.org/p?score=high', 'Clears the bar', 'A page the lab scorer rates high because its address says so. Plenty of text so it is a real source here.', 'web_article', 'good.example.org', '{}', pg_temp.ago(30)),
  -- the other source (claim 24 cites only this one, so 24 shares no source with 21)
  (pg_temp.u(16), 'https://othersrc.example.org/o', 'Another claim source', 'A page of lunar facts that one claim cites on its own. Plenty of text so it is a real source and not a stub.', 'web_article', 'othersrc.example.org', '{}', pg_temp.ago(30));

-- cited only by A's PRIVATE-report claim 28 (attempt 2, the act-as case): not an orphan for A when A is signed in as A (the claim is A's own), an orphan for anyone else
INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata, created_at) VALUES
  (pg_temp.u(19), 'https://aclaim.example.org/c', 'Cited only by a private claim', 'A page about salt marsh drainage that only one private report claim cites. Plenty of text so it is a real source here.', 'web_article', 'aclaim.example.org', '{}', pg_temp.ago(30));

-- a HIDDEN (suppressed) source: it is nobody's subject. 17 is the synthesis a claim was filed from (its claims go with it); 18 shares 14's address
INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata, created_at) VALUES
  (pg_temp.u(17), 'https://hidden-report.example.org/r', 'Hidden report', 'A synthesis that was suppressed; the claims filed from it are hidden with it. Plenty of text so it is a real row here.', 'research_synthesis', 'hidden-report.example.org', '{}', pg_temp.ago(30)),
  (pg_temp.u(18), 'https://shared.example.org/s', 'Hidden twin', 'A hidden twin of the shared page with its own words about locks, weirs and the tow paths beside the old canals.', 'web_article', 'shared.example.org', '{}', pg_temp.ago(40));
UPDATE public.sources SET retraction_committed_at = now(), retracted_at = now(), suppression_reason = 'lab plant' WHERE id IN (pg_temp.u(17), pg_temp.u(18));

-- ── claims ───────────────────────────────────────────────────────────────────────────────────────
INSERT INTO public.claims (id, text, embedding, created_at) VALUES
  (pg_temp.u(21), 'Spring tides are highest near the new and full moon.', pg_temp.near(5, 1), pg_temp.ago(10)),     -- pair 21/22: close, share source 13
  (pg_temp.u(22), 'The highest tides come at new moon and at full moon.', pg_temp.near(5, 2), pg_temp.ago(10)),
  (pg_temp.u(23), 'Neap tides are the smallest of the month.', (SELECT array_agg(CASE WHEN g = 5 THEN 0.8::real WHEN g = 6 THEN 0.6::real ELSE 0.0::real END ORDER BY g)::vector FROM generate_series(1, 1024) g), pg_temp.ago(10)),                 -- cosine distance 0.2 from 21: over the 0.08 threshold, so no pair (the nearest third neighbour of 21, so a loose threshold would propose it)
  (pg_temp.u(24), 'Tidal range grows when the sun and moon line up.', pg_temp.near(5, 4), pg_temp.ago(10)),         -- close to 21 but cites NO shared source with it: see below
  (pg_temp.u(25), 'A claim with no stored vector: the nearest probe of the moon''s pull.', NULL, pg_temp.ago(10)),  -- embedded in memory, near 26
  (pg_temp.u(26), 'The moon pulls hardest at the nearest probe of its orbit.', pg_temp.near(8, 26), pg_temp.ago(10)),
  (pg_temp.u(27), 'Kilns for stoneware are fired near 1260 degrees.', pg_temp.onehot(9), pg_temp.ago(10)),           -- the "used source" claim
  (pg_temp.u(28), 'A private-report claim of A: highest tides at new and full moon.', pg_temp.near(5, 8), pg_temp.ago(10)),  -- A's private claim, close to 21
  (pg_temp.u(29), 'B''s private-report claim about desert irrigation.', pg_temp.onehot(11), pg_temp.ago(10)),
  -- the nightly person's (lab-scan-n-0001) own private claim: only the NIGHTLY job's identity is D2-eligible (a header identity is never), so it is the one that sees it
  (pg_temp.u(30), 'NMARKER the nightly person''s private claim: tides peak at new moon and full moon.', pg_temp.near(5, 30), pg_temp.ago(10));
-- filed from a HIDDEN synthesis (17): hidden with it, so never a subject, though it is close to 21 and shares source 13
INSERT INTO public.claims (id, text, synthesis_id, embedding, created_at) VALUES
  (pg_temp.u(31), 'HIDDENCLAIM tides are highest at new moon and at full moon.', pg_temp.u(17), pg_temp.near(5, 31), pg_temp.ago(10));
INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES
  (pg_temp.u(31), pg_temp.u(13), 'states'),
  (pg_temp.u(21), pg_temp.u(13), 'states'), (pg_temp.u(22), pg_temp.u(13), 'corroborates'),
  (pg_temp.u(23), pg_temp.u(13), 'states'),
  (pg_temp.u(24), pg_temp.u(16), 'states'),
  (pg_temp.u(25), pg_temp.u(13), 'states'), (pg_temp.u(26), pg_temp.u(13), 'states'),
  (pg_temp.u(27), pg_temp.u(6), 'states'),
  (pg_temp.u(28), pg_temp.u(13), 'states'), (pg_temp.u(28), pg_temp.u(19), 'states'),
  (pg_temp.u(29), pg_temp.u(9), 'states'),
  (pg_temp.u(30), pg_temp.u(13), 'states');

-- ── private reports and the private claims they mark (slot 570's rule: marked AND no shared synthesis filed it) ─────────────────────
INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES
  (pg_temp.u(40), 'rk-scan-a', 'lab-scan-a-0001', 'A private report', 'Private report text of A.'),
  (pg_temp.u(41), 'rk-scan-b', 'lab-scan-b-0001', 'B private report', 'Private report text of B.'),
  (pg_temp.u(42), 'rk-scan-n', 'lab-scan-n-0001', 'N private report', 'Private report text of N.');
INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES
  (pg_temp.u(40), pg_temp.u(28)), (pg_temp.u(41), pg_temp.u(29)), (pg_temp.u(42), pg_temp.u(30));

-- ── topics ───────────────────────────────────────────────────────────────────────────────────────
INSERT INTO public.threads (id, name, slug, description, created_at, updated_at) VALUES
  (pg_temp.u(50), 'Empty topic fixture', 'scan-empty-topic', 'Nothing in it.', pg_temp.ago(20), pg_temp.ago(20)),
  (pg_temp.u(51), 'Topic with a claim', 'scan-topic-claim', 'Has a claim.', pg_temp.ago(20), pg_temp.ago(20)),
  (pg_temp.u(52), 'Topic with a source', 'scan-topic-source', 'Has a linked source.', pg_temp.ago(20), pg_temp.ago(20)),
  (pg_temp.u(53), 'Young empty topic', 'scan-young-topic', 'Empty but new.', pg_temp.ago(1), pg_temp.ago(1)),
  (pg_temp.u(54), 'Topic with a page', 'scan-topic-page', 'Has a wiki page.', pg_temp.ago(20), pg_temp.ago(20));
UPDATE public.claims SET thread_id = pg_temp.u(51) WHERE id = pg_temp.u(27);
INSERT INTO public.thread_sources (thread_id, source_id) VALUES (pg_temp.u(52), pg_temp.u(6));
INSERT INTO public.wiki_pages (slug, page_class, title, body) VALUES
  ('content/notebooks/scan-topic-page/a-note', 'note', 'A note', 'A note in the notebook.')
ON CONFLICT DO NOTHING;

-- ── B's private document links source 08; the "only me" items of A and B ──────────────────────────
INSERT INTO public.user_document_listings (id, path, title, owner_sub, outbound_links) VALUES
  (pg_temp.u(60), 'documents/lab-scan-b-0001/b-doc.md', 'B''s private document', 'lab-scan-b-0001',
   jsonb_build_array(jsonb_build_object('kind', 'source', 'id', pg_temp.u(8)::text, 'pin', NULL)));
INSERT INTO public.import_batches (id, owner_sub, actor_sub, kind, who_sees) VALUES
  (pg_temp.u(70), 'lab-scan-a-0001', 'lab-scan-a-0001', 'links', 'only_me'), (pg_temp.u(71), 'lab-scan-b-0001', 'lab-scan-b-0001', 'links', 'only_me');
INSERT INTO public.library_private_items (id, owner_sub, batch_id, url, url_key, title, content, content_type, content_hash) VALUES
  (pg_temp.u(72), 'lab-scan-a-0001', pg_temp.u(70), 'https://shared.example.org/s/?utm_x=1', 'shared.example.org/s', 'AMARKER private copy of the shared page', 'A''s private text AMARKER about something else entirely, long enough to be real text for the item.', 'web_article', md5('A''s private text AMARKER about something else entirely, long enough to be real text for the item.')),
  (pg_temp.u(73), 'lab-scan-b-0001', pg_temp.u(71), 'https://shared.example.org/s', 'shared.example.org/s', 'BMARKER private copy of the shared page', 'B''s private text BMARKER about something else entirely, long enough to be real text for the item.', 'web_article', md5('B''s private text BMARKER about something else entirely, long enough to be real text for the item.'));

-- ── dead-link watches already on record for A (checks on earlier days; the stub gate answers the target's 404 at the next scan) ───────────
INSERT INTO public.cleanup_suggestions (owner_sub, kind, key, state, subjects, preview, dependence, evidence) VALUES
  ('lab-scan-a-0001', 'dead_link', 'dead:' || pg_temp.u(10), 'watching', jsonb_build_array(jsonb_build_object('kind', 'source', 'id', pg_temp.u(10))), '{"title": "Dead link A"}', '{}',
   jsonb_build_object('checks', jsonb_build_array(jsonb_build_object('at', to_jsonb(pg_temp.ago(2)) #>> '{}', 'reason', 'error: the site answered with an HTTP error status'), jsonb_build_object('at', to_jsonb(pg_temp.ago(1)) #>> '{}', 'reason', 'error: the site answered with an HTTP error status')))),
  ('lab-scan-a-0001', 'dead_link', 'dead:' || pg_temp.u(11), 'watching', jsonb_build_array(jsonb_build_object('kind', 'source', 'id', pg_temp.u(11))), '{"title": "Dead link B"}', '{}',
   jsonb_build_object('checks', jsonb_build_array(jsonb_build_object('at', to_jsonb(pg_temp.ago(1)) #>> '{}', 'reason', 'error: the site answered with an HTTP error status')))),
  ('lab-scan-a-0001', 'dead_link', 'dead:' || pg_temp.u(12), 'watching', jsonb_build_array(jsonb_build_object('kind', 'source', 'id', pg_temp.u(12))), '{"title": "Back again"}', '{}',
   jsonb_build_object('checks', jsonb_build_array(jsonb_build_object('at', to_jsonb(pg_temp.ago(1)) #>> '{}', 'reason', 'error: the site answered with an HTTP error status'))));
COMMIT;

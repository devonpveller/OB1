-- prc-withheld-cost-unit.sql - the slot 669 unit probes (run-private-report-claims-withheld-cost-unit.ps1), on the runner's STUB schema
-- (570's / 575's functions verbatim, 660 and 668 applied from their files, public.lab_own_ref = 660's own_text_shows under another
-- name, the REFERENCE the installed function is judged against). Never against a real database. Prints "key=value" lines: counts
-- and digests only, never a claim's text.
--   Plant (once): 9 subjects. cu1..cu7 are party to withheld claims and hold store claims drawn from 25 texts that cover short
--   and boundary lengths, accents, full-width and ligature forms, sharp s, HTML entities, links, footnotes and tags, Cyrillic and
--   dotted / dotless i look-alikes, digits, control characters, emoji, a very long text, angle brackets, ampersands, brackets.
--   cufb holds 50 withheld texts with an entity (the normaliser's full path), cuacc 50 with an accent only, cuasc 50 withheld plain-ASCII texts (the call-count measurements). cuz is party to nothing.
CREATE TABLE IF NOT EXISTS public.lab_prcc (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS public.lab_prcc_text (i INT PRIMARY KEY, t TEXT);
DO $$
DECLARE
    texts TEXT[] := ARRAY[
        'The costunit alpha result reproduced in twelve trials across two labs.',
        'Café résumé naïve façade reproduced in the second laboratory trial.',
        'ＦＵＬＬＷＩＤＴＨ letters finding appeared in the northern survey twice.',
        'Straße Maße Fuß findings were measured in the harbour district today.',
        'The caf&eacute; result and the na&#239;ve finding &amp; the sum agree.',
        'The [[wiki-target|linked label]] finding was reported in [source](http://x.example/a) twice.',
        'A finding with a footnote[^1] and a citation [3] and <sup>2</sup> markers repeated here.',
        'Тhe Cyrillic lookalike finding аppeared in the shared survey twice.',
        'İstanbul ılık hava finding was recorded by the Turkish survey team often.',
        'Abcdefgh ijklmnop qrstuvwx',
        'Abcdefgh ijklmnop qrstuvw',
        'Short claim',
        '1,2,3 The count of 2024 trials of the digits-heavy finding was 17 across sites.',
        E'The newline\nfinding\tand tab separated finding appeared in lab notes today.',
        'The emoji 😀 finding with symbols ✓ appeared in the report in two labs twice.',
        repeat('The very long finding sentence repeats itself many times in this text. ', 8),
        'The mixed CASE Finding with UPPER and lower appeared in the survey data twice.',
        'A < B and C > D finding with angle brackets reproduced in the lab twice more.',
        'An ampersand & finding with R&D and AT&T reproduced in the lab two times.',
        'Brackets [ alone finding appeared ] in the survey of the harbour twice again.',
        'ligature ﬁnding of ﬂoating oﬃce was reproduced in the harbour survey twice.',
        'The Ångström finding and the ǅ digraph reproduced in the harbour survey once.',
        'Ünïcödé öñly finding with ĳ ŉ ŀ letters reproduced in the harbour survey too.',
        'The "quoted" finding with a back\slash and it''s apostrophe appeared in labs twice.',
        'Zebra migration findings in the northern plains were observed by the shared run.'];
    n INT := array_length(texts, 1);
    i INT; u INT; cid UUID; rep UUID; bt UUID := gen_random_uuid(); sub TEXT;
BEGIN
    IF EXISTS (SELECT 1 FROM public.lab_prcc) THEN RETURN; END IF;
    FOR i IN 1..n LOOP INSERT INTO public.lab_prcc_text VALUES (i, texts[i]); END LOOP;
    FOR u IN 1..7 LOOP INSERT INTO public.research_private_reports (owner_sub) VALUES ('cu' || u); END LOOP;
    FOR i IN 1..n LOOP
        cid := gen_random_uuid();
        IF i % 3 = 0 THEN
            -- a one-owner claim: in the owner's store, linked to the owner's report
            sub := 'cu' || (1 + i % 7);
            INSERT INTO public.inlet_private_claims (id, text, inlet_owner_sub) VALUES (cid, texts[i], sub);
            INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT id, cid FROM public.research_private_reports WHERE owner_sub = sub;
        ELSE
            -- a withheld claim: two owners' reports link it, its archive x row carries the text
            INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
            VALUES (bt, 'public.claims', 'x', cid::text, jsonb_build_object('id', cid, 'text', texts[i]));
            INSERT INTO public.research_private_report_claims (report_id, claim_id)
            SELECT id, cid FROM public.research_private_reports WHERE owner_sub IN ('cu' || (1 + i % 7), 'cu' || (1 + (i + 1) % 7));
        END IF;
    END LOOP;
    -- a restored claim (nobody's any more), a withheld claim with no text, a link to a claim with no archive row
    cid := gen_random_uuid();
    INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data, restored_at) VALUES (bt, 'public.claims', 'x', cid::text, jsonb_build_object('id', cid, 'text', 'The restored claim sentence that went back to the shared table later.'), now());
    INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT id, cid FROM public.research_private_reports WHERE owner_sub = 'cu1';
    cid := gen_random_uuid();
    INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data) VALUES (bt, 'public.claims', 'x', cid::text, jsonb_build_object('id', cid));
    INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT id, cid FROM public.research_private_reports WHERE owner_sub = 'cu2';
    -- the call-count subjects: cufb 50 withheld non-ASCII texts, cuasc 50 withheld ASCII texts
    INSERT INTO public.research_private_reports (owner_sub) VALUES ('cufb'), ('cuasc'), ('cuacc');
    FOR i IN 1..50 LOOP
        cid := gen_random_uuid();
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data) VALUES (bt, 'public.claims', 'x', cid::text, jsonb_build_object('id', cid, 'text', 'The caf&eacute; number ' || i || ' finding reproduced in the harbour survey twice over.'));
        INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT id, cid FROM public.research_private_reports WHERE owner_sub = 'cufb';
        cid := gen_random_uuid();
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data) VALUES (bt, 'public.claims', 'x', cid::text, jsonb_build_object('id', cid, 'text', 'The café number ' || i || ' finding reproduced in the harbour survey twice over.'));
        INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT id, cid FROM public.research_private_reports WHERE owner_sub = 'cuacc';
        cid := gen_random_uuid();
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data) VALUES (bt, 'public.claims', 'x', cid::text, jsonb_build_object('id', cid, 'text', 'The cafe number ' || i || ' finding reproduced in the harbour survey twice over.'));
        INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT id, cid FROM public.research_private_reports WHERE owner_sub = 'cuasc';
    END LOOP;
    INSERT INTO public.lab_prcc VALUES ('planted', 'yes');
END $$;
ANALYZE;

-- the answers: 9 subjects (+ a blank and a NULL one) x ~140 pages built from every text (exact, upper case, in noise, split by markers,
-- the last letter dropped, entity-ised, title/body split) and a few fixed pages (empty, NULL, one letter, 23 and 24 letters)
CREATE TEMP TABLE prcc_pages AS
SELECT row_number() OVER () AS id, title, body FROM (
    SELECT '' AS title, t AS body FROM public.lab_prcc_text
    UNION ALL SELECT '', upper(t) FROM public.lab_prcc_text
    UNION ALL SELECT 'A page', 'Notes. ' || t || ' More notes follow.' FROM public.lab_prcc_text
    UNION ALL SELECT '', replace(t, ' ', ' [^1] ') FROM public.lab_prcc_text
    UNION ALL SELECT '', left(t, greatest(length(t) - 1, 0)) FROM public.lab_prcc_text
    UNION ALL SELECT '', replace(t, 'e', '&#101;') FROM public.lab_prcc_text
    UNION ALL SELECT left(t, length(t) / 2), substr(t, length(t) / 2 + 1) FROM public.lab_prcc_text
    UNION ALL SELECT '', NULL UNION ALL SELECT NULL, NULL UNION ALL SELECT '', 'x'
    UNION ALL SELECT '', 'Abcdefgh ijklmnop qrstuvw' UNION ALL SELECT '', 'Abcdefgh ijklmnop qrstuvwx' UNION ALL SELECT '', 'abcdefghijklmnopqrstuvwxy'
    UNION ALL SELECT 'Abcdefgh', 'ijklmnop qrstuvw' UNION ALL SELECT 'Abcdefgh', 'ijklmnop qrstuvwx'
    UNION ALL SELECT '', 'a b c d e f g h i j k l m n o p q r s t u v w x') p;
CREATE TEMP TABLE prcc_subj AS
    SELECT 'cu' || g AS sub FROM generate_series(1, 7) g
    UNION ALL SELECT 'cufb' UNION ALL SELECT 'cuasc' UNION ALL SELECT 'cuacc' UNION ALL SELECT 'cuz' UNION ALL SELECT '' UNION ALL SELECT NULL;
CREATE TEMP TABLE prcc_ans AS
    SELECT s.sub, p.id,
           public.private_report_claims_own_text_shows(s.sub, p.title, p.body) AS got,
           public.lab_own_ref(s.sub, p.title, p.body) AS want
      FROM prcc_subj s, prcc_pages p;
SELECT 'pages=' || (SELECT count(*) FROM prcc_pages);
SELECT 'subjects=' || (SELECT count(*) FROM prcc_subj);
SELECT 'calls=' || count(*) FROM prcc_ans;
SELECT 'true_answers=' || count(*) FROM prcc_ans WHERE got;
SELECT 'differ=' || count(*) FROM prcc_ans WHERE got IS DISTINCT FROM want;
SELECT 'null_answers=' || count(*) FROM prcc_ans WHERE got IS NULL;
SELECT 'digest=' || md5(string_agg(coalesce(sub, '~') || ':' || id || ':' || got::text, ',' ORDER BY coalesce(sub, '~'), id)) FROM prcc_ans;
-- per-subject true counts (the plant is not vacuous: each cu subject refuses some pages and accepts others; cuz none)
SELECT 'true_cu=' || (SELECT count(*) FROM prcc_ans WHERE got AND sub ~ '^cu[1-7]$');
SELECT 'true_cuz=' || (SELECT count(*) FROM prcc_ans WHERE got AND sub = 'cuz');

-- the boundary, named (24 letters match, 23 do not; the claim 'Abcdefgh ijklmnop qrstuvwx' is 24 letters, held by cu2 and cu3 as a withheld claim)
SELECT 'b24=' || public.private_report_claims_own_text_shows(
    (SELECT 'cu' || (1 + 10 % 7)), '', 'Abcdefgh ijklmnop qrstuvwx');
SELECT 'b23=' || public.private_report_claims_own_text_shows(
    (SELECT 'cu' || (1 + 10 % 7)), '', 'Abcdefgh ijklmnop qrstuvw');
SELECT 'b24_title_body=' || public.private_report_claims_own_text_shows('cu4', 'Abcdefgh', 'ijklmnop qrstuvwx');

-- the work done: calls of the normaliser and of withheld_of in ONE transaction (track_functions = all)
BEGIN;
SET LOCAL track_functions = 'all';
CREATE TEMP TABLE prcc_m (k TEXT PRIMARY KEY, v BIGINT);
CREATE FUNCTION pg_temp.calls(p_f regprocedure) RETURNS BIGINT LANGUAGE sql AS $$ SELECT coalesce(pg_stat_get_xact_function_calls(p_f::oid), 0) $$;
CREATE FUNCTION pg_temp.measure(p_k TEXT, p_sub TEXT, p_title TEXT, p_body TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE n0 BIGINT; w0 BIGINT; r BOOLEAN;
BEGIN
    n0 := pg_temp.calls('public.private_report_claim_norm(text)'); w0 := pg_temp.calls('public.private_report_claims_withheld_of(text)');
    r := public.private_report_claims_own_text_shows(p_sub, p_title, p_body);
    INSERT INTO prcc_m VALUES (p_k || '_norm', pg_temp.calls('public.private_report_claim_norm(text)') - n0),
                              (p_k || '_withheld_of', pg_temp.calls('public.private_report_claims_withheld_of(text)') - w0);
END $$;
SELECT pg_temp.measure('short_page', 'cuasc', '', 'too short');
SELECT pg_temp.measure('short_page_title_body', 'cufb', 'abc', 'def ghi');
SELECT pg_temp.measure('ascii_party', 'cuasc', '', 'A long unrelated page of text that is certainly more than twenty four letters long.');
SELECT pg_temp.measure('nonascii_party', 'cufb', '', 'A long unrelated page of text that is certainly more than twenty four letters long.');
SELECT pg_temp.measure('accent_party', 'cuacc', '', 'A long unrelated page of text that is certainly more than twenty four letters long.');
SELECT pg_temp.measure('stranger', 'cuz', '', 'A long unrelated page of text that is certainly more than twenty four letters long.');
SELECT k || '=' || v FROM prcc_m ORDER BY k;
ROLLBACK;

-- ============================================================
-- Slot 669: the own-sentence check costs what it should (research-workbench rw-withheld-archive-idx, widened by the operator
-- 2026-12-01; continues slot 668's index). A FORWARD migration on top of slot 660 (init-private-report-claims-withheld.sql): it
-- replaces ONE function, private_report_claims_own_text_shows(p_sub, p_title, p_body), with a cheaper one that gives the SAME
-- answer for every input. 660's other function (private_report_claims_withheld_of), 570's, 575's, 665's and 667's stay as they are.
--   * THE COST. 660's body normalises every text of the subject's own store and of every withheld claim the subject is party to
--     TWICE per row (the length test and the position test), through private_report_claim_norm - a plpgsql function of a dozen
--     regular expressions, about 0.25 ms a text. A person party to 1000 withheld claims paid ~0.5 s per check (a note, a
--     structured note, slot 667's derived hand-back); the archive scan slot 668 removes was a small part of it.
--   * THE CHANGE (cost only; the answer is the same for every input):
--       1. EARLY EXIT. A text matches only when its skeleton (24+ letters) is a substring of the page's skeleton. If the page's
--          skeleton (private_report_claim_norm of title + ' ' + body, computed once) is shorter than 24 letters nothing can
--          match: the answer is false and neither the store nor the withheld claims are read. Exact: position(n IN t) > 0 needs
--          length(t) >= length(n) >= 24.
--       2. NORMALISE ONCE. Each candidate text is normalised once per call (a MATERIALIZED step), not twice.
--       3. THE ASCII PATH. For a text made only of ASCII (octet_length = length) that holds none of the characters '&', '<' and
--          '[', private_report_claim_norm is exactly
--              regexp_replace(lower(t), '[^[:alpha:]]+', '', 'g')
--          - its entity, link, marker and tag steps (570) each need one of those three characters to change anything, NFKC / NFKD
--          leave ASCII alone, and its letter-folding replace / translate steps name only non-ASCII characters - so the dozen
--          regular expressions are skipped. Any other
--          text without those three characters (accents, curly quotes, full-width forms ...) runs the normaliser's last step on its own
--          (the same expressions, verbatim: its entity, link, marker and tag steps change nothing without '&', '<', '['); a text
--          with one of them takes private_report_claim_norm itself. The ASCII path is taken only
--          when a once-per-call test shows this database's ASCII is the plain one (lower() maps A-Z to a-z and nothing else,
--          [:alpha:] holds exactly the 52 letters), so it does not depend on the database's locale.
--     Name, signature, owner, SECURITY DEFINER, search_path and ACL are 660's; the body keeps reading
--     private_report_claims_withheld_of(p_sub) (660's check and 667's check look for it).
-- LOCKS: none on any public table - no row is written, no table, column, constraint, index or trigger is touched; CREATE OR
-- REPLACE FUNCTION locks only the function's catalog row. Re-runnable (a second run is the same). It does not need slot 668
-- (the index) and 668 does not need it; run both. Fresh volume: initdb runs it after 660 (669 sorts after 660, 665, 667, 668).
-- Live: psql -f AFTER 660, no window needed (no data moves); RE-RUN IT AFTER ANY 570 OR 660 RE-RUN (each puts its own
-- own_text_shows back - the check says so). Revert: revert-private-report-claims-withheld-cost.sql (660's function back byte
-- for byte, while 660 is installed). Check: check-private-report-claims-withheld-cost.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = notice;

DO $$
BEGIN
    IF to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)') IS NULL
       OR to_regprocedure('public.private_report_claims_withheld_of(text)') IS NULL
       OR to_regprocedure('public.private_report_claim_norm(text)') IS NULL
       OR to_regclass('public.inlet_private_claims') IS NULL
       OR to_regclass('public.research_private_report_claims') IS NULL THEN
        RAISE EXCEPTION 'private report claims withheld cost: refused, nothing changed - slot 660 (init-private-report-claims-withheld.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

-- slot 669: does this text carry the private-report claim of ONE given subject? Same answer as slot 660's, for less work (above).
CREATE OR REPLACE FUNCTION public.private_report_claims_own_text_shows(p_sub TEXT, p_title TEXT, p_body TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    -- slot 669: cost-only rewrite of slot 660's check; the answer is the same for every input
    WITH page AS MATERIALIZED (SELECT public.private_report_claim_norm(coalesce(p_title, '') || ' ' || coalesce(p_body, '')) AS t)
    SELECT coalesce(btrim(p_sub), '') <> '' AND CASE
        -- early exit: a skeleton shorter than 24 letters contains no 24-letter claim; nothing below is read
        WHEN length((SELECT t FROM page)) < 24 THEN false
        ELSE EXISTS (
            WITH own AS (
                SELECT c.text FROM public.inlet_private_claims c
                 WHERE c.inlet_owner_sub = p_sub
                   AND EXISTS (SELECT 1 FROM public.research_private_report_claims pc WHERE pc.claim_id = c.id)
                UNION ALL
                SELECT w.text FROM public.private_report_claims_withheld_of(p_sub) w),
            -- once per call: is this database's ASCII the plain one (lower() maps A-Z to a-z and nothing else; [:alpha:] holds
            -- exactly the 52 letters)? Only then may the ASCII path below stand in for the normaliser
            k AS MATERIALIZED (
                SELECT lower(a.s) = translate(a.s, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')
                       AND regexp_replace(a.s, '[^[:alpha:]]+', '', 'g') = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' AS plain
                  FROM (SELECT E'\x01\x02\x03\x04\x05\x06\x07\x08\x09\x0a\x0b\x0c\x0d\x0e\x0f\x10\x11\x12\x13\x14\x15\x16\x17\x18\x19\x1a\x1b\x1c\x1d\x1e\x1f\x20\x21\x22\x23\x24\x25\x26\x27\x28\x29\x2a\x2b\x2c\x2d\x2e\x2f\x30\x31\x32\x33\x34\x35\x36\x37\x38\x39\x3a\x3b\x3c\x3d\x3e\x3f\x40\x41\x42\x43\x44\x45\x46\x47\x48\x49\x4a\x4b\x4c\x4d\x4e\x4f\x50\x51\x52\x53\x54\x55\x56\x57\x58\x59\x5a\x5b\x5c\x5d\x5e\x5f\x60\x61\x62\x63\x64\x65\x66\x67\x68\x69\x6a\x6b\x6c\x6d\x6e\x6f\x70\x71\x72\x73\x74\x75\x76\x77\x78\x79\x7a\x7b\x7c\x7d\x7e\x7f' AS s) a),
            -- each text normalised ONCE; a plain-ASCII text without '&', '<', '[' skips the regular-expression steps (the flag is a scalar
            -- subquery, evaluated once: a cross join with k made the per-row expression about twenty times dearer)
            n AS MATERIALIZED (
                SELECT CASE WHEN (SELECT k.plain FROM k) AND octet_length(o.text) = length(o.text)
                                 AND strpos(o.text, '&') = 0 AND strpos(o.text, '<') = 0 AND strpos(o.text, '[') = 0
                            THEN regexp_replace(lower(o.text), '[^[:alpha:]]+', '', 'g')
                            -- any other text without '&', '<', '[': the normaliser's step 4 verbatim (570), its entity / link / marker /
                            -- tag steps being no-ops without those characters
                            WHEN strpos(o.text, '&') = 0 AND strpos(o.text, '<') = 0 AND strpos(o.text, '[') = 0
                            THEN regexp_replace(normalize(translate(replace(replace(replace(replace(lower(normalize(o.text, NFKC)), 'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe'), 'ø', 'o'),
                                     'àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉčďđēĕėęěĝğġģĥĩīĭįıĵķĺļľłńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž',
                                     'aaaaaaceeeeiiiinooooouuuuyyaaacccddeeeeegggghiiiiijkllllnnnooorrrssssttuuuuuuwyzzz'), NFKD), '[^[:alpha:]]+', '', 'g')
                            ELSE public.private_report_claim_norm(o.text) END AS nt
                  FROM own o)
            SELECT 1 FROM n
             WHERE length(n.nt) >= 24
               AND position(n.nt IN (SELECT t FROM page)) > 0)
    END
$$;
REVOKE ALL ON FUNCTION public.private_report_claims_own_text_shows(TEXT, TEXT, TEXT) FROM PUBLIC;
DO $$
DECLARE r RECORD;
BEGIN
    -- the schema's default privileges hand new functions to the app roles: take those back (570's rule; CREATE OR REPLACE kept the ACL)
    FOR r IN SELECT DISTINCT ro.rolname AS grantee
               FROM pg_proc p, aclexplode(p.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE p.oid = 'public.private_report_claims_own_text_shows(text,text,text)'::regprocedure AND NOT ro.rolsuper AND ro.oid <> p.proowner LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.private_report_claims_own_text_shows(text,text,text) FROM %I', r.grantee);
    END LOOP;
    RAISE NOTICE 'private report claims withheld cost: own_text_shows replaced (same answers, normalise once, early exit, ASCII path)';
END $$;
COMMENT ON FUNCTION public.private_report_claims_own_text_shows(TEXT, TEXT, TEXT) IS
  'rw-withheld-archive-idx (slot 669): does the text carry a private-report claim of this ONE subject - their own store, or a claim slot 570 withheld that one of their own private reports links. Nothing for any other subject. Same answers as slot 660''s; each text normalised once, early exit for a short page, ASCII path. Called by the wiki guard, private_report_claims_note_refused and slot 667''s derived guard only.';
COMMIT;

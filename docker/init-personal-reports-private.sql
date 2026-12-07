-- ============================================================
-- A research run a person chose to run privately (request kind 'personal') keeps its report, and every claim drawn
-- from it, private to that person - also when the run is NOT tied to an idea (research-workbench rw-personal-reports-private).
-- SLOT 796 (compose mounts it as 796-init-personal-reports-private.sql).
--
-- Before this slot the ONE rule for "this run's report is private" (research_job_report_owner, slot 390 + 420) knew only
-- the idea shapes (the idea's branch, its refinery, a revision stamped with the job). A 'personal' job (plan 09 2.4:
-- formed from personal data without the boundary, report private) not tied to an idea answered "no row", so the
-- persist door (openbrain-mcp POST /research/persist) and the research curator filed its report as a SHARED synthesis and
-- its claims into the shared claims table. Today the one writer of 'personal' jobs is slot 580's "run privately", which
-- builds the idea shape (so its report is private already); this slot makes the kind itself decide, for any later writer.
--
--   * THE RULE: research_job_report_owner(job) - unchanged for a derived root (no row: shared) and for the idea shapes
--     (the idea's owner) - now also answers ONE row for a job whose tree ROOT has request_kind 'personal': idea_id NULL,
--     owner_sub = the root's single owner, read from what records it: the root's hand-back owner (research_handbacks.job_id,
--     420) and its prompt owner (research_prompts, a person's subject only - never service: / system: / anonymous: /
--     operator). Exactly one distinct owner = that owner; none, or two that disagree = NULL (nobody reads it: fail closed).
--     Every reader already asks this rule, so the whole apparatus follows by construction: the persist door files the
--     report in research_private_reports, the curator files its claims through private_report_claim_file into the owner's
--     store (slot 570), the research service's job view withholds the synthesis from everyone but the owner, and the
--     workbench's FOREIGN_JOB / PRIVATE_RESEARCH_OF_OTHER / run reads treat the run as the owner's. Its text before this
--     slot is SAVED (personal_reports_saved) and the revert puts it back byte for byte.
--   * THE MOVE: an existing 'personal' report filed SHARED (a research_synthesis source linked to a job whose root is
--     'personal' - its curator hand-off, its typed 'filed' event, its session) moves the way slot 390 moved an idea's
--     report and slot 570 moved that report's claims, with the same archives, guards and representation:
--       - the synthesis: archived (390's research_report_isolation_archive: the sources row, every row any foreign key
--         onto it would cascade, set NULL or set to its default), copied into research_private_reports for its owner
--         (migrated_source_id = the old id), deleted from sources; the threads its jobs filed into re-described / renamed
--         from what is still shared, the notebook labels relabelled, the entities it cited bumped, its wiki leaf and every
--         page linking it withheld - 390's own code, so 390's wiki guard (report_isolation_page_shows_report) keeps
--         those pages out from then on. A synthesis ANOTHER (non-private) job also filed is left shared and counted.
--       - its claims (claims.synthesis_id = it): archived (570's private_report_claims_archive: k moved / x withheld),
--         copied into the owner's store (inlet_private_claims, this batch) with their edges (inlet_private_claim_sources),
--         linked to the private copy; every edge of or onto them archived and deleted; every shared claim that loses an
--         edge archived whole; every other job's result naming one loses that element (metrics.claims_reused follows);
--         every non-note wiki page carrying one's text withheld; every corroboration line of a private run made neutral
--         (570's line). No owner (or two) = the report is nobody's and its claims are WITHHELD (archived only).
--       - REFUSED, nothing changed (counts only), when a moved claim is named by the machine gap work of another tree,
--         or its sentence is restated by another shared synthesis, another shared job report or another shared claim:
--         slot 570's P2 passes cover those shapes, this slot does not copy them; the operator decides (findings).
--     Counts only (NOTICE), never content. A second run has nothing to move. The batch is recorded in
--     personal_reports_batches; revert-personal-reports-private.sql restores exactly that batch, byte-identical.
-- The archives and the saved text are readable by no app role.
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-personal-reports-private.sql
-- Refused (nothing changed) unless slots 390, 420 and 570 are applied. One transaction; lock waits bounded (10 s).
-- Fresh volume: runs after 780 (nothing to move). Live: a fresh DB backup, the research curator and the wiki compile
-- STOPPED (no filing while the rule changes), psql -f, then check-personal-reports-private.sql (read-only); the images need
-- no change for the rule (they ask it). RE-RUN IT AFTER ANY RE-RUN OF 390 OR 420: each re-creates research_job_report_owner
-- without the personal arm (the check script then says 'rule in place=false'); a re-run of 796 adds it back. Revert: revert-personal-reports-private.sql FIRST - before any revert of 570, 420
-- or 390 (it restores into their archives' rows).
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = notice;

DO $$
BEGIN
    IF to_regclass('public.research_private_reports') IS NULL OR to_regclass('public.research_report_isolation_archive') IS NULL
       OR to_regprocedure('public.research_job_report_owner(uuid)') IS NULL THEN
        RAISE EXCEPTION 'personal reports: refused, nothing changed - slot 390 (init-report-isolation.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regclass('public.research_handbacks') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.research_jobs'::regclass AND attname = 'request_kind' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'personal reports: refused, nothing changed - slot 420 (init-request-boundary.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regclass('public.private_report_claims_archive') IS NULL OR to_regclass('public.inlet_private_claims') IS NULL
       OR to_regprocedure('public.private_report_claim_file(text,uuid,text,uuid,text,text,integer,vector,jsonb)') IS NULL THEN
        RAISE EXCEPTION 'personal reports: refused, nothing changed - slot 570 (init-private-report-claims.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.research_private_report_claims'::regclass AND contype = 'f'
                                            AND confrelid = 'public.claims'::regclass) THEN
        RAISE EXCEPTION 'personal reports: refused, nothing changed - the link onto public.claims still has its foreign key (slot 570 reverted?)' USING ERRCODE = '55000';
    END IF;
END $$;

-- ── the saved rule and the batch record (no app role reads either) ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.personal_reports_saved (
    fn       TEXT PRIMARY KEY,           -- regprocedure text
    def      TEXT NOT NULL,              -- pg_get_functiondef as the database held it before this slot
    comment  TEXT,
    saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.personal_reports_batches (
    batch       UUID PRIMARY KEY,        -- the batch id the move's rows carry in BOTH archives (390's and 570's)
    moved_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    restored_at TIMESTAMPTZ
);
DO $$
DECLARE r RECORD;
BEGIN
    ALTER TABLE public.personal_reports_saved ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.personal_reports_saved FORCE ROW LEVEL SECURITY;
    ALTER TABLE public.personal_reports_batches ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.personal_reports_batches FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON public.personal_reports_saved FROM PUBLIC;
    REVOKE ALL ON public.personal_reports_batches FROM PUBLIC;
    -- the schema's default privileges hand every new table to the app roles: take those back
    FOR r IN SELECT DISTINCT ro.rolname AS grantee, c.oid::regclass::text AS tbl
               FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
              WHERE c.oid IN ('public.personal_reports_saved'::regclass, 'public.personal_reports_batches'::regclass)
                AND NOT ro.rolsuper AND ro.oid <> c.relowner LOOP
        EXECUTE format('REVOKE ALL ON %s FROM %I', r.tbl, r.grantee);
    END LOOP;
END $$;
COMMENT ON TABLE public.personal_reports_saved IS
  'rw-personal-reports-private (slot 796): research_job_report_owner as it was before this slot; revert-personal-reports-private.sql puts it back. Readable by no app role.';
COMMENT ON TABLE public.personal_reports_batches IS
  'rw-personal-reports-private (slot 796): the batch ids of the move (rows in research_report_isolation_archive and private_report_claims_archive); the revert restores exactly these. Readable by no app role.';

-- the rule as it is now, once: a re-run keeps the FIRST saved text (the rule before 796), never 796's own
INSERT INTO public.personal_reports_saved (fn, def, comment)
SELECT 'public.research_job_report_owner(uuid)', pg_get_functiondef('public.research_job_report_owner(uuid)'::regprocedure),
       obj_description('public.research_job_report_owner(uuid)'::regprocedure, 'pg_proc')
 WHERE NOT EXISTS (SELECT 1 FROM public.personal_reports_saved WHERE fn = 'public.research_job_report_owner(uuid)');

-- ── the rule ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- slot 420's text with ONE added arm, after the idea arm: the job's root is a 'personal' request. CREATE OR REPLACE keeps
-- the function's owner, ACL (service_role, and what 450's door check verified) and SECURITY DEFINER.
CREATE OR REPLACE FUNCTION public.research_job_report_owner(p_job UUID)
RETURNS TABLE (idea_id UUID, owner_sub TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_jobs   UUID[];
    v_hit    BOOLEAN;
    v_idea   UUID;
    v_root   UUID;
    v_owners TEXT[];
BEGIN
    IF p_job IS NULL THEN RETURN; END IF;
    -- rw-boundary-core (slot 420): a derived request's research is shared knowledge, whatever points at it
    IF EXISTS (SELECT 1 FROM public.research_jobs j JOIN public.research_jobs r ON r.id = coalesce(j.root_job_id, j.id)
                WHERE j.id = p_job AND r.request_kind = 'derived') THEN
        RETURN;
    END IF;
    -- the job and the root of its tree (a steer / gap branch of an idea's research is the idea's research)
    SELECT array_agg(x) INTO v_jobs FROM (
        SELECT j.id AS x FROM public.research_jobs j WHERE j.id = p_job
        UNION SELECT j.root_job_id FROM public.research_jobs j WHERE j.id = p_job AND j.root_job_id IS NOT NULL) s;
    IF v_jobs IS NULL THEN RETURN; END IF;
    SELECT bool_or(j.branch_kind = 'idea' OR j.refinery_id IS NOT NULL),
           (array_agg(j.refinery_id ORDER BY (j.id = p_job) DESC) FILTER (WHERE j.refinery_id IS NOT NULL))[1]
      INTO v_hit, v_idea
      FROM public.research_jobs j WHERE j.id = ANY(v_jobs);
    IF v_idea IS NULL THEN
        SELECT r.idea_id INTO v_idea FROM public.idea_revisions r
         WHERE lower(r.research_job_id) = ANY(SELECT x::text FROM unnest(v_jobs) x)
         ORDER BY r.created_at DESC LIMIT 1;
        v_hit := coalesce(v_hit, false) OR FOUND;
    END IF;
    IF coalesce(v_hit, false) THEN
        idea_id := v_idea;
        owner_sub := (SELECT NULLIF(i.owner_sub, '') FROM public.ideas i WHERE i.id = v_idea);
        RETURN NEXT;
        RETURN;
    END IF;
    -- rw-personal-reports-private (slot 796): the root is a 'personal' request (plan 09 2.4: report private). Its owner is
    -- what records it: the root's hand-back owner and its prompt owner (a person's subject only). One distinct owner = that
    -- owner; none, or two that disagree = NULL (the report is nobody's: fail closed). Never the job's text.
    SELECT r.id INTO v_root FROM public.research_jobs j JOIN public.research_jobs r ON r.id = coalesce(j.root_job_id, j.id)
     WHERE j.id = p_job AND r.request_kind = 'personal';
    IF v_root IS NULL THEN RETURN; END IF;
    SELECT array_agg(DISTINCT o.s) INTO v_owners FROM (
        SELECT h.owner_sub AS s FROM public.research_handbacks h WHERE h.job_id = v_root
        UNION ALL
        SELECT p.owner_sub FROM public.research_prompts p WHERE p.job_id = v_root) o
     WHERE o.s IS NOT NULL AND o.s ~ '^[A-Za-z0-9][A-Za-z0-9._@|+=:/-]{0,254}$'
       AND o.s !~* '^(service|system|anonymous):' AND lower(o.s) <> 'operator';
    idea_id := NULL;
    owner_sub := CASE WHEN cardinality(v_owners) = 1 THEN v_owners[1] END;
    RETURN NEXT;
END;
$$;
COMMENT ON FUNCTION public.research_job_report_owner(UUID) IS
    'rw-report-isolation + rw-boundary-core + rw-personal-reports-private: no row = a shared report (not an idea job, not a personal request, or a derived request''s); a row = a private report: an idea job (idea_id, the idea''s owner) or a personal request (idea_id NULL, the root''s one recorded owner); owner_sub NULL = nobody reads it';

-- ── the move ───────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    v_batch   UUID := gen_random_uuid();
    v_now     TIMESTAMPTZ := clock_timestamp();
    v_ids     UUID[];
    v_shared  BIGINT := 0;
    v_copies  BIGINT := 0;
    v_n       BIGINT;
    v_total   BIGINT := 0;
    v_threads BIGINT := 0;
    v_cols    TEXT;
    v_scols   TEXT;
    n_own     BIGINT := 0;
    n_held    BIGINT := 0;
    n_edges   BIGINT := 0;
    n_kept_e  BIGINT := 0;
    n_touched BIGINT := 0;
    n_jobs    BIGINT := 0;
    n_pages   BIGINT := 0;
    n_spages  BIGINT := 0;
    n_corr    BIGINT := 0;
    n_gap     BIGINT := 0;
    n_dup     BIGINT := 0;
    n_resyn   BIGINT := 0;
    n_rejob   BIGINT := 0;
    r         RECORD;
    d         RECORD;
BEGIN
    -- no filing while the move reads (readers go through): the persist door writes sources and research_private_reports
    LOCK TABLE public.sources, public.research_private_reports IN SHARE ROW EXCLUSIVE MODE;

    -- every (synthesis, job) link the stack records (390's three: the job result's curator hand-off, the typed 'filed'
    -- event, the job's session), for the syntheses at least one PERSONAL-rooted job filed
    CREATE TEMP TABLE _p796_links (source_id UUID, job_id UUID, hit BOOLEAN, personal BOOLEAN, owner_sub TEXT, at TIMESTAMPTZ) ON COMMIT DROP;
    INSERT INTO _p796_links
    SELECT s.id, l.job_id, o.hit IS NOT NULL, coalesce(rt.request_kind = 'personal', false), o.owner_sub, l.at
      FROM (SELECT j.id AS job_id, j.result -> 'curator' -> 'persist' ->> 'synthesis_id' AS sid, j.created_at AS at FROM public.research_jobs j
             WHERE jsonb_typeof(j.result) = 'object'
            UNION ALL
            SELECT e.job_id, e.payload ->> 'synthesis_id', e.created_at FROM public.research_job_events e WHERE e.type = 'filed'
            UNION ALL
            SELECT j.id, ss.source_id::text, j.created_at FROM public.research_jobs j JOIN public.session_sources ss ON ss.session_id = j.session_id) l
      JOIN public.sources s ON s.id = (CASE WHEN l.sid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN l.sid::uuid END)
                           AND s.content_type = 'research_synthesis'
      JOIN public.research_jobs j0 ON j0.id = l.job_id
      LEFT JOIN public.research_jobs rt ON rt.id = coalesce(j0.root_job_id, j0.id)
      LEFT JOIN LATERAL (SELECT true AS hit, f.owner_sub FROM public.research_job_report_owner(l.job_id) f) o ON true;
    -- an idea's dossier pointer is a private-report link too (390's rule)
    INSERT INTO _p796_links
    SELECT s.id, NULL, true, false, NULLIF(i.owner_sub, ''), i.updated_at
      FROM public.ideas i JOIN public.sources s ON s.id = i.dossier_source_id AND s.content_type = 'research_synthesis'
     WHERE s.id IN (SELECT source_id FROM _p796_links WHERE personal);

    -- a synthesis moves when a personal-rooted job filed it and EVERY job that filed it now has a report owner (a
    -- synthesis a shared job also filed is shared knowledge: left, counted). Its owner: the one owner of its personal
    -- filings (two disagreeing, or none: NULL - nobody reads it); its job: the newest personal filing.
    CREATE TEMP TABLE _p796_move ON COMMIT DROP AS
    SELECT l.source_id,
           (array_agg(l.job_id ORDER BY l.at DESC NULLS LAST) FILTER (WHERE l.personal))[1] AS job_id,
           CASE WHEN count(DISTINCT coalesce(l.owner_sub, '')) FILTER (WHERE l.personal) = 1
                THEN (array_agg(l.owner_sub) FILTER (WHERE l.personal))[1] END AS owner_sub
      FROM _p796_links l
     GROUP BY l.source_id
    HAVING bool_or(l.personal) AND bool_and(l.hit);
    UPDATE _p796_move SET owner_sub = NULL WHERE NOT public.private_report_claim_subject_ok(owner_sub);
    SELECT count(DISTINCT l.source_id) INTO v_shared FROM _p796_links l
     WHERE l.personal AND l.source_id NOT IN (SELECT source_id FROM _p796_move);
    SELECT array_agg(source_id ORDER BY source_id) INTO v_ids FROM _p796_move;
    IF v_ids IS NULL THEN
        RAISE NOTICE 'personal reports: nothing to move (personal reports filed shared that another, shared job also filed - left shared: %)', v_shared;
        RETURN;
    END IF;

    LOCK TABLE public.claims, public.claim_sources, public.research_private_report_claims, public.research_jobs, public.wiki_pages,
               public.inlet_private_claims, public.inlet_private_claim_sources, public.research_steers, public.research_job_events,
               public.threads
        IN SHARE ROW EXCLUSIVE MODE;

    -- the claims to move: filed from a moved synthesis; the owner is the report's (none: withheld)
    CREATE TEMP TABLE _p796c ON COMMIT DROP AS
    SELECT c.id, m.owner_sub AS owner, c.synthesis_id AS sid, c.text, public.private_report_claim_norm(c.text) AS n
      FROM public.claims c JOIN _p796_move m ON m.source_id = c.synthesis_id;
    SELECT count(*) FILTER (WHERE owner IS NOT NULL), count(*) FILTER (WHERE owner IS NULL) INTO n_own, n_held FROM _p796c;

    -- ── refusals: shapes slot 570's P2 passes cover and this slot does not copy (counts only) ──
    IF EXISTS (SELECT 1 FROM _p796c) THEN
        -- machine gap work naming a moved claim by id, on a tree that is not the claim owner's
        SELECT count(*) INTO n_gap FROM (
            SELECT 1 AS one FROM public.research_jobs j JOIN _p796c x ON j.gap_ref = 'claim:' || x.id::text
             WHERE public.private_report_claims_tree_owner(j.id) IS DISTINCT FROM x.owner OR x.owner IS NULL
            UNION ALL
            SELECT 1 FROM public.research_steers s JOIN _p796c x ON (s.gap ->> 'claim_id') = x.id::text
            UNION ALL
            SELECT 1 FROM public.research_job_events e JOIN _p796c x ON (e.payload ->> 'claim_id') = x.id::text
             WHERE e.type IN ('gap', 'interhub_gap')) g;
        -- another shared claim (same text, not filed from a moved synthesis)
        SELECT count(*) INTO n_dup FROM public.claims c
         WHERE c.id NOT IN (SELECT id FROM _p796c) AND c.content_hash IN (SELECT md5(lower(btrim(x.text))) FROM _p796c x);
        -- another shared synthesis restating a moved claim's sentence (24+ letters)
        SELECT count(*) INTO n_resyn FROM public.sources s
         WHERE s.content_type = 'research_synthesis' AND s.id <> ALL(v_ids)
           AND EXISTS (SELECT 1 FROM _p796c x WHERE length(x.n) >= 24
                         AND position(x.n IN public.private_report_claim_norm(coalesce(s.title, '') || ' ' || coalesce(s.content, ''))) > 0);
        -- another shared job's report (a job with no report owner) restating one
        SELECT count(*) INTO n_rejob FROM public.research_jobs j
         WHERE jsonb_typeof(j.result) = 'object' AND NOT EXISTS (SELECT 1 FROM public.research_job_report_owner(j.id))
           AND j.id NOT IN (SELECT job_id FROM _p796_links WHERE job_id IS NOT NULL AND source_id = ANY(v_ids))
           AND EXISTS (SELECT 1 FROM _p796c x WHERE length(x.n) >= 24
                         AND position(x.n IN public.private_report_claim_norm(coalesce(j.result ->> 'synthesis', '') || ' ' || coalesce(j.result ->> 'prose', ''))) > 0);
        IF n_gap + n_dup + n_resyn + n_rejob > 0 THEN
            RAISE EXCEPTION 'personal reports: refused, nothing changed - the claims of % personal report(s) are also carried by other shared rows (machine gap work %, other shared claims %, other shared syntheses %, other shared job reports %); slot 570''s P2 passes are not copied here: the operator decides',
                cardinality(v_ids), n_gap, n_dup, n_resyn, n_rejob USING ERRCODE = '55000';
        END IF;
    END IF;
    -- a dependent of a moved claim this move cannot archive stops it (any foreign key onto claims but claim_sources)
    FOR r IN SELECT con.conrelid::regclass::text AS tbl, a.attname AS col, cardinality(con.conkey) AS n_cols
               FROM pg_constraint con
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
              WHERE con.contype = 'f' AND con.confrelid = 'public.claims'::regclass
                AND con.conrelid NOT IN ('public.claim_sources'::regclass) LOOP
        IF r.n_cols <> 1 THEN
            RAISE EXCEPTION 'personal reports: refused, nothing changed - a multi-column foreign key onto claims (%)', r.tbl USING ERRCODE = '55000';
        END IF;
        EXECUTE format('SELECT count(*) FROM %s t WHERE t.%I IN (SELECT id FROM _p796c)', r.tbl, r.col) INTO v_n;
        IF v_n > 0 THEN
            RAISE EXCEPTION 'personal reports: refused, nothing changed - % row(s) of % reference a claim to move', v_n, r.tbl USING ERRCODE = '55000';
        END IF;
    END LOOP;

    INSERT INTO public.personal_reports_batches (batch, moved_at) VALUES (v_batch, v_now);

    -- 1. the private copies (390's shape: owner, no idea, the newest personal job, migrated_source_id = the shared row)
    INSERT INTO public.research_private_reports
        (research_key, owner_sub, idea_id, job_id, title, content, claim, research_query, run_kind, volatility,
         revalidate_days, researched_on, metadata, migrated_source_id, created_at, updated_at)
    SELECT coalesce(s.research_key, 'migrated:' || s.id::text), m.owner_sub, NULL, m.job_id, coalesce(s.title, ''),
           coalesce(s.content, ''), s.metadata ->> 'claim', s.research_query, s.run_kind, s.volatility, s.revalidate_days,
           s.researched_on, coalesce(s.metadata, '{}'::jsonb), s.id, s.created_at, v_now
      FROM _p796_move m JOIN public.sources s ON s.id = m.source_id
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_copies = ROW_COUNT;
    IF v_copies <> cardinality(v_ids) THEN
        RAISE EXCEPTION 'personal reports: refused, nothing changed - % of % report(s) could not be copied private (the owner already holds a private report with the same key)',
            cardinality(v_ids) - v_copies, cardinality(v_ids) USING ERRCODE = '55000';
    END IF;

    -- 2. the claims (570's representation, 570's archive, this batch): archive first - the claims, every edge of or onto
    --    them, every shared claim that loses an edge (whole)
    IF n_own + n_held > 0 THEN
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
        SELECT v_batch, 'public.claims', CASE WHEN x.owner IS NULL THEN 'x' ELSE 'k' END, c.id::text, to_jsonb(c)
          FROM public.claims c JOIN _p796c x ON x.id = c.id;
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
        SELECT v_batch, 'public.claim_sources', 'e', cs.claim_id::text, to_jsonb(cs)
          FROM public.claim_sources cs
         WHERE cs.claim_id IN (SELECT id FROM _p796c) OR cs.parent_claim_id IN (SELECT id FROM _p796c);
        GET DIAGNOSTICS n_edges = ROW_COUNT;
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
        SELECT v_batch, 'public.claims', 'm', c.id::text, to_jsonb(c)
          FROM public.claims c
         WHERE c.id NOT IN (SELECT id FROM _p796c)
           AND (c.id IN (SELECT cs.claim_id FROM public.claim_sources cs WHERE cs.parent_claim_id IN (SELECT id FROM _p796c))
             OR c.id IN (SELECT cs.parent_claim_id FROM public.claim_sources cs WHERE cs.claim_id IN (SELECT id FROM _p796c)));
        GET DIAGNOSTICS n_touched = ROW_COUNT;
        -- the owner's copy: the claim's own columns, the owner, this batch; its own edges, keyed by owner
        FOR r IN SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS typ
                   FROM pg_attribute a
                  WHERE a.attrelid = 'public.claims'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                    AND NOT EXISTS (SELECT 1 FROM pg_attribute b WHERE b.attrelid = 'public.inlet_private_claims'::regclass AND b.attname = a.attname AND NOT b.attisdropped) LOOP
            EXECUTE format('ALTER TABLE public.inlet_private_claims ADD COLUMN %I %s', r.attname, r.typ);
        END LOOP;
        SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum), string_agg('s.' || quote_ident(attname), ', ' ORDER BY attnum)
          INTO v_cols, v_scols
          FROM pg_attribute WHERE attrelid = 'public.claims'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '';
        EXECUTE format('INSERT INTO public.inlet_private_claims (%s, inlet_owner_sub, inlet_batch) SELECT %s, x.owner, $1 FROM public.claims s JOIN _p796c x ON x.id = s.id WHERE x.owner IS NOT NULL',
                       v_cols, v_scols) USING v_batch;
        INSERT INTO public.inlet_private_claim_sources (claim_id, edge_ref, owner_sub, batch, source_id, parent_claim_id, row_data)
        SELECT cs.claim_id, md5(to_jsonb(cs)::text), x.owner, v_batch, cs.source_id, cs.parent_claim_id, to_jsonb(cs)
          FROM public.claim_sources cs JOIN _p796c x ON x.id = cs.claim_id
         WHERE x.owner IS NOT NULL;
        GET DIAGNOSTICS n_kept_e = ROW_COUNT;

        -- the jobs: a result element naming a moved claim leaves every job whose report owner is not the claim's owner
        CREATE TEMP TABLE _p796_jobs ON COMMIT DROP AS
        SELECT j.id, j.result, to_jsonb(j) -> 'metrics' AS metrics,
               (SELECT o.owner_sub FROM public.research_job_report_owner(j.id) o LIMIT 1) AS job_owner
          FROM public.research_jobs j
         WHERE jsonb_typeof(j.result) = 'object'
           AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.result -> 'claims') = 'array' THEN j.result -> 'claims' ELSE '[]'::jsonb END
                                                          || CASE WHEN jsonb_typeof(j.result -> 'reuse_claims') = 'array' THEN j.result -> 'reuse_claims' ELSE '[]'::jsonb END) e
                        JOIN _p796c x ON x.id::text = (e ->> 'id'));
        ALTER TABLE _p796_jobs ADD COLUMN new_result JSONB, ADD COLUMN new_metrics JSONB, ADD COLUMN cut_reuse INT;
        UPDATE _p796_jobs t SET new_result = t.result
              || CASE WHEN jsonb_typeof(t.result -> 'claims') = 'array' THEN jsonb_build_object('claims', coalesce((
                     SELECT jsonb_agg(e ORDER BY o) FROM jsonb_array_elements(t.result -> 'claims') WITH ORDINALITY AS z(e, o)
                      WHERE NOT EXISTS (SELECT 1 FROM _p796c x WHERE x.id::text = (z.e ->> 'id') AND (x.owner IS NULL OR x.owner IS DISTINCT FROM t.job_owner))), '[]'::jsonb)) ELSE '{}'::jsonb END
              || CASE WHEN jsonb_typeof(t.result -> 'reuse_claims') = 'array' THEN jsonb_build_object('reuse_claims', coalesce((
                     SELECT jsonb_agg(e ORDER BY o) FROM jsonb_array_elements(t.result -> 'reuse_claims') WITH ORDINALITY AS z(e, o)
                      WHERE NOT EXISTS (SELECT 1 FROM _p796c x WHERE x.id::text = (z.e ->> 'id') AND (x.owner IS NULL OR x.owner IS DISTINCT FROM t.job_owner))), '[]'::jsonb)) ELSE '{}'::jsonb END,
               cut_reuse = CASE WHEN jsonb_typeof(t.result -> 'reuse_claims') = 'array' THEN (
                     SELECT count(*) FROM jsonb_array_elements(t.result -> 'reuse_claims') z(e)
                      WHERE EXISTS (SELECT 1 FROM _p796c x WHERE x.id::text = (z.e ->> 'id') AND (x.owner IS NULL OR x.owner IS DISTINCT FROM t.job_owner))) ELSE 0 END;
        UPDATE _p796_jobs t SET new_metrics = CASE WHEN t.cut_reuse > 0 AND jsonb_typeof(t.metrics -> 'claims_reused') = 'number'
                                                  THEN t.metrics || jsonb_build_object('claims_reused', greatest((t.metrics ->> 'claims_reused')::numeric - t.cut_reuse, 0))
                                                  ELSE t.metrics END;
        DELETE FROM _p796_jobs t WHERE t.new_result IS NOT DISTINCT FROM t.result AND t.new_metrics IS NOT DISTINCT FROM t.metrics;
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
        SELECT v_batch, 'public.research_jobs', 'j', t.id::text, jsonb_build_object('id', t.id, 'result', t.result, 'metrics', t.metrics)
          FROM _p796_jobs t;
        GET DIAGNOSTICS n_jobs = ROW_COUNT;

        DELETE FROM public.claim_sources cs WHERE cs.claim_id IN (SELECT id FROM _p796c) OR cs.parent_claim_id IN (SELECT id FROM _p796c);
        DELETE FROM public.claims c WHERE c.id IN (SELECT id FROM _p796c);
        -- the link back to the private copy, for the moved and the withheld claims alike (570's model: a withheld claim
        -- keeps its link to its report; the link guard admits this superuser session, outside a PostgREST request)
        INSERT INTO public.research_private_report_claims (report_id, claim_id)
        SELECT p.id, x.id FROM _p796c x JOIN public.research_private_reports p ON p.migrated_source_id = x.sid
        ON CONFLICT DO NOTHING;
        PERFORM set_config('session_replication_role', 'replica', true);
        IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.research_jobs'::regclass AND attname = 'metrics' AND NOT attisdropped) THEN
            UPDATE public.research_jobs j SET result = t.new_result, metrics = t.new_metrics FROM _p796_jobs t WHERE t.id = j.id;
        ELSE
            UPDATE public.research_jobs j SET result = t.new_result FROM _p796_jobs t WHERE t.id = j.id;
        END IF;
        PERFORM set_config('session_replication_role', 'origin', true);
    END IF;

    -- 2b. a SHARED claim with an edge onto a moved synthesis (it cited the report as a source): that edge goes with the
    --     synthesis below (390's cascade) and the claim's confidence is recomputed when it goes - so the claim is archived
    --     whole first (570's archive, m), and the revert puts its image back after the edge
    INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
    SELECT v_batch, 'public.claims', 'm', c.id::text, to_jsonb(c)
      FROM public.claims c
     WHERE c.id IN (SELECT cs.claim_id FROM public.claim_sources cs WHERE cs.source_id = ANY(v_ids))
       AND NOT EXISTS (SELECT 1 FROM public.private_report_claims_archive a WHERE a.batch = v_batch AND a.action = 'm' AND a.ref = c.id::text);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    n_touched := n_touched + v_n;

    -- 3. the synthesis rows (390's move, 390's archive, this batch): the sources rows, then every row a foreign key onto
    --    them would cascade / set NULL / set to its default (the claims left already: none of theirs is here)
    INSERT INTO public.research_report_isolation_archive (batch, source_id, tbl, col, action, row_data)
    SELECT v_batch, s.id, 'public.sources', 'id', 's', to_jsonb(s) FROM public.sources s WHERE s.id = ANY(v_ids);
    IF EXISTS (SELECT 1 FROM pg_constraint con WHERE con.contype = 'f' AND con.confrelid = 'public.sources'::regclass
                                               AND cardinality(con.conkey) <> 1) THEN
        RAISE EXCEPTION 'personal reports: refused, nothing changed - a multi-column foreign key references sources' USING ERRCODE = '55000';
    END IF;
    FOR r IN
        SELECT con.conrelid::regclass::text AS tbl, a.attname AS col, con.confdeltype::text AS act
          FROM pg_constraint con
          JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
         WHERE con.contype = 'f' AND con.confrelid = 'public.sources'::regclass AND cardinality(con.conkey) = 1
    LOOP
        EXECUTE format('SELECT count(*) FROM %s t WHERE t.%I = ANY($1)', r.tbl, r.col) INTO v_n USING v_ids;
        IF v_n = 0 THEN CONTINUE; END IF;
        IF r.act NOT IN ('c', 'n', 'd') THEN
            RAISE EXCEPTION 'personal reports: refused, nothing changed - % rows of % reference a moved synthesis through a foreign key that would refuse the delete (%)', v_n, r.tbl, r.act USING ERRCODE = '55000';
        END IF;
        IF r.act = 'c' THEN
            FOR d IN
                SELECT c2.conrelid::regclass::text AS tbl2,
                       (SELECT string_agg(format('t2.%I = t.%I', ca.attname, pa.attname), ' AND ')
                          FROM unnest(c2.conkey, c2.confkey) k(c, p)
                          JOIN pg_attribute ca ON ca.attrelid = c2.conrelid AND ca.attnum = k.c
                          JOIN pg_attribute pa ON pa.attrelid = c2.confrelid AND pa.attnum = k.p) AS on_clause
                  FROM pg_constraint c2
                 WHERE c2.contype = 'f' AND c2.confrelid = r.tbl::regclass
            LOOP
                EXECUTE format('SELECT count(*) FROM %s t2 WHERE EXISTS (SELECT 1 FROM %s t WHERE t.%I = ANY($1) AND %s)',
                               d.tbl2, r.tbl, r.col, d.on_clause) INTO v_n USING v_ids;
                IF v_n > 0 THEN
                    RAISE EXCEPTION 'personal reports: refused, nothing changed - % rows of % hang off % rows the move would cascade', v_n, d.tbl2, r.tbl USING ERRCODE = '55000';
                END IF;
            END LOOP;
        END IF;
        EXECUTE format('INSERT INTO public.research_report_isolation_archive (batch, source_id, tbl, col, action, row_data)
                        SELECT $1, t.%I, %L, %L, %L, to_jsonb(t) FROM %s t WHERE t.%I = ANY($2)', r.col, r.tbl, r.col, r.act, r.tbl, r.col)
            USING v_batch, v_ids;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        v_total := v_total + v_n;
        IF r.act IN ('n', 'd') THEN
            PERFORM set_config('session_replication_role', 'replica', true);
            EXECUTE format('UPDATE %s t SET %I = %s WHERE t.%I = ANY($1)', r.tbl, r.col,
                           CASE r.act WHEN 'n' THEN 'NULL' ELSE 'DEFAULT' END, r.col) USING v_ids;
            PERFORM set_config('session_replication_role', 'origin', true);
        END IF;
    END LOOP;
    -- the entities the moved reports' extraction cited: bumped, so the next compile regenerates their pages from what is shared
    IF to_regclass('public.source_entities') IS NOT NULL AND to_regclass('public.entities') IS NOT NULL THEN
        INSERT INTO public.research_report_isolation_archive (batch, source_id, tbl, col, action, row_data)
        SELECT DISTINCT ON (e.id) v_batch, se.source_id, 'public.entities', 'updated_at', 'u',
               jsonb_build_object('id', e.id, 'updated_at', e.updated_at, 'bumped_to', v_now)
          FROM public.source_entities se JOIN public.entities e ON e.id = se.entity_id
         WHERE se.source_id = ANY(v_ids)
         ORDER BY e.id, se.source_id;
        PERFORM set_config('session_replication_role', 'replica', true);
        UPDATE public.entities e SET updated_at = v_now
          FROM public.research_report_isolation_archive a
         WHERE a.batch = v_batch AND a.action = 'u' AND (a.row_data ->> 'id') = e.id::text;
        PERFORM set_config('session_replication_role', 'origin', true);
    END IF;
    DELETE FROM public.sources s WHERE s.id = ANY(v_ids);

    -- 4. the threads (390's rule, round 6/7: every thread tied to a moved personal job is treated as minted - renamed,
    --    re-slugged, its notebook labels relabelled, its hub page withheld, its description re-made from shared material)
    CREATE TEMP TABLE _p796_tjobs ON COMMIT DROP AS
    SELECT DISTINCT t.id AS thread_id, y.job_id FROM (
        SELECT (j.result -> 'curator' ->> 'thread_id') AS tid, j.id AS job_id FROM public.research_jobs j
         WHERE j.id IN (SELECT l.job_id FROM _p796_links l WHERE l.personal AND l.source_id = ANY(v_ids))
        UNION ALL
        SELECT e.payload ->> 'thread_id', e.job_id FROM public.research_job_events e
         WHERE e.type = 'filed'
           AND (e.job_id IN (SELECT l.job_id FROM _p796_links l WHERE l.personal AND l.source_id = ANY(v_ids))
                OR e.payload ->> 'synthesis_id' IN (SELECT x::text FROM unnest(v_ids) x))) y
      JOIN public.threads t ON t.id::text = y.tid;
    CREATE TEMP TABLE _p796_threads ON COMMIT DROP AS
    SELECT DISTINCT x.thread_id AS id, true AS minted FROM (
        SELECT thread_id FROM _p796_tjobs
        UNION ALL
        SELECT (a.row_data ->> 'thread_id')::uuid FROM public.research_report_isolation_archive a
         WHERE a.batch = v_batch AND to_regclass(a.tbl) = 'public.thread_sources'::regclass) x
     WHERE x.thread_id IN (SELECT id FROM public.threads);
    INSERT INTO public.research_report_isolation_archive (batch, source_id, tbl, col, action, row_data)
    SELECT v_batch, v_ids[1], 'public.threads', 'id', 't', to_jsonb(t) || jsonb_build_object('_minted', rt.minted)
      FROM _p796_threads rt JOIN public.threads t ON t.id = rt.id;
    GET DIAGNOSTICS v_threads = ROW_COUNT;
    CREATE TEMP TABLE _p796_names ON COMMIT DROP AS
    SELECT DISTINCT tj.thread_id, j.result -> 'curator' ->> 'thread_name' AS name
      FROM _p796_tjobs tj JOIN public.research_jobs j ON j.id = tj.job_id
     WHERE coalesce(j.result -> 'curator' ->> 'thread_name', '') <> ''
    UNION
    SELECT t.id, t.name FROM public.threads t WHERE t.id IN (SELECT id FROM _p796_threads);
    CREATE TEMP TABLE _p796_relabel ON COMMIT DROP AS
    SELECT DISTINCT ON (s.id) s.id AS source_id, x.thread_id
      FROM (SELECT ts.source_id, ts.thread_id FROM public.thread_sources ts WHERE ts.thread_id IN (SELECT id FROM _p796_threads)
            UNION ALL
            SELECT ss.source_id, tj.thread_id FROM _p796_tjobs tj
              JOIN public.research_job_events e ON e.job_id = tj.job_id AND e.type = 'filed'
              JOIN public.session_sources ss ON ss.session_id::text = e.payload ->> 'session_id'
            UNION ALL
            SELECT ss.source_id, tj.thread_id FROM _p796_tjobs tj
              JOIN public.research_jobs j ON j.id = tj.job_id
              JOIN public.session_sources ss ON ss.session_id = j.session_id
            UNION ALL
            SELECT s2.id, n.thread_id FROM _p796_names n JOIN public.sources s2 ON s2.notebook = n.name) x
      JOIN public.sources s ON s.id = x.source_id
     WHERE coalesce(s.notebook, '') <> ''
     ORDER BY s.id, x.thread_id;
    INSERT INTO public.research_report_isolation_archive (batch, source_id, tbl, col, action, row_data)
    SELECT v_batch, v_ids[1], 'public.sources', 'notebook', 'b',
           jsonb_build_object('id', s.id, 'notebook', s.notebook, 'relabelled_to', 'Research thread ' || left(rl.thread_id::text, 8))
      FROM _p796_relabel rl JOIN public.sources s ON s.id = rl.source_id
     WHERE s.notebook IS DISTINCT FROM 'Research thread ' || left(rl.thread_id::text, 8);
    UPDATE public.threads t
       SET description = (SELECT 'Shared sources: ' || string_agg(x.title, '; ' ORDER BY x.title)
                            FROM (SELECT DISTINCT s.title FROM public.thread_sources ts JOIN public.sources s ON s.id = ts.source_id
                                   WHERE ts.thread_id = t.id AND s.retraction_committed_at IS NULL AND coalesce(s.title, '') <> ''
                                   ORDER BY s.title LIMIT 8) x),
           embedding = NULL,
           name = 'Research thread ' || left(t.id::text, 8),
           slug = CASE WHEN t.slug IS NOT NULL THEN 'research-thread-' || left(t.id::text, 8) ELSE t.slug END,
           status = CASE WHEN NOT EXISTS (SELECT 1 FROM public.thread_sources ts WHERE ts.thread_id = t.id)
                              AND NOT EXISTS (SELECT 1 FROM public.claims c WHERE c.thread_id = t.id)
                         THEN 'archived' ELSE t.status END
      FROM _p796_threads rt WHERE rt.id = t.id;
    PERFORM set_config('session_replication_role', 'replica', true);
    UPDATE public.sources s SET notebook = a.row_data ->> 'relabelled_to'
      FROM public.research_report_isolation_archive a
     WHERE a.batch = v_batch AND a.action = 'b' AND (a.row_data ->> 'id') = s.id::text;
    PERFORM set_config('session_replication_role', 'origin', true);
    SELECT count(*) INTO v_n FROM public.threads t JOIN public.research_report_isolation_archive a
        ON a.batch = v_batch AND a.action = 't' AND (a.row_data ->> 'id') = t.id::text
     WHERE t.name = a.row_data ->> 'name'
        OR (t.slug IS NOT DISTINCT FROM NULLIF(a.row_data ->> 'slug', '') AND a.row_data ->> 'slug' IS NOT NULL)
        OR (coalesce(a.row_data ->> 'description', '') <> '' AND t.description IS NOT DISTINCT FROM a.row_data ->> 'description')
        OR t.embedding IS NOT NULL;
    v_n := v_n + (SELECT count(*) FROM _p796_relabel rl JOIN public.sources s ON s.id = rl.source_id
                   WHERE s.notebook IS DISTINCT FROM 'Research thread ' || left(rl.thread_id::text, 8))
               + (SELECT count(*) FROM public.sources s JOIN _p796_names n ON s.notebook = n.name);
    IF v_threads <> (SELECT count(*) FROM _p796_threads) OR v_n <> 0 THEN
        RAISE EXCEPTION 'personal reports: refused, nothing changed - % thread(s) the moved reports named or described, % archived, % still carry it',
            (SELECT count(*) FROM _p796_threads), v_threads, v_n USING ERRCODE = '55000';
    END IF;

    -- 5. every wiki page that shows a moved report (its leaf, a page linking it, a re-slugged thread's old hub): 390's
    --    predicate reads this batch's archive rows; archived and withheld (390's guard keeps them out from now on)
    INSERT INTO public.research_report_isolation_archive (batch, source_id, tbl, col, action, row_data)
    SELECT v_batch, v_ids[1], 'public.wiki_pages', 'slug', 'w', to_jsonb(w)
      FROM public.wiki_pages w WHERE public.report_isolation_page_shows_report(w.slug, w.body, w.links);
    GET DIAGNOSTICS n_spages = ROW_COUNT;
    DELETE FROM public.wiki_pages w USING public.research_report_isolation_archive a
     WHERE a.batch = v_batch AND a.action = 'w' AND a.row_data ->> 'slug' = w.slug;

    -- 6. every other non-note page carrying a moved claim's text (570's skeleton match, 24+ letters): archived (570's
    --    archive, w) and withheld; 570's wiki guard keeps them out from now on (it reads the owner store / the withheld rows)
    IF EXISTS (SELECT 1 FROM _p796c WHERE length(n) >= 24) THEN
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
        SELECT v_batch, 'public.wiki_pages', 'w', w.slug, to_jsonb(w)
          FROM public.wiki_pages w
         WHERE w.page_class IS DISTINCT FROM 'note'
           AND EXISTS (SELECT 1 FROM _p796c x WHERE length(x.n) >= 24
                         AND position(x.n IN public.private_report_claim_norm(coalesce(w.slug, '') || ' ' || coalesce(w.title, '') || ' ' || coalesce(w.body, ''))) > 0)
         ORDER BY w.ctid;
        GET DIAGNOSTICS n_pages = ROW_COUNT;
        DELETE FROM public.wiki_pages w USING public.private_report_claims_archive a
         WHERE a.batch = v_batch AND a.action = 'w' AND a.ref = w.slug;
    END IF;

    -- 7. the corroboration lines of a private run (570's line: the guard on source_corroborations neutralises new ones;
    --    the lines of the runs this move made private are archived, c, and made neutral now)
    IF to_regclass('public.source_corroborations') IS NOT NULL THEN
        INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
        SELECT v_batch, 'public.source_corroborations', 'c', sc.id::text, to_jsonb(sc)
          FROM public.source_corroborations sc
         WHERE sc.claim_text NOT LIKE 'private-text:%' AND public.private_report_claims_job_private(sc.job_id);
        GET DIAGNOSTICS n_corr = ROW_COUNT;
        IF n_corr > 0 THEN
            PERFORM set_config('session_replication_role', 'replica', true);
            UPDATE public.source_corroborations sc
               SET claim_text = public.private_report_claims_neutral_line(sc.from_source_id, sc.to_source_id, sc.claim_text)
              FROM public.private_report_claims_archive a
             WHERE a.batch = v_batch AND a.action = 'c' AND a.ref = sc.id::text;
            PERFORM set_config('session_replication_role', 'origin', true);
        END IF;
    END IF;

    -- fail closed: nothing of what moved is left on a shared surface
    IF EXISTS (SELECT 1 FROM public.sources s WHERE s.id = ANY(v_ids))
       OR EXISTS (SELECT 1 FROM public.claims c WHERE c.id IN (SELECT id FROM _p796c))
       OR EXISTS (SELECT 1 FROM public.claim_sources cs WHERE cs.claim_id IN (SELECT id FROM _p796c) OR cs.parent_claim_id IN (SELECT id FROM _p796c))
       OR EXISTS (SELECT 1 FROM public.wiki_pages w WHERE public.report_isolation_page_shows_report(w.slug, w.body, w.links))
       OR (SELECT count(*) FROM public.research_private_report_claims pc JOIN _p796c x ON x.id = pc.claim_id) <> n_own + n_held THEN
        RAISE EXCEPTION 'personal reports: refused, nothing changed - a moved report or claim is still on a shared surface after the move' USING ERRCODE = '55000';
    END IF;
    RAISE NOTICE 'personal reports: % personal report(s) moved private (% to their owner, % withheld: no single owner); % dependent row(s) archived; % left shared (another, shared job also filed them)',
        cardinality(v_ids), (SELECT count(*) FROM _p796_move WHERE owner_sub IS NOT NULL), (SELECT count(*) FROM _p796_move WHERE owner_sub IS NULL), v_total, v_shared;
    RAISE NOTICE 'personal reports: % claim(s) moved to their owner''s store (% edge(s) kept for the owner), % withheld; % edge(s) archived and deleted, % shared claim(s) that lost an edge archived whole, % job result(s) stripped',
        n_own, n_kept_e, n_held, n_edges, n_touched, n_jobs;
    RAISE NOTICE 'personal reports: % thread(s) re-described, % report page(s) and % claim page(s) withheld, % corroboration line(s) made neutral',
        v_threads, n_spages, n_pages, n_corr;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- ============================================================
-- Revert of slot 796 (init-personal-reports-private.sql, research-workbench rw-personal-reports-private).
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f revert-personal-reports-private.sql
-- Run it FIRST - before any revert of 570, 420 or 390: it restores rows into their archives' tables.
--   * every batch the move recorded (personal_reports_batches) and not yet restored comes back, the newest first, with
--     ordinary triggers off (session_replication_role = replica) so every row is byte-identical:
--       - the synthesis half (390's archive, this batch only): the sources rows, every row the delete cascaded, every
--         column it set NULL / to its default (only where still so), the withheld report pages, the threads it renamed
--         (whole row), the notebook labels it relabelled and the entities it bumped (only where still so); then every
--         foreign key on every table written must hold (refused, nothing changed, otherwise);
--       - the claims half (570's archive, this batch only): the moved and withheld claims, their edges, the shared claims
--         that lost an edge (whole image), the jobs' (result, metrics), the withheld claim pages, the corroboration lines;
--         the batch's copies leave the owner stores (inlet_private_claims, inlet_private_claim_sources);
--       - the private copies the move made (research_private_reports.migrated_source_id = a restored row) go, and their
--         links with them (the foreign key cascades);
--     Refused, nothing changed: a moved report's id or research_key is in sources again, or a moved claim's thread and
--     text were filed as a shared claim meanwhile.
--   * research_job_report_owner goes back to the text the database held before slot 796 (personal_reports_saved), byte
--     for byte; its owner, ACL and SECURITY DEFINER are kept (CREATE OR REPLACE).
--   * a personal report the persist door filed private AFTER slot 796 (not a moved one) is KEPT private, counted: the
--     rule no longer names its owner, so nobody reads it (fail closed), and nothing is published by a revert.
--   * the archives' rows of the batch carry restored_at; the saved text and the batch table stay (restored rows marked).
-- Counts only (NOTICE). A second run has nothing to restore.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = notice;

DO $$
DECLARE
    v_batch UUID;
    v_ids   UUID[];
    v_cols  TEXT;
    v_scol  TEXT;
    v_pk    TEXT;
    v_n     BIGINT;
    v_arch  BIGINT;
    r       RECORD;
    f       RECORD;
    n_b     INT := 0;
    n_s     BIGINT := 0;
    n_dep   BIGINT := 0;
    n_t     BIGINT := 0;
    n_k     BIGINT := 0;
    n_e     BIGINT := 0;
    n_m     BIGINT := 0;
    n_j     BIGINT := 0;
    n_w     BIGINT := 0;
    n_c     BIGINT := 0;
    n_copy  BIGINT := 0;
    n_kept  BIGINT := 0;
    v_def   TEXT;
    v_cmt   TEXT;
BEGIN
    IF to_regclass('public.personal_reports_batches') IS NULL THEN
        RAISE NOTICE 'personal reports revert: slot 796 was never applied - nothing to restore';
        RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM public.personal_reports_batches WHERE restored_at IS NULL) THEN
        LOCK TABLE public.sources, public.research_private_reports, public.claims, public.claim_sources, public.research_private_report_claims,
                   public.research_jobs, public.wiki_pages, public.inlet_private_claims, public.inlet_private_claim_sources, public.threads
            IN SHARE ROW EXCLUSIVE MODE;
    END IF;
    FOR v_batch IN SELECT b.batch FROM public.personal_reports_batches b WHERE b.restored_at IS NULL ORDER BY b.moved_at DESC, b.batch LOOP
        n_b := n_b + 1;
        SELECT array_agg(DISTINCT a.source_id) INTO v_ids FROM public.research_report_isolation_archive a
         WHERE a.batch = v_batch AND a.action = 's' AND a.restored_at IS NULL;
        -- refusals first, nothing changed
        SELECT count(*) INTO v_n FROM public.research_report_isolation_archive a JOIN public.sources s
            ON s.id = a.source_id OR (s.content_type = 'research_synthesis' AND s.research_key IS NOT DISTINCT FROM a.row_data ->> 'research_key' AND a.row_data ->> 'research_key' IS NOT NULL)
         WHERE a.batch = v_batch AND a.action = 's' AND a.restored_at IS NULL;
        IF v_n > 0 THEN
            RAISE EXCEPTION 'personal reports revert: refused, nothing changed - % moved report(s) cannot go back: a row with the same id or research_key is in sources', v_n USING ERRCODE = '55000';
        END IF;
        SELECT count(*) INTO v_n FROM public.private_report_claims_archive a JOIN public.claims c
            ON c.content_hash = a.row_data ->> 'content_hash' AND c.thread_id IS NOT DISTINCT FROM (a.row_data ->> 'thread_id')::uuid
         WHERE a.batch = v_batch AND a.action IN ('k', 'x') AND a.restored_at IS NULL AND c.id::text <> a.ref;
        IF v_n > 0 THEN
            RAISE EXCEPTION 'personal reports revert: refused, nothing changed - % shared claim(s) filed since carry a moved claim''s thread and text', v_n USING ERRCODE = '55000';
        END IF;

        PERFORM set_config('session_replication_role', 'replica', true);
        -- ── the synthesis half (390's archive): parents first, then the cascaded rows, the set-NULL columns, the pages
        FOR r IN
            SELECT a.tbl, a.col, a.action FROM public.research_report_isolation_archive a WHERE a.batch = v_batch AND a.restored_at IS NULL
             GROUP BY a.tbl, a.col, a.action
             ORDER BY CASE a.action WHEN 's' THEN 0 WHEN 'c' THEN 1 WHEN 'n' THEN 2 WHEN 'd' THEN 2 WHEN 'w' THEN 3 ELSE 4 END, a.tbl, a.col
        LOOP
            IF to_regclass(r.tbl) IS NULL THEN
                RAISE EXCEPTION 'personal reports revert: refused, nothing changed - table % is gone', r.tbl USING ERRCODE = '55000';
            END IF;
            IF r.action = 't' THEN
                SELECT string_agg(format('%1$I = x.%1$I', at.attname), ', ' ORDER BY at.attnum) INTO v_cols
                  FROM pg_attribute at
                 WHERE at.attrelid = r.tbl::regclass AND at.attnum > 0 AND NOT at.attisdropped AND at.attgenerated = '' AND at.attname <> 'id';
                EXECUTE format('UPDATE %s t SET %s
                                  FROM public.research_report_isolation_archive a, jsonb_populate_record(NULL::%s, a.row_data) x
                                 WHERE a.batch = $1 AND a.tbl = $2 AND a.action = ''t'' AND a.restored_at IS NULL AND t.id = x.id',
                               r.tbl, v_cols, r.tbl)
                    USING v_batch, r.tbl;
                GET DIAGNOSTICS v_n = ROW_COUNT; n_t := n_t + v_n;
            ELSIF r.action = 'b' THEN
                UPDATE public.sources s SET notebook = a.row_data ->> 'notebook'
                  FROM public.research_report_isolation_archive a
                 WHERE a.batch = v_batch AND a.action = 'b' AND a.restored_at IS NULL AND (a.row_data ->> 'id') = s.id::text
                   AND s.notebook IS NOT DISTINCT FROM a.row_data ->> 'relabelled_to';
            ELSIF r.action = 'u' THEN
                EXECUTE format('UPDATE %s t SET %I = (a.row_data ->> %L)::timestamptz
                                  FROM public.research_report_isolation_archive a
                                 WHERE a.batch = $1 AND a.tbl = $2 AND a.col = $3 AND a.action = ''u'' AND a.restored_at IS NULL
                                   AND t.id::text = a.row_data ->> ''id''
                                   AND t.%I = (a.row_data ->> ''bumped_to'')::timestamptz',
                               r.tbl, r.col, r.col, r.col)
                    USING v_batch, r.tbl, r.col;
            ELSIF r.action IN ('s', 'c', 'w') THEN
                SELECT string_agg(quote_ident(at.attname), ', ' ORDER BY at.attnum) INTO v_cols
                  FROM pg_attribute at
                 WHERE at.attrelid = r.tbl::regclass AND at.attnum > 0 AND NOT at.attisdropped AND at.attgenerated = '';
                EXECUTE format('INSERT INTO %s (%s) OVERRIDING SYSTEM VALUE
                                SELECT %s FROM public.research_report_isolation_archive a, jsonb_populate_record(NULL::%s, a.row_data) x
                                 WHERE a.batch = $1 AND a.tbl = $2 AND a.col = $3 AND a.action = $4 AND a.restored_at IS NULL
                                ON CONFLICT DO NOTHING',
                               r.tbl, v_cols, regexp_replace(v_cols, '([^, ]+)', 'x.\1', 'g'), r.tbl)
                    USING v_batch, r.tbl, r.col, r.action;
                GET DIAGNOSTICS v_n = ROW_COUNT;
                IF r.action = 's' THEN
                    SELECT count(*) INTO v_arch FROM public.research_report_isolation_archive a
                     WHERE a.batch = v_batch AND a.tbl = r.tbl AND a.col = r.col AND a.action = 's' AND a.restored_at IS NULL;
                    IF v_n <> v_arch THEN
                        RAISE EXCEPTION 'personal reports revert: refused, nothing changed - % of % moved report(s) could not be put back into %', v_arch - v_n, v_arch, r.tbl USING ERRCODE = '55000';
                    END IF;
                    n_s := n_s + v_n;
                ELSE
                    n_dep := n_dep + v_n;
                END IF;
            ELSE
                SELECT string_agg(format('t.%1$I = x.%1$I', at.attname), ' AND ') INTO v_pk
                  FROM pg_index i JOIN pg_attribute at ON at.attrelid = i.indrelid AND at.attnum = ANY(i.indkey)
                 WHERE i.indrelid = r.tbl::regclass AND i.indisprimary;
                IF v_pk IS NULL THEN
                    RAISE EXCEPTION 'personal reports revert: refused, nothing changed - % has no primary key to re-point %', r.tbl, r.col USING ERRCODE = '55000';
                END IF;
                EXECUTE format('UPDATE %s t SET %I = a.source_id
                                  FROM public.research_report_isolation_archive a, jsonb_populate_record(NULL::%s, a.row_data) x
                                 WHERE a.batch = $1 AND a.tbl = $2 AND a.col = $3 AND a.action = $4 AND a.restored_at IS NULL AND %s
                                   AND t.%I IS DISTINCT FROM a.source_id
                                   AND (t.%I IS NULL OR %L = ''d'')',
                               r.tbl, r.col, r.tbl, v_pk, r.col, r.col, r.action)
                    USING v_batch, r.tbl, r.col, r.action;
                GET DIAGNOSTICS v_n = ROW_COUNT; n_dep := n_dep + v_n;
            END IF;
        END LOOP;

        -- ── the claims half (570's archive): the claims, their edges, the shared claims' images, the jobs, the pages, the lines
        SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum), string_agg('x.' || quote_ident(attname), ', ' ORDER BY attnum) INTO v_cols, v_scol
          FROM pg_attribute WHERE attrelid = 'public.claims'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '';
        EXECUTE format('INSERT INTO public.claims (%s) SELECT %s FROM public.private_report_claims_archive a, jsonb_populate_record(NULL::public.claims, a.row_data) x
                         WHERE a.batch = $1 AND a.action IN (''k'', ''x'') AND a.restored_at IS NULL', v_cols, v_scol)
            USING v_batch;
        GET DIAGNOSTICS v_n = ROW_COUNT; n_k := n_k + v_n;
        EXECUTE format('UPDATE public.claims c SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::public.claims, a.row_data) x)
                          FROM public.private_report_claims_archive a
                         WHERE a.batch = $1 AND a.action = ''m'' AND a.restored_at IS NULL AND c.id::text = a.ref', v_cols, v_scol)
            USING v_batch;
        GET DIAGNOSTICS v_n = ROW_COUNT; n_m := n_m + v_n;
        SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum), string_agg('x.' || quote_ident(attname), ', ' ORDER BY attnum) INTO v_cols, v_scol
          FROM pg_attribute WHERE attrelid = 'public.claim_sources'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '';
        EXECUTE format('INSERT INTO public.claim_sources (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM public.private_report_claims_archive a, jsonb_populate_record(NULL::public.claim_sources, a.row_data) x
                         WHERE a.batch = $1 AND a.action = ''e'' AND a.restored_at IS NULL', v_cols, v_scol)
            USING v_batch;
        GET DIAGNOSTICS v_n = ROW_COUNT; n_e := n_e + v_n;
        IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.research_jobs'::regclass AND attname = 'metrics' AND NOT attisdropped) THEN
            UPDATE public.research_jobs j SET result = a.row_data -> 'result', metrics = a.row_data -> 'metrics'
              FROM public.private_report_claims_archive a
             WHERE a.batch = v_batch AND a.action = 'j' AND a.restored_at IS NULL AND j.id::text = a.ref;
        ELSE
            UPDATE public.research_jobs j SET result = a.row_data -> 'result'
              FROM public.private_report_claims_archive a
             WHERE a.batch = v_batch AND a.action = 'j' AND a.restored_at IS NULL AND j.id::text = a.ref;
        END IF;
        GET DIAGNOSTICS v_n = ROW_COUNT; n_j := n_j + v_n;
        SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum), string_agg('x.' || quote_ident(attname), ', ' ORDER BY attnum) INTO v_cols, v_scol
          FROM pg_attribute WHERE attrelid = 'public.wiki_pages'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '';
        EXECUTE format('INSERT INTO public.wiki_pages (%s) SELECT %s FROM public.private_report_claims_archive a, jsonb_populate_record(NULL::public.wiki_pages, a.row_data) x
                         WHERE a.batch = $1 AND a.action = ''w'' AND a.restored_at IS NULL
                           AND NOT EXISTS (SELECT 1 FROM public.wiki_pages w WHERE w.slug = a.ref)', v_cols, v_scol)
            USING v_batch;
        GET DIAGNOSTICS v_n = ROW_COUNT; n_w := n_w + v_n;
        IF to_regclass('public.source_corroborations') IS NOT NULL THEN
            UPDATE public.source_corroborations sc SET claim_text = a.row_data ->> 'claim_text'
              FROM public.private_report_claims_archive a
             WHERE a.batch = v_batch AND a.action = 'c' AND a.restored_at IS NULL AND sc.id::text = a.ref;
            GET DIAGNOSTICS v_n = ROW_COUNT; n_c := n_c + v_n;
        END IF;
        DELETE FROM public.inlet_private_claim_sources WHERE batch = v_batch;
        DELETE FROM public.inlet_private_claims WHERE inlet_batch = v_batch;
        -- the private copies of what came back, and their links (written explicitly: with triggers off the foreign
        -- key's ON DELETE CASCADE does not fire)
        IF v_ids IS NOT NULL THEN
            DELETE FROM public.research_private_report_claims pc USING public.research_private_reports p
             WHERE pc.report_id = p.id AND p.migrated_source_id = ANY(v_ids);
            DELETE FROM public.research_private_reports p WHERE p.migrated_source_id = ANY(v_ids);
            GET DIAGNOSTICS v_n = ROW_COUNT; n_copy := n_copy + v_n;
        END IF;
        PERFORM set_config('session_replication_role', 'origin', true);

        -- every foreign key on every table this batch wrote must hold (triggers were off while writing)
        FOR f IN
            SELECT DISTINCT con.conrelid::regclass::text AS tbl, con.confrelid::regclass::text AS parent,
                   (SELECT string_agg(format('p.%I = t.%I', pa.attname, ca.attname), ' AND ')
                      FROM unnest(con.conkey, con.confkey) k(c, p)
                      JOIN pg_attribute ca ON ca.attrelid = con.conrelid AND ca.attnum = k.c
                      JOIN pg_attribute pa ON pa.attrelid = con.confrelid AND pa.attnum = k.p) AS on_clause,
                   (SELECT string_agg(format('t.%I IS NOT NULL', ca.attname), ' AND ')
                      FROM unnest(con.conkey) k(c) JOIN pg_attribute ca ON ca.attrelid = con.conrelid AND ca.attnum = k.c) AS not_null
              FROM pg_constraint con
             WHERE con.contype = 'f'
               AND con.conrelid IN (SELECT DISTINCT a.tbl::regclass FROM public.research_report_isolation_archive a WHERE a.batch = v_batch
                                    UNION SELECT DISTINCT a.tbl::regclass FROM public.private_report_claims_archive a WHERE a.batch = v_batch)
        LOOP
            EXECUTE format('SELECT count(*) FROM %s t WHERE %s AND NOT EXISTS (SELECT 1 FROM %s p WHERE %s)',
                           f.tbl, f.not_null, f.parent, f.on_clause) INTO v_n;
            IF v_n > 0 THEN
                RAISE EXCEPTION 'personal reports revert: refused, nothing changed - % row(s) of % name a % row that no longer exists', v_n, f.tbl, f.parent USING ERRCODE = '55000';
            END IF;
        END LOOP;

        UPDATE public.research_report_isolation_archive SET restored_at = now() WHERE batch = v_batch AND restored_at IS NULL;
        UPDATE public.private_report_claims_archive SET restored_at = now() WHERE batch = v_batch AND restored_at IS NULL;
        UPDATE public.personal_reports_batches SET restored_at = now() WHERE batch = v_batch;
    END LOOP;

    -- a personal report filed private after this slot (not a moved copy): kept, counted (nobody reads it once the rule is back)
    SELECT count(*) INTO n_kept FROM public.research_private_reports p
      JOIN public.research_jobs j ON j.id = p.job_id JOIN public.research_jobs rt ON rt.id = coalesce(j.root_job_id, j.id)
     WHERE p.idea_id IS NULL AND p.migrated_source_id IS NULL AND rt.request_kind = 'personal';

    -- the rule as the database held it before this slot
    SELECT s.def, s.comment INTO v_def, v_cmt FROM public.personal_reports_saved s WHERE s.fn = 'public.research_job_report_owner(uuid)';
    IF v_def IS NOT NULL THEN
        EXECUTE v_def;
        EXECUTE format('COMMENT ON FUNCTION public.research_job_report_owner(UUID) IS %L', v_cmt);
        DELETE FROM public.personal_reports_saved WHERE fn = 'public.research_job_report_owner(uuid)';
    END IF;

    IF n_b = 0 AND v_def IS NULL THEN
        RAISE NOTICE 'personal reports revert: nothing to restore';
    ELSE
        RAISE NOTICE 'personal reports revert: % batch(es) restored: % report(s) back in sources (% dependent row(s)), % thread(s), % private copy(ies) removed',
            n_b, n_s, n_dep, n_t, n_copy;
        RAISE NOTICE 'personal reports revert: % claim(s) restored (% edge(s), % shared claim image(s)), % job result(s), % claim page(s), % corroboration line(s); the rule %',
            n_k, n_e, n_m, n_j, n_w, n_c, CASE WHEN v_def IS NULL THEN 'was already back' ELSE 'is back' END;
        RAISE NOTICE 'personal reports revert: % personal report(s) filed private after the slot kept private (nobody reads them)', n_kept;
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;

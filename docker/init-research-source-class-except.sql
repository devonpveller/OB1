-- ============================================================
-- rw-source-class-except (slot 760): two false positives of slot 750's community classifier go.
--   * weforum.org matched the "forum" host rule. A new registry entry of kind 'credible' (order 0, read before every
--     community entry) names credible hosts that override the community heuristics; a host it matches is NOT community.
--     It starts with weforum.org (and two more credible hosts whose names carry "forum"). Adding a host = one more pattern.
--   * the /u/ and /c/ path rule (forum-paths, host "." = any site) matched nist.gov/c/x. That rule moves to a new entry
--     (community-user-paths) that applies only on known community hosts (Reddit and the Lemmy family). /forum/, /t/<n> and
--     /@user/<n> stay on any host, as before.
-- source_class_of and source_class_def_ok are replaced (a 'credible' entry returns NULL; the definition check accepts the kind);
-- the TS twin is integrations/research-service/source-class.ts, both held to fixtures/source-class-cases.json.
--
-- Applies AFTER slot 750 (fresh volume: runs after 750; live: psql -f AFTER 750, a fresh backup first). One transaction; safe to
-- re-run (rows by ON CONFLICT, the saved copies are kept from the first run).
-- It re-classifies every source ONCE (the three registry statement triggers are switched off inside the transaction and one
-- source_classes_reclassify() runs), then asserts drift 0. That call takes slot 750's EXCLUSIVE lock on `sources` and re-scores the
-- claims of every source whose class changed (one hop, see slot 750): run it off-hours or with the research, curator and workbench
-- writers STOPPED, exactly as for a registry edit (README "Editing the registry"). The EXCLUSIVE lock on `sources` is held for the whole
-- reclassify: about a minute at live size (63 s measured by the tester, 1,916 sources), EVEN ON A RE-RUN THAT CHANGES NOTHING. The re-score
-- itself is small (only the sources that change class: the weforum.org ones and any other-site /c/ or /u/ URL), the scan is not.
-- RE-RUN ORDER: slot 750 (init-research-sources.sql) now carries the same credible branch in source_class_of and source_class_def_ok, so
-- a re-run of 750 no longer drops the exceptions. Re-run THIS slot after any re-run of 750 anyway (it is idempotent; it also heals an OLDER
-- 750 file that lacks the branch), and run the check file: its rule classifier_has_no_credible_branch fails loudly when the branch is missing.
-- check: psql -X -A -t -q -f check-research-source-class-except.sql (read-only).
-- revert: revert-research-source-class-except.sql (puts the saved functions and the forum-paths row back, removes the two new
-- rows, re-classifies once). Revert THIS slot before revert-research-sources.sql.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
    IF to_regprocedure('public.source_class_of(text,text)') IS NULL OR to_regprocedure('public.source_classes_reclassify()') IS NULL THEN
        RAISE EXCEPTION 'init-research-source-class-except: slot 750 (init-research-sources.sql) is not applied here';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.research_source_class_except_saved (
    fn       TEXT PRIMARY KEY,
    def      TEXT NOT NULL,
    saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON public.research_source_class_except_saved FROM PUBLIC;
INSERT INTO public.research_source_class_except_saved (fn, def)
SELECT f, pg_get_functiondef(to_regprocedure(f))
  FROM unnest(ARRAY['public.source_class_def_ok(jsonb)', 'public.source_class_of(text,text)']) f
 WHERE to_regprocedure(f) IS NOT NULL
ON CONFLICT (fn) DO NOTHING;
-- the forum-paths definition as slot 750 left it (a 'row:' entry), so the revert can restore it
INSERT INTO public.research_source_class_except_saved (fn, def)
SELECT 'row:forum-paths', definition::text
  FROM public.contract_registry_entries WHERE registry = 'source_classes' AND key = 'forum-paths'
ON CONFLICT (fn) DO NOTHING;

-- the three registry statement triggers re-classify every source per statement; this slot edits three rows, so they are off
-- (inside this transaction only: ALTER TABLE is transactional) and ONE reclassify runs below
ALTER TABLE public.contract_registry_entries DISABLE TRIGGER trg_source_classes_changed_ins;
ALTER TABLE public.contract_registry_entries DISABLE TRIGGER trg_source_classes_changed_upd;
ALTER TABLE public.contract_registry_entries DISABLE TRIGGER trg_source_classes_changed_del;

-- A source_classes definition (slot 750's, plus the kind 'credible': an exception entry)
CREATE OR REPLACE FUNCTION public.source_class_def_ok(p_def JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE p TEXT;
BEGIN
    IF jsonb_typeof(p_def) <> 'object' OR jsonb_typeof(p_def -> 'kind') <> 'string'
       OR (p_def ->> 'kind') NOT IN ('qa', 'forum', 'social', 'code_discussion', 'self_published', 'credible')
       OR jsonb_typeof(p_def -> 'order') <> 'number' OR (p_def ->> 'order') !~ '^[0-9]{1,6}$'
       OR jsonb_typeof(p_def -> 'host_patterns') <> 'array' OR jsonb_array_length(p_def -> 'host_patterns') = 0
       OR (p_def ? 'path_patterns' AND jsonb_typeof(p_def -> 'path_patterns') <> 'array')
       OR (p_def ? 'key_host' AND (jsonb_typeof(p_def -> 'key_host') <> 'string' OR (p_def ->> 'key_host') !~ '^[a-z0-9.-]+$'))
       OR (p_def ? 'key_segments' AND (jsonb_typeof(p_def -> 'key_segments') <> 'number' OR (p_def ->> 'key_segments') !~ '^[0-3]$')) THEN
        RETURN FALSE;
    END IF;
    FOR p IN SELECT jsonb_array_elements_text(p_def -> 'host_patterns')
             UNION ALL SELECT jsonb_array_elements_text(COALESCE(p_def -> 'path_patterns', '[]'::jsonb)) LOOP
        PERFORM '' ~* p;    -- an invalid pattern raises: the write is refused
    END LOOP;
    RETURN TRUE;
END;
$$;

-- source_class_of: slot 750's, plus: an entry of kind 'credible' that matches ends the search with NULL (not community)
CREATE OR REPLACE FUNCTION public.source_class_of(p_url TEXT, p_domain TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE
AS $$
DECLARE u TEXT := public.source_url_unwrap(p_url); h TEXT; path TEXT; e RECORD; segs TEXT[]; n INT; k TEXT;
BEGIN
    h := public.source_ascii_lower(substring(u from '^[A-Za-z][A-Za-z0-9+.-]*://([^/?#]+)'));
    IF h IS NULL THEN h := public.source_ascii_lower(NULLIF(btrim(COALESCE(p_domain, '')), '')); END IF;
    IF h IS NULL THEN RETURN NULL; END IF;
    h := regexp_replace(regexp_replace(regexp_replace(h, '^.*@', ''), ':[0-9]+$', ''), '\.$', '');
    h := regexp_replace(h, '^www\.', '');
    path := COALESCE(substring(u from '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]+(/[^?#]*)'), '/');
    FOR e IN SELECT key, definition d FROM public.contract_registry_entries
              WHERE registry = 'source_classes' AND retired_at IS NULL
              ORDER BY (definition ->> 'order')::int, key LOOP
        CONTINUE WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(e.d -> 'host_patterns') p WHERE h ~* p);
        CONTINUE WHEN e.d ? 'path_patterns'
                  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(e.d -> 'path_patterns') p WHERE path ~* p);
        IF e.d ->> 'kind' = 'credible' THEN RETURN NULL; END IF;
        n := COALESCE((e.d ->> 'key_segments')::int, 0);
        segs := ARRAY(SELECT public.source_ascii_lower(s) FROM unnest(string_to_array(btrim(path, '/'), '/')) WITH ORDINALITY t(s, o)
                       WHERE s <> '' ORDER BY o LIMIT n);
        k := COALESCE(e.d ->> 'key_host', h) || CASE WHEN array_length(segs, 1) > 0 THEN '/' || array_to_string(segs, '/') ELSE '' END;
        RETURN jsonb_build_object('kind', e.d ->> 'kind', 'entry', e.key, 'key', k);
    END LOOP;
    RETURN NULL;
END;
$$;

-- the credible exceptions (order 0: before every community entry). Add a host = add a pattern (owner-only, like every source_classes row).
INSERT INTO public.contract_registry_entries (registry, key, label, definition) VALUES
    ('source_classes', 'credible-exceptions', 'credible hosts that override the community heuristics', '{"order":0,"kind":"credible","host_patterns":["(^|\\.)weforum\\.org$","(^|\\.)oecd-forum\\.org$","(^|\\.)forumforthefuture\\.org$"]}'),
    ('source_classes', 'community-user-paths', 'user and community pages (/u/, /c/) on known community hosts only', '{"order":210,"kind":"forum","host_patterns":["(^|\\.)reddit\\.com$","^lemmy\\.","^(lemm\\.ee|sh\\.itjust\\.works|programming\\.dev|beehaw\\.org|sopuli\\.xyz|slrpnk\\.net|lemmygrad\\.ml|hexbear\\.net|reddthat\\.com|aussie\\.zone|piefed\\.social)$","^feddit\\.[a-z]+$"],"path_patterns":["^/(u|c)/[^/]+/?$"]}')
ON CONFLICT (registry, key) DO NOTHING;

-- forum-paths no longer takes /u/ and /c/ (they moved to community-user-paths, which names the hosts)
UPDATE public.contract_registry_entries SET definition = definition || '{"path_patterns":["^/(forum|forums|community|communities)(/|$)","^/t/[^/]+/[0-9]+","^/@[a-z0-9_.]+/[0-9]+"]}'::jsonb WHERE registry = 'source_classes' AND key = 'forum-paths';

-- ONE reclassify, then the triggers back on, then drift must be 0 and the exceptions must hold
SELECT public.source_classes_reclassify();
ALTER TABLE public.contract_registry_entries ENABLE TRIGGER trg_source_classes_changed_ins;
ALTER TABLE public.contract_registry_entries ENABLE TRIGGER trg_source_classes_changed_upd;
ALTER TABLE public.contract_registry_entries ENABLE TRIGGER trg_source_classes_changed_del;
DO $$
DECLARE d BIGINT := public.source_community_drift();
BEGIN
    IF public.source_class_of('https://www.weforum.org/agenda/x', NULL) IS NOT NULL THEN
        RAISE EXCEPTION 'init-research-source-class-except: weforum.org is still classed community - the slot is rolled back';
    END IF;
    IF d <> 0 THEN
        RAISE EXCEPTION 'init-research-source-class-except: % source(s) carry a stored class that differs from source_class_of - the slot is rolled back', d;
    END IF;
END $$;

COMMIT;

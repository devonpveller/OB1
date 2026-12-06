-- ============================================================
-- A file's own score and the decision record (research-workbench-redesign rw-import-file-score). Slot 799, after rwr-import-batch-api's
-- 794 (import_batches, import_batch_items, library_private_items).
--
-- What this file adds, and only this:
--   credibility_terms.file_score        the content-only score model for a FILE a person adds (weights, band edges, per-type factor, the
--                                       uplift a SUPPORTED uploader reason gives) with its term_version. Registry data like every D15 table.
--   credibility_terms.file_score_floor  the floor a file must reach to be seen by Everyone. The research service never uses a floor lower
--                                       than the strictest link admission floor, whatever this row says (the operator: at least as strict).
--   import_batch_items                  the decision record, per item, read only by the item's owner: decision, reason_code, score, floor,
--                                       model version, factors (allow-listed text), screened_at, the uploader's own reason (the argument),
--                                       how often it was re-judged, and the promotion marker (promoted_at).
--   library_private_items               norm_hash (the text with case, spacing and punctuation removed, hashed) and the promotion marker
--                                       (promoted_source_id, promoted_at) for an item a re-judgement moved to the shared library.
--   text_norm_hash(text)                the norm hash as a function (so a held source's text is hashed the same way).
--   library_text_matches_other_owner()  SECURITY DEFINER: does ANOTHER person's private Library item or held source carry this exact text
--                                       (content hash or norm hash)? Returns ONE boolean. Never an owner, an id or a text. EXECUTE for
--                                       ob_workbench only (no PUBLIC). What a caller can learn from it: only whether some text equal to
--                                       the one it already holds exists in another owner's private or held rows; nothing about whose.
-- No new table. The registry rows are changed only by the registry's owner (the existing D15 guards); this file is run as that owner.
--
--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-file-score.sql
-- Refused (nothing changed) unless slot 794 and the D15 registries are applied. Idempotent. One transaction, lock_timeout 10s.
-- Live: a fresh DB backup, psql -f BEFORE the new workbench image and the new research service image, then check-file-score.sql.
-- Revert: revert-file-score.sql (the previous images first); it DISCARDS the decision records and the promotion markers.
-- ============================================================
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
    IF to_regclass('public.import_batch_items') IS NULL OR to_regclass('public.library_private_items') IS NULL THEN
        RAISE EXCEPTION 'file score: slot 794 (init-import-batch.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regclass('public.contract_registry_entries') IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.contract_registry_entries WHERE registry = 'credibility_terms' AND key = 'corroboration') THEN
        RAISE EXCEPTION 'file score: the D15 credibility registries (init-research-credibility.sql) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

INSERT INTO public.contract_registry_entries (registry, key, label, definition) VALUES
    ('credibility_terms', 'file_score', 'file score terms',
        '{"term_version":1,"weights":{"readable":0.30,"structure":0.20,"identifiers":0.15,"references":0.20,"type":0.15},"bands":{"readable_min_chars":300,"readable_full_chars":3000,"headings_full":3,"paragraphs_full":8,"identifiers_full":2,"references_full":6},"type_factors":{"pdf":1.0,"web_article":0.7},"reason_uplift":0.30}'),
    ('credibility_terms', 'file_score_floor', 'file score floor',
        '{"term_version":1,"floor":0.60}')
ON CONFLICT (registry, key) DO NOTHING;

-- ── the decision record, on the item (the owner's alone: import_batch_items is ob_workbench only, RLS forced) ──
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS decision        TEXT;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS reason_code     TEXT;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS score_value     DOUBLE PRECISION;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS score_floor     DOUBLE PRECISION;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS score_version   TEXT;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS factors         JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS screened_at     TIMESTAMPTZ;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS uploader_reason TEXT;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS rescored        INT NOT NULL DEFAULT 0;
ALTER TABLE public.import_batch_items ADD COLUMN IF NOT EXISTS promoted_at     TIMESTAMPTZ;
ALTER TABLE public.import_batch_items DROP CONSTRAINT IF EXISTS import_batch_items_decision_check;
ALTER TABLE public.import_batch_items ADD CONSTRAINT import_batch_items_decision_check CHECK (
    (decision IS NULL) = (reason_code IS NULL)
    AND (decision IS NULL OR decision IN ('shared', 'kept_private'))
    AND (reason_code IS NULL OR reason_code IN ('cleared', 'kept_private', 'kept_checks'))
    AND (uploader_reason IS NULL OR char_length(uploader_reason) <= 1000)
    AND rescored BETWEEN 0 AND 3
    AND (promoted_at IS NULL OR decision = 'shared')
    AND (jsonb_typeof(factors) = 'array'));

-- ── the private item's norm hash and promotion marker ──
CREATE OR REPLACE FUNCTION public.text_norm_hash(p_text TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$ SELECT md5(regexp_replace(lower(COALESCE(p_text, '')), '[^[:alnum:]]+', '', 'g')) $$;
ALTER TABLE public.library_private_items ADD COLUMN IF NOT EXISTS norm_hash TEXT;
ALTER TABLE public.library_private_items ADD COLUMN IF NOT EXISTS promoted_source_id UUID;
ALTER TABLE public.library_private_items ADD COLUMN IF NOT EXISTS promoted_at TIMESTAMPTZ;
UPDATE public.library_private_items SET norm_hash = public.text_norm_hash(content) WHERE norm_hash IS NULL;
CREATE INDEX IF NOT EXISTS idx_library_private_items_hashes ON public.library_private_items (content_hash, norm_hash);

-- ── the cross-owner match: one boolean, no owner, no id, no text ──
CREATE OR REPLACE FUNCTION public.library_text_matches_other_owner(p_owner TEXT, p_content_hash TEXT, p_norm_hash TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT EXISTS (SELECT 1 FROM public.library_private_items p
                    WHERE p.owner_sub <> p_owner AND (p.content_hash = p_content_hash OR p.norm_hash = p_norm_hash))
        OR EXISTS (SELECT 1 FROM public.held_sources h JOIN public.ideas i ON i.id = h.refinery_id
                    WHERE i.owner_sub IS DISTINCT FROM p_owner
                      AND (md5(h.content) = p_content_hash OR public.text_norm_hash(h.content) = p_norm_hash))
$$;
REVOKE ALL ON FUNCTION public.library_text_matches_other_owner(TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.text_norm_hash(TEXT) FROM PUBLIC;
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT ro.rolname FROM pg_roles ro WHERE ro.rolname <> 'ob_workbench' AND NOT ro.rolsuper
                AND has_function_privilege(ro.oid, 'public.library_text_matches_other_owner(text,text,text)', 'EXECUTE')
                AND ro.oid <> (SELECT proowner FROM pg_proc WHERE oid = 'public.library_text_matches_other_owner(text,text,text)'::regprocedure) LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.library_text_matches_other_owner(text,text,text) FROM %I', r.rolname);
    END LOOP;
    GRANT EXECUTE ON FUNCTION public.library_text_matches_other_owner(TEXT, TEXT, TEXT) TO ob_workbench;
    GRANT EXECUTE ON FUNCTION public.text_norm_hash(TEXT) TO ob_workbench;
END $$;
COMMENT ON FUNCTION public.library_text_matches_other_owner(TEXT, TEXT, TEXT) IS
  'rw-import-file-score (slot 799): true when another owner''s private Library item or held source carries this text (content hash or norm hash). One boolean. ob_workbench only.';
COMMENT ON COLUMN public.import_batch_items.decision IS
  'rw-import-file-score (slot 799): shared | kept_private; the owner''s alone with the rest of the decision record.';

SET LOCAL client_min_messages = notice;
DO $$ BEGIN RAISE NOTICE 'file score: the registry rows, the decision record, the norm hash and the cross-owner match are in place'; END $$;
COMMIT;

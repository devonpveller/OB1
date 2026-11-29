-- ============================================================
-- Sharing an episode cloud-tags every input it was made from (research-workbench-redesign rwr-episode-cloud-tag; slot 761).
-- Operator decision 2026-11-22, revised ("three privacy stages"): sharing a podcast marks every input it was made from
-- metadata.share = 'cloud', tells the owner so, lists every input not already cloud, and a check proves tagged == listed.
--
-- What this file adds, and only this:
--   podcast_episode_cloud_tags   the RECORD of what a share added: one row per (episode, kind, row). Unshare reads it to take back
--                                exactly the tags THIS share added (the safer of the two behaviours the anchor allows): a tag
--                                that was already 'cloud' before the share has no row here and is never removed.
--   episode_cloud_state(owner, items)        what each input's tag is now: 'cloud' or 'private'; a row that is not the owner's, or
--                                that has no metadata column, is absent (the workbench lists it as unreachable from cloud).
--   episode_cloud_tag(owner, episode, items) tags the listed inputs the owner owns and that are not yet cloud; records each; returns
--                                the ones it tagged (the workbench checks they equal the list it showed). Owner-checked.
--   episode_cloud_untag(owner, episode)      removes this episode's tags: a row's metadata.share goes only if it is still 'cloud'
--                                and no OTHER episode's record also holds it; deletes the episode's records; returns the removed.
-- What can carry the tag: an idea (public.ideas.metadata), a private report (research_private_reports.metadata) and a claim in
-- the owner's private store (inlet_private_claims.metadata). Every other input (the episode, a run, a document, a run's claim, a
-- transcript) has no column and is listed, not tagged: this slot adds no column anywhere else.
--
-- Rights: the three functions are SECURITY DEFINER (they write rows the app role has no direct right to, as the slot 570
-- readers do), execute for ob_workbench (slot 480, the workbench's own login) ONLY - never PUBLIC, never service_role or
-- authenticated, so PostgREST cannot call them. The table has row-level security and no policy and no grant: only these functions
-- (and a superuser) touch it. The owner is always the identity seam's subject the workbench passes; every row match includes it.
-- Deleting an episode cascades its records (the tags stay: nothing recalls a tag once the episode is gone, which is the safe side).
--
-- Additive and idempotent. Fresh volume: slot 761 (after 480, 570, 330). Live: psql -f AFTER those, BEFORE the new workbench
-- image, a fresh DB backup first. The workbench works without it: an absent slot (42883) lists every input as unreachable and tags
-- nothing. Revert: revert-episode-cloud-tag.sql (the tags already written stay; see there).
-- ============================================================
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN
        RAISE EXCEPTION 'episode cloud tag: slot 480 (init-owner-private-view.sql, the ob_workbench role) must be applied first' USING ERRCODE = '55000';
    END IF;
    IF to_regclass('public.podcast_episodes') IS NULL OR to_regclass('public.ideas') IS NULL
       OR to_regclass('public.research_private_reports') IS NULL OR to_regclass('public.inlet_private_claims') IS NULL THEN
        RAISE EXCEPTION 'episode cloud tag: slots 330 (podcasts), 390 (private reports) and 440 (inlet owner store) must be applied first' USING ERRCODE = '55000';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.podcast_episode_cloud_tags (
    episode_id UUID        NOT NULL REFERENCES public.podcast_episodes (id) ON DELETE CASCADE,
    owner_sub  TEXT        NOT NULL,
    kind       TEXT        NOT NULL CHECK (kind IN ('idea', 'report', 'claim')),
    row_id     UUID        NOT NULL,
    added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (episode_id, kind, row_id)
);
CREATE INDEX IF NOT EXISTS podcast_episode_cloud_tags_row_idx ON public.podcast_episode_cloud_tags (kind, row_id);
ALTER TABLE public.podcast_episode_cloud_tags ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r TEXT;
BEGIN
    FOREACH r IN ARRAY ARRAY['service_role', 'authenticated', 'anon', 'ob_workbench', 'ob_app_memory'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON public.podcast_episode_cloud_tags FROM %I', r);
        END IF;
    END LOOP;
END $$;
REVOKE ALL ON public.podcast_episode_cloud_tags FROM PUBLIC;

-- what each input's tag is now. OUT names are item_* so they never shadow a column.
CREATE OR REPLACE FUNCTION public.episode_cloud_state(p_owner TEXT, p_items JSONB)
RETURNS TABLE (item_type TEXT, item_id TEXT, state TEXT)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH w AS (SELECT DISTINCT x ->> 'type' AS t, x ->> 'id' AS i FROM jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x)
    SELECT w.t, w.i, CASE WHEN m.share = 'cloud' THEN 'cloud' ELSE 'private' END
      FROM w
      JOIN LATERAL (
          SELECT s.metadata ->> 'share' AS share FROM public.ideas s
           WHERE w.t = 'idea' AND s.id::text = w.i AND s.owner_sub = p_owner
          UNION ALL
          SELECT s.metadata ->> 'share' FROM public.research_private_reports s
           WHERE w.t = 'report' AND s.id::text = w.i AND s.owner_sub = p_owner
          UNION ALL
          SELECT s.metadata ->> 'share' FROM public.inlet_private_claims s
           WHERE w.t = 'claim' AND s.id::text = w.i AND s.inlet_owner_sub = p_owner
      ) m ON true;
$$;

-- tag the listed inputs the owner owns that are not yet cloud, record each, return what was tagged
CREATE OR REPLACE FUNCTION public.episode_cloud_tag(p_owner TEXT, p_episode UUID, p_items JSONB)
RETURNS TABLE (item_type TEXT, item_id TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    r RECORD;
    n INT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.podcast_episodes e WHERE e.id = p_episode AND e.owner_sub = p_owner AND e.origin = 'render') THEN
        RAISE EXCEPTION 'episode cloud tag: not the owner''s episode' USING ERRCODE = '42501';
    END IF;
    FOR r IN SELECT DISTINCT x ->> 'type' AS t, x ->> 'id' AS i FROM jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) x LOOP
        n := 0;
        IF r.t = 'idea' THEN
            UPDATE public.ideas s SET metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object('share', 'cloud')
             WHERE s.id::text = r.i AND s.owner_sub = p_owner AND s.metadata ->> 'share' IS DISTINCT FROM 'cloud';
            GET DIAGNOSTICS n = ROW_COUNT;
        ELSIF r.t = 'report' THEN
            UPDATE public.research_private_reports s SET metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object('share', 'cloud')
             WHERE s.id::text = r.i AND s.owner_sub = p_owner AND s.metadata ->> 'share' IS DISTINCT FROM 'cloud';
            GET DIAGNOSTICS n = ROW_COUNT;
        ELSIF r.t = 'claim' THEN
            UPDATE public.inlet_private_claims s SET metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object('share', 'cloud')
             WHERE s.id::text = r.i AND s.inlet_owner_sub = p_owner AND s.metadata ->> 'share' IS DISTINCT FROM 'cloud';
            GET DIAGNOSTICS n = ROW_COUNT;
        END IF;
        IF n > 0 THEN
            INSERT INTO public.podcast_episode_cloud_tags (episode_id, owner_sub, kind, row_id) VALUES (p_episode, p_owner, r.t, r.i::uuid)
            ON CONFLICT (episode_id, kind, row_id) DO NOTHING;
            item_type := r.t;
            item_id := r.i;
            RETURN NEXT;
        END IF;
    END LOOP;
END;
$$;

-- take back what THIS episode's share added: only a tag still 'cloud', and only when no other episode's record holds it too
CREATE OR REPLACE FUNCTION public.episode_cloud_untag(p_owner TEXT, p_episode UUID)
RETURNS TABLE (item_type TEXT, item_id TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    r RECORD;
    n INT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.podcast_episodes e WHERE e.id = p_episode AND e.owner_sub = p_owner AND e.origin = 'render') THEN
        RAISE EXCEPTION 'episode cloud tag: not the owner''s episode' USING ERRCODE = '42501';
    END IF;
    FOR r IN SELECT t.kind, t.row_id FROM public.podcast_episode_cloud_tags t WHERE t.episode_id = p_episode AND t.owner_sub = p_owner LOOP
        n := 0;
        IF NOT EXISTS (SELECT 1 FROM public.podcast_episode_cloud_tags o WHERE o.kind = r.kind AND o.row_id = r.row_id AND o.episode_id <> p_episode) THEN
            IF r.kind = 'idea' THEN
                UPDATE public.ideas s SET metadata = s.metadata - 'share' WHERE s.id = r.row_id AND s.owner_sub = p_owner AND s.metadata ->> 'share' = 'cloud';
                GET DIAGNOSTICS n = ROW_COUNT;
            ELSIF r.kind = 'report' THEN
                UPDATE public.research_private_reports s SET metadata = s.metadata - 'share' WHERE s.id = r.row_id AND s.owner_sub = p_owner AND s.metadata ->> 'share' = 'cloud';
                GET DIAGNOSTICS n = ROW_COUNT;
            ELSIF r.kind = 'claim' THEN
                UPDATE public.inlet_private_claims s SET metadata = s.metadata - 'share' WHERE s.id = r.row_id AND s.inlet_owner_sub = p_owner AND s.metadata ->> 'share' = 'cloud';
                GET DIAGNOSTICS n = ROW_COUNT;
            END IF;
        END IF;
        IF n > 0 THEN
            item_type := r.kind;
            item_id := r.row_id::text;
            RETURN NEXT;
        END IF;
    END LOOP;
    DELETE FROM public.podcast_episode_cloud_tags WHERE episode_id = p_episode AND owner_sub = p_owner;
END;
$$;

-- EXECUTE: ob_workbench only. Take back anything the default privileges handed out first.
REVOKE ALL ON FUNCTION public.episode_cloud_state(TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.episode_cloud_tag(TEXT, UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.episode_cloud_untag(TEXT, UUID) FROM PUBLIC;
DO $$
DECLARE f TEXT; r RECORD;
BEGIN
    FOREACH f IN ARRAY ARRAY['public.episode_cloud_state(text,jsonb)', 'public.episode_cloud_tag(text,uuid,jsonb)', 'public.episode_cloud_untag(text,uuid)'] LOOP
        FOR r IN SELECT DISTINCT ro.rolname AS grantee
                   FROM pg_proc p, aclexplode(p.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee
                  WHERE p.oid = f::regprocedure AND NOT ro.rolsuper AND ro.oid <> p.proowner LOOP
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f::regprocedure, r.grantee);
        END LOOP;
    END LOOP;
    GRANT EXECUTE ON FUNCTION public.episode_cloud_state(TEXT, JSONB) TO ob_workbench;
    GRANT EXECUTE ON FUNCTION public.episode_cloud_tag(TEXT, UUID, JSONB) TO ob_workbench;
    GRANT EXECUTE ON FUNCTION public.episode_cloud_untag(TEXT, UUID) TO ob_workbench;
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';

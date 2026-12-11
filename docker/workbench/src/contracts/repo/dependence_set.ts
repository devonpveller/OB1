import type { Db } from "../db.ts";

// rw-cleanup-sources-speed: public.source_dependence() for MANY sources in one statement.
//
// public.source_dependence(id) answers one source per call. The cleanup listing and the derived-unlinked read (derived_unlinked.ts) need it for
// up to 500 sources at once; calling the function once per row ran its full-table branches (a report that cites the source, a source found through
// it) once per row and, in derivedUnlinked, twice more per row (source_blocking_dependence, then the function again), so the time grew with the
// number of sources set aside. DEPENDENCE_OF_SET(ids) returns the same connections for every id of `ids` in one pass, tagged with the source they
// belong to: (source_id, kind, ref, detail).
//
// It is the body of source_dependence() as init-references.sql defines it (the last definition), kept to the letter for every branch that is an
// index lookup by the source id (the claim, chunk, session, entity, citing-page, document-link, reference and trail branches run once per id of
// the list, through the same indexes), and re-shaped for the two branches that have no index and scanned every source per call:
//   report_citation  one scan of the research syntheses, each one's source_ids array expanded and joined to the ids
//   found_via_lead   one scan of the sources, joined on metadata ->> 'found_via'
// The contract test (cleanup_sources_speed_integration_test.ts, case K) compares this to the function row for row on every set-aside source, so a
// kind the function gains or changes cannot drift from it unseen. If the function changes, change this with it.
// `ids` is a SQL expression of type uuid[] (a bound parameter or a subquery); it is used twice.
export const DEPENDENCE_OF_SET = (ids: string) => `
    SELECT u.id AS source_id, d.kind, d.ref, d.detail
      FROM unnest(${ids}) AS u(id)
     CROSS JOIN LATERAL (
        SELECT 'claim_edge'::text AS kind, cs.id::text AS ref,
               jsonb_build_object('claim_id', cs.claim_id, 'edge_type', cs.edge_type, 'claim_text', left(c.text, 200)) AS detail
          FROM public.claim_sources cs JOIN public.claims c ON c.id = cs.claim_id
         WHERE cs.source_id = u.id
        UNION ALL
        SELECT 'chunk', sc.idx::text, jsonb_build_object('idx', sc.idx)
          FROM public.source_chunks sc WHERE sc.source_id = u.id
        UNION ALL
        SELECT 'citing_page', wp.slug, jsonb_build_object('slug', wp.slug, 'page_class', wp.page_class,
                   'pending_compile', EXISTS (SELECT 1 FROM public.page_compile_marks m
                                              WHERE m.page_ref = wp.slug AND m.source_id = u.id
                                                AND m.marked_at >= wp.updated_at))
          FROM public.wiki_pages wp
         WHERE wp.links @> to_jsonb('content/source/' || u.id::text)
           AND wp.slug <> 'content/source/' || u.id::text
           AND NOT EXISTS (SELECT 1 FROM public.page_compile_marks m
                            WHERE m.page_ref = wp.slug AND m.source_id = u.id
                              AND m.marked_at >= wp.updated_at)
        UNION ALL
        SELECT 'entity_grounding', se.entity_id::text, jsonb_build_object('entity_id', se.entity_id, 'mention_role', se.mention_role)
          FROM public.source_entities se WHERE se.source_id = u.id
        UNION ALL
        SELECT 'report_session', ss.session_id::text, jsonb_build_object('session_id', ss.session_id)
          FROM public.session_sources ss WHERE ss.source_id = u.id
        UNION ALL
        SELECT 'document_link', dl.path, jsonb_build_object('path', dl.path, 'title', dl.title)
          FROM public.user_document_listings dl
         WHERE dl.outbound_links @> jsonb_build_array(jsonb_build_object('id', u.id::text))
        UNION ALL
        SELECT 'reference_record', h.holder_kind || ':' || h.holder_ref || '#' || r.id::text,
               jsonb_build_object('holder_kind', h.holder_kind, 'holder_ref', h.holder_ref,
                                  'reference_id', r.id, 'origin', h.origin, 'pinned_revision', r.pinned_revision)
          FROM public.reference_records r
          JOIN public.reference_holders h ON h.reference_id = r.id
          JOIN public.contract_registry_entries k
            ON k.registry = 'reference_holder_kinds' AND k.key = h.holder_kind
          LEFT JOIN public.reference_holder_state st
            ON st.holder_kind = h.holder_kind AND st.holder_ref = h.holder_ref
         WHERE r.source_id = u.id
           AND COALESCE((k.definition ->> 'dependence')::boolean, false)
           AND st.removed_at IS NULL
        UNION ALL
        SELECT 'trail_event', te.id::text, jsonb_build_object('kind', te.kind, 'at', te.created_at)
          FROM public.source_trail_events te WHERE te.source_id = u.id
     ) d
    UNION ALL
    SELECT u.id, 'report_citation', syn.id::text, jsonb_build_object('synthesis_id', syn.id, 'title', syn.title)
      FROM public.sources syn
     CROSS JOIN LATERAL (
        SELECT DISTINCT x.t AS sid
          FROM jsonb_array_elements_text(CASE WHEN syn.metadata ? 'source_ids' AND jsonb_typeof(syn.metadata -> 'source_ids') = 'array'
                                              THEN syn.metadata -> 'source_ids' ELSE '[]'::jsonb END) AS x(t)) cited
      JOIN unnest(${ids}) AS u(id) ON u.id::text = cited.sid
     WHERE syn.content_type = 'research_synthesis'
    UNION ALL
    SELECT u.id, 'found_via_lead', s.id::text, jsonb_build_object('source_id', s.id, 'title', s.title)
      FROM public.sources s
      JOIN unnest(${ids}) AS u(id) ON s.metadata ->> 'found_via' = u.id::text`;

// JIT: both statements that read it (the cleanup listing, the derived-unlinked read) carry the hidden-run sets and the foreign-work tests as nested
// subplans, which the planner prices above the JIT threshold (jit_above_cost 100000) although they run for a few milliseconds per row; PostgreSQL then
// compiles 500+ functions with LLVM before the first row - 0.5 to 0.7 s of CPU PER STATEMENT on an idle host, and several times that under load.
// noJit() runs them with jit off for their own transaction (set_config(.., true) is transaction-local; a nested tx joins the open one, so the setting
// lasts to the end of the caller's transaction). A planner setting only: the answer is the same, and no database setting changes.
export async function noJit<T>(db: Db, fn: (d: Db) => Promise<T>): Promise<T> {
  return await db.tx(async (t) => {
    await t.query(`SELECT set_config('jit', 'off', true)`);
    return await fn(t);
  });
}


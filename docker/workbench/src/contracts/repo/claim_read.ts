// rw-claim-read: ONE claim by its id (contract/claims/{id}) - its fields as the claims list gives them, each source's own words,
// the claims it rests on or that contradict it, and its thread's topic page.
//
// Who may see what is the claims list's rule, reused and not restated: the claim itself is read by knowledge.claims() (the list's
// own statement and masking, narrowed to one id), and a related claim passes the same two predicates that statement applies to a
// claim (claimVisibleTo, CLAIM_OF_HIDDEN_SYNTHESIS). A source edge exists only to a row of public.sources, which holds shared
// sources only: a private (inlet) source and a waiting (held) one are in other stores and are in no list or total here.
// A claim that is private to the caller and no longer in public.claims is read through the owner-only function behind
// contract/private/claims/{id}, and through nothing else.
//
// The number of statements does not depend on how many sources or related claims a claim has. Nothing here calls a model or writes.
import type { Db } from "../db.ts";
import { quoteFor, type Quote, type ReaderChunk } from "../logic/source_reader.ts";
import { CLAIM_OF_HIDDEN_SYNTHESIS, isHiddenLifecycle } from "../logic/hidden.ts";
import { claims } from "./knowledge.ts";
import { claimNotPrivate, claimVisibleTo } from "./private_claims.ts";
import * as pv from "./private.ts";

export const CLAIM_SOURCES_MAX = 50;
export const CLAIM_RELATED_MAX = 50;

interface Related { id: string; relation: string | null; text: string; status: string | null }

export interface ClaimReadOpts {
  /** the D2 subject (routes/claim_owner.ts), or null: nobody's private claim */
  owner: string | null;
  /** logic/hidden.ts seesHiddenSources */
  seeHidden: boolean;
}

/** null = this caller has no claim with this id (missing, private to someone else, or of a hidden report: one answer) */
export async function claimRead(db: Db, id: string, o: ClaimReadOpts) {
  const listed = await claims(db, {
    id, thread_id: null, source_id: null, synthesis_id: null, status: null, q: null, limit: 1, evidenceOnly: false, filter: null,
    owner: o.owner, seeHidden: o.seeHidden,
  });
  const claim = listed.claims[0];
  if (!claim) return o.owner ? await privateClaim(db, id, o.owner) : null;

  const meta = (await db.query<{ private: boolean; page: string | null; title: string | null }>(
    `SELECT NOT (${claimNotPrivate("c")}) AS private, w.slug AS page, w.title
       FROM public.claims c
       LEFT JOIN public.threads t ON t.id = c.thread_id
       LEFT JOIN public.wiki_pages w ON w.slug = 'content/notebooks/' || t.slug || '/' || t.slug
      WHERE c.id = $1::uuid`,
    [id],
  ))[0];

  const related = await db.query<Related & { total: number | bigint }>(
    `/*limit:scan*/ SELECT n.id::text AS id, cs.edge_type AS relation, n.text, n.status, count(*) OVER () AS total
       FROM public.claim_sources cs JOIN public.claims n ON n.id = cs.parent_claim_id
      WHERE cs.claim_id = $1::uuid
        AND ${claimVisibleTo("n", "$2")}
        AND ($3::boolean OR NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("n")})
      ORDER BY (cs.edge_type = 'contradicts') DESC, cs.id
      LIMIT $4`,
    [id, o.owner, o.seeHidden, CLAIM_RELATED_MAX],
  );

  const edges = claim.sources.slice(0, CLAIM_SOURCES_MAX);
  // the sources whose own words and kind this caller may read; a hidden one is an administrator's
  const open = [...new Set(edges.filter((e) => o.seeHidden || !isHiddenLifecycle(e.lifecycle)).map((e) => e.source_id))];
  const kinds = new Map(
    (await db.query<{ id: string; content_type: string | null }>(
      `SELECT s.id::text AS id, s.content_type FROM public.sources s WHERE s.id = ANY($1::uuid[])`,
      [open],
    )).map((r) => [r.id, r.content_type]),
  );
  const chunks = new Map<string, ReaderChunk[]>();
  for (
    const r of await db.query<{ source_id: string; idx: number; content: string }>(
      `/*limit:scan*/ SELECT k.source_id::text AS source_id, k.idx, k.content FROM public.source_chunks k
        WHERE k.source_id = ANY($1::uuid[]) ORDER BY k.source_id, k.idx`,
      [open],
    )
  ) {
    const of = chunks.get(r.source_id);
    if (of) of.push(r);
    else chunks.set(r.source_id, [r]);
  }
  const quotes = new Map<string, Quote | null>(open.map((s) => [s, quoteFor(claim.text, chunks.get(s) ?? [])]));

  return {
    ...claim,
    private: !!meta?.private,
    sources: edges.map((e) => ({ ...e, content_type: kinds.get(e.source_id) ?? null, quote: quotes.get(e.source_id) ?? null })),
    sources_total: claim.sources.length,
    related: related.map(({ total: _total, ...r }) => r),
    related_total: related.length ? Number(related[0].total) : 0,
    topics: meta?.page ? [{ id: meta.page, title: meta.title || meta.page.split("/").pop()! }] : [],
  };
}

// The owner's private claim (moved out of public.claims by slot 440, or filed there from a private report by slot 570), exactly
// what the owner-only function gives. It returns no edges (so no relation or lifecycle), no thread and no counts, only the PRIVATE
// sources and parents, and nothing that says which of the two kinds a claim is. So whatever it cannot supply is null ("not known"),
// never 0, empty or false: a report claim's edges to shared sources are not in it, and its stored confidence 0 and contradicted
// false were never computed. No quote: quotes are of shared sources.
async function privateClaim(db: Db, id: string, owner: string) {
  const r = (await pv.claims(db, owner, { id, kind: "private", limit: 1 }))[0];
  if (!r) return null;
  const sources = r.private_sources.slice(0, CLAIM_SOURCES_MAX).map((s) => ({
    edge_id: null, source_id: s.id, edge_type: null, lifecycle: null, title: s.title, url: null, content_type: s.kind, quote: null,
  }));
  return {
    id: r.id, text: r.text, epistemic_tag: r.epistemic_tag, status: r.status,
    confidence: r.confidence > 0 ? r.confidence : null, contradicted: r.contradicted ? true : null,
    grounded: null, state: null, state_detail: null, thread_id: null, synthesis_id: null, edges_by_type: null, verdict: null,
    corroborations: null, contradicted_by_newer: null, community_only: null, community_consensus: null,
    private: true,
    sources: sources.length ? sources : null,
    sources_total: null,
    related: r.private_parents.length
      ? r.private_parents.slice(0, CLAIM_RELATED_MAX).map((p): Related => ({ id: p.id, relation: null, text: p.text, status: null }))
      : null,
    related_total: null,
    topics: null,
  };
}

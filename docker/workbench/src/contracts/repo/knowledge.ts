// Knowledge reads: neighbours (page graph), claims, search, timeline, trail.
//
// Pages carry no metadata, so under a metadata filter they are never returned (fail closed).
// Held sources are not rows of `sources`, so no query here can surface one; search reaches
// held_sources only when the caller scopes it to their refinery, and never under a filter.
import type { Db } from "../db.ts";
import type { MetadataFilter } from "../logic/scope.ts";
import { OWN_QUERY } from "./sessions.ts";
import type { Who } from "../../sessions/repo.ts";
import { adminSeesOwnerless, eyesOf, FOREIGN_JOB, HANDED_BACK_BY_OTHER, HIDDEN_EVENTS_CTE, HIDDEN_RUN_SETS_CTE, hiddenRunPointers, hiddenSessionIds, NOT_OF_HIDDEN_RUN, OR_PRIVATE_WHILE_ACTING, PRIVATE_RUN_OF_OTHER, withoutPointers } from "../../documents/ownership.ts";
import { type Caller, derivedUnlinked, type DerivedUnlinked, maskSevered } from "./derived_unlinked.ts";
import { claimVisibleTo } from "./private_claims.ts";
import { hiddenSourceIds } from "./sources.ts";
import { CLAIM_OF_HIDDEN_SYNTHESIS, HIDDEN_LIFECYCLES_SQL, isHiddenLifecycle, maskSourceRow, reduceIfHidden, reduceTrailContext } from "../logic/hidden.ts";
import { maskHistoricContext, trailEventDetailSql } from "./sources.ts";

// research-workbench P8a-1 (D5): a source's lifecycle state NOW, from its row - or 'erased' when only its
// tombstone is left; NULL when the id names neither. `id` is a uuid expression.
// the lifecycle of the source a page slug is the leaf page of; NULL for every other page
export const LEAF_LIFECYCLE = (slug: string) => `CASE WHEN ${slug} ~ ${LEAF_RX} THEN ${LIFECYCLE_OF(LEAF_ID(slug))} END`;
export const LIFECYCLE_OF = (id: string) => `COALESCE(
    (SELECT public.source_lifecycle_state(ls.retraction_committed_at, ls.unlinked_at) FROM public.sources ls WHERE ls.id = (${id})),
    (SELECT 'erased'::text FROM public.source_tombstones lt WHERE lt.source_id = (${id})))`;
// a source (or report) leaf page: content/source/<uuid>
export const LEAF_RX = `'^content/source/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'`;
export const LEAF_ID = (slug: string) => `substr(${slug}, 16)::uuid`;

// rw-trail-doors-scope: the ONE way a read door here turns the stored 'suppressed' into what the caller's own view says
// (repo/derived_unlinked.ts: a suppressed source held only by other users' private work reads 'unlinked' to a caller whose scoped
// blocking is 0). Of `ids` only the uuids are asked, in ONE query for any number; no caller (`who` absent: an internal or legacy read)
// = nothing derived, the stored state as before. Nothing is written.
async function derivedFor(db: Db, who: Caller | undefined, claimOwner: string | null, ids: Iterable<string | null | undefined>): Promise<Map<string, DerivedUnlinked>> {
  const want = [...new Set([...ids].filter((x): x is string => typeof x === "string" && UUIDRX.test(x)).map((x) => x.toLowerCase()))];
  if (!who || !want.length) return new Map();
  return await derivedUnlinked(db, who, claimOwner, want);
}
// the source a page slug is the leaf page of (content/source/<uuid>), else null
const leafSourceOf = (slug: string): string | null => (LEAF_SLUG.test(slug) ? slug.slice("content/source/".length) : null);
const LEAF_SLUG = /^content\/source\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const STATEMENT_TIMEOUT_MS = 3000;

async function bounded<T>(db: Db, fn: (t: Db) => Promise<T>): Promise<T> {
  return await db.tx(async (t) => {
    await t.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    return await fn(t);
  });
}

// A page is pending-compile while a compile mark is newer than its row (D13).
const PAGE_STATE = `CASE WHEN EXISTS (SELECT 1 FROM public.page_compile_marks m
                            WHERE m.page_ref = w.slug AND m.marked_at >= w.updated_at)
                         THEN 'pending_compile' ELSE 'current' END`;

// rw-hidden-source-reads: `seeHidden` (logic/hidden.ts seesHiddenSources) - a non-admin reads the leaf page of a hidden or erased
// source by its id only (no title); default false = fail closed
// rw-trail-doors-scope: `who` - the caller, for the lifecycle a source's leaf page reads (absent = the stored state)
export async function neighbours(db: Db, slug: string, depth: number, limit: number, classes: string[], f: MetadataFilter, viewer: string | null = null, who?: Caller,
  seeHidden = false) {
  if (f) return { root: slug, depth, truncated: false, nodes: [], links: [] };
  const rows = await bounded(db, (t) =>
    t.query<{ slug: string; title: string; page_class: string; links: unknown; d: number; state: string; lifecycle: string | null; contested: boolean }>(
      `WITH RECURSIVE nbr(slug, d) AS (
         SELECT $1::text, 0
         UNION
         SELECT e.slug, n.d + 1
           FROM nbr n
           CROSS JOIN LATERAL (
             SELECT t.target AS slug FROM public.wiki_pages w
               CROSS JOIN LATERAL jsonb_array_elements_text(w.links) AS t(target) WHERE w.slug = n.slug
             UNION
             SELECT b.slug FROM public.wiki_pages b WHERE b.links @> to_jsonb(n.slug) LIMIT 200
           ) e
          WHERE n.d < $2)
       SELECT w.slug, w.title, w.page_class, w.links, k.d, ${PAGE_STATE} AS state,
              CASE WHEN w.slug ~ ${LEAF_RX} THEN ${LIFECYCLE_OF(LEAF_ID("w.slug"))} END AS lifecycle,
              CASE WHEN w.slug ~ ${LEAF_RX} THEN EXISTS (
                SELECT 1 FROM public.claim_sources cs JOIN public.claims c ON c.id = cs.claim_id
                 WHERE cs.source_id = ${LEAF_ID("w.slug")} AND (c.contradicted OR cs.edge_type = 'contradicts') AND ${claimVisibleTo("c", "$5")}
                   AND ($6::boolean OR NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")}))
                   ELSE false END AS contested
         FROM public.wiki_pages w
         JOIN (SELECT slug, min(d) AS d FROM nbr GROUP BY slug) k ON k.slug = w.slug
        WHERE (cardinality($4::text[]) = 0 OR w.page_class = ANY($4::text[]) OR w.slug = $1)
        ORDER BY k.d ASC, w.slug ASC
        LIMIT $3`,
      [slug, depth, limit, classes, viewer, seeHidden],
    )
  );
  // a source's leaf page carries its source's lifecycle: the caller's own view of it (rw-trail-doors-scope)
  const derived = await derivedFor(db, who, viewer, rows.filter((r) => r.lifecycle === "suppressed").map((r) => leafSourceOf(r.slug)));
  const present = new Set(rows.map((r) => r.slug));
  const seen = new Set<string>();
  const links: { source: string; target: string }[] = [];
  for (const r of rows) {
    for (const target of Array.isArray(r.links) ? r.links as unknown[] : []) {
      if (typeof target !== "string" || !present.has(target) || seen.has(`${r.slug} ${target}`)) continue;
      seen.add(`${r.slug} ${target}`);
      links.push({ source: r.slug, target });
    }
  }
  return {
    root: slug, depth, truncated: rows.length >= limit, links,
    nodes: rows.map((r) => reduceIfHidden({
      kind: "page", id: r.slug, title: r.title || r.slug.split("/").pop() || r.slug,
      page_class: r.page_class, state: r.state, distance: Number(r.d),
      lifecycle: derived.has(leafSourceOf(r.slug)?.toLowerCase() ?? "") ? "unlinked" : r.lifecycle ?? null, contested: !!r.contested,
    }, isHiddenLifecycle(derived.has(leafSourceOf(r.slug)?.toLowerCase() ?? "") ? "unlinked" : r.lifecycle), seeHidden, ["kind", "id", "page_class", "state", "distance", "lifecycle"], { title: r.slug.split("/").pop() || r.slug, contested: false })),
  };
}

export interface ClaimsQuery {
  thread_id: string | null;
  source_id: string | null;
  synthesis_id: string | null;
  status: string | null;
  q: string | null;
  limit: number;
  evidenceOnly: boolean;
  filter: MetadataFilter;
  /** the caller's subject: a claim of the caller's own private idea report is theirs to read; absent = none is */
  owner?: string | null;
  /** rw-hidden-source-reads: the caller is an admin (logic/hidden.ts seesHiddenSources); false = a hidden source's title and link are withheld */
  seeHidden?: boolean;
}

interface ClaimRow {
  id: string;
  text: string;
  epistemic_tag: string;
  status: string;
  confidence: number;
  contradicted: boolean;
  grounded: boolean;
  thread_id: string | null;
  synthesis_id: string | null;
  edges: { edge_id: number; source_id: string; edge_type: string; lifecycle: string; title: string; url: string | null }[];
  corroborations: number;
  contradicted_by_newer: boolean;
  community_only: boolean | null;
  community_consensus: boolean | null;
}

// claims(scope, filter). An evidence-only caller sees only edges whose source is active; a claim
// left with no active edge is not evidence and is dropped. Others see every edge, typed.
//
// Under a metadata filter (the cloud door forces {"share":"cloud"}) EVERYTHING the answer carries
// is scoped, not only the claim rows (rw-p0-contract2 attempt 2, tester finding N1):
//   - claims: c.metadata contains the filter;
//   - sources[] / edges_by_type / suppressed_edges: only edges whose source's metadata contains
//     it - an out-of-scope source's id, title and URL never appear inside an in-scope claim;
//   - grounded: recomputed from those in-scope source edges (depth 0; a chain through a parent
//     claim is not followed, so it can only under-report - fail closed);
//   - synthesis_id: the synthesis is a source row, kept only when it is in scope, else null;
//   - thread_id: threads carry no metadata, so it is null;
//   - verdict (P3b): research_jobs carry no metadata, so it is null (rw-p3b-trust2, review B1: no jobs read);
//   - selectors: source_id / synthesis_id name a row that must itself be in scope, else the answer
//     is empty (an out-of-scope id is never a selector over in-scope rows - the oracle); thread_id
//     names a metadata-less row, so under a filter it selects nothing.
// Residual, documented: c.confidence and c.contradicted are the claim's own STORED columns (the
// same value every door reads, recomputed by claim_confidence over every edge); they are not
// recomputed per caller.
export async function claims(db: Db, q: ClaimsQuery) {
  const mf = q.filter ? JSON.stringify(q.filter) : null;
  // D1 (operator 2026-12-02): a hidden source's claims are an admin's. A selector that names a hidden or erased source answers like a missing id
  // (no claim) for anyone else, so the id is not a way to ask what a hidden source says
  if (!q.seeHidden && (q.source_id || q.synthesis_id)) {
    if ((await hiddenSourceIds(db, [q.source_id ?? "", q.synthesis_id ?? ""])).size) return { count: 0, claims: [] };
  }
  const rows = await db.query<ClaimRow>(
    `/*limit:scan*/ SELECT c.id, c.text, c.epistemic_tag, c.status, c.confidence, c.contradicted,
            CASE WHEN $6::jsonb IS NULL THEN public.claim_is_grounded(c.id)
                 ELSE EXISTS (SELECT 1 FROM public.claim_sources g JOIN public.sources gs ON gs.id = g.source_id
                               WHERE g.claim_id = c.id AND g.edge_type <> 'contradicts' AND gs.metadata @> $6::jsonb)
            END AS grounded,
            CASE WHEN $6::jsonb IS NULL THEN c.thread_id END AS thread_id,
            CASE WHEN $6::jsonb IS NULL OR EXISTS (SELECT 1 FROM public.sources y
                                                    WHERE y.id = c.synthesis_id AND y.metadata @> $6::jsonb)
                 THEN c.synthesis_id END AS synthesis_id,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('edge_id', cs.id, 'source_id', s.id, 'edge_type', cs.edge_type,
                        'lifecycle', public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at),
                        'title', s.title, 'url', s.url) ORDER BY cs.id)
                        FROM public.claim_sources cs JOIN public.sources s ON s.id = cs.source_id
                       WHERE cs.claim_id = c.id AND ($6::jsonb IS NULL OR s.metadata @> $6::jsonb)), '[]'::jsonb) AS edges,
            -- P3b (the claims ledger): claim_confidence's corroborator count, over the in-scope edges
            (SELECT GREATEST(count(DISTINCT e.source_id) - 1, 0)::int
               FROM public.claim_sources e JOIN public.sources es ON es.id = e.source_id
              WHERE e.claim_id = c.id AND e.edge_type IN ('states', 'corroborates') AND es.retraction_committed_at IS NULL
                AND ($6::jsonb IS NULL OR es.metadata @> $6::jsonb)) AS corroborations,
            -- P3b: contradicted by something NEWER than the claim - an active claim (round 2, D3: a retracted one no
            -- longer counts, as a suppressed source does not), or a (non-suppressed) source
            EXISTS (SELECT 1 FROM public.claim_sources x
                      LEFT JOIN public.claims n ON n.id = x.parent_claim_id
                      LEFT JOIN public.sources xs ON xs.id = x.source_id
                     WHERE x.claim_id = c.id AND x.edge_type = 'contradicts'
                       AND ((n.id IS NOT NULL AND n.status = 'active' AND n.created_at > c.created_at AND ($6::jsonb IS NULL OR n.metadata @> $6::jsonb)
                            AND ${claimVisibleTo("n", "$8")})
                         OR (xs.id IS NOT NULL AND xs.retraction_committed_at IS NULL AND xs.created_at > c.created_at
                             AND ($6::jsonb IS NULL OR xs.metadata @> $6::jsonb)))) AS contradicted_by_newer,
            -- rwr-research-sources (slot 750): grounded only in community sources / two independent communities state
            -- it. Over EVERY edge, so under a metadata filter (a scoped caller) they are null, never a fact about
            -- out-of-scope sources.
            CASE WHEN $6::jsonb IS NULL THEN public.claim_community_only(c.id) END AS community_only,
            CASE WHEN $6::jsonb IS NULL THEN public.claim_community_consensus(c.id) END AS community_consensus
       FROM public.claims c
      WHERE ($1::uuid IS NULL OR (c.thread_id = $1 AND $6::jsonb IS NULL))
        AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM public.claim_sources x JOIN public.sources xs ON xs.id = x.source_id
                                          WHERE x.claim_id = c.id AND x.source_id = $2
                                            AND ($6::jsonb IS NULL OR xs.metadata @> $6::jsonb)))
        AND ($3::uuid IS NULL OR (c.synthesis_id = $3 AND ($6::jsonb IS NULL OR EXISTS (
              SELECT 1 FROM public.sources z WHERE z.id = $3 AND z.metadata @> $6::jsonb))))
        AND ($4::text IS NULL OR c.status = $4)
        AND ($5::text IS NULL OR c.text ILIKE '%' || $5 || '%')
        AND ($6::jsonb IS NULL OR c.metadata @> $6::jsonb)
        AND ${claimVisibleTo("c", "$8")}
        AND ($9::boolean OR NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")})
      ORDER BY c.confidence DESC, c.created_at DESC
      LIMIT $7`,
    [q.thread_id, q.source_id, q.synthesis_id, q.status, q.q, mf, q.limit, q.owner ?? null, !!q.seeHidden],
  );
  // rw-p3b-trust2 (review B1): research_jobs carry no metadata, so under a filter the verdict is null - no
  // research_jobs read (the verdict rests on the cited text, which may lie outside the scope)
  if (!q.seeHidden) {
    for (const r of rows) {
      r.edges = (r.edges ?? []).map((e) => reduceIfHidden(e, isHiddenLifecycle(e.lifecycle), false, ["edge_id", "source_id", "edge_type", "lifecycle"], { title: "" }));
    }
  }
  const verdicts = mf ? new Map<string, string>() : await verdictsOf(db, rows);
  const out = rows.map((r) => shapeClaim(r, q.evidenceOnly, verdicts)).filter((c) => c !== null);
  return { count: out.length, claims: out };
}

// research-workbench P3b - each claim's entailment verdict (D10), joined by CLAIM ID (round 2, tester D2:
// the text join lost the verdict on the curator's fold path, where find_or_create_claim moves synthesis_id to
// the new synthesis but keeps the old text). The research job row carries the exact link: the curator's filing
// answer result.curator.claims.filed[k] is the claim row filed from claim-list index k, and
// result.line_credibility[] (the scored claim list) carries each claim's index (`claim`), text and verdict. A
// verdict is this claim's when the job FILED this claim id and the scored entry is the same claim under the
// curator's own dedup key (lower(btrim(text)), find_or_create_claim's); the entry at the claim's own index wins
// inside a job, the latest job wins across jobs. null = no job recorded one (filed before P3a, on no judged line,
// or its text was edited since).
// rw-p3b-trust2 (review F1; tester t-p3b-trust3 D1): a plan that is STABLE under the default planner settings. The
// two sides are restricted first and materialized, then joined once on text keys:
//   want - the claim rows asked for, by PRIMARY KEY (c.id = ANY($1::uuid[])), with their dedup key;
//   jobs - the jobs whose filed list names one of them (the ?| filter: research_jobs is still scanned - no index on
//          the filed list, a schema change recorded in the findings), each job's large result read ONCE;
//   hits - their filed entries restricted to the asked ids (f.cid = ANY($1::text[])) BEFORE the line_credibility
//          lateral is expanded;
// then a hash join of two small sets on (claim id text, dedup key). Round 3 joined claims inside the laterals on
// the un-indexable c.id::text = f.cid, which the planner turned into a re-scanned inner side (3.5-6.4 s at 200 ids).
// Exported so the lab can EXPLAIN it (trust_integration_test.ts T7 EXPLAINs what the workbench actually ran).
export const VERDICTS_SQL = `/*limit:scan*/ WITH want AS MATERIALIZED (
         SELECT c.id::text AS cid, lower(btrim(c.text)) AS dkey FROM public.claims c WHERE c.id = ANY($1::uuid[])
       ), jobs AS MATERIALIZED (
         SELECT j.id AS job_id, j.finished_at, j.created_at,
                j.result -> 'curator' -> 'claims' -> 'filed' AS filed, j.result -> 'line_credibility' AS lines
           FROM public.research_jobs j
          WHERE j.result -> 'curator' -> 'claims' -> 'filed' ?| $1::text[]
       ), hits AS MATERIALIZED (
         SELECT jb.job_id, jb.finished_at, jb.created_at, f.cid, f.ord, lc.v, lc.lord
           FROM jobs jb
           CROSS JOIN LATERAL (
             SELECT e.cid, e.ord
               FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(jb.filed) = 'array' THEN jb.filed ELSE '[]'::jsonb END)
                    WITH ORDINALITY e(cid, ord)
              WHERE e.cid = ANY($1::text[])
           ) f
           CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(jb.lines) = 'array' THEN jb.lines ELSE '[]'::jsonb END)
                              WITH ORDINALITY lc(v, lord)
          WHERE jsonb_typeof(lc.v -> 'verdict') = 'string' AND jsonb_typeof(lc.v -> 'text') = 'string'
       )
     SELECT h.cid AS claim_id, h.v ->> 'verdict' AS verdict
       FROM hits h JOIN want w ON w.cid = h.cid AND w.dkey = lower(btrim(h.v ->> 'text'))
      ORDER BY h.finished_at ASC NULLS FIRST, h.created_at ASC, h.job_id ASC,
               ((h.v ->> 'claim') IS NOT DISTINCT FROM (h.ord - 1)::text) ASC, h.lord ASC`;

export async function verdictsOf(db: Db, rows: { id: string }[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.id.toLowerCase()))];
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const found = await db.query<{ claim_id: string; verdict: string }>(VERDICTS_SQL, [ids]);
  // the last row per claim wins (see the order); a verdict is served only as a registry-shaped key (never free text)
  for (const f of found) if (/^[a-z][a-z0-9_]{0,40}$/.test(f.verdict)) out.set(f.claim_id, f.verdict);
  return out;
}

function shapeClaim(r: ClaimRow, evidenceOnly: boolean, verdicts: Map<string, string> = new Map()) {
  const edges = evidenceOnly ? r.edges.filter((e) => e.lifecycle === "active") : r.edges;
  if (evidenceOnly && edges.length === 0) return null;
  const byType: Record<string, number> = {};
  for (const e of edges) byType[e.edge_type] = (byType[e.edge_type] ?? 0) + 1;
  const suppressedEdges = r.edges.filter((e) => e.lifecycle !== "active").length;
  return {
    id: r.id, text: r.text, epistemic_tag: r.epistemic_tag, status: r.status, confidence: Number(r.confidence),
    contradicted: r.contradicted, grounded: r.grounded, thread_id: r.thread_id, synthesis_id: r.synthesis_id,
    state: "current",
    state_detail: suppressedEdges ? { suppressed_edges: suppressedEdges, note: "suppressed sources lend no credit (D5 stage 1)" } : {},
    edges_by_type: byType,
    sources: edges.map((e) => ({ ...e, edge_id: Number(e.edge_id) })),
    verdict: verdicts.get(r.id.toLowerCase()) ?? null,
    corroborations: Number(r.corroborations ?? 0),
    contradicted_by_newer: !!r.contradicted_by_newer,
    community_only: typeof r.community_only === "boolean" ? r.community_only : null,
    community_consensus: typeof r.community_consensus === "boolean" ? r.community_consensus : null,
  };
}

export interface SearchQuery {
  q: string;
  kinds: string[];
  refinery_id: string | null;
  limit: number;
  evidenceOnly: boolean;
  filter: MetadataFilter;
  /** the caller's subject, for cited_by (the caller's own documents only); absent = cited_by is null */
  owner?: string | null;
  /** rw-private-claim-d2: whose private-only claims the claim hits may include - the D2 subject (identity/private_view.ts),
   *  or null for none. When the key is ABSENT the claim hits fall back to owner/viewer (link candidates, documents/candidates.ts). */
  claimOwner?: string | null;
  /** who reads claims as their own when `owner` is absent (cited_by stays off): link candidates pass the caller */
  viewer?: string | null;
  /** rw-hidden-source-reads: the caller is an admin; false = a hidden or erased source is never a hit (its title and text are not searched) */
  seeHidden?: boolean;
  /** rw-trail-doors-scope: the caller, for the lifecycle a source hit (and a source's leaf page) reads: absent = the stored state */
  who?: Caller;
}

type BaseHit = { kind: string; id: string; title: string; snippet: string; state: string; lifecycle: string | null; page_class: string | null };
type Hit = BaseHit & {
  topics?: string[]; date?: string | null; quality?: number | null; cited_by?: number | null; author?: string | null;
};
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const strList = (v: unknown, max = 8): string[] =>
  (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, max);
const iso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const unit = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
};

// rwr-picker: the fields a list of hits filters and sorts on, read in ONE query per kind for the hits already
// chosen (no change to which rows match or their order). Every field is shared knowledge EXCEPT cited_by, which
// counts only the caller's own documents (user_document_listings.owner_sub = caller). Held sources (the caller's
// own refinery) get a date only. Under a metadata filter (the cloud door) nothing outside the rows' own columns
// is read: no thread name, no document count.
async function enrich(db: Db, hits: Hit[], s: SearchQuery): Promise<Hit[]> {
  const sources = hits.filter((h) => h.kind === "source" && h.lifecycle !== "held" && UUID_RX.test(h.id));
  const held = hits.filter((h) => h.kind === "source" && h.lifecycle === "held" && UUID_RX.test(h.id));
  const claims = hits.filter((h) => h.kind === "claim" && UUID_RX.test(h.id));
  const pages = hits.filter((h) => h.kind === "page");
  const by = new Map<string, Partial<Hit>>();
  const key = (h: { kind: string; id: string }) => `${h.kind}:${h.id}`;
  if (sources.length) {
    const rows = await db.query<{ id: string; tags: string[] | null; created_at: unknown; author: unknown; score: unknown }>(
      `SELECT x.id::text AS id, x.tags, x.created_at, x.metadata -> 'author' AS author, x.metadata #> '{credibility,score}' AS score
         FROM public.sources x WHERE x.id = ANY($1::uuid[])`,
      [sources.map((h) => h.id)],
    );
    for (const r of rows) {
      by.set(`source:${r.id}`, {
        topics: strList(r.tags), date: iso(r.created_at), quality: unit(r.score),
        author: typeof r.author === "string" && r.author.trim() ? r.author.trim().slice(0, 200) : null,
      });
    }
    if (s.owner && !s.filter) {
      // a document in the caller's trash (documents/.trash/ or documents/<folder>/.trash/, slot 510) is not one of
      // "your documents": the same exclusion as documents/candidates.ts (rwr-picker-r2 F3)
      const cites = await db.query<{ id: string; n: number }>(
        `SELECT lk ->> 'id' AS id, count(DISTINCT l.path)::int AS n
           FROM public.user_document_listings l, jsonb_array_elements(l.outbound_links) lk
          WHERE l.owner_sub = $2 AND lk ->> 'kind' = 'source' AND lk ->> 'id' = ANY($1::text[])
            AND l.path !~ '^documents/([^./][^/]*/)?[.]trash/'
          GROUP BY 1`,
        [sources.map((h) => h.id), s.owner],
      );
      const n = new Map(cites.map((c) => [c.id, Number(c.n)]));
      for (const h of sources) by.set(key(h), { ...by.get(key(h)), cited_by: n.get(h.id) ?? 0 });
    }
  }
  if (held.length && s.refinery_id) {
    const rows = await db.query<{ id: string; created_at: unknown }>(
      `SELECT h.id::text AS id, h.created_at FROM public.held_sources h WHERE h.id = ANY($1::uuid[]) AND h.refinery_id = $2::uuid`,
      [held.map((h) => h.id), s.refinery_id],
    );
    for (const r of rows) by.set(`source:${r.id}`, { date: iso(r.created_at) });
  }
  if (claims.length) {
    const rows = await db.query<{ id: string; created_at: unknown; confidence: unknown; thread: string | null }>(
      s.filter
        ? `SELECT c.id::text AS id, c.created_at, c.confidence, NULL::text AS thread FROM public.claims c WHERE c.id = ANY($1::uuid[])`
        : `SELECT c.id::text AS id, c.created_at, c.confidence, t.name AS thread
             FROM public.claims c LEFT JOIN public.threads t ON t.id = c.thread_id WHERE c.id = ANY($1::uuid[])`,
      [claims.map((h) => h.id)],
    );
    for (const r of rows) by.set(`claim:${r.id}`, { topics: r.thread ? [r.thread] : [], date: iso(r.created_at), quality: unit(r.confidence) });
  }
  if (pages.length) {
    const rows = await db.query<{ slug: string; tags: unknown; updated_at: unknown }>(
      `SELECT w.slug, w.tags, w.updated_at FROM public.wiki_pages w WHERE w.slug = ANY($1::text[])`,
      [pages.map((h) => h.id)],
    );
    for (const r of rows) by.set(`page:${r.slug}`, { topics: strList(r.tags), date: iso(r.updated_at) });
  }
  return hits.map((h) => {
    const e = by.get(key(h)) ?? {};
    return {
      ...h, topics: e.topics ?? [], date: e.date ?? null, quality: e.quality ?? null, cited_by: e.cited_by ?? null, author: e.author ?? null,
    };
  });
}


// search(query, kinds[], scope). Pages: the weighted tsvector (wiki_pages). Claims and sources:
// ILIKE on text / title. User documents are never searched - their bodies are not in the
// database (D12). Held sources: only inside the caller's refinery scope.
export async function search(db: Db, s: SearchQuery) {
  const want = (k: string) => s.kinds.length === 0 || s.kinds.includes(k);
  const hits: Hit[] = [];
  const mf = s.filter ? JSON.stringify(s.filter) : null;
  if (want("page") && !s.filter) hits.push(...await searchPages(db, s.q, s.limit, !!s.seeHidden));
  if (want("claim")) {
    hits.push(...await db.query<Hit>(
      `/*limit:scan*/ SELECT 'claim' AS kind, c.id::text AS id, left(c.text, 120) AS title, left(c.text, 300) AS snippet,
              'current' AS state, NULL::text AS lifecycle, NULL::text AS page_class
         FROM public.claims c WHERE c.text ILIKE '%' || $1 || '%' AND ($3::jsonb IS NULL OR c.metadata @> $3::jsonb)
          AND ${claimVisibleTo("c", "$4")}
          AND ($5::boolean OR NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")})
        ORDER BY c.confidence DESC LIMIT $2`,
      [s.q, s.limit, mf, "claimOwner" in s ? s.claimOwner ?? null : s.owner ?? s.viewer ?? null, !!s.seeHidden],
    ));
  }
  if (want("source")) {
    const rows = await db.query<Hit>(
      `/*limit:scan*/ SELECT 'source' AS kind, x.id::text AS id, x.title, left(x.content, 300) AS snippet,
              public.source_lifecycle_state(x.retraction_committed_at, x.unlinked_at) AS state,
              public.source_lifecycle_state(x.retraction_committed_at, x.unlinked_at) AS lifecycle, NULL::text AS page_class
         FROM public.sources x
        WHERE (x.title ILIKE '%' || $1 || '%' OR x.content ILIKE '%' || $1 || '%')
          AND ($3::jsonb IS NULL OR x.metadata @> $3::jsonb)
          AND ($4::boolean OR x.retraction_committed_at IS NULL)
        ORDER BY x.updated_at DESC LIMIT $2`,
      [s.q, s.limit, mf, !!s.seeHidden],
    );
    hits.push(...(s.evidenceOnly ? rows.filter((r) => r.lifecycle === "active") : rows));
    // Held sources belong to a refinery, and refineries carry no metadata: under a filter they are
    // out of scope whatever their own metadata says (rw-p0-contract2 attempt 2).
    if (s.refinery_id && !s.evidenceOnly && !s.filter) hits.push(...await searchHeld(db, s.q, s.refinery_id, s.limit, mf));
  }
  // rw-trail-doors-scope: a suppressed source held only by other users' private work reads 'unlinked' to this caller, as on the cleanup doors
  // (the source hit's state and lifecycle, and the lifecycle of the source's leaf page); evidenceOnly already kept only the active ones
  const derived = await derivedFor(db, s.who, "claimOwner" in s ? s.claimOwner ?? null : null,
    hits.filter((h) => h.lifecycle === "suppressed").map((h) => (h.kind === "source" ? h.id : leafSourceOf(h.id))));
  for (const h of hits) {
    if (h.lifecycle !== "suppressed" || !derived.has(((h.kind === "source" ? h.id : leafSourceOf(h.id)) ?? "").toLowerCase())) continue;
    h.lifecycle = "unlinked";
    if (h.kind === "source") h.state = "unlinked";
  }
  return { query: s.q, kinds: s.kinds, scope: { refinery_id: s.refinery_id }, count: hits.length, results: await enrich(db, hits, s) };
}

async function searchPages(db: Db, q: string, limit: number, seeHidden = false): Promise<Hit[]> {
  return await bounded(db, (t) =>
    t.query<Hit>(
      `SELECT 'page' AS kind, w.slug AS id, w.title,
              ts_headline('english', w.body, websearch_to_tsquery('english', $1),
                          'StartSel=<<HL>>, StopSel=<</HL>>, MaxWords=30, MinWords=12, ShortWord=3, MaxFragments=1') AS snippet,
              ${PAGE_STATE} AS state,
              -- P8a-1 round 2 (tester D1): a source's leaf page carries its source's lifecycle (as neighbours() does)
              CASE WHEN w.slug ~ ${LEAF_RX} THEN ${LIFECYCLE_OF(LEAF_ID("w.slug"))} END AS lifecycle, w.page_class
         FROM public.wiki_pages w
        WHERE w.search_tsv @@ websearch_to_tsquery('english', $1)
          AND ($3::boolean OR NOT (CASE WHEN w.slug ~ ${LEAF_RX} THEN COALESCE(${LIFECYCLE_OF(LEAF_ID("w.slug"))}, '') IN ${HIDDEN_LIFECYCLES_SQL} ELSE false END))
        ORDER BY ts_rank(w.search_tsv, websearch_to_tsquery('english', $1)) DESC, w.updated_at DESC
        LIMIT $2`,
      [q, limit, seeHidden],
    )
  );
}

async function searchHeld(db: Db, q: string, refineryId: string, limit: number, mf: string | null): Promise<Hit[]> {
  return await db.query<Hit>(
    `SELECT 'source' AS kind, h.id::text AS id, h.title, left(h.content, 300) AS snippet,
            'held' AS state, 'held' AS lifecycle, NULL::text AS page_class
       FROM public.held_sources h
      WHERE h.refinery_id = $2 AND (h.title ILIKE '%' || $1 || '%' OR h.content ILIKE '%' || $1 || '%')
        AND ($4::jsonb IS NULL OR h.metadata @> $4::jsonb)
      ORDER BY h.created_at DESC LIMIT $3`,
    [q, refineryId, limit, mf],
  );
}

// timeline(scope, range): revisions, sessions, claims and trail events in one ordered list.
// `who`: the caller (rw-p2b-workspace round 2, F3): a session started from the workspace shows its
// typed prompt to its owner only, as sessions() does; rw-p4b-sessions round 3: and a steer's text only to
// its actor and to who may act on the session (OWN_QUERY's one rule, contracts/repo/sessions.ts).
export async function timeline(db: Db, from: string | null, to: string | null, sourceId: string | null, limit: number, f: MetadataFilter, who: Who = { sub: "", key: "" },
  claimOwner: string | null = null, seeHidden = false) { // rw-private-claim-d2: the D2 subject for claim_created; $5 stays the session subject
  if (f) return { from, to, events: [] };
  const eyes = eyesOf(who);
  const stored = await db.query<{ at: string; kind: string; ref: string; summary: string; sid: string | null; lifecycle: string | null }>(
    `/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$5", "$8", eyes)},
     ${HIDDEN_EVENTS_CTE("$5", "$8", eyes.acting, "($3::uuid IS NULL OR ev_te.source_id = $3)")}
     SELECT e.*, CASE WHEN e.sid IS NOT NULL THEN ${LIFECYCLE_OF("e.sid")} END AS lifecycle FROM (
       SELECT r.edited_at AS at, 'source_revision' AS kind, r.source_id::text || '@' || r.revision AS ref,
              'revision ' || r.revision || ' by ' || r.edited_by AS summary, r.source_id AS sid
         FROM public.source_revisions r
       UNION ALL
       SELECT j.created_at, 'session_started', j.id::text, left(${OWN_QUERY("j", "$5", who, "$6")}, 120), NULL FROM public.research_jobs j
        WHERE NOT (${PRIVATE_RUN_OF_OTHER("j", "$5", "$8")}${OR_PRIVATE_WHILE_ACTING("j", who)})
       UNION ALL
       SELECT j.finished_at, 'session_finished', j.id::text, j.status || ': ' || left(${OWN_QUERY("j", "$5", who, "$6")}, 100), NULL
         FROM public.research_jobs j WHERE j.finished_at IS NOT NULL AND NOT (${PRIVATE_RUN_OF_OTHER("j", "$5", "$8")}${OR_PRIVATE_WHILE_ACTING("j", who)})
       UNION ALL
       SELECT c.created_at, 'claim_created', c.id::text, left(c.text, 120), NULL FROM public.claims c
        WHERE ${claimVisibleTo("c", "$7")} AND ($9::boolean OR NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")})
       UNION ALL
       SELECT te.created_at, 'trail', te.source_id::text, te.kind, te.source_id FROM public.source_trail_events te
        -- rw-own-runs-complete: an event a hidden run wrote is not there (a reopen_attempt stays, as on /trail)
        WHERE te.kind = 'reopen_attempt' OR te.id::text NOT IN (SELECT id FROM hidden_events)
     ) e
     WHERE ($1::timestamptz IS NULL OR e.at >= $1) AND ($2::timestamptz IS NULL OR e.at <= $2)
       AND ($3::uuid IS NULL OR e.sid = $3)
     ORDER BY e.at DESC LIMIT $4`,
    [from, to, sourceId, limit, who.sub, who.actor ?? who.sub, claimOwner, who.key, seeHidden], // V6 integration: $8 is the run-owner key (V5 run-steer), seeHidden is $9
  );
  // rw-trail-doors-scope: a source held only by other users' private work reads 'unlinked' to this caller, and the read-time 'unlinked' trail
  // event the trail door shows (repo/derived_unlinked.ts) sits in the timeline too - at the time of the event the null world's settle came
  // with, after the stored events of the same time (the synthetic events are appended and a stable sort keeps ties in that order)
  const derived = await derivedFor(db, who.sub ? who as Caller : undefined, claimOwner, stored.filter((e) => e.sid && e.lifecycle === "suppressed").map((e) => e.sid));
  // from/to are decided by POSTGRES, the same timestamptz comparison the stored rows above get (not by a JS Date: 'epoch', 'infinity' and
  // microsecond bounds are valid timestamptz and would not agree), on the derived event's own full-precision time (at_json)
  const ids = [...derived.keys()];
  const inRange = new Set(ids.length ? (await db.query<{ id: string }>(
    `SELECT u.id FROM unnest($1::text[], $2::text[]) AS u(id, at)
      WHERE ($3::timestamptz IS NULL OR u.at::timestamptz >= $3::timestamptz) AND ($4::timestamptz IS NULL OR u.at::timestamptz <= $4::timestamptz)`,
    [ids, ids.map((i) => derived.get(i)!.at_json), from, to])).map((r) => r.id) : []);
  const events = [...stored, ...[...derived].filter(([id]) => inRange.has(id)).map(([id, d]) => (
    { at: d.at as unknown as string, kind: "trail", ref: id, summary: "unlinked", sid: id, lifecycle: "unlinked" }))];
  events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  return {
    from, to,
    events: events.slice(0, Math.max(limit, 0)).map((e) => ({
      // rw-hidden-source-reads: a revision event of a hidden or erased source carries its revision number and editor: an admin's. The event stays
      // (count, order, kind, time); its ref is the source id and its summary the kind.
      ...reduceIfHidden({
        at: e.at, kind: e.kind, ref: e.ref, summary: e.summary, source_id: e.sid ?? null,
        // an event about a source names its state now (the caller's own view of it: rw-trail-doors-scope); a source with neither a row nor a tombstone reads erased
        lifecycle: e.sid ? (derived.has(e.sid) ? "unlinked" : e.lifecycle ?? "erased") : null,
      }, e.kind === "source_revision" && !!e.sid && isHiddenLifecycle(derived.has(e.sid) ? "unlinked" : e.lifecycle ?? "erased"), seeHidden, ["at", "kind", "source_id", "lifecycle"],
      { ref: e.sid, summary: "revision" }),
    })),
  };
}

// trail(scope): what was removed or excluded, and why - and (P8a-1) the leads: what the pre-ingestion stage
// recorded about the hits a research run met. Nothing on it counts as evidence.
// `who`: the caller. The removal entries are shared knowledge; a lead entry of another user's research tree is
// withheld (FOREIGN_JOB, the research flow's rule - 07-MULTI-USER).
// rw-claim-actas-trail (F2): a 'severed' event's context lists the claim ids whose edge went. A claim from a private report
// (rule D2) must not be named to anyone but its owner, so `claimOwner` (the D2 subject; null = a non-owner) filters them:
// FAIL CLOSED - an id is kept only when a public.claims row exists and is visible to that subject; an id with no row, or a
// private-only one that is not theirs, is dropped (the list gets shorter; nothing says how many were dropped).
export async function trail(db: Db, sourceId: string | null, limit: number, f: MetadataFilter, who: Who = { sub: "", key: "" },
  claimOwner: string | null = null, seeHidden = false) { // V6 integration: (..., who, claimOwner, seeHidden) - rw-hidden-source-reads
  if (f) return { entries: [], leads: [] };
  const eyes = eyesOf(who);
  const rows0 = await db.query<{ kind: string; source_id: string; tombstone_id: string | null; state: string;
    reason: string | null; context: Record<string, unknown>; at: string; lifecycle: string | null }>(
    `/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$3", "$4", eyes)},
     ${HIDDEN_EVENTS_CTE("$3", "$4", eyes.acting, "($1::uuid IS NULL OR ev_te.source_id = $1)")}
     SELECT x.*, ${LIFECYCLE_OF("x.source_id")} AS lifecycle FROM (
       SELECT 'suppressed' AS kind, s.id AS source_id, NULL::uuid AS tombstone_id,
              public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) AS state,
              COALESCE(s.suppression_reason, 'retracted (legacy, no reason recorded)') AS reason,
              COALESCE(s.suppression_context, jsonb_build_object('title', s.title, 'url', s.url)) AS context,
              s.retraction_committed_at AS at
         FROM public.sources s WHERE s.retraction_committed_at IS NOT NULL
       UNION ALL
       SELECT 'suppressed', s.id, NULL, 'redaction', 'retraction staged; commits at the next compile',
              jsonb_build_object('title', s.title, 'url', s.url, 'retracted_by', s.retracted_by), s.retracted_at
         FROM public.sources s WHERE s.retracted_at IS NOT NULL AND s.retraction_committed_at IS NULL
       UNION ALL
       SELECT 'erased', t.source_id, t.id, 'erased', t.reason_type,
              jsonb_build_object('url', t.url, 'title', t.title, 'note', t.note, 'batch_run_id', t.batch_run_id,
                                 'eraser_kind', t.eraser_kind), t.erased_at
         FROM public.source_tombstones t
       UNION ALL
       SELECT te.kind, te.source_id, te.tombstone_id, 'current', NULL, ${trailEventDetailSql("te")}, te.created_at
         FROM public.source_trail_events te WHERE te.kind NOT IN ('suppressed', 'erased')
          -- rw-own-runs-complete: an event a hidden run wrote is not there; a reopen_attempt stays, its session masked below
          AND (te.kind = 'reopen_attempt' OR te.id::text NOT IN (SELECT id FROM hidden_events))
     ) x
     WHERE ($1::uuid IS NULL OR x.source_id = $1)
     ORDER BY x.at DESC LIMIT $2`,
    [sourceId, limit, who.sub, who.key],
  );
  // rw-trail-score-shared: a pre-fix score_at_removal (version v1, private claims counted in) reads null to everyone; it runs FIRST, so every
  // later step (reopen mask, maskSevered, keptTrailClaims, derived lifecycle, V6 reduction) sees the masked context
  const rows = rows0.map((r) => ({ ...r, context: maskHistoricContext(r.context) }));
  // rw-cleanup-doors-scope: a reopen_attempt event carries the session of the research run that met the tombstoned URL; when that run
  // is another person's (the session rule, documents/ownership.ts) the event stays - its kind, time and order - and its session_id is
  // masked on this read (null). Read-time only; the stored events are not rewritten.
  const sids = rows.filter((r) => r.kind === "reopen_attempt").map((r) => String(r.context?.session_id ?? ""));
  const hidden = await hiddenSessionIds(db, who, sids);
  const reopenMasked = (r: (typeof rows)[number]) =>
    r.kind === "reopen_attempt" && hidden.has(String(r.context?.session_id ?? "")) ? { ...r, context: { ...r.context, session_id: null } } : r;
  // rw-trail-doors-scope: a 'severed' event written by another person's own cleanup names that person's ref (a session id, a document
  // path, a claim edge, a report, a lead) in its detail: the same per-kind predicates as the cleanup doors (FOREIGN_CONNECTION) mask it here
  const severedAt = rows.flatMap((r, i) => (r.kind === "severed" ? [i] : []));
  const severed = await maskSevered(db, who, claimOwner, severedAt.map((i) => rows[i]));
  const shown = rows.map((r, i) => (r.kind === "severed" ? severed[severedAt.indexOf(i)] : reopenMasked(r)));
  // R2 (repo/derived_unlinked.ts): a source held only by other users' private work reads unlinked to this caller on every door - its entries'
  // state and lifecycle, and ONE read-time 'unlinked' entry placed right after the event the null world's settle came with
  const derived = await derivedUnlinked(db, who, claimOwner, [...new Set(rows.filter((r) => r.source_id).map((r) => String(r.source_id)))]);
  const seen = (r: (typeof rows)[number], i: number) => {
    const d = derived.get(String(r.source_id));
    return d ? { ...pointed[i], state: r.state === "suppressed" ? "unlinked" : r.state, lifecycle: "unlinked" } : { ...pointed[i], lifecycle: r.lifecycle ?? "erased" };
  };
  // rw-claim-actas-trail (F2): a severed event's claim ids are kept only when visible to the D2 subject (fail closed), on top of
  // the T7 masking and derived lifecycle above. V7 integration: runs on rw-trail-doors-scope's maskSevered output (`shown`), never on raw rows
  const kept = await keptTrailClaims(db, shown.flatMap((r) => claimIdsOf(r.context)), claimOwner);
  // rw-own-runs-complete: and a pointer at a hidden run left anywhere in an entry that stays (under any key) reads null. It runs
  // LAST: maskSevered above recognises another person's ref by its value, so the value must still be there when it runs
  const pointers = await hiddenRunPointers(db, who, rows0.map((r) => r.context));
  const keptRows = shown.map((r) => ({ ...r, context: withKeptClaims(r.context, kept) }));
  const pointed = keptRows.map((r) => ({ ...r, context: withoutPointers(r.context, pointers) as Record<string, unknown> }));
  const entries: any[] = rows.map((r, i) => ({ ...seen(r, i), counts_as_evidence: false }));
  // The null world's 'unlinked' event is the NEWEST stored event of its source (written by the settle after the event it follows), so among
  // entries of the same time it comes AFTER them all (the sources-row 'suppressed' entry and the event rows ahead of it). The synthetic
  // entries are appended after the rows and a STABLE sort by time (newest first) keeps every tie in that order.
  entries.push(...[...derived].map(([id, d]) => ({
    kind: "unlinked", source_id: id, tombstone_id: null, state: "current", reason: null, context: { blocking: 0 }, at: d.at, lifecycle: "unlinked",
    counts_as_evidence: false,
  })));
  entries.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  return {
    // rw-hidden-source-reads: the entry of a hidden or erased source names it (title, link) only to an admin; it runs AFTER T7's
    // derived lifecycle (seen() above), so a derived-unlinked entry and the synthetic 'unlinked' entry are reduced like stored ones
    // (a reopen_attempt keeps T7's session_id as seen() left it: null when masked - V6 landing fix 1)
    entries: entries.slice(0, Math.max(limit, 0)).map((e) => {
      const lifecycle = e.lifecycle ?? "erased";
      return reduceIfHidden({ ...e, lifecycle, counts_as_evidence: false }, isHiddenLifecycle(lifecycle), seeHidden,
        ["kind", "source_id", "tombstone_id", "state", "reason", "at", "counts_as_evidence", "lifecycle"], { context: reduceTrailContext(e.kind, e.context) });
    }),
    leads: await leads(db, sourceId, limit, who, claimOwner, seeHidden),
  };
}

function claimIdsOf(ctx: Record<string, unknown> | null): string[] {
  return Array.isArray(ctx?.claims) ? (ctx!.claims as unknown[]).map(String) : [];
}

export async function keptTrailClaims(db: Db, ids: string[], claimOwner: string | null): Promise<Set<string>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Set();
  // $2 NULL (a non-owner) matches no report, so only a shared or mixed claim is kept (the same fail-closed bind as claimVisibleTo)
  const rows = await db.query<{ id: string }>(
    `SELECT c.id::text AS id FROM public.claims c WHERE c.id::text = ANY($1::text[]) AND ${claimVisibleTo("c", "$2")}`, [uniq, claimOwner]);
  return new Set(rows.map((r) => r.id));
}

export function withKeptClaims(ctx: Record<string, unknown>, kept: Set<string>): Record<string, unknown> {
  if (!ctx || !Array.isArray(ctx.claims)) return ctx;
  return { ...ctx, claims: (ctx.claims as unknown[]).filter((id) => kept.has(String(id))) };
}

interface LeadRow {
  id: string;
  origin: string;
  stage: string;
  url: string;
  source_id: string | null;
  lifecycle: string | null;
  url_hidden: boolean;
  found_via: string | null;
  path: unknown;
  score: number | null;
  floor: number | null;
  family: string | null;
  reasons: unknown;
  job_id: string | null;
  at: string;
}

// a uuid as PostgreSQL writes it (lower case, hyphens): the only spelling `id::text` equals
const UUID_TEXT = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const NUM = (e: string) => `CASE WHEN jsonb_typeof(${e}) = 'number' THEN (${e} #>> '{}')::float8 END`;

// The leads (P8a-1): P3a's admission trail entries that are leads or on a found_via path, and P4a's per-source
// events of research sessions (every judged hit). Each branch is bounded by the limit on its own; a job another
// user owns is skipped where it is read (FOREIGN_JOB); an entry whose job row is gone is skipped (fail closed).
// Scoped to a source: entries about it (its id, or its URL's key) and the leads it was found via.
// rw-leads-one-source: no join or IN list compares a uuid column as text. Joined that way, no index could be used and the planner looped
// over 20,000 session events x 20,000 trail entries (past the time limit). The ids of one source are keys of one jsonb object (a lookup
// per event whatever the planner estimates), and an event's entry is read by primary key, only for the events the answer keeps.
// The job rule costs about a millisecond a job (it calls functions), so it must be asked only for the rows the answer can take: each
// branch is ordered newest first BEFORE it is filtered, and `OFFSET 0` keeps the EXISTS a per-row question. Without both, the planner
// answered it for every research job first (2,600 jobs: 1.7 s a branch).
// The CASE is the same rule as NOT (FOREIGN_JOB OR PRIVATE_RUN_OF_OTHER), NULL included: FOREIGN_JOB carries PRIVATE_RESEARCH_OF_OTHER,
// so only the hand-back arm of the second is left to ask. Inside a CASE it is asked in the order written: another person's prompt is found
// by an index before any function is called (as plain ANDs the planner ran the functions first, for every job of a caller who sees few).
export async function leads(db: Db, sourceId: string | null, limit: number, who: Who, claimOwner: string | null = null, seeHidden = false) {
  const admin = adminSeesOwnerless(who);
  const notForeign = (jobCol: string) => `(${jobCol} IS NULL OR EXISTS (SELECT 1 FROM public.research_jobs j
      WHERE j.id = ${jobCol} AND CASE WHEN NOT ${FOREIGN_JOB("j", "$3", "$4", admin)} THEN NOT (${HANDED_BACK_BY_OTHER("j", "$3")}${OR_PRIVATE_WHILE_ACTING("j", who)}) ELSE false END OFFSET 0))`;
  const rows = await bounded(db, (t) =>
    t.query<LeadRow>(
      `WITH scope AS (
         SELECT public.contract_url_key(s.url) AS k FROM public.sources s WHERE s.id = $1::uuid AND s.url IS NOT NULL
         UNION SELECT t.url_key FROM public.source_tombstones t WHERE t.source_id = $1::uuid
       ), vias AS MATERIALIZED (
         SELECT a.found_via AS id FROM public.research_admission_trail a
          WHERE a.found_via IS NOT NULL AND (a.source_id = $1::uuid OR a.url_key IN (SELECT k FROM scope))
       ), wanted AS MATERIALIZED (
         -- scoped: the trail ids a session event of this source can carry, as the keys of one object
         SELECT COALESCE(jsonb_object_agg(x.id, true), '{}'::jsonb) AS ids FROM (
           SELECT a2.id::text AS id FROM public.research_admission_trail a2 WHERE a2.source_id = $1::uuid OR a2.url_key IN (SELECT k FROM scope)
           UNION SELECT v.id::text FROM vias v) x
       ), adm_newest AS MATERIALIZED (
         SELECT a.* FROM public.research_admission_trail a
          WHERE (a.kind IN ('lead', 'lead_path', 'lead_dropped') OR a.found_via IS NOT NULL)
            AND ($1::uuid IS NULL OR a.source_id = $1::uuid OR a.url_key IN (SELECT k FROM scope) OR a.id IN (SELECT id FROM vias))
          ORDER BY a.created_at DESC
       ), adm AS (
         SELECT a.id::text AS id, 'admission'::text AS origin, a.kind AS stage, a.url, a.source_id, a.found_via::text AS found_via,
                a.path, a.score, a.floor, a.family, a.reasons, a.job_id, a.created_at AS at
           FROM adm_newest a
          WHERE ${notForeign("a.job_id")}
          LIMIT $2
       ), ev_newest AS MATERIALIZED (
         SELECT e.id, e.trail, e.payload, e.job_id, e.created_at
           FROM public.research_job_events e
          WHERE e.type = 'source'
            -- scoped: through the admission trail's indexed source id / URL key (a session event carries its entry's id)
            AND ($1::uuid IS NULL OR (SELECT ids FROM wanted) ? (e.trail ->> 'id'))
          ORDER BY e.id DESC
       ), met AS MATERIALIZED (
         SELECT e.* FROM ev_newest e WHERE ${notForeign("e.job_id")} LIMIT $2
       ), ses AS (
         SELECT COALESCE(e.trail ->> 'id', 'event:' || e.id) AS id, 'session'::text AS origin,
                COALESCE(e.trail ->> 'kind', e.payload ->> 'outcome', '') AS stage,
                COALESCE(e.trail ->> 'url', e.payload ->> 'url', '') AS url,
                -- the entry's source, by its primary key; only an id written as the database writes a uuid names an entry (any other is none)
                (SELECT ar.source_id FROM public.research_admission_trail ar
                  WHERE ar.id = CASE WHEN e.trail ->> 'id' ~ '${UUID_TEXT}' THEN (e.trail ->> 'id')::uuid END) AS source_id,
                e.trail ->> 'found_via' AS found_via,
                CASE WHEN jsonb_typeof(e.trail -> 'path') = 'array' THEN e.trail -> 'path' ELSE '[]'::jsonb END AS path,
                ${NUM("e.trail -> 'score'")} AS score, ${NUM("e.trail -> 'floor'")} AS floor, e.trail ->> 'family' AS family,
                e.trail -> 'reasons' AS reasons, e.job_id, e.created_at AS at
           FROM met e
          ORDER BY e.id DESC
       )
       SELECT y.*, CASE WHEN y.source_id IS NOT NULL THEN ${LIFECYCLE_OF("y.source_id")} END AS lifecycle,
              -- rw-hidden-source-reads: the lead's URL is a hidden or erased source's link when a tombstone or a hidden source holds it
              (EXISTS (SELECT 1 FROM public.source_tombstones lt WHERE lt.url_key = public.contract_url_key(y.url))
               OR EXISTS (SELECT 1 FROM public.sources hs WHERE hs.url = y.url AND hs.retraction_committed_at IS NOT NULL)) AS url_hidden
         FROM (SELECT * FROM adm UNION ALL SELECT * FROM ses) y
        ORDER BY y.at DESC, y.origin, y.id LIMIT $2`,
      [sourceId, limit, who.sub, who.key],
    )
  );
  // rw-trail-doors-scope: the lead's source reads the caller's own lifecycle
  const derived = await derivedFor(db, who.sub ? who as Caller : undefined, claimOwner, rows.filter((r) => r.lifecycle === "suppressed").map((r) => r.source_id));
  return rows.map((r) => ({
    id: r.id, origin: r.origin, stage: r.stage,
    url: !seeHidden && (r.url_hidden || (r.source_id && (r.lifecycle === null || isHiddenLifecycle(r.lifecycle)))) ? "" : r.url,
    source_id: r.source_id ?? null,
    lifecycle: r.source_id ? (derived.has(r.source_id.toLowerCase()) ? "unlinked" : r.lifecycle ?? "erased") : null,
    found_via: r.found_via ?? null, path: Array.isArray(r.path) ? r.path : [],
    score: r.score === null || r.score === undefined ? null : Number(r.score),
    floor: r.floor === null || r.floor === undefined ? null : Number(r.floor),
    family: r.family ?? null,
    reasons: Array.isArray(r.reasons) ? (r.reasons as unknown[]).filter((x): x is string => typeof x === "string") : [],
    job_id: r.job_id ?? null, at: new Date(r.at).toISOString(), counts_as_evidence: false,
  }));
}

const UUIDRX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// research-workbench P8a-1 (D5): the lifecycle state of a batch of sources by id and by URL - shared knowledge
// only (sources rows and tombstones). A held source, another user's anything, an unknown id or URL: absent.
// `who` (rw-trail-doors-scope, optional - a backward-compatible argument): the caller; a suppressed source held only by other users' private
// work reads 'unlinked' to a caller whose scoped blocking is 0, by id and by URL alike. Absent = the stored state, as before.
export async function sourceStates(db: Db, ids: string[], urls: string[], who?: Caller, claimOwner: string | null = null, seeHidden = false) {
  const okIds = [...new Set(ids.filter((x) => typeof x === "string" && UUIDRX.test(x)).map((x) => x.toLowerCase()))].slice(0, 200);
  const okUrls = [...new Set(urls.filter((x) => typeof x === "string" && x.length > 0 && x.length < 4096))].slice(0, 200);
  if (!okIds.length && !okUrls.length) return { by_id: {}, by_url: {} };
  // rw-own-runs-complete: an address a hidden run alone recorded for a source does not name it to this caller
  const seenTrail = who ? NOT_OF_HIDDEN_RUN("a.job_id", "$3", "$4", eyesOf(who).acting) : "true";
  const rows = await db.query<{ q: string; by: string; id: string; url: string | null; lifecycle: string; tombstone_id: string | null }>(
    `WITH qi AS (SELECT DISTINCT unnest($1::text[]) AS q),
          qu AS (SELECT q, public.contract_url_key(q) AS k FROM (SELECT DISTINCT unnest($2::text[]) AS q) u)
     SELECT qi.q, 'id' AS by, s.id::text AS id, s.url,
            public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) AS lifecycle, NULL::text AS tombstone_id
       FROM qi JOIN public.sources s ON s.id = qi.q::uuid
     UNION ALL
     SELECT qi.q, 'id', t.source_id::text, t.url, 'erased', t.id::text
       FROM qi JOIN public.source_tombstones t ON t.source_id = qi.q::uuid
      WHERE NOT EXISTS (SELECT 1 FROM public.sources s2 WHERE s2.id = t.source_id)
     UNION ALL
     SELECT qu.q, 'url', t.source_id::text, t.url, 'erased', t.id::text
       FROM qu JOIN public.source_tombstones t ON t.url_key = qu.k
     UNION ALL
     SELECT qu.q, 'url', s.id::text, s.url, public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at), NULL
       FROM qu CROSS JOIN LATERAL (
         -- indexed only: the exact URL (idx_sources_url), or the source the admission trail recorded for the URL's key
         SELECT * FROM public.sources s WHERE s.id IN (
           SELECT s1.id FROM public.sources s1 WHERE s1.url = qu.q
           UNION SELECT a.source_id FROM public.research_admission_trail a WHERE a.url_key = qu.k AND a.source_id IS NOT NULL AND ${seenTrail})
          ORDER BY s.created_at LIMIT 1) s`,
    who ? [okIds, okUrls, who.sub, who.key] : [okIds, okUrls],
  );
  const derived = await derivedFor(db, who, claimOwner, rows.filter((r) => r.lifecycle === "suppressed").map((r) => r.id));
  const by_id: Record<string, { id: string; url: string | null; lifecycle: string; tombstone_id: string | null }> = {};
  const by_url: Record<string, { id: string; url: string | null; lifecycle: string; tombstone_id: string | null }> = {};
  for (const r of rows) {
    // rw-hidden-source-reads: a hidden or erased source's link is an admin's to read (the state stays)
    const v = { id: r.id, url: !seeHidden && isHiddenLifecycle(r.lifecycle) ? null : r.url ?? null, lifecycle: derived.has(r.id) ? "unlinked" : r.lifecycle, tombstone_id: r.tombstone_id ?? null };
    if (r.by === "id") by_id[r.q] = v;
    // a live row wins over a tombstone of the same URL (a lifted, readmitted URL)
    else if (!by_url[r.q] || by_url[r.q].lifecycle === "erased") by_url[r.q] = v;
  }
  return { by_id, by_url };
}

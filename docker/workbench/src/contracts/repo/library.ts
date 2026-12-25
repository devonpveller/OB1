// The shared-library reads behind Home's two library cards (rwr-home round 4). Shared knowledge only: public.claims
// and public.sources hold no per-user rows (a user's own report is filed in research_private_reports, a held source
// in held_sources, and neither is read here). No caller identity is used or needed.
import type { Db } from "../db.ts";
import { claimIdVisibleTo, claimNotPrivate, claimVisibleTo } from "./private_claims.ts";
import { LEAF_ID, LEAF_RX, LIFECYCLE_OF } from "./knowledge.ts";

// D1: a claim filed from a hidden (suppressed / cut-loose) synthesis goes with it - the library never shows it, so no total counts it
export const notHiddenSynthesis = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM public.sources hsy WHERE hsy.id = ${alias}.synthesis_id AND hsy.retraction_committed_at IS NOT NULL)`;

// An active claim that is not contradicted and has exactly ONE distinct active source behind it (an edge that
// states or corroborates, from a source that is not retracted) - the same rule the claims read's `corroborations`
// and `sources[]` express, counted by the server over EVERY claim instead of a page.
export async function waitingClaims(db: Db, limit: number) {
  const rows = await db.query<{ id: string; text: string; created_at: string; total: number | bigint }>(
    `/*limit:scan*/ SELECT c.id, c.text, c.created_at, count(*) OVER () AS total
       FROM public.claims c
      WHERE c.status = 'active' AND NOT c.contradicted
        AND NOT EXISTS (SELECT 1 FROM public.sources hsy WHERE hsy.id = c.synthesis_id AND hsy.retraction_committed_at IS NOT NULL) -- D1: a hidden source's claims go with it, in the library feed too
        AND ${claimNotPrivate("c")} -- a claim drawn from a user's PRIVATE idea report (private-only: no shared synthesis filed it too; private_claims.ts) stays in public.claims (slot 390) but is not library material
        AND (SELECT count(DISTINCT s.id)
               FROM public.claim_sources cs JOIN public.sources s ON s.id = cs.source_id
              WHERE cs.claim_id = c.id AND cs.edge_type IN ('states', 'corroborates')
                AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active') = 1
        AND NOT EXISTS (SELECT 1 FROM public.claim_sources x
                          LEFT JOIN public.claims n ON n.id = x.parent_claim_id
                          LEFT JOIN public.sources xs ON xs.id = x.source_id
                         WHERE x.claim_id = c.id AND x.edge_type = 'contradicts'
                           AND ((n.id IS NOT NULL AND n.status = 'active' AND n.created_at > c.created_at)
                             OR (xs.id IS NOT NULL AND xs.retraction_committed_at IS NULL AND xs.created_at > c.created_at)))
      ORDER BY c.created_at DESC, c.id
      LIMIT $1`,
    [limit],
  );
  // limit >= 1 here, so a page with no rows means the total is zero
  return { total: rows.length ? Number(rows[0].total) : 0, claims: rows.map((r) => ({ id: r.id, text: r.text, created_at: r.created_at })) };
}

export async function recentSources(db: Db, days: number, limit: number) {
  const [src, cl] = await Promise.all([
    db.query<{ id: string; title: string | null; url: string | null; content_type: string; created_at: string; total: number | bigint }>(
      `SELECT s.id, s.title, s.url, s.content_type, s.created_at, count(*) OVER () AS total
         FROM public.sources s
        WHERE s.created_at >= now() - make_interval(days => $1::int)
          AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'
        ORDER BY s.created_at DESC, s.id
        LIMIT $2`,
      [days, limit],
    ),
    db.query<{ n: number | bigint }>(
      `SELECT count(*) AS n FROM public.claims c WHERE c.status = 'active' AND c.created_at >= now() - make_interval(days => $1::int)
          AND ${claimNotPrivate("c")}`,
      [days],
    ),
  ]);
  return {
    days,
    sources_total: src.length ? Number(src[0].total) : 0,
    claims_total: Number(cl[0]?.n ?? 0),
    sources: src.map((r) => ({ id: r.id, title: r.title ?? "", url: r.url, content_type: r.content_type, created_at: r.created_at })),
  };
}

// rwr-ins-api-a (Library > Insights): the shared totals behind "the library in numbers", counts only (the same for every person):
// active sources, active claims that are not a private idea report's, and the claims resting on one source.
export async function libraryTotals(db: Db) {
  const n = async (sql: string) => Number((await db.query<{ n: number | bigint }>(sql, []))[0]?.n ?? 0);
  const [sources, claims, waiting] = await Promise.all([
    n(`/*limit:scan*/ SELECT count(*) AS n FROM public.sources s WHERE public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'`),
    n(`/*limit:scan*/ SELECT count(*) AS n FROM public.claims c WHERE c.status = 'active' AND ${claimNotPrivate("c")} AND ${notHiddenSynthesis("c")}`),
    waitingClaims(db, 1),
  ]);
  return { sources, claims, claims_on_one_source: waiting.total };
}

// rwr-ins-api-a: which of these shared source ids are active (a hidden or retracted one is not): the ids alone, no row is read out
export async function activeSourceIds(db: Db, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const r = await db.query<{ id: string }>(
    `SELECT s.id::text AS id FROM public.sources s WHERE s.id = ANY($1::uuid[]) AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'`, [ids],
  );
  return new Set(r.map((x) => x.id));
}

export interface NewSince {
  new_sources: number | null; new_claims: number | null; contested_claims: number | null; merged_claims: number | null; updated_sources: number | null;
}
const ACTIVE = (a: string) => `public.source_lifecycle_state(${a}.retraction_committed_at, ${a}.unlinked_at) = 'active'`;

// rwr-ins-api-a: is this claim the library's to show THIS caller (shared, or the caller's own private one; not a hidden synthesis's)?
export async function claimShownTo(db: Db, claimId: string, owner: string): Promise<boolean> {
  const r = await db.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM public.claims c WHERE c.id = $1::uuid AND ${claimVisibleTo("c", "$2")} AND ${notHiddenSynthesis("c")}) AS ok`, [claimId, owner],
  );
  return r[0]?.ok === true;
}

// rwr-ins-api-a: what is new in the library around a SCOPE (some sources and some claims) since `since`, as counts. The scope is whatever the
// caller's own topic resolves to: a source, a claim, a document's links, a run's synthesis and claims. EVERY row counted is one the caller may
// see (the claims ledger's rule): a claim through claimVisibleTo(caller) and not a hidden synthesis's; a contradicting or grounding edge only when
// the claim it comes from is visible too (claimIdVisibleTo) and its source is an active shared one. Another person's private claim, held or
// hidden source never moves a count. No text and no id leaves this function.
//   new_sources      other sources that were appended to the scope's claims (states / corroborates edges) after `since`
//   new_claims       claims created after `since` that rest on the scope's sources (null when the scope has no source)
//   contested_claims scope claims that gained a contradicting edge after `since`
//   merged_claims    scope claims that already existed at `since` and had sources appended after: the same claim, grown, not changed
//   updated_sources  sources of the scope (or grounding its claims) that the library holds a newer version of since (source_revisions)
export async function newSinceScope(db: Db, owner: string, scope: { sourceIds: string[]; claimIds: string[] }, since: string): Promise<NewSince> {
  const r = await db.query<{ ns: number; nc: number; cc: number; mc: number; us: number }>(
    `/*limit:scan*/ WITH sc AS (
       SELECT c.id, c.created_at, c.synthesis_id FROM public.claims c
        WHERE (c.id = ANY($2::uuid[]) OR c.synthesis_id = ANY($1::uuid[])
               OR EXISTS (SELECT 1 FROM public.claim_sources g WHERE g.claim_id = c.id AND g.source_id = ANY($1::uuid[]) AND g.edge_type IN ('states', 'corroborates')))
          AND ${claimVisibleTo("c", "$4")} AND ${notHiddenSynthesis("c")}
     ), ed AS (
       SELECT e.claim_id, e.source_id, e.edge_type, sc.created_at AS claim_at
         FROM public.claim_sources e JOIN sc ON sc.id = e.claim_id
        WHERE e.created_at > $3::timestamptz
          AND (e.parent_claim_id IS NULL OR ${claimIdVisibleTo("e.parent_claim_id", "$4")})
          AND (e.source_id IS NULL OR EXISTS (SELECT 1 FROM public.sources s WHERE s.id = e.source_id AND ${ACTIVE("s")}))
     )
     SELECT (SELECT count(DISTINCT ed.source_id) FROM ed WHERE ed.edge_type IN ('states', 'corroborates') AND ed.source_id IS NOT NULL AND ed.source_id <> ALL($1::uuid[]))::int AS ns,
            (SELECT count(*) FROM sc WHERE sc.created_at > $3::timestamptz AND (sc.synthesis_id = ANY($1::uuid[])
                OR EXISTS (SELECT 1 FROM public.claim_sources g WHERE g.claim_id = sc.id AND g.source_id = ANY($1::uuid[]) AND g.edge_type IN ('states', 'corroborates'))))::int AS nc,
            (SELECT count(DISTINCT ed.claim_id) FROM ed WHERE ed.edge_type = 'contradicts')::int AS cc,
            (SELECT count(DISTINCT ed.claim_id) FROM ed WHERE ed.edge_type IN ('states', 'corroborates') AND ed.source_id IS NOT NULL AND ed.claim_at <= $3::timestamptz)::int AS mc,
            (SELECT count(DISTINCT rv.source_id) FROM public.source_revisions rv JOIN public.sources s ON s.id = rv.source_id
              WHERE rv.revision > 1 AND rv.edited_at > $3::timestamptz AND ${ACTIVE("s")}
                AND (rv.source_id = ANY($1::uuid[]) OR rv.source_id IN (SELECT g.source_id FROM public.claim_sources g JOIN sc ON sc.id = g.claim_id WHERE g.source_id IS NOT NULL AND g.edge_type IN ('states', 'corroborates'))))::int AS us`,
    [scope.sourceIds, scope.claimIds, since, owner],
  );
  const x = r[0];
  return { new_sources: x?.ns ?? 0, new_claims: scope.sourceIds.length ? (x?.nc ?? 0) : null, contested_claims: x?.cc ?? 0, merged_claims: x?.mc ?? 0, updated_sources: x?.us ?? 0 };
}

// ── rwr-ins-api-b (Library > Insights, second half). Same rule as newSinceScope above, for the reads that compare topics: EVERY row counted is one
// the caller may see (claimVisibleTo(caller), not a hidden synthesis's; an edge only when the claim it comes from is visible too; a source only
// when it is active). Counts, ids of shared active sources and nothing else leave these functions: no text, no other person's row.
const scopeClaims = (src: string, clm: string, own: string) =>
  `SELECT c.id, c.created_at, c.synthesis_id FROM public.claims c
    WHERE (c.id = ANY(${clm}::uuid[]) OR c.synthesis_id = ANY(${src}::uuid[])
           OR EXISTS (SELECT 1 FROM public.claim_sources g WHERE g.claim_id = c.id AND g.source_id = ANY(${src}::uuid[]) AND g.edge_type IN ('states', 'corroborates')))
      AND ${claimVisibleTo("c", own)} AND ${notHiddenSynthesis("c")}`;
export interface Scope { sourceIds: string[]; claimIds: string[] }

// Edges that joined a source to a claim of the scope (states / corroborates) in [priorFrom, to): `cur` = made at or after curFrom. The source is
// active and is not one of the scope's own. The pairs of topics that new sources connect are worked out from these (logic/insights_b.ts), with
// the scope's whole visible claim set (`claims`).
export async function newConnectingEdges(db: Db, owner: string, scope: Scope, curFrom: string, to: string, priorFrom: string) {
  const [edges, claims] = await Promise.all([
    db.query<{ source_id: string; claim_id: string; cur: boolean }>(
      `/*limit:scan*/ WITH sc AS (${scopeClaims("$1", "$2", "$6")})
       SELECT e.source_id::text AS source_id, e.claim_id::text AS claim_id, (e.created_at >= $3::timestamptz) AS cur
         FROM public.claim_sources e JOIN sc ON sc.id = e.claim_id JOIN public.sources s ON s.id = e.source_id
        WHERE e.edge_type IN ('states', 'corroborates') AND e.created_at >= $5::timestamptz AND e.created_at < $4::timestamptz
          AND ${ACTIVE("s")} AND e.source_id <> ALL($1::uuid[])
          AND (e.parent_claim_id IS NULL OR ${claimIdVisibleTo("e.parent_claim_id", "$6")})
        ORDER BY e.created_at DESC, e.id LIMIT 5000`,
      [scope.sourceIds, scope.claimIds, curFrom, to, priorFrom, owner],
    ),
    // the footprint itself: every claim of the scope the caller may see (a pair is judged on the claims each topic has to itself)
    db.query<{ id: string }>(`/*limit:scan*/ SELECT sc.id::text AS id FROM (${scopeClaims("$1", "$2", "$3")}) sc LIMIT 5000`, [scope.sourceIds, scope.claimIds, owner]),
  ]);
  return { edges: edges.map((r) => ({ source_id: r.source_id, claim_id: r.claim_id, cur: r.cur === true })), claims: claims.map((r) => r.id) };
}

export interface Shifted { overturned_claims: number; updated_sources: number; removed_sources: number; flagged_by_you: number; below_the_bar: number }
// What moved under a scope since `since`, from what exists today (the stored currency states are rwr-shift-states-api's):
//   overturned_claims  scope claims that gained a contradicting edge
//   updated_sources    sources behind the scope that the library holds a newer version of (source_revisions)
//   removed_sources    sources behind the scope that were suppressed or cut loose (hidden: the library says THAT, to everyone, not what they hold)
//   flagged_by_you     the CALLER's own open flags on a source or claim of the scope
//   below_the_bar      the CALLER's own open "below the bar" cleanup proposals on an active source of the scope
// "Behind the scope" = its own sources and the sources on its visible claims' states / corroborates edges.
export async function shiftedScope(db: Db, owner: string, scope: Scope, since: string): Promise<Shifted> {
  const r = await db.query<{ oc: number; us: number; rm: number; fl: number; bb: number }>(
    `/*limit:scan*/ WITH sc AS (${scopeClaims("$1", "$2", "$4")}),
     bh AS (
       SELECT unnest($1::uuid[]) AS id
       UNION SELECT e.source_id FROM public.claim_sources e JOIN sc ON sc.id = e.claim_id
              WHERE e.edge_type IN ('states', 'corroborates') AND e.source_id IS NOT NULL
                AND (e.parent_claim_id IS NULL OR ${claimIdVisibleTo("e.parent_claim_id", "$4")})
     )
     SELECT (SELECT count(DISTINCT e.claim_id) FROM public.claim_sources e JOIN sc ON sc.id = e.claim_id
              WHERE e.edge_type = 'contradicts' AND e.created_at > $3::timestamptz
                AND (e.parent_claim_id IS NULL OR ${claimIdVisibleTo("e.parent_claim_id", "$4")})
                AND (e.source_id IS NULL OR EXISTS (SELECT 1 FROM public.sources s WHERE s.id = e.source_id AND ${ACTIVE("s")})))::int AS oc,
            (SELECT count(DISTINCT rv.source_id) FROM public.source_revisions rv JOIN public.sources s ON s.id = rv.source_id
              WHERE rv.revision > 1 AND rv.edited_at > $3::timestamptz AND ${ACTIVE("s")} AND rv.source_id IN (SELECT id FROM bh))::int AS us,
            (SELECT count(*) FROM public.sources s WHERE s.id IN (SELECT id FROM bh) AND NOT ${ACTIVE("s")}
                AND (s.retraction_committed_at > $3::timestamptz OR s.unlinked_at > $3::timestamptz))::int AS rm,
            (SELECT count(*) FROM public.user_flags f WHERE f.owner_sub = $4 AND f.state = 'open' AND f.created_at > $3::timestamptz
                AND ((f.item_kind = 'source' AND f.item_id IN (SELECT id FROM bh)) OR (f.item_kind = 'claim' AND f.item_id IN (SELECT id FROM sc))))::int AS fl,
            (SELECT count(*) FROM public.cleanup_suggestions q WHERE q.owner_sub = $4 AND q.kind = 'below_the_bar' AND q.state = 'open' AND q.first_seen_at > $3::timestamptz
                AND EXISTS (SELECT 1 FROM jsonb_array_elements(q.subjects) sj
                             WHERE sj ->> 'kind' = 'source' AND (sj ->> 'id') IN (SELECT s.id::text FROM public.sources s WHERE s.id IN (SELECT id FROM bh) AND ${ACTIVE("s")})))::int AS bb`,
    [scope.sourceIds, scope.claimIds, since, owner],
  );
  const x = r[0];
  return { overturned_claims: x?.oc ?? 0, updated_sources: x?.us ?? 0, removed_sources: x?.rm ?? 0, flagged_by_you: x?.fl ?? 0, below_the_bar: x?.bb ?? 0 };
}

// Active sources that ground a claim of the scope but are not the scope's own and are not in `exclude` (what the caller already has): the
// sources NEXT TO one interest, with how many of its claims each also grounds. Shared library only; no event of anyone's is read here.
export async function adjacentSources(db: Db, owner: string, scope: Scope, exclude: string[], limit: number) {
  const r = await db.query<{ source_id: string; shared: number }>(
    `/*limit:scan*/ WITH sc AS (${scopeClaims("$1", "$2", "$3")})
     SELECT e.source_id::text AS source_id, count(DISTINCT e.claim_id)::int AS shared
       FROM public.claim_sources e JOIN sc ON sc.id = e.claim_id JOIN public.sources s ON s.id = e.source_id
      WHERE e.edge_type IN ('states', 'corroborates') AND ${ACTIVE("s")}
        AND e.source_id <> ALL($1::uuid[]) AND e.source_id <> ALL($4::uuid[])
        AND (e.parent_claim_id IS NULL OR ${claimIdVisibleTo("e.parent_claim_id", "$3")})
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT $5`,
    [scope.sourceIds, scope.claimIds, owner, exclude, limit],
  );
  return r.map((x) => ({ source_id: x.source_id, shared: Number(x.shared) }));
}

// rwr-lib-discover: the library's TOPICS - the entity and notebook pages that have source leaf pages linked to them (in either
// direction: the source page links the topic, or the topic page links the source), the ones with the most sources first. This is what
// the Discover map is made of: a page-graph walk from one hub page reaches only an arbitrary 200 neighbours per step
// (knowledge.ts neighbours), which on a library of ~57,000 entity pages is a 0.35% slice with no grouping.
// Shared knowledge only: wiki_pages holds no per-user rows (private pages are refused at the wiki guard; a private source lives in
// inlet_private_sources, never in public.sources), so the answer is the same for every caller. A source's lifecycle is read as the page
// graph reads it (LIFECYCLE_OF): `sources` counts the ACTIVE ones, `not_active` the hidden, cut-loose and erased ones (a count, never a
// title - the same fact neighbours already gives as a node id). Order: sources DESC, then slug, so the page is stable.
// A topic with no ACTIVE source is not returned at all (HAVING; fix round 2, F2): a map of material does not list a topic whose sources are all
// hidden, cut loose or erased, and an entity named only from an erased source is the purge class of problem. `total` counts what is returned.
// rw-discover-topics-speed: the same answer, read in ONE sequential pass over wiki_pages and no random read of it, so a live-size library
// (58k entity pages, 13k source pages) answers in about a second instead of 10-15 s, also on a cold cache (tester attempt 1: the 59k
// slug-index probes of the final join and the 370k unnested links cost most of a cold first call):
//  (1) `pg`: ONE scan of wiki_pages. A source page (its slug a leaf) gives every link; an entity or notebook page gives only its links that
//      start with content/source/ (a jsonpath filter, evaluated inside jsonb_path_query: the other links never become rows), plus ONE row
//      that stands for the page itself (`self` = 1: generate_series(1, 1) beside the jsonpath set in the select list runs in lockstep, so a
//      page with no leaf link still gives one row, target NULL), which carries the title. 'strict' errors on a non-array links value as
//      jsonb_array_elements_text did; `#>> '{}'` is the element's text as jsonb_array_elements_text gave it.
//  (2) `links`: the leaf pairs (an entity page's link must still match the anchored LEAF_RX), de-duplicated and grouped under COLLATE "C"
//      (byte order: the same equality as the deterministic default collation, without the locale-aware compare);
//  (3) the lifecycle is read ONCE PER DISTINCT LEAF (`leaves`) with the very same LIFECYCLE_OF expression, so `sources` / `not_active` keep
//      their meaning; the HAVING and the total are unchanged;
//  (4) the topic pages come from the same scan: each entity or notebook page's `self` row goes into the same grouping as the pairs (one
//      row per slug: it is the primary key), so a topic is kept only when it is such a page (is_page) and takes its title from it - no
//      probe of wiki_pages per topic and no join the planner could turn into a nested loop over a CTE (fix round 1, lab: a join of the
//      grouped topics to `pg` ran past 3 minutes); the ORDER BY compares slugs in the default collation, as the base did.
// The route serves this from a shared in-process list (logic/topics_cache.ts) whose age is bounded; see routes/library.ts.
export const TOPICS_CAP = 300;
export const TOPICS_SQL = `WITH pg AS MATERIALIZED (
         SELECT p.slug COLLATE "C" AS slug, p.page_class, p.title,
                jsonb_path_query(p.links, CASE WHEN p.page_class = 'source' THEN 'strict $[*]'::jsonpath
                                               ELSE 'strict $[*] ? (@ starts with "content/source/")'::jsonpath END) #>> '{}' AS target,
                generate_series(1, 1) AS self
           FROM public.wiki_pages p
          WHERE (p.page_class = 'source' AND p.slug ~ ${LEAF_RX}) OR p.page_class IN ('entity', 'notebook')
       ), links AS MATERIALIZED (
         SELECT DISTINCT (CASE WHEN g.page_class = 'source' THEN g.slug ELSE g.target COLLATE "C" END) AS leaf,
                         (CASE WHEN g.page_class = 'source' THEN g.target COLLATE "C" ELSE g.slug END) AS topic
           FROM pg g
          WHERE g.target IS NOT NULL AND (g.page_class = 'source' OR g.target ~ ${LEAF_RX})
       ), leaves AS MATERIALIZED (
         SELECT d.leaf, ${LIFECYCLE_OF(LEAF_ID("d.leaf"))} AS lc
           FROM (SELECT DISTINCT k.leaf FROM links k) d
       ), per AS (
         SELECT k.topic, v.lc, false AS self, NULL::text AS title, NULL::text AS page_class
           FROM links k JOIN leaves v ON v.leaf = k.leaf
         UNION ALL
         SELECT t.slug, NULL, true, t.title, t.page_class
           FROM pg t WHERE t.self = 1 AND t.page_class IN ('entity', 'notebook')
       ), grouped AS (
         SELECT p.topic AS topic, count(*) FILTER (WHERE p.lc = 'active') AS sources, count(*) FILTER (WHERE NOT p.self AND p.lc IS DISTINCT FROM 'active') AS not_active,
                bool_or(p.self) AS is_page, max(p.title) AS title, max(p.page_class) AS page_class
           FROM per p GROUP BY p.topic
          HAVING count(*) FILTER (WHERE p.lc = 'active') > 0
       )
       SELECT g.topic COLLATE "default" AS slug, g.title, g.page_class, g.sources, g.not_active, count(*) OVER () AS total
         FROM grouped g
        WHERE g.is_page
        ORDER BY g.sources DESC, g.topic COLLATE "default" ASC
        LIMIT $1`;
// The refresh's settings, part of the statement's own transaction (SET LOCAL: never global, and independent of whatever the pooled
// session carries): work_mem for its ~150k-row scan result, ~130k-pair de-duplication and ~60k-topic grouping, so none spills to disk; and
// no JIT - at live size the planner's cost puts this statement past jit_optimize_above_cost, and compiling it with optimisation and
// inlining took 0.7-1.2 s in the lab, more than it saved.
export const TOPICS_LOCAL = [`SET LOCAL work_mem = '32MB'`, `SET LOCAL jit = off`];
export type TopicsAnswer = { total: number; topics: { slug: string; title: string; page_class: string; sources: number; not_active: number }[] };
export async function topics(db: Db, limit: number): Promise<TopicsAnswer> {
  const rows = await db.tx(async (t) => {
    await t.query(`SET LOCAL statement_timeout = 8000`);
    for (const q of TOPICS_LOCAL) await t.query(q);
    return await t.query<{ slug: string; title: string; page_class: string; sources: number | bigint; not_active: number | bigint; total: number | bigint }>(
      TOPICS_SQL,
      [limit],
    );
  });
  return {
    total: rows.length ? Number(rows[0].total) : 0,
    topics: rows.map((r) => ({ slug: r.slug, title: r.title || r.slug.split("/").pop() || r.slug, page_class: r.page_class, sources: Number(r.sources), not_active: Number(r.not_active) })),
  };
}

// rwr-lib-discover-fid: WHEN THINGS JOINED the shared library, for the Library time strip and the Discover map.
// "Joined" is `created_at` of the row: public.sources.created_at and public.claims.created_at are NOT NULL DEFAULT now()
// (init-sources.sql, init-claims.sql), set once when the row is first filed and never rewritten by a revision or an edit - the same
// moment `recentSources` calls "first added" and Home's "New in the library" counts. No column is added.
// Shared knowledge only, the same answer for every caller (no identity is read): public.sources holds no per-user rows (a private
// inlet source lives in inlet_private_sources, a held one in held_sources), and a claim drawn from a person's private idea report
// is left out for EVERYONE, its owner included (claimNotPrivate), so no shared count or date ever carries a private item. A hidden,
// cut-loose or erased source and the claims of a hidden synthesis are left out as in waitingClaims. Days are UTC days.
const SRC_ACTIVE = `public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'`;
// (a shared claim, in each claims read below: active, not of a hidden synthesis, and claimNotPrivate - written out in each statement so the
// ledger of private_claim_reads_test.ts can see the marker test in the statement itself)

// per UTC day, how many active sources and claims joined; `from` and `to` are 'YYYY-MM-DD' (validated by the route), both inclusive
export async function joinedDays(db: Db, from: string, to: string) {
  const [src, cl] = await Promise.all([
    db.query<{ day: string; n: number | bigint }>(
      `/*limit:scan*/ SELECT to_char((s.created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, count(*) AS n
         FROM public.sources s
        WHERE (s.created_at AT TIME ZONE 'UTC')::date BETWEEN $1::date AND $2::date AND ${SRC_ACTIVE}
        GROUP BY 1`,
      [from, to],
    ),
    db.query<{ day: string; n: number | bigint }>(
      `/*limit:scan*/ SELECT to_char((c.created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, count(*) AS n
         FROM public.claims c
        WHERE (c.created_at AT TIME ZONE 'UTC')::date BETWEEN $1::date AND $2::date AND c.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM public.sources hsy WHERE hsy.id = c.synthesis_id AND hsy.retraction_committed_at IS NOT NULL)
          AND ${claimNotPrivate("c")}
        GROUP BY 1`,
      [from, to],
    ),
  ]);
  const by = new Map<string, { day: string; sources: number; claims: number }>();
  for (const r of src) by.set(r.day, { day: r.day, sources: Number(r.n), claims: 0 });
  for (const r of cl) { const x = by.get(r.day) ?? { day: r.day, sources: 0, claims: 0 }; x.claims = Number(r.n); by.set(r.day, x); }
  const days = [...by.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  return { from, to, sources_total: days.reduce((n, d) => n + d.sources, 0), claims_total: days.reduce((n, d) => n + d.claims, 0), days };
}

// the join moment of each id the caller names that is an ACTIVE shared source or an ACTIVE shared claim. An id that is anything else
// (missing, hidden, cut loose, erased, a private claim, somebody's private or held source, not an id at all) is simply not in the
// answer: nothing says why, so no answer tells a missing id from one that is not the caller's to see. `ids` are already lower-case uuids.
export async function joinedOf(db: Db, ids: string[]) {
  if (!ids.length) return { items: [] as { id: string; kind: "source" | "claim"; joined_at: string }[] };
  const [src, cl] = await Promise.all([
    db.query<{ id: string; created_at: string }>(
      `/*limit:scan*/ SELECT s.id, s.created_at FROM public.sources s WHERE s.id = ANY($1::uuid[]) AND ${SRC_ACTIVE}`, [ids]),
    db.query<{ id: string; created_at: string }>(
      `/*limit:scan*/ SELECT c.id, c.created_at FROM public.claims c WHERE c.id = ANY($1::uuid[]) AND c.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM public.sources hsy WHERE hsy.id = c.synthesis_id AND hsy.retraction_committed_at IS NOT NULL)
          AND ${claimNotPrivate("c")}`, [ids]),
  ]);
  const items = [
    ...src.map((r) => ({ id: r.id, kind: "source", joined_at: r.created_at })),
    ...cl.map((r) => ({ id: r.id, kind: "claim", joined_at: r.created_at })),
  ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { items };
}

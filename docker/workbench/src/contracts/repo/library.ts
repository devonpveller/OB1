// The shared-library reads behind Home's two library cards (rwr-home round 4). Shared knowledge only: public.claims
// and public.sources hold no per-user rows (a user's own report is filed in research_private_reports, a held source
// in held_sources, and neither is read here). No caller identity is used or needed.
import type { Db } from "../db.ts";
import { claimNotPrivate } from "./private_claims.ts";
import { LEAF_ID, LEAF_RX, LIFECYCLE_OF } from "./knowledge.ts";

// An active claim that is not contradicted and has exactly ONE distinct active source behind it (an edge that
// states or corroborates, from a source that is not retracted) - the same rule the claims read's `corroborations`
// and `sources[]` express, counted by the server over EVERY claim instead of a page.
export async function waitingClaims(db: Db, limit: number) {
  const rows = await db.query<{ id: string; text: string; created_at: string; total: number | bigint }>(
    `SELECT c.id, c.text, c.created_at, count(*) OVER () AS total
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
export async function topics(db: Db, limit: number) {
  const rows = await db.tx(async (t) => {
    await t.query(`SET LOCAL statement_timeout = 8000`);
    return await t.query<{ slug: string; title: string; page_class: string; sources: number | bigint; not_active: number | bigint; total: number | bigint }>(
      `WITH links AS (
         SELECT s.slug AS leaf, l.target AS topic
           FROM public.wiki_pages s CROSS JOIN LATERAL jsonb_array_elements_text(s.links) AS l(target)
          WHERE s.page_class = 'source'
         UNION
         SELECT l.target AS leaf, e.slug AS topic
           FROM public.wiki_pages e CROSS JOIN LATERAL jsonb_array_elements_text(e.links) AS l(target)
          WHERE e.page_class IN ('entity', 'notebook') AND l.target ~ ${LEAF_RX}
       ), per AS (
         SELECT k.topic, ${LIFECYCLE_OF(LEAF_ID("k.leaf"))} AS lc
           FROM links k
          WHERE k.leaf ~ ${LEAF_RX}
       ), grouped AS (
         SELECT p.topic, count(*) FILTER (WHERE p.lc = 'active') AS sources, count(*) FILTER (WHERE p.lc IS DISTINCT FROM 'active') AS not_active
           FROM per p GROUP BY p.topic
          HAVING count(*) FILTER (WHERE p.lc = 'active') > 0
       )
       SELECT w.slug, w.title, w.page_class, g.sources, g.not_active, count(*) OVER () AS total
         FROM grouped g JOIN public.wiki_pages w ON w.slug = g.topic AND w.page_class IN ('entity', 'notebook')
        ORDER BY g.sources DESC, w.slug ASC
        LIMIT $1`,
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
      `SELECT to_char((s.created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, count(*) AS n
         FROM public.sources s
        WHERE (s.created_at AT TIME ZONE 'UTC')::date BETWEEN $1::date AND $2::date AND ${SRC_ACTIVE}
        GROUP BY 1`,
      [from, to],
    ),
    db.query<{ day: string; n: number | bigint }>(
      `SELECT to_char((c.created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, count(*) AS n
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
      `SELECT s.id, s.created_at FROM public.sources s WHERE s.id = ANY($1::uuid[]) AND ${SRC_ACTIVE}`, [ids]),
    db.query<{ id: string; created_at: string }>(
      `SELECT c.id, c.created_at FROM public.claims c WHERE c.id = ANY($1::uuid[]) AND c.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM public.sources hsy WHERE hsy.id = c.synthesis_id AND hsy.retraction_committed_at IS NOT NULL)
          AND ${claimNotPrivate("c")}`, [ids]),
  ]);
  const items = [
    ...src.map((r) => ({ id: r.id, kind: "source", joined_at: r.created_at })),
    ...cl.map((r) => ({ id: r.id, kind: "claim", joined_at: r.created_at })),
  ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { items };
}

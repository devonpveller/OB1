// The shared-library reads behind Home's two library cards (rwr-home round 4). Shared knowledge only: public.claims
// and public.sources hold no per-user rows (a user's own report is filed in research_private_reports, a held source
// in held_sources, and neither is read here). No caller identity is used or needed.
import type { Db } from "../db.ts";
import { claimNotPrivate } from "./private_claims.ts";

// D1: a claim filed from a hidden (suppressed / cut-loose) synthesis goes with it - the library never shows it, so no total counts it
export const notHiddenSynthesis = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM public.sources hsy WHERE hsy.id = ${alias}.synthesis_id AND hsy.retraction_committed_at IS NOT NULL)`;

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

// rwr-ins-api-a (Library > Insights): the shared totals behind "the library in numbers", counts only (the same for every person):
// active sources, active claims that are not a private idea report's, and the claims resting on one source.
export async function libraryTotals(db: Db) {
  const n = async (sql: string) => Number((await db.query<{ n: number | bigint }>(sql, []))[0]?.n ?? 0);
  const [sources, claims, waiting] = await Promise.all([
    n(`SELECT count(*) AS n FROM public.sources s WHERE public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'`),
    n(`SELECT count(*) AS n FROM public.claims c WHERE c.status = 'active' AND ${claimNotPrivate("c")} AND ${notHiddenSynthesis("c")}`),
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

export interface NewSince { new_sources: number | null; new_claims: number | null; contested_claims: number | null }

// rwr-ins-api-a: what is new in the shared library around ONE thing since the caller last touched it (counts only, no text, no id).
// Only called for a source the caller may open (activeSourceIds) or a claim visible to everyone; anything else answers null.
// source: the claims grounded on it that arrived after `since`, how many of those or older ones gained a contradicting edge after,
//         and how many OTHER sources gained an edge to its claims after.
export async function newSinceSource(db: Db, sourceId: string, since: string): Promise<NewSince | null> {
  const r = await db.query<{ nc: number; cc: number; ns: number; n: number }>(
    `SELECT count(DISTINCT c.id) FILTER (WHERE own.created_at > $2::timestamptz)::int AS nc,
            count(DISTINCT c.id) FILTER (WHERE EXISTS (SELECT 1 FROM public.claim_sources x WHERE x.claim_id = c.id AND x.edge_type = 'contradicts' AND x.created_at > $2::timestamptz))::int AS cc,
            count(DISTINCT o.source_id) FILTER (WHERE o.source_id <> $1::uuid AND o.created_at > $2::timestamptz)::int AS ns,
            count(DISTINCT c.id)::int AS n
       FROM public.claim_sources own JOIN public.claims c ON c.id = own.claim_id
       LEFT JOIN public.claim_sources o ON o.claim_id = c.id
      WHERE own.source_id = $1::uuid AND ${claimNotPrivate("c")} AND ${notHiddenSynthesis("c")}`,
    [sourceId, since],
  );
  return r[0] ? { new_claims: r[0].nc, contested_claims: r[0].cc, new_sources: r[0].ns } : null;
}

// claim: new sources that grounded it after `since`, and contradicting edges after; null when the claim is not the library's to show.
export async function newSinceClaim(db: Db, claimId: string, since: string): Promise<NewSince | null> {
  const r = await db.query<{ ns: number; cc: number }>(
    `SELECT count(DISTINCT e.source_id) FILTER (WHERE e.edge_type IN ('states', 'corroborates') AND e.created_at > $2::timestamptz)::int AS ns,
            count(*) FILTER (WHERE e.edge_type = 'contradicts' AND e.created_at > $2::timestamptz)::int AS cc
       FROM public.claims c LEFT JOIN public.claim_sources e ON e.claim_id = c.id
      WHERE c.id = $1::uuid AND ${claimNotPrivate("c")} AND ${notHiddenSynthesis("c")}
      GROUP BY c.id`,
    [claimId, since],
  );
  return r[0] ? { new_sources: r[0].ns, new_claims: null, contested_claims: r[0].cc } : null;
}

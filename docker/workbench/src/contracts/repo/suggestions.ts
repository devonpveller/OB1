// The cleanup scan (research-workbench redesign, rwr-cleanup-scan): finds duplicates, orphans, dead links, weak sources and empty topics
// and PROPOSES a cleanup for each. It never applies one: every statement this file sends is a SELECT, or an INSERT / UPDATE of
// public.cleanup_suggestions (init-cleanup-suggestions.sql, slot 802) and nothing else; there is no DELETE, and no function here is
// handed a way to write a source, claim, topic, trail or dismissal (suggestions_test.ts holds every statement to that).
//
// WHO SEES WHAT (07-MULTI-USER). A scan runs FOR one person (`who`, the identity seam's subject) and reads only what that person may
// read, by the rules the cleanup doors already apply (rw-cleanup-doors-scope, rw-private-claim-reads, slot 794's "only me" items):
//   * sources are shared; the connections counted for one are the caller's SCOPED view (FOREIGN_CONNECTION, repo/cleanup.ts): another
//     person's private document, report, claim edge or lead changes nothing in what this scan sees, so a scan agrees with the cleanup
//     doors and tells nothing about anyone else's work. (The erase WRITE gates stay global; applying a suggestion is rwr-cleanup-actions.)
//   * a hidden (suppressed, cut loose or erased) source is never a subject; its claims go with it (CLAIM_OF_HIDDEN_SYNTHESIS).
//   * a claim is read through claimVisibleTo: another person's private-report claim is not there, the caller's own is.
//   * the caller's own "only me" Library items are scanned for duplicates (their own, against their own and the shared sources) and
//     are NEVER sent anywhere: the dead-link and re-score passes read shared sources only.
//   * every row is written with owner_sub = the caller and read back only by it; another person's row is not selected, counted or
//     updated. A stored suggestion is re-checked on every read (liveSql): a subject that has since been hidden or removed drops out.
// Network and models, each through its one door: a link is checked ONLY through the search gate (deps.gateFetch; there is no direct mode
// and no other import of a fetch in this file), a claim without a stored vector is embedded in memory with the workbench's OWN key
// (deps.privateEmbed; never deps.embed, whose fallback is another consumer's key) and the vector is never stored, a source is re-scored
// by the D15 scorer (deps.scorer). Anything unconfigured is skipped by name and the scan goes on.
import type { Db } from "../db.ts";
import { kindDefs } from "../logic/dependence.ts";
import { fullCounts, tallyCounts } from "../logic/cleanup.ts";
import {
  checkStep, DEAD_LINK_FAILS, GRACE_DAYS, type LinkCheck, NEAR_DUP_DISTANCE, normaliseUrl, pairKey, previewText, groupDuplicates, type DupItem,
} from "../logic/suggestions.ts";
import type { AdmissionScorer } from "../logic/reopen.ts";
import type { GateFetch } from "../../fetch-gate/client.ts";
import { GATE_LOOKUP_REASON, GateRefusal, GateUnavailable } from "../../fetch-gate/client.ts";
import { eyesOf, HIDDEN_EVENTS_CTE, HIDDEN_RUN_SETS_CTE } from "../../documents/ownership.ts";
import { claimIdVisibleTo, claimNotPrivate, claimVisibleTo } from "./private_claims.ts";
import { type Caller, FOREIGN_CONNECTION } from "./derived_unlinked.ts";
import { CLAIM_OF_HIDDEN_SYNTHESIS } from "../logic/hidden.ts";
import type { RegistryReader } from "../registry.ts";
import { Forbidden } from "./lifecycle.ts";
// a pgvector literal (util/embed.ts has the same one, but that module reads config.ts at import, which this module graph must not)
const toVector = (v: number[]) => `[${v.join(",")}]`;

export const KINDS = ["duplicate_source", "near_duplicate_claim", "orphan_source", "dead_link", "below_the_bar", "empty_topic"] as const;
export type Kind = typeof KINDS[number];
// the connection kinds that mean "something uses this source" (the rest - chunks, entity groundings, the trail - are bookkeeping every source has)
const USE_KINDS = ["claim_edge", "citing_page", "document_link", "reference_record", "report_session", "report_citation", "found_via_lead"];

export const SCAN_LIMITS = {
  sources: 20000,       // sources read for the duplicate pass
  orphanCandidates: 2000,
  claims: 1500,         // newest visible claims whose neighbours are looked up
  embedMissing: 30,     // claims with no stored vector embedded in memory per scan
  linkChecks: 25,       // gate calls per scan
  linkConcurrency: 4,
  rescores: 10,         // scorer calls per scan
  topics: 2000,
  nearDupDistance: NEAR_DUP_DISTANCE, // NEAR_DUP_DISTANCE (env) replaces it; the bad-value rule is limitsFromEnv
};
export type ScanLimits = typeof SCAN_LIMITS;

export interface ScanDeps {
  db: Db;
  registry: RegistryReader;
  gateFetch?: GateFetch | null;
  privateEmbed?: ((text: string) => Promise<number[]>) | null;
  scorer?: AdmissionScorer | null;
  now?: () => number;
  limits?: Partial<ScanLimits>;
}

export interface ScanSummary {
  scanned_at: string;
  created: Record<string, number>;
  kept: number;
  resolved: number;
  watching: number;
  skipped: string[];
}

interface Draft {
  kind: Kind;
  key: string;
  state: "open" | "watching";
  subjects: { kind: string; id: string }[];
  has_private: boolean;
  preview: Record<string, unknown>;
  dependence: Record<string, unknown>;
  evidence: Record<string, unknown>;
}

// "live": a shared source that is not hidden, cut loose, erased, a synthesis or purged
const LIVE = (s: string) =>
  `public.source_lifecycle_state(${s}.retraction_committed_at, ${s}.unlinked_at) = 'active' AND ${s}.content_type <> 'research_synthesis' ` +
  `AND NOT coalesce((${s}.metadata ->> 'purged')::boolean, false)`;
const CLAIM_LIVE = (c: string) => `${c}.status = 'active' AND NOT ${CLAIM_OF_HIDDEN_SYNTHESIS(c)}`;
const missing = (e: unknown) => {
  const code = (e as { fields?: { code?: string } }).fields?.code;
  return code === "42P01" || code === "42501" || code === "42883";
};

// The caller's scoped connection counts of each source: the ONE query shape of the cleanup listing (repo/cleanup.ts listSources).
export async function scopedCounts(db: Db, who: Caller, claimOwner: string | null, ids: string[]): Promise<Map<string, Record<string, number>>> {
  const out = new Map<string, Record<string, number>>();
  const want = [...new Set(ids)];
  if (!want.length) return out;
  const eyes = eyesOf(who);
  const rows = await db.query<{ id: string; counts: Record<string, number> | null }>(
    `/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$2", "$3", eyes)},
     ${HIDDEN_EVENTS_CTE("$2", "$3", eyes.acting, "ev_te.source_id = ANY($1::uuid[])")}
     SELECT s.id::text AS id,
            COALESCE((SELECT jsonb_object_agg(x.kind, x.n)
                        FROM (SELECT d.kind, count(*)::int AS n FROM public.source_dependence(s.id) d
                               WHERE NOT ${FOREIGN_CONNECTION("d", "$2", "$3", "$4", eyes)} GROUP BY d.kind) x), '{}'::jsonb) AS counts
       FROM public.sources s WHERE s.id = ANY($1::uuid[])`,
    [want, who.sub, who.key, claimOwner],
  );
  for (const r of rows) out.set(r.id, r.counts ?? {});
  return out;
}

async function dependenceOf(deps: ScanDeps, counts: Record<string, number>): Promise<Record<string, unknown>> {
  const defs = kindDefs(await deps.registry.entries("dependence_kinds"));
  const t = tallyCounts(fullCounts(counts), defs);
  return { counts: t.counts, blocking: t.blocking, severable: t.severable, total: t.total };
}
const sumCounts = (list: Record<string, number>[]) => {
  const o: Record<string, number> = {};
  for (const c of list) for (const [k, n] of Object.entries(c)) o[k] = (o[k] ?? 0) + n;
  return o;
};

// ── the only writes ───────────────────────────────────────────────────────────────────────────
async function put(db: Db, who: Caller, d: Draft): Promise<boolean> {
  const r = await db.query<{ inserted: boolean }>(
    `INSERT INTO public.cleanup_suggestions (owner_sub, kind, key, state, subjects, has_private, preview, dependence, evidence)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8::jsonb, $9::jsonb)
     ON CONFLICT (owner_sub, kind, key) WHERE state IN ('open', 'watching')
     DO UPDATE SET last_seen_at = now(), state = EXCLUDED.state, subjects = EXCLUDED.subjects, has_private = EXCLUDED.has_private,
                   preview = EXCLUDED.preview, dependence = EXCLUDED.dependence, evidence = EXCLUDED.evidence
     RETURNING (xmax = 0) AS inserted`,
    [who.sub, d.kind, d.key, d.state, JSON.stringify(d.subjects), d.has_private, JSON.stringify(d.preview), JSON.stringify(d.dependence), JSON.stringify(d.evidence)],
  );
  return r[0]?.inserted === true;
}
// open / watching rows of one kind that this complete pass did not find again no longer hold
async function resolveMissing(db: Db, who: Caller, kind: Kind, found: string[]): Promise<number> {
  const r = await db.query<{ id: string }>(
    `UPDATE public.cleanup_suggestions SET state = 'resolved', resolved_at = now()
      WHERE owner_sub = $1 AND kind = $2 AND state IN ('open', 'watching') AND NOT (key = ANY($3::text[])) RETURNING id::text AS id`,
    [who.sub, kind, found],
  );
  return r.length;
}
async function resolveKey(db: Db, who: Caller, kind: Kind, key: string): Promise<number> {
  const r = await db.query<{ id: string }>(
    `UPDATE public.cleanup_suggestions SET state = 'resolved', resolved_at = now()
      WHERE owner_sub = $1 AND kind = $2 AND key = $3 AND state IN ('open', 'watching') RETURNING id::text AS id`,
    [who.sub, kind, key],
  );
  return r.length;
}

// ── the scan ──────────────────────────────────────────────────────────────────────────────────
// one scan per person at a time (the nightly job and "Scan again" share it): null when one is already running for that subject
const running = new Set<string>();
export async function scanOnce<T>(sub: string, fn: () => Promise<T>): Promise<T | null> {
  if (running.has(sub)) return null;
  running.add(sub);
  try {
    return await fn();
  } finally {
    running.delete(sub);
  }
}

// ACTING AS ANOTHER PERSON (impersonating admin, on-behalf caller): decision D2 (identity/private_view.ts) and saved.ts ownerFor say such a
// caller is not the owner of the person's private things, and the operator decided (12-06) that act-as never opens a person's private material.
// A scan reads that material (the person's "only me" items, private-report claims, scoped counts) and writes rows derived from it, and a stored
// row's counts and previews were derived from it too. So while acting as another person: no scan runs (ActingAsAnother, a 403 at the route),
// nothing is listed (an empty answer) and nothing is served by id (the same not-found). The person's own scan and list are untouched.
export const actsAsSelf = (who: Caller & { actor?: string }): boolean => !who.impersonating && (who.actor === undefined || who.actor === who.sub);
export class ActingAsAnother extends Forbidden {
  constructor() {
    super("not available while acting as another person");
  }
}

export async function runScan(deps: ScanDeps, who: Caller, claimOwner: string | null): Promise<ScanSummary> {
  if (!actsAsSelf(who)) throw new ActingAsAnother();
  const lim = { ...SCAN_LIMITS, ...(deps.limits ?? {}) };
  const now = deps.now ?? Date.now;
  const sum: ScanSummary = { scanned_at: new Date(now()).toISOString(), created: Object.fromEntries(KINDS.map((k) => [k, 0])), kept: 0, resolved: 0, watching: 0, skipped: [] };
  const record = async (d: Draft) => {
    const fresh = await put(deps.db, who, d);
    if (d.state === "watching") sum.watching++;
    else if (fresh) sum.created[d.kind]++;
    else sum.kept++;
  };
  const skip = (why: string) => {
    if (!sum.skipped.includes(why)) sum.skipped.push(why);
  };
  await duplicates(deps, who, claimOwner, lim, record, sum, skip);
  await nearDuplicateClaims(deps, who, claimOwner, lim, record, skip);
  await orphans(deps, who, claimOwner, lim, record, sum);
  await deadLinks(deps, who, claimOwner, lim, record, sum, skip, now());
  await belowTheBar(deps, who, claimOwner, lim, record, sum, skip, now());
  await emptyTopics(deps, who, claimOwner, lim, record, sum);
  return sum;
}

type Rec = (d: Draft) => Promise<void>;

async function duplicates(deps: ScanDeps, who: Caller, claimOwner: string | null, lim: ScanLimits, record: Rec, sum: ScanSummary, skip: (s: string) => void) {
  const { db } = deps;
  const shared = await db.query<{ id: string; title: string | null; url: string | null; hash: string | null; at: string }>(
    `/*limit:scan*/ SELECT s.id::text AS id, s.title, s.url, CASE WHEN length(s.content) >= 80 THEN md5(s.content) END AS hash, to_jsonb(s.created_at) #>> '{}' AS at
       FROM public.sources s WHERE ${LIVE("s")} AND (s.url IS NOT NULL OR length(s.content) >= 80)
      ORDER BY s.created_at DESC, s.id LIMIT $1`,
    [lim.sources],
  );
  let priv: { id: string; title: string | null; url: string | null; hash: string | null; at: string }[] = [];
  try {
    priv = await db.query(
      `SELECT p.id::text AS id, p.title, p.url, p.content_hash AS hash, to_jsonb(p.created_at) #>> '{}' AS at
         FROM public.library_private_items p WHERE p.owner_sub = $1 ORDER BY p.created_at DESC, p.id LIMIT $2`,
      [who.sub, lim.sources],
    );
  } catch (e) {
    if (!missing(e)) throw e;
    skip("private_items_unavailable");
  }
  const kindOf = new Map<string, "source" | "private_item">();
  const info = new Map<string, { title: string | null; url: string | null }>();
  const items: DupItem[] = [];
  for (const r of shared) {
    kindOf.set(r.id, "source");
    info.set(r.id, r);
    items.push({ id: r.id, url: r.url, hash: r.hash, at: r.at });
  }
  for (const r of priv) {
    kindOf.set(r.id, "private_item");
    info.set(r.id, r);
    items.push({ id: r.id, url: r.url, hash: r.hash, at: r.at });
  }
  const groups = groupDuplicates(items);
  const counts = await scopedCounts(db, who, claimOwner, groups.flatMap((g) => g.members).filter((m) => kindOf.get(m.id) === "source").map((m) => m.id));
  for (const g of groups) {
    const members = g.members.slice(0, 8);
    const memberCounts = g.members.filter((m) => kindOf.get(m.id) === "source").map((m) => counts.get(m.id) ?? {});
    await record({
      kind: "duplicate_source", key: g.key, state: "open",
      subjects: g.members.map((m) => ({ kind: kindOf.get(m.id)!, id: m.id })),
      has_private: g.members.some((m) => kindOf.get(m.id) === "private_item"),
      preview: {
        text: previewText(info.get(g.keeper)?.title || info.get(g.keeper)?.url || "", 160), keeper: g.keeper, why: g.why, total: g.members.length,
        members: members.map((m) => ({
          kind: kindOf.get(m.id), id: m.id, title: previewText(info.get(m.id)?.title ?? "", 160), url: info.get(m.id)?.url ? previewText(info.get(m.id)!.url, 300) : null,
        })),
      },
      dependence: await dependenceOf(deps, sumCounts(memberCounts)),
      evidence: { why: g.why, address: normaliseUrl(info.get(g.keeper)?.url ?? null) },
    });
  }
  // a complete pass only: a pass cut short by the limit cannot say that something is gone
  if (shared.length < lim.sources && priv.length < lim.sources) sum.resolved += await resolveMissing(db, who, "duplicate_source", groups.map((g) => g.key));
}

interface ClaimRow { id: string; text: string; is_private: boolean }
interface PairRow { a_id: string; b_id: string; dist: number; shared: number }

async function nearDuplicateClaims(deps: ScanDeps, _who: Caller, claimOwner: string | null, lim: ScanLimits, record: Rec, skip: (s: string) => void) {
  const { db } = deps;
  const seen = new Map<string, PairRow>();
  const SHARED_SOURCES = (a: string, b: string) =>
    `(SELECT count(DISTINCT x.source_id)::int FROM public.claim_sources x JOIN public.claim_sources y ON y.source_id = x.source_id
       JOIN public.sources ss ON ss.id = x.source_id
      WHERE x.claim_id = ${a} AND y.claim_id = ${b} AND x.edge_type IN ('states', 'corroborates') AND y.edge_type IN ('states', 'corroborates')
        AND public.source_lifecycle_state(ss.retraction_committed_at, ss.unlinked_at) = 'active')`;
  const NO_CONTRADICTION = (a: string, b: string) =>
    `NOT EXISTS (SELECT 1 FROM public.claim_sources z WHERE z.edge_type = 'contradicts' AND ((z.claim_id = ${a} AND z.parent_claim_id = ${b}) OR (z.claim_id = ${b} AND z.parent_claim_id = ${a})))`;
  // stored vectors: the nearest visible neighbours of the newest visible claims
  const stored = await db.query<PairRow>(
    `/*limit:scan*/ WITH base AS (
       SELECT c.id, c.embedding FROM public.claims c
        WHERE c.embedding IS NOT NULL AND ${CLAIM_LIVE("c")} AND ${claimVisibleTo("c", "$2")} ORDER BY c.created_at DESC, c.id LIMIT $1)
     SELECT a.id::text AS a_id, n.id::text AS b_id, (a.embedding <=> n.embedding)::float8 AS dist, ${SHARED_SOURCES("a.id", "n.id")} AS shared
       FROM base a
       CROSS JOIN LATERAL (SELECT c2.id, c2.embedding FROM public.claims c2
                            WHERE c2.id <> a.id AND c2.embedding IS NOT NULL AND ${CLAIM_LIVE("c2")} AND ${claimVisibleTo("c2", "$2")}
                            ORDER BY c2.embedding <=> a.embedding LIMIT 3) n
      WHERE (a.embedding <=> n.embedding) < $3 AND ${NO_CONTRADICTION("a.id", "n.id")}`,
    [lim.claims, claimOwner, lim.nearDupDistance],
  );
  for (const p of stored) if (p.shared > 0) seen.set(pairKey(p.a_id, p.b_id), p);
  // claims with no stored vector: embedded IN MEMORY with the workbench's own key (never stored, never the shared fallback key)
  const unembedded = await db.query<{ id: string; text: string }>(
    `SELECT c.id::text AS id, c.text FROM public.claims c WHERE c.embedding IS NULL AND ${CLAIM_LIVE("c")} AND ${claimVisibleTo("c", "$2")} ORDER BY c.created_at DESC, c.id LIMIT $1`,
    [lim.embedMissing, claimOwner],
  );
  if (unembedded.length) {
    if (!deps.privateEmbed) skip("embedding_unavailable");
    else {
      for (const c of unembedded) {
        let v: number[];
        try {
          v = await deps.privateEmbed(c.text);
        } catch {
          skip("embedding_unavailable");
          break;
        }
        if (!Array.isArray(v) || !v.length) continue;
        const ns = await db.query<PairRow>(
          `/*limit:scan*/ SELECT $1::uuid::text AS a_id, n.id::text AS b_id, (n.embedding <=> $2::vector)::float8 AS dist, ${SHARED_SOURCES("$1::uuid", "n.id")} AS shared
             FROM (SELECT c2.id, c2.embedding FROM public.claims c2
                    WHERE c2.id <> $1::uuid AND c2.embedding IS NOT NULL AND ${CLAIM_LIVE("c2")} AND ${claimVisibleTo("c2", "$3")}
                    ORDER BY c2.embedding <=> $2::vector LIMIT 3) n
            WHERE (n.embedding <=> $2::vector) < $4 AND ${NO_CONTRADICTION("$1::uuid", "n.id")}`,
          [c.id, toVector(v), claimOwner, lim.nearDupDistance],
        );
        for (const p of ns) if (p.shared > 0) seen.set(pairKey(p.a_id, p.b_id), p);
      }
    }
  }
  const ids = [...new Set([...seen.values()].flatMap((p) => [p.a_id, p.b_id]))];
  const rows = ids.length
    ? await db.query<ClaimRow & { edges: number }>(
      `SELECT c.id::text AS id, left(c.text, 400) AS text, NOT (${claimNotPrivate("c")}) AS is_private,
              (SELECT count(*)::int FROM public.claim_sources e LEFT JOIN public.sources es ON es.id = e.source_id
                WHERE e.claim_id = c.id AND ${claimIdVisibleTo("e.parent_claim_id", "$2")}
                  AND (es.id IS NULL OR public.source_lifecycle_state(es.retraction_committed_at, es.unlinked_at) = 'active')) AS edges
         FROM public.claims c WHERE c.id = ANY($1::uuid[])`,
      [ids, claimOwner],
    )
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [key, p] of seen) {
    const a = byId.get(p.a_id), b = byId.get(p.b_id);
    if (!a || !b) continue;
    const [first, second] = p.a_id < p.b_id ? [a, b] : [b, a];
    const defs = await dependenceOf(deps, { claim_edge: first.edges + second.edges });
    await record({
      kind: "near_duplicate_claim", key, state: "open",
      subjects: [{ kind: "claim", id: first.id }, { kind: "claim", id: second.id }],
      has_private: first.is_private || second.is_private,
      preview: { text: previewText(first.text, 200), claims: [first, second].map((c) => ({ id: c.id, text: previewText(c.text, 200) })) },
      dependence: defs,
      evidence: { distance: Math.round(p.dist * 1e6) / 1e6, threshold: lim.nearDupDistance, shared_sources: p.shared },
    });
  }
  // the neighbour search is bounded (newest claims), so absence is not proof: a pair drops out only when one of its claims is gone or hidden, on read (liveSql)
}

async function orphans(deps: ScanDeps, who: Caller, claimOwner: string | null, lim: ScanLimits, record: Rec, sum: ScanSummary) {
  const { db } = deps;
  const cand = await db.query<{ id: string; title: string | null; url: string | null; content_type: string }>(
    `/*limit:scan*/ SELECT s.id::text AS id, s.title, s.url, s.content_type FROM public.sources s
      WHERE ${LIVE("s")} AND s.created_at < now() - make_interval(days => $3::int)
        AND NOT EXISTS (SELECT 1 FROM public.claim_sources cs WHERE cs.source_id = s.id AND ${claimIdVisibleTo("cs.claim_id", "$2")})
        AND NOT EXISTS (SELECT 1 FROM public.podcast_presenter_grounding g JOIN public.podcast_presenters pp ON pp.id = g.presenter_id
                         WHERE g.kind = 'source' AND g.ref = s.id::text AND (g.owner_sub = $1 OR pp.shared))
      ORDER BY s.created_at, s.id LIMIT $4`,
    [who.sub, claimOwner, GRACE_DAYS, lim.orphanCandidates],
  );
  const counts = await scopedCounts(db, who, claimOwner, cand.map((c) => c.id));
  const keys: string[] = [];
  for (const c of cand) {
    const cn = counts.get(c.id) ?? {};
    if (USE_KINDS.some((k) => (cn[k] ?? 0) > 0)) continue;
    const key = `orphan:${c.id}`;
    keys.push(key);
    await record({
      kind: "orphan_source", key, state: "open", subjects: [{ kind: "source", id: c.id }], has_private: false,
      preview: { text: previewText(c.title || c.url || "", 160), title: previewText(c.title ?? "", 160), url: c.url ? previewText(c.url, 300) : null, content_type: c.content_type },
      dependence: await dependenceOf(deps, cn),
      evidence: { grace_days: GRACE_DAYS },
    });
  }
  if (cand.length < lim.orphanCandidates) sum.resolved += await resolveMissing(db, who, "orphan_source", keys);
}

const DEAD = (id: string) => `dead:${id}`;
const BAR = (id: string) => `bar:${id}`;
const idOfKey = (key: string) => key.slice(key.indexOf(":") + 1);

async function deadLinks(deps: ScanDeps, who: Caller, claimOwner: string | null, lim: ScanLimits, record: Rec, sum: ScanSummary, skip: (s: string) => void, nowMs: number) {
  const { db } = deps;
  if (!deps.gateFetch) return void skip("gate_unavailable");
  const open = await db.query<{ key: string; state: string; evidence: { checks?: LinkCheck[] } }>(
    `SELECT key, state, evidence FROM public.cleanup_suggestions WHERE owner_sub = $1 AND kind = 'dead_link' AND state IN ('open', 'watching')
      ORDER BY (state = 'watching') DESC, last_seen_at LIMIT $2`,
    [who.sub, lim.linkChecks],
  );
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const slice = await db.query<{ id: string }>(
    `/*limit:scan*/ SELECT s.id::text AS id FROM public.sources s
      WHERE ${LIVE("s")} AND s.url ~* '^https?://' AND s.content_type NOT IN ('manual', 'podcast_transcript')
      ORDER BY md5(s.id::text || $1) LIMIT $2`,
    [day, Math.max(0, lim.linkChecks - open.length)],
  );
  const want = [...new Set([...open.map((o) => idOfKey(o.key)), ...slice.map((s) => s.id)])];
  const srcs = want.length
    ? await db.query<{ id: string; url: string; title: string | null }>(
      `SELECT s.id::text AS id, s.url, s.title FROM public.sources s WHERE s.id = ANY($1::uuid[]) AND ${LIVE("s")} AND s.url ~* '^https?://'`, [want],
    )
    : [];
  const live = new Map(srcs.map((s) => [s.id, s]));
  // a row whose source is gone or hidden no longer holds
  for (const o of open) if (!live.has(idOfKey(o.key))) sum.resolved += await resolveKey(db, who, "dead_link", o.key);
  const prev = new Map(open.map((o) => [idOfKey(o.key), o.evidence?.checks ?? []]));
  const todo = want.filter((id) => live.has(id));
  const counts = await scopedCounts(db, who, claimOwner, todo);
  let stop = false;
  const one = async (id: string) => {
    if (stop) return;
    const s = live.get(id)!;
    let result: { ok: true } | { ok: false; reason: string } | null;
    try {
      await deps.gateFetch!(s.url);
      result = { ok: true };
    } catch (e) {
      if (e instanceof GateUnavailable) {
        stop = true;
        return skip("gate_unavailable");
      }
      // an error answer (network, HTTP error status) is a dead link; a refusal or a withheld page says the page is there
      // anything else gives no verdict: the check is left for the next scan
      // rw-link-lookup-repair: "the name could not be looked up" is the gate's own trouble, not a dead page: no verdict
      result = e instanceof GateRefusal && e.status === "error" && e.reason !== GATE_LOOKUP_REASON ? { ok: false, reason: e.reason } : null;
    }
    if (!result) return;
    const step = checkStep(prev.get(id) ?? [], nowMs, result);
    if (step.state === "resolved") {
      if (prev.has(id)) sum.resolved += await resolveKey(db, who, "dead_link", DEAD(id));
      return;
    }
    await record({
      kind: "dead_link", key: DEAD(id), state: step.state, subjects: [{ kind: "source", id }], has_private: false,
      preview: { text: previewText(s.title || s.url, 160), title: previewText(s.title ?? "", 160), url: previewText(s.url, 300) },
      dependence: await dependenceOf(deps, counts.get(id) ?? {}),
      evidence: { checks: step.checks, failed: step.checks.length, needed: DEAD_LINK_FAILS },
    });
  };
  for (let i = 0; i < todo.length && !stop; i += lim.linkConcurrency) await Promise.all(todo.slice(i, i + lim.linkConcurrency).map(one));
}

async function belowTheBar(deps: ScanDeps, who: Caller, claimOwner: string | null, lim: ScanLimits, record: Rec, sum: ScanSummary, skip: (s: string) => void, nowMs: number) {
  const { db } = deps;
  if (!deps.scorer) return void skip("scorer_unavailable");
  const open = await db.query<{ key: string }>(
    `SELECT key FROM public.cleanup_suggestions WHERE owner_sub = $1 AND kind = 'below_the_bar' AND state = 'open' ORDER BY last_seen_at LIMIT $2`, [who.sub, lim.rescores],
  );
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const slice = await db.query<{ id: string }>(
    `/*limit:scan*/ SELECT s.id::text AS id FROM public.sources s WHERE ${LIVE("s")} AND s.url ~* '^https?://' AND length(s.content) >= 80
      ORDER BY md5(s.id::text || $1) LIMIT $2`,
    [day, Math.max(0, lim.rescores - open.length)],
  );
  const want = [...new Set([...open.map((o) => idOfKey(o.key)), ...slice.map((s) => s.id)])];
  const srcs = want.length
    ? await db.query<{ id: string; url: string; title: string | null; content: string; content_type: string }>(
      `SELECT s.id::text AS id, s.url, s.title, left(s.content, 6000) AS content, s.content_type FROM public.sources s
        WHERE s.id = ANY($1::uuid[]) AND ${LIVE("s")} AND s.url ~* '^https?://'`, [want],
    )
    : [];
  const live = new Map(srcs.map((s) => [s.id, s]));
  for (const o of open) if (!live.has(idOfKey(o.key))) sum.resolved += await resolveKey(db, who, "below_the_bar", o.key);
  const counts = await scopedCounts(db, who, claimOwner, srcs.map((s) => s.id));
  for (const s of srcs) {
    let r;
    try {
      r = await deps.scorer.score({ url: s.url, title: s.title ?? "", content: s.content, content_type: s.content_type });
    } catch {
      return void skip("scorer_unavailable");
    }
    if (!r.available || r.value === null || r.floor === null) return void skip("scorer_unavailable");
    if (r.value < r.floor) {
      await record({
        kind: "below_the_bar", key: BAR(s.id), state: "open", subjects: [{ kind: "source", id: s.id }], has_private: false,
        preview: { text: previewText(s.title || s.url, 160), title: previewText(s.title ?? "", 160), url: previewText(s.url, 300) },
        dependence: await dependenceOf(deps, counts.get(s.id) ?? {}),
        evidence: { value: r.value, floor: r.floor, version: r.version },
      });
    } else if (open.some((o) => o.key === BAR(s.id))) sum.resolved += await resolveKey(db, who, "below_the_bar", BAR(s.id));
  }
}

async function emptyTopics(deps: ScanDeps, who: Caller, claimOwner: string | null, lim: ScanLimits, record: Rec, sum: ScanSummary) {
  const { db } = deps;
  const rows = await db.query<{ id: string; name: string; description: string | null }>(
    `/*limit:scan*/ SELECT t.id::text AS id, t.name, t.description FROM public.threads t
      WHERE t.status = 'active' AND t.created_at < now() - make_interval(days => $2::int) AND t.updated_at < now() - make_interval(days => $2::int)
        AND NOT EXISTS (SELECT 1 FROM public.claims c WHERE c.thread_id = t.id AND ${CLAIM_LIVE("c")} AND ${claimVisibleTo("c", "$1")})
        AND NOT EXISTS (SELECT 1 FROM public.thread_sources ts JOIN public.sources s ON s.id = ts.source_id WHERE ts.thread_id = t.id AND ${LIVE("s")})
        AND NOT EXISTS (SELECT 1 FROM public.wiki_pages w WHERE t.slug IS NOT NULL
                          AND w.slug LIKE 'content/notebooks/' || replace(replace(replace(t.slug, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '/%'
                          AND w.slug <> 'content/notebooks/' || t.slug || '/' || t.slug)
      ORDER BY t.created_at, t.id LIMIT $3`,
    [claimOwner, GRACE_DAYS, lim.topics],
  );
  const keys: string[] = [];
  for (const t of rows) {
    const key = `topic:${t.id}`;
    keys.push(key);
    await record({
      kind: "empty_topic", key, state: "open", subjects: [{ kind: "topic", id: t.id }], has_private: false,
      preview: { text: previewText(t.name, 160), title: previewText(t.name, 160), description: previewText(t.description, 300) },
      dependence: await dependenceOf(deps, {}),
      evidence: { grace_days: GRACE_DAYS },
    });
  }
  if (rows.length < lim.topics) sum.resolved += await resolveMissing(db, who, "empty_topic", keys);
}

// ── reads ─────────────────────────────────────────────────────────────────────────────────────
export interface SuggestionRow {
  id: string;
  kind: string;
  key: string;
  state: string;
  subjects: { kind: string; id: string }[];
  has_private: boolean;
  preview: Record<string, unknown>;
  dependence: Record<string, unknown>;
  evidence: Record<string, unknown>;
  first_seen_at: string;
  last_seen_at: string;
}
const COLS = `x.id::text AS id, x.kind, x.key, x.state, x.subjects, x.has_private, x.preview, x.dependence, x.evidence,
              to_jsonb(x.first_seen_at) #>> '{}' AS first_seen_at, to_jsonb(x.last_seen_at) #>> '{}' AS last_seen_at`;
// every subject must still be what it was: a source live, an "only me" item still the owner's, a claim visible and not hidden, a topic active.
// $1 = the owner's subject, $2 = the claim owner (D2 subject or NULL)
const liveSql = (sj = "sj") => `
  NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x.subjects) ${sj}
               WHERE NOT (CASE ${sj} ->> 'kind'
                 WHEN 'source' THEN EXISTS (SELECT 1 FROM public.sources s WHERE s.id::text = ${sj} ->> 'id' AND ${LIVE("s")})
                 WHEN 'private_item' THEN EXISTS (SELECT 1 FROM public.library_private_items p WHERE p.id::text = ${sj} ->> 'id' AND p.owner_sub = $1)
                 WHEN 'claim' THEN EXISTS (SELECT 1 FROM public.claims c WHERE c.id::text = ${sj} ->> 'id' AND ${CLAIM_LIVE("c")} AND ${claimVisibleTo("c", "$2")})
                 WHEN 'topic' THEN EXISTS (SELECT 1 FROM public.threads t WHERE t.id::text = ${sj} ->> 'id' AND t.status = 'active')
                 ELSE false END))`;
const NOT_DISMISSED = `NOT EXISTS (SELECT 1 FROM public.cleanup_dismissals d WHERE d.owner_sub = $1 AND d.kind = 'suggestion' AND d.ref = x.key)`;

export async function listSuggestions(db: Db, who: Caller, claimOwner: string | null, o: { limit: number; kind?: string }) {
  if (!actsAsSelf(who)) return { suggestions: [], total: 0, by_kind: {} };
  const args: unknown[] = [who.sub, claimOwner];
  let w = `x.owner_sub = $1 AND x.state = 'open' AND ${NOT_DISMISSED} AND ${liveSql()}`;
  const base = w;
  if (o.kind) {
    args.push(o.kind);
    w += ` AND x.kind = $${args.length}`;
  }
  const total = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions x WHERE ${w}`, args))[0].n;
  const byKind = await db.query<{ kind: string; n: number }>(
    `SELECT x.kind, count(*)::int AS n FROM public.cleanup_suggestions x WHERE ${base} GROUP BY x.kind`, [who.sub, claimOwner],
  );
  args.push(o.limit);
  const rows = await db.query<SuggestionRow>(
    `SELECT ${COLS} FROM public.cleanup_suggestions x WHERE ${w} ORDER BY x.first_seen_at DESC, x.id LIMIT $${args.length}`, args,
  );
  return { suggestions: rows, total, by_kind: Object.fromEntries(byKind.map((r) => [r.kind, r.n])) };
}

// One of the caller's own open suggestions, or null: another person's, a missing one, a resolved one, a dismissed one and one whose subject is gone are all null.
export async function getSuggestion(db: Db, who: Caller, claimOwner: string | null, id: string): Promise<SuggestionRow | null> {
  if (!actsAsSelf(who)) return null;
  return (await db.query<SuggestionRow>(
    `SELECT ${COLS} FROM public.cleanup_suggestions x WHERE x.id::text = $3 AND x.owner_sub = $1 AND x.state = 'open' AND ${NOT_DISMISSED} AND ${liveSql()}`,
    [who.sub, claimOwner, id],
  ))[0] ?? null;
}

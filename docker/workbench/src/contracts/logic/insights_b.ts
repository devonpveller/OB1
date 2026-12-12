// Library > Insights, second half (rwr-ins-api-b), the pure part: which pairs of the caller's interests are warming up, which suggestions
// sit next to them, and the small rules the four reads share. Nothing here reads a database: it takes counts and ids that repo/insights_b.ts
// already filtered to what the caller may see, and turns them into the shapes the Insights cards draw. No model, no text.
import { BadRequest } from "./scope.ts";

export const DAY_MS = 86_400_000;
export const TOP_INTERESTS = 8; // "my top interests": the first rows of the ranking
export const POOL = 20; // how many ranked interests are looked at for the partner side of a pair (one query each)
export const MIN_NEW = 2; // fewer than this many new sources joining two topics is not "warming up"
export const MAX_SOURCE_IDS = 10; // ids of the connecting sources a row lists (the figure is the count, not the list)
export const WARM = { def: 7, max: 28 };
export const SHIFT = { def: 30, max: 90 };
export const INLET_WEEKS = { def: 8, max: 12 };

// a whole number of days / weeks from the query string; anything else is refused (a missing one is the default)
export function parseSpan(raw: string | undefined, name: string, spec: { def: number; max: number }): number {
  if (raw === undefined || raw === "") return spec.def;
  if (!/^[0-9]{1,3}$/.test(raw)) throw new BadRequest(`${name} must be a whole number from 1 to ${spec.max}`);
  const n = Number(raw);
  if (n < 1 || n > spec.max) throw new BadRequest(`${name} must be a whole number from 1 to ${spec.max}`);
  return n;
}

// one new edge from a source onto a claim of a topic's own library footprint (repo/library.ts newConnectingEdges): `cur` = it was made in the
// asked window, otherwise in the equal window right before it
export interface EdgeRow { source_id: string; claim_id: string; cur: boolean }
// `claims` = the topic's whole library footprint (every claim of it the caller may see), `edges` = the new edges onto those claims
export interface TopicEdges { topic: string; kind: string; rank: number; claims: ReadonlySet<string>; edges: EdgeRow[] }
export interface WarmPair {
  a: { topic: string; kind: string; rank: number }; b: { topic: string; kind: string; rank: number };
  new_sources: number; prior_sources: number; source_ids: string[]; // every connecting source of the window; a route lists the first MAX_SOURCE_IDS
}

// the sources that joined BOTH topics in the window `cur`: each has a new edge onto a claim that is A's and not B's, and a new edge onto a claim that
// is B's and not A's. A claim both topics share cannot connect them, and two topics with the same footprint are one topic, not two.
export function connectors(a: TopicEdges, b: TopicEdges, cur: boolean): string[] {
  const exclusive = (t: TopicEdges, other: TopicEdges) => {
    const m = new Set<string>();
    for (const e of t.edges) if (e.cur === cur && !other.claims.has(e.claim_id)) m.add(e.source_id);
    return m;
  };
  const ma = exclusive(a, b), mb = exclusive(b, a);
  return [...ma].filter((s) => mb.has(s)).sort();
}

// Pairs among the ranked topics (best rank first; `rank` is the topic's place in the caller's interests) with at least one of the two in the
// top interests. A pair is warming up when at least MIN_NEW
// sources joined it in the window and more than in the window before. Most connecting sources first (ties: the better-ranked topics, then ids).
export function warmingPairs(ranked: TopicEdges[], top = TOP_INTERESTS): WarmPair[] {
  const out: WarmPair[] = [];
  for (let i = 0; i < ranked.length; i++) {
    for (let j = i + 1; j < ranked.length; j++) {
      if (ranked[i].rank > top && ranked[j].rank > top) continue; // neither is one of the top interests
      const now = connectors(ranked[i], ranked[j], true);
      if (now.length < MIN_NEW) continue;
      const before = connectors(ranked[i], ranked[j], false);
      if (now.length <= before.length) continue;
      const side = (t: TopicEdges) => ({ topic: t.topic, kind: t.kind, rank: t.rank });
      out.push({ a: side(ranked[i]), b: side(ranked[j]), new_sources: now.length, prior_sources: before.length, source_ids: now });
    }
  }
  return out.sort((x, y) => y.new_sources - x.new_sources || x.a.rank - y.a.rank || x.b.rank - y.b.rank || (x.a.topic + x.b.topic < y.a.topic + y.b.topic ? -1 : 1));
}

// a source next to one of the caller's interests: `shared` = how many of that interest's claims it also grounds
export interface NearRow { interest: string; source_id: string; shared: number }
export interface Adjacent { source_id: string; interests: string[]; shared_claims: number }
// Most interests it sits next to first, then most shared claims, then id: nothing of anyone's events is in the order (the caller's own
// ranking picked the interests; the rest is the shared library).
export function rankAdjacent(rows: NearRow[], limit: number): Adjacent[] {
  const m = new Map<string, { interests: Set<string>; shared: number }>();
  for (const r of rows) {
    const e = m.get(r.source_id) ?? { interests: new Set<string>(), shared: 0 };
    e.interests.add(r.interest);
    e.shared += r.shared;
    m.set(r.source_id, e);
  }
  return [...m].map(([source_id, e]) => ({ source_id, interests: [...e.interests].sort(), shared_claims: e.shared }))
    .sort((a, b) => b.interests.length - a.interests.length || b.shared_claims - a.shared_claims || (a.source_id < b.source_id ? -1 : 1)).slice(0, limit);
}

export interface ShiftCounts { overturned_claims: number; updated_sources: number; removed_sources: number; flagged_by_you: number; below_the_bar: number }
export const shiftTotal = (c: ShiftCounts): number => c.overturned_claims + c.updated_sources + c.removed_sources + c.flagged_by_you + c.below_the_bar;

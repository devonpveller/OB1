// Library > Insights, second half (rwr-ins-api-b): the four reads behind the cards "Edges warming up", "What shifted in your interests",
// "Your inlets vs your interests" and "Next to your interests". Owner-scoped READS; no model, no write, no free text.
//
// What each one reads, and whose it is:
//   - the caller's own ranking (attention events, repo/attention.ts) picks the interests; nothing else of anyone's events is read, so another
//     person's events never move a suggestion or a count;
//   - the shared library (repo/library.ts) is read only through the caller's visibility rule (claimVisibleTo, not a hidden synthesis's,
//     active sources), so a private or hidden row of someone else never raises a figure;
//   - the caller's own flags, cleanup proposals, documents, saved items and inlet connections, each filtered by owner_sub / the subject.
// Paused or off: the state and nothing else (no ranking, no per-topic reading data), the same rule as rwr-ins-api-a.
import type { Db } from "../db.ts";
import type { Identity } from "../../middleware/identity.ts";
import { kindOfTopic } from "../logic/insights.ts";
import { DAY_MS, INLET_WEEKS, MAX_SOURCE_IDS, type NearRow, parseSpan, POOL, rankAdjacent, shiftTotal, SHIFT, TOP_INTERESTS, type TopicEdges, WARM, warmingPairs } from "../logic/insights_b.ts";
import * as at from "./attention.ts";
import { adjacentSources, claimShownTo, newConnectingEdges, type Scope, shiftedScope } from "./library.ts";
import { connectionsOf } from "./inlets.ts";
import { docLinks, ranked, resolvePlaces, runSyntheses } from "./insights.ts";

export const MAX_ROWS = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const learning = (s: at.InsightState) => s.state === "on";
const head = (s: at.InsightState) => ({ state: s.state, learning: learning(s) });
export { parseSpan, WARM, SHIFT, INLET_WEEKS };

interface Interest { rank: number; topic: string; kind: string }

// the caller's tracked interests, best first (over everything they hold), at most `n`
async function topInterests(db: Db, who: Identity, s: at.InsightState, n: number): Promise<Interest[]> {
  const { order } = await ranked(db, who, s, undefined, undefined);
  return order.filter((a) => a.tracked).slice(0, n).map((a, i) => ({ rank: i + 1, topic: a.topic, kind: kindOfTopic(a.topic) }));
}

// The library footprint of a topic the caller may open: a source, a claim the library shows them, their own document's links, their own run's
// synthesis. An idea (held sources keep no version or edge dates), a scope (a filter) and anything the caller cannot open have none (null): the
// same answer for another person's thing and one that is not there.
async function scopeOf(db: Db, who: Identity, topic: string, place: { kind: string; id: string } | null): Promise<Scope | null> {
  const k = kindOfTopic(topic);
  const id = topic.slice(k.length + 1);
  if (k === "claim") return UUID.test(id) && (await claimShownTo(db, id, who.sub)) ? { sourceIds: [], claimIds: [id] } : null;
  if (k === "source" && UUID.test(id)) return { sourceIds: [id], claimIds: [] };
  if (!place) return null;
  if (k === "source") return { sourceIds: [place.id], claimIds: [] };
  if (k === "doc") return await docLinks(db, who, place.id);
  if (k === "run") return await runSyntheses(db, place.id);
  return null;
}
async function scopesOf(db: Db, who: Identity, list: Interest[]): Promise<{ it: Interest; scope: Scope }[]> {
  const places = await resolvePlaces(db, who, list.map((x) => x.topic));
  const got = await Promise.all(list.map(async (it) => ({ it, scope: await scopeOf(db, who, it.topic, places.get(it.topic) ?? null) })));
  return got.filter((g): g is { it: Interest; scope: Scope } => g.scope !== null);
}

// Edges warming up: pairs of the caller's interests (one at least in the top interests) that new sources connect.
export async function warming(db: Db, who: Identity, o: { days: number; limit: number }) {
  const s = await at.insightState(db, who);
  if (!learning(s)) return { ...head(s), days: o.days, pairs: [] as unknown[] };
  const now = Date.now();
  const curFrom = new Date(now - o.days * DAY_MS).toISOString(), priorFrom = new Date(now - 2 * o.days * DAY_MS).toISOString(), to = new Date(now).toISOString();
  const pool = await scopesOf(db, who, await topInterests(db, who, s, POOL));
  const edges: TopicEdges[] = await Promise.all(pool.map(async ({ it, scope }) => {
    const got = await newConnectingEdges(db, who.sub, scope, curFrom, to, priorFrom);
    return { topic: it.topic, kind: it.kind, rank: it.rank, claims: new Set(got.claims), edges: got.edges };
  }));
  const pairs = warmingPairs(edges, TOP_INTERESTS).slice(0, o.limit);
  // the caller's OWN reading of what connects them: opened (their events) and saved (their saved items)
  const ids = [...new Set(pairs.flatMap((p) => p.source_ids))];
  const opened = await at.openedSince(db, who, ids.map((i) => `source:${i}`), curFrom);
  const saved = new Set(ids.length ? (await db.query<{ id: string }>(
    `SELECT item_id::text AS id FROM public.saved_items WHERE owner_sub = $1 AND item_kind = 'source' AND item_id = ANY($2::uuid[])`, [who.sub, ids])).map((r) => r.id) : []);
  return {
    ...head(s), days: o.days,
    pairs: pairs.map((p) => ({
      a: p.a, b: p.b, new_sources: p.new_sources, prior_sources: p.prior_sources,
      opened_by_you: p.source_ids.filter((i) => opened.has(`source:${i}`)).length, saved_by_you: p.source_ids.filter((i) => saved.has(i)).length,
      source_ids: p.source_ids.slice(0, MAX_SOURCE_IDS),
    })),
  };
}

// What shifted in your interests: for the caller's top interests, what moved under them in the last `days`, from what exists today.
export async function shifted(db: Db, who: Identity, o: { days: number; limit: number }) {
  const s = await at.insightState(db, who);
  const base = { days: o.days, shift_states: { available: false, reason: "not_built" } };
  if (!learning(s)) return { ...head(s), ...base, since: null as string | null, unmapped: 0, total: 0, topics: [] as unknown[] };
  const since = new Date(Date.now() - o.days * DAY_MS).toISOString();
  const all = await topInterests(db, who, s, POOL);
  const pool = await scopesOf(db, who, all);
  const rows = await Promise.all(pool.map(async ({ it, scope }) => ({ ...it, ...(await shiftedScope(db, who.sub, scope, since)) })));
  const moved = rows.filter((r) => shiftTotal(r) > 0);
  return {
    ...head(s), ...base, since, unmapped: all.length - pool.length, total: moved.length,
    topics: moved.slice(0, o.limit).map((r) => ({
      rank: r.rank, topic: r.topic, kind: r.kind, overturned_claims: r.overturned_claims, updated_sources: r.updated_sources,
      removed_sources: r.removed_sources, flagged_by_you: r.flagged_by_you, below_the_bar: r.below_the_bar, total: shiftTotal(r),
    })),
  };
}

// Your inlets vs your interests: only with attention on. An inlet's reading is "N of M opened" over the caller's OWN items and OWN events.
// Today an inlet's items can be counted for the vault only (the caller's own documents changed in the window); a mailbox keeps private
// thoughts that carry no attention topic, so its reading is not available (null with a reason, never a zero).
export async function inletsVsInterests(db: Db, who: Identity, o: { weeks: number }) {
  const s = await at.insightState(db, who);
  if (!learning(s)) return { ...head(s), weeks: o.weeks, inlets: [] as unknown[], interests: [] as unknown[], without_inlet: 0 };
  const now = Date.now();
  const since = new Date(now - o.weeks * 7 * DAY_MS).toISOString();
  const conns = await connectionsOf(db, who);
  const vault = conns.some((c) => c.kind === "vault");
  const inlets = await Promise.all(conns.map(async (c) => {
    if (c.kind !== "vault") return { kind: c.kind, connected_at: c.created_at, items: null as number | null, opened: null as number | null, rarely_opened: null as boolean | null, reason: "not_countable" as string | null };
    const docs = (await db.query<{ id: string }>(
      `SELECT id::text AS id FROM public.user_document_listings WHERE owner_sub = $1 AND updated_at >= $2::timestamptz LIMIT 5000`, [who.sub, since])).map((r) => r.id);
    const opened = await at.openedSince(db, who, docs.map((d) => `doc:${d}`), since);
    return { kind: c.kind, connected_at: c.created_at, items: docs.length, opened: opened.size, rarely_opened: docs.length > 0 && opened.size === 0, reason: null };
  }));
  const top = await topInterests(db, who, s, TOP_INTERESTS);
  const interests = top.map((t) => (t.kind === "doc"
    ? { ...t, fed_by: vault ? ["vault"] : [], reason: null as string | null }
    : { ...t, fed_by: null as string[] | null, reason: "no_inlet_link" as string | null }));
  return { ...head(s), weeks: o.weeks, inlets, interests, without_inlet: interests.filter((i) => i.fed_by !== null && i.fed_by.length === 0).length };
}

// Next to your interests: sources the library holds beside the caller's top interests that they have not touched. Judged against the caller's
// own events, documents and saved items; the order is the shared library's (how many interests, how many shared claims), never anyone's events.
export async function adjacent(db: Db, who: Identity, o: { limit: number }) {
  const s = await at.insightState(db, who);
  if (!learning(s)) return { ...head(s), considered: 0, suggestions: [] as unknown[] };
  const pool = await scopesOf(db, who, await topInterests(db, who, s, TOP_INTERESTS));
  const [touched, docSrc, savedSrc] = await Promise.all([
    at.touchedSourceIds(db, who),
    db.query<{ id: string }>(
      `SELECT DISTINCT lk ->> 'id' AS id FROM public.user_document_listings l, jsonb_array_elements(l.outbound_links) lk WHERE l.owner_sub = $1 AND lk ->> 'kind' = 'source'`, [who.sub]),
    db.query<{ id: string }>(`SELECT item_id::text AS id FROM public.saved_items WHERE owner_sub = $1 AND item_kind = 'source'`, [who.sub]),
  ]);
  const own = (r: { id: string }[]) => r.map((x) => String(x.id ?? "").toLowerCase()).filter((x) => UUID.test(x));
  const exclude = [...new Set([...touched, ...own(docSrc), ...own(savedSrc), ...pool.flatMap((p) => p.scope.sourceIds)])];
  const near: NearRow[] = (await Promise.all(pool.map(async ({ it, scope }) =>
    (await adjacentSources(db, who.sub, scope, exclude, 25)).map((r) => ({ interest: it.topic, source_id: r.source_id, shared: r.shared }))))).flat();
  return {
    ...head(s), considered: pool.length,
    suggestions: rankAdjacent(near, o.limit).map((a) => ({ topic: `source:${a.source_id}`, place: { kind: "source", id: a.source_id }, interests: a.interests, shared_claims: a.shared_claims })),
  };
}

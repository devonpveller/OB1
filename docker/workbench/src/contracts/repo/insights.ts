// Library > Insights (rwr-ins-api-a): the caller's own interests, how they are changing, and the library in numbers.
// Owner-scoped READS; no model call, no write, no free text. The attention rows are read in repo/attention.ts (the only file that
// names those tables), always for the seam's subject; this file composes them with logic/insights.ts and resolves "where you left
// off" - and nothing else - against the library.
//
// Paused or off: every attention-derived answer is EMPTY and says so (learning: false). Rows held from before the pause are not
// offered as current learning (they stay until Clear history; switching on again shows them again).
// Where you left off: a topic is an opaque reference the person's own screens emitted (kind:id). It is turned into a place ONLY
// when the caller may open that thing (their own idea, document or run; a shared source that is active); anything else - another
// person's id, a deleted one, a kind with no screen - has place null, never an error and never a name.
import type { Db } from "../db.ts";
import type { Identity } from "../../middleware/identity.ts";
import { aggregate, type BucketCounts, driftingTopics, DAY_MS, gridPoints, isoDay, kindOfTopic, parseDay, pointsOf, rankTopics, type TopicAgg, type Trend, trendOf, weekStarts, windowsFor } from "../logic/insights.ts";
import * as at from "./attention.ts";
import { ownRun, listRuns } from "./research_runs.ts";
import { activeSourceIds, claimShownTo, libraryTotals, type NewSince, newSinceScope } from "./library.ts";
import { BadRequest } from "../logic/scope.ts";

export const MAX_INTERESTS = 50;
export const MAX_WEEKS = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const learning = (s: at.InsightState) => s.state === "on";
const head = (s: at.InsightState) => ({ state: s.state, learning: learning(s) });

export interface InterestRow {
  rank: number; topic: string; kind: string; tracked: boolean; points: number; by_kind: Record<string, number>; trend: Trend; last_at: string | null;
}

export async function ranked(db: Db, who: Identity, s: at.InsightState, fromRaw: string | undefined, toRaw: string | undefined) {
  const w = windowsFor(fromRaw, toRaw);
  const aggs = aggregate(await at.insightCounts(db, who, w), new Set(s.untracked));
  return { w, aggs, order: rankTopics(aggs) };
}

export async function interests(db: Db, who: Identity, o: { from?: string; to?: string; limit: number }) {
  const s = await at.insightState(db, who);
  const w = windowsFor(o.from, o.to); // a bad range is refused whatever the switch says
  if (!learning(s)) return { ...head(s), range: w.range, compared_with: w.compared_with, total: 0, interests: [] as InterestRow[] };
  const { order } = await ranked(db, who, s, o.from, o.to);
  const rows: InterestRow[] = order.slice(0, o.limit).map((a, i) => ({
    rank: i + 1, topic: a.topic, kind: kindOfTopic(a.topic), tracked: a.tracked, points: a.points, by_kind: a.by_kind,
    trend: a.tracked ? trendOf(a.trend_points, a.prior_points) : { direction: "steady", prior_points: 0 }, last_at: a.last_at,
  }));
  return { ...head(s), range: w.range, compared_with: w.compared_with, total: order.length, interests: rows };
}

export async function heatmap(db: Db, who: Identity, o: { from?: string; to?: string; limit: number; weeks: number }) {
  const s = await at.insightState(db, who);
  const w = windowsFor(o.from, o.to);
  const endMs = w.rank ? w.rank.to - DAY_MS : Date.now();
  const starts = weekStarts(endMs, o.weeks);
  const weeks = starts.map(isoDay);
  if (!learning(s)) return { ...head(s), range: w.range, weeks, max: 0, rows: [] as unknown[] };
  const { order } = await ranked(db, who, s, o.from, o.to);
  const shown = order.slice(0, o.limit);
  const cells: BucketCounts[] = await at.insightBuckets(db, who, "week", starts[0], starts[starts.length - 1] + 7 * DAY_MS, shown.filter((a) => a.tracked).map((a) => a.topic));
  const grid = gridPoints(cells);
  let max = 0;
  const rows = shown.map((a, i) => ({
    rank: i + 1, topic: a.topic, tracked: a.tracked,
    cells: weeks.map((wk) => {
      if (!a.tracked) return null; // hatched: not tracked
      const v = pointsOf(grid.get(a.topic)?.get(wk) ?? {});
      if (v > max) max = v;
      return v;
    }),
  }));
  return { ...head(s), range: w.range, weeks, max, rows };
}

export async function tracked(db: Db, who: Identity) {
  const s = await at.insightState(db, who);
  return { ...head(s), asked: s.asked, rows: s.rows, oldest_at: s.oldest_at, untracked: s.untracked };
}

export interface Place { kind: string; id: string }

// The topic's place, if the caller may open it. One batched statement per kind; a run goes through the runs list's own owner rule.
export async function resolvePlaces(db: Db, who: Identity, topics: string[]): Promise<Map<string, Place | null>> {
  const out = new Map<string, Place | null>(topics.map((t) => [t, null]));
  const by: Record<string, { topic: string; id: string }[]> = { idea: [], doc: [], run: [], source: [] };
  for (const t of topics) {
    const k = kindOfTopic(t);
    const id = t.slice(k.length + 1);
    if (k in by && UUID.test(id)) by[k].push({ topic: t, id });
  }
  const ids = (k: string) => by[k].map((x) => x.id);
  const keep = (k: string, ok: Set<string>) => { for (const x of by[k]) if (ok.has(x.id)) out.set(x.topic, { kind: k, id: x.id }); };
  if (by.idea.length) keep("idea", new Set((await db.query<{ id: string }>(`SELECT id::text AS id FROM public.ideas WHERE id = ANY($1::uuid[]) AND owner_sub = $2`, [ids("idea"), who.sub])).map((r) => r.id)));
  if (by.doc.length) keep("doc", new Set((await db.query<{ id: string }>(`SELECT id::text AS id FROM public.user_document_listings WHERE id = ANY($1::uuid[]) AND owner_sub = $2`, [ids("doc"), who.sub])).map((r) => r.id)));
  if (by.source.length) keep("source", await activeSourceIds(db, ids("source")));
  if (by.run.length) {
    const ok = new Set<string>();
    for (const x of by.run) if (await ownRun(db, who, x.id)) ok.add(x.id);
    keep("run", ok);
  }
  return out;
}

// "What is new since" the caller last touched a topic: opaque counts only, from the shared library (repo/library.ts newSinceScope).
//   source:  the source itself                          (only a source the caller may open)
//   claim:   the claim itself                           (only a claim the library shows this caller)
//   doc:     the sources and claims the document links  (only the caller's own document; its outbound_links)
//   run:     the run's filed synthesis and its claims   (only the caller's own run)
//   idea:    sources the caller added to their own idea since (updated_sources: not recorded for held sources)
//   scope:   a search scope is a filter, not a library row (SearchOverlay.tsx tracks it): no link, so no_library_mapping
// A thing the caller cannot open, and an id that does not exist, answer the same: not_openable (no oracle).
export interface NewSinceAnswer {
  available: boolean; reason: string | null; new_sources: number | null; new_claims: number | null; contested_claims: number | null;
  merged_claims: number | null; updated_sources: number | null; updated_sources_reason: string | null;
}
const NONE = { new_sources: null, new_claims: null, contested_claims: null, merged_claims: null, updated_sources: null, updated_sources_reason: null };
const NA = (reason: string): NewSinceAnswer => ({ available: false, reason, ...NONE });
const OK = (n: NewSince, updatedReason: string | null = null): NewSinceAnswer => ({ available: true, reason: null, ...n, updated_sources_reason: updatedReason });

export async function docLinks(db: Db, who: Identity, docId: string) {
  const r = await db.query<{ kind: string; id: string }>(
    `SELECT lk ->> 'kind' AS kind, lk ->> 'id' AS id FROM public.user_document_listings l, jsonb_array_elements(l.outbound_links) lk WHERE l.id = $1::uuid AND l.owner_sub = $2`, [docId, who.sub],
  );
  const pick = (k: string) => [...new Set(r.filter((x) => x.kind === k && UUID.test(x.id ?? "")).map((x) => x.id.toLowerCase()))];
  return { sourceIds: pick("source"), claimIds: pick("claim") };
}
export async function runSyntheses(db: Db, runId: string) {
  const r = await db.query<{ id: string }>(
    `SELECT DISTINCT e.payload ->> 'synthesis_id' AS id FROM public.research_job_events e WHERE e.type = 'filed' AND e.root_job_id = $1::uuid`, [runId],
  );
  return { sourceIds: r.map((x) => x.id).filter((x) => UUID.test(x ?? "")), claimIds: [] as string[] };
}

export async function newSince(db: Db, who: Identity, topic: string, place: Place | null, since: string | null): Promise<NewSinceAnswer> {
  const k = kindOfTopic(topic);
  const id = topic.slice(k.length + 1);
  if (since === null) return NA("no_last_action");
  if (k === "scope") return NA("no_library_mapping");
  if (k === "claim") {
    if (!UUID.test(id) || !(await claimShownTo(db, id, who.sub))) return NA("not_openable");
    return OK(await newSinceScope(db, who.sub, { sourceIds: [], claimIds: [id] }, since));
  }
  if (k === "source" || k === "idea" || k === "doc" || k === "run") {
    if (!place) return NA("not_openable"); // a thing the caller may not open, or that is not there: nothing said, the same words
    if (k === "source") return OK(await newSinceScope(db, who.sub, { sourceIds: [place.id], claimIds: [] }, since));
    if (k === "doc") return OK(await newSinceScope(db, who.sub, await docLinks(db, who, place.id), since));
    if (k === "run") return OK(await newSinceScope(db, who.sub, await runSyntheses(db, place.id), since));
    const n = Number((await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.refinery_user_sources rus JOIN public.ideas i ON i.id = rus.refinery_id
        WHERE rus.refinery_id = $1::uuid AND i.owner_sub = $2 AND rus.added_at > $3::timestamptz`, [place.id, who.sub, since]))[0]?.n ?? 0);
    return OK({ new_sources: n, new_claims: null, contested_claims: null, merged_claims: null, updated_sources: null }, "not_recorded");
  }
  return NA("no_library_mapping");
}

export async function drifting(db: Db, who: Identity, o: { from?: string; to?: string; limit: number }) {
  const s = await at.insightState(db, who);
  const w = windowsFor(o.from, o.to);
  if (!learning(s)) return { ...head(s), range: w.range, compared_with: w.compared_with, drifting: [] as unknown[] };
  const { aggs } = await ranked(db, who, s, o.from, o.to);
  const falling: TopicAgg[] = driftingTopics(aggs).slice(0, o.limit);
  const topics = falling.map((a) => a.topic);
  const [last, places] = await Promise.all([at.insightLastActions(db, who, topics), resolvePlaces(db, who, topics)]);
  return {
    ...head(s), range: w.range, compared_with: w.compared_with,
    drifting: await Promise.all(falling.map(async (a) => ({
      topic: a.topic, kind: kindOfTopic(a.topic), points: a.trend_points, prior_points: a.prior_points,
      trend: trendOf(a.trend_points, a.prior_points), last: last.get(a.topic) ?? null, place: places.get(a.topic) ?? null,
      new_since: await newSince(db, who, a.topic, places.get(a.topic) ?? null, last.get(a.topic)?.at ?? null),
    }))),
  };
}

export async function days(db: Db, who: Identity, o: { from?: string; to?: string }) {
  const s = await at.insightState(db, who);
  let from = parseDay(o.from, "from");
  let to = parseDay(o.to, "to");
  if ((from === null) !== (to === null)) throw new BadRequest("give both from and to, or neither");
  if (from === null || to === null) { const today = Math.floor(Date.now() / DAY_MS) * DAY_MS; to = today; from = today - 83 * DAY_MS; } // 12 weeks held
  if (from > to) throw new BadRequest("from is after to");
  if ((to - from) / DAY_MS >= 400) throw new BadRequest("a range is at most 400 days");
  const range = { from: isoDay(from), to: isoDay(to) };
  if (!learning(s)) return { ...head(s), range, days: [] as unknown[] };
  const rows = await at.insightBuckets(db, who, "day", from, to + DAY_MS, null);
  const keep = rows.filter((r) => !s.untracked.includes(r.topic)); // a topic the person stopped tracking is not drawn
  const grid = new Map<string, Record<string, number>>();
  const events = new Map<string, number>();
  for (const r of keep) {
    const d = grid.get(r.bucket) ?? {};
    d[r.kind] = (d[r.kind] ?? 0) + r.n;
    grid.set(r.bucket, d);
    events.set(r.bucket, (events.get(r.bucket) ?? 0) + r.n);
  }
  return { ...head(s), range, days: [...grid].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, by]) => ({ day, points: pointsOf(by), events: events.get(day) ?? 0 })) };
}

// The library in numbers: the caller's own counts, and shared totals that are the same for every person. Not attention-derived,
// so it answers whatever the switch says.
export async function libraryNumbers(db: Db, who: Identity) {
  const one = async (sql: string, args: unknown[]) => Number((await db.query<{ n: number | bigint }>(sql, args))[0]?.n ?? 0);
  const [documents, ideas, unread, favourites, runs, shared] = await Promise.all([
    one(`SELECT count(*) AS n FROM public.user_document_listings WHERE owner_sub = $1`, [who.sub]),
    one(`SELECT count(*) AS n FROM public.ideas WHERE owner_sub = $1`, [who.sub]),
    one(`SELECT count(*) AS n FROM public.saved_items WHERE owner_sub = $1 AND kind = 'reading' AND read_at IS NULL`, [who.sub]),
    one(`SELECT count(*) AS n FROM public.saved_items WHERE owner_sub = $1 AND kind = 'favourite'`, [who.sub]),
    listRuns(db, who, "all", 1),
    libraryTotals(db),
  ]);
  return {
    mine: { documents, ideas, runs: runs.counts.total + runs.counts.archived, reading_unread: unread, favourites },
    shared,
  };
}

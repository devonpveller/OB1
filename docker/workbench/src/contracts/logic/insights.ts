// Library > Insights, the pure part (rwr-ins-api-a): points, windows, ranking, trend and the heatmap / per-day grids.
// Nothing here reads a database or names an attention table: it takes already-aggregated counts of ONE person's own events
// (repo/attention.ts selects them, every statement filtered by the caller's subject) and turns them into the shapes the
// Insights tab draws. No model, no text: a topic is the opaque reference the person's own screens emitted.
import { BadRequest } from "./scope.ts";

// One point per open; a minute of reading is a tenth of one; the rest are deliberate acts and count for more. The weights are
// fixed here so a number on the screen can be recomputed from the rows by anyone (tests do: P-recompute).
export const WEIGHTS: Readonly<Record<string, number>> = {
  open: 1, minutes: 0.1, cite: 3, search: 1, research: 3, discuss: 2, save: 2,
};
export const DAY_MS = 86_400_000;
export const DEFAULT_TREND_DAYS = 28;
export const MAX_SPAN_DAYS = 400;

export const MIN_DAY = Date.parse("2000-01-01T00:00:00Z");
export const MAX_DAY = Date.parse("2099-12-31T00:00:00Z");
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export function parseDay(raw: string | undefined, name: string): number | null {
  if (raw === undefined || raw === "") return null;
  if (!DAY_RE.test(raw)) throw new BadRequest(`${name} must be a day, YYYY-MM-DD`);
  const t = Date.parse(raw + "T00:00:00Z");
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== raw) throw new BadRequest(`${name} must be a real day, YYYY-MM-DD`);
  // bounded BEFORE any SQL: a day near the end of the calendar makes `to + 1 day` leave what the database can hold (a 500 otherwise)
  if (t < MIN_DAY || t > MAX_DAY) throw new BadRequest(`${name} must be between ${isoDay(MIN_DAY)} and ${isoDay(MAX_DAY)}`);
  return t;
}
const startOfDay = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;

export interface Window { from: number; to: number } // [from, to) in epoch ms (UTC days)
export interface Windows {
  rank: Window | null; // null = everything held ("any")
  trend: Window; // the window a trend is judged on
  prior: Window; // the equal span right before it
  range: { from: string; to: string } | null;
  compared_with: { from: string; to: string } | null;
}

// from/to are inclusive days. Both absent: rank over everything held, trend = the last 28 days against the 28 before. One given
// alone is refused (a half range has no meaning). A range's prior window is the same number of days right before it.
export function windowsFor(fromRaw: string | undefined, toRaw: string | undefined, now = Date.now()): Windows {
  const f = parseDay(fromRaw, "from");
  const t = parseDay(toRaw, "to");
  if ((f === null) !== (t === null)) throw new BadRequest("give both from and to, or neither");
  if (f !== null && t !== null) {
    if (f > t) throw new BadRequest("from is after to");
    const span = Math.round((t - f) / DAY_MS) + 1;
    if (span > MAX_SPAN_DAYS) throw new BadRequest(`a range is at most ${MAX_SPAN_DAYS} days`);
    const cur = { from: f, to: t + DAY_MS };
    const prior = { from: f - span * DAY_MS, to: f };
    return { rank: cur, trend: cur, prior, range: { from: isoDay(f), to: isoDay(t) }, compared_with: { from: isoDay(prior.from), to: isoDay(prior.to - DAY_MS) } };
  }
  const today = startOfDay(now);
  const trend = { from: today - (DEFAULT_TREND_DAYS - 1) * DAY_MS, to: today + DAY_MS };
  const prior = { from: trend.from - DEFAULT_TREND_DAYS * DAY_MS, to: trend.from };
  return { rank: null, trend, prior, range: null, compared_with: { from: isoDay(prior.from), to: isoDay(prior.to - DAY_MS) } };
}

export const pointsOf = (byKind: Record<string, number>): number => {
  let p = 0;
  for (const [k, n] of Object.entries(byKind)) p += (WEIGHTS[k] ?? 0) * n;
  return Math.round(p * 10) / 10;
};

// the raw aggregate one SQL statement returns per (topic, kind): counts in the rank window, the trend window and the prior window
export interface TopicKindCounts { topic: string; kind: string; rank_n: number; trend_n: number; prior_n: number; last_at: string }

export interface Trend { direction: "new" | "up" | "down" | "steady" | "quiet"; prior_points: number }
export function trendOf(cur: number, prior: number): Trend {
  if (cur === 0 && prior === 0) return { direction: "steady", prior_points: 0 };
  if (cur === 0) return { direction: "quiet", prior_points: prior };
  if (prior === 0) return { direction: "new", prior_points: 0 };
  if (cur >= prior * 1.25) return { direction: "up", prior_points: prior };
  if (cur <= prior * 0.75) return { direction: "down", prior_points: prior };
  return { direction: "steady", prior_points: prior };
}

export const kindOfTopic = (topic: string): string => {
  const i = topic.indexOf(":");
  const k = i > 0 ? topic.slice(0, i) : "";
  return ["source", "claim", "doc", "idea", "run", "scope"].includes(k) ? k : "other";
};

export interface TopicAgg {
  topic: string; tracked: boolean; by_kind: Record<string, number>; points: number; trend_points: number; prior_points: number; last_at: string | null;
}
// group the (topic, kind) rows into topics, with points in each window
export function aggregate(rows: TopicKindCounts[], untracked: ReadonlySet<string>): TopicAgg[] {
  const m = new Map<string, { by: Record<string, number>; tc: Record<string, number>; pc: Record<string, number>; last: string }>();
  for (const r of rows) {
    const e = m.get(r.topic) ?? { by: {}, tc: {}, pc: {}, last: r.last_at };
    if (r.rank_n) e.by[r.kind] = (e.by[r.kind] ?? 0) + r.rank_n;
    if (r.trend_n) e.tc[r.kind] = (e.tc[r.kind] ?? 0) + r.trend_n;
    if (r.prior_n) e.pc[r.kind] = (e.pc[r.kind] ?? 0) + r.prior_n;
    if (r.last_at > e.last) e.last = r.last_at;
    m.set(r.topic, e);
  }
  return [...m].map(([topic, e]) => ({
    topic, tracked: !untracked.has(topic), by_kind: e.by, points: pointsOf(e.by), trend_points: pointsOf(e.tc), prior_points: pointsOf(e.pc), last_at: e.last,
  }));
}

// THE ranking: tracked topics with points in the window, most first (ties by topic); then the person's don't-track topics that
// still hold rows IN THE WINDOW, shown with no points (0) so the tab can offer "Track again". The heatmap uses this same function, so its
// rows have the same names in the same order.
export function rankTopics(aggs: TopicAgg[]): TopicAgg[] {
  const on = aggs.filter((a) => a.tracked && a.points > 0).sort((a, b) => b.points - a.points || (a.topic < b.topic ? -1 : 1));
  const off = aggs.filter((a) => !a.tracked && a.points > 0).map((a) => ({ ...a, by_kind: {}, points: 0, trend_points: 0, prior_points: 0 }))
    .sort((a, b) => (a.topic < b.topic ? -1 : 1));
  return [...on, ...off];
}

// topics whose attention is falling: tracked, something in the prior window, and less now than then; biggest fall first
export function driftingTopics(aggs: TopicAgg[]): TopicAgg[] {
  return aggs.filter((a) => a.tracked && a.prior_points > 0 && a.trend_points < a.prior_points)
    .sort((a, b) => (b.prior_points - b.trend_points) - (a.prior_points - a.trend_points) || (a.topic < b.topic ? -1 : 1));
}

// Monday-start weeks (UTC), oldest first, ending with the week that holds `endMs`
export function weekStarts(endMs: number, n: number): number[] {
  const d = startOfDay(endMs);
  const dow = (new Date(d).getUTCDay() + 6) % 7; // Monday = 0
  const last = d - dow * DAY_MS;
  return Array.from({ length: n }, (_, i) => last - (n - 1 - i) * 7 * DAY_MS);
}

export interface BucketCounts { topic: string; kind: string; bucket: string; n: number } // bucket: 'YYYY-MM-DD'
export function gridPoints(rows: BucketCounts[]): Map<string, Map<string, Record<string, number>>> {
  const out = new Map<string, Map<string, Record<string, number>>>();
  for (const r of rows) {
    const t = out.get(r.topic) ?? new Map<string, Record<string, number>>();
    const cell = t.get(r.bucket) ?? {};
    cell[r.kind] = (cell[r.kind] ?? 0) + r.n;
    t.set(r.bucket, cell);
    out.set(r.topic, t);
  }
  return out;
}

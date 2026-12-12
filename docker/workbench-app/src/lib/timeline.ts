// The Library time strip's arithmetic (rwr-lib-timeline). Pure: no request, no storage, no clock except `todayNum()` (which a test
// can move with the system time). A DAY is an integer: whole UTC days since 1970-01-01 (the Insights `days` route buckets by UTC
// day too, and a saved item's `created_at` is an instant, so both land on the same day). Nothing here knows who the person is.
//
// Two separate things, as on the artboard:
//  - the SPAN is the zoom: This week (7 days), This month (30 days) or Custom (two days). It decides what the bars show and it is
//    the one thing remembered (on the server, per person: key library.timeline_span, slot 807).
//  - the RANGE is what the person selects on the bars (drag, click a bar, or a custom range applied). It is what filters the lists.
//    It lives in the page only and is never stored.
import { serverNow } from "./api";

export const DAY_MS = 86_400_000;
export type Day = number; // whole UTC days since the epoch
export type Range = { from: Day; to: Day }; // inclusive both ends, from <= to

export type Span = { kind: "week" } | { kind: "month" } | { kind: "custom"; from: Day; to: Day };
export type Remembered = { span: Span; hidden: boolean };
export const DEFAULT_SPAN: Remembered = { span: { kind: "week" }, hidden: false };
export const WEEK_DAYS = 7;
export const MONTH_DAYS = 30;

export const todayNum = (): Day => Math.floor(serverNow() / DAY_MS);
export const dayOfInstant = (iso: string): Day | null => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.floor(t / DAY_MS) : null;
};
export const dayToIso = (d: Day): string => new Date(d * DAY_MS).toISOString().slice(0, 10);
export function isoToDay(s: string): Day | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return Math.floor(t / DAY_MS);
}

// ── what is stored: "this_week" | "this_month" | "custom:YYYY-MM-DD..YYYY-MM-DD", then ";hidden" when the strip is collapsed.
// The server's registry judges the same shape (init-timeline-span.sql); this mirrors it so a bad value fails before a request.
export const SPAN_MAX_LEN = 64;
export function encodeSpan(r: Remembered): string {
  const base = r.span.kind === "week" ? "this_week" : r.span.kind === "month" ? "this_month" : `custom:${dayToIso(r.span.from)}..${dayToIso(r.span.to)}`;
  return r.hidden ? `${base};hidden` : base;
}
export function decodeSpan(v: unknown): Remembered | null {
  if (typeof v !== "string" || v.length > SPAN_MAX_LEN) return null;
  const hidden = v.endsWith(";hidden");
  const body = hidden ? v.slice(0, -";hidden".length) : v;
  if (body === "this_week") return { span: { kind: "week" }, hidden };
  if (body === "this_month") return { span: { kind: "month" }, hidden };
  const m = /^custom:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(body);
  if (!m) return null;
  const from = isoToDay(m[1]), to = isoToDay(m[2]);
  if (from === null || to === null || from > to) return null;
  if (m[1] < "2000-01-01" || m[2] > "2100-12-31") return null;
  return { span: { kind: "custom", from, to }, hidden };
}
export const sameRemembered = (a: Remembered, b: Remembered) => encodeSpan(a) === encodeSpan(b);

// ── the axis: N buckets of `size` days ending today (the "now" line is at the right edge)
export type Axis = { n: number; size: number; first: Day; last: Day }; // first = first day of bucket 0; last = today
export function axisOf(span: Span, today: Day): Axis {
  if (span.kind === "week") return { n: WEEK_DAYS, size: 1, first: today - (WEEK_DAYS - 1), last: today };
  if (span.kind === "month") return { n: MONTH_DAYS, size: 1, first: today - (MONTH_DAYS - 1), last: today };
  const days = Math.max(1, Math.max(span.to, today) - span.from + 1);
  const size = days <= 31 ? 1 : days <= 140 ? 7 : 30;
  const n = Math.ceil(days / size);
  return { n, size, first: today - (n * size - 1), last: today };
}
// the days a bucket covers, inclusive (bucket n-1 is the one holding today)
export const bucketRange = (a: Axis, k: number): Range => ({ from: a.first + k * a.size, to: a.first + k * a.size + a.size - 1 });
export const bucketOf = (a: Axis, d: Day): number => Math.floor((d - a.first) / a.size);

export function bucketCounts(a: Axis, perDay: ReadonlyMap<Day, number>): number[] {
  const out = new Array<number>(a.n).fill(0);
  for (const [d, c] of perDay) {
    const k = bucketOf(a, d);
    if (k >= 0 && k < a.n) out[k] += c;
  }
  return out;
}
export const barHeights = (counts: number[], maxPx = 28): number[] => {
  const mx = Math.max(1, ...counts);
  return counts.map((c) => (c === 0 ? 2 : 3 + Math.round((c / mx) * (maxPx - 3))));
};

// a selection from pointer positions (bucket indexes, either order) is the days those buckets cover, clipped to the axis
export function rangeOfBuckets(a: Axis, k1: number, k2: number): Range {
  const lo = Math.max(0, Math.min(k1, k2)), hi = Math.min(a.n - 1, Math.max(k1, k2));
  return { from: bucketRange(a, lo).from, to: bucketRange(a, hi).to };
}
// a bucket index from an x position within a bar area of width w
export function bucketAt(a: Axis, x: number, w: number): number {
  if (w <= 0) return 0;
  return Math.max(0, Math.min(a.n - 1, Math.floor((x / w) * a.n)));
}
export function moveRange(a: Axis, r: Range, deltaBuckets: number): Range {
  const lo = bucketOf(a, r.from), hi = bucketOf(a, r.to);
  const width = hi - lo;
  let nlo = lo + deltaBuckets;
  nlo = Math.max(0, Math.min(a.n - 1 - width, nlo));
  return rangeOfBuckets(a, nlo, nlo + width);
}
export const inRange = (d: Day | null, r: Range | null): boolean => r === null || (d !== null && d >= r.from && d <= r.to);

// ── words ──
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const parts = (d: Day) => { const t = new Date(d * DAY_MS); return { y: t.getUTCFullYear(), m: t.getUTCMonth(), day: t.getUTCDate(), wd: t.getUTCDay() }; };
export const dShort = (d: Day) => { const p = parts(d); return `${p.day} ${MONTHS[p.m]}`; };
export const dLong = (d: Day) => { const p = parts(d); return `${WEEKDAYS[p.wd]} ${p.day} ${MONTHS[p.m]}`; };
export function rangeLabel(r: Range): string {
  if (r.from === r.to) return dShort(r.from);
  const a = parts(r.from), b = parts(r.to);
  return a.m === b.m && a.y === b.y ? `${a.day}–${dShort(r.to)}` : `${dShort(r.from)}–${dShort(r.to)}`;
}
export const spanName = (s: Span): string => (s.kind === "week" ? "This week" : s.kind === "month" ? "This month" : `Custom: ${rangeLabel(s)}`);

// what a bar's tooltip says: "Wed 2 Dec - 7 items", "Week of 2 Dec - 12 items", "Dec 2026 - 40 items"
export function tipText(a: Axis, k: number, n: number, noun: { one: string; many: string }): string {
  const r = bucketRange(a, k);
  const when = a.size === 1 ? dLong(r.from) : a.size === 7 ? `Week of ${dShort(r.from)}` : `${MONTHS[parts(r.from).m]} ${parts(r.from).y}`;
  return `${when} · ${n} ${n === 1 ? noun.one : noun.many}`;
}
export const axisLabels = (a: Axis) => ({ left: dShort(a.first), mid: dShort(a.first + Math.floor((a.n * a.size - 1) / 2)), right: "now" });

// ── the calendar popover: a month grid, weeks start on Monday
export type Cell = { day: Day; label: string; future: boolean } | null;
export function monthGrid(year: number, month: number, today: Day): { title: string; cells: Cell[] } {
  const first = Math.floor(Date.UTC(year, month, 1) / DAY_MS);
  const dim = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const lead = (parts(first).wd + 6) % 7;
  const cells: Cell[] = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= dim; d++) cells.push({ day: first + d - 1, label: String(d), future: first + d - 1 > today });
  const full = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return { title: `${full[month]} ${year}`, cells };
}
export const monthOf = (d: Day) => { const p = parts(d); return { year: p.y, month: p.m }; };
export function shiftMonth(m: { year: number; month: number }, by: number) {
  const i = m.year * 12 + m.month + by;
  return { year: Math.floor(i / 12), month: ((i % 12) + 12) % 12 };
}
export const QUICK_PICKS: { label: string; days: number }[] = [
  { label: "Last 3 months", days: 90 },
  { label: "Last year", days: 365 },
  { label: "All time", days: 720 },
];

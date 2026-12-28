// Attention tracking (research-workbench redesign, rwr-attention-api): the reads and writes over public.attention_prefs,
// attention_untracked and attention_events (init-attention.sql, slot 792).
//
// Per user (07-MULTI-USER): owner_sub is the identity seam's subject_sub; EVERY statement here filters or writes by it, so no
// other person's row is ever selected, counted or deleted. Nothing here reads a shared table, and nothing outside this file
// names these tables (attention_test.ts A11 checks that): no model call, no shared view, no other person's suggestions.
// The tables hold no text: a topic is a slug and the time is the database's.
import { hiddenRunPointers } from "../../documents/ownership.ts";
import type { Db } from "../db.ts";
import { type RegistryReader, requireRegistered, REGISTRY } from "../registry.ts";
import type { Identity } from "../../middleware/identity.ts";
import type { TopicKindCounts, BucketCounts } from "../logic/insights.ts";

export const RETENTION_WEEKS = 12;

export interface AttentionView {
  state: string;
  asked: boolean;
  rows: number;
  untracked: string[];
}

// rw-own-runs-complete: a topic naming a run hidden from the caller (`run:<id>`, or the id under any other spelling) is not read:
// not listed, not counted, not ranked. Kept in the store; `NOT_HIDDEN($n)` is in every read below, $n = hiddenTopics().
async function hiddenTopics(db: Db, who: Identity): Promise<string[]> {
  const t = await db.query<{ topic: string }>(
    `SELECT DISTINCT topic FROM public.attention_events WHERE owner_sub = $1
     UNION SELECT topic FROM public.attention_untracked WHERE owner_sub = $1`, [who.sub],
  );
  return [...await hiddenRunPointers(db, who, t.map((x) => x.topic))];
}
const NOT_HIDDEN = (col: string, n: number) => `NOT EXISTS (SELECT 1 FROM unnest($${n}::text[]) hid(p) WHERE strpos(lower(${col}), hid.p) > 0)`;

export async function getAttention(db: Db, who: Identity): Promise<AttentionView> {
  const hid = await hiddenTopics(db, who);
  const prefs = await db.query<{ state: string }>(`SELECT state FROM public.attention_prefs WHERE owner_sub = $1`, [who.sub]);
  const untracked = await db.query<{ topic: string }>(
    `SELECT topic FROM public.attention_untracked WHERE owner_sub = $1 AND ${NOT_HIDDEN("topic", 2)} ORDER BY topic`, [who.sub, hid],
  );
  const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE owner_sub = $1 AND ${NOT_HIDDEN("topic", 2)}`, [who.sub, hid]))[0]?.n ?? 0;
  return { state: prefs[0]?.state ?? "off", asked: prefs.length > 0, rows: n, untracked: untracked.map((r) => r.topic) };
}

// Switch it on, pause it, or switch it off. The row is the "asked once" record: its existence says the question was answered.
export async function setAttentionState(db: Db, reg: RegistryReader, who: Identity, state: string): Promise<void> {
  await requireRegistered(reg, REGISTRY.attentionStates, state);
  await db.query(
    `INSERT INTO public.attention_prefs (owner_sub, state) VALUES ($1, $2)
     ON CONFLICT (owner_sub) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
    [who.sub, state],
  );
}

export interface AttentionEventIn {
  topic: string;
  kind: string;
  count?: number;
}

// One INSERT that checks the switch and the don't-track list itself, so a pause or an untrack that lands a moment earlier
// is honoured (no read-then-write gap): nothing is written unless THIS person's state is 'on' and the topic is not theirs to
// skip. The time is the database's (`at` defaults to now()); a caller cannot back-date an event.
export async function recordEvents(db: Db, reg: RegistryReader, who: Identity, events: AttentionEventIn[]): Promise<{ recorded: number }> {
  for (const k of new Set(events.map((e) => e.kind))) await requireRegistered(reg, REGISTRY.attentionKinds, k);
  const rows = await db.query<{ id: number }>(
    `INSERT INTO public.attention_events (owner_sub, topic, kind, count)
     SELECT $1, e.topic, e.kind, e.count FROM unnest($2::text[], $3::text[], $4::int[]) AS e(topic, kind, count)
     WHERE EXISTS (SELECT 1 FROM public.attention_prefs p WHERE p.owner_sub = $1 AND p.state = 'on')
       AND NOT EXISTS (SELECT 1 FROM public.attention_untracked u WHERE u.owner_sub = $1 AND u.topic = e.topic)
     RETURNING id`,
    [who.sub, events.map((e) => e.topic), events.map((e) => e.kind), events.map((e) => e.count ?? 1)],
  );
  return { recorded: rows.length };
}

export async function markUntracked(db: Db, who: Identity, topic: string): Promise<void> {
  await db.query(
    `INSERT INTO public.attention_untracked (owner_sub, topic) VALUES ($1, $2) ON CONFLICT (owner_sub, topic) DO NOTHING`,
    [who.sub, topic],
  );
}

export async function unmarkUntracked(db: Db, who: Identity, topic: string): Promise<void> {
  await db.query(`DELETE FROM public.attention_untracked WHERE owner_sub = $1 AND topic = $2 RETURNING topic`, [who.sub, topic]);
}

// Clear history: every event of the caller's, deleted for good. The typed confirmation is the schema's (AttentionClear).
export async function clearHistory(db: Db, who: Identity): Promise<number> {
  const r = await db.query<{ id: number }>(`/*limit:bulk*/ DELETE FROM public.attention_events WHERE owner_sub = $1 RETURNING id`, [who.sub]);
  return r.length;
}

// The nightly retention job: events older than 12 weeks, of every person, are gone. Not scoped to a caller by design: it
// runs as the process, never for a request, and reads nothing.
export async function purgeOlderThan(db: Db, weeks = RETENTION_WEEKS): Promise<number> {
  const r = await db.query<{ id: number }>(`/*limit:bulk*/ DELETE FROM public.attention_events WHERE at < now() - make_interval(weeks => $1) RETURNING id`, [weeks]);
  return r.length;
}

// ── Library > Insights (rwr-ins-api-a): owner-scoped READS over the caller's own events. No model, no write, no text: the
// statements return topic slugs and counts. EVERY statement filters by owner_sub = $1 (the seam's subject). The ranking,
// windows and trend arithmetic are in logic/insights.ts; what a topic points to is resolved in repo/insights.ts (the tables
// are named only in this file: attention_test.ts A11).

export interface InsightState { state: string; asked: boolean; untracked: string[]; rows: number; oldest_at: string | null }

// The switch, the don't-track list and the oldest held row. Insights show anything only while state is 'on'.
export async function insightState(db: Db, who: Identity): Promise<InsightState> {
  const prefs = await db.query<{ state: string }>(`SELECT state FROM public.attention_prefs WHERE owner_sub = $1`, [who.sub]);
  const hid = await hiddenTopics(db, who);
  const untracked = await db.query<{ topic: string }>(`SELECT topic FROM public.attention_untracked WHERE owner_sub = $1 AND ${NOT_HIDDEN("topic", 2)} ORDER BY topic`, [who.sub, hid]);
  const ev = await db.query<{ n: number; oldest: Date | string | null }>(
    `SELECT count(*)::int AS n, min(at) AS oldest FROM public.attention_events WHERE owner_sub = $1 AND ${NOT_HIDDEN("topic", 2)}`, [who.sub, hid],
  );
  const o = ev[0]?.oldest;
  return {
    state: prefs[0]?.state ?? "off", asked: prefs.length > 0, untracked: untracked.map((r) => r.topic), rows: ev[0]?.n ?? 0,
    oldest_at: o == null ? null : o instanceof Date ? o.toISOString() : String(o),
  };
}

// counts per (topic, kind): in the rank window (null = everything held), the trend window and the prior window
export async function insightCounts(
  db: Db, who: Identity, w: { rank: { from: number; to: number } | null; trend: { from: number; to: number }; prior: { from: number; to: number } },
): Promise<TopicKindCounts[]> {
  const iso = (ms: number) => new Date(ms).toISOString();
  const r = await db.query<{ topic: string; kind: string; rank_n: number | null; trend_n: number | null; prior_n: number | null; last_at: Date | string }>(
    `/*limit:scan*/ SELECT topic, kind,
            COALESCE(sum(count) FILTER (WHERE at >= COALESCE($2::timestamptz, '-infinity') AND at < COALESCE($3::timestamptz, 'infinity')), 0)::int AS rank_n,
            COALESCE(sum(count) FILTER (WHERE at >= $4::timestamptz AND at < $5::timestamptz), 0)::int AS trend_n,
            COALESCE(sum(count) FILTER (WHERE at >= $6::timestamptz AND at < $7::timestamptz), 0)::int AS prior_n,
            max(at) AS last_at
       FROM public.attention_events WHERE owner_sub = $1 AND ${NOT_HIDDEN("topic", 8)} GROUP BY topic, kind ORDER BY topic, kind LIMIT 5000`,
    [who.sub, w.rank ? iso(w.rank.from) : null, w.rank ? iso(w.rank.to) : null, iso(w.trend.from), iso(w.trend.to), iso(w.prior.from), iso(w.prior.to), await hiddenTopics(db, who)],
  );
  return r.map((x) => ({
    topic: x.topic, kind: x.kind, rank_n: x.rank_n ?? 0, trend_n: x.trend_n ?? 0, prior_n: x.prior_n ?? 0,
    last_at: x.last_at instanceof Date ? x.last_at.toISOString() : String(x.last_at),
  }));
}

// counts per (topic, kind, week or day) inside [from, to), for the given topics only; bucket = 'week' | 'day', UTC
export async function insightBuckets(
  db: Db, who: Identity, bucket: "week" | "day", from: number, to: number, topics: string[] | null,
): Promise<BucketCounts[]> {
  const r = await db.query<{ topic: string; kind: string; bucket: string; n: number }>(
    `/*limit:scan*/ SELECT topic, kind, to_char(date_trunc($4, at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, sum(count)::int AS n
       FROM public.attention_events
      WHERE owner_sub = $1 AND at >= $2::timestamptz AND at < $3::timestamptz
        AND ($5::text[] IS NULL OR topic = ANY($5::text[])) AND ${NOT_HIDDEN("topic", 6)}
      GROUP BY 1, 2, 3 ORDER BY 3, 1, 2 LIMIT 20000`,
    [who.sub, new Date(from).toISOString(), new Date(to).toISOString(), bucket, topics, await hiddenTopics(db, who)],
  );
  return r;
}

// the person's LAST action on each topic (kind, when, whole days ago by the database's clock); only their own rows
export async function insightLastActions(db: Db, who: Identity, topics: string[]): Promise<Map<string, { action: string; at: string; days_ago: number }>> {
  if (topics.length === 0) return new Map();
  const r = await db.query<{ topic: string; kind: string; at: Date | string; days_ago: number }>(
    `SELECT DISTINCT ON (topic) topic, kind, at, floor(extract(epoch FROM (now() - at)) / 86400)::int AS days_ago
       FROM public.attention_events WHERE owner_sub = $1 AND topic = ANY($2::text[]) AND ${NOT_HIDDEN("topic", 3)} ORDER BY topic, at DESC, id DESC`,
    [who.sub, topics, await hiddenTopics(db, who)],
  );
  return new Map(r.map((x) => [x.topic, { action: x.kind, at: x.at instanceof Date ? x.at.toISOString() : String(x.at), days_ago: x.days_ago }]));
}

// ── Library > Insights, second half (rwr-ins-api-b): two more owner-scoped reads. Same rules: owner_sub = $1 in every statement, no text.

// which of these topics the caller opened since `sinceIso` (an 'open' event of their own); a topic they stopped tracking is never reported
export async function openedSince(db: Db, who: Identity, topics: string[], sinceIso: string): Promise<Set<string>> {
  if (topics.length === 0) return new Set();
  const r = await db.query<{ topic: string }>(
    `SELECT DISTINCT e.topic FROM public.attention_events e
      WHERE e.owner_sub = $1 AND e.kind = 'open' AND e.at >= $3::timestamptz AND e.topic = ANY($2::text[])
        AND NOT EXISTS (SELECT 1 FROM public.attention_untracked u WHERE u.owner_sub = $1 AND u.topic = e.topic) AND ${NOT_HIDDEN("e.topic", 4)}`,
    [who.sub, topics, sinceIso, await hiddenTopics(db, who)],
  );
  return new Set(r.map((x) => x.topic));
}

// every source id the caller has ever acted on (their own events with a `source:<uuid>` topic): what is "not touched yet" is judged against
// this, so a suggestion never repeats something they already used; another person's events are never read
export async function touchedSourceIds(db: Db, who: Identity): Promise<string[]> {
  const r = await db.query<{ topic: string }>(
    `SELECT DISTINCT topic FROM public.attention_events WHERE owner_sub = $1 AND topic LIKE 'source:%' LIMIT 5000`, [who.sub],
  );
  return r.map((x) => x.topic.slice("source:".length).toLowerCase()).filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x));
}

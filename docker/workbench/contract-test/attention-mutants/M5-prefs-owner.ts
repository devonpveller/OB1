// Attention tracking (research-workbench redesign, rwr-attention-api): the reads and writes over public.attention_prefs,
// attention_untracked and attention_events (init-attention.sql, slot 792).
//
// Per user (07-MULTI-USER): owner_sub is the identity seam's subject_sub; EVERY statement here filters or writes by it, so no
// other person's row is ever selected, counted or deleted. Nothing here reads a shared table, and nothing outside this file
// names these tables (attention_test.ts A11 checks that): no model call, no shared view, no other person's suggestions.
// The tables hold no text: a topic is a slug and the time is the database's.
import type { Db } from "../db.ts";
import { type RegistryReader, requireRegistered, REGISTRY } from "../registry.ts";
import type { Identity } from "../../middleware/identity.ts";

export const RETENTION_WEEKS = 12;

export interface AttentionView {
  state: string;
  asked: boolean;
  rows: number;
  untracked: string[];
}

export async function getAttention(db: Db, who: Identity): Promise<AttentionView> {
  const prefs = await db.query<{ state: string }>(`SELECT state FROM public.attention_prefs WHERE $1::text IS NOT NULL ORDER BY updated_at DESC LIMIT 1`, [who.sub]);
  const untracked = await db.query<{ topic: string }>(
    `SELECT topic FROM public.attention_untracked WHERE owner_sub = $1 ORDER BY topic`, [who.sub],
  );
  const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE owner_sub = $1`, [who.sub]))[0]?.n ?? 0;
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
  const r = await db.query<{ id: number }>(`DELETE FROM public.attention_events WHERE owner_sub = $1 RETURNING id`, [who.sub]);
  return r.length;
}

// The nightly retention job: events older than 12 weeks, of every person, are gone. Not scoped to a caller by design: it
// runs as the process, never for a request, and reads nothing.
export async function purgeOlderThan(db: Db, weeks = RETENTION_WEEKS): Promise<number> {
  const r = await db.query<{ id: number }>(`DELETE FROM public.attention_events WHERE at < now() - make_interval(weeks => $1) RETURNING id`, [weeks]);
  return r.length;
}

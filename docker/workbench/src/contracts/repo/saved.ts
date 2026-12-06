// Saved items (research-workbench redesign, rwr-saved): the reads and writes over public.saved_items (init-saved-items.sql, slot 791).
//
// Per user (07-MULTI-USER): owner_sub is the identity seam's subject_sub; EVERY statement over saved_items here filters or writes by
// it, so another person's saved item is never selected, counted, marked or deleted. A refusal for another person's row (or a row
// that is not there) is ONE answer: false / null, which the route turns into the same 404 body.
//
// A row holds a reference (item kind + id) and nothing else of the item. What the list SHOWS (title, state, reason, topics) is read
// from the item at the time of the request, for the caller alone, by the same visibility rules the shared reads use:
//   source     the shared sources table (lifecycle, suppression reason, tags), the erased ones' tombstone, and the caller's OWN private
//              source (the owner-only function of slot 440);
//   claim      the claims table, with the rule of private-report claims (claimVisibleTo): a claim drawn from a private idea report is
//              shown, counted and offered only to the owner of that report; another person's is not there at all;
//   reference  the reference record, through its source.
// A source or claim that is no longer active shows its STATE and REASON and none of its words (logic/saved.ts hidden()); one the caller
// may not see, or that is gone, shows "unavailable": one answer for both. Nothing here writes to a shared table or calls a model.
import type { Db } from "../db.ts";
import { type RegistryReader, REGISTRY, requireRegistered } from "../registry.ts";
import { sourceRecordState } from "../logic/state.ts";
import { CLAIM_REASON, cut, groupByTopic, hidden, strList, type SavedView, UNAVAILABLE } from "../logic/saved.ts";
import { Conflict, NotFound } from "./lifecycle.ts";
import { claimNotPrivate, claimVisibleTo } from "./private_claims.ts";
import { FOREIGN_HELD_TARGET } from "../../documents/ownership.ts";
import { CLAIM_OF_HIDDEN_SYNTHESIS, seesHiddenSources } from "../logic/hidden.ts";
import type { Identity } from "../../middleware/identity.ts";

export const MAX_SAVED = 5000; // a person's saved items (a bound against a runaway client; nothing is ever trimmed to make room)
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Row {
  id: string;
  item_kind: string;
  item_id: string;
  kind: string;
  read_at: string | null;
  created_at: string;
}
export interface SavedItemOut {
  id: string;
  item_kind: string;
  item_id: string;
  kind: string;
  read: boolean;
  read_at: string | null;
  created_at: string;
  view: SavedView;
}
const COLS = `id::text AS id, item_kind, item_id::text AS item_id, kind, read_at, created_at`;
const iso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

// WHOSE private things the caller may see: only the person themselves. An admin acting as another person (impersonating) or a caller acting
// on someone's behalf is not that person (decision D2, the same rule as the source reader): nothing private is read or offered. A service
// identity never reaches these routes (USER_ONLY).
export const ownerFor = (who: Identity): string | null => (who.impersonating || who.actor !== who.sub || !who.sub ? null : who.sub);

// 42883 (function missing: slot 440 not applied) and 42501 (this role may not call it) read as absent: fail closed
async function privateSource(db: Db, id: string, owner: string): Promise<{ title: string; url: string | null } | null> {
  try {
    const r = await db.query<{ title: string | null; url: string | null }>(`SELECT title, url FROM public.inlet_private_source($1::uuid, $2)`, [id, owner]);
    return r[0] ? { title: r[0].title ?? "", url: r[0].url ?? null } : null;
  } catch (e) {
    const code = (e as { fields?: { code?: string } }).fields?.code;
    if (code === "42883" || code === "42501") return null;
    throw e;
  }
}

// May the caller see this item? One answer for "not there" and "not yours".
async function visible(db: Db, who: Identity, kind: string, id: string): Promise<boolean> {
  const owner = ownerFor(who);
  if (kind === "source") {
    const r = await db.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM public.sources WHERE id = $1) AS ok`, [id]);
    if (r[0]?.ok) return true;
    return owner !== null && (await privateSource(db, id, owner)) !== null;
  }
  if (kind === "claim") {
    // V6 integration (review F2): a claim of a hidden synthesis is an admin's (D1), so for anyone else - an impersonating admin included
    // (seesHiddenSources) - saving its id answers exactly as a missing id does
    const r = await db.query<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM public.claims c WHERE c.id = $1 AND ${claimVisibleTo("c", "$2")} AND ($3::boolean OR NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")})) AS ok`,
      [id, owner, seesHiddenSources(who)],
    );
    return !!r[0]?.ok;
  }
  if (kind === "reference") {
    const r = await db.query<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM public.reference_records r WHERE r.id = $1 AND NOT ${FOREIGN_HELD_TARGET("r.source_id", "$2")}) AS ok`,
      [id, who.sub],
    );
    return !!r[0]?.ok;
  }
  return false;
}

// ── the view of each row, read for the caller ────────────────────────────────────────────────────────────────────────────
interface SrcRow {
  id: string;
  title: string;
  url: string | null;
  lifecycle: string;
  staged: boolean;
  reason: string | null;
  tags: unknown;
}
async function sourceViews(db: Db, who: Identity, ids: string[]): Promise<Map<string, SavedView>> {
  const out = new Map<string, SavedView>();
  if (ids.length === 0) return out;
  const rows = await db.query<SrcRow>(
    `SELECT s.id::text AS id, s.title, s.url, public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) AS lifecycle,
            (s.retracted_at IS NOT NULL AND s.retraction_committed_at IS NULL) AS staged, s.suppression_reason AS reason, s.tags
       FROM public.sources s WHERE s.id = ANY($1::uuid[])`,
    [ids],
  );
  for (const r of rows) {
    const state = sourceRecordState({ lifecycle: r.lifecycle, staged_retract: r.staged });
    out.set(
      r.id,
      state === "active"
        ? { state, reason: null, title: r.title, snippet: null, url: r.url, topics: strList(r.tags), private: false }
        : hidden(state, r.reason ?? (state === "redaction" ? "retraction staged; commits at the next compile" : "retracted (no reason recorded)")),
    );
  }
  const missing = ids.filter((i) => !out.has(i));
  if (missing.length) {
    const tombs = await db.query<{ source_id: string; reason_type: string }>(
      `SELECT source_id::text AS source_id, reason_type FROM public.source_tombstones WHERE source_id = ANY($1::uuid[])`,
      [missing],
    );
    for (const t of tombs) out.set(t.source_id, hidden("erased", t.reason_type));
    const owner = ownerFor(who);
    if (owner !== null) {
      for (const id of missing) {
        if (out.has(id)) continue;
        const p = await privateSource(db, id, owner);
        if (p) out.set(id, { state: "active", reason: null, title: p.title, snippet: null, url: p.url, topics: [], private: true });
      }
    }
  }
  return out;
}

async function claimViews(db: Db, who: Identity, ids: string[]): Promise<Map<string, SavedView>> {
  const out = new Map<string, SavedView>();
  if (ids.length === 0) return out;
  const rows = await db.query<{ id: string; text: string; status: string; thread: string | null; private: boolean; syn_hidden: boolean }>(
    `SELECT c.id::text AS id, c.text, c.status, t.name AS thread, (${claimNotPrivate("c")}) IS NOT TRUE AS private,
            ${CLAIM_OF_HIDDEN_SYNTHESIS("c")} AS syn_hidden
       FROM public.claims c LEFT JOIN public.threads t ON t.id = c.thread_id
      WHERE c.id = ANY($1::uuid[]) AND ${claimVisibleTo("c", "$2")}`,
    [ids, ownerFor(who)],
  );
  // V6 integration (rw-hidden-source-reads D1 x rwr-saved): the claims of a hidden synthesis are an admin's, so a saved claim filed from a
  // hidden (suppressed or cut loose) source reads "unavailable" to anyone else - no text, no topic, not even that it is private
  const seeHidden = seesHiddenSources(who);
  for (const r of rows) {
    if (r.syn_hidden && !seeHidden) {
      out.set(r.id, UNAVAILABLE);
      continue;
    }
    out.set(
      r.id,
      r.status === "active"
        ? { state: "active", reason: null, title: cut(r.text, 300), snippet: null, url: null, topics: r.thread ? [r.thread] : [], private: !!r.private }
        : hidden(r.status, CLAIM_REASON[r.status] ?? null, !!r.private),
    );
  }
  return out;
}

async function referenceViews(db: Db, who: Identity, ids: string[]): Promise<Map<string, SavedView>> {
  const out = new Map<string, SavedView>();
  if (ids.length === 0) return out;
  const rows = await db.query<{ id: string; source_id: string; exact: string | null }>(
    `SELECT r.id::text AS id, r.source_id::text AS source_id, r.selectors #>> '{quote,exact}' AS exact
       FROM public.reference_records r
      WHERE r.id = ANY($1::uuid[]) AND NOT ${FOREIGN_HELD_TARGET("r.source_id", "$2")}`,
    [ids, who.sub],
  );
  const src = await sourceViews(db, who, [...new Set(rows.map((r) => r.source_id))]);
  for (const r of rows) {
    const s = src.get(r.source_id) ?? UNAVAILABLE;
    out.set(r.id, s.state === "active" ? { ...s, snippet: r.exact ? cut(r.exact, 200) : null } : s);
  }
  return out;
}

async function hydrate(db: Db, who: Identity, rows: Row[]): Promise<SavedItemOut[]> {
  const idsOf = (k: string) => [...new Set(rows.filter((r) => r.item_kind === k && UUID_RX.test(r.item_id)).map((r) => r.item_id))];
  const [s, c, f] = await Promise.all([
    sourceViews(db, who, idsOf("source")),
    claimViews(db, who, idsOf("claim")),
    referenceViews(db, who, idsOf("reference")),
  ]);
  const by: Record<string, Map<string, SavedView>> = { source: s, claim: c, reference: f };
  return rows.map((r) => ({
    id: r.id,
    item_kind: r.item_kind,
    item_id: r.item_id,
    kind: r.kind,
    read: r.kind === "reading" && r.read_at !== null,
    read_at: iso(r.read_at),
    created_at: iso(r.created_at) ?? "",
    view: by[r.item_kind]?.get(r.item_id) ?? UNAVAILABLE,
  }));
}

// ── the routes' operations ───────────────────────────────────────────────────────────────────────────────────────────────
export async function unreadCount(db: Db, who: Identity): Promise<number> {
  const r = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub = $1 AND kind = 'reading' AND read_at IS NULL`,
    [who.sub],
  );
  return r[0]?.n ?? 0;
}

export async function listSaved(db: Db, who: Identity, o: { limit: number; kind?: string }) {
  const args: unknown[] = [who.sub];
  let w = "owner_sub = $1";
  if (o.kind) {
    args.push(o.kind);
    w += ` AND kind = $${args.length}`;
  }
  const total = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE ${w}`, args))[0]?.n ?? 0;
  args.push(o.limit);
  // a reading list shows what is unread first; nothing here ever drops an item off the end of a list: the total says how many there are
  const rows = await db.query<Row>(
    `SELECT ${COLS} FROM public.saved_items WHERE ${w} ORDER BY (read_at IS NOT NULL), created_at DESC, id LIMIT $${args.length}`,
    args,
  );
  return { items: await hydrate(db, who, rows), total, unread: await unreadCount(db, who) };
}

export async function favouritesByTopic(db: Db, who: Identity, o: { limit: number }) {
  const total = (await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub = $1 AND kind = 'favourite'`,
    [who.sub],
  ))[0]?.n ?? 0;
  const rows = await db.query<Row>(
    `SELECT ${COLS} FROM public.saved_items WHERE owner_sub = $1 AND kind = 'favourite' ORDER BY created_at DESC, id LIMIT $2`,
    [who.sub, o.limit],
  );
  return { groups: groupByTopic(await hydrate(db, who, rows)), total };
}

// The caller's own rows for ONE item (is it saved, and how): no view, so no read of the item.
export async function savedOfItem(db: Db, who: Identity, itemKind: string, itemId: string) {
  const rows = await db.query<Row>(
    `SELECT ${COLS} FROM public.saved_items WHERE owner_sub = $1 AND item_kind = $2 AND item_id = $3::uuid ORDER BY created_at, id`,
    [who.sub, itemKind, itemId],
  );
  return { saved: rows.map((r) => ({ id: r.id, kind: r.kind, read: r.kind === "reading" && r.read_at !== null })) };
}

async function oneOf(db: Db, who: Identity, id: string): Promise<SavedItemOut | null> {
  const rows = await db.query<Row>(`SELECT ${COLS} FROM public.saved_items WHERE owner_sub = $1 AND id = $2::uuid`, [who.sub, id]);
  return rows[0] ? (await hydrate(db, who, rows))[0] : null;
}

export async function saveItem(db: Db, reg: RegistryReader, who: Identity, b: { item_kind: string; item_id: string; kind: string }): Promise<SavedItemOut> {
  await requireRegistered(reg, REGISTRY.savedItemKinds, b.item_kind);
  await requireRegistered(reg, REGISTRY.savedKinds, b.kind);
  const id = b.item_id.toLowerCase();
  // one answer for "there is no such item" and "it is not yours to see" (a private source or claim of someone else): the same 404
  if (!(await visible(db, who, b.item_kind, id))) throw new NotFound("no such item");
  const args = [who.sub, b.item_kind, id, b.kind];
  // The read-back is a SEPARATE statement (a concurrent identical insert is invisible to the insert's own snapshot), as the dismissals do.
  for (let attempt = 0; attempt < 3; attempt++) {
    const have = await db.query<{ id: string }>(
      `SELECT id::text AS id FROM public.saved_items WHERE owner_sub = $1 AND item_kind = $2 AND item_id = $3::uuid AND kind = $4`,
      args,
    );
    let row = have[0]?.id;
    if (!row) {
      const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub = $1`, [who.sub]))[0]?.n ?? 0;
      if (n >= MAX_SAVED) throw new Conflict(`your saved list is full (${MAX_SAVED}); nothing is removed to make room`);
      const ins = await db.query<{ id: string }>(
        `INSERT INTO public.saved_items (owner_sub, item_kind, item_id, kind) VALUES ($1, $2, $3::uuid, $4)
         ON CONFLICT (owner_sub, kind, item_kind, item_id) DO NOTHING RETURNING id::text AS id`,
        args,
      );
      row = ins[0]?.id;
    }
    if (row) {
      const out = await oneOf(db, who, row);
      if (out) return out;
    }
  }
  throw new Error("saved: neither inserted nor found after 3 tries");
}

// Mark a reading-list item read (or unread again): only the person's own. null = not found (another person's, or missing);
// "favourite" = the person's own, but a favourite has no read mark.
export async function markRead(db: Db, who: Identity, id: string, read: boolean): Promise<SavedItemOut | "favourite" | null> {
  const r = await db.query<{ id: string }>(
    `UPDATE public.saved_items SET read_at = CASE WHEN $3::boolean THEN COALESCE(read_at, now()) ELSE NULL END
      WHERE owner_sub = $1 AND id = $2::uuid AND kind = 'reading' RETURNING id::text AS id`,
    [who.sub, id, read],
  );
  if (r[0]) return await oneOf(db, who, r[0].id);
  const mine = await db.query<{ kind: string }>(`SELECT kind FROM public.saved_items WHERE owner_sub = $1 AND id = $2::uuid`, [who.sub, id]);
  return mine[0] ? "favourite" : null;
}

// Take a saved item away: only the person's own; false (not found) for another person's or a missing one.
export async function unsave(db: Db, who: Identity, id: string): Promise<boolean> {
  const r = await db.query<{ id: string }>(`DELETE FROM public.saved_items WHERE owner_sub = $1 AND id = $2::uuid RETURNING id::text AS id`, [who.sub, id]);
  return r.length > 0;
}

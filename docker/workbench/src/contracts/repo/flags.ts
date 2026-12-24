// Flag for cleanup (research-workbench redesign, rwr-flags-api): the reads and writes over public.user_flags
// (init-flags.sql, slot 500).
//
// Per user (07-MULTI-USER): a flag is the flagger's own context. owner_sub is the identity seam's subject_sub,
// actor_sub who acted; every read filters by owner_sub = who.sub - except an admin's explicit scope=all read -
// and another user's flag by id is NOT FOUND, never forbidden (no existence leak: a refusal for another user's
// row is the same answer as a missing row). A flag changes NOTHING about the flagged item: this file never
// writes to sources, claims or reference_records, it only checks that the item exists (shared knowledge).
import type { Db } from "../db.ts";
import { type RegistryReader, requireRegistered, REGISTRY } from "../registry.ts";
import { BadRequest } from "../logic/scope.ts";
import { Conflict, NotFound } from "./lifecycle.ts";
import { claimVisibleTo } from "./private_claims.ts";
import type { Identity } from "../../middleware/identity.ts";
import { FOREIGN_HELD_TARGET, ownsDocumentPaths, singleDocumentPath } from "../../documents/ownership.ts";

export interface FlagRow {
  id: string;
  item_kind: string;
  item_id: string;
  reason: string;
  note: string;
  from: { kind: string; ref: string };
  state: string;
  created_at: string;
  updated_at: string;
  flagged_by: string | null;
}

interface Raw {
  id: string;
  item_kind: string;
  item_id: string;
  reason: string;
  note: string;
  from_kind: string;
  from_ref: string;
  state: string;
  created_at: string;
  updated_at: string;
  owner_sub: string;
}
const COLS = `id, item_kind, item_id, reason, note, from_kind, from_ref, state, created_at, updated_at, owner_sub`;
const shape = (r: Raw, withOwner: boolean): FlagRow => ({
  id: r.id,
  item_kind: r.item_kind,
  item_id: r.item_id,
  reason: r.reason,
  note: r.note,
  from: { kind: r.from_kind, ref: r.from_ref },
  state: r.state,
  created_at: r.created_at,
  updated_at: r.updated_at,
  flagged_by: withOwner ? r.owner_sub : null,
});

// The shared table that holds each flaggable kind (a lookup, never a write).
const ITEM_TABLE: Record<string, string> = {
  source: "public.sources",
  claim: "public.claims",
  reference: "public.reference_records",
};

// rw-flag-ref-private-src: the record's source is one a flag can name - a shared source, a held source (the foreign-held
// rule above still applies), or an erased one (its tombstone). A source that moved out of public.sources into
// inlet_private_sources (slot 440/470) is none of these. The workbench's database role cannot read inlet_private_sources
// (owner-only functions), and the owner-only function answers only the owner, so the exclusion is stated positively:
// anything not shared, held or erased is a missing record, the same answer for the owner, another person and an admin.
const SHARED_HELD_OR_ERASED_SOURCE = (src: string) =>
  `(EXISTS (SELECT 1 FROM public.sources ss WHERE ss.id::text = (${src})::text)
    OR EXISTS (SELECT 1 FROM public.held_sources hs WHERE hs.id::text = (${src})::text)
    OR EXISTS (SELECT 1 FROM public.source_tombstones st WHERE st.source_id::text = (${src})::text))`;

export interface FlagInput {
  item_kind: string;
  item_id: string;
  reason: string;
  note?: string;
  from: { kind: string; ref: string };
}

export async function createFlag(db: Db, reg: RegistryReader, who: Identity, b: FlagInput): Promise<Made> {
  await requireRegistered(reg, REGISTRY.flagItemKinds, b.item_kind);
  await requireRegistered(reg, REGISTRY.flagReasons, b.reason);
  await requireRegistered(reg, REGISTRY.flagFromKinds, b.from.kind);
  const table = ITEM_TABLE[b.item_kind];
  if (!table) throw new BadRequest(`'${b.item_kind}' cannot be flagged`);
  const fromRef = await checkFrom(db, who, b.from); // the validated path is what is stored (backslashes read as slashes)
  // rw-held-record-residuals (F4): a reference record whose target is another user's held source is part of that
  // held source - for the flagger it is a MISSING record (the same 404 'no such reference'), never an existence oracle.
  // rw-flag-ref-private-src: likewise a record whose source is a PRIVATE (inlet) source, whoever asks (owner, another person,
  // admin): the one 404, no flag row. A private source has no shared record to clean up.
  const found = b.item_kind === "reference"
    ? await db.query<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM ${table} r WHERE r.id = $1 AND NOT ${FOREIGN_HELD_TARGET("r.source_id", "$2")}
         AND ${SHARED_HELD_OR_ERASED_SOURCE("r.source_id")}) AS ok`,
      [b.item_id, who.sub],
    )
    : b.item_kind === "claim"
      // rw-private-claim-reads: a private-report claim that is not the flagger's is a MISSING claim (the same 404), no oracle
      ? await db.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM ${table} c WHERE c.id = $1 AND ${claimVisibleTo("c", "$2")}) AS ok`, [b.item_id, who.sub])
      : await db.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM ${table} WHERE id = $1) AS ok`, [b.item_id]);
  if (!found[0]?.ok) throw new NotFound(`no such ${b.item_kind}`);
  return await insertOnce(db, who, b, fromRef);
}

// rw-flag-once: one OPEN flag per person, kind and item. The rule lives in the database (slot 823: the unique partial index
// uq_user_flags_one_open on (owner_sub, item_kind, item_id) WHERE state = 'open'). The insert is ONE statement that cannot race:
// ON CONFLICT on that index DO NOTHING. A conflict means the person's OWN open flag is already there: it is read back and returned
// as it is (its reason, note and place are NOT changed), marked `already: true`. The conflict key holds owner_sub, so another
// person's flag is never a conflict and is never read here.
//
// Before slot 823 is applied the index is not there and Postgres refuses the ON CONFLICT (42P10, no unique index matches). The
// server then flags as it did before, without the rule. It finds out from that refusal - no query per flag - and does not try again
// for `retryMs`, so the rule starts by itself within that time of the index being created, with no restart; if the index is dropped
// later (the revert) the same refusal switches the rule off again.
export const onceIndex = { absentUntil: 0, retryMs: 30_000, now: () => Date.now() };

const noMatchingIndex = (e: unknown) => (e as { fields?: { code?: string } })?.fields?.code === "42P10";

export interface Made {
  flag: FlagRow;
  already: boolean;
}

async function insertOnce(db: Db, who: Identity, b: FlagInput, fromRef: string, retried = false): Promise<Made> {
  const args = [who.sub, who.actor, b.item_kind, b.item_id, b.reason, b.note ?? "", b.from.kind, fromRef];
  if (onceIndex.now() >= onceIndex.absentUntil) {
    try {
      // a flag withdrawn between the conflict and the read-back leaves nothing to return: the insert is simply tried again
      for (let i = 0; i < 4; i++) {
        const ins = await db.query<Raw>(
          `INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, note, from_kind, from_ref)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (owner_sub, item_kind, item_id) WHERE state = 'open' DO NOTHING RETURNING ${COLS}`,
          args,
        );
        if (ins[0]) return { flag: shape(ins[0], false), already: false };
        const old = await db.query<Raw>(
          `SELECT ${COLS} FROM public.user_flags WHERE owner_sub = $1 AND item_kind = $2 AND item_id = $3 AND state = 'open'
            ORDER BY created_at, id LIMIT 1`,
          [who.sub, b.item_kind, b.item_id],
        );
        if (old[0]) return { flag: shape(old[0], false), already: true };
      }
      throw new Conflict("the flag could not be settled; try again");
    } catch (e) {
      if (!noMatchingIndex(e)) throw e;
      onceIndex.absentUntil = onceIndex.now() + onceIndex.retryMs;
    }
  }
  // slot 823 is not applied (yet): as before, a new row, without the rule
  let r: Raw[];
  try {
    r = await db.query<Raw>(
      `INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, note, from_kind, from_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLS}`,
      args,
    );
  } catch (e) {
    // the operator applied the slot inside the window: the index is there now and refuses this plain insert (23505). That is the
    // rule speaking: forget the "no index" memory and settle it the real way, once (a second refusal is not looped on).
    if (!retried && (e as { fields?: { code?: string } })?.fields?.code === "23505") {
      onceIndex.absentUntil = 0;
      return await insertOnce(db, who, b, fromRef, true);
    }
    throw e;
  }
  return { flag: shape(r[0], false), already: false };
}

// Where the flag was made from must be the flagger's own: a document of theirs, or a source id.
async function checkFrom(db: Db, who: Identity, from: { kind: string; ref: string }): Promise<string> {
  if (from.kind === "document") {
    // one field, one path: read whole (a folder name may hold a space or & , ' ( ) # ?), never scanned
    const path = singleDocumentPath(from.ref);
    if (path === null) throw new BadRequest("from.ref must be a path inside your own documents");
    if (!(await ownsDocumentPaths(db, [path], who))) throw new NotFound("no such document");
    return path;
  } else {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(from.ref)) throw new BadRequest("from.ref must be a source id");
    // a shared source that exists: a private or held source id gets the same refusal as a missing one (no oracle)
    const r = await db.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM public.sources WHERE id = $1) AS ok`, [from.ref]);
    if (!r[0]?.ok) throw new NotFound("no such source");
    return from.ref;
  }
}

export interface ListOpts {
  limit: number;
  state?: string;
  itemKind?: string;
  all: boolean;
  // rw-flag-once: ask for these items only (needs itemKind) and/or read in pages. Without either the answer is the old one.
  itemIds?: string[];
  after?: string; // "" starts a paged read; otherwise a marker an earlier page gave
}

export const MAX_ITEM_IDS = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PG_TS = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:?\d\d)?$/;

// item_ids=a,b,c: uuids, at most MAX_ITEM_IDS, each well formed; a bad list is the caller's error (400).
export function parseItemIds(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const ids = [...new Set(raw.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean))];
  if (ids.length === 0) throw new BadRequest("item_ids is empty");
  if (ids.length > MAX_ITEM_IDS) throw new BadRequest(`item_ids holds at most ${MAX_ITEM_IDS} ids; ask again for the rest`);
  if (!ids.every((x) => UUID_RE.test(x))) throw new BadRequest("item_ids must be ids");
  return ids;
}

const enc = (ca: string, id: string) => btoa(JSON.stringify([ca, id])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function dec(after: string): [string, string] {
  try {
    const j = JSON.parse(atob(after.replace(/-/g, "+").replace(/_/g, "/")));
    if (Array.isArray(j) && j.length === 2 && typeof j[0] === "string" && typeof j[1] === "string" && PG_TS.test(j[0]) && UUID_RE.test(j[1])) {
      return [j[0], j[1]];
    }
  } catch { /* falls through */ }
  throw new BadRequest("after is not a page marker from this list");
}

// The caller's own flags, newest first - or, for an admin's explicit scope=all, everyone's (with who flagged it).
// A paged read (item_ids or after given) also says where the next page starts: `next`, null at the end.
export async function listFlags(db: Db, who: Identity, o: ListOpts) {
  const paged = o.itemIds !== undefined || o.after !== undefined;
  if (o.itemIds && !o.itemKind) throw new BadRequest("item_ids needs item_kind");
  const args: unknown[] = [];
  const where: string[] = [];
  if (!o.all) {
    args.push(who.sub);
    where.push(`owner_sub = $${args.length}`);
  }
  if (o.state) {
    args.push(o.state);
    where.push(`state = $${args.length}`);
  }
  if (o.itemKind) {
    args.push(o.itemKind);
    where.push(`item_kind = $${args.length}`);
  }
  if (o.itemIds) {
    args.push(o.itemIds);
    where.push(`item_id = ANY($${args.length}::uuid[])`);
  }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_flags ${w}`, args))[0].n;
  const pageWhere = [...where];
  if (o.after) {
    const [ca, id] = dec(o.after);
    args.push(ca, id);
    pageWhere.push(`(created_at < $${args.length - 1}::timestamptz OR (created_at = $${args.length - 1}::timestamptz AND id > $${args.length}::uuid))`);
  }
  const pw = pageWhere.length ? `WHERE ${pageWhere.join(" AND ")}` : "";
  args.push(paged ? o.limit + 1 : o.limit);
  const rows = await db.query<Raw & { cursor_at: string }>(
    `SELECT ${COLS}, created_at::text AS cursor_at FROM public.user_flags ${pw} ORDER BY created_at DESC, id LIMIT $${args.length}`,
    args,
  );
  const page = paged ? rows.slice(0, o.limit) : rows;
  const flags = page.map((r) => shape(r, o.all));
  if (!paged) return { flags, total };
  const last = page[page.length - 1];
  return { flags, total, next: rows.length > o.limit && last ? enc(last.cursor_at, last.id) : null };
}

// One flag: the caller's own (or any, for an admin); another user's is not found.
export async function getFlag(db: Db, who: Identity, id: string, admin: boolean): Promise<FlagRow | null> {
  const r = await db.query<Raw>(
    `SELECT ${COLS} FROM public.user_flags WHERE id = $1 AND ($3 OR owner_sub = $2)`,
    [id, who.sub, admin],
  );
  return r[0] ? shape(r[0], admin && r[0].owner_sub !== who.sub) : null;
}

export interface FlagPatch {
  reason?: string;
  note?: string;
  state?: string;
}

// Only the flagger changes a flag (its reason, note, or taking it back); another user's is not found.
export async function updateFlag(db: Db, reg: RegistryReader, who: Identity, id: string, p: FlagPatch): Promise<FlagRow | null> {
  if (p.reason === undefined && p.note === undefined && p.state === undefined) throw new BadRequest("give reason, note or state");
  if (p.reason !== undefined) await requireRegistered(reg, REGISTRY.flagReasons, p.reason);
  if (p.state !== undefined) await requireRegistered(reg, REGISTRY.flagStates, p.state);
  let r: Raw[];
  try {
    r = await db.query<Raw>(
      `UPDATE public.user_flags SET reason = COALESCE($3, reason), note = COALESCE($4, note), state = COALESCE($5, state), updated_at = now()
        WHERE id = $1 AND owner_sub = $2 RETURNING ${COLS}`,
      [id, who.sub, p.reason ?? null, p.note ?? null, p.state ?? null],
    );
  } catch (e) {
    // rw-flag-once: a withdrawn flag put back to open while another open flag of the same person is on the same item. The database
    // (slot 823's index) refuses the whole statement, so nothing changed; the answer is a plain one, never Postgres' own words.
    if ((e as { fields?: { code?: string } })?.fields?.code === "23505") {
      throw new Conflict("This item is already flagged by you with another open flag. Take that one back first, then reopen this one.", { rule: "one_open_flag" });
    }
    throw e;
  }
  return r[0] ? shape(r[0], false) : null;
}

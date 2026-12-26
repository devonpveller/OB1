// Proposed changes to a user document (rwr-doc-changes-api; tables document_changes / document_change_parts, slot 790).
//
// WHAT IT IS. Chat, research and Refine SUGGEST; the person's text moves only when they merge. A change is created from a FULL
// proposed text: the server splits it against the document as it is now into PARTS (line hunks: documents/changes_hunks.ts, the
// property-tested splitter). The person decides each part (accepted | rejected | sent_back | undecided, with an optional comment);
// MERGE writes the accepted parts into the CURRENT text and makes a new version; DISCARD closes it. Merged and discarded changes
// are kept (state), so History can show them.
//
// MERGE NEVER GUESSES. If the document moved on since the change was made, each accepted part is looked for in the text as it is
// now (changes_hunks.ts locate): a part that cannot be placed with certainty is FLAGGED ("no longer fits") and the merge is
// REFUSED, writing nothing; the person decides that part again (reject, send back) and merges the rest. Merge also needs every part
// decided or commented, and at least one accepted part (a merge always makes a new version).
//
// A CITE THAT LEAVES THE DOCUMENT NEVER VANISHES. A merge that removes the last chip or transclusion of a reference the document
// holds puts that cite in the document's "to place" queue (document_pending_refs, slot 630) in the same transaction; if the queue
// has no room the merge is refused before anything is written.
//
// THE ORDER of the merge's writes: the document's path lock, then ONE database transaction that takes the change's row FOR UPDATE,
// does every database write, and only as its LAST step writes the vault file and commits it. A refusal or a failed write before
// the commit rolls the database back and puts the file back as it was.
//
// PRIVACY. A change is its owner's own context. Every statement filters by owner_sub = who.sub IN THE QUERY (parts carry owner_sub
// too and are never reached through the parent alone). Another user's change, a missing one and a malformed id all answer the same
// 404 "no such change", before anything about the change is read; another user's document, an unlisted one and a missing one answer
// 404 "no such document". A response carries no owner, actor or count of anyone else's rows, and an error never echoes input.
// The change's text lives only in these two tables and the owner's responses: no log line, shared row or search carries it.
//
// NO MODEL CALL. origin_class (local | cloud) is recorded as given and returned as it was recorded; nothing here rewrites it.
import type { Identity } from "../middleware/identity.ts";
import type { Db } from "../contracts/db.ts";
import { afterWrite, commitLocked, DocError, type DocDeps, ownedPath, sha256 } from "./repo.ts";
import { HOLDER_KIND, isArchived, isTrashed } from "./paths.ts";
import { withPathLock } from "./path_lock.ts";
import { vaultExists, vaultRead, vaultWrite } from "../util/vault.ts";
import { pendingText, versionsOf } from "./versions.ts";
import { parseChips, parseTransclusions } from "./grammar.ts";
import { applyParts, collide, type Hunk, placesOf, splitHunks, toLines } from "./changes_hunks.ts";

const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NO_CHANGE = "no such change";
export const NO_PART = "no such part";
const NO_DOC = "no such document";

export const TITLE_MAX = 200;
export const REF_MAX = 200;
export const COMMENT_MAX = 2000;
export const TEXT_MAX = 1_000_000; // characters of a proposed text
export const PARTS_MAX = 500; // parts in one change (the table's own check)
export const OPEN_MAX = 50; // open changes on one document
export const QUEUE_MAX = 200; // the to-place queue's bound (contracts/repo/pending_refs.ts MAX_PER_DOCUMENT)
export const LIMIT_DEFAULT = 50;
export const LIMIT_MAX = 200;
export const DECISIONS = ["undecided", "accepted", "rejected", "sent_back"] as const;
export type Decision = typeof DECISIONS[number];
export const STATES = ["open", "merged", "discarded"] as const;
export const ORIGIN_CLASSES = ["local", "cloud"] as const;

const TS = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const CHANGE_COLS = `id::text AS id, path, title, origin_kind, origin_ref, origin_class, state, base_version, base_hash, part_count,
  ${TS("created_at")} AS created_at, CASE WHEN closed_at IS NULL THEN NULL ELSE ${TS("closed_at")} END AS closed_at, merged_version, merged_hash`;
const PART_COLS = `id::text AS id, idx, base_start, old_text, new_text, ctx_before, ctx_after, decision, comment,
  CASE WHEN decided_at IS NULL THEN NULL ELSE ${TS("decided_at")} END AS decided_at`;

interface ChangeRow {
  id: string; path: string; title: string; origin_kind: string; origin_ref: string; origin_class: string; state: string;
  base_version: number | null; base_hash: string; part_count: number; created_at: string; closed_at: string | null;
  merged_version: number | null; merged_hash: string | null;
}
interface PartRow {
  id: string; idx: number; base_start: number; old_text: string; new_text: string; ctx_before: string; ctx_after: string;
  decision: Decision; comment: string; decided_at: string | null;
}

const noChange = () => new DocError(NO_CHANGE, 404);
const noDocument = () => new DocError(NO_DOC, 404);
const lines = toLines;

function hunkOf(p: PartRow): Hunk {
  return { idx: p.idx, start: p.base_start, old: lines(p.old_text), neu: lines(p.new_text), before: lines(p.ctx_before), after: lines(p.ctx_after) };
}

// ── the table (503 until the slot is applied) ───────────────────────────────────────────────────
function missingTable(e: unknown): boolean {
  const code = (e as { fields?: { code?: string } })?.fields?.code ?? (e as { code?: string })?.code;
  const m = String((e as Error)?.message ?? "");
  return code === "42P01" || (/document_change/.test(m) && /does not exist/.test(m));
}
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (missingTable(e)) throw new DocError("proposed changes are not available", 503); // the slot is not applied: fail closed, say nothing about why
    throw e;
  }
}

// ── the caller's own document ───────────────────────────────────────────────────────────────────
async function ownLiveDocument(deps: DocDeps, path: string, who: Identity): Promise<string> {
  let rel: string;
  try {
    rel = await ownedPath(deps.db, path, who);
  } catch (e) {
    if (e instanceof DocError) throw e;
    throw new DocError("path must be a document path (a .md file under documents/)", 400);
  }
  const l = await deps.db.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM public.user_document_listings WHERE path = $1 AND owner_sub = $2) AS ok`, [rel, who.sub],
  );
  if (!l[0]?.ok || !(await vaultExists(rel))) throw noDocument();
  return rel;
}

// ── validation (the shape of what a caller may send) ────────────────────────────────────────────
// deno-lint-ignore no-control-regex
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
function cleanLine(v: unknown, what: string, min: number, max: number): string {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (s.length < min || s.length > max || CTRL.test(s)) {
    throw new DocError(`${what} must be ${min === 0 ? `at most ${max}` : `${min} to ${max}`} characters, with no control characters`, 400);
  }
  return s;
}
function cleanComment(v: unknown): string {
  if (v == null) return "";
  const s = typeof v === "string" ? v.trim() : "";
  if (typeof v !== "string" || Array.from(s).length > COMMENT_MAX || CTRL.test(s.replace(/[\n\r\t]/g, ""))) {
    throw new DocError(`a comment is text of at most ${COMMENT_MAX} characters, with no control characters`, 400);
  }
  return s;
}

// ── reading a document's state (the text now, its hash, its latest version) ─────────────────────
interface DocNow {
  rel: string;
  text: string | null;
  hash: string | null;
  version: number | null;
}
async function docNow(deps: DocDeps, rel: string, who: Identity): Promise<DocNow> {
  if (!(await vaultExists(rel))) return { rel, text: null, hash: null, version: null };
  const text = await vaultRead(rel);
  const versions = await versionsOf(rel, { db: deps.db, who });
  return { rel, text, hash: await sha256(text), version: versions.length ? versions[versions.length - 1].version : null };
}

// ── shaping a change for the response ───────────────────────────────────────────────────────────
function counts(parts: { decision: string; comment: string }[]) {
  const c = { total: parts.length, accepted: 0, rejected: 0, sent_back: 0, undecided: 0, undecided_without_comment: 0 };
  for (const p of parts) {
    c[p.decision as "accepted" | "rejected" | "sent_back" | "undecided"]++;
    if (p.decision === "undecided" && p.comment === "") c.undecided_without_comment++;
  }
  return c;
}

interface Overlap {
  change_id: string;
  title: string;
  part_ids: string[]; // this change's parts that touch
  other_part_ids: string[]; // the other change's parts they touch
}

// Which of the caller's OPEN changes on one document touch each other: located in the document as it is now, two parts collide when
// their places overlap (or an insertion sits inside / at the other's lines). A part that does not fit has no place and is not compared.
function overlapsAmong(now: DocNow, open: { c: ChangeRow; parts: PartRow[] }[]): Map<string, Overlap[]> {
  const out = new Map<string, Overlap[]>(open.map((o) => [o.c.id, []]));
  if (now.text === null) return out;
  const places = open.map((o) => placesOf(now.text!, now.hash === o.c.base_hash, o.parts.map(hunkOf)));
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const mine = new Set<string>();
      const theirs = new Set<string>();
      for (const p of open[i].parts) {
        const a = places[i].get(p.idx);
        if (!a) continue;
        for (const q of open[j].parts) {
          const b = places[j].get(q.idx);
          if (b && collide(a, b)) {
            mine.add(p.id);
            theirs.add(q.id);
          }
        }
      }
      if (mine.size) {
        out.get(open[i].c.id)!.push({ change_id: open[j].c.id, title: open[j].c.title, part_ids: [...mine], other_part_ids: [...theirs] });
        out.get(open[j].c.id)!.push({ change_id: open[i].c.id, title: open[i].c.title, part_ids: [...theirs], other_part_ids: [...mine] });
      }
    }
  }
  return out;
}

async function partsOf(db: Db, who: Identity, ids: string[]): Promise<Map<string, PartRow[]>> {
  const m = new Map<string, PartRow[]>(ids.map((i) => [i, []]));
  if (!ids.length) return m;
  const rows = await db.query<PartRow & { change_id: string }>(
    `SELECT change_id::text AS change_id, ${PART_COLS} FROM public.document_change_parts
      WHERE owner_sub = $1 AND change_id = ANY($2::uuid[]) ORDER BY change_id, idx`, [who.sub, ids],
  );
  for (const r of rows) m.get(r.change_id)?.push(r);
  return m;
}

function summary(c: ChangeRow, parts: PartRow[], now: DocNow | null, overlaps: Overlap[]) {
  const open = c.state === "open";
  const moved = open && now?.hash != null && now.hash !== c.base_hash;
  return {
    id: c.id, path: c.path, title: c.title,
    origin: { kind: c.origin_kind, ref: c.origin_ref, class: c.origin_class },
    state: c.state, base_version: c.base_version,
    // "re-checked against vN": an open change whose document moved on since it was written is checked against the version it
    // is now at (null: the document is as the change found it, or the change is closed)
    re_checked_against: moved ? now!.version : null,
    document_moved_on: moved,
    parts: counts(parts),
    overlaps: overlaps.length,
    created_at: c.created_at, closed_at: c.closed_at, merged_version: c.merged_version,
  };
}

function blockers(c: ChangeRow, parts: PartRow[], fits: Map<number, boolean>, overlaps: Overlap[]): string[] {
  if (c.state !== "open") return [`this change is ${c.state}`];
  const out: string[] = [];
  const k = counts(parts);
  if (k.undecided_without_comment) out.push(`${k.undecided_without_comment} part${k.undecided_without_comment === 1 ? " is" : "s are"} undecided and ha${k.undecided_without_comment === 1 ? "s" : "ve"} no comment`);
  if (!k.accepted) out.push("no part is accepted");
  const nofit = parts.filter((p) => p.decision === "accepted" && fits.get(p.idx) === false).length;
  if (nofit) out.push(`${nofit} accepted part${nofit === 1 ? " no longer fits" : "s no longer fit"} the document as it is now`);
  void overlaps; // an overlap is reported, not a blocker: the second merge is judged on the text the first one left
  return out;
}

async function fullChange(deps: DocDeps, who: Identity, c: ChangeRow, parts: PartRow[]) {
  let now: DocNow | null = null;
  let overlaps: Overlap[] = [];
  const fits = new Map<number, boolean>();
  if (c.state === "open") {
    now = await docNow(deps, c.path, who);
    const same = now.hash === c.base_hash;
    const places = now.text === null ? new Map() : placesOf(now.text, same, parts.map(hunkOf));
    for (const p of parts) fits.set(p.idx, places.get(p.idx) != null);
    const others = await openOf(deps.db, who, c.path);
    const withThis = others.some((o) => o.c.id === c.id) ? others : [...others, { c, parts }];
    overlaps = overlapsAmong(now, withThis).get(c.id) ?? [];
  } else {
    now = null;
  }
  const quotes = c.state === "open" && now?.text != null ? await removedCitesIf(deps, c, parts, now, who) : null;
  return {
    ...summary(c, parts, now, overlaps),
    parts_list: parts.map((p) => ({
      id: p.id, index: p.idx, line: p.base_start + 1, decision: p.decision, comment: p.comment,
      old_text: p.old_text, new_text: p.new_text, context_before: p.ctx_before, context_after: p.ctx_after,
      fit: c.state !== "open" ? null : fits.get(p.idx) ? "fits" : "no_longer_fits",
      decided_at: p.decided_at,
    })),
    overlap_with: overlaps,
    merge: {
      can_merge: c.state === "open" && blockers(c, parts, fits, overlaps).length === 0 && !(quotes && quotes.full),
      blockers: [...blockers(c, parts, fits, overlaps), ...(quotes?.full ? ["the to-place queue has no room for the cites this merge would move there"] : [])],
      cites_to_place: quotes ? quotes.cites.length : 0,
    },
  };
}

async function openOf(db: Db, who: Identity, rel: string) {
  const cs = await db.query<ChangeRow>(
    `SELECT ${CHANGE_COLS} FROM public.document_changes WHERE owner_sub = $1 AND path = $2 AND state = 'open' ORDER BY created_at, id LIMIT ${OPEN_MAX}`,
    [who.sub, rel],
  );
  const pm = await partsOf(db, who, cs.map((c) => c.id));
  return cs.map((c) => ({ c, parts: pm.get(c.id) ?? [] }));
}

// ── the cites a merge would take out of the document ────────────────────────────────────────────
interface Cite {
  reference_id: string;
  source_id: string;
  quote: string;
}
// The reference ids of chips and transclusions in a text.
function citedIn(text: string): Set<string> {
  const t = parseTransclusions(text);
  return new Set([...t.map((x) => x.reference_id), ...parseChips(text, t).map((x) => x.reference_id)]);
}
// The cites the document HOLDS that the text no longer has: they go to the to-place queue (a cite never vanishes).
async function citesLeaving(db: Db, rel: string, before: string, after: string): Promise<Cite[]> {
  const was = citedIn(before);
  const now = citedIn(after);
  const gone = [...was].filter((id) => !now.has(id));
  if (!gone.length) return [];
  return await db.query<Cite>(
    `SELECT r.id::text AS reference_id, r.source_id::text AS source_id, COALESCE(r.selectors #>> '{quote,exact}', '') AS quote
       FROM public.reference_holders h JOIN public.reference_records r ON r.id = h.reference_id
      WHERE h.holder_kind = $1 AND h.holder_ref = $2 AND h.reference_id = ANY($3::uuid[]) ORDER BY h.seq`,
    [HOLDER_KIND, rel, gone],
  );
}
// What the merge of the accepted parts would move to the queue now (a preview for the merge block; the merge itself decides again
// inside its transaction).
async function removedCitesIf(deps: DocDeps, c: ChangeRow, parts: PartRow[], now: DocNow, who: Identity) {
  const accepted = parts.filter((p) => p.decision === "accepted").map(hunkOf);
  if (!accepted.length || now.text === null) return { cites: [] as Cite[], full: false };
  const r = applyParts(now.text, now.hash === c.base_hash, accepted);
  const cites = await citesLeaving(deps.db, c.path, now.text, r.text);
  if (!cites.length) return { cites, full: false };
  const n = (await deps.db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.document_pending_refs WHERE owner_sub = $1 AND path = $2`, [who.sub, c.path],
  ))[0].n;
  return { cites, full: n + cites.length > QUEUE_MAX };
}

// ── create ──────────────────────────────────────────────────────────────────────────────────────
export interface CreateInput {
  path: unknown;
  title: unknown;
  proposed_text: unknown;
  origin_kind: unknown;
  origin_ref?: unknown;
  origin_class?: unknown;
}

export async function createChange(deps: DocDeps, input: CreateInput, who: Identity) {
  const rel = await ownLiveDocument(deps, typeof input.path === "string" ? input.path : "", who);
  const title = cleanLine(input.title, "a change's title", 1, TITLE_MAX);
  const kind = typeof input.origin_kind === "string" ? input.origin_kind : "";
  if (!/^[a-z][a-z0-9_.:-]{0,31}$/.test(kind)) throw new DocError("origin_kind is a short lower-case label such as chat, research or refine", 400);
  const ref = input.origin_ref == null ? "" : cleanLine(input.origin_ref, "origin_ref", 0, REF_MAX);
  const cls = input.origin_class == null ? "local" : String(input.origin_class);
  if (!(ORIGIN_CLASSES as readonly string[]).includes(cls)) throw new DocError("origin_class is local or cloud", 400);
  const proposed = input.proposed_text;
  if (typeof proposed !== "string") throw new DocError("proposed_text is the full text the change proposes", 400);
  if (proposed.length > TEXT_MAX) throw new DocError(`proposed_text is at most ${TEXT_MAX} characters`, 400);
  if (proposed.includes("\u0000")) throw new DocError("proposed_text must not contain a NUL character", 400);

  return await withPathLock(rel, async () => {
    if (!(await vaultExists(rel))) throw noDocument(); // looked at again inside the lock
    const now = await docNow(deps, rel, who);
    const hunks = splitHunks(now.text!, proposed);
    if (!hunks.length) throw new DocError("the proposed text is the same as the document: there is nothing to change", 400);
    if (hunks.length > PARTS_MAX) throw new DocError(`the proposal splits into more than ${PARTS_MAX} parts: propose it in smaller changes`, 400);
    const id = await guarded(() =>
      deps.db.tx(async (t) => {
        // the bound and the insert are ONE step: the lock serialises the creates of one (owner, document)
        await t.query(`/*limit:lock*/ SELECT pg_advisory_xact_lock(hashtextextended($1 || '|' || $2, 790))`, [who.sub, rel]);
        const open = (await t.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM public.document_changes WHERE owner_sub = $1 AND path = $2 AND state = 'open'`, [who.sub, rel],
        ))[0].n;
        if (open >= OPEN_MAX) throw new DocError(`this document has ${OPEN_MAX} open changes: merge or discard some first`, 409);
        const c = await t.query<{ id: string }>(
          `INSERT INTO public.document_changes (owner_sub, actor_sub, path, title, origin_kind, origin_ref, origin_class, base_version, base_hash, part_count)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text AS id`,
          [who.sub, who.actor, rel, title, kind, ref, cls, now.version, now.hash, hunks.length],
        );
        await t.query(
          `INSERT INTO public.document_change_parts (change_id, owner_sub, idx, base_start, old_text, new_text, ctx_before, ctx_after)
           SELECT $1::uuid, $2, i, s, o, n, b, a FROM unnest($3::int[], $4::int[], $5::text[], $6::text[], $7::text[], $8::text[]) AS u(i, s, o, n, b, a)`,
          [c[0].id, who.sub, hunks.map((h) => h.idx), hunks.map((h) => h.start), hunks.map((h) => h.old.join("")), hunks.map((h) => h.neu.join("")),
            hunks.map((h) => h.before.join("")), hunks.map((h) => h.after.join(""))],
        );
        return c[0].id;
      })
    ).catch((e) => {
      // the document's listing went away between the check and the insert (a delete forever): it is a missing document
      if ((e as { fields?: { code?: string } })?.fields?.code === "23503") throw noDocument();
      throw e;
    });
    return await readChange(deps, who, id);
  });
}

// ── reads ───────────────────────────────────────────────────────────────────────────────────────
async function loadChange(db: Db, who: Identity, id: string): Promise<{ c: ChangeRow; parts: PartRow[] }> {
  if (!UUIDISH.test(id)) throw noChange();
  const c = (await guarded(() =>
    db.query<ChangeRow>(`SELECT ${CHANGE_COLS} FROM public.document_changes WHERE id = $1 AND owner_sub = $2`, [id, who.sub])
  ))[0];
  if (!c) throw noChange();
  return { c, parts: (await partsOf(db, who, [c.id])).get(c.id) ?? [] };
}

export async function readChange(deps: DocDeps, who: Identity, id: string) {
  const { c, parts } = await loadChange(deps.db, who, id);
  return await fullChange(deps, who, c, parts);
}

export async function listChanges(deps: DocDeps, who: Identity, opts: { path?: string; state?: string; limit?: number } = {}) {
  let rel: string | null = null;
  if (opts.path) rel = await ownLiveDocumentOrListed(deps, opts.path, who);
  const state = opts.state ?? "open";
  if (state !== "all" && !(STATES as readonly string[]).includes(state)) throw new DocError("state is open, merged, discarded or all", 400);
  const limit = Math.min(Math.max(opts.limit ?? LIMIT_DEFAULT, 1), LIMIT_MAX);
  const args: unknown[] = [who.sub];
  let where = "owner_sub = $1";
  if (rel) { args.push(rel); where += ` AND path = $${args.length}`; }
  const tally = await guarded(() =>
    deps.db.query<{ state: string; n: number }>(`SELECT state, count(*)::int AS n FROM public.document_changes WHERE ${where} GROUP BY state`, args)
  );
  const total = { open: 0, merged: 0, discarded: 0 };
  for (const r of tally) total[r.state as keyof typeof total] = r.n;
  const listArgs = [...args];
  let listWhere = where;
  if (state !== "all") { listArgs.push(state); listWhere += ` AND state = $${listArgs.length}`; }
  listArgs.push(limit);
  const cs = await deps.db.query<ChangeRow>(
    `SELECT ${CHANGE_COLS} FROM public.document_changes WHERE ${listWhere} ORDER BY created_at DESC, id LIMIT $${listArgs.length}`, listArgs,
  );
  const pm = await partsOf(deps.db, who, cs.map((c) => c.id));
  // each document's state and its open changes are read once
  const docs = new Map<string, { now: DocNow; ov: Map<string, Overlap[]> }>();
  const out = [];
  for (const c of cs) {
    let d = docs.get(c.path);
    if (c.state === "open" && !d) {
      const now = await docNow(deps, c.path, who);
      d = { now, ov: overlapsAmong(now, await openOf(deps.db, who, c.path)) };
      docs.set(c.path, d);
    }
    out.push(summary(c, pm.get(c.id) ?? [], c.state === "open" ? d!.now : null, c.state === "open" ? d!.ov.get(c.id) ?? [] : []));
  }
  return { path: rel, counts: total, total: state === "all" ? total.open + total.merged + total.discarded : total[state as keyof typeof total], changes: out };
}

// A list read names a document the caller owns; a trashed or archived one is still theirs (History shows its changes).
async function ownLiveDocumentOrListed(deps: DocDeps, path: string, who: Identity): Promise<string> {
  let rel: string;
  try {
    rel = await ownedPath(deps.db, path, who);
  } catch (e) {
    if (e instanceof DocError) throw e;
    throw new DocError("path must be a document path (a .md file under documents/)", 400);
  }
  const l = await deps.db.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM public.user_document_listings WHERE path = $1 AND owner_sub = $2) AS ok`, [rel, who.sub],
  );
  if (!l[0]?.ok) throw noDocument();
  return rel;
}

// ── decide ──────────────────────────────────────────────────────────────────────────────────────
export interface DecideInput {
  part_id?: unknown;
  decision?: unknown;
  comment?: unknown;
  all?: unknown; // accepted | rejected: every part still undecided
}

// Lock the change's row for the length of the transaction (the same row a merge locks): a decision and a merge never interleave.
async function lockChange(t: Db, who: Identity, id: string): Promise<ChangeRow> {
  if (!UUIDISH.test(id)) throw noChange();
  const c = (await t.query<ChangeRow>(
    `SELECT ${CHANGE_COLS} FROM public.document_changes WHERE id = $1 AND owner_sub = $2 FOR UPDATE`, [id, who.sub],
  ))[0];
  if (!c) throw noChange();
  return c;
}
const closed = (c: ChangeRow) => new DocError(`this change is already ${c.state}`, 409);

export async function decideParts(deps: DocDeps, who: Identity, id: string, input: DecideInput) {
  if (!UUIDISH.test(id)) throw noChange();
  const hasAll = input.all != null;
  const hasPart = input.part_id != null;
  if (hasAll === hasPart) throw new DocError("name one part (part_id) or all of the undecided ones (all), not both and not neither", 400);
  let decision: Decision | null = null;
  if (input.decision != null) {
    if (typeof input.decision !== "string" || !(DECISIONS as readonly string[]).includes(input.decision)) {
      throw new DocError(`decision is one of ${DECISIONS.join(", ")}`, 400);
    }
    decision = input.decision as Decision;
  }
  if (hasAll) {
    if (input.all !== "accepted" && input.all !== "rejected") throw new DocError("all is accepted or rejected", 400);
    if (input.comment != null) throw new DocError("a comment belongs to one part", 400);
    decision = input.all;
  }
  const comment = input.comment == null ? null : cleanComment(input.comment);
  if (decision === null && comment === null) throw new DocError("give a decision, a comment, or both", 400);
  await guarded(() =>
    deps.db.tx(async (t) => {
      const c = await lockChange(t, who, id);
      if (c.state !== "open") throw closed(c);
      if (hasAll) {
        await t.query(
          `UPDATE public.document_change_parts SET decision = $3, decided_at = now()
            WHERE change_id = $1 AND owner_sub = $2 AND decision = 'undecided'`, [c.id, who.sub, decision],
        );
        return;
      }
      const pid = typeof input.part_id === "string" ? input.part_id : "";
      if (!UUIDISH.test(pid)) throw new DocError(NO_PART, 404);
      const r = await t.query<{ id: string }>(
        `UPDATE public.document_change_parts SET decision = COALESCE($4, decision), comment = COALESCE($5, comment),
                decided_at = CASE WHEN $4::text IS NULL THEN decided_at ELSE now() END
          WHERE id = $1 AND change_id = $2 AND owner_sub = $3 RETURNING id::text AS id`,
        [pid, c.id, who.sub, decision, comment],
      );
      if (!r[0]) throw new DocError(NO_PART, 404);
    })
  );
  return await readChange(deps, who, id);
}

// ── discard ─────────────────────────────────────────────────────────────────────────────────────
// Closes the change and keeps it readable (state discarded). Discarding a discarded change is the same answer; a merged one cannot be.
export async function discardChange(deps: DocDeps, who: Identity, id: string) {
  if (!UUIDISH.test(id)) throw noChange();
  await guarded(() =>
    deps.db.tx(async (t) => {
      const c = await lockChange(t, who, id);
      if (c.state === "merged") throw closed(c);
      if (c.state === "open") {
        await t.query(`UPDATE public.document_changes SET state = 'discarded', closed_at = now() WHERE id = $1 AND owner_sub = $2`, [c.id, who.sub]);
      }
    })
  );
  return await readChange(deps, who, id);
}

// ── merge ───────────────────────────────────────────────────────────────────────────────────────
export async function mergeChange(deps: DocDeps, who: Identity, id: string) {
  if (!UUIDISH.test(id)) throw noChange();
  // the change's own path decides which lock: read it first (owner-filtered), then everything is decided again under the lock
  const first = await loadChange(deps.db, who, id);
  const rel = first.c.path;
  const result = await withPathLock(rel, () =>
    guarded(() =>
      deps.db.tx(async (t) => {
        const c = await lockChange(t, who, id);
        if (c.state !== "open") throw closed(c);
        if (c.path !== rel) throw new DocError("the document moved while merging: try again", 409); // a move runs under this lock; looked at again
        if (isTrashed(rel) || isArchived(rel)) throw new DocError("put the document back from the trash or the archive before merging a change", 400);
        if (!(await vaultExists(rel))) throw noDocument();
        const parts = (await t.query<PartRow>(
          `SELECT ${PART_COLS} FROM public.document_change_parts WHERE change_id = $1 AND owner_sub = $2 ORDER BY idx`, [c.id, who.sub],
        ));
        const k = counts(parts);
        if (k.undecided_without_comment) {
          throw new DocError(
            `${k.undecided_without_comment} part${k.undecided_without_comment === 1 ? " is" : "s are"} undecided and ha${k.undecided_without_comment === 1 ? "s" : "ve"} no comment: decide or comment on every part before merging`,
            409, { reason: "undecided", undecided: k.undecided_without_comment },
          );
        }
        if (!k.accepted) throw new DocError("no part is accepted: there is nothing to merge (discard the change instead)", 409, { reason: "nothing_accepted" });

        // the text is made a version first if it has unsaved changes (as a snapshot does), so the merge is a version of its own
        let versions = await versionsOf(rel, { db: t, who });
        if (await pendingText(rel, versions)) {
          await commitLocked(rel, `documents: edit ${rel}`, who.name);
          versions = await versionsOf(rel, { db: t, who });
        }
        const current = await vaultRead(rel);
        const currentVersion = versions.length ? versions[versions.length - 1].version : null;
        const accepted = parts.filter((p) => p.decision === "accepted");
        const res = applyParts(current, (await sha256(current)) === c.base_hash, accepted.map(hunkOf));
        if (res.unfit.length) {
          const bad = accepted.filter((p) => res.unfit.includes(p.idx)).map((p) => p.id);
          throw new DocError(
            `${bad.length} accepted part${bad.length === 1 ? " no longer fits" : "s no longer fit"} the document as it is now (re-checked against v${currentVersion ?? 0}): nothing was merged; decide ${bad.length === 1 ? "it" : "them"} again`,
            409, { reason: "no_longer_fits", no_longer_fits: bad, re_checked_against: currentVersion },
          );
        }
        if (res.text === current) throw new DocError("the accepted parts change nothing: the document already has them", 409, { reason: "no_change" });

        // a cite that leaves the document goes to the to-place queue, in this transaction; no room = refused before any write
        const cites = await citesLeaving(t, rel, current, res.text);
        let queued = 0;
        if (cites.length) {
          await t.query(`/*limit:lock*/ SELECT pg_advisory_xact_lock(hashtextextended($1 || '|' || $2, 630))`, [who.sub, rel]);
          const n = (await t.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM public.document_pending_refs WHERE owner_sub = $1 AND path = $2`, [who.sub, rel],
          ))[0].n;
          if (n + cites.length > QUEUE_MAX) {
            throw new DocError(`this document's to-place queue has no room for the ${cites.length} cite${cites.length === 1 ? "" : "s"} this merge would move there: place or remove some first`, 409, { reason: "queue_full" });
          }
          for (const q of cites) {
            const r = await t.query<{ id: string }>(
              `INSERT INTO public.document_pending_refs (owner_sub, actor_sub, path, source_id, section, quote, added_from)
               VALUES ($1, $2, $3, $4, '', $5, 'change')
               ON CONFLICT (owner_sub, path, (COALESCE(source_id::text, 'claim:' || claim_id::text)), md5(quote)) DO NOTHING RETURNING id::text AS id`,
              [who.sub, who.actor, rel, q.source_id, q.quote],
            );
            if (r[0]) queued++; // an identical cite already waiting is already in the queue: it is not lost either
          }
        }

        const mergedVersion = (currentVersion ?? 0) + 1;
        const mergedHash = await sha256(res.text);
        await t.query(
          `UPDATE public.document_changes SET state = 'merged', closed_at = now(), merged_version = $3, merged_hash = $4 WHERE id = $1 AND owner_sub = $2`,
          [c.id, who.sub, mergedVersion, mergedHash],
        );

        // the LAST step: the file. A failure puts it back and rolls the transaction back.
        try {
          await vaultWrite(rel, res.text);
          await afterWrite(deps, rel, res.text, who);
          await commitLocked(rel, `documents: merge change into ${rel}`, who.name);
        } catch (e) {
          await vaultWrite(rel, current).catch(() => {});
          await afterWrite(deps, rel, current, who).catch(() => {});
          throw e;
        }
        return { version: mergedVersion, applied: res.applied.length, cites_to_place: cites.length, cites_queued: queued };
      })
    )
  );
  return { ...result, change: await readChange(deps, who, id) };
}

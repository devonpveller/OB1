// What "Used in this chat" reads and writes (rwr-chat-used-panel). Every call goes through lib/api.ts (the one door) for the subject the server
// resolves; this file names no person, keeps nothing in the browser and never puts a title, a quote or a server's text into a message.
// The routes are the workbench's own, all landed (this item adds none):
//   READ   contract/sources/<id>/reader                the claims placed in each passage of a cited shared source (source-data readReader)
//   WRITE  Add to references    POST contract/documents/pending-refs {path, source_id|claim_id, added_from: "chat"}   (library-data addToPlace)
//          Add to Coverage      POST contract/gaps {path, text, origin: "user"}                                      (coverage-data addGap)
//          Save for reading     POST contract/saved {item_kind, item_id, kind: "reading"}                             (saved-data saveItem)
//          Flag it              POST contract/flags {item_kind, item_id, reason: "other", from}                       (flag-data flagItem)
// A route that does not exist is NOT invented: the chat records which SOURCES an answer cited, not which claims; the claims listed are the
// ones placed in the cited passages (see used-model.ts). A route that said "the claims this answer used" would replace that derivation.
import { api, ApiError } from "../../lib/api";
import { outcomeOf } from "../../lib/lost-answer";
import { PENDING_URL } from "../library/library-data";
import { addGap, cleanText, GAP_MAX, chars } from "../document-editor/coverage-data";
import { saveItem } from "../saved/saved-data";
import { NotAvailable, readIdea } from "../ideas/ideas-data";
import type { ClaimsRead, UsedRow } from "./used-model";

export const READ_CONCURRENCY = 3;
export type Action = "refs" | "coverage" | "save" | "flag";
export { ACTION_WORD } from "./used-say";

// why one row did not go through, in the app's own words' keys
export type Why = "forbidden" | "stopped" | "flags-timeout" | "flags-unread" | "flags-incomplete" | "maybe" | "too-long" | "gone" | "full" | "no-document" | "refused" | "failed" | "not-claim" | "changed" | "signed-out" | "unknown";
export type Out = { ok: true; already: boolean } | { ok: false; why: Why };
const OK: Out = { ok: true, already: false };
const ALREADY: Out = { ok: true, already: true };

// The claims placed in each passage of one shared source; a 404 is "gone" (not there for this person: one answer whatever the reason).
// Read here and NOT through source-data's readReader, which cuts a claim to 2,000 UTF-16 units: a claim's words are carried WHOLE from the route to the
// write (the reader route itself cuts nothing), and the one rule about how long a text Coverage takes is coverageText() below.
export async function readClaimsOf(sourceId: string): Promise<ClaimsRead> {
  try {
    const { data } = await api<any>("GET", `/workbench/contract/sources/${encodeURIComponent(sourceId)}/reader`);
    if (!data || typeof data !== "object" || !Array.isArray(data.chunks)) return { state: "failed" };
    if (data.private === true) return { state: "gone" }; // a private source is named by state only: its claims are never listed
    const byChunk = new Map<number, { id: string; text: string }[]>();
    for (const c of data.chunks) {
      if (!c || !Number.isInteger(c.idx) || !Array.isArray(c.claims)) return { state: "failed" };
      const list: { id: string; text: string }[] = [];
      for (const x of c.claims) if (x && typeof x.claim_id === "string" && typeof x.text === "string" && !list.some((y) => y.id === x.claim_id)) list.push({ id: x.claim_id, text: x.text });
      if (list.length) byChunk.set(c.idx, list);
    }
    return { state: "ok", byChunk };
  } catch (e) { return e instanceof ApiError && e.status === 404 ? { state: "gone" } : { state: "failed" }; }
}

// at most `limit` reads at once; each result is reported when the WHOLE batch is in (the panel changes once per answer, never row by row)
export async function readClaimsBatch(ids: readonly string[], isStale: () => boolean, limit = READ_CONCURRENCY): Promise<Map<string, ClaimsRead>> {
  const out = new Map<string, ClaimsRead>();
  let at = 0;
  const worker = async () => {
    while (at < ids.length && !isStale()) {
      const id = ids[at++];
      out.set(id.toLowerCase(), await readClaimsOf(id));
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, ids.length) }, worker));
  return out;
}

// ── the four writes, one row at a time (each returns a typed outcome; none throws) ──
// THE one map from what came back to why a row did not go through, for all four actions: an answer from the server with a 4xx is a refusal (the server
// KNOWS it did not take it: 403 forbidden, 400 and 422 refused, any other 4xx "failed"); a 5xx, a dropped connection or an answer the page cannot read is
// "maybe" (the server may have kept it: a route can fail after its write, and the page cannot tell). `by` names the statuses an action reads in its own way.
export function outOfError(e: unknown, by: Readonly<Record<number, Out>> = {}): Out {
  if (e instanceof ApiError && outcomeOf(e) === "refused") {
    if (e.status in by) return by[e.status];
    if (e.status === 403) return { ok: false, why: "forbidden" };
    if (e.status === 400 || e.status === 422) return { ok: false, why: "refused" };
    return { ok: false, why: "failed" };
  }
  return { ok: false, why: "maybe" };
}
export async function writeRefs(path: string, r: UsedRow): Promise<Out> {
  try {
    await api("POST", PENDING_URL, { path, ...(r.kind === "source" ? { source_id: r.id } : { claim_id: r.id }), added_from: "chat" });
    return OK;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return (e.body?.detail as { pending_ref_id?: unknown } | undefined)?.pending_ref_id ? ALREADY : { ok: false, why: "full" };
    if (e instanceof ApiError && e.status === 404) return { ok: false, why: /document/.test(String(e.body?.error ?? "")) ? "no-document" : "gone" };
    return outOfError(e);
  }
}
// THE one rule for the text Coverage is sent (schemas/gaps.ts TEXT: 2000 CHARACTERS, counted as code points, on the text the route trims): the claim's whole
// words, control characters as spaces, trimmed. A text longer than that is refused, never cut.
export const COVERAGE_MAX = GAP_MAX;
export function coverageText(raw: string): { text: string } | { why: "refused" | "too-long" } {
  const text = cleanText(raw);
  if (!text) return { why: "refused" };
  if (chars(text) > COVERAGE_MAX) return { why: "too-long" };
  return { text };
}
export async function writeCoverage(path: string, r: UsedRow): Promise<Out> {
  if (r.kind !== "claim") return { ok: false, why: "not-claim" };
  const t = coverageText(r.text);
  if ("why" in t) return { ok: false, why: t.why };
  try { await addGap(path, t.text, "user"); return OK; } catch (e) {
    return outOfError(e, { 409: ALREADY, 404: { ok: false, why: "no-document" } });
  }
}
export async function writeSave(r: UsedRow): Promise<Out> {
  const o = await saveItem({ kind: r.kind, id: r.id }, "reading");
  if (o.kind === "saved") return OK; // the server keeps one row per item and kind: saving twice is the same row
  if (o.kind === "failed") return o.status !== undefined && outcomeOf(new ApiError(o.status, {})) === "refused" ? outOfError(new ApiError(o.status, {})) : { ok: false, why: "maybe" };
  return { ok: false, why: o.kind };
}
// ── Flag it: ONE function (flagOnce) is the only way to flag, for the bar, the row and Retry ──
// The server keeps ONE open flag per person and item (rw-flag-once, slot 823) and answers a repeat with the first flag and `already_flagged: true`; before
// that slot is applied it does not, so right before a batch the person's own OPEN flags are read, ONCE per kind of row in it (the newest 500 of one kind:
// the route can also page and filter by item, which this page does not use yet), and only what is not there is sent. Retry reads again. The read has the same person and epoch check as a write, before it starts and before its
// answer is used, and it gives up after FLAG_READ_TIMEOUT.ms (the request is aborted: api() takes a signal, as on rwr-doc-details-fid). A read that fails,
// times out or is incomplete (more open flags of that kind than the route returns) sends nothing for that kind and says which. The person check also stays
// before every single write (runBatch). A flag made elsewhere between the read and the write (another tab, a late landing) is the server's to catch: its
// answer says so and the row counts as "already", never as newly flagged (postFlag).
export const FLAG_READ_LIMIT = 500;
export const FLAG_READ_TIMEOUT = { ms: 12000 };
// the check of who is signed in ends like any other read: after this long without an answer it is "unknown" (nothing is sent; the panel is never stuck)
export const GUARD_TIMEOUT = { ms: 12000 };
export async function within<T>(p: Promise<T>, otherwise: T, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<T>((res) => { t = setTimeout(() => res(otherwise), ms); })]); } finally { if (t) clearTimeout(t); }
}
type FlagRead = { ok: true; has: ReadonlySet<string> } | { ok: false; why: Why | "stale" };
export async function readOpenFlags(kind: "source" | "claim", guard: Guard): Promise<FlagRead> {
  const g1 = await guard();
  if (g1 !== "ok") return { ok: false, why: g1 };
  let data: any;
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<"timeout">((res) => { timer = setTimeout(() => { ctl.abort(); res("timeout"); }, FLAG_READ_TIMEOUT.ms); });
    const got = await Promise.race([api<any>("GET", `/workbench/contract/flags?state=open&item_kind=${kind}&limit=${FLAG_READ_LIMIT}`, undefined, { signal: ctl.signal }), timeout]);
    if (got === "timeout") return { ok: false, why: "flags-timeout" };
    data = got.data;
  } catch { return { ok: false, why: "flags-unread" }; } finally { if (timer) clearTimeout(timer); }
  const g2 = await guard(); // the answer is used only for the person it was asked for
  if (g2 !== "ok") return { ok: false, why: g2 };
  if (!data || !Array.isArray(data.flags) || typeof data.total !== "number") return { ok: false, why: "flags-unread" };
  if (data.total > data.flags.length) return { ok: false, why: "flags-incomplete" };
  const has = new Set<string>();
  for (const f of data.flags) if (f && f.state === "open" && f.item_kind === kind && typeof f.item_id === "string") has.add(`${kind}:${f.item_id.toLowerCase()}`);
  return { ok: true, has };
}
// what the person has flagged already, for the rows' labels only (never used to decide a write)
export async function readFlaggedForDisplay(guard: Guard): Promise<Set<string> | null> {
  const a = await readOpenFlags("source", guard), b = await readOpenFlags("claim", guard);
  return a.ok && b.ok ? new Set([...a.has, ...b.has]) : null;
}
// one read per kind of row in the batch, right before it
export type FlagSnapshot = Map<"source" | "claim", FlagRead>;
export async function readFlagSnapshot(rows: readonly UsedRow[], guard: Guard): Promise<FlagSnapshot> {
  const snap: FlagSnapshot = new Map();
  for (const kind of ["source", "claim"] as const) if (rows.some((r) => r.kind === kind)) snap.set(kind, await readOpenFlags(kind, guard));
  return snap;
}
async function postFlag(r: UsedRow, from: { kind: "document" | "source"; ref: string }): Promise<Out> {
  try {
    const { data } = await api<any>("POST", "/workbench/contract/flags", { item_kind: r.kind, item_id: r.id, reason: "other", from: { kind: from.kind, ref: from.ref } });
    if (!data || typeof data.id !== "string") return { ok: false, why: "maybe" };
    return data.already_flagged === true ? ALREADY : OK; // an older server answers without the field: a new flag
  } catch (e) {
    return outOfError(e, { 404: { ok: false, why: "gone" } });
  }
}
export async function flagOnce(r: UsedRow, from: { kind: "document" | "source"; ref: string }, snap: FlagSnapshot): Promise<Out> {
  const read = snap.get(r.kind);
  if (!read) return { ok: false, why: "unknown" }; // no read was made for this kind: nothing is sent
  if (!read.ok) return { ok: false, why: read.why === "stale" ? "unknown" : read.why }; // a stale page is dropped by the batch's own guard right after
  if (read.has.has(`${r.kind}:${r.id.toLowerCase()}`)) return ALREADY;
  return postFlag(r, from);
}

// the idea's own document (an idea chat's references and Coverage go there), or null: it has none yet, or it could not be read
// a read that failed is NOT "no document": it is "failed" (a card with Retry); a 404 is "gone" (the idea itself is not there: no Retry can help)
export async function ideaDocument(id: string): Promise<{ path: string; title: string } | null | "failed" | "gone"> {
  try { return (await readIdea(id)).document; } catch (e) { return e instanceof NotAvailable ? "gone" : "failed"; }
}

export type Guard = () => Promise<"ok" | "stale" | "changed" | "signed-out" | "unknown">;
export type RowResult = { state: "done" | "already" | "failed" | "skipped"; why?: Why };
export type BatchResult = { stale: boolean; rows: Map<string, RowResult> };

// Run one write over the ticked rows, ONE AT A TIME, and say what happened to each. The guard (the page's epoch AND who is signed in) is
// asked before EACH write, so a person who changed halfway stops the rest: those rows are "skipped", never written under the new person.
// `done` holds the rows already written (this page, this action, this target): they are not sent again, so Retry never writes one twice.
export type BatchOpts = { onProgress?: (n: number, total: number) => void; stop?: () => boolean };
export async function runBatch(rows: readonly UsedRow[], write: (r: UsedRow) => Promise<Out>, guard: Guard, done: Set<string>, tag: string, opts: BatchOpts = {}): Promise<BatchResult> {
  const res = new Map<string, RowResult>();
  let halted: Why | null = null;
  const total = rows.filter((r) => !done.has(tag + "|" + r.key)).length;
  let started = 0;
  for (const r of rows) {
    const k = tag + "|" + r.key;
    if (done.has(k)) { res.set(r.key, { state: "already" }); continue; }
    if (opts.stop?.()) { res.set(r.key, { state: "skipped", why: "stopped" }); continue; } // Stop: what was started is finished, the rest is not started
    if (halted) { res.set(r.key, { state: "skipped", why: halted }); continue; }
    const g = await guard();
    if (g === "stale") return { stale: true, rows: res };
    if (g !== "ok") { halted = g; res.set(r.key, { state: "skipped", why: g }); continue; }
    if (opts.stop?.()) { res.set(r.key, { state: "skipped", why: "stopped" }); continue; } // Stop is asked again right before the write, after the check of who is signed in
    opts.onProgress?.(++started, total);
    const o = await write(r);
    if (o.ok) { done.add(k); res.set(r.key, { state: o.already ? "already" : "done" }); }
    else res.set(r.key, { state: "failed", why: o.why });
  }
  return { stale: false, rows: res };
}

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
import { readReader } from "../source/source-data";
import { addToPlace } from "../library/library-data";
import { addGap, cleanText, GAP_MAX, chars } from "../document-editor/coverage-data";
import { saveItem } from "../saved/saved-data";
import { readMyFlags } from "../../components/flag/flag-data";
import { readIdea } from "../ideas/ideas-data";
import type { ClaimsRead, UsedRow } from "./used-model";

export const READ_CONCURRENCY = 3;
export type Action = "refs" | "coverage" | "save" | "flag";
export const ACTION_WORD: Record<Action, string> = { refs: "Add to references", coverage: "Add to Coverage", save: "Save for reading", flag: "Flag it" };

// why one row did not go through, in the app's own words' keys
export type Why = "maybe" | "too-long" | "gone" | "full" | "no-document" | "refused" | "failed" | "not-claim" | "changed" | "signed-out" | "unknown";
export type Out = { ok: true; already: boolean } | { ok: false; why: Why };
const OK: Out = { ok: true, already: false };
const ALREADY: Out = { ok: true, already: true };

// the claims placed in each passage of one shared source; a 404 is "gone" (not there for this person: one answer whatever the reason)
export async function readClaimsOf(sourceId: string): Promise<ClaimsRead> {
  try {
    const r = await readReader(sourceId);
    if (!r) return { state: "gone" };
    if (r.isPrivate) return { state: "gone" }; // a private source is named by state only: its claims are never listed
    const byChunk = new Map<number, { id: string; text: string }[]>();
    for (const c of r.chunks) if (c.claims.length) byChunk.set(c.idx, c.claims.map((x) => ({ id: x.claimId, text: x.text })));
    return { state: "ok", byChunk };
  } catch { return { state: "failed" }; }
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
export async function writeRefs(path: string, r: UsedRow): Promise<Out> {
  const o = await addToPlace(path, { kind: r.kind, id: r.id }, "chat");
  if (o === "added") return OK;
  if (o === "already") return ALREADY;
  return { ok: false, why: o === "full" ? "full" : o === "gone" ? "gone" : o === "no-document" ? "no-document" : "failed" };
}
export async function writeCoverage(path: string, r: UsedRow): Promise<Out> {
  if (r.kind !== "claim") return { ok: false, why: "not-claim" };
  // the claim's FULL words, never the shortened title. At or above what the route takes (the reader hands over at most 2000 characters, so a text of
  // exactly that length may itself have been cut) nothing is sent: the row says so and stays ticked
  const text = cleanText(r.text);
  if (!text) return { ok: false, why: "refused" };
  if (chars(text) >= GAP_MAX) return { ok: false, why: "too-long" };
  try { await addGap(path, text, "user"); return OK; } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 409) return ALREADY;
      if (e.status === 404) return { ok: false, why: "no-document" };
      if (e.status === 400 || e.status === 422) return { ok: false, why: "refused" };
    }
    return { ok: false, why: "failed" };
  }
}
export async function writeSave(r: UsedRow): Promise<Out> {
  const o = await saveItem({ kind: r.kind, id: r.id }, "reading");
  if (o.kind === "saved") return OK; // the server keeps one row per item and kind: saving twice is the same row
  return { ok: false, why: o.kind };
}
// A flag has no dedupe on the server (flags.ts inserts; init-flags.sql has no unique rule), so an answer that never came back is NOT "not flagged":
// a network failure or a 5xx is "maybe" (the server may have saved it), and the retry reads the person's own flags first (readFlagged).
export async function writeFlag(r: UsedRow, from: { kind: "document" | "source"; ref: string }): Promise<Out> {
  try {
    const { data } = await api<any>("POST", "/workbench/contract/flags", { item_kind: r.kind, item_id: r.id, reason: "other", from: { kind: from.kind, ref: from.ref } });
    return data && typeof data.id === "string" ? OK : { ok: false, why: "maybe" };
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) {
      if (e.status === 404) return { ok: false, why: "gone" };
      if (e.status === 400 || e.status === 422) return { ok: false, why: "refused" };
      return { ok: false, why: "failed" }; // another refusal (401, 403, 409 ...): the server answered, so nothing was saved
    }
    return { ok: false, why: "maybe" };
  }
}

// The person's own open flags, by row key ("source:<id>" / "claim:<id>", ids lower-cased): what they have already flagged, also from an earlier visit.
// null = it could not be read (or not all of it was read): the panel then offers no flag it cannot tell from a second one.
export async function readFlagged(): Promise<Set<string> | null> {
  try {
    const r = await readMyFlags(500);
    if (r.total > r.flags.length) return null;
    const out = new Set<string>();
    for (const f of r.flags) if (f.state === "open" && (f.item.kind === "source" || f.item.kind === "claim")) out.add(`${f.item.kind}:${String(f.item.id).toLowerCase()}`);
    return out;
  } catch { return null; }
}

// the idea's own document (an idea chat's references and Coverage go there), or null: it has none yet, or it could not be read
// a read that failed is NOT "no document": it is "failed" (the panel then shows a card with Retry)
export async function ideaDocument(id: string): Promise<{ path: string; title: string } | null | "failed"> {
  try { return (await readIdea(id)).document; } catch { return "failed"; }
}

export type Guard = () => Promise<"ok" | "stale" | "changed" | "signed-out" | "unknown">;
export type RowResult = { state: "done" | "already" | "failed" | "skipped"; why?: Why };
export type BatchResult = { stale: boolean; rows: Map<string, RowResult> };

// Run one write over the ticked rows, ONE AT A TIME, and say what happened to each. The guard (the page's epoch AND who is signed in) is
// asked before EACH write, so a person who changed halfway stops the rest: those rows are "skipped", never written under the new person.
// `done` holds the rows already written (this page, this action, this target): they are not sent again, so Retry never writes one twice.
export async function runBatch(rows: readonly UsedRow[], write: (r: UsedRow) => Promise<Out>, guard: Guard, done: Set<string>, tag: string): Promise<BatchResult> {
  const res = new Map<string, RowResult>();
  let halted: Why | null = null;
  for (const r of rows) {
    const k = tag + "|" + r.key;
    if (done.has(k)) { res.set(r.key, { state: "already" }); continue; }
    if (halted) { res.set(r.key, { state: "skipped", why: halted }); continue; }
    const g = await guard();
    if (g === "stale") return { stale: true, rows: res };
    if (g !== "ok") { halted = g; res.set(r.key, { state: "skipped", why: g }); continue; }
    const o = await write(r);
    if (o.ok) { done.add(k); res.set(r.key, { state: o.already ? "already" : "done" }); }
    else res.set(r.key, { state: "failed", why: o.why });
  }
  return { stale: false, rows: res };
}

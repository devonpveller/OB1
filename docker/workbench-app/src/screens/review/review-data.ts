// What the Review screen reads and writes (rwr-doc-review). Every call goes through lib/api.ts (the one door); this file never names a
// user, never sends a user field, and keeps nothing in the browser (no storage, no cache, no title). The routes are the workbench's own
// (routes/documents_changes.ts); the server decides whose change a row is, and another person's change, a missing one and a malformed id
// answer the same 404, so this file turns every such answer into ONE fixed sentence and the page cannot tell them apart either.
//   GET  documents/changes?path=&state=all&limit=   { path, counts: {open, merged, discarded}, total, changes: [summary] }
//   GET  documents/changes/:id                      the summary + parts_list + overlap_with + merge { can_merge, blockers, cites_to_place }
//   POST documents/changes/:id/decide { part_id, decision?, comment? } | { all: accepted | rejected }   -> the change again
//   POST documents/changes/:id/merge                { version, applied, cites_to_place, cites_queued, change }
//   POST documents/changes/:id/discard              -> the change again (state discarded, kept readable)
import { api, ApiError } from "../../lib/api";
import { ownWords } from "../../lib/failure-text";

export const COMMENT_MAX = 2000;       // the server's limit on a comment (characters)
export const LIST_LIMIT = 200;         // the server's maximum page of changes
export const NO_CHANGE = "There is no such change."; // one sentence for "missing", "malformed" and "someone else's"

export type Decision = "undecided" | "accepted" | "rejected" | "sent_back";
export type State = "open" | "merged" | "discarded";
export type Origin = { kind: string; ref: string; cls: "local" | "cloud" | "" };
export type Counts = { total: number; accepted: number; rejected: number; sent_back: number; undecided: number; undecided_without_comment: number };
export type Summary = {
  id: string; title: string; origin: Origin; state: State; base: number | null; recheckedAgainst: number | null; movedOn: boolean;
  parts: Counts; overlaps: number; createdAt: string; mergedVersion: number | null;
};
export type Part = {
  id: string; index: number; line: number; decision: Decision; comment: string; oldText: string; newText: string; before: string; after: string;
  fit: "fits" | "no_longer_fits" | null;
};
export type Overlap = { changeId: string; title: string; partIds: string[] };
export type Change = Summary & { partsList: Part[]; overlapWith: Overlap[]; canMerge: boolean; blockers: string[]; citesToPlace: number };
export type Listing = { counts: { open: number; merged: number; discarded: number }; changes: Summary[] };
export type Merged = { version: number; applied: number; citesToPlace: number; change: Change };

const UNEXPECTED = "unexpected answer";
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const num = (x: unknown) => (Number.isInteger(x) ? (x as number) : null);
const DECISIONS: Decision[] = ["undecided", "accepted", "rejected", "sent_back"];

function counts(c: any): Counts {
  if (!isObj(c)) throw new Error(UNEXPECTED);
  const g = (k: string) => (Number.isInteger(c[k]) && c[k] >= 0 ? (c[k] as number) : (() => { throw new Error(UNEXPECTED); })());
  return { total: g("total"), accepted: g("accepted"), rejected: g("rejected"), sent_back: g("sent_back"), undecided: g("undecided"), undecided_without_comment: g("undecided_without_comment") };
}

export function summaryOf(d: any): Summary {
  if (!isObj(d) || typeof d.id !== "string" || typeof d.title !== "string" || !["open", "merged", "discarded"].includes(d.state)) throw new Error(UNEXPECTED);
  const o = isObj(d.origin) ? d.origin : {};
  return {
    id: d.id, title: d.title, state: d.state,
    origin: { kind: typeof o.kind === "string" ? o.kind : "", ref: typeof o.ref === "string" ? o.ref : "", cls: o.class === "cloud" ? "cloud" : o.class === "local" ? "local" : "" },
    base: num(d.base_version), recheckedAgainst: num(d.re_checked_against), movedOn: d.document_moved_on === true,
    parts: counts(d.parts), overlaps: num(d.overlaps) ?? 0, createdAt: typeof d.created_at === "string" ? d.created_at : "", mergedVersion: num(d.merged_version),
  };
}

export function changeOf(d: any): Change {
  const s = summaryOf(d);
  if (!Array.isArray(d.parts_list) || !isObj(d.merge) || !Array.isArray(d.merge.blockers)) throw new Error(UNEXPECTED);
  const partsList: Part[] = d.parts_list.map((p: any) => {
    if (!isObj(p) || typeof p.id !== "string" || !DECISIONS.includes(p.decision) || typeof p.old_text !== "string" || typeof p.new_text !== "string") throw new Error(UNEXPECTED);
    return {
      id: p.id, index: num(p.index) ?? 0, line: num(p.line) ?? 1, decision: p.decision, comment: typeof p.comment === "string" ? p.comment : "",
      oldText: p.old_text, newText: p.new_text, before: typeof p.context_before === "string" ? p.context_before : "", after: typeof p.context_after === "string" ? p.context_after : "",
      fit: p.fit === "fits" || p.fit === "no_longer_fits" ? p.fit : null,
    };
  });
  const overlapWith: Overlap[] = (Array.isArray(d.overlap_with) ? d.overlap_with : []).filter((o: any) => isObj(o) && typeof o.change_id === "string")
    .map((o: any) => ({ changeId: o.change_id, title: typeof o.title === "string" ? o.title : "", partIds: Array.isArray(o.part_ids) ? o.part_ids.filter((x: unknown) => typeof x === "string") : [] }));
  return { ...s, partsList, overlapWith, canMerge: d.merge.can_merge === true, blockers: d.merge.blockers.filter((b: unknown) => typeof b === "string"), citesToPlace: num(d.merge.cites_to_place) ?? 0 };
}

export async function readChanges(path: string, state: "all" | "open" = "all"): Promise<Listing> {
  const { data } = await api<any>("GET", `/workbench/documents/changes?path=${encodeURIComponent(path)}&state=${state}&limit=${LIST_LIMIT}`);
  if (!isObj(data) || !Array.isArray(data.changes) || !isObj(data.counts)) throw new Error(UNEXPECTED);
  const c = data.counts;
  return { counts: { open: num(c.open) ?? 0, merged: num(c.merged) ?? 0, discarded: num(c.discarded) ?? 0 }, changes: data.changes.map(summaryOf) };
}

const url = (id: string, verb = "") => `/workbench/documents/changes/${encodeURIComponent(id)}${verb}`;
// The document's whole file text (front matter included): what the parts' line numbers count in. Used only to name where a part is (its
// heading, its paragraph); a failed or missing read changes nothing but those labels.
export async function readDocText(path: string): Promise<string> {
  const { data } = await api<any>("GET", `/workbench/documents/file?path=${encodeURIComponent(path)}`);
  if (!isObj(data) || typeof data.content !== "string") throw new Error(UNEXPECTED);
  return data.content;
}
export async function readChange(id: string, signal?: AbortSignal): Promise<Change> {
  const { data } = await api<any>("GET", url(id), undefined, signal ? { signal } : {});
  return changeOf(data);
}
export async function decidePart(id: string, partId: string, what: { decision?: Decision; comment?: string }, signal?: AbortSignal): Promise<Change> {
  const { data } = await api<any>("POST", url(id, "/decide"), { part_id: partId, ...what }, signal ? { signal } : {});
  return changeOf(data);
}
export async function decideAll(id: string, all: "accepted" | "rejected", signal?: AbortSignal): Promise<Change> {
  const { data } = await api<any>("POST", url(id, "/decide"), { all }, signal ? { signal } : {});
  return changeOf(data);
}
export async function mergeChange(id: string, signal?: AbortSignal): Promise<Merged> {
  const { data } = await api<any>("POST", url(id, "/merge"), undefined, signal ? { signal } : {});
  if (!isObj(data) || !Number.isInteger(data.version)) throw new Error(UNEXPECTED);
  return { version: data.version, applied: num(data.applied) ?? 0, citesToPlace: num(data.cites_to_place) ?? 0, change: changeOf(data.change) };
}
export async function discardChange(id: string, signal?: AbortSignal): Promise<Change> {
  const { data } = await api<any>("POST", url(id, "/discard"), undefined, signal ? { signal } : {});
  return changeOf(data);
}

// -- after a LOST answer (lib/lost-answer.ts): the change is read again and these say what it shows --
// One table per action: landed (the read shows the write), notLanded (it shows the state from before), other (it shows something else: another person or device
// decided, merged or discarded first), unsure (the read failed too). Each is true in the state that picks it, and none says who did it.
export type Verdict = "landed" | "not-landed" | "other";
export type LostWords = { landed: (c: Change) => string; notLanded: string; other: (c: Change) => string; unsure: string };
const BACK = "The answer did not come back";
const mergedAs = (c: Change) => `merged as v${c.mergedVersion ?? "?"}`;
const nowShows = (c: Change) => c.state === "merged" ? `The change is now ${mergedAs(c)}.` : c.state === "discarded" ? "The change is now discarded." : "";
export const LOST: Record<"decide" | "all" | "comment" | "merge" | "discard", LostWords> = {
  decide: { landed: () => `${BACK}. The part now shows your decision.`, notLanded: "The decision was not saved. Nothing was changed.",
    other: (c) => nowShows(c) || "Not saved as you chose: the part now shows the decision the server holds.", unsure: `${BACK}, so this decision may or may not have been saved.` },
  all: { landed: () => `${BACK}. The parts now show your decisions.`, notLanded: "The decisions were not saved. Nothing was changed.",
    other: (c) => nowShows(c) || "Not saved as you chose: the parts now show the decisions the server holds.", unsure: `${BACK}, so these decisions may or may not have been saved.` },
  comment: { landed: () => `${BACK}. The part now shows your comment.`, notLanded: "The comment was not saved. Nothing was changed.",
    other: (c) => nowShows(c) || "Not saved as you wrote it: the part now shows what the server holds.", unsure: `${BACK}, so this comment may or may not have been saved.` },
  merge: { landed: (c) => `${BACK}. The change is now ${mergedAs(c)}.`, notLanded: "Not merged. Nothing was changed.",
    other: (c) => c.state === "discarded" ? "Not merged: the change is discarded." : "Not merged: the change is not in the state it was in.", unsure: `${BACK}, so this change may or may not be merged. Merge and Discard wait until it can be read.` },
  discard: { landed: () => `${BACK}. The change is now discarded.`, notLanded: "Not discarded. Nothing was changed.",
    other: (c) => c.state === "merged" ? `Not discarded: the change is already ${mergedAs(c)}.` : "Not discarded: the change is not in the state it was in.", unsure: `${BACK}, so this change may or may not be discarded. Merge and Discard wait until it can be read.` },
};
/** What a read of the change shows for a decision on one part. */
export function verdictDecide(before: Change, c: Change, partId: string, decision: Decision): Verdict {
  const p = c.partsList.find((x) => x.id === partId);
  if (c.state !== "open") return "other";
  if (p && p.decision === decision) return "landed";
  const b = before.partsList.find((x) => x.id === partId);
  return p && b && p.decision === b.decision && p.comment === b.comment ? "not-landed" : "other";
}
export function verdictComment(before: Change, c: Change, partId: string, text: string): Verdict {
  const p = c.partsList.find((x) => x.id === partId);
  if (c.state !== "open") return "other";
  if (p && p.decision === "sent_back" && p.comment === text) return "landed";
  const b = before.partsList.find((x) => x.id === partId);
  return p && b && p.decision === b.decision && p.comment === b.comment ? "not-landed" : "other";
}
export function verdictAll(before: Change, c: Change, how: Decision): Verdict {
  if (c.state !== "open") return "other";
  const was = before.partsList.filter((p) => p.decision === "undecided");
  const now = new Map(c.partsList.map((p) => [p.id, p.decision]));
  if (was.every((p) => now.get(p.id) === how)) return "landed";
  if (was.every((p) => now.get(p.id) === "undecided")) return "not-landed";
  return "other";
}
export const verdictMerge = (c: Change): Verdict => c.state === "merged" ? "landed" : c.state === "open" ? "not-landed" : "other";
export const verdictDiscard = (c: Change): Verdict => c.state === "discarded" ? "landed" : c.state === "open" ? "not-landed" : "other";

// A failure the person can read. A 404 (missing, malformed, someone else's, an unknown part) is always the one fixed sentence; any other
// 4xx shows the server's own short reason (it never echoes the caller's input); anything else says nothing was changed.
export function reviewProblem(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    if (e.status === 404) return NO_CHANGE;
    if (ownWords(e) && e.message && e.message.length < 300) return e.message;
  }
  return fallback;
}

// ── in words ──
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const ORIGIN_WORDS: Record<string, string> = { chat: "a chat", research: "a research run", refine: "Refine" };
export function originText(o: Origin): string {
  const what = ORIGIN_WORDS[o.kind] ?? "another tool";
  const how = o.cls === "cloud" ? "made with a cloud model" : o.cls === "local" ? "made on this machine" : "";
  return `Proposed by ${what}${how ? `, ${how}` : ""}.`;
}
// "2 accepted, 1 rejected, 1 sent back, 3 undecided (1 of them with a comment)"
export function summaryText(k: Counts): string {
  const bits: string[] = [];
  if (k.accepted) bits.push(`${k.accepted} accepted`);
  if (k.rejected) bits.push(`${k.rejected} rejected`);
  if (k.sent_back) bits.push(`${k.sent_back} sent back`);
  if (k.undecided) {
    const withComment = k.undecided - k.undecided_without_comment;
    bits.push(`${k.undecided} undecided${withComment ? ` (${withComment} of them with a comment)` : ""}`);
  }
  return `${plural(k.total, "part", "parts")}: ${bits.join(", ") || "none"}`;
}
// what the next version of the document is called when the change is merged now (null when not known)
export const nextVersion = (c: Summary): number | null => { const v = c.recheckedAgainst ?? c.base; return v == null ? null : v + 1; };

// "How you got here": the way the person reached the change, by where it came from (the canvas's wording; the change itself does not
// carry the request text, so these say the way in, not the words).
export function howText(kind: string): string {
  if (kind === "chat") return "Document > Chat about it > a request to change this document.";
  if (kind === "research") return "Document > Coverage > a gap > Draft an addition.";
  if (kind === "refine") return "Document > highlight a passage > Refine > Propose a change.";
  return "another tool proposed it for this document.";
}
// The link back to where it came from (null when there is nowhere to go): a chat opens Chat, a research run opens that run, Refine goes back to the document.
export function originLink(o: Origin, docRef: string): { href: string; label: string } | null {
  if (o.kind === "research" && o.ref) return { href: "/research?run=" + encodeURIComponent(o.ref), label: "Open the research run" };
  if (o.kind === "chat") return { href: "/chat", label: "Open that chat" };
  if (o.kind === "refine") return { href: docRef ? "/documents/d/" + encodeURIComponent(docRef) : "/documents", label: "Back to the passage" };
  return null;
}
// Why Merge waits, or what it will do. This screen is stricter than the server: a part that is only commented (undecided) still needs a choice.
export function mergeReason(c: Change): string {
  const k = c.parts;
  if (k.undecided > 0) return `Decide every part (accept, reject or send back) before merging: ${k.undecided === 1 ? "1 part is" : `${k.undecided} parts are`} still undecided.`;
  if (k.accepted === 0) return "Nothing accepted: merging would change nothing. Discard instead, or accept a part.";
  if (!c.canMerge) return c.blockers.join(" ") || "The server will not merge this change yet.";
  return `Ready: merging makes v${nextVersion(c) ?? "?"} from the ${plural(k.accepted, "accepted part", "accepted parts")}.`;
}

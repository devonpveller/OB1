// What the Ctrl+K overlay reads and writes (rwr-search). Every call goes through lib/api.ts (the one door), for the subject the
// server resolves: this code never names a person. Search is RETRIEVAL ONLY: no model is called and nothing found here is sent
// anywhere but back to the person's own screen (or, on an "Add", to their own document's to-place list). Nothing is kept in the
// browser: no storage, no module-level copy of a result - a result lives in the state of the dialog that shows it.
import { attentionSubject, topicId, track } from "../lib/attention";
import { api } from "../lib/api";
import { itemFromHit, type MineSearch, type PickerItem, type SearchHit } from "../components/picker";
import { addToPlace, itemUrl, OUTCOME_WHY, type AddOutcome } from "../screens/library/library-data";
import { saveItem } from "../screens/saved/saved-data";
import { readHubs, isBareId } from "../screens/document-editor/topics-data";
import { readHolders, readPending } from "../screens/document-editor/refs-data";
import { hrefOfPath } from "../screens/documents/docs-data";

export const THOUGHTS_URL = "/workbench/contract/own-thoughts/search";
export const THOUGHTS_LIMIT = 25;
export const TOPICS_MAX = 8;

// The person's OWN thoughts: the route answers only for the signed-in person, and for anyone else's words as for no words at all.
// Every row is made a thought and marked private here too, whatever the row says (the picker marks it again).
export const searchMyThoughts: MineSearch = async (q) => {
  const r = await api<{ results?: unknown }>("GET", `${THOUGHTS_URL}?q=${encodeURIComponent(q.trim())}&limit=${THOUGHTS_LIMIT}`);
  const rows = r.data && typeof r.data === "object" ? (r.data as { results?: unknown }).results : undefined;
  if (!Array.isArray(rows)) throw new Error("unexpected answer: no results");
  const out: PickerItem[] = [];
  for (const h of rows as SearchHit[]) {
    if (!h || typeof h.id !== "string" || typeof h.title !== "string") continue;
    out.push({ ...itemFromHit(h), kind: "thought", private: true });
  }
  return out;
};

// The topics of the locked document, by name (a bare id is not a name). A read that fails is no topics: the scope then says so.
export async function readDocumentTopics(path: string): Promise<string[]> {
  try {
    const { hubs } = await readHubs(path);
    const names: string[] = [];
    for (const h of hubs) if (h.title && !isBareId(h.title) && !names.includes(h.title)) names.push(h.title);
    return names.slice(0, TOPICS_MAX);
  } catch { return []; }
}

// What the document already holds: the sources it cites and what waits in its to-place list ("source:<id>" / "claim:<id>", the picker's keys).
// A read that fails is "nothing known" (null): nothing is hidden on a guess.
export async function readHeld(path: string): Promise<Set<string> | null> {
  try {
    const [holders, pending] = await Promise.all([readHolders(path), readPending(path)]);
    const out = new Set<string>();
    for (const h of holders) if (h.source_id) out.add(`source:${h.source_id}`);
    for (const p of pending.rows) { if (p.source_id) out.add(`source:${p.source_id}`); if (p.claim_id) out.add(`claim:${p.claim_id}`); }
    return out;
  } catch { return null; }
}

export const isCitable = (i: Pick<PickerItem, "kind">): i is { kind: "source" | "claim" } => i.kind === "source" || i.kind === "claim";
const ONLY = "only a source or a claim can be added to references";

export type AddSummary = { added: number; already: number; notAdded: { title: string; why: string }[]; heldKeys: string[]; stopped: boolean };
// Add every ticked source and claim to the locked document's to-place list, one request each. `alive()` says whether the same person is
// still on the page: when it is not, nothing more goes out and the summary is dropped by the caller.
export async function addAllToReferences(path: string, items: PickerItem[], alive: () => boolean): Promise<AddSummary> {
  const out: AddSummary = { added: 0, already: 0, notAdded: [], heldKeys: [], stopped: false };
  const as = attentionSubject();
  for (const it of items) {
    if (!isCitable(it)) { out.notAdded.push({ title: it.title, why: ONLY }); continue; }
    if (!alive()) { out.stopped = true; return out; }
    const o: AddOutcome = await addToPlace(path, { kind: it.kind, id: it.id });
    if (!alive()) { out.stopped = true; return out; }
    if (o === "added") { out.added++; out.heldKeys.push(`${it.kind}:${it.id}`); track(topicId(it.kind, it.id), "cite", 1, as); } // attention: the opaque id of what was cited
    else if (o === "already") { out.already++; out.heldKeys.push(`${it.kind}:${it.id}`); }
    else if (o === "no-document") { out.notAdded.push({ title: it.title, why: OUTCOME_WHY["no-document"] }); out.stopped = true; return out; }
    else out.notAdded.push({ title: it.title, why: OUTCOME_WHY[o] });
  }
  return out;
}

export type SaveSummary = { saved: number; notSaved: number; skipped: number; stopped: boolean };
// Save every ticked source and claim for reading (rwr-saved), one request each; a refusal is counted, never shown in the server's words.
export async function saveAllForReading(items: PickerItem[], alive: () => boolean): Promise<SaveSummary> {
  const out: SaveSummary = { saved: 0, notSaved: 0, skipped: 0, stopped: false };
  for (const it of items) {
    if (!isCitable(it)) { out.skipped++; continue; }
    if (!alive()) { out.stopped = true; return out; }
    const r = await saveItem({ kind: it.kind, id: it.id }, "reading");
    if (!alive()) { out.stopped = true; return out; }
    if (r.kind === "saved") out.saved++; else out.notSaved++;
  }
  return out;
}

// Where Enter on a result goes: the item's own screen. A source or a claim opens in the Library; a document in the editor; a topic page has
// no screen of its own yet (the Library, as Home does); a thought has none: it stays private to its owner and nothing opens (null).
export async function openTargetOf(item: PickerItem): Promise<string | null> {
  if (item.kind === "source" || item.kind === "claim") return itemUrl(item.kind, item.id);
  if (item.kind === "document") return (await hrefOfPath(item.id)) ?? "/documents";
  if (item.kind === "thought") return null;
  return "/library";
}

// What the Saved tab and the Save buttons read and write (rwr-saved). Every call goes through lib/api.ts (the one door), for the
// subject the server resolves: this code never names a user. The routes are the saved routes of the workbench contract
// (GET/POST /workbench/contract/saved, GET .../saved/favourites-by-topic, GET .../saved/of-item, PATCH and DELETE .../saved/{id}).
// Nothing read here is stored in the browser, cached across people or logged, and nothing is sent to a model. The words shown
// for a refusal are the app's own, never the server's.
import { attentionSubject, topicId, track } from "../../lib/attention";
import { api, ApiError } from "../../lib/api";

export type SavedKind = "reading" | "favourite";
export type SavedItemKind = "source" | "claim" | "reference";
export type SavedRef = { kind: SavedItemKind; id: string };

export type SavedView = {
  state: string;
  reason: string | null;
  title: string | null;
  snippet: string | null;
  url: string | null;
  topics: string[];
  private: boolean;
};
export type SavedEntry = {
  id: string;
  item: SavedRef;
  kind: SavedKind;
  read: boolean;
  createdAt: string;
  view: SavedView;
};
export type SavedList = { items: SavedEntry[]; total: number; unread: number };
export type TopicGroup = { topic: string | null; items: SavedEntry[] };

export const SAVED_URL = "/workbench/contract/saved";
const ITEM_KINDS = ["source", "claim", "reference"];
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

function entry(x: any): SavedEntry {
  const v = x?.view;
  if (!x || typeof x.id !== "string" || !ITEM_KINDS.includes(x.item_kind) || typeof x.item_id !== "string" || (x.kind !== "reading" && x.kind !== "favourite") ||
    !v || typeof v.state !== "string") throw new Error("unexpected answer");
  return {
    id: x.id, item: { kind: x.item_kind, id: x.item_id }, kind: x.kind, read: x.read === true, createdAt: String(x.created_at ?? ""),
    view: {
      state: v.state, reason: strOrNull(v.reason), title: strOrNull(v.title), snippet: strOrNull(v.snippet), url: strOrNull(v.url),
      topics: Array.isArray(v.topics) ? v.topics.filter((t: unknown): t is string => typeof t === "string") : [], private: v.private === true,
    },
  };
}

export async function readSaved(kind?: SavedKind): Promise<SavedList> {
  const { data } = await api<any>("GET", SAVED_URL + "?limit=500" + (kind ? `&kind=${kind}` : ""));
  if (!data || !Array.isArray(data.items) || typeof data.total !== "number" || typeof data.unread !== "number") throw new Error("unexpected answer");
  return { items: data.items.map(entry), total: data.total, unread: data.unread };
}

export async function readFavourites(): Promise<{ groups: TopicGroup[]; total: number }> {
  const { data } = await api<any>("GET", SAVED_URL + "/favourites-by-topic?limit=500");
  if (!data || !Array.isArray(data.groups) || typeof data.total !== "number") throw new Error("unexpected answer");
  return {
    total: data.total,
    groups: data.groups.map((g: any) => {
      if (!g || !Array.isArray(g.items) || (g.topic !== null && typeof g.topic !== "string")) throw new Error("unexpected answer");
      return { topic: g.topic, items: g.items.map(entry) };
    }),
  };
}

// How this person has saved ONE item (the saved id of each kind), so a star shows on or off. Reads nothing of the item.
// At most this many of-item reads are in flight at once: a list that mounts the buttons on every row (Find sources, up to 125 rows) must not open
// a hundred connections together. A single button's read starts at once, as before.
export const OF_ITEM_LANES = 4;
let ofItemRunning = 0;
const ofItemWaiting: (() => void)[] = [];
async function ofItemTurn<T>(run: () => Promise<T>): Promise<T> {
  if (ofItemRunning >= OF_ITEM_LANES) await new Promise<void>((go) => ofItemWaiting.push(go));
  else ofItemRunning++;
  try { return await run(); } finally {
    const next = ofItemWaiting.shift();
    if (next) next(); else ofItemRunning--; // a waiting read takes this lane over
  }
}
export async function readOfItem(item: SavedRef): Promise<{ reading: string | null; favourite: string | null }> {
  const { data } = await ofItemTurn(() => api<any>("GET", `${SAVED_URL}/of-item?item_kind=${item.kind}&item_id=${encodeURIComponent(item.id)}`));
  if (!data || !Array.isArray(data.saved)) throw new Error("unexpected answer");
  const out = { reading: null as string | null, favourite: null as string | null };
  for (const s of data.saved) {
    if (s && typeof s.id === "string" && s.kind === "reading") out.reading = s.id;
    else if (s && typeof s.id === "string" && s.kind === "favourite") out.favourite = s.id;
  }
  return out;
}

export type SaveOutcome =
  | { kind: "saved"; id: string }
  | { kind: "gone" }     // missing and not-yours are ONE answer
  | { kind: "full" }
  | { kind: "failed"; status?: number }; // status: what the server answered, when it did (a panel that adds, saves or flags tells a refusal from a lost answer by it)

export async function saveItem(item: SavedRef, how: SavedKind): Promise<SaveOutcome> {
  const as = attentionSubject();
  try {
    const { data } = await api<any>("POST", SAVED_URL, { item_kind: item.kind, item_id: item.id, kind: how });
    if (data && typeof data.id === "string") {
      track(item.kind === "reference" ? null : topicId(item.kind, item.id), "save", 1, as); // attention: the item's opaque id, once per save, for the person who saved it
      return { kind: "saved", id: data.id };
    }
    return { kind: "failed" };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 404) return { kind: "gone" };
      if (e.status === 409) return { kind: "full" };
    }
    return { kind: "failed", ...(e instanceof ApiError ? { status: e.status } : {}) };
  }
}

export type TakeOutcome = "removed" | "gone" | "failed";
export async function unsaveItem(savedId: string): Promise<TakeOutcome> {
  try {
    await api("DELETE", `${SAVED_URL}/${encodeURIComponent(savedId)}`);
    return "removed";
  } catch (e) {
    return e instanceof ApiError && e.status === 404 ? "gone" : "failed";
  }
}

export async function markRead(savedId: string, read: boolean): Promise<"ok" | "gone" | "failed"> {
  try {
    await api("PATCH", `${SAVED_URL}/${encodeURIComponent(savedId)}`, { read });
    return "ok";
  } catch (e) {
    return e instanceof ApiError && e.status === 404 ? "gone" : "failed";
  }
}

// ── words ──
export const KIND_WORD: Record<string, string> = { source: "Source", claim: "Claim", reference: "Reference" };
export const STATE_WORD: Record<string, string> = {
  suppressed: "hidden",
  unlinked: "cut loose from the library",
  erased: "erased",
  redaction: "being retracted",
  retracted: "retracted",
  superseded: "replaced by a newer claim",
  unavailable: "no longer available to you",
};
export const isActive = (e: SavedEntry) => e.view.state === "active";
const short = (id: string) => id.slice(0, 8);

// What a row calls itself. An item that is not active shows its STATE instead of any of its words: a hidden, cut-loose, retracted
// or erased item never shows a title.
export function entryLabel(e: SavedEntry): string {
  const name = KIND_WORD[e.item.kind] ?? e.item.kind;
  if (isActive(e) && e.view.title) return e.view.title;
  if (isActive(e)) return `${name} ${short(e.item.id)}`;
  return `${name} ${short(e.item.id)} (${STATE_WORD[e.view.state] ?? e.view.state})`;
}

// Where a saved item opens: the Library's reading tab for a source or a claim; a reference has no screen of its own yet.
export const openHref = (e: SavedEntry): string | null =>
  e.view.state === "unavailable" ? null : e.item.kind === "source" || e.item.kind === "claim" ? `/library?${e.item.kind}=${encodeURIComponent(e.item.id)}` : null;

// useKeptQuery (rwr-r3-memory, R3): every search or filter box keeps the person's LAST QUERY and RECENT QUERIES with the ACCOUNT, on the
// server, and nowhere in the browser. One hook for every box (Ctrl K, Library, Documents, Podcasts, Imports, What's shifting, Find a run, Find sources).
//
//   * A SLOT is the locked document (its path) when one is locked, else the one "general" slot: the two never mix.
//     The Find sources box (rwr-doc-find-tool) names its slot itself (opts.slot): the OPEN document's path, locked or not; a slot that cannot be kept
//     (not a documents/ path) leaves the box working in memory only.
//   * The server holds, per box, one user-tier settings key (slot 808: ui.kept_query.<box>) = {"slots": {<slot>: {"q": last, "recent": [...]}}}:
//     at most 4 slots, 5 recent queries a slot, 80 characters a query. The Find sources box (ORDERED) also keeps "u" on each slot, a use counter: the
//     slot used last has the highest, and the lowest is the one a fifth replaces (the database does not keep the order of the keys). No other box sends it. RESULTS ARE NEVER STORED, not even a count or an id: they are fetched
//     again, and held in MEMORY (below) so reopening a box is instant, then refreshed in the background (stale-while-revalidate).
//   * Nothing here touches localStorage, sessionStorage, a cookie or the console (the structure test and the storage-dump test say so).
//   * The in-memory copy (queries, versions, cached results, queued writes) is dropped by resetState() - a different person on the page, and
//     sign-out - through onStateReset: it can never show the previous person's text. A write of a previous epoch never runs.
//   * x clears the box and KEEPS the recent chips; a chip brings its query (and so its results) back.
//   * Ctrl K's slot may also carry "s", the scope chip last chosen (rwr-search-scope): kept, queued and person-guarded exactly like the query.
//   * A query that cannot be kept (credential-shaped, an invisible or control character) is used for the search and not stored; a typed
//     query longer than 80 characters is stored cut to 80.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError } from "./api";
import { readBack } from "./lost-answer";
import { forgetSettingsRead, readSettings } from "./settings-read";
import { pageSubject, subjectOpts } from "./page-subject";
import { getLockedDocument, onStateReset, stateEpoch, subscribeState } from "./state";

export const KEPT_BOXES = ["ctrl_k", "library", "documents", "podcasts", "imports", "shifting", "runs", "find"] as const;
export type KeptBox = (typeof KEPT_BOXES)[number];
export const keptKey = (box: KeptBox) => `ui.kept_query.${box}`;

// the registry's limits (init-kept-queries.sql)
export const MAX_SLOTS = 4;
export const MAX_RECENT = 5;
export const MAX_LEN = 80;
export const MAX_SLOT_LEN = 200;
export const GENERAL = "general";
export const COMMIT_MS = 700; // how long a typed query rests before it is kept

// the boxes whose slots carry "u", their order of use (the registry's "ordered": init-kept-queries.sql)
const ORDERED: ReadonlySet<KeptBox> = new Set(["find"]);
const useOk = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
// the slot's counter is above every other one
const newest = (slots: Record<string, KeptSlot>, slot: string): boolean => {
  const u = slots[slot]?.u;
  return u !== undefined && Object.entries(slots).every(([id, s]) => id === slot || (s.u ?? 0) < u);
};
function stamp(slots: Record<string, KeptSlot>, slot: string): void {
  if (!slots[slot] || newest(slots, slot)) return;
  slots[slot] = { ...slots[slot], u: 1 + Math.max(0, ...Object.values(slots).map((s) => s.u ?? 0)) };
}
// the scope chips of Ctrl K (rwr-search-scope): the one scope a slot may carry, as "s" (the registry's kept_query_problem() holds the same three words)
export const SCOPE_WORDS = ["document", "library", "library+mine"] as const;
export type KeptScope = (typeof SCOPE_WORDS)[number];
const scopeOk = (v: unknown): v is KeptScope => typeof v === "string" && (SCOPE_WORDS as readonly string[]).includes(v);
export interface KeptSlot {
  q: string;
  recent: string[];
  s?: KeptScope; // the scope last chosen in this slot's box (Ctrl K only today); absent = the box's own default
  u?: number; // order of use (ORDERED boxes only); absent = a value from before it was kept: the oldest
}
interface BoxData {
  slots: Record<string, KeptSlot>;
  version: number;
  loaded: boolean;
  touched: number; // bumped by every local change: a read never overwrites a touched box
  edits: number; // bumped by every local change and never reset: a read that began before a change never overwrites it, even once that change is saved
  pending: number; // writes queued or running
  chain: Promise<unknown>;
  writing: Map<string, number>; // per slot, the writes of its WORDS still queued or running (what a conflict must not take from the other tab's copy)
  used: string[]; // slots in the order this page used them, newest last (what is dropped first when there are more than MAX_SLOTS)
}

// ── who is there (rwr-doc-find-tool round 3) ──
// A kept query is typed text of ONE person. The shell notices a new person on a 30 s timer, so before any request that carries the words this asks the server who is
// signed in NOW. Not the person the page is for: nothing is sent. "other": every box's copy, draft and pending keep is dropped too.
export const WHO_MS = { ms: 8000 };
export async function whoIsThere(owner: string): Promise<"same" | "other" | "unknown"> {
  const r = await readBack((signal) => api<{ subject_sub?: unknown }>("GET", "/workbench/workspace/whoami", undefined, { signal }), WHO_MS.ms);
  const sub = r.ok ? r.value.data?.subject_sub : undefined;
  if (typeof sub !== "string" || sub === "") return "unknown"; // not answered, or signed out: nothing is sent, nothing is dropped (sign-out has its own way)
  return sub === owner ? "same" : "other";
}

// ── what may be kept (mirrors the registry so a bad value fails before a request) ──
const BAD_CHAR = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
const CREDENTIAL = /(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)|(^|[^a-z0-9])bearer\s/i;
const cut = (s: string) => Array.from(s).slice(0, MAX_LEN).join("");
// the form a query is kept in: trimmed, cut to the limit; null = it cannot be kept (empty, credential-shaped, an invisible character)
export function keepable(text: string): string | null {
  const t = cut(text.trim());
  if (t === "" || BAD_CHAR.test(t) || CREDENTIAL.test(t)) return null;
  return t;
}
const slotOk = (id: string) =>
  id === GENERAL ||
  (id.length <= MAX_SLOT_LEN && id.startsWith("documents/") && id.length > "documents/".length && !BAD_CHAR.test(id) && !id.includes("\\") &&
    !id.split("/").some((x) => x === "." || x === "..") && !CREDENTIAL.test(id));
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// What was read, made safe: well-formed slots only, at most the caps (a value another build wrote never breaks the box).
function normalize(v: unknown): Record<string, KeptSlot> {
  const out: Record<string, KeptSlot> = {};
  const slots = v && typeof v === "object" ? (v as { slots?: unknown }).slots : null;
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) return out;
  for (const [id, raw] of Object.entries(slots as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_SLOTS) break;
    if (!slotOk(id) || !raw || typeof raw !== "object") continue;
    const o = raw as { q?: unknown; recent?: unknown; s?: unknown; u?: unknown };
    const recent: string[] = [];
    for (const r of Array.isArray(o.recent) ? o.recent : []) {
      const k = typeof r === "string" ? keepable(r) : null;
      if (k && !recent.some((x) => same(x, k)) && recent.length < MAX_RECENT) recent.push(k);
    }
    out[id] = { q: typeof o.q === "string" ? (o.q === "" ? "" : keepable(o.q) ?? "") : "", recent, ...(scopeOk(o.s) ? { s: o.s } : {}), ...(useOk(o.u) ? { u: o.u } : {}) };
  }
  return out;
}

// ── the in-memory copy of this person's boxes ──
let boxes = new Map<KeptBox, BoxData>();
let myEpoch = stateEpoch();
// bumped by EVERY reset (a person changed, sign-out, a screen's own subject guard): a read, a write, a timer or a draft made under an earlier
// generation never touches the copy of the next one, whatever else is the same
let gen = 0;
type Account = Partial<Record<KeptBox, Record<string, KeptSlot>>>; // what one read found on the account
let loading: Promise<Account | null> | null = null;
let snap = 0;
const subs = new Set<() => void>();
const emit = () => { snap++; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

// Cached results (stale-while-revalidate): MEMORY ONLY, per box + slot + query, dropped with the person. Never sent anywhere.
const RESULT_CAP = 40;
let resultCache = new Map<string, unknown>();
const resultKey = (box: KeptBox, slot: string, q: string) => `${box}\u0001${slot}\u0001${q.trim().toLowerCase()}`;
function cacheResult(key: string, v: unknown) {
  resultCache.delete(key);
  resultCache.set(key, v);
  while (resultCache.size > RESULT_CAP) resultCache.delete(resultCache.keys().next().value as string);
}

// The list a box narrows (Documents, Podcasts, Find a run): the screen's own list read is the box's "results" for a locally narrowed box. It is kept in the same
// in-memory cache (per box + slot), so reopening the screen shows the kept query AND the last list at once, then the screen reads it again in the background.
// MEMORY ONLY: dropped by resetKept() (a person change, sign-out, a screen's subject guard), never stored in the browser or on the server.
export function peekCached<T>(box: KeptBox, what: string): T | undefined {
  fresh();
  return resultCache.get(resultKey(box, currentSlot(), "\u0002" + what)) as T | undefined;
}
export function rememberCached(box: KeptBox, what: string, v: unknown): void {
  fresh();
  cacheResult(resultKey(box, currentSlot(), "\u0002" + what), v);
}

// Forget everything held for the person on this page (nothing is written): the person changed, or signed out.
export function resetKept(announce = true) {
  gen++;
  boxes = new Map();
  resultCache = new Map();
  loading = null;
  myEpoch = stateEpoch();
  if (announce) emit();
}
onStateReset(() => { knownSubject = null; resetKept(); });

// A screen that is drawn for ONE known person says who (its own subject): if it is not the person the copy was read for, the copy is dropped
// before this screen reads it. The shell does the same through resetState(); this is the screen's own guard (it runs while rendering, so it
// announces nothing: the screen reads the fresh copy in the same pass).
let knownSubject: string | null = null;
export function syncKeptSubject(next: string | null | undefined): void {
  if (!next) return;
  if (knownSubject !== null && knownSubject !== next) resetKept(false);
  knownSubject = next;
}
// ACT-AS (fix round 1, Case 11): while an admin acts as a person, that person's kept queries are neither read nor written (the server withholds them and
// refuses writes; this is the app's side, so no box ever starts from, replays or writes a kept query - a replay would put the text into the request
// line the identity seam logs to admin_audit.route). The shell sets it from /workbench/auth/me; a 403 from a kept write sets it too. It is NOT cleared by a
// reset: the next /auth/me answer decides, and until then the safe state (nothing kept) stands.
let actAs = false;
export const isKeptActAs = (): boolean => actAs;
export function setKeptActAs(v: boolean): void {
  if (v === actAs) return;
  actAs = v;
  if (v) resetKept(); // anything already read for the page is dropped
}
// the epoch moved without a reset reaching us (a test, a late import): never serve a copy of a previous epoch
function fresh() {
  if (myEpoch !== stateEpoch()) resetKept();
}

const empty = (): BoxData => ({ slots: {}, version: 0, loaded: false, touched: 0, edits: 0, pending: 0, chain: Promise.resolve(), writing: new Map(), used: [] });
const dataOf = (box: KeptBox): BoxData => {
  let d = boxes.get(box);
  if (!d) { d = empty(); boxes.set(box, d); }
  return d;
};

export const currentSlot = (): string => {
  const d = getLockedDocument();
  return d && slotOk(d.id) ? d.id : GENERAL;
};

// One read of the account (the one shared GET /workbench/settings) fills all seven boxes.
interface SettingOut { key: string; value: unknown; version: number }
// Resolves to what the account held, or null: it was not read (failed, dropped with the person, act-as).
export function loadKept(): Promise<Account | null> {
  fresh();
  if (actAs) {
    for (const box of KEPT_BOXES) { const d = dataOf(box); d.slots = {}; d.version = 0; d.loaded = true; }
    emit();
    return Promise.resolve(null);
  }
  if (loading) return loading;
  const my = gen;
  const edits0 = new Map(KEPT_BOXES.map((b) => [b, dataOf(b).edits] as const)); // what each box had seen of this page's changes when the read began
  const p = (async () => {
    try {
      const data = (await readSettings(pageSubject())) as { settings?: SettingOut[] };
      if (my !== gen) return null;
      const list = Array.isArray(data.settings) ? data.settings : [];
      const account: Account = {};
      for (const box of KEPT_BOXES) {
        const d = dataOf(box);
        const s = list.find((x) => x.key === keptKey(box));
        // the version moves only WITH the slots: a page that keeps its own copy (unsaved changes) keeps the old version too, so its next write is
        // refused as stale and laid over the server's copy, instead of replacing what another tab wrote
        account[box] = normalize(s?.value);
        if (d.touched === 0 && d.edits === edits0.get(box)) { d.slots = { ...account[box] }; d.version = typeof s?.version === "number" ? s.version : 0; }
        d.loaded = true;
      }
      return account;
    } catch {
      // the account could not be read (down, signed out, or the server says the session is someone else's: 412 subject_changed, rwr-callers-subject):
      // nothing is merged, the boxes work in memory and say nothing; the next open tries again
      return null;
    } finally {
      if (my === gen) emit();
    }
  })();
  loading = p;
  void p.then(() => { if (loading === p) loading = null; });
  return p;
}

// What the server should hold for a box: only slots that can be kept, at most MAX_SLOTS (the least recently used here go first; the slot in
// use never goes), only queries that can be kept.
function wire(d: BoxData, keep: string, ordered: boolean): { slots: Record<string, KeptSlot> } {
  const ids = Object.keys(d.slots).filter(slotOk);
  const order = [...ids].sort((a, b) => {
    const ia = a === keep ? Infinity : d.used.indexOf(a), ib = b === keep ? Infinity : d.used.indexOf(b);
    // an ORDERED box: by the stored counter, which outlives the page; else (and between equals) by this page's use
    const byUse = ordered && a !== keep && b !== keep ? (d.slots[b].u ?? 0) - (d.slots[a].u ?? 0) : 0;
    return byUse || ib - ia; // newest used first; never used here: -1 (last)
  });
  const slots: Record<string, KeptSlot> = {};
  for (const id of order.slice(0, MAX_SLOTS)) {
    const s = d.slots[id];
    const recent = s.recent.map(keepable).filter((x): x is string => x !== null).slice(0, MAX_RECENT);
    slots[id] = { q: s.q === "" ? "" : keepable(s.q) ?? "", recent, ...(scopeOk(s.s) ? { s: s.s } : {}), ...(ordered && useOk(s.u) ? { u: s.u } : {}) };
  }
  return { slots };
}

// One queued, versioned write per box. A write of a previous epoch never runs. A refused-as-stale write reads the server's copy, lays this
// page's slot over it and writes once more. words = false: only the slot's order of use changed, so the server's words for it win.
function push(box: KeptBox, slot: string, words = true): Promise<boolean> {
  if (actAs) return Promise.resolve(false); // never written under act-as
  const my = gen;
  // the person this write is for: the page's generation, its state epoch AND the subject it was read for, all re-checked before EACH write
  const myStateEpoch = stateEpoch(), mySubject = knownSubject;
  const still = () => my === gen && myStateEpoch === stateEpoch() && (mySubject === null || mySubject === knownSubject); // a subject first learned meanwhile is the same page, not another person
  const owner = pageSubject() ?? mySubject; // whose words these are (null: a page that knows nobody, as before)
  const d = dataOf(box);
  d.pending++;
  if (words) d.writing.set(slot, (d.writing.get(slot) ?? 0) + 1);
  const run = async (): Promise<boolean> => {
    let saved = false;
    try {
      if (!still()) return false;
      const url = `/workbench/settings/${encodeURIComponent(keptKey(box))}`;
      for (let attempt = 0; attempt < 2; attempt++) {
        // the server is asked who is signed in before EACH write: a page that has not yet noticed a new person sends none of the first one's words
        if (owner !== null) {
          const there = await whoIsThere(owner);
          if (!still()) return false;
          if (there === "other") { resetKept(); return false; }
          if (there !== "same") return false;
        }
        try {
          const { data } = await api<{ version?: number }>("PUT", url, { value: wire(d, slot, ORDERED.has(box)), version: d.version }, subjectOpts());
          if (!still()) return false;
          d.version = typeof data.version === "number" ? data.version : d.version + 1;
          saved = true;
          return true;
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 409 || attempt > 0) throw e;
          forgetSettingsRead();
          const list = ((await readSettings(pageSubject())) as { settings?: SettingOut[] }).settings ?? [];
          if (!still()) return false;
          const s = list.find((x) => x.key === keptKey(box));
          const theirs = normalize(s?.value);
          const merged = { ...theirs };
          for (const [id, n] of d.writing) if (n > 0 && d.slots[id]) merged[id] = d.slots[id];
          if (!merged[slot] && d.slots[slot]) merged[slot] = d.slots[slot];
          if (ORDERED.has(box) && merged[slot]) { merged[slot] = { ...merged[slot], u: undefined }; stamp(merged, slot); } // used now: above theirs
          d.slots = merged;
          d.version = typeof s?.version === "number" ? s.version : 0;
          emit();
        }
      }
      return false;
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) actAs = true; // the server refuses kept writes while acting as someone: stop writing
      return false; // not saved: the page still shows it, the next change writes again
    } finally {
      d.pending--;
      if (words) d.writing.set(slot, (d.writing.get(slot) ?? 1) - 1);
      // everything this page changed is on the account: the next read of the account is trusted again (another browser's change shows)
      if (saved && d.pending === 0 && still()) d.touched = 0;
    }
  };
  const next = d.chain.then(run, run);
  d.chain = next;
  return next as Promise<boolean>;
}

function touch(box: KeptBox, slot: string) {
  const d = dataOf(box);
  d.touched++;
  d.edits++;
  d.used = [...d.used.filter((x) => x !== slot), slot];
  return d;
}

// ── the actions (also usable without React: tests, the shell) ──
// Keep a query as the slot's last one and put it first among the recent ones.
export function keepQuery(box: KeptBox, slot: string, text: string): Promise<boolean> {
  fresh();
  const k = keepable(text);
  if (!slotOk(slot)) return Promise.resolve(false);
  if (k === null) return Promise.resolve(false);
  const was = boxes.get(box)?.slots[slot];
  // already kept (and, where the order is kept, already the one used last): nothing to write, and nothing of this page's is unsaved because of it
  if (was && was.q === k && was.recent[0] !== undefined && same(was.recent[0], k) && (!ORDERED.has(box) || newest(boxes.get(box)!.slots, slot))) {
    const b = dataOf(box);
    b.used = [...b.used.filter((x) => x !== slot), slot];
    return Promise.resolve(true);
  }
  const d = touch(box, slot);
  const cur = d.slots[slot] ?? { q: "", recent: [] };
  d.slots[slot] = { ...cur, q: k, recent: [k, ...cur.recent.filter((r) => !same(r, k))].slice(0, MAX_RECENT) };
  if (ORDERED.has(box)) stamp(d.slots, slot);
  // more than MAX_SLOTS: the ones used least recently here go (wire() decides again at write time)
  emit();
  return push(box, slot);
}
// A kept query was put back into its box: that is a use of its slot (a slot another device has dropped since is put back). At most one write,
// none for a box cleared since, none when the slot is already the one used last ON THE
// ACCOUNT: the page's copy can be older than another device's searches, so a read under way (the one the box's mount began) is waited for and
// judged. That read failed: the copy cannot say, so the use is written (versioned: a newer account refuses it, and the write is laid over theirs).
export function markUsed(box: KeptBox, slot: string): Promise<boolean> {
  fresh();
  if (!ORDERED.has(box) || !slotOk(slot)) return Promise.resolve(false);
  const my = gen, myStateEpoch = stateEpoch();
  const held = boxes.get(box)?.slots[slot]; // what the box was restored from
  if (!held) return Promise.resolve(true);
  // account: undefined = no read under way (the copy is the account's last answer); null = the read failed
  const use = (account?: Account | null): Promise<boolean> => {
    if (my !== gen || myStateEpoch !== stateEpoch()) return Promise.resolve(false); // another person, or signed out, during the wait
    const judged = account === undefined ? boxes.get(box)?.slots : account?.[box];
    if (judged && (judged[slot]?.q === "" || newest(judged, slot))) return Promise.resolve(true);
    const d = touch(box, slot);
    d.slots[slot] ??= held;
    stamp(d.slots, slot); // a copy that wrongly thinks itself the newest has an older version too: refused, then stamped above theirs
    emit();
    return push(box, slot, false);
  };
  return loading ? loading.then(use) : use();
}
// The x: the box is empty, the recent queries stay.
export function clearQuery(box: KeptBox, slot: string): Promise<boolean> {
  fresh();
  if (!slotOk(slot)) return Promise.resolve(false);
  const d = touch(box, slot);
  const cur = d.slots[slot];
  if (!cur || cur.q === "") { emit(); return Promise.resolve(true); }
  d.slots[slot] = { ...cur, q: "", recent: cur.recent };
  emit();
  return push(box, slot);
}
// Keep the scope last chosen in the slot's box (Ctrl K): one more field on the slot the query is kept in, through the same queued, versioned,
// person-guarded write. The query and the recent chips of the slot stay as they are. false = not a scope word, or not kept (act-as).
export function keepScope(box: KeptBox, slot: string, scope: KeptScope): Promise<boolean> {
  fresh();
  if (!slotOk(slot) || !scopeOk(scope)) return Promise.resolve(false);
  if (boxes.get(box)?.slots[slot]?.s === scope) { touch(box, slot); return Promise.resolve(true); } // already kept: nothing to write
  const d = touch(box, slot);
  const cur = d.slots[slot] ?? { q: "", recent: [] };
  d.slots[slot] = { ...cur, s: scope };
  emit();
  return push(box, slot);
}
// the scope kept for the slot, or null (never chosen here, or a value from before scopes were kept)
export const keptScopeOf = (box: KeptBox, slot: string): KeptScope | null => {
  fresh();
  return boxes.get(box)?.slots[slot]?.s ?? null;
};
export const keptOf = (box: KeptBox, slot: string): KeptSlot => {
  fresh();
  return boxes.get(box)?.slots[slot] ?? { q: "", recent: [] };
};
export const isKeptLoaded = (box: KeptBox): boolean => !!boxes.get(box)?.loaded;
// resolves when every queued write of the box has finished (tests; leaving the page)
export const keptSettled = (box: KeptBox): Promise<unknown> => boxes.get(box)?.chain ?? Promise.resolve();

// ── the hook ──
export interface KeptOptions<T> {
  // the slot this box keeps its query in, when it is not the locked document's (Find sources: the open document's path). Checked like every slot: one that
  // is not "general" or a documents/ path is never written (the query is shown and used, not kept).
  slot?: string;
  // fetches the results of a query; the hook shows the cached ones at once and refreshes in the background
  fetcher?: (query: string) => Promise<T>;
  debounceMs?: number;
}
export interface Kept<T> {
  slot: string; // "general" or the locked document's path (an identifier; never shown as text)
  ready: boolean; // the kept query has been read from the account
  generation: number; // changes when every kept copy is dropped (another person, sign-out): a screen holding results of the old words drops them
  text: string; // what the box shows now
  setText: (t: string) => void; // typing: shown at once, kept after it rests
  submit: () => void; // Enter: keep it now
  clear: () => void; // the x: empty the box, keep the chips
  pickRecent: (q: string) => void; // a chip
  recent: string[];
  scope: KeptScope | null; // the scope kept for this slot (Ctrl K), or null: the box's own default
  setScope: (s: KeptScope) => void; // keep the scope just chosen, for the slot and person it was chosen in
  query: string; // the query being searched (the kept one)
  cleared: boolean; // the box is empty (the cleared state: the chips are offered)
  results: T | undefined;
  stale: boolean; // the results shown are the cached ones, a refresh is on its way
  error: boolean; // the last refresh failed (the cached results, if any, stay)
}

export function useKeptQuery<T = never>(box: KeptBox, opts: KeptOptions<T> = {}): Kept<T> {
  useSyncExternalStore(subscribe, () => snap);
  useSyncExternalStore(subscribeState, getLockedDocument); // locking or unlocking a document changes the slot
  fresh();
  const epoch = gen;
  const slot = opts.slot !== undefined ? opts.slot : currentSlot();
  const wait = opts.debounceMs ?? COMMIT_MS;
  const kept = keptOf(box, slot);
  const ready = isKeptLoaded(box);

  useEffect(() => { void loadKept(); }, []);

  // a draft is what was typed since the box last followed the account; null = show the kept query
  const [draft, setDraft] = useState<{ slot: string; epoch: number; text: string } | null>(null);
  const mine = draft && draft.slot === slot && draft.epoch === epoch ? draft : null;
  const text = mine ? mine.text : kept.q;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ box, slot, epoch, text });
  latest.current = { box, slot, epoch, text };
  const stop = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };

  // a write is for the box, slot and person the text was typed in: a person or a slot that changed meanwhile never receives it
  type Target = { box: KeptBox; slot: string; epoch: number };
  const commit = useCallback((target: Target, t: string) => {
    stop();
    if (target.epoch !== gen) return;
    if (t.trim() === "") void clearQuery(target.box, target.slot);
    else void keepQuery(target.box, target.slot, t);
  }, []);
  const setText = useCallback((t: string) => {
    const l = latest.current;
    const target: Target = { box: l.box, slot: l.slot, epoch: l.epoch };
    setDraft({ slot: l.slot, epoch: l.epoch, text: t });
    latest.current = { ...l, text: t };
    stop();
    timer.current = setTimeout(() => { timer.current = null; commit(target, t); }, wait);
  }, [commit, wait]);
  const submit = useCallback(() => {
    const l = latest.current;
    commit({ box: l.box, slot: l.slot, epoch: l.epoch }, l.text);
  }, [commit]);
  const setScope = useCallback((sc: KeptScope) => {
    const l = latest.current;
    if (l.epoch !== gen) return;
    void keepScope(l.box, l.slot, sc);
  }, []);
  const clear = useCallback(() => {
    stop();
    const l = latest.current;
    setDraft({ slot: l.slot, epoch: l.epoch, text: "" });
    latest.current = { ...l, text: "" };
    void clearQuery(l.box, l.slot);
  }, []);
  const pickRecent = useCallback((q: string) => {
    stop();
    const l = latest.current;
    setDraft({ slot: l.slot, epoch: l.epoch, text: q });
    latest.current = { ...l, text: q };
    void keepQuery(l.box, l.slot, q);
  }, []);
  // leaving the box with a query that has not rested yet keeps it (the timer would otherwise be lost)
  useEffect(() => () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      const l = latest.current;
      if (l.epoch === gen && l.text.trim() !== "") void keepQuery(l.box, l.slot, l.text);
    }
  }, []);

  // the results of the KEPT query (the one that rested): cached ones at once, a refresh in the background
  const fetcher = useRef(opts.fetcher);
  fetcher.current = opts.fetcher;
  const query = kept.q;
  const rkey = resultKey(box, slot, query);
  const cached = resultCache.get(rkey) as T | undefined;
  const [fetched, setFetched] = useState<{ key: string; v: T } | null>(null);
  const [state, setState] = useState<{ key: string; busy: boolean; failed: boolean }>({ key: "", busy: false, failed: false });
  useEffect(() => {
    const f = fetcher.current;
    if (!f || query.trim() === "") return;
    const my = gen;
    let live = true;
    setState({ key: rkey, busy: true, failed: false });
    const owner = pageSubject() ?? knownSubject;
    (owner === null ? f(query) : whoIsThere(owner).then((there) => {
      if (there === "other" && my === gen) resetKept();
      if (there !== "same" || my !== gen) throw new Error("not sent");
      return f(query);
    })).then(
      (v) => {
        if (!live || my !== gen) return;
        cacheResult(rkey, v);
        setFetched({ key: rkey, v });
        setState({ key: rkey, busy: false, failed: false });
      },
      () => { if (live && my === gen) setState({ key: rkey, busy: false, failed: true }); },
    );
    return () => { live = false; };
  }, [rkey, query, epoch]);
  const shown = fetched && fetched.key === rkey ? fetched.v : cached;
  const busy = state.key === rkey ? state.busy : !!opts.fetcher && query.trim() !== "";

  return {
    slot, ready, generation: epoch, text, setText, submit, clear, pickRecent, recent: kept.recent, scope: kept.s ?? null, setScope, query,
    cleared: text === "" && kept.q === "",
    results: query.trim() === "" ? undefined : shown,
    stale: busy && shown !== undefined,
    error: state.key === rkey && state.failed,
  };
}

// the line under the box (the canvas's words, Search.dc.html "keptLine")
export function keptLine(k: { cleared: boolean; query: string }, docTitle: string | null): string {
  if (k.cleared || k.query === "") return "Cleared. Searches are kept per locked document, and one set for when no document is locked.";
  return docTitle
    ? `Kept from last time for your locked document, ${docTitle}: the same search and results, refreshed in the background. With no document locked you get your general search instead.`
    : "Kept from last time for no locked document: the same search and results, refreshed in the background. Lock a document and it keeps its own search.";
}

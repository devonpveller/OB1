// Attention tracking, the app's side (rwr-attention-api; Q7). Every call goes through lib/api.ts (the one door):
//   GET  contract/attention                  the caller's switch (off until they turn it on), what is counted, their don't-track topics
//   PUT  contract/attention/state            on | paused | off
//   POST contract/attention/events           topic slug + kind + count, in batches; the server checks the switch itself
//   PUT/DELETE contract/attention/untracked {topic}   don't track a topic / track it again (the topic is in the BODY, never the path)
//   POST contract/attention/history/clear    Clear history, with the typed phrase
//
// Who emits (the plan leaves it open): THIS app, from the screen the person is on - never the server inferring attention from
// a request it served. What leaves the browser is a topic SLUG, a kind and a count. No text of a source, a document or
// anything typed is ever put in an event: track() takes an existing opaque ID that already matches the slug rule (built with
// topicId("source", id), "doc", "claim", "idea", "run", "scope") and REFUSES anything else - it never slugs a name, a title or a query
// (rwr-attention-emitters). toSlug() stays only for the don't-track input in Settings.
// Nothing leaves before the person has switched tracking on: until setTracking("on") is called (the panel does it from the
// server's own answer), track() drops the event on the floor and nothing is queued. Nothing is kept in the browser.
import { api } from "./api";
import { readable } from "./failure-text";
import { withLimit } from "./lost-answer";

export const KINDS = ["open", "minutes", "cite", "search", "research", "discuss", "save"] as const;
export type AttentionKind = (typeof KINDS)[number];
export const CLEAR_PHRASE = "clear history";
const SLUG = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;

export type AttentionNotice = { counted: string; never_kept: string; used_for: string; private: string; retention: string; untracked: string };
export type AttentionState = { state: string; asked: boolean; rows: number; untracked: string[]; notice: AttentionNotice };

const str = (x: unknown) => (typeof x === "string" ? x : "");

// A topic's name as the slug the server accepts, or null when nothing usable is left (then nothing is sent).
export function toSlug(name: string): string | null {
  const s = String(name ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9_.:-]+/g, "-").replace(/^[^a-z0-9]+/, "").replace(/-+$/, "").slice(0, 80);
  return SLUG.test(s) ? s : null;
}

function shape(d: any): AttentionState {
  if (!d || typeof d !== "object" || typeof d.state !== "string" || !Array.isArray(d.untracked)) throw new Error("unexpected answer: no attention state");
  const n = d.notice ?? {};
  return {
    state: d.state, asked: d.asked === true, rows: typeof d.rows === "number" ? d.rows : 0, untracked: d.untracked.filter((t: unknown) => typeof t === "string"),
    notice: { counted: str(n.counted), never_kept: str(n.never_kept), used_for: str(n.used_for), private: str(n.private), retention: str(n.retention), untracked: str(n.untracked) },
  };
}

// The answer is the SERVER's, for whoever was signed in when the request was made: it is applied to the emitter only if that person is
// still the one the emitter is bound to (a read that returns after a switch of person must not switch the new person's emitter).
export async function readAttention(signal?: AbortSignal): Promise<AttentionState> {
  const mine = subject;
  const s = shape((await api("GET", "/workbench/contract/attention", undefined, signal ? { signal } : {})).data);
  if (mine === subject) setTracking(s.state === "on", s.untracked, true);
  return s;
}
export async function setAttention(state: "on" | "paused" | "off"): Promise<AttentionState> {
  const mine = subject;
  const s = shape((await withLimit((signal) => api("PUT", "/workbench/contract/attention/state", { state }, { signal }))).data);
  if (mine === subject) setTracking(s.state === "on", s.untracked, true);
  return s;
}
export async function dontTrack(topic: string): Promise<void> {
  const mine = subject;
  readable((await withLimit((signal) => api("PUT", "/workbench/contract/attention/untracked", { topic }, { signal }))).data);
  if (mine === subject) untracked.add(topic);
}
export async function trackAgain(topic: string): Promise<void> {
  const mine = subject;
  readable((await withLimit((signal) => api("DELETE", "/workbench/contract/attention/untracked", { topic }, { signal }))).data);
  if (mine === subject) untracked.delete(topic);
}
export async function clearAttention(typed: string): Promise<number> {
  const data = readable((await withLimit((signal) => api("POST", "/workbench/contract/attention/history/clear", { confirm: typed }, { signal }))).data);
  return typeof data?.deleted === "number" ? data.deleted : 0;
}

// ---- the emitter
// Tied to the signed-in person (R1): the switch, the don't-track list and the queue all belong to ONE subject. A different person on
// the page (bindSubject) empties all three at once, and every queued event is also stamped with the subject it was recorded for and is
// dropped at flush if that is no longer the bound subject. Nothing here is kept in the browser.
let subject: string | null = null;
let on = false;
let known = false; // has the server's answer about THIS person's switch arrived? Until then events are held, not dropped (a screen opens before the read returns)
const untracked = new Set<string>();
let queue: { topic: string; kind: AttentionKind; count: number; sub: string }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const FLUSH_MS = 15_000;

function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }

// The shell calls this with the person it now knows (null while unknown). A different value forgets the previous person's switch, list
// and queue; it does not read the new person's: the shell then calls readAttention() for them.
export function bindSubject(sub: string | null) {
  if (sub === subject) return;
  subject = sub;
  on = false;
  known = false;
  untracked.clear();
  queue = [];
  clearTimer();
}
export function attentionSubject(): string | null { return subject; }

// Called with the server's own answer about the switch and the don't-track list; turning it off (or pausing) also empties anything
// queued. `replace` (the server's answer) replaces the list; the old default merged.
export function setTracking(isOn: boolean, skip: string[] = [], replace = false) {
  on = isOn;
  known = true;
  if (replace) untracked.clear();
  for (const t of skip) untracked.add(t);
  if (!on) { queue = []; clearTimer(); }
  else if (queue.length > 0 && !timer) timer = setTimeout(() => void flush(), FLUSH_MS); // events held before the answer
}

// An opaque reference for one thing: kind prefix + an existing id. Returns null when the id is not already a slug (a title, a name, a
// path with capitals or spaces), so a call site cannot turn text into a topic.
export const TOPIC_KINDS = ["source", "claim", "doc", "idea", "run", "scope"] as const;
export type TopicKind = (typeof TOPIC_KINDS)[number];
export function topicId(kind: TopicKind, id: string | null | undefined): string | null {
  if (typeof id !== "string" || !TOPIC_KINDS.includes(kind)) return null;
  const t = `${kind}:${id}`;
  return SLUG.test(t) ? t : null;
}

// Record that the person did something with a topic. `topic` must ALREADY be an id matching the slug rule (topicId); a kind is one of
// KINDS; count is how many (minutes for "minutes"). `as` is the subject the action was started under: if the page has moved to
// another person since, nothing is recorded. Returns whether the event was queued. Takes no text and sends none; never throws.
export function track(topic: string | null, kind: AttentionKind, count = 1, as?: string | null): boolean {
  try {
    if ((!on && known) || subject === null || !KINDS.includes(kind)) return false;
    if (as !== undefined && as !== subject) return false;
    if (typeof topic !== "string" || !SLUG.test(topic) || untracked.has(topic)) return false;
    const n = Math.min(1440, Math.max(1, Math.round(Number.isFinite(count) ? count : 1)));
    queue.push({ topic, kind, count: n, sub: subject });
    if (!known) { // held until the person's own switch is read: sent if on, dropped if not (setTracking empties the queue when off)
      if (queue.length > 50) queue = queue.slice(-50);
      return true;
    }
    if (queue.length >= 50) void flush();
    else if (!timer) timer = setTimeout(() => void flush(), FLUSH_MS);
    return true;
  } catch {
    return false;
  }
}

export async function flush(): Promise<void> {
  clearTimer();
  const mine = subject;
  const batch = queue.filter((e) => e.sub === mine).slice(0, 50);
  queue = queue.filter((e) => e.sub === mine).slice(batch.length);
  if (!known) { queue = [...batch, ...queue]; return; } // not yet read: keep them for the answer
  if (!on || mine === null || batch.length === 0) return;
  if (queue.length > 0) timer = setTimeout(() => void flush(), FLUSH_MS);
  try {
    // Who is signed in NOW? The page learns of a different person only when the shell next polls (up to 30 s), which can be after
    // this flush is due: so the batch is sent only if the server says the person is still the one it was recorded for. A failed or
    // different answer drops the batch (and the emitter, until the shell binds the new person): never sent under someone else.
    const now = (await api("GET", "/workbench/workspace/whoami")).data?.subject_sub;
    if (now !== mine) {
      if (typeof now === "string" && subject === mine) bindSubject(now);
      return;
    }
    if (subject !== mine || !on) return;
    await api("POST", "/workbench/contract/attention/events", { events: batch.map(({ topic, kind, count }) => ({ topic, kind, count })) });
  } catch {
    // dropped, never retried or kept: attention is a courtesy count, not a record that must survive
  }
}

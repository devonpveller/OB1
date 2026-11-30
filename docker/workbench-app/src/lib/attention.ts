// Attention tracking, the app's side (rwr-attention-api; Q7). Every call goes through lib/api.ts (the one door):
//   GET  contract/attention                  the caller's switch (off until they turn it on), what is counted, their don't-track topics
//   PUT  contract/attention/state            on | paused | off
//   POST contract/attention/events           topic slug + kind + count, in batches; the server checks the switch itself
//   PUT/DELETE contract/attention/untracked/:topic   don't track a topic / track it again
//   POST contract/attention/history/clear    Clear history, with the typed phrase
//
// Who emits (the plan leaves it open): THIS app, from the screen the person is on - never the server inferring attention from
// a request it served. What leaves the browser is a topic SLUG, a kind and a count. No text of a source, a document or
// anything typed is ever put in an event: track() takes no text argument, and toSlug() reduces a topic's name to a slug first.
// Nothing leaves before the person has switched tracking on: until setTracking("on") is called (the panel does it from the
// server's own answer), track() drops the event on the floor and nothing is queued. Nothing is kept in the browser.
import { api } from "./api";

export const KINDS = ["open", "minutes", "cite", "search", "research", "discuss", "save"] as const;
export type AttentionKind = (typeof KINDS)[number];
export const CLEAR_PHRASE = "clear history";
const SLUG = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;

export type AttentionNotice = { counted: string; never_kept: string; used_for: string; private: string; retention: string };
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
    notice: { counted: str(n.counted), never_kept: str(n.never_kept), used_for: str(n.used_for), private: str(n.private), retention: str(n.retention) },
  };
}

export async function readAttention(): Promise<AttentionState> {
  const s = shape((await api("GET", "/workbench/contract/attention")).data);
  setTracking(s.state === "on");
  return s;
}
export async function setAttention(state: "on" | "paused" | "off"): Promise<AttentionState> {
  const s = shape((await api("PUT", "/workbench/contract/attention/state", { state })).data);
  setTracking(s.state === "on");
  return s;
}
export async function dontTrack(topic: string): Promise<void> {
  await api("PUT", "/workbench/contract/attention/untracked/" + encodeURIComponent(topic));
  untracked.add(topic);
}
export async function trackAgain(topic: string): Promise<void> {
  await api("DELETE", "/workbench/contract/attention/untracked/" + encodeURIComponent(topic));
  untracked.delete(topic);
}
export async function clearAttention(typed: string): Promise<number> {
  const { data } = await api("POST", "/workbench/contract/attention/history/clear", { confirm: typed });
  return typeof data?.deleted === "number" ? data.deleted : 0;
}

// ---- the emitter
let on = false;
const untracked = new Set<string>();
let queue: { topic: string; kind: AttentionKind; count: number }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const FLUSH_MS = 15_000;

// Called with the server's own answer about the switch; turning it off (or pausing) also empties anything queued.
export function setTracking(isOn: boolean, skip: string[] = []) {
  on = isOn;
  for (const t of skip) untracked.add(t);
  if (!on) queue = [];
}

// Record that the person did something with a topic. The topic is a name or a slug; a kind is one of KINDS; count is how many
// (minutes for "minutes"). Returns whether the event was queued. Takes no text and sends none.
export function track(topic: string, kind: AttentionKind, count = 1): boolean {
  if (!on || !KINDS.includes(kind)) return false;
  const slug = toSlug(topic);
  if (!slug || untracked.has(slug)) return false;
  const n = Math.min(1440, Math.max(1, Math.round(Number.isFinite(count) ? count : 1)));
  queue.push({ topic: slug, kind, count: n });
  if (queue.length >= 50) void flush();
  else if (!timer) timer = setTimeout(() => void flush(), FLUSH_MS);
  return true;
}

export async function flush(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  const batch = queue.slice(0, 50);
  queue = queue.slice(50);
  if (!on || batch.length === 0) return;
  try {
    await api("POST", "/workbench/contract/attention/events", { events: batch });
  } catch {
    // dropped, never retried or kept: attention is a courtesy count, not a record that must survive
  }
}

// The two calls around a start (rw-research-text-check):
//   askCheck   POST /workbench/text-check { from, texts } -> { items: [{ parts: [{ start, end, kind, word }] }] }. Starts and stores
//              nothing. Anything but a whole, well-formed answer in time is null: "could not be checked", never "clean"
//   Review     what every start carries: { state: checked | shown | typed, ref }. ref names this one start: sent again with the
//              same words (its answer was lost) it makes no second run
import { api, ApiError } from "../../lib/api";
import type { Part } from "./edit";
import type { Place } from "./words";

export const CHECK_MS = 5000;
export const START_MS = 25_000; // the server itself gives the research service 15 s
export const RESEARCH_CAP = 1000;
export const PAST_THE_CUT = 300;
export const MAX_SHOWN = 2000;
export type Review = { state: "checked" | "shown" | "typed"; ref: string };

/** `work` with an end: past `ms` the request is aborted and this rejects, whatever the request does. */
export async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => { stop.abort(); no(new Error("no answer in time")); }, ms); });
  try { return await Promise.race([work(stop.signal), late]); } finally { clearTimeout(timer); }
}

function partsOf(v: any, text: string): Part[] | null {
  if (!Array.isArray(v?.parts)) return null;
  const out: Part[] = [];
  let at = 0;
  for (const p of v.parts) {
    if (!Number.isInteger(p?.start) || !Number.isInteger(p?.end) || p.start < at || p.end <= p.start || p.end > text.length) return null;
    if (typeof p.kind !== "string" || typeof p.word !== "string" || !p.word) return null;
    out.push({ start: p.start, end: p.end, kind: p.kind, word: p.word });
    at = p.end;
  }
  return out;
}
export async function askCheck(from: Place, texts: string[]): Promise<Part[][] | null> {
  try {
    const { data } = await within(CHECK_MS, (signal) => api<any>("POST", "/workbench/text-check", { from, texts }, { signal }));
    if (!Array.isArray(data?.items) || data.items.length !== texts.length) return null;
    const items: (Part[] | null)[] = data.items.map((x: any, i: number) => partsOf(x, texts[i]));
    return items.every((x): x is Part[] => x !== null) ? items : null;
  } catch { return null; }
}

export function newRef(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID(); // (browsers have it on https and localhost only)
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
/** One ref for as long as the same words are tried again; other words, or a start that was answered, get a new one. */
export function refKeeper() {
  let kept: { words: string; ref: string } | null = null;
  return {
    of(words: string): string { if (kept?.words !== words) kept = { words, ref: newRef() }; return kept.ref; },
    done(): void { kept = null; },
  };
}

const code = (e: unknown) => (e instanceof ApiError ? String(e.body?.code ?? "") : "");
/** The server looked again and will not start this text unseen. */
export const needsLook = (e: unknown) => ["text_needs_look", "text_not_checked"].includes(code(e));
/** This page is older than the server. */
export const outOfDate = (e: unknown) => code(e) === "text_not_reviewed";
/** Did it perhaps start? A refusal the server words itself is a no; a lost or broken answer is a maybe. */
export const mayHaveStarted = (e: unknown) => !(e instanceof ApiError) || code(e) === "start_unknown" || (code(e) === "" && e.status >= 500 && e.status !== 503);
/** Only the server's own word for it: the research service it uses starts the same text only once. */
export const startsOnce = (e: unknown) => e instanceof ApiError && e.body?.once === true;

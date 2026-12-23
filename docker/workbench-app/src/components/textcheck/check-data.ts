// The two calls around a start (rw-research-text-check):
//   askCheck   POST /workbench/text-check { from, texts } -> { items: [{ parts: [{ start, end, kind, word }] }] }. Starts and stores
//              nothing. Anything but a whole, well-formed answer in time is null: "could not be checked", never "clean"
//   Review     what every start carries: { state: checked | shown | typed }. The page names no start: the server knows the same
//              research by the person, the place and the words, however it is asked for again
// What an answer to a start means is in known.ts.
import { api } from "../../lib/api";
import type { Part } from "./edit";
import type { Place } from "./words";

export const ASK_MS = 5000;    // the small reads: who is signed in, can this run be steered
export const CHECK_MS = 8000;  // the server gives itself 5 s (textcheck/rule.ts TOTAL_MS)
export const START_MS = 25_000; // the server itself gives the research service 15 s
export const RESEARCH_CAP = 1000;
export const PAST_THE_CUT = 300;
export const MAX_SHOWN = 2000;
export type Review = { state: "checked" | "shown" | "typed" };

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


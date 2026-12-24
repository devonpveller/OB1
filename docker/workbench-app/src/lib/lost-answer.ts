// ONE rule for what an answer to a WRITE tells the page (rw-lost-answers-honest). Every screen that writes asks this module; none keeps its own copy.
//   refused  the workbench itself answered with a 4xx (400, 403, 404, 409, 422 ...): it KNOWS it did not take the write, and its answer is the screen's to word
//            (the app's own door refusing the address, status 0, is the same: nothing was sent);
//   unknown  everything else: a dropped connection, a time-out, a 502 / 503 / 504 from the forwarder when the workbench goes away during a request, any other
//            5xx (a route can fail after its write), and an answer that is not the server's own (a page of HTML, a body that is not the shape asked for).
//            The write may have landed. The screen reads the state again, says what that shows, and says "may or may not" only when the read fails too.
import { ApiError } from "./api";

export type Outcome = "refused" | "unknown";
// `alsoLost`: statuses a caller reads as a lost answer although they are 4xx (components/textcheck/known.ts: 0, 408 and 499: the app's own door, a time-out and a closed request). Chat and Voices pass none.
export function outcomeOf(e: unknown, alsoLost: readonly number[] = []): Outcome {
  return e instanceof ApiError && !alsoLost.includes(e.status) && (e.status === 0 || (e.status >= 400 && e.status < 500)) ? "refused" : "unknown";
}
export const isLost = (e: unknown): boolean => outcomeOf(e) === "unknown";

// How long a read-back may take: after this it counts as failed (the request is aborted, so it holds no connection) and the answer is "unknown".
export const READ_BACK_MS = { ms: 12000 };
export type ReadBack<T> = { ok: true; value: T } | { ok: false };
export async function readBack<T>(read: (signal: AbortSignal) => Promise<T>, ms: number = READ_BACK_MS.ms): Promise<ReadBack<T>> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      read(ctl.signal),
      new Promise<never>((_, no) => { timer = setTimeout(() => { ctl.abort(); no(new Error("read back timed out")); }, ms); }),
    ]);
    return { ok: true, value };
  } catch { return { ok: false }; } finally { if (timer) clearTimeout(timer); }
}

// A write that has not answered by then is given up: its request is aborted (it holds no connection) and the outcome is "unknown", like a dropped connection.
export const WRITE_LIMIT = { ms: 30000 };
export async function withLimit<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), WRITE_LIMIT.ms);
  try { return await send(ctl.signal); } finally { clearTimeout(timer); }
}

// A read-back is tried up to three times (now, after 2.5 s, after 6 s): a workbench that restarts during a deploy answers again within seconds. Each try is cut at its own
// limit (readBack), so the whole is bounded; "unknown" is what is left when none of them answered. `SETTLE_DELAYS` is an object so a test can shorten it.
export const SETTLE_DELAYS = { ms: [0, 2500, 6000] };
export async function untilKnown<T extends { kind: string }>(once: () => Promise<T>): Promise<T> {
  let last!: T;
  for (const d of SETTLE_DELAYS.ms) {
    if (d) await new Promise((r) => setTimeout(r, d));
    last = await once();
    if (last.kind !== "unknown") return last;
  }
  return last;
}

// What a write's read-back shows: it landed, it did not, or the thing now holds something else (another person or device wrote), or it could not be read.
export type Verdict = "landed" | "not-landed" | "other" | "unknown";

// Two stored values are the same value: objects by content, whatever the order of their keys (a database keeps JSON in its own key order).
export function sameValue(a: unknown, b: unknown): boolean {
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

// The words every screen shares. "may or may not" is the wording Chat ("may or may not have been flagged") and Voices ("may still have been saved") already use.
export const ANSWER_LOST = "The answer did not come back";
export const LOST_UNSURE = `${ANSWER_LOST}, so this may or may not have been saved. Reload the page to see what is saved.`;

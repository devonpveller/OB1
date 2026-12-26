// rwr-r4-home-chat: what the app says when a READ fails (Home's cards, Chat's list, a chat that will not open, the "what is it about" lists, the Ideas
// list). One table, one rule: the kind of the failure is picked from what came back (never from a server's text), and each kind has its own
// literal sentences (words("...")). A read changes nothing, so "nothing was changed" is true for every kind here; a WRITE has its own rule
// (lib/lost-answer.ts) and its own words, never these.
//   signed-out    a 401                                          -> can be fixed by signing in again
//   not-allowed   a 403                                          -> not in your settings: an administrator decides
//   refused       any other 4xx the workbench itself answered    -> the server did not accept the read
//   server        a 5xx, 408, 499 or any answer that is not the server's own -> on the server, it may pass
//   unreachable   the request never got an answer (the browser's request threw)
//   unreadable    a 200 whose body is not the shape asked for (a sign-in page, a wrong shape)
//   timeout       no answer within the read's limit (the request was cancelled, so it holds no connection)
import { ApiError } from "../../lib/api";
import { outcomeOf } from "../../lib/lost-answer";
import { UnreadableAnswer } from "../../lib/failure-text";
import { words, type Words } from "./words";

export type ReadKind = "signed-out" | "not-allowed" | "refused" | "server" | "unreachable" | "unreadable" | "timeout";

export class ReadTimeout extends Error {
  constructor(public readonly ms: number) { super("no answer within " + ms + " ms"); this.name = "ReadTimeout"; }
}

export function readKindOf(e: unknown): ReadKind {
  if (e instanceof ReadTimeout) return "timeout";
  if (e instanceof UnreadableAnswer || (e instanceof Error && e.message.startsWith("unexpected answer"))) return "unreadable"; // the app's older reads throw this text
  if (e instanceof ApiError) {
    if (e.status === 401) return "signed-out";
    if (e.status === 403) return "not-allowed";
    if (e.status === 0) return "unreachable";
    return outcomeOf(e) === "refused" ? "refused" : "server";
  }
  return "unreachable";
}

// "Can you fix it?" and "What happens next" for each kind. `READ_FIX` is the sentence after "Can you fix it?"; no kind has a settings link (a read
// failure is never a setting), so fixability is said in words only. Every sentence is true for the kind it is picked for.
export const READ_FIX: Record<ReadKind, Words> = {
  "signed-out": words("Yes: sign in again. It is not something in your settings."),
  "not-allowed": words("No. You are not allowed to read this; it is not something in your settings, and an administrator can change that."),
  refused: words("No. The server did not accept the request; it is not something in your settings."),
  server: words("No. This is on the server, not in your settings."),
  unreachable: words("No. The connection to the server dropped; it is not something in your settings."),
  unreadable: words("No. The server answered with something this page could not read; it is not something in your settings."),
  timeout: words("No. The server did not answer in time; it is not something in your settings."),
};
export const READ_NEXT: Record<ReadKind, Words> = {
  "signed-out": words("Nothing was changed. After you sign in again, Retry reads it again."),
  "not-allowed": words("Nothing was changed and nothing is retried on its own. Retry reads it again once an administrator has allowed it."),
  refused: words("Nothing was changed and nothing is retried on its own. Retry reads it again."),
  server: words("Nothing was changed and nothing is retried on its own. Retry reads it again; if it keeps failing, tell an administrator."),
  unreachable: words("Nothing was changed and nothing is retried on its own. Retry reads it again when the connection is back."),
  unreadable: words("Nothing was changed and nothing is retried on its own. Retry reads it again; if it keeps failing, tell an administrator."),
  timeout: words("Nothing was changed and nothing is retried on its own. Retry reads it again; if it keeps failing, tell an administrator."),
};

const two = (n: number) => String(n).padStart(2, "0");
export const clockOf = (d: Date = new Date()): string => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;

// The lines for "Show details": only the shapes the allow-list in failure-data.ts accepts (a clock time and a fixed phrase with numbers only).
export function readDetails(e: unknown, at: Date = new Date()): string[] {
  const k = readKindOf(e);
  const t = clockOf(at);
  if (k === "timeout") return [`${t}  no answer after ${Math.max(1, Math.min(999, Math.round((e instanceof ReadTimeout ? e.ms : 0) / 1000)))} s`];
  if (e instanceof ApiError && e.status >= 400 && e.status <= 599) return [`${t}  the server answered with status ${e.status}`];
  if (k === "unreachable") return [`${t}  the connection dropped`];
  return [];
}

/** A read that must hold a list or an object: a 200 that is a sign-in page or the wrong shape is a failure of the card, never an empty list. */
export function unreadable(what: string): never { throw new UnreadableAnswer(what); }

export const READ_LIMIT_MS = 20000;
/** A read with a time limit: at the limit its request is aborted (it holds no connection) and the read fails with ReadTimeout. */
export async function readWithin<T>(read: (signal: AbortSignal) => Promise<T>, ms: number = READ_LIMIT_MS): Promise<T> {
  const c = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, no) => { timer = setTimeout(() => { c.abort(); no(new ReadTimeout(ms)); }, ms); });
  try { return await Promise.race([read(c.signal), limit]); } finally { if (timer) clearTimeout(timer); }
}

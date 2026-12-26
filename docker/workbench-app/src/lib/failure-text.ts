// What a failed call says to the person (rwr-suggest-key, rwr-failure-text-r2): only the registry's own refusals - a 400 ("must be true or
// false"), a 404 and a 409 ("changed since it was read") - keep the server's words. Every other answer says a fixed sentence: a 403 can carry a
// database's own text ("permission denied for table user_settings"), a 5xx a query or a host:port, a thrown request error the network's. A 200 whose
// body could not be read says its own sentence (UnreadableAnswer), not "could not reach the server". NEVER the body or the error's text.
// One rule for every Settings write and read (settings-data, lib/appearance, lib/state) and the picker's search, so a new path cannot print a
// body by forgetting it.
import { ApiError } from "./api";
import { outcomeOf } from "./lost-answer";

export const SERVER_TROUBLE = "the server could not complete this";
export const UNREACHABLE = "could not reach the server";
export const UNREADABLE = "the answer could not be read";
export const NOT_ALLOWED = "you are not allowed to do this";
export const NOT_ACCEPTED = "the server did not accept this";

// the statuses whose body is the app's own registry text; the one list every screen that shows a refusal's words asks
export const OWN_WORDS_STATUSES: readonly number[] = [400, 404, 409];
export const ownWords = (e: unknown): boolean => e instanceof ApiError && OWN_WORDS_STATUSES.includes(e.status);

// A 200 (or any answer) the page could not use: not JSON, or not the shape asked for. Its own text is for developers; the person gets UNREADABLE.
export class UnreadableAnswer extends Error {
  constructor(what: string) { super(`unexpected answer: ${what}`); this.name = "UnreadableAnswer"; }
}

// api() turns a body that is not JSON into {text}; a write answered that way (a 200 from a sign-in or proxy page) is NOT a save
export function readable<T>(data: T): T {
  if (data && typeof data === "object" && typeof (data as { text?: unknown }).text === "string") throw new UnreadableAnswer("not JSON");
  return data;
}

export function failureText(e: unknown): { status: number; message: string } {
  if (e instanceof ApiError) {
    if (ownWords(e)) return { status: e.status, message: e.message };
    if (e.status === 403) return { status: 403, message: NOT_ALLOWED };
    return { status: e.status, message: e.status >= 400 && e.status < 500 && outcomeOf(e) === "refused" ? NOT_ACCEPTED : SERVER_TROUBLE }; // 408 and 499 are lost answers (lib/lost-answer.ts), not refusals
  }
  if (e instanceof UnreadableAnswer) return { status: 200, message: UNREADABLE };
  return { status: 0, message: UNREACHABLE };
}

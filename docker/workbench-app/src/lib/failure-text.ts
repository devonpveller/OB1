// What a failed call says to the person (rwr-suggest-key): the registry's own refusals (4xx: "must be true or false", "changed since it was read")
// keep the server's words; a server error (5xx) says a fixed sentence and a call that never answered (a thrown fetch, status 0) says another -
// NEVER the body or the error's text, which can name a table, a query or a host:port. One rule for every Settings write and read (settings-data,
// lib/appearance), so a new path cannot print a body by forgetting it.
import { ApiError } from "./api";

export const SERVER_TROUBLE = "the server could not complete this";
export const UNREACHABLE = "could not reach the server";

export function failureText(e: unknown): { status: number; message: string } {
  if (e instanceof ApiError) return e.status >= 400 && e.status < 500 ? { status: e.status, message: e.message } : { status: e.status, message: SERVER_TROUBLE };
  return { status: 0, message: UNREACHABLE };
}

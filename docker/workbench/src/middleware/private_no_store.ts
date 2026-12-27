// rw-private-sources-list (tester attempt 1, F1): every answer on a per-person private route is Cache-Control: no-store, private - the ones
// the route never sees too: requireKey's 401 (it runs before the identity seam), the seam's early refusals (a bad Host, a path that is not
// canonical, an X-authentik header while forward-auth is off) and the framework's own 404 / 405. The header is set BEFORE anything can answer,
// from the raw request target (so an encoded or odd spelling of the path is covered too). It carries no data and no validator; the routes
// set the same value again themselves.
import type { Context, Next } from "hono";

// rwr-pod-about-api: the preview of what an episode would be made from is the owner's alone too: the owner-scope net (a document path of another
// person in the body) and requireKey answer it before the route runs
const PRIVATE = /^\/workbench\/contract\/(?:private|podcasts\/inputs-preview)(?:[/?#%;]|$)/i;

export function privateNoStore() {
  return async (c: Context, next: Next) => {
    let target = "";
    try { target = new URL(c.req.url).pathname; } catch { target = c.req.path; }
    if (PRIVATE.test(target) || PRIVATE.test(c.req.path)) c.header("cache-control", "no-store, private");
    await next();
  };
}

// rwr-doc-details-export: the export routes answer one person's documents and runs. Every answer - the file, a refusal, the 404 of a document
// that is not theirs - is no-store, private. Set AFTER the route has answered so a file served as a bare Response carries it too.
export function noStoreAfter() {
  return async (c: Context, next: Next) => {
    await next();
    try { c.res.headers.set("cache-control", "no-store, private"); } catch { /* an immutable response: the route set it itself */ }
  };
}

// rw-own-runs-complete: the reads that answer one person's runs, ideas, sessions, rooms and episodes are no-store on every answer,
// refusals and errors included. Set after the route; a route that already says no-store keeps its own value.
export const PERSON_PATHS = ["research/runs", "ideas", "sessions", "jobs", "timeline", "documents/coverage", "podcasts", "trail", "gaps"]
  .map((p) => `/workbench/contract/${p}/*`).concat("/workbench/rooms/*", "/workbench/ideas/*");
export function personNoStore() {
  return async (c: Context, next: Next) => {
    await next();
    if (/no-store/i.test(c.res.headers.get("cache-control") ?? "")) return;
    try { c.res.headers.set("cache-control", "private, no-store"); } catch { /* an immutable response: the route set it itself */ }
  };
}

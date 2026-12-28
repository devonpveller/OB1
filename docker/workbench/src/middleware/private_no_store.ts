// rw-private-sources-list (tester attempt 1, F1): every answer on a per-person private route is Cache-Control: no-store, private - the ones
// the route never sees too: requireKey's 401 (it runs before the identity seam), the seam's early refusals (a bad Host, a path that is not
// canonical, an X-authentik header while forward-auth is off) and the framework's own 404 / 405. The header is set BEFORE anything can answer,
// from the raw request target (so an encoded or odd spelling of the path is covered too). It carries no data and no validator; the routes
// set the same value again themselves.
import type { Context, Next } from "hono";

// rwr-pod-about-api: the preview of what an episode would be made from is the owner's alone too: the owner-scope net (a document path of another
// person in the body) and requireKey answer it before the route runs
const PRIVATE = /^\/workbench\/contract\/(?:private|podcasts\/inputs-preview)(?:[/?#%;]|$)/i;

// rw-claim-read (tester attempt 1, D2): one claim by its id can be the owner's private claim, so it is one of them. Only what follows
// "claims" is covered (the claims LIST is not this route), in any spelling: percent-encoded letters are read first.
const CLAIM_READ = /^\/+workbench\/+contract\/+claims(?:[/;%\\]|$)./i;
const unescaped = (s: string) => s.replace(/%([0-7][0-9a-f])/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));

export function privateNoStore() {
  return async (c: Context, next: Next) => {
    let target = "";
    try { target = new URL(c.req.url).pathname; } catch { target = c.req.path; }
    if ([target, c.req.path, unescaped(target)].some((t) => PRIVATE.test(t) || CLAIM_READ.test(t))) {
      c.header("cache-control", "no-store, private");
    }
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

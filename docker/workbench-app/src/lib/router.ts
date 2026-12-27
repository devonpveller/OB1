// A path router: the URL is the state (/documents/x is a deep link the server answers with the index).
// No library; later items add the real route table. parseRoute is pure so it is unit-tested.
import { useEffect, useState } from "react";

// `segments` are decoded one by one AFTER the split, so an encoded slash (%2F, in a document path) stays inside its
// segment; `path` re-encodes only that slash, so route matching (which splits `path`) sees the same segments.
// A segment that does not decode (a malformed %-escape) makes the route `bad`: the screen says "no such screen".
export type Route = { path: string; segments: string[]; bad?: boolean };

export function parseRoute(pathname: string): Route {
  const raw = (pathname.split(/[?#]/)[0] || "/").split("/").filter(Boolean);
  const segments: string[] = [];
  let bad = false;
  for (const r of raw) {
    try { segments.push(decodeURIComponent(r)); } catch { segments.push(r); bad = true; }
  }
  const path = "/" + segments.map((x) => x.replace(/\//g, "%2F")).join("/");
  return bad ? { path, segments, bad } : { path, segments };
}

// A screen with work that leaving would lose (an upload in flight) registers a guard: it is asked before an in-app navigation to
// ANOTHER path and answers whether to go. Returns the function that removes it. (The browser's own unload is the screen's beforeunload.)
let leaveGuard: (() => boolean) | null = null;
export function setLeaveGuard(g: () => boolean): () => void {
  leaveGuard = g;
  return () => { if (leaveGuard === g) leaveGuard = null; };
}

// How many times the address has been changed (every popstate: the browser's Back, and navigate / replaceUrl below). Counted by a listener added when this
// module is loaded, so it runs before any screen's: a screen that renders on an address change already reads the new number, whatever order the other listeners
// run in (on the browser's own Back React renders between them). A screen uses it to drop what a change of address makes old, in the same commit.
let moves = 0;
if (typeof window !== "undefined") window.addEventListener("popstate", () => { moves++; });
export const moveCount = () => moves;

export function navigate(to: string) {
  if (leaveGuard && parseRoute(to).path !== parseRoute(window.location.pathname).path && !leaveGuard()) return;
  window.history.pushState({}, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

// Swap the address for another WITHOUT adding a history entry (an old /documents/<path> address becomes the id form:
// the path must not stay in the history).
export function replaceUrl(to: string) {
  window.history.replaceState({}, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return route;
}

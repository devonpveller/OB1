// rwr-fix-link: the Settings deep link ("fix link") a failure card offers: /settings?pane=<section id>&row=<setting key>&from=<screen slug>.
// The address carries only identifiers the app itself defines (a section id, a registry key, a screen slug from the table below): never a
// title, a name or any text from a server, so it can sit in the history and be copied. Anything that does not fit is dropped, not echoed.
import { useEffect, useState } from "react";

// The screens a person can arrive from. The slug is what the address holds; the label is what the banner says.
export const FROM_SCREENS: Record<string, { label: string; path: string }> = {
  home: { label: "Home", path: "/" },
  research: { label: "Research", path: "/research" },
  documents: { label: "Documents", path: "/documents" },
  ideas: { label: "Ideas", path: "/ideas" },
  podcasts: { label: "Podcasts", path: "/podcasts" },
  cast: { label: "Cast and voices", path: "/cast" },
  library: { label: "Library", path: "/library" },
  imports: { label: "Imports", path: "/imports" },
  removals: { label: "Removals and trail", path: "/removals" },
  cleanup: { label: "Cleanup", path: "/cleanup" },
  "your-data": { label: "Your data", path: "/your-data" },
};
export type FromSlug = keyof typeof FROM_SCREENS;

// A section id ("user-digest") or a registry key ("podcast.team"): letters, digits, dot, dash, underscore.
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const hasFrom = (s: string): s is FromSlug => Object.prototype.hasOwnProperty.call(FROM_SCREENS, s);

export type FixLinkTarget = { pane: string; row?: string; from?: FromSlug };

/** The address of a Settings pane (and row). An invalid pane gives plain /settings; an invalid row or screen is left out. */
export function settingsHref(t: FixLinkTarget): string {
  if (!TOKEN.test(t.pane ?? "")) return "/settings";
  const q = new URLSearchParams({ pane: t.pane });
  if (t.row !== undefined && TOKEN.test(t.row)) q.set("row", t.row);
  if (t.from !== undefined && hasFrom(t.from)) q.set("from", t.from);
  return "/settings?" + q.toString();
}

/** The address of Cast and voices opened on one tab (rwr-pod-failed): /cast?pane=<tab id>[&row=<a row id>]&from=<screen slug>. Same rules as settingsHref. */
export function castHref(t: { pane: string; row?: string; from?: FromSlug }): string {
  if (!TOKEN.test(t.pane ?? "")) return "/cast";
  const q = new URLSearchParams({ pane: t.pane });
  if (t.row !== undefined && TOKEN.test(t.row)) q.set("row", t.row);
  if (t.from !== undefined && hasFrom(t.from)) q.set("from", t.from);
  return "/cast?" + q.toString();
}

export type FixArrival = { pane: string; row?: string; from?: string };

/** What a query string asks for, or null (nothing, or a pane that is not a plain identifier). Extra parameters are ignored. */
export function parseFixLink(search: string): FixArrival | null {
  const q = new URLSearchParams(search);
  const pane = q.get("pane") ?? "";
  if (!TOKEN.test(pane)) return null;
  const row = q.get("row") ?? "";
  const from = q.get("from") ?? "";
  return { pane, ...(TOKEN.test(row) ? { row } : {}), ...(from ? { from } : {}) };
}

/** Is this a path inside the app (a fix link may be one)? Not an absolute URL, not protocol-relative, no backslash or control character. */
export const isInAppPath = (to: unknown): to is string =>
  typeof to === "string" && /^\/(?!\/)/.test(to) && !/[\\\u0000-\u001f\u007f]/.test(to);

/** The current query string, kept up to date as the address changes (the router fires popstate on every navigation). */
export function useSearch(): string {
  const [s, setS] = useState(() => window.location.search);
  useEffect(() => {
    const on = () => setS(window.location.search);
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return s;
}

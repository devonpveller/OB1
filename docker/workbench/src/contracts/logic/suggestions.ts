// The cleanup scan's pure rules (rwr-cleanup-scan). No database, no network: what makes two addresses one, the stable key of a duplicate
// group, the dead-link week rule, the off-hours window, the text of a preview. The scan (repo/suggestions.ts) applies them.

// PROPOSED values for the operator to confirm (findings: "Thresholds"). Nothing here applies a suggestion.
export const NEAR_DUP_DISTANCE = 0.08;       // cosine distance under which two claims are near-duplicates (bge-m3: 0 = same direction)
export const NEAR_DUP_MAX = 0.5;             // the largest NEAR_DUP_DISTANCE the setting accepts (cosine distance runs 0..2; past 0.5 the claims are not "the same thing" any more)
export const DEAD_LINK_FAILS = 3;            // failed checks ...
export const DEAD_LINK_WINDOW_DAYS = 7;      // ... inside this many days
export const GRACE_DAYS = 3;                 // an orphan source / empty topic younger than this is not proposed (a run may still be using it)
export const DEFAULT_WINDOW = "02-05";       // local hours, from-to (to exclusive)

// NEAR_DUP_DISTANCE: a plain decimal in (0, NEAR_DUP_MAX] ("0.08", ".1", "0.3"); anything else (not "1e-1", not "+0.1", not "0.08x", not NaN, 0, negative or
// above the cap) is undefined = keep the default.
export function parseNearDup(raw: string): number | undefined {
  const t = raw.trim();
  if (!/^[0-9]{0,2}\.?[0-9]{1,6}$/.test(t)) return undefined;
  const v = Number(t);
  return Number.isFinite(v) && v > 0 && v <= NEAR_DUP_MAX ? v : undefined;
}

// The load knobs an operator may tune (WORKBENCH_CLEANUP_SCAN_LINK_CHECKS = gate calls per scan, _RESCORES = scorer calls per scan);
// anything that is not a positive integer up to 1000 keeps the default. NEAR_DUP_DISTANCE (a decimal, see parseNearDup) is the near-duplicate threshold;
// unset, empty or blank keeps 0.08 silently, a bad value keeps 0.08 and logs ONE fixed line (the variable and the fallback, never the value).
export function limitsFromEnv(env: (k: string) => string | undefined, log: (line: string) => void = () => {}): { linkChecks?: number; rescores?: number; nearDupDistance?: number } {
  const n = (k: string) => {
    const raw = (env(k) ?? "").trim();
    const v = /^[0-9]{1,4}$/.test(raw) ? parseInt(raw, 10) : NaN;
    return Number.isSafeInteger(v) && v > 0 && v <= 1000 ? v : undefined;
  };
  const out: { linkChecks?: number; rescores?: number; nearDupDistance?: number } = {};
  const nd = (env("NEAR_DUP_DISTANCE") ?? "").trim();
  if (nd) {
    const v = parseNearDup(nd);
    if (v !== undefined) out.nearDupDistance = v;
    else log(`NEAR_DUP_DISTANCE is not a decimal in (0, ${NEAR_DUP_MAX}]: using the default ${NEAR_DUP_DISTANCE}`);
  }
  const l = n("WORKBENCH_CLEANUP_SCAN_LINK_CHECKS"), r = n("WORKBENCH_CLEANUP_SCAN_RESCORES");
  if (l) out.linkChecks = l;
  if (r) out.rescores = r;
  return out;
}

const TRACKING = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|ref_src)$/i;

// One key per address: scheme dropped, host lower-cased with a leading "www." and a default port removed, the fragment and the
// tracking parameters dropped, the remaining parameters sorted, a trailing slash on the path dropped (the root keeps its "/").
// Not an http(s) address: null.
export function normaliseUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const port = u.port && !((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) ? `:${u.port}` : "";
  let path = u.pathname || "/";
  if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const q = params.length ? "?" + params.map(([k, v]) => (v === "" ? k : `${k}=${v}`)).join("&") : "";
  return `${host}${port}${path}${q}`;
}

export interface DupItem {
  id: string;
  url: string | null;
  hash: string | null;
  at: string; // created_at, ISO
}
export interface DupGroup {
  key: string;
  keeper: string;
  members: DupItem[];
  why: ("same_address" | "same_text")[];
}
export const dupKeyOf = (keeperId: string) => `dup:${keeperId}`;
export const pairKey = (a: string, b: string) => `claimdup:${a < b ? a : b}:${a < b ? b : a}`;

const earlier = (a: DupItem, b: DupItem) => {
  const ta = Date.parse(a.at), tb = Date.parse(b.at);
  return ta !== tb ? ta - tb : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

// Items that share a normalised address or a text hash form ONE group (union-find). The group's key is its EARLIEST member's id, so a
// later copy joins the same suggestion rather than making a new one. A group of one is not a duplicate.
export function groupDuplicates(items: DupItem[]): DupGroup[] {
  const parent = new Map<string, string>(items.map((i) => [i.id, i.id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(x) !== r) {
      const n = parent.get(x)!;
      parent.set(x, r);
      x = n;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  const byUrl = new Map<string, string>(), byHash = new Map<string, string>();
  const reasons = new Map<string, Set<"same_address" | "same_text">>();
  const mark = (id: string, w: "same_address" | "same_text") => (reasons.get(id) ?? reasons.set(id, new Set()).get(id)!).add(w);
  for (const i of items) {
    const k = normaliseUrl(i.url);
    if (k) {
      const f = byUrl.get(k);
      if (f) {
        union(f, i.id);
        mark(f, "same_address");
        mark(i.id, "same_address");
      } else byUrl.set(k, i.id);
    }
    if (i.hash) {
      const f = byHash.get(i.hash);
      if (f) {
        union(f, i.id);
        mark(f, "same_text");
        mark(i.id, "same_text");
      } else byHash.set(i.hash, i.id);
    }
  }
  const groups = new Map<string, DupItem[]>();
  for (const i of items) (groups.get(find(i.id)) ?? groups.set(find(i.id), []).get(find(i.id))!).push(i);
  const out: DupGroup[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort(earlier);
    const why = new Set<"same_address" | "same_text">();
    for (const m of members) for (const w of reasons.get(m.id) ?? []) why.add(w);
    out.push({ key: dupKeyOf(members[0].id), keeper: members[0].id, members, why: [...why].sort() });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

// ── dead links: the week rule ─────────────────────────────────────────────────────────────────
export interface LinkCheck {
  at: string; // ISO
  reason: string; // the gate's own text, from its allow-listed set
}
export type CheckResult = { ok: true } | { ok: false; reason: string };
export interface CheckStep {
  checks: LinkCheck[];
  state: "watching" | "open" | "resolved";
}
const DAY_MS = 24 * 3600 * 1000;
const dayOf = (ms: number) => Math.floor(ms / DAY_MS);

// Fold one check into a source's failed-check list. A success clears the list (resolved). A failure counts once per UTC day (a manual
// "Scan again" is not three quick checks), failures older than the window fall out, and DEAD_LINK_FAILS of them open the suggestion.
export function checkStep(prev: LinkCheck[], nowMs: number, r: CheckResult): CheckStep {
  if (r.ok) return { checks: [], state: "resolved" };
  const kept = prev.filter((c) => {
    const t = Date.parse(c.at);
    return Number.isFinite(t) && nowMs - t < DEAD_LINK_WINDOW_DAYS * DAY_MS;
  });
  const last = kept.length ? Date.parse(kept[kept.length - 1].at) : NaN;
  const checks = Number.isFinite(last) && dayOf(last) === dayOf(nowMs) ? kept : [...kept, { at: new Date(nowMs).toISOString(), reason: r.reason }];
  return { checks, state: checks.length >= DEAD_LINK_FAILS ? "open" : "watching" };
}

// ── off hours ─────────────────────────────────────────────────────────────────────────────────
export interface Window {
  from: number;
  to: number;
}
export function parseWindow(raw: string | undefined | null): Window {
  const fallback = { from: 2, to: 5 };
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(raw ?? "");
  if (!m) return fallback;
  const from = Number(m[1]), to = Number(m[2]);
  return from > 23 || to > 24 || from === to ? fallback : { from, to };
}
// local hour within [from, to), a window may wrap midnight
export function inWindow(d: Date, w: Window): boolean {
  const h = d.getHours();
  return w.from < w.to ? h >= w.from && h < w.to : h >= w.from || h < w.to;
}

export function previewText(s: unknown, max: number): string {
  if (typeof s !== "string") return "";
  const t = s.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

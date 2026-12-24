// Appearance (rwr-appearance): how the workbench looks for ONE person, kept with the ACCOUNT so it follows them to every
// device. Five user-tier settings keys (slot 700, section 'ui', tag only_you): ui.theme, ui.accent, ui.density, ui.text_size
// and ui.saved_themes (at most 10). They are read and written through /workbench/settings for the identity seam's subject
// only; this file never names an owner and talks to the back end only through lib/api.ts.
//
// What is applied: data-theme (explicit light / dark; none = follow the device), data-accent, data-density and
// data-text-size on <html>; no attribute means the default. The CSS is theme/tokens.css, accents.css and look.css.
//
// What the browser keeps: ONLY `workbench.theme` (lib/theme.ts), a first-paint cache so the page does not flash light before
// the account answers. The account's value overwrites it as soon as it is read (an account with no stored theme clears it).
// Nothing else is kept in the browser, and no private name (a saved theme's name) is ever put in the page title.
//
// A value read from the account is never trusted: a stored value outside the offered lists, of another type, or for a choice
// that no longer exists reads as the default for that key (parseLook / parseSaved), never as an error.
//
// The person changing under a mounted page (no reload): resetAppearance() forgets everything held for the earlier person and
// bumps an epoch, so a read or a save that was in flight for them lands on nothing and never writes to the next person.
import { useSyncExternalStore } from "react";
import { api, ApiError, isSubjectChanged } from "./api";
import { forgetSettingsRead, readSettings } from "./settings-read";
import { applyTheme, readTheme, type ThemeChoice } from "./theme";
import { failureText, readable } from "./failure-text";
import { isLost, LOST_UNSURE, readBack, sameValue, untilKnown, withLimit } from "./lost-answer";

export const APPEARANCE_KEYS = {
  theme: "ui.theme", accent: "ui.accent", density: "ui.density", textSize: "ui.text_size", saved: "ui.saved_themes",
} as const;
type LookKey = "theme" | "accent" | "density" | "textSize";
const LOOK_KEYS: LookKey[] = ["theme", "accent", "density", "textSize"];

// The offered choices: the registry's lists (init-appearance.sql, slot 700). The test fails if the accent list drifts.
export const THEMES = [
  { id: "light", label: "Light", means: "Light all the time." },
  { id: "dark", label: "Dark", means: "Dark all the time." },
  { id: "system", label: "System", means: "Follows your device: light by day, dark if your device is dark." },
] as const;
export const ACCENTS = [
  { id: "teal", label: "Teal" }, { id: "indigo", label: "Indigo" }, { id: "amber", label: "Amber" }, { id: "rose", label: "Rose" }, { id: "slate", label: "Slate" },
] as const;
export const DENSITIES = [
  { id: "comfortable", label: "Comfortable", means: "Comfortable: roomier rows." },
  { id: "compact", label: "Compact", means: "Compact: tighter rows in Documents, Research and the Library." },
] as const;
export const TEXT_SIZES = ["13", "14", "15", "16", "18"] as const;

export type AccentId = (typeof ACCENTS)[number]["id"];
export type Density = (typeof DENSITIES)[number]["id"];
export type TextSize = (typeof TEXT_SIZES)[number];
export interface Look { theme: ThemeChoice; accent: AccentId; density: Density; textSize: TextSize }
export interface SavedTheme { name: string; look: Look }

export const DEFAULT_LOOK: Look = { theme: "system", accent: "teal", density: "comfortable", textSize: "14" };
export const SAVED_CAP = 10; // the coordinator's default; the registry's validation.max_items is the guard
export const NAME_MAX = 40;

const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : fallback;
const themeOf = (v: unknown) => oneOf(THEMES.map((t) => t.id) as ThemeChoice[], v, DEFAULT_LOOK.theme);
const accentOf = (v: unknown) => oneOf(ACCENTS.map((a) => a.id) as AccentId[], v, DEFAULT_LOOK.accent);
const densityOf = (v: unknown) => oneOf(DENSITIES.map((d) => d.id) as Density[], v, DEFAULT_LOOK.density);
const sizeOf = (v: unknown) => oneOf(TEXT_SIZES, v, DEFAULT_LOOK.textSize);

// ── what is read, made safe ──
interface Row { key: string; value?: unknown; is_default?: boolean; version?: number }
const rowOf = (rows: Row[], key: string) => rows.find((r) => r && r.key === key);
const valueOf = (rows: Row[], key: string): unknown => { const r = rowOf(rows, key); return r && r.is_default !== true ? r.value : undefined; };

export function parseLook(rows: Row[]): Look {
  return {
    theme: themeOf(valueOf(rows, APPEARANCE_KEYS.theme)),
    accent: accentOf(valueOf(rows, APPEARANCE_KEYS.accent)),
    density: densityOf(valueOf(rows, APPEARANCE_KEYS.density)),
    textSize: sizeOf(valueOf(rows, APPEARANCE_KEYS.textSize)),
  };
}

// C0 + DEL + C1 controls, the bidi controls and the zero-width / invisible characters (the registry's rule for text)
const BAD_CHAR = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
// slot 700's rules, exactly: the prefixes are case-SENSITIVE (`~`), only `bearer` is case-insensitive (`~*`)
const CRED_PREFIX = /(^|[^A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|ya29\.|eyJ)/;
// Postgres' \s does not match the no-break spaces (U+00A0, U+2007, U+202F) that JavaScript's does: an explicit class equal to the server's
const CRED_BEARER = /(^|[^a-z0-9])bearer[\t\n\v\f\r \u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000\ufeff]/i;
// btrim() strips only the ASCII space; length() counts code points; the duplicate test is lower(btrim())
export const btrim = (v: string) => v.replace(/^ +| +$/g, "");
const cpLen = (v: string) => Array.from(v).length;
// lower() per code point (the database applies no contextual rule such as the final sigma, and U+0130 lowers to a plain i).
// Only the check on a NEW name uses it; stored names are never judged by it.
const fold = (c: string) => (c === "\u0130" ? "i" : c.toLowerCase());
export const nameKey = (v: string) => Array.from(btrim(v)).map(fold).join("");

// why a saved theme's name is refused, or null
export function nameProblem(name: unknown): string | null {
  if (typeof name !== "string" || btrim(name) === "") return "Give the theme a name.";
  if (cpLen(name) > NAME_MAX) return `A name is at most ${NAME_MAX} characters.`;
  if (BAD_CHAR.test(name)) return "A name has no control or invisible characters.";
  if (CRED_PREFIX.test(name) || CRED_BEARER.test(name)) return "That looks like a credential; secrets are not stored in a name.";
  return null;
}

// What the account holds, shown and sent back UNCHANGED. The server never stores a duplicate name, an over-long name, a
// credential-shaped name or an unoffered choice (slot 700 judges every write), so nothing is judged by name here: a page rule
// that differs from the database's (case folding, whitespace classes, length) would drop a stored theme and the next write
// would erase it. The name rules (nameProblem, nameKey) apply only when the person saves a NEW name. A choice outside the
// offered lists reads as the default (the page's own safety); a non-object, or a name that is not text, is skipped.
export function parseSaved(v: unknown): SavedTheme[] {
  if (!Array.isArray(v)) return [];
  const out: SavedTheme[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    const o = e as Record<string, unknown>;
    if (typeof o.name !== "string") continue;
    out.push({ name: o.name, look: { theme: themeOf(o.theme), accent: accentOf(o.accent), density: densityOf(o.density), textSize: sizeOf(o.text_size) } });
  }
  return out;
}
const toWire = (list: SavedTheme[]) => list.map((t) => ({ name: t.name, theme: t.look.theme, accent: t.look.accent, density: t.look.density, text_size: t.look.textSize }));

// ── what is applied to the page ──
function setAttr(name: string, value: string | null) {
  const el = document.documentElement;
  if (value === null) el.removeAttribute(name); else el.setAttribute(name, value);
}
export function applyLook(l: Look) {
  applyTheme(l.theme); // data-theme + the localStorage cache (guarded: storage may be unavailable)
  setAttr("data-accent", l.accent === DEFAULT_LOOK.accent ? null : l.accent);
  setAttr("data-density", l.density === DEFAULT_LOOK.density ? null : l.density);
  setAttr("data-text-size", l.textSize === DEFAULT_LOOK.textSize ? null : l.textSize);
}

// ── the store: this person's look, in memory ──
type Status = "idle" | "loading" | "ready" | "failed";
export interface Snapshot { look: Look; saved: SavedTheme[]; status: Status; error: string | null; stored: Record<LookKey, boolean> }
const KEY_OF: Record<LookKey, string> = { theme: APPEARANCE_KEYS.theme, accent: APPEARANCE_KEYS.accent, density: APPEARANCE_KEYS.density, textSize: APPEARANCE_KEYS.textSize };
const WIRE_OF: Record<LookKey, (l: Look) => string> = { theme: (l) => l.theme, accent: (l) => l.accent, density: (l) => l.density, textSize: (l) => l.textSize };

let epoch = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null; // the one pending retry, cancelled the moment the store leaves "failed" or the person changes
let loadSeq = 0; // the newest load; bumped by every loadAppearance
let retryN = 0; // automatic re-reads after a bound load that could not confirm who is signed in
const RETRY_MS = [2000, 5000, 15000];
let subject: string | null = null;
let snap: Snapshot = fresh();
let versions: Record<string, number> = {};
let touched: Record<string, number> = {};
let chains: Record<string, Promise<unknown>> = {};
const subs = new Set<() => void>();
function fresh(): Snapshot {
  return { look: { ...DEFAULT_LOOK, theme: readTheme() }, saved: [], status: "idle", error: null, stored: { theme: false, accent: false, density: false, textSize: false } };
}
const emit = () => { snap = { ...snap }; subs.forEach((f) => f()); };
export const getAppearance = (): Snapshot => snap;
export const appearanceEpoch = (): number => epoch;
export function subscribeAppearance(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; }
export function useAppearance(): Snapshot { return useSyncExternalStore(subscribeAppearance, getAppearance); }

// Forget everything held for the person on this page and show the defaults. LOCAL ONLY: nothing is written to any account.
// The browser's theme cache goes too (it was the earlier person's).
export function resetAppearance() {
  epoch++;
  retryN = 0;
  loadSeq++;
  cancelRetry();
  forgetSettingsRead();
  subject = null;
  versions = {}; touched = {}; chains = {};
  snap = { look: { ...DEFAULT_LOOK }, saved: [], status: "idle", error: null, stored: { theme: false, accent: false, density: false, textSize: false } };
  applyLook(DEFAULT_LOOK);
  subs.forEach((f) => f());
}

// The shell (and the Settings screen) say who is on the page; this is idempotent. A different person than the one held resets
// first; then the account is read.
export function syncAppearanceSubject(next: string | null): void {
  if (next === subject) {
    // the same person again, but the last bound load could not confirm who is signed in: read again now rather than sit on the defaults
    if (next !== null && snap.status === "failed") void loadAppearance(true);
    return;
  }
  if (subject !== null) resetAppearance();
  subject = next;
  // BOUND (rwr-appear-sync-bound): the shell heard `next`, but the server's signed-in person is whoever answers whoami: if that is someone else when
  // the read is served, none of it is merged. An unbound load here put another person's saved names under the person just heard.
  if (next !== null) void loadAppearance(true);
}

// A write was refused because the person changed in another tab and the shell has not heard (rwr-appearance-guard-r3): forget everything this page holds
// (an unsaved pick, the earlier look, the saved list; local only, nothing is written) and read the account again, but only for the person this page is FOR.
// The read is bound to that subject (whoami before and after it): while the server person is someone else, nothing of theirs is merged into this page's store,
// so a later write under this subject can never be built from another person's list. The shell's own sync loads for whoever it hears.
export function refreshAppearance(): Promise<void> {
  const keep = subject;
  resetAppearance();
  subject = keep;
  return keep === null ? Promise.resolve() : loadAppearance(true);
}

// never the server's or the network's own text except the registry's own refusals (lib/failure-text.ts)
const message = (e: unknown) => failureText(e).message;

// who the server says is signed in, against this page's subject: "same", "other", or "unknown" (whoami unreadable)
async function whoamiIs(sub: string): Promise<"same" | "other" | "unknown"> {
  try {
    const got = (await api<{ subject_sub?: unknown }>("GET", "/workbench/workspace/whoami")).data?.subject_sub;
    return typeof got !== "string" ? "unknown" : got === sub ? "same" : "other";
  } catch { return "unknown"; }
}
// The page's own sentence when a bound load cannot tell who is signed in (never the server's text).
export const APPEARANCE_NOT_CONFIRMED = "Your look could not be loaded: could not confirm who is signed in. Trying again.";
// A bound load that got "other" (someone else is signed in on this browser): nothing of theirs is merged; the same retry as for "unknown".
export const APPEARANCE_OTHER_PERSON = "Your look could not be loaded: someone else is signed in on this browser. Trying again.";
// The retries have run out: no timer is left, so the sentence no longer promises one.
export const APPEARANCE_RELOAD = "Your look could not be loaded. Reload this page to try again.";
export const APPEARANCE_NOT_LOADED = "Your look has not loaded yet, so it cannot be reset. Nothing was changed.";

// A bound load that cannot read whoami says why (fixed sentence) and tries again a little later, for this person only: the retry is the same
// bound load, so it asks whoami before and after its read, and it does nothing if the person changed (epoch) or the page already loaded.
function cancelRetry() { if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; } }
function failUnconfirmed(my: number, seq: number, why: "unknown" | "other") {
  if (epoch !== my || seq !== loadSeq) return;
  if (retryN >= RETRY_MS.length) { snap.status = "failed"; snap.error = APPEARANCE_RELOAD; emit(); return; } // out of retries: say to reload
  snap.status = "failed"; snap.error = why === "other" ? APPEARANCE_OTHER_PERSON : APPEARANCE_NOT_CONFIRMED; emit();
  const delay = RETRY_MS[retryN++];
  cancelRetry();
  retryTimer = setTimeout(() => { retryTimer = null; if (epoch === my && snap.status === "failed" && subject !== null) void loadAppearance(true); }, delay);
}

export async function loadAppearance(bound = false): Promise<void> {
  const my = epoch;
  const seq = ++loadSeq; // only the LATEST load may set the status or arm a retry: an earlier one that answers late is dropped
  const stale = () => epoch !== my || seq !== loadSeq;
  cancelRetry(); // the store is leaving "failed": a pending retry would only start a second read over this one
  snap.status = "loading"; emit();
  try {
    if (bound) {
      const w = subject === null ? "other" : await whoamiIs(subject);
      if (stale()) return;
      if (w !== "same") return failUnconfirmed(my, seq, w);
    }
    // rwr-settings-subject: the read carries the page's subject; a session that is someone else's is refused by the server (subject_changed)
    const data = (await readSettings(subject)) as { settings?: Row[] };
    if (stale()) return;
    if (bound) { // the person changed while the read was out: none of it is merged
      const w = subject === null ? "other" : await whoamiIs(subject);
      if (stale()) return;
      if (w !== "same") return failUnconfirmed(my, seq, w);
    }
    const rows = Array.isArray(data.settings) ? data.settings : [];
    for (const r of rows) if (r && typeof r.key === "string" && Object.values(APPEARANCE_KEYS).includes(r.key as never)) versions[r.key] = typeof r.version === "number" ? r.version : 0;
    const look = parseLook(rows);
    const next: Look = { ...snap.look };
    const stored = { ...snap.stored };
    for (const k of LOOK_KEYS) {
      if (touched[KEY_OF[k]]) continue; // changed on this page since: newer than the read
      if (!rowOf(rows, KEY_OF[k])) { // a server that does not hold the key (the migration is not applied): keep what the page has
        if (k === "theme") next.theme = readTheme(); // i.e. the first-paint cache, as it was before this feature
        continue;
      }
      (next as any)[k] = look[k];
      stored[k] = valueOf(rows, KEY_OF[k]) !== undefined;
    }
    retryN = 0;
    cancelRetry(); // ready: nothing is left to retry (defence in depth; a stale load cannot arm one)
    snap = { ...snap, look: next, stored, saved: touched[APPEARANCE_KEYS.saved] ? snap.saved : parseSaved(valueOf(rows, APPEARANCE_KEYS.saved)), status: "ready", error: null };
    applyLook(next);
    subs.forEach((f) => f());
  } catch (e) {
    if (stale()) return;
    // "other" (rwr-settings-subject): the session is someone else's; none of it is merged. Said and retried like whoami's "other" (rwr-appear-other-heals): never a silent idle
    if (isSubjectChanged(e)) return failUnconfirmed(my, seq, "other");
    snap.status = "failed"; snap.error = message(e); emit();
  }
}

// A write guard (rwr-settings-guards-r2): asked RIGHT BEFORE a queued request leaves (after any earlier write on its key has settled), so a write that
// waited behind another is still judged for the person who asked. null = go; a sentence = stop and say it (the page's own, never the server's); "" = stop,
// nothing to say (the person changed: the page resets itself). The guard is REQUIRED on every write (rwr-appearance-guard-r3): a look or a theme can
// never be written under the wrong person's name by a caller that forgot it. Tests of the store pass `async () => null`.
// rwr-settings-subject: a guard may also carry the page's `stale` (its one-shot "the person changed" handler): a write the SERVER refuses as
// subject_changed (the request itself went out with another person's session, after whoami said this one) is "other" and calls it, exactly
// as the guard answering "other" does. A guard without one (a store test's `async () => null`) gets the store's own refresh instead.
export type WriteGuard = (() => Promise<string | null>) & { stale?: () => void };
// A JS caller (or a cast) that leaves the guard out is refused LOUDLY, before anything changes locally or leaves the page: the compiler is the first gate, this is the second.
function needGuard(guard: unknown, fn: string): asserts guard is WriteGuard {
  if (typeof guard !== "function") throw new TypeError(`${fn}: a write guard is required`);
}
// true = the write may leave. The refusal sentence, if any, is shown the way a refused write is (snap.error) while the same person is still here.
async function mayWrite(my: number, guard: WriteGuard): Promise<boolean> {
  const stop = await guard();
  if (stop === null && epoch === my) return true;
  if (stop && epoch === my) { snap.error = stop; emit(); }
  return false;
}

// The server said subject_changed for a write (or the Apply pre-read): nothing was written or read for anybody. "other": nothing of it is merged,
// nothing is said, the unsaved pick is dropped and the page is told once (the guard's stale(), which also re-reads bound to this page's person).
function otherPerson(my: number, guard: WriteGuard) {
  if (epoch !== my) return;
  if (typeof guard.stale === "function") guard.stale(); else void refreshAppearance();
}

// one queued write per key, so two quick choices never refuse each other
function push(key: string, run: () => Promise<void>): Promise<void> {
  const prev = chains[key] ?? Promise.resolve();
  const next = prev.then(run, run);
  chains[key] = next;
  return next;
}
async function write(key: string, value: unknown | null): Promise<number> {
  const version = versions[key] ?? 0;
  const url = `/workbench/settings/${encodeURIComponent(key)}`;
  // rwr-settings-subject: every write carries the page's subject; the server refuses it (subject_changed) if the session is someone else's
  const opts = { expectSubject: subject };
  if (value === null) {
    const data = readable((await withLimit((signal) => api<{ version?: number }>("DELETE", `${url}?version=${version}`, undefined, { ...opts, signal }))).data);
    return typeof data.version === "number" ? data.version : version + 1;
  }
  const data = readable((await withLimit((signal) => api<{ version?: number }>("PUT", url, { value, version }, { ...opts, signal }))).data);
  return typeof data.version === "number" ? data.version : version + 1;
}
const STALE = "Changed on another browser. Showing the latest values.";
// the words a person knows a stored key by (never the key itself in a sentence)
const KEY_WORDS: Record<string, string> = { "ui.theme": "Theme", "ui.accent": "Accent colour", "ui.density": "Density", "ui.text_size": "Text size", "ui.saved_themes": "Saved themes" };
export const plainKey = (key: string): string => KEY_WORDS[key] ?? "This choice";
// After a LOST answer (lib/lost-answer.ts): read the account again, bound to this page's person, and say what it holds for the key. landed / not-landed / changed (the version moved and the value
// is not ours: another browser wrote) / unknown (no read answered). `wanted` is the wire value sent, or null for a reset.
type Settled = { kind: "landed" | "not-landed" | "changed"; version: number } | { kind: "unknown" };
const settleKey = (key: string, wanted: unknown | null): Promise<Settled> => untilKnown(async (): Promise<Settled> => {
  const got = await readBack((signal) => api<{ settings?: Row[] }>("GET", "/workbench/settings", undefined, { expectSubject: subject, signal }));
  if (!got.ok) return { kind: "unknown" };
  const rows = Array.isArray(got.value.data?.settings) ? got.value.data.settings! : [];
  const row = rowOf(rows, key);
  if (!row) return { kind: "unknown" };
  const version = typeof row.version === "number" ? row.version : 0;
  const landed = wanted === null ? row.is_default === true : row.is_default !== true && sameValue(row.value, wanted);
  return { kind: landed ? "landed" : version === (versions[key] ?? 0) ? "not-landed" : "changed", version };
});
// A lost answer for a look key or the saved list: "landed" (versions are updated; the caller records the write), or "failed" (the sentence is said: the refusal's own words after a read shows
// it did not land, the stale sentence when another browser wrote, "may or may not" when no read answered).
async function afterLostWrite(my: number, e: unknown, key: string, wanted: unknown | null): Promise<"landed" | "failed"> {
  const t = await settleKey(key, wanted);
  if (epoch !== my) return "failed";
  if (t.kind === "landed") { versions[key] = t.version; return "landed"; }
  if (t.kind === "changed") { await failed(my, new ApiError(409, {}), key); return "failed"; }
  if (t.kind === "not-landed") { await failed(my, e, key); return "failed"; }
  snap.error = `${plainKey(key)}: ${LOST_UNSURE}`;
  emit();
  return "failed";
}
// a refused write: stale (409) = another browser wrote first: read the account again; any other = say why, keep the page's
// choice for this device
async function failed(my: number, e: unknown, key: string) {
  if (epoch !== my) return;
  if (e instanceof ApiError && e.status === 409) {
    for (const k of Object.keys(touched)) delete touched[k];
    // bound to this page's person (rwr-appearance-guard-r3): the server person may have changed during the write, and nothing of theirs may be merged
    await loadAppearance(subject !== null);
    if (epoch === my) { snap.error = STALE; emit(); }
    return;
  }
  snap.error = `Not saved (${plainKey(key)}): ${message(e)}. It applies on this device only until it is saved.`;
  emit();
}

// Change some of the four look choices: applied at once, then saved (a value equal to the default is still a stored choice).
// Resolves true when stored.
export function chooseLook(patch: Partial<Look>, guard: WriteGuard): Promise<boolean> {
  needGuard(guard, "chooseLook");
  const my = epoch;
  const next: Look = { ...snap.look };
  const keys: LookKey[] = [];
  for (const k of LOOK_KEYS) {
    if (!(k in patch) || patch[k] === undefined) continue;
    const v = k === "theme" ? themeOf(patch[k]) : k === "accent" ? accentOf(patch[k]) : k === "density" ? densityOf(patch[k]) : sizeOf(patch[k]);
    (next as any)[k] = v;
    keys.push(k);
  }
  snap = { ...snap, look: next, error: null };
  for (const k of keys) touched[KEY_OF[k]] = (touched[KEY_OF[k]] ?? 0) + 1;
  applyLook(next);
  emit();
  let denied = false;
  return Promise.all(keys.map((k) => push(KEY_OF[k], async () => {
    if (epoch !== my) return;
    if (!(await mayWrite(my, guard))) { denied = true; return; }
    try {
      const v = await write(KEY_OF[k], WIRE_OF[k](next));
      if (epoch !== my) return;
      versions[KEY_OF[k]] = v;
      snap.stored = { ...snap.stored, [k]: true };
      emit();
    } catch (e) {
      if (isSubjectChanged(e)) { denied = true; otherPerson(my, guard); return; }
      if (isLost(e)) {
        if ((await afterLostWrite(my, e, KEY_OF[k], WIRE_OF[k](next))) === "landed") { snap.stored = { ...snap.stored, [k]: true }; emit(); return; }
        throw e;
      }
      await failed(my, e, KEY_OF[k]); throw e;
    }
  }).then(() => true, () => false))).then((r) => r.every(Boolean) && !denied);
}

// ── saved themes ──
async function writeSaved(my: number, list: SavedTheme[], guard: WriteGuard): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    let v: number;
    try { v = await write(APPEARANCE_KEYS.saved, toWire(list)); } catch (e) {
      if (!isLost(e)) throw e;
      const t = await settleKey(APPEARANCE_KEYS.saved, toWire(list));
      if (epoch !== my) return { ok: false, message: "The person changed." };
      if (t.kind !== "landed") {
        if (t.kind === "changed") { await failed(my, new ApiError(409, {}), APPEARANCE_KEYS.saved); return { ok: false, message: STALE }; }
        const m = t.kind === "not-landed" ? `Not saved: ${message(e)}` : LOST_UNSURE;
        snap.error = m; emit();
        return { ok: false, message: m };
      }
      v = t.version;
    }
    if (epoch !== my) return { ok: false, message: "The person changed." };
    versions[APPEARANCE_KEYS.saved] = v;
    touched[APPEARANCE_KEYS.saved] = (touched[APPEARANCE_KEYS.saved] ?? 0) + 1;
    snap = { ...snap, saved: list, error: null };
    emit();
    return { ok: true };
  } catch (e) {
    if (isSubjectChanged(e)) { otherPerson(my, guard); return { ok: false, message: "" }; }
    if (e instanceof ApiError && e.status === 409) { await failed(my, e, APPEARANCE_KEYS.saved); return { ok: false, message: STALE }; }
    const m = `Not saved: ${message(e)}`;
    if (epoch === my) { snap.error = m; emit(); }
    return { ok: false, message: m };
  }
}

// Save the current look under a name. Refused before any request: a bad name, a repeated name, the cap.
export async function saveTheme(name: string, guard: WriteGuard): Promise<{ ok: true } | { ok: false; message: string }> {
  needGuard(guard, "saveTheme");
  const my = epoch;
  const refuse = (m: string) => { snap.error = m; emit(); return { ok: false as const, message: m }; };
  const problem = nameProblem(name);
  if (problem) return refuse(problem);
  const clean = btrim(name);
  const dupOrFull = (): string | null =>
    snap.saved.some((t) => nameKey(t.name) === nameKey(clean)) ? `You already have a theme called "${clean}".`
    : snap.saved.length >= SAVED_CAP ? `You can keep ${SAVED_CAP} saved themes. Delete one first.` : null;
  const first = dupOrFull();
  if (first) return refuse(first);
  let res: { ok: true } | { ok: false; message: string } = { ok: false, message: "not saved" };
  await push(APPEARANCE_KEYS.saved, async () => {
    if (epoch !== my) return;
    // re-judged inside the queue: an earlier queued save (a double Enter) may have taken the name or the last place
    const again = dupOrFull();
    if (again) { res = { ok: false, message: again }; snap.error = again; emit(); return; }
    if (!(await mayWrite(my, guard))) { res = { ok: false, message: snap.error ?? "not saved" }; return; }
    res = await writeSaved(my, [...snap.saved, { name: clean, look: { ...snap.look } }], guard);
  });
  return res;
}
export async function deleteSavedTheme(name: string, guard: WriteGuard): Promise<boolean> {
  needGuard(guard, "deleteSavedTheme");
  const my = epoch;
  if (!snap.saved.some((t) => t.name === name)) return false;
  let ok = false;
  await push(APPEARANCE_KEYS.saved, async () => {
    if (epoch !== my) return;
    if (!(await mayWrite(my, guard))) return;
    ok = (await writeSaved(my, snap.saved.filter((t) => t.name !== name), guard)).ok;
  });
  return ok;
}
// Apply a saved theme: its four choices become the current look (and are stored). A theme another device has since deleted is
// not applied: the account is read again and the person is told.
export async function applySavedTheme(name: string, guard: WriteGuard): Promise<boolean> {
  needGuard(guard, "applySavedTheme");
  const my = epoch;
  const t = snap.saved.find((s) => s.name === name);
  if (!t) return false;
  // is it still there? (another device may have deleted it): one read, then apply. The read is bound to this page's person (rwr-appearance-guard-r3
  // amendment): whoami before AND after it must name the subject, or none of it is merged (another person's saved names never reach this page);
  // a different person tells the page once, through the guard (its stale()), and nothing is applied. An unreadable whoami merges nothing either,
  // and the write guard below then decides.
  try {
    const before = subject === null ? "same" : await whoamiIs(subject);
    if (epoch !== my) return false;
    if (before === "other") { await guard(); return false; }
    const { data } = await api<{ settings?: Row[] }>("GET", "/workbench/settings", undefined, { expectSubject: subject });
    if (epoch !== my) return false;
    const after = subject === null ? "same" : await whoamiIs(subject);
    if (epoch !== my) return false;
    if (after === "other") { await guard(); return false; }
    if (before === "same" && after === "same") {
      const rows = Array.isArray(data.settings) ? data.settings : [];
      const now = parseSaved(valueOf(rows, APPEARANCE_KEYS.saved));
      if (!now.some((s) => s.name === name)) {
        versions[APPEARANCE_KEYS.saved] = rowOf(rows, APPEARANCE_KEYS.saved)?.version ?? 0;
        snap = { ...snap, saved: now, error: `"${name}" is no longer in your saved themes (it was changed on another device).` };
        emit();
        return false;
      }
    }
  } catch (e) {
    // rwr-settings-subject: the session is someone else's (the server refused the read before reading anything): nothing is applied or merged
    if (isSubjectChanged(e)) { otherPerson(my, guard); return false; }
    /* the read failed: apply what this page holds; the writes below report any trouble */
  }
  // the person may have changed while the read was out (a failed read lands here too): chooseLook takes the NEW epoch,
  // so without this check the earlier person's saved look would be applied and stored for the next one
  if (epoch !== my) return false;
  return chooseLook(t.look, guard);
}

// "Workbench default": every stored look choice goes back to the default (a delete is versioned) and the look is applied at once.
// The Settings section also puts the start screen back (it is a registry row the generic frame owns). Saved themes are the
// person's own list and stay.
export async function resetToWorkbenchDefault(guard: WriteGuard): Promise<boolean> {
  needGuard(guard, "resetToWorkbenchDefault");
  const my = epoch;
  // A store that has not loaded this person's look (failed, refused, still loading) does not know which keys are stored: resetting would leave the
  // stored look in place and look like a reset (rwr-appear-sync-bound). Say so once, send nothing, change nothing.
  if (snap.status !== "ready") { snap.error = APPEARANCE_NOT_LOADED; emit(); return false; }
  const keys = LOOK_KEYS.filter((k) => snap.stored[k]);
  snap = { ...snap, look: { ...DEFAULT_LOOK }, error: null };
  for (const k of LOOK_KEYS) touched[KEY_OF[k]] = (touched[KEY_OF[k]] ?? 0) + 1;
  applyLook(DEFAULT_LOOK);
  emit();
  let denied = false;
  const results = await Promise.all(keys.map((k) => push(KEY_OF[k], async () => {
    if (epoch !== my) return;
    if (!(await mayWrite(my, guard))) { denied = true; return; }
    try {
      versions[KEY_OF[k]] = await write(KEY_OF[k], null);
      snap.stored = { ...snap.stored, [k]: false };
      emit();
    } catch (e) {
      if (isSubjectChanged(e)) { denied = true; otherPerson(my, guard); return; }
      if (isLost(e)) {
        if ((await afterLostWrite(my, e, KEY_OF[k], null)) === "landed") { snap.stored = { ...snap.stored, [k]: false }; emit(); return; }
        throw e;
      }
      await failed(my, e, KEY_OF[k]); throw e;
    }
  }).then(() => true, () => false)));
  return results.every(Boolean) && !denied;
}

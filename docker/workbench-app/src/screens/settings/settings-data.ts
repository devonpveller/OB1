// Settings (rwr-settings-shell): what the screen reads and writes, all through lib/api.ts and /workbench/settings.
// The SERVER decides who is an admin and what an admin sees: GET /workbench/settings answers the caller's own (user-tier)
// settings and `admin: true|false`; the shared settings are asked for (GET /workbench/settings/admin) only when that
// says true, and the server refuses everyone else, so nothing here hides an admin key - it never receives one.
// Every key says who can see it by `tag`, a column of its registry row (slot 550); the legend below names the four tags.
import { api, isSubjectChanged } from "../../lib/api";
import { failureText, UnreadableAnswer, readable } from "../../lib/failure-text";
import { isLost, LOST_UNSURE, readBack, sameValue, untilKnown, withLimit } from "../../lib/lost-answer";

export type Tag = "only_you" | "on_server" | "cloud" | "admin_all";

// The legend, in the order the screen shows it. `cloud` is defined so a key that ever carries it is drawn honestly, but
// the registry refuses it on every key until the models / keys / egress phase: no setting carries it today.
export const LEGEND: { tag: Tag; label: string; means: string; short: string }[] = [
  // `means` is the long sentence (screen readers, the title of a chip); `short` is the canvas strip's phrase, true of this system (rwr-set-account-privacy):
  // an admin can act as a person only after giving a reason, on the record (routes/auth.ts), so "not even an admin" would not be true.
  { tag: "only_you", label: "Only you", means: "Kept with your account. With workbench sign-in on, other people are not shown it; an admin sees it only when acting as you, with a reason, on the record.", short: "kept with your account; with sign-in on, others are not shown it, except an admin acting as you, on the record" },
  { tag: "on_server", label: "Stays on this server", means: "A service on this server reads it on your behalf.", short: "read for you by a service on this server" },
  { tag: "cloud", label: "Sent to a cloud provider", means: "The value leaves this server for a cloud provider. No setting carries this tag yet.", short: "the value goes to a cloud provider (no setting does yet)" },
  { tag: "admin_all", label: "Admin", means: "One value for everybody. Only an admin sees and changes it here.", short: "changes it for everyone" },
];
export const TAG_LABEL: Record<string, string> = Object.fromEntries(LEGEND.map((l) => [l.tag, l.label]));

export type Setting = {
  key: string;
  tier: "user" | "admin";
  type: string;
  section: string;
  position: number;
  label: string;
  help: string;
  default: unknown;
  env: string | null;
  read_by?: string; // which service or screen reads it, and when (the registry's words)
  unit?: string | null; // rwr-set-labels-api (slot 811): "pages", "minutes", ...; null on a row with no number
  unit_divisor?: number | string | null; // what a stored number is divided by to show it in `unit` (60000: milliseconds stored, minutes shown)
  limits?: string | null; // the limits as one phrase in that unit ("3 to 30 minutes"); null when there is none
  validation: Record<string, unknown>;
  editable: boolean;
  tag: string | null;
  ceiling?: number; // rwr-settings-defaults: the highest value the admin's limit allows this key (only a key that has one)
  ceiling_phrase?: string; // what that ceiling is, in the server's words
  value: unknown;
  is_default: boolean;
  version: number;
};

export type Loaded = { admin: boolean; user: Setting[]; shared: Setting[] };

// A section of the list: what it is called and what it says about itself. A section the registry has but this table does
// not know still shows (under its own name), so a later item's keys are never silently dropped.
const SECTION_TITLE: Record<string, string> = {
  "user:ui": "Start screen",
  "user:notify": "Notifications",
  "user:refinery": "My ideas",
  "user:research": "Research defaults",
  "user:library": "Library and Recently viewed", // the artboard's pane heads (rwr-set-pickers-r2); rwr-set-account-privacy owns the section ORDER and the Account / Privacy heads
  "user:digest": "Podcasts and voices",
  "admin:digest": "Podcast archive",
  "admin:research": "Research limits", // the canvas's name; the pane also holds the curator limits
};
export const sectionTitle = (tier: "user" | "admin", section: string) => SECTION_TITLE[`${tier}:${section}`] ?? section;

// The keys the Appearance panel draws itself (rwr-appearance, slot 700). The section 'ui' is "Appearance" when the registry holds
// any of them, else (an account whose migration is not applied yet) it is the plain "Start screen" it was.
export const APPEARANCE_ROWS = ["ui.theme", "ui.accent", "ui.density", "ui.text_size", "ui.saved_themes"];
export const hasAppearance = (keys: Setting[]) => keys.some((k) => APPEARANCE_ROWS.includes(k.key));

// The notification keys (rwr-notify-prefs, slot 720) are registered in section 'ui' with the name notify.<class>; the screen
// gives them their own section, "Notifications", drawn by Notifications.tsx. Which section a key belongs to is the SCREEN's
// grouping only: the key keeps what the registry says. A key of another section is never pulled in.
export const NOTIFY_SECTION = "notify";
export const isNotify = (s: Setting) => s.tier === "user" && s.section === "ui" && s.key.startsWith("notify.");
// ONE grouping function for the screen: the notification keys (section 'ui') are "Notifications", the Library keys
// (rwr-settings-defaults, slot 730; also registered in 'ui') are "library"; anything else keeps its registry section.
const groupOf = (s: Setting) =>
  isNotify(s) ? NOTIFY_SECTION : s.tier === "user" && s.key.startsWith("library.") ? "library"
    // the artboard's "Research defaults" holds the idea keys too (Suggest angles, A quiet idea rests, What brings a resting idea back): one pane, the research keys first
    : s.tier === "user" && s.section === "refinery" ? "research" : s.section;

// Keys the app keeps for itself (the locked / last document, Recently viewed): identifiers it writes as you work, not
// preferences, so the frame does not offer them as a form.
// The Library time strip's remembered span (rwr-lib-timeline, slot 807) is the same: a choice made on the strip itself, kept with the account.
// The kept search queries (rwr-r3-memory, type kept_query) are app state too: typed text the boxes keep for the person, never a preference.
// The Documents sort (rwr-docs-fid, ui.documents_sort) is the list's own choice, kept the same way: the Documents screen draws it, Settings does not.
// The chosen Podcasts tab (rwr-pod-listen, ui.podcasts_tab) is the list's own choice, kept the same way: the Podcasts screen draws it, Settings does not.
export const isAppState = (s: Setting) => s.type === "ref_list" || s.type === "kept_query" || s.validation?.ref === "doc_path" || s.validation?.ref === "timeline_span" || s.key === "ui.documents_sort" || s.key === "ui.podcasts_tab";

// A hidden-suggestions list is app state (its own control below), so the generic form does not draw it.
export const HIDDEN_SUGGESTIONS = "library.hidden_suggestions";

// ---- the list of sections in the canvas's order (rwr-set-account-privacy) ----
// Account and Privacy are panes of their own (Account.tsx, Privacy.tsx), Attention is the person's own panel (Attention.tsx); the rest are the
// registry's sections. One rank decides the order of every entry; a registry section the table does not know follows the known ones.
export const ACCOUNT_ID = "user-account";
export const PRIVACY_ID = "user-privacy";
export const ATTENTION_ID = "user-attention-tracking";
const RANK: Record<string, number> = { [ACCOUNT_ID]: 0, [PRIVACY_ID]: 1, "user-research": 2, "user-library": 3, [ATTENTION_ID]: 4, "user-digest": 5, "user-ui": 6, "user-notify": 7, "admin-research": 0 }; // the admin list: Research limits first (the canvas's order), then any other shared section
export const rankOf = (id: string): number => RANK[id] ?? 8;
export const titleOfPane = (id: string): string => (id === ACCOUNT_ID ? "Account and sign-in" : id === PRIVACY_ID ? "Privacy defaults" : id === ATTENTION_ID ? "Attention" : id);
export type NavEntry = { id: string; title: string; kind: "account" | "privacy" | "attention" | "registry" };
/** The "Yours" list: Account, Privacy, then the registry's sections and Attention in the canvas's order (a stable sort: equal ranks keep registry order). */
export function yoursNav(yours: Section[]): NavEntry[] {
  const all: NavEntry[] = [
    { id: ACCOUNT_ID, title: titleOfPane(ACCOUNT_ID), kind: "account" },
    { id: PRIVACY_ID, title: titleOfPane(PRIVACY_ID), kind: "privacy" },
    ...yours.map((s) => ({ id: s.id, title: s.title, kind: "registry" as const })),
    { id: ATTENTION_ID, title: titleOfPane(ATTENTION_ID), kind: "attention" },
  ];
  return all.map((e, i) => ({ e, i })).sort((a, b) => rankOf(a.e.id) - rankOf(b.e.id) || a.i - b.i).map((x) => x.e);
}

// What each pane says under its head: a one-line blurb. Every sentence is true of this system (the findings file cites what backs it).
const BLURB: Record<string, string> = {
  [ACCOUNT_ID]: "Who you are to the workbench. When sign-in is on, it is through your Authentik account.",
  [PRIVACY_ID]: "What happens to anything personal.",
  "user-research": "How your research runs start. The limits every run obeys are admin settings.",
  "user-library": "Recently viewed is the row of things you just looked at in the Library: temporary, not the same as Saved. (The trail is something else: the history of changes, in What’s shifting.)",
  [ATTENTION_ID]: "Off until you switch it on. It counts your activity per topic: counts and minutes only. It is kept with your account, and no model reads it.",
  "user-digest": "Your radios, episodes and discussions. Who speaks, how they think and how they sound live in Cast and voices.",
  "user-ui": "How the workbench looks for you. The screens themselves have a fixed layout.",
  "user-notify": "The kinds of thing that can get your attention. Most kinds can be switched on or off in the workbench; one says it is always on.",
  "admin-research": "Presets inside fixed ranges, for every user. Each choice sets several limits together. Every change is recorded in a log.",
};
// The chips in a pane head: the tags its own rows carry (in the legend's order), so a head never claims more or less than its rows. Account and Privacy say
// "Only you" (they show nothing but you); Attention is the person's own panel: private, and no model reads it (the A11 scan, contracts/attention_scan.ts).
export function paneTags(entry: Pick<NavEntry, "kind"> | null, keys: Setting[], tier: "user" | "admin"): Tag[] {
  if (entry?.kind === "account" || entry?.kind === "privacy") return ["only_you"];
  if (entry?.kind === "attention") return ["only_you", "on_server"];
  const seen = new Set(keys.map((k) => k.tag));
  const out = LEGEND.map((l) => l.tag).filter((t) => seen.has(t));
  return out.length ? out : tier === "admin" ? ["admin_all"] : [];
}
export const BLURBS: Readonly<Record<string, string>> = BLURB;
export const blurbOf = (id: string): string | null => BLURB[id] ?? null;

export type Section = { id: string; tier: "user" | "admin"; section: string; title: string; keys: Setting[] };
export function sectionsOf(tier: "user" | "admin", list: Setting[]): Section[] {
  const by = new Map<string, Setting[]>();
  for (const s of list) {
    if (s.tier !== tier || (tier === "user" && isAppState(s) && s.key !== HIDDEN_SUGGESTIONS)) continue;
    by.set(groupOf(s), [...(by.get(groupOf(s)) ?? []), s]);
  }
  return [...by.entries()].map(([section, keys]) => ({
    id: `${tier}-${section}`, tier, section,
    title: tier === "user" && section === "ui" && hasAppearance(keys) ? "Appearance" : sectionTitle(tier, section),
    keys: keys.sort((a, b) => Number(a.section === "refinery") - Number(b.section === "refinery") || a.position - b.position || a.key.localeCompare(b.key)),
  }));
}

// A key no screen or service reads yet says so, in the registry's own words ("... (kept now, applied when the Library opens)"): the
// row shows "Kept now; applied when the Library opens." so a stored value never looks like it does something. null = it is applied.
export function notAppliedNote(s: Pick<Setting, "read_by">): string | null {
  const m = /kept now, applied when ([^)]+?) opens\)/i.exec(s.read_by ?? "");
  return m ? `Kept now; applied when ${m[1]} opens.` : null;
}

const URL = "/workbench/settings";
const keyUrl = (key: string, admin: boolean) => `${URL}${admin ? "/admin" : ""}/${encodeURIComponent(key)}`;

// rwr-settings-subject: `subject` is the person the screen is for (the whoami subject_sub the shell handed it); every read and write below carries it
// (x-ob-expect-subject) and the server refuses one whose session is someone else's (412 subject_changed) before reading or writing anything.
// A refused read throws (the screen says it could not read, naming nobody); a refused write answers { other: true }: nothing of it is shown or
// merged, and the screen reads again (onStale). null = no header, as before.
export async function loadSettings(subject: string | null = null, signal?: AbortSignal): Promise<Loaded> {
  const opts = { expectSubject: subject, ...(signal ? { signal } : {}) };
  const { data } = await api<{ admin?: boolean; settings?: Setting[] }>("GET", URL, undefined, opts);
  if (!data || typeof data !== "object" || (typeof (data as { text?: unknown }).text === "string" && !Array.isArray(data.settings))) throw new UnreadableAnswer("no settings");
  const admin = data.admin === true; // the server's answer, never a guess
  const user = Array.isArray(data.settings) ? data.settings : [];
  let shared: Setting[] = [];
  if (admin) {
    const r = await api<{ settings?: Setting[] }>("GET", `${URL}/admin`, undefined, opts);
    shared = Array.isArray(r.data.settings) ? r.data.settings : [];
  }
  return { admin, user, shared };
}

// ---- who a write is for (rwr-suggest-key) ----
// A save is tied to the person who clicked: the screen's turn (bumped when the shell hands the page to another person), the account-state epoch
// (bumped when another sign-in resets the state) AND the subject the page was drawn for. All three are read at click time and again before the write is
// sent (against the server's own "who is signed in now", so the guard does not lean on the shell having noticed) and before EACH thing the answer
// changes. The page is never trusted to know: unknown (whoami could not be read) is "no" - nothing is sent that cannot be tied to the person who clicked.
export type Who = { turn: number; epoch: number; subject: string | null };
export const sameWho = (a: Who, b: Who) => a.turn === b.turn && a.epoch === b.epoch && a.subject === b.subject;
export type WhoCheck = "same" | "other" | "unknown";
export async function checkSignedIn(w: Who, now: () => Who): Promise<WhoCheck> {
  if (w.subject === null) return "unknown"; // no person is on the page: a save cannot be tied to anyone, so unknown is "no" (never "same")
  let sub: unknown; // whoami could not be read: sub stays undefined, which is "unknown" - unless the person changed meanwhile ("other")
  try { sub = (await api<{ subject_sub?: unknown }>("GET", "/workbench/workspace/whoami")).data?.subject_sub; } catch { /* sub stays undefined */ }
  if (!sameWho(w, now())) return "other";
  if (typeof sub !== "string") return "unknown";
  return sub === w.subject ? "same" : "other";
}

// The one sentence a save says when it could not be tied to the person who clicked (signed out, or whoami could not be read): never the server's text.
export const NOT_CONFIRMED = "Not saved: could not confirm who is signed in. Nothing was changed.";
// ONE awaited write, judged for the person who clicked (rwr-settings-guards-r2): ask whoami first (nothing is sent for "other" or "unknown"), run the
// write, and ask the page again afterwards ("other" = the person changed meanwhile: the answer is dropped, never shown or merged). A chain of writes
// calls this once per write, so the check is made again before EACH one.
export type Guarded<T> = { kind: "ran"; value: T } | { kind: "other" } | { kind: "unknown" };
export async function guardedWrite<T>(w: Who, now: () => Who, run: () => Promise<T>): Promise<Guarded<T>> {
  const c = await checkSignedIn(w, now);
  if (c === "other") return { kind: "other" };
  if (c === "unknown") return { kind: "unknown" };
  const value = await run();
  if (!sameWho(w, now())) return { kind: "other" };
  if (isOther(value)) return { kind: "other" }; // rwr-settings-subject: the server said the session is someone else's: nothing ran
  return { kind: "ran", value };
}

// `lost`: the answer was lost (lib/lost-answer.ts: a dropped connection, 502, 503, 504, a time-out, an answer that is not the server's own), so the write may have landed: the screen reads the state again (settleSetting / settleLimit) before it says anything
export type SaveResult = { ok: true; row: Setting } | { ok: false; status: number; message: string; other?: true; lost?: true };
// a write the server refused as subject_changed: "other" (never a failure sentence, never "Saved")
export const isOther = (r: unknown): boolean => !!r && typeof r === "object" && (r as { ok?: unknown }).ok === false && (r as { other?: unknown }).other === true;
const otherResult = (e: unknown) => ({ ok: false as const, status: (e as { status: number }).status, message: "", other: true as const });
// What a failed write says: lib/failure-text.ts (only a 400, 404 or 409 keeps the registry words; a 403 and every other 4xx, a 5xx, no answer and an unreadable 200 say a fixed sentence, never the body).
const failure = (e: unknown): { ok: false; status: number; message: string; lost?: true } => ({ ok: false, ...failureText(e), ...(isLost(e) ? { lost: true as const } : {}) });
const fail = (e: unknown): SaveResult => failure(e);

// One write, versioned: the version is the one this screen last read, so a change made on another browser meanwhile is
// refused (409) instead of overwritten; the answer is the row as stored.
export async function saveSetting(s: Setting, value: unknown, subject: string | null = null): Promise<SaveResult> {
  try {
    const { data } = await withLimit((signal) => api<Setting>("PUT", keyUrl(s.key, s.tier === "admin"), s.tier === "admin" ? { value } : { value, version: s.version }, { expectSubject: subject, signal }));
    return { ok: true, row: { ...s, ...readable(data) } };
  } catch (e) {
    if (isSubjectChanged(e)) return otherResult(e);
    return fail(e);
  }
}

// Back to the default: a user key is deleted at the version last read (a delete is itself a version).
export async function resetSetting(s: Setting, subject: string | null = null): Promise<SaveResult> {
  try {
    const q = s.tier === "admin" ? "" : `?version=${s.version}`;
    const { data } = await withLimit((signal) => api<Setting>("DELETE", keyUrl(s.key, s.tier === "admin") + q, undefined, { expectSubject: subject, signal }));
    return { ok: true, row: { ...s, ...readable(data) } };
  } catch (e) {
    if (isSubjectChanged(e)) return otherResult(e);
    return fail(e);
  }
}

// ---- after a LOST answer: read what the server holds and say what it shows (lib/lost-answer.ts) ----
// A row: landed (the stored value is what was sent, or the row is back at its default after a reset), not-landed (it holds the value it held when the page read it: the same
// version), changed (the version moved and the value is not ours: another browser wrote), unknown (the read failed, timed out or does not hold the row).
export type Settled = { kind: "landed"; row: Setting } | { kind: "not-landed"; row: Setting } | { kind: "changed"; row: Setting } | { kind: "unknown" };
export const settleSetting = (s: Setting, wanted: { reset: true } | { value: unknown }, subject: string | null = null): Promise<Settled> => untilKnown(() => settleSettingOnce(s, wanted, subject));
async function settleSettingOnce(s: Setting, wanted: { reset: true } | { value: unknown }, subject: string | null): Promise<Settled> {
  const got = await readBack((signal) => loadSettings(subject, signal));
  if (!got.ok) return { kind: "unknown" };
  const row = (s.tier === "admin" ? got.value.shared : got.value.user).find((x) => x.key === s.key);
  if (!row) return { kind: "unknown" };
  if ("reset" in wanted ? row.is_default : !row.is_default && sameValue(row.value, wanted.value)) return { kind: "landed", row };
  return { kind: row.version === s.version ? "not-landed" : "changed", row };
}
export type SettledGroup = { kind: "landed" | "not-landed" | "changed"; group: LimitGroup } | { kind: "unknown" };
export const settleLimit = (before: LimitGroup, preset: string | null, subject: string | null = null): Promise<SettledGroup> => untilKnown(() => settleLimitOnce(before, preset, subject));
async function settleLimitOnce(before: LimitGroup, preset: string | null, subject: string | null): Promise<SettledGroup> {
  const got = await readBack((signal) => loadLimits(subject, signal));
  if (!got.ok) return { kind: "unknown" };
  const group = got.value.find((x) => x.group === before.group);
  if (!group) return { kind: "unknown" };
  if (preset === null ? group.values.every((v) => v.is_default) : group.current === preset) return { kind: "landed", group };
  return { kind: sameValue(group, before) ? "not-landed" : "changed", group };
}
// The one sentence after a lost answer that the read-back could not settle (a row, a limit group, a theme). The other outcomes use words that already exist:
// landed is "Saved", not landed is the "Not saved: ..." it always said (now known to be true), another browser's write is "Changed on another browser. Showing the latest value."
export { LOST_UNSURE };

// What a screen does with a LOST answer for one row (every kind of row: a field, the hidden-suggestions row, a notification switch, the start screen's reset): read the row
// again, then say what it shows. "other": the person changed meanwhile (nothing of it is shown). "saved": it landed (the row as stored). "stale": another browser wrote.
// "refused": it did not land (the first answer's own words are true now). "unsure": the read failed too.
export type AfterLost = { kind: "other" } | { kind: "saved"; row: Setting } | { kind: "stale" } | { kind: "refused" } | { kind: "unsure" };
export async function afterLost(row: Setting, wanted: { reset: true } | { value: unknown }, w: Who, now: () => Who): Promise<AfterLost> {
  const t = await settleSetting(row, wanted, w.subject); 
  if (!sameWho(w, now())) return { kind: "other" };
  return t.kind === "landed" ? { kind: "saved", row: t.row } : t.kind === "changed" ? { kind: "stale" } : t.kind === "not-landed" ? { kind: "refused" } : { kind: "unsure" };
}

// ---- the admin research limits (rwr-settings-defaults): named presets inside fixed ranges, never a number typed in ----
export type LimitValue = { key: string; label: string; value: unknown; is_default: boolean; min: number | null; max: number | null };
export type LimitPreset = { preset: string; label: string; help: string; values: { key: string; label: string; value: unknown }[] };
export type LimitGroup = { group: string; label: string; help: string; current: string; presets: LimitPreset[]; values: LimitValue[] };
export type LogLine = { id: number; at: string; actor: string; action: string; key: string; old_value: unknown; new_value: unknown; group: string | null; preset: string | null };

const LIMITS = `${URL}/admin/limits`;
// rwr-callers-subject: the admin limits calls carry the page's subject too (null = no header, as before); a refused read throws, a refused write is { other: true }
export async function loadLimits(subject: string | null = null, signal?: AbortSignal): Promise<LimitGroup[]> {
  const { data } = await api<{ groups?: LimitGroup[] }>("GET", LIMITS, undefined, { expectSubject: subject, ...(signal ? { signal } : {}) });
  return Array.isArray(data.groups) ? data.groups : [];
}
export type LimitResult = { ok: true; group: LimitGroup } | { ok: false; status: number; message: string; other?: true; lost?: true };
const limitFail = (e: unknown): LimitResult => (isSubjectChanged(e) ? otherResult(e) : failure(e));
export async function applyPreset(group: string, preset: string, subject: string | null = null): Promise<LimitResult> {
  try {
    const { data } = await withLimit((signal) => api<LimitGroup>("PUT", `${LIMITS}/${encodeURIComponent(group)}`, { preset }, { expectSubject: subject, signal }));
    return { ok: true, group: readable(data) };
  } catch (e) {
    return limitFail(e);
  }
}
export async function resetGroup(group: string, subject: string | null = null): Promise<LimitResult> {
  try {
    const { data } = await withLimit((signal) => api<LimitGroup>("DELETE", `${LIMITS}/${encodeURIComponent(group)}`, undefined, { expectSubject: subject, signal }));
    return { ok: true, group: readable(data) };
  } catch (e) {
    return limitFail(e);
  }
}
export async function loadLog(subject: string | null = null): Promise<LogLine[]> {
  const { data } = await api<{ log?: LogLine[] }>("GET", `${LIMITS}/log?limit=30`, undefined, { expectSubject: subject });
  return Array.isArray(data.log) ? data.log : [];
}

// ---- words and human units (rwr-set-pickers-r2): what slot 811 ships (validation.labels / options, unit, unit_divisor) ----
// A value the labels do not know shows as itself, so a registry that ships none (an older one) draws what it always drew.
export const divisorOf = (s: Pick<Setting, "unit_divisor">): number => { const d = Number(s.unit_divisor ?? 1); return Number.isFinite(d) && d > 0 ? d : 1; };
export function labelsOf(s: Pick<Setting, "validation">): Record<string, string> {
  const l = s.validation?.labels;
  if (!l || typeof l !== "object" || Array.isArray(l)) return {};
  return Object.fromEntries(Object.entries(l as Record<string, unknown>).filter(([, v]) => typeof v === "string") as [string, string][]);
}
// the only numbers a choice-type number accepts, in the stored unit, ascending; [] = no choice list
export function optionsOf(s: Pick<Setting, "validation">): number[] {
  const o = s.validation?.options;
  return Array.isArray(o) ? o.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b) : [];
}
// a stored number shown in its unit (milliseconds -> minutes), without float dust
export const inUnit = (s: Pick<Setting, "unit_divisor">, raw: number): number => Math.round((raw / divisorOf(s)) * 1e6) / 1e6;
export const fromUnit = (s: Pick<Setting, "unit_divisor">, human: number): number => Math.round(human * divisorOf(s) * 1e6) / 1e6;
const one = (u: string) => (/[^s]s$/.test(u) ? u.slice(0, -1) : u); // "pages" -> "page" (a count of exactly one)
// "20 pages", "1 step", "5 minutes"; a number with no unit is just the number
export function withUnit(s: Pick<Setting, "unit" | "unit_divisor">, raw: number): string {
  const n = inUnit(s, raw);
  return s.unit ? `${n} ${n === 1 ? one(s.unit) : s.unit}` : String(n);
}
// a value in words: the registry's label for it (an enum token, or a special number such as 0 = Never), else a number with its unit, else show()
export function valueWords(s: Pick<Setting, "type" | "validation" | "unit" | "unit_divisor">, v: unknown): string {
  if (v === null || v === undefined || v === "") return show(v);
  const labelled = labelsOf(s)[String(v)];
  if (labelled) return labelled;
  if ((s.type === "integer" || s.type === "number") && typeof v === "number") return withUnit(s, v);
  return show(v);
}
// the limits of a typed number as one phrase in its unit: "1 to 365 days", "at most 80 pages" (the admin's ceiling lowers the top)
export function limitsText(s: Setting): string | null {
  const v = s.validation ?? {};
  const hi = [v.max, s.ceiling].filter((x): x is number => typeof x === "number");
  const max = hi.length ? Math.min(...hi) : undefined;
  const min = typeof v.min === "number" ? v.min : undefined;
  const u = s.unit ? ` ${s.unit}` : "";
  if (min !== undefined && max !== undefined) return `${inUnit(s, min)} to ${inUnit(s, max)}${u}`;
  if (min !== undefined) return `at least ${inUnit(s, min)}${u}`;
  if (max !== undefined) return `at most ${inUnit(s, max)}${u}`;
  return null;
}

// The server's own rules for a typed number (the registry's min / max, a whole number for an integer, and the admin ceiling for a
// key that has one), in the server's words, so the field refuses what the server would refuse before it is sent. A null is fine.
// `n` is the STORED number; a limit is worded in the unit the screen shows (3 to 30 minutes, not 180000).
export function numberProblem(s: Setting, n: number): string | null {
  if (!Number.isFinite(n)) return "must be a number";
  if (s.type === "integer" && n !== Math.trunc(n)) return "must be a whole number";
  const v = s.validation ?? {};
  const w = (x: number) => (s.unit ? withUnit(s, x) : String(inUnit(s, x)));
  const opts = optionsOf(s);
  if (opts.length && !opts.includes(n)) return `must be ${opts.map((o) => String(inUnit(s, o))).join(", ")}${s.unit ? " " + s.unit : ""}`;
  if (typeof v.min === "number" && n < v.min) return `must be at least ${w(v.min)}`;
  if (typeof v.max === "number" && n > v.max) return `must be at most ${w(v.max)}`;
  if (typeof s.ceiling === "number" && n > s.ceiling) return `must be at most ${w(s.ceiling)}${s.ceiling_phrase ? ` (${s.ceiling_phrase})` : ""}`;
  return null;
}

// What a value looks like in words (read-only rows, the default beside a field).
export function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "not set";
  if (typeof v === "boolean") return v ? "on" : "off";
  if (typeof v === "object") return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${String(x)}`).join(", ");
  return String(v);
}

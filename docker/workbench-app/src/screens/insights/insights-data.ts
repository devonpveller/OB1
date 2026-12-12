// Library > Insights, the data side (rwr-ins-ui-a). Reads the caller's own aggregates (rwr-ins-api-a: GET contract/attention/insights/
// interests | heatmap | tracked | library) through the app's one door and shapes them. Nothing here is stored in the browser, and a topic's
// name is looked up only in the person's own lists in memory (their ideas and documents, the titles the page already holds): a topic the
// page cannot name is shown as its kind ("An idea"), never as the opaque reference.
import { api, ApiError } from "../../lib/api";
import { dayToIso, isoToDay, type Range } from "../../lib/timeline";
import { readAttention, setAttention, dontTrack, trackAgain, type AttentionState } from "../../lib/attention";
import { readIdeas } from "../ideas/ideas-data";
import { titles } from "../../lib/recent";
import { itemUrl } from "../library/library-data";
import { DOC_PREFIX } from "../documents/docs-data";
import { readSourceForQuestion } from "../research-start/start-data";

const P = "/workbench/contract/attention/insights";
export type SwitchState = "on" | "paused" | "off";

export type Interest = {
  rank: number; topic: string; kind: string; tracked: boolean; points: number; byKind: Record<string, number>;
  direction: string; priorPoints: number; lastAt: string | null;
};
export type InterestsView = { state: SwitchState; learning: boolean; total: number; interests: Interest[]; range: Range | null };
export type HeatRow = { rank: number; topic: string; tracked: boolean; cells: (number | null)[] };
export type HeatView = { state: SwitchState; learning: boolean; weeks: string[]; max: number; rows: HeatRow[] };
export type TrackedView = { state: SwitchState; learning: boolean; asked: boolean; rows: number; oldestAt: string | null; untracked: string[] };
export type LibraryView = {
  mine: { documents: number; ideas: number; runs: number; readingUnread: number; favourites: number };
  shared: { sources: number; claims: number; claimsOnOneSource: number };
};

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
const str = (x: unknown) => (typeof x === "string" ? x : "");
const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
const stateOf = (x: unknown): SwitchState => (x === "on" || x === "paused" ? x : "off");
const bad = (what: string) => new Error("unexpected answer: " + what);

const q = (r: Range | null) => (r ? `from=${dayToIso(r.from)}&to=${dayToIso(r.to)}` : "");

export async function readInterests(r: Range | null): Promise<InterestsView> {
  const { data } = await api<any>("GET", `${P}/interests?${q(r)}${r ? "&" : ""}limit=20`);
  if (!data || typeof data !== "object" || !Array.isArray(data.interests)) throw bad("no interests");
  return {
    state: stateOf(data.state), learning: data.learning === true, total: num(data.total), range: r,
    interests: arr(data.interests).map((i): Interest => ({
      rank: num(i?.rank), topic: str(i?.topic), kind: str(i?.kind), tracked: i?.tracked !== false, points: num(i?.points),
      byKind: i?.by_kind && typeof i.by_kind === "object" ? i.by_kind : {}, direction: str(i?.trend?.direction), priorPoints: num(i?.trend?.prior_points),
      lastAt: typeof i?.last_at === "string" ? i.last_at : null,
    })).filter((i) => i.topic),
  };
}

export async function readHeatmap(r: Range | null): Promise<HeatView> {
  const { data } = await api<any>("GET", `${P}/heatmap?${q(r)}${r ? "&" : ""}limit=20&weeks=8`);
  if (!data || typeof data !== "object" || !Array.isArray(data.rows) || !Array.isArray(data.weeks)) throw bad("no heatmap");
  return {
    state: stateOf(data.state), learning: data.learning === true, max: num(data.max), weeks: arr(data.weeks).map(str),
    rows: arr(data.rows).map((x): HeatRow => ({ rank: num(x?.rank), topic: str(x?.topic), tracked: x?.tracked !== false, cells: arr(x?.cells).map((c) => (typeof c === "number" ? c : null)) })).filter((x) => x.topic),
  };
}

export async function readTracked(): Promise<TrackedView> {
  const { data } = await api<any>("GET", `${P}/tracked`);
  if (!data || typeof data !== "object" || typeof data.state !== "string" || !Array.isArray(data.untracked)) throw bad("no tracking state");
  return { state: stateOf(data.state), learning: data.learning === true, asked: data.asked === true, rows: num(data.rows), oldestAt: typeof data.oldest_at === "string" ? data.oldest_at : null, untracked: arr(data.untracked).map(str).filter(Boolean) };
}

export async function readLibrary(): Promise<LibraryView> {
  const { data } = await api<any>("GET", `${P}/library`);
  if (!data || typeof data !== "object" || !data.mine || !data.shared) throw bad("no library numbers");
  return {
    mine: { documents: num(data.mine.documents), ideas: num(data.mine.ideas), runs: num(data.mine.runs), readingUnread: num(data.mine.reading_unread), favourites: num(data.mine.favourites) },
    shared: { sources: num(data.shared.sources), claims: num(data.shared.claims), claimsOnOneSource: num(data.shared.claims_on_one_source) },
  };
}

export const readNotice = readAttention; // the server's own words for what is counted and what is never kept
export type Notice = AttentionState["notice"];
export { setAttention, dontTrack, trackAgain };

// a failed read as the R4 card's details: only shapes the allow-list admits (a clock time, then a fixed phrase), never a service's text
export function failureLines(e: unknown): string[] {
  const t = new Date();
  const clock = [t.getHours(), t.getMinutes(), t.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
  if (e instanceof ApiError && e.status >= 400 && e.status <= 599) return [`${clock}  the server answered with status ${e.status}`];
  return [`${clock}  the connection dropped`];
}

// ── names: the person's own lists, in memory only ──
export type Names = { get: (topic: string) => string };
export const KIND_WORD: Record<string, string> = { source: "A source", claim: "A claim", doc: "A document", idea: "An idea", run: "A research run", scope: "A topic" };
const ideaNames = new Map<string, string>();
const docNames = new Map<string, string>();
const srcNames = new Map<string, string>(); // titles of ACTIVE shared sources the cards show (Next to your interests, Edges warming up), in memory only
export async function readNames(): Promise<Names> {
  ideaNames.clear(); docNames.clear(); srcNames.clear();
  await Promise.all([
    readIdeas().then((l) => l.forEach((i) => i.title && ideaNames.set(i.id, i.title))).catch(() => undefined),
    api<any>("GET", "/workbench/contract/documents?limit=500").then(({ data }) => arr(data?.documents).forEach((d) => { if (typeof d?.id === "string" && d.title) docNames.set(d.id, String(d.title)); })).catch(() => undefined),
  ]);
  return { get: nameOf };
}
/** The titles of these shared sources, for the cards that name one (an ACTIVE source only: a hidden, cut-loose or held one gives no title). */
export async function nameSources(ids: string[]): Promise<void> {
  await Promise.all(ids.filter((i) => !srcNames.has(i)).map((i) => readSourceForQuestion(i).then((t) => { if (t) srcNames.set(i, t); }).catch(() => undefined)));
}
const split = (topic: string): [string, string] => { const i = topic.indexOf(":"); return i < 0 ? ["", topic] : [topic.slice(0, i), topic.slice(i + 1)]; };
export function nameOf(topic: string): string {
  const [kind, id] = split(topic);
  if (kind === "idea") return ideaNames.get(id) ?? KIND_WORD.idea;
  if (kind === "doc") return docNames.get(id) ?? KIND_WORD.doc;
  if (kind === "source" && srcNames.has(id)) return srcNames.get(id)!;
  if (kind === "source" || kind === "claim") return titles.get(kind, id) ?? KIND_WORD[kind];
  if (kind === "scope") { const h = id.replace(/[-_.]+/g, " ").trim(); return h ? h.charAt(0).toUpperCase() + h.slice(1) : KIND_WORD.scope; }
  return KIND_WORD[kind] ?? "A topic";
}
export function openHref(topic: string): string | null {
  const [kind, id] = split(topic);
  if (kind === "idea") return "/ideas";
  if (kind === "doc") return DOC_PREFIX + encodeURIComponent(id);
  if (kind === "source" || kind === "claim") return itemUrl(kind, id);
  if (kind === "run") return "/research";
  return null;
}

// ── words ──
const KIND_ORDER = ["open", "minutes", "cite", "search", "research", "discuss", "save"];
const VERB: Record<string, (n: number) => string> = {
  open: (n) => `opened ${n}`, minutes: (n) => (n >= 60 ? `${Math.floor(n / 60)} h ${n % 60} m reading` : `${n} m reading`), cite: (n) => `cited ${n}`,
  search: (n) => `searched ${n}`, research: (n) => `researched ${n}`, discuss: (n) => `discussed ${n}`, save: (n) => `saved ${n}`,
};
/** "opened 58 · 6 h 40 m reading · cited 9": what was done, from the kinds the server counted (a kind with no count is left out). */
export function whatYouDid(by: Record<string, number>): string {
  const parts = KIND_ORDER.filter((k) => num(by[k]) > 0).map((k) => VERB[k](Math.round(num(by[k]))));
  return parts.length ? parts.join(" · ") : "nothing in this range";
}
export const TREND: Record<string, { text: string; tone: "good" | "weak" | "" }> = {
  new: { text: "new", tone: "good" }, up: { text: "up", tone: "good" }, down: { text: "down", tone: "weak" }, steady: { text: "steady", tone: "" }, quiet: { text: "quiet", tone: "" },
};
export const points = (n: number) => `${Math.round(n * 10) / 10} ${Math.round(n * 10) / 10 === 1 ? "point" : "points"}`;

// ── pure rules the screen draws by (each pinned by a test) ──
/** A heatmap week (its Monday, YYYY-MM-DD) is inside a range when any of its 7 days is: monday <= range.to and monday + 6 >= range.from. */
export function weekInRange(mondayIso: string, r: Range | null): boolean {
  if (!r) return true;
  const d = isoToDay(mondayIso);
  return d === null || (d <= r.to && d + 6 >= r.from);
}
/** A cell's share of the busiest cell, 10..90 (a cell with points is never blank, the busiest is the darkest); null = draw no shade. */
export function shadePct(v: number | null, max: number): number | null {
  if (v === null || v <= 0 || max <= 0) return null;
  return Math.round(10 + (Math.min(v, max) / max) * 80);
}

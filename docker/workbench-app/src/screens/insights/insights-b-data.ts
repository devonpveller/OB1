// Library > Insights, part B: the data side of "Drifting away", "Next to your interests", "What shifted", "Your inlets vs your interests" and
// "Edges warming up" (rwr-ins-ui-b). Reads the caller's own answers of rwr-ins-api-a (drifting) and rwr-ins-api-b (adjacent, warming, shifted,
// inlets) through the app's one door. Nothing here is kept in the browser. A link built here carries only an opaque reference (a topic, an id),
// never a title or any text of a document, idea or source.
import { api } from "../../lib/api";
import { dayToIso, type Range } from "../../lib/timeline";
import { readSettings } from "../../lib/settings-read";
import { pageSubject } from "../../lib/page-subject";
import { itemUrl } from "../library/library-data";
import { DOC_PREFIX } from "../documents/docs-data";
import { startResearchHref } from "../research-start/start-data";
import { saveItem } from "../saved/saved-data";
import { stateEpoch } from "../../lib/state";

const P = "/workbench/contract/attention/insights";
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
const numOrNull = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const str = (x: unknown) => (typeof x === "string" ? x : "");
const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
const bad = (what: string) => new Error("unexpected answer: " + what);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const q = (r: Range | null) => (r ? `from=${dayToIso(r.from)}&to=${dayToIso(r.to)}&` : "");

// ── the Settings > Library switch: "Show suggestions". The key is not in the registry yet (rwr-settings-fid / rwr-worth-a-look own it): a server
// without it shows suggestions (the default); a row whose value is false hides them. Read only here; the Settings screen writes it. ──
export const SUGGESTIONS_KEY = "library.show_suggestions";
export async function readSuggestionsOn(): Promise<boolean> {
  const data = await readSettings(pageSubject());
  const row = arr(data?.settings).find((s) => s && s.key === SUGGESTIONS_KEY);
  return !(row && (row.value === false || row.value === "false"));
}

// ── drifting away (rwr-ins-api-a) ──
export type NewSinceView = { available: boolean; reason: string | null; newSources: number | null; newClaims: number | null; contested: number | null; merged: number | null; updated: number | null };
export type Drift = {
  topic: string; kind: string; points: number; priorPoints: number; direction: string;
  last: { action: string; at: string; daysAgo: number } | null; place: { kind: string; id: string } | null; since: NewSinceView;
};
export async function readDrifting(r: Range | null): Promise<Drift[]> {
  const { data } = await api<any>("GET", `${P}/drifting?${q(r)}limit=5`);
  if (!data || typeof data !== "object" || !Array.isArray(data.drifting)) throw bad("no drifting list");
  return arr(data.drifting).map((d): Drift => ({
    topic: str(d?.topic), kind: str(d?.kind), points: num(d?.points), priorPoints: num(d?.prior_points), direction: str(d?.trend?.direction),
    last: d?.last && typeof d.last === "object" ? { action: str(d.last.action), at: str(d.last.at), daysAgo: num(d.last.days_ago) } : null,
    place: d?.place && typeof d.place.kind === "string" && typeof d.place.id === "string" ? { kind: d.place.kind, id: d.place.id } : null,
    since: {
      available: d?.new_since?.available === true, reason: typeof d?.new_since?.reason === "string" ? d.new_since.reason : null,
      newSources: numOrNull(d?.new_since?.new_sources), newClaims: numOrNull(d?.new_since?.new_claims), contested: numOrNull(d?.new_since?.contested_claims),
      merged: numOrNull(d?.new_since?.merged_claims), updated: numOrNull(d?.new_since?.updated_sources),
    },
  })).filter((d) => d.topic);
}

// ── next to your interests (rwr-ins-api-b) ──
export type NextTo = { topic: string; sourceId: string; interests: string[]; shared: number };
export async function readAdjacent(): Promise<{ considered: number; suggestions: NextTo[] }> {
  const { data } = await api<any>("GET", `${P}/adjacent?limit=5`);
  if (!data || typeof data !== "object" || !Array.isArray(data.suggestions)) throw bad("no suggestions");
  return {
    considered: num(data.considered),
    suggestions: arr(data.suggestions).map((s): NextTo => ({ topic: str(s?.topic), sourceId: str(s?.place?.id), interests: arr(s?.interests).map(str).filter(Boolean), shared: num(s?.shared_claims) })).filter((s) => s.topic && UUID.test(s.sourceId)),
  };
}

// ── edges warming up ──
export type Side = { topic: string; kind: string; rank: number };
export type Pair = { a: Side; b: Side; newSources: number; priorSources: number; opened: number; saved: number; sourceIds: string[] };
export async function readWarming(): Promise<{ days: number; pairs: Pair[] }> {
  const { data } = await api<any>("GET", `${P}/warming?days=7&limit=3`);
  if (!data || typeof data !== "object" || !Array.isArray(data.pairs)) throw bad("no pairs");
  const side = (s: any): Side => ({ topic: str(s?.topic), kind: str(s?.kind), rank: num(s?.rank) });
  return {
    days: num(data.days) || 7,
    pairs: arr(data.pairs).map((p): Pair => ({ a: side(p?.a), b: side(p?.b), newSources: num(p?.new_sources), priorSources: num(p?.prior_sources), opened: num(p?.opened_by_you), saved: num(p?.saved_by_you), sourceIds: arr(p?.source_ids).map(str).filter((i) => UUID.test(i)) }))
      .filter((p) => p.a.topic && p.b.topic),
  };
}
export const pairKey = (p: Pair) => `${p.a.topic}|${p.b.topic}`;

// ── what shifted ──
export type Shifted = { topic: string; kind: string; overturned: number; updated: number; removed: number; flagged: number; belowBar: number; total: number };
export async function readShifted(): Promise<{ days: number; total: number; topics: Shifted[] }> {
  const { data } = await api<any>("GET", `${P}/shifted?days=30&limit=5`);
  if (!data || typeof data !== "object" || !Array.isArray(data.topics)) throw bad("no shifted list");
  return {
    days: num(data.days) || 30, total: num(data.total),
    topics: arr(data.topics).map((t): Shifted => ({ topic: str(t?.topic), kind: str(t?.kind), overturned: num(t?.overturned_claims), updated: num(t?.updated_sources), removed: num(t?.removed_sources), flagged: num(t?.flagged_by_you), belowBar: num(t?.below_the_bar), total: num(t?.total) })).filter((t) => t.topic),
  };
}

// ── inlets vs interests ──
export type InletRead = { kind: string; items: number | null; opened: number | null; rarely: boolean };
export type FeedRead = { topic: string; kind: string; rank: number; fedBy: string[] | null };
export async function readInlets(): Promise<{ weeks: number; inlets: InletRead[]; interests: FeedRead[]; without: number }> {
  const { data } = await api<any>("GET", `${P}/inlets?weeks=8`);
  if (!data || typeof data !== "object" || !Array.isArray(data.inlets) || !Array.isArray(data.interests)) throw bad("no inlets");
  return {
    weeks: num(data.weeks) || 8, without: num(data.without_inlet),
    inlets: arr(data.inlets).map((i): InletRead => ({ kind: str(i?.kind), items: numOrNull(i?.items), opened: numOrNull(i?.opened), rarely: i?.rarely_opened === true })).filter((i) => i.kind),
    interests: arr(data.interests).map((i): FeedRead => ({ topic: str(i?.topic), kind: str(i?.kind), rank: num(i?.rank), fedBy: Array.isArray(i?.fed_by) ? i.fed_by.map(str) : null })).filter((i) => i.topic),
  };
}

// ── where the buttons go (each carries a reference, never text) ──
function split(topic: string): [string, string] { const i = topic.indexOf(":"); return i < 0 ? ["", topic] : [topic.slice(0, i), topic.slice(i + 1)]; }
/** "Resume where I left off": the last document, idea, run or source it names, as the server resolved it (a place the caller may open). */
export function resumeHref(place: { kind: string; id: string } | null): string | null {
  if (!place || !place.id) return null;
  if (place.kind === "doc") return DOC_PREFIX + encodeURIComponent(place.id);
  if (place.kind === "idea") return "/ideas?idea=" + encodeURIComponent(place.id);
  if (place.kind === "run") return "/research?run=" + encodeURIComponent(place.id);
  if (place.kind === "source") return itemUrl("source", place.id);
  return null;
}
/** "See what's new" / "Explore in Discover": the topic in Discover (the topic reference only). */
export const discoverHref = (topic: string) => "/library?topic=" + encodeURIComponent(topic);
/** "Research what changed" / "Research it": the Start research dialog, with the document or source the topic is when it is one. */
export function researchHref(topic: string): string {
  const [kind, id] = split(topic);
  if (kind === "doc") return startResearchHref(id);
  if (kind === "source" && UUID.test(id)) return "/research/start?source=" + encodeURIComponent(id.toLowerCase());
  return "/research/start";
}
/** "Make a radio": Podcasts, Studio, a new radio on the interest. Only the topic reference is in the link. */
export const radioHref = (topic: string) => "/podcasts?studio=radio&topic=" + encodeURIComponent(topic);

// ── the actions of "Edges warming up" ──
// Every write checks that the SAME person is still on the page before it is sent, by two independent tests: the shell's epoch (bumped when another
// person arrives) AND the server's own answer to "who is signed in now" (isSamePerson), so the guard does not lean on another layer having reset
// anything first. A chain of requests started by one person stops at the first change; nothing more is written under the next. Unknown = no.
export type Who = { epoch: number; subject: string };
export const whoNow = (subject: string): Who => ({ epoch: stateEpoch(), subject });
export class PersonChanged extends Error { constructor() { super("another person is on the page"); } }
/** The check could not be made (whoami failed): NOT a person change. The action stops, says so (R4), and can be retried. */
export class CheckFailed extends Error { constructor(public cause?: unknown) { super("could not confirm who is signed in"); } }
export type Check = "same" | "other" | "unknown";
/** "same" = the epoch is unchanged and the server says this person is signed in; "other" = a real change (silent: that tree is gone); "unknown" = whoami could not be read. */
export async function checkPerson(w: Who): Promise<Check> {
  if (stateEpoch() !== w.epoch) return "other";
  let sub: unknown;
  try { sub = (await api<any>("GET", "/workbench/workspace/whoami")).data?.subject_sub; } catch { return stateEpoch() !== w.epoch ? "other" : "unknown"; }
  if (stateEpoch() !== w.epoch) return "other";
  if (typeof sub !== "string") return "unknown";
  return sub === w.subject ? "same" : "other";
}
const same = async (w: Who) => {
  let cause: unknown;
  const c = await checkPerson(w).catch((e) => { cause = e; return "unknown" as Check; });
  if (c === "other") throw new PersonChanged();
  if (c === "unknown") throw new CheckFailed(cause);
};
/** Start an idea: captured private to the caller (POST /workbench/ideas), from the two names. */
export async function startIdea(a: string, b: string, w: Who): Promise<void> {
  await same(w);
  await api("POST", "/workbench/ideas", { title: `${a} and ${b}`.slice(0, 120), summary: `How do ${a} and ${b} connect? New sources have started to link them.`.slice(0, 2000) });
}
/** Save for reading: each connecting source goes on the reading list, one request at a time; the person is checked before EACH one. Returns how many were saved. */
export async function saveForReading(ids: string[], w: Who): Promise<number> {
  let n = 0;
  for (const id of ids) {
    await same(w);
    const r = await saveItem({ kind: "source", id }, "reading");
    if (r.kind === "saved") n++;
    else if (r.kind !== "gone") throw new Error("not saved");
  }
  return n;
}

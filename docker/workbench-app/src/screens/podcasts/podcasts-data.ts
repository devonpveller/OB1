// What the Podcasts screen reads and writes (rwr-podcasts). Every call goes through lib/api.ts (the one door) for the subject the
// server resolves: this code never names a user, asks for another person's data or keeps anything in the browser (no storage, no
// module-level cache): an episode's title, a request's title and a source's text are private to their owner.
//
// What the server decides, and this screen only shows:
//   GET  /podcasts            the caller's renders and the renders shared with everyone (routes/podcasts.ts, repo/podcasts.ts podcasts())
//   GET  /podcasts/requests   the caller's own render requests (never anyone else's)
//   POST /podcasts/requests   a render request of one of the caller's own things (from) by one of the caller's own teams; the
//                             episode it makes starts private (shared = false); another person's source or team reads as missing (404)
//   POST /podcasts/requests/{id}/retry   failed -> queued, the caller's own request only (one 404 for missing and not-yours)
//   GET  /podcasts/{id}/audio the episode's audio (206 for a byte range); another person's unshared episode is the one 404
// Nothing here calls a model: the screen asks for a render and the existing local pipeline does the rest.
import { api, ApiError, isWorkbenchUrl } from "../../lib/api";
import { readSettings } from "../../lib/settings-read";
import { readIdeas } from "../ideas/ideas-data";
import { readRuns } from "../research/runs-data";
import { readMyDocuments } from "../research-start/start-data";

const enc = encodeURIComponent;
const BASE = "/workbench/contract/podcasts";
export const LIST_LIMIT = 200;
export const TITLE_MAX = 200; // schemas/podcasts.ts RenderRequestBody.title

export type Episode = { id: string; title: string; shared: boolean; mine: boolean; seconds: number | null; format: string; createdAt: string };
export type RequestState = "queued" | "rendering" | "done" | "failed";
// A failed request's class (rwr-pod-failed): team and sections the person can fix, server they cannot; the step it stopped at (1-3) or null.
export type Failure = { cls: "team" | "team_gone" | "sections" | "server"; step: 1 | 2 | 3 | null };
// rwr-pod-progress-api: what a request in progress says about itself (all null for a queued, done or failed one); rwr-pod-listen shows them.
export type Progress = { stage: string | null; step: 1 | 2 | 3 | null; progress: number | null; readyInMin: number | null; kindLine: string | null };
export type RenderRequest = { id: string; teamId: string; title: string; state: RequestState; episodeId: string | null; createdAt: string; updatedAt: string; error: string | null; failure: Failure | null; prog: Progress };
// rwr-pod-pins-api: one of the caller's own pins (GET /podcast-pins), with its episode's title and length read now
export type Pin = { id: string; episodeId: string; episodeTitle: string; episodeSeconds: number | null; position: number; note: string; createdAt: string };
export type Team = { id: string; name: string; who: string };

const STATES: RequestState[] = ["queued", "rendering", "done", "failed"];
const str = (x: unknown) => (typeof x === "string" ? x : "");

// A 200 that is not the route's JSON (a sign-in page, a wrong shape) is a FAILED read, never an empty list.
function listOf(data: unknown, key: string): any[] {
  const v = data && typeof data === "object" ? (data as Record<string, unknown>)[key] : undefined;
  if (!Array.isArray(v)) throw new Error("unexpected answer: no " + key);
  return v;
}

export const mapEpisode = (e: any): Episode => ({
  id: str(e?.id), title: str(e?.title), shared: e?.shared === true, mine: e?.mine === true,
  seconds: typeof e?.seconds === "number" && Number.isFinite(e.seconds) ? e.seconds : null, format: str(e?.audio_format), createdAt: str(e?.created_at),
});
// Only a failed request has a failure. A class the app does not know, or none, is a server failure: never a fix link the server did not promise.
const CLASSES = ["team", "team_gone", "sections", "server"] as const;
export const mapFailure = (state: RequestState, f: any): Failure | null => {
  if (state !== "failed") return null;
  const cls = CLASSES.find((c) => c === f?.class) ?? "server";
  const step = f?.step === 1 || f?.step === 2 || f?.step === 3 ? f.step : null;
  return { cls, step };
};
// The progress words are the server's fixed sentences (logic/pod_progress.ts STAGES / GENERIC_STAGE / kindLine): the step number picks a sentence
// from the table below, so no text the service wrote can reach the page by way of the stage; a stage with no known step reads "Working on it".
// The kind line is kept only in the two shapes the server writes ("New episode", "New episode for '<title>'", "Radio '<name>', this week's
// episode"); anything else is the neutral "New episode". A number outside its range is no number.
export const STAGE_LINES = ["", "Writing the script - step 1 of 3", "Recording voices - step 2 of 3", "Mixing the audio - step 3 of 3"] as const;
export const GENERIC_STAGE = "Working on it";
const KIND_LINE = /^(New episode|New episode for '[^\n]{1,300}'|Radio '[^\n]{1,300}', this week's episode)$/;
export const mapProgress = (state: RequestState, r: any): Progress => {
  const inProgress = state === "queued" || state === "rendering";
  if (!inProgress) return { stage: null, step: null, progress: null, readyInMin: null, kindLine: null };
  const step = r?.stage_step === 1 || r?.stage_step === 2 || r?.stage_step === 3 ? (r.stage_step as 1 | 2 | 3) : null;
  const p = typeof r?.progress === "number" && Number.isFinite(r.progress) && r.progress >= 0 && r.progress <= 1 ? r.progress : null;
  const m = Number.isInteger(r?.ready_in_min) && r.ready_in_min >= 1 ? (r.ready_in_min as number) : null;
  const named = typeof r?.stage === "string" && r.stage.trim() !== "";
  return {
    stage: state === "rendering" && (step !== null || named) ? (step !== null ? STAGE_LINES[step] : GENERIC_STAGE) : null, step: state === "rendering" ? step : null,
    progress: state === "rendering" && step !== null ? p : null, readyInMin: state === "rendering" && step !== null ? m : null,
    kindLine: typeof r?.kind_line === "string" ? (KIND_LINE.test(r.kind_line) ? r.kind_line : "New episode") : null,
  };
};
export const mapRequest = (r: any): RenderRequest => {
  const state: RequestState = STATES.includes(r?.state) ? r.state : "queued";
  return {
    prog: mapProgress(state, r),
    id: str(r?.id), teamId: str(r?.team_id), title: str(r?.title), state, episodeId: typeof r?.episode_id === "string" ? r.episode_id : null, createdAt: str(r?.created_at), updatedAt: str(r?.updated_at),
    error: typeof r?.error === "string" ? r.error : null, failure: mapFailure(state, r?.failure),
  };
};

export async function readEpisodes(): Promise<Episode[]> {
  const { data } = await api("GET", `${BASE}?limit=${LIST_LIMIT}`);
  return listOf(data, "podcasts").map(mapEpisode).filter((e) => e.id);
}
export async function readRequests(): Promise<RenderRequest[]> {
  const { data } = await api("GET", `${BASE}/requests?limit=${LIST_LIMIT}`);
  return listOf(data, "requests").map(mapRequest).filter((r) => r.id);
}
export async function readTeams(): Promise<Team[]> {
  const { data } = await api("GET", "/workbench/contract/teams");
  // who = the speakers' names in speaking order (the team's own presenters), for the About dialog's Presenters cards
  const who = (t: any) => (Array.isArray(t?.presenters) ? [...t.presenters].sort((a: any, b: any) => (a?.position ?? 0) - (b?.position ?? 0)).map((p: any) => str(p?.name)).filter(Boolean).join(", ") : "");
  return listOf(data, "teams").map((t: any) => ({ id: str(t?.id), name: str(t?.name), who: who(t) })).filter((t) => t.id);
}

// ---- the pins (rwr-pod-pins-api): the caller's own, newest first; each carries its episode's title and length, so no second call is needed
export const PINS_LIMIT = 500;
export const mapPin = (p: any): Pin => ({
  id: str(p?.id), episodeId: str(p?.episode_id), episodeTitle: str(p?.episode_title),
  episodeSeconds: typeof p?.episode_seconds === "number" && Number.isFinite(p.episode_seconds) ? p.episode_seconds : null,
  position: typeof p?.position === "number" && Number.isFinite(p.position) && p.position >= 0 ? p.position : 0, note: str(p?.note), createdAt: str(p?.created_at),
});
export async function readPins(): Promise<Pin[]> {
  const { data } = await api("GET", `/workbench/contract/podcast-pins?limit=${PINS_LIMIT}`);
  return listOf(data, "pins").map(mapPin).filter((p) => p.id && p.episodeId);
}
/** how many of the caller's own pins each episode has (the pin icon and count on a row) */
export function pinCounts(pins: Pin[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of pins) m.set(p.episodeId, (m.get(p.episodeId) ?? 0) + 1);
  return m;
}

// ---- the tabs and the one timeline (pure, so they are unit-tested)
// All / Radios / Episodes / In progress / Failed / Pinned. Mine / Shared is a label on each row, not a tab.
export const TAB_KEYS = ["all", "radios", "episodes", "progress", "failed", "pinned"] as const;
export type Tab = (typeof TAB_KEYS)[number];
export const TABS: { key: Tab; label: string }[] = [
  { key: "all", label: "All" }, { key: "radios", label: "Radios" }, { key: "episodes", label: "Episodes" },
  { key: "progress", label: "In progress" }, { key: "failed", label: "Failed" }, { key: "pinned", label: "Pinned" },
];
export const isTab = (x: unknown): x is Tab => TAB_KEYS.some((k) => k === x);
/** the label a row wears: whose it is (the server marks the caller's own) */
export const ownerLabel = (e: Episode): string => (e.mine ? (e.shared ? "Mine, shared" : "Mine") : "Shared");
export const matches = (e: Episode, q: string) => !q.trim() || e.title.toLowerCase().includes(q.trim().toLowerCase());
export const titleMatches = (title: string, q: string) => !q.trim() || title.toLowerCase().includes(q.trim().toLowerCase());

export type Row =
  | { kind: "episode"; at: string; e: Episode }
  | { kind: "making"; at: string; r: RenderRequest }
  | { kind: "failed"; at: string; r: RenderRequest }
  | { kind: "pin"; at: string; p: Pin };
export type Item = Row | { kind: "sep"; label: string; day: string };
const dayOf = (iso: string) => (Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : "");
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Thursday · 13 Nov" (UTC, the same day the list dates a row with); "Earlier" for a row with no date */
export function dayLabel(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "Earlier";
  const d = new Date(t);
  return `${DAYS[d.getUTCDay()]} \u00b7 ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
export type Counts = Record<Tab, number>;
export function tabCounts(episodes: Episode[], requests: RenderRequest[], pins: Pin[]): Counts {
  const making = beingMade(requests).length, bad = failed(requests).length;
  return { all: episodes.length + making + bad, radios: 0, episodes: episodes.length, progress: making, failed: bad, pinned: pins.length };
}
/** One list, newest first, with a date separator before each new day. The title search narrows every row (a pin by its episode's title). */
export function timeline(tab: Tab, episodes: Episode[], requests: RenderRequest[], pins: Pin[], q: string): Item[] {
  const rows: Row[] = [];
  if (tab === "all" || tab === "episodes") for (const e of episodes) if (matches(e, q)) rows.push({ kind: "episode", at: e.createdAt, e });
  if (tab === "all" || tab === "progress") for (const r of beingMade(requests)) if (titleMatches(r.title, q)) rows.push({ kind: "making", at: r.createdAt, r });
  if (tab === "all" || tab === "failed") for (const r of failed(requests)) if (titleMatches(r.title, q)) rows.push({ kind: "failed", at: r.createdAt, r });
  if (tab === "pinned") for (const p of pins) if (titleMatches(p.episodeTitle, q)) rows.push({ kind: "pin", at: p.createdAt, p });
  const ts = (x: string) => { const t = Date.parse(x); return Number.isFinite(t) ? t : -Infinity; };
  rows.sort((a, b) => ts(b.at) - ts(a.at));
  const out: Item[] = [];
  let last: string | null = null;
  for (const r of rows) {
    const day = dayOf(r.at);
    if (last === null || day !== last) { out.push({ kind: "sep", label: dayLabel(r.at), day }); last = day; }
    out.push(r);
  }
  return out;
}

// ---- who is signed in NOW: "same" (go on), "other" (a different person: stop without a word), "unknown" (the check itself failed: write nothing and SAY so).
// isSamePerson answers false for both of the last two, which hid a failed check behind a silent button (R4).
export type Who = "same" | "other" | "unknown";
export const UNCONFIRMED = "We could not confirm who is signed in, so nothing was changed.";
export const TAB_UNCONFIRMED = "We could not confirm who is signed in, so your tab was not kept.";
export async function whoIsSignedIn(subject: string): Promise<Who> {
  try {
    const { data } = await api<any>("GET", "/workbench/workspace/whoami");
    return typeof data?.subject_sub === "string" && data.subject_sub ? (data.subject_sub === subject ? "same" : "other") : "unknown";
  } catch { return "unknown"; }
}

// ---- the chosen tab, kept for the person ON THE SERVER (ui.podcasts_tab, slot 814), nowhere in the browser
export const TAB_KEY = "ui.podcasts_tab";
export async function readTab(): Promise<{ tab: Tab | null; version: number }> {
  const data = (await readSettings()) as { settings?: { key: string; value: unknown; version: number }[] };
  const row = (Array.isArray(data.settings) ? data.settings : []).find((x) => x?.key === TAB_KEY);
  return { tab: isTab(row?.value) ? row!.value as Tab : null, version: typeof row?.version === "number" ? row.version : 0 };
}
/** the new version; a stale one is a 409 (the caller reads again and tries once more) */
export async function writeTab(tab: Tab, version: number): Promise<number> {
  const { data } = await api<{ version?: number }>("PUT", `/workbench/settings/${encodeURIComponent(TAB_KEY)}`, { value: tab, version });
  return typeof data?.version === "number" ? data.version : version + 1;
}
export const beingMade = (rs: RenderRequest[]) => rs.filter((r) => r.state === "queued" || r.state === "rendering");
export const failed = (rs: RenderRequest[]) => rs.filter((r) => r.state === "failed");

export function lengthText(seconds: number | null): string {
  if (seconds === null || seconds < 0) return "";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
export const makeRequested = (search: string) => new URLSearchParams(search).get("make") === "1";
export function when(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "";
}

// ---- playing
// The address of an episode's audio: the id is encoded, and the result must be a same-origin /workbench/* path (the same guard
// every fetch passes). null = no player. An <audio> element asks for it itself, so the browser can seek with byte ranges.
export function audioUrl(id: string): string | null {
  const u = `${BASE}/${enc(id)}/audio`;
  return id && isWorkbenchUrl(u) ? u : null;
}

// ---- retry
export type RetryOutcome = { ok: true } | { ok: false; kind: "gone" | "moved" | "failed"; message: string };
export async function retryRequest(id: string): Promise<RetryOutcome> {
  try {
    await api("POST", `${BASE}/requests/${enc(id)}/retry`);
    return { ok: true };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return { ok: false, kind: "gone", message: "That is not available any more." };
    if (e instanceof ApiError && e.status === 409) return { ok: false, kind: "moved", message: "That one is not failed any more, so there is nothing to try again." };
    return { ok: false, kind: "failed", message: "Could not try again. Try once more in a moment." };
  }
}

// ---- Make an episode
// The kinds the server's registry makes an episode from (logic/episode_inputs.ts KINDS: run, report, document, idea, topic; discussion
// is registered and not usable yet, so it is not offered). A report has no list the app can read (the server gives a report's id
// to no read), so it is offered only when the address names it: /podcasts?from=report:<id>.
export type Kind = "run" | "document" | "idea" | "topic" | "report";
export const KINDS: { key: Kind; label: string; one: string; listed: boolean }[] = [
  { key: "run", label: "A research run", one: "run", listed: true },
  { key: "document", label: "A document", one: "document", listed: true },
  { key: "idea", label: "An idea", one: "idea", listed: true },
  { key: "topic", label: "A topic", one: "topic", listed: true },
  { key: "report", label: "A report", one: "report", listed: false },
];
export type Source = { id: string; label: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// ?from=<kind>:<id> opens the dialog on one of the caller's own things. Only a run, an idea or a report (ids that are UUIDs) can be named;
// anything else (a path, a title, a topic) is "nothing named": the address never carries a name.
export function fromSearch(search: string): { kind: Kind; id: string } | null {
  const v = new URLSearchParams(search).get("from");
  const m = v === null ? null : /^(run|idea|report):(.+)$/.exec(v);
  return m && UUID.test(m[2]) ? { kind: m[1] as Kind, id: m[2] } : null;
}
// ?about=<kind>:<id> opens the shared About dialog ("Discuss it as a podcast", components/about) on one of the caller's own things. Only an idea, a run or a
// report (ids that are UUIDs): the address never carries a name, a path or a passage.
export function aboutSearch(search: string): { kind: "idea" | "run" | "report"; id: string } | null {
  const v = new URLSearchParams(search).get("about");
  const m = v === null ? null : /^(run|idea|report):(.+)$/.exec(v);
  return m && UUID.test(m[2]) ? { kind: m[1] as "idea" | "run" | "report", id: m[2] } : null;
}
export const aboutHref = (kind: "run" | "idea" | "report", id: string) => `/podcasts?about=${kind}:${enc(id)}`;
export const makeHref = (kind: "run" | "idea" | "report", id: string) => `/podcasts?from=${kind}:${enc(id)}`;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const cut = (s: string, n = 120) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// The caller's own things of a kind, from the reads each screen already makes (every one is scoped to the caller by the server).
export async function readSources(kind: Exclude<Kind, "topic" | "report">): Promise<Source[]> {
  if (kind === "run") {
    const { runs } = await readRuns();
    return runs.filter((r) => r.group === "done" && !r.archived).map((r) => ({ id: r.id, label: cut(oneLine(r.question)) || "A research run" }));
  }
  if (kind === "idea") {
    const rows = await readIdeas();
    return rows.filter((i) => i.status !== "archived").map((i) => ({ id: i.id, label: cut(oneLine(i.title || i.summary)) || "An idea" }));
  }
  const docs = await readMyDocuments(); // a document is named to the server by its path
  return docs.map((d) => ({ id: d.path, label: cut(oneLine(d.title)) || d.path }));
}

export type MakeBody = { team_id: string; title: string; from: { kind: Kind; id: string } };
export const makeBody = (teamId: string, title: string, kind: Kind, id: string): MakeBody => ({ team_id: teamId, title: title.trim().slice(0, TITLE_MAX), from: { kind, id } });

export type MakeOutcome = { ok: true } | { ok: false; kind: "gone" | "unavailable" | "bad" | "failed"; message: string };
export async function makeEpisode(body: MakeBody): Promise<MakeOutcome> {
  try {
    const { status, data } = await api("POST", `${BASE}/requests`, body);
    if (status === 202 && typeof (data as any)?.id === "string") return { ok: true };
    return { ok: false, kind: "failed", message: "The server did not say it had the request. Try again." };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 404) return { ok: false, kind: "gone", message: "That is not available any more. Choose again." };
      if (e.status === 409) return { ok: false, kind: "unavailable", message: "An episode from that kind of thing is not available yet." };
      if (e.status === 400) return { ok: false, kind: "bad", message: "Check the title and the team, then try again." };
    }
    return { ok: false, kind: "failed", message: "Could not ask for the episode. Try again." };
  }
}

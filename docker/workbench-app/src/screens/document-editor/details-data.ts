// What the Details tab reads (rwr-doc-details-export, sections by rwr-doc-details-fid). Every number on the tab comes from a read that
// already exists, so the tab and the tool it links to cannot disagree. Nothing is kept in the browser, nothing here names a user, and a
// number that could not be read is not shown (never a zero in its place). The text counts (words, headings, folder) are worked out here.
const FENCE = /^\s*(```|~~~)/;
// the document's own words: the front matter, the citation markers and the code are not counted, and a link keeps its text
export function bodyText(md: string): string {
  let t = md.replace(/\r\n?/g, "\n");
  if (/^---\n/.test(t)) { const end = t.indexOf("\n---", 4); if (end >= 0) t = t.slice(t.indexOf("\n", end + 1) + 1); }
  const out: string[] = [];
  let fenced = false;
  for (const line of t.split("\n")) {
    if (FENCE.test(line)) { fenced = !fenced; continue; }
    if (!fenced) out.push(line);
  }
  return out.join("\n")
    .replace(/\{\{ref:[0-9a-fA-F-]{36}\}\}|\{\{\/ref\}\}|\[@ref:[0-9a-fA-F-]{36}\]/g, " ")
    .replace(/\[\[(?:[^\]|\n]*\|)?([^\]\n]*)\]\]/g, "$1")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1");
}
export function wordCount(md: string): number {
  return (bodyText(md).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
}
// the headings (a section is a heading), outside code
export function sectionCount(md: string): number {
  return bodyText(md).split("\n").filter((l) => /^#{1,6}\s+\S/.test(l)).length;
}
// "documents/k-a/Hardware/cpu.md" -> "Hardware"; a document at the top of the person's folder -> "" (no folder)
export function folderOf(path: string): string {
  const parts = path.replace(/^documents\//, "").split("/");
  const rest = parts.slice(1, -1).filter((s) => !/^\.(trash|archive)$/.test(s));
  return rest.join(" / ");
}


// ── rwr-doc-details-fid: the sections of the canvas's Details tool (project/Document.dc.html, tool 'det') ──────────────────────────
// Every line below comes from a read that already exists; the tab reads each one on its own (a read that fails or never answers leaves
// the others alone), and gives up on one that has not answered by DEADLINE_MS (the request is aborted: it must not hold one of the
// browser's few connections to this server, which saving also needs). What has NO read is left out, never guessed:
//   - a research run's step ("step 3/5"): the runs list carries no step (RunRow), so the line says how many branches it has;
//   - podcasts "for this document": the podcast routes return no document (operator amend 2026-12-22: no podcast line at all);
//   - "3 claims backed, 2 weak": no claim-strength read is made for a document.
// THE RUNS OF A DOCUMENT are found by two reads, combined by run id (a run is never counted twice):
//   GET contract/research/runs?view=all&limit=1000   the person's runs. `document` is set ONLY for a run the Start dialog made (a "user-start"
//                                                    hand-back, research_runs.ts OWN_RUNS_SQL / run_handbacks_of); a run made by "Research this" or
//                                                    "Research these" (documents/refinery.ts queueResearch) has document null, and a run keeps the
//                                                    path the document had when it started (a move rewrites neither).
//   GET contract/documents/coverage?path=            `sessions`: the person's jobs whose inlet_ref is this document (at its current path) or whose
//                                                    refinery is this document's, newest 50, no question text (repo/trust.ts documentCoverage). A
//                                                    session found there takes its question and counts from the runs list.
// What neither read can find (a run started before the document was moved; a run beyond the 1000 newest runs or the 50 newest sessions; a
// session that is a branch, not a root run) is never turned into "there is none": see RunsFacts.
//   GET documents/state?path=                        { refinery: { id } | null } the idea this document came from
//   GET contract/ideas/<id>                          the idea's title
//   GET documents/snapshots?path=                    { total }
//   GET documents/references?path=                   ONE ROW PER REFERENCE RECORD (routes/documents.ts); the sources are the distinct source ids
//   GET contract/documents/coverage?path=            the topics (hubs), then contract/neighbours for the nearby ones (topics-data.ts)
import { api, ApiError } from "../../lib/api";
import { readIdea, NotAvailable } from "../ideas/ideas-data";
import { readRuns, type RunRow } from "../research/runs-data";
import { isBareId, readHubs, readNearby } from "./topics-data";

export const RUNS_SHOWN = 3;      // running or waiting runs listed in Status: active; the rest are one "N more" line that opens Research
export const TOPICS_SHOWN = 6;    // topics named in the Topics section; the rest are one "N more" line that opens the Topics tool
export const NEARBY_SHOWN = 3;    // nearby topics named
export const DEADLINE_MS = 12_000; // a read that has not answered by then is shown as "no answer" and its request is aborted
export const RUN_POLL_MS = 20_000; // the Coverage tab's own pace (coverage-data.ts POLL_MS): runs are read again this often while the tool is open and the page visible
export const QUESTION_MAX = 120;
export const RUNS_LIST_LIMIT = 1000;  // the runs list's own cut (readRuns asks for 1000)
export const SESSIONS_WAIT_MS = 4_000; // the sessions read is the SECOND source of the runs: the runs list is not held back by it for longer than this
export const SESSIONS_LIMIT = 50;     // the coverage read's own cut (repo/trust.ts documentCoverage LIMIT 50)

const enc = encodeURIComponent;
const bad = (what: string) => new Error("unexpected answer: " + what);
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export type RunsFacts = {
  rows: RunRow[];                 // this document's runs found, newest first (archived ones left out)
  unmatchedOut: number;           // sessions of this document that are running or waiting and are not in the runs list (a branch, or past its cut)
  runsCut: boolean;               // the runs list was cut at RUNS_LIST_LIMIT: runs may exist that it does not hold
  sessionsCut: boolean;           // the sessions read was cut at SESSIONS_LIMIT
  sessionsKnown: boolean;         // the sessions read answered (false: only the runs list was looked at)
};
export const isOut = (r: RunRow) => r.group === "running" || r.group === "queued";
const SESSION_OUT = /^(running|queued)$/;

/** the sessions of a document (coverage read): validated rows, a wrong shape is a failed read */
export async function readDocSessions(path: string, signal?: AbortSignal): Promise<{ id: string; status: string }[]> {
  const { data } = await api<any>("GET", `/workbench/contract/documents/coverage?path=${enc(path)}`, undefined, sig(signal));
  if (!data || typeof data !== "object" || !Array.isArray(data.sessions)) throw bad("no sessions");
  return data.sessions.map((s: any) => {
    if (!s || typeof s !== "object" || typeof s.id !== "string" || typeof s.status !== "string") throw bad("session");
    return { id: s.id.toLowerCase(), status: s.status };
  });
}

/** this document's research runs: the runs list (`document` = its path) joined with the document's coverage sessions by run id */
export async function readDocRuns(path: string, signal?: AbortSignal): Promise<RunsFacts> {
  // the sessions read has its own, shorter limit (and follows the caller's abort): a coverage read that hangs must not hold back the runs list
  const sc = new AbortController();
  const stop = () => sc.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const wait = setTimeout(stop, SESSIONS_WAIT_MS);
  let list, sess;
  try { [list, sess] = await Promise.allSettled([readRuns(signal), readDocSessions(path, sc.signal)]); }
  finally { clearTimeout(wait); signal?.removeEventListener("abort", stop); }
  if (list.status === "rejected") throw list.reason; // without the runs list there is nothing to name a run by
  const sessions = sess.status === "fulfilled" ? sess.value : [];
  const byId = new Map(list.value.runs.map((r) => [r.id.toLowerCase(), r]));
  const mine = new Map<string, RunRow>();
  for (const r of list.value.runs) if (!r.archived && r.document === path) mine.set(r.id.toLowerCase(), r);
  let unmatchedOut = 0;
  for (const s of sessions) {
    const r = byId.get(s.id);
    if (r) { if (!r.archived) mine.set(s.id, r); }
    else if (SESSION_OUT.test(s.status)) unmatchedOut++;
  }
  return {
    rows: [...mine.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
    unmatchedOut, runsCut: list.value.runs.length >= RUNS_LIST_LIMIT, sessionsCut: sessions.length >= SESSIONS_LIMIT, sessionsKnown: sess.status === "fulfilled",
  };
}

export type DocIdea = { id: string; title: string } | null;
/** the idea this document came from: null = none (the document's own state says no refinery); a title the idea no longer shows reads "" */
export async function readDocIdea(path: string, signal?: AbortSignal): Promise<DocIdea> {
  const { data } = await api<any>("GET", `/workbench/documents/state?path=${enc(path)}`, undefined, sig(signal));
  if (!data || typeof data !== "object" || !("refinery" in data)) throw bad("no state");
  const id = data.refinery && typeof data.refinery.id === "string" ? data.refinery.id : "";
  if (!id) return null;
  try {
    return { id, title: (await readIdea(id, signal)).title };
  } catch (e) {
    if (e instanceof NotAvailable) return { id, title: "" };
    throw e;
  }
}

export async function readSnapshotTotal(path: string, signal?: AbortSignal): Promise<number> {
  const { data } = await api<any>("GET", `/workbench/documents/snapshots?path=${enc(path)}`, undefined, sig(signal));
  if (!data || !Number.isInteger(data.total) || data.total < 0) throw bad("no snapshots");
  return data.total;
}

export type Holders = { cited: number; sources: number; attached: number };
/** the document's reference records: `references` holds ONE ROW PER REFERENCE RECORD, so two references to one source are two rows; the
 *  sources are the distinct source ids. A row that is not an object with a string origin and source id is a failed read. */
export async function readDocHolders(path: string, signal?: AbortSignal): Promise<Holders> {
  const { data } = await api<any>("GET", `/workbench/documents/references?path=${enc(path)}`, undefined, sig(signal));
  if (!data || typeof data !== "object" || !Array.isArray(data.references)) throw bad("no references");
  const ids = new Set<string>();
  const attachedIds = new Set<string>();
  let cited = 0;
  for (const r of data.references) {
    if (!r || typeof r !== "object" || typeof r.origin !== "string" || typeof r.source_id !== "string") throw bad("reference");
    ids.add(r.source_id);
    if (r.origin === "added") attachedIds.add(r.source_id); else cited++;
  }
  return { cited, sources: ids.size, attached: attachedIds.size };
}

export type TopicFacts = { named: string[]; hidden: number; total: number; nearby: string[]; nearbyUnread: boolean };
/** the topics this document touches through its sources (named ones first), and the nearby topics those sources connect to */
export async function readTopicFacts(path: string, signal?: AbortSignal): Promise<TopicFacts> {
  const { hubs } = await readHubs(path, signal);
  const named = [...new Set(hubs.filter((h) => !isBareId(h.title)).map((h) => h.title))];
  let nearby: string[] = [];
  let nearbyUnread = false;
  if (hubs.length) {
    try {
      const r = await readNearby(hubs, signal);
      nearby = [...new Set(r.nearby.map((n) => n.title))];
      nearbyUnread = r.unread > 0;
    } catch { nearbyUnread = true; }
  }
  return { named, hidden: hubs.length - named.length, total: hubs.length, nearby, nearbyUnread };
}

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export type Why = { status: number; at: string } | null;
/** the status a failed read carries: the server's, 200 for an answer the page could not use, 0 for no connection, -1 for no answer in time */
export const statusOf = (e: unknown): number => (e instanceof ApiError ? e.status : e instanceof Error && /^unexpected answer/.test(e.message) ? 200 : 0);
export type FailClass = "auth" | "denied" | "gone" | "unreadable" | "noanswer" | "dropped" | "server";
export function classOf(status: number): FailClass {
  if (status === 401) return "auth";
  if (status === 403) return "denied";
  if (status === 404) return "gone";
  if (status === 200) return "unreadable";
  if (status === -1) return "noanswer";
  if (status === 0) return "dropped";
  return "server";
}
const hms = (d = new Date()) => d.toTimeString().slice(0, 8);
/** the one line "Show details" may hold (a shape the card's allow-list keeps): a clock time and a fixed phrase, no server text */
export function detailLine(status: number, at: Date = new Date()): string {
  if (status === -1) return `${hms(at)}  no answer after ${Math.round(DEADLINE_MS / 1000)} s`;
  if (status >= 400 && status <= 599) return `${hms(at)}  the server answered with status ${status}`;
  return `${hms(at)}  the connection dropped`;
}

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
// the others alone). What has NO read is left out, never guessed:
//   - a research run's step ("step 3/5"): the runs list carries no step (RunRow), so the line says "running" and how many branches it has;
//   - podcasts "for this document": the podcast routes list a person's episodes and render requests with no document on them (the request
//     keeps `input.source` server-side, repo/podcasts.ts, but GET /podcasts/requests does not return it), so the tab asks nothing and shows
//     no podcast line at all (operator amend 2026-12-22) until a read can tell which podcasts belong to a document;
//   - "3 claims backed, 2 weak": no claim-strength read is made for a document.
//   GET contract/research/runs?view=all&limit=1000  runs (RunRow.document = the document's path; archived ones are left out here)
//   GET documents/state?path=                        { refinery: { id } | null } the idea this document came from
//   GET contract/ideas/<id>                          the idea's title
//   GET documents/snapshots?path=                    { total }
//   GET contract/documents/coverage?path=            the topics (hubs), then contract/neighbours for the nearby ones (topics-data.ts)
import { api, ApiError } from "../../lib/api";
import { readIdea, NotAvailable } from "../ideas/ideas-data";
import { readRuns, type RunRow } from "../research/runs-data";
import { isBareId, readHubs, readNearby } from "./topics-data";

export const RUNS_SHOWN = 3;      // running or waiting runs listed in Status: active; the rest are one "N more" line that opens Research
export const TOPICS_SHOWN = 6;    // topics named in the Topics section; the rest are one "N more" line that opens the Topics tool
export const NEARBY_SHOWN = 3;    // nearby topics named
export const DEADLINE_MS = 12_000; // a read that has not answered by then is shown as "no answer" (a late answer is still taken)
export const RUN_POLL_MS = 20_000; // the Coverage tab's own pace (coverage-data.ts POLL_MS): runs are read again this often while one is out
export const QUESTION_MAX = 120;

const enc = encodeURIComponent;

/** this document's research runs, newest first; archived runs are not part of what is going on */
export async function readDocRuns(path: string): Promise<RunRow[]> {
  const { runs } = await readRuns();
  return runs.filter((r) => !r.archived && r.document === path).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}
export const isOut = (r: RunRow) => r.group === "running" || r.group === "queued";

export type DocIdea = { id: string; title: string } | null;
/** the idea this document came from: null = none (the document's own state says no refinery); a title the idea no longer shows reads "" */
export async function readDocIdea(path: string): Promise<DocIdea> {
  const { data } = await api<any>("GET", `/workbench/documents/state?path=${enc(path)}`);
  if (!data || typeof data !== "object" || !("refinery" in data)) throw new Error("unexpected answer: no state");
  const id = data.refinery && typeof data.refinery.id === "string" ? data.refinery.id : "";
  if (!id) return null;
  try {
    return { id, title: (await readIdea(id)).title };
  } catch (e) {
    if (e instanceof NotAvailable) return { id, title: "" };
    throw e;
  }
}

export async function readSnapshotTotal(path: string): Promise<number> {
  const { data } = await api<any>("GET", `/workbench/documents/snapshots?path=${enc(path)}`);
  if (!data || !Number.isInteger(data.total) || data.total < 0) throw new Error("unexpected answer: no snapshots");
  return data.total;
}

export type TopicFacts = { named: string[]; hidden: number; total: number; nearby: string[]; nearbyUnread: boolean };
/** the topics this document touches through its sources (named ones first), and the nearby topics those sources connect to */
export async function readTopicFacts(path: string): Promise<TopicFacts> {
  const { hubs } = await readHubs(path);
  const named = [...new Set(hubs.filter((h) => !isBareId(h.title)).map((h) => h.title))];
  let nearby: string[] = [];
  let nearbyUnread = false;
  if (hubs.length) {
    try {
      const r = await readNearby(hubs);
      nearby = [...new Set(r.nearby.map((n) => n.title))];
      nearbyUnread = r.unread > 0;
    } catch { nearbyUnread = true; }
  }
  return { named, hidden: hubs.length - named.length, total: hubs.length, nearby, nearbyUnread };
}

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export type Why = { status: number; at: string } | null;
/** the status a failed read carries: the server's, 200 for an answer the page could not use, 0 for no connection or no answer */
export const statusOf = (e: unknown): number => (e instanceof ApiError ? e.status : e instanceof Error && /^unexpected answer/.test(e.message) ? 200 : 0);
export type FailClass = "auth" | "gone" | "unreadable" | "noanswer" | "dropped" | "server";
export function classOf(status: number): FailClass {
  if (status === 401) return "auth";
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

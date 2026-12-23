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


// ── rwr-doc-details-fid: the reads of the canvas's Details tool (project/Document.dc.html, tool 'det') ────────────────────────────────
// Every line comes from a read that already exists. What has NO read is left out, never guessed: a research run's step ("step 3/5"), podcasts
// (the podcast routes return no document: no podcast line at all, operator amend 2026-12-22), claim strength.
//   GET contract/research/runs?view=all&limit=1000   the person's runs (`document` is set only for a run the Start dialog made: research_runs.ts)
//   GET contract/documents/coverage?path=            the topics (hubs) AND the document's sessions (roots started from it or its idea, newest 50):
//                                                    ONE read feeds both Topics and the runs (details-runs.ts says how the runs are told)
//   GET contract/neighbours?id=&depth=1              the pages next to each topic (their own read: they only feed "and nearby")
//   GET documents/references?path=                   ONE ROW PER REFERENCE RECORD (routes/documents.ts); the sources are the distinct source ids
//   GET documents/versions, documents/snapshots      the History tool's own reads
//   GET documents/state?path=, contract/ideas/<id>   the idea this document came from, and its title
// EVERY read goes through the reader (details-reader.ts): one read of a kind at a time, at most 3 out in all, so the browser's few connections to
// this server (six on HTTP/1.1) are never all taken by the panel and a save never waits behind it. A read that has not ANSWERED by DEADLINE_MS after
// it was sent is aborted.
import { api, ApiError } from "../../lib/api";
import { readIdea, NotAvailable } from "../ideas/ideas-data";
import { readRuns, type RunRow } from "../research/runs-data";
import { hubsOf, isBareId, HUBS_NEARBY, NEARBY_PER_TOPIC, type Hub } from "./topics-data";
import { readVersions, type VersionPage } from "./history-data";
import type { Session } from "./details-runs";

export const RUNS_SHOWN = 3;      // running or waiting runs listed in Status: active; the rest are one "N more" line that opens Research
export const TOPICS_SHOWN = 6;    // topics named in the Topics section; the rest are one "N more" line that opens the Topics tool
export const NEARBY_SHOWN = 3;    // nearby topics named
export const DEADLINE_MS = 12_000; // a read that has not answered by then is shown as "no answer" and its request is aborted
export const NEAR_EACH_MS = 1_500; // one neighbours request that has not answered by then is given up (the others go on)
export const RUN_POLL_MS = 20_000; // the Coverage tab's own pace (coverage-data.ts POLL_MS): read again this often while the tool is open and the page visible
export const QUESTION_MAX = 120;

const enc = encodeURIComponent;
const bad = (what: string) => new Error("unexpected answer: " + what);
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const aborted = () => new DOMException("aborted", "AbortError");

/** the person's runs (the runs list's own cut is part of the answer: details-runs.ts says what a cut means) */
export const readRunsList = (signal?: AbortSignal): Promise<RunRow[]> => readRuns(signal).then((r) => r.runs);

export type Coverage = { hubs: Hub[]; sessions: Session[]; unreadable: number };
/** the document's coverage: its topics and its sessions (roots only). A session row is read on its own: one that cannot be read is left out and
 *  counted in `unreadable`, so it never costs the topics. */
export async function readCoverage(path: string, signal?: AbortSignal): Promise<Coverage> {
  const { data } = await api<any>("GET", `/workbench/contract/documents/coverage?path=${enc(path)}`, undefined, sig(signal));
  if (!data || typeof data !== "object" || !Array.isArray(data.sessions)) throw bad("no sessions");
  const sessions: Session[] = [];
  let unreadable = 0;
  for (const s of data.sessions) {
    if (s && typeof s === "object" && typeof s.id === "string" && typeof s.status === "string") sessions.push({ id: s.id.toLowerCase(), status: s.status });
    else unreadable++;
  }
  return { hubs: hubsOf(data).hubs, sessions, unreadable };
}

/** what identifies a set of topics: the topics, and what each was reached through (a source swapped, a page or a claim linked changes it; the count may not) */
export const hubsKey = (hubs: Hub[]): string => hubs.map((h) => `${h.slug}|${h.seeds.join(",")}|${h.links.map((l) => l.kind + ":" + l.id).join(",")}`).join("§");

export type Nearby = { titles: string[]; unread: boolean };
/** the pages next to the topics, one request at a time, each with its own short limit (from the moment it is sent): one that never answers costs only itself */
export async function readNearbyTitles(hubs: Hub[], signal?: AbortSignal): Promise<Nearby> {
  const touched = new Set(hubs.flatMap((h) => [h.slug, ...h.seeds]));
  const seen = new Set<string>();
  const titles: string[] = [];
  let unread = false;
  for (const h of hubs.slice(0, HUBS_NEARBY)) {
    if (signal?.aborted) throw aborted();
    const one = new AbortController();
    const stop = () => one.abort();
    signal?.addEventListener("abort", stop, { once: true });
    const t = setTimeout(stop, NEAR_EACH_MS);
    let nodes: any[] | null = null;
    try {
      const { data } = await api<any>("GET", `/workbench/contract/neighbours?id=${enc(h.slug)}&depth=1&limit=40`, undefined, { signal: one.signal });
      nodes = Array.isArray(data?.nodes) ? data.nodes : null;
    } catch { nodes = null; } finally { clearTimeout(t); signal?.removeEventListener("abort", stop); }
    if (signal?.aborted) throw aborted();
    if (!nodes) { unread = true; continue; }
    let n = 0;
    for (const x of nodes) {
      const id = typeof x?.id === "string" ? x.id : "";
      if (!id || touched.has(id) || seen.has(id) || (typeof x.distance === "number" && x.distance < 1) || n >= NEARBY_PER_TOPIC) continue;
      seen.add(id); n++;
      const title = typeof x.title === "string" ? x.title : "";
      titles.push(title && !isBareId(title) ? title : "a source page");
    }
  }
  return { titles: [...new Set(titles)], unread };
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
  return data.total as number;
}

export const readVersionsOf = (path: string, signal?: AbortSignal): Promise<VersionPage> => readVersions(path, null, signal);

export type Holders = { cited: number; sources: number; attached: number };
/** the document's reference records: ONE ROW PER RECORD, so two references to one source are two rows; the sources are the distinct source ids;
 *  "attached without a citation" is a source with an attached row and NO cited row. A row that is not an object with a string origin and source
 *  id is a failed read. */
export async function readDocHolders(path: string, signal?: AbortSignal): Promise<Holders> {
  const { data } = await api<any>("GET", `/workbench/documents/references?path=${enc(path)}`, undefined, sig(signal));
  if (!data || typeof data !== "object" || !Array.isArray(data.references)) throw bad("no references");
  const ids = new Set<string>(), citedIds = new Set<string>(), addedIds = new Set<string>();
  let cited = 0;
  for (const r of data.references) {
    if (!r || typeof r !== "object" || typeof r.origin !== "string" || typeof r.source_id !== "string") throw bad("reference");
    ids.add(r.source_id);
    if (r.origin === "added") addedIds.add(r.source_id); else { cited++; citedIds.add(r.source_id); }
  }
  return { cited, sources: ids.size, attached: [...addedIds].filter((s) => !citedIds.has(s)).length };
}

export type TopicFacts = { named: string[]; total: number };
/** the topics of a coverage answer: the named ones first (a topic whose title is only an id is counted, never shown as its id) */
export function topicFacts(hubs: Hub[]): TopicFacts {
  const named = [...new Set(hubs.filter((h) => !isBareId(h.title)).map((h) => h.title))];
  return { named, total: hubs.length };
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

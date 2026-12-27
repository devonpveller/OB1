// Reports in Discover (rwr-report-nodes): the two reads, and the words that depend only on what they answered. Both routes are the server's
// own (docker/workbench contracts/routes/library_reports.ts, repo/library_reports.ts) and decide who sees what; this file adds no filter.
//   GET contract/library/reports/linked?ids=  -> {per_item: 20, items: [{id, kind, relation, total, reports: [{id, title, date, private}]}]}
//        newest first, at most 20 reports per id with the exact total. An id the caller may not see is simply absent.
//   GET contract/library/reports/{id}         -> the side card: {id, title, date, sources, claims, private, question|null, started_from|null,
//        run_id|null}. A report the caller does not see and a missing one are the same 404.
// Every read has a time limit (REPORT_READ) and is aborted when it passes or when the screen no longer wants it.
import { api, ApiError } from "../../lib/api";
import { dShort, dayOfInstant } from "../../lib/timeline";

export const REPORT_READ = { ms: 12000 }; // an object so a test can shorten it

export type ReportRef = { id: string; title: string; date: string; private: boolean };
export type LinkedReports = { total: number; reports: ReportRef[] };
export type ReportCard = ReportRef & { sources: number; claims: number; question: string | null; startedFrom: string | null };

const enc = encodeURIComponent;
const bad = () => new Error("unexpected answer");
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

// a read that has not answered by REPORT_READ.ms is given up; `gone` (the screen moved on) gives it up too
async function limited<T>(read: (signal: AbortSignal) => Promise<T>, gone: AbortSignal): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  try {
    return await Promise.race([
      read(ctl.signal),
      new Promise<never>((_, no) => {
        stop = () => { ctl.abort(); no(new Error("given up")); };
        timer = setTimeout(stop, REPORT_READ.ms);
        gone.addEventListener("abort", stop);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (stop) gone.removeEventListener("abort", stop);
  }
}

const refOf = (x: any): ReportRef => {
  if (!x || typeof x.id !== "string" || !x.id || typeof x.title !== "string" || typeof x.date !== "string") throw bad();
  return { id: x.id, title: x.title.slice(0, 400), date: x.date, private: x.private === true };
};

// The reports that cite a source or produced a claim. No item for the id = no report to show (the same answer as "not yours to see").
export async function readReportsOf(id: string, gone: AbortSignal): Promise<LinkedReports> {
  const { data } = await limited((signal) => api<any>("GET", `/workbench/contract/library/reports/linked?ids=${enc(id)}`, undefined, { signal }), gone);
  if (!data || !Array.isArray(data.items)) throw bad();
  const it = data.items.find((x: any) => x && typeof x.id === "string" && x.id.toLowerCase() === id.toLowerCase());
  if (!it) return { total: 0, reports: [] };
  if (!isCount(it.total) || !Array.isArray(it.reports) || it.total < it.reports.length) throw bad();
  return { total: it.total, reports: it.reports.map(refOf) };
}

// One report's card, or null when the server says there is no such report for this person (404).
export async function readReportCard(id: string, gone: AbortSignal): Promise<ReportCard | null> {
  try {
    const { data } = await limited((signal) => api<any>("GET", `/workbench/contract/library/reports/${enc(id)}`, undefined, { signal }), gone);
    const ref = refOf(data);
    if (!isCount(data.sources) || !isCount(data.claims)) throw bad();
    return {
      ...ref, sources: data.sources, claims: data.claims,
      question: typeof data.question === "string" && data.question.trim() ? data.question.slice(0, 2000) : null,
      startedFrom: data.started_from && typeof data.started_from.kind === "string" ? data.started_from.kind : null,
    };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

// What a run was started from. The server gives a kind and an id, never a name; a kind not listed here gets the plain sentence.
const STARTED: Record<string, string> = {
  idea: "an idea", refinery: "an idea", document: "a document", chat_id: "a chat", mattermost_permalink: "a Mattermost message",
};
export const startedWords = (kind: string): string => `Started from ${Object.hasOwn(STARTED, kind) ? STARTED[kind] : "something this page cannot name"}`;

// "18 Nov 2026"; an unreadable date is shown as the server sent it
export function reportDate(date: string): string {
  const d = dayOfInstant(date);
  if (d === null) return date;
  return `${dShort(d)} ${new Date(d * 86400e3).getUTCFullYear()}`;
}
export const countWords = (sources: number, claims: number): string =>
  `${sources.toLocaleString("en-US")} ${sources === 1 ? "source" : "sources"} cited, ${claims.toLocaleString("en-US")} ${claims === 1 ? "claim" : "claims"} produced`;
export const reportTitle = (title: string): string => title.trim() || "An untitled report";
// the canvas names a report "Report: ..." (without doubling the word when the title already begins with it)
export const reportName = (title: string): string => (/^report\b/i.test(reportTitle(title)) ? reportTitle(title) : `Report: ${reportTitle(title)}`);

// ONE model of "the research runs of this document" (rwr-doc-details-fid, attempt 3). Two reads feed it, and each is kept as its own record:
//   list      GET contract/research/runs        the person's runs; `document` names the document only for a run the Start dialog made
//   sessions  GET contract/documents/coverage   the person's jobs started from this document or its idea (newest 50); roots only; no question text
// A record holds the last good answer (`v`) and what the last read did (`read`): never (no read answered or failed yet), fresh, old (the last read
// failed or did not answer: `v` is the answer before it) or failed (it failed and there is no earlier answer). A failed or slow read never removes
// what the last good answer held; it only marks the record old.
// Everything the panel says about the runs comes from describeRuns(), a pure function of the two records and the document's path. "None" is said
// only when both reads are fresh, complete and hold nothing; an incomplete answer is said whether or not runs are shown.
import type { RunRow } from "../research/runs-data";

export const RUNS_LIST_LIMIT = 1000; // the runs list's own cut (readRuns asks for 1000)
export const SESSIONS_LIMIT = 50;    // the coverage read's own cut (repo/trust.ts documentCoverage LIMIT 50)

export type Read = "never" | "fresh" | "old" | "failed";
export type Rec<T> = { v: T | null; read: Read };
export type Session = { id: string; status: string };

export const isOut = (r: RunRow) => r.group === "running" || r.group === "queued";

export type RunsView = {
  reading: boolean;          // a read has not answered yet: nothing is said about what is missing
  rows: RunRow[];            // the runs found for this document, newest first; an archived run that is not out is left out
  out: RunRow[];             // rows that are running or waiting (an archived one is still what it is)
  running: RunRow[];         // rows whose group is running (a queued run with open branches is "running" on the server)
  waiting: number;
  complete: boolean;         // both reads fresh, neither cut short, every session found in the list
  none: boolean;             // the ONE case in which "no research run is running or waiting" may be said
  unknown: boolean;          // nothing found and the answer is incomplete: the count is not known
};

export function describeRuns(list: Rec<RunRow[]>, cov: Rec<Session[]>, path: string): RunsView {
  const runs = list.v ?? [];
  const sessions = cov.v ?? [];
  const ids = new Set(sessions.map((s) => s.id.toLowerCase()));
  const byId = new Set(runs.map((r) => r.id.toLowerCase()));
  const found = runs
    .filter((r) => r.document === path || ids.has(r.id.toLowerCase()))
    .filter((r) => !r.archived || isOut(r))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const missing = sessions.some((s) => !byId.has(s.id.toLowerCase()));
  const reading = list.read === "never" || cov.read === "never";
  const complete = list.read === "fresh" && cov.read === "fresh" && list.v !== null && cov.v !== null
    && runs.length < RUNS_LIST_LIMIT && sessions.length < SESSIONS_LIMIT && !missing;
  const out = found.filter(isOut);
  const running = out.filter((r) => r.group === "running");
  return {
    reading, rows: found, out, running, waiting: out.length - running.length, complete,
    none: !reading && complete && out.length === 0,
    unknown: !reading && !complete && found.length === 0,
  };
}

// A small model of what the real server answers to the reads the Details tool makes, derived from the server's own SQL and schemas
// (docker/workbench/src), NOT from what the app would like. It is shared by the unit tests and the lab stub, and test/details-server-drift.test.ts
// fails when the server's source stops saying what this model relies on.
//
// The facts it pins (each is a line of the server's code, listed in the drift test):
//   - GET contract/research/runs (contracts/repo/research_runs.ts OWN_RUNS_SQL): ROOT jobs only (`parent_job_id IS NULL`); `document` is read ONLY through
//     run_handbacks_of(...) - a run made by the Start research dialog (a "user-start" hand-back) names its document; a run made by "Research this" or
//     "Research these" (documents/refinery.ts queueResearch: a job with an inlet_ref and a research_prompts row, no hand-back) has document = null.
//     A run keeps the path its document had when it started: moving the document rewrites neither the hand-back nor the inlet_ref.
//   - GET contract/documents/coverage?path= (contracts/repo/trust.ts documentCoverage): `sessions` = the person's jobs whose inlet_ref is
//     {kind: document, id: <this path>} OR whose refinery is this document's refinery, newest first, LIMIT 50. BRANCHES NEVER REACH IT: the research
//     service writes a branch (tree.ts insertBranch) without the document and without the idea (attempt-2 tester, real rows); a row has
//     id, status, created_at, by_status, credibility and NO question.
//   - GET documents/references?path= (routes/documents.ts REFERENCE_ROWS_SQL): ONE ROW PER REFERENCE RECORD (origin, seq, reference_id, source_id,
//     pinned_revision, scope, title); `listed` has one entry per source.
//   - GET documents/state?path= (documents/repo.ts documentState): { id, path, listed, trashed, archived, carries_idea, refinery: {id, status, archived} | null, tags }.
//   - GET documents/snapshots?path= : { path, total, snapshots }.
const iso = (ms) => new Date(ms).toISOString();

// contracts/repo/research_runs.ts groupOf(): a queued root with open branches is "running"; any open branch makes a finished root "running"
export const groupOf = (status, openBranches) => (status === "queued" ? (openBranches > 0 ? "running" : "queued") : status === "running" || openBranches > 0 ? "running" : status === "done" ? "done" : "stopped");

export function createServerModel({ now = () => Date.now() } = {}) {
  let seq = 0;
  const uid = (p) => `${p}0000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const m = { jobs: [], docs: new Map(), refs: new Map() };
  /** a root job. from: "dialog" (Start research: hand-back with the document), "this" (Research this / Research these: inlet_ref, no hand-back) or "elsewhere" (a run with no link to the document) */
  function addJob(o) {
    const j = {
      id: o.id ?? uid("a"), owner: o.owner ?? "u-alice", status: o.status ?? "running", question: o.question ?? "A question?", from: o.from ?? "this",
      startedAt: o.startedAt ?? "the document's path when it started", path: o.path, branches: o.branches ?? 0, openBranches: o.openBranches ?? 0, parent: o.parent ?? null, refinery: o.refinery ?? null,
      created: o.created ?? now() - (++seq) * 1000, archived: !!o.archived,
    };
    m.jobs.push(j);
    return j;
  }
  /** GET contract/research/runs?view=all&limit=1000 */
  function runsList(owner, limit = 1000) {
    const roots = m.jobs.filter((j) => j.owner === owner && !j.parent).sort((a, b) => b.created - a.created).slice(0, limit);
    const runs = roots.map((j) => ({
      id: j.id, question: j.question, topic: null, document: j.from === "dialog" ? j.path : null, status: j.status, group: groupOf(j.status, j.openBranches),
      branches: j.branches, created_at: iso(j.created), finished_at: j.status === "running" || j.status === "queued" ? null : iso(j.created + 60_000), archived: j.archived, archived_at: j.archived ? iso(j.created) : null,
    }));
    const c = (g) => runs.filter((r) => !r.archived && r.group === g).length;
    return { runs, counts: { running: c("running"), queued: c("queued"), done: c("done"), stopped: c("stopped"), archived: runs.filter((r) => r.archived).length, total: runs.filter((r) => !r.archived).length } };
  }
  /** the `sessions` of GET contract/documents/coverage?path= (current path of the document; `refinery` = this document's refinery id, if any) */
  function coverageSessions(owner, path, refinery = null) {
    return m.jobs
      .filter((j) => j.owner === owner && (!j.parent && (j.from !== "dialog" && j.from !== "elsewhere" && j.path === path) || (refinery && j.refinery === refinery)) && !j.parent)
      .sort((a, b) => b.created - a.created).slice(0, 50)
      .map((j) => ({ id: j.id, status: j.status, created_at: iso(j.created), by_status: {}, credibility: "" }));
  }
  /** GET documents/references: one row per reference record; `records` = [{ source, origin }] */
  function referenceRows(records) {
    const rows = records.map((r, i) => ({ origin: r.origin ?? "cited", seq: i + 1, reference_id: `r${i}`, source_id: r.source, pinned_revision: 1, scope: "whole", title: `Source ${r.source}` }));
    const seen = new Set();
    const listed = [];
    for (const r of records) if (!seen.has(r.source)) { seen.add(r.source); listed.push({ number: listed.length + 1, source_id: r.source, title: `Source ${r.source}` }); }
    return { path: "x", style: "ieee", references: rows, listed };
  }
  return { m, addJob, runsList, coverageSessions, referenceRows, uid };
}

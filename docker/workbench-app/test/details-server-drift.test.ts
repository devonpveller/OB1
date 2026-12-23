// The model the Details tests and the lab answer with (e2e/details-server-model.mjs) is derived from the server's own code. This file fails when
// the server's code stops saying what the model relies on, or when the model's rows stop having the server's fields. Evidence of the real
// database rows these fragments produce: journal/evidence/rwr-doc-details-fid/test1/db.sql (the app's SQL run on a disposable Postgres by the
// tester, attempt 1): a "Research this" run has document = null, a Start-dialog run names the document.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { createServerModel } from "../e2e/details-server-model.mjs";

const SRV = "../workbench/src/";
// the server sources are beside the app in the repo, not inside the image build context: there the two server-reading groups are skipped (the suite on the host runs them)
const have = existsSync(SRV + "contracts/repo/research_runs.ts") && existsSync(SRV + "contracts/repo/trust.ts");
const read = (p: string) => readFileSync(SRV + p, "utf8");
const keysOfSchema = (src: string, name: string): string[] => {
  const i = src.indexOf(`export const ${name} = z.object({`);
  expect(i, `schema ${name}`).toBeGreaterThanOrEqual(0);
  const body = src.slice(i + `export const ${name} = z.object({`.length, src.indexOf("}).openapi", i));
  return [...body.matchAll(/^\s{2}([a-z_]+):/gm)].map((m) => m[1]);
};

describe.skipIf(!have)("the model's rows have the server's fields", () => {
  const model = createServerModel();
  model.addJob({ from: "dialog", path: "documents/k-a/x.md" });
  const run = model.runsList("u-alice").runs[0];
  it("a run row has exactly the fields of RunRow", () => {
    expect(Object.keys(run).sort()).toEqual(keysOfSchema(read("contracts/schemas/research_runs.ts"), "RunRow").sort());
  });
  it("a session row has exactly the fields of DocumentSession", () => {
    model.addJob({ from: "this", path: "documents/k-a/x.md" });
    const s = model.coverageSessions("u-alice", "documents/k-a/x.md")[0];
    expect(Object.keys(s).sort()).toEqual(keysOfSchema(read("contracts/schemas/trust.ts"), "DocumentSession").sort());
  });
  it("a reference row has the columns REFERENCE_ROWS_SQL selects", () => {
    const sql = read("routes/documents.ts");
    const row = model.referenceRows([{ source: "s1" }]).references[0];
    for (const col of Object.keys(row)) expect(sql, col).toContain(col === "origin" ? "h.origin" : col === "seq" ? "h.seq" : col === "reference_id" ? "AS reference_id" : col === "source_id" ? "AS source_id" : col === "pinned_revision" ? "AS pinned_revision" : col === "scope" ? "r.scope" : "AS title");
  });
});

describe.skipIf(!have)("what the model relies on is still what the server says", () => {
  it("the runs list: roots only, and the document comes only from a hand-back (never from an inlet_ref)", () => {
    const sql = read("contracts/repo/research_runs.ts");
    expect(sql).toContain("WHERE j.parent_job_id IS NULL");
    expect(sql).toContain("(SELECT hb.document FROM public.run_handbacks_of($1) hb WHERE hb.job_id = j.id LIMIT 1) AS document");
    expect(sql.slice(sql.indexOf("OWN_RUNS_SQL"), sql.indexOf("OWN_RUNS_SQL") + 6000)).not.toMatch(/AS document[\s\S]{0,40}inlet_ref/);
  });
  it("a queued root with open branches is 'running' on the server (groupOf), and the model says the same", () => {
    expect(read("contracts/repo/research_runs.ts")).toContain('if (status === "queued") return openBranches > 0 ? "running" : "queued";');
    const m = createServerModel();
    m.addJob({ from: "dialog", path: "p", status: "queued", openBranches: 2 });
    m.addJob({ from: "dialog", path: "p", status: "queued" });
    expect(m.runsList("u-alice").runs.map((r: any) => r.group).sort()).toEqual(["queued", "running"]);
  });
  it("branches never reach the sessions: the model has none, and the server's query reads inlet_ref and refinery only", () => {
    const m = createServerModel();
    m.addJob({ from: "this", path: "p" });
    m.addJob({ from: "this", path: "p", parent: "root" });
    expect(m.coverageSessions("u-alice", "p")).toHaveLength(1);
  });
  it("the coverage sessions: the document's inlet_ref or its refinery, newest first, the newest 50, no question", () => {
    const src = read("contracts/repo/trust.ts");
    const f = src.slice(src.indexOf("export async function documentCoverage"));
    expect(f).toContain("j.inlet_ref ->> 'kind' = 'document' AND j.inlet_ref ->> 'id' = $1");
    expect(f).toContain("j.refinery_id = l.refinery_id");
    expect(f).toContain("ORDER BY j.created_at DESC");
    expect(f).toContain("LIMIT 50");
    expect(f).not.toMatch(/question|query:/);
  });
  it("'Research this' writes an inlet_ref and no hand-back; a move rewrites neither", () => {
    const r = read("documents/refinery.ts");
    expect(r).toContain("inlet_ref");
    expect(r).not.toContain("research_handbacks");
    const lst = read("documents/listing.ts");
    const mv = lst.slice(lst.indexOf("export async function moveListing"));
    expect(mv.slice(0, 600)).not.toMatch(/research_handbacks|research_jobs|inlet_ref/); // the whole function is the two UPDATEs above
  });
  it("references hold one row per reference record, listed one per source; the state answer names the refinery; snapshots answer a total", () => {
    const d = read("routes/documents.ts");
    expect(d).toContain("`listed` is what the export's");
    expect(d).toMatch(/references[,: ]/);
    expect(read("documents/repo.ts")).toContain("refinery, tags: refinery?.archived");
    expect(read("documents/versions.ts")).toContain("return { path: rel, total: all.length, snapshots: all };");
  });
});

describe("the model reproduces the tester's rows (db.sql, attempt 1)", () => {
  it("a Research-this run: document null in the runs list, but in the document's sessions; a Start-dialog run: document set, not in the sessions of a document with another current path", () => {
    const m = createServerModel();
    const a = m.addJob({ from: "this", path: "documents/k-a/Hardware/cpu.md", question: "Research this text" });
    const b = m.addJob({ from: "dialog", path: "documents/k-a/Hardware/cpu.md", question: "A public question?" });
    const runs = m.runsList("u-alice").runs;
    expect(runs.find((r: any) => r.id === a.id).document).toBeNull();
    expect(runs.find((r: any) => r.id === b.id).document).toBe("documents/k-a/Hardware/cpu.md");
    expect(m.coverageSessions("u-alice", "documents/k-a/Hardware/cpu.md").map((s: any) => s.id)).toEqual([a.id]);
    // moved: the document is now at another path; neither read finds either run
    expect(m.coverageSessions("u-alice", "documents/k-a/Moved/cpu.md")).toEqual([]);
  });
});

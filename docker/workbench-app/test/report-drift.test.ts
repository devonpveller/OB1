// The fake's report routes (e2e/library-fake.mjs) and the app's reads must not drift from the server's files. It runs in the repo checkout;
// inside the app's image build the server files are absent and the cases are skipped.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createFake } from "../e2e/docs-fake.mjs";
import { createLibraryFake, SRC } from "../e2e/library-fake.mjs";

const SRV = resolve(__dirname, "../../workbench/src/contracts");
const have = existsSync(resolve(SRV, "repo/library_reports.ts")) && existsSync(resolve(SRV, "schemas/library_reports.ts")) && existsSync(resolve(SRV, "routes/library_reports.ts"));
const read = (p: string) => readFileSync(resolve(SRV, p), "utf8");
// the keys of `export const Name = z.object({ ... })`, the shared nodeFields spread in
function fieldsOf(src: string, name: string): string[] {
  const head = src.indexOf(name.startsWith("node") ? `const ${name} = {` : `export const ${name} = z.object({`);
  expect(head, name).toBeGreaterThan(-1);
  const body = src.slice(head, src.indexOf("\n}", head));
  const own = [...body.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
  return body.includes("...nodeFields") ? [...fieldsOf(src, "nodeFields"), ...own] : own;
}

describe.skipIf(!have)("the fake's report routes are the server's", () => {
  const fake = () => {
    const lib = createLibraryFake({ docs: createFake() });
    const id = lib.plantReport({ n: 1, cites: [SRC(1)], runOwner: "alice", question: "q", startedKind: "idea" });
    return { lib, id, get: (p: string) => lib.handle("alice", "GET", `/workbench/contract/library/reports/${p}`)! };
  };
  it("the same fields, by name", () => {
    const s = read("schemas/library_reports.ts");
    const { id, get } = fake();
    const linked = get(`linked?ids=${SRC(1)}`).body;
    expect(Object.keys(linked).sort()).toEqual(fieldsOf(s, "LinkedReports").sort());
    expect(Object.keys(linked.items[0]).sort()).toEqual(fieldsOf(s, "LinkedReportsItem").sort());
    expect(Object.keys(linked.items[0].reports[0]).sort()).toEqual(fieldsOf(s, "ReportRef").sort());
    expect(Object.keys(get(id).body).sort()).toEqual(fieldsOf(s, "ReportCard").sort());
  });
  it("the same limits, refusals and paths", () => {
    const repo = read("repo/library_reports.ts"), routes = read("routes/library_reports.ts");
    expect(repo).toContain("export const REPORTS_PER_ITEM = 20;");
    expect(repo).toContain("export const LINKED_IDS_MAX = 200;");
    expect(routes).toContain('REPORT_NOT_FOUND = { error: "not found" }');
    expect(routes).toContain("${PREFIX}/library/reports/linked");
    expect(routes).toContain("${PREFIX}/library/reports/{id}");
    const { lib, get } = fake();
    expect(get("e6000000-0000-4000-8000-0000000000ff")).toEqual({ status: 404, body: { error: "not found" } });
    expect(get("linked?ids=x").status).toBe(400);
    expect(get(`linked?ids=${SRC(1)}`).body.per_item).toBe(20);
    for (let n = 2; n <= 25; n++) lib.plantReport({ n, cites: [SRC(1)] });
    const it0 = get(`linked?ids=${SRC(1)}`).body.items[0];
    expect([it0.total, it0.reports.length]).toEqual([25, 20]);
  });
});

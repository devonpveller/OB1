// deno test --allow-all src/export/version_test.ts - the export route at a VERSION (rwr-doc-details-export), driven with fakes
// (no database, no pandoc, no vault). What it pins:
//   V1  `version=N` reads THAT version's text, never the current one: the render receives the old text, the run records version N
//   V2  no `version`: the document as it stands, recorded with the version the wiring says it is (or none)
//   V3  a bad `version` (0, 1.5, "x", a leading zero, too long) is 400 and nothing is read or rendered; a page that is not a
//       user document has no versions (400)
//   V4  a version that does not exist answers the route's one 404 "note not found" (the same body as a document that is not there)
//   V5  a blocked export (a broken citation) is refused with the reason and records NO file, at the version asked for
//   V6  the response names the version it came from (x-export-version); a refusal never carries the text of the document
import { assert, assertEquals } from "jsr:@std/assert@1";
import { createExporter, type DocVersionWiring, type ExporterDeps } from "./exporter.ts";
import { createResolver } from "./resolver.ts";
import { gatedEntries } from "./gate_fixtures.ts";
import type { ExportRunInput, RunStore } from "./runs.ts";
import type { ExportRef } from "./repo.ts";

const CSL_DIR = new URL("../../csl", import.meta.url).pathname;
const DOC = "documents/user-a/paper.md";
const TEXTS: Record<number, string> = { 1: "# Paper\n\nFIRST draft text\n", 2: "# Paper\n\nSECOND draft text\n", 3: "# Paper\n\nTHIRD and current text\n" };
const sha = (n: number) => n.toString(16).padStart(40, "0");
const at = (n: number) => ({ version: n, commit: sha(n), blob: sha(n + 100) });

function world(opts: { gate?: "passed" | "blocked"; absentVersion?: number } = {}) {
  const recorded: ExportRunInput[] = [];
  const renders: { md: string }[] = [];
  const resolves: (number | null)[] = [];
  const loads: { rel: string; atVersion: boolean | undefined }[] = [];
  const reads: string[] = [];
  const runs: RunStore = {
    record: (r) => (recorded.push(r), Promise.resolve("00000000-0000-4000-8000-000000000001")),
    list: () => Promise.resolve([]), get: () => Promise.resolve(null), file: () => Promise.resolve(null),
  };
  const docVersion: DocVersionWiring = {
    resolve: (_c, rel, want) => {
      resolves.push(want);
      if (rel !== DOC) return Promise.resolve(null);
      const n = want ?? 3;
      if (!TEXTS[n] || n === opts.absentVersion) return Promise.resolve(null);
      return Promise.resolve({ md: TEXTS[n], at: at(n) });
    },
  };
  const deps = (o: Partial<ExporterDeps> = {}): ExporterDeps => ({
    reg: { entries: (r: string) => Promise.resolve(gatedEntries(r)) },
    resolver: createResolver({ openalexKey: "", mailto: "", proxyUrl: "", openalexBase: "http://a.stub", crossrefBase: "http://c.stub", timeoutMs: 1000 },
      { fetch: () => Promise.reject(new Error("no request")), buildClient: () => ({ close() {} }) as unknown as Deno.HttpClient, log: () => {} }),
    cslDir: CSL_DIR, vaultDir: "/nonexistent-vault",
    readNote: (rel) => (reads.push(rel), Promise.resolve(rel === "notes/g/page.md" ? "# page\n" : null)),
    loadRefs: (rel, _md, atVersion) => (loads.push({ rel, atVersion }), Promise.resolve([] as ExportRef[])),
    cache: () => Promise.resolve(),
    docVersion,
    render: ((i: { md: string }) => (renders.push(i), Promise.resolve({ bytes: new TextEncoder().encode("%PDF-1.7 fake"), args: [], stderr: "" }))) as never,
    gated: {
      gate: () => Promise.resolve(opts.gate === "blocked"
        ? { status: "blocked", blocking_findings: [{ code: "reference-missing", detail: "reference 2 is not in the list", stage: "refs" }], warnings: [], checks: {} }
        : { status: "passed", blocking_findings: [], warnings: [], checks: {} }),
      runs, whoOf: () => Promise.resolve({ sub: "user-a", actor: "user-a" }),
    },
    log: () => {},
    ...o,
  });
  return { recorded, renders, resolves, loads, reads, deps };
}
const get = (w: ReturnType<typeof world>, q: string) => createExporter(w.deps()).request(`/?path=${DOC}&format=pdf&${q}`);

Deno.test("V1: version=2 exports version 2's own text, not the current one, and the run records version 2", async () => {
  const w = world();
  const r = await get(w, "version=2");
  assertEquals(r.status, 200);
  assertEquals(w.resolves, [2]);
  assert(w.renders[0].md.includes("SECOND draft text"), "the render got version 2's text");
  assert(!w.renders[0].md.includes("THIRD"), "never the current text");
  assertEquals(w.recorded[0].doc, at(2));
  assertEquals(r.headers.get("x-export-version"), "2");
  assertEquals(w.loads, [{ rel: DOC, atVersion: true }], "references are read for a past version (no attached-only ones)");
});

Deno.test("V2: no version = the document as it stands, recorded with the version the wiring names", async () => {
  const w = world();
  const r = await get(w, "");
  assertEquals(r.status, 200);
  assertEquals(w.resolves, [null]);
  assert(w.renders[0].md.includes("THIRD and current text"));
  assertEquals(w.recorded[0].doc, at(3));
  assertEquals(w.loads, [{ rel: DOC, atVersion: false }]);
});

Deno.test("V3: a malformed version is 400 before anything is read or rendered; a page that is not a document has no versions", async () => {
  for (const v of ["0", "1.5", "x", "01", "-1", "12345678", "1e3", " 2", ""]) {
    const w = world();
    const r = await get(w, `version=${encodeURIComponent(v)}`);
    assertEquals(r.status, 400, `version=${JSON.stringify(v)}`);
    assertEquals(await r.json(), { error: "version must be a whole number from 1" });
    assertEquals([w.resolves.length, w.renders.length, w.recorded.length], [0, 0, 0]);
  }
  const w = world();
  const r = await createExporter(w.deps()).request("/?path=notes/g/page.md&format=pdf&version=1");
  assertEquals([r.status, await r.json()], [400, { error: "only a document has versions" }]);
  assertEquals([w.reads.length, w.renders.length], [0, 0]);
});

Deno.test("V4: a version that is not there answers the one 404 of a missing document, and records nothing", async () => {
  const w = world({ absentVersion: 2 });
  const r = await get(w, "version=2");
  const missing = await createExporter(w.deps()).request("/?path=documents/user-a/nothing.md&format=pdf");
  assertEquals([r.status, await r.text()], [404, await missing.text()]);
  assertEquals(missing.status, 404);
  assertEquals([w.renders.length, w.recorded.length], [0, 0]);
  const far = await get(world(), "version=99");
  assertEquals(far.status, 404);
});

Deno.test("V5: a refused export (the gate blocks it) serves no file, records no file, and still names the version it was made from", async () => {
  const w = world({ gate: "blocked" });
  const r = await get(w, "version=1");
  assertEquals(r.status, 422);
  const b = await r.json();
  assertEquals([b.code, b.blocking_findings[0].code], ["layout-gate", "reference-missing"]);
  assertEquals([w.recorded[0].status, w.recorded[0].file, w.recorded[0].doc], ["blocked", null, at(1)]);
  assert(!JSON.stringify(b).includes("FIRST draft"), "a refusal never carries the document's text");
});

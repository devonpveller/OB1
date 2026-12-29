// deno test src/batch/target_test.ts - rw-imports-any-place without a database: an item that lands in a document or an idea. The service asks
// where it lands, the runner decides who sees it first and lands it there after, and each refusal is a fixed text. The real landings, the race
// and the privacy table are any_place_integration_test.ts (contract-test/run-any-place-tests.ps1).
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { type BatchRunDeps, FAIL, runBatchJob, runJobs } from "./runner.ts";
import { hasTarget, importTargets, type TargetDeps, TargetRefused } from "./target.ts";
import { BatchRefused, importBatchService } from "./service.ts";
import { type BatchTarget, batchJobArgs } from "./repo.ts";
import { type PlannedItem, planLinks, SKIPPED } from "./plan.ts";
import { unavailableFileScorer } from "./file_score.ts";
import { type AdmissionScorer, unavailableScorer } from "../contracts/logic/reopen.ts";
import { RegistryReader } from "../contracts/registry.ts";
import type { Db } from "../contracts/db.ts";
import type { RefineryDeps } from "../documents/refinery.ts";

const A = { sub: "user-a", actor: "admin-x", name: "A" };
const IDEA = "5e1d0c00-0000-4000-8000-0000000000a1";
const URL1 = "https://example.org/a";

interface World { status: string; error: string | null; held: unknown[]; landed: unknown[]; decisions: unknown[]; log: string[] }
// the job's rows, as the runner writes them; `there` = the page is an active shared source already
function world(sees: "only_me" | "everyone", to: BatchTarget, there = false) {
  const w: World = { status: "queued", error: null, held: [], landed: [], decisions: [], log: [] };
  const query = (sql: string, args: unknown[] = []): Promise<unknown[]> => {
    const s = sql.replace(/\s+/g, " ");
    const r = (): unknown[] => {
      if (/FROM public\.import_jobs j JOIN public\.import_batch_items i/.test(s)) {
        return [{ job_id: "J1", status: w.status, url: URL1, filename: null, owner_sub: A.sub, actor_sub: A.actor, actor_name: A.name, batch_id: "B1", who_sees: sees, item_id: "I1", ...to }];
      }
      if (/UPDATE public\.import_jobs SET status = \$2 WHERE/.test(s)) {
        if (!(args[2] as string[]).includes(w.status)) return [];
        w.status = String(args[1]);
        return [{ id: "J1" }];
      }
      if (/SET status = 'failed'/.test(s)) { w.status = "failed"; w.error = String(args[1]); return []; }
      if (/SET status = 'held'/.test(s)) { w.status = "held"; w.held.push(args[1]); return []; }
      if (/SET status = 'done'/.test(s)) { w.status = "done"; return []; }
      if (/contract_registry_view/.test(s)) return [{ registry: "admission_paths", key: "intake", version: 1, label: "intake", definition: {}, retired_at: null, superseded_by: null }];
      if (/contract_url_key\(\$1\) AS k/.test(s)) return [{ k: "k1" }];
      if (/FROM public\.sources s WHERE s\.url IS NOT NULL/.test(s)) return there ? [{ id: "S0" }] : [];
      if (/import_batch_items SET landed_kind/.test(s)) { w.landed.push(args.slice(1)); return []; }
      if (/import_batch_items SET decision/.test(s)) { w.decisions.push(args[1]); return []; }
      if (/INSERT INTO public\.library_private_items/.test(s)) w.log.push("LIBRARY");
      return [];
    };
    return Promise.resolve(r());
  };
  const db = { query, tx: (f: (t: Db) => unknown) => f(db as unknown as Db) } as unknown as Db;
  return { w, db };
}
const reason = (i: PlannedItem) => (i.outcome === "job" ? "" : i.reason);
const score = (value: number): AdmissionScorer => ({ score: () => Promise.resolve({ available: true, value, floor: 0.6, version: "v", reason: "" }) });
function run(x: ReturnType<typeof world>, scorer: AdmissionScorer, target: Partial<TargetDeps> = {}) {
  const log = x.w.log;
  const d: BatchRunDeps = {
    db: x.db, gate: (u) => { log.push("fetch"); return Promise.resolve({ text: "text", title: "T", mediaType: "text/html", provenance: { via: "search-gate", origin_url: u, final_url: u, redirects: [], http_status: 200, label: "clean" } }); },
    extract: () => Promise.resolve({ markdown: "x", title: "T" }), readPayload: () => Promise.resolve(null), dropPayload: () => Promise.resolve(),
    ingest: () => { log.push("share"); return Promise.resolve({ sourceId: "S1", chunkCount: 1, wasDuplicate: false }); },
    reg: new RegistryReader(x.db), scorer, fileScorer: unavailableFileScorer, log: () => {},
    target: {
      check: () => { log.push("check"); return Promise.resolve(); },
      hold: () => { log.push("hold"); return Promise.resolve("H1"); },
      attach: (_r, id) => { log.push(`attach ${id}`); return Promise.resolve(); },
      ...target,
    },
  };
  return runBatchJob(d, "J1");
}

for (const [name, to] of [["an idea", { refinery_id: IDEA, doc_path: null }], ["a document", { refinery_id: null, doc_path: "documents/a/x.md" }]] as [string, BatchTarget][]) {
  Deno.test(`runner, into ${name}: Everyone that passes is shared AND a source there; under the floor it is held there, never in the library`, async () => {
    const hi = world("everyone", to);
    await run(hi, score(0.9));
    assertEquals([hi.w.status, hi.w.landed, hi.w.decisions, hi.w.held], ["done", [["shared", "S1"]], ["shared"], []]);
    assertEquals(hi.w.log, ["check", "fetch", "check", "share", "attach S1"], "asked again right before it is shared");
    const lo = world("everyone", to);
    await run(lo, score(0.2));
    assertEquals([lo.w.status, lo.w.landed, lo.w.decisions, lo.w.held], ["held", [], ["kept_private"], ["H1"]]);
    assertEquals(lo.w.log, ["check", "fetch", "hold"], "nothing shared, nothing in the library");
    const me = world("only_me", to);
    await run(me, score(0.9));
    assertEquals([me.w.status, me.w.held, me.w.decisions, me.w.log], ["held", ["H1"], [], ["check", "fetch", "hold"]], "Only me is never scored");
  });

  Deno.test(`runner, into ${name}: no score = nothing kept or shared; a page already shared is added without a fetch or a judgement`, async () => {
    const no = world("everyone", to);
    await run(no, unavailableScorer);
    assertEquals([no.w.status, no.w.error, no.w.log], ["failed", FAIL.notScored, ["check", "fetch"]]);
    const there = world("everyone", to, true);
    await run(there, score(0.1));
    assertEquals([there.w.status, there.w.landed, there.w.decisions, there.w.log], ["done", [["shared", "S0"]], [], ["check", "attach S0"]]);
  });
}

Deno.test("runner, into an idea: gone before the fetch, gone before the share, a removed address, and a source that could not be added after it was shared, each in fixed words", async () => {
  const to = { refinery_id: IDEA, doc_path: null };
  const gone = world("everyone", to);
  await run(gone, score(0.9), { check: () => Promise.reject(new TargetRefused("gone")) });
  assertEquals([gone.w.status, gone.w.error, gone.w.log], ["failed", FAIL.noTarget, []]);
  let n = 0;
  const later = world("everyone", to);
  await run(later, score(0.9), { check: () => (n++ ? Promise.reject(new TargetRefused("gone")) : Promise.resolve()) });
  assertEquals([later.w.status, later.w.error, later.w.log], ["failed", FAIL.noTarget, ["fetch"]], "fetched and scored, and nothing shared");
  const removed = world("everyone", to);
  await run(removed, score(0.1), { hold: () => Promise.reject(new TargetRefused("removed_address")) });
  assertEquals([removed.w.status, removed.w.error], ["failed", FAIL.tombstoned]);
  const half = world("everyone", to);
  await run(half, score(0.9), { attach: () => Promise.reject(new Error("db: secret detail")) });
  assertEquals([half.w.status, half.w.error, half.w.landed], ["failed", FAIL.notAttached, []], "the job does not claim it landed; no detail in the text");
  assertEquals(half.w.decisions, ["shared"]);
});

Deno.test("the job row: a target and a batch id are never on one row (import_jobs_batch_landing_check)", () => {
  assertEquals(batchJobArgs(A, URL1, null, "B1"), [A.sub, A.actor, A.name, URL1, null, "B1", null, null]);
  assertEquals(batchJobArgs(A, URL1, null, "B1", { refinery_id: IDEA, doc_path: null }), [A.sub, A.actor, A.name, URL1, null, null, IDEA, null]);
  assertEquals([hasTarget({}), hasTarget({ refinery_id: null, doc_path: "" }), hasTarget({ doc_path: "d" }), hasTarget({ refinery_id: IDEA })], [false, false, true, true]);
});

Deno.test("plan: with a target a known copy is one that is already a source THERE", async () => {
  const checked = [{ n: 1, text: URL1, ok: true as const, url: URL1 }];
  const deps = { keyOf: () => Promise.resolve("k1"), existing: () => Promise.resolve(new Map([["k1", { kind: "shared" as const, id: "S1" }]])), newId: () => "id" };
  assertEquals(reason((await planLinks(checked, deps))[0]), SKIPPED.shared);
  assertEquals(reason((await planLinks(checked, { ...deps, inTarget: true }))[0]), SKIPPED.here);
});

Deno.test("service: the target is asked only when one is named, its refusal is the answer, and nothing is written after one", async () => {
  const wrote: string[] = [], asked: unknown[] = [];
  const query = (sql: string) => { if (/INSERT/.test(sql)) wrote.push(sql); return Promise.resolve(/import_batches b/.test(sql) ? [{ id: "B1", kind: "links", who_sees: "only_me", created_at: "2026-12-28T00:00:00Z" }] : [{ id: "B1", k: "k1" }]); };
  const db = { query, tx: (f: (t: Db) => unknown) => f(db as unknown as Db) } as unknown as Db;
  const svc = importBatchService({
    db, maxFileBytes: 100, run: () => {}, insertFileJob: () => Promise.resolve("J"),
    target: (who, idea, path) => { asked.push([who.sub, idea, path]); return Promise.resolve({ status: 404, error: "no such document" }); },
  });
  await svc.startLinks(A, "only_me", URL1, { refinery_id: " ", path: null });
  assertEquals(asked, [], "no target named: the library, as today");
  assert(wrote.length > 0);
  wrote.length = 0;
  for (const go of [() => svc.startLinks(A, "everyone", URL1, { path: " documents/b/x.md " }), () => svc.startFiles(A, "everyone", [{ name: "a.pdf", bytes: new TextEncoder().encode("%PDF-1.4 ") }], { path: "documents/b/x.md" })]) {
    const e = await assertRejects(go, BatchRefused);
    assertEquals([e.status, e.message, wrote], [404, "no such document", []]);
  }
  assertEquals(asked, [[A.sub, "", "documents/b/x.md"], [A.sub, "", "documents/b/x.md"]]);
  await assertRejects(() => importBatchService({ db, maxFileBytes: 1, run: () => {}, insertFileJob: () => Promise.resolve("J") }).startLinks(A, "only_me", URL1, { path: "x" }), BatchRefused, "cannot land");
});

Deno.test("importTargets: an idea that is not the job owner's own is gone, and the owner is the job's, never the actor", async () => {
  const seen: unknown[][] = [];
  const db = { query: (_s: string, a: unknown[]) => { seen.push(a); return Promise.resolve([]); } } as unknown as Db;
  const row = { refinery_id: IDEA, doc_path: null, owner_sub: A.sub, actor_sub: A.actor, actor_name: A.name } as unknown as Parameters<TargetDeps["check"]>[0];
  const e = await assertRejects(() => importTargets({ db } as unknown as RefineryDeps).check(row), TargetRefused);
  assertEquals([e.why, seen], ["gone", [[IDEA, A.sub]]]);
});

Deno.test("runJobs: every job is run once through the given runner, and one that throws does not stop the rest", async () => {
  const ran: string[] = [];
  await runJobs({ log: () => {} } as unknown as BatchRunDeps, ["a", "b", "c", "d"], 2, (id) => { ran.push(id); return id === "b" ? Promise.reject(new Error("x")) : Promise.resolve(); });
  assertEquals(ran.sort(), ["a", "b", "c", "d"]);
});

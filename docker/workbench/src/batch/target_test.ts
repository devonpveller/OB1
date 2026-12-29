// deno test src/batch/target_test.ts - rw-imports-any-place without a database: an item that lands in a document or an idea. The service asks
// where it lands, the runner decides who sees it first and lands it there after, and each refusal is a fixed text. The real landings, the race
// and the privacy table are any_place_integration_test.ts (contract-test/run-any-place-tests.ps1).
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { type BatchRunDeps, FAIL, runBatchJob, runJobs } from "./runner.ts";
import { hasTarget, importTargets, type TargetDeps, TargetRefused } from "./target.ts";
import { BatchRefused, importBatchService } from "./service.ts";
import { type BatchTarget, batchJobArgs } from "./repo.ts";
import { type PlannedItem, planLinks, SKIPPED } from "./plan.ts";
import { type AdmissionScorer, unavailableScorer } from "../contracts/logic/reopen.ts";
import { RegistryReader } from "../contracts/registry.ts";
import type { Db } from "../contracts/db.ts";
import { attachUserSource, SourceWithdrawn } from "../contracts/repo/ideas.ts";
import { DbTimeoutError } from "../db/errors.ts";
import { PostgresError } from "postgres";
import type { RefineryDeps } from "../documents/refinery.ts";

const A = { sub: "user-a", actor: "admin-x", name: "A" };
const IDEA = "5e1d0c00-0000-4000-8000-0000000000a1";
const URL1 = "https://example.org/a";

// `active`: the shared sources that are in the library now; `breakSql`: the statement that fails (once), and with what
interface World { status: string; error: string | null; held: unknown[]; landed: unknown[]; decisions: unknown[]; log: string[]; active: Set<string>; reopened: string | null; breakSql: [RegExp, unknown] | null }
// the job's rows, as the runner writes them; `there` = the page is an active shared source already
function world(sees: "only_me" | "everyone", to: BatchTarget, there = false, file = false) {
  const w: World = { status: "queued", error: null, held: [], landed: [], decisions: [], log: [], active: new Set(there ? ["S0"] : []), reopened: null, breakSql: null };
  const sharedId = () => { const l = w.landed.at(-1) as unknown[] | undefined; return l?.[0] === "shared" ? l[1] : null; };
  const query = (sql: string, args: unknown[] = []): Promise<unknown[]> => {
    const s = sql.replace(/\s+/g, " ");
    if (w.breakSql?.[0].test(s)) { const e = w.breakSql[1]; w.breakSql = null; return Promise.reject(e); }
    const r = (): unknown[] => {
      if (/FROM public\.import_jobs j JOIN public\.import_batch_items i/.test(s)) {
        return [{ job_id: "J1", status: w.status, url: file ? null : URL1, filename: file ? "a.pdf" : null, owner_sub: A.sub, actor_sub: A.actor, actor_name: A.name, batch_id: "B1", who_sees: sees, item_id: "I1", shared_id: sharedId(), ...to }];
      }
      if (/UPDATE public\.import_jobs SET status = \$2 WHERE/.test(s)) {
        if (!(args[2] as string[]).includes(w.status)) return [];
        w.status = String(args[1]);
        return [{ id: "J1" }];
      }
      if (/SET status = 'failed'/.test(s)) {
        if (["done", "held", "cancelled"].includes(w.status)) return [];
        w.status = "failed"; w.error = String(/landed_kind = 'shared'/.test(s) && sharedId() ? args[2] : args[1]);
        return [];
      }
      if (/SET status = 'held'/.test(s)) { w.status = "held"; w.held.push(args[1]); return []; }
      if (/SET status = 'done'/.test(s)) { w.status = "done"; return []; }
      if (w.reopened && /FROM public\.source_tombstones t|contract_tombstone_for/.test(s)) return [{ id: "T1", source_id: "S-old", url: URL1, title: "T", reason_type: "low_score", eraser_kind: "user", attempts: [], note: null, confidence: null }];
      if (w.reopened && /find_or_create_source/.test(s)) return [{ id: w.reopened }];
      if (w.reopened && /INSERT INTO public\.source_disputes/.test(s)) return [{ id: "D1" }];
      if (w.reopened && /contract_registry_view/.test(s)) {
        const e = (registry: string, key: string, definition: unknown) => ({ registry, key, version: 1, label: key, definition, retired_at: null, superseded_by: null });
        return [e("admission_paths", "intake", {}), e("erasure_reasons", "low_score", { reopen_path: "rescore_contest" }), e("erasers", "user", { gate: "auto" })];
      }
      if (/contract_registry_view/.test(s)) return [{ registry: "admission_paths", key: "intake", version: 1, label: "intake", definition: {}, retired_at: null, superseded_by: null }];
      if (/contract_url_key\(\$1\) AS k/.test(s)) return [{ k: "k1" }];
      if (/FROM public\.sources s WHERE s\.url IS NOT NULL/.test(s)) return w.active.has("S0") ? [{ id: "S0" }] : [];
      if (/FROM public\.sources s WHERE s\.id = \$1/.test(s)) return w.active.has(String(args[0])) ? [{ id: args[0] }] : [];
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
function run(x: ReturnType<typeof world>, scorer: AdmissionScorer, target: Partial<TargetDeps> = {}, more: Partial<BatchRunDeps> = {}) {
  const log = x.w.log;
  const d = {
    db: x.db, gate: (u) => { log.push("fetch"); return Promise.resolve({ text: "text", title: "T", mediaType: "text/html", provenance: { via: "search-gate", origin_url: u, final_url: u, redirects: [], http_status: 200, label: "clean" } }); },
    extract: () => { log.push("read"); return Promise.resolve({ markdown: "x", title: "T" }); },
    readPayload: () => Promise.resolve({ filename: "a.pdf", bytes: new TextEncoder().encode("%PDF-1.4 ") }), dropPayload: () => Promise.resolve(),
    ingest: async (o) => { log.push("share"); await o.onShared?.(x.db, "S1"); x.w.active.add("S1"); return { sourceId: "S1", chunkCount: 1, wasDuplicate: false }; },
    reg: new RegistryReader(x.db), scorer, log: () => {},
    fileScorer: { score: async () => { const v = await scorer.score({} as never); return { available: v.available, value: v.value, floor: v.floor, version: "file-score v1.1", screen: "clean", signals: [], reason_judged: "none" } as never; } },
    target: {
      check: () => { log.push("check"); return Promise.resolve(); },
      hold: () => { log.push("hold"); return Promise.resolve("H1"); },
      attach: (_r, id) => { log.push(`attach ${id}`); return Promise.resolve(); },
      ...target,
    },
    ...more,
  } as BatchRunDeps;
  return runBatchJob(d, "J1");
}

// the texts of a job whose item is in the shared library, as they are written on it (after_share.ts)
const IN_LIB = {
  notAttached: "it is in the shared library, but adding it to your document or idea did not finish",
  noTarget: "it is in the shared library, but the document or idea it was also to land in is no longer there",
  unknown: "it is in the shared library; whether it was also added to your document or idea is not known",
  withdrawn: "it was shared, and has been removed from the shared library since",
};
const LOST = "The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved.";
const gone = () => Promise.reject(new TargetRefused("gone"));

for (const file of [false, true]) {
  const what = file ? "a file" : "a link", read = file ? "read" : "fetch", to = { refinery_id: null, doc_path: "documents/a/x.md" };
  const again = (x: ReturnType<typeof world>) => { x.w.status = "queued"; x.w.error = null; x.w.log.length = 0; }; // what the Retry route writes

  Deno.test(`after sharing, ${what}: whatever stops the adding, the job says it is in the shared library, and Retry reads, scores and shares nothing again`, async () => {
    const x = world("everyone", to, false, file);
    let n = 0;
    // archived while it was being shared: both checks before the sharing passed
    await run(x, score(0.9), { attach: gone });
    assertEquals([x.w.status, x.w.error, x.w.landed, x.w.decisions], ["failed", IN_LIB.noTarget, [["shared", "S1"]], ["shared"]]);
    assertEquals(x.w.log, ["check", read, "check", "share"]);
    // Retry, the document still away: asked first or not, it must not say that nothing was shared
    again(x);
    await run(x, score(0.1), { check: gone, attach: () => { n++; return gone(); } });
    assertEquals([x.w.status, x.w.error, x.w.log, n], ["failed", IN_LIB.noTarget, [], 1]);
    // Retry with a fault of ours, then with the answer lost
    again(x);
    await run(x, unavailableScorer, { attach: () => Promise.reject(new Error("db: secret detail")) });
    assertEquals([x.w.status, x.w.error, x.w.log], ["failed", IN_LIB.notAttached, []]);
    again(x);
    await run(x, unavailableScorer, { attach: () => Promise.reject(new DbTimeoutError(10_000, null)) });
    assertEquals([x.w.status, x.w.error, x.w.log], ["failed", IN_LIB.unknown, []]);
    // Retry with the document back
    again(x);
    await run(x, unavailableScorer);
    assertEquals([x.w.status, x.w.error, x.w.log, x.w.landed.length], ["done", null, ["attach S1"], 1], "added, and only that");
  });

  Deno.test(`after sharing, ${what}: a source that was withdrawn meanwhile is added to nothing, and the job says that it was removed`, async () => {
    const x = world("everyone", to, false, file);
    await run(x, score(0.9), { attach: gone });
    x.w.active.delete("S1");
    again(x);
    await run(x, score(0.9));
    assertEquals([x.w.status, x.w.error, x.w.log], ["failed", IN_LIB.withdrawn, []], "not read, not scored, not shared again, not added");
    // withdrawn in the moment between the look and the adding: the adding itself refuses
    const y = world("everyone", to, false, file);
    await run(y, score(0.9), { attach: () => Promise.reject(new TargetRefused("withdrawn")) });
    assertEquals([y.w.status, y.w.error], ["failed", IN_LIB.withdrawn]);
  });

  Deno.test(`after sharing, ${what}: the adding is done and the last mark on the job fails: it says that is not known`, async () => {
    const x = world("everyone", to, false, file);
    x.w.breakSql = [/SET status = 'done'/, new Error("boom")];
    await run(x, score(0.9));
    assertEquals([x.w.status, x.w.error, x.w.log.at(-1)], ["failed", IN_LIB.unknown, "attach S1"]);
  });

  Deno.test(`the sharing's own answer is lost, ${what}: applied or not, the job says what is true`, async () => {
    for (const applied of [true, false]) {
      const x = world("everyone", to, false, file);
      const lost = async (o: { onShared?: (t: Db, id: string) => Promise<void> }) => { if (applied) await o.onShared?.(x.db, "S1"); throw new DbTimeoutError(10_000, null); };
      await run(x, score(0.9), {}, { ingest: lost as never });
      assertEquals([x.w.status, x.w.error], ["failed", applied ? IN_LIB.unknown : LOST]);
    }
  });

  Deno.test(`nothing shared yet, ${what}: every stop before the sharing leaves nothing recorded, and says so`, async () => {
    const x = world("everyone", to, false, file);
    await run(x, score(0.9), { check: gone });
    let n = 0;
    const y = world("everyone", to, false, file);
    await run(y, score(0.9), { check: () => (n++ ? gone() : Promise.resolve()) });
    const z = world("everyone", to, false, file);
    await run(z, unavailableScorer);
    const q = world("everyone", to, false, file);
    await run(q, score(0.9), {}, { ingest: () => Promise.reject(new Error("boom")) });
    assertEquals([x, y, z, q].map((v) => [v.w.error, v.w.landed, v.w.held]), [FAIL.noTarget, FAIL.noTarget, FAIL.notScored, FAIL.failed].map((e) => [e, [], []]));
  });

  Deno.test(`kept in a document, ${what}: a database error in the middle of the holding does not claim that nothing was kept`, async () => {
    const x = world("only_me", to, false, file);
    x.w.breakSql = [/SET status = 'held'/, new PostgresError({ severity: "ERROR", code: "40001", message: "x" } as never)];
    await run(x, score(0.9));
    assertEquals([x.w.status, x.w.error, x.w.log.at(-1)], ["failed", LOST, "hold"]);
  });
}

Deno.test("an address that the admission call put back in the library: the place went away meanwhile, and the job says it is in the shared library", async () => {
  const x = world("everyone", { refinery_id: IDEA, doc_path: null });
  x.w.active.add("S7");
  x.w.reopened = "S7";
  await run(x, score(0.9), { attach: gone });
  assertEquals([x.w.status, x.w.error, x.w.landed], ["failed", IN_LIB.noTarget, [["shared", "S7"]]]);
});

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
  assertEquals([half.w.status, half.w.error, half.w.landed], ["failed", IN_LIB.notAttached, [["shared", "S1"]]], "it knows what it shared; no detail in the text");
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

Deno.test("service: the look at a paste and the import plan by one rule; skip_known false asks for the shared library alone, and for Only me for nothing", async () => {
  const asked: unknown[][] = [], wrote: string[] = [];
  const db = { query: (sql: string, a: unknown[]) => {
    if (/INSERT|UPDATE|DELETE/.test(sql)) wrote.push(sql);
    if (/contract_url_key\(\$1\) AS k/.test(sql)) return Promise.resolve([{ k: String(a[0]).replace(/#.*/, "") }]);
    asked.push(a);
    return Promise.resolve(a[2] ? [{ k: "https://x.org/s", kind: "shared", id: "S" }] : [{ k: "https://x.org/s", kind: "shared", id: "S" }, { k: "https://x.org/o", kind: "own", id: "O" }]);
  } } as unknown as Db;
  const svc = importBatchService({ db, maxFileBytes: 1, run: () => { wrote.push("run"); }, insertFileJob: () => Promise.resolve("J") });
  const text = "https://x.org/s\n\nhttps://x.org/o\nhttps://x.org/n\nnope\nhttps://x.org/n#2";
  const look = async (sees: string, skip?: boolean) => (await svc.checkLinks(A, sees, text, undefined, skip)).lines.map((l) => [l.position, l.outcome, l.known, l.repeats, l.reason === null]);
  const rest = [[3, "job", null, null, true], [4, "left_out", null, null, false], [5, "skipped", null, 3, false]];
  assertEquals(await look("only_me"), [[1, "skipped", "shared", null, false], [2, "skipped", "own", null, false], ...rest]);
  assertEquals(asked.map((a) => [a[0], a[2]]), [[A.sub, false], [A.sub, false]], "in the name of the person who asks");
  asked.length = 0;
  assertEquals(await look("everyone", false), [[1, "skipped", "shared", null, false], [2, "job", "own", null, true], ...rest], "the shared library keeps one copy of an address");
  assertEquals(asked.map((a) => a[2]), [true, false]);
  asked.length = 0;
  assertEquals(await look("only_me", false), [[1, "job", "shared", null, true], [2, "job", "own", null, true], ...rest]);
  assertEquals(asked.map((a) => a[2]), [false], "the marks only: nothing is skipped");
  assertEquals(wrote, []);
  for (const [sees, t] of [["", text], ["only_me", "  "], ["only_me", Array(101).fill("x").join("\n")]]) assertEquals((await assertRejects(() => svc.checkLinks(A, sees, t), BatchRefused)).status, 400);
});

Deno.test("attachUserSource: a source that is not in the shared library any more is added to nothing", async () => {
  for (const active of [false, true]) {
    const wrote: string[] = [];
    const db = { query: (s: string) => { if (/INSERT/.test(s)) wrote.push(s); return Promise.resolve(/FROM public\.sources s/.test(s) && !active ? [] : [{ id: IDEA }]); }, tx: (f: (t: Db) => unknown) => f(db as unknown as Db) } as unknown as Db;
    const go = () => attachUserSource(db, IDEA, "5e1d0c00-0000-4000-8000-0000000000a2", { owner: A.sub, by: null });
    if (active) await go(); else await assertRejects(go, SourceWithdrawn);
    assertEquals(wrote.length, active ? 2 : 0);
  }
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

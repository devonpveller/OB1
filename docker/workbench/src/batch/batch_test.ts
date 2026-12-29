// deno test src/batch/ - rwr-import-batch-api, no database and no network beyond a stubbed fetch: the per-line check, the plan (left out /
// skipped / job), the service's who-sees rule and caps, the runner's routing (only me = no gate score, no shared write; everyone = the
// admission gate before any write; a link is reached through the search gate ALONE), the contract document and its user-only rule, the
// multi-file multipart parse, and slot 794's files and compose wiring. The real-database cases are import_batch_integration_test.ts
// (contract-test/run-import-batch-tests.ps1) and batch_db_test.ts (contract-test/run-import-batch-db-unit.ps1).
import { assert, assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1";
import { checkAll, checkLine, LEFT_OUT, MAX_BATCH_LINES, MAX_LINE_CHARS, splitLines } from "./lines.ts";
import { type Existing, planLinks, SKIPPED, totalsOf } from "./plan.ts";
import { BatchRefused, FILE_REASONS, importBatchService, MAX_BATCH_FILES, NO_SUCH_BATCH } from "./service.ts";
import { DbTimeoutError } from "../db/errors.ts";
import { OUTCOME_UNKNOWN_TEXT } from "../db/outcome.ts";
import { type BatchRunDeps, everyoneGate, FAIL, runBatchJob } from "./runner.ts";
import { DECISION_TEXT, unavailableFileScorer } from "./file_score.ts";
import { WHO_SEES_ASK } from "./repo.ts";
import type { Db } from "../contracts/db.ts";
import { RegistryReader } from "../contracts/registry.ts";
import type { AdmissionScorer } from "../contracts/logic/reopen.ts";
import { unavailableScorer } from "../contracts/logic/reopen.ts";
import { createContractApp, openApiDocument } from "../contracts/app.ts";
import { type GatePage, GATE_LOOKUP_REASON, gateClient, GateRefusal, LOOKUP_FAILED_TEXT } from "../fetch-gate/client.ts";
import { USER_ONLY } from "../middleware/identity.ts";
import { capFor, isUploadRoute } from "../middleware/body_limit.ts";
import { parseMultipart } from "../util/multipart_worker.ts";

const docker = new URL("../../../", import.meta.url);
const haveRepo = (() => { try { Deno.statSync(new URL("init-import-batch.sql", docker)); return true; } catch { return false; } })();
const read = (rel: string, base = docker) => Deno.readTextFileSync(new URL(rel, base)).replace(/\r\n/g, "\n");
const A = { sub: "user-a", actor: "user-a", name: "A" };

// the database's contract_url_key, as far as these tests need it: scheme and host lower-cased, no fragment, no trailing slash
const keyOf = (u: string) => {
  const t = u.trim().replace(/#.*$/, "");
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*)(.*)$/.exec(t);
  return (m ? m[1].toLowerCase() + m[2] : t).replace(/\/+$/, "");
};

Deno.test("lines: a blank line is nothing; the rest are numbered from 1", () => {
  assertEquals(splitLines("\n  https://a.example/x \r\n\n\nnot a link\r\n   \n").map((l) => [l.n, l.text]), [[1, "https://a.example/x"], [2, "not a link"]]);
  assertEquals(splitLines(""), []);
  assertEquals(splitLines(undefined as unknown as string), []);
});

Deno.test("lines: what is a link and what is left out, each with its fixed reason", () => {
  const ok = (t: string) => checkLine({ n: 1, text: t });
  assertEquals(ok("https://example.org/a?b=c#d").ok, true);
  assertEquals(ok("HTTP://EXAMPLE.org").ok, true);
  const out = (t: string, reason: string) => assertEquals(ok(t), { n: 1, text: t, ok: false, reason }, t);
  out("not a link", LEFT_OUT.notALink);
  out("example.org/a", LEFT_OUT.notALink);
  out("ftp://example.org/a", LEFT_OUT.notALink);
  out("javascript:alert(1)", LEFT_OUT.notALink);
  out("file:///etc/passwd", LEFT_OUT.notALink);
  out("https://example.org/a https://example.org/b", LEFT_OUT.oneLink);
  out("https://user:pw@example.org/a", LEFT_OUT.password);
  out("https://user@example.org/a", LEFT_OUT.password);
  out("https://example.org/" + "a".repeat(MAX_LINE_CHARS), LEFT_OUT.tooLong);
  assertEquals(MAX_BATCH_LINES, 100);
});

const plan = (block: string, known: Record<string, Existing> = {}) => {
  let n = 0;
  return planLinks(checkAll(block), {
    keyOf: (u) => Promise.resolve(keyOf(u)),
    existing: (keys) => Promise.resolve(new Map(keys.filter((k) => known[k]).map((k) => [k, known[k]] as const))),
    newId: () => `item-${++n}`,
  });
};

Deno.test("acceptance 1: 7 lines with one non-link and one repeat make 5 jobs, 1 left out, 1 skipped", async () => {
  const p = await plan([
    "https://example.org/one", "https://example.org/two", "this is not a link", "https://example.org/three",
    "https://EXAMPLE.org/one/", "https://example.org/four", "https://example.org/five",
  ].join("\n"));
  assertEquals(totalsOf(p), { lines: 7, jobs: 5, left_out: 1, skipped: 1 });
  assertEquals(p.map((i) => i.outcome), ["job", "job", "left_out", "job", "skipped", "job", "job"]);
  const rep = p[4] as { reason: string; existing: Existing };
  assertEquals(rep.reason, SKIPPED.repeated);
  assertEquals(rep.existing, { kind: "batch_item", id: "item-1" }, "the repeat is linked to the first line's item");
  assertEquals((p[2] as { reason: string }).reason, LEFT_OUT.notALink);
});

Deno.test("a page already imported is skipped with the existing copy linked, by whose it is; a blank line is not counted", async () => {
  const p = await plan("https://example.org/a\n\nhttps://example.org/b\nhttps://example.org/c", {
    "https://example.org/a": { kind: "shared", id: "S1" }, "https://example.org/b": { kind: "own", id: "O1" },
  });
  assertEquals(totalsOf(p), { lines: 3, jobs: 1, left_out: 0, skipped: 2 });
  assertEquals((p[0] as { existing: Existing }).existing, { kind: "shared", id: "S1" });
  assertEquals((p[0] as { reason: string }).reason, SKIPPED.shared);
  assertEquals((p[1] as { reason: string }).reason, SKIPPED.own);
  const held = await plan("https://example.org/h", { "https://example.org/h": { kind: "held", id: "H1" } });
  assertEquals((held[0] as { reason: string }).reason, SKIPPED.held);
});

// ── a scripted database: only what the service and the runner ask ──
type Call = { sql: string; args: unknown[] };
function fakeDb(handle: (sql: string, args: unknown[]) => unknown[] | undefined) {
  const calls: Call[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      return Promise.resolve((handle(sql, args) ?? []) as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, calls };
}
const summaryRow = { id: "B1", kind: "links", who_sees: "only_me", created_at: "2026-12-04T00:00:00.000Z", lines: 0, jobs: 0, left_out: 0, skipped: 0, queued: 0, running: 0, landed: 0, failed: 0, cancelled: 0 };

function serviceOver() {
  let j = 0;
  const run: string[][] = [];
  const f = fakeDb((sql, args) => {
    if (/contract_url_key\(\$1\) AS k/.test(sql)) return [{ k: keyOf(String(args[0])) }];
    if (/INSERT INTO public\.import_batches/.test(sql)) return [{ id: "B1" }];
    if (/INSERT INTO public\.import_jobs/.test(sql)) return [{ id: `J${++j}` }];
    if (/WHERE b\.id = \$1::uuid AND b\.owner_sub = \$2/.test(sql)) return [summaryRow];
    return [];
  });
  const svc = importBatchService({
    db: f.db, maxFileBytes: 1000, newId: (() => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`; })(),
    insertFileJob: () => Promise.resolve(`F${++j}`), run: (ids) => run.push(ids),
  });
  return { svc, calls: f.calls, run };
}

Deno.test("service: who_sees is asked, never defaulted; nothing is written without it", async () => {
  const { svc, calls, run } = serviceOver();
  for (const v of [undefined, "", "me", "EVERYONE", null, 1]) {
    const e = await assertRejects(() => svc.startLinks(A, v, "https://example.org/a"), BatchRefused);
    assertEquals([e.status, e.message], [400, WHO_SEES_ASK]);
    const f = await assertRejects(() => svc.startFiles(A, v, [{ name: "a.pdf", bytes: new Uint8Array([1]) }]), BatchRefused);
    assertEquals(f.status, 400);
  }
  assertEquals(calls.length, 0, "no database call was made");
  assertEquals(run.length, 0);
});

Deno.test("service: an empty paste, too many links, too many files are 400 before anything is written", async () => {
  const { svc, calls } = serviceOver();
  for (const t of ["", "   \n \n", undefined, 5]) assertEquals((await assertRejects(() => svc.startLinks(A, "only_me", t), BatchRefused)).status, 400);
  const many = Array.from({ length: MAX_BATCH_LINES + 1 }, (_, i) => `https://example.org/${i}`).join("\n");
  const e = await assertRejects(() => svc.startLinks(A, "only_me", many), BatchRefused);
  assertStringIncludes(e.message, "at most 100");
  const files = Array.from({ length: MAX_BATCH_FILES + 1 }, (_, i) => ({ name: `f${i}.pdf`, bytes: new Uint8Array([1]) }));
  assertEquals((await assertRejects(() => svc.startFiles(A, "only_me", files), BatchRefused)).status, 400);
  assertEquals((await assertRejects(() => svc.startFiles(A, "only_me", []), BatchRefused)).status, 400);
  assertEquals(calls.length, 0);
});

Deno.test("service: a 7-line paste makes 5 job rows for the CALLER, and starts exactly those jobs", async () => {
  const { svc, calls, run } = serviceOver();
  await svc.startLinks(A, "everyone", [
    "https://example.org/one", "https://example.org/two", "this is not a link", "https://example.org/three",
    "https://EXAMPLE.org/one/", "https://example.org/four", "https://example.org/five",
  ].join("\n"));
  const jobs = calls.filter((c) => /INSERT INTO public\.import_jobs/.test(c.sql));
  assertEquals(jobs.length, 5);
  for (const j of jobs) assertEquals([j.args[0], j.args[1]], ["user-a", "user-a"], "owner and actor are the seam's subject");
  assertEquals(run, [["J1", "J2", "J3", "J4", "J5"]]);
  assertEquals(calls.filter((c) => /INSERT INTO public\.import_batch_items/.test(c.sql)).length, 7);
  const batch = calls.find((c) => /INSERT INTO public\.import_batches/.test(c.sql))!;
  assertEquals(batch.args, ["user-a", "user-a", "links", "everyone"]);
  const lookup = calls.find((c) => /library_private_items p WHERE p\.owner_sub = \$1/.test(c.sql))!;
  assertEquals(lookup.args[0], "user-a", "the existing-copy lookup is the caller's: another person's private item is never looked at");
  assert(/WHERE i\.owner_sub = \$1 AND h\.url IS NOT NULL/.test(lookup.sql), "a held source is matched only in the caller's own ideas");
  assert(/FROM public\.library_private_items p WHERE p\.owner_sub = \$1 AND p\.url_key = ANY/.test(lookup.sql), "a private item is matched only when it is the caller's");
});

Deno.test("service: a batch that is not the caller's, or not an id, is 'no such batch'", async () => {
  const f = fakeDb(() => []);
  const svc = importBatchService({ db: f.db, maxFileBytes: 1, insertFileJob: () => Promise.resolve("x"), run: () => {} });
  for (const id of ["nope", "5e1d0c00-0000-4000-8000-0000000000a1", ""]) {
    const e = await assertRejects(() => svc.get({ ...A, sub: "user-b" }, id), BatchRefused);
    assertEquals([e.status, e.message], [404, NO_SUCH_BATCH]);
  }
  const q = f.calls.find((c) => /FROM public\.import_batches b/.test(c.sql))!;
  assertEquals(q.args[1], "user-b", "the read is scoped to the caller's own rows");
  assert(/WHERE b\.id = \$1::uuid AND b\.owner_sub = \$2 GROUP BY/.test(q.sql), "the batch read filters on its owner");
  const list = serviceOver();
  await list.svc.list({ ...A, sub: "user-b" });
  assert(/WHERE b\.owner_sub = \$1 GROUP BY/.test(list.calls.find((c) => /FROM public\.import_batches b/.test(c.sql))!.sql), "the list filters on its owner");
});

Deno.test("service: files are checked one by one: a refused file does not fail the rest", async () => {
  const { svc, calls, run } = serviceOver();
  const pdf = new TextEncoder().encode("%PDF-1.4\nx");
  const html = new TextEncoder().encode("<!doctype html><title>t</title>");
  await svc.startFiles(A, "only_me", [
    { name: "a.pdf", bytes: pdf }, { name: "evil.exe", bytes: new Uint8Array([77, 90, 0]) }, { name: "b.html", bytes: html },
    { name: "huge.pdf", bytes: new Uint8Array(1001).fill(37) }, { name: "../x.pdf", bytes: pdf }, { name: "notes.txt", bytes: new TextEncoder().encode("plain") },
  ]);
  assertEquals(run.length, 1);
  assertEquals(run[0].length, 2, "the two good files became jobs");
  const left = calls.filter((c) => /INSERT INTO public\.import_batch_items.*'left_out'/s.test(c.sql)).map((c) => [c.args[1], c.args[2], c.args[3]]);
  assertEquals(left, [[2, "evil.exe", FILE_REASONS.type], [4, "huge.pdf", FILE_REASONS.big(1000)], [5, "(unnamed file)", FILE_REASONS.name], [6, "notes.txt", FILE_REASONS.type]]);
});

// ── the runner ──
const page = (url: string): GatePage => ({
  text: `clean text of ${url}`, title: "A page", mediaType: "text/html",
  provenance: { via: "search-gate", origin_url: url, final_url: url, redirects: [], http_status: 200, label: "clean" },
});
interface World {
  job: { status: string; error: string | null };
  tombstone: boolean;
  calls: Call[];
  privateRows: unknown[][];
  landed: unknown[][];
  decisions: unknown[][];
  otherOwnerMatch: boolean;
}
type Row = { who_sees: "only_me" | "everyone"; url: string | null; filename: string | null };
function world(row: Row, tombstone = false): World & { db: Db } {
  const w: World = { job: { status: "queued", error: null }, tombstone, calls: [], privateRows: [], landed: [], decisions: [], otherOwnerMatch: false };
  const f = fakeDb((sql, args) => {
    w.calls.push({ sql, args });
    if (/FROM public\.import_jobs j JOIN public\.import_batch_items i/.test(sql)) {
      return [{ job_id: "J1", status: w.job.status, url: row.url, filename: row.filename, owner_sub: "user-a", batch_id: "B1", who_sees: row.who_sees, item_id: "I1" }];
    }
    if (/UPDATE public\.import_jobs SET status = \$2 WHERE id = \$1::uuid AND status = ANY/.test(sql)) {
      if ((args[2] as string[]).includes(w.job.status)) { w.job.status = String(args[1]); return [{ id: "J1" }]; }
      return [];
    }
    if (/SET status = 'failed'/.test(sql)) {
      // the guard of the real statement: never over a cancelled job, and (rw-db-query-timeout, review 1) never over one that landed ('done')
      const keep = w.job.status === "cancelled" || (/NOT IN \('cancelled', 'done', 'held'\)/.test(sql) && w.job.status === "done");
      if (!keep) { w.job.status = "failed"; w.job.error = String(args[1]); }
      return [];
    }
    if (/contract_registry_view/.test(sql)) return [{ registry: "admission_paths", key: "intake", version: 1, label: "intake", definition: {}, retired_at: null, superseded_by: null }];
    if (/contract_tombstone_for/.test(sql)) return w.tombstone ? [{ id: "T1", reason_type: "x", eraser_kind: "user", url: row.url }] : [];
    if (/contract_url_key\(\$1\) AS k/.test(sql)) return [{ k: keyOf(String(args[0])) }];
    if (/INSERT INTO public\.library_private_items/.test(sql)) { w.privateRows.push(args); return [{ id: "P1" }]; }
    if (/UPDATE public\.import_batch_items SET landed_kind/.test(sql)) { w.landed.push(args); return []; }
    if (/UPDATE public\.import_batch_items SET decision/.test(sql)) { w.decisions.push(args); return []; }
    if (/library_text_matches_other_owner/.test(sql)) return [{ m: w.otherOwnerMatch }];
    if (/SET status = 'done'/.test(sql)) { w.job.status = "done"; return []; }
    return [];
  });
  return Object.assign(w, { db: f.db });
}
function deps(w: { db: Db }, over: Partial<BatchRunDeps> = {}, score: AdmissionScorer = unavailableScorer) {
  const fetched: string[] = [], ingested: string[] = [], scored: string[] = [];
  const d: BatchRunDeps = {
    db: w.db, gate: (u) => { fetched.push(u); return Promise.resolve(page(u)); },
    extract: () => Promise.resolve({ markdown: "# extracted", title: "T" }),
    readPayload: () => Promise.resolve({ filename: "a.pdf", bytes: new TextEncoder().encode("%PDF-1.4 x") }),
    dropPayload: () => Promise.resolve(),
    ingest: async (o) => { ingested.push(o.url ?? o.title); await o.onShared?.(w.db, "S1"); return { sourceId: "S1", chunkCount: 1, wasDuplicate: false }; },
    reg: new RegistryReader(w.db), scorer: { score: (i) => { scored.push(i.url); return score.score(i); } }, fileScorer: unavailableFileScorer, log: () => {}, ...over,
  };
  return { d, fetched, ingested, scored };
}
const clears: AdmissionScorer = { score: () => Promise.resolve({ available: true, value: 0.9, floor: 0.5, version: "v", reason: "" }) };
const misses: AdmissionScorer = { score: () => Promise.resolve({ available: true, value: 0.2, floor: 0.5, version: "v", reason: "" }) };

Deno.test("runner, only me: kept for its owner, never scored, never written to a shared table; the link went to the gate", async () => {
  const w = world({ who_sees: "only_me", url: "https://example.org/a", filename: null });
  const { d, fetched, ingested, scored } = deps(w, {}, clears);
  await runBatchJob(d, "J1");
  assertEquals(fetched, ["https://example.org/a"]);
  assertEquals([ingested.length, scored.length], [0, 0], "no shared write and no admission score for an only-me item");
  assertEquals(w.job.status, "done");
  assertEquals(w.privateRows.length, 1);
  assertEquals(w.privateRows[0][0], "user-a", "the item's owner is the job's owner");
  assertEquals(w.landed[0][1], "own_private");
  const sql = w.calls.map((c) => c.sql).join("\n");
  assert(!/INSERT INTO public\.(sources|source_chunks|held_sources|thoughts)\b/.test(sql));
});

Deno.test("runner, everyone: a link under the floor is KEPT as Only me with its score (not refused); one that clears lands shared", async () => {
  const w1 = world({ who_sees: "everyone", url: "https://example.org/low", filename: null });
  const r1 = deps(w1, {}, misses);
  await runBatchJob(r1.d, "J1");
  assertEquals([w1.job.status, w1.job.error], ["done", null]);
  assertEquals([r1.ingested.length, w1.privateRows.length], [0, 1], "nothing shared; kept for its owner");
  assertEquals(w1.landed[0].slice(1, 2), ["own_private"]);
  assertEquals(w1.decisions[0].slice(1, 6), ["kept_private", "kept_private", 0.2, 0.5, "v"]);
  const w2 = world({ who_sees: "everyone", url: "https://example.org/high", filename: null });
  const r2 = deps(w2, {}, clears);
  await runBatchJob(r2.d, "J1");
  assertEquals([w2.job.status, r2.ingested], ["done", ["https://example.org/high"]]);
  assertEquals(w2.landed[0].slice(1), ["shared", "S1"]);
  assertEquals(w2.decisions[0].slice(1, 3), ["shared", "cleared"]);
  // a gate that cannot answer: nothing is kept or shared on a guess
  const w3 = world({ who_sees: "everyone", url: "https://example.org/x", filename: null });
  const r3 = deps(w3, {}, unavailableScorer);
  await runBatchJob(r3.d, "J1");
  assertEquals([w3.job.status, w3.job.error], ["failed", FAIL.notScored]);
  assertEquals([r3.ingested.length, w3.privateRows.length], [0, 0]);
});

Deno.test("runner: a tombstoned address is refused for only me, and nothing is kept", async () => {
  const w = world({ who_sees: "only_me", url: "https://example.org/gone", filename: null }, true);
  await runBatchJob(deps(w).d, "J1");
  assertEquals([w.job.status, w.job.error], ["failed", FAIL.tombstoned]);
  assertEquals(w.privateRows.length, 0);
});

Deno.test("runner: the search gate's refusal text is the job's reason, unchanged; any other error is a fixed text", async () => {
  const reason = "refused: the URL is not an allowed target (scheme, credentials, port, internal name or non-public address)";
  const w = world({ who_sees: "only_me", url: "http://10.0.0.1/", filename: null });
  await runBatchJob(deps(w, { gate: () => Promise.reject(new GateRefusal("refused", reason, null)) }).d, "J1");
  assertEquals([w.job.status, w.job.error], ["failed", reason]);
  const w2 = world({ who_sees: "only_me", url: "https://example.org/a", filename: null });
  await runBatchJob(deps(w2, { gate: () => Promise.reject(new Error("ECONNRESET to 10.1.2.3:5432 password=hunter2")) }).d, "J1");
  assertEquals([w2.job.status, w2.job.error], ["failed", FAIL.failed]);
  assert(!String(w2.job.error).includes("hunter2"), "another service's words never reach the row");
});

Deno.test("runner (rw-link-lookup-repair): the gate's 'name could not be looked up' is the job's own words, not the gate's text and not a verdict on the page", async () => {
  const w = world({ who_sees: "only_me", url: "https://example.org/a", filename: null });
  await runBatchJob(deps(w, { gate: () => Promise.reject(new GateRefusal("error", GATE_LOOKUP_REASON, null)) }).d, "J1");
  assertEquals([w.job.status, w.job.error], ["failed", LOOKUP_FAILED_TEXT]);
  assertEquals(w.privateRows.length, 0, "nothing kept");
});

Deno.test("runner: a job cancelled while queued is not run; a cancel that lands while fetching stops it before it writes", async () => {
  const w = world({ who_sees: "only_me", url: "https://example.org/a", filename: null });
  w.job.status = "cancelled";
  const r = deps(w);
  await runBatchJob(r.d, "J1");
  assertEquals([r.fetched.length, w.job.status], [0, "cancelled"]);
  const w2 = world({ who_sees: "only_me", url: "https://example.org/a", filename: null });
  const r2 = deps(w2, { gate: (u) => { w2.job.status = "cancelled"; return Promise.resolve(page(u)); } });
  await runBatchJob(r2.d, "J1");
  assertEquals(w2.job.status, "cancelled");
  assertEquals(w2.privateRows.length, 0);
});

Deno.test("runner, a file: type checked again, extracted, then kept by who sees it; an unreadable one fails alone", async () => {
  const w = world({ who_sees: "only_me", url: null, filename: "a.pdf" });
  const r = deps(w);
  await runBatchJob(r.d, "J1");
  assertEquals([w.job.status, r.fetched.length, w.privateRows.length], ["done", 0, 1]);
  const w2 = world({ who_sees: "only_me", url: null, filename: "a.pdf" });
  await runBatchJob(deps(w2, { extract: () => Promise.reject(new Error("boom")) }).d, "J1");
  assertEquals([w2.job.status, w2.job.error], ["failed", FAIL.unreadable]);
  const w3 = world({ who_sees: "only_me", url: null, filename: "x.exe" });
  await runBatchJob(deps(w3, { readPayload: () => Promise.resolve({ filename: "x.exe", bytes: new Uint8Array([77, 90]) }) }).d, "J1");
  assertEquals([w3.job.status, w3.job.error], ["failed", FAIL.type]);
});

Deno.test("everyoneGate (a link): no score or no floor refuses, a miss keeps it private, a score at the floor clears", async () => {
  const w = world({ who_sees: "everyone", url: "https://e.example/a", filename: null });
  const dd = (s: AdmissionScorer) => ({ db: w.db, reg: new RegistryReader(w.db), scorer: s, fileScorer: unavailableFileScorer });
  const cand = { url: "https://e.example/a", title: "t", content: "c", content_type: "web_article" };
  assertEquals(await everyoneGate(dd(unavailableScorer), cand), { admit: false, keep: false, reason: FAIL.notScored });
  assertEquals(await everyoneGate(dd({ score: () => Promise.resolve({ available: true, value: null, floor: 0.5, version: "v", reason: "" }) }), cand), { admit: false, keep: false, reason: FAIL.notScored });
  assertEquals(await everyoneGate(dd({ score: () => Promise.resolve({ available: true, value: Infinity, floor: 0.5, version: "v", reason: "" }) }), cand), { admit: false, keep: false, reason: FAIL.notScored });
  const miss = await everyoneGate(dd(misses), cand);
  assertEquals([miss.admit, miss.keep, (miss as { reason: string }).reason], [false, true, DECISION_TEXT.kept_private]);
  const hit = await everyoneGate(dd({ score: () => Promise.resolve({ available: true, value: 0.5, floor: 0.5, version: "v", reason: "" }) }), cand);
  assertEquals([hit.admit, hit.keep], [true, undefined]);
});

// ── acceptance 4: every link goes through the search gate; a fetch that goes anywhere else fails this test ──
Deno.test("acceptance 4: every user link is fetched through the search gate ALONE (a direct fetch fails this test)", async () => {
  const links = ["https://target.example/a", "http://other.example/b?x=1", "https://third.example/c"];
  const gateBase = "http://gate.test";
  const seen: { url: string; body: string }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    seen.push({ url, body: String(init?.body ?? "") });
    const asked = JSON.parse(String(init?.body ?? "{}")).url as string;
    return Promise.resolve(new Response(JSON.stringify({
      status: "ok", url: asked, final_url: asked, redirects: [], http_status: 200, content_type: "text/html", text: "clean", fenced: "x", label: "clean", title: "T",
    }), { status: 200, headers: { "content-type": "application/json" } }));
  }) as typeof fetch;
  try {
    const env: Record<string, string> = { WORKBENCH_GATE_URL: gateBase, WORKBENCH_GATE_KEY: "k".repeat(40) };
    const gate = gateClient((k) => env[k]);
    for (const u of links) {
      const w = world({ who_sees: "only_me", url: u, filename: null });
      await runBatchJob(deps(w, { gate }).d, "J1");
      assertEquals(w.job.status, "done", u);
    }
  } finally {
    globalThis.fetch = real;
  }
  assertEquals(seen.length, links.length, "one request to the gate for each link and nothing else");
  for (const s of seen) assertEquals(s.url, `${gateBase}/v1/fetch`, `a fetch went somewhere other than the gate: ${s.url}`);
  assertEquals(seen.map((s) => JSON.parse(s.body).url), links);
});

Deno.test("acceptance 4 (static): the batch code has no fetch of its own, no research-service fetch, no raw socket", () => {
  const dir = new URL("./", import.meta.url);
  const files = [...Deno.readDirSync(dir)].filter((e) => e.isFile && e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")).map((e) => e.name);
  assert(files.length >= 5);
  for (const f of files) {
    const src = Deno.readTextFileSync(new URL(f, dir)).split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
    assert(!/\bfetch\s*\(/.test(src), `${f} calls fetch(`);
    assert(!/Deno\.(connect|connectTls)|WebSocket|XMLHttpRequest|new Worker/.test(src), `${f} opens its own connection`);
    assert(!/research_fetch|researchIntakeFetch|IntakeFetch|FETCH_PROXY_URL|RESEARCH_URL/.test(src), `${f} reaches the research service's fetch`);
  }
  assertStringIncludes(Deno.readTextFileSync(new URL("runner.ts", dir)), "deps.gate(row.url)");
});

// ── the contract document, the user-only rule, the multipart parse ──
const noDb: Db = { query: () => Promise.reject(new Error("no db")), tx: () => Promise.reject(new Error("no db")) };
Deno.test("the contract documents the five batch routes, with no MCP tool; they are user-only", () => {
  const app = createContractApp({ db: noDb, registry: new RegistryReader(noDb), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")), chunk: () => [], mountsRoot: "/mounts", streamPollMs: 1, log: () => {} });
  const doc = openApiDocument(app) as unknown as { paths: Record<string, Record<string, Record<string, unknown>>> };
  const want: [string, string, string][] = [
    ["/workbench/intake/batch", "post", "startImportBatch"], ["/workbench/intake/batch/files", "post", "startImportBatchFiles"],
    ["/workbench/intake/batches", "get", "listImportBatches"], ["/workbench/intake/batches/{id}", "get", "importBatch"],
    ["/workbench/intake/batches/{id}/items/{position}/rescore", "post", "rescoreImportBatchItem"],
  ];
  for (const [p, m, id] of want) {
    const o = doc.paths[p]?.[m];
    assert(o, `${m} ${p} is not documented`);
    assertEquals(o.operationId, id);
    assertEquals(o["x-mcp-tool"], undefined, "a batch has no MCP tool");
    assert(USER_ONLY.test(p.replace("{id}", "5e1d0c00-0000-4000-8000-0000000000a1")), `${p} is not user-only`);
  }
  assert(!USER_ONLY.test("/workbench/intake/add") && !USER_ONLY.test("/workbench/intake/jobs"), "the intake's own routes keep their rule");
  const body = (doc.paths["/workbench/intake/batch/files"].post.requestBody as { content: Record<string, unknown> }).content;
  assertEquals(Object.keys(body), ["multipart/form-data"]);
});

Deno.test("the files route is an upload route (32 MiB cap) and no other batch route is", () => {
  assert(isUploadRoute("/workbench/intake/batch/files"));
  assert(!isUploadRoute("/workbench/intake/batch") && !isUploadRoute("/workbench/intake/batches"));
  assertEquals(capFor("/workbench/intake/batch/files", "multipart/form-data; boundary=x", "POST"), 32 * 1024 * 1024);
  assertEquals(capFor("/workbench/intake/batch", "application/json", "POST"), 4 * 1024 * 1024);
});

Deno.test("multipart: every part named files comes back in order; file is unchanged; other names keep no bytes", async () => {
  const fd = new FormData();
  fd.append("who_sees", "only_me");
  fd.append("files", new File(["%PDF-1.4 one"], "one.pdf", { type: "application/pdf" }));
  fd.append("files", new File(["<html>two"], "two.html", { type: "text/html" }));
  fd.append("other", new File(["ignored"], "other.bin"));
  fd.append("files", new File(["%PDF-1.4 three"], "three.pdf"));
  const req = new Request("http://x.invalid/", { method: "POST", body: fd });
  const r = await parseMultipart(req.headers.get("content-type")!, await req.arrayBuffer());
  assertEquals(r.entries, [["who_sees", "only_me"]]);
  assertEquals(r.file, null);
  assertEquals((r.files ?? []).map((f) => f.name), ["one.pdf", "two.html", "three.pdf"]);
  assertEquals(new TextDecoder().decode((r.files ?? [])[2].buf), "%PDF-1.4 three");
});

// ── slot 794 ──
Deno.test("slot 794: mounted once, after 480, 610 and 360, with its revert and check; the revert drops what the init adds", { ignore: !haveRepo }, () => {
  const compose = read("docker-compose.yml");
  const mounts = [...compose.matchAll(/\.\/(init-[a-z0-9-]+\.sql):\/docker-entrypoint-initdb\.d\/(\d{3})-/g)].map((m) => [m[1], m[2]]);
  assertEquals(mounts.filter((m) => m[1] === "794"), [["init-import-batch.sql", "794"]], "only this file takes slot 794");
  const nums = (f: string) => Number(mounts.find((m) => m[0] === f)![1]);
  assert(nums("init-import-batch.sql") > nums("init-owner-private-view.sql") && nums("init-import-batch.sql") > nums("init-upload-sessions.sql") && nums("init-import-batch.sql") > nums("init-intake-queue.sql"));
  const init = read("init-import-batch.sql"), revert = read("revert-import-batch.sql"), check = read("check-import-batch.sql");
  for (const t of [...init.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((m) => m[1])) {
    assertStringIncludes(revert, `DROP TABLE IF EXISTS public.${t}`);
    assertStringIncludes(check, t);
  }
  assertStringIncludes(revert, "DROP COLUMN IF EXISTS batch_id");
  // the revert restores slot 360's exact rule
  const rule = "CHECK (mode <> 'add' OR ((refinery_id IS NOT NULL) <> (doc_path IS NOT NULL)))";
  assertStringIncludes(revert, rule);
  assertStringIncludes(read("init-intake-queue.sql"), rule);
  assert(!/DROP TABLE|TRUNCATE|DELETE FROM/i.test(init), "the forward file deletes nothing");
  assert(/FORCE ROW LEVEL SECURITY/.test(init) && /TO ob_workbench/.test(init));
  assert(!/GRANT[^;]*\b(service_role|anon|PUBLIC)\b/.test(init.replace(/REVOKE[^;]*;/g, "")), "no grant to another role");
});

Deno.test("the intake add pipeline hands a batch job on to the batch runner (a retry never runs the refinery add)", async () => {
  const { runAdd } = await import("../intake/pipeline.ts");
  const calls: string[] = [];
  const f = fakeDb((sql) => {
    calls.push(sql);
    if (/FROM public\.import_jobs j WHERE j\.id = \$1 AND j\.mode = 'add' AND \(j\.batch_id IS NOT NULL OR EXISTS/.test(sql.replace(/\s+/g, ' '))) return [{ "?column?": 1 }];
    return [];
  });
  const ran: string[] = [];
  await runAdd({ db: f.db, rdeps: {} as never, fetch: null, extract: () => Promise.reject(new Error("no")), runBatchJob: (id) => { ran.push(id); return Promise.resolve(); } }, "J9");
  assertEquals(ran, ["J9"]);
  assertEquals(calls.length, 1, "nothing of the refinery add ran: the one query is the batch check");
  // a job that is not a batch job keeps the refinery add
  const g = fakeDb(() => []);
  await runAdd({ db: g.db, rdeps: {} as never, fetch: null, extract: () => Promise.reject(new Error("no")), runBatchJob: (id) => { ran.push(id); return Promise.resolve(); } }, "J8");
  assertEquals(ran, ["J9"]);
  assert(g.calls.length >= 2, "an ordinary add reads its own job");
});

// rw-db-query-timeout (review 1, follow-up 1): a write whose answer never came may have been applied
Deno.test("runner, everyone: an ingest the database did not answer is NOT 'could not be added': it says the outcome is unknown; a plain failure still says it", async () => {
  const w = world({ who_sees: "everyone", url: "https://example.org/high", filename: null });
  const r = deps(w, { ingest: () => Promise.reject(new DbTimeoutError(10_000, null)) }, clears);
  await runBatchJob(r.d, "J1");
  assertEquals([w.job.status, w.job.error], ["failed", OUTCOME_UNKNOWN_TEXT]);
  const w2 = world({ who_sees: "everyone", url: "https://example.org/high", filename: null });
  const r2 = deps(w2, { ingest: () => Promise.reject(new Error("boom")) }, clears);
  await runBatchJob(r2.d, "J1");
  assertEquals([w2.job.status, w2.job.error], ["failed", FAIL.failed]);
});

Deno.test("runner, everyone: a job that LANDED ('done', the COMMIT was applied) is never turned into 'failed' by the error that followed", async () => {
  const w = world({ who_sees: "everyone", url: "https://example.org/high", filename: null });
  // the shared write lands (recordShared sets the job 'done') and the COMMIT's answer is lost: the error reaches the runner's catch after the job landed
  const r = deps(w, { ingest: () => { w.job.status = "done"; return Promise.reject(new DbTimeoutError(10_000, null)); } }, clears);
  await runBatchJob(r.d, "J1");
  assertEquals([w.job.status, w.job.error], ["done", null]);
});

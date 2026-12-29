// deno test src/batch/file_score_test.ts - rw-import-file-score (slot 799), no database and no network: the verdict of a file score (fail
// closed on everything it does not trust), the HTTP reader of the research service's door, the runner's file path for "everyone" (cleared /
// kept as Only me / refused, the cross-owner match answered like a miss), the uploader's re-judgement, the decision view, and slot 799's files.
// The real-database two-identity lab is import_batch_integration_test.ts (contract-test/run-import-batch-tests.ps1).
import { assert, assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1";
import { DECISION_TEXT, FACTOR_TEXT, type FileScoreAnswer, type FileScorer, fileVerdict, httpFileScorer, unavailableFileScorer } from "./file_score.ts";
import { type BatchRunDeps, FAIL, runBatchJob } from "./runner.ts";
import { BatchRefused, importBatchService, RESCORE } from "./service.ts";
import { decisionOf, MAX_RESCORES } from "./repo.ts";
import type { Db } from "../contracts/db.ts";
import { RegistryReader } from "../contracts/registry.ts";
import { unavailableScorer } from "../contracts/logic/reopen.ts";

const docker = new URL("../../../", import.meta.url);
const haveRepo = (() => { try { Deno.statSync(new URL("init-file-score.sql", docker)); return true; } catch { return false; } })();
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, docker)).replace(/\r\n/g, "\n");
const A = { sub: "user-a", actor: "user-a", name: "A" };

const sig = [{ term: "readable" as const, label: FACTOR_TEXT.readable, value: 0.9, weight: 0.3 }];
const ans = (o: Partial<FileScoreAnswer> = {}): FileScoreAnswer => ({
  available: true, value: 0.8, floor: 0.6, version: "file-score v7.1", screen: "clean", signals: sig, reason_judged: "none", ...o,
});
const scorerOf = (a: FileScoreAnswer | (() => Promise<FileScoreAnswer>), seen: unknown[] = []): FileScorer => ({
  score: (i) => { seen.push(i); return typeof a === "function" ? a() : Promise.resolve(a); },
});

Deno.test("fileVerdict: only a clean, available, finite, known-version score over its floor clears; everything else fails closed", () => {
  assertEquals(fileVerdict(ans()).kind, "clear");
  assertEquals(fileVerdict(ans({ value: 0.6 })).kind, "clear", "a score at the floor clears");
  assertEquals(fileVerdict(ans({ value: 0.59 })).kind, "kept_private");
  for (const bad of [
    ans({ available: false }), ans({ value: null }), ans({ floor: null }), ans({ value: NaN }), ans({ floor: Infinity }), ans({ value: -Infinity }),
    ans({ version: null }), ans({ version: "d15 weights v1 paper x" }), ans({ version: "file-score v9" }), ans({ version: "" }),
    ans({ screen: "error" }), ans({ screen: "" }), ans({ screen: "CLEAN" }), ans({ screen: "unknown" }),
  ]) assertEquals(fileVerdict(bad).kind, "not_scored", JSON.stringify(bad));
  assertEquals(fileVerdict(ans({ screen: "injection" })).kind, "screen_failed", "an attack is refused even though the score would clear");
});

Deno.test("httpFileScorer: unreachable, a non-ok answer, no body and a bad shape are all 'not available'; the service's words are never passed on", async () => {
  const mk = (f: (u: string, i: RequestInit) => Promise<Response>) => httpFileScorer("http://r.test/", "k", f);
  const input = { title: "t", content: "c", content_type: "pdf" };
  for (const f of [
    () => Promise.reject(new Error("ECONNREFUSED 10.0.0.1 password=hunter2")), () => Promise.resolve(new Response("boom hunter2", { status: 500 })),
    () => Promise.resolve(Response.json({ error: "credibility_gate", detail: "STUB-DETAIL" }, { status: 422 })), () => Promise.resolve(new Response("not json", { status: 200 })),
  ]) {
    const r = await mk(f).score(input);
    assertEquals([r.available, r.value, r.floor, r.version], [false, null, null, null]);
    assertEquals(fileVerdict(r).kind, "not_scored");
    assert(!JSON.stringify(r).includes("hunter2") && !JSON.stringify(r).includes("STUB-DETAIL"));
  }
  let url = "", hdr: HeadersInit | undefined, body = "";
  const r = await mk((u, i) => {
    url = u; hdr = i.headers; body = String(i.body);
    return Promise.resolve(Response.json({
      available: true, value: 0.7, floor: 0.6, version: "file-score v1.1", screen: "clean", reason_judged: "none", reason: "the service's own words",
      signals: [{ term: "readable", value: 0.5, weight: 0.3, text: "ATTACKER SENTENCE" }, { term: "bogus", value: 1, weight: 1 }, { term: "type", value: "x", weight: 1 }],
    }));
  }).score({ ...input, uploader_reason: "why" });
  assertEquals(url, "http://r.test/research/credibility/file-score");
  assertEquals((hdr as Record<string, string>)["x-brain-key"], "k");
  assertEquals(Object.keys(JSON.parse(body)).sort(), ["content", "content_type", "title", "uploader_reason"], "no user, role or flag goes to the scorer");
  assertEquals(r.signals, [{ term: "readable", label: FACTOR_TEXT.readable, value: 0.5, weight: 0.3 }], "labels are the workbench's fixed sentences; unknown or malformed factors are dropped");
});

Deno.test("httpFileScorer: an answer with no `screen` is not clean and one with no `available` is not available", async () => {
  const one = (d: Record<string, unknown>) => httpFileScorer("http://r.test", "k", () => Promise.resolve(Response.json(d))).score({ title: "t", content: "c", content_type: "pdf" });
  const full = { available: true, value: 0.9, floor: 0.6, version: "file-score v1.1", screen: "clean", signals: [] };
  assertEquals(fileVerdict(await one(full)).kind, "clear");
  const noScreen: Record<string, unknown> = { ...full }; delete noScreen.screen;
  assertEquals(fileVerdict(await one(noScreen)).kind, "not_scored");
  const noAvail: Record<string, unknown> = { ...full }; delete noAvail.available;
  assertEquals((await one(noAvail)).available, false);
  assertEquals(fileVerdict(await one(noAvail)).kind, "not_scored");
});

Deno.test("fileVerdict: a version the registry cannot have (v0) is not known", () => {
  for (const v of ["file-score v0.1", "file-score v1.0", "file-score v0.0", "file-score v01.1"]) assertEquals(fileVerdict(ans({ version: v })).kind, "not_scored", v);
  assertEquals(fileVerdict(ans({ version: "file-score v12.3" })).kind, "clear");
});

// ── a scripted database ──
type Call = { sql: string; args: unknown[] };
function fakeDb(handle: (sql: string, args: unknown[]) => unknown[] | undefined) {
  const calls: Call[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => { calls.push({ sql, args }); return Promise.resolve((handle(sql, args) ?? []) as T[]); },
    tx: (fn) => fn(db),
  };
  return { db, calls };
}
const CONTENT = "EXTRACTED-MARKER readable body";
function world(who: "only_me" | "everyone", over: { match?: boolean | "throw" } = {}) {
  const w = { status: "queued", error: null as string | null, calls: [] as Call[], privateRows: [] as unknown[][], decisions: [] as unknown[][], landed: [] as unknown[][], matchArgs: [] as unknown[][], dropped: 0 };
  const f = fakeDb((sql, args) => {
    w.calls.push({ sql, args });
    if (/FROM public\.import_jobs j JOIN public\.import_batch_items i/.test(sql)) return [{ job_id: "J1", status: w.status, url: null, filename: "a.pdf", owner_sub: "user-a", batch_id: "B1", who_sees: who, item_id: "I1" }];
    if (/UPDATE public\.import_jobs SET status = \$2 WHERE id = \$1::uuid AND status = ANY/.test(sql)) { if ((args[2] as string[]).includes(w.status)) { w.status = String(args[1]); return [{ id: "J1" }]; } return []; }
    if (/SET status = 'failed'/.test(sql)) { w.status = "failed"; w.error = String(args[1]); return []; }
    if (/INSERT INTO public\.library_private_items/.test(sql)) { w.privateRows.push(args); return [{ id: "P1" }]; }
    if (/UPDATE public\.import_batch_items SET landed_kind/.test(sql)) { w.landed.push(args); return []; }
    if (/UPDATE public\.import_batch_items SET decision/.test(sql)) { w.decisions.push(args); return []; }
    if (/library_text_matches_other_owner/.test(sql)) { w.matchArgs.push(args); if (over.match === "throw") throw new Error("db down"); return [{ m: over.match === true }]; }
    if (/SET status = 'done'/.test(sql)) { w.status = "done"; return []; }
    return [];
  });
  return Object.assign(w, { db: f.db });
}
function deps(w: { db: Db }, fileScorer: FileScorer, over: Partial<BatchRunDeps> = {}) {
  const ingested: string[] = [];
  const log: string[] = [];
  let dropped = 0;
  const d: BatchRunDeps = {
    db: w.db, gate: () => Promise.reject(new Error("no link here")), extract: () => Promise.resolve({ markdown: CONTENT, title: "T" }),
    readPayload: () => Promise.resolve({ filename: "a.pdf", bytes: new TextEncoder().encode("%PDF-1.4 x") }), dropPayload: () => { dropped++; return Promise.resolve(); },
    ingest: async (o) => { ingested.push(o.title); await o.onShared?.(w.db, "S1"); return { sourceId: "S1", chunkCount: 1, wasDuplicate: false }; },
    reg: new RegistryReader(w.db), scorer: unavailableScorer, fileScorer, log: (m) => log.push(m), ...over,
  };
  return { d, ingested, log, dropped: () => dropped };
}

Deno.test("a file for everyone, clean and over the floor, lands shared with its decision recorded; its payload is dropped", async () => {
  const w = world("everyone"), seen: unknown[] = [];
  const r = deps(w, scorerOf(ans(), seen));
  await runBatchJob(r.d, "J1");
  assertEquals([w.status, r.ingested, w.privateRows.length, r.dropped()], ["done", ["T"], 0, 1]);
  assertEquals(w.landed[0].slice(1), ["shared", "S1"]);
  assertEquals(w.decisions[0].slice(1, 6), ["shared", "cleared", 0.8, 0.6, "file-score v7.1"]);
  assertEquals(seen, [{ title: "T", content: CONTENT, content_type: "pdf" }], "the scorer is given the file's own content and type: no user, role, owner or flag");
});

Deno.test("a file for everyone under the floor is KEPT as Only me, with its score; nothing is shared; the other owners' text is not even asked", async () => {
  const w = world("everyone");
  const r = deps(w, scorerOf(ans({ value: 0.3 })));
  await runBatchJob(r.d, "J1");
  assertEquals([w.status, r.ingested.length, w.privateRows.length], ["done", 0, 1]);
  assertEquals(w.landed[0].slice(1, 2), ["own_private"]);
  assertEquals(w.decisions[0].slice(1, 5), ["kept_private", "kept_private", 0.3, 0.6]);
  assertEquals(w.matchArgs.length, 0, "the cross-owner check runs only for a file that would otherwise be shared");
  assertEquals(w.privateRows[0][0], "user-a");
});

Deno.test("a file whose text another person holds privately gets the SAME answer as a file the safety screen flagged: kept as Only me, one generic sentence, NO score, floor or factors", async () => {
  const flagged = world("everyone"), matched = world("everyone", { match: true }), nomatch = world("everyone", { match: false });
  const rf = deps(flagged, scorerOf(ans({ value: 0.99, screen: "injection" })));
  await runBatchJob(rf.d, "J1");
  const rm = deps(matched, scorerOf(ans()));
  await runBatchJob(rm.d, "J1");
  await runBatchJob(deps(nomatch, scorerOf(ans())).d, "J1");
  assertEquals(matched.matchArgs[0], ["user-a", CONTENT], "the check names the uploader and the text; the database answers one boolean");
  assertEquals([matched.status, matched.error, rm.ingested.length], ["done", null, 0], "not shared, not refused, not skipped-and-linked");
  assertEquals([flagged.status, flagged.error, rf.ingested.length, flagged.privateRows.length], ["done", null, 0, 1], "a flagged file is kept for its owner too");
  // the WHOLE record is identical: the code, and no score, floor, version or factors (the cleared score is never written on a match)
  assertEquals(matched.decisions[0], flagged.decisions[0], "the same decision record, argument for argument");
  assertEquals(matched.decisions[0].slice(1), ["kept_private", "kept_checks", null, null, null, "[]"]);
  assertEquals(matched.landed[0].slice(1, 2), flagged.landed[0].slice(1, 2));
  assertEquals(nomatch.landed[0].slice(1), ["shared", "S1"], "a file that matches nothing is shared on its merits");
  const v = decisionOf({ decision: "kept_private", reason_code: "kept_checks", score_value: null, score_floor: null, score_version: null, factors: [], rescored: 0, promoted_at: null, url_key: null })!;
  assertEquals([v.reason, v.score, v.floor, v.version, v.factors, v.can_rescore], [DECISION_TEXT.kept_checks, null, null, null, [], false]);
});

Deno.test("a file under the floor still shows its score and floor (a different, honest decision: the numbers explain it)", async () => {
  const w = world("everyone");
  await runBatchJob(deps(w, scorerOf(ans({ value: 0.3 }))).d, "J1");
  assertEquals(w.decisions[0].slice(1, 5), ["kept_private", "kept_private", 0.3, 0.6]);
});

Deno.test("fail closed: an unreachable, unavailable, non-finite, floorless, unknown-version or screen-error answer shares and keeps nothing, with ONE fixed reason; the bytes stay for a retry", async () => {
  const cases: Array<[string, FileScorer]> = [
    ["unavailable", unavailableFileScorer], ["rejects", scorerOf(() => Promise.reject(new Error("boom hunter2")))],
    ["not available", scorerOf(ans({ available: false }))], ["nan", scorerOf(ans({ value: NaN }))], ["no floor", scorerOf(ans({ floor: null }))],
    ["unknown version", scorerOf(ans({ version: "something else" }))], ["screen error", scorerOf(ans({ screen: "error" }))],
  ];
  for (const [name, sc] of cases) {
    const w = world("everyone");
    const r = deps(w, sc);
    await runBatchJob(r.d, "J1");
    assertEquals([w.status, w.error, r.ingested.length, w.privateRows.length, r.dropped()], ["failed", FAIL.notScored, 0, 0, 0], name);
    assert(!String(w.error).includes("hunter2"));
  }
});

Deno.test("a database error in the cross-owner check shares nothing (fail closed)", async () => {
  const w = world("everyone", { match: "throw" });
  const r = deps(w, scorerOf(ans()));
  await runBatchJob(r.d, "J1");
  assertEquals([w.status, w.error, r.ingested.length, w.privateRows.length], ["failed", FAIL.failed, 0, 0]);
});

Deno.test("an attack on a reader is never shared even when its score would clear: it is kept as Only me with the generic sentence (operator 2026-12-06)", async () => {
  const w = world("everyone");
  const r = deps(w, scorerOf(ans({ value: 0.99, screen: "injection" })));
  await runBatchJob(r.d, "J1");
  assertEquals([w.status, w.error, r.ingested.length, w.privateRows.length, w.matchArgs.length], ["done", null, 0, 1, 0]);
  assertEquals(w.decisions[0].slice(1), ["kept_private", "kept_checks", null, null, null, "[]"], "no score is written for a flagged file");
});

Deno.test("the Only me path is unchanged: no file score, no cross-owner check, no decision record", async () => {
  const w = world("only_me");
  let asked = 0;
  const r = deps(w, { score: () => { asked++; return Promise.resolve(ans()); } });
  await runBatchJob(r.d, "J1");
  assertEquals([w.status, asked, w.matchArgs.length, w.decisions.length, w.privateRows.length, r.ingested.length], ["done", 0, 0, 0, 1, 0]);
});

Deno.test("an extractor-empty file is not scored and not kept", async () => {
  for (const md of ["", "  \n "]) {
    const w = world("everyone");
    let asked = 0;
    const r = deps(w, { score: () => { asked++; return Promise.resolve(ans()); } }, { extract: () => Promise.resolve({ markdown: md, title: "T" }) });
    await runBatchJob(r.d, "J1");
    assertEquals([w.status, w.error, asked, w.privateRows.length], ["failed", FAIL.unreadable, 0, 0]);
  }
});

// ── the uploader's re-judgement ──
function serviceFor(o: { found?: boolean; verdict?: FileScoreAnswer | "throw"; match?: boolean; eligible?: boolean; ingest?: boolean; lostRace?: boolean } = {}) {
  const calls: Call[] = [];
  const scored: unknown[] = [];
  const ingested: unknown[] = [];
  const rescoreSql = /FROM public\.import_batches b JOIN public\.import_batch_items i ON i\.batch_id = b\.id\s+JOIN public\.library_private_items p/;
  const f = fakeDb((sql, args) => {
    calls.push({ sql, args });
    if (/WHERE b\.id = \$1::uuid AND b\.owner_sub = \$2 GROUP BY/.test(sql)) return o.found === false ? [] : [{ id: "5e1d0c00-0000-4000-8000-0000000000a1", kind: "files", who_sees: "everyone", created_at: "x", lines: 1, jobs: 1, left_out: 0, skipped: 0, queued: 0, running: 0, landed: 1, failed: 0, cancelled: 0 }];
    if (/WHERE i\.batch_id = \$1::uuid ORDER BY/.test(sql)) return [{ position: 1, input: "m.pdf", outcome: "job", reason: null, job_id: "J1", job_status: "done", job_error: null, existing_kind: null, existing_id: null, landed_kind: "own_private", landed_id: "P1", decision: "kept_private", reason_code: "kept_private", score_value: 0.4, score_floor: 0.6, score_version: "file-score v1.1", factors: [], rescored: 0, promoted_at: null, url_key: null }];
    if (rescoreSql.test(sql)) return o.eligible === false ? [] : [{ item_id: "I1", job_id: "J1", private_id: "P1", title: "Manual", content: "the manual text", content_type: "pdf" }];
    if (/library_text_matches_other_owner/.test(sql)) return [{ m: o.match === true }];
    if (/UPDATE public\.import_batch_items SET decision/.test(sql) || /UPDATE public\.import_batch_items SET decision = 'shared'/.test(sql)) return o.lostRace ? [] : [{ id: "I1" }];
    return [];
  });
  const svc = importBatchService({
    db: f.db, maxFileBytes: 1, insertFileJob: () => Promise.resolve("x"), run: () => {},
    fileScorer: o.verdict === "throw" ? scorerOf(() => Promise.reject(new Error("x")), scored) : scorerOf(o.verdict ?? ans({ value: 0.8 }), scored),
    ingest: (m) => { ingested.push(m); return Promise.resolve({ sourceId: "S9", chunkCount: 1, wasDuplicate: false }); },
  });
  return { svc, calls, scored, ingested };
}
const BID = "5e1d0c00-0000-4000-8000-0000000000a1";
const REASON = "manufacturer's operations manual: a primary source";

Deno.test("rescore: the reason must be given (1-1000 chars); foreign or missing is 404; ineligible is 409; nothing scored before those", async () => {
  const s = serviceFor();
  for (const r of [undefined, "", "   ", 5, "x".repeat(1001)]) assertEquals((await assertRejects(() => s.svc.rescore(A, BID, 1, r), BatchRefused)).status, 400);
  assertEquals(s.scored.length, 0);
  const foreign = serviceFor({ found: false });
  assertEquals((await assertRejects(() => foreign.svc.rescore({ ...A, sub: "user-b" }, BID, 1, REASON), BatchRefused)).status, 404);
  assertEquals(foreign.scored.length, 0);
  assertEquals((await assertRejects(() => serviceFor().svc.rescore(A, "nope", 1, REASON), BatchRefused)).status, 404);
  const inel = serviceFor({ eligible: false });
  const e = await assertRejects(() => inel.svc.rescore(A, BID, 1, REASON), BatchRefused);
  assertEquals([e.status, e.message], [409, RESCORE.none]);
  assertEquals((await assertRejects(() => inel.svc.rescore(A, BID, 7, REASON), BatchRefused)).status, 404, "no such item looks like no such batch");
  const q = inel.calls.find((c) => /JOIN public\.library_private_items p/.test(c.sql))!;
  assert(/b\.owner_sub = \$2/.test(q.sql) && /p\.owner_sub = b\.owner_sub/.test(q.sql) && /i\.url_key IS NULL/.test(q.sql), "the read is the caller's, a file, and its private copy is the owner's");
  assert(new RegExp("i\\.rescored < " + MAX_RESCORES + "(?!\\d)").test(q.sql) && /promoted_at IS NULL/.test(q.sql));
});

Deno.test("rescore: the scorer is given the file AND the reason; a score over the floor promotes it (shared, with the marker); the owner never changes", async () => {
  const s = serviceFor({ verdict: ans({ value: 0.8, reason_judged: "supported" }) });
  const item = await s.svc.rescore(A, BID, 1, `  ${REASON}  `);
  assertEquals(s.scored, [{ title: "Manual", content: "the manual text", content_type: "pdf", uploader_reason: REASON }]);
  assertEquals(s.ingested.length, 1);
  assertEquals((s.ingested[0] as { url: null }).url, null);
  const up = s.calls.find((c) => /decision = 'shared'/.test(c.sql))!;
  assertEquals([up.args[0], up.args[5]], ["I1", REASON]);
  assert(/promoted_at = now\(\)/.test(up.sql) && /landed_kind = 'shared'/.test(up.sql));
  assert(s.calls.some((c) => /UPDATE public\.library_private_items SET promoted_source_id/.test(c.sql)));
  assertEquals(item.position, 1);
  assertEquals(item.decision?.outcome, "kept_private", "the answer carries the item's decision for its owner");
});

Deno.test("rescore: a score still under the floor, a screen failure, an unscorable answer and a cross-owner match each leave it private; only the first two cost nothing extra", async () => {
  const under = serviceFor({ verdict: ans({ value: 0.5 }) });
  await under.svc.rescore(A, BID, 1, REASON);
  assertEquals(under.ingested.length, 0);
  assert(under.calls.some((c) => /rescored = rescored \+ 1/.test(c.sql) && /decision = 'kept_private'/.test(c.sql)), "the new score and the try used are recorded");
  assertEquals(under.calls.find((c) => /rescored = rescored \+ 1/.test(c.sql))!.args.slice(1, 5), [0.5, 0.6, "file-score v7.1", JSON.stringify(sig)], "a score under the floor keeps its numbers");
  for (const mk of [() => serviceFor({ verdict: ans({ value: 0.9 }), match: true }), () => serviceFor({ verdict: ans({ screen: "injection" }) })]) {
    const x = mk();
    const item = await x.svc.rescore(A, BID, 1, REASON);
    assertEquals(x.ingested.length, 0, "a text another person holds privately, or a flagged one, is not promoted");
    assert(item.position === 1, "a 200 with the item, not an error");
    const w = x.calls.filter((c) => /UPDATE public\.import_batch_items SET/.test(c.sql));
    assertEquals(w.length, 1);
    assert(/reason_code = 'kept_checks'/.test(w[0].sql) && /score_value = NULL, score_floor = NULL, score_version = NULL/.test(w[0].sql) && /factors = '\[\]'::jsonb/.test(w[0].sql), "no number, no factor is written");
    assertEquals(w[0].args, ["I1", REASON], "only the item and the reason: the cleared score never reaches the statement");
  }
  for (const v of [ans({ available: false }), ans({ version: "x" }), ans({ value: NaN }), "throw" as const]) {
    const s = serviceFor({ verdict: v });
    assertEquals((await assertRejects(() => s.svc.rescore(A, BID, 1, REASON), BatchRefused)).status, 503);
    assertEquals(s.ingested.length, 0);
    assert(!s.calls.some((c) => /SET decision|rescored = rescored/.test(c.sql)), "an unscorable answer changes nothing");
  }
});

Deno.test("rescore: a cross-owner match and a flagged file or reason answer IDENTICALLY (same status, same statement, same arguments), and the item cannot be re-judged again", async () => {
  const match = serviceFor({ verdict: ans({ value: 0.9 }), match: true }), flag = serviceFor({ verdict: ans({ screen: "injection" }) });
  const [im, ifl] = [await match.svc.rescore(A, BID, 1, REASON), await flag.svc.rescore(A, BID, 1, REASON)];
  assertEquals(JSON.stringify(im), JSON.stringify(ifl));
  const sq = (x: { calls: Call[] }) => x.calls.filter((c) => /UPDATE public\.import_batch_items SET/.test(c.sql)).map((c) => [c.sql, c.args]);
  assertEquals(sq(match), sq(flag));
  const sql = sq(match)[0][0] as string;
  assert(/decision = 'kept_private' AND reason_code = 'kept_private' AND promoted_at IS NULL AND rescored < 3(?!\d)/.test(sql), "a kept_checks item is out of any later re-judgement");
});

Deno.test("the try limit is exactly 3 everywhere (a 4th try is refused in SQL and in the CHECK)", () => {
  assertEquals(MAX_RESCORES, 3);
  const repo = Deno.readTextFileSync(new URL("repo.ts", import.meta.url));
  assert(!/rescored < \d/.test(repo), "no literal try limit in repo.ts: it is MAX_RESCORES");
  if (haveRepo) assert(/rescored BETWEEN 0 AND 3(?!\d)/.test(read("init-file-score.sql")), "the table allows 3 and no more");
});

Deno.test("rescore: a promotion that loses the race (the guarded UPDATE changes nothing) writes nothing else and answers 409", async () => {
  const s = serviceFor({ verdict: ans({ value: 0.8 }), lostRace: true });
  assertEquals((await assertRejects(() => s.svc.rescore(A, BID, 1, REASON), BatchRefused)).status, 409);
  assert(!s.calls.some((c) => /UPDATE public\.library_private_items SET promoted/.test(c.sql)), "no promotion marker on the private row");
  assert(!s.calls.some((c) => /UPDATE public\.import_jobs SET source_id/.test(c.sql)), "the job is not pointed at the source");
  const up = s.calls.find((c) => /decision = 'shared'/.test(c.sql))!;
  assert(/decision = 'kept_private' AND reason_code = 'kept_private' AND promoted_at IS NULL AND rescored < 3(?!\d)/.test(up.sql), "the UPDATE is guarded on state, reason code, marker and tries");
});

Deno.test("rescore: without a file scorer or an ingest it is not configured (503), and it scores nothing", async () => {
  const f = fakeDb(() => []);
  const svc = importBatchService({ db: f.db, maxFileBytes: 1, insertFileJob: () => Promise.resolve("x"), run: () => {} });
  assertEquals((await assertRejects(() => svc.rescore(A, BID, 1, REASON), BatchRefused)).status, 503);
});

// ── the decision view ──
Deno.test("the decision view: a double precision column handed back as text is a number in the view", () => {
  const v = decisionOf({ decision: "kept_private", reason_code: "kept_private", score_value: "0.31" as never, score_floor: "0.6" as never, score_version: "v", factors: [], rescored: 0, promoted_at: null, url_key: null })!;
  assertEquals([v.score, v.floor, typeof v.score], [0.31, 0.6, "number"]);
});

Deno.test("the decision view: fixed sentences and the registry's numbers; a file kept private with tries left can be re-judged; nothing else can", () => {
  const row = { decision: "kept_private" as const, reason_code: "kept_private" as const, score_value: 0.3, score_floor: 0.6, score_version: "file-score v1.1", factors: sig, rescored: 0, promoted_at: null, url_key: null, landed_kind: "own_private" as const };
  const v = decisionOf(row)!;
  assertEquals([v.outcome, v.reason, v.score, v.floor, v.can_rescore], ["kept_private", DECISION_TEXT.kept_private, 0.3, 0.6, true]);
  assertEquals(decisionOf({ ...row, url_key: "https://x" })!.can_rescore, false, "a link is scored by its address: no reason can change that");
  assertEquals(decisionOf({ ...row, landed_kind: null })!.can_rescore, false, "kept with a document or an idea: only an item of the library can be judged again");
  assertEquals(decisionOf({ ...row, rescored: MAX_RESCORES })!.can_rescore, false);
  assertEquals(decisionOf({ ...row, promoted_at: "2026-12-05" , decision: "shared", reason_code: "cleared" })!.can_rescore, false);
  assertEquals(decisionOf({ ...row, decision: null, reason_code: null }), null);
  assertEquals(decisionOf({ ...row, reason_code: "made up" as never }), null, "a code outside the fixed set shows nothing");
});

// ── slot 799 ──
Deno.test("slot 799: mounted once after 794; the revert undoes what the init adds; the match is one boolean, SECURITY DEFINER, ob_workbench only", { ignore: !haveRepo }, () => {
  const compose = read("docker-compose.yml");
  const mounts = [...compose.matchAll(/\.\/(init-[a-z0-9-]+\.sql):\/docker-entrypoint-initdb\.d\/(\d{3})-/g)].map((m) => [m[1], m[2]]);
  assertEquals(mounts.filter((m) => m[1] === "799"), [["init-file-score.sql", "799"]], "only this file takes slot 799, once");
  assert(Number(mounts.find((m) => m[0] === "init-import-batch.sql")![1]) < 799);
  const init = read("init-file-score.sql"), revert = read("revert-file-score.sql"), check = read("check-file-score.sql");
  for (const col of [...init.matchAll(/ADD COLUMN IF NOT EXISTS (\w+)/g)].map((m) => m[1])) assertStringIncludes(revert, `DROP COLUMN IF EXISTS ${col}`);
  for (const col of [...init.matchAll(/ADD COLUMN IF NOT EXISTS (\w+)/g)].map((m) => m[1])) assertStringIncludes(check, col);
  assertStringIncludes(revert, "DROP FUNCTION IF EXISTS public.library_text_matches_other_owner");
  assertStringIncludes(revert, "'file_score', 'file_score_floor'");
  assert(!/CREATE TABLE/.test(init), "no new table: columns only");
  assert(!/DROP TABLE|TRUNCATE|DELETE FROM/i.test(init), "the forward file deletes nothing");
  const fn = init.slice(init.indexOf("CREATE OR REPLACE FUNCTION public.library_text_matches_other_owner"), init.indexOf("REVOKE ALL ON FUNCTION public.library_text_matches_other_owner"));
  assert(/RETURNS BOOLEAN/.test(fn) && /SECURITY DEFINER/.test(fn) && /SET search_path = pg_catalog, public/.test(fn));
  assert(/p\.owner_sub <> p_owner/.test(fn) && /i\.owner_sub IS DISTINCT FROM p_owner/.test(fn), "ANOTHER owner's rows only: the caller's own copy is allowed");
  assert(/^\s*SELECT EXISTS/m.test(fn) && !/SELECT\s+(p|h|i)\.(id|owner_sub|content|title)/.test(fn.replace(/SELECT 1 FROM/g, "")), "it returns the EXISTS and nothing of a row");
  assert(/REVOKE ALL ON FUNCTION public\.library_text_matches_other_owner\(TEXT, TEXT, TEXT\) FROM PUBLIC/.test(init));
  assert(/GRANT EXECUTE ON FUNCTION public\.library_text_matches_other_owner\(TEXT, TEXT, TEXT\) TO ob_workbench/.test(init));
  assert(!/GRANT[^;]*\b(service_role|anon|PUBLIC|authenticated)\b/.test(init.replace(/REVOKE[^;]*;/g, "")), "no grant to another role");
  // the registry rows are data: the floor, the weights and the version are not in the code
  assertStringIncludes(init, "'file_score_floor'");
  const rt = Deno.readTextFileSync(new URL("./file_score.ts", import.meta.url));
  assert(!/\b0\.6\b/.test(rt.replace(/\/\/.*$/gm, "")), "the floor is not a constant of the workbench");
  assertStringIncludes(read("check-import-batch.sql"), "library_text_matches_other_owner");
});

Deno.test("the file scorer's address is the existing scorer's (no new service, no direct model call)", () => {
  const app = Deno.readTextFileSync(new URL("../app.ts", import.meta.url));
  assert(/httpFileScorer\(\(Deno\.env\.get\("RESEARCH_FILE_SCORER_URL"\) \|\| Deno\.env\.get\("RESEARCH_SCORER_URL"\)\)!/.test(app), "the file scorer is the D15 scorer's address unless a lab overrides it");
  for (const f of ["file_score.ts", "runner.ts", "service.ts", "repo.ts"]) {
    const src = Deno.readTextFileSync(new URL(f, import.meta.url)).split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
    assert(!/llama-cpp|LITELLM|\/v1\/chat|chat\/completions|OPENAI/i.test(src), `${f} calls a model itself`);
  }
});

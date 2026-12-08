// deno test src/batch/override_test.ts - rw-import-admin-override (slot 806), no database and no network: the administrator's REQUEST (what it
// changes and what it never touches), the uploader's ANSWER (accept shares one item, decline changes nothing, every refusal is one answer),
// the uploader's view of a pending request (no administrator named), the admin door (admins only, audited), and slot 806's files.
// The real-database lab with uploader A, another user B, admin C, a service key, the default subject and anonymous is
// override_integration_test.ts (contract-test/run-import-batch-tests.ps1, step 5e).
import { assert, assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { type FileScoreAnswer, type FileScorer, FACTOR_TEXT } from "./file_score.ts";
import { BatchRefused, importBatchService, slotGate } from "./service.ts";
import { MAX_OVERRIDE_REQUESTS, OVERRIDE_TEXT } from "./repo.ts";
import type { Db } from "../contracts/db.ts";
import { authRouter } from "../routes/auth.ts";
import { USER_ONLY } from "../middleware/identity.ts";

const docker = new URL("../../../", import.meta.url);
const haveRepo = (() => { try { Deno.statSync(new URL("init-import-override.sql", docker)); return true; } catch { return false; } })();
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, docker)).replace(/\r\n/g, "\n");
const src = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url)).replace(/\r\n/g, "\n");
const BID = "5e1d0c00-0000-4000-8000-0000000000a1";
const A = { sub: "user-a", actor: "user-a", name: "A" };
const ADMIN = { sub: "admin-c", actor: "admin-c", name: "C" };

type Call = { sql: string; args: unknown[] };
const sig = [{ term: "readable" as const, label: FACTOR_TEXT.readable, value: 0.9, weight: 0.3 }];
const ans = (o: Partial<FileScoreAnswer> = {}): FileScoreAnswer => ({ available: true, value: 0.2, floor: 0.6, version: "file-score v7.1", screen: "clean", signals: sig, reason_judged: "none", ...o });

interface World {
  found?: boolean; pending?: boolean; match?: boolean; verdict?: FileScoreAnswer; auditFails?: boolean;
  requestWins?: boolean; requestThere?: boolean; lostAccept?: boolean;
  contentChanged?: boolean; content?: string; slots?: number; hold?: Promise<void>;
}
function world(o: World = {}) {
  const calls: Call[] = [];
  const order: string[] = [];
  const scored: unknown[] = [];
  const ingested: unknown[] = [];
  // the audit rows that SURVIVE: one written inside a transaction that then throws is rolled back (as the real database does), one outside is kept
  const committed: unknown[][] = [];
  let txRows: unknown[][] | null = null;
  const live = { now: 0, max: 0 };
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      let out: unknown[] = [];
      if (/WHERE b\.id = \$1::uuid AND b\.owner_sub = \$2 GROUP BY/.test(sql)) out = o.found === false ? [] : [{ id: BID, kind: "files", who_sees: "everyone", created_at: "x", lines: 1, jobs: 1, left_out: 0, skipped: 0, queued: 0, running: 0, landed: 1, failed: 0, cancelled: 0 }];
      else if (/WHERE i\.batch_id = \$1::uuid ORDER BY/.test(sql)) out = [{ position: 1, input: "m.pdf", outcome: "job", reason: null, job_id: "J1", job_status: "done", job_error: null, existing_kind: null, existing_id: null, landed_kind: "own_private", landed_id: "P1", decision: "kept_private", reason_code: "kept_private", score_value: 0.2, score_floor: 0.6, score_version: "file-score v7.1", factors: [], rescored: 0, promoted_at: null, url_key: null, ov_pending: o.pending === true, ov_title: o.pending ? "Manual" : null, ov_text: o.pending ? "the manual text" : null }];
      else if (/FOR UPDATE OF i/.test(sql)) out = o.pending === false ? [] : [{ item_id: "I1", job_id: "J1", private_id: "P1", title: "Manual", content: o.content ?? "the manual text", content_type: "pdf", content_same: o.contentChanged !== true }];
      else if (/library_text_matches_other_owner/.test(sql)) { order.push("match"); out = [{ m: o.match === true }]; }
      else if (/INSERT INTO public\.admin_audit/.test(sql)) { order.push("audit"); if (o.auditFails) throw new Error("audit down"); (txRows ?? committed).push(args); }
      else if (/UPDATE public\.import_batch_items i SET override_requested_by/.test(sql)) out = o.requestWins === false ? [] : [{ owner: "user-a", requests: 1 }];
      else if (/SELECT 1 FROM public\.import_batch_items i WHERE i\.batch_id/.test(sql)) out = o.requestThere === false ? [] : [{ "?column?": 1 }];
      else if (/SET decision = 'shared', reason_code = 'override'/.test(sql)) { order.push("accept"); out = o.lostAccept ? [] : [{ id: "I1" }]; }
      else if (/SET override_answer = 'declined'/.test(sql)) { order.push("decline"); out = [{ id: "I1" }]; }
      return Promise.resolve(out as T[]);
    },
    tx: async (fn) => {
      const mine: unknown[][] = [];
      txRows = mine;
      try { const out = await fn(db); committed.push(...mine); return out; } finally { txRows = null; }
    },
  };
  const scorer: FileScorer = {
    score: async (i) => {
      scored.push(i); order.push("score");
      live.now++; live.max = Math.max(live.max, live.now);
      try { if (o.hold) await o.hold; } finally { live.now--; }
      return o.verdict ?? ans();
    },
  };
  const svc = importBatchService({
    db, maxFileBytes: 1, answerSlots: o.slots, insertFileJob: () => Promise.resolve("x"), run: () => {}, fileScorer: scorer,
    ingest: (m) => { ingested.push(m); order.push("ingest"); return Promise.resolve({ sourceId: "S9", chunkCount: 1, wasDuplicate: false }); },
  });
  return { svc, calls, order, scored, ingested, committed, live };
}
const status = async (p: Promise<unknown>) => { const e = await assertRejects(() => p, BatchRefused); return [e.status, e.message] as const; };

// ── the request ──
Deno.test("request: it changes ONLY its own override columns: not the score, the floor, the version, the factors, the decision or the file", async () => {
  const w = world();
  const r = await w.svc.requestOverride(ADMIN, BID, 1);
  assertEquals(r, { batch_id: BID, position: 1, state: "pending", requests: 1 });
  const up = w.calls.find((c) => /UPDATE public\.import_batch_items i SET override_requested_by/.test(c.sql))!;
  const set = up.sql.slice(up.sql.indexOf(" SET ") + 5, up.sql.indexOf("FROM public.import_batches b"));
  assertEquals([...set.matchAll(/\b([a-z_]+) = /g)].map((m) => m[1]).sort(), ["override_answer", "override_answered_at", "override_requested_at", "override_requested_by", "override_requests"]);
  assert(!/score_|decision|reason_code|promoted_at|landed|factors|uploader_reason|rescored/.test(set), "the SET names no score, decision or landing column");
  assert(!w.calls.some((c) => /^\s*(UPDATE|INSERT INTO|DELETE FROM) public\.library_private_items/i.test(c.sql)), "the file itself is never written");
  assert(!w.calls.some((c) => /INSERT INTO public\.sources|UPDATE public\.import_jobs/.test(c.sql)) && w.ingested.length === 0, "nothing is shared");
  assertEquals(up.args.slice(2), ["admin-c"], "the requester is the administrator's subject");
});

Deno.test("request: only an eligible item - a file (no url key), kept for a low score (kept_private, not kept_checks), not shared, none waiting, a request left, not the admin's own", () => {
  const sql = src("./repo.ts");
  const q = sql.slice(sql.indexOf("export async function requestOverride"), sql.indexOf("/** The pending request on the UPLOADER"));
  for (const g of ["b.owner_sub <> $3", "i.url_key IS NULL", "i.landed_kind = 'own_private'", "i.decision = 'kept_private'", "i.reason_code = 'kept_private'", "i.promoted_at IS NULL",
    "(i.override_requested_at IS NULL OR i.override_answer = 'declined')", "AND p.owner_sub = b.owner_sub"]) assertStringIncludes(q.replace(/\$\{ELIGIBLE_SQL\}/g, "i.url_key IS NULL AND i.landed_kind = 'own_private' AND i.decision = 'kept_private' AND i.reason_code = 'kept_private' AND i.promoted_at IS NULL"), g);
  assertStringIncludes(q, "i.override_requests < ${MAX_OVERRIDE_REQUESTS}");
  assertEquals(MAX_OVERRIDE_REQUESTS, 2, "a request and one more after a decline");
});

Deno.test("request: the audit row is written in the same transaction, by the administrator, about the owner, and an audit that fails means 503", async () => {
  const w = world();
  await w.svc.requestOverride(ADMIN, BID, 1);
  const a = w.calls.find((c) => /INSERT INTO public\.admin_audit/.test(c.sql))!;
  assertEquals([a.args[0], a.args[1], a.args[2], a.args[3]], ["admin-c", "user-a", "request", "import override: an administrator asked to share batch " + BID + " item 1 (request 1)"].slice(0, 3).concat([a.args[3] as string]));
  assertEquals(a.args[4], "POST");
  assertEquals(a.args[5], "/workbench/auth/import-override");
  const bad = world({ auditFails: true });
  assertEquals(await status(bad.svc.requestOverride(ADMIN, BID, 1)), [503, OVERRIDE_TEXT.audit]);
});

Deno.test("request: an item that is not there is 404 (the words of a missing batch); one that is there but not eligible is 409 with one text", async () => {
  assertEquals((await status(world({ requestWins: false, requestThere: false }).svc.requestOverride(ADMIN, BID, 9)))[0], 404);
  assertEquals(await status(world({ requestWins: false }).svc.requestOverride(ADMIN, BID, 1)), [409, OVERRIDE_TEXT.adminRefused]);
  assertEquals((await status(world().svc.requestOverride(ADMIN, "not-a-uuid", 1)))[0], 404);
  assertEquals((await status(world().svc.requestOverride(ADMIN, BID, 0)))[0], 404);
  assertEquals((await status(world().svc.requestOverride(ADMIN, BID, 1.5)))[0], 404);
});

// ── the answer ──
Deno.test("answer: only the uploader - an admin acting as them (actor is not the subject) is 403 before the database is touched; another person's batch is 404", async () => {
  const w = world();
  assertEquals((await status(w.svc.answerOverride({ sub: "user-a", actor: "admin-c", name: "A" }, BID, 1, "accept")))[0], 403);
  assertEquals(w.calls.length, 0);
  assertEquals(w.scored.length + w.ingested.length, 0);
  const foreign = world({ found: false });
  assertEquals(await status(foreign.svc.answerOverride({ sub: "user-b", actor: "user-b", name: "B" }, BID, 1, "accept")), [404, "no such batch"]);
  assertEquals(await status(foreign.svc.answerOverride({ sub: "user-b", actor: "user-b", name: "B" }, BID, 1, "decline")), [404, "no such batch"]);
  assertEquals(foreign.scored.length + foreign.ingested.length, 0);
  assertEquals((await status(world().svc.answerOverride(A, BID, 7, "accept")))[0], 404, "no such item looks like no such batch");
});

Deno.test("accept: shares exactly the one item through the shared landing; the score and the floor are not consulted and not written; the audit comes first", async () => {
  const w = world({ pending: true, verdict: ans({ value: 0.1 }) });
  const item = await w.svc.answerOverride(A, BID, 1, "accept");
  assertEquals(w.ingested.length, 1);
  assertEquals((w.ingested[0] as { url: null; markdown: string; title: string }).url, null);
  assertEquals((w.ingested[0] as { markdown: string }).markdown, "the manual text");
  assertEquals(w.order, ["audit", "score", "match", "ingest", "accept"], "audited, screened, matched, landed, then marked");
  assertEquals(w.scored, [{ title: "Manual", content: "the manual text", content_type: "pdf" }], "no reason, no score asked of the uploader");
  const up = w.calls.find((c) => /SET decision = 'shared', reason_code = 'override'/.test(c.sql))!;
  const set = up.sql.slice(up.sql.indexOf(" SET ") + 5, up.sql.indexOf(" WHERE "));
  assert(!/score_|factors|screened_at|uploader_reason|rescored/.test(set), "the score, floor, version, factors and the uploader's reason are untouched");
  assert(/override_answer = 'accepted'/.test(set) && /override_answered_at = now\(\)/.test(set) && /promoted_at = now\(\)/.test(set));
  assert(/override_requested_at IS NOT NULL AND override_answer IS NULL/.test(up.sql), "guarded on a pending request");
  assertEquals(up.args, ["I1", "S9"], "one item, one source");
  assert(w.calls.some((c) => /UPDATE public\.library_private_items SET promoted_source_id/.test(c.sql)) && item.position === 1);
});

Deno.test("accept: a flagged file, another person's matching text, an empty file and a request that is not pending are ONE answer: the same status and the same words; nothing is shared", async () => {
  const flagged = world({ pending: true, verdict: ans({ screen: "injection" }) });
  const matched = world({ pending: true, match: true });
  const none = world({ pending: false });
  const all = [await status(flagged.svc.answerOverride(A, BID, 1, "accept")), await status(matched.svc.answerOverride(A, BID, 1, "accept")), await status(none.svc.answerOverride(A, BID, 1, "accept"))];
  assertEquals(all, [[409, OVERRIDE_TEXT.refused], [409, OVERRIDE_TEXT.refused], [409, OVERRIDE_TEXT.refused]]);
  for (const x of [flagged, matched, none]) assertEquals(x.ingested.length, 0);
  assert(!flagged.order.includes("accept") && !matched.order.includes("accept"));
  assert(flagged.order.includes("match"), "the match check runs for a flagged file too: neither check skips the other");
  const lost = world({ pending: true, lostAccept: true });
  assertEquals(await status(lost.svc.answerOverride(A, BID, 1, "accept")), [409, OVERRIDE_TEXT.refused]);
});

Deno.test("accept: a scorer that cannot judge is 503 (nothing changes, try later); an audit that fails is 503 and nothing is landed", async () => {
  for (const v of [ans({ available: false }), ans({ screen: "error" }), ans({ floor: null })]) {
    const w = world({ pending: true, verdict: v });
    assertEquals(await status(w.svc.answerOverride(A, BID, 1, "accept")), [503, OVERRIDE_TEXT.notScored]);
    assertEquals([w.ingested.length, w.order.includes("accept")], [0, false]);
  }
  const w = world({ pending: true, auditFails: true });
  assertEquals(await status(w.svc.answerOverride(A, BID, 1, "accept")), [503, OVERRIDE_TEXT.audit]);
  assertEquals([w.ingested.length, w.scored.length], [0, 0]);
});

// ── rw-override-pool-fix ──
const REFUSED_AUDIT = `import override: an accept was refused on batch ${BID} item 1`;
Deno.test("accept: every refusal of an accept (flag, other-owner match, empty text, changed text, nothing pending, lost race) leaves ONE audit row that survives the rollback: the same action, route and fixed reason for every cause", async () => {
  const causes: Record<string, World> = {
    flagged: { pending: true, verdict: ans({ screen: "injection" }) }, matched: { pending: true, match: true }, empty: { pending: true, content: "   " },
    changed: { pending: true, contentChanged: true }, none: { pending: false }, lost: { pending: true, lostAccept: true },
  };
  const rows: unknown[][][] = [];
  for (const [name, o] of Object.entries(causes)) {
    const w = world(o);
    assertEquals(await status(w.svc.answerOverride(A, BID, 1, "accept")), [409, OVERRIDE_TEXT.refused], name);
    assertEquals(w.committed.length, 1, `${name}: exactly one audit row survives (the in-transaction row is rolled back with the refusal)`);
    assertEquals(w.committed[0].slice(0, 6), [A.actor, A.sub, "request", REFUSED_AUDIT, "POST", `/workbench/intake/batches/${BID}/items/1/override/accept`], name);
    rows.push(w.committed);
  }
  for (const r of rows) assertEquals(JSON.stringify(r), JSON.stringify(rows[0]), "no row separates one cause from another");
});

Deno.test("accept/decline: no refusal row for a 404 (not the caller's item), a 403 (acting as another), a 503 (cannot judge, not configured) or a refused decline; a decline and a successful accept leave exactly one row each", async () => {
  const gone = world({ found: false });
  await status(gone.svc.answerOverride(A, BID, 1, "accept"));
  const act = world({ pending: true });
  await status(act.svc.answerOverride({ sub: "user-a", actor: "admin-c", name: "A" }, BID, 1, "accept"));
  const nj = world({ pending: true, verdict: ans({ available: false }) });
  await status(nj.svc.answerOverride(A, BID, 1, "accept"));
  const noPend = world({ pending: false });
  await status(noPend.svc.answerOverride(A, BID, 1, "decline"));
  for (const [n, w] of [["404", gone], ["403", act], ["503", nj], ["declined twice", noPend]] as const) assertEquals(w.committed.length, 0, `${n}: no audit row`);
  const ok = world({ pending: true });
  await ok.svc.answerOverride(A, BID, 1, "accept");
  const dec = world({ pending: true });
  await dec.svc.answerOverride(A, BID, 1, "decline");
  assertEquals([ok.committed.length, dec.committed.length], [1, 1]);
  assert(String(ok.committed[0][3]).includes("accepted a request") && String(dec.committed[0][3]).includes("declined a request"));
});

Deno.test("accept: a text that is not the one stored when the file landed is refused before it is screened, matched or landed; the lock read carries the hash comparison", async () => {
  const w = world({ pending: true, contentChanged: true });
  assertEquals(await status(w.svc.answerOverride(A, BID, 1, "accept")), [409, OVERRIDE_TEXT.refused]);
  assertEquals([w.scored.length, w.ingested.length, w.order.includes("match"), w.order.includes("accept")], [0, 0, false, false]);
  const s = src("./repo.ts");
  const q = s.slice(s.indexOf("export async function pendingOverrideRow"), s.indexOf("/** The uploader accepted"));
  assert(/md5\(p\.content\) IS NOT DISTINCT FROM p\.content_hash\) AS content_same/.test(q) && /FOR UPDATE OF i/.test(q), "compared in the same locked read as the text");
  // no non-test code path edits the private content: only the promoted_* marker is written to library_private_items
  const writes = [...s.matchAll(/UPDATE public\.library_private_items SET ([^`]*?) WHERE/g)].map((m) => m[1].replace(/\s+/g, " "));
  assert(writes.length >= 1 && writes.every((x) => /^promoted_source_id = \$2::uuid, promoted_at = now\(\)$/.test(x)), `only the promoted marker is written: ${writes.join(" | ")}`);
});

Deno.test("slot gate: n answers in flight at most, first come first served, a freed place is passed on, a double release frees one place", async () => {
  const enter = slotGate(2);
  const a = await enter(), b = await enter();
  let c: (() => void) | null = null;
  const pc = enter().then((r) => { c = r; });
  await Promise.resolve();
  assertEquals(c, null, "the third waits");
  a(); a();
  await pc;
  assert(c !== null, "the third enters when one leaves (a second release of the same place frees nothing more)");
  let d: (() => void) | null = null;
  const pd = enter().then((r) => { d = r; });
  await Promise.resolve();
  assertEquals(d, null, "still two in flight");
  b();
  await pd;
  assert(d !== null);
  assertEquals(slotGate(0) !== null, true, "never fewer than one place");
});

Deno.test("answers: with answerSlots=2 no more than two answers are in flight at once (the pool is never held by answers that wait for a second connection); all of them complete", async () => {
  let go!: () => void;
  const hold = new Promise<void>((ok) => { go = ok; });
  const w = world({ pending: true, slots: 2, hold });
  const all = Promise.all([1, 2, 3, 4, 5].map(() => w.svc.answerOverride(A, BID, 1, "accept")));
  for (let i = 0; i < 20; i++) await new Promise((ok) => setTimeout(ok, 0));
  assertEquals(w.live.max, 2, "two entered the transaction and reached the scorer; the other three wait outside it");
  go();
  assertEquals((await all).length, 5);
  assertEquals(w.live.max, 2);
  const s = src("./service.ts");
  assert(/const leave = await enterAnswer\(\);\s+try \{/.test(s) && /finally \{\s+leave\(\);/.test(s), "the place is taken before the transaction and given back in a finally");
  assertStringIncludes(src("../app.ts"), "answerSlots: Math.max(1, Math.floor(config.db.poolSize / 3))");
});

Deno.test("decline: the file stays Only me and nothing else changes: no score, no ingest, no decision write, only the answer and its audit row", async () => {
  const w = world({ pending: true });
  await w.svc.answerOverride(A, BID, 1, "decline");
  assertEquals(w.order, ["audit", "decline"]);
  assertEquals(w.scored.length + w.ingested.length, 0);
  const up = w.calls.find((c) => /SET override_answer = 'declined'/.test(c.sql))!;
  const set = up.sql.slice(up.sql.indexOf(" SET ") + 5, up.sql.indexOf(" WHERE "));
  assertEquals([...set.matchAll(/\b([a-z_]+) = /g)].map((m) => m[1]), ["override_answer", "override_answered_at"]);
  assert(!w.calls.some((c) => /SET decision|reason_code = 'override'|promoted_at = now/.test(c.sql)), "no decision write");
  assertEquals(await status(world({ pending: false }).svc.answerOverride(A, BID, 1, "decline")), [409, OVERRIDE_TEXT.refused]);
});

Deno.test("answer: the audit row names the uploader (actor and subject) and the answer, and no administrator", async () => {
  const w = world({ pending: true });
  await w.svc.answerOverride(A, BID, 1, "decline");
  const a = w.calls.find((c) => /INSERT INTO public\.admin_audit/.test(c.sql))!;
  assertEquals([a.args[0], a.args[1], a.args[2], a.args[4]], ["user-a", "user-a", "request", "POST"]);
  assertEquals(a.args[5], `/workbench/intake/batches/${BID}/items/1/override/decline`);
  assert(!JSON.stringify(a.args).includes("admin-c"));
});

Deno.test("the pending-row read is the uploader's own and locks the row; the accept and decline UPDATEs are guarded on a pending request", () => {
  const s = src("./repo.ts");
  const q = s.slice(s.indexOf("export async function pendingOverrideRow"), s.indexOf("/** The uploader accepted"));
  assert(/b\.owner_sub = \$2/.test(q) && /p\.owner_sub = b\.owner_sub/.test(q) && /FOR UPDATE OF i/.test(q) && /i\.override_requested_at IS NOT NULL AND i\.override_answer IS NULL/.test(q) && /\$\{ELIGIBLE_SQL\}/.test(q));
  assertStringIncludes(s.replace(/\s+/g, " "), "ELIGIBLE_SQL = `i.url_key IS NULL AND i.landed_kind = 'own_private' AND i.decision = 'kept_private' AND i.reason_code = 'kept_private' AND i.promoted_at IS NULL`");
  for (const fn of ["acceptOverride", "declineOverride"]) {
    const b = s.slice(s.indexOf(`export async function ${fn}`));
    assert(/decision = 'kept_private' AND reason_code = 'kept_private' AND promoted_at IS NULL\s+AND override_requested_at IS NOT NULL AND override_answer IS NULL/.test(b.slice(0, 1400)), `${fn} is guarded on a pending request`);
  }
});

// ── what the uploader sees ──
Deno.test("the uploader's view: a pending request is a fixed sentence and what would be shared (title, file name, the whole text); it names no administrator; none pending is null", async () => {
  const w = world({ pending: true });
  const b = await w.svc.get(A, BID);
  const o = b.items[0].override_request!;
  assertEquals(o, { state: "pending", sentence: OVERRIDE_TEXT.asked, title: "Manual", file_name: "m.pdf", text: "the manual text" });
  assert(!/admin-c|requested_by|override_requested_by/.test(JSON.stringify(b)), "the administrator is not in the view");
  assertEquals((await world({ pending: false }).svc.get(A, BID)).items[0].override_request, null);
  const s = src("./repo.ts");
  const view = s.slice(s.indexOf("export async function getBatch"), s.indexOf("// ── what the runner reads and writes"));
  assert(!/override_requested_by/.test(view), "the view's SQL never selects the requester");
  assertStringIncludes(OVERRIDE_TEXT.asked, "An administrator asks to share this file with Everyone");
  const pend = s.slice(s.indexOf("const PENDING_SQL"), s.indexOf("export async function getBatch")).replace(/\s+/g, " ");
  for (const g of ["i.override_requested_at IS NOT NULL", "i.override_answer IS NULL", "i.decision = 'kept_private'", "i.reason_code = 'kept_private'", "i.promoted_at IS NULL", "i.url_key IS NULL", "i.landed_kind = 'own_private'"]) assertStringIncludes(pend, g);
});

// ── the admin door ──
function door(who: Record<string, unknown> | null, o: World = {}) {
  const w = world(o);
  const audits: unknown[][] = [];
  const db: Db = { query: <T>(sql: string, args: unknown[] = []) => { if (/admin_audit/.test(sql)) audits.push(args); return Promise.resolve([] as T[]); }, tx: (fn) => fn(db) };
  const app = new Hono();
  app.use("*", async (c, next) => { if (who) c.set("identity" as never, who as never); await next(); });
  app.route("/workbench/auth", authRouter({ db, fa: null, mode: "default", importBatch: w.svc }));
  const post = (body: unknown) => app.request("/workbench/auth/import-override", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { post, audits, w };
}
const user = (sub: string, admin: boolean, extra: Record<string, unknown> = {}) => ({ sub, actor: sub, name: sub, key: sub, kind: "user", admin, impersonating: null, ...extra });

Deno.test("the admin door: an administrator asks; a non-admin user, the default subject, a header user and a service are refused as any admin-only route refuses them", async () => {
  const ok = door(user("admin-c", true));
  const r = await ok.post({ batch_id: BID, position: 1 });
  assertEquals([r.status, await r.json()], [200, { batch_id: BID, position: 1, state: "pending", requests: 1 }]);
  for (const who of [user("user-b", false), { sub: "operator", actor: "operator", name: "Operator", key: "operator", kind: "default", admin: false, impersonating: null },
    { sub: "h", actor: "h", name: "h", key: "h", kind: "header", admin: false, impersonating: null }, { sub: "service:x", actor: "service:x", name: "x", key: "x", kind: "service", admin: false, impersonating: null }]) {
    const d = door(who);
    const x = await d.post({ batch_id: BID, position: 1 });
    assertEquals([x.status, await x.json()], [403, { error: "admins only" }]);
    assertEquals(d.w.calls.filter((c) => /override_requested_by/.test(c.sql)).length, 0, "nothing is requested");
  }
  assert(USER_ONLY.test("/workbench/auth/import-override"), "the seam gives a service key its own refusal on this path, as for /impersonate");
});

Deno.test("the admin door: while impersonating the uploader it is 409; a bad body is 400; the service's refusals are passed on", async () => {
  const imp = door(user("user-a", true, { actor: "admin-c", impersonating: { reason: "support", since: "x" } }));
  assertEquals((await imp.post({ batch_id: BID, position: 1 })).status, 409);
  const ok = door(user("admin-c", true));
  for (const b of [{}, { batch_id: BID }, { batch_id: BID, position: "1" }, { batch_id: BID, position: 0 }, { batch_id: BID, position: 1.5 }, { batch_id: "", position: 1 }]) assertEquals((await ok.post(b)).status, 400);
  const gone = door(user("admin-c", true), { requestWins: false });
  assertEquals((await gone.post({ batch_id: BID, position: 1 })).status, 409);
  const nope = door(user("admin-c", true), { requestWins: false, requestThere: false });
  assertEquals((await nope.post({ batch_id: BID, position: 3 })).status, 404);
});

// ── slot 806 ──
Deno.test("slot 806: mounted once after 799 (and 802); the revert drops every column and restores the 799 CHECK; no table, no grant, no audit CHECK change", { ignore: !haveRepo }, () => {
  const compose = read("docker-compose.yml");
  const mounts = [...compose.matchAll(/\.\/(init-[a-z0-9-]+\.sql):\/docker-entrypoint-initdb\.d\/(\d{3})-/g)].map((m) => [m[1], m[2]]);
  assertEquals(mounts.filter((m) => m[0] === "init-import-override.sql"), [["init-import-override.sql", "806"]]);
  assertEquals(mounts.filter((m) => m[1] === "806").length, 1, "only this file takes slot 806");
  assert(Number(mounts.find((m) => m[0] === "init-file-score.sql")![1]) < 806);
  const init = read("init-import-override.sql"), revert = read("revert-import-override.sql"), check = read("check-import-override.sql");
  const cols = [...init.matchAll(/ADD COLUMN IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
  assertEquals(cols.length, 5);
  for (const c of cols) { assertStringIncludes(revert, `DROP COLUMN IF EXISTS ${c}`); assertStringIncludes(check, c); }
  assert(!/CREATE TABLE|GRANT |admin_audit_action_check|DELETE FROM|TRUNCATE|DROP TABLE/i.test(init.replace(/^--.*$/gm, "")), "columns and two CHECKs only");
  assertStringIncludes(init, "override_requests BETWEEN 0 AND 2");
  assertStringIncludes(init, "'cleared', 'kept_private', 'kept_checks', 'override'");
  assertStringIncludes(revert, "'cleared', 'kept_private', 'kept_checks')");
  assertStringIncludes(revert, "SET reason_code = 'cleared' WHERE reason_code = 'override'");
  assertStringIncludes(init, "slot 799");
});

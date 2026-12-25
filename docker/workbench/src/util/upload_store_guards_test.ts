// deno test --allow-env --allow-read --allow-net src/util/upload_store_guards_test.ts - rw-upload-pool-reconnect, attempt 2: the guards the first independent test showed nothing pinned.
//   G1  readVia gives its permit back on every path (a read that leaks a permit shrinks the pool, as the save did)
//   G2  the health question has ONE pool and ONE clock: a lone hung question ends at its clock, holds none of the upload pool's permits, 60 questions against a login that is
//       never answered open at most the cap's worth of sockets, and the question works again when the database wakes
//   G3  the worker's clock, over a fake worker and a virtual clock (nothing waits): a save slower than a second is not cut, one that uses its per-MiB allowance is not cut,
//       the limit is the written one; at the limit the worker is terminated and the requests behind it fail; a replaced worker's late answer is ignored; no timer is
//       left armed after a failure or an answer; the health question ends at its own short limit
//   G4  the real worker thread, at the limit: its server-side socket is really closed (a terminate() that does not run leaves it open)
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { PoolClient } from "postgres";
import { ResilientPool } from "../db/resilient_pool.ts";
import { fakePg } from "./fake_pg.ts";

const opts = { sanitizeOps: false, sanitizeResources: false };
const MiB = 1024 * 1024;
const within = async <T>(ms: number, p: Promise<T>): Promise<T | "NO ANSWER"> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  const r = await Promise.race([p, new Promise<"NO ANSWER">((res) => { t = setTimeout(() => res("NO ANSWER"), ms); })]);
  clearTimeout(t);
  return r;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const db = fakePg();
Deno.env.set("DB_HOST", "127.0.0.1");
Deno.env.set("DB_PORT", String(db.s.port));
Deno.env.set("DB_NAME", "x");
Deno.env.set("DB_USER", "x");
Deno.env.set("DB_PASSWORD", "s3cr3t-pw");
const conn = { hostname: "127.0.0.1", port: db.s.port, database: "x", user: "x", password: "s3cr3t-pw" };
const worker = await import("./upload_store_worker.ts");
worker.uploadPoolOptions.connectBoundMs = 400;
const store = await import("./upload_store.ts");

// ---- G1 ----
function fakeClients(fail: (sql: string) => boolean, rows: unknown[]) {
  const state = { released: 0 };
  const mk = (): PoolClient => ({
    queryObject: (sql: string) => (fail(sql) ? Promise.reject(new Error("failing")) : Promise.resolve({ rows })),
    queryArray: () => Promise.resolve({ rows: [] }),
    release: () => { state.released++; },
    end: () => Promise.resolve(),
  } as unknown as PoolClient);
  return { pool: new ResilientPool(() => ({ connect: () => Promise.resolve(mk()) }), 2), state };
}
Deno.test({ name: "G1: readVia gives its permit back whether the file is found, not found, or the read fails", ...opts, fn: async () => {
  for (const [name, fail, rows, want] of [
    ["found", () => false, [{ filename: "a.bin", bytes: new Uint8Array([1, 2, 3]) }], "a.bin"],
    ["not found", () => false, [], null],
    ["the read fails", () => true, [], "throws"],
  ] as [string, () => boolean, unknown[], string | null][]) {
    const f = fakeClients(fail, rows);
    for (let i = 0; i < 5; i++) { // five reads on a pool of two: a leaked permit stops the third
      const r = await within(1500, worker.readVia(f.pool, "job").then((x) => x?.filename ?? null, () => "throws"));
      assertEquals(r, want, `${name} (read ${i + 1})`);
    }
    assertEquals(f.pool.free, 2, `${name}: every permit is back`);
    assertEquals(f.state.released, 5, `${name}: the client was given back each time`);
  }
} });

// ---- G2: the health question's own pool ----
const conn2 = (probeMs: number) => { worker.uploadPoolOptions.probeIntervalMs = probeMs; };
Deno.test({ name: "G2: a hung health question ends at its one clock (the lone question), holds none of the upload pool's permits, and works again when the database answers", ...opts, fn: async () => {
  await worker.resetUploadPool();
  conn2(200);
  db.s.cutNew = true; // makes the upload pool exist (a refused save), nothing more
  await within(3000, worker.storeOne(conn, { id: 1, jobSql: "x", jobArgs: [], filename: "f", bytes: new Uint8Array(1) }).catch(() => {}));
  db.s.cutNew = false;
  assertEquals(worker.uploadPool()!.free, 2);
  db.s.hangAll = true; // the connection answers its login and then goes quiet
  const t0 = performance.now();
  const asked = worker.pingOne(conn).then(() => "true", (e: Error) => e.message); // the default clock, n6: not 10 minutes
  await sleep(400); // the question is hung on its quiet connection right now
  assertEquals(worker.uploadPool()!.free, 2, "WHILE a question hangs the upload pool still has both permits (n3)");
  const one = await within(3000, asked);
  assert(one !== "NO ANSWER" && one !== "true", `a lone hung question: ${one}`);
  assert(performance.now() - t0 < 2500, `it took ${performance.now() - t0} ms (the clock is ${worker.HEALTH_LIMIT_MS} ms)`);
  assertEquals(worker.uploadPool()!.free, 2, "a hung question holds none of the upload pool's two permits (n3)");
  db.s.hangAll = false;
  assertEquals(await within(3000, worker.pingOne(conn)), true, "and the next question works once the database answers (the pool retired the generation by itself)");
  await worker.resetUploadPool();
} });

Deno.test({ name: "G2: 60 questions against a database that accepts and never answers the login open at most the cap's worth of sockets, and the answer turns true again when it wakes", ...opts, fn: async () => {
  await worker.resetUploadPool();
  conn2(600_000); // no probe inside this test: only the cap is measured
  const quiet = fakePg();
  quiet.s.silent = true;
  const qc = { ...conn, port: quiet.s.port };
  const t0 = performance.now();
  let answered = 0;
  for (let i = 0; i < 60; i++) { if (await within(2000, worker.pingOne(qc).then(() => "true", () => "false")) === "false") answered++; }
  assertEquals(answered, 60, "every one of the 60 questions ended with a failure");
  assert(quiet.s.accepted <= 5, `${quiet.s.accepted} sockets were opened by 60 questions against a silent login: the cap of 4 (plus one) must hold, nothing is rebuilt with a fresh allowance (n1, n7)`);
  assert(performance.now() - t0 < 6000, `60 questions took ${performance.now() - t0} ms`);
  await quiet.close();
  // the database wakes: a probe is let through each interval and the first answer clears the cap
  await worker.resetUploadPool();
  conn2(200);
  const wake = fakePg();
  wake.s.silent = true;
  const wc = { ...conn, port: wake.s.port };
  for (let i = 0; i < 8; i++) await within(2000, worker.pingOne(wc).catch(() => {}));
  wake.s.silent = false;
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) { ok = (await within(2000, worker.pingOne(wc).then(() => true, () => false))) === true; if (!ok) await sleep(100); }
  assert(ok, "the question works again after the database answers");
  await wake.close();
  await worker.resetUploadPool();
} });

// ---- G3: a fake worker and a virtual clock ----
class FakeWorker {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  posted: Record<string, unknown>[] = [];
  terminated = false;
  postMessage(m: Record<string, unknown>) { this.posted.push(m); }
  terminate() { this.terminated = true; }
  emit(data: Record<string, unknown>) { this.onmessage?.({ data } as MessageEvent); }
  lastId() { return [...this.posted].reverse().find((m) => typeof m.id === "number")!.id as number; }
}
const clock = { now: 0, timers: [] as { fn: () => void; at: number; ms: number }[] };
const made: FakeWorker[] = [];
store.storeHooks.make = () => { const w = new FakeWorker(); made.push(w); return w as unknown as Worker; };
store.storeHooks.after = (fn, ms) => { const t = { fn, at: clock.now + ms, ms }; clock.timers.push(t); return t; };
store.storeHooks.clear = (t) => { clock.timers = clock.timers.filter((x) => x !== t); };
store.storeHooks.now = () => clock.now;
function advance(ms: number) {
  const end = clock.now + ms;
  for (;;) {
    const due = clock.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    clock.timers = clock.timers.filter((t) => t !== due);
    clock.now = due.at;
    due.fn();
  }
  clock.now = end;
}
const JOB = "INSERT INTO j VALUES ($1) RETURNING id";
const reset = () => { store.closeUploadStore(); store.forgetUploadsHealth(); clock.timers = []; clock.now = 0; made.length = 0; };
const settle = () => sleep(0);

Deno.test({ name: "G3: a save that is slower than a second, or than 60 s, is not cut; one that passes its limit is, and the worker is ended", ...opts, fn: async () => {
  reset();
  let outcome = "pending";
  const p = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(1)).then(() => { outcome = "stored"; }, (e: Error) => { outcome = e.message; });
  const w = made[0];
  w.emit({ ready: true });
  w.emit({ id: w.lastId(), started: true });
  assertEquals(clock.timers.length, 1, "one clock for the request, armed when the worker started it");
  assert(clock.timers[0].ms >= 60_000, `the base limit is ${clock.timers[0].ms} ms`); // t07: a limit of a second would cut a save the database makes slow
  advance(1500);
  advance(30_000);
  await settle();
  assertEquals(outcome, "pending", "a save slower than a second (and than 30 s) is still waited for");
  assertEquals(w.terminated, false);
  advance(clock.timers[0].at - clock.now - 1);
  await settle();
  assertEquals(outcome, "pending", "and one millisecond before its limit");
  advance(1);
  await p;
  assert(/did not answer within 60 s and was restarted: send the file again/.test(outcome), outcome);
  assertEquals(w.terminated, true, "the worker is terminated at the limit (t04)");
  assertEquals(clock.timers.length, 0, "no timer is left armed");
} });

Deno.test({ name: "G3: a save uses its per-MiB allowance: 10 MiB is allowed 60 s + 30 s", ...opts, fn: async () => {
  reset();
  let outcome = "pending";
  const p = store.insertJobWithPayload(JOB, [], "b.bin", new Uint8Array(10 * MiB)).then(() => { outcome = "stored"; }, (e: Error) => { outcome = e.message; });
  const w = made[0];
  w.emit({ ready: true });
  w.emit({ id: w.lastId(), started: true });
  assertEquals(clock.timers[0].ms, 90_000, "60 s + 3 s x 10 MiB"); // t08
  advance(89_000);
  await settle();
  assertEquals(outcome, "pending", "a 10 MiB save that takes 89 s is not cut");
  advance(1_000);
  await p;
  assert(outcome.includes("90 s"), outcome);
  // a read has its own limit
  reset();
  const rd = store.readPayload("11111111-1111-4111-8111-111111111111").catch((e: Error) => e.message);
  made[0].emit({ ready: true });
  made[0].emit({ id: made[0].lastId(), started: true });
  assertEquals(clock.timers[0].ms, 120_000);
  advance(120_000);
  assert(String(await rd).includes("120 s"));
} });

Deno.test({ name: "G3: the requests behind a hung one fail with it; a replaced worker's late answer is ignored; the next request gets a new worker", ...opts, fn: async () => {
  reset();
  const first = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(1)).then(() => "stored", (e: Error) => e.message);
  const behind = store.insertJobWithPayload(JOB, [], "b.bin", new Uint8Array(1)).then(() => "stored", (e: Error) => e.message);
  const old = made[0];
  old.emit({ ready: true });
  const firstId = old.posted[1].id as number;
  old.emit({ id: firstId, started: true });
  advance(60_001);
  const [a, b] = await Promise.all([first, behind]);
  assert(a.includes("restarted") && b.includes("restarted"), `${a} | ${b}`); // t.17 as well
  // a new request: a NEW worker; the old one now says something with the new request's id (it must not be taken for the answer)
  let outcome: unknown = "pending";
  const next = store.insertJobWithPayload(JOB, [], "c.bin", new Uint8Array(1)).then((r) => { outcome = r; }, (e: Error) => { outcome = e.message; });
  assertEquals(made.length, 2, "a new worker was started");
  const fresh = made[1];
  fresh.emit({ ready: true });
  const id = fresh.lastId();
  old.emit({ id, row: { late: "wrong" } }); // t05
  await settle();
  assertEquals(outcome, "pending", "the replaced worker's late answer is not taken");
  fresh.emit({ id, started: true });
  fresh.emit({ id, row: { id: "right" }, inWorker: true });
  await next;
  assertEquals(outcome, { id: "right" });
  assertEquals(clock.timers.length, 0, "the answer cleared the clock (t06)");
} });

Deno.test({ name: "G3: closing the store, or an answer, leaves no timer armed", ...opts, fn: async () => {
  reset();
  const p = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(1)).catch(() => "closed");
  made[0].emit({ ready: true });
  made[0].emit({ id: made[0].lastId(), started: true });
  assertEquals(clock.timers.length, 1);
  store.closeUploadStore();
  assertEquals(await p, "closed");
  assertEquals(clock.timers.length, 0, "dead() cleared the clock of the failed request"); // t06
} });

Deno.test({ name: "G3: /health's upload answer: the last known one, at once; asked in the background, one question at a time, at most every 10 s; false when stale; null before the first", ...opts, fn: async () => {
  reset();
  const asks = () => made.flatMap((w) => w.posted).filter((m) => m.ping === true).length;
  assertEquals(store.uploadsHealth(), null, "not asked yet: unknown, not a false alarm");
  assertEquals(made.length, 0, "the call itself starts nothing: the worker is started right after it returns");
  advance(0);
  assertEquals(asks(), 0, "the worker is still loading: nothing is asked yet");
  made[0].emit({ ready: true });
  assertEquals(asks(), 1, "the question is asked when the worker says it is up");
  assertEquals(store.uploadsHealth(), null, "still unknown while the question is out: the call did not wait");
  made[0].emit({ id: made[0].lastId(), pong: true, ok: true });
  assertEquals(store.uploadsHealth(), true);
  // a virtual minute of /health calls, one a second: asked at most every 10 s, one at a time
  for (let i = 0; i < 60; i++) {
    advance(1000);
    store.uploadsHealth();
    advance(0);
    const last = made[0].posted.at(-1);
    if (last?.ping === true) made[0].emit({ id: last.id, pong: true, ok: true }); // every question is answered at once: only the 10 s rule keeps them apart
  }
  assert(asks() <= 7, `${asks()} questions in a virtual minute (at most one every 10 s)`);
  assert(asks() >= 5, "and it does ask again");
  // a question that is lost for ever is not waited for for ever: after 30 s another one is asked
  reset();
  store.uploadsHealth(); advance(0);
  made[0].emit({ ready: true }); // asked, never answered
  const lost = () => made.flatMap((w) => w.posted).filter((m) => m.ping === true).length;
  assertEquals(lost(), 1);
  advance(20_000); store.uploadsHealth(); advance(0);
  assertEquals(lost(), 1, "20 s: the question in flight is still waited for (one at a time)");
  advance(11_000); store.uploadsHealth(); advance(0);
  assertEquals(lost(), 2, "31 s: it is taken as lost and another is asked (n9)");
  // nobody answers any more: the value is the last answer until it is 30 s old, then false
  reset();
  assertEquals(store.uploadsHealth(), null);
  advance(0);
  made[0].emit({ ready: true });
  made[0].emit({ id: made[0].lastId(), pong: true, ok: true });
  assertEquals(store.uploadsHealth(), true);
  advance(29_000); // the question sent at 10 s is lost
  assertEquals(store.uploadsHealth(), true, "29 s old: still the last answer");
  advance(2_000);
  assertEquals(store.uploadsHealth(), false, "31 s old and no newer answer: false (n: stale answers are not good news)");
  // a false answer, a late answer with another id, and recovery
  made[0].emit({ id: made[0].lastId(), pong: true, ok: false });
  assertEquals(store.uploadsHealth(), false);
  advance(10_000);
  store.uploadsHealth();
  advance(0);
  made[0].emit({ id: 999_999, pong: true, ok: true }); // not the question in flight
  assertEquals(store.uploadsHealth(), false, "an answer to another question is ignored");
  made[0].emit({ id: made[0].lastId(), pong: true, ok: true });
  assertEquals(store.uploadsHealth(), true);
  reset();
} });

Deno.test({ name: "G3: a worker that never says it is up is replaced at its start limit like one that hangs; /health says unknown, then false, and never waits", ...opts, fn: async () => {
  reset();
  assert(store.storeLimits.startMs <= 10_000, "the start limit is seconds, not minutes (n4)");
  const t0 = performance.now();
  assertEquals(store.uploadsHealth(), null);
  assert(performance.now() - t0 < 50, "the call is immediate");
  advance(0);
  assertEquals(clock.timers.length, 1);
  assertEquals(clock.timers[0].ms, store.storeLimits.startMs, "the start clock");
  const first = made[0];
  advance(store.storeLimits.startMs - 1);
  assertEquals(first.terminated, false);
  advance(1);
  assertEquals(first.terminated, true, "the worker that did not get up is ended");
  assertEquals(store.storeStats.replaced >= 1, true);
  // a request now gets a NEW worker, and its start clock is armed again
  const p = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(1)).catch((e: Error) => e.message);
  assertEquals(made.length, 2, "a new worker was started");
  assertEquals(store.uploadsHealth(), null, "unknown: nothing has answered yet (and the call was immediate)");
  advance(store.storeLimits.startMs + 1);
  assert(String(await p).includes("did not start within"), "the request behind a worker that never started fails with a clean message, once");
  advance(store.storeLimits.staleMs);
  assertEquals(store.uploadsHealth(), false, "30 s without any answer: false");
  reset();
  // a worker that says it is up in time keeps its start clock out of the way
  store.uploadsHealth();
  advance(0);
  made[0].emit({ ready: true });
  assertEquals(clock.timers.length, 0, "the start clock is cleared when the worker is up");
  reset();
} });

// ---- G4: the real worker thread ----
Deno.test({ name: "G4: at the limit the real worker thread is ended: the server-side connection is closed", ...opts, fn: async () => {
  // back to the real worker, the real timers
  store.storeHooks.make = (url: string) => new Worker(url, { type: "module" });
  store.storeHooks.after = (fn, ms) => setTimeout(fn, ms);
  store.storeHooks.clear = (t) => clearTimeout(t as ReturnType<typeof setTimeout>);
  store.storeHooks.now = () => performance.now();
  store.closeUploadStore();
  Object.assign(store.storeLimits, { baseMs: 600, perMiBMs: 0 });
  db.s.hang = true;
  const err = await within(6000, store.insertJobWithPayload("INSERT INTO public.import_jobs (status) VALUES ('queued') RETURNING id", [], "a.bin", new Uint8Array(10)).then(() => "stored", (e: Error) => e.message));
  assert(typeof err === "string" && err.includes("restarted"), String(err));
  for (let i = 0; i < 30 && db.s.live.size > 0; i++) await sleep(50);
  assertEquals(db.s.live.size, 0, "the worker's connection is closed on the server side (terminate() ran)");
  db.s.hang = false;
} });

Deno.test({ name: "cleanup", ...opts, fn: async () => {
  store.closeUploadStore();
  await worker.resetUploadPool();
  await db.close();
} });

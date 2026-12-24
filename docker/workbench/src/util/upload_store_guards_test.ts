// deno test --allow-env --allow-read --allow-net src/util/upload_store_guards_test.ts - rw-upload-pool-reconnect, attempt 2: the guards the first independent test showed nothing pinned.
//   G1  readVia gives its permit back on every path (a read that leaks a permit shrinks the pool, as the save did)
//   G2  hung health questions cannot hold what uploads need: four at once all end in about a second and a half, the upload pool keeps both permits, and a question after
//       the database is back is answered (the ping pool is dropped, not wedged)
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

// ---- G2 ----
Deno.test({ name: "G2: four hung health questions at once all end at their limit, the upload pool keeps both permits, and the next question works once the database answers", ...opts, fn: async () => {
  await worker.resetUploadPool();
  db.s.cutNew = true; // makes the upload pool exist (a refused save), nothing more
  await within(3000, worker.storeOne(conn, { id: 1, jobSql: "x", jobArgs: [], filename: "f", bytes: new Uint8Array(1) }).catch(() => {}));
  db.s.cutNew = false;
  assertEquals(worker.uploadPool()!.free, 2);
  db.s.hangAll = true; // the connection answers its login and then goes quiet
  // ONE hung question alone: only its own clock ends it (a sibling failing would close its connection for it)
  const one = await within(2500, worker.pingOne(conn, 500).then(() => "true", (e: Error) => e.message));
  assert(typeof one === "string" && one.includes("did not answer within 500 ms"), `a lone hung question: ${one}`);
  const t0 = performance.now();
  const rs = await within(4000, Promise.all([1, 2, 3, 4].map(() => worker.pingOne(conn, 500).then(() => "true", (e: Error) => e.message))));
  assert(rs !== "NO ANSWER", "a hung question never ended");
  assert(rs.every((r) => r !== "true"), JSON.stringify(rs));
  assert(performance.now() - t0 < 2500, `the four questions took ${performance.now() - t0} ms`);
  assertEquals(worker.uploadPool()!.free, 2, "a hung question holds none of the upload pool's two permits");
  db.s.hangAll = false;
  assertEquals(await within(3000, worker.pingOne(conn, 1200)), true, "after the database answers again the question works (the ping pool was dropped, not wedged)");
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
const reset = () => { store.closeUploadStore(); clock.timers = []; clock.now = 0; made.length = 0; };
const settle = () => sleep(0);

Deno.test({ name: "G3: a save that is slower than a second, or than 60 s, is not cut; one that passes its limit is, and the worker is ended", ...opts, fn: async () => {
  reset();
  let outcome = "pending";
  const p = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(1)).then(() => { outcome = "stored"; }, (e: Error) => { outcome = e.message; });
  const w = made[0];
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
  made[0].emit({ id: made[0].lastId(), started: true });
  assertEquals(clock.timers.length, 1);
  store.closeUploadStore();
  assertEquals(await p, "closed");
  assertEquals(clock.timers.length, 0, "dead() cleared the clock of the failed request"); // t06
} });

Deno.test({ name: "G3: the health question ends at its own limit (at most 2 s), says false, and does not replace the worker", ...opts, fn: async () => {
  reset();
  assert(store.storeLimits.pingMs <= 2000, `the health question's limit is ${store.storeLimits.pingMs} ms: the compose healthcheck gives /health 5 s`);
  let answer = "pending" as boolean | string;
  const p = store.uploadStoreHealthy().then((v) => { answer = v; });
  assertEquals(clock.timers.length, 1);
  assertEquals(clock.timers[0].ms, store.storeLimits.startMs, "a worker that is not up yet is given its start time first, not the question's limit");
  made[0].emit({ ready: true }); // the worker says it is up: the question is asked and ITS clock starts
  assertEquals(clock.timers.length, 1);
  assertEquals(clock.timers[0].ms, store.storeLimits.pingMs); // t09
  advance(store.storeLimits.pingMs - 1);
  await settle();
  assertEquals(answer, "pending");
  advance(1);
  await p;
  assertEquals(answer, false);
  assertEquals(made[0].terminated, false, "a hung question does not replace the worker");
  // four at once, all unanswered: four answers, none after the limit
  reset();
  const answers: boolean[] = [];
  const four = [1, 2, 3, 4].map(() => store.uploadStoreHealthy().then((v) => { answers.push(v); }));
  made[0].emit({ ready: true });
  advance(store.storeLimits.pingMs);
  await Promise.all(four);
  assertEquals(answers, [false, false, false, false]);
  reset();
} });

Deno.test({ name: "G3: a worker that never says it is up is waited for `startMs`, then the question is false; a worker that is slow to start is not a database that cannot be reached", ...opts, fn: async () => {
  reset();
  let answer = "pending" as boolean | string;
  const p = store.uploadStoreHealthy().then((v) => { answer = v; });
  advance(store.storeLimits.pingMs + 1000); // far past the question's limit, but the worker was never up: still pending
  await settle();
  assertEquals(answer, "pending", "the start is not counted against the question's 1.5 s");
  advance(store.storeLimits.startMs);
  await p;
  assertEquals(answer, false);
  reset();
} });

// ---- G4: the real worker thread ----
Deno.test({ name: "G4: at the limit the real worker thread is ended: the server-side connection is closed", ...opts, fn: async () => {
  // back to the real worker, the real timers
  store.storeHooks.make = (url: string) => new Worker(url, { type: "module" });
  store.storeHooks.after = (fn, ms) => setTimeout(fn, ms);
  store.storeHooks.clear = (t) => clearTimeout(t as ReturnType<typeof setTimeout>);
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

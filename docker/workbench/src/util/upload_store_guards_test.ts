// deno test --allow-env --allow-read --allow-net src/util/upload_store_guards_test.ts - rw-upload-pool-reconnect, attempt 2: the guards the first independent test showed nothing pinned.
//   G1  readVia gives its permit back on every path (a read that leaks a permit shrinks the pool, as the save did)
//   G2  /health's `uploads` is PASSIVE: how the last REAL use ended and when (true / false / null by age, on an injected clock; a refused statement is not "cannot reach"); it opens
//       no socket and starts no worker, however often /health is asked
//   G3  the worker's clock, over a fake worker and a virtual clock (nothing waits): a save slower than a second is not cut, one that uses its per-MiB allowance is not cut,
//       the limit is the written one; at the limit the worker is terminated and the requests behind it fail; a replaced worker's late answer is ignored; no timer is
//       left armed after a failure or an answer; the health question ends at its own short limit
//   G4  the real worker thread, at the limit: its server-side socket is really closed (a terminate() that does not run leaves it open)
import { assert, assertEquals } from "jsr:@std/assert@1";
import { PostgresError, type PoolClient } from "postgres";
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

// ---- G2: /health's `uploads` is passive ----
const reply = (w: FakeWorker, over: Record<string, unknown>) => w.emit({ id: w.lastId(), ...over });
async function use(over: Record<string, unknown> | null) { // one real use of the store, answered by the fake worker
  const p = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(1)).catch(() => {});
  const w = made[made.length - 1];
  w.emit({ id: w.lastId(), started: true });
  if (over) reply(w, over);
  await p.then(() => {}, () => {});
  await settle();
}
Deno.test({ name: "G2: the three values, by the last real use and its age on an injected clock; a statement the database refused is not `cannot reach`", ...opts, fn: async () => {
  reset();
  assertEquals(store.uploadsHealth(), null, "no use yet: not known");
  assertEquals(made.length, 0, "asking started no worker");
  await use({ row: { id: "1" }, inWorker: true });
  assertEquals(store.uploadsHealth(), true, "the last use worked"); // p4
  advance(60_000);
  assertEquals(store.uploadsHealth(), true, "exactly 60 s old (not older than 60 s): still the last use");
  advance(1);
  assertEquals(store.uploadsHealth(), null, "older than 60 s: not known, not a stale `true`"); // p2
  await use({ error: "connect did not answer", unreachable: true });
  assertEquals(store.uploadsHealth(), false, "the last use could not reach the database");
  advance(61_000);
  assertEquals(store.uploadsHealth(), null, "a failure is forgotten after 60 s too: nobody uploaded lately");
  await use({ error: "23502: null value in column", unreachable: false });
  assertEquals(store.uploadsHealth(), true, "a statement the database refused (a constraint) proves it was reached: true, never false"); // p1
  await use({ error: "connect did not answer", unreachable: true });
  assertEquals(store.uploadsHealth(), false);
  await use({ row: { id: "2" }, inWorker: true });
  assertEquals(store.uploadsHealth(), true, "the NEXT use that works turns it true again");
  reset();
} });

Deno.test({ name: "G2: what counts as `cannot reach`: not a statement error the server answered, not a refusal made here", ...opts, fn: () => {
  assertEquals(worker.cannotReach(new Error("connect did not answer")), true);
  assertEquals(worker.cannotReach(new worker.LocalRefusal("the job insert returned no id")), false, "p6");
  const pg = (severity: string) => new PostgresError({ severity, code: "23502", message: "x" } as never);
  assertEquals(worker.cannotReach(pg("ERROR")), false, "a constraint, a permission: the database answered");
  assertEquals(worker.cannotReach(pg("FATAL")), true, "the server closing the session");
} });

Deno.test({ name: "G2: a request the database did not answer in its limit (the worker is replaced), and a worker that fails, count as `cannot reach`", ...opts, fn: async () => {
  reset();
  const p = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(1)).catch(() => {});
  const w = made[0];
  w.emit({ id: w.lastId(), started: true });
  advance(60_001);
  await p;
  assertEquals(store.uploadsHealth(), false, "no answer within the limit: out of reach"); // p5
  reset();
  const q = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(1)).catch(() => {});
  made[0].onerror?.({ message: "boom", preventDefault() {} } as unknown as ErrorEvent);
  await q;
  assertEquals(store.uploadsHealth(), false, "a worker that fails: out of reach"); // p8
  reset();
} });

Deno.test({ name: "G2: /health asked 200 times opens no socket and starts no worker (counted at the server and at the worker hook), against a dead database", ...opts, fn: async () => {
  reset();
  const wasMade = made.length;
  const accepted0 = db.s.accepted;
  db.s.cutNew = true;
  for (let i = 0; i < 200; i++) store.uploadsHealth();
  advance(100_000);
  for (let i = 0; i < 200; i++) store.uploadsHealth();
  await sleep(150);
  assertEquals(db.s.accepted, accepted0, "the server saw no connection from the upload store"); // p3
  assertEquals(made.length, wasMade, "no worker was started");
  db.s.cutNew = false;
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) store.uploadsHealth();
  assert(performance.now() - t0 < 5000, `200 calls took ${performance.now() - t0} ms`); // cheap, not fast: 200 calls that each waited for a database would take minutes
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
  const err = await within(60_000, store.insertJobWithPayload("INSERT INTO public.import_jobs (status) VALUES ('queued') RETURNING id", [], "a.bin", new Uint8Array(10)).then(() => "stored", (e: Error) => e.message));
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

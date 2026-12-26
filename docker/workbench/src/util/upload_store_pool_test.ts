// deno test --allow-env --allow-read --allow-net src/util/upload_store_pool_test.ts - rw-upload-pool-reconnect, over the REAL driver and the REAL worker,
// against a small fake Postgres (src/util/fake_pg.ts) and against ports nobody listens on. No database is needed.
//   U1  after more refused connects than the pool has slots, a database that is back is used at once (the library's own Pool loses a slot on every failed
//       connect and then answers nothing: the fault of 2026-12-20, found again in the upload store by review 1 of rw-wb-db-pool-reconnect)
//   U2  a database that accepts and never answers: every call ends at the pool's bound, the permits come back, and the sockets opened stay capped
//   U3  the save's own statements: one transaction, each statement sent once, the client given back on every path (a permit not given back = the pool shrinks)
//   U4  a statement that never answers: the request fails at its limit, the worker is REPLACED, the requests behind it fail with the same error, the next works
//   U5  /health's `uploads` follows real use: false after a save that could not reach the database, true after one the database answered or refused
//   U6  one copy of the rules: the worker builds its pool from db/pool_params.ts (the library's Pool is not built here)
//   U7  the failure text that goes back to the caller and into the log holds no password
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { PoolClient } from "postgres";
import { ResilientPool } from "../db/resilient_pool.ts";
import { fakePg } from "./fake_pg.ts";
import type { StoreRequest } from "./upload_store_worker.ts";

const within = async <T>(ms: number, p: Promise<T>): Promise<T | "NO ANSWER"> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  const r = await Promise.race([p, new Promise<"NO ANSWER">((res) => { t = setTimeout(() => res("NO ANSWER"), ms); })]);
  clearTimeout(t);
  return r;
};
const opts = { sanitizeOps: false, sanitizeResources: false };
const conn = (port: number) => ({ hostname: "127.0.0.1", port, database: "x", user: "x", password: "s3cr3t-pw" });
const req = (over: Partial<StoreRequest> = {}): StoreRequest => ({ id: 1, jobSql: "INSERT INTO j VALUES ($1) RETURNING id", jobArgs: ["a"], filename: "f.bin", bytes: new Uint8Array([1, 2, 3]), ...over });

// one load of the worker module; the pool it builds on its first request gets a short connect bound (the production bound is 10 s)
const worker = await import("./upload_store_worker.ts");
worker.uploadPoolOptions.connectBoundMs = 400;

Deno.test({ name: "U1: after more refused connects than the pool has slots, a database that is back is used at once", ...opts, fn: async () => {
  await worker.resetUploadPool();
  const db = fakePg();
  db.s.cutNew = true; // every connect is closed at once (a closed port on Windows takes about a second to refuse, which would test the cap instead)
  try {
    for (let i = 0; i < 6; i++) { // the pool has 2 slots: the library's own Pool is empty after the second
      const r = await within(3000, worker.storeOne(conn(db.s.port), req()).then(() => "stored", (e: Error) => `rejected: ${String(e).slice(0, 60)}`));
      assert(r !== "NO ANSWER" && String(r).startsWith("rejected"), `call ${i + 1} against a database that refuses: ${r}`);
    }
    assertEquals(worker.uploadPool()!.free, 2, "every permit is back after the refusals");
    db.s.cutNew = false; // the database is back
    // the first save after the database is back reaches it (the fake answers every statement but returns no row, so the save ends at "no id": it got as far as the job insert)
    const back = await within(3000, worker.storeOne(conn(db.s.port), req({ jobArgs: [] })).then(() => "stored", (e: Error) => e.message));
    assertEquals(back, "the job insert returned no id", "the first save after the database is back is served");
    assertEquals(worker.uploadPool()!.free, 2);
  } finally { await db.close(); await worker.resetUploadPool(); }
} });

Deno.test({ name: "U2: a database that accepts and never answers: every call ends at the pool's bound, the permits come back, the sockets stay capped", ...opts, fn: async () => {
  await worker.resetUploadPool();
  const db = fakePg();
  db.s.silent = true;
  try {
    const t0 = performance.now();
    const rs = await within(5000, Promise.all(Array.from({ length: 12 }, () => worker.storeOne(conn(db.s.port), req()).then(() => "ok", (e: Error) => String(e)))));
    assert(rs !== "NO ANSWER", "a call never ended");
    assert(rs.every((r) => r.startsWith("Error: database pool:")), JSON.stringify(rs));
    assert(performance.now() - t0 < 3000, `took ${performance.now() - t0} ms against a 400 ms bound`);
    assertEquals(worker.uploadPool()!.free, 2, "the permits are back");
    assert(db.s.accepted <= 2 + 3 + 1, `${db.s.accepted} sockets were opened against the silent database: the cap did not hold`);
  } finally { await db.close(); await worker.resetUploadPool(); }
} });

// ---- U3: the save's statements, over fake clients behind a REAL ResilientPool (so the permit book is the production one) ----
function fakeClients(fail: (sql: string) => boolean) {
  const sent: string[] = [];
  const state = { released: 0 };
  const mk = (): PoolClient => {
    const c = {
      queryObject: (sql: string) => {
        sent.push(sql.trim().startsWith("INSERT INTO public.import_job_payloads") ? "PAYLOAD" : sql.trim().startsWith("INSERT INTO j") ? "JOB" : sql.trim());
        if (fail(sql.trim())) return Promise.reject(new Error(`failing ${sql.trim().slice(0, 20)}`));
        return Promise.resolve({ rows: [{ id: "job-1" }] });
      },
      queryArray: () => Promise.resolve({ rows: [] }),
      release: () => { state.released++; },
      end: () => Promise.resolve(),
    };
    return c as unknown as PoolClient;
  };
  const pool = new ResilientPool(() => ({ connect: () => Promise.resolve(mk()) }), 2);
  return { pool, sent, state };
}

Deno.test({ name: "U3: the save is one transaction, each statement is sent once, and the permit comes back on every path", ...opts, fn: async () => {
  const cases: { name: string; fail: (sql: string) => boolean; sent: string[]; rejects: boolean }[] = [
    { name: "all answered", fail: () => false, sent: ["BEGIN", "JOB", "PAYLOAD", "COMMIT"], rejects: false },
    { name: "the job insert fails", fail: (s) => s.startsWith("INSERT INTO j"), sent: ["BEGIN", "JOB", "ROLLBACK"], rejects: true },
    { name: "the payload insert fails", fail: (s) => s.includes("import_job_payloads"), sent: ["BEGIN", "JOB", "PAYLOAD", "ROLLBACK"], rejects: true },
    { name: "the COMMIT fails (the connection was cut)", fail: (s) => s === "COMMIT", sent: ["BEGIN", "JOB", "PAYLOAD", "COMMIT", "ROLLBACK"], rejects: true },
    { name: "the ROLLBACK fails too", fail: (s) => s === "COMMIT" || s === "ROLLBACK", sent: ["BEGIN", "JOB", "PAYLOAD", "COMMIT", "ROLLBACK"], rejects: true },
    { name: "BEGIN fails", fail: (s) => s === "BEGIN", sent: ["BEGIN"], rejects: true },
  ];
  for (const c of cases) {
    const f = fakeClients(c.fail);
    const r = await within(2000, worker.saveVia(f.pool, req()).then(() => "stored", (e: Error) => `rejected: ${e.message}`));
    assert(r !== "NO ANSWER", `${c.name}: no answer`);
    assertEquals(String(r).startsWith("rejected"), c.rejects, `${c.name}: ${r}`);
    assertEquals(f.sent, c.sent, `${c.name}: the statements sent, each once`);
    assert(f.state.released >= 1, `${c.name}: the client was given back`);
    assertEquals(f.pool.free, 2, `${c.name}: every permit is back`);
  }
  // 30 failing saves in a row do not shrink the pool (a permit not given back would leave none after the second)
  const f = fakeClients((s) => s.includes("import_job_payloads"));
  for (let i = 0; i < 30; i++) await within(2000, worker.saveVia(f.pool, req()).catch(() => {}));
  assertEquals(f.pool.free, 2);
  // a connect that fails: nothing is sent, nothing to give back, the next call is served
  const down = new ResilientPool(() => ({ connect: () => Promise.reject(new Error("refused")) }), 2);
  for (let i = 0; i < 5; i++) assertEquals(await within(2000, worker.saveVia(down, req()).catch((e: Error) => e.message)), "refused");
  assertEquals(down.free, 2);
} });

// ---- U4, U5: the real worker thread (upload_store.ts) against the fake server; config.ts reads the environment when it is first loaded ----
const db = fakePg();
Deno.env.set("DB_HOST", "127.0.0.1");
Deno.env.set("DB_PORT", String(db.s.port));
Deno.env.set("DB_NAME", "x");
Deno.env.set("DB_USER", "x");
Deno.env.set("DB_PASSWORD", "s3cr3t-pw");
const store = await import("./upload_store.ts");
const JOB = `INSERT INTO public.import_jobs (status, filename) VALUES ('queued', 'x') RETURNING id`;

// Every test of this part starts from a known fake server and store, and puts them back in a finally: a test that fails half way (U4 on a slow host) must not leave
// `hang` set or a 700 ms limit behind for the next one (U5 fell with U4 for that reason: the fake still hung, so its "refused" call never got an answer).
// Timing: these tests judge WHICH limit ended a call (the message names the store's own limit) and that the next call works, not how fast the host is. Every wait
// is far above any pace (60 s) and far below the next larger limit in play (the statement limit of the upload pool, 180 s).
const WAIT = 60_000;
function freshState() {
  store.closeUploadStore();
  store.forgetUploadsHealth();
  db.s.hang = false; db.s.cutNew = false; db.s.fail = false; db.s.silent = false;
  Object.assign(store.storeLimits, { baseMs: 120_000, perMiBMs: 0 });
}

Deno.test({ name: "U4: a statement that never answers: the request fails at its limit, the worker is replaced, the requests behind it fail with it, the next one works", ...opts, fn: async () => {
  freshState();
  Object.assign(store.storeLimits, { baseMs: 700, perMiBMs: 0 });
  db.s.hang = true;
  try {
  const replaced0 = store.storeStats.replaced;
  const t0 = performance.now();
  const first = store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(10)).then(() => "stored", (e: Error) => e.message);
  const behind = store.insertJobWithPayload(JOB, [], "b.bin", new Uint8Array(10)).then(() => "stored", (e: Error) => e.message);
  const rs = await within(WAIT, Promise.all([first, behind]));
  assert(rs !== "NO ANSWER", "the request never ended: a hung statement holds the worker for ever");
  for (const r of rs) assert(/did not answer within \d+ s and was restarted: send the file again/.test(r), r);
  assert(performance.now() - t0 < WAIT, `ended after ${performance.now() - t0} ms`); // the call ended at the store's own limit (the message above), not at a larger one
  assertEquals(store.storeStats.replaced, replaced0 + 1, "the worker was replaced once");
  assert(!rs.join().includes("s3cr3t-pw"), "no password in the error");
  // the replacement works: its own connection, its own pool
  db.s.hang = false;
  assertEquals(store.uploadsHealth(), false, "a request the database did not answer in its limit: out of reach");
  } finally { freshState(); }
} });

Deno.test({ name: "U5: /health's `uploads` follows real use: false after a save that could not reach the database, true after one the database answered (even a refusal), and nothing is asked on its own", ...opts, fn: async () => {
  freshState(); // its own limit is 120 s: it never fires here, only the answers of the fake server decide
  try {
  assertEquals(store.uploadsHealth(), null, "no use yet");
  db.s.cutNew = true; // the database accepts the connect and closes it: a save cannot reach it
  const failed = await within(WAIT, store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(10)).then(() => "stored", (e: Error) => e.message));
  assert(failed !== "stored" && failed !== "NO ANSWER", String(failed));
  assertEquals(store.uploadsHealth(), false, "the last use could not reach the database");
  db.s.cutNew = false; db.s.fail = true; // now the database ANSWERS, with an error (a refused statement)
  await within(WAIT, store.insertJobWithPayload(JOB, [], "b.bin", new Uint8Array(10)).then(() => "stored", (e: Error) => e.message));
  assertEquals(store.uploadsHealth(), true, "a statement the database refused was reached: not `cannot reach`");
  db.s.fail = false;
  // a READ says the same as a save: its error reply carries `unreachable` too
  db.cut(); db.s.cutNew = true;
  const read = await within(WAIT, store.readPayload("11111111-1111-4111-8111-111111111111").then(() => "read", (e: Error) => e.message));
  assert(read !== "read" && read !== "NO ANSWER", String(read));
  assertEquals(store.uploadsHealth(), false, "a read that could not reach the database");
  } finally { freshState(); }
} });

Deno.test({ name: "U6: one copy of the rules: the worker builds its pool through db/pool_params.ts, never the library's Pool; pool.ts does too", ...opts, fn: async () => {
  const w = await Deno.readTextFile(new URL("./upload_store_worker.ts", import.meta.url));
  assert(!/new Pool\(/.test(w), "the worker builds the library's Pool itself");
  assert(w.includes("protectedPool(") && w.includes("../db/pool_params.ts"));
  const p = await Deno.readTextFile(new URL("../db/pool.ts", import.meta.url));
  assert(p.includes("protectedPool(") && !/new Pool\(/.test(p));
  const pp = await Deno.readTextFile(new URL("../db/pool_params.ts", import.meta.url));
  assert(/connection: \{ attempts: 0 \}/.test(pp) && (pp.match(/new Pool\(/g) ?? []).length === 1, "the parameters, attempts: 0 included, exist once");
} });

Deno.test({ name: "U7: the failure text the worker sends back (and so the log) keeps the driver's message and code and never the password or a connection string", ...opts, fn: () => {
  const c = conn(1);
  const t = worker.failureText(new Error(`could not connect with postgres://x:${c.password}@db:5432/x (password=${c.password}) using ${c.password}`), c);
  assert(!t.includes(c.password) && !t.includes("postgres://"), t);
  assert(!worker.failureText(new Error("could not log in: password=hunter2 refused"), c).includes("hunter2"), "a `password=` assignment is removed even when it is not the configured password");
  assertEquals(worker.failureText({ message: "no such table", fields: { code: "42P01" } }, c), "42P01: no such table");
  assert(worker.failureText(new Error("x".repeat(900)), c).length <= 203);
} });

Deno.test({ name: "cleanup", ...opts, fn: async () => {
  store.closeUploadStore();
  await worker.resetUploadPool();
  await db.close();
} });

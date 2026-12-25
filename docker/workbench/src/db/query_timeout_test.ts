// deno test --no-check src/db/query_timeout_test.ts - rw-db-query-timeout. No database: fake library pools whose clients can stop answering.
// Timing: the limits here are 300-900 ms and every assertion has a margin of seconds, so a slow computer does not change a verdict.
import { assert, assertEquals, assertInstanceOf, assertRejects } from "jsr:@std/assert@1";
import { PostgresError } from "postgres";
import { CONNECT_BOUND_MS, ResilientPool } from "./resilient_pool.ts";
import { DbTimeoutError } from "./errors.ts";
import { BULK_QUERY_TIMEOUT_MS, LIMITS, limitOf, LOCK_QUERY_TIMEOUT_MS, QUERY_TIMEOUT_MS, SCAN_QUERY_TIMEOUT_MS, CLIENT_GRACE_MS, tagOf } from "./limits.ts";

const LIM = { scan: 900 };
const OPTS = { queryTimeoutMs: 300, queryLimits: LIM, clientGraceMs: 100 };
type Behaviour = (sql: string) => Promise<unknown> | "hang" | { delay: number } | Error;
type Fake = { sent: string[]; ended: number; released: number; behave: Behaviour; applied: string[] };
function world() {
  const clients: Fake[] = [];
  const factory = () => {
    const idle: Fake[] = [];
    return {
      connect: () => {
        let f = idle.pop();
        if (!f) {
          const self: Fake & Record<string, unknown> = {
            sent: [], applied: [], ended: 0, released: 0, behave: () => Promise.resolve({ rows: [] }),
            queryObject: (sql: string) => {
              self.sent.push(sql);
              const b = self.behave(sql);
              if (b === "hang") return new Promise(() => {});
              if (b instanceof Error) return Promise.reject(b);
              if (b && typeof b === "object" && "delay" in b) {
                return new Promise((r) => setTimeout(() => { self.applied.push(sql); r({ rows: [{ sql }] }); }, (b as { delay: number }).delay));
              }
              self.applied.push(sql);
              return b as Promise<unknown>;
            },
            queryArray: (sql: string) => (self.queryObject as (s: string) => Promise<unknown>)(sql),
            end: () => { self.ended++; return Promise.resolve(); },
            release: () => { self.released++; idle.push(self); },
          };
          clients.push(self);
          f = self;
        }
        return Promise.resolve(f as unknown as import("postgres").PoolClient);
      },
    };
  };
  return { clients, factory, get connects() { return clients.length; } };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pgErr = (severity: string, code: string) => new PostgresError({ severity, code, message: `lab ${code}` } as never);

Deno.test("T1: a statement the database never answers is rejected at the default limit, the connection is closed, the permit is back", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  const c = await pool.connect();
  (c as unknown as Fake).behave = () => "hang";
  const t0 = performance.now();
  const e = await assertRejects(() => c.queryObject("SELECT 1"));
  const took = performance.now() - t0;
  assertInstanceOf(e, DbTimeoutError);
  assert(took >= 350 && took < 3500, `rejected at the limit, not before and not for good (${took} ms)`);
  c.release();
  assertEquals(pool.free, 4, "every permit is back");
  assert(w.clients[0].ended >= 1, "the connection was closed");
  assertEquals(pool.generations, 2, "the generation is retired: the connection is never reused");
});

Deno.test("T2: a WRITE is cut the same way, sent once, and never sent again by the pool (also after the database answers late)", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  const c = await pool.connect();
  const f = c as unknown as Fake;
  f.behave = (sql) => (sql.startsWith("INSERT") ? { delay: 900 } : Promise.resolve({ rows: [] })); // the server applies it, but late
  const e = await assertRejects(() => c.queryObject("INSERT INTO t VALUES (1)"));
  assertInstanceOf(e, DbTimeoutError);
  assertEquals(e.outcome, "unknown");
  assert(/may or may not/.test(e.message), "the message does not claim it was not saved");
  c.release();
  await sleep(1500);
  assertEquals(f.sent.filter((s) => s.startsWith("INSERT")).length, 1, "sent once");
  const d = await pool.connect();
  d.release();
  assertEquals(w.clients.reduce((n, cl) => n + cl.sent.filter((s) => s.startsWith("INSERT")).length, 0), 1, "no client was sent the write again");
});

Deno.test("T3: a tagged statement has its named limit: slower than the default, faster than its own", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  const c = await pool.connect();
  (c as unknown as Fake).behave = (sql) => (sql.startsWith("SET") ? Promise.resolve({ rows: [] }) : { delay: 600 });
  const rows = (await c.queryObject("/*limit:scan*/ SELECT 1")).rows;
  assertEquals(rows.length, 1, "answered after 600 ms under limit:scan (900 + 100)");
  const e = await assertRejects(() => c.queryObject("SELECT 1"));
  assertInstanceOf(e, DbTimeoutError, "the same 600 ms without the tag is over the 300 ms default");
  c.release();
  await sleep(800); // the fake database's own 600 ms timer must end inside this test (no leaked timer on Deno 2.3.3)
});

Deno.test("T4: the server limit follows the statement: SET only on a change, never before COMMIT/ROLLBACK/SET, forgotten after a rollback", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  const c = await pool.connect();
  const f = c as unknown as Fake;
  const sets = () => f.sent.filter((s) => s.startsWith("SET statement_timeout"));
  await c.queryObject("SELECT 1");
  assertEquals(sets().length, 0, "the default is the start-up value: nothing to send");
  await c.queryObject("/*limit:scan*/ SELECT 2");
  assertEquals(sets(), ["SET statement_timeout = 900"], "the limit itself: the server cancels at the figure a read has today");
  await c.queryObject("/*limit:scan*/ SELECT 3");
  assertEquals(sets().length, 1, "same value: not sent again");
  await c.queryObject("SELECT 4");
  assertEquals(sets()[1], "SET statement_timeout = 300", "back to the default");
  await c.queryObject("BEGIN");
  await c.queryObject("/*limit:scan*/ SELECT 5");
  const n = sets().length;
  await c.queryObject("ROLLBACK");
  await c.queryObject("/*limit:scan*/ SELECT 6");
  assertEquals(sets().length, n + 1, "a rollback undid the SET made inside the transaction: it is sent again");
  const before = f.sent.length;
  await c.queryObject("COMMIT");
  await c.queryObject("SET LOCAL statement_timeout = 3000");
  await c.queryObject("ROLLBACK");
  assertEquals(f.sent.slice(before), ["COMMIT", "SET LOCAL statement_timeout = 3000", "ROLLBACK"], "no SET in front of COMMIT, SET or ROLLBACK");
  c.release();
});

Deno.test("T5: the server cancelled it (57014, an answered ERROR): the error is the server's, the connection is kept, nothing is retired", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  const c = await pool.connect();
  const f = c as unknown as Fake;
  f.behave = () => pgErr("ERROR", "57014");
  const e = await assertRejects(() => c.queryObject("UPDATE t SET a = 1"));
  assertInstanceOf(e, PostgresError);
  c.release();
  assertEquals(pool.generations, 1);
  assertEquals(f.ended, 0);
  assertEquals(f.sent.length, 1, "sent once");
});

Deno.test("T6: a transaction cut in its second statement: no COMMIT is sent, the ROLLBACK on the closed connection fails quietly, nothing leaks", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  const c = await pool.connect();
  const f = c as unknown as Fake;
  f.behave = (sql) => (sql.startsWith("INSERT INTO b") ? "hang" : Promise.resolve({ rows: [] }));
  let outcome: unknown;
  try {
    await c.queryObject("BEGIN");
    await c.queryObject("INSERT INTO a VALUES (1)");
    await c.queryObject("INSERT INTO b VALUES (2)");
    await c.queryObject("COMMIT");
  } catch (e) {
    outcome = e;
    try { await c.queryObject("ROLLBACK"); } catch { /* as withTransaction does */ }
  } finally {
    c.release();
  }
  assertInstanceOf(outcome, DbTimeoutError);
  assert(!f.sent.includes("COMMIT"), "COMMIT was never sent after the cut");
  assertEquals(pool.free, 4);
});

Deno.test("T7: a statement that answers in time costs no timer: nothing is left running", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  for (let i = 0; i < 20; i++) {
    const c = await pool.connect();
    await c.queryObject("SELECT 1");
    c.release();
  }
  assertEquals(pool.generations, 1);
  assertEquals(w.connects, 1, "one connection served all twenty");
});

Deno.test("T8: repeated cuts open no extra connection: one connect per retired generation, none by the timeout itself", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  for (let i = 0; i < 6; i++) {
    const c = await pool.connect();
    (c as unknown as Fake).behave = () => "hang";
    await assertRejects(() => c.queryObject("SELECT 1"), DbTimeoutError);
    c.release();
  }
  assertEquals(w.connects, 6, "connections made:" +  "each statement used one connect; a cut adds none");
  assertEquals(pool.free, 4);
});

Deno.test("T9: limits are named, ordered and the production default is the connect bound; the error says may-or-may-not", () => {
  assertEquals(QUERY_TIMEOUT_MS, CONNECT_BOUND_MS);
  assert(QUERY_TIMEOUT_MS < 25_000, "inside the anchor's 25 s");
  assert(CLIENT_GRACE_MS > 0 && CLIENT_GRACE_MS < QUERY_TIMEOUT_MS);
  assert(QUERY_TIMEOUT_MS >= 10_000, "never tighter than the 10 s a contract read has today");
  assert(QUERY_TIMEOUT_MS + CLIENT_GRACE_MS < 25_000, "the client answer is inside the anchor's 25 s");
  assert(QUERY_TIMEOUT_MS < SCAN_QUERY_TIMEOUT_MS && SCAN_QUERY_TIMEOUT_MS < LOCK_QUERY_TIMEOUT_MS && LOCK_QUERY_TIMEOUT_MS < BULK_QUERY_TIMEOUT_MS);
  assertEquals(limitOf("SELECT 1"), QUERY_TIMEOUT_MS);
  assertEquals(limitOf("/*limit:scan*/ SELECT 1"), SCAN_QUERY_TIMEOUT_MS);
  assertEquals(limitOf("  /* limit:bulk */ INSERT"), BULK_QUERY_TIMEOUT_MS);
  assertEquals(limitOf("/*limit:nope*/ SELECT 1"), QUERY_TIMEOUT_MS, "an unknown tag is the default (T10 keeps it from shipping)");
  assertEquals(tagOf("SELECT /*limit:scan*/ 1"), null, "only a LEADING tag counts");
});

Deno.test("T10: every limit tag written in src/ names a real limit; the tagged statements are listed", async () => {
  const found: string[] = [];
  async function walk(dir: string) {
    for await (const e of Deno.readDir(dir)) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory) await walk(p);
      else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts") && !p.endsWith("db/limits.ts")) {
        const t = await Deno.readTextFile(p);
        for (const m of t.matchAll(/\/\*limit:([a-z]+)\*\//g)) found.push(`${p}:${m[1]}`);
      }
    }
  }
  await walk(decodeURIComponent(new URL("..", import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1"));
  assert(found.length > 0, "the long statements are tagged");
  for (const f of found) assert(f.split(":").pop()! in LIMITS, `unknown limit tag in ${f}`);
});

Deno.test("T11: the start-up server limit is set in pool_params.ts from the same number the pool gets, and both pools use pool_params.ts", async () => {
  const t = await Deno.readTextFile(new URL("./pool_params.ts", import.meta.url));
  assert(/options:\s*\{\s*statement_timeout:\s*String\(statementTimeoutMs\),\s*jit:\s*"off"\s*\}/.test(t), "the start-up options: the server limit and jit off");
  assert(/const ms = opts\.queryTimeoutMs \?\? QUERY_TIMEOUT_MS;[\s\S]*poolParams\(conn, ms\)[\s\S]*queryTimeoutMs: ms/.test(t), "the pool and the option take one number");
  const p = await Deno.readTextFile(new URL("./pool.ts", import.meta.url));
  assert(/protectedPool\(/.test(p) && !/statement_timeout/.test(p), "the main pool takes the default from pool_params.ts");
});

Deno.test("T13: the upload pool has its own named limit, above the request's own clock at the body cap; a payload insert slower than the general limit is stored", async () => {
  const { storeLimits } = await import("../util/upload_store.ts");
  const { UPLOAD_QUERY_TIMEOUT_MS } = await import("./limits.ts");
  const cap = 32;
  assert(storeLimits.baseMs + storeLimits.perMiBMs * cap < UPLOAD_QUERY_TIMEOUT_MS, "the request's own clock (156 s at 32 MiB) ends first");
  assert(storeLimits.readMs < UPLOAD_QUERY_TIMEOUT_MS && UPLOAD_QUERY_TIMEOUT_MS > QUERY_TIMEOUT_MS);
  const w = await Deno.readTextFile(new URL("../util/upload_store_worker.ts", import.meta.url));
  assert(/protectedPool\(conn, 2, \{\s*queryTimeoutMs: UPLOAD_QUERY_TIMEOUT_MS,/.test(w), "the worker's pool is built with the upload limit");
  // the same shape with short limits: the INSERT of a payload takes 600 ms; general limit 300 ms (cut), upload limit 900 ms (stored)
  for (const [limit, stored] of [[300, false], [900, true]] as const) {
    const wd = world();
    const pool = new ResilientPool(wd.factory, 2, { queryTimeoutMs: limit, clientGraceMs: 100, queryLimits: {} });
    const c = await pool.connect();
    (c as unknown as Fake).behave = (sql) => (sql.startsWith("INSERT INTO import_job_payloads") ? { delay: 600 } : Promise.resolve({ rows: [] }));
    const r = await c.queryObject("INSERT INTO import_job_payloads VALUES (1)").then(() => "stored", (e) => (e instanceof DbTimeoutError ? "cut" : "other"));
    assertEquals(r, stored ? "stored" : "cut");
    c.release();
    await sleep(700);
  }
});

Deno.test("T12: textcheck twice() does not send a write again after a DbTimeoutError", async () => {
  const { twice } = await import("../textcheck/start.ts");
  let n = 0;
  await assertRejects(() => twice(() => { n++; return Promise.reject(new DbTimeoutError(10, null)); }), DbTimeoutError);
  assertEquals(n, 1);
  let m = 0;
  assertEquals(await twice(() => { m++; return m === 1 ? Promise.reject(new Error("x")) : Promise.resolve(7); }), 7, "another error is still tried once more");
});

// ---- test 1, S2: our own busy thread is not the database's silence ----
const busy = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end) { /* the request thread encoding a big value */ } };

Deno.test("T14: a deadline that fires late because the event loop was blocked waits once more for the answer already waiting; a frozen database is still cut at the bound", async () => {
  // limit 300 + grace 100 = bound 400 ms; the loop is blocked from 250 to 1000 ms; the answer is due at 450 ms (after the bound, before the loop is free again)
  const w = world();
  const pool = new ResilientPool(w.factory, 4, { ...OPTS, loopLagMs: 100 });
  const c = await pool.connect();
  (c as unknown as Fake).behave = (sql) => (sql.startsWith("SET") ? Promise.resolve({ rows: [] }) : { delay: 450 });
  setTimeout(() => busy(750), 250);
  const rows = (await c.queryObject("SELECT big")).rows;
  assertEquals(rows.length, 1, "the answer that arrived while the loop was blocked is taken, not cut");
  c.release();
  assertEquals(pool.generations, 1, "nothing was cut or retired");
  // the same pool, the database frozen and the loop free: cut at the bound
  const d = await pool.connect();
  (d as unknown as Fake).behave = () => "hang";
  const t0 = performance.now();
  const e = await assertRejects(() => d.queryObject("SELECT frozen"));
  assertInstanceOf(e, DbTimeoutError);
  const took = performance.now() - t0;
  assert(took >= 350 && took < 3500, `cut at the bound (${took} ms)`);
  d.release();
  await sleep(500);
});

Deno.test("T15: a cut closes the connection AT THE DEADLINE, before the caller releases it (a later statement of the same transaction must not reach the database)", async () => {
  const w = world();
  const pool = new ResilientPool(w.factory, 4, OPTS);
  const c = await pool.connect();
  const f = c as unknown as Fake;
  f.behave = () => "hang";
  await assertRejects(() => c.queryObject("INSERT INTO t VALUES (1)"), DbTimeoutError);
  assert(f.ended >= 1, "the connection was ended at the deadline, before release()");
  c.release();
});

Deno.test("T16: no deadline timer is left running after an answered statement (counted on the timers the pool arms, so the same verdict on Deno 2.8 and 2.3.3)", async () => {
  const set = globalThis.setTimeout, clear = globalThis.clearTimeout;
  const live = new Set<unknown>();
  // deno-lint-ignore no-explicit-any
  (globalThis as any).setTimeout = (fn: any, ms?: number, ...r: unknown[]) => { const id = set(fn, ms, ...r); if (ms === 400) live.add(id); return id; };
  // deno-lint-ignore no-explicit-any
  (globalThis as any).clearTimeout = (id: any) => { live.delete(id); return clear(id); };
  try {
    const w = world();
    const pool = new ResilientPool(w.factory, 4, OPTS); // limit 300 + grace 100 = the 400 ms deadline timer
    for (let i = 0; i < 5; i++) {
      const c = await pool.connect();
      await c.queryObject("SELECT 1");
      c.release();
    }
    assertEquals(live.size, 0, "a deadline timer (400 ms) was left armed after the answer");
  } finally {
    globalThis.setTimeout = set;
    globalThis.clearTimeout = clear;
  }
});

Deno.test({ name: "T17: the same with a REAL socket: a server in another thread answers (2 MiB) while this loop is blocked; the answer is waiting in the socket, and takes several turns of the loop to read, when the late timer fires", sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const code = `const l = Deno.listen({ hostname: "127.0.0.1", port: 0 }); postMessage(l.addr.port);
    for await (const c of l) { (async () => { const b = new Uint8Array(1); await c.read(b); await new Promise((r) => setTimeout(r, 450)); const chunk = new Uint8Array(65536); for (let i = 0; i < 32; i++) await c.write(chunk); })(); }`; // a 2 MiB answer
  const url = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
  const wk = new Worker(url, { type: "module" });
  const port = await new Promise<number>((r) => { wk.onmessage = (e) => r(e.data as number); });
  try {
    const mk = () => ({
      // a fake client whose statement goes over a real socket: write one byte, wait for the answer byte
      connect: async () => {
        const conn = await Deno.connect({ hostname: "127.0.0.1", port });
        const self = {
          queryObject: async (sql: string) => { if (sql.startsWith("SET")) return { rows: [] }; await conn.write(new Uint8Array([1])); const b = new Uint8Array(65536); let n = 0; while (n < 32 * 65536) { const k = await conn.read(b); if (k === null) break; n += k; } return { rows: [{ a: n }] }; },
          queryArray: () => Promise.resolve({ rows: [] }), end: () => { try { conn.close(); } catch { /* closed */ } return Promise.resolve(); }, release: () => {},
        };
        return self as unknown as import("postgres").PoolClient;
      },
    });
    const pool = new ResilientPool(() => mk(), 2, { queryTimeoutMs: 1000, queryLimits: LIM, clientGraceMs: 100, loopLagMs: 100 }); // bound 1100 ms; the server answers at 450 ms; the loop is blocked from 100 ms to 3100 ms (lag 2 s)
    const c = await pool.connect();
    setTimeout(() => busy(3000), 100);
    const r = await c.queryObject("SELECT big");
    assertEquals((r.rows[0] as { a: number }).a, 32 * 65536, "the 2 MiB answer waiting in the socket was read whole, not cut");
    c.release();
  } finally { wk.terminate(); URL.revokeObjectURL(url); }
} });

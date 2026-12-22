// deno test --no-check src/db/resilient_pool_test.ts - rw-wb-db-pool-reconnect. No database: fake library pools.
// The fake reproduces the two library behaviours the fix exists for (deno-postgres v0.19.3 DeferredAccessStack): a client whose socket died still
// says `connected`, and a pop() whose reconnect fails drops the client for good.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PostgresError } from "postgres";
import { isConnectionBroken, ResilientPool } from "./resilient_pool.ts";
import { dbHealthy } from "./pool.ts";

type FakeClient = {
  id: number;
  ended: number;
  released: number;
  failWith: unknown | null;
  queryObject: (sql: string) => Promise<{ rows: unknown[] }>;
  queryArray: (sql: string) => Promise<{ rows: unknown[] }>;
  end: () => Promise<void>;
  release: () => void;
};
function fakeWorld() {
  const w = { dbUp: true, pools: [] as { clients: FakeClient[]; lost: number; connects: number }[], next: 0 };
  const factory = () => {
    const pool = { clients: [] as FakeClient[], lost: 0, connects: 0 };
    w.pools.push(pool);
    const idle: FakeClient[] = [];
    return {
      // the library's stack: pops an idle client or makes one; a failed (re)connect throws and the client is NOT put back (the lost slot)
      connect: () => {
        pool.connects++;
        if (!w.dbUp) { pool.lost++; return Promise.reject(new Error("connection refused")); }
        let c = idle.pop();
        if (!c) {
          const f: FakeClient = {
            id: ++w.next, ended: 0, released: 0, failWith: null,
            queryObject: (sql: string) => { if (f.failWith) return Promise.reject(f.failWith); return Promise.resolve({ rows: [{ sql }] }); },
            queryArray: (sql: string) => { if (f.failWith) return Promise.reject(f.failWith); return Promise.resolve({ rows: [[sql]] }); },
            end: () => { f.ended++; return Promise.resolve(); },
            release: () => { f.released++; idle.push(f); },
          };
          pool.clients.push(f);
          c = f;
        }
        return Promise.resolve(c as unknown as import("postgres").PoolClient);
      },
    };
  };
  return { w, factory };
}
const pgErr = (severity: string, code: string) => new PostgresError({ severity, code, message: `lab ${code}` } as never);

Deno.test("a dead socket (reset / EOF / FATAL 57P01) retires the generation; the next connect() is a fresh one", async () => {
  for (const err of [new Error("Connection reset by peer"), new Deno.errors.UnexpectedEof("eof"), pgErr("FATAL", "57P01")]) {
    const { w, factory } = fakeWorld();
    const pool = new ResilientPool(factory);
    const a = await pool.connect();
    const idle = await pool.connect(); // a second, idle one
    idle.release();
    (a as unknown as FakeClient).failWith = err;
    await assertRejects(() => a.queryObject("SELECT 1"));
    a.release();
    assertEquals(pool.generations, 2, "the failed client's generation is retired");
    assert((idle as unknown as FakeClient).ended >= 1, "the idle client of the retired generation is closed");
    assert((a as unknown as FakeClient).ended >= 1, "the failed client is closed on release, not reused");
    const b = await pool.connect();
    assertEquals(w.pools.length, 2, "the new connect() came from a fresh library pool");
    assert((b as unknown as FakeClient) !== (a as unknown as FakeClient));
    assertEquals((await b.queryObject("SELECT 2")).rows.length, 1);
    b.release();
  }
});

Deno.test("a statement error the server answered (ERROR) keeps its connection", async () => {
  const { w, factory } = fakeWorld();
  const pool = new ResilientPool(factory);
  const a = await pool.connect();
  (a as unknown as FakeClient).failWith = pgErr("ERROR", "42P01"); // undefined_table
  await assertRejects(() => a.queryObject("SELECT * FROM nope"));
  (a as unknown as FakeClient).failWith = null;
  a.release();
  assertEquals(pool.generations, 1);
  assertEquals((a as unknown as FakeClient).ended, 0);
  const b = await pool.connect();
  assertEquals(b, a, "the same healthy client is reused");
  assertEquals(w.pools.length, 1);
  b.release();
});

Deno.test("a failed connect (database down) does not lose slots: after the database is back the pool serves, however many connects failed", async () => {
  const { w, factory } = fakeWorld();
  const pool = new ResilientPool(factory);
  w.dbUp = false;
  for (let i = 0; i < 40; i++) await assertRejects(() => pool.connect(), Error, "connection refused"); // far more than the pool size of 8
  w.dbUp = true;
  const c = await pool.connect();
  assertEquals((await c.queryObject("SELECT 1")).rows.length, 1);
  c.release();
  assertEquals(pool.generations, 41, "every failed connect retired its generation");
});

Deno.test("a client borrowed by a request in flight when its generation is retired is closed on release", async () => {
  const { factory } = fakeWorld();
  const pool = new ResilientPool(factory);
  const busy = await pool.connect();
  const dead = await pool.connect();
  (dead as unknown as FakeClient).failWith = new Error("broken pipe");
  await assertRejects(() => dead.queryObject("SELECT 1"));
  dead.release(); // retires the generation while `busy` is still out
  assertEquals((busy as unknown as FakeClient).ended, 0, "a borrowed client is not closed under its user");
  busy.release();
  assertEquals((busy as unknown as FakeClient).ended, 1, "closed once it is handed back");
});

Deno.test("isConnectionBroken", () => {
  assert(isConnectionBroken(new Error("x")));
  assert(isConnectionBroken(pgErr("FATAL", "57P01")));
  assert(isConnectionBroken(pgErr("ERROR", "08006")));
  assert(!isConnectionBroken(pgErr("ERROR", "23505")));
  assert(!isConnectionBroken(pgErr("ERROR", "42601")));
});

Deno.test("dbHealthy is false on a failing probe and true on a succeeding one", async () => {
  assertEquals(await dbHealthy(() => Promise.reject(new Error("down"))), false);
  assertEquals(await dbHealthy(() => Promise.resolve([{ "?column?": 1 }])), true);
});

// The library's own behaviour, pinned against the REAL driver (no database: a closed local port, so every connect is refused at once). Case 1
// is the cause of the 2026-12-20 outage: after pool-size failed connects the library's pool never answers again. Case 2 is the same traffic
// through ResilientPool: every connect is refused at once, however many there are.
import { Pool } from "postgres";
const closedPort = { hostname: "127.0.0.1", port: 1, database: "x", user: "x", password: "x" };
const within = async (ms: number, p: Promise<unknown>): Promise<"answered" | "hung"> => {
  let t: number | undefined;
  const r = await Promise.race([p.then(() => "answered" as const, () => "answered" as const), new Promise<"hung">((res) => { t = setTimeout(() => res("hung"), ms); })]);
  clearTimeout(t);
  return r;
};
Deno.test("PIN: the library's lazy Pool loses a slot per failed connect and hangs once all are lost", async () => {
  const pool = new Pool(closedPort, 3, true);
  for (let i = 0; i < 3; i++) assertEquals(await within(3000, pool.connect()), "answered", `connect ${i + 1} is refused`);
  assertEquals(await within(1500, pool.connect()), "hung", "the 4th connect waits for a client that never comes back");
});
Deno.test("ResilientPool over the real driver: refused connects keep being refused (never a hang), more than the pool size", async () => {
  const pool = new ResilientPool(() => new Pool(closedPort, 3, true));
  for (let i = 0; i < 5; i++) assertEquals(await within(5000, pool.connect()), "answered", `connect ${i + 1} answers`);
  assertEquals(pool.generations, 6);
});

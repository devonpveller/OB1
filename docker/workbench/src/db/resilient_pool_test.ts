// deno test --no-check src/db/resilient_pool_test.ts - rw-wb-db-pool-reconnect. No database: fake library pools.
// The fake reproduces the two library behaviours the fix exists for (deno-postgres v0.19.3 DeferredAccessStack): a client whose socket died still
// says `connected`, and a pop() whose reconnect fails drops the client for good.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PostgresError } from "postgres";
import { CONNECT_BOUND_MS, isConnectionBroken, ResilientPool } from "./resilient_pool.ts";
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
  assert(!isConnectionBroken(pgErr("ERROR", "08P01")), "08P01 is how Postgres answers a wrong argument count: an answered ERROR keeps its connection");
  assert(!isConnectionBroken(pgErr("ERROR", "08006")), "an answered ERROR keeps its connection whatever its code");
  assert(isConnectionBroken(pgErr("PANIC", "XX000")));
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

// ---- fix round 1 (test 1 D1/D2): callers queued beyond the pool size, and a connect() that never answers ----
// A fake that behaves like the library's pool where it matters: `size` slots, callers beyond them wait in ITS queue until a client is released,
// and a connect that fails while the database is down loses its slot for good.
function libraryLikeWorld(size: number) {
  const w = { dbUp: true, hang: false, pools: 0, made: [] as FakeClient[], late: [] as (() => void)[] };
  const factory = () => {
    w.pools++;
    const stack: (FakeClient | null)[] = Array.from({ length: size }, () => null);
    const queue: ((c: FakeClient | null) => void)[] = [];
    const make = (): FakeClient => {
      const f: FakeClient = {
        id: w.made.length + 1, ended: 0, released: 0, failWith: null,
        queryObject: (sql: string) => f.failWith ? Promise.reject(f.failWith) : Promise.resolve({ rows: [{ sql }] }),
        queryArray: (sql: string) => f.failWith ? Promise.reject(f.failWith) : Promise.resolve({ rows: [[sql]] }),
        end: () => { f.ended++; return Promise.resolve(); },
        release: () => { f.released++; const q = queue.shift(); if (q) q(f); else stack.push(f); },
      };
      w.made.push(f);
      return f;
    };
    return {
      connect: async () => {
        const got = stack.length ? stack.pop()! : await new Promise<FakeClient | null>((res) => queue.push(res));
        if (!w.dbUp) throw new Error("connection refused"); // the slot is NOT pushed back: lost
        if (w.hang) return await new Promise<never>((_, rej) => w.late.push(() => rej(new Error("never"))));
        return (got ?? make()) as unknown as import("postgres").PoolClient;
      },
    };
  };
  return { w, factory };
}
const settle = (p: Promise<unknown>) => p.then(() => "ok" as const, () => "err" as const);

Deno.test("D1: callers queued beyond the pool size are ALL answered across an outage (3, 8 and 30 callers on a pool of 3, 8)", async () => {
  for (const [size, callers] of [[3, 10], [8, 30], [8, 60]]) {
    const { w, factory } = libraryLikeWorld(size);
    const pool = new ResilientPool(factory, size, { connectBoundMs: 2000 });
    w.dbUp = false;
    const during = Array.from({ length: callers }, () => settle(pool.connect()));
    // the database is back 100 ms in; callers still queued then must still be answered. Every timer is awaited or cleared (Deno 2.3.3 leak check).
    const back = new Promise<void>((r) => setTimeout(() => { w.dbUp = true; r(); }, 100));
    let guard: ReturnType<typeof setTimeout> | undefined;
    const answers = await Promise.race([Promise.all(during), new Promise<"hung">((r) => { guard = setTimeout(() => r("hung"), 4000); })]);
    clearTimeout(guard);
    await back;
    assert(answers !== "hung", `${callers} callers on ${size} slots: all answered, none left on a retired generation`);
    w.dbUp = true;
    // after the outage the pool serves a burst larger than its size, each borrower releasing when done
    const after = await Promise.all(Array.from({ length: callers }, async () => { const c = await pool.connect(); await c.queryObject("SELECT 1"); c.release(); return "ok"; }));
    assertEquals(after.length, callers);
    assertEquals(pool.waiting, 0);
  }
});

Deno.test("D1: the permit queue is FIFO and every waiter gets a client as borrowers release", async () => {
  const { factory } = libraryLikeWorld(2);
  const pool = new ResilientPool(factory, 2, { connectBoundMs: 2000 });
  const order: number[] = [];
  const run = async (i: number) => { const c = await pool.connect(); order.push(i); await new Promise((r) => setTimeout(r, 5)); c.release(); };
  await Promise.all([0, 1, 2, 3, 4, 5].map(run));
  assertEquals(order.length, 6);
  assertEquals(order.slice(0, 2).sort(), [0, 1], "the first two borrow at once");
  assertEquals(order.slice(2), [2, 3, 4, 5], "the rest in arrival order");
});

Deno.test("connect() has a named upper bound: a caller with no permit is rejected, and the permit is not lost", async () => {
  const { factory } = libraryLikeWorld(1);
  const pool = new ResilientPool(factory, 1, { connectBoundMs: 80 });
  const held = await pool.connect();
  const t0 = Date.now();
  await assertRejects(() => pool.connect(), Error, "no connection free within 80 ms");
  assert(Date.now() - t0 < 1000);
  assertEquals(pool.waiting, 0, "a rejected waiter leaves the queue");
  held.release();
  const again = await pool.connect(); // the permit came back
  again.release();
});

Deno.test("connect() has a named upper bound: a connect that never answers is rejected; a client arriving after that is closed, not leaked", async () => {
  const { w, factory } = libraryLikeWorld(2);
  const pool = new ResilientPool(factory, 2, { connectBoundMs: 80 });
  // a connect that answers late: the fake resolves it after the caller gave up
  let late!: (c: unknown) => void;
  const lateClient = { ended: 0, released: 0, end() { this.ended++; return Promise.resolve(); }, release() { this.released++; }, queryObject: () => Promise.resolve({ rows: [] }), queryArray: () => Promise.resolve({ rows: [] }) };
  const slow = new ResilientPool(() => ({ connect: () => new Promise((res) => { late = res as (c: unknown) => void; }) as never }), 2, { connectBoundMs: 80 });
  await assertRejects(() => slow.connect(), Error, "did not answer within 80 ms");
  assertEquals(slow.generations, 2, "a connect that did not answer retires its generation");
  late(lateClient);
  await new Promise((r) => setTimeout(r, 20));
  assertEquals(lateClient.ended, 1, "the late client is closed");
  assertEquals(lateClient.released, 1, "and handed back, not leaked");
  void w; void pool;
});

Deno.test("a release() twice does not hand out two permits", async () => {
  const { factory } = libraryLikeWorld(1);
  const pool = new ResilientPool(factory, 1, { connectBoundMs: 80 });
  const a = await pool.connect();
  a.release();
  a.release();
  const b = await pool.connect();
  await assertRejects(() => pool.connect(), Error, "no connection free");
  b.release();
});

// D2 candidate (b), against the REAL driver: a database that is shutting down can accept the TCP connection and never answer the startup
// message (the kernel completes the handshake, the postmaster no longer forks backends). The library has no connect timeout, so connect() waits
// until the peer goes away. The lab sees it as one request with no answer for as long as the container takes to stop.
Deno.test("D2: a server that accepts the connection and never answers: connect() is rejected at the bound", async () => {
  const srv = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (srv.addr as Deno.NetAddr).port;
  const held: Deno.Conn[] = [];
  (async () => { try { for await (const c of srv) held.push(c); } catch { /* closed */ } })();
  try {
    const params = { hostname: "127.0.0.1", port, database: "x", user: "x", password: "x" };
    // the library alone: no answer for as long as the peer keeps the socket open
    assertEquals(await within(1200, new Pool(params, 2, true).connect()), "hung", "PIN: the library's connect() has no timeout");
    const pool = new ResilientPool(() => new Pool(params, 2, true), 2, { connectBoundMs: 400 });
    const t0 = Date.now();
    await assertRejects(() => pool.connect(), Error, "did not answer within 400 ms");
    assert(Date.now() - t0 < 1500, "rejected at the bound");
    // eight callers on a pool of 2: every one is answered (rejected) within about the bound times the waves, none left waiting
    const many = Array.from({ length: 8 }, () => within(8000, pool.connect()));
    assertEquals((await Promise.all(many)).filter((x) => x === "hung").length, 0);
  } finally {
    srv.close();
    for (const c of held) { try { c.close(); } catch { /* closed */ } }
  }
});

Deno.test("the production connect bound is named and under the 25 s an in-flight request may take (anchor, amended 2026-12-21)", () => {
  assert(CONNECT_BOUND_MS > 0 && CONNECT_BOUND_MS <= 20_000, `CONNECT_BOUND_MS=${CONNECT_BOUND_MS}`);
});

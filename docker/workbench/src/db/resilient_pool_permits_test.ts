// deno test --allow-env --allow-read --allow-net src/db/resilient_pool_permits_test.ts - rw-wb-db-pool-reconnect, fix round 2 (test 2: D4 and the abandoned connects).
// The permit logic itself: no more than `size` callers admitted, waiting and connecting share one bound, a double release is harmless, and the
// cap on unanswered connect attempts. No database. Every timer is awaited or cleared (the image's Deno 2.3.3 leak check; the host's 2.8 does not notice).
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import type { PoolClient } from "postgres";
import { MAX_UNANSWERED_CONNECTS, ResilientPool } from "./resilient_pool.ts";

type Fake = { id: number; ended: number; released: number; queryObject: () => Promise<{ rows: unknown[] }>; queryArray: () => Promise<{ rows: unknown[] }>; end: () => Promise<void>; release: () => void };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const asClient = (f: Fake) => f as unknown as PoolClient;

// a library pool that behaves like the real one where it matters: `size` slots, its own queue, always answers
function plainWorld(size: number) {
  const made: Fake[] = [];
  const stack: (Fake | null)[] = Array.from({ length: size }, () => null);
  const queue: ((c: Fake | null) => void)[] = [];
  const make = (): Fake => {
    const f: Fake = {
      id: made.length + 1, ended: 0, released: 0,
      queryObject: () => Promise.resolve({ rows: [] }), queryArray: () => Promise.resolve({ rows: [] }),
      end: () => { f.ended++; return Promise.resolve(); },
      release: () => { f.released++; const q = queue.shift(); if (q) q(f); else stack.push(f); },
    };
    made.push(f);
    return f;
  };
  const connect = async () => asClient((stack.length ? stack.pop()! : await new Promise<Fake | null>((res) => queue.push(res))) ?? make());
  return { made, factory: () => ({ connect }) };
}

Deno.test("release() twice is harmless: no second permit, and the library's stack never holds the client twice", async () => {
  const { made, factory } = plainWorld(2);
  const pool = new ResilientPool(factory, 2, { connectBoundMs: 80 });
  const a = await pool.connect();
  a.release();
  a.release();
  assertEquals(pool.free, 2);
  assertEquals(made[0].released, 1, "the library saw one release");
  const x = await pool.connect();
  const y = await pool.connect();
  assert(x !== y, "two callers never share one client");
  x.release();
  y.release();
  assertEquals(pool.free, 2);
});

Deno.test("D4/P5: never more than `size` callers are admitted, also after waiters were served by a hand-over", async () => {
  const { factory } = plainWorld(2);
  const pool = new ResilientPool(factory, 2, { connectBoundMs: 150 });
  const a = await pool.connect();
  const b = await pool.connect();
  const w1 = pool.connect();
  const w2 = pool.connect();
  assertEquals(pool.waiting, 2);
  a.release(); // the permit goes straight to w1
  const c = await w1;
  assertEquals(pool.free, 0, "a permit handed to a waiter is not ALSO counted free");
  b.release();
  const d = await w2;
  assertEquals(pool.free, 0);
  const w3 = pool.connect(); // two are borrowing: a third must wait
  assertEquals(pool.waiting, 1, "a third borrower is not admitted");
  await assertRejects(() => w3, Error, "no connection free");
  c.release();
  d.release();
  assertEquals(pool.free, 2);
});

Deno.test("D4/P7: waiting for a permit and connecting share ONE bound", async () => {
  // size 1, bound 300 ms: the waiter gets the permit after ~200 ms and its connect never answers: it ends ~300 ms after it started, not ~500
  const { factory } = plainWorld(1);
  const inner = factory();
  let hang = false;
  const pool = new ResilientPool(() => ({ connect: () => (hang ? new Promise<PoolClient>(() => {}) : inner.connect()) }), 1, { connectBoundMs: 300, maxUnanswered: 99 });
  const held = await pool.connect();
  const t0 = Date.now();
  const waiter = pool.connect().then(() => "ok", (e: Error) => e.message);
  await sleep(200);
  hang = true;
  held.release();
  const msg = await waiter;
  const took = Date.now() - t0;
  assert(String(msg).includes("did not answer"), String(msg));
  assert(took < 430, `waiting plus connecting took ${took} ms: one bound of 300 ms, not two`);
});

// a database that accepts the connection and never answers; `silent = false` makes it answer from then on
function silentWorld() {
  const w = { silent: true, calls: 0, pending: [] as { ok: () => void; no: () => void }[], clients: [] as Fake[] };
  const factory = () => ({
    connect: () => {
      w.calls++;
      return new Promise<PoolClient>((res, rej) => {
        const mk = () => {
          const f: Fake = {
            id: w.clients.length + 1, ended: 0, released: 0,
            queryObject: () => Promise.resolve({ rows: [] }), queryArray: () => Promise.resolve({ rows: [] }),
            end: () => { f.ended++; return Promise.resolve(); }, release: () => { f.released++; },
          };
          w.clients.push(f);
          return asClient(f);
        };
        if (!w.silent) return res(mk());
        w.pending.push({ ok: () => res(mk()), no: () => rej(new Error("reset by peer")) });
      });
    },
  });
  return { w, factory };
}

Deno.test("cap: past the cap of unanswered attempts a caller fails AT ONCE with the same clean error and opens no socket", async () => {
  const { w, factory } = silentWorld();
  const pool = new ResilientPool(factory, 8, { connectBoundMs: 40, maxUnanswered: 3, probeIntervalMs: 100000 });
  for (let i = 0; i < 3; i++) await assertRejects(() => pool.connect(), Error, "did not answer within 40 ms");
  assertEquals(pool.unanswered, 3);
  assertEquals(w.calls, 3);
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) await assertRejects(() => pool.connect(), Error, "did not answer within 40 ms");
  assert(Date.now() - t0 < 30, "refused at once");
  assertEquals(w.calls, 3, "no further attempt (socket) was opened");
  assertEquals(pool.free, 8, "a refused caller gives its permit back");
  assert(MAX_UNANSWERED_CONNECTS > 0 && MAX_UNANSWERED_CONNECTS <= 8, "the named cap is small and below the default pool size");
});

Deno.test("cap: attempts that settle or die free their place (no wedge)", async () => {
  const { w, factory } = silentWorld();
  const pool = new ResilientPool(factory, 8, { connectBoundMs: 40, maxUnanswered: 3, probeIntervalMs: 100000 });
  for (let i = 0; i < 3; i++) await assertRejects(() => pool.connect(), Error, "did not answer");
  await assertRejects(() => pool.connect(), Error, "still unanswered");
  w.pending[0].no(); // one dies
  await sleep(5);
  assertEquals(pool.unanswered, 2);
  w.silent = false;
  const c = await pool.connect(); // a place is free: this caller connects, and the answer clears the rest
  assertEquals(pool.unanswered, 0);
  c.release();
  w.pending[1].ok();
  w.pending[2].ok(); // the late ones answer: their clients are closed, not leaked
  await sleep(10);
  assertEquals(w.clients.filter((x) => x.ended > 0).length, 2);
});

Deno.test("cap: a recovered database is used straight away, even if the old attempts never settle (one probe per interval)", async () => {
  const { w, factory } = silentWorld();
  const pool = new ResilientPool(factory, 8, { connectBoundMs: 30, maxUnanswered: 2, probeIntervalMs: 120 });
  for (let i = 0; i < 2; i++) await assertRejects(() => pool.connect(), Error, "did not answer");
  await assertRejects(() => pool.connect(), Error, "still unanswered"); // capped: nothing opened
  assertEquals(w.calls, 2);
  w.silent = false; // the database is back; the two old sockets are dead and will never settle
  await sleep(140); // the probe interval passes
  const c = await pool.connect(); // the probe: answered
  assertEquals(pool.unanswered, 0, "an answered attempt clears the count");
  const d = await pool.connect(); // and the next caller connects at once
  c.release();
  d.release();
  assertEquals(w.calls, 4);
});

Deno.test("cap: only one probe at a time while capped, even when the interval has passed but the probe is still in flight", async () => {
  const { w, factory } = silentWorld();
  const pool = new ResilientPool(factory, 8, { connectBoundMs: 150, maxUnanswered: 1, probeIntervalMs: 5 });
  const first = pool.connect().then(() => "ok", (e: Error) => e.message); // the attempt that fills the cap: hangs for 150 ms
  await sleep(10);
  assertEquals(w.calls, 1);
  const results = await Promise.all([1, 2, 3, 4].map(() => pool.connect().then(() => "ok", (e: Error) => e.message)));
  // the first attempt is not abandoned yet, so nothing is capped: all four open their own attempt (this is the first wave)
  assertEquals(w.calls, 5);
  await first;
  void results;
  // now the cap holds (5 unanswered); the interval passes; ONE probe goes out and stays in flight; the callers behind it are refused
  await sleep(10);
  const calls0 = w.calls;
  const probe = pool.connect().then(() => "ok", (e: Error) => e.message);
  await sleep(20); // the interval (5 ms) has passed again, the probe (150 ms) is still in flight
  const behind = await Promise.all([1, 2, 3].map(() => pool.connect().then(() => "ok", (e: Error) => e.message)));
  assertEquals(w.calls - calls0, 1, "only the probe opened an attempt"); // q10
  assertEquals(behind.filter((m) => m.includes("not opening another")).length, 3);
  await probe;
});

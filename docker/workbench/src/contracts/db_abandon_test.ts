// deno test --no-check src/contracts/db_abandon_test.ts - rw-topics-pool-bound, part 1: poolDb(pool, signal), the Db the topics list loads through.
// A fake pool whose connections can be made silent (a half-open TCP connection: the query is sent and never answered, or the connect never
// returns). No database. What the real driver gives us (deno-postgres v0.19.3, read from its source): a PoolClient has a public end() that
// closes the socket and marks the client not connected, and release() hands it back; the pool reconnects a client that is not connected the next
// time it is handed out. So "drop the connection" = end(), then release().
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { ABANDONED, dropTiming, poolDb } from "./db.ts";
import { TopicsCache } from "./logic/topics_cache.ts";

type Fake = {
  id: number;
  connected: boolean;
  ended: number;
  released: number;
  silent: boolean;
  queries: string[];
  calls: [string, unknown[] | undefined][];
  queryObject: (sql: string, args?: unknown[]) => Promise<{ rows: unknown[] }>;
  end: () => Promise<void>;
  release: () => void;
};
function fakePool() {
  const clients: Fake[] = [];
  const state = { connectSilent: false, connects: 0, lateConnect: [] as (() => void)[] };
  const mk = (): Fake => {
    const f: Fake = {
      id: clients.length + 1, connected: true, ended: 0, released: 0, silent: false, queries: [], calls: [],
      queryObject: (sql: string, args?: unknown[]) => {
        f.queries.push(sql);
        f.calls.push([sql, args]);
        if (f.silent) return new Promise(() => {}); // half-open: never answers
        return Promise.resolve({ rows: [{ sql }] });
      },
      end: () => { f.ended++; f.connected = false; return Promise.resolve(); },
      release: () => { f.released++; },
    };
    clients.push(f);
    return f;
  };
  const pool = {
    connect: () => {
      state.connects++;
      if (state.connectSilent) {
        return new Promise<never>((resolve) => state.lateConnect.push(() => resolve(mk() as never)));
      }
      return Promise.resolve(mk() as never);
    },
  };
  return { pool, clients, state };
}

Deno.test("poolDb(signal): the silent-connection case - abort drops the connection (end + release) and the call rejects with the abandon error", async () => {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const db = poolDb(pool, ac.signal);
  // the pool hands out a connection that will never answer
  const origConnect = pool.connect;
  pool.connect = () => origConnect().then((c) => { (c as unknown as Fake).silent = true; return c; });
  const q = db.query("SELECT 1");
  const rejected = assertRejects(() => q, Error, ABANDONED);
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(clients[0].ended, 0, "still waiting: nothing is dropped before the abandon");
  ac.abort();
  await rejected;
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(clients[0].ended, 1, "the silent connection was closed");
  assertEquals(clients[0].released, 1, "and handed back to the pool (which reconnects a closed client on its next use)");
  assertEquals(clients[0].connected, false);
});

Deno.test("poolDb(signal): a tx whose COMMIT never answers is abandoned the same way, and no ROLLBACK is sent on the dropped connection", async () => {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const db = poolDb(pool, ac.signal);
  const origConnect = pool.connect;
  pool.connect = () => origConnect().then((c) => {
    const f = c as unknown as Fake;
    const q = f.queryObject;
    f.queryObject = (sql: string) => (sql === "COMMIT" ? (f.queries.push(sql), new Promise(() => {})) : q(sql));
    return c;
  });
  const t = db.tx((x) => x.query("SELECT 1"));
  const rejected = assertRejects(() => t, Error, ABANDONED);
  await new Promise((r) => setTimeout(r, 5));
  ac.abort();
  await rejected;
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(clients[0].queries, ["BEGIN", "SELECT 1", "COMMIT"], "no ROLLBACK after the abandon");
  assertEquals([clients[0].ended, clients[0].released], [1, 1]);
});

Deno.test("poolDb(signal): a connect that has not answered keeps the call PENDING after the abandon (one pending connect, never forgotten); the connection that arrives later is closed unused and the call then rejects", async () => {
  const { pool, clients, state } = fakePool();
  state.connectSilent = true;
  const ac = new AbortController();
  const db = poolDb(pool, ac.signal);
  let settled: string | null = null;
  const q = db.query("SELECT 1").then(() => { settled = "resolved"; }, (e) => { settled = (e as Error).message; });
  ac.abort();
  await new Promise((r) => setTimeout(r, 20));
  assertEquals(settled, null, "still pending: the pool has not handed a connection over, so the load has not let go of its connect");
  assertEquals(clients.length, 0, "no connection yet");
  state.lateConnect[0](); // the pool finally hands one over
  await q;
  assertEquals(settled, ABANDONED);
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(clients.length, 1);
  assertEquals(clients[0].queries, [], "never used");
  assertEquals([clients[0].ended, clients[0].released], [1, 1]);
});

Deno.test("poolDb(signal), fix round 1 probe B: an abandoned tx sends nothing more once the signal has fired - a late answer does not continue it on the dropped client", async () => {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const origConnect = pool.connect;
  let answerLate!: () => void;
  pool.connect = () => origConnect().then((c) => {
    const f = c as unknown as Fake;
    const q = f.queryObject;
    f.queryObject = (sql: string) => sql.startsWith("SET LOCAL work_mem") ? new Promise((r) => { answerLate = () => r({ rows: [] }); }) : q(sql);
    return c;
  });
  const p = poolDb(pool, ac.signal).tx(async (t) => {
    await t.query("SET LOCAL statement_timeout = 8000");
    await t.query("SET LOCAL work_mem = '32MB'");
    await t.query("SET LOCAL jit = off");
    return await t.query("SELECT topics");
  });
  const rej = assertRejects(() => p, Error, ABANDONED);
  await new Promise((r) => setTimeout(r, 5));
  ac.abort();
  await rej;
  await new Promise((r) => setTimeout(r, 5));
  answerLate(); // the database answers the in-flight statement after the abandon
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(clients[0].queries, ["BEGIN", "SET LOCAL statement_timeout = 8000"], "no statement after the abandon (the in-flight work_mem one is the override, not recorded)");
  assertEquals([clients[0].ended, clients[0].released], [1, 1]);
});

Deno.test("poolDb(signal), review 1 D1 (probe F): the abandon fires between two statements while the callback awaits something that is not the database - nothing more is sent", async () => {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const p = poolDb(pool, ac.signal).tx(async (t) => {
    await t.query("A");
    await new Promise((r) => setTimeout(r, 30)); // not a database call
    return await t.query("B");
  });
  const rej = assertRejects(() => p, Error, ABANDONED);
  await new Promise((r) => setTimeout(r, 10));
  ac.abort();
  await rej;
  await new Promise((r) => setTimeout(r, 60)); // the callback wakes and asks for B on the dropped client
  assertEquals(clients[0].queries, ["BEGIN", "A"], "a statement was sent on the dropped connection after the abandon");
  assertEquals([clients[0].ended, clients[0].released], [1, 1]);
});

Deno.test("poolDb(signal), review 1 D2: a statement answered after the abandon throws ABANDONED in the callback - it never continues with the late rows", async () => {
  const { pool } = fakePool();
  const ac = new AbortController();
  const origConnect = pool.connect;
  let answerLate!: () => void;
  pool.connect = () => origConnect().then((c) => {
    const f = c as unknown as Fake;
    const q = f.queryObject;
    f.queryObject = (sql: string) => sql === "A" ? new Promise((r) => { answerLate = () => r({ rows: [{ late: true }] }); }) : q(sql);
    return c;
  });
  const seen: unknown[] = [];
  const thrown: string[] = [];
  const p = poolDb(pool, ac.signal).tx(async (t) => {
    try {
      seen.push(await t.query("A"));
    } catch (e) {
      thrown.push((e as Error).message);
      throw e;
    }
  });
  const rej = assertRejects(() => p, Error, ABANDONED);
  await new Promise((r) => setTimeout(r, 5));
  ac.abort();
  await rej;
  answerLate(); // the database answers statement A after the abandon
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(seen, [], "the callback received the late rows and went on");
  assertEquals(thrown, [ABANDONED]);
});

// The class "guardedDb's guard, for every statement shape a tx can send around the abandon" (review 3/4, OWN-8..N-4). ONE table over statement shapes,
// run through BOTH guard paths: (1) before send: the abandon fires while the callback awaits something that is not the database, then it sends the
// shape (swallowing the refusal, or not); (2) after a late answer: the shape is in flight when the abandon fires and the database answers afterwards.
// Nothing may be sent after the abandon, and a late answer must give ABANDONED (the callback never sees the late rows).
const LONG = "SELECT " + Array.from({ length: 30 }, (_, i) => `c${i}`).join(", ") + " FROM some_table WHERE x = 1"; // over 100 characters
const SHAPES: { name: string; sql: string; args?: unknown[] }[] = [
  { name: "short, no args (probe F shape)", sql: "SELECT 1" },
  { name: "long (over 100 characters)", sql: LONG },
  { name: "with bind args (the topics load shape)", sql: "SELECT $1::int, $2::text", args: [1, "x"] },
  { name: "long with bind args", sql: LONG + " AND y = $1", args: [7] },
  { name: "COMMIT", sql: "COMMIT" },
  { name: "ROLLBACK", sql: "ROLLBACK" },
  { name: "BEGIN", sql: "BEGIN" },
];
type Q = (s: string, a?: unknown[]) => Promise<unknown[]>;
type T = { query: Q; tx: (fn: (u: { query: Q }) => Promise<unknown>) => Promise<unknown> };
async function beforeSend(body: (t: T) => Promise<unknown>) {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const p = poolDb(pool, ac.signal).tx(async (t) => {
    await t.query("A");
    await new Promise((r) => setTimeout(r, 30)); // not a database call; the abandon fires during it
    return await body(t as unknown as T);
  });
  const rej = assertRejects(() => p, Error);
  await new Promise((r) => setTimeout(r, 10));
  ac.abort();
  await rej;
  await new Promise((r) => setTimeout(r, 60));
  return clients[0];
}
async function lateAnswer(sql: string, args?: unknown[]) {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const origConnect = pool.connect;
  let answerLate!: () => void;
  pool.connect = () => origConnect().then((c) => {
    const f = c as unknown as Fake;
    const q = f.queryObject;
    let n = 0;
    f.queryObject = (s: string, a?: unknown[]) => ++n === 2 ? (f.queries.push(s), f.calls.push([s, a]), new Promise((r) => { answerLate = () => r({ rows: [{ late: true }] }); })) : q(s, a);
    return c;
  });
  const seen: unknown[] = [];
  const thrown: string[] = [];
  const p = poolDb(pool, ac.signal).tx(async (t) => {
    try {
      seen.push(await (t as unknown as { query: Q }).query(sql, args));
    } catch (e) {
      thrown.push((e as Error).message);
      throw e;
    }
  });
  const rej = assertRejects(() => p, Error, ABANDONED);
  await new Promise((r) => setTimeout(r, 5));
  ac.abort();
  await rej;
  answerLate();
  await new Promise((r) => setTimeout(r, 10));
  return { c: clients[0], seen, thrown };
}
for (const s of SHAPES) {
  for (const swallow of [true, false]) {
    Deno.test(`poolDb(signal), abandon table, before send: ${s.name}${swallow ? ", callback swallows the refusal (probe G shape)" : ", refusal propagates"}`, async () => {
      const c = await beforeSend(async (t) => {
        try { await t.query(s.sql, s.args); } catch (e) { if (!swallow) throw e; }
        return "done";
      });
      assertEquals(c.calls.map((x) => x[0]), ["BEGIN", "A"], `${s.name}: a statement (or its COMMIT) was sent after the abandon`);
      assertEquals([c.ended, c.released], [1, 1]);
    });
  }
  Deno.test(`poolDb(signal), abandon table, before send, NESTED tx: ${s.name} (a tx opened inside the callback reuses the guarded connection)`, async () => {
    const c = await beforeSend(async (t) => {
      try { await t.tx((u) => u.query(s.sql, s.args)); } catch { /* refused */ }
      return "done";
    });
    assertEquals(c.calls.map((x) => x[0]), ["BEGIN", "A"], `${s.name}: a nested tx sent after the abandon`);
  });
  Deno.test(`poolDb(signal), abandon table, late answer: ${s.name}`, async () => {
    const { c, seen, thrown } = await lateAnswer(s.sql, s.args);
    assertEquals(seen, [], `${s.name}: the callback received the late rows and went on`);
    assertEquals(thrown, [ABANDONED]);
    assertEquals(c.calls.map((x) => x[0]), ["BEGIN", s.sql], `${s.name}: something was sent after the abandon`);
  });
}
Deno.test("poolDb(signal), abandon table, before send: the callback fails with its OWN error (no ROLLBACK is sent on the dropped connection)", async () => {
  const c = await beforeSend(() => Promise.reject(new Error("callback's own failure")));
  assertEquals(c.calls.map((x) => x[0]), ["BEGIN", "A"], "a ROLLBACK was sent after the abandon");
});

Deno.test("poolDb(signal), fix round 1 probe C: an end() that never settles does not keep the pool slot - it goes back after the grace", async () => {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const origConnect = pool.connect;
  pool.connect = () => origConnect().then((c) => {
    const f = c as unknown as Fake;
    f.silent = true;
    f.end = () => { f.ended++; return new Promise<void>(() => {}); }; // a Terminate written to a dead peer
    return c;
  });
  const saved = dropTiming.graceMs;
  dropTiming.graceMs = 30;
  try {
    const p = poolDb(pool, ac.signal).query("SELECT 1");
    const rej = assertRejects(() => p, Error, ABANDONED);
    await new Promise((r) => setTimeout(r, 5));
    ac.abort();
    await rej;
    assertEquals(clients[0].released, 0, "not before the grace: end() is given its chance first");
    await new Promise((r) => setTimeout(r, 60));
    assertEquals(clients[0].released, 1, "the slot is returned without waiting on a stalled end()");
  } finally {
    dropTiming.graceMs = saved;
  }
});

Deno.test("poolDb(signal) + TopicsCache, fix round 1 (tester Case 5): a database that never hands a connection over keeps ONE pending connect across many abandon cycles, however long it hangs", async () => {
  let pending = 0, worst = 0, started = 0;
  const arrive: (() => void)[] = [];
  const pool = {
    connect: () => {
      started++; pending++; worst = Math.max(worst, pending);
      return new Promise<never>((resolve) => arrive.push(() => { pending--; resolve({ queryObject: () => Promise.resolve({ rows: [] }), end: () => Promise.resolve(), release: () => {} } as never); }));
    },
  };
  const load = (signal: AbortSignal) => poolDb(pool, signal).tx(async (t) => ({ total: 0, topics: (await t.query("SELECT")) as never[] }));
  let now = 0;
  const c = new TopicsCache(load, 1000, () => now, () => {}, 20);
  const errs = new Set<string>();
  for (let i = 0; i < 10; i++) {
    now += 2000;
    try { await c.get(5); } catch (e) { errs.add((e as Error).message.replace(/ \d+ ms/, " N ms")); }
    await new Promise((r) => setTimeout(r, 5));
  }
  assertEquals([started, worst, pending], [1, 1, 1], "ONE pending connect after ten abandon cycles");
  assert([...errs].some((m) => /still pending/.test(m)), `later reads fail fast: ${[...errs].join(" | ")}`);
  arrive[0](); // the database is back: the one pending connect arrives, is closed unused
  await new Promise((r) => setTimeout(r, 10));
  now += 2000;
  const next = c.get(5); // ONE new load, on a fresh connection
  await new Promise((r) => setTimeout(r, 5));
  arrive[1]();
  const a = await next;
  assertEquals(a.total, 0);
  assertEquals(started, 2);
  assertEquals(worst, 1);
});

Deno.test("poolDb(signal): an already-aborted signal takes no connection; a normal call releases without closing", async () => {
  const { pool, clients, state } = fakePool();
  const ac = new AbortController();
  ac.abort();
  await assertRejects(() => poolDb(pool, ac.signal).query("SELECT 1"), Error, ABANDONED);
  assertEquals(state.connects, 0);
  const ok = new AbortController();
  const rows = await poolDb(pool, ok.signal).query("SELECT 1");
  assertEquals(rows.length, 1);
  assertEquals([clients[0].ended, clients[0].released], [0, 1]);
  const out = await poolDb(pool, ok.signal).tx((t) => t.query("SELECT 2"));
  assertEquals(out.length, 1);
  assertEquals(clients[1].queries, ["BEGIN", "SELECT 2", "COMMIT"]);
  assertEquals([clients[1].ended, clients[1].released], [0, 1]);
  ok.abort(); // after the call: nothing left to drop
  await new Promise((r) => setTimeout(r, 5));
  assertEquals([clients[0].ended, clients[1].ended], [0, 0]);
});

Deno.test("poolDb(signal): a failed statement before any abandon rolls back and releases (the ordinary path is unchanged)", async () => {
  const { pool, clients } = fakePool();
  const db = poolDb(pool, new AbortController().signal);
  await assertRejects(() => db.tx(() => Promise.reject(new Error("boom"))), Error, "boom");
  assertEquals(clients[0].queries, ["BEGIN", "ROLLBACK"]);
  assertEquals([clients[0].ended, clients[0].released], [0, 1]);
});

Deno.test("poolDb without a signal: unchanged (no abandon machinery)", async () => {
  const { pool, clients } = fakePool();
  const rows = await poolDb(pool).query("SELECT 1");
  assert(rows.length === 1);
  assertEquals([clients[0].ended, clients[0].released], [0, 1]);
});

// Dimension "args fidelity / nesting" on the ordinary (not abandoned) path (review 5, probe I): the exact bind args reach the driver through
// query(), through tx() and through a nested tx(); the topics load is the parameterised path.
Deno.test("poolDb(signal), abandon table, args fidelity: bind args reach the driver unchanged through query, tx and a nested tx", async () => {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const db = poolDb(pool, ac.signal);
  await db.query("SELECT $1", [5]);
  await db.query("SELECT 'noargs'");
  await db.tx(async (t) => {
    await t.query("SELECT $1, $2", [1, "x"]);
    await t.tx(async (u) => { await u.query("SELECT $1", [[9, 8]]); });
  });
  const all = clients.flatMap((c) => c.calls).filter((x) => x[0].startsWith("SELECT"));
  assertEquals(all.map((x) => x[1]), [[5], [], [1, "x"], [[9, 8]]]);
});

// ---------- THE FULL Db CONTRACT TABLE on the ordinary (never abandoned) path (review 6, probe K): query(), tx(), nested tx() ----------
// One table over outcomes. Per row: the result or the error the caller gets (the SAME error object), the exact statements sent, and one release.
type Dbx = { query: (s: string, a?: unknown[]) => Promise<unknown[]>; tx: <R>(fn: (u: Dbx) => Promise<R>) => Promise<R> };
async function contractRun(use: (db: Dbx) => Promise<unknown>, failOn: (sql: string) => Error | undefined = () => undefined, rowsFor?: (sql: string) => unknown[]) {
  const { pool, clients } = fakePool();
  const origConnect = pool.connect;
  pool.connect = () => origConnect().then((c) => {
    const f = c as unknown as Fake;
    const q = f.queryObject;
    f.queryObject = (sql: string, a?: unknown[]) => {
      const err = failOn(sql);
      const done = q(sql, a); // records the call
      if (err) return done.then(() => Promise.reject(err));
      return rowsFor ? done.then(() => ({ rows: rowsFor(sql) })) : done;
    };
    return c;
  });
  const ac = new AbortController();
  let result: unknown, error: unknown, threw = false;
  try {
    result = await use(poolDb(pool, ac.signal) as unknown as Dbx);
  } catch (e) {
    threw = true;
    error = e;
  }
  const c = clients[0];
  return { result, error, threw, sqls: c.calls.map((x) => x[0]), released: c.released, ended: c.ended };
}
const E_STMT = new Error("statement failed");
const E_CB = new Error("callback failed");
const E_INNER = new Error("inner failed");
const CONTRACT: { name: string; use: (db: Dbx) => Promise<unknown>; failOn?: (sql: string) => Error | undefined; rows?: (sql: string) => unknown[]; result?: unknown; error?: Error; sqls: string[] }[] = [
  { name: "query: the rows pass through unchanged", use: (db) => db.query("Q1"), rows: () => [{ a: 1 }, { a: 2 }], result: [{ a: 1 }, { a: 2 }], sqls: ["Q1"] },
  { name: "query: a statement error rejects with the SAME error", use: (db) => db.query("Q1"), failOn: (s) => s === "Q1" ? E_STMT : undefined, error: E_STMT, sqls: ["Q1"] },
  { name: "tx: success sends exactly BEGIN, A, COMMIT and returns the callback's value", use: (db) => db.tx(async (t) => { await t.query("A"); return "v"; }), result: "v", sqls: ["BEGIN", "A", "COMMIT"] },
  { name: "tx: a statement error rejects with the SAME error and gives ROLLBACK, no COMMIT", use: (db) => db.tx(async (t) => { await t.query("A"); }), failOn: (s) => s === "A" ? E_STMT : undefined, error: E_STMT, sqls: ["BEGIN", "A", "ROLLBACK"] },
  { name: "tx: the callback's own error rejects with the SAME error and gives ROLLBACK, no COMMIT", use: (db) => db.tx(async (t) => { await t.query("A"); throw E_CB; }), error: E_CB, sqls: ["BEGIN", "A", "ROLLBACK"] },
  { name: "tx: a failing COMMIT rejects with that error (then ROLLBACK)", use: (db) => db.tx(async (t) => { await t.query("A"); }), failOn: (s) => s === "COMMIT" ? E_STMT : undefined, error: E_STMT, sqls: ["BEGIN", "A", "COMMIT", "ROLLBACK"] },
  { name: "tx: a failing ROLLBACK does not mask the callback's error", use: (db) => db.tx(async (t) => { await t.query("A"); throw E_CB; }), failOn: (s) => s === "ROLLBACK" ? E_STMT : undefined, error: E_CB, sqls: ["BEGIN", "A", "ROLLBACK"] },
  { name: "tx: a failing BEGIN rejects with that error and sends nothing else", use: (db) => db.tx(async (t) => { await t.query("A"); }), failOn: (s) => s === "BEGIN" ? E_STMT : undefined, error: E_STMT, sqls: ["BEGIN"] },
  { name: "nested tx: success sends exactly one BEGIN and one COMMIT (no extra for the inner tx) and returns both values", use: (db) => db.tx(async (t) => { await t.query("A"); const v = await t.tx(async (u) => { await u.query("B"); return "inner"; }); return [v, "outer"]; }), result: ["inner", "outer"], sqls: ["BEGIN", "A", "B", "COMMIT"] },
  { name: "nested tx: the callback's error rejects the OUTER call with the SAME error, ROLLBACK, no COMMIT (probe K)", use: (db) => db.tx(async (t) => { await t.query("A"); await t.tx(async () => { throw E_INNER; }); }), error: E_INNER, sqls: ["BEGIN", "A", "ROLLBACK"] },
  { name: "nested tx: a statement error rejects the outer call with the SAME error, ROLLBACK, no COMMIT", use: (db) => db.tx(async (t) => { await t.query("A"); await t.tx(async (u) => { await u.query("B"); }); }), failOn: (s) => s === "B" ? E_INNER : undefined, error: E_INNER, sqls: ["BEGIN", "A", "B", "ROLLBACK"] },
  { name: "nested tx: an outer callback that catches the inner error itself still commits only once", use: (db) => db.tx(async (t) => { try { await t.tx(async () => { throw E_INNER; }); } catch { /* handled */ } await t.query("C"); return "ok"; }), result: "ok", sqls: ["BEGIN", "C", "COMMIT"] },
];
for (const row of CONTRACT) {
  Deno.test(`Db contract table: ${row.name}`, async () => {
    const r = await contractRun(row.use, row.failOn, row.rows);
    if (row.error) {
      assertEquals(r.threw, true, "the call did not reject");
      assert(r.error === row.error, `rejected with a different error: ${(r.error as Error)?.message}`);
    } else {
      assertEquals(r.threw, false, `rejected: ${(r.error as Error)?.message}`);
      assertEquals(r.result, row.result);
    }
    assertEquals(r.sqls, row.sqls);
    assertEquals([r.released, r.ended], [1, 0], "released once, never closed");
  });
}

// ---------- DRIVER FAULT MATRIX (review 7, probes L/M, T-1): every driver operation can resolve, reject or hang ----------
// Operations: pool.connect, client.queryObject, client.end, client.release (release can also throw). Run through the abandon path and the
// normal path (query, tx, nested tx). Per cell: the caller's outcome (the same error, or ABANDONED), release exactly once, no statement after
// the abandon, and NO unhandled rejection (a missing .catch fails the test).
type Mode = "ok" | "reject" | "hang" | "throw";
const E_DRV = new Error("driver fault");
const E_REL = new Error("release failed"); // distinct, so a masked caller error is visible
function faultPool(f: { connect?: Mode; query?: Mode; end?: Mode; release?: Mode }) {
  const log = { sqls: [] as string[], ended: 0, released: 0, connects: 0 };
  const client = {
    connected: true,
    queryObject: (sql: string) => {
      log.sqls.push(sql);
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return Promise.resolve({ rows: [] });
      if (f.query === "hang") return new Promise(() => {});
      if (f.query === "reject") return Promise.reject(E_DRV);
      return Promise.resolve({ rows: [{ ok: sql }] });
    },
    end: () => {
      log.ended++;
      if (f.end === "throw") throw E_DRV;
      if (f.end === "reject") return Promise.reject(E_DRV);
      if (f.end === "hang") return new Promise<void>(() => {});
      client.connected = false;
      return Promise.resolve();
    },
    release: () => {
      log.released++;
      if (f.release === "throw") throw E_REL;
    },
  };
  const pool = {
    connect: () => {
      log.connects++;
      if (f.connect === "reject") return Promise.reject(E_DRV);
      if (f.connect === "hang") return new Promise<never>(() => {});
      return Promise.resolve(client as never);
    },
  };
  return { pool, log };
}
async function withUnhandledWatch<T>(run: () => Promise<T>): Promise<{ out: T; unhandled: string[] }> {
  const unhandled: string[] = [];
  const h = (e: PromiseRejectionEvent) => { unhandled.push(String((e.reason as Error)?.message ?? e.reason)); e.preventDefault(); };
  globalThis.addEventListener("unhandledrejection", h as EventListener);
  try {
    const out = await run();
    await new Promise((r) => setTimeout(r, 40)); // let any stray rejection surface
    return { out, unhandled };
  } finally {
    globalThis.removeEventListener("unhandledrejection", h as EventListener);
  }
}
const settle = async (p: Promise<unknown>) => { try { return { ok: await p } as { ok?: unknown; err?: unknown }; } catch (err) { return { err } as { ok?: unknown; err?: unknown }; } };

// abandon path: the connection is in hand, a statement hangs, the abandon fires; end() and release() each misbehave
for (const end of ["ok", "reject", "throw", "hang"] as Mode[]) {
  for (const release of ["ok", "throw"] as Mode[]) {
    for (const via of ["query", "tx"] as const) {
      Deno.test(`driver fault matrix, abandon path: ${via}, end ${end}, release ${release} -> ABANDONED, end once, release once, no unhandled rejection`, async () => {
        const saved = dropTiming.graceMs;
        dropTiming.graceMs = 30;
        try {
          const { pool, log } = faultPool({ query: "hang", end, release });
          const ac = new AbortController();
          const db = poolDb(pool as never, ac.signal);
          const { out, unhandled } = await withUnhandledWatch(async () => {
            const p = settle(via === "query" ? db.query("Q") : db.tx((t) => t.query("Q")));
            await new Promise((r) => setTimeout(r, 10));
            ac.abort();
            const r = await p;
            await new Promise((r2) => setTimeout(r2, 120)); // past the grace
            return r;
          });
          assertEquals((out.err as Error)?.message, ABANDONED, "the caller did not get ABANDONED");
          assertEquals([log.ended, log.released], [1, 1], "end once, release once");
          assertEquals(log.sqls.filter((s) => s === "COMMIT" || s === "ROLLBACK"), [], "a statement was sent after the abandon");
          assertEquals(unhandled, [], "an unhandled rejection");
        } finally {
          dropTiming.graceMs = saved;
        }
      });
    }
  }
}
// abandon path, connect faults: a connect that rejects keeps its own error; a connect that never answers keeps the call pending (no release, no end)
Deno.test("driver fault matrix, abandon path: connect rejects -> the caller gets that error, nothing released or ended, no unhandled rejection", async () => {
  const { pool, log } = faultPool({ connect: "reject" });
  const ac = new AbortController();
  const { out, unhandled } = await withUnhandledWatch(() => settle(poolDb(pool as never, ac.signal).query("Q")));
  assert(out.err === E_DRV);
  assertEquals([log.ended, log.released, log.sqls], [0, 0, []]);
  assertEquals(unhandled, []);
});
Deno.test("driver fault matrix, abandon path: connect hangs, then the abandon -> the call stays pending, nothing sent, released nothing", async () => {
  const { pool, log } = faultPool({ connect: "hang" });
  const ac = new AbortController();
  const { out, unhandled } = await withUnhandledWatch(async () => {
    let done = false;
    const p = settle(poolDb(pool as never, ac.signal).query("Q")).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await new Promise((r) => setTimeout(r, 30));
    return { done, p };
  });
  assertEquals(out.done, false, "the call must stay pending while the connect has not answered");
  assertEquals([log.ended, log.released, log.sqls, log.connects], [0, 0, [], 1]);
  assertEquals(unhandled, []);
});
// normal path: connect / statement faults, release ok or throwing, for query, tx and nested tx
for (const connect of ["ok", "reject"] as Mode[]) {
  for (const query of ["ok", "reject"] as Mode[]) {
    for (const release of ["ok", "throw"] as Mode[]) {
      for (const via of ["query", "tx", "nested tx"] as const) {
        const outcome = connect === "reject" ? "the connect error" : query === "reject" ? "the statement error" : "the rows";
        Deno.test(`driver fault matrix, normal path: ${via}, connect ${connect}, statement ${query}, release ${release} -> ${outcome}, release ${connect === "reject" ? 0 : 1}x, no unhandled rejection`, async () => {
          const { pool, log } = faultPool({ connect, query, release });
          const ac = new AbortController();
          const db = poolDb(pool as never, ac.signal);
          const { out, unhandled } = await withUnhandledWatch(() => settle(
            via === "query" ? db.query("Q") : via === "tx" ? db.tx((t) => t.query("Q")) : db.tx((t) => t.tx((u) => u.query("Q"))),
          ));
          if (connect === "reject") {
            assert(out.err === E_DRV, "the connect error must reach the caller");
            assertEquals(log.released, 0);
          } else if (query === "reject") {
            assert(out.err === E_DRV, "the statement error must reach the caller");
            assertEquals(log.released, 1);
          } else {
            assertEquals(out.err, undefined, `rejected: ${(out.err as Error)?.message}`);
            assertEquals(out.ok, [{ ok: "Q" }]);
            assertEquals(log.released, 1);
          }
          assertEquals(log.ended, 0, "a healthy connection is never closed");
          if (via !== "query" && connect === "ok") {
            const tail = log.sqls[log.sqls.length - 1];
            assertEquals(tail, query === "reject" ? "ROLLBACK" : "COMMIT");
            assertEquals(log.sqls.filter((s) => s === "BEGIN").length, 1);
          }
          assertEquals(unhandled, []);
        });
      }
    }
  }
}

// ---------- driver fault matrix, timing row (review 8): end() that settles AFTER the grace has already handed the slot back ----------
// The pool's access stack appends on every release without checking, so a second release would put one connection into the available list
// twice and two borrowers would share it. The fake pool here keeps that list.
for (const settle2 of ["resolve", "reject"] as const) {
  for (const via of ["query", "tx"] as const) {
    Deno.test(`driver fault matrix, abandon path, end SLOW (settles after the grace, ${settle2}): ${via} -> ABANDONED, the slot is given back once (grace) and not again when end() settles, never in the available list twice`, async () => {
      const saved = dropTiming.graceMs;
      dropTiming.graceMs = 30;
      try {
        const available: object[] = []; // appended on every release, like the driver's DeferredAccessStack.push
        let ended = 0;
        const client = {
          connected: true,
          queryObject: (sql: string) => sql === "BEGIN" ? Promise.resolve({ rows: [] }) : new Promise(() => {}),
          end: () => {
            ended++;
            return new Promise<void>((res, rej) => setTimeout(() => settle2 === "resolve" ? res() : rej(E_DRV), 120)); // well after the 30 ms grace
          },
          release: () => { available.push(client); },
        };
        const pool = { connect: () => Promise.resolve(client as never) };
        const ac = new AbortController();
        const db = poolDb(pool as never, ac.signal);
        const { out, unhandled } = await withUnhandledWatch(async () => {
          const p = settle(via === "query" ? db.query("Q") : db.tx((t) => t.query("Q")));
          await new Promise((r) => setTimeout(r, 10));
          ac.abort();
          const r = await p;
          await new Promise((r2) => setTimeout(r2, 70)); // past the grace, before end() settles
          assertEquals(available.length, 1, "the slot must already be back after the grace");
          await new Promise((r2) => setTimeout(r2, 150)); // end() has settled by now
          return r;
        });
        assertEquals((out.err as Error)?.message, ABANDONED);
        assertEquals([ended, available.length], [1, 1], "end once; the connection is in the available list exactly once");
        assertEquals(unhandled, []);
      } finally {
        dropTiming.graceMs = saved;
      }
    });
  }
}

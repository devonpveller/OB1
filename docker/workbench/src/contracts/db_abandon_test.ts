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
  queryObject: (sql: string) => Promise<{ rows: unknown[] }>;
  end: () => Promise<void>;
  release: () => void;
};
function fakePool() {
  const clients: Fake[] = [];
  const state = { connectSilent: false, connects: 0, lateConnect: [] as (() => void)[] };
  const mk = (): Fake => {
    const f: Fake = {
      id: clients.length + 1, connected: true, ended: 0, released: 0, silent: false, queries: [],
      queryObject: (sql: string) => {
        f.queries.push(sql);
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

// The class "guardedDb's pre-send check, for every statement kind a tx can send after the abandon" (review 3 / OWN-8): the check must not exempt
// any statement text, and the tx's own COMMIT / ROLLBACK must not go out on the dropped client either.
async function afterAbandon(body: (t: { query: (s: string) => Promise<unknown[]> }) => Promise<unknown>) {
  const { pool, clients } = fakePool();
  const ac = new AbortController();
  const p = poolDb(pool, ac.signal).tx(async (t) => {
    await t.query("A");
    await new Promise((r) => setTimeout(r, 30)); // not a database call; the abandon fires during it
    return await body(t);
  });
  const rej = assertRejects(() => p, Error); // ABANDONED, or the callback's own error: either way the call is rejected at the abandon
  await new Promise((r) => setTimeout(r, 10));
  ac.abort();
  await rej;
  await new Promise((r) => setTimeout(r, 60));
  return clients[0];
}
Deno.test("poolDb(signal), review 3 probe G: a callback that swallows the abandon error and returns normally gets no COMMIT sent on the dropped connection", async () => {
  const c = await afterAbandon(async (t) => {
    try { await t.query("B"); } catch { /* swallowed */ }
    return "done";
  });
  assertEquals(c.queries, ["BEGIN", "A"], "a statement (COMMIT?) was sent after the abandon");
  assertEquals([c.ended, c.released], [1, 1]);
});
for (const kind of ["COMMIT", "ROLLBACK", "BEGIN", "SELECT 1"]) {
  Deno.test(`poolDb(signal), review 3: a callback that sends ${kind} itself after the abandon is refused (no statement text is exempt from the pre-send check)`, async () => {
    const c = await afterAbandon(async (t) => {
      try { await t.query(kind); } catch { /* refused */ }
      return "done";
    });
    assertEquals(c.queries, ["BEGIN", "A"], `${kind} was sent after the abandon`);
  });
}
Deno.test("poolDb(signal), review 3: a callback that fails with its OWN error after the abandon gets no ROLLBACK sent on the dropped connection", async () => {
  const c = await afterAbandon(() => Promise.reject(new Error("callback's own failure")));
  assertEquals(c.queries, ["BEGIN", "A"], "a ROLLBACK was sent after the abandon");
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

// deno test --no-check src/contracts/db_abandon_test.ts - rw-topics-pool-bound, part 1: poolDb(pool, signal), the Db the topics list loads through.
// A fake pool whose connections can be made silent (a half-open TCP connection: the query is sent and never answered, or the connect never
// returns). No database. What the real driver gives us (deno-postgres v0.19.3, read from its source): a PoolClient has a public end() that
// closes the socket and marks the client not connected, and release() hands it back; the pool reconnects a client that is not connected the next
// time it is handed out. So "drop the connection" = end(), then release().
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { ABANDONED, poolDb } from "./db.ts";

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

Deno.test("poolDb(signal): a connect that never returns rejects at the abandon; a connection that arrives AFTER it is closed at once and never used", async () => {
  const { pool, clients, state } = fakePool();
  state.connectSilent = true;
  const ac = new AbortController();
  const db = poolDb(pool, ac.signal);
  const q = db.query("SELECT 1");
  const rejected = assertRejects(() => q, Error, ABANDONED);
  ac.abort();
  await rejected;
  assertEquals(clients.length, 0, "no connection yet");
  state.lateConnect[0](); // the pool finally hands one over
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(clients.length, 1);
  assertEquals(clients[0].queries, [], "never used");
  assertEquals([clients[0].ended, clients[0].released], [1, 1]);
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

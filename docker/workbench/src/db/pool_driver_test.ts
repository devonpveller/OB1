// deno test --allow-env --allow-read --allow-net src/db/pool_driver_test.ts - rw-wb-db-pool-reconnect, review 1 B1.
// The REAL parameters of src/db/pool.ts against a small fake Postgres that speaks just enough of the protocol (TLS refused, trust login, BEGIN / COMMIT /
// ROLLBACK / INSERT) and can cut every connection and then accept new ones and never answer them. Without `connection: { attempts: 0 }` in pool.ts the driver
// reconnects INSIDE a statement (deno-postgres Connection.query: `if (!this.connected) await this.startup(true)`): the ROLLBACK of a cut transaction then waits
// on a connection nobody answers, past the pool's 10 s bound and its cap, and the permit stays taken; and a statement after a swallowed connection error runs on a
// new connection outside the transaction while COMMIT reports success. pool.ts is imported AFTER the environment is set (config.ts reads it at import).
import { assert, assertEquals } from "jsr:@std/assert@1";

const enc = new TextEncoder();
const u32 = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const msg = (t: string, body: Uint8Array) => cat(new Uint8Array([t.charCodeAt(0)]), u32(body.length + 4), body);
const complete = (tag: string) => msg("C", cat(enc.encode(tag), new Uint8Array([0])));
const ready = (status: string) => msg("Z", new Uint8Array([status.charCodeAt(0)]));

function fakePg() {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  const s = { port, silent: false, accepted: 0, sql: [] as string[], live: new Set<Deno.Conn>(), held: [] as Deno.Conn[] };
  const handle = async (c: Deno.Conn) => {
    let buf = new Uint8Array(0), started = false;
    const read = async () => { const b = new Uint8Array(4096); const n = await c.read(b); if (n === null) return false; buf = cat(buf, b.subarray(0, n)); return true; };
    try {
      for (;;) {
        if (!started) {
          if (buf.length < 8) { if (!(await read())) return; continue; }
          const len = (buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3];
          if (buf.length < len) { if (!(await read())) return; continue; }
          const code = ((buf[4] << 24) | (buf[5] << 16) | (buf[6] << 8) | buf[7]) >>> 0;
          buf = buf.subarray(len);
          if (code === 80877103) { await c.write(enc.encode("N")); continue; } // no TLS
          started = true;
          await c.write(cat(msg("R", u32(0)), msg("K", cat(u32(1), u32(2))), ready("I")));
          continue;
        }
        if (buf.length < 5) { if (!(await read())) return; continue; }
        const type = String.fromCharCode(buf[0]);
        const len = (buf[1] << 24) | (buf[2] << 16) | (buf[3] << 8) | buf[4];
        if (buf.length < len + 1) { if (!(await read())) return; continue; }
        const body = buf.subarray(5, len + 1);
        buf = buf.subarray(len + 1);
        if (type === "X") return;
        if (type === "Q") {
          const text = new TextDecoder().decode(body).replace(/\0$/, "");
          s.sql.push(text);
          const w = text.trim().toUpperCase();
          await c.write(cat(complete(w.startsWith("BEGIN") ? "BEGIN" : w.startsWith("COMMIT") ? "COMMIT" : w.startsWith("ROLLBACK") ? "ROLLBACK" : "INSERT 0 1"), ready(w.startsWith("BEGIN") || w.startsWith("INSERT") ? "T" : "I")));
        }
      }
    } catch { /* closed */ } finally { s.live.delete(c); try { c.close(); } catch { /* closed */ } }
  };
  const loop = (async () => {
    try {
      for await (const c of listener) {
        s.accepted++;
        if (s.silent) { s.held.push(c); continue; } // accepts, never answers
        s.live.add(c);
        handle(c);
      }
    } catch { /* closed */ }
  })();
  return {
    s,
    cut: () => { for (const c of [...s.live]) { try { c.close(); } catch { /* closed */ } } s.live.clear(); },
    close: async () => {
      for (const c of [...s.live, ...s.held]) { try { c.close(); } catch { /* closed */ } }
      listener.close();
      await loop;
    },
  };
}

// the real pool.ts, built against the fake server
async function loadPool(port: number) {
  Deno.env.set("DB_HOST", "127.0.0.1");
  Deno.env.set("DB_PORT", String(port));
  Deno.env.set("DB_NAME", "x");
  Deno.env.set("DB_USER", "x");
  Deno.env.set("DB_PASSWORD", "x");
  Deno.env.set("DB_POOL_SIZE", "3");
  return await import("./pool.ts");
}
const within = async <T>(ms: number, p: Promise<T>): Promise<T | "NO ANSWER"> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  const r = await Promise.race([p, new Promise<"NO ANSWER">((res) => { t = setTimeout(() => res("NO ANSWER"), ms); })]);
  clearTimeout(t);
  return r;
};

// one server and one module load for both tests: pool.ts is a singleton, built once from the environment
const fake = fakePg();
const { pool, withTransaction } = await loadPool(fake.s.port);

Deno.test("B1: a transaction whose connection dies while new connects hang fails at once and gives its permit back (pool.ts's real parameters)", async () => {
  const free0 = pool.free;
  let acceptedAtCut = -1;
  const r = await within(3000, withTransaction(async (c) => {
    await c.queryObject("insert into t values (1)");
    fake.cut(); // the connection dies ...
    fake.s.silent = true; // ... and new connections are accepted and never answered
    acceptedAtCut = fake.s.accepted;
    await c.queryObject("insert into t values (2)"); // fails: the connection is dead; the ROLLBACK that follows must not open a new one
  }).then(() => "resolved", (e: Error) => `rejected: ${String(e).slice(0, 80)}`));
  assert(r !== "NO ANSWER", "the transaction never ended: its ROLLBACK reconnected inside the statement and waits on a connection nobody answers");
  assert(String(r).startsWith("rejected"), String(r));
  assertEquals(pool.free, free0, "the permit came back");
  assertEquals(fake.s.accepted - acceptedAtCut, 0, "no connection was opened by the driver inside the statement");
  // the pool itself is not wedged: its own connect still obeys its bound (the database is silent now)
  fake.s.silent = true;
});

Deno.test("B1: a statement after a swallowed connection error inside a transaction throws; it does not run on a new connection outside it with COMMIT reporting success", async () => {
  fake.s.silent = false;
  fake.s.sql.length = 0;
  let acceptedAtCut = -1;
  const err = await within(3000, withTransaction(async (c) => {
    await c.queryObject("insert into t values (1)");
    fake.cut();
    acceptedAtCut = fake.s.accepted;
    await c.queryObject("insert into t values (2)").catch(() => {}); // the caller swallows the connection error and goes on
    await c.queryObject("insert into t values (3)"); // must throw, not run on a new connection
  }).then(() => "RESOLVED (COMMIT reported success)", (e: Error) => `rejected: ${String(e).slice(0, 80)}`));
  assert(String(err).startsWith("rejected"), String(err));
  assert(!fake.s.sql.some((q) => q.includes("values (3)")), `the third insert ran: ${JSON.stringify(fake.s.sql)}`);
  assertEquals(fake.s.accepted - acceptedAtCut, 0, "no connection was opened inside a statement");
});

Deno.test({ name: "cleanup", sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await pool.end();
  await fake.close();
} });

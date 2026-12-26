// A small fake Postgres for the tests of rw-upload-pool-reconnect (a variant of the one in src/db/pool_driver_test.ts): it speaks just enough of the wire protocol
// (TLS refused, trust login, the SIMPLE query protocol: BEGIN / COMMIT / ROLLBACK / SELECT 1 / anything else answered as an INSERT) and can be told to
//   silent   - accept connections and never answer them (a database that is up in the kernel and dead in the process: `docker pause`);
//   hangAll  - answer the login and never answer any statement, `SELECT 1` included;
//   hang     - answer the login and `SELECT 1`, never answer any other statement (a statement already sent on an open connection that goes quiet);
//   fail     - answer every statement with an ErrorResponse (28P01);
//   cutNew   - close every NEW connection at once (a database that answers the probe and dies again);
//   cut()    - close every connection that is open now (the database restarted).
// Statements it saw are in `sql`; connections it accepted in `accepted`. Not a test file (no _test.ts suffix): the gate runs it only through the tests that import it.
const enc = new TextEncoder();
const u32 = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const msg = (t: string, body: Uint8Array) => cat(new Uint8Array([t.charCodeAt(0)]), u32(body.length + 4), body);
const complete = (tag: string) => msg("C", cat(enc.encode(tag), new Uint8Array([0])));
const ready = (status: string) => msg("Z", new Uint8Array([status.charCodeAt(0)]));

export interface FakePg {
  s: { port: number; silent: boolean; hang: boolean; hangAll: boolean; fail: boolean; cutNew: boolean; accepted: number; sql: string[]; live: Set<Deno.Conn>; held: Deno.Conn[] };
  cut(): void;
  close(): Promise<void>;
}

// `port` 0 = any free port; a fixed one lets a test start the "database" later on a port that refused before
export function fakePg(port = 0): FakePg {
  const listener = Deno.listen({ hostname: "127.0.0.1", port });
  const s = { port: (listener.addr as Deno.NetAddr).port, silent: false, hang: false, hangAll: false, fail: false, cutNew: false, accepted: 0, sql: [] as string[], live: new Set<Deno.Conn>(), held: [] as Deno.Conn[] };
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
          if (s.hangAll || (s.hang && w !== "SELECT 1")) continue; // received, never answered
          if (s.fail) {
            await c.write(cat(msg("E", cat(enc.encode("SERROR C28P01 Mpassword authentication failed "), new Uint8Array([0]))), ready("I")));
            continue;
          }
          await c.write(cat(complete(w.startsWith("BEGIN") ? "BEGIN" : w.startsWith("COMMIT") ? "COMMIT" : w.startsWith("ROLLBACK") ? "ROLLBACK" : w.startsWith("SELECT") ? "SELECT 0" : "INSERT 0 1"),
            ready(w.startsWith("BEGIN") || w.startsWith("INSERT") ? "T" : "I")));
        }
      }
    } catch { /* closed */ } finally { s.live.delete(c); try { c.close(); } catch { /* closed */ } }
  };
  const loop = (async () => {
    try {
      for await (const c of listener) {
        s.accepted++;
        if (s.cutNew) { try { c.close(); } catch { /* closed */ } continue; }
        if (s.silent) { s.held.push(c); continue; }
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

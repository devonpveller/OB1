// rw-upload-pool-reconnect, attempt 2: a small TCP proxy in front of the lab database, for the faults a plain stop / pause cannot make.
//   deno run --allow-net /ct/lab-proxy.ts          env: LISTEN=5432 TARGET=<host>:5432 CTRL=9000
// It forwards bytes both ways and is told what to do over its control port (the runner uses `docker exec <proxy> deno eval "await fetch('http://localhost:9000/set?...')"`):
//   bps=N     slow what the client sends to N bytes a second (0 = full speed): a save the database makes slow
//   drop=1    after the client sent a COMMIT, forward it to the database and DROP the answer, closing the client's side: a COMMIT whose answer is lost
//   flap=S    on the FIRST connection after this is set: let the first `SELECT 1` be answered, then close it and refuse every new connection for S seconds (a database
//             that answers the start-up probe and goes away again)
//   cut=S     refuse every new connection for S seconds
//   (every answer shows `accepted`: how many connections the clients have opened since the proxy started)
// GET /state shows the settings. Lab only: no authentication, listens inside the run's own internal network.
const listen = Number(Deno.env.get("LISTEN") ?? "5432");
const [thost, tport] = (Deno.env.get("TARGET") ?? "db:5432").split(":");
const state = { bps: 0, drop: false, flap: 0, refuseUntil: 0, flapArmed: false, accepted: 0 }; // accepted = connections the clients opened (a socket count)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dec = new TextDecoder();
// Conn.write may write less than it is given: loop until all of it is out (a proxy that drops the rest corrupts the stream and the client waits for good)
async function writeAll(c: Deno.Conn, b: Uint8Array) { let o = 0; while (o < b.length) o += await c.write(b.subarray(o)); }

Deno.serve({ port: Number(Deno.env.get("CTRL") ?? "9000"), onListen: () => {} }, (req) => {
  const u = new URL(req.url);
  if (u.pathname === "/set") {
    const q = u.searchParams;
    if (q.has("bps")) state.bps = Number(q.get("bps"));
    if (q.has("drop")) state.drop = q.get("drop") === "1";
    if (q.has("flap")) { state.flap = Number(q.get("flap")); state.flapArmed = state.flap > 0; }
    if (q.has("cut")) state.refuseUntil = Date.now() + Number(q.get("cut")) * 1000;
  }
  return Response.json({ ...state, refusing: Date.now() < state.refuseUntil });
});

async function handle(c: Deno.Conn) {
  state.accepted++;
  if (Date.now() < state.refuseUntil) { c.close(); return; }
  let t: Deno.Conn;
  try { t = await Deno.connect({ hostname: thost, port: Number(tport) }); } catch { c.close(); return; }
  const end = () => { try { c.close(); } catch { /* closed */ } try { t.close(); } catch { /* closed */ } };
  let dropNext = false;
  let probeSeen = false;
  const flapThis = state.flapArmed; // only the first connection after `flap` was set
  if (flapThis) state.flapArmed = false;
  const up = (async () => {
    const buf = new Uint8Array(16 * 1024);
    for (;;) {
      const n = await c.read(buf);
      if (n === null) return;
      const chunk = buf.slice(0, n);
      if (state.bps > 0) await sleep((n / state.bps) * 1000);
      const text = dec.decode(chunk);
      if (state.drop && text.includes("COMMIT")) { dropNext = true; console.log("proxy: COMMIT seen, its answer will be dropped"); }
      if (text.includes("SELECT 1")) probeSeen = true;
      await writeAll(t, chunk);
    }
  })().catch(() => {}).finally(end);
  const down = (async () => {
    const buf = new Uint8Array(64 * 1024);
    for (;;) {
      const n = await t.read(buf);
      if (n === null) return;
      if (dropNext) { console.log("proxy: answer to the COMMIT dropped, connection closed"); return; } // the answer to the COMMIT is not forwarded; the client's side is closed (end below)
      await writeAll(c, buf.subarray(0, n));
      if (flapThis && probeSeen) { state.refuseUntil = Date.now() + state.flap * 1000; return; }
    }
  })().catch(() => {}).finally(end);
  await Promise.all([up, down]);
}
for await (const c of Deno.listen({ port: listen })) handle(c);

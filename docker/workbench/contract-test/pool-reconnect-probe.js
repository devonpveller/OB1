// rw-wb-db-pool-reconnect: one probe round, run INSIDE the lab workbench container (deno run --allow-net --allow-env /ct/pool-reconnect-probe.js).
// Prints one JSON line: the health route, and two authenticated reads - one through db/pool.ts query() (notebooks) and one through the
// contract's pool (settings: a read through the contract's poolDb, the path the sign-in lookups use). Each has a client cap (PROBE_CAP_MS, default 15 s) so a hung request shows as ms>=15000, never as a hang of the probe.
const key = Deno.env.get("WORKBENCH_KEY") ?? "";
const cap = Number(Deno.env.get("PROBE_CAP_MS") ?? "15000");
const hit = async (path, auth) => {
  const t0 = Date.now();
  try {
    const r = await fetch("http://localhost:8000" + path, { headers: auth ? { "X-Brain-Key": key } : {}, signal: AbortSignal.timeout(cap) });
    const b = await r.text();
    return { s: r.status, ms: Date.now() - t0, b: b.slice(0, 120) };
  } catch (e) {
    return { s: 0, ms: Date.now() - t0, b: String(e).slice(0, 120) };
  }
};
const h = await hit("/health", false);
let db = null;
try { db = JSON.parse(h.b).db; } catch { /* not json */ }
const n = await hit("/workbench/notebooks", true);
const st = await hit("/workbench/settings", true);
console.log(JSON.stringify({ db, h, n, s: st }));

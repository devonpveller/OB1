// rw-db-query-timeout: one request sent from INSIDE the lab workbench container (deno run --allow-net --allow-env /ct/query-timeout-probe.js).
// KIND=read   GET /workbench/notebooks          (a statement through db/pool.ts query())
// KIND=write  POST /workbench/notebooks {name}   (one INSERT through query(); NAME is the notebook's name)
// Prints one JSON line {s, ms, b}: status (0 = the client cap fired: the request never answered), milliseconds, the first 120 characters of the body.
const key = Deno.env.get("WORKBENCH_KEY") ?? "";
const cap = Number(Deno.env.get("PROBE_CAP_MS") ?? "40000");
const kind = Deno.env.get("KIND") ?? "read";
const name = Deno.env.get("NAME") ?? "probe";
const t0 = Date.now();
try {
  const init = kind === "write"
    ? { method: "POST", headers: { "X-Brain-Key": key, "content-type": "application/json" }, body: JSON.stringify({ name }), signal: AbortSignal.timeout(cap) }
    : { headers: { "X-Brain-Key": key }, signal: AbortSignal.timeout(cap) };
  const r = await fetch("http://localhost:8000/workbench/notebooks", init);
  const b = await r.text();
  console.log(JSON.stringify({ s: r.status, ms: Date.now() - t0, b: b.slice(0, 120) }));
} catch (e) {
  console.log(JSON.stringify({ s: 0, ms: Date.now() - t0, b: String(e).slice(0, 120) }));
}

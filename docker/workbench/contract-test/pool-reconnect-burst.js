// rw-wb-db-pool-reconnect (fix round 1, test 1 D1/D2): N concurrent requests inside the lab workbench container, one JSON line out.
// env N (default 30), CAP ms client cap (default 45000), KIND = health | notebooks | mix (default mix: alternate /health and the authenticated notebooks read).
// A request that the client cap cuts off is counted HUNG: the server never answered it.
const n = Number(Deno.env.get("N") ?? "30"), cap = Number(Deno.env.get("CAP") ?? "45000"), kind = Deno.env.get("KIND") ?? "mix";
const key = Deno.env.get("WORKBENCH_KEY") ?? "";
const t0 = Date.now();
const rs = await Promise.all(Array.from({ length: n }, async (_, i) => {
  const health = kind === "health" || (kind === "mix" && i % 2 === 0);
  try {
    const r = await fetch("http://localhost:8000" + (health ? "/health" : "/workbench/notebooks"), { headers: health ? {} : { "X-Brain-Key": key }, signal: AbortSignal.timeout(cap) });
    await r.text();
    return { k: "answered", s: r.status, ms: Date.now() - t0 };
  } catch (e) { return { k: e.name === "TimeoutError" ? "hung" : "error", s: 0, ms: Date.now() - t0 }; }
}));
const c = (k) => rs.filter((r) => r.k === k).length;
console.log(JSON.stringify({ n, answered: c("answered"), hung: c("hung"), error: c("error"), maxMs: Math.max(...rs.map((r) => r.ms)) }));

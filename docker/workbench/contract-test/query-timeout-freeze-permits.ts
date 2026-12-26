// rw-db-query-timeout (v16 landing B1, the longer client wait of a write): what a FROZEN database does to the pool's permits and connection cap now that a write holds its
// connection and permit for 25 s (WRITE_ANSWER_MS) instead of 11.5 s. Run inside the deno image against the real pool (src/db/pool.ts, 8 permits), the host pauses the
// database between "READY" and /tmp/go:
//   t = 0    the whole pool (8) sends an autocommit INSERT each (all are in flight, every permit is held)
//   t = 2 s  a read arrives (a new request while the pool is full)           -> waits for a permit
//   t = 14 s a second read                                                   -> on the tree before the change the permits are back (the writes were cut at 11.5 s)
//   t = 27 s a third read                                                    -> after the writes were cut at 25 s
// Each prints {probe, result, ms (from its own send)}. The pool's permit wait is bounded (connectBoundMs, 10 s): a refusal says "no connection free", a clean error.
import { pool, query } from "/app/src/db/pool.ts";
import { DbTimeoutError } from "/app/src/db/errors.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitGo = async () => { for (;;) { try { await Deno.stat("/tmp/go"); return; } catch { await sleep(200); } } };
const name = Deno.env.get("NAME") ?? "fp";
await Promise.all(Array.from({ length: 8 }, () => query("SELECT pg_sleep(0.3)")));
console.log("READY");
await waitGo();
const t0 = performance.now();
const result = (e: unknown) => (e instanceof DbTimeoutError ? "DbTimeoutError" : `${(e as Error).name}: ${String((e as Error).message).slice(0, 60)}`);
const probe = async (label: string, at: number, f: () => Promise<unknown>) => {
  await sleep(at);
  const s = performance.now();
  const r = await f().then(() => "ok", result);
  console.log(JSON.stringify({ probe: label, result: r, sentAtMs: Math.round(s - t0), ms: Math.round(performance.now() - s) }));
};
await Promise.all([
  ...Array.from({ length: 8 }, (_, i) => probe(`write ${i + 1}`, 0, () => query(`INSERT INTO public.threads (name, slug, status) VALUES ($1, $2, 'active')`, [`${name}-${i}`, `${name}-${i}`]))),
  probe("read at 2 s", 2000, () => query("SELECT 1")),
  probe("read at 14 s", 14000, () => query("SELECT 1")),
  probe("read at 27 s", 27000, () => query("SELECT 1")),
]);
await pool.end();
Deno.exit(0);

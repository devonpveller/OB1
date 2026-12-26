// rw-db-query-timeout, lab case 9(b): statements sent through the REAL pool (src/db/pool.ts) inside the lab workbench container.
//   docker exec <wb> env DB_HOST=... deno run --config /app/deno.json --allow-net --allow-env --allow-read /ct/query-timeout-direct.ts   (the runner mounts /ct)
// Prints one JSON line per case: {case, ok, ms, detail}. Nothing here writes: only SELECT pg_sleep(...) and SHOW.
import { query } from "/app/src/db/pool.ts";
import { DbTimeoutError } from "/app/src/db/errors.ts";

const out = (c: string, ok: boolean, ms: number, detail: string) => console.log(JSON.stringify({ case: c, ok, ms: Math.round(ms), detail }));
async function timed<T>(f: () => Promise<T>): Promise<{ r?: T; e?: unknown; ms: number }> {
  const t0 = performance.now();
  try {
    return { r: await f(), ms: performance.now() - t0 };
  } catch (e) {
    return { e, ms: performance.now() - t0 };
  }
}
// a statement tagged scan that runs 14 s is NOT cut (the default 10 s would have)
{
  const x = await timed(() => query("/*limit:scan*/ SELECT pg_sleep(14)"));
  out("scan-14s-answers", !x.e && x.ms > 13000 && x.ms < 25000, x.ms, x.e ? String(x.e).slice(0, 100) : "answered");
}
// an untagged statement that runs 14 s is cancelled by the SERVER at 10 s (57014: QUERY_TIMEOUT_MS), not by the client (which waits 1.5 s more)
{
  const x = await timed(() => query("SELECT pg_sleep(14)"));
  const code = (x.e as { fields?: { code?: string } } | undefined)?.fields?.code;
  out("default-14s-server-cancel", code === "57014" && x.ms > 9500 && x.ms < 10900, x.ms, `code ${code}`);
}
// the connection that was cancelled by the server is still usable (answered ERROR: nothing retired), and shows the default limit again
{
  const x = await timed(() => query<{ statement_timeout: string }>("SHOW statement_timeout"));
  out("default-limit-restored", !x.e && (x.r as { statement_timeout: string }[])[0].statement_timeout === "10s", x.ms, JSON.stringify(x.r ?? String(x.e)));
}
// after a tagged statement the next default statement sees 10s again, and a tagged one sees 1min (PostgreSQL prints 60000 ms as 1min)
{
  const a = await timed(() => query<{ statement_timeout: string }>("/*limit:scan*/ SHOW statement_timeout"));
  const b = await timed(() => query<{ statement_timeout: string }>("SHOW statement_timeout"));
  const va = (a.r as { statement_timeout: string }[] | undefined)?.[0].statement_timeout;
  const vb = (b.r as { statement_timeout: string }[] | undefined)?.[0].statement_timeout;
  out("limit-follows-the-tag", va === "1min" && vb === "10s", a.ms + b.ms, `${va} then ${vb}`);
}
// DbTimeoutError exists as a class the callers can test for
out("error-class", new DbTimeoutError(1, null).outcome === "unknown", 0, "unknown outcome");
Deno.exit(0);

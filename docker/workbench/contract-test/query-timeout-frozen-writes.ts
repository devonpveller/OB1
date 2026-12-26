// rw-db-query-timeout, lab phase `frozenwrites` (test 1, D3): a write cut AT THE STATEMENT and AT COMMIT on a warm connection of a frozen database - not while connecting.
//   docker exec <lab workbench> env NAME=<prefix> deno run --allow-all /ct/query-timeout-frozen-writes.ts
// The lab runner pauses the database (docker pause) between the READY lines and the file /tmp/go. Two writers, through the REAL pool (src/db/pool.ts):
//   W1  one autocommit INSERT (query()) sent on a warm connection after the freeze: the statement is cut
//   W2  withTransaction: BEGIN and an INSERT are answered BEFORE the freeze, then the script waits for /tmp/go, then withTransaction sends COMMIT: the COMMIT is cut
// Each prints one JSON line {case, error, outcome, ms}. `ms` is about WRITE_ANSWER_MS (25 s; it was limit + grace, 11.5 s, before the write wait of the v16 landing test B1) for a write or COMMIT sent on an open connection; a CONNECT that hangs would say
// "database pool: connect did not answer" (10 s) instead, and the lab refuses it. After the thaw the runner counts the rows named <prefix>-w1 and <prefix>-w2: 0 or 1 each, never 2.
import { pool, query, withTransaction } from "/app/src/db/pool.ts";
import { DbTimeoutError } from "/app/src/db/errors.ts";

const name = Deno.env.get("NAME") ?? "fw";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitGo = async () => { for (;;) { try { await Deno.stat("/tmp/go"); return; } catch { await sleep(200); } } };
const INSERT = `INSERT INTO public.threads (name, slug, status) VALUES ($1, $2, 'active') RETURNING id`;

// warm connections: four statements at once leave four idle connections in the pool
await Promise.all([1, 2, 3, 4].map(() => query("SELECT pg_sleep(0.3)")));

let goAt = 0; // the instant W2's COMMIT is sent (right after the go file is seen), so its time is measured from the send, as W1's is
const w2 = withTransaction(async (c) => {
  await c.queryObject(INSERT, [`${name}-w2`, `${name}-w2`]);
  console.log("READY W2");
  await waitGo();
  goAt = performance.now();
});
await sleep(300);
console.log("READY W1");
await waitGo();
await sleep(500);

async function run(label: string, f: () => Promise<unknown>, since?: () => number) {
  const t0 = performance.now();
  let error = "", outcome = "";
  try { await f(); } catch (e) {
    error = e instanceof DbTimeoutError ? "DbTimeoutError" : String(e).slice(0, 100);
    outcome = (e as { outcome?: string }).outcome ?? "";
    if (!(e instanceof DbTimeoutError)) error += " | " + String((e as Error).message).slice(0, 100);
  }
  console.log(JSON.stringify({ case: label, error, outcome, ms: Math.round(performance.now() - (since && since() ? since() : t0)) }));
}
await Promise.all([
  run("W1 statement", () => query(INSERT, [`${name}-w1`, `${name}-w1`])),
  run("W2 commit", () => w2, () => goAt),
]);
await pool.end();
Deno.exit(0);

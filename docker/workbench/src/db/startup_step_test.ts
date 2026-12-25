// deno test --allow-env --allow-read --allow-net src/db/startup_step_test.ts - rw-upload-pool-reconnect: the start-up clean-up steps are tried again until they have run.
//   S1  untilDone: tried again after each outage failure, the log is bounded (one line, one reminder a minute, one when done), the reason is in it, no password
//   S2  a failure the server ANSWERED (severity ERROR) is not retried: it is thrown at once (main.ts logs it and goes on, as before)
//   S3  the whole path on the real pool.ts and the real waitForDatabase(): a database that answers the probe and then cuts every new connection for a while:
//       the step runs again and ends, it is never run twice after it has answered, and nothing is "failed once and forgotten" (the old main.ts did exactly that)
//   S5  SIGTERM ends the process while a step is retried (docker stop is not a 10 s wait then a kill)
//   S4  main.ts runs both steps through untilDone, in the order wait, sweep, recovery, listener (a step run only once is the mutant)
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PostgresError } from "postgres";
import { fakePg } from "../util/fake_pg.ts";
import { isOutage, untilDone } from "./startup_step.ts";

const opts = { sanitizeOps: false, sanitizeResources: false };

// a virtual clock; `sleep` refuses after `max` sleeps, so a loop that should not repeat ends the test with an error instead of spinning for ever (a mutant must not hang the run)
function clock(max = 500) {
  let t = 0, n = 0;
  return { now: () => t, sleep: (ms: number) => { if (++n > max) throw new Error(`retried ${n} times`); t += ms; return Promise.resolve(); } };
}
const answered = (code: string, severity = "ERROR") => new PostgresError({ code, severity, message: "answered by the server" } as never);

Deno.test({ name: "S1: a step that fails 40 times (80 s) is run a 41st time; the log is one line, then a reminder a minute, then one line when done", ...opts, fn: async () => {
  const c = clock();
  const lines: string[] = [];
  let calls = 0;
  const v = await untilDone("the start-up sweep", () => {
    calls++;
    return calls <= 40 ? Promise.reject(new Error(`connect did not answer (${calls}) with s3cr3t-pw`)) : Promise.resolve(7);
  }, { ...c, log: (m) => lines.push(m), everyMs: 2000, remindMs: 60_000, reason: (e) => String((e as Error).message).replace("s3cr3t-pw", "***") });
  assertEquals(v, 7);
  assertEquals(calls, 41);
  // 40 failures x 2 s = 80 s: the first line at once, one reminder after 60 s, one line when done
  assertEquals(lines.length, 3, JSON.stringify(lines));
  assert(lines[0].includes("could not run yet: connect did not answer (1)") && lines[0].includes("nothing is served until it has run"), lines[0]);
  assert(lines[1].includes("still cannot run") && lines[1].includes("connect did not answer (31)"), lines[1]); // the CURRENT reason, at 60 s
  assert(lines[2].includes("done after 80 s (41 tries)"), lines[2]);
  assert(!lines.join("\n").includes("s3cr3t-pw"));
} });

Deno.test({ name: "S1b: a step that works the first time logs nothing and is run once", ...opts, fn: async () => {
  const c = clock();
  const lines: string[] = [];
  let calls = 0;
  assertEquals(await untilDone("x", () => { calls++; return Promise.resolve("ok"); }, { ...c, log: (m) => lines.push(m) }), "ok");
  assertEquals([calls, lines.length], [1, 0]);
} });

Deno.test({ name: "S2: a failure the server answered with ERROR is thrown at once, not retried; a FATAL (the database shutting down) is an outage and is retried", ...opts, fn: async () => {
  const c = clock();
  let calls = 0;
  await assertRejects(() => untilDone("x", () => { calls++; return Promise.reject(answered("42P01")); }, { ...c, log: () => {} }), PostgresError);
  assertEquals(calls, 1);
  assertEquals([isOutage(answered("42P01")), isOutage(answered("57P01", "FATAL")), isOutage(answered("53300", "FATAL")), isOutage(new Error("x"))], [false, true, true, true]);
  calls = 0;
  await untilDone("x", () => { calls++; return calls < 3 ? Promise.reject(answered("57P01", "FATAL")) : Promise.resolve(1); }, { ...c, log: () => {} });
  assertEquals(calls, 3);
} });

Deno.test({ name: "S6 (rw-db-query-timeout): a statement the database CANCELLED (57014) is tried again 5 times with a log line each, then thrown; a DbTimeoutError is an outage; one definition of 'outage'", ...opts, fn: async () => {
  const c = clock();
  const lines: string[] = [];
  let calls = 0;
  await assertRejects(() => untilDone("the start-up sweep", () => { calls++; return Promise.reject(answered("57014")); }, { ...c, log: (m) => lines.push(m) }), PostgresError);
  assertEquals(calls, 6, "the first try and five more");
  assertEquals(lines.filter((l) => /cancelled a statement/.test(l)).length, 5, "every cancelled try says so (it used to wait in silence)");
  calls = 0;
  assertEquals(await untilDone("x", () => { calls++; return calls < 3 ? Promise.reject(answered("57014")) : Promise.resolve(9); }, { ...c, log: () => {} }), 9);
  const { DbTimeoutError } = await import("./errors.ts");
  assert(isOutage(new DbTimeoutError(10, null)));
  assertEquals(isOutage, (await import("./resilient_pool.ts")).isConnectionBroken, "isOutage IS isConnectionBroken: one rule");
} });

Deno.test({ name: "S8 (rw-db-query-timeout, test 1 S1): when a cancelled step is given up the log says so and what it means; main.ts names what stays undone, and the 'nothing is served' line is only on the tries", ...opts, fn: async () => {
  const c = clock();
  const lines: string[] = [];
  await assertRejects(() => untilDone("the start-up sweep of interrupted jobs", () => Promise.reject(answered("57014")), { ...c, log: (m) => lines.push(m) }), PostgresError);
  const up = lines.filter((l) => /giving up: the service starts WITHOUT it/.test(l));
  assertEquals(up.length, 1, "one line says the step was given up and that the service starts without it");
  assert(lines.filter((l) => /try \d of 5; nothing is served until it has run or been given up/.test(l)).length === 5, "the tries say 'until it has run or been given up'");
  const m = await Deno.readTextFile(new URL("../main.ts", import.meta.url));
  assert(/stays \\"embedding\\" \(no Retry or Cancel is offered for it\) until the next restart/.test(m), "main.ts says an interrupted import stays 'embedding' until the next restart");
  assert(/stays \\"finishing\\" until the next restart/.test(m), "main.ts says an interrupted upload stays 'finishing' until the next restart");
} });

// ---- S3: the real pool.ts and waitForDatabase() against the fake server ----
const db = fakePg();
Deno.env.set("DB_HOST", "127.0.0.1");
Deno.env.set("DB_PORT", String(db.s.port));
Deno.env.set("DB_NAME", "x");
Deno.env.set("DB_USER", "x");
Deno.env.set("DB_PASSWORD", "s3cr3t-pw");
Deno.env.set("DB_POOL_SIZE", "3");
const { pool, query } = await import("./pool.ts");
const { reasonOf, waitForDatabase } = await import("./start_wait.ts");

Deno.test({ name: "S3: the database answers the probe and then cuts every new connection: the step is tried again and runs once it can; nothing is forgotten", ...opts, fn: async () => {
  db.s.cutNew = false; db.s.sql.length = 0;
  const lines: string[] = [];
  const waited = await waitForDatabase({ log: (m) => lines.push(m), everyMs: 5 });
  assertEquals(waited, 0, "the probe answered at once");
  // between the probe and the step the database goes away for a moment: the pool's idle connection is cut and new ones are closed on arrival
  db.cut();
  db.s.cutNew = true;
  setTimeout(() => { db.s.cutNew = false; }, 700);
  let ran = 0;
  const n = await untilDone("the start-up sweep of interrupted jobs", async () => {
    const rows = await query<{ x: number }>("UPDATE public.import_jobs SET status = 'failed' WHERE status = 'embedding' RETURNING 1 AS x");
    ran++;
    return rows.length;
  }, { everyMs: 100, log: (m) => lines.push(m), reason: reasonOf });
  assertEquals(n, 0);
  assertEquals(ran, 1, "the statement was answered once");
  assert(lines.some((l) => l.includes("could not run yet")), JSON.stringify(lines));
  assert(lines.some((l) => l.includes("done after")), JSON.stringify(lines));
  assert(lines.length <= 4, `the log stayed short: ${lines.length} lines`);
  assert(!lines.join("\n").includes("s3cr3t-pw"));
  assertEquals(db.s.sql.filter((q) => q.includes("UPDATE public.import_jobs")).length, 1, "the UPDATE reached the database exactly once");
  assertEquals(pool.free, 3, "every permit is back");
} });

Deno.test({ name: "S4: main.ts runs the sweep and the recovery through untilDone, after the wait and before the listener", ...opts, fn: async () => {
  const src = await Deno.readTextFile(new URL("../main.ts", import.meta.url));
  const at = (needle: string) => { const i = src.indexOf(needle); assert(i >= 0, `main.ts has no ${needle}`); return i; };
  const wait = at("await waitForDatabase()");
  const sweep = at('await untilDone("the start-up sweep of interrupted jobs", () => sweepStaleJobs(docDeps.db)');
  const recover = at('await untilDone("the start-up recovery of interrupted uploads", () => uploads.recoverOnStart()');
  const serve = at("Deno.serve(");
  assert(wait < sweep && sweep < recover && recover < serve, "order: wait, sweep, recovery, listener");
  assert(!/await sweepStaleJobs\(/.test(src) && !/await uploads\.recoverOnStart\(\)/.test(src), "neither step is run bare");
} });

Deno.test({ name: "S6: between two tries the step waits `everyMs` (no busy loop against a database that is coming back)", ...opts, fn: async () => {
  const slept: number[] = [];
  let calls = 0;
  await untilDone("x", () => { calls++; return calls < 4 ? Promise.reject(new Error("down")) : Promise.resolve(1); }, { everyMs: 2000, log: () => {}, now: () => 0, sleep: (ms) => { slept.push(ms); return Promise.resolve(); } });
  assertEquals(slept, [2000, 2000, 2000], "one pause after each failed try");
} });

Deno.test({ name: "S7: the DEFAULT pause between two tries is 2 s (no busy loop in production, where nobody passes `everyMs`)", ...opts, fn: async () => {
  const slept: number[] = [];
  let calls = 0;
  await untilDone("x", () => { calls++; return calls < 3 ? Promise.reject(new Error("down")) : Promise.resolve(1); }, { log: () => {}, now: () => 0, sleep: (ms) => { slept.push(ms); return Promise.resolve(); } });
  assertEquals(slept, [2000, 2000]);
} });

Deno.test({ name: "S5: stopping the process while a step is being retried works at once (SIGTERM, not a kill after a time-out)", ignore: Deno.build.os !== "linux", ...opts, fn: async () => {
  const mod = new URL("./startup_step.ts", import.meta.url).href;
  const code = `import { untilDone } from ${JSON.stringify(mod)}; console.log("started"); await untilDone("x", () => Promise.reject(new Error("down")), { everyMs: 50, log: () => {} }); console.log("never");`;
  const child = new Deno.Command(Deno.execPath(), { args: ["eval", code], stdout: "piped", stderr: "null" }).spawn();
  const reader = child.stdout.getReader();
  await reader.read(); // "started"
  await new Promise((r) => setTimeout(r, 300)); // several failed tries by now
  const t0 = performance.now();
  child.kill("SIGTERM");
  const st = await child.status;
  assert(performance.now() - t0 < 2000, `took ${performance.now() - t0} ms to stop`);
  assertEquals(st.signal, "SIGTERM", "it ended by the signal (no handler held it)");
  await reader.cancel().catch(() => {});
} });

Deno.test({ name: "cleanup", ...opts, fn: async () => {
  await pool.end();
  await db.close();
} });

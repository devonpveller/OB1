// node --test docker/wiki-service/lib/child-failure.test.mjs
// rw-wiki-compile-portions: the reason a compile step ended, from REAL child processes, and the notice it raises.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { childError, describeChildFailure } from "./child-failure.mjs";
import { createOutageNotifier, STOPPED, OUTAGE_SUBJECT } from "./outage-notify.mjs";

const pexec = promisify(execFile);
const WARN = `console.error("[wiki] slug collision: a harmless old warning " + "x".repeat(3000)); console.error("LAST LINE OF STDERR");`;
async function run(js, opts = {}) {
  const t0 = Date.now();
  try { await pexec(process.execPath, ["-e", js], opts); } catch (e) { return childError(e, { step: "portion 1", elapsedMs: Date.now() - t0, limitMs: opts.timeout ?? 240 * 60_000 }); }
  throw new Error("the child was expected to fail");
}

test("a child stopped by the time limit: says so, with the elapsed time, the limit, the signal and the END of stderr", async () => {
  const e = await run(`${WARN} setInterval(() => {}, 1000)`, { timeout: 1500 });
  assert.equal(e.failure.kind, "time-limit");
  assert.match(e.message, /^portion 1 killed by the time limit after \d+\.\d min \(limit \d+\.\d min, signal SIGTERM\); end of its error output: /);
  assert.match(e.message, /LAST LINE OF STDERR$/);
  assert.doesNotMatch(e.message, /slug collision/, "never the start of stderr");
  const w = describeChildFailure({ killed: true, signal: "SIGTERM", stderr: "" }, { step: "p", elapsedMs: 240.1 * 60_000, limitMs: 240 * 60_000 });
  assert.equal(w.text, "p killed by the time limit after 240.1 min (limit 240.0 min, signal SIGTERM)");
});

test("an exit code is named as an exit code; a missing program as not run; too much output as that", async () => {
  const e = await run(`${WARN} process.exitCode = 7`);
  assert.deepEqual([e.failure.kind, e.failure.code], ["exit", 7]);
  assert.match(e.message, /ended with exit code 7 .*LAST LINE OF STDERR$/s);
  assert.equal(describeChildFailure({ code: "ENOENT", message: "spawn x ENOENT" }, { step: "s", elapsedMs: 1, limitMs: 1 }).kind, "start");
  const o = await run(`process.stdout.write("y".repeat(200000)); setInterval(() => {}, 1000)`, { maxBuffer: 1000 });
  assert.equal(o.failure.kind, "output", "node reports it as killed too: not the time limit");
});

test("a child that was stopped because nothing moved says so", () => {
  const w = describeChildFailure({ killed: true, signal: "SIGTERM", stderr: "" }, { step: "p", elapsedMs: 17 * 60_000, limitMs: 60 * 60_000, stuckMs: 15 * 60_000 });
  assert.equal(w.kind, "time-limit");
  assert.equal(w.text, "p killed by the time limit: nothing had moved for 15.0 min (after 17.0 min, signal SIGTERM)");
});

test("a signal from outside is not called the time limit", { skip: process.platform === "win32" }, async () => {
  const e = await run(`${WARN} process.kill(process.pid, "SIGKILL")`);
  assert.equal(e.failure.kind, "signal");
  assert.match(e.message, /killed by signal SIGKILL .*not by the time limit/);
});

test("the notice: a stopped compile is one notice with the real reason, though its stderr holds an old database timeout; a completed compile ends it", async () => {
  const sent = [];
  const forgot = [];
  const n = createOutageNotifier({ isUnavailable: (m) => /timeout/.test(m), notify: async (x) => { sent.push(x); }, forget: (x) => forgot.push(x.subject), outDir: "/w", log: () => {} });
  const stderr = "row flush FAILED: The operation was aborted due to timeout\n[notify] transient: old";
  const e = childError({ killed: true, signal: "SIGTERM", stderr }, { step: "portion 3", elapsedMs: 60_000, limitMs: 60_000 });
  assert.equal((await n.onFailed(e.message, e.stderr, e.failure)).notified, true);
  assert.equal((await n.onFailed(e.message, e.stderr, e.failure)).notified, false, "one per stop, not one per retry");
  assert.deepEqual(sent.map((x) => x.subject), [STOPPED["time-limit"]]);
  assert.equal(sent[0].latest, true, "the notice shows this reason, not the first one of its kind");
  assert.match(sent[0].error, /^portion 3 killed by the time limit after 1\.0 min/);
  n.onCompleted();
  assert.deepEqual(forgot, [STOPPED["time-limit"]]);
  await n.onFailed(e.message, e.stderr, e.failure);
  assert.equal(sent.length, 2, "the next stop is notified again");
  const s = childError({ signal: "SIGKILL" }, { step: "portion 9", elapsedMs: 1, limitMs: 1 });
  assert.equal((await n.onFailed(s.message, s.stderr, s.failure)).notified, true, "another kind is another notice");
  assert.equal(sent.pop().subject, STOPPED.signal);
  const x = childError({ code: 1, stderr: "GET entities timeout" }, { step: "portion 4", elapsedMs: 1, limitMs: 1 });
  await n.onFailed(x.message, x.stderr, x.failure);
  assert.equal(sent[2].subject, OUTAGE_SUBJECT, "a crash on a database that does not answer is still the outage notice");
});

// node --test docker/wiki-service/lib/run-child.test.mjs
// rw-wiki-compile-portions: REAL child processes: their reports, why they ended, and the notice that raises.
import test from "node:test";
import assert from "node:assert/strict";
import { runChild, childError } from "./run-child.mjs";
import { createOutageNotifier, STOPPED, OUTAGE_SUBJECT } from "./outage-notify.mjs";

const WARN = `console.error("[wiki] slug collision: a harmless old warning " + "x".repeat(3000)); console.error("LAST LINE OF STDERR");`;
const run = (js, o = {}) => runChild(["-e", js], { env: process.env, limitMs: 60_000, ...o });
const why = async (js, o = {}) => childError(await run(js, o), { step: "portion 1", limitMs: o.limitMs ?? 60_000, stuckMs: o.stuckMs });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("a child that ends itself right after its report: the report is dealt with before runChild returns, every time", async () => {
  const N = 25;
  for (let k = 0; k < N; k++) {
    const got = [];
    const r = await run(`process.send({ start: 1 }); process.send({ end: 1, ok: true }, () => process.kill(process.pid, "SIGKILL"));`, {
      onMessage: async (m) => { await new Promise((x) => setTimeout(x, 5)); got.push(m); },
    });
    assert.notEqual(r.code, 0);
    assert.deepEqual(got, [{ start: 1 }, { end: 1, ok: true }], `run ${k}`);
  }
});

test("the reports come one after the other, each dealt with before the next", async () => {
  let busy = 0;
  const got = [];
  await run("for (let i = 0; i < 50; i++) process.send(i); process.disconnect();", {
    onMessage: async (m) => { assert.equal(busy++, 0); await new Promise((x) => setTimeout(x, m % 3)); busy--; got.push(m); },
  });

  assert.deepEqual(got, Array.from({ length: 50 }, (_, k) => k));
});

test("onMessage throws (the state cannot be saved): the child is killed and GONE before the error is thrown", async () => {
  let pid = 0;
  let after = 0;
  let thrownAt = 0;
  await assert.rejects(() => run(`process.on("SIGTERM", () => {}); process.send({ pid: process.pid }); setInterval(() => process.send({ more: 1 }), 20); setTimeout(() => process.exit(0), 6000);`, {
    onMessage: async (m) => { if (m.pid) { pid = m.pid; return; } after++; thrownAt = Date.now(); throw new Error("ENOSPC: no space left"); },
  }), /ENOSPC/);
  assert.ok(Date.now() - thrownAt < 4000, "it is killed, not waited for");
  assert.equal(after, 1, "nothing is dealt with after it");
  assert.equal(alive(pid), false);
});

test("onMessage returns false: the channel is closed, and a child that stops without its parent ends", async () => {
  const r = await run(`process.on("disconnect", () => process.exit(1)); process.send(1); setInterval(() => {}, 1000);`, { onMessage: async () => false });
  assert.deepEqual([r.code, r.ended], [1, null]);
});

test("a child that is silent for too long is ended; one that reports or prints is not", async () => {
  const e = await why("setInterval(() => {}, 1000)", { stuckMs: 400 });
  assert.match(e.message, /^portion 1 killed by the time limit: nothing had moved for 0\.0 min \(after \d+\.\d min, signal SIGTERM\)$/);
  assert.equal(e.failure.kind, "time-limit");
  const r = await run("let n = 0; const t = setInterval(() => { n % 2 ? console.error(n) : process.send(n); if (++n > 12) { clearInterval(t); process.disconnect(); } }, 100)", { stuckMs: 900, onMessage: async () => {} });
  assert.deepEqual([r.code, r.ended], [0, null]);
});

test("the time limit is named, with the elapsed time and the limit, and the END of stderr", async () => {
  const e = await why(`${WARN} setInterval(() => {}, 1000)`, { limitMs: 1500 });
  assert.match(e.message, /^portion 1 killed by the time limit after \d+\.\d min \(limit \d+\.\d min, signal SIGTERM\); end of its error output: /);
  assert.match(e.message, /LAST LINE OF STDERR$/);
  assert.doesNotMatch(e.message, /slug collision/, "never the start of stderr");
});

test("an exit code is named as that, a signal as that; a huge output is cut from the front", async () => {
  const e = await why(`${WARN} process.exitCode = 7`);
  assert.deepEqual([e.failure.kind, e.failure.code], ["exit", 7]);
  assert.match(e.message, /ended with exit code 7 .*LAST LINE OF STDERR$/s);
  const r = await run(`process.stdout.write("y".repeat(3e6) + "END")`);
  assert.ok(r.code === 0 && r.stdout.length <= 64 * 1024 && r.stdout.endsWith("END"));
  if (process.platform !== "win32") {
    const s = await why(`${WARN} process.kill(process.pid, "SIGKILL")`);
    assert.equal(s.failure.kind, "signal");
    assert.match(s.message, /killed by signal SIGKILL .*not by the time limit/);
  }
});

test("the notice: one per kind of stop, with the real reason though stderr holds an old database timeout; a compile without trouble ends it", async () => {
  const sent = [];
  const forgot = [];
  const n = createOutageNotifier({ isUnavailable: (m) => /timeout/.test(m), notify: async (x) => { sent.push(x); }, forget: (x) => forgot.push(x.subject), outDir: "/w", log: () => {} });
  const r = { code: null, signal: "SIGTERM", ended: "limit", ms: 60_000, stderr: "row flush FAILED: The operation was aborted due to timeout\n[notify] transient: old" };
  const e = childError(r, { step: "portion 3", limitMs: 60_000 });
  assert.equal((await n.onFailed(e.message, e.stderr, e.failure)).notified, true);
  assert.equal((await n.onFailed(e.message, e.stderr, e.failure)).notified, false, "one per stop, not one per compile");
  assert.deepEqual(sent.map((x) => x.subject), [STOPPED["time-limit"]]);
  assert.equal(sent[0].latest, true, "the notice shows this reason, not the first one of its kind");
  assert.match(sent[0].error, /^portion 3 killed by the time limit after 1\.0 min/);
  n.onCompleted();
  assert.deepEqual(forgot, [STOPPED["time-limit"]]);
  await n.onFailed(e.message, e.stderr, e.failure);
  assert.equal(sent.length, 2, "the next stop is notified again");
  const s = childError({ ...r, signal: "SIGKILL", ended: null, stderr: "" }, { step: "portion 9", limitMs: 1 });
  assert.equal((await n.onFailed(s.message, s.stderr, s.failure)).notified, true, "another kind is another notice");
  assert.equal(sent.pop().subject, STOPPED.signal);
  assert.doesNotMatch(STOPPED.signal, /outside/, "who sent the signal is not known");
  const x = childError({ ...r, signal: null, code: 1, ended: null, stderr: "GET entities timeout" }, { step: "portion 4", limitMs: 1 });
  await n.onFailed(x.message, x.stderr, x.failure);
  assert.equal(sent[2].subject, OUTAGE_SUBJECT, "a crash on a database that does not answer is still the outage notice");
});

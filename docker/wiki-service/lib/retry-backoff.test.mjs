// node --test docker/wiki-service/lib/retry-backoff.test.mjs
// rw-wiki-hidden-source round 3: while the failed-entity ledger is not empty the change watch retries the compile, with a
// doubling capped backoff; an empty ledger resets; never a tight loop.
import test from "node:test";
import assert from "node:assert/strict";
import { planRetry, retryDelayMs } from "./retry-backoff.mjs";

const B = 2 * 60_000, C = 15 * 60_000;
const step = (st, nowMs, failedCount) => planRetry(st, { nowMs, failedCount, baseMs: B, capMs: C });

test("delays double from the base and stop at the cap", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map((a) => retryDelayMs(a, B, C) / 60_000), [2, 4, 8, 15, 15, 15, 15]);
});

test("an empty ledger never fires and resets the state", () => {
  const r = step({ attempts: 3, notBefore: 999 }, 1000, 0);
  assert.deepEqual([r.fire, r.state], [false, { attempts: 0, notBefore: 0 }]);
});

test("the first sight of a failed ledger waits the base delay, then fires once, then backs off (no tight loop)", () => {
  let st = { attempts: 0, notBefore: 0 };
  let now = 1_000_000;
  let r = step(st, now, 4); st = r.state;
  assert.equal(r.fire, false, "not at once: the model gets time to recover");
  assert.equal(st.notBefore, now + B);
  let fires = 0, firedAt = [];
  for (let i = 0; i < 600; i++) { // a tick every 10 s for 100 min, ledger never clears
    now += 10_000;
    r = step(st, now, 4); st = r.state;
    if (r.fire) { fires++; firedAt.push(now); }
  }
  assert.ok(fires >= 5 && fires <= 8, `bounded: ${fires} retries in 100 min`);
  const gaps = firedAt.slice(1).map((t, i) => (t - firedAt[i]) / 60_000);
  assert.ok(gaps.every((g, i) => g >= Math.min(15, 2 ** (i + 1)) - 0.2), `gaps double then cap: ${gaps}`);
  assert.ok(gaps.every((g) => g >= 3.9), "no two retries closer than the backoff");
});

test("the ledger clearing and failing again starts from the base delay", () => {
  let r = step({ attempts: 4, notBefore: 5 }, 10, 0);
  r = step(r.state, 20, 2);
  assert.equal(r.fire, false);
  assert.equal(r.state.notBefore, 20 + B);
});

test("the service wires the retry only when nothing else changed, and compiles with reason retry", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  assert.ok(/planRetry\(_retryState/.test(src) && /compile\("retry"\)/.test(src));
  assert.ok(/planRetry\(_failedCompile/.test(src), "a FAILED compile is retried through the same backoff, not every tick");
  assert.ok(/change-watch: last compile failed, retry \$\{_failedCompile\.attempts\}/.test(src) && /change-watch: failed entities from the last compile, retry \$\{_retryState\.attempts\}/.test(src), "one log line per retry, both paths");
});

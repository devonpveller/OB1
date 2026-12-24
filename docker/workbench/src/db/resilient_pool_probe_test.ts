// deno test --allow-env --allow-read --allow-net src/db/resilient_pool_probe_test.ts - rw-wb-db-pool-reconnect, fix round 4 (test 3, D5).
// What happens AFTER a probe has failed or hung, and the production defaults. The cap tests of round 2 stop at the first probe, and the model answers every
// pending attempt before its final check, so a probe that never gets another probe after it passed everything and brought the 20 December outage back.
// The probe has these states; the transitions below have a test each (mutant ids from tests 3 and 4 in brackets). THIS LIST WAS WRONG IN ROUND 4: it claimed
// that every transition had a test that goes red when it is broken, and "answered: clears the count and the flag" had none for the FLAG (r18), nor had "a refused
// caller does not move the clock" (r19) or "the cap is read after the wait for a permit" (s05). Round 5 adds those three and, instead of trusting this list, runs
// the whole of the item's mutants against the stories of resilient_pool_model_test.ts, which play several outages in a row with traffic.
//   sent       only while capped, one at a time, one per interval since the latest abandoned or sent attempt   (q09 q10 q15 q26; resilient_pool_permits_test.ts, model)
//   answered   clears the count AND the flag, so the NEXT outage gets its probe too                              (r18; permits_test: "a recovered database"; P10)
//   failed     the flag is cleared, the permit returned, the generation retired, the count NOT cleared; the next probe is one interval later   (q01 q02 q18 q23 q24 q26)
//   hung       abandoned: counted, the flag cleared, the next probe one interval later                          (q01 q02 q03)
//   refused    a refused caller changes nothing: it does not move the probe clock                              (r19)
//   late       an abandoned attempt that answers or fails leaves the count, its client is closed               (q04 q05 q06 q07 q14)
//   the cap    read AFTER the wait for a permit, so callers queued before the cap was reached open nothing      (s05)
// Every timer is awaited (Deno 2.3.3's leak check).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { CONNECT_BOUND_MS, MAX_UNANSWERED_CONNECTS, PROBE_INTERVAL_MS, ResilientPool } from "./resilient_pool.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// deno-lint-ignore no-explicit-any
type Any = any;

// A library pool of `size` slots that loses a slot whenever a connect fails or hangs (as the real one does); with no slot left it waits for ever.
function world(size: number) {
  const w = { mode: "hang" as "hang" | "fail" | "up", calls: 0 };
  const factory = () => {
    let slots = size;
    return {
      connect: () => {
        w.calls++;
        if (slots <= 0 || w.mode === "hang") { slots--; return new Promise(() => {}); }
        slots--;
        if (w.mode === "fail") return Promise.reject(new Error("refused"));
        const c: Any = { queryObject: async () => ({}), queryArray: async () => ({}), end: async () => {}, release: () => { slots++; } };
        return Promise.resolve(c);
      },
    };
  };
  return { w, factory: factory as Any };
}
// one caller: "ok" when it got (and returned) a connection, else the error message
const go = (p: Any) => p.connect().then((c: Any) => { c.release(); return "ok"; }, (e: Error) => e.message);
// n callers whose connects hang: n abandoned attempts
async function capped(p: Any, n: number) {
  for (let i = 0; i < n; i++) await go(p);
  assertEquals(p.unanswered, n);
}

Deno.test("probe FAILED: another probe follows, also after more failed probes than the pool has slots; the count, the permit and the interval are kept", async () => {
  const { w, factory } = world(2);
  const p = new ResilientPool(factory, 2, { connectBoundMs: 20, maxUnanswered: 2, probeIntervalMs: 30 });
  await capped(p, 2);
  w.mode = "fail";
  const n0 = w.calls, g0 = p.generations;
  for (let i = 0; i < 4; i++) {
    await sleep(40);
    assert(String(await go(p)).includes("refused"), `probe ${i + 1} went out and failed`);
    assertEquals(p.free, 2, "a failed probe gives its permit back"); // q23
    assert(String(await go(p)).includes("not opening another"), "a caller right after a failed probe is refused: the interval restarts at the probe"); // q26
  }
  assertEquals(w.calls - n0, 4, "one probe per interval, not one per caller"); // q09 q26
  assertEquals(p.unanswered, 2, "a failed probe does not clear the count"); // q18
  assertEquals(p.generations - g0, 4, "each failed probe retired its generation (a lost library slot is never reused)"); // q24
  w.mode = "up";
  await sleep(40);
  assertEquals(await go(p), "ok", "a recovered database is used after the failed probes"); // q01 q02
  assertEquals(p.free, 2);
  assertEquals(p.unanswered, 0);
});

Deno.test("probe HUNG: it is abandoned and counted, and another probe follows one interval later", async () => {
  const { w, factory } = world(4);
  const p = new ResilientPool(factory, 4, { connectBoundMs: 20, maxUnanswered: 2, probeIntervalMs: 30 });
  await capped(p, 2);
  await sleep(40);
  await go(p); // the probe: sent, hangs, abandoned
  assertEquals(w.calls, 3);
  assertEquals(p.unanswered, 3, "a hung probe stays counted"); // q18
  assert(String(await go(p)).includes("not opening another"), "no second probe while the interval has not passed"); // q03 q26
  await sleep(40);
  await go(p); // the next probe
  assertEquals(w.calls, 4, "the flag was cleared when the first probe was abandoned"); // q01 q02
  w.mode = "up";
  await sleep(40);
  assertEquals(await go(p), "ok");
  assertEquals(p.free, 4);
});

Deno.test("production defaults: a pool built with no options uses the named cap, and the probe interval is at most the bound", async () => {
  assert(PROBE_INTERVAL_MS <= CONNECT_BOUND_MS, `PROBE_INTERVAL_MS=${PROBE_INTERVAL_MS}`); // q20
  const { w, factory } = world(8);
  const p = new ResilientPool(factory, 8, { connectBoundMs: 20 }); // no maxUnanswered, no probeIntervalMs
  await capped(p, MAX_UNANSWERED_CONNECTS);
  await go(p);
  assertEquals(w.calls, MAX_UNANSWERED_CONNECTS, "past the default cap the next caller opens nothing"); // q21
});

// The pool's clocks are monotonic (performance.now). The wall clock jumps under WSL: a jump back used to leave every caller refused until it was restored
// (the probe was never due), and a jump back while a caller waited for a permit gave its connect the jump on top of its bound.
Deno.test("clock: a wall clock set back an hour while capped does not stop the probe", async () => {
  const realNow = Date.now;
  try {
    const { w, factory } = world(2);
    const p = new ResilientPool(factory, 2, { connectBoundMs: 20, maxUnanswered: 2, probeIntervalMs: 60 });
    await capped(p, 2);
    Date.now = () => realNow() - 3_600_000;
    w.mode = "up";
    await sleep(80);
    assertEquals(await go(p), "ok", "the probe went out after one interval of REAL time");
  } finally {
    Date.now = realNow;
  }
});

Deno.test("clock: a wall clock set back an hour while a caller waits for a permit does not extend its bound", async () => {
  const realNow = Date.now;
  let guard: ReturnType<typeof setTimeout> | undefined;
  try {
    const { w, factory } = world(1);
    const p = new ResilientPool(factory, 1, { connectBoundMs: 100, maxUnanswered: 99 });
    w.mode = "up";
    const held = await p.connect(); // takes the only permit
    w.mode = "hang";
    const t0 = performance.now();
    const waiter = go(p); // waits for the permit; its connect will hang (the world is in "hang" mode below)
    await sleep(30);
    Date.now = () => realNow() - 3_600_000;
    held.release(); // the waiter now gets the permit
    const result = await Promise.race([waiter, new Promise<string>((r) => { guard = setTimeout(() => r("NO ANSWER within 600 ms"), 600); })]);
    clearTimeout(guard);
    assert(!String(result).startsWith("NO ANSWER"), "the waiter was answered inside its bound");
    assert(performance.now() - t0 < 500, `took ${performance.now() - t0} ms`);
  } finally {
    Date.now = realNow;
    clearTimeout(guard);
  }
});

// attempts that can be answered or failed from outside: the "late" transitions of an abandoned attempt
function lateWorld() {
  const w = { calls: 0, pending: [] as { ok: () => void; no: () => void }[], closed: 0 };
  const factory: Any = () => ({
    connect: () => {
      w.calls++;
      return new Promise((res, rej) => {
        const c: Any = { queryObject: async () => ({}), queryArray: async () => ({}), end: async () => { w.closed++; }, release: () => {} };
        w.pending.push({ ok: () => res(c), no: () => rej(new Error("reset by peer")) });
      });
    },
  });
  return { w, factory };
}

Deno.test("probe LATE: an abandoned attempt that answers late leaves the count and its client is closed; one that fails late leaves the count; neither clears the others", async () => {
  const { w, factory } = lateWorld();
  const p = new ResilientPool(factory, 8, { connectBoundMs: 20, maxUnanswered: 4, probeIntervalMs: 1000 });
  await capped(p, 4);
  w.pending[0].ok(); // answers late
  await sleep(5);
  assertEquals(p.unanswered, 3, "a late answer takes its own place out of the count only"); // q06 q07 q14
  assertEquals(w.closed, 1, "its client is closed, not leaked"); // q14
  w.pending[1].no(); // fails late
  await sleep(5);
  assertEquals(p.unanswered, 2, "a late failure takes its own place out of the count only"); // q05 q07
  assertEquals(w.closed, 1);
});

// ---- round 5 (test 4, D6): three transitions no test covered. From test4/lab/probe_gap2_test.ts, in the suite's style. ----
function upWorld() {
  const w = { up: false, calls: 0 };
  const factory: Any = () => ({
    connect: () => {
      w.calls++;
      if (!w.up) return new Promise(() => {});
      return Promise.resolve({ queryObject: async () => ({}), queryArray: async () => ({}), end: async () => {}, release: () => {} });
    },
  });
  return { w, factory };
}

Deno.test("probe ANSWERED: the flag is cleared too, so a SECOND outage gets its probe", async () => { // r18
  const { w, factory } = upWorld();
  const p = new ResilientPool(factory, 4, { connectBoundMs: 20, maxUnanswered: 2, probeIntervalMs: 30 });
  for (let outage = 1; outage <= 3; outage++) {
    w.up = false;
    await go(p);
    await go(p);
    assertEquals(p.unanswered, 2);
    w.up = true;
    await sleep(40);
    assertEquals(await go(p), "ok", `outage ${outage}: the probe goes out and is answered`);
  }
});

Deno.test("a refused caller does not move the probe clock: under steady traffic the probe still goes out", async () => { // r19
  const { w, factory } = upWorld();
  const p = new ResilientPool(factory, 4, { connectBoundMs: 20, maxUnanswered: 2, probeIntervalMs: 60 });
  await go(p);
  await go(p);
  w.up = true;
  const t0 = performance.now();
  let r = "";
  while (r !== "ok" && performance.now() - t0 < 1000) {
    r = await go(p);
    await sleep(5);
  }
  assert(r === "ok" && performance.now() - t0 < 500, `after ${Math.round(performance.now() - t0)} ms of a caller every 5 ms: ${r}`);
});

Deno.test("the cap is read AFTER the wait for a permit: callers queued before the cap was reached open nothing", async () => { // s05
  const { w, factory } = upWorld();
  const p = new ResilientPool(factory, 2, { connectBoundMs: 80, maxUnanswered: 1, probeIntervalMs: 1000 });
  const first = [go(p), go(p)]; // both connects hang
  await sleep(30);
  const queued = [1, 2, 3, 4, 5].map(() => go(p));
  assertEquals(p.waiting, 5);
  await Promise.all(first);
  const results = await Promise.all(queued); // the first abandoned attempt reaches the cap (1) while five callers wait
  assertEquals(w.calls, 2, "no queued caller opened another connection");
  assertEquals(results.filter((m) => String(m).includes("not opening another")).length, 5);
  assertEquals(p.free, 2);
});

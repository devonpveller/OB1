// deno test --allow-all src/export/budget_accumulate_test.ts - rw-budget-accumulates.
// "One budget per export" (render.ts:29-30, :353): the drawn-text check and the output check share one
// Budget, so the time the first spent is gone when the second starts, and the time BETWEEN checks (the
// pandoc / Typst run) is not counted. Budget.used grows only in Budget.run's stop (verify.ts); before this
// file no test read it (surviving mutant M6 of rw-a7-2-cold-budget Review 1).
// Deterministic: no timer is raced. The export thread's performance.now() is real time plus an offset the
// test moves by hand, so "a check that takes 500 ms" is a step of 500 in the offset, not a sleep.
//   A1  Budget(300); a check counts 500 ms; then verifyText rejects with verification-budget
//   A2  Budget(3000); a check counts 2000 ms (1000 left, room for the worker start: no timing margin to race); the next verifyText passes (the test is not "always rejects")
//   A3  three checks of 1500 ms on Budget(4000): after two the next check passes, after three it rejects (it
//       accumulates over more than two checks, not just 'the last check')
//   A4  10 s pass BETWEEN the checks (uncounted); a 50 ms check leaves the next one able to pass
//       (kills a deadline taken from the construction time without `used`)
//   A5  a check that throws still counts its time
//   A6  roomy: three throwing checks of 1500 ms on Budget(4000), 10 s between them: the next check passes twice, then refuses
import { assert, assertEquals } from "jsr:@std/assert@1";
import { secretForms } from "./credentials.ts";
import { Budget, OutputRejected, verifyText } from "./verify.ts";

const SECRETS = secretForms(["Tz5QwN8mVb3Kx7Lc2Rp9Hs4Dg6Yf1Ja0", "accumulate-probe@probe.invalid"]); // synthetic
const TEXT = "A plain paragraph.";

const realNow = performance.now.bind(performance);
let offset = 0;
async function withClock<T>(f: () => Promise<T>): Promise<T> {
  offset = 0;
  Object.defineProperty(performance, "now", {
    value: () => realNow() + offset,
    configurable: true,
  });
  try {
    return await f();
  } finally {
    delete (performance as unknown as Record<string, unknown>).now;
  }
}
// a check that counts `ms` against the budget: its body awaits while the export's clock moves `ms`
const spend = (b: Budget, ms: number) =>
  b.check("txt", SECRETS, async () => {
    await Promise.resolve();
    offset += ms;
  });
const code = async (f: () => Promise<unknown>) => {
  try {
    await f();
    return "ok";
  } catch (e) {
    return e instanceof OutputRejected ? e.code : `thrown: ${String(e)}`;
  }
};

Deno.test("A1 a check that counted 500 ms of Budget(300) leaves the next check out of time", () =>
  withClock(async () => {
    const b = new Budget(300);
    await spend(b, 500);
    assertEquals(await code(() => verifyText(TEXT, SECRETS, "txt", b)), "verification-budget");
  }));

Deno.test("A2 a check that counted 2000 ms of Budget(3000) leaves the next check able to pass", () =>
  withClock(async () => {
    const b = new Budget(3000);
    await spend(b, 2000); // 1000 left; the pool's worker start between the clock and the send is a few ms to ~150 ms
    assertEquals(await code(() => verifyText(TEXT, SECRETS, "txt", b)), "ok");
  }));

Deno.test("A3 the time of several checks adds up", () =>
  withClock(async () => {
    const b = new Budget(4000);
    await spend(b, 1500);
    await spend(b, 1500); // 3000 used of 4000
    assertEquals(await code(() => verifyText(TEXT, SECRETS, "txt", b)), "ok");
    await spend(b, 1500); // 4500+ used of 4000
    assertEquals(await code(() => verifyText(TEXT, SECRETS, "txt", b)), "verification-budget");
  }));

Deno.test("A4 time between the checks is not counted", () =>
  withClock(async () => {
    const b = new Budget(3000);
    await spend(b, 50);
    offset += 10_000; // the pandoc / Typst run between the drawn-text check and the output check
    assertEquals(await code(() => verifyText(TEXT, SECRETS, "txt", b)), "ok");
  }));

Deno.test("A5 a check that throws still counts its time", () =>
  withClock(async () => {
    const b = new Budget(300);
    const e = await code(() =>
      b.check("txt", SECRETS, async () => {
        await Promise.resolve();
        offset += 500;
        throw new OutputRejected("output-verification", "txt", "probe");
      })
    );
    assertEquals(e, "output-verification");
    assert(await code(() => verifyText(TEXT, SECRETS, "txt", b)) === "verification-budget");
  }));

// A6 roomy: a throwing check counts its time and releases the clock (no stuck `since`), with room for the
// worker start so no verdict depends on it. 10 s pass between the checks (uncounted): a rejected check that
// never stopped its clock leaves `since` set, the next deadline is in the past, and the check after it
// rejects with a whole budget left (mutant N1b).
Deno.test("A6 a throwing check counts its time, and the budget it leaves is exactly what is left", () =>
  withClock(async () => {
    const b = new Budget(4000);
    const throwing = (ms: number) =>
      code(() =>
        b.check("txt", SECRETS, async () => {
          await Promise.resolve();
          offset += ms;
          throw new OutputRejected("output-verification", "txt", "probe");
        })
      );
    assertEquals(await throwing(1500), "output-verification"); // 1500 used
    offset += 10_000;
    assertEquals(await code(() => verifyText(TEXT, SECRETS, "txt", b)), "ok"); // 2500 left
    assertEquals(await throwing(1500), "output-verification"); // 3000 used
    offset += 10_000;
    assertEquals(await code(() => verifyText(TEXT, SECRETS, "txt", b)), "ok"); // 1000 left
    assertEquals(await throwing(1500), "output-verification"); // 4500 used of 4000
    offset += 10_000;
    assertEquals(await code(() => verifyText(TEXT, SECRETS, "txt", b)), "verification-budget");
  }));

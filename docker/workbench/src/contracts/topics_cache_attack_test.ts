// deno test src/contracts/topics_cache_attack_test.ts - rw-discover-topics-speed fix round 2: the attack cases tester attempt 2 wrote for
// logic/topics_cache.ts (tester-rw-dts-test2, journal/evidence/rw-discover-topics-speed/tester/attempt2/tester-files), adopted as they were. They
// kill the unit mutants U3 (stop() does not clear), U4 (time-limit timer not cleared), U6 (time limit does not abandon), U8 (age from the
// answer, not the start) and U14 (no catch on the background tick) that topics_cache_test.ts alone let survive.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { TopicsCache } from "./logic/topics_cache.ts";
import type { TopicsAnswer } from "./repo/library.ts";

const list = (tag: string, n = 3): TopicsAnswer => ({
  total: n,
  topics: Array.from({ length: n }, (_, i) => ({ slug: `content/tool/${tag}-${i}`, title: `${tag} ${i}`, page_class: "entity", sources: n - i, not_active: 0 })),
});
const tag = (a: TopicsAnswer) => a.topics[0]?.slug.split("/").pop()!.split("-")[0];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.test("T-A1 (F2): a late answer that arrives BEFORE any new refresh is dropped; the next read runs a new load and never sees it", async () => {
  let t = 0, loads = 0;
  const pending: ((v: TopicsAnswer) => void)[] = [];
  const c = new TopicsCache(() => {
    loads++;
    if (loads === 1) return new Promise<TopicsAnswer>((r) => pending.push(r));
    return Promise.resolve(list(`n${loads}`));
  }, 60_000, () => t, () => {}, 40);
  await assertRejects(() => c.get(3), Error, "took over 40 ms");
  pending[0](list("late")); // the abandoned refresh answers before anyone reads again
  await sleep(5);
  t += 10;
  const a = await c.get(3);
  assertEquals(tag(a), "n2", "the late answer of the abandoned refresh was served");
  assertEquals(loads, 2);
});

Deno.test("T-A2 (F2): the time-limit timer is cleared when a refresh answers in time (sanitizer: no leaked timer)", async () => {
  const c = new TopicsCache(() => Promise.resolve(list("ok")), 60_000, undefined, () => {}, 60_000);
  assertEquals(tag(await c.get(3)), "ok");
});

Deno.test("T-A2b (F2): the time-limit timer is cleared when a refresh FAILS in time (sanitizer: no leaked timer)", async () => {
  const c = new TopicsCache(() => Promise.reject(new Error("boom")), 60_000, undefined, () => {}, 60_000);
  await assertRejects(() => c.get(3), Error, "boom");
});

Deno.test("T-A3: the background refresh does not pile up when a refresh is slower than the interval", async () => {
  let loads = 0;
  let release: (() => void) | null = null;
  const c = new TopicsCache(() => {
    loads++;
    // fix round 3 (tester attempt 3, Deno 2.3.3 "Leaks detected: A timer"): only the FIRST load hangs; a load a later tick starts
    // answers at once, so no refresh - and no refresh time-limit timer - is still pending when the test ends
    if (loads > 1) return Promise.resolve(list(`p${loads}`));
    return new Promise<TopicsAnswer>((r) => { release = () => r(list(`p${loads}`)); });
  }, 100, undefined, () => {}, 10_000); // interval 50 ms, the refresh hangs for ~300 ms
  try {
    c.start();
    await sleep(300); // ~6 ticks while the first refresh is still running
    assertEquals(loads, 1, `ticks started ${loads} loads while one was in flight`);
    release!();
    await sleep(5);
  } finally {
    c.stop();
  }
});

Deno.test("T-A4: a failing background refresh is logged, never an unhandled rejection, and the app keeps going", async () => {
  const logs: string[] = [];
  let loads = 0;
  const c = new TopicsCache(() => { loads++; return Promise.reject(new Error(`db down ${loads}`)); }, 100, undefined, (m) => logs.push(m), 10_000);
  try {
    c.start();
    await sleep(170); // the start tick plus a few interval ticks
    assert(loads >= 2, `loads ${loads}`);
    assert(logs.length >= 2 && logs.every((m) => m.startsWith("[topics] background refresh failed: db down")), JSON.stringify(logs));
  } finally {
    c.stop();
  }
});

Deno.test("T-A5: stop() ends the background refresh - no load after stop", async () => {
  let loads = 0;
  const c = new TopicsCache(() => { loads++; return Promise.resolve(list(`s${loads}`)); }, 60, undefined, () => {}, 10_000);
  c.start();
  await sleep(5);
  c.stop();
  const after = loads;
  await sleep(150); // five intervals
  assertEquals(loads, after, "a load ran after stop()");
  c.stop(); // idempotent
});

Deno.test("T-A6: a list's age counts from its refresh START, so a slow refresh's time counts against the bound", async () => {
  let t = 0, loads = 0;
  const c = new TopicsCache(() => { loads++; const v = list(`a${loads}`); t += 30_000; return Promise.resolve(v); }, 60_000, () => t, () => {}, 10_000_000);
  assertEquals(tag(await c.get(3)), "a1"); // started at 0, answered at 30 000
  t = 60_000; // 60 000 since its START (30 000 since its answer): at the bound, so the read must wait for a fresh list
  assertEquals(tag(await c.get(3)), "a2", "a list 60 000 ms past its refresh START was served (age counted from the answer)");
});

Deno.test("T-A7: a read at exactly the bound waits (never served at the bound); a read 1 ms before is served", async () => {
  let t = 0, loads = 0;
  const c = new TopicsCache(() => { loads++; return Promise.resolve(list(`b${loads}`)); }, 1000, () => t, () => {}, 10_000_000);
  await c.get(3);
  t = 999;
  assertEquals(tag(await c.get(3)), "b1");
  await sleep(1); // the half-bound refresh (started at 999) lands
  t = 999 + 1000;
  const before = loads;
  await c.get(3);
  assertEquals(loads, before + 1);
});

Deno.test("T-A8: every read gets the same shared list whatever its limit, sliced per read and copied (no caller state)", async () => {
  const c = new TopicsCache(() => Promise.resolve(list("x", 300)), 60_000, undefined, () => {}, 10_000);
  const a = await c.get(1), b = await c.get(300), z = await c.get(0);
  assertEquals(a.topics.length, 1);
  assertEquals(b.topics.length, 300);
  assertEquals(z.topics.length, 0);
  assertEquals(a.total, 300);
  assertEquals(z.total, 300);
  a.topics[0].title = "MUTATED-BY-A";
  assertEquals((await c.get(1)).topics[0].title, "x 0");
});

Deno.test("T-A2c (F2): the time-limit timer is cleared once the refresh settles (tracked set/clear, success and failure)", async () => {
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
  const live = new Set<unknown>();
  // deno-lint-ignore no-explicit-any
  (globalThis as any).setTimeout = (fn: () => void, ms?: number) => { const id = realSet(() => { live.delete(id); fn(); }, ms); live.add(id); return id; };
  // deno-lint-ignore no-explicit-any
  (globalThis as any).clearTimeout = (id: any) => { live.delete(id); realClear(id); };
  try {
    const ok = new TopicsCache(() => Promise.resolve(list("ok")), 60_000, undefined, () => {}, 60_000);
    await ok.get(3);
    assertEquals(live.size, 0, "a time-limit timer is still armed after a refresh that answered");
    const bad = new TopicsCache(() => Promise.reject(new Error("boom")), 60_000, undefined, () => {}, 60_000);
    await assertRejects(() => bad.get(3), Error, "boom");
    assertEquals(live.size, 0, "a time-limit timer is still armed after a refresh that failed");
  } finally {
    for (const id of live) realClear(id as number);
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
});

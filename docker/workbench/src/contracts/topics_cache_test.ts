// deno test src/contracts/topics_cache_test.ts - rw-discover-topics-speed: the shared topics list's refresh rule, with a fake
// clock and a fake loader (no database). The DB lab's cases (library_integration_test.ts, library_topics_volume_test.ts) show the
// same rule over the real statement.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { TopicsCache, topicsChanged, topicsMaxAgeFromEnv, topicsWrite } from "./logic/topics_cache.ts";
import type { TopicsAnswer } from "./repo/library.ts";

const list = (tag: string, n = 300): TopicsAnswer => ({
  total: n + 7,
  topics: Array.from({ length: n }, (_, i) => ({ slug: `content/tool/${tag}-${String(i).padStart(3, "0")}`, title: `${tag} ${i}`, page_class: "entity", sources: n - i, not_active: 0 })),
});
function rig(maxAgeMs = 60_000) {
  let t = 1_000_000;
  let gen = 0;
  const gates: { resolve: (v: TopicsAnswer) => void; reject: (e: Error) => void }[] = [];
  let manual = false;
  const load = () => {
    gen++;
    const g = gen;
    if (!manual) return Promise.resolve(list(`g${g}`));
    return new Promise<TopicsAnswer>((resolve, reject) => gates.push({ resolve, reject }));
  };
  const c = new TopicsCache(load, maxAgeMs, () => t);
  return {
    c,
    tick: (ms: number) => { t += ms; },
    hold: () => { manual = true; },
    release: (tag: string) => gates.shift()!.resolve(list(tag)),
    failNext: (msg: string) => gates.shift()!.reject(new Error(msg)),
    loads: () => gen,
  };
}
const tag = (a: TopicsAnswer) => a.topics[0]?.slug.split("/").pop()!.split("-")[0];
const flush = () => new Promise((r) => setTimeout(r, 0));

Deno.test("topics cache: a cold read waits for one load; reads within half the bound are served without any load", async () => {
  const r = rig();
  const a = await r.c.get(120);
  assertEquals(r.loads(), 1);
  assertEquals(a.topics.length, 120);
  assertEquals(a.total, 307);
  for (let i = 0; i < 20; i++) { r.tick(1000); await r.c.get(120); } // 20 opens over 20 s
  assertEquals(r.loads(), 1);
});

Deno.test("topics cache: between half the bound and the bound the read is answered from the current list and ONE refresh starts", async () => {
  const r = rig();
  await r.c.get(5);
  r.tick(30_000);
  r.hold();
  const during = await r.c.get(5); // not blocked by the refresh, and not empty
  assertEquals(tag(during), "g1");
  assertEquals(during.topics.length, 5);
  assertEquals(r.loads(), 2);
  for (let i = 0; i < 5; i++) assertEquals(tag(await r.c.get(5)), "g1"); // still the old list while the refresh runs; no second refresh
  assertEquals(r.loads(), 2);
  r.release("g2");
  await flush();
  assertEquals(tag(await r.c.get(5)), "g2");
});

Deno.test("topics cache: a list is never served at or past the bound - the read waits for a fresh one", async () => {
  const r = rig();
  await r.c.get(5);
  r.tick(59_999);
  r.hold();
  assertEquals(tag(await r.c.get(5)), "g1"); // just inside the bound (a background refresh starts)
  r.release("g2");
  await flush();
  r.tick(60_000); // g2's age is counted from its START (59_999 after g1): now 60_000 old
  const p = r.c.get(5);
  let done = false;
  p.then(() => { done = true; });
  await flush();
  assertEquals(done, false); // the read waits
  r.release("g3");
  assertEquals(tag(await p), "g3");
});

Deno.test("topics cache: five reads at once share ONE load (single flight)", async () => {
  const r = rig();
  r.hold();
  const ps = [1, 2, 3, 4, 5].map((n) => r.c.get(n * 10));
  await flush();
  assertEquals(r.loads(), 1);
  r.release("g1");
  const out = await Promise.all(ps);
  assertEquals(out.map((x) => x.topics.length), [10, 20, 30, 40, 50]);
  assertEquals(r.c.refreshes, 1);
});

Deno.test("topics cache: one list for every caller - one caller's limit never shapes another's answer", async () => {
  const r = rig();
  const small = await r.c.get(5);
  const big = await r.c.get(300);
  assertEquals(small.topics.length, 5);
  assertEquals(big.topics.length, 300);
  assertEquals(big.topics.slice(0, 5), small.topics);
  big.topics[0].sources = -1; // an answer handed out is a copy: changing it changes no later answer
  assert((await r.c.get(1)).topics[0].sources > 0);
});

Deno.test("topics cache: a failed background refresh keeps the current list only until the bound; then the read fails, never older", async () => {
  const r = rig();
  await r.c.get(5);
  r.tick(40_000);
  r.hold();
  assertEquals(tag(await r.c.get(5)), "g1");
  r.failNext("statement timeout");
  await flush();
  r.tick(10_000);
  assertEquals(tag(await r.c.get(5)), "g1"); // 50 s old: still inside the bound (a new refresh starts)
  r.failNext("statement timeout");
  await flush();
  r.tick(10_000); // 60 s old
  const p = r.c.get(5);
  await flush();
  r.failNext("statement timeout");
  await assertRejects(() => p, Error, "statement timeout");
});

Deno.test("topics cache: the bound from the environment", () => {
  for (const bad of [undefined, "", "abc", "-5", "0", "999", "3600001", "1e5", " "]) assertEquals(topicsMaxAgeFromEnv(bad), 300_000, String(bad));
  assertEquals(topicsMaxAgeFromEnv("30000"), 30_000);
  assertEquals(topicsMaxAgeFromEnv("3600000"), 3_600_000);
});

Deno.test("topics cache (F1): ages come from a monotonic clock - a wall clock stepped back or forward changes nothing", async () => {
  let loads = 0;
  const c = new TopicsCache(() => Promise.resolve(list(`m${++loads}`)), 200); // the default clock
  const realNow = Date.now;
  try {
    await c.get(5);
    assertEquals(loads, 1);
    Date.now = () => realNow() + 3_600_000; // the wall clock jumps an hour forward: the list is not expired by it
    assertEquals(tag(await c.get(5)), "m1");
    assertEquals(loads, 1);
    Date.now = () => realNow() - 3_600_000; // an hour back: the list still expires on time
    await new Promise((r) => setTimeout(r, 250));
    assertEquals(tag(await c.get(5)), "m2");
    assertEquals(loads, 2);
  } finally {
    Date.now = realNow;
  }
});

Deno.test("topics cache (F2): a refresh that never answers fails the waiting reads at its own time limit; a late answer is dropped; the next read after it settled starts a new one", async () => {
  let t = 0;
  const pending: ((v: TopicsAnswer) => void)[] = [];
  let loads = 0;
  const load = () => {
    loads++;
    if (loads === 1) return new Promise<TopicsAnswer>((resolve) => pending.push(resolve)); // hangs (a pool connect that never returns)
    return Promise.resolve(list(`r${loads}`));
  };
  const c = new TopicsCache(load, 60_000, () => t, () => {}, 50);
  const waiting = [c.get(5), c.get(10), c.get(300)];
  for (const w of waiting) await assertRejects(() => w, Error, "took over 50 ms"); // every expired read is released, none waits forever
  assertEquals(loads, 1);
  // rw-discover-follow-r2: while the abandoned load is still pending no second one is started (it used to be: "a new refresh, not the hung one")
  await assertRejects(() => c.get(5), Error, "still pending");
  assertEquals(loads, 1);
  pending[0](list("late")); // the abandoned refresh answers at last: dropped, and its slot is free again
  await flush();
  assertEquals(tag(await c.get(5)), "r2"); // a new refresh, never the late answer
  assertEquals(loads, 2);
  t += 1000;
  assertEquals(tag(await c.get(5)), "r2"); // and the late answer never replaced it
});

Deno.test("topics cache (rw-discover-follow-r2): a connect that never answers leaves at most ONE pending load across many ticks and reads; the reads fail; an older list is never served", async () => {
  let t = 0, loads = 0;
  const c = new TopicsCache(() => { loads++; return new Promise<TopicsAnswer>(() => {}); }, 1000, () => t, () => {}, 40);
  // a cold read: the one load starts, the read fails at the time limit
  await assertRejects(() => c.get(5), Error, "took over 40 ms");
  assertEquals(loads, 1);
  // many more reads, each after the clock moved on (still inside the grace of 6 x 40 ms of the monotonic clock)
  for (let i = 0; i < 8; i++) {
    t += 10;
    await assertRejects(() => c.get(5), Error, "still pending");
    await assertRejects(() => Promise.all([c.get(5), c.get(300)]), Error, "still pending");
  }
  // background ticks and a change are refresh attempts too
  c.invalidate();
  assertEquals(loads, 1, "no second load while the abandoned one is pending");
  // no clock releases the slot: ten minutes later (several production ticks of 150 s) still ONE load, the reads still fail
  for (let i = 0; i < 4; i++) {
    t += 150_000;
    await assertRejects(() => c.get(5), Error, "still pending");
  }
  assertEquals(loads, 1);
});

Deno.test("topics cache (rw-discover-follow-r2): the background ticks of a kept-warm list over a hung connect start ONE load, not one per tick", async () => {
  let loads = 0;
  const logs: string[] = [];
  const c = new TopicsCache(() => { loads++; return new Promise<TopicsAnswer>(() => {}); }, 100, undefined, (m) => logs.push(m), 20).start();
  await new Promise((r) => setTimeout(r, 330)); // about six ticks (every 50 ms)
  c.stop();
  assertEquals(loads, 1);
  assert(logs.length >= 3, "the later ticks failed fast and were logged, not left pending");
});

Deno.test("topics cache (rw-discover-follow-r2): a hung load that later REJECTS frees the slot; the next read starts a new load", async () => {
  let t = 0, loads = 0;
  let rejectFirst: (e: Error) => void = () => {};
  const c = new TopicsCache(() => {
    loads++;
    if (loads === 1) return new Promise<TopicsAnswer>((_r, rej) => { rejectFirst = rej; });
    return Promise.resolve(list(`r${loads}`));
  }, 60_000, () => t, () => {}, 30);
  await assertRejects(() => c.get(5), Error, "took over 30 ms");
  await assertRejects(() => c.get(5), Error, "still pending");
  assertEquals(loads, 1);
  rejectFirst(new Error("connect refused")); // the hung connect finally gives up
  await flush();
  assertEquals(tag(await c.get(5)), "r2");
  assertEquals(loads, 2);
});

Deno.test("topics cache (rw-discover-follow-r2): the hung slot is not released by the production clock: ticks every 150 s and reads for an hour start no second load", async () => {
  let t = 0, loads = 0;
  const c = new TopicsCache(() => { loads++; return new Promise<TopicsAnswer>(() => {}); }, 300_000, () => t, () => {}, 25); // the production bound (5 min), default everything else
  await assertRejects(() => c.get(5), Error, "took over 25 ms");
  for (let i = 0; i < 24; i++) { t += 150_000; await assertRejects(() => c.get(5), Error, "still pending"); }
  assertEquals(loads, 1);
});

Deno.test("topics cache (rw-discover-follow-r2): a hung connect never lets an older list be served after the bound", async () => {
  let t = 0, loads = 0;
  let hang = false;
  const c = new TopicsCache(() => { loads++; return hang ? new Promise<TopicsAnswer>(() => {}) : Promise.resolve(list("old")); }, 1000, () => t, () => {}, 40);
  assertEquals(tag(await c.get(5)), "old");
  hang = true;
  t += 600; // half the bound: the read is served from the list and starts the background refresh, which hangs
  assertEquals(tag(await c.get(5)), "old");
  await new Promise((r) => setTimeout(r, 80)); // the refresh is abandoned at its time limit; its load is still pending
  assertEquals(loads, 2);
  t += 500; // past the bound
  await assertRejects(() => c.get(5), Error, "still pending"); // fails as before; the old list is not served; no third load
  assertEquals(loads, 2);
});

Deno.test("topics cache: start() warms the list at once and keeps refreshing it every half bound with nobody reading; a read during the warm-up joins it", async () => {
  let loads = 0;
  let release: (() => void) | null = null;
  const c = new TopicsCache(() => {
    loads++;
    if (loads === 1) return new Promise<TopicsAnswer>((r) => { release = () => r(list("w1")); });
    return Promise.resolve(list(`w${loads}`));
  }, 200);
  try {
    c.start();
    assertEquals(loads, 1); // warming before any read
    const early = c.get(5); // a read during the warm-up waits for it, it does not start a second statement
    await flush();
    assertEquals(loads, 1);
    release!();
    assertEquals(tag(await early), "w1");
    await new Promise((r) => setTimeout(r, 450)); // two half-bound ticks, no reader
    assert(loads >= 3, `loads ${loads}`);
    const t0 = performance.now();
    const warm = await c.get(5); // answered from the kept-warm list, never the statement
    assert(performance.now() - t0 < 50);
    assert(Number(tag(warm).slice(1)) >= 2);
  } finally {
    c.stop();
  }
});

// ---- fix round 2 (operator decision 2026-12-16): a hide / erase through the workbench clears the list at once ----
Deno.test("topics cache (clear on change): after topicsChanged() the next read waits for a list read AFTER the change; the old list is never served again", async () => {
  const r = rig(300_000);
  assertEquals(tag(await r.c.get(5)), "g1");
  r.tick(1000);
  assertEquals(tag(await r.c.get(5)), "g1"); // well inside the bound: served
  topicsChanged(); // a hide / erase committed
  assertEquals(tag(await r.c.get(5)), "g2"); // not the 1 s old list: a new read
  assertEquals(r.loads(), 2);
  assertEquals(tag(await topicsWrite(Promise.resolve(await r.c.get(5)))), "g2"); // the helper passes the value through, and clears after it
  assertEquals(tag(await r.c.get(5)), "g3"); // and cleared again
});

Deno.test("topics cache (clear on change, the race): a refresh already running when the change lands never puts its pre-change answer back; a read after the change gets a refresh that STARTED after it; never two loads at once", async () => {
  const r = rig(300_000);
  r.hold();
  const before = r.c.get(5); // a cold read: refresh #1 starts and reads the PRE-change rows
  await flush();
  assertEquals(r.loads(), 1);
  topicsChanged(); // the erase commits while #1 is still running
  const after = r.c.get(5); // a read that arrives after the change
  await flush();
  assertEquals(r.loads(), 1); // it does not start a second statement beside #1
  r.release("pre"); // #1 answers with what it read before the change
  assertEquals(tag(await before), "pre"); // the read that asked before the change gets that answer...
  await flush();
  assertEquals(r.loads(), 2); // ...and only then refresh #2 starts, after the change
  r.release("post");
  assertEquals(tag(await after), "post"); // the read after the change never sees the pre-change list
  assertEquals(tag(await r.c.get(5)), "post"); // and "pre" was never stored
});

Deno.test("topics cache (clear on change): a background refresh at half the bound that started before the change cannot repopulate the list", async () => {
  const r = rig(10_000);
  await r.c.get(5); // g1
  r.tick(6000);
  r.hold();
  assertEquals(tag(await r.c.get(5)), "g1"); // half the bound: served, and refresh #2 starts in the background
  assertEquals(r.loads(), 2);
  topicsChanged();
  const next = r.c.get(5); // no list: waits, chained behind #2
  r.release("stale"); // #2 read the pre-change rows
  await flush();
  assertEquals(r.loads(), 3);
  r.release("fresh");
  assertEquals(tag(await next), "fresh");
});

Deno.test("topics cache (clear on change): a kept-warm list starts its refresh at once on a change, and every list in the process is cleared", async () => {
  let a = 0, b = 0;
  const ca = new TopicsCache(() => Promise.resolve(list(`a${++a}`)), 60_000);
  const cb = new TopicsCache(() => Promise.resolve(list(`b${++b}`)), 60_000);
  try {
    ca.start(); // warm
    await flush();
    await cb.get(5); // read on demand
    assertEquals([a, b], [1, 1]);
    topicsChanged();
    await flush();
    assertEquals(a, 2); // the warm one refreshed without waiting for a reader
    assertEquals(b, 1); // the other refreshes on its next read
    assertEquals(tag(await cb.get(5)), "b2");
    assertEquals(tag(await ca.get(5)), "a2");
  } finally {
    ca.stop();
  }
});


// ---- rw-topics-pool-bound ----
// part 1: the load is handed an AbortSignal that fires when its refresh is abandoned; a load that honours it (the production Db does: it closes the
// connection) rejects, so the hung slot clears and the next read starts ONE new load
function silentConnection() {
  // a fake connection that never answers: its load ends only when the signal fires, as contracts/db.ts poolDb(pool, signal) ends it
  const s = { loads: 0, pending: 0, worstPending: 0, aborted: 0, signals: [] as AbortSignal[], silent: true };
  const load = (signal: AbortSignal): Promise<TopicsAnswer> => {
    s.loads++;
    s.signals.push(signal);
    if (!s.silent) return Promise.resolve(list(`ok${s.loads}`));
    s.pending++;
    s.worstPending = Math.max(s.worstPending, s.pending);
    return new Promise<TopicsAnswer>((_res, rej) => {
      signal.addEventListener("abort", () => { s.aborted++; s.pending--; rej(new Error("abandoned: the connection was dropped")); }, { once: true });
    });
  };
  return { s, load };
}

Deno.test("topics cache (rw-topics-pool-bound): an abandoned load is told to drop its connection; the hung slot clears and the next read starts ONE new load that answers", async () => {
  const { s, load } = silentConnection();
  const c = new TopicsCache(load, 60_000, () => 0, () => {}, 30);
  await assertRejects(() => c.get(5), Error, "took over 30 ms"); // the read is released at the time limit
  assertEquals(s.aborted, 1, "the abandoned load was signalled");
  assertEquals(s.signals[0].aborted, true);
  await flush(); // the signalled load rejects: its slot is free
  s.silent = false; // the database answers again
  assertEquals(tag(await c.get(5)), "ok2", "the next read started one new load and was answered (on base: 'still pending' for as long as the connection stays silent)");
  assertEquals(s.loads, 2);
  assertEquals(s.worstPending, 1);
});

Deno.test("topics cache (rw-topics-pool-bound): the signal is NOT fired for a load that answers in time, and is fired once per abandoned load only", async () => {
  const { s, load } = silentConnection();
  s.silent = false;
  const c = new TopicsCache(load, 60_000, () => 0, () => {}, 30);
  await c.get(5);
  await new Promise((r) => setTimeout(r, 60)); // past the time limit: the load had settled, its timer was cleared
  assertEquals(s.signals[0].aborted, false);
  assertEquals(s.aborted, 0);
});

Deno.test("topics cache (rw-topics-pool-bound): a database that stays silent for many ticks and reads - one load pending at any moment (worst = 1), every abandoned one dropped", async () => {
  const { s, load } = silentConnection();
  let t = 0;
  const c = new TopicsCache(load, 1000, () => t, () => {}, 25);
  for (let i = 0; i < 12; i++) {
    t += 600; // always past half the bound or past the bound: each read needs a load
    await assertRejects(() => c.get(5), Error); // either "took over 25 ms" (a new load, dropped at its limit) or "still pending"
    await flush();
    c.invalidate();
    assert(s.pending <= 1);
  }
  assertEquals(s.worstPending, 1);
  assert(s.loads >= 6, `abandoned loads are dropped and replaced (${s.loads} loads)`);
  assertEquals(s.aborted, s.loads, "every load that was started was dropped when abandoned");
});

Deno.test("topics cache (rw-topics-pool-bound): a load that ignores the signal still holds its slot as before (no second pending load)", async () => {
  let loads = 0;
  const c = new TopicsCache(() => { loads++; return new Promise<TopicsAnswer>(() => {}); }, 60_000, () => 0, () => {}, 30);
  await assertRejects(() => c.get(5), Error, "took over 30 ms");
  await flush();
  await assertRejects(() => c.get(5), Error, "still pending");
  assertEquals(loads, 1);
});

// part 2: the write helper clears when the write settles EITHER way
Deno.test("topics write (rw-topics-pool-bound): the lists are cleared when the write fails (a commit whose reply was lost) as well as when it succeeds; the value or the error passes through", async () => {
  const r = rig(300_000);
  assertEquals(tag(await r.c.get(5)), "g1");
  assertEquals(await topicsWrite(Promise.resolve(7)), 7);
  assertEquals(tag(await r.c.get(5)), "g2", "cleared after a successful write");
  await assertRejects(() => topicsWrite(Promise.reject(new Error("connection lost on the COMMIT reply"))), Error, "COMMIT reply");
  assertEquals(tag(await r.c.get(5)), "g3", "cleared after a failed write too (the commit may have landed)");
});


// fix round 1 (tester attempt 1, probe D / mutant OWN-1): the clear comes AFTER the write has settled, never before it
Deno.test("topics write (fix round 1, probe D): a read that arrives while the write is still in flight cannot re-list the hidden source after the commit", async () => {
  let rows = ["hidden-src-topic"];
  let now = 0;
  const c = new TopicsCache(() => Promise.resolve({ total: rows.length, topics: rows.map((s) => ({ slug: s, title: s, page_class: "entity", sources: 1, not_active: 0 })) }), 1000, () => now, () => {}, 1000);
  assertEquals((await c.get(5)).topics.length, 1);
  let commit!: () => void;
  const write = new Promise<string>((r) => { commit = () => { rows = []; r("ok"); }; });
  const w = topicsWrite(write);
  assertEquals((await c.get(5)).topics.length, 1); // in flight: the old list is served (the commit has not happened)
  commit(); // the commit lands
  await w;
  assertEquals((await c.get(5)).topics.length, 0, "the hidden source's topic is still served after the write settled");
});

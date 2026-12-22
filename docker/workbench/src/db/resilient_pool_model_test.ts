// deno test --allow-env --allow-read --allow-net src/db/resilient_pool_model_test.ts - rw-wb-db-pool-reconnect, fix round 2.
// The tester's permit model (test 2, journal/evidence/rw-wb-db-pool-reconnect/test2/lab/model.ts), taken in as a unit test: seeded random operations over a
// fake library pool on a VIRTUAL clock. Invariants after every few steps: free permits stay within 0..size; free + held + connecting == size; no caller waits
// while a permit is free; every caller settles within its bound; nobody queues inside the library pool; no client is held by two callers; at the end the pool is
// idle with all permits back and admits exactly `size`. Fixed seeds and step count: a few seconds. P5 (a permit handed on AND freed) and P7 (a fresh bound for the
// connect) break it on every seed.
import { assert } from "jsr:@std/assert@1";
import { PostgresError } from "postgres";
import { CONNECT_BOUND_MS, ResilientPool } from "./resilient_pool.ts";

let now = 1_000_000, tid = 0;
const timers = new Map<number, { at: number; f: () => void; seq: number }>();
// deno-lint-ignore no-explicit-any
const g = globalThis as any;
const err = (sev: string, code: string) => new PostgresError({ severity: sev, code, message: "m" } as never);
g.setTimeout = (f: () => void, ms = 0) => {
  const id = ++tid;
  timers.set(id, { at: now + Math.max(0, ms), f, seq: id });
  return id;
};
g.clearTimeout = (id: number) => {
  timers.delete(id);
};
Date.now = () => now;
performance.now = () => now; // the pool's clock is monotonic (performance.now)
const flush = async () => {
  for (let i = 0; i < 600; i++) await Promise.resolve();
};
async function advance(ms: number) {
  await flush(); // a real event loop drains microtasks before time passes
  const end = now + ms;
  for (;;) {
    let best: { id: number; at: number; f: () => void; seq: number } | null = null;
    for (const [id, t] of timers) {
      if (t.at <= end && (!best || t.at < best.at || (t.at === best.at && t.seq < best.seq))) best = { id, ...t };
    }
    if (!best) break;
    now = Math.max(now, best.at);
    timers.delete(best.id);
    best.f();
    await flush();
  }
  now = end;
}
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function run(seed: number, STEPS: number, HOSTILE: boolean) {
  const r = rng(seed), pick = (n: number) => Math.floor(r() * n);
  const size = 1 + pick(8), B = 100; // bound: 100 virtual ms
  const viol = new Map<string, number>();
  let firstAt = "", step = 0;
  const bad = (m: string) => {
    if (!viol.size) firstAt = `step ${step}: ${m}`;
    viol.set(m, (viol.get(m) ?? 0) + 1);
  };
  const w = { mode: "up" as "up" | "down" | "hang" | "slow" };
  type C = {
    id: number; pool: number; open: boolean; holder: number; fail: unknown;
    queryObject: (s?: string) => Promise<unknown>; queryArray: (s?: string) => Promise<unknown>; end: () => Promise<void>; release: () => void;
  };
  const clients: C[] = [];
  const pools: { stack: (C | null)[]; q: ((c: C | null) => void)[] }[] = [];
  const pend: { ok: () => void; no: () => void }[] = [];
  let queuedInLib = 0, syncThrows = 0;
  const factory = () => {
    const p = { stack: Array.from({ length: size }, () => null) as (C | null)[], q: [] as ((c: C | null) => void)[] };
    const pi = pools.push(p) - 1;
    const make = (): C => {
      const c: C = {
        id: clients.length, pool: pi, open: true, holder: -1, fail: null,
        queryObject: () => c.fail ? Promise.reject(c.fail) : Promise.resolve({ rows: [] }),
        queryArray: () => c.fail ? Promise.reject(c.fail) : Promise.resolve({ rows: [] }),
        end: () => {
          c.open = false;
          const k = pick(12);
          if (k === 0) return Promise.reject(new Error("end failed"));
          if (k === 1) return new Promise((res) => g.setTimeout(res, pick(300)));
          return Promise.resolve();
        },
        release: () => {
          const h = p.q.shift();
          if (h) h(c);
          else p.stack.push(c);
          if (pick(25) === 0) throw new Error("release threw");
        },
      };
      clients.push(c);
      return c;
    };
    const body = async () => {
      if (!p.stack.length) queuedInLib++;
      const got = p.stack.length ? p.stack.pop()! : await new Promise<C | null>((res) => p.q.push(res));
      if (got && got.open) return got;
      if (w.mode === "down") throw new Error("connection refused"); // the slot is lost, as in the library
      if (w.mode === "hang" || w.mode === "slow") {
        await new Promise<void>((ok, no) => {
          const e = { ok: () => ok(), no: () => no(new Error("reset")) };
          pend.push(e);
          if (w.mode === "slow") {
            g.setTimeout(() => {
              const i = pend.indexOf(e);
              if (i >= 0) { pend.splice(i, 1); e.ok(); }
            }, [B - 1, B, B + 1, pick(2 * B)][pick(4)]);
          }
        });
      }
      if (got) { got.open = true; got.fail = null; return got; }
      return make();
    };
    return {
      connect: () => {
        if (HOSTILE && pick(40) === 0) { syncThrows++; throw new Error("sync throw"); }
        return body();
      },
    };
  };
  const pool = new ResilientPool(factory as never, size, { connectBoundMs: B, maxUnanswered: 1 + pick(4), probeIntervalMs: B });
  type Call = { id: number; t0: number; st: "wait" | "held" | "err" | "done"; c?: C };
  const open = new Set<Call>();
  let closedOut = 0, nCalls = 0, ok = 0, eWait = 0, eConn = 0, eOther = 0, maxMs = 0, inst = 0, dbl = 0, ends = 0, maxOpen = 0;
  const call = () => {
    const k: Call = { id: nCalls++, t0: now, st: "wait" };
    open.add(k);
    (pool.connect() as unknown as Promise<C>).then((c: C) => {
      k.st = "held"; k.c = c; ok++;
      maxMs = Math.max(maxMs, now - k.t0);
      if (c.holder >= 0) bad("one client handed to two callers");
      c.holder = k.id;
      if (!c.open) closedOut++; // the generation was retired while the hand-over was in its microtasks; counted, not a permit fault
    }, (e: Error) => {
      k.st = "err"; open.delete(k);
      maxMs = Math.max(maxMs, now - k.t0);
      if (/no connection free/.test(e.message)) eWait++;
      else if (/did not answer/.test(e.message)) eConn++;
      else eOther++;
    });
  };
  const held = () => [...open].filter((k) => k.st === "held");
  const rel = (k: Call, twice = false) => {
    if (k.st !== "held") return;
    const c = k.c!;
    k.st = "done"; open.delete(k); c.holder = -1;
    for (let i = 0; i < (twice ? 2 : 1); i++) { try { c.release(); } catch { /* callers swallow this (giveBack) */ } }
  };
  const check = () => {
    const f = pool.free, h = held().length, wt = [...open].filter((k) => k.st === "wait").length, connecting = wt - pool.waiting;
    if (f < 0) bad("free < 0");
    if (f > size) bad("free > size");
    const sum = f + h + connecting;
    if (sum !== size) bad(`permits not conserved: free+held+connecting ${sum > size ? "MORE than" : "LESS than"} size`);
    if (h + connecting > size) bad("more borrowers+connects than size");
    if (pool.waiting > 0 && f > 0) bad("a caller waits while a permit is free");
    for (const k of open) if (k.st === "wait" && now - k.t0 > B + 1) bad("a caller is unsettled past its bound");
    maxOpen = Math.max(maxOpen, clients.filter((c) => c.open).length);
  };
  const DOUBLE = true; // a caller that releases twice: the pool ignores the second release, so nothing is lost
  for (step = 0; step < STEPS; step++) {
    const x = r(), hs = held();
    if (x < .30) {
      const n = pick(6) === 0 ? pick(3 * size) + 1 : 1;
      for (let i = 0; i < n; i++) call();
    } else if (x < .56 && hs.length) {
      const k = hs[pick(hs.length)], m = pick(10);
      if (m === 0) { k.c!.fail = err("ERROR", "08P01"); await k.c!.queryObject().catch(() => {}); k.c!.fail = null; }
      else if (m === 1) { k.c!.fail = [err("FATAL", "57P01"), new Error("reset")][pick(2)]; await k.c!.queryArray().catch(() => {}); }
      else if (m === 2) await Promise.race([k.c!.end().catch(() => {}), flush()]); // poolDb's dropClient: end(), then release
      const tw = DOUBLE && pick(8) === 0;
      if (tw) dbl++;
      rel(k, tw);
    } else if (x < .62) w.mode = (["up", "up", "up", "down", "hang", "slow"] as const)[pick(6)];
    else if (x < .70 && pend.length) {
      const e = pend.splice(pick(pend.length), 1)[0];
      if (pick(3)) e.ok(); else e.no();
    } else if (x < .715) { ends++; pool.end().catch(() => bad("end() rejected")); }
    else if (x < .78 && hs.length && pool.waiting) {
      // a release at the very instant the OLDEST waiter's bound is due: just before its timer, or just after
      const o = [...open].filter((k) => k.st === "wait").sort((a, b) => a.t0 - b.t0)[0], k = hs[pick(hs.length)], due = o.t0 + B;
      if (due > now) {
        inst++;
        if (pick(2)) { await advance(due - now - 1); now = due; rel(k); if (pick(2)) await flush(); await advance(0); }
        else { g.setTimeout(() => rel(k), due - now); await advance(due - now); }
      }
    } else await advance(pick(4) === 0 ? pick(2 * B) : pick(8));
    if (r() < .8) await flush();
    if (r() < .5) { await flush(); check(); }
  }
  // drain: database up, everything released, every pending connect answered
  w.mode = "up";
  for (let i = 0; i < 400 && (open.size || pend.length); i++) {
    for (const k of held()) rel(k);
    while (pend.length) pend.pop()!.ok();
    await flush(); await advance(5); check();
  }
  await advance(5 * B); await flush();
  if (open.size) bad(`caller(s) never settled`);
  if (pool.free !== size) bad(`pool idle but free is ${pool.free > size ? "above" : "below"} size`);
  if (pool.waiting) bad("waiting after the drain");
  if (pool.unanswered) bad("unanswered connect attempts remain after the drain");
  const cur = pools.length - 1;
  if (clients.some((c) => c.open && c.pool !== cur)) bad("open client(s) of a retired generation after the drain");
  if (clients.filter((c) => c.open && c.pool === cur).length > size) bad("more than size open in the current generation");
  let got = 0, refused = 0;
  const ps = Array.from({ length: size + 1 }, () => pool.connect().then(() => { got++; }, () => { refused++; }));
  await flush(); await advance(1);
  if (got !== size) bad("the end state does not admit exactly `size`");
  await advance(B + 1);
  if (refused !== 1) bad("the extra caller was not refused");
  await Promise.race([Promise.all(ps), flush()]);
  if (viol.size) console.log(`seed ${seed} size ${size} steps ${STEPS}${HOSTILE ? " hostile" : ""}: ${viol.size ? "VIOLATIONS" : "ok"}  calls ${nCalls} (ok ${ok}, queue-bound ${eWait}, connect-bound ${eConn}, refused ${eOther}) maxWait ${maxMs}/${B} gens ${pool.generations} sameInstant ${inst} double ${dbl} end() ${ends} syncThrow ${syncThrows} queuedInLibrary ${queuedInLib} maxOpenSockets ${maxOpen} closedAtHandover ${closedOut}`);
  for (const [m, n] of viol) console.log(`    ${n}x ${m}`);
  if (viol.size) console.log(`    first: ${firstAt}`);
  return viol.size === 0;
}

const SEEDS = [20261222, 20261223, 20261224, 20261225, 20261226, 20261227, 20261228, 20261229];
const STEPS = 1500;
Deno.test(`permit model: ${SEEDS.length} seeds x ${STEPS} steps keep every permit accounted for (bound ${CONNECT_BOUND_MS} ms in production, 100 virtual ms here)`, async () => {
  const realSet = g.setTimeout, realClear = g.clearTimeout, realNow = Date.now, realPerf = performance.now;
  const fails: number[] = [];
  try {
    for (const s of SEEDS) {
      timers.clear();
      if (!(await run(s, STEPS, false))) fails.push(s);
    }
  } finally {
    g.setTimeout = realSet; g.clearTimeout = realClear; Date.now = realNow; performance.now = realPerf;
  }
  assert(fails.length === 0, `seeds with violations: ${fails.join(", ")}`);
});

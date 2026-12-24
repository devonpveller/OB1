// deno test --allow-env --allow-read --allow-net src/db/resilient_pool_model_test.ts - rw-wb-db-pool-reconnect, fix round 2 (+ the stories of round 5).
// The tester's permit model (test 2, journal/evidence/rw-wb-db-pool-reconnect/test2/lab/model.ts), taken in as a unit test: seeded random operations over a
// fake library pool on a VIRTUAL clock. Invariants after every few steps: free permits stay within 0..size; free + held + connecting == size; no caller waits
// while a permit is free; every caller settles within its bound; nobody queues inside the library pool; no client is held by two callers; at the end the pool is
// idle with all permits back and admits exactly `size`. Fixed seeds and step count: a few seconds. P5 (a permit handed on AND freed) and P7 (a fresh bound for the
// connect) break it on every seed.
import { assert } from "jsr:@std/assert@1";
import { PostgresError } from "postgres";
import { CONNECT_BOUND_MS, MAX_UNANSWERED_CONNECTS, ResilientPool } from "./resilient_pool.ts";

let now = 1_000_000, tid = 0;
const timers = new Map<number, { at: number; f: () => void; seq: number }>();
// deno-lint-ignore no-explicit-any
const g = globalThis as any;
const err = (sev: string, code: string) => new PostgresError({ severity: sev, code, message: "m" } as never);
let skewMs = 0; // the wall clock may be set back and forward; the pool's clock (performance.now) is the virtual one
const realClock = { setTimeout: g.setTimeout, clearTimeout: g.clearTimeout, dateNow: Date.now, perfNow: performance.now };
function install() {
  g.setTimeout = (f: () => void, ms = 0) => {
    const id = ++tid;
    timers.set(id, { at: now + Math.max(0, ms), f, seq: id });
    return id;
  };
  g.clearTimeout = (id: number) => {
    timers.delete(id);
  };
  skewMs = 0;
  Date.now = () => now + skewMs;
  performance.now = () => now; // the pool's clock is monotonic (performance.now)
  timers.clear();
}
function restore() {
  g.setTimeout = realClock.setTimeout; g.clearTimeout = realClock.clearTimeout; Date.now = realClock.dateNow; performance.now = realClock.perfNow;
}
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

// ===================================================================================================================================================
// STORIES (fix round 5, test 4 D6): whole histories instead of single steps, on the virtual clock, with the PRODUCTION limits (bound 10 s, cap 4,
// probe interval 10 s: the virtual clock makes them free). Each seed plays 2-4 outages in a row (database refused / silent and answered late on its
// return / silent with sockets that never settle / chaotic: answers, failures and hangs in any order), with steady traffic and bursts (queued callers)
// during the outages, idle and busy stretches between them, a database restart at each edge (every open connection dead), and the wall clock set back and
// forward. After EVERY tick and at the end it asserts what matters to a person:
//   - once the database answers, a caller is served within 2 bounds + 3 ticks of the first caller after it, after EVERY outage (not only the first);
//   - permits are conserved (free + held + connecting == size), and every permit and library slot comes back (the end state admits `size` at once);
//   - the sockets opened against a silent database never pass size + (cap - 1) + one probe per interval + 1, queued callers included, and unanswered <= pending;
//   - no caller waits past its bound; nobody ever queues inside the library pool;
//   - no connect() is refused while the database is up and the pool has been served since (a caller whose connection died with the database's restart may
//     fail its statement: the known limit "after an outage with dead sockets and no traffic since, the first burst mostly fails and clears within
//     milliseconds"; that is a statement failure, not a refused connect, and is not asserted).
// The kinds of outage: down (refused), silent (hangs; answered late on return), silentDead (hangs; the old sockets never settle), chaos (answers, failures and
// hangs in any order), silentThenDown (hangs, then refuses: failed probes for longer than the pool has slots), flap (hangs and refusals alternating).
// Run alone against 14 named mutants (q01 q02 q10 q18 q20 q21 q24 q27 q28 r18 r19 s05 P5 P7) and the 99 mechanical ones of test 4; not against every mutant that ever
// survived: q19 and n24 are caught only by the named cap test and by the old-sockets test below, and some of the survivors listed in the findings are caught
// by nothing (equivalent changes and notes):
// findings, round 5.
// ===================================================================================================================================================
// What the stories really reached, summed over the seeds: asserted after the run (round 6, test 5: six of the tester's twelve ways of emptying the model left it green).
const COVERAGE = {
  seeds: 0, outagesPlanned: 0, outagesPlayed: 0, recovered: 0, calls: 0, ticks: 0, checks: 0, virtualMs: 0, queued: 0, capReached: 0, refused: 0,
  probeAnswered: 0, probeFailed: 0, probeHung: 0, kinds: {} as Record<string, number>, kindsWithCap: {} as Record<string, number>,
};
function resetCoverage() {
  for (const k of Object.keys(COVERAGE) as (keyof typeof COVERAGE)[]) {
    const v = COVERAGE[k];
    if (typeof v === "number") (COVERAGE[k] as number) = 0; else (COVERAGE[k] as Record<string, number>) = {};
  }
}
type StoryKind = "down" | "silent" | "silentDead" | "chaos" | "silentThenDown" | "flap";
async function story(seed: number): Promise<boolean> {
  const r = rng(seed), pick = (n: number) => Math.floor(r() * n);
  const B = CONNECT_BOUND_MS, TICK = 250, CAP = MAX_UNANSWERED_CONNECTS;
  const size = 2 + pick(7);
  const viol = new Map<string, number>();
  let firstAt = "", tickNo = 0;
  const bad = (m: string) => {
    if (!viol.size) firstAt = `tick ${tickNo} (${(tickNo * TICK / 1000).toFixed(1)} s): ${m}`;
    viol.set(m, (viol.get(m) ?? 0) + 1);
  };
  bad("(self-test)");
  if ([...viol.keys()].length !== 1) throw new Error("the story violation counter does not count");
  viol.clear(); firstAt = "";
  const t0Virtual = now;
  // the database
  let mode: "up" | "down" | "silent" | "chaos" = "up", epoch = 0, outageId = 0, outageStart = 0, hungThis = 0, answeredThis = 0, kind: StoryKind = "down", settleOnUp = false;
  type Cl = { id: number; pool: number; open: boolean; epoch: number; queryObject: () => Promise<unknown>; queryArray: () => Promise<unknown>; end: () => Promise<void>; release: () => void };
  const clients: Cl[] = [];
  const pools: { stack: (Cl | null)[]; q: ((c: Cl | null) => void)[] }[] = [];
  const hung: { ok: () => void; no: () => void }[] = [];
  let queuedInLib = 0;
  const factory = () => {
    const p = { stack: Array.from({ length: size }, () => null) as (Cl | null)[], q: [] as ((c: Cl | null) => void)[] };
    const pi = pools.push(p) - 1;
    const make = (): Cl => {
      const c: Cl = {
        id: clients.length, pool: pi, open: true, epoch,
        queryObject: () => (c.epoch === epoch && mode === "up" ? Promise.resolve({ rows: [] }) : Promise.reject(new Error("connection reset by peer"))),
        queryArray: () => (c.epoch === epoch && mode === "up" ? Promise.resolve({ rows: [] }) : Promise.reject(new Error("connection reset by peer"))),
        end: () => {
          c.open = false;
          const k = pick(14);
          if (k === 0) return Promise.reject(new Error("end failed"));
          if (k === 1) return new Promise<void>((res) => g.setTimeout(res, pick(300)));
          return Promise.resolve();
        },
        release: () => {
          const h = p.q.shift();
          if (h) h(c); else p.stack.push(c);
          if (pick(30) === 0) throw new Error("release threw");
        },
      };
      clients.push(c);
      return c;
    };
    const body = async (): Promise<Cl> => {
      if (!p.stack.length) queuedInLib++;
      const got = p.stack.length ? p.stack.pop()! : await new Promise<Cl | null>((res) => p.q.push(res));
      if (got && got.open) return got; // the library hands out a client it still thinks is connected, dead or not
      const fresh = () => { if (got) { got.open = true; got.epoch = epoch; return got; } return make(); };
      const probe = pool.unanswered >= CAP; // the pool lets an attempt through while capped only as a probe
      if (mode === "up") { if (probe) COVERAGE.probeAnswered++; return fresh(); }
      if (mode === "down") { if (probe) COVERAGE.probeFailed++; throw new Error("connection refused"); } // the slot is lost, as in the library
      const how = mode === "chaos" ? pick(3) : 2; // chaos: 0 answers, 1 fails, 2 hangs; silent: always hangs
      if (probe) { if (how === 0) COVERAGE.probeAnswered++; else if (how === 1) COVERAGE.probeFailed++; else COVERAGE.probeHung++; }
      if (how === 2) hungThis++; // a socket that is open and waiting
      if (mode === "chaos" && how === 0) { await new Promise<void>((res) => g.setTimeout(res, pick(B / 2))); answeredThis++; return fresh(); }
      if (mode === "chaos" && how === 1) { await new Promise<void>((res) => g.setTimeout(res, pick(B / 2))); throw new Error("connection reset"); }
      await new Promise<void>((ok, no) => {
        const e = { ok: () => ok(), no: () => no(new Error("reset by peer")) };
        hung.push(e);
      });
      return fresh();
    };
    return { connect: () => body() };
  };
  const pool = new ResilientPool(factory as never, size); // production bound, cap and probe interval
  // callers
  type Call = { id: number; t0: number; st: "wait" | "held" | "done" | "err"; c?: Cl; releaseTick: number; late: boolean; outage: number; openAtHandover?: boolean };
  const open = new Set<Call>();
  let capSeen = false, ticksNotUp = 0;
  let nCalls = 0, healthyFrom: number | null = -1, tUp: number | null = null, firstCallAfterUp: number | null = null, served = 0, refusedHealthy = 0;
  const call = () => {
    COVERAGE.calls++;
    const k: Call = { id: nCalls++, t0: now, st: "wait", releaseTick: 0, late: healthyFrom !== null && mode === "up", outage: outageId };
    if (tUp !== null && firstCallAfterUp === null) firstCallAfterUp = now;
    open.add(k);
    (pool.connect() as unknown as Promise<Cl>).then((c) => {
      k.st = "held"; k.c = c; k.releaseTick = tickNo + pick(4); k.openAtHandover = c.open;
    }, (e: Error) => {
      k.st = "err"; open.delete(k);
      if (e.message.includes("not opening another")) COVERAGE.refused++;
      // refused while the database is up, in the same up phase the caller started in, after the pool has been served since the last outage
      if (k.late && mode === "up" && k.outage === outageId && healthyFrom !== null) { refusedHealthy++; bad(`a connect() was refused while the database was up and the pool healthy: ${e.message.slice(0, 70)}`); }
    });
  };
  const finish = (k: Call) => {
    const c = k.c!;
    k.st = "done"; open.delete(k);
    const dead = c.epoch !== epoch || mode !== "up";
    c.queryObject().then(() => {
      if (dead) bad("a statement on a connection that died with the database did not fail (the error was swallowed)");
      if (c.epoch === epoch && mode === "up" && tUp !== null && healthyFrom === null) { healthyFrom = tickNo; served++; }
    }, () => { /* a statement on a connection that died with the database: the known limit, not asserted */ })
      .finally(() => { try { c.release(); } catch { /* callers swallow this (giveBack) */ } });
  };
  const waiting = () => [...open].filter((k) => k.st === "wait").length;
  const held = () => [...open].filter((k) => k.st === "held").length;
  const check = () => {
    const f = pool.free, h = held(), wt = waiting(), connecting = wt - pool.waiting;
    if (pool.waiting > 0) COVERAGE.queued++;
    if (mode !== "up" && pool.unanswered >= CAP) { COVERAGE.capReached++; capSeen = true; }
    if (f < 0 || f > size) bad("free permits outside 0..size");
    if (f + h + connecting !== size) bad(`permits not conserved: free ${f} + held ${h} + connecting ${connecting} != ${size}`);
    if (pool.waiting > 0 && f > 0) bad("a caller waits while a permit is free");
    for (const k of open) if (k.st === "wait" && now - k.t0 > B + 1) bad("a caller waited past its bound");
    if (queuedInLib) bad("a caller queued inside the library pool");
    // retire closes idle clients only. (A connect that resolves in the same macrotask AFTER its generation was retired can be handed a client the retire had
    // just closed: that caller's statement fails once, cleanly; known, reported in the findings, not asserted: openAtHandover.)
    for (const k of open) if (k.st === "held" && k.openAtHandover && !k.c!.open) bad("a connection was closed under its borrower");
    if (mode !== "up") {
      // sockets waiting on a database that does not answer: the first wave in flight (the pool size) + up to cap-1 more below the cap + one probe per interval,
      // and every ANSWER (chaos) clears the count and so earns another such allowance; failures and hangs earn nothing (flap: refusals between the hangs
      // must not lift the cap either)
      const limit = (answeredThis + 1) * (size + (CAP - 1)) + Math.ceil((now - outageStart) / B) + 1;
      if (hungThis > limit) bad(`sockets waiting on the database ${hungThis} > ${limit} (size ${size}, cap ${CAP}, answered ${answeredThis}, ${kind})`);
      if (kind !== "chaos" && pool.unanswered > hungThis) bad("unanswered > hung attempts started"); // (chaos: a slow answer can also be abandoned)
    }
    if (firstCallAfterUp !== null && healthyFrom === null && now - firstCallAfterUp > 2 * B + 3 * TICK) bad(`not served within 2 bounds after the database answered (outage ${outageId})`);
    COVERAGE.checks++; // the last line: a check that returns early does not count
  };
  // the script
  const traffic = (pattern: "steady" | "idle" | "burst" | "heavy") => {
    if (pattern === "idle") return;
    const n = pattern === "steady" ? pick(3) : pattern === "heavy" ? 1 + pick(4) : pick(8) === 0 ? 1 + pick(3 * size) : pick(2);
    for (let i = 0; i < n; i++) call();
  };
  const tick = async (pattern: "steady" | "idle" | "burst" | "heavy") => {
    tickNo++;
    COVERAGE.ticks++;
    if (mode !== "up") ticksNotUp++;
    if (pick(150) === 0 || (waiting() > 0 && pick(12) === 0)) skewMs += (pick(2) ? 1 : -1) * (1 + pick(3_600_000)); // the wall clock jumps; the pool's clock must not care
    for (const k of [...open]) if (k.st === "held" && k.releaseTick <= tickNo) finish(k);
    traffic(pattern);
    await advance(TICK);
    await flush();
    check();
  };
  const patterns = ["steady", "burst", "heavy"] as const;
  const outages = 2 + pick(3);
  COVERAGE.seeds++; COVERAGE.outagesPlanned += outages;
  const kinds: StoryKind[] = ["down", "silent", "silentDead", "chaos", "silentThenDown", "flap"];
  for (let o = 0; o < outages; o++) {
    // up: busy or idle (idle = dead sockets and no traffic since: the known limit)
    const upTicks = 24 + pick(120), idle = o > 0 && pick(3) === 0;
    for (let i = 0; i < upTicks; i++) await tick(idle ? "idle" : patterns[pick(3)]);
    if (o === 0) { // a healthy pool with no failure so far: nothing was retired, nothing closed (a release must not retire or close a healthy connection)
      if (pool.generations !== 1) bad(`${pool.generations - 1} generation(s) retired before any failure`);
      if (clients.some((c) => !c.open)) bad("a healthy connection was closed before any failure");
    }
    // the database restarts into an outage
    kind = kinds[pick(6)]; settleOnUp = pick(2) === 0; capSeen = false; ticksNotUp = 0;
    epoch++; outageId++; outageStart = now; hungThis = 0; answeredThis = 0; healthyFrom = null; tUp = null; firstCallAfterUp = null;
    mode = kind === "down" ? "down" : kind === "chaos" ? "chaos" : "silent";
    const flapLen = 8 + pick(12); // flap: the database alternates between hanging and refusing every few seconds, with no answer in between
    // silentThenDown: sockets hang until the pool is capped, then the database starts REFUSING: every probe fails, one per interval, for more intervals than
    // the pool has slots (a failed probe that did not retire its generation would lose a library slot each time and wedge the pool for good)
    const outTicks = kind === "silentThenDown" ? Math.ceil((size + 6) * B / TICK) + pick(120) : 60 + pick(420);
    for (let i = 0; i < outTicks; i++) {
      if (kind === "silentThenDown" && i === Math.ceil(2.5 * B / TICK)) { mode = "down"; for (const e of hung.splice(0)) e.no(); }
      if (kind === "flap" && i > 0 && i % flapLen === 0) mode = mode === "silent" ? "down" : "silent";
      await tick(patterns[pick(3)]);
    }
    // it comes back (a restart again: every connection of the outage is dead)
    epoch++; mode = "up"; tUp = now; firstCallAfterUp = null;
    if (kind === "silent" && settleOnUp) { for (const e of hung.splice(0)) e.ok(); } // the old sockets are answered late
    else if (kind === "silent" && pick(2)) { for (const e of hung.splice(0, hung.length >> 1)) e.no(); } // some are closed by the peer; the rest never settle
    // idle stretch right after the outage (no traffic: the first caller after it finds dead sockets) or traffic at once
    const idleAfter = pick(4) === 0 ? 8 + pick(40) : 0;
    for (let i = 0; i < idleAfter; i++) await tick("idle");
    const recTicks = Math.ceil((2 * B + 8 * TICK) / TICK) + pick(40);
    for (let i = 0; i < recTicks; i++) await tick("steady");
    if (healthyFrom === null) bad(`never served after outage ${outageId} (${kind})`);
    else COVERAGE.recovered++;
    COVERAGE.outagesPlayed++;
    if (ticksNotUp > 0) COVERAGE.kinds[kind] = (COVERAGE.kinds[kind] ?? 0) + 1; // the database really was away for some ticks
    if (capSeen) COVERAGE.kindsWithCap[kind] = (COVERAGE.kindsWithCap[kind] ?? 0) + 1;
    if (healthyFrom !== null) healthyFrom = healthyFrom; // served: from here on no connect() may be refused while the database stays up
  }
  // drain: stop the traffic, hand everything back, let the late attempts land
  for (let i = 0; i < 60; i++) {
    for (const k of [...open]) if (k.st === "held") finish(k);
    await tick("idle");
  }
  await advance(5 * B);
  await flush();
  if (open.size) bad("caller(s) never settled");
  if (pool.free !== size) bad(`pool idle but free is ${pool.free}, not ${size}`);
  if (pool.waiting) bad("waiting after the drain");
  if (pool.unanswered) bad(`unanswered connect attempts remain after the last outage: ${pool.unanswered}`);
  // every library slot and permit is back: a burst of `size` callers is served at once, and the next one is not admitted
  // (nothing below awaits a promise that only a timer can settle: a broken pool must fail an assertion, not end the event loop with promises pending)
  const heldNow: Cl[] = [];
  let got = 0;
  for (let i = 0; i < size; i++) (pool.connect() as unknown as Promise<Cl>).then((c) => { got++; heldNow.push(c); }, () => { /* refused */ });
  await flush(); await advance(1);
  if (got !== size) bad(`the end state admits ${got} of ${size} at once`);
  pool.connect().then(() => {}, () => {});
  await flush();
  if (pool.waiting !== 1) bad("a caller beyond `size` was admitted");
  for (const c of heldNow) { try { c.release(); } catch { /* swallowed */ } }
  await advance(B + 1); await flush();
  await advance(5 * B); await flush();
  const cur = pools.length - 1;
  if (clients.filter((c) => c.open && c.pool === cur).length > size) bad("more than size open in the current generation");
  const retiredOpen = clients.filter((c) => c.open && c.pool !== cur).length;
  if (retiredOpen) bad(`${retiredOpen} open client(s) of a retired generation after the drain`);
  COVERAGE.virtualMs += now - t0Virtual;
  {
    const minTicks = outages * (24 + 60 + Math.ceil((2 * B + 8 * TICK) / TICK)) + 60; // up + outage + recovery per outage, and the drain
    if (tickNo < minTicks) bad(`only ${tickNo} ticks ran, at least ${minTicks} expected`);
    if (now - t0Virtual < tickNo * TICK) bad("virtual time did not advance a full tick per tick");
    if (nCalls < tickNo / 2) bad(`only ${nCalls} callers in ${tickNo} ticks`);
  }
  if (viol.size) console.log(`story seed ${seed} size ${size} outages ${outages}: VIOLATIONS  calls ${nCalls} served ${served} gens ${pool.generations}`);
  for (const [m, n] of viol) console.log(`    ${n}x ${m}`);
  if (viol.size) console.log(`    first: ${firstAt}`);
  return viol.size === 0;
}

Deno.test(`permit model: ${SEEDS.length} seeds x ${STEPS} steps keep every permit accounted for (bound ${CONNECT_BOUND_MS} ms in production, 100 virtual ms here)`, async () => {
  const fails: number[] = [];
  install();
  try {
    for (const s of SEEDS) {
      timers.clear();
      if (!(await run(s, STEPS, false))) fails.push(s);
    }
  } finally {
    restore();
  }
  assert(fails.length === 0, `seeds with violations: ${fails.join(", ")}`);
});

const STORY_SEEDS = [20261301, 20261302, 20261303, 20261304, 20261305, 20261306, 20261307, 20261308, 20261309, 20261310, 20261311, 20261312];
Deno.test(`stories: ${STORY_SEEDS.length} seeds of 2-4 outages in a row with traffic, queued callers, answered/failed/hung probes, dead sockets and clock jumps`, async () => {
  const fails: number[] = [];
  resetCoverage();
  install();
  try {
    for (const seed of STORY_SEEDS) {
      timers.clear();
      skewMs = 0;
      if (!(await story(seed))) fails.push(seed);
    }
  } finally {
    restore();
  }
  assert(fails.length === 0, `seeds with violations: ${fails.join(", ")}`);
  // What the stories really reached (an emptied model must not stay green): every kind of outage, queued callers, the cap, refusals, the three outcomes of a
  // probe, a recovery after EVERY outage, and the ticks, checks, callers and virtual time that were meant to run.
  const C = COVERAGE;
  assert(C.seeds === STORY_SEEDS.length && C.seeds >= 12, `seeds run: ${C.seeds}`);
  assert(C.outagesPlayed === C.outagesPlanned && C.outagesPlanned >= 2 * C.seeds, `outages played ${C.outagesPlayed} of ${C.outagesPlanned}`);
  assert(C.recovered === C.outagesPlayed, `served again after ${C.recovered} of ${C.outagesPlayed} outages`);
  for (const k of ["down", "silent", "silentDead", "chaos", "silentThenDown", "flap"]) assert((C.kinds[k] ?? 0) >= 1, `no outage of kind ${k} was played: ${JSON.stringify(C.kinds)}`);
  for (const k of ["silent", "silentDead", "silentThenDown", "flap"]) assert((C.kindsWithCap[k] ?? 0) >= 1, `the cap was never reached in an outage of kind ${k}: ${JSON.stringify(C.kindsWithCap)}`);
  assert(C.queued >= 1, "no caller ever waited for a permit");
  assert(C.capReached >= 1, "the cap was never reached");
  assert(C.refused >= 1, "no caller was ever refused by the cap");
  assert(C.probeAnswered >= 1 && C.probeFailed >= 1 && C.probeHung >= 1, `probes: answered ${C.probeAnswered}, failed ${C.probeFailed}, hung ${C.probeHung}`);
  assert(C.ticks >= C.outagesPlayed * 172 + 60 * C.seeds, `ticks run: ${C.ticks}`);
  assert(C.checks === C.ticks, `checks run ${C.checks} of ${C.ticks} ticks`);
  assert(C.virtualMs >= C.ticks * 250, `virtual time advanced ${C.virtualMs} ms for ${C.ticks} ticks`);
  assert(C.calls >= C.ticks / 2, `callers: ${C.calls}`);
});

// q10, on the virtual clock (it used to depend on real timing and passed once with the fault in place on a loaded host): the interval has passed but the
// probe is still in flight, so the callers behind it are refused and only the probe opens an attempt.
Deno.test("cap: only one probe at a time while capped, even when the interval has passed but the probe is still in flight (virtual clock)", async () => {
  install();
  try {
    const attempts: number[] = [];
    const inner = { connect: () => { attempts.push(performance.now()); return new Promise(() => {}); } };
    const pool = new ResilientPool(() => inner as never, 8, { connectBoundMs: 150, maxUnanswered: 1, probeIntervalMs: 5 });
    const res = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
    const first = res(pool.connect());
    await advance(10);
    assert(attempts.length === 1, "one attempt");
    const count = () => attempts.length;
    const four = [1, 2, 3, 4].map(() => res(pool.connect())); // nothing is capped yet: the first attempt is not abandoned
    await advance(1);
    assert(count() === 5, `${count()}`);
    await advance(200);
    await Promise.all([first, ...four]);
    assert(pool.unanswered === 5);
    await advance(10); // the interval has passed since the last abandoned attempt
    const n0 = count();
    const probe = res(pool.connect());
    await advance(20); // the interval (5 ms) has passed again, the probe (150 ms) is in flight
    const behind: string[] = [];
    for (let i = 0; i < 3; i++) res(pool.connect()).then((m) => behind.push(m));
    await advance(1);
    assert(count() - n0 === 1, "only the probe opened an attempt"); // q10
    assert(behind.filter((m) => m.includes("not opening another")).length === 3, "the callers behind the probe were refused at once");
    await advance(200);
    await probe;
  } finally {
    await advance(1000); // let every pending attempt end, so a failure is reported as the assertion and not as an event loop with promises pending
    restore();
  }
});

// D7 (test 5, mutant n24: the unanswered attempts kept as a NUMBER instead of a Set): sockets of an EARLIER outage settle during a later one and must not lift
// its cap. From test5/lab/old_sockets_test.ts, on the virtual clock. The stories settle old sockets only at the moment the database returns; this does it later.
for (const how of ["fail", "answer"] as const) {
  Deno.test(`old sockets of an earlier outage that ${how} during a later one do not lift its cap (virtual clock)`, async () => {
    install();
    try {
      const w = { up: false, calls: 0, pending: [] as { ok: () => void; no: () => void }[] };
      const client = (): unknown => ({ queryObject: async () => ({}), queryArray: async () => ({}), end: async () => {}, release: () => {} });
      const p = new ResilientPool((() => ({
        connect: () => {
          w.calls++;
          if (w.up) return Promise.resolve(client());
          return new Promise((ok, no) => w.pending.push({ ok: () => ok(client()), no: () => no(new Error("reset by peer")) }));
        },
      })) as never, 8, { connectBoundMs: 20, maxUnanswered: 3, probeIntervalMs: 1000 });
      // one caller at a time; the virtual clock is advanced past its bound so a hung connect ends
      const go = async () => {
        const r = p.connect().then((c) => { (c as unknown as { release: () => void }).release(); return "ok"; }, (e: Error) => e.message);
        await advance(25);
        return await r;
      };
      for (let i = 0; i < 3; i++) await go(); // the first outage: capped, its sockets never settle
      w.up = true;
      await advance(1100); // the probe interval passes
      const un = () => p.unanswered;
      assert((await go()) === "ok" && un() === 0, "served again: the count is cleared");
      const old = w.pending.splice(0);
      w.up = false;
      for (let i = 0; i < 3; i++) await go(); // the second outage: capped again
      assert(un() === 3);
      for (const o of old) how === "fail" ? o.no() : o.ok(); // NOW the old ones settle
      await advance(5);
      const n0 = w.calls;
      for (let i = 0; i < 5; i++) assert(String(await go()).includes("not opening another"), "still capped");
      assert(w.calls === n0, "no further socket");
      assert(p.free === 8);
      assert(un() === 3, "the count still holds this outage's attempts only");
    } finally {
      await advance(1000);
      restore();
    }
  });
}

// node --test docker/wiki-service/lib/compile-loop.test.mjs
// rw-wiki-compile-portions: the decisions of a compile, played against a small model of the brain, the recipe and the clock.
import test from "node:test";
import assert from "node:assert/strict";
import { runCatchUp, closing, continueIn, owedWork, waitingPages, backfillCandidates, soberState, lastStarted, MAX_DEATHS, STRIKES } from "./compile-loop.mjs";
import { OVERLAP_MS } from "./catch-up.mjs";

const T0 = Date.parse("2026-12-24T12:00:00.000Z");
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const byAge = (a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.id - b.id;

// A world: entities with stamps, pages, hidden lists; the "child" takes secPerPage per page. Everything the loop does is in `log`.
function world({ n = 0, ageMin = 300, state = {}, cfg = {} } = {}) {
  const w = {
    now: T0, ents: new Map(), pages: new Map(), saved: [], events: [], failed: new Set(), aside: new Set(), planned: [], calls: [],
    kills: new Set(), away: () => false, hidden: () => ({}), secPerPage: 20, disk: { last_compile_iso: iso(T0 - 1000 * MIN), ...state },
    cfg: { portionMs: 10 * MIN, roundMs: 60 * MIN, limitMs: 240 * MIN, settleMs: MIN, backfill: 100, ...cfg },
  };
  for (let i = 1; i <= n; i++) w.ents.set(i, iso(T0 - ageMin * MIN + i * 1000));
  w.io = {
    save: async (s) => { w.disk = JSON.parse(JSON.stringify(s)); w.saved.push(w.disk); w.events.push("save"); },
    withdraw: async (s) => { w.events.push("withdraw"); const h = w.hidden(); return { urgent: [...new Set([...(s.urgent || []), ...(h.urgent || [])])] }; },
    retryRows: async () => { w.events.push("rows"); },
    list: async (mark) => [...w.ents].map(([id, updated_at]) => ({ id, updated_at })).filter((r) => Date.parse(r.updated_at) >= Date.parse(mark || 0)).sort(byAge),
    write: async (ids, what) => {
      w.events.push(`write ${what.replace(/ \d+$/, "")}`); w.calls.push([...ids]);
      const seen = [];
      if (w.away()) { w.now += 5000; throw Object.assign(new Error("away"), { away: true }); }
      for (const id of ids) {
        seen.push(`[wiki] #${id} Name`);
        w.now += w.secPerPage * 1000;
        w.onPage?.(id);
        if (w.kills.has(id)) throw Object.assign(new Error(`${what} killed`), { failure: { kind: "signal" }, stdout: seen.join("\n") });
        w.pages.set(id, w.ents.get(id) ?? "written"); w.failed.delete(id);
      }
      return { ms: ids.length * w.secPerPage * 1000 };
    },
    failed: async () => [...w.failed],
    setAside: async (id) => { w.aside.add(id); w.failed.delete(id); return true; },
    planned: async () => w.planned.filter((id) => !w.pages.has(id) && !w.aside.has(id)),
    sleep: async (ms) => { w.events.push("sleep"); w.now += ms; },
    log: () => {}, error: () => {}, progress: (p) => { w.progress = p; },
  };
  w.compile = async () => {
    const r = await runCatchUp({ state: w.disk, io: w.io, cfg: w.cfg, now: () => w.now });
    w.end = closing(r);
    w.disk = { ...w.disk, ...w.end, watch_iso: iso(w.now) };
    return r;
  };
  w.old = () => [...w.ents].filter(([id, t]) => w.pages.get(id) !== t).map(([id]) => id);
  return w;
}

test("a long catch-up: the round ends after its time, the rest is taken up by the next compile, every page once, oldest first", async () => {
  const w = world({ n: 400 });
  const a = await w.compile();
  assert.ok(a.pending > 0 && a.pagesDone > 150 && w.now - T0 < 75 * MIN, `the round ended: ${a.pagesDone} pages in ${(w.now - T0) / MIN} min`);
  assert.equal(w.end.unfinished, true);
  assert.equal(owedWork(w.disk, { threw: false, scheduled: false }), 1, "and the change watch would take it up");
  while ((await w.compile()).pending);
  assert.deepEqual(w.old(), []);
  assert.deepEqual(w.calls.flat(), [...Array(400)].map((_, i) => i + 1));
  assert.equal(w.end.unfinished, false);
  assert.equal(owedWork(w.disk, { threw: false, scheduled: false }), 0);
});

test("before EVERY child the hidden sources are withdrawn, and before every portion the due rows are written", async () => {
  const w = world({ n: 60 });
  w.failed.add(900); w.planned = Array.from({ length: 70 }, (_, i) => 1000 + i);
  await w.compile();
  const e = w.events.filter((x) => x !== "save");
  const steps = e.filter((x) => x !== "rows");
  steps.forEach((x, i) => { if (x.startsWith("write")) assert.equal(steps[i - 1], "withdraw", `${x} at ${i}`); });
  assert.ok(steps.filter((x) => x === "write backfill").length > 1);
  e.forEach((x, i) => { if (x === "write portion") assert.equal(e[i - 1], "rows"); });
  assert.ok(e.includes("write retry of failed pages") && e.includes("write backfill"));
});

test("a failed withdrawal, an unreadable list and an unwritable state end the compile before a page is written", async () => {
  for (const k of ["withdraw", "list", "save"]) {
    const w = world({ n: 5 });
    w.io[k] = async () => { throw new Error(`no ${k}`); };
    await assert.rejects(() => w.compile(), new RegExp(`no ${k}`));
    assert.deepEqual(w.calls, []);
  }
});

test("withdrawn pages are urgent: saved with the withdrawal, written first, and gone from the list when written", async () => {
  const w = world({ n: 60 });
  let once = true;
  w.hidden = () => { const r = once ? { urgent: [55, 777] } : {}; once = false; return r; };
  w.onPage = () => { assert.deepEqual(w.saved[0].urgent, [55, 777]); };
  await w.compile();
  assert.deepEqual(w.calls[0].slice(0, 2), [55, 777]);
  assert.deepEqual(w.disk.urgent, []);
  assert.equal(w.calls.flat().filter((x) => x === 55).length, 1);
});

test("the progress is saved after each portion and never before it: a kill costs that portion", async () => {
  const w = world({ n: 100 });
  let n = 0;
  w.onPage = () => { if (++n === 40) throw new Error("SIGKILL of the service"); };
  await assert.rejects(() => w.compile(), /SIGKILL/);
  const done = w.calls[0].length;
  w.onPage = null; w.calls = [];
  await w.compile();
  assert.equal(w.calls[0][0], done + 1, "goes on behind the finished portion, with the killed one");
  assert.deepEqual(w.old(), []);
});

test("a page that ends its process: found, set aside after it did so alone twice, the others are written, and no compile is stopped by it", async () => {
  const w = world({ n: 60 });
  w.kills.add(20); w.planned = [20, 70];
  const a = await w.compile();
  assert.deepEqual([...w.aside], [20]);
  assert.equal(w.calls.filter((c) => c.length === 1 && c[0] === 20).length, STRIKES, "alone, as often as the strikes say");
  assert.equal(a.failures.length, MAX_DEATHS);
  for (let i = 0; i < 4; i++) await w.compile();
  assert.deepEqual(w.old(), [20]);
  assert.ok(w.pages.has(70), "the backfill went on");
  assert.equal(w.calls.flat().filter((x) => x === 20).length, 1 + STRIKES, "never tried again");
  w.kills.clear(); w.now += 10 * MIN; w.ents.set(20, iso(w.now - 2 * MIN));
  await w.compile();
  assert.deepEqual(w.old(), [], "it changed: tried again");
});

test("a page that ends its process in the backfill or from the failed ledger is set aside the same way", async () => {
  for (const where of ["planned", "failed"]) {
    const w = world({ n: 3 });
    w.kills.add(500);
    if (where === "planned") w.planned = [500, 501, 502]; else for (const id of [500, 501, 502]) w.failed.add(id);
    for (let i = 0; i < 8; i++) await w.compile();
    assert.deepEqual([...w.aside], [500], where);
    assert.ok(w.pages.has(501) && w.pages.has(502), where);
    assert.equal(w.end.unfinished, false, where);
  }
});

test("a process killed from outside once blames no page", async () => {
  const w = world({ n: 60 });
  let once = true;
  w.onPage = (id) => { if (id === 7 && once) { once = false; throw Object.assign(new Error("killed"), { failure: { kind: "signal" }, stdout: "[wiki] #7 x" }); } };
  await w.compile();
  assert.equal(w.aside.size, 0);
  assert.deepEqual(w.old(), []);
  assert.deepEqual(w.disk.suspects, []);
  assert.deepEqual(w.disk.strikes, {});
});

test("the database or the model is away: writing stops, nothing counts, nothing is set aside, the next compile waits longer and longer", async () => {
  const w = world({ n: 60 });
  w.away = () => true; w.planned = [80]; w.failed.add(81);
  const waits = [];
  for (let i = 0; i < 6; i++) {
    const r = await w.compile();
    assert.equal(r.failures.length, 1, "one try per compile");
    waits.push(continueIn({ ...r, streak: w.end.fail_streak }, { continueMs: MIN, backfillContinueMs: 10 * MIN, retryBaseMs: 2 * MIN, retryCapMs: 15 * MIN }) / MIN);
  }
  assert.deepEqual(waits, [2, 4, 8, 15, 15, 15]);
  assert.equal(w.pages.size + w.aside.size, 0);
  assert.equal(w.old().length, 60);
  assert.ok(w.calls.at(-1).length < w.calls[0].length, "with fewer pages each time");
  w.away = () => false;
  while ((await w.compile()).pending);
  assert.deepEqual(w.old(), []);
  assert.equal(w.end.fail_streak, 0);
});

test("the backfill never writes a page this compile has written, nor one the failed ledger retries", async () => {
  const w = world({ n: 6 });
  w.planned = [1, 2, 3, 4, 5, 6, 90, 91];
  w.io.planned = async () => w.planned; // the last compile's list, as it is
  w.failed.add(91);
  w.io.failed = async () => [91];
  await w.compile();
  const c = w.calls.flat();
  assert.deepEqual(c.filter((x) => x <= 6), [1, 2, 3, 4, 5, 6]);
  assert.equal(c.filter((x) => x === 91).length, 1, "once: from the ledger");
  assert.equal(c.filter((x) => x === 90).length, 1);
});

test("the backfill waits for the changes, and stops with the round; what is left is taken up", async () => {
  const w = world({ n: 400 });
  w.planned = [901];
  assert.equal((await w.compile()).backfillAdded, 0);
  const v = world({ cfg: { roundMs: 15 * MIN } });
  v.planned = Array.from({ length: 90 }, (_, i) => 1000 + i);
  const r = await v.compile();
  assert.ok(r.backfillAdded > 0 && r.backfillAdded < 90 && r.backfillLeft);
  assert.equal(continueIn({ ...r, plannedRemaining: 1, backfillAdded: 0 }, { backfillContinueMs: 5 }), 5);
});

test("candidates of the backfill: no file by now, and not on record as a structural failure - unless the code has changed", () => {
  const o = { hasPage: (id) => id === 1, open: new Set([2]) };
  assert.deepEqual(backfillCandidates([1, 2, 3], { ...o, codeChanged: false }), [3]);
  assert.deepEqual(backfillCandidates([1, 2, 3], { ...o, codeChanged: true }), [2, 3]);
});

test("an entity stamped a moment ago is left alone until its evidence is linked; one that is stamped all the time ends the compile", async () => {
  const w = world({ n: 2 });
  w.ents.set(3, iso(T0 - 5000)); // stamped 5 s ago
  w.secPerPage = 1;
  await w.compile();
  assert.deepEqual(w.calls[0], [1, 2]);
  assert.deepEqual(w.calls[1], [3]);
  assert.ok(w.events.includes("sleep"));
  const v = world({ n: 0 });
  v.io.list = async () => [{ id: 9, updated_at: iso(v.now) }];
  const r = await v.compile();
  assert.deepEqual([v.calls.length, r.pending, v.events.filter((e) => e === "sleep").length], [0, 1, 1]);
});

test("the failed pages: one slice per compile, the place saved before it runs, the rest next time", async () => {
  const w = world({ cfg: { portionMs: 67_500 } }); // three pages at the assumed speed
  for (let i = 1; i <= 7; i++) w.failed.add(i);
  w.io.write = async (ids) => { w.calls.push([...ids]); assert.equal(w.disk.retry_after, ids.at(-1)); return { ms: 1000 * 22.5 * ids.length }; };
  for (let i = 0; i < 3; i++) await w.compile();
  assert.deepEqual(w.calls, [[1, 2, 3], [4, 5, 6], [7, 1, 2]]);
});

test("no mark: every entity; then there is one", async () => {
  const w = world({ n: 30, state: { last_compile_iso: null } });
  const r = await w.compile();
  assert.ok(r.firstRun);
  assert.deepEqual(w.old(), []);
  assert.equal(Date.parse(w.disk.last_compile_iso) <= w.now - OVERLAP_MS, true);
  assert.equal((await w.compile()).pagesDone, 0);
});

test("a clock that was set back: a mark in the future goes back one day; an ordinary one stays", () => {
  const st = { last_compile_iso: iso(T0 - OVERLAP_MS), watch_iso: iso(T0), done: { 1: "x" } };
  assert.equal(soberState(st, T0), null);
  assert.equal(soberState(st, T0 + 60 * MIN), null);
  const s = soberState(st, T0 - 30 * MIN);
  assert.equal(s.last_compile_iso, iso(T0 - 30 * MIN - 1440 * MIN));
  assert.equal(s.watch_iso, s.last_compile_iso);
  assert.deepEqual(s.done, { 1: "x" });
  // the state of the service before this item: its mark is the start of the last compile
  assert.equal(soberState({ last_compile_iso: iso(T0) }, T0 + MIN).last_compile_iso, iso(T0 + MIN - OVERLAP_MS));
  assert.equal(soberState({ last_compile_iso: iso(T0 - 60 * MIN) }, T0), null);
  assert.equal(soberState({}, T0), null);
});

test("what is owed, and when the next compile follows", () => {
  assert.equal(owedWork({ unfinished: true }, { threw: false, scheduled: false }), 1);
  assert.equal(owedWork({}, { threw: true, scheduled: false }), 1);
  assert.equal(owedWork({ unfinished: true }, { threw: true, scheduled: true }), 0, "a compile is scheduled already");
  assert.equal(owedWork({}, { threw: false, scheduled: false }), 0);
  assert.equal(waitingPages({ unfinished: true, pending: 7 }), 7);
  assert.equal(waitingPages({ unfinished: true }), 1);
  assert.equal(waitingPages({ pending: 7 }), 0);
  const c = { continueMs: 1, backfillContinueMs: 10, retryBaseMs: 2, retryCapMs: 15 };
  assert.equal(continueIn({ pending: 5, failures: [], backfillAdded: 0, plannedRemaining: 0 }, c), 1);
  assert.equal(continueIn({ pending: 0, failures: [], backfillAdded: 3, plannedRemaining: 4 }, c), 10);
  assert.equal(continueIn({ pending: 0, failures: [], backfillAdded: 3, plannedRemaining: 0 }, c), 0);
  assert.equal(continueIn({ pending: 0, failures: [], backfillAdded: 0, plannedRemaining: 4 }, c), 0, "nothing the backfill can do: no endless chain");
});

test("which page a dead child was at", () => {
  assert.equal(lastStarted("[wiki] #1 A\nx\n[wiki] #2 B\nsynced", [1, 2, 3]), 2);
  assert.equal(lastStarted("[wiki] #9 A", [1, 2]), null);
  assert.equal(lastStarted("", [1]), null);
});

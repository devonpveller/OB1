// node --test docker/wiki-service/lib/catch-up.test.mjs
// rw-wiki-compile-portions: how a compile works through the changed entities, played against a small model of the brain, the
// child and the clock. The rules and their numbers stand at the head of catch-up.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import {
  changedQuery, readChanged, dueRows, advance, runCatchUp, closing, continueIn, owedWork, makeUrgent, putOnRecord, recordDue, takeOver, soberState,
  waitMs, hoursLeft, OVERLAP_MS, NOTICE_AT, LIST_MAX,
} from "./catch-up.mjs";

const T0 = Date.parse("2026-12-24T12:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const byAge = (a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.id - b.id;

// ── the list ────────────────────────────────────────────────────────────────
// a table that answers the two forms of changedQuery the way PostgREST does
function table(entries) {
  const t = new Map(entries.map((e) => [e.id, e]));
  return {
    t,
    fetch: async (q) => {
      const s = decodeURIComponent(q);
      const lim = Number(/limit=(\d+)/.exec(s)[1]);
      const first = /updated_at=(gte?)[.]([^&]+)/.exec(s);
      const next = /updated_at[.]eq[.]([^,]+),id[.]gt[.]([0-9]+)/.exec(s);
      const from = Date.parse(first ? first[2] : next[1]);
      const hit = (e) => { const m = Date.parse(e.updated_at); return m > from || (m === from && (first ? first[1] === "gte" : e.id > Number(next[2]))); };
      return [...t.values()].filter(hit)
        .sort((a, b) => (/order=updated_at[.]asc,id[.]asc/.test(s) ? byAge(a, b) : byAge(b, a))).slice(0, lim).map(({ id, updated_at }) => ({ id, updated_at }));
    },
  };
}

test("the list is read oldest change first, page by page, until an empty page", async () => {
  const db = table(Array.from({ length: 23 }, (_, i) => ({ id: i + 1, updated_at: iso(T0 + (i % 4) * 1000) })));
  const rows = await readChanged(db.fetch, iso(T0), { pageSize: 5 });
  assert.equal(new Set(rows.map((r) => r.id)).size, 23);
  assert.deepEqual(rows, [...rows].sort(byAge));
  const capped = async (q) => (await db.fetch(q)).slice(0, 3); // a server row cap: short pages are not the end
  assert.equal((await readChanged(capped, iso(T0), { pageSize: 5 })).length, 23);
  await assert.rejects(() => readChanged(async () => null, iso(T0)), /could not be read/);
  assert.match(changedQuery(null), /updated_at=gte\.1970-01-01/, "no mark: every entity");
  assert.match(changedQuery("2026-12-24T12:00:00+00:00"), /%2B00%3A00/, "the + of the offset is encoded");
});

test("a row that changes while the list is being read never hides another one (an offset would skip it)", async () => {
  const db = table(Array.from({ length: 10 }, (_, i) => ({ id: i + 1, updated_at: iso(T0 + i * 1000) })));
  let n = 0;
  const rows = await readChanged(async (q) => {
    const out = await db.fetch(q);
    if (++n === 1) db.t.set(1, { id: 1, updated_at: iso(T0 + 99_000) });
    return out;
  }, iso(T0), { pageSize: 4 });
  assert.equal(new Set(rows.map((r) => r.id)).size, 10);
});

// ── the mark ────────────────────────────────────────────────────────────────
const rowsAt = (...ms) => ms.map((m, i) => ({ id: i + 1, updated_at: iso(m) }));

test("the mark stands at the oldest due entity, never closer to the present than the overlap, never backwards", () => {
  const rows = rowsAt(T0 + 1000, T0 + 2000, T0 + 3000);
  const st = { last_compile_iso: iso(T0), done: { 1: rows[0].updated_at }, failed: {} };
  assert.equal(advance(st, rows, T0 + HOUR).last_compile_iso, rows[1].updated_at);
  const all = { ...st, done: Object.fromEntries(rows.map((r) => [r.id, r.updated_at])) };
  assert.equal(advance(all, rows, T0 + HOUR).last_compile_iso, iso(T0 + HOUR - OVERLAP_MS));
  const fresh = advance(all, rows, T0 + 5000);
  assert.deepEqual([fresh.last_compile_iso, Object.keys(fresh.done)], [iso(T0), ["1", "2", "3"]], "everything done but fresh: the mark waits, the done ones are remembered");
});

test("E1: an entity finished with an older stamp is due, and holds the mark, however old its change is by now", () => {
  const rows = rowsAt(T0 + 2000);
  const st = { last_compile_iso: iso(T0), done: { 1: iso(T0 + 1000) }, failed: {} };
  assert.deepEqual(dueRows(rows, st).map((r) => r.id), [1]);
  assert.deepEqual(advance(st, rows, T0 + HOUR), { last_compile_iso: rows[0].updated_at, done: {} });
});

test("the mark may pass an entity on the record, and only that one", () => {
  const rows = rowsAt(T0 + 1000, T0 + 2000);
  const st = { last_compile_iso: iso(T0), done: {}, failed: { 1: { n: 1, next: iso(T0) } } };
  assert.deepEqual(dueRows(rows, st).map((r) => r.id), [2]);
  assert.equal(advance(st, rows, T0 + HOUR).last_compile_iso, rows[1].updated_at);
});

// ── a world: entities with stamps, pages, a child that keeps its budget ──────
// what[id]: "ok" (default) | "die" | "fail" | "away" | "leaf" (written, but a source it cites cannot be read). A page shows the stamp its entity has WHILE it is written.
function world({ n = 0, ageMin = 300, state = {}, cfg = {} } = {}) {
  const w = {
    now: T0, ents: new Map(), pages: new Map(), events: [], calls: [], tries: [], notices: [], planned: [], what: {}, sec: 20,
    disk: { last_compile_iso: iso(T0 - 1000 * MIN), failed: {}, ...state }, hidden: () => ({}), saves: 0,
    cfg: { portionMs: 10 * MIN, roundMs: 60 * MIN, settleMs: MIN, backfill: 100, waitMs: HOUR, waitMaxMs: 24 * HOUR, ...cfg },
  };
  for (let i = 1; i <= n; i++) w.ents.set(i, iso(T0 - ageMin * MIN + i * 1000));
  w.io = {
    save: async (s) => { w.disk = JSON.parse(JSON.stringify(s)); w.saves++; w.check?.(); },
    withdraw: async (s) => { w.events.push("withdraw"); return { hidden_seen: s.hidden_seen || {}, urgent: [], ...w.hidden() }; },
    retryRows: async () => { w.events.push("rows"); },
    list: async (mark) => { w.listed = [...w.ents].map(([id, updated_at]) => ({ id, updated_at })).filter((r) => Date.parse(r.updated_at) >= Date.parse(mark || 0)).sort(byAge); return w.listed; },
    write: async (ids, what, onMessage) => {
      w.events.push(`child ${what.replace(/ \d+/g, "")}`); w.calls.push([...ids]);
      const t0 = w.now;
      for (const [i, id] of ids.entries()) {
        if (i && w.now - t0 >= w.cfg.portionMs) return null;
        await onMessage({ start: id });
        w.tries.push(id);
        await w.onPage?.(id, "before");
        await onMessage({ page: `content/person/p-${id}` });
        const shows = w.ents.get(id) ?? "gone";
        w.now += (w.secOf?.(id) ?? w.sec) * 1000;
        await w.onPage?.(id, "after");
        const k = w.what[id] || "ok";
        if (k === "die") return Object.assign(new Error(`${what} killed by signal SIGKILL`), { failure: { kind: "signal" } });
        if (k === "ok" || k === "leaf") w.pages.set(id, shows);
        const go = await onMessage(k === "ok" ? { end: id, ok: true } : k === "away" ? { end: id, away: "the model does not answer" } : { end: id, why: "it cannot be read", ...(k === "leaf" ? { written: true } : {}) });
        if (k === "away") return null;
        if (go === false) return Object.assign(new Error("ended by the parent"), { failure: { kind: "exit" } });
      }
      return null;
    },
    planned: async () => w.planned.filter((id) => !w.pages.has(id)),
    notice: async (id, f) => { w.notices.push([id, f.n]); },
    sleep: async (ms) => { w.events.push("sleep"); w.now += ms; },
    log: () => {}, error: () => {}, progress: () => {},
  };
  w.compile = async () => {
    const r = await runCatchUp({ state: w.disk, io: w.io, cfg: w.cfg, now: () => w.now });
    w.end = closing(r);
    w.disk = { ...w.disk, ...w.end, watch_iso: iso(w.now) };
    w.now += 8 * MIN; // the once-only steps and the pause
    return r;
  };
  w.old = () => [...w.ents].filter(([id, t]) => w.pages.get(id) !== t).map(([id]) => id);
  return w;
}
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test("rule 1: the clock ends a child and the round, not a size; the rest is taken up; every page once, oldest first", async () => {
  const w = world({ n: 400 });
  const a = await w.compile();
  assert.ok(w.calls[0].length === 400 && a.pending > 0 && a.pagesDone > 150 && w.now - T0 < 80 * MIN);
  assert.equal(w.end.unfinished, true);
  while ((await w.compile()).pending);
  assert.deepEqual(w.old(), []);
  assert.deepEqual(w.tries, range(1, 400));
});

test("E2: any number of entities without evidence before slow pages changes nothing", async () => {
  for (const fast of [400, 850, 870, 890, 950, 3000]) {
    const w = world({ n: fast + 300 });
    w.secOf = (id) => (id <= fast ? 0.05 : 22.5);
    let k = 0;
    while ((await w.compile()).pending) assert.ok(++k < 12, `${fast}: ${k} compiles`);
    assert.equal(w.tries.length, fast + 300, "each page once");
    assert.ok(w.calls.every((c) => c.length <= LIST_MAX));
  }
});

test("before EVERY child, also those of the record and the backfill, what became hidden is withdrawn", async () => {
  const w = world({ n: 60 });
  w.planned = range(1000, 1070);
  w.disk.failed = { 901: { n: 1, next: iso(T0 - 1) }, 902: { n: 2, next: iso(T0 - 2) } };
  await w.compile();
  const e = w.events.filter((x) => x !== "rows");
  e.forEach((x, i) => { if (x.startsWith("child")) assert.equal(e[i - 1], "withdraw", `${x} at ${i}`); });
  w.events.forEach((x, i) => { if (x.startsWith("child")) assert.deepEqual(w.events.slice(i - 2, i), ["withdraw", "rows"], "and the rows whose retry is due are sent"); });
  assert.equal(e.filter((x) => x === "child entity again").length, 2);
  assert.ok(e.filter((x) => x === "child backfill").length > 1);
});

test("a failed withdrawal, an unreadable list and an unwritable state end the compile before a page is written", async () => {
  for (const k of ["withdraw", "list", "save"]) {
    const w = world({ n: 5 });
    w.io[k] = async () => { throw new Error(`no ${k}`); };
    await assert.rejects(() => w.compile(), new RegExp(`no ${k}`));
    assert.deepEqual(w.calls, []);
  }
});

test("a state that cannot be written while a child runs ends the compile", async () => {
  const w = world({ n: 20 });
  const save = w.io.save;
  w.io.save = async (s) => { if (Object.keys(s.done || {}).length + (w.tries.length > 4 ? 1 : 0) > 4) throw new Error("ENOSPC"); return save(s); };
  await assert.rejects(() => w.compile(), /ENOSPC/);
  assert.ok(w.tries.length < 8);
});

test("rule 2 and E1: finished pages stay finished whatever becomes of the child; a page that changes again is due again", async () => {
  for (const how of ["die", "fail", "away"]) {
    const w = world({ n: 24 });
    let changed = false;
    w.onPage = (id, at) => {
      if (id === 24 && at === "after" && !changed) { changed = true; for (const x of [1, 2, 3]) w.ents.set(x, iso(w.now - 2 * MIN)); w.what[2] = how; }
    };
    await w.compile();
    assert.deepEqual(w.old().includes(2), true);
    assert.ok(!("2" in (w.disk.done || {})) || w.disk.done[2] !== w.ents.get(2), `${how}: the change of 2 is not done`);
    w.what = {};
    for (let i = 0; i < 12; i++) await w.compile();
    assert.deepEqual(w.old(), [], how);
  }
});

test("rule 2: a page that changes while it is written, before or after it was read, is due again", async () => {
  for (const at of ["before", "after"]) {
    const w = world({ n: 5 });
    let once = true;
    w.onPage = (id, when) => { if (id === 3 && when === at && once) { once = false; w.ents.set(3, iso(w.now)); } };
    for (let i = 0; i < 3; i++) await w.compile();
    assert.deepEqual(w.old(), []);
    assert.equal(w.tries.filter((x) => x === 3).length, 2);
  }
});

test("rule 3: a dead child blames the page it was at, no other; the finished ones are not written again", async () => {
  const w = world({ n: 60 });
  w.what[20] = "die";
  await w.compile();
  assert.deepEqual(Object.keys(w.disk.failed), ["20"]);
  assert.deepEqual(w.old(), [20], "all others in the same compile");
  assert.equal(w.tries.length, 60);
  assert.match(w.disk.failed[20].why, /^content\/person\/p-20: .*SIGKILL/);
});

test("rule 3: a child that says nothing at all blames nobody and ends the writing; one ended between two pages blames nobody", async () => {
  const w = world({ n: 6 });
  let calls = 0;
  w.io.write = async () => { if (++calls > 1) throw new Error("a second child"); return Object.assign(new Error("ended with exit code 1"), { failure: { kind: "exit" } }); };
  const r = await w.compile();
  assert.deepEqual([w.disk.failed, r.pending, r.failures.length], [{}, 6, 1]);
  const v = world({ n: 6 });
  const write = v.io.write;
  let k = 0;
  v.io.write = async (ids, what, on) => { if (k++) return write(ids, what, on); await write(ids.slice(0, 2), what, on); return Object.assign(new Error("killed"), { failure: { kind: "signal" } }); };
  await v.compile();
  assert.deepEqual([v.disk.failed, v.old()], [{}, []]);
});

test("rule 4: 1, 2, 4 ... 24 hours, never given up, one notice at five; a change neither resets nor shortens the wait", async () => {
  const w = world({ n: 3 });
  w.what[2] = "die";
  const at = [];
  w.onPage = (id, when) => { if (id === 2 && when === "before") at.push(w.now); };
  for (let i = 0; i < 900; i++) { if (i % 6 === 0) w.ents.set(2, iso(w.now - 2 * MIN)); await w.compile(); }
  const gaps = at.slice(1).map((t, i) => Math.round((t - at[i]) / HOUR));
  assert.deepEqual(gaps.slice(0, 6), [1, 2, 4, 8, 16, 24]);
  assert.deepEqual(w.notices, [[2, NOTICE_AT]]);
  w.what = {};
  for (let i = 0; i < 200; i++) await w.compile();
  assert.deepEqual([w.old(), w.disk.failed], [[], {}], "it works again: written with its last change, and off the record");
});

test("rule 4: urgent takes a page off the record and to the front; a page that then fails is held by the record, not in front for ever", async () => {
  const w = world({ n: 6, state: { failed: { 5: { n: 4, next: iso(T0 + 20 * HOUR), why: "x" } } } });
  let once = true;
  w.hidden = () => { const r = once ? { urgent: [5, 777] } : {}; once = false; return r; };
  w.what[777] = "fail";
  await w.compile();
  assert.deepEqual(w.tries.slice(0, 2), [5, 777]);
  assert.deepEqual([Object.keys(w.disk.failed), w.disk.failed[777].n, w.disk.urgent], [["777"], 1, []]);
  assert.deepEqual(w.old(), []);
});

test("rule 5: away: nobody is blamed, the writing ends, the page steps back an hour with n unchanged; the next compile waits longer", async () => {
  const w = world({ n: 30, state: { failed: { 40: { n: 3, next: iso(T0 - 1), why: "x" } } } });
  w.what = Object.fromEntries(range(1, 40).map((i) => [i, "away"]));
  const waits = [];
  for (let i = 0; i < 5; i++) {
    const r = await w.compile();
    waits.push(continueIn({ ...r, streak: w.end.fail_streak }, { continueMs: MIN, backfillContinueMs: 10 * MIN, retryBaseMs: 2 * MIN, retryCapMs: 15 * MIN }) / MIN);
  }
  assert.deepEqual(waits, [2, 4, 8, 15, 15]);
  assert.deepEqual(w.tries, [1, 2, 3, 4, 5], "one page a compile, each time another one");
  assert.ok(range(1, 5).every((i) => w.disk.failed[i].n === 0));
  assert.equal(w.disk.failed[40].n, 3);
  w.what = {};
  for (let i = 0; i < 20; i++) await w.compile();
  assert.deepEqual([w.old(), w.disk.failed], [[], {}]);
  const v = putOnRecord({ failed: { 1: { n: 3 } } }, 1, { why: "a", nowMs: T0, cfg: w.cfg, away: true });
  assert.deepEqual(v.failed[1], { n: 3, next: iso(T0 + HOUR), why: "a" });
});

test("rule 6: three in a row end the writing for this compile, not the work: eight dying pages in front, the good ones in the third compile", async () => {
  const w = world({ n: 38 });
  for (const i of range(1, 8)) w.what[i] = i % 2 ? "die" : "fail";
  await w.compile();
  assert.deepEqual([w.tries, w.pages.size], [[1, 2, 3], 0]);
  await w.compile();
  assert.deepEqual([w.tries.slice(3), w.pages.size], [[4, 5, 6], 0]);
  await w.compile();
  assert.deepEqual(w.old(), range(1, 8));
  const v = world({ n: 20 });
  for (const i of [2, 4, 5, 7, 8, 10]) v.what[i] = "die";
  await v.compile();
  assert.deepEqual(v.old(), [2, 4, 5, 7, 8, 10], "with finished pages between them they end nothing");
});

test("rule 6: a page that has been written does not count towards three in a row, though it goes on the record", async () => {
  const w = world({ n: 40 });
  for (const i of range(1, 20)) w.what[i] = "leaf";
  const r = await w.compile();
  assert.deepEqual([w.old(), w.tries.length, r.pending, r.failures.length], [[], 40, 0, 0], "all forty in the first compile");
  assert.deepEqual(Object.values(w.disk.failed).map((f) => f.n), Array(20).fill(1));
  const v = world({ n: 9 });
  Object.assign(v.what, { 1: "die", 2: "leaf", 3: "fail", 4: "leaf", 5: "leaf", 6: "die" });
  await v.compile();
  assert.deepEqual(v.tries, [1, 2, 3, 4, 5, 6], "it does not hide three others either");
});

test("the record: longest due first, each in a child of its own, at least one budget's time when the changes fill the round", async () => {
  const w = world({ n: 400, state: { failed: Object.fromEntries(range(900, 960).map((id, i) => [id, { n: 1, next: iso(T0 - (100 - i) * MIN), why: "x" }])) } });
  await w.compile();
  const rec = w.tries.filter((id) => id >= 900);
  assert.deepEqual(rec, range(900, 899 + rec.length));
  assert.equal(rec.length, 30, "ten minutes of them");
  assert.ok(w.calls.filter((c) => c[0] >= 900).every((c) => c.length === 1));
  assert.deepEqual(recordDue({ 1: { next: iso(T0 + 1) }, 2: { next: iso(T0) }, 3: { next: iso(T0 + 90 * HOUR) }, 4: { next: "?" } }, T0).sort(), [2, 3, 4], "a time beyond any wait, or none, counts as come");
});

test("a page of the record that changed while it waited is written with the change, once", async () => {
  const w = world({ n: 3 });
  w.what[2] = "fail";
  await w.compile();
  w.what = {};
  w.ents.set(2, iso(w.now));
  for (let i = 0; i < 12; i++) await w.compile();
  assert.deepEqual([w.old(), w.disk.failed], [[], {}]);
  assert.equal(w.tries.filter((x) => x === 2).length, 2);
});

test("the backfill writes no page of this compile, none on the record, waits for the changes, and stops with the round", async () => {
  const w = world({ n: 6, state: { failed: { 91: { n: 1, next: iso(T0 + HOUR), why: "x" } } } });
  w.io.planned = async () => [1, 2, 3, 4, 5, 6, 90, 91]; // the last compile's list, as it is
  await w.compile();
  assert.deepEqual(w.tries, [1, 2, 3, 4, 5, 6, 90]);
  const v = world({ n: 400 });
  v.planned = [901];
  assert.equal((await v.compile()).backfillAdded, 0);
  const u = world({ cfg: { roundMs: 15 * MIN } });
  u.planned = range(1000, 1089);
  const r = await u.compile();
  assert.ok(r.backfillAdded > 0 && r.backfillAdded < 90 && r.backfillLeft);
});

test("an entity stamped a moment ago is left alone until its evidence is linked; one that is stamped all the time ends the compile", async () => {
  const w = world({ n: 2 });
  w.ents.set(3, iso(T0 - 5000));
  w.sec = 1;
  await w.compile();
  assert.deepEqual(w.calls, [[1, 2], [3]]);
  const v = world({ n: 0 });
  v.io.list = async () => [{ id: 9, updated_at: iso(v.now) }];
  const r = await v.compile();
  assert.deepEqual([v.calls.length, r.pending, v.events.filter((e) => e === "sleep").length], [0, 1, 1]);
});

test("the state is saved at most once a second while a child runs, and at its end", async () => {
  const w = world({ n: 1000 });
  w.sec = 0.05;
  await w.compile();
  assert.ok(w.saves < 65, String(w.saves));
  assert.deepEqual(w.old(), []);
});

test("what a child has shown is saved before anything else can fail", async () => {
  const w = world({ n: 6 });
  w.what[3] = "die";
  const withdraw = w.io.withdraw;
  let k = 0;
  w.io.withdraw = async (s) => { if (++k === 2) throw new Error("no withdrawal"); return withdraw(s); };
  w.sec = 0.1;
  await assert.rejects(() => w.compile(), /no withdrawal/);
  assert.deepEqual([Object.keys(w.disk.done), Object.keys(w.disk.failed)], [["1", "2"], ["3"]]);
});

test("a hidden source a page was written without is known from then on; one that is known keeps its stamp", async () => {
  const w = world({ n: 2, state: { hidden_seen: { a: "2026-12-01" } } });
  const write = w.io.write;
  w.io.write = (ids, what, on) => write(ids, what, (m) => on(m.ok ? { ...m, without: ["a", "b"] } : m));
  await w.compile();
  assert.deepEqual(w.disk.hidden_seen, { a: "2026-12-01", b: "left out" });
});

test("no mark: every entity; then there is one", async () => {
  const w = world({ n: 30, state: { last_compile_iso: null } });
  const r = await w.compile();
  assert.ok(r.firstRun);
  assert.deepEqual(w.old(), []);
  assert.ok(Date.parse(w.disk.last_compile_iso) <= w.now - OVERLAP_MS);
  assert.equal((await w.compile()).pagesDone, 0);
});

test("RANDOM: 3,000 short sequences of changes, ties, failures, deaths, outages, hides and kills; after every save the invariants, at the end every change", async () => {
  let seed = Number(process.env.SEED || 77); // mulberry32
  const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
  for (let q = 0; q < 3000; q++) {
    const w = world({ n: 3 + rnd(9), ageMin: 30, cfg: { portionMs: 60_000, roundMs: 3 * MIN, settleMs: 0, waitMs: 5 * MIN, waitMaxMs: 40 * MIN } });
    const known = new Map(); // id -> every stamp that was on a list
    const list = w.io.list;
    w.io.list = async (m) => { const rows = await list(m); for (const r of rows) known.set(r.id, new Set([...(known.get(r.id) || []), r.updated_at])); return rows; };
    w.check = () => {
      const st = w.disk;
      for (const [id, t] of Object.entries(st.done || {})) {
        assert.ok(known.get(Number(id))?.has(t), `${q}: 1: ${id} is done with a stamp that was on no list`);
        const p = w.pages.get(Number(id));
        assert.ok(p && Date.parse(p) >= Date.parse(t), `${q}: 2: ${id} is done, but its page does not show that change`);
      }
      for (const [id, t] of w.ents) {
        if (Date.parse(t) < Date.parse(st.last_compile_iso)) assert.ok(w.pages.get(id) === t || id in st.failed || (st.urgent || []).includes(id), `${q}: 10: the mark has passed ${id}`);
      }
    };
    const touch = (id) => { w.now += 1; w.ents.set(id, iso(w.now)); };
    w.onPage = (id, when) => {
      const op = rnd(40);
      if (op < 3) touch(1 + rnd(w.ents.size));
      else if (op === 3 && when === "after") throw Object.assign(new Error("KILL"), { kill: true });
      else if (op === 4) { w.now += 1; const t = iso(w.now); for (const x of w.ents.keys()) if (rnd(2)) w.ents.set(x, t); }
      else if (op === 5) w.what[id] = ["die", "fail", "away", "ok", "leaf"][rnd(5)];
      else if (op === 6) w.what = {};
      else if (op === 7) w.now += 15 * MIN; // a slow page: what changed before it is older than the overlap at the next list
    };
    w.hidden = () => (rnd(12) ? {} : { urgent: [1 + rnd(w.ents.size)] });
    const steps = 3 + rnd(5);
    for (let k = 0; k < steps; k++) {
      if (rnd(3) === 0) touch(1 + rnd(w.ents.size));
      if (rnd(6) === 0) { const id = w.ents.size + 1; touch(id); }
      try { await w.compile(); } catch (e) { if (!e.kill) throw e; w.now += MIN; }
    }
    w.onPage = null; w.what = {}; w.hidden = () => ({});
    for (let k = 0; k < 40 && (w.old().length || Object.keys(w.disk.failed).length || k < 1); k++) await w.compile();
    assert.deepEqual(w.old(), [], `sequence ${q}`);
    assert.deepEqual(w.disk.failed, {}, `sequence ${q}`);
  }
});

// ── taking over, the clock, what comes next ─────────────────────────────────
test("the state of an earlier version: its failed pages enter the record, its mark loses the overlap once", () => {
  const s = takeOver({ last_compile_iso: iso(T0), last_commit: "abc", mode: "incremental" }, { failedIds: [7], structuralIds: [8] }, T0 + MIN);
  assert.equal(s.last_compile_iso, iso(T0 + MIN - OVERLAP_MS));
  assert.deepEqual(Object.entries(s.failed).map(([id, f]) => [id, f.n, f.next]), [["7", 0, iso(T0 + MIN)], ["8", 0, iso(T0 + MIN)]]);
  assert.equal(s.last_commit, "abc");
  const mine = { last_compile_iso: iso(T0 - HOUR), watch_iso: iso(T0), failed: { 9: { n: 2, next: iso(T0 + HOUR), why: "x" } } };
  assert.deepEqual(takeOver(mine, { failedIds: [7, 9], structuralIds: [] }, T0).failed, mine.failed, "its own record is the truth, not the copy");
  assert.deepEqual(Object.keys(takeOver(mine, { structuralIds: [3, 9] }, T0).failed), ["3", "9"], "a run by hand");
  assert.equal(takeOver(mine, { structuralIds: [9] }, T0).failed[9].n, 2);
  assert.deepEqual(takeOver({}, {}, T0).failed, {});
  assert.equal(takeOver({ last_compile_iso: iso(T0 - HOUR) }, {}, T0).last_compile_iso, iso(T0 - HOUR));
});

test("a clock that was set back: a mark closer to the present than any goes back one day; an ordinary one stays", () => {
  const st = { last_compile_iso: iso(T0 - OVERLAP_MS), watch_iso: iso(T0), done: { 1: "x" } };
  assert.equal(soberState(st, T0), null);
  assert.equal(soberState(st, T0 + HOUR), null);
  const s = soberState(st, T0 - 30 * MIN);
  assert.equal(s.last_compile_iso, iso(T0 - 30 * MIN - 24 * HOUR));
  assert.equal(s.watch_iso, s.last_compile_iso);
  assert.deepEqual(s.done, { 1: "x" });
  assert.equal(soberState({}, T0), null);
});

test("what the watch takes up, and when the next compile follows", () => {
  const o = { threw: false, scheduled: false, nowMs: T0 };
  assert.equal(owedWork({ unfinished: true }, o), 1);
  assert.equal(owedWork({}, { ...o, threw: true }), 1);
  assert.equal(owedWork({ unfinished: true }, { ...o, threw: true, scheduled: true }), 0, "a compile is scheduled already");
  assert.equal(owedWork({ failed: { 1: { next: iso(T0 + 1) } } }, o), 0, "a page on the record wakes nobody before its time");
  assert.equal(owedWork({ failed: { 1: { next: iso(T0) } } }, { ...o, scheduled: true }), 1);
  assert.equal(owedWork(undefined, o), 0);
  const c = { continueMs: 1, backfillContinueMs: 10, retryBaseMs: 2, retryCapMs: 15 };
  const f = { pending: 0, failures: [], backfillAdded: 0, plannedRemaining: 4 };
  assert.equal(continueIn({ ...f, pending: 5 }, c), 1);
  assert.equal(continueIn({ ...f, backfillAdded: 3 }, c), 10);
  assert.equal(continueIn({ ...f, backfillLeft: true }, c), 10);
  assert.equal(continueIn({ ...f, backfillAdded: 3, plannedRemaining: 0 }, c), 0);
  assert.equal(continueIn(f, c), 0, "nothing the backfill can do: no endless chain");
  assert.deepEqual(makeUrgent({ urgent: [1], failed: { 1: {}, 2: {} } }, [2, 1]), { urgent: [1, 2], failed: {} });
  assert.deepEqual([1, 2, 3, 5, 6, 40].map((n) => waitMs(n, { waitMs: 1, waitMaxMs: 24 })), [1, 2, 4, 16, 24, 24]);
  assert.equal(hoursLeft(2600), 16.3);
});

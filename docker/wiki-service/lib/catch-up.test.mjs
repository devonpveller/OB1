// node --test docker/wiki-service/lib/catch-up.test.mjs
// rw-wiki-compile-portions: the changed entities are worked through oldest first, in portions; whatever stops the work, none is
// lost and none is done twice without need.
import test from "node:test";
import assert from "node:assert/strict";
import {
  changedQuery, readChanged, stillDue, nextPortion, advance, portionSize, learnSpeed, capAfterFailure, capAfterSuccess, retrySlice, portionProblem,
  hoursLeft, portionLimit, PORTION_FLOOR_MS, STUCK_MS, OVERLAP_MS, MAX_PORTION, DEFAULT_SEC_PER_PAGE,
} from "./catch-up.mjs";

const T0 = Date.parse("2026-12-20T00:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00"); // as PostgREST writes it
const byAge = (a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.id - b.id;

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
  assert.match(changedQuery(iso(T0)), /%2B00%3A00/, "the + of the offset is encoded");
});

test("a row that changes while the list is being read never hides another one (an offset would skip it)", async () => {
  const db = table(Array.from({ length: 10 }, (_, i) => ({ id: i + 1, updated_at: iso(T0 + i * 1000) })));
  let n = 0;
  const rows = await readChanged(async (q) => {
    const out = await db.fetch(q);
    if (++n === 1) db.t.set(1, { id: 1, updated_at: iso(T0 + 99_000) }); // the first row moves to the end after page 1
    return out;
  }, iso(T0), { pageSize: 4 });
  assert.equal(new Set(rows.map((r) => r.id)).size, 10);
});

test("equal timestamps at a portion's edge: none skipped, none repeated, and more ties than a portion still end", async () => {
  const all = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, updated_at: iso(T0) }));
  let mark = iso(T0 - 5000);
  let done = {};
  const seen = [];
  const db = table(all);
  for (let n = 0; n < 10; n++) {
    const rows = await readChanged(db.fetch, mark);
    const ids = nextPortion({ due: stillDue(rows, done), size: 7 });
    seen.push(...ids);
    ({ mark, done } = advance({ mark, done, rows, ids, readAtMs: T0 + 3600_000 }));
  }
  assert.deepEqual(seen, all.map((r) => r.id));
  assert.ok(Date.parse(mark) > T0, "and the mark passes them once all are done");
  assert.deepEqual(done, {});
});

test("the mark stays at the oldest entity still due, never closer to the present than the overlap, never backwards", () => {
  const rows = [1, 2, 3].map((i) => ({ id: i, updated_at: iso(T0 + i * 1000) }));
  const a = advance({ mark: iso(T0), rows, ids: [1], readAtMs: T0 + 3600_000 });
  assert.equal(a.mark, rows[1].updated_at);
  const late = advance({ mark: iso(T0), rows, ids: [1, 2, 3], readAtMs: T0 + 5000 });
  assert.equal(late.mark, iso(T0), "everything done but fresh: the mark waits");
  assert.deepEqual(Object.keys(late.done), ["1", "2", "3"], "and the done ones are remembered, so nothing is written again");
  assert.deepEqual(stillDue(rows, late.done), []);
  const all = advance({ mark: iso(T0), rows, ids: [1, 2, 3], readAtMs: T0 + 3600_000 });
  assert.equal(Date.parse(all.mark), T0 + 3600_000 - OVERLAP_MS);
});

test("a row stamped before it was saved, appearing behind finished ones, is still found", async () => {
  const now = T0 + 3600_000;
  const db = table([{ id: 1, updated_at: iso(now - 1000) }]);
  let s = { mark: iso(T0), done: {} };
  s = advance({ ...s, rows: await readChanged(db.fetch, s.mark), ids: [1], readAtMs: now });
  db.t.set(2, { id: 2, updated_at: iso(now - 30_000) }); // stamped 30 s ago, saved only now
  assert.deepEqual(stillDue(await readChanged(db.fetch, s.mark), s.done).map((r) => r.id), [2]);
});

test("urgent pages first, then the oldest change; no id twice", () => {
  const due = [{ id: 5 }, { id: 3 }, { id: 9 }];
  assert.deepEqual(nextPortion({ urgent: [9, 77], due, size: 3 }), [9, 77, 5]);
});

test("RANDOM: changes, ties, new and deleted entities, kills at any point: every change ends on a page, and a page is repeated only after a kill or a new change", async () => {
  let seed = 20261224;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 60; round++) {
    let now = T0;
    let nextId = 1;
    const db = table([]);
    const touch = (id) => db.t.set(id, { id, updated_at: iso(now - rnd(3) * 1000) }); // the stamp may lag the save
    for (let i = 0; i < 40; i++) { if (rnd(3) === 0) now += 1000; touch(nextId++); }
    let state = { mark: null, done: {} };
    const page = new Map(); // id -> the change its page shows
    let excess = 0;
    let killed = 0;
    const portion = async (kill) => {
      const rows = await readChanged(db.fetch, state.mark, { pageSize: 7 });
      const due = stillDue(rows, state.done);
      const ids = nextPortion({ due, size: 1 + rnd(9) });
      const before = new Map(rows.map((r) => [r.id, r.updated_at]));
      const upto = kill ? rnd(ids.length + 1) : ids.length;
      for (const id of ids.slice(0, upto)) {
        if (rnd(12) === 0 && db.t.has(id)) { now += 1000; touch(id); }
        if (page.get(id) === before.get(id)) excess++;
        page.set(id, before.get(id));
        now += 1000;
      }
      if (kill) { killed += upto; return due.length; }
      state = JSON.parse(JSON.stringify(advance({ ...state, rows, ids, readAtMs: now })));
      return due.length;
    };
    for (let step = 0; step < 60; step++) {
      const what = rnd(10);
      if (what === 0) touch(nextId++);
      else if (what === 1 && db.t.size) touch([...db.t.keys()][rnd(db.t.size)]);
      else if (what === 2 && db.t.size) db.t.delete([...db.t.keys()][rnd(db.t.size)]);
      else if (what === 3) { now += 1000; const ts = iso(now); for (const id of db.t.keys()) if (rnd(2)) db.t.set(id, { id, updated_at: ts }); } // one statement stamps many
      else if (what === 4) now += rnd(3) * OVERLAP_MS;
      else await portion(what === 5);
      now += 1000;
    }
    let left = 1;
    for (let i = 0; left && i < 500; i++) left = await portion(false);
    assert.equal(left, 0, "the work ends");
    for (const e of db.t.values()) assert.equal(page.get(e.id), e.updated_at, `round ${round}: entity ${e.id} shows its last change`);
    assert.ok(excess <= killed, `round ${round}: ${excess} repeated pages, ${killed} written by portions that were killed`);
  }
});

test("portion size: about ten minutes of work, at most a quarter of the time limit, at least one page, at most MAX_PORTION", () => {
  const m = 60_000;
  assert.equal(portionSize({ secPerPage: 22.5, targetMs: 10 * m, limitMs: 240 * m }), 26);
  assert.equal(portionSize({ targetMs: 10 * m, limitMs: 20 * m }), 13, "a short limit: a quarter of it");
  assert.equal(portionSize({ secPerPage: 900, targetMs: 10 * m, limitMs: 240 * m }), 1);
  assert.equal(portionSize({ secPerPage: 0.01, targetMs: 10 * m, limitMs: 240 * m }), MAX_PORTION, "a run of pages without evidence does not grow it without end");
  assert.ok(MAX_PORTION * DEFAULT_SEC_PER_PAGE * 1000 * 6 < 240 * m, "a full portion ends inside the limit with a model six times slower");
  assert.equal(portionSize({ secPerPage: 1, targetMs: 10 * m, limitMs: 240 * m, cap: 3 }), 3);
  assert.equal(capAfterFailure(26), 13);
  assert.equal(capAfterFailure(1), 1);
  assert.equal(capAfterSuccess(13), 26);
  assert.equal(capAfterSuccess(60), null);
  assert.equal(capAfterSuccess(null), null);
  assert.equal(learnSpeed(null, 10, 200_000), 20);
  assert.equal(learnSpeed(20, 10, 400_000), 30);
  assert.equal(learnSpeed(20, 2, 400_000), 20, "too few pages: a slow one is start-up time");
  assert.equal(learnSpeed(20, 1, 2000), 11, "but a fast one counts, or a portion of one page would stay one page for ever");
  assert.equal(hoursLeft(2600, 22.5), 16.3);
});

test("the time limit of one portion follows from its size; a stuck child is found long before it", () => {
  const m = 60_000;
  const lim = (pages, secPerPage) => portionLimit({ pages, secPerPage, limitMs: 240 * m }) / m;
  assert.equal(lim(26, 22.5), 58.5);
  assert.equal(lim(1, 22.5), PORTION_FLOOR_MS / m);
  assert.equal(lim(100, 60), 240, "never above the configured limit");
  assert.equal(portionLimit({ pages: 26, limitMs: m }), m);
  assert.ok(STUCK_MS > 10 * m, "longer than one try of the model call (10 minutes), which prints when it fails");
});

test("the failed-page ledger is retried a slice at a time, round and round", () => {
  assert.deepEqual(retrySlice([5, 1, 9, 7], undefined, 2), [1, 5]);
  assert.deepEqual(retrySlice([5, 1, 9, 7], 5, 2), [7, 9]);
  assert.deepEqual(retrySlice([5, 1, 9, 7], 9, 2), [1, 5]);
  assert.deepEqual(retrySlice([5, 1], 1, 10), [5, 1], "each id once");
  assert.deepEqual(retrySlice(null, 1, 10), []);
});

test("a finished child does not count as done when a page is on no record, or when every page failed", () => {
  const ids = [1, 2, 3, 4, 5];
  const out = (n) => `[wiki] incremental: ${5 - n} regenerated, ${n} transient failure(s) (ledgered), 0 structural failure(s)`;
  assert.equal(portionProblem({ ids, failedLedger: [], stdout: out(0) }), null);
  assert.equal(portionProblem({ ids, failedLedger: [2, 99], stdout: out(1) }), null, "one failed and stands in the ledger");
  assert.match(portionProblem({ ids, failedLedger: [99], stdout: out(1) }), /1 page\(s\) failed but the failed-page ledger holds 0/);
  assert.match(portionProblem({ ids, failedLedger: ids, stdout: out(5) }), /every one of the 5 pages/);
  assert.equal(portionProblem({ ids, failedLedger: ids, stdout: out(5), allowAll: true }), null);
  assert.equal(portionProblem({ ids: [1, 2], failedLedger: [1, 2], stdout: out(2) }), null, "two failing pages are not an outage: they must not hold up the others");
  assert.match(portionProblem({ ids, failedLedger: [], stdout: out(0), stderr: "x: recording the unsynced rows for retry FAILED: EACCES" }), /could not be recorded/);
});

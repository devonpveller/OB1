// node --test docker/wiki-service/lib/sweep-guard.test.mjs
// rw-wiki-sweep-guard: the limit, a hold and its one notice, the person's command, the one state file, and the wiring in
// wiki-service.mjs. U*, M* and R* are the cells of the state table in the item's findings.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSweepGuard, heldMessages, DEFAULT_MAX_PAGES, maxPagesOf, limitOf, STATE_FILE, COMMAND } from "./sweep-guard.mjs";

const names = (n, from = 0) => Array.from({ length: n }, (_, i) => `x${from + i}`);
const EMPTY = "the database listed no entity with links";
const ALL = async (n) => new Set(n);

// one wiki folder; w.rows = the notices the person can read: subject -> text, as the database keeps them (the first text stays)
function world({ clock, maxPages } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-guard-"));
  const w = { dir, clock: 1.8e12, rows: new Map(), posts: 0, door: "up", state: join(dir, STATE_FILE) };
  let posted;
  const notify = async ({ cls, subject, error, outDir }) => {
    assert.equal(cls, "structural"); assert.equal(outDir, dir); if (posted.has(subject)) return false; posted.add(subject); w.posts++; // the real notifier sends a key once per process, until it is forgotten
    w.look?.();
    if (w.door === "down") return false;
    if (w.door === "odd") return "ledger";
    if (w.door === "throws") throw new Error("down");
    if (!w.rows.has(subject)) w.rows.set(subject, error);
    return w.door === "answer lost" ? false : w.rows.get(subject) === error;
  };
  w.start = () => { posted = new Set(); w.g = createSweepGuard({ dir, notify, forget: ({ subject }) => posted.delete(subject), log: () => {}, now: clock ? () => w.clock : undefined, maxPages }); return w.g; };
  w.start();
  // one compile with one clean-up
  w.compile = async (candidates, extra = {}) => {
    await w.g.begin();
    const r = await w.g.check({ step: "entity", label: "entity pages", candidates, total: 3000, ...extra });
    await w.g.tell(); return r;
  };
  w.texts = () => [...w.rows.values()];
  w.ids = () => [...w.rows.keys()].map((s) => /\((\S+)\)$/.exec(s)[1]);
  w.cmd = async (id) => { const out = await w.g.release(id); return { code: /^Noted/.test(out) ? 0 : 1, out }; };
  // while fn runs, every readFile or writeFile of the state fails
  w.failing = async (op, fn) => { const real = fsp[op]; fsp[op] = async (p, ...a) => { if (String(p).includes(STATE_FILE)) throw Object.assign(new Error("EIO"), { code: "EIO" }); return real(p, ...a); }; syncBuiltinESMExports(); try { return await fn(); } finally { fsp[op] = real; syncBuiltinESMExports(); } };
  w.read = () => JSON.parse(readFileSync(w.state, "utf8"));
  w.block = () => { w.tmp = `${w.state}.tmp-${process.pid}`; mkdirSync(w.tmp); }; w.unblock = () => rmSync(w.tmp, { recursive: true }); // every write fails
  w.done = () => rmSync(dir, { recursive: true, force: true });
  return w;
}
const T = (name, fn, opt) => test(name, async () => { const w = world(opt); try { await fn(w); } finally { w.done(); } });
const DAY = 24 * 3600_000;

test("the limit: 10% of the kind between 50 and the setting, which is 250 unless it is a whole number above 0", () => {
  assert.deepEqual([10, 200, 500, 501, 1000, 2500, 2510, 60000].map((t) => limitOf(t)), [50, 50, 50, 50, 100, 250, 250, 250]);
  assert.equal(DEFAULT_MAX_PAGES, 250);
  for (const bad of [undefined, "", "0", "-1", "x", "1.5", NaN, null, 0, -3]) assert.equal(maxPagesOf(bad), 250, String(bad));
  assert.equal(maxPagesOf("400"), 400); assert.equal(limitOf(60000, 400), 400); assert.equal(limitOf(60000, 10), 50, "the floor still holds");
});

T("the border: the limit goes, one more is held whole; nothing to delete is never held; a small kind may lose all it has", async (w) => {
  assert.equal((await w.compile(names(250))).remove.length, 250);
  assert.deepEqual(await w.compile([]), { remove: [] });
  const w2 = world(); const r = await w2.compile(names(251)); assert.deepEqual(r.remove, []); assert.match(r.held, /^251 of 3000 entity pages: that is more than the 250 it removes by itself in 24 hours$/); w2.done();
  assert.equal((await w.compile(names(20), { step: "hubs", total: 20 })).remove.length, 20);
});

T("U3 a distrusted (empty) list: nothing goes whatever the number, one notice without a command, once per hold", async (w) => {
  for (let i = 0; i < 4; i++) assert.deepEqual((await w.compile(names(3), { total: 3, distrust: EMPTY })).remove, []);
  assert.equal(w.rows.size, 1);
  assert.match(w.texts()[0], /3 of 3 entity pages: the database listed no entity with links\. That looks like a fault, so nothing of it was removed, and there is no command/);
  assert.doesNotMatch(w.texts()[0], /docker/);
  await w.compile([]); await w.compile(names(3), { total: 3, distrust: EMPTY });
  assert.equal(w.rows.size, 2, "a new incident is a new hold with a notice of its own");
  assert.equal((await w.cmd(w.ids()[1])).code, 1, "its id is no key either");
  assert.deepEqual((await w.compile(names(3), { total: 3, distrust: EMPTY })).remove, []);
});

T("U3 an empty list in between: the hold for a number and its release stay as they were; the release works in the next compile with a list", async (w) => {
  await w.compile(names(300)); await w.cmd(w.ids()[0]);
  const r = await w.compile(names(3000), { distrust: EMPTY });
  assert.deepEqual(r.remove, [], "review 1, run A: nothing goes on an empty list, released or not"); assert.equal(w.rows.size, 2, "and the person hears of it");
  assert.deepEqual((await w.compile(names(300))).remove, names(300)); assert.equal(w.rows.size, 2);
});

T("review 1, D1 B, and r2 test 1: a larger hold while a told one stands, or one in the compile that used a release, is a hold of its own and told", async (w) => {
  await w.compile(names(300)); assert.equal(w.rows.size, 1);
  await w.compile(names(300)); await w.compile(names(550)); assert.equal(w.rows.size, 1, "the same hold, also with 250 more: once");
  await w.compile(names(1000)); assert.equal(w.rows.size, 2, "more than the limit more");
  assert.equal((await w.cmd(w.ids()[1])).code, 0);
  const r = await w.compile(names(1300));
  assert.equal(r.remove.length, 1000); assert.match(r.held, /^300 of/); assert.equal(w.rows.size, 3);
  assert.match(w.texts()[2], /300 of 3000 entity pages/);
});

T("growth is measured with the limit of the KIND: 60 of 120 hubs, then 115 (T8)", async (w) => {
  const hubs = (n) => w.compile(names(n), { step: "hubs", label: "notebook hubs", total: 120 });
  await hubs(60); await hubs(110); assert.equal(w.rows.size, 1); await hubs(115); assert.equal(w.rows.size, 2);
});

T("thirty compiles with two more pages each: one notice; its command removes its pages, the later ones are within the limit", async (w) => {
  for (let k = 0; k <= 30; k++) await w.compile(names(260 + 2 * k));
  assert.equal(w.rows.size, 1); await w.cmd(w.ids()[0]);
  const r = await w.compile(names(320)); assert.equal(r.remove.length, 320); assert.equal(r.held, undefined);
});

T("the 24-hour count: what went is counted and named (T10); released and proven pages are not; a day later it is free; dates ahead are ignored", async (w) => {
  assert.equal((await w.compile(names(245))).remove.length, 245);
  const r = await w.compile(names(10, 1000));
  assert.match(r.held, /10 of 3000 entity pages: that is more than the 250 it removes by itself in 24 hours, of which 245 were already used/);
  assert.match(w.texts()[0], /10 of 3000 entity pages: that is more than the 250 it removes by itself in 24 hours, of which 245 were already used\./);
  await w.cmd(w.ids()[0]); assert.equal((await w.compile(names(13, 1000))).remove.length, 13, "10 released, 3 more within the limit");
  assert.equal((await w.compile(names(400, 2000), { prove: ALL })).remove.length, 400);
  assert.deepEqual(w.read().spent.entity.map((e) => e[1]), [245, 3]);
  w.clock += DAY; assert.equal((await w.compile(names(250, 5000))).remove.length, 250);
  w.clock -= 3 * DAY; assert.equal((await w.compile(names(250, 6000))).remove.length, 250);
}, { clock: true });

T("proven pages go at once, without a limit, also on an empty list; the rest is judged without them", async (w) => {
  const r = await w.compile(names(900), { distrust: EMPTY, prove: async (l) => new Set(l.slice(0, 600)) });
  assert.equal(r.remove.length, 600); assert.match(r.held, /^300 of/);
  assert.match(w.texts().join(), /removed up to 600 pages/); assert.match(w.texts().join(), /300 of 3000/);
});

T("U12 the person's command: once, whether run once or twice", async (w) => {
  await w.compile(names(300));
  const text = w.texts()[0]; const id = w.ids()[0];
  assert.ok(text.includes(`${COMMAND} ${id} `), "the notice carries the ready command"); assert.match(COMMAND, /^docker exec openbrain-wiki node lib\/release\.mjs$/);
  const a = await w.cmd(id); assert.equal(a.code, 0); assert.match(a.out, new RegExp(`^Noted.*${id}`)); await w.cmd(id);
  assert.equal((await w.compile(names(300))).remove.length, 300);
  assert.equal((await w.cmd(id)).code, 1);
  const r = await w.compile(names(300)); assert.deepEqual(r.remove, [], "U13 the same pages dropped again are a new hold"); assert.equal(w.rows.size, 2);
});

T("U13 a hold that is over by itself: its id is dead, also under a new wrong answer", async (w) => {
  await w.compile(names(1000)); const id = w.ids()[0];
  await w.compile([]); // the list was right again
  assert.equal((await w.cmd(id)).code, 1);
  assert.deepEqual((await w.compile(names(1000))).remove, []); assert.equal(w.rows.size, 2);
});

T("U14 an older notice than the newest: its id is dead and says so", async (w) => {
  await w.compile(names(300)); await w.cmd(w.ids()[0]); await w.g.begin();
  const w2 = world(); await w2.compile(names(300)); await w2.compile(names(1000)); const r = await w2.cmd(w2.ids()[0]);
  assert.equal(r.code, 1); assert.match(r.out, /Nothing was changed/); assert.deepEqual((await w2.compile(names(1000))).remove, []); w2.done();
});

T("U11 a page that any answer has listed since the notice is out of reach of the command", async (w) => {
  await w.compile(names(1000)); // a short answer: x0..x299 are really gone, the other 700 are good
  await w.compile(names(300)); // a right one
  await w.cmd(w.ids()[0]);
  const r = await w.compile(names(1000)); // short again
  assert.deepEqual(r.remove, names(300)); assert.match(r.held, /^700 of/); assert.equal(w.rows.size, 2);
});

T("growth is measured by the NAMES: other pages that take the place of told ones are told (V6)", async (w) => {
  await w.compile(names(500)); await w.compile([...names(200), ...names(300, 5000)]); assert.equal(w.rows.size, 2);
  const w2 = world(); await w2.compile(names(301)); await w2.compile([...names(301), ...names(300, 5000)], { prove: async () => new Set(names(300)) }); // the told ones went on proof in the same run
  assert.equal([...w2.rows.keys()].filter((s) => /held back/.test(s)).length, 2); w2.done();
});

T("a hold of which nothing is left is over, even if others are held for the same reason", async (w) => {
  await w.compile(names(230)); await w.compile(names(30, 1000)); assert.equal(w.rows.size, 1);
  await w.compile(names(30, 2000)); assert.equal(w.rows.size, 2);
});

T("the steps do not touch each other", async (w) => {
  await w.compile(names(300)); await w.compile(names(60), { step: "hubs", label: "notebook hubs", total: 120 });
  assert.deepEqual(w.rows.size, 2); await w.cmd(w.ids()[0]);
  assert.deepEqual((await w.compile(names(60), { step: "hubs", label: "notebook hubs", total: 120 })).remove, []);
  assert.equal((await w.compile(names(300))).remove.length, 300);
});

T("M8 the state cannot be READ at the start: nothing goes, holds and notices work from memory; when it can be read, its notices and counts are taken over, its holds are not trusted", async (w) => {
  w.door = "down"; assert.equal((await w.compile(names(245, 9000))).remove.length, 245); await w.compile(names(300)); const old = JSON.parse(readFileSync(w.state, "utf8")).holds.entity.id;
  w.start(); w.door = "up";
  await w.failing("readFile", async () => {
    assert.deepEqual((await w.compile(names(5), { step: "hubs" })).remove, []); assert.ok(w.g.failed() > 0); assert.match(w.texts().join(), /could not read or write the file/);
    assert.match((await w.cmd(old)).out, /cannot read or write/);
    assert.deepEqual((await w.compile([])).remove, []); // a right answer meanwhile: the old hold's pages were all listed
    assert.deepEqual((await w.compile(names(60), { step: "hubs", label: "notebook hubs", total: 120 })).remove, []); assert.match(w.texts().join(), /60 of 120 notebook hubs/, "told from memory");
  });
  await w.g.tell(); assert.match(w.texts().join(), /300 of 3000/, "the notice that waited in the file is not lost");
  assert.equal((await w.cmd(old)).code, 1, "but its hold is over"); assert.match((await w.compile(names(10, 100))).held, /of which 245 were already used/);
});

T("a notice made before the file could be read is kept when it is read: refused then, told later (T11)", async (w) => {
  w.door = "down"; await w.failing("readFile", () => w.compile(names(300))); w.door = "up"; await w.g.tell(); assert.match(w.texts().join(), /300 of 3000/);
});

T("a release whose save fails still stands when others are held in the same run (T31); an error in one step does not stop the next (T36)", async (w) => {
  await w.compile(names(300)); await w.cmd(w.ids()[0]); w.block(); await w.compile(names(700)); w.unblock();
  await assert.rejects(w.compile(names(700), { step: "hubs", prove: async () => { throw new Error("x"); } })); assert.deepEqual((await w.compile(names(700))).remove, names(300));
});

T("the state cannot be read for a moment and nothing was judged: the hold and its command are as before", async (w) => {
  await w.compile(names(300)); w.start(); await w.failing("readFile", () => w.g.begin()); assert.equal((await w.cmd(w.ids()[0])).code, 0);
});

T("M1 M2 a right answer whose save fails frees its names at once, and a hold it ends is over: no later short answer and no command can take them (r2 test 2, D1)", async (w) => {
  await w.compile(names(900)); assert.equal((await w.cmd(w.ids()[0])).code, 0);
  w.block(); await w.compile(names(200)); assert.ok(w.g.failed() > 0, "the run is not ok"); w.unblock();
  assert.deepEqual((await w.compile(names(900))).remove, names(200), "released are only the 200 that no answer has listed since");
  const w2 = world(); await w2.compile(names(700)); w2.block(); await w2.compile([]); assert.ok(w2.g.failed() > 0, "also with nothing to delete"); w2.unblock();
  assert.match((await w2.cmd(w2.ids()[0])).out, /no clean-up/); assert.deepEqual((await w2.compile(names(700))).remove, []); assert.equal([...w2.rows.keys()].filter((s) => /held back/.test(s)).length, 2, "a new incident, told"); w2.done();
});

T("M3 a hold whose save fails stands and is told from memory, once; its command says that nothing was changed; it works when the disk does", async (w) => {
  w.block(); for (const _ of [1, 2, 3]) await w.compile(names(300)); assert.equal(w.rows.size, 2); const id = w.ids()[0]; assert.match(w.texts()[0], /300 of 3000/);
  const a = await w.cmd(id); assert.equal(a.code, 1); assert.match(a.out, /^Nothing was changed: the wiki cannot read or write/); w.unblock();
  assert.deepEqual((await w.compile(names(300))).remove, [], "a command that was refused is not remembered");
  assert.equal((await w.cmd(id)).code, 0); assert.equal((await w.compile(names(300))).remove.length, 300);
});

T("M5 M6 a large removal is told although the state can no longer be written; what was shown is not sent again (r2 test 2, D3 and D6)", async (w) => {
  await w.g.begin(); assert.equal((await w.g.check({ step: "entity", label: "entity pages", candidates: names(600), total: 3000, prove: ALL })).remove.length, 600); w.block();
  await w.g.tell(); assert.match(w.texts().join(), /removed up to 600 pages/); const n = w.posts;
  for (const _ of [1, 2, 3]) await w.compile([]); assert.ok(w.posts <= n + 1, "at most the notice about the disk comes"); assert.ok(w.g.failed() > 0); w.unblock();
});

T("M7 'Noted' survives a restart", async (w) => {
  await w.compile(names(300)); await w.cmd(w.ids()[0]); w.start(); assert.equal((await w.compile(names(300))).remove.length, 300);
});

T("LIMIT 1 a failed save AND a restart before the next good one: the last save counts", async (w) => {
  await w.compile(names(900)); w.block(); await w.compile(names(200)); w.unblock(); w.start();
  await w.cmd(w.ids()[0]); assert.equal((await w.compile(names(900))).remove.length, 900, "stated in the README");
});

T("U2 a damaged state counts as empty: the hold and its notice are made anew, under a new id", async (w) => {
  await w.compile(names(300)); const old = w.ids()[0]; await w.cmd(old);
  for (const [i, bad] of ["{cut", "", "null", "[]", "{}", '{"holds":{"entity":null},"notices":[],"spent":{}}', '{"holds":{},"notices":[null],"spent":{}}', '{"holds":{},"notices":[],"spent":{"entity":[1]}}'].entries()) {
    writeFileSync(w.state, bad); w.start(); assert.deepEqual((await w.compile(names(300))).remove, [], bad); assert.equal(w.rows.size, i + 2, bad);
  }
  assert.equal(new Set(w.ids()).size, w.rows.size);
});

T("M4 the state cannot be written: nothing goes (ordinary, proven, released, recorded), the failure counts, one notice a day", async (w) => {
  await w.compile(names(300)); await w.cmd(w.ids()[0]); w.block();
  for (let i = 0; i < 3; i++) { assert.deepEqual((await w.compile(names(300))).remove, []); assert.ok(w.g.failed() > 0); }
  assert.deepEqual((await w.compile(names(300), { prove: ALL })).remove, []); assert.deepEqual((await w.compile(names(5), { step: "hubs" })).remove, []);
  assert.equal(await w.g.record(5), false);
  assert.equal(w.rows.size, 2); assert.match(w.texts()[1], /could not read or write the file/);
  assert.deepEqual(Object.keys(w.read().spent), [], "nothing is counted that did not go");
  w.unblock(); assert.equal((await w.compile(names(300))).remove.length, 300, "the release still stands"); assert.equal(w.g.failed(), 0);
  w.block(); await w.compile(names(7)); assert.equal(w.rows.size, 2, "a disk that fails now and then: not a notice each time"); w.clock += DAY; await w.compile(names(7)); assert.equal(w.rows.size, 3, "a day later again"); w.unblock();
}, { clock: true });

T("that notice is kept through refusals too, also when the disk is well again first", async (w) => {
  w.door = "down"; w.block(); await w.compile(names(5)); w.unblock(); await w.compile(names(5)); assert.equal(w.rows.size, 0);
  w.door = "up"; await w.g.tell(); assert.equal(w.rows.size, 1); const n = w.posts; await w.g.tell(); assert.equal(w.posts, n);
});

T("U6 the process dies after the write, before the deletes: a used release is used; the pages are held anew and told again", async (w) => {
  await w.compile(names(300)); await w.cmd(w.ids()[0]);
  await w.g.begin(); await w.g.check({ step: "entity", label: "entity pages", candidates: names(300), total: 3000 }); // and dies
  w.start(); assert.deepEqual((await w.compile(names(300))).remove, []); assert.equal(w.rows.size, 2); assert.equal((await w.cmd(w.ids()[0])).code, 1);
});

T("U7 U8 a notice waits through refusals, lost answers and restarts until the database shows it; it is never rewritten and never a second row", async (w) => {
  for (const door of ["down", "throws", "odd", "down"]) { w.door = door; await w.compile(names(300)).catch(() => {}); }
  assert.equal(w.rows.size, 0); assert.equal(w.read().notices.length, 1, "one waits, not one per compile");
  w.start(); w.door = "answer lost"; await w.g.tell(); assert.equal(w.rows.size, 1); assert.equal(w.read().notices.length, 1);
  const text = w.texts()[0]; assert.equal((await w.cmd(w.ids()[0])).code, 0, "the person can act on it already");
  w.door = "up"; await w.g.tell(); assert.equal(w.read().notices.length, 0); assert.deepEqual(w.texts(), [text]);
  const n = w.posts; await w.g.tell(); assert.equal(w.posts, n);
});

T("a yes that shows another text is no yes", async (w) => {
  w.door = "down"; await w.compile(names(300)); w.rows.set(w.read().notices[0].subject, "an older text"); w.door = "up"; await w.g.tell();
  assert.equal(w.read().notices.length, 1);
});

T("a notice that comes late, after its hold is over, is still true: past tense, and its command changes nothing", async (w) => {
  w.door = "down"; await w.compile(names(300)); await w.compile([]); w.door = "up"; await w.g.tell();
  assert.match(w.texts()[0], /^On \d+ \w+ \d{4} at \d\d:\d\d \S+ the wiki held back a clean-up\. It would have removed 300 of 3000/); assert.equal((await w.cmd(w.ids()[0])).code, 1);
});

T("the first refusal ends the round: a door that is down is not asked for every waiting notice", async (w) => {
  w.door = "down"; await w.compile(names(300)); await w.compile(names(600)); await w.compile(names(900)); w.posts = 0; await w.g.tell(); assert.equal(w.posts, 1);
  w.door = "up"; await w.g.tell(); assert.equal(w.rows.size, 3);
});

T("M9 removals on proof are counted over 24 hours: the steps of a run, two runs, and a removal split by a stop are told as one; 250 is not more than the limit; a day later the count is empty", async (w) => {
  const go = (n, step) => w.g.check({ step, label: "entity pages", candidates: names(n), total: 200, prove: ALL });
  await w.g.begin(); assert.equal((await go(200, "entity")).remove.length, 200); assert.deepEqual(w.read().spent.proven.map((e) => e[1]), [200], "saved before the pages go"); // and stops
  w.start(); await w.g.begin(); assert.equal(w.rows.size, 0); await go(200, "leaves");
  w.look = () => assert.equal(w.read().notices.length, 1, "the notice is in the file before it goes out (T19)"); await w.g.tell(); w.look = null; assert.equal(w.rows.size, 1); assert.match(w.texts()[0], /removed up to 400 pages by itself/);
  await w.g.begin(); assert.equal(await w.g.record(150), true); await w.g.tell(); await w.g.begin(); await w.g.record(100); await w.g.tell(); assert.equal(w.rows.size, 1, "250");
  w.clock += DAY; await w.g.record(240); await w.g.tell(); assert.equal(w.rows.size, 1); await w.g.begin(); await w.g.record(11); await w.g.tell(); assert.equal(w.rows.size, 2);
}, { clock: true });

T("the start of the service and the first compile at once: one row, one post", async (w) => {
  w.door = "down"; await w.compile(names(300)); w.door = "up"; w.posts = 0; w.start();
  await Promise.all([w.g.tell(), w.compile(names(300)), w.g.tell()]); assert.equal(w.posts, 1); assert.equal(w.rows.size, 1);
});

T("R1 the command takes only the id of a standing hold for a number", async (w) => {
  assert.equal((await w.cmd("1226-abcdef")).code, 1, "no state at all"); await w.compile(names(300)); const id = w.ids()[0];
  for (const bad of [undefined, null, "", id.slice(0, -1), `${id}x`, id.toUpperCase() + " ", "entity", "../x", "a b"]) assert.match((await w.cmd(bad)).out, /^Nothing was changed: no clean-up/, String(bad));
  assert.deepEqual((await w.compile(names(300))).remove, []);
});

// release.mjs itself, against a door of the service's shape
const command = (env, id) => new Promise((done) => { const p = spawn(process.execPath, [fileURLToPath(new URL("./release.mjs", import.meta.url)), ...(id ? [id] : [])], { env: { ...process.env, ...env } }); let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("exit", (code) => done({ code, out })); });
T("R2 R3 release.mjs prints the service's own answer; without the service, without the key: nothing was changed; an answer that never came: not known", async (w) => {
  await w.compile(names(300)); const id = w.ids()[0]; let mode = "ok";
  const s = createServer((req, res) => { const u = new URL(req.url, "http://x"); assert.equal(`${req.method} ${u.pathname}`, "POST /sweep-release"); if (mode === "cut") return req.socket.destroy(); if (req.headers["x-brain-key"] !== "k") { res.writeHead(401); return res.end("{}"); } return void w.g.release(u.searchParams.get("id")).then((text) => res.end(JSON.stringify({ text }))); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r)); s.unref(); const env = { PORT: String(s.address().port), MCP_ACCESS_KEY: "k" };
  const no = await command({ ...env, MCP_ACCESS_KEY: "other" }, id); assert.equal(no.code, 1); assert.match(no.out, /^Nothing was changed: the wiki did not take the command \(401\)/);
  mode = "cut"; assert.match((await command(env, id)).out, /it is not known whether/); mode = "ok";
  assert.match((await command(env)).out, /^Nothing was changed/); assert.match((await command(env, `x&id=${id}`)).out, /no clean-up "x&id=/, "the id is escaped (T59)"); assert.match((await command(env, `${id}&x=1`)).out, /^Nothing was changed/); assert.deepEqual((await w.compile(names(300))).remove, []);
  const yes = await command(env, id); assert.equal(yes.code, 0); assert.match(yes.out, new RegExp(`^Noted.*${id}`)); assert.equal((await w.compile(names(300))).remove.length, 300);
  await new Promise((r) => s.close(r)); const off = await command(env, id); assert.equal(off.code, 1); assert.match(off.out, /^Nothing was changed: the wiki is not running/);
});

T("V15 the notice of a hold for a number warns: do nothing if you did not cause it, and good pages go too if the database is still wrong", async (w) => {
  await w.compile(names(300)); assert.match(w.texts()[0], /If you did not cause such a large change, the database probably gave a wrong answer: then do nothing\./); assert.match(w.texts()[0], /If the database is still wrong at that moment, good pages go too\./);
});

T("every notice: one id at the end of the subject, no page name, short enough for the row", async (w) => {
  await w.compile(names(245)); await w.compile(names(300)); await w.compile(names(300), { step: "standing", label: "pages that name sources", distrust: "the database's list of sources lacked sources they name, and asking for those did not show that they are gone" }); await w.g.begin(); await w.g.record(99999); w.block(); await w.g.record(1); w.unblock(); await w.g.tell();
  assert.equal(w.rows.size, 4);
  for (const [s, t] of w.rows) { assert.match(s, / \(\d{4}-[0-9a-f]{6}\)$/); assert.ok(t.length < 1000, `${t.length}`); assert.doesNotMatch(s + t, /\bx\d+\b/); }
});

test("the compile result says what was held back", () => {
  assert.deepEqual(heldMessages([undefined, null]), []);
  assert.deepEqual(heldMessages(["80 of 80 entity pages: why"]), ["a clean-up was held back and not done, 80 of 80 entity pages: why"]);
});

test("the compile's result, cut out of the service and run: a failed save, a failed lookup and a held clean-up each make it not ok, and nothing else does (T51)", () => {
  const ws = readFileSync(new URL("../wiki-service.mjs", import.meta.url), "utf8"), from = ws.indexOf("    const failures = ["), to = "].filter(Boolean);"; assert.ok(from > 0);
  const run = (o) => { const v = { recipeFailed: null, synthFailed: null, heldMessages, sweepEntities: {}, sweepNotebooks: {}, sweepLeaves: {}, standingHeld: null, proofFailures: 0, sweepGuard: { failed: () => 0 }, SWEEP_STATE: STATE_FILE, rowsFailed: false, ...o }; return new Function(...Object.keys(v), `${ws.slice(from, ws.indexOf(to, from) + to.length)} return failures;`)(...Object.values(v)); };
  assert.deepEqual(run({}), []);
  assert.match(run({ sweepGuard: { failed: () => 2 } }).join(), /^the clean-ups could not read or write \.sweep-state\.json/); assert.match(run({ proofFailures: 1 }).join(), /^1 lookup/);
  for (const o of [{ sweepEntities: { held: "x" } }, { sweepNotebooks: { held: "x" } }, { sweepLeaves: { held: "x" } }, { standingHeld: "x" }]) assert.deepEqual(run(o), ["a clean-up was held back and not done, x"]);
});

test("wiring: the privacy paths never import the guard; the compile result carries the held clean-ups; the sweeps use the guard", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const read = (f) => readFileSync(join(here, f), "utf8");
  assert.doesNotMatch(read("hidden-leaves.mjs"), /sweep-guard|ERASED_MAX/, "privacy withdrawals never wait for the guard, nor for a count");
  const ws = read("../wiki-service.mjs");
  assert.match(ws, /\.\.\.heldMessages\(\[sweepEntities\.held, sweepNotebooks\.held, sweepLeaves\.held, standingHeld\]\)/, "a held clean-up fails the compile result");
  assert.match(ws, /forgetNotice: forgetNotification, maxPages: ENV\.WIKI_SWEEP_MAX_PAGES, proveIds,/, "the notice path, the setting and the proof reach the sweeps");
  assert.match(ws, /writePlannedManifest\(sweepEntities\.held && !sweepEntities\.kept \? null : linkData\)/, "no plan from an empty list that was held");
  const sw = read("orphan-sweeps.mjs");
  for (const step of ["entity", "hubs", "leaves"]) assert.match(sw, new RegExp(`guard\\.check\\(\\{\\s*step: "${step}"`), `${step} asks the guard`);
  assert.match(ws, /sweepGuard\.check\(\{ step: "standing"[^;]*distrust: "/, "pages that name a source nobody could prove gone are held, without a command");
  assert.match(ws, /applyProof\(raw, gone\)/, "a source missing from a list is withdrawn only on proof");
  assert.match(ws, /import \* as notifier from "file:\/\/\/recipes\/_shared\/compile-notify\.mjs"/, "the real notify is the one handed to the guard");
  assert.match(ws, /await sweepGuard\.begin\(\)/, "a compile starts by telling what waits");
  assert.match(ws, /await sweepGuard\.tell\(\)[^\n]*\n\s*const failures = \[/, "and tells again before its result is made: a save that fails then belongs to it");
  assert.match(ws, /finally \{\s*if \(lastCompileThrew\) await sweepGuard\.tell\(\)/, "also when it threw");
  assert.match(ws, /url\.pathname === "\/sweep-release"\) \{[^\n]*\n\s*if \(!authed\(req\)\) return send\(res, 401/, "the command's door asks for the key, like the others");
  assert.match(ws, /if \(req\.method === "POST" && url\.pathname === "\/sweep-release"\)/, "POST only (T49)");
  assert.match(ws, /if \(!notifier\.TRUE_MEANS_SHOWN\) \{\s*console\.error\("\[wiki-service\] NOT STARTED: [^"]*Update the checkout[^"]*"\);\s*process\.exit\(1\);/, "it does not start with recipes whose yes means nothing");
  assert.match(read("release.mjs"), /AbortSignal\.timeout\(60_000\)/, "the command does not wait for ever (T57)"); assert.match(read("sweep-guard.mjs"), /writeFile\(tmp, text, \{ flush: true \}\)/, "flushed before the rename (T41)");
  assert.match(ws, /httpServer\.listen\(PORT, \(\) => \{\s*sweepGuard\.tell\(\)/, "so does the start of the service");
  assert.match(ws, /sweepGuard\.record\(mine\.length\)/, "the standing check records what it withdraws on proof first");
  assert.match(ws, /proofFailures \|\| sweepGuard\.failed\(\)\) \{ waiting = Math\.max\(waiting, 1\)/, "a failed lookup or write leaves the compile unfinished, so the watch asks again");
  assert.match(ws, /proofKnown = \(srcList \|\| \[\]\)/, "the control rows are read fresh in every compile");
  assert.match(ws, /fetchActiveThreadSlugs: async \(\) => \(await obFetchAll\("threads\?select=slug&status=eq\.active&slug=not\.is\.null&order=slug\.asc"\)\)/, "the active notebooks are read in pages");
  assert.equal((sw.match(/await rm\(/g) || []).length, 6, "every delete in the sweeps is known: 3 guarded, the retired layers (3)");
});

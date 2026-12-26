// node --test docker/wiki-service/lib/sweep-guard.test.mjs
// rw-wiki-sweep-guard: the verdict, the one state file (NO RECORD, NO DELETE; a notice leaves it only when the database said yes),
// the words of the compile result, and the wiring in wiki-service.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { judge, createSweepGuard, heldMessages, DEFAULT_MAX_PAGES, maxPagesOf, limitOf, STATE_FILE, RELEASE_FILE } from "./sweep-guard.mjs";

test("judge: nothing to delete is never held; an empty basis always is; 10% between the floor of 50 and the cap of 250", () => {
  assert.equal(judge({ count: 0, total: 0, basisEmpty: true }).hold, false);
  assert.equal(judge({ count: 1, total: 1, basisEmpty: true }).why, "empty");
  assert.equal(judge({ count: 20, total: 20, basisEmpty: false }).hold, false, "a small wiki may delete all it has (basis not empty)");
  const at = (total) => limitOf(total);
  assert.deepEqual([at(10), at(200), at(500), at(501), at(1000), at(2500), at(2510), at(60000)], [50, 50, 50, 50, 100, 250, 250, 250]);
  for (const [total, lim] of [[200, 50], [1000, 100], [60000, 250], [14057, 250]]) {
    assert.equal(judge({ count: lim, total, basisEmpty: false }).hold, false, `${lim} of ${total}`);
    const v = judge({ count: lim + 1, total, basisEmpty: false });
    assert.equal(v.hold, true, `${lim + 1} of ${total}`); assert.equal(v.limit, lim);
  }
});

test("the setting is the cap: a whole number above 0, anything else is the default 250", () => {
  assert.equal(DEFAULT_MAX_PAGES, 250);
  assert.equal(maxPagesOf(undefined), 250);
  for (const bad of ["", "0", "-1", "x", "1.5", NaN, null, 0, -3]) assert.equal(maxPagesOf(bad), 250, String(bad));
  assert.equal(maxPagesOf("400"), 400); assert.equal(maxPagesOf(10), 10);
  assert.equal(limitOf(60000, 400), 400); assert.equal(limitOf(60000, 10), 50, "the floor still holds");
});

test("the compile result says what was held back", () => {
  assert.deepEqual(heldMessages([undefined, null]), []);
  const m = heldMessages([{ count: 80, total: 80, label: "entity pages", reason: "the database listed no entity with links" }]);
  assert.equal(m.length, 1); assert.match(m[0], /held back/); assert.match(m[0], /80 of 80 entity pages/); assert.match(m[0], /\.sweep-state\.json/);
});

function guardIn(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-guard-unit-"));
  const sent = [];
  const mk = (more = {}) => createSweepGuard({ dir, notify: async (n) => { sent.push(n); return true; }, forget: () => {}, log: () => {}, ...extra, ...more });
  return { dir, g: mk(), mk, sent, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const names = (n) => Array.from({ length: n }, (_, i) => `x${i}`);
const ARGS = (extra = {}) => ({ step: "entity", label: "entity pages", candidates: names(80), total: 80, basisEmpty: true, reason: "r", ...extra });
const state = (t) => { try { return JSON.parse(readFileSync(join(t.dir, STATE_FILE), "utf8")); } catch { return {}; } };
const ALL = async (n) => new Set(n);

test("NO RECORD, NO DELETE: when the state cannot be written nothing is deleted, the failure is counted, a held notice is sent directly", async () => {
  const t = guardIn(); t.g.beginCompile();
  mkdirSync(join(t.dir, STATE_FILE)); // a directory where the file belongs: every write fails
  const held = await t.g.check(ARGS());
  assert.deepEqual(held.remove, []); assert.ok(held.held); assert.equal(held.failed, true); assert.equal(t.g.failed(), 1);
  assert.equal(t.sent.length, 1, "the hold cannot be written either: told directly in this compile");
  await t.g.check(ARGS()); assert.equal(t.sent.length, 2, "and again in the next");
  const proven = await t.g.check(ARGS({ basisEmpty: false, candidates: names(300), total: 3000, prove: ALL }));
  assert.deepEqual(proven.remove, [], "proven pages too: no record, no delete");
  const ord = await t.g.check(ARGS({ basisEmpty: false, candidates: names(10), total: 3000 }));
  assert.deepEqual(ord.remove, [], "ordinary pages too");
  assert.equal(t.g.failed(), 4);
  assert.equal(await t.g.record(5), false);
  t.done();
});

test("a removal on proof is on disk before anything is deleted; a killed or failed compile after it is still told", async () => {
  const t = guardIn(); t.g.beginCompile();
  const r = await t.g.check(ARGS({ basisEmpty: false, candidates: names(300), total: 3000, prove: ALL }));
  assert.equal(r.remove.length, 300);
  assert.deepEqual(Object.values(state(t).removals).map((x) => x.n), [300], "the record is there when check returns");
  assert.equal(t.sent.length, 0, "nothing told yet: the compile has not ended");
  // the process dies here (no tell): the next process, at its start, tells it
  await t.mk().tell({ final: true });
  assert.equal(t.sent.length, 1); assert.match(t.sent[0].error, /removed 300 pages/); assert.equal(t.sent[0].subject, "wiki pages removed: sources gone");
  assert.deepEqual(state(t), {}, "told and gone");
  t.done();
});

test("a compile that stumbles after the removal: the next compile's start tells it; the end of the compile tells its own; fewer than the limit are not told", async () => {
  const t = guardIn(); t.g.beginCompile();
  await t.g.check(ARGS({ basisEmpty: false, candidates: names(300), total: 3000, prove: ALL }));
  await t.g.tell(); assert.equal(t.sent.length, 0, "not at its own start-of-compile pass: it is still running");
  t.g.beginCompile(); await t.g.tell(); assert.equal(t.sent.length, 1, "the next compile finds the record of the one that never ended");
  t.g.beginCompile();
  await t.g.check(ARGS({ step: "leaves", basisEmpty: false, candidates: names(250), total: 300, prove: ALL }));
  await t.g.tell({ final: true }); assert.equal(t.sent.length, 1, "250 is not more than the limit");
  await t.g.check(ARGS({ basisEmpty: false, candidates: names(150), total: 300, prove: ALL })); // two steps of one compile add up
  await t.g.check(ARGS({ step: "leaves", basisEmpty: false, candidates: names(150), total: 300, prove: ALL }));
  await t.g.tell({ final: true }); assert.equal(t.sent.length, 2); assert.match(t.sent[1].error, /removed 300 pages/);
  t.done();
});

test("the standing check's own record: written first; a failure says so", async () => {
  const t = guardIn(); t.g.beginCompile();
  assert.equal(await t.g.record(400), true);
  await t.g.tell({ final: true }); assert.match(t.sent[0].error, /removed 400 pages/);
  t.done();
});

test("a notice stays until the database said yes: a refusal, a throw, a restart in between change nothing; 'told' is set only by that yes", async () => {
  let answer = "ledger"; const sent = [];
  const t = guardIn({ notify: async (n) => { sent.push(n); if (answer === "throw") throw new Error("down"); return answer; } });
  t.g.beginCompile();
  assert.ok((await t.g.check(ARGS())).held);
  await t.g.tell(); answer = "throw"; await t.g.tell(); answer = false; await t.g.tell();
  assert.equal(sent.length, 3); assert.ok(state(t).pending["held:entity"]); assert.equal(state(t).held.entity.told, undefined, "no 'told' by hope");
  await t.g.check(ARGS()); assert.equal(Object.keys(state(t).pending).length, 1, "one notice waits, not one per compile");
  answer = true;
  const g2 = t.mk({ notify: async (n) => { sent.push(n); return answer; } }); // a restart
  await g2.tell({ final: true });
  assert.equal(sent.length, 4); assert.deepEqual(state(t).pending, {}); assert.ok(state(t).held.entity.told, "told, by the database's yes");
  await g2.check(ARGS()); await g2.tell(); assert.equal(sent.length, 4, "the hold goes on, told once");
  assert.equal(sent[0].latest, true); assert.equal(sent[0].outDir, t.dir);
  t.done();
});

test("while a hold stands and no delivery is confirmed, every compile makes sure a notice waits (also after the state was lost)", async () => {
  const t = guardIn({ notify: async () => false }); t.g.beginCompile();
  await t.g.check(ARGS()); writeFileSync(join(t.dir, STATE_FILE), "{cut off"); // the state is lost
  await t.g.check(ARGS());
  assert.ok(state(t).pending["held:entity"], "the hold is recomputed and its notice is back");
  t.done();
});

test("a damaged state: bad entries are skipped, good ones kept; one that cannot be parsed counts as empty", async () => {
  const t = guardIn(); const good = { subject: "s", error: "e", at: new Date().toISOString() };
  writeFileSync(join(t.dir, STATE_FILE), JSON.stringify({ pending: { a: null, b: good, c: { subject: 3 } }, held: { x: null }, removals: { r: { n: "no" } }, spent: { s: "no" } }));
  await t.g.tell(); assert.equal(t.sent.length, 1, "the good notice goes behind the null one"); assert.deepEqual(state(t), {});
  writeFileSync(join(t.dir, STATE_FILE), "{cut off"); await t.g.tell(); assert.equal(t.sent.length, 1);
  t.done();
});

test("two deliveries at once post once (the start of the service and the first compile)", async () => {
  const t = guardIn({ notify: async (n) => { await new Promise((r) => setTimeout(r, 30)); t.sent.push(n); return true; } });
  await t.g.check(ARGS());
  await Promise.all([t.g.tell({ final: true }), t.g.tell({ final: true })]);
  assert.equal(t.sent.length, 1);
  t.done();
});

test("each step has its own hold and its own notice", async () => {
  const t = guardIn();
  await t.g.check(ARGS()); await t.g.check(ARGS({ step: "hubs", label: "notebook hubs", candidates: names(8), total: 8 }));
  await t.g.tell();
  assert.deepEqual(Object.keys(state(t).held).sort(), ["entity", "hubs"]); assert.equal(t.sent.length, 2);
  t.done();
});

test("entries of the 24-hour count dated in the future are ignored", async () => {
  const t = guardIn({ now: () => 1_000_000_000_000 });
  writeFileSync(join(t.dir, STATE_FILE), JSON.stringify({ spent: { entity: [[1_000_000_000_000 + 400 * 24 * 3600_000, 5000]] } }));
  const r = await t.g.check(ARGS({ basisEmpty: false, candidates: names(40), total: 4000 }));
  assert.equal(r.remove.length, 40); assert.equal(r.held, undefined);
  t.done();
});

const cp = (t) => copyFileSync(join(t.dir, STATE_FILE), join(t.dir, RELEASE_FILE)); // the person's command
const compile = async (t, args) => { t.g.beginCompile(); await t.g.tell(); const r = await t.g.check(args); await t.g.tell({ final: true }); return r; };
const E = (extra = {}) => ARGS({ total: 3000, basisEmpty: false, candidates: names(300), ...extra });

test("D1 A: a told hold of 300, the command, then an EMPTY list holds 3,000: only what was told goes; the new hold is told", async () => {
  const t = guardIn();
  await compile(t, E()); assert.equal(t.sent.length, 1); cp(t);
  const r = await compile(t, E({ candidates: names(3000), basisEmpty: true }));
  assert.equal(r.remove.length, 300, "the 300 the person was told of"); assert.deepEqual(r.remove, names(300)); assert.equal(r.held.count, 2700);
  assert.equal(t.sent.length, 2, "the second hold is told: another reason, and a hold in the compile that used a release");
  const r3 = await compile(t, E({ candidates: names(3000).slice(300), basisEmpty: true }));
  assert.deepEqual(r3.remove, [], "the copy is older than the newest notice: it releases nothing"); assert.equal(t.sent.length, 2, "told once");
  cp(t); // the person read the second notice and runs the command
  assert.equal((await compile(t, E({ candidates: names(3000).slice(300), basisEmpty: true }))).remove.length, 2700);
  t.done();
});

test("D1 B: a release is used and more is held in that compile: told", async () => {
  const t = guardIn();
  await compile(t, E()); cp(t);
  const r = await compile(t, E({ candidates: names(1000) }));
  assert.equal(r.remove.length, 300); assert.equal(r.held.count, 700); assert.equal(t.sent.length, 2); assert.match(t.sent[1].error, /700 of 3000/);
  t.done();
});

test("something held in the compile that used a release is told, even a few pages of the same reason", async () => {
  const t = guardIn({ now: () => 1_000_000_000_000 });
  writeFileSync(join(t.dir, STATE_FILE), JSON.stringify({ spent: { entity: [[1_000_000_000_000 - 60_000, 240]] } })); // 240 of 250 already removed today
  await compile(t, E({ candidates: names(30) })); assert.equal(t.sent.length, 1); cp(t);
  const r = await compile(t, E({ candidates: names(50) }));
  assert.equal(r.remove.length, 30); assert.equal(r.held.count, 20); assert.equal(t.sent.length, 2, "20 more pages, the same reason, but a release was used in that compile");
  t.done();
});

test("a hold that grows by more than the limit, or changes its reason, is told again; a few pages of drift, and the same hold, are not", async () => {
  const t = guardIn();
  await compile(t, E()); assert.equal(t.sent.length, 1);
  for (let i = 0; i < 5; i++) await compile(t, E({ candidates: [...names(300).slice(i * 10), ...names(i * 10, 300 + i * 10)].slice(0, 300) }));
  assert.equal(t.sent.length, 1, "daily drift of a few pages and the same hold, compile after compile: once");
  await compile(t, E({ candidates: names(600) })); assert.equal(t.sent.length, 2, "300 more is more than the limit of 250");
  await compile(t, E({ candidates: names(600), basisEmpty: true })); assert.equal(t.sent.length, 3, "another reason");
  t.done();
});

test("a second notice that waits (the door refuses): the command releases only what the first notice told", async () => {
  let up = true; const t = guardIn({ notify: async () => up });
  await compile(t, E()); cp(t);
  up = false; await compile(t, E({ candidates: names(3000), basisEmpty: true }));
  const pend = state(t).pending["held:entity"]; assert.ok(pend, "the second notice waits");
  up = true;
  const r = await compile(t, E({ candidates: names(3000).slice(300), basisEmpty: true }));
  assert.deepEqual(r.remove, [], "the first notice's pages are already gone; the 2,700 were never told: nothing is released");
  t.done();
});

test("the hold changes between the notice and the command: only the told pages that are still held go; the new ones are judged as usual", async () => {
  const t = guardIn();
  await compile(t, E()); // x0..x299 told
  const drift = [...names(250), ...names(50, 5000)]; // 50 gone back, 50 new
  await compile(t, E({ candidates: drift })); cp(t);
  const r = await compile(t, E({ candidates: drift }));
  assert.deepEqual(r.remove.sort(), [...names(250), ...names(50, 5000)].sort(), "250 told + the 50 new ones, which are within the limit and so ordinary");
  t.done();
});

test("a notice that was delayed tells what it said, not the hold of the day it arrives", async () => {
  let up = false; const t = guardIn({ notify: async () => up });
  await compile(t, E({ basisEmpty: true })); // 300 held, the door is down: the notice waits
  const grown = names(400); // the hold grows by 100 meanwhile: too little for a new notice
  await compile(t, E({ candidates: grown, basisEmpty: true })); assert.equal(Object.keys(state(t).pending).length, 1);
  up = true; await t.g.tell({ final: true }); assert.deepEqual(state(t).held.entity.told.slugs, names(300), "the names of the notice");
  cp(t);
  const r = await compile(t, E({ candidates: grown, basisEmpty: true }));
  assert.equal(r.remove.length, 300, "the 100 new ones were never told and an empty list holds them"); assert.equal(r.held.count, 100);
  t.done();
});

test("the command run twice, or after it was used: the told pages are used up, whatever the file says", async () => {
  const t = guardIn();
  await compile(t, E()); cp(t); cp(t);
  assert.equal((await compile(t, E())).remove.length, 300);
  const again = await compile(t, E({ candidates: names(300), total: 300, basisEmpty: true })); // the same names are dropped again
  assert.deepEqual(again.remove, [], "used once: they are held and told afresh");
  assert.equal(t.sent.length, 2);
  t.done();
});

test("a copy older than the newest notice releases nothing; a copy of nothing told, of another step, or garbage, releases nothing", async () => {
  const t = guardIn();
  await compile(t, E()); cp(t); // copy of notice 1
  await compile(t, E({ candidates: names(300), basisEmpty: true })); // another reason: notice 2
  assert.deepEqual((await compile(t, E({ candidates: names(300), basisEmpty: true }))).remove, []);
  writeFileSync(join(t.dir, RELEASE_FILE), "garbage"); assert.deepEqual((await compile(t, E())).remove, []);
  const t2 = guardIn(); await t2.g.check(E()); cp(t2); // nothing was told yet: the notice only waits
  assert.deepEqual((await t2.g.check(E())).remove, []);
  t.done(); t2.done();
});

test("wiring: the privacy paths never import the guard; the compile result carries the held clean-ups; the sweeps use the guard", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const read = (f) => readFileSync(join(here, f), "utf8");
  assert.doesNotMatch(read("hidden-leaves.mjs"), /sweep-guard/, "privacy withdrawals never wait for the guard");
  const ws = read("../wiki-service.mjs");
  assert.match(ws, /\.\.\.heldMessages\(\[sweepEntities\.held, sweepNotebooks\.held, sweepLeaves\.held, standingHeld\]\)/, "a held clean-up fails the compile result");
  assert.match(ws, /notify, forgetNotice: forgetNotification, maxPages: ENV\.WIKI_SWEEP_MAX_PAGES/, "the notice path and the setting reach the sweeps");
  assert.match(ws, /writePlannedManifest\(sweepEntities\.held\?\.empty \? null : linkData\)/);
  const sw = read("orphan-sweeps.mjs");
  for (const step of ["entity", "hubs", "leaves"]) assert.match(sw, new RegExp(`guard\\.check\\(\\{\\s*step: "${step}"`), `${step} asks the guard`);
  assert.match(ws, /sweepGuard\.check\(\{ step: "standing"/, "pages that name a source nobody could prove gone are held by the same guard");
  assert.match(ws, /applyProof\(raw, gone\)/, "a source missing from a list is withdrawn only on proof");
  assert.match(ws, /alwaysHold: true \}\);/, "pages naming an unproven source are held");
  assert.match(ws, /import \{[^}]*notify[^}]*\} from "file:\/\/\/recipes\/_shared\/compile-notify\.mjs"/, "the real notify (its answer true or \"ledger\") is the one handed to the guard");
  assert.equal((ws.match(/notify\(/g) || []).length, 1, "one other caller of notify in the service (the five-failures notice, not this item); the guard's own is its delivery");
  assert.match(ws, /sweepGuard\.beginCompile\(\);[\s\S]{0,120}sweepGuard\.tell\(\)/, "a compile starts by telling what waits and what a compile that never ended removed");
  assert.match(ws, /finally \{\s*await sweepGuard\.tell\(\{ final: true \}\)/, "and ends by telling its own removals, whatever happened in it");
  assert.match(ws, /httpServer\.listen\(PORT, \(\) => \{\s*sweepGuard\.tell\(\{ final: true \}\)/, "so does the start of the service");
  assert.match(ws, /sweepGuard\.record\(mine\.length\)/, "the standing check records what it withdraws on proof first");
  assert.match(ws, /proofFailures \|\| sweepGuard\.failed\(\)\) \{ waiting = Math\.max\(waiting, 1\)/, "a failed lookup or write leaves the compile unfinished, so the watch asks again");
  assert.doesNotMatch(ws, /provenPages|noteProven/, "no number in memory");
  assert.match(ws, /proofKnown = \(srcList \|\| \[\]\)/, "the control rows are read fresh in every compile");
  assert.doesNotMatch(ws, /sharedThoughts/, "thoughts have no proof");
  assert.match(ws, /maxPages: ENV\.WIKI_SWEEP_MAX_PAGES, proveIds,/, "the proof reaches the sweeps");
  assert.match(ws, /fetchActiveThreadSlugs: async \(\) => \(await obFetchAll\("threads\?select=slug&status=eq\.active&slug=not\.is\.null&order=slug\.asc"\)\)/, "the active notebooks are read in pages");
  assert.doesNotMatch(read("hidden-leaves.mjs"), /ERASED_MAX/, "no count limit on withdrawals of proven pages");
  assert.equal((sw.match(/await rm\(/g) || []).length, 6, "every delete in the sweeps is known: 3 guarded, the retired layers (3)");
});

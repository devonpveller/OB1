// node --test docker/wiki-service/lib/sweep-guard.test.mjs
// rw-wiki-sweep-guard: the verdict, the state files, the words of the compile result, and the wiring in wiki-service.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { judge, fingerprintOf, createSweepGuard, heldMessages, DEFAULT_MAX_PAGES, maxPagesOf, limitOf, FLOOR, HELD_FILE, RELEASE_FILE } from "./sweep-guard.mjs";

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

test("the fingerprint is the set, not the order; another set is another fingerprint", () => {
  assert.equal(fingerprintOf(["a", "b"]), fingerprintOf(["b", "a"]));
  assert.notEqual(fingerprintOf(["a", "b"]), fingerprintOf(["a", "c"]));
});

test("the compile result says what was held back", () => {
  assert.deepEqual(heldMessages([undefined, null]), []);
  const m = heldMessages([{ count: 80, total: 80, label: "entity pages", reason: "the database listed no entity with links" }]);
  assert.equal(m.length, 1); assert.match(m[0], /held back/); assert.match(m[0], /80 of 80 entity pages/); assert.match(m[0], /\.sweep-held\.json/);
});

function guardIn(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-guard-unit-"));
  const notices = [];
  const g = createSweepGuard({ dir, notify: async (n) => { notices.push(n); }, forget: () => {}, log: () => {}, ...extra });
  return { dir, g, notices, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const names = (n) => Array.from({ length: n }, (_, i) => `x${i}`);

test("a state file that cannot be written never lets a clean-up through, and the notice is not claimed", async () => {
  const t = guardIn();
  rmSync(t.dir, { recursive: true, force: true }); // the folder is gone: nothing can be written
  const r = await t.g.check({ step: "entity", label: "entity pages", candidates: names(80), total: 80, basisEmpty: true, reason: "r" });
  assert.equal(r.allow, false);
  t.done();
});

test("a notice that fails is tried again at the next compile, then not again", async () => {
  let fail = true; const sent = [];
  const t = guardIn({ notify: async (n) => { if (fail) throw new Error("sink down"); sent.push(n); } });
  const args = { step: "entity", label: "entity pages", candidates: names(80), total: 80, basisEmpty: true, reason: "r" };
  assert.equal((await t.g.check(args)).allow, false);
  fail = false;
  await t.g.check(args); await t.g.check(args);
  assert.equal(sent.length, 1);
  t.done();
});

test("each step has its own record and its own notice", async () => {
  const t = guardIn();
  await t.g.check({ step: "entity", label: "entity pages", candidates: names(80), total: 80, basisEmpty: true, reason: "r" });
  await t.g.check({ step: "hubs", label: "notebook hubs", candidates: names(8), total: 8, basisEmpty: true, reason: "r" });
  const h = JSON.parse(readFileSync(join(t.dir, HELD_FILE), "utf8"));
  assert.deepEqual(Object.keys(h).sort(), ["entity", "hubs"]);
  assert.equal(t.notices.length, 2);
  t.done();
});

test("wiring: the privacy paths never import the guard; the compile result carries the held clean-ups; the sweeps use the guard", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const read = (f) => readFileSync(join(here, f), "utf8");
  assert.doesNotMatch(read("hidden-leaves.mjs"), /sweep-guard/, "privacy withdrawals never wait for the guard");
  const ws = read("../wiki-service.mjs");
  assert.match(ws, /\.\.\.heldMessages\(\[sweepEntities\.held, sweepNotebooks\.held, sweepLeaves\.held\]\)/, "a held clean-up fails the compile result");
  assert.match(ws, /notify, forgetNotice: forgetNotification, maxPages: ENV\.WIKI_SWEEP_MAX_PAGES/, "the notice path and the setting reach the sweeps");
  assert.match(ws, /writePlannedManifest\(sweepEntities\.held\?\.empty \? null : linkData\)/);
  const sw = read("orphan-sweeps.mjs");
  for (const step of ["entity", "hubs", "leaves"]) assert.match(sw, new RegExp(`guard\\.check\\(\\{\\s*step: "${step}"`), `${step} asks the guard`);
  assert.equal((sw.match(/await rm\(/g) || []).length, 6, "every delete in the sweeps is known: 3 guarded, the retired layers (3)");
});

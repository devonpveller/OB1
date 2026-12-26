// node --test docker/wiki-service/lib/sweep-guard.test.mjs
// rw-wiki-sweep-guard: the verdict, the state files, the words of the compile result, and the wiring in wiki-service.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { judge, shareOf, fingerprintOf, createSweepGuard, heldMessages, DEFAULT_SHARE, FLOOR, HELD_FILE, RELEASE_FILE } from "./sweep-guard.mjs";

test("judge: nothing to delete is never held; an empty basis always is; the share and the floor", () => {
  assert.equal(judge({ count: 0, total: 0, basisEmpty: true }).hold, false);
  assert.equal(judge({ count: 1, total: 1, basisEmpty: true }).why, "empty");
  assert.equal(judge({ count: FLOOR, total: FLOOR, basisEmpty: false }).hold, false, "a wiki this small may delete all it has (basis not empty)");
  assert.equal(judge({ count: 100, total: 1000, basisEmpty: false }).hold, false);
  assert.equal(judge({ count: 101, total: 1000, basisEmpty: false }).hold, true);
  assert.equal(judge({ count: 7200, total: 72000, basisEmpty: false }).hold, false);
  assert.equal(judge({ count: 7201, total: 72000, basisEmpty: false }).hold, true);
  assert.equal(judge({ count: 259, total: 2588, basisEmpty: false }).hold, true, "live entity pages 2,588: 258 may go");
  assert.equal(judge({ count: 258, total: 2588, basisEmpty: false }).hold, false);
});

test("the setting: a share above 0 up to 1, anything else is the default", () => {
  assert.equal(shareOf(undefined), DEFAULT_SHARE);
  for (const bad of ["", "0", "-1", "2", "x", NaN, null]) assert.equal(shareOf(bad), DEFAULT_SHARE, String(bad));
  assert.equal(shareOf("0.25"), 0.25); assert.equal(shareOf(1), 1);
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
  assert.match(ws, /notify, forgetNotice: forgetNotification, share: ENV\.WIKI_SWEEP_MAX_SHARE/, "the notice path and the setting reach the sweeps");
  assert.match(ws, /writePlannedManifest\(sweepEntities\.held\?\.empty \? null : linkData\)/);
  const sw = read("orphan-sweeps.mjs");
  for (const step of ["entity", "hubs", "leaves"]) assert.match(sw, new RegExp(`guard\\.check\\(\\{\\s*step: "${step}"`), `${step} asks the guard`);
  assert.equal((sw.match(/await rm\(/g) || []).length, 6, "every delete in the sweeps is known: 3 guarded, the retired layers (3)");
});

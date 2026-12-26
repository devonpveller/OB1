// node --test docker/wiki-service/lib/sweep-guard.test.mjs
// rw-wiki-sweep-guard: the verdict, the state files, the words of the compile result, and the wiring in wiki-service.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { judge, createSweepGuard, heldMessages, DEFAULT_MAX_PAGES, maxPagesOf, limitOf, FLOOR, HELD_FILE, RELEASE_FILE, OUTBOX_FILE } from "./sweep-guard.mjs";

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
  assert.equal(m.length, 1); assert.match(m[0], /held back/); assert.match(m[0], /80 of 80 entity pages/); assert.match(m[0], /\.sweep-held\.json/);
});

function guardIn(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-guard-unit-"));
  const notices = [];
  const g = createSweepGuard({ dir, notify: async (n) => { notices.push(n); return true; }, forget: () => {}, log: () => {}, ...extra });
  return { dir, g, notices, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const names = (n) => Array.from({ length: n }, (_, i) => `x${i}`);

test("a state file that cannot be written never lets a clean-up through, and the notice is not claimed", async () => {
  const t = guardIn();
  rmSync(t.dir, { recursive: true, force: true }); // the folder is gone: nothing can be written
  const r = await t.g.check({ step: "entity", label: "entity pages", candidates: names(80), total: 80, basisEmpty: true, reason: "r" });
  assert.equal(r.held?.step, "entity"); assert.deepEqual(r.remove, []);
  t.done();
});

test("the outbox: a notice stays until the database took it; a refusal, a throw and a restart in between change nothing", async () => {
  const sent = []; let answer = "ledger";
  const t = guardIn({ notify: async (n) => { sent.push(n); if (answer === "throw") throw new Error("sink down"); return answer; } });
  const args = { step: "entity", label: "entity pages", candidates: names(80), total: 80, basisEmpty: true, reason: "r" };
  assert.ok((await t.g.check(args)).held);
  await t.g.deliver(); answer = "throw"; await t.g.deliver(); answer = false; await t.g.deliver();
  assert.equal(sent.length, 3); assert.ok(existsSync(join(t.dir, OUTBOX_FILE)), "still waiting");
  answer = true;
  const g2 = createSweepGuard({ dir: t.dir, notify: async (n) => { sent.push(n); return answer; }, forget: () => {}, log: () => {} }); // a restart
  await g2.check(args); await g2.deliver(); await g2.deliver();
  assert.equal(sent.length, 4, "taken once, then nothing waits");
  assert.equal(sent[0].latest, true, "the row shows the newest incident"); assert.equal(sent[0].outDir, t.dir, "the ledger file goes to the wiki folder");
  assert.equal(existsSync(join(t.dir, OUTBOX_FILE)), false);
  t.done();
});

test("the outbox: a notice that waited tells the date of its event, with the numbers of that event", async () => {
  let t0 = Date.parse("2026-12-20T10:00:00Z"); const sent = [];
  const t = guardIn({ now: () => t0, notify: async (n) => { sent.push(n); return true; } });
  await t.g.check({ step: "entity", label: "entity pages", candidates: names(80), total: 80, basisEmpty: true, reason: "r" });
  t0 += 5 * 24 * 3600_000; // five days later, the numbers have moved on
  await t.g.check({ step: "entity", label: "entity pages", candidates: names(90), total: 90, basisEmpty: true, reason: "r" });
  await t.g.deliver();
  assert.equal(sent.length, 1); assert.match(sent[0].error, /80 of 80/); assert.match(sent[0].error, /event of 2026-12-20/);
  t.done();
});

test("the outbox: one notice for many pages removed on proof, again for the next such compile, none for fewer", async () => {
  const sent = [];
  const t = guardIn({ notify: async (n) => { sent.push(n); return true; } });
  assert.equal(await t.g.noteProven(250), false); await t.g.deliver(); assert.equal(sent.length, 0);
  await t.g.noteProven(300); await t.g.deliver(); await t.g.noteProven(301); await t.g.deliver();
  assert.equal(sent.length, 2); assert.match(sent[0].error, /removed 300 pages/); assert.equal(sent[0].subject, "wiki pages removed: sources gone");
  t.done();
});

test("each step has its own record and its own notice", async () => {
  const t = guardIn();
  await t.g.check({ step: "entity", label: "entity pages", candidates: names(80), total: 80, basisEmpty: true, reason: "r" });
  await t.g.check({ step: "hubs", label: "notebook hubs", candidates: names(8), total: 8, basisEmpty: true, reason: "r" });
  await t.g.deliver();
  const h = JSON.parse(readFileSync(join(t.dir, HELD_FILE), "utf8"));
  assert.deepEqual(Object.keys(h).sort(), ["entity", "hubs"]);
  assert.equal(t.notices.length, 2);
  t.done();
});

test("entries of the 24-hour count dated in the future are ignored", async () => {
  const t = guardIn({ now: () => 1_000_000_000_000 });
  writeFileSync(join(t.dir, ".sweep-spent.json"), JSON.stringify({ entity: [[1_000_000_000_000 + 400 * 24 * 3600_000, 5000]] }));
  const r = await t.g.check({ step: "entity", label: "entity pages", candidates: names(40), total: 4000, basisEmpty: false });
  assert.equal(r.remove.length, 40); assert.equal(r.held, undefined);
  t.done();
});

test("one release serves the steps that run after it in the same compile (what it takes with it is approved)", async () => {
  const t = guardIn(); const A = { step: "entity", label: "entity pages", candidates: names(400), total: 4000, basisEmpty: false };
  const B = { step: "leaves", label: "source pages", candidates: names(600), total: 4000, basisEmpty: false };
  t.g.beginCompile();
  assert.ok((await t.g.check(A)).held); assert.ok((await t.g.check(B)).held);
  writeFileSync(join(t.dir, ".sweep-release.json"), JSON.stringify({ entity: JSON.parse(readFileSync(join(t.dir, HELD_FILE), "utf8")).entity }));
  t.g.beginCompile();
  assert.equal((await t.g.check(A)).remove.length, 400);
  assert.equal((await t.g.check(B)).remove.length, 600, "no second release");
  t.g.beginCompile();
  assert.ok((await t.g.check({ ...B, candidates: names(700).map((n) => `y${n}`) })).held, "the next compile is limited again");
  t.done();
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
  assert.equal((ws.match(/notify\(/g) || []).length, 1, "one other caller of notify in the service (the five-failures notice, not this item); the guard's own is its outbox");
  assert.match(ws, /sweepGuard\.beginCompile\(\);[\s\S]{0,120}sweepGuard\.deliver\(\)/, "a compile starts by delivering what waits");
  assert.match(ws, /httpServer\.listen\(PORT, \(\) => \{\s*sweepGuard\.deliver\(\)/, "so does the start of the service");
  assert.match(ws, /proofFailures &&/, "a failed lookup is in the compile result");
  assert.match(ws, /if \(proofFailures\) \{ waiting = Math\.max\(waiting, 1\)/, "and leaves the compile unfinished, so the watch asks again");
  assert.match(ws, /out\.has\(e\.slug\)\)\.length/, "the number of pages removed on proof is what was really withdrawn");
  assert.match(ws, /proofKnown = \(srcList \|\| \[\]\)/, "the control rows are read fresh in every compile");
  assert.doesNotMatch(ws, /sharedThoughts/, "thoughts have no proof");
  assert.match(ws, /sweepGuard\.noteProven\(provenPages\)/, "one notice for many pages removed on proof");
  assert.match(ws, /maxPages: ENV\.WIKI_SWEEP_MAX_PAGES, proveIds,/, "the proof reaches the sweeps");
  assert.match(ws, /fetchActiveThreadSlugs: async \(\) => \(await obFetchAll\("threads\?select=slug&status=eq\.active&slug=not\.is\.null&order=slug\.asc"\)\)/, "the active notebooks are read in pages");
  assert.doesNotMatch(read("hidden-leaves.mjs"), /ERASED_MAX/, "no count limit on withdrawals of proven pages");
  assert.equal((sw.match(/await rm\(/g) || []).length, 6, "every delete in the sweeps is known: 3 guarded, the retired layers (3)");
});

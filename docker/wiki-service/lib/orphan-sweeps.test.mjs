// node --test docker/wiki-service/lib/orphan-sweeps.test.mjs
// rw-wiki-sweep-guard: the compile's bulk clean-ups (entity pages, notebook hubs, leaves) against answers that are empty, partial
// or failed. The sweeps are the real ones (orphan-sweeps.mjs) on a real folder; the database, the row deletes and the notices
// are fakes. A wrong answer must not delete pages; an ordinary clean-up must; privacy withdrawals never wait for any limit.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOrphanSweeps } from "./orphan-sweeps.mjs";
import { sweepHiddenSourceLeaves, withdrawSlugPages } from "./hidden-leaves.mjs";

const slugify = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-");
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NONE = () => ({ entities: [], counts: new Map() });

function world({ maxPages, threads = [], pending = [], proveIds, now, notifyFn } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-guard-"));
  const out = join(dir, "content");
  mkdirSync(out, { recursive: true });
  const w = { dir, out, rowsDeleted: [], rowsUnder: [], notices: [], forgotten: [], threads, pending, logs: [] };
  w.deps = () => ({
    outDir: out, notesDir: join(dir, "notes"), minLinked: "1", slugifyEntity: slugify,
    fetchActiveThreadSlugs: async () => w.threads,
    deleteWikiPages: async (s) => { w.rowsDeleted.push(...s); return true; },
    deleteWikiPagesUnder: async (p) => { w.rowsUnder.push(...p); return 0; },
    pendingWithdrawnPages: async () => w.pending,
    notify: async (n) => { w.notices.push(n); return notifyFn ? notifyFn(n) : true; },
    proveIds, now,
    forgetNotice: (k) => { w.forgotten.push(k); },
    maxPages, log: (m) => w.logs.push(String(m)), error: (m) => w.logs.push(String(m)),
  });
  w.build = () => createOrphanSweeps(w.deps());
  w.page = (type, name, text = "# page\n") => { mkdirSync(join(out, type), { recursive: true }); writeFileSync(join(out, type, `${slugify(name)}.md`), text); };
  w.pages = (type, n, prefix = "e") => { for (let i = 0; i < n; i++) w.page(type, `${prefix}${i}`); };
  w.exists = (type, name) => existsSync(join(out, type, `${slugify(name)}.md`));
  w.count = (type) => { try { return readdirSync(join(out, type)).length; } catch { return 0; } };
  w.done = () => rmSync(dir, { recursive: true, force: true });
  return w;
}
// n entities of one type, ids 1..n, each linked once, named e0..e(n-1)
const link = (n, { linked = n, type = "person", prefix = "e" } = {}) => ({
  entities: Array.from({ length: n }, (_, i) => ({ id: i + 1, canonical_name: `${prefix}${i}`, entity_type: type, metadata: null })),
  counts: new Map(Array.from({ length: linked }, (_, i) => [i + 1, 1])),
});
const state = (w) => { try { return JSON.parse(readFileSync(join(w.out, ".sweep-state.json"), "utf8")); } catch { return {}; } };
// the person's command (release.mjs), for every hold for a number that stands
const release = async (w) => { for (const [k, h] of Object.entries(state(w).holds || {})) if (!k.endsWith("?")) assert.match(await w.build().guard.release(h.id), /^Noted/); }; // a new process: the note is in the file

test("an empty entity list while entity pages exist deletes nothing, is held, and is noticed once", async () => {
  const w = world(); w.pages("person", 40);
  const s = w.build();
  const r = await s.sweepOrphanEntityPages(NONE());
  assert.equal(r.deleted, 0);
  assert.equal(w.count("person"), 40);
  assert.deepEqual(w.rowsDeleted, []);
  assert.equal(r.held, "40 of 40 entity pages: the database listed no entity with links");
  await s.guard.tell();
  assert.equal(w.notices.length, 1);
  await s.sweepOrphanEntityPages(NONE()); // the next compile
  await s.guard.tell();
  assert.equal(w.notices.length, 1, "one notice, not one per compile");
  assert.equal(w.count("person"), 40);
  w.done();
});

test("entities listed but both link lists empty: nothing is deleted", async () => {
  const w = world(); w.pages("person", 40);
  const r = await w.build().sweepOrphanEntityPages(link(40, { linked: 0 }));
  assert.equal(r.deleted, 0); assert.equal(w.count("person"), 40); assert.ok(r.held); assert.deepEqual(w.rowsDeleted, []);
  w.done();
});

test("a small wiki whose answer is empty is held too (an empty answer is never trusted); a null answer still skips", async () => {
  const w = world(); w.pages("person", 3);
  const r = await w.build().sweepOrphanEntityPages(NONE());
  assert.equal(w.count("person"), 3); assert.ok(r.held);
  const n = await w.build().sweepOrphanEntityPages(null);
  assert.equal(n.error, true); assert.equal(w.count("person"), 3);
  w.done();
});

test("ordinary clean-up is unchanged: a deleted, a merged and a renamed entity lose page and row at the next compile", async () => {
  const w = world(); w.pages("person", 60);
  w.page("org", "old-name"); w.page("org", "merged-away");
  const data = link(60); // e0..e59 stay
  data.entities.push({ id: 100, canonical_name: "new name", entity_type: "org", metadata: null }); data.counts.set(100, 2); // renamed
  const r = await w.build().sweepOrphanEntityPages(data);
  assert.equal(r.deleted, 2); assert.equal(r.held, undefined);
  assert.equal(w.exists("org", "old-name"), false); assert.equal(w.exists("org", "merged-away"), false); assert.equal(w.count("person"), 60);
  assert.deepEqual(w.rowsDeleted.sort(), ["content/org/merged-away", "content/org/old-name"]);
  assert.equal(w.notices.length, 0);
  w.done();
});

test("the limit: 10% of a middle-sized wiki, the cap of 250 on a big one, 50 on a small one; each at its border", async () => {
  const run = async (pages, linked, opts) => { const w = world(opts); w.pages("person", pages); const r = await w.build().sweepOrphanEntityPages(link(pages, { linked })); const o = { deleted: r.deleted, held: r.held, left: w.count("person"), n: Number(/^\d+/.exec(r.held || "")) }; w.done(); return o; };
  // 1000 pages: 10% = 100 (below the cap)
  assert.equal((await run(1000, 900)).deleted, 100);
  assert.equal((await run(1000, 899)).n, 101);
  // 5000 pages: 10% = 500, the cap of 250 is the limit
  assert.equal((await run(5000, 4750)).deleted, 250);
  const over = await run(5000, 4749);
  assert.equal(over.deleted, 0); assert.equal(over.left, 5000); assert.equal(over.n, 251); assert.match(over.held, /more than the 250/);
  // 200 pages: 10% = 20, the floor of 50 is the limit
  assert.equal((await run(200, 150)).deleted, 50);
  assert.equal((await run(200, 149)).n, 51);
  // a small wiki deletes the few pages it has when the answer is not empty
  assert.equal((await run(20, 8)).deleted, 12);
});

test("the one setting is the cap; an invalid, zero or negative one is the default of 250", async () => {
  const run = async (opts) => { const w = world(opts); w.pages("person", 5000); const r = await w.build().sweepOrphanEntityPages(link(5000, { linked: 4600 })); w.done(); return r.deleted; }; // 400 candidates
  assert.equal(await run({ maxPages: 400 }), 400);
  assert.equal(await run({ maxPages: "399" }), 0);
  assert.equal(await run({ maxPages: "nonsense" }), 0, "an unreadable setting is the default"); // the other bad values: sweep-guard.test.mjs
});

test("first compile on an empty vault, and a compile with nothing to remove: no hold, no notice, no state file", async () => {
  const w = world();
  const r = await w.build().sweepOrphanEntityPages(NONE());
  assert.deepEqual([r.deleted, r.held], [0, undefined]);
  w.pages("person", 5);
  const r2 = await w.build().sweepOrphanEntityPages(link(5));
  assert.equal(r2.held, undefined); assert.equal(w.notices.length, 0); assert.deepEqual(state(w), {});
  w.done();
});

test("when the answer is right again the hold ends: the record goes and the next hold is noticed again", async () => {
  const w = world(); w.pages("person", 40);
  const s = w.build();
  await s.sweepOrphanEntityPages(NONE());
  assert.equal(Object.keys(state(w).holds).length, 1);
  await s.sweepOrphanEntityPages(link(40));
  assert.deepEqual(state(w).holds, {});
  await s.guard.tell();
  assert.equal(w.notices.length, 1, "the notice of the first hold still goes out: the event happened");
  await s.sweepOrphanEntityPages(NONE()); await s.guard.tell();
  assert.equal(w.notices.length, 2, "a new hold after the end of the first is noticed again");
  w.done();
});

test("the person's command lets a held clean-up of each kind through, once: file and row; a later one is held again; a restart changes nothing", async () => {
  const w = world(); w.pages("person", 200);
  assert.equal((await w.build().sweepOrphanEntityPages(link(200, { linked: 100 }))).deleted, 0);
  await release(w); w.page("person", "dropped-since");
  const r = await w.build().sweepOrphanEntityPages(link(200, { linked: 100 }));
  assert.equal(r.deleted, 101, "the 100 named and one more, within the limit"); assert.equal(w.rowsDeleted.length, 101); assert.equal(r.held, undefined);
  for (let i = 100; i < 200; i++) w.page("person", `e${i}`);
  assert.equal((await w.build().sweepOrphanEntityPages(link(200, { linked: 100 }))).deleted, 0);
  leaves(w, { sources: 100 }); w.page("person", "citing", `[[content/source/${uuid(1)}]]`);
  await w.build().sweepOrphanLeafPages(); await release(w); assert.equal((await w.build().sweepOrphanLeafPages()).deleted, 99);
  w.threads = ["nb0"]; hubs(w, Array.from({ length: 80 }, (_, i) => `nb${i}`));
  await w.build().sweepOrphanNotebookPages(); await release(w); assert.equal((await w.build().sweepOrphanNotebookPages()).deleted, 79);
  w.done();
});

function hubs(w, names) {
  for (const n of names) { mkdirSync(join(w.out, "notebooks", n), { recursive: true }); writeFileSync(join(w.out, "notebooks", n, `${n}.md`), "hub"); }
}

test("notebook hubs: an empty list of active notebooks while hubs exist deletes none of them; the retired layers still go", async () => {
  const w = world({ threads: [] });
  hubs(w, Array.from({ length: 12 }, (_, i) => `nb${i}`));
  mkdirSync(join(w.out, "topic")); writeFileSync(join(w.out, "topic", "t.md"), "old");
  const r = await w.build().sweepOrphanNotebookPages();
  assert.equal(readdirSync(join(w.out, "notebooks")).length, 12);
  assert.ok(existsSync(join(w.out, "notebooks", "nb3", "nb3.md")));
  assert.equal(r.held, "12 of 12 notebook hubs: the database listed no active notebook");
  assert.equal(existsSync(join(w.out, "topic")), false, "a retired layer is retired whatever the database says");
  assert.deepEqual(w.rowsDeleted, []);
  w.done();
});

test("notebook hubs: a gone notebook's hub and row go, as before; AI notes beside it stay", async () => {
  const w = world({ threads: ["keep"] });
  hubs(w, ["keep", "gone"]);
  writeFileSync(join(w.out, "notebooks", "gone", "note.md"), "ai note");
  const r = await w.build().sweepOrphanNotebookPages();
  assert.equal(r.held, undefined);
  assert.equal(existsSync(join(w.out, "notebooks", "gone", "gone.md")), false); assert.ok(existsSync(join(w.out, "notebooks", "gone", "note.md")));
  assert.ok(existsSync(join(w.out, "notebooks", "keep", "keep.md")));
  assert.deepEqual(w.rowsDeleted, ["content/notebooks/gone/gone"]);
  w.done();
});

test("a failed read of the notebooks leaves the hubs alone, as before", async () => {
  const w = world(); hubs(w, ["a"]);
  const s = createOrphanSweeps({ ...w.deps(), fetchActiveThreadSlugs: async () => { throw new Error("503"); } });
  const r = await s.sweepOrphanNotebookPages();
  assert.equal(r.error, true); assert.ok(existsSync(join(w.out, "notebooks", "a", "a.md"))); w.done();
});

function leaves(w, { thoughts = 0, sources = 0 }) {
  mkdirSync(join(w.out, "thought"), { recursive: true }); mkdirSync(join(w.out, "source"), { recursive: true });
  for (let i = 0; i < thoughts; i++) writeFileSync(join(w.out, "thought", `${i + 1}.md`), "leaf");
  for (let i = 0; i < sources; i++) writeFileSync(join(w.out, "source", `${uuid(i + 1)}.md`), "leaf");
}
const cites = (w, ids) => { w.page("person", "citing", ids.map((i) => `[[content/thought/${i}]]`).join(" ")); };

test("leaves: no page cites any leaf (pages unreadable or gone) while leaves exist: none is deleted", async () => {
  const w = world(); leaves(w, { thoughts: 10, sources: 10 });
  const r = await w.build().sweepOrphanLeafPages();
  assert.equal(w.count("source"), 10); assert.equal(r.held, "10 of 10 source pages: no page of the wiki names a source");
  assert.equal(w.count("thought"), 0, "thought leaves have no proof and go as on the base, outside the guard");
  assert.equal(w.rowsDeleted.length, 10);
  w.done();
});

test("leaves: an uncited leaf goes with its row, a cited one stays (ordinary clean-up)", async () => {
  const w = world(); leaves(w, { thoughts: 5 }); cites(w, [1, 2, 3, 4]);
  const r = await w.build().sweepOrphanLeafPages();
  assert.equal(r.deleted, 1); assert.deepEqual(w.rowsDeleted, ["content/thought/5"]); assert.equal(r.held, undefined);
  w.done();
});

test("leaves: more than the limit is held even when pages cite some", async () => {
  const w = world(); leaves(w, { sources: 600 }); w.page("person", "citing", Array.from({ length: 300 }, (_, i) => `[[content/source/${uuid(i + 1)}]]`).join(" "));
  const r = await w.build().sweepOrphanLeafPages();
  assert.equal(r.deleted, 0); assert.match(r.held, /^300 of 600 source pages/); assert.equal(w.count("source"), 600);
  w.done();
});

test("a leaf the ledger keeps for a withdrawn hub stays (unchanged)", async () => {
  const w = world({ pending: [{ slug: "content/notebooks/x/x", leaves: [uuid(1)] }] }); leaves(w, { thoughts: 3, sources: 2 }); cites(w, [1, 2, 3]);
  const r = await w.build().sweepOrphanLeafPages();
  assert.equal(r.deleted, 1); assert.ok(existsSync(join(w.out, "source", `${uuid(1)}.md`))); w.done();
});

test("privacy goes first: withdrawing the pages of hidden sources is never held, whatever their number", async () => {
  const w = world(); leaves(w, { sources: 400 });
  const hidden = new Set(Array.from({ length: 400 }, (_, i) => uuid(i + 1)));
  const removed = [];
  const r = await sweepHiddenSourceLeaves({
    sourceDir: join(w.out, "source"), fetchHiddenIds: async (ids) => ids.filter((i) => hidden.has(i)),
    remove: async (p) => { rmSync(p); }, deleteRows: async (s) => { removed.push(...s); },
  });
  assert.equal(r.deleted, 400); assert.equal(w.count("source"), 0); assert.equal(removed.length, 400);
  const slugs = Array.from({ length: 300 }, (_, i) => `content/person/p${i}`);
  const rows = [];
  await withdrawSlugPages({ slugs, vaultRoot: w.dir, remove: async () => {}, deleteRows: async (s) => { rows.push(...s); } });
  assert.equal(rows.length, 300);
  w.done();
});

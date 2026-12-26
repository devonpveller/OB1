// node --test docker/wiki-service/lib/orphan-sweeps.test.mjs
// rw-wiki-sweep-guard: the compile's bulk clean-ups (entity pages, notebook hubs, leaves) against answers that are empty, partial
// or failed. The sweeps are the real ones (orphan-sweeps.mjs) on a real folder; the database, the row deletes and the notices
// are fakes. A wrong answer must not delete pages; an ordinary clean-up must; privacy withdrawals never wait for any limit.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOrphanSweeps } from "./orphan-sweeps.mjs";
import { sweepHiddenSourceLeaves, withdrawSlugPages } from "./hidden-leaves.mjs";

const slugify = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-");
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NONE = () => ({ entities: [], counts: new Map() });

function world({ share, threads = [], pending = [] } = {}) {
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
    notify: async (n) => { w.notices.push(n); return true; },
    forgetNotice: (k) => { w.forgotten.push(k); },
    share, log: (m) => w.logs.push(String(m)), error: (m) => w.logs.push(String(m)),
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
const held = (w) => join(w.out, ".sweep-held.json");
const release = (w) => join(w.out, ".sweep-release.json");
const heldEntry = (w, step) => { try { return JSON.parse(readFileSync(held(w), "utf8"))[step]; } catch { return undefined; } };

test("an empty entity list while entity pages exist deletes nothing, is held, and is noticed once", async () => {
  const w = world(); w.pages("person", 40);
  const s = w.build();
  const r = await s.sweepOrphanEntityPages(NONE());
  assert.equal(r.deleted, 0);
  assert.equal(w.count("person"), 40);
  assert.deepEqual(w.rowsDeleted, []);
  assert.equal(r.held?.step, "entity");
  assert.equal(r.held.count, 40);
  assert.equal(w.notices.length, 1);
  await s.sweepOrphanEntityPages(NONE()); // the next compile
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

test("the limit: more than 10% of a big wiki (partial answer) is held; under it goes; a small wiki deletes what it has", async () => {
  const big = world(); big.pages("person", 1000);
  const r = await big.build().sweepOrphanEntityPages(link(1000, { linked: 800 })); // 200 candidates
  assert.equal(r.deleted, 0); assert.equal(big.count("person"), 1000); assert.equal(r.held.count, 200); assert.equal(r.held.total, 1000);
  big.done();
  const ok = world(); ok.pages("person", 1000);
  const r2 = await ok.build().sweepOrphanEntityPages(link(1000, { linked: 901 })); // 99 candidates
  assert.equal(r2.deleted, 99); assert.equal(ok.count("person"), 901); ok.done();
  const small = world(); small.pages("person", 20);
  const r3 = await small.build().sweepOrphanEntityPages(link(20, { linked: 8 })); // 12 of 20, kept is not empty
  assert.equal(r3.deleted, 12); assert.equal(small.count("person"), 8); small.done();
});

test("the one setting moves the limit; an unreadable setting is the default", async () => {
  const w = world({ share: 0.5 }); w.pages("person", 1000);
  const r = await w.build().sweepOrphanEntityPages(link(1000, { linked: 800 }));
  assert.equal(r.deleted, 200); w.done();
  const bad = world({ share: "nonsense" }); bad.pages("person", 1000);
  const r2 = await bad.build().sweepOrphanEntityPages(link(1000, { linked: 800 }));
  assert.equal(r2.deleted, 0); assert.ok(r2.held); bad.done();
});

test("first compile on an empty vault, and a compile with nothing to remove: no hold, no notice, no state file", async () => {
  const w = world();
  const r = await w.build().sweepOrphanEntityPages(NONE());
  assert.deepEqual([r.deleted, r.held], [0, undefined]);
  w.pages("person", 5);
  const r2 = await w.build().sweepOrphanEntityPages(link(5));
  assert.equal(r2.held, undefined); assert.equal(w.notices.length, 0); assert.equal(existsSync(held(w)), false);
  w.done();
});

test("letting a held clean-up through: the person's one step, once, bound to that clean-up", async () => {
  const w = world(); w.pages("person", 40);
  await w.build().sweepOrphanEntityPages(NONE());
  assert.ok(existsSync(held(w)));
  copyFileSync(held(w), release(w)); // the person's step
  const r = await w.build().sweepOrphanEntityPages(NONE());
  assert.equal(r.deleted, 40); assert.equal(w.count("person"), 0); assert.equal(w.rowsDeleted.length, 40);
  assert.equal(r.held, undefined);
  assert.equal(existsSync(release(w)) ? JSON.parse(readFileSync(release(w), "utf8")).entity : undefined, undefined, "used up");
  w.pages("person", 40, "x"); // a later, different clean-up is not let through by it
  const r2 = await w.build().sweepOrphanEntityPages(NONE());
  assert.equal(r2.deleted, 0); assert.ok(r2.held); assert.equal(w.count("person"), 40);
  w.done();
});

test("a release for another clean-up, another step or a changed set lets nothing through", async () => {
  const w = world(); w.pages("person", 40);
  await w.build().sweepOrphanEntityPages(NONE());
  const h = heldEntry(w, "entity");
  writeFileSync(release(w), JSON.stringify({ entity: { ...h, fingerprint: "0".repeat(16) } }));
  assert.equal((await w.build().sweepOrphanEntityPages(NONE())).deleted, 0);
  writeFileSync(release(w), JSON.stringify({ leaves: h }));
  assert.equal((await w.build().sweepOrphanEntityPages(NONE())).deleted, 0);
  writeFileSync(release(w), "not json");
  assert.equal((await w.build().sweepOrphanEntityPages(NONE())).deleted, 0);
  copyFileSync(held(w), release(w)); // the person looked at this set ...
  w.page("person", "another-one"); // ... and it has changed since
  assert.equal((await w.build().sweepOrphanEntityPages(NONE())).deleted, 0);
  assert.equal(w.count("person"), 41);
  w.done();
});

test("a restart between holding back and letting through: no second notice, the release still works", async () => {
  const w = world(); w.pages("person", 40);
  await w.build().sweepOrphanEntityPages(NONE());
  assert.equal(w.notices.length, 1);
  await w.build().sweepOrphanEntityPages(NONE()); // a new process: nothing in memory
  assert.equal(w.notices.length, 1, "the held file remembers that it was told");
  copyFileSync(held(w), release(w));
  assert.equal((await w.build().sweepOrphanEntityPages(NONE())).deleted, 40);
  w.done();
});

test("when the answer is right again the hold ends: the record goes and the next hold is noticed again", async () => {
  const w = world(); w.pages("person", 40);
  const s = w.build();
  await s.sweepOrphanEntityPages(NONE());
  assert.ok(heldEntry(w, "entity"));
  await s.sweepOrphanEntityPages(link(40));
  assert.equal(heldEntry(w, "entity"), undefined);
  assert.equal(w.forgotten.length, 1);
  await s.sweepOrphanEntityPages(NONE());
  assert.equal(w.notices.length, 2);
  w.done();
});

test("the notice says what was held back, how many, and what to do", async () => {
  const w = world(); w.pages("person", 40);
  await w.build().sweepOrphanEntityPages(NONE());
  const n = w.notices[0];
  assert.equal(n.cls, "structural");
  const text = `${n.subject} ${n.error}`;
  assert.match(text, /40/); assert.match(text, /entity pages/); assert.match(text, /\.sweep-release\.json/); assert.match(text, /Nothing was deleted/);
  assert.ok(text.length < 450);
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
  assert.ok(r.held); assert.equal(r.held.step, "hubs");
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
  assert.equal(r.deleted, 0); assert.equal(w.count("thought"), 10); assert.equal(w.count("source"), 10); assert.ok(r.held); assert.equal(r.held.step, "leaves");
  assert.deepEqual(w.rowsDeleted, []);
  w.done();
});

test("leaves: an uncited leaf goes with its row, a cited one stays (ordinary clean-up)", async () => {
  const w = world(); leaves(w, { thoughts: 5 }); cites(w, [1, 2, 3, 4]);
  const r = await w.build().sweepOrphanLeafPages();
  assert.equal(r.deleted, 1); assert.deepEqual(w.rowsDeleted, ["content/thought/5"]); assert.equal(r.held, undefined);
  w.done();
});

test("leaves: more than the limit is held even when pages cite some", async () => {
  const w = world(); leaves(w, { thoughts: 600 }); cites(w, Array.from({ length: 300 }, (_, i) => i + 1));
  const r = await w.build().sweepOrphanLeafPages();
  assert.equal(r.deleted, 0); assert.equal(r.held.count, 300); assert.equal(w.count("thought"), 600);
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

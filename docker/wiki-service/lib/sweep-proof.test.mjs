// node --test docker/wiki-service/lib/sweep-proof.test.mjs
// rw-wiki-sweep-guard attempt 2: PROOF (a source or thought is gone when a lookup WITH CONTROL ROWS says so), the 24-hour limit,
// the notice's return value. The sweeps are the real ones on a real folder; the database is a fake that answers like PostgREST.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOrphanSweeps } from "./orphan-sweeps.mjs";
import { proveGone, BATCH } from "./sweep-proof.mjs";

const slugify = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-");
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NONE = () => ({ entities: [], counts: new Map() });
const KNOWN = [uuid(9001), uuid(9002), uuid(9003), uuid(9004), uuid(9005)];

function world({ maxPages, threads = [], now, notifyFn } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-proof-"));
  const out = join(dir, "content");
  mkdirSync(out, { recursive: true });
  const w = { dir, out, rowsDeleted: [], notices: [], forgotten: [], threads };
  w.deps = (extra = {}) => ({
    outDir: out, notesDir: join(dir, "notes"), minLinked: "1", slugifyEntity: slugify,
    fetchActiveThreadSlugs: async () => w.threads,
    deleteWikiPages: async (s) => { w.rowsDeleted.push(...s); return true; },
    deleteWikiPagesUnder: async () => 0, pendingWithdrawnPages: async () => [],
    notify: async (n) => { w.notices.push(n); return notifyFn ? notifyFn(n) : true; },
    forgetNotice: (k) => { w.forgotten.push(k); },
    maxPages, now, log: () => {}, error: () => {}, ...extra,
  });
  w.build = (proveIds) => createOrphanSweeps(w.deps({ proveIds }));
  w.page = (type, name, text = "# page\n") => { mkdirSync(join(out, type), { recursive: true }); writeFileSync(join(out, type, `${slugify(name)}.md`), text); };
  w.pages = (type, n, prefix = "e") => { for (let i = 0; i < n; i++) w.page(type, `${prefix}${i}`); };
  w.count = (type) => { try { return readdirSync(join(out, type)).length; } catch { return 0; } };
  w.done = () => rmSync(dir, { recursive: true, force: true });
  return w;
}
const link = (n, linked = n) => ({
  entities: Array.from({ length: n }, (_, i) => ({ id: i + 1, canonical_name: `e${i}`, entity_type: "person", metadata: null })),
  counts: new Map(Array.from({ length: linked }, (_, i) => [i + 1, 1])),
});
const held = (w) => join(w.out, ".sweep-state.json");
const spentOf = (w) => { try { return Object.keys(JSON.parse(readFileSync(join(w.out, ".sweep-state.json"), "utf8")).spent).length; } catch { return 0; } };
const heldEntry = (w, step) => { try { return JSON.parse(readFileSync(held(w), "utf8")).held?.[step]; } catch { return undefined; } };

// The lookup the service makes (sources?id=in.(...)): the rows of the asked ids that exist. skewAt: in that request (1-based) the
// answer lacks the control rows.
function prover({ have = KNOWN, known = KNOWN, skewAt = 0, thoughts = null } = {}) {
  let n = 0;
  const mk = (ids, set, kn) => proveGone({ ids, known: kn, lookup: async (list) => { n++; return list.filter((i) => set.has(String(i)) && !(skewAt === n && kn.includes(i))).map((id) => ({ id })); } });
  return async ({ sources = [], thoughts: ts = [] }) => ({
    sources: sources.length ? (await mk(sources, new Set(have.map(String)), known.map(String))).gone : new Set(),
    thoughts: ts.length ? (await mk(ts, new Set((thoughts?.have || []).map(String)), (thoughts?.known || []).map(String))).gone : new Set(),
  });
}
const naming = (w, n, idOf = (i) => uuid(i + 1)) => { for (let i = 0; i < n; i++) w.page("person", `p${i}`, `# p${i}\n\nGrounded by [[content/source/${idOf(i)}|title]]\n`); };
const hubs = (w, names) => { for (const n of names) { mkdirSync(join(w.out, "notebooks", n), { recursive: true }); writeFileSync(join(w.out, "notebooks", n, `${n}.md`), "hub"); } };
const leaves = (w, { thoughts = 0, sources = 0 }) => {
  mkdirSync(join(w.out, "thought"), { recursive: true }); mkdirSync(join(w.out, "source"), { recursive: true });
  for (let i = 0; i < thoughts; i++) writeFileSync(join(w.out, "thought", `${i + 1}.md`), "leaf");
  for (let i = 0; i < sources; i++) writeFileSync(join(w.out, "source", `${uuid(i + 1)}.md`), "leaf");
};

test("proveGone: controls in every request; a short, malformed or failed answer proves nothing", async () => {
  const asked = Array.from({ length: 100 }, (_, i) => uuid(i + 1));
  const lookups = [];
  const ok = async (list) => { lookups.push(list); return list.filter((i) => KNOWN.includes(i)).map((id) => ({ id })); };
  const r = await proveGone({ ids: asked, known: KNOWN, lookup: ok });
  assert.equal(r.gone.size, 100); assert.equal(lookups.length, 2); assert.ok(lookups.every((l) => l.length <= BATCH && KNOWN.some((k) => l.includes(k))));
  for (const bad of [async () => [], async () => null, async () => ({}), async () => { throw new Error("503"); }, async (l) => [{ id: l[0] }], async (l) => l.map(() => ({}))]) {
    const x = await proveGone({ ids: asked, known: KNOWN, lookup: bad });
    assert.equal(x.gone.size, 0);
  }
  assert.equal((await proveGone({ ids: asked, known: [], lookup: ok })).gone.size, 0, "no control ids: nothing proven");
  const p = await proveGone({ ids: [uuid(1), KNOWN[0]], known: KNOWN, lookup: ok });
  assert.deepEqual([[...p.gone], [...p.present]], [[uuid(1)], [KNOWN[0]]], "an asked id that comes back is present");
});

test("proveGone: one control being enough is not enough; a failed request never affects another; failures are counted; malformed ids are never asked", async () => {
  const asked = Array.from({ length: 100 }, (_, i) => uuid(i + 1));
  const some = async (l) => l.filter((i) => KNOWN.includes(i)).slice(0, 2).map((id) => ({ id }));
  const a = await proveGone({ ids: asked, known: KNOWN, lookup: some });
  assert.equal(a.gone.size, 0); assert.equal(a.failed, 2);
  let n = 0;
  const b = await proveGone({ ids: asked, known: KNOWN, lookup: async (l) => { if (++n === 1) throw new Error("400"); return l.filter((i) => KNOWN.includes(i)).map((id) => ({ id })); } });
  assert.equal(b.failed, 1); assert.equal(b.gone.size, 23, "the first batch is lost, the second is proven");
  const seen = [];
  await proveGone({ ids: ["zzz", "a".repeat(36), uuid(1), `${uuid(2)}x`], known: KNOWN, lookup: async (l) => { seen.push(...l); return KNOWN.map((id) => ({ id })); } });
  assert.deepEqual(seen.filter((i) => !KNOWN.includes(i)), [uuid(1)]);
  const stale = await proveGone({ ids: [uuid(1)], known: [uuid(9999)], lookup: async () => [] }); // the only control row is gone since the list was read
  assert.deepEqual([stale.gone.size, stale.failed], [0, 1]);
});

for (const n of [300, 600, 1000]) {
  test(`${n} erased sources at once: every page that names one is gone after ONE compile, entities gone, no limit, nothing held`, async () => {
    const w = world(); naming(w, n);
    const r = await w.build(prover()).sweepOrphanEntityPages(NONE());
    assert.equal(r.deleted, n); assert.equal(w.count("person"), 0); assert.equal(w.rowsDeleted.length, n);
    assert.equal(r.proven, n); assert.equal(r.held, undefined); assert.equal(w.notices.length, 0); assert.equal(heldEntry(w, "entity"), undefined);
    w.done();
  });
}

test("600 pages already held: the compile that can prove their sources gone removes them, and the hold ends", async () => {
  const w = world(); naming(w, 600);
  const r1 = await w.build().sweepOrphanEntityPages(NONE()); // no proof available: held
  assert.equal(r1.deleted, 0); assert.ok(r1.held); assert.equal(w.count("person"), 600);
  const r2 = await w.build(prover()).sweepOrphanEntityPages(NONE());
  assert.equal(r2.deleted, 600); assert.equal(heldEntry(w, "entity"), undefined);
  w.done();
});

test("empty or short answers with nothing proven delete nothing: the sources still exist, no control row, no answer", async () => {
  const w = world(); naming(w, 300);
  const have = [...KNOWN, ...Array.from({ length: 300 }, (_, i) => uuid(i + 1))];
  const sweep = (p) => w.build(p).sweepOrphanEntityPages(NONE()).then((r) => r.deleted, () => 0);
  assert.equal(await sweep(prover({ have })), 0);
  assert.equal(await sweep(prover({ known: [] })), 0);
  assert.equal(await sweep(prover({ have: [] })), 0);
  assert.equal(await sweep(async () => { throw new Error("503"); }), 0);
  assert.equal(w.count("person"), 300);
  w.done();
});

test("controls missing in the second of three batches: only the other two are proven", async () => {
  const w = world(); naming(w, 200);
  const r = await w.build(prover({ skewAt: 2 })).sweepOrphanEntityPages(NONE());
  assert.equal(r.deleted, 123); assert.equal(r.held.count, 77); assert.equal(w.count("person"), 77);
  w.done();
});

test("a source the list lacked but the lookup returns is present: its pages stay, and the person is told", async () => {
  const w = world(); naming(w, 10, () => uuid(500));
  const sw = w.build(prover({ have: [...KNOWN, uuid(500)] })); const r = await sw.sweepOrphanEntityPages(NONE()); await sw.guard.deliver();
  assert.equal(w.notices.length, 1);
  assert.equal(r.deleted, 0); assert.ok(r.held); assert.equal(w.count("person"), 10);
  w.done();
});

test("a restored database with a third of the sources gone: those pages go, the rest is held; a held step still hands on its cites", async () => {
  const w = world(); mkdirSync(join(w.out, "source"), { recursive: true });
  for (let i = 0; i < 600; i++) writeFileSync(join(w.out, "source", `${uuid(i + 1)}.md`), "leaf");
  w.page("person", "citing", `[[content/source/${uuid(9001)}]]`);
  const have = [...KNOWN, ...Array.from({ length: 400 }, (_, i) => uuid(i + 201))];
  const r = await w.build(prover({ have })).sweepOrphanLeafPages();
  assert.equal(r.deleted, 200); assert.equal(r.proven, 200); assert.equal(w.count("source"), 400); assert.equal(r.held.count, 400);
  assert.deepEqual([...r.cites.get("content/person/citing")], [uuid(9001)]);
  w.done();
});

test("a held leaf step hands on what the pages cite even with no proof at all", async () => {
  const w = world(); leaves(w, { sources: 100 }); w.page("person", "citing", `[[content/source/${uuid(7777)}]]`);
  const r = await w.build().sweepOrphanLeafPages();
  assert.ok(r.held); assert.deepEqual([...r.cites.get("content/person/citing")], [uuid(7777)]);
  w.done();
});

test("thoughts have no proof: thought leaves go as on the base (outside the guard, not counted)", async () => {
  const w = world(); leaves(w, { thoughts: 200 });
  const r = await w.build(prover()).sweepOrphanLeafPages();
  assert.equal(r.deleted, 200); assert.equal(r.held, undefined); assert.equal(spentOf(w), 0);
  w.done();
});

test("a page that names only thoughts goes as on the base even while a hold is on; one that names a thought AND a source in good standing is the guard's", async () => {
  const w = world();
  for (let i = 0; i < 100; i++) w.page("person", `t${i}`, "# t\n\n[[content/thought/12]]\n");
  for (let i = 0; i < 100; i++) w.page("person", `m${i}`, `# m\n\n[[content/thought/12]] [[content/source/${KNOWN[0]}]]\n`);
  const r = await w.build(prover()).sweepOrphanEntityPages(NONE());
  assert.equal(r.deleted, 100); assert.equal(r.held.count, 100); assert.equal(w.count("person"), 100);
  assert.equal(r.proven, 100); assert.equal(spentOf(w), 0);
  w.done();
});

test("a malformed id in a page text names nothing: it neither blocks, holds nor proves; it is never asked", async () => {
  const w = world(); naming(w, 60);
  w.page("person", "odd", `# odd\n\n[[content/source/${"a".repeat(36)}]]\n`);
  const asked = [];
  const p = async ({ sources }) => { asked.push(...sources); return prover()({ sources }); };
  const r = await w.build(p).sweepOrphanEntityPages(NONE());
  assert.equal(r.deleted, 60); assert.equal(r.proven, 60); assert.ok(!asked.some((i) => /^a+$/.test(i)));
  assert.equal(w.count("person"), 1, "the page that names no source has no proof: the guard holds it");
  w.done();
});

test("a hub that names an erased source goes on proof although the notebook list is empty", async () => {
  const w = world({ threads: [] }); hubs(w, ["a", "b"]);
  writeFileSync(join(w.out, "notebooks", "a", "a.md"), `hub [[content/source/${uuid(1)}]]`);
  const r = await w.build(prover()).sweepOrphanNotebookPages();
  assert.ok(!existsSync(join(w.out, "notebooks", "a", "a.md"))); assert.ok(existsSync(join(w.out, "notebooks", "b", "b.md"))); assert.equal(r.held.count, 1);
  w.done();
});

test("the hubs' total counts only folders that have a hub", async () => {
  const w = world({ threads: ["x"] }); hubs(w, Array.from({ length: 60 }, (_, i) => `h${i}`));
  for (let i = 0; i < 540; i++) mkdirSync(join(w.out, "notebooks", `note-only${i}`), { recursive: true });
  const r = await w.build().sweepOrphanNotebookPages();
  assert.ok(r.held, "60 of 60 hubs is more than the floor of 50"); assert.equal(r.held.total, 60);
  w.done();
});

test("the 24-hour limit: 249 more in every compile is held from the second one, and the window ends", async () => {
  let t = 1_000_000_000_000; const w = world({ now: () => t }); w.pages("person", 4000);
  const run = (linked) => w.build().sweepOrphanEntityPages(link(4000, linked));
  assert.equal((await run(3751)).deleted, 249);
  const r2 = await run(3502);
  assert.equal(r2.deleted, 0); assert.match(r2.held.reason, /more than the limit of 250 in 24 hours/); assert.equal(w.count("person"), 3751);
  t += 25 * 3600_000;
  assert.equal((await run(3502)).deleted, 249, "a day later the window has passed");
  w.done();
});

test("the 24-hour count survives a restart; a corrupt or missing count is no more than one compile's limit", async () => {
  const w = world(); w.pages("person", 4000);
  await w.build().sweepOrphanEntityPages(link(4000, 3751));
  assert.equal((await w.build().sweepOrphanEntityPages(link(4000, 3502))).deleted, 0, "a new process: the file remembers");
  writeFileSync(join(w.out, ".sweep-state.json"), "{not json");
  assert.equal((await w.build().sweepOrphanEntityPages(link(4000, 3502))).deleted, 249, "corrupt: nothing counted, one compile's limit");
  assert.equal((await w.build().sweepOrphanEntityPages(link(4000, 3253))).deleted, 0, "and it counts again from there");
  w.done();
});

test("released and proven deletions are not counted", async () => {
  const w = world(); w.pages("person", 400);
  await w.build().sweepOrphanEntityPages(NONE());
  copyFileSync(held(w), join(w.out, ".sweep-release.json"));
  assert.equal((await w.build().sweepOrphanEntityPages(NONE())).deleted, 400);
  assert.equal(spentOf(w), 0, "nothing was spent by a release");
  naming(w, 300);
  assert.equal((await w.build(prover()).sweepOrphanEntityPages(NONE())).proven, 300);
  assert.equal(spentOf(w), 0, "nor by proof");
  w.done();
});

// node --test docker/wiki-service/lib/hidden-leaves.test.mjs
// rw-wiki-hidden-source: a leaf built BEFORE its source was suppressed or cut loose is removed (file and row) by the
// compile's sweep, even while a hub or entity page still links it; visible leaves are untouched; restoring the source
// lets the next compile write the leaf again (that half is the compile's own writeSourceLeaves).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sweepHiddenSourceLeaves, hiddenIdsQuery, entitiesCitingNewlyHidden, hiddenSinceQuery, entitiesOfSourcesQuery, withdrawEntityPages, hiddenPrelude, findPagesReferencing, referencingPagesQuery, mergeWithdrawn, pendingWithdrawn, withdrawSlugPages } from "./hidden-leaves.mjs";

const V = "00000000-0000-4000-8000-0000000000b1";
const H1 = "00000000-0000-4000-8000-0000000000b2";
const H2 = "00000000-0000-4000-8000-0000000000B3"; // upper-case file name: ids compare case-insensitively
function setup() {
  const dir = join(mkdtempSync(join(tmpdir(), "hid-sweep-")), "source");
  mkdirSync(dir, { recursive: true });
  for (const id of [V, H1, H2]) writeFileSync(join(dir, `${id}.md`), `# ${id}\n`);
  writeFileSync(join(dir, "not-a-uuid.md"), "# other\n");
  writeFileSync(join(dir, "notes.txt"), "x");
  return dir;
}

test("hidden leaves lose their file and their row; visible and non-leaf files stay", async () => {
  const dir = setup();
  const asked = [];
  const deleted = [];
  const r = await sweepHiddenSourceLeaves({
    sourceDir: dir,
    fetchHiddenIds: async (ids) => { asked.push(...ids); return new Set([H1, H2.toLowerCase()]); },
    remove: (p) => rm(p, { force: true }),
    deleteRows: async (slugs) => { deleted.push(...slugs); return true; },
  });
  assert.equal(r.deleted, 2);
  assert.ok(existsSync(join(dir, `${V}.md`)), "the visible leaf stays");
  assert.ok(!existsSync(join(dir, `${H1}.md`)) && !existsSync(join(dir, `${H2}.md`)));
  assert.ok(existsSync(join(dir, "not-a-uuid.md")) && existsSync(join(dir, "notes.txt")));
  assert.deepEqual(deleted.sort(), [`content/source/${H1}`, `content/source/${H2}`].sort());
  assert.ok(!asked.includes("not-a-uuid"), "only uuid file names are asked about (a non-uuid id would 400 the query)");
});

test("nothing hidden = nothing removed, no row delete", async () => {
  const dir = setup();
  let called = 0;
  const r = await sweepHiddenSourceLeaves({ sourceDir: dir, fetchHiddenIds: async () => new Set(), remove: async () => { called++; }, deleteRows: async () => { called++; return true; } });
  assert.deepEqual([r.deleted, called], [0, 0]);
});

test("the lookup failing removes nothing and says so (the compile logs it; the next compile retries)", async () => {
  const dir = setup();
  await assert.rejects(() => sweepHiddenSourceLeaves({ sourceDir: dir, fetchHiddenIds: async () => { throw new Error("db down"); }, remove: async () => {}, deleteRows: async () => true }), /db down/);
  assert.ok(existsSync(join(dir, `${H1}.md`)));
});

test("no source dir is not an error", async () => {
  const r = await sweepHiddenSourceLeaves({ sourceDir: join(tmpdir(), "no-such-dir-hid"), fetchHiddenIds: async () => new Set(), remove: async () => {}, deleteRows: async () => true });
  assert.equal(r.deleted, 0);
});

test("the lookup the service hands in filters on a committed retraction (the database's suppressed / unlinked state)", () => {
  assert.equal(hiddenIdsQuery([V, H1]), `sources?select=id&id=in.(${V},${H1})&retraction_committed_at=not.is.null`);
});

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("more than one chunk of leaves: a hidden leaf in EVERY chunk is removed (a sweep that checks only the first 100 is wrong)", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "hid-many-")), "source");
  mkdirSync(dir, { recursive: true });
  const N = 250;
  for (let i = 1; i <= N; i++) writeFileSync(join(dir, `${uuid(i)}.md`), "x");
  const hiddenN = [5, 99, 100, 101, 150, 205, 250];
  const hid = new Set(hiddenN.map((n) => uuid(n)));
  const calls = [];
  const deleted = [];
  const r = await sweepHiddenSourceLeaves({
    sourceDir: dir,
    fetchHiddenIds: async (ids) => { calls.push(ids.length); return new Set(ids.filter((x) => hid.has(x))); },
    remove: (p) => rm(p, { force: true }),
    deleteRows: async (slugs) => { deleted.push(...slugs); return true; },
  });
  assert.deepEqual(calls.sort((a, b) => b - a), [100, 100, 50]);
  assert.equal(r.deleted, hiddenN.length);
  assert.deepEqual(deleted.sort(), hiddenN.map((n) => `content/source/${uuid(n)}`).sort());
  for (let i = 1; i <= N; i++) assert.equal(existsSync(join(dir, `${uuid(i)}.md`)), !hid.has(uuid(i)), `leaf ${i}`);
});

test("entities citing a source hidden since the last compile are dirty (every chunk of sources), and the reads filter on it", async () => {
  const hidden = Array.from({ length: 230 }, (_, i) => ({ id: uuid(i + 1) }));
  const chunks = [];
  const out = await entitiesCitingNewlyHidden({
    sinceIso: "2026-12-01T00:00:00.000Z",
    fetchHiddenSince: async () => [...hidden, { id: "not-a-uuid" }],
    fetchEntityIds: async (ids) => { chunks.push(ids.length); return ids.map((id) => ({ entity_id: Number(id.slice(-4)) % 7 })).concat([{ entity_id: 1000 + ids.length }]); },
  });
  assert.deepEqual(chunks, [100, 100, 30], "every chunk of hidden sources is looked up; a non-uuid id is never asked");
  assert.ok(out.includes(1100) && out.includes(1030), "the entities of the LAST chunk are included");
  assert.equal(new Set(out).size, out.length, "no duplicates");
  assert.deepEqual(await entitiesCitingNewlyHidden({ sinceIso: null, fetchHiddenSince: async () => { throw new Error("no"); }, fetchEntityIds: async () => [] }), [], "no baseline = full rebuild anyway");
  await assert.rejects(() => entitiesCitingNewlyHidden({ sinceIso: "x", fetchHiddenSince: async () => { throw new Error("db down"); }, fetchEntityIds: async () => [] }), /db down/);
  assert.equal(hiddenSinceQuery("2026-12-01T00:00:00.000Z"), "sources?select=id&retraction_committed_at=not.is.null&updated_at=gte.2026-12-01T00%3A00%3A00.000Z&order=id.asc");
  assert.equal(entitiesOfSourcesQuery([V, H1]), `source_entities?select=entity_id&source_id=in.(${V},${H1})`);
});

test("race: the change watch's watermark is taken before anything of the compile reads the database, never at its end", () => {
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  const mark = src.indexOf("const compileWatermarkIso = new Date().toISOString();");
  const loop = src.indexOf("const run = await runCatchUp({");
  const sweep = src.indexOf("await sweepHiddenSourceLeaves(");
  const state = src.indexOf("watch_iso: compileWatermarkIso");
  assert.ok(mark > 0 && loop > mark && sweep > loop && state > sweep, "mark < the pages < hidden sweep < saved for the watch");
  assert.ok(!/(last_compile_iso|watch_iso):\s*new Date\(\)/.test(src), "no mark is stamped with the time of the save");
});

test("fail closed: pages of entities citing a newly hidden source are withdrawn (file + row), pinned slug or canonical, every chunk", async () => {
  const out = mkdtempSync(join(tmpdir(), "hid-wd-"));
  mkdirSync(join(out, "tool"), { recursive: true });
  const ents = Array.from({ length: 205 }, (_, i) => ({ id: i + 1, canonical_name: `Name ${i + 1}`, entity_type: "tool", metadata: i === 0 ? { wiki_slug: "tool-pinned" } : {} }));
  const slugifyEntity = (name, type) => `${type}-${name.toLowerCase().replace(/\s+/g, "-")}`;
  for (const e of ents) writeFileSync(join(out, "tool", `${e.metadata.wiki_slug || slugifyEntity(e.canonical_name, e.entity_type)}.md`), "Grounded by [[content/source/x|HIDDEN TITLE]]");
  writeFileSync(join(out, "tool", "tool-untouched.md"), "keep");
  const chunks = [], rows = [];
  const n = await withdrawEntityPages({
    ids: ents.map((e) => e.id), slugifyEntity, outDir: out,
    fetchEntities: async (ids) => { chunks.push(ids.length); return ents.filter((e) => ids.includes(e.id)); },
    remove: (f) => rm(f, { force: true }), deleteRows: async (s) => { rows.push(...s); return true; },
  });
  assert.equal(n, 205);
  assert.deepEqual(chunks, [100, 100, 5]);
  assert.ok(!existsSync(join(out, "tool", "tool-pinned.md")) && !existsSync(join(out, "tool", "tool-name-205.md")), "files gone, first and last chunk");
  assert.ok(existsSync(join(out, "tool", "tool-untouched.md")));
  assert.ok(rows.includes("content/tool/tool-pinned") && rows.includes("content/tool/tool-name-205") && rows.length === 205);
  assert.equal(await withdrawEntityPages({ ids: [], fetchEntities: async () => { throw new Error("no"); }, slugifyEntity, outDir: out, remove: async () => {}, deleteRows: async () => true }), 0);
});

test("fail closed order: the prelude (read + withdraw) runs BEFORE the dirty set and the recipe, and is not inside a try/catch", () => {
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  const fn = src.indexOf("function runHiddenPrelude("); const pre = src.indexOf("const citing = d.fresh.length ? await runHiddenPrelude(");
  const dirty = src.indexOf("withdraw: withdrawHidden,"); // catch-up.mjs calls it before every child: catch-up.test.mjs plays that
  const run = src.indexOf("write: writePages,");
  const wd = src.indexOf("withdraw: (ids) => withdrawEntityPages(");
  assert.ok(fn > 0 && wd > fn && pre > wd && dirty > pre && run > dirty, "prelude (with its withdrawal) < dirty set < recipe run");
  const between = src.slice(pre - 400, pre);
  assert.ok(!/\btry\s*\{\s*$/.test(between.trimEnd()) && !/catch/.test(src.slice(pre, src.indexOf("const recipeFailures = [];"))), "no catch between the prelude and the dirty set (no full-rebuild fallback)");
  assert.equal(src.split("entitiesCitingNewlyHidden").length - 1, 0, "the service reads the citing set only through hiddenPrelude");
});

test("FAIL CLOSED: a failing citing / hidden read fails the compile before anything is withdrawn or run, and the watermark is not written", async () => {
  // model of compile(): prelude -> recipe -> writeState(watermark). The prelude's throw must skip everything after it.
  const events = [];
  const compile = async (read) => {
    const hiddenCiting = await hiddenPrelude({
      sinceIso: "2026-12-01T00:00:00.000Z",
      fetchHiddenSince: read, fetchEntityIds: async () => [{ entity_id: 1 }],
      withdraw: async (ids) => { events.push(`withdraw ${ids}`); return ids.length; },
    });
    events.push("recipe"); events.push("writeState");
    return hiddenCiting;
  };
  await assert.rejects(() => compile(async () => { throw new Error("db read failed"); }), /db read failed/);
  assert.deepEqual(events, [], "no withdrawal, no recipe (so no full-rebuild fallback), no watermark write");
  await assert.rejects(() => hiddenPrelude({ sinceIso: "x", fetchHiddenSince: async () => [{ id: uuid(1) }], fetchEntityIds: async () => { throw new Error("link read failed"); }, withdraw: async () => { events.push("withdraw"); return 1; } }), /link read failed/);
  assert.deepEqual(events, []);
  assert.deepEqual(await compile(async () => [{ id: uuid(1) }]), [1]);
  assert.deepEqual(events, ["withdraw 1", "recipe", "writeState"], "a good read withdraws first, then the recipe, then the watermark");
  // a failure while withdrawing also fails the compile (nothing after it runs)
  await assert.rejects(() => hiddenPrelude({ sinceIso: "x", fetchHiddenSince: async () => [{ id: uuid(2) }], fetchEntityIds: async () => [{ entity_id: 2 }], withdraw: async () => { throw new Error("rm failed"); } }), /rm failed/);
});

// ── rw-wiki-compile-portions: by state, not by time ──
import { diffHidden, hiddenListQuery, allSourcesQuery, readById, citedIn, standingSources, judgeStanding, applyProof } from "./hidden-leaves.mjs";
const at = (id, t) => ({ id, retraction_committed_at: t });

test("a hide is found whatever its time stamp says: a transaction that began before the last look and ended after it", () => {
  let d = diffHidden({}, []);
  d = diffHidden(d.seen, [at(uuid(1), "2026-12-24T10:00:00+00:00")]);
  assert.deepEqual(d.fresh, [uuid(1)]);
  d = diffHidden(d.seen, [at(uuid(1), "2026-12-24T10:00:00+00:00"), at(uuid(2), "2026-12-20T00:00:00+00:00")]); // stamped days ago, seen now
  assert.deepEqual([d.fresh, d.restored], [[uuid(2)], []]);
  assert.deepEqual(diffHidden(d.seen, [at(uuid(1), "2026-12-24T10:00:00+00:00"), at(uuid(2), "2026-12-20T00:00:00+00:00")]).fresh, [], "once");
});

test("shown again, and hidden again", () => {
  const a = diffHidden({}, [at(uuid(1), "t1")]);
  const b = diffHidden(a.seen, []);
  assert.deepEqual([b.fresh, b.restored], [[], [uuid(1)]], "its entities are written again, with it");
  assert.deepEqual(diffHidden(b.seen, [at(uuid(1), "t2")]).fresh, [uuid(1)]);
  assert.deepEqual(diffHidden(a.seen, [at(uuid(1), "t2")]).fresh, [uuid(1)], "both between two looks: the stamp differs");
});

test("no list yet: with no mark every hidden source, with the old service's mark those from a day before it", () => {
  const rows = [at(uuid(1), "2026-11-01T00:00:00Z"), at(uuid(2), "2026-12-23T12:00:00Z")];
  assert.deepEqual(diffHidden(undefined, rows).fresh, [uuid(1), uuid(2)]);
  const d = diffHidden(undefined, rows, "2026-12-24T00:00:00Z");
  assert.deepEqual(d.fresh, [uuid(2)]);
  assert.deepEqual(Object.keys(d.seen), [uuid(1), uuid(2)]);
  assert.deepEqual(diffHidden(undefined, [at(uuid(3), "no date")], "2026-12-24T00:00:00Z").fresh, [uuid(3)], "a stamp that is no date counts as new");
});

test("the lists are read by id until an empty page", async () => {
  const all = Array.from({ length: 7 }, (_, i) => at(uuid(i + 1), "t"));
  const asked = [];
  const got = await readById(async (q) => { asked.push(q); const g = /id=gt\.([0-9a-f-]+)/.exec(q); return all.filter((r) => !g || r.id > g[1]).slice(0, 3); }, hiddenListQuery);
  assert.equal(got.length, 7);
  assert.ok(asked.every((q) => /retraction_committed_at=not\.is\.null/.test(q) && /order=id\.asc/.test(q)));
  assert.ok(!/not\.is\.null/.test(allSourcesQuery()));
  await assert.rejects(() => readById(async () => ({ message: "x" }), hiddenListQuery), /could not be read/);
});

test("what stands on a page counts, in the file or in the row: hidden, and no longer there", () => {
  const [vis, hid, gone, U] = [uuid(1), uuid(2), uuid(3), uuid(4).toUpperCase()];
  assert.deepEqual([...citedIn(`a [[content/source/${vis}|x]] [[source/${U}]] content/source/${gone}`)], [vis, U.toLowerCase()], "links, any case; not bare text");
  assert.deepEqual([...citedIn(`content/source/${hid}`)], [hid], "a row's link");
  const list = standingSources({
    files: new Map([["content/tool/a", new Set([vis])], ["content/tool/b", new Set([vis, hid])], ["notes/n", new Set([hid])], ["content/thought/5", new Set([hid])]]),
    rows: new Map([["content/tool/a", new Set([gone])], ["content/tool/c", new Set([hid])], [`content/source/${vis}`, new Set([hid])], [`content/source/${hid}`, new Set()], [`content/source/${gone}`, new Set()]]),
    sources: new Map([[vis, false], [hid, true]]), isRegenerable: regen,
  });
  assert.deepEqual(list.map((e) => [e.slug, e.hidden, e.erased]), [
    [`content/source/${hid}`, [hid], []], [`content/source/${gone}`, [], [gone]],
    ["content/tool/a", [], [gone]], ["content/tool/b", [hid], []], ["content/tool/c", [hid], []],
  ], "a report's page may link hidden ids (ids only); notes and thoughts are not the compile's");
});

test("a page that is back with the same ids: hidden = withdrawn and set aside, erased = left; many erased ones at a time", () => {
  const e = (slug, hidden, erased) => ({ slug, hidden, erased });
  const a = judgeStanding([e("h", ["1"], []), e("g", [], ["2"])]);
  assert.deepEqual([a.withdraw, a.aside], [["h", "g"], []]);
  const b = judgeStanding([e("h", ["1"], []), e("g", [], ["2"])], a.next);
  assert.deepEqual([b.withdraw, b.aside], [["h"], ["h"]]);
  assert.deepEqual(judgeStanding([e("h", ["1"], [])], {}).aside, [], "not back in between: a new case");
  const many = Array.from({ length: 700 }, (_, i) => e(`p${i}`, [], ["9"]));
  const c = judgeStanding([...many, e("z", ["1"], [])]);
  assert.equal(c.withdraw.length, 701, "no count limit: only proven ones reach this function");
  assert.equal(judgeStanding(many, c.next).withdraw.length, 0, "back with the same erased ids: left");
});

test("applyProof: absence from the list is not proof; only the ids shown gone count", () => {
  const e = (slug, hidden, erased) => ({ slug, hidden, erased });
  const r = applyProof([e("a", [], ["1"]), e("b", [], ["2"]), e("c", ["h"], ["2"]), e("d", [], ["1", "2"])], new Set(["1"]));
  assert.deepEqual(r.list.map((x) => [x.slug, x.erased]), [["a", ["1"]], ["c", []], ["d", ["1"]]]);
  assert.deepEqual(r.unproven, ["b"]);
  assert.deepEqual(applyProof([e("a", [], ["1"])], new Set()).list, []);
});

const regen = (rel) => /^content\/(tool|person)\/[^/]+\.md$/.test(rel) || /^content\/notebooks\/([^/]+)\/\1\.md$/.test(rel) || rel === "content/notebooks/index.md";

test("round 5/6: pages that NAME a hidden source are found by their links: hubs and entities yes; leaves, thoughts, notes, AI notes and non-regenerable never; ordered, paged", async () => {
  const asked = [];
  const ids = Array.from({ length: 45 }, (_, i) => uuid(i + 1));
  const L = (n) => `content/source/${uuid(n)}`;
  const rows = [
    { slug: "content/notebooks/big-2/big-2", page_class: "note", frontmatter: {}, links: [L(7), L(8)] },
    { slug: "content/tool/tool-x", page_class: "entity", frontmatter: { entity_id: 41 }, links: [L(7)] },
    { slug: "content/source/" + uuid(9), page_class: "source", frontmatter: {}, links: [] }, { slug: "content/thought/12", page_class: "thought", frontmatter: {}, links: [] },
    { slug: "notes/mine", page_class: "note", frontmatter: {}, links: [] }, { slug: "content/notebooks/big-2/ai-note", page_class: "note", frontmatter: {}, links: [] }, { slug: "index", page_class: "root", frontmatter: {}, links: [] },
  ];
  const got = await findPagesReferencing({ ids: [...ids, "not-a-uuid"], isRegenerable: regen, fetchRows: async (q) => { asked.push(q); return asked.length === 3 ? rows : []; } });
  assert.equal(asked.length, 3, "45 ids = 3 chunks of 20: the LAST chunk is asked too");
  assert.ok(asked.every((q) => /&order=slug\.asc&limit=1000&offset=0$/.test(q)), "ordered and paged, never a bare limit");
  assert.deepEqual([...got.keys()].sort(), ["content/notebooks/big-2/big-2", "content/tool/tool-x"]);
  assert.deepEqual(got.get("content/notebooks/big-2/big-2").leaves, [uuid(7), uuid(8)]);
  assert.equal(got.get("content/tool/tool-x").entityId, 41);
});

test("round 6 (review 2): a result bigger than one page is read to the END, in order (a flat limit would clip the hub)", async () => {
  const mk = (i) => ({ slug: `content/tool/t${String(i).padStart(5, "0")}`, page_class: "entity", frontmatter: { entity_id: i }, links: [] });
  const all = Array.from({ length: 2500 }, (_, i) => mk(i));
  all.push({ slug: "content/notebooks/zz/zz", page_class: "note", frontmatter: {}, links: [] }); // sorts LAST: the one a clip drops
  const offsets = [];
  const got = await findPagesReferencing({ ids: [uuid(1)], isRegenerable: regen, fetchRows: async (q) => {
    const off = Number(/offset=(\d+)$/.exec(q)[1]); offsets.push(off);
    return all.slice(off, off + 1000);
  } });
  assert.deepEqual(offsets, [0, 1000, 2000]);
  assert.equal(got.size, 2501);
  assert.ok(got.has("content/notebooks/zz/zz"), "the last row of the last page is returned");
});

test("round 6: the page read can match by links (default, GIN containment) or by body (full scan)", () => {
  const q = referencingPagesQuery([uuid(1), uuid(2)]);
  assert.ok(q.includes(`links.cs.["content/source/${uuid(1)}"]`) && q.includes(`links.cs.["content/source/${uuid(2)}"]`) && !q.includes("ilike"));
  assert.ok(referencingPagesQuery([uuid(1)], { by: "body" }).includes(`body.ilike.*${uuid(1)}*`));
});

test("round 5 HUB-ONLY (the tester scenario): a hub that names a hidden source no entity cites is withdrawn and ledgered (with its visible leaves); the entity page is withdrawn but not ledgered", async () => {
  const hub = "content/notebooks/big-2/big-2", ent = "content/tool/tool-x";
  const removed = [], rowsDeleted = [], ledger = [], logs = [];
  const n = await hiddenPrelude({
    sinceIso: "2026-12-01T00:00:00.000Z",
    fetchHiddenSince: async () => [{ id: uuid(7) }],
    fetchEntityIds: async () => [],            // no entity cites it: 0 dirty entities, exactly the tester run
    withdraw: async () => { throw new Error("no entity to withdraw"); },
    fetchRows: async () => [{ slug: hub, page_class: "note", frontmatter: {}, links: [`content/source/${uuid(7)}`, `content/source/${uuid(8)}`] }, { slug: ent, page_class: "entity", frontmatter: { entity_id: 41 }, links: [] }],
    isRegenerable: regen,
    withdrawSlugs: (slugs) => withdrawSlugPages({ slugs, vaultRoot: "/wiki", remove: async (f) => { removed.push(f); }, deleteRows: async (r) => { rowsDeleted.push(...r); return true; } }),
    record: (items) => ledger.push(...items), log: (m) => logs.push(m),
  });
  assert.deepEqual(n, [41], "(round 6) an entity page found only by its links is made dirty so it comes back");
  assert.deepEqual(removed.sort(), [`/wiki/${hub}.md`, `/wiki/content/source/${uuid(7)}.md`, `/wiki/${ent}.md`]);
  assert.deepEqual(rowsDeleted.slice().sort(), [hub, ent, `content/source/${uuid(7)}`].sort());
  assert.deepEqual(ledger, [{ slug: hub, leaves: [uuid(8)] }], "only the non-entity page is ledgered, with the VISIBLE leaves it linked (the orphan sweep keeps them)");
  assert.ok(logs.some((m) => /withdrew 2 page\(s\) that name a newly hidden source \(1 ledgered/.test(m)), "logged");
});

test("round 6 BLOCKER (review 1): the leaf of a newly hidden source is withdrawn BY THE PRELUDE, fail closed - a swallowed sweep error can never be the only thing between it and the viewer", async () => {
  const slugsWithdrawn = [];
  await hiddenPrelude({
    sinceIso: "x", fetchHiddenSince: async () => [{ id: uuid(3) }, { id: uuid(4) }], fetchEntityIds: async () => [], withdraw: async () => 0,
    fetchRows: async () => [], isRegenerable: regen, withdrawSlugs: async (s) => { slugsWithdrawn.push(...s); return s.length; },
  });
  assert.deepEqual(slugsWithdrawn, [`content/source/${uuid(3)}`, `content/source/${uuid(4)}`]);
  // a failing leaf withdrawal fails the prelude (so the compile, so no watermark) instead of being logged as non-fatal
  await assert.rejects(() => hiddenPrelude({ sinceIso: "x", fetchHiddenSince: async () => [{ id: uuid(3) }], fetchEntityIds: async () => [], withdraw: async () => 0,
    fetchRows: async () => [], isRegenerable: regen, withdrawSlugs: async () => { throw new Error("leaf delete failed"); } }), /leaf delete failed/);
  // the service: the hidden-leaf sweep is no longer inside a non-fatal block; its error fails the compile
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  const sw = src.indexOf("const hid = await sweepHiddenSourceLeaves(");
  const after = src.slice(sw, sw + 900);
  assert.ok(sw > 0 && /throw new Error\(`hidden-source leaf sweep failed/.test(after), "a sweep error is rethrown");
  assert.ok(!/non-fatal/.test(after), "and not logged as non-fatal");
  const orphanCatch = src.lastIndexOf("orphan-sweep failed (non-fatal)", sw);
  assert.ok(orphanCatch > 0 && orphanCatch < sw, "it sits AFTER the orphan-sweep catch, outside it");
});

test("round 5 fail closed: a failing page read fails the prelude before any page is withdrawn from its results", async () => {
  let wd = 0;
  await assert.rejects(() => hiddenPrelude({ sinceIso: "x", fetchHiddenSince: async () => [{ id: uuid(1) }], fetchEntityIds: async () => [], withdraw: async () => 0,
    fetchRows: async () => { throw new Error("page read failed"); }, isRegenerable: regen, withdrawSlugs: async (s) => { if (!/^content\/source\//.test(s[0])) wd++; } }), /page read failed/);
  assert.equal(wd, 0, "no page withdrawn by the page read's results");
});

test("round 6 (review 6): an entity page found only by its links, not through source_entities, is returned for regeneration", async () => {
  const out = await hiddenPrelude({ sinceIso: "x", fetchHiddenSince: async () => [{ id: uuid(1) }], fetchEntityIds: async () => [{ entity_id: 5 }], withdraw: async () => 1,
    fetchRows: async () => [{ slug: "content/tool/a", page_class: "entity", frontmatter: { entity_id: 5 }, links: [] }, { slug: "content/tool/b", page_class: "entity", frontmatter: { entity_id: 6 }, links: [] }],
    isRegenerable: regen, withdrawSlugs: async (s) => s.length });
  assert.deepEqual(out.sort(), [5, 6]);
});

test("round 5 ledger: an entry is retried until the page is back, and not for ever (6 h)", () => {
  const t0 = 1_000_000_000;
  const led = mergeWithdrawn([{ slug: "a", at: t0 }], ["b"], t0 + 5);
  assert.deepEqual(led.map((e) => e.slug), ["a", "b"]);
  const back = new Set(["a"]);
  assert.deepEqual(pendingWithdrawn(led, { exists: (s) => back.has(s), nowMs: t0 + 60_000 }).map((e) => e.slug), ["b"], "a page that is back drops out");
  assert.deepEqual(pendingWithdrawn(led, { exists: () => false, nowMs: t0 + 7 * 3600_000 }), [], "older than 6 h: given up (a swept notebook never returns)");
  assert.deepEqual(pendingWithdrawn(null, { exists: () => false, nowMs: t0 }), []);
});

test("round 5 order: the page withdrawal is part of the prelude (before the dirty set and the recipe), the ledger feeds the watch, the compile logs what is left", () => {
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  const fn = src.indexOf("function runHiddenPrelude("), ws = src.indexOf("withdrawSlugs: (slugs) => withdrawSlugPages("), pre = src.indexOf("await runHiddenPrelude("), dirty = src.indexOf("withdraw: withdrawHidden,");
  assert.ok(fn > 0 && ws > fn && pre > ws && dirty > pre);
  assert.ok(/pendingWithdrawnPages\(\)\)\.length/.test(src), "failedLedgerCount counts withdrawn pages still absent");
  assert.ok(/withdrawn page\(s\) not regenerated this compile/.test(src));
});

test("round 5: notes/, leaves and thoughts are excluded by slug even if a class claims them regenerable", async () => {
  const rows = [{ slug: "notes/mine", page_class: "note" }, { slug: "content/source/" + uuid(3), page_class: "source" }, { slug: "content/thought/5", page_class: "thought" }, { slug: "content/tool/t", page_class: "entity" }];
  const got = await findPagesReferencing({ ids: [uuid(1)], isRegenerable: () => true, fetchRows: async () => rows });
  assert.deepEqual([...got.keys()], ["content/tool/t"]);
});

// ── round 6 ────────────────────────────────────────────────────────────────────────────────────────────────────────
import { watchGate } from "./retry-backoff.mjs";
import { readStateFile, writeStateFile } from "./state-file.mjs";
import { mkdtempSync as mk2, writeFileSync as wf2, readdirSync as rd2, readFileSync as rf2 } from "node:fs";

test("round 6 (review 3): a compile that COMPLETED with failures never delays the next change compile; only a compile that THREW does", () => {
  const B = 120_000, C = 900_000;
  // completed-with-failures (watermark advanced, lastStatus.ok false in the service): proceeds at once, state reset
  const done = watchGate({ attempts: 3, notBefore: 5e12 }, { lastCompileThrew: false, nowMs: 1000, baseMs: B, capMs: C });
  assert.deepEqual([done.proceed, done.state], [true, { attempts: 0, notBefore: 0 }]);
  // threw: the first call waits the base, then fires, then backs off
  let g = watchGate({ attempts: 0, notBefore: 0 }, { lastCompileThrew: true, nowMs: 1000, baseMs: B, capMs: C });
  assert.equal(g.proceed, false);
  g = watchGate(g.state, { lastCompileThrew: true, nowMs: 1000 + B, baseMs: B, capMs: C });
  assert.equal(g.proceed, true);
  assert.equal(g.state.notBefore, 1000 + B + 2 * B);
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  assert.ok(!/lastStatus\s*&&\s*lastStatus\.ok\s*===\s*false/.test(src), "the gate no longer reads lastStatus.ok");
  const catchAt = src.indexOf("lastCompileThrew = true;");
  assert.ok(catchAt > 0 && src.slice(catchAt - 400, catchAt + 120).includes("compile FAILED") || src.slice(catchAt - 1500, catchAt).includes("compile FAILED ("), "set only on the thrown-compile path");
  assert.equal(src.split("lastCompileThrew = true;").length - 1, 1);
});

test("round 6 (review 5): the state file is written atomically and an unreadable one fails closed; no file = no baseline", async () => {
  const d = mk2(join(tmpdir(), "hid-state-"));
  const f = join(d, ".wikistate.json");
  assert.deepEqual(await readStateFile(f), {}, "no file = a first run");
  await writeStateFile(f, { last_compile_iso: "2026-12-02T00:00:00.000Z", mode: "incremental" });
  assert.equal((await readStateFile(f)).last_compile_iso, "2026-12-02T00:00:00.000Z");
  assert.deepEqual(rd2(d), [".wikistate.json"], "no temp file left behind (written beside, renamed)");
  for (const bad of ["", "{\"last_compile_iso\": \"2026-12", "null", "[]", "not json"]) {
    wf2(f, bad);
    await assert.rejects(() => readStateFile(f), /unreadable/, `a state file ${JSON.stringify(bad)} must fail closed, not read as "no baseline"`);
  }
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  assert.ok(/const readState = \(\) => readStateFile\(STATE_FILE\)/.test(src));
  const ws = src.slice(src.indexOf("const writeState = async"), src.indexOf("let _stagedSwept"));
  assert.ok(ws.indexOf("writeIfChanged(FAILED_LEDGER") > 0 && ws.indexOf("writeIfChanged(FAILED_LEDGER") < ws.indexOf("await writeStateFile(STATE_FILE, s)"), "the copy for the way back is written before the state");
  assert.ok(/state file unreadable, retry/.test(src), "the watch retries an unreadable state file through the backoff instead of going quiet");
});

test("round 6 (review c): the ledger carries the visible leaves a withdrawn hub linked, and the orphan-leaf sweep keeps them while it is pending", () => {
  const led = mergeWithdrawn([], [{ slug: "content/notebooks/a/a", leaves: [uuid(8)] }, "content/notebooks/index"], 5);
  assert.deepEqual(led.map((e) => [e.slug, e.leaves]), [["content/notebooks/a/a", [uuid(8)]], ["content/notebooks/index", []]]);
  const src = readFileSync(fileURLToPath(new URL("./orphan-sweeps.mjs", import.meta.url)), "utf8"); // the sweeps moved there (rw-wiki-sweep-guard)
  const sweep = src.indexOf("async function sweepOrphanLeafPages()");
  const keep = src.indexOf("for (const id of e.leaves || []) keptSources.add(", sweep);
  const del = src.indexOf("for (const [dir, kept, isSource] of [", sweep);
  assert.ok(sweep > 0 && keep > sweep && del > keep, "the pending hub's leaves join the kept set BEFORE the delete loop");
});

import { readStateWithdrawingOnFailure, EPOCH_ISO } from "./state-file.mjs";
test("round 6 (coordinator): an unreadable state file withdraws EVERY hidden source's pages (epoch baseline) BEFORE the compile fails", async () => {
  const events = [];
  const boom = new Error("state file unreadable");
  await assert.rejects(() => readStateWithdrawingOnFailure({ read: async () => { throw boom; }, prelude: async (iso) => { events.push(`prelude ${iso}`); }, log: (m) => events.push("log") }), (e) => e === boom);
  assert.deepEqual(events, ["log", `prelude ${EPOCH_ISO}`], "the prelude ran with the epoch baseline, then the original error was thrown");
  // a readable file: no withdrawal, state returned
  events.length = 0;
  assert.deepEqual(await readStateWithdrawingOnFailure({ read: async () => ({ a: 1 }), prelude: async () => { events.push("prelude"); } }), { a: 1 });
  assert.deepEqual(events, []);
  // the epoch baseline reads every hidden source and withdraws their leaf, citing entities and referencing pages
  const withdrawn = [];
  await hiddenPrelude({ sinceIso: EPOCH_ISO, fetchHiddenSince: async (iso) => { assert.equal(iso, EPOCH_ISO); return [{ id: uuid(1) }, { id: uuid(2) }]; }, fetchEntityIds: async () => [], withdraw: async () => 0,
    fetchRows: async () => [{ slug: "content/notebooks/a/a", page_class: "note", frontmatter: {}, links: [] }], isRegenerable: regen, withdrawSlugs: async (s) => { withdrawn.push(...s); return s.length; } });
  assert.ok(withdrawn.includes(`content/source/${uuid(1)}`) && withdrawn.includes(`content/source/${uuid(2)}`) && withdrawn.includes("content/notebooks/a/a"));
  // a failing prelude also fails the compile (its own error wins)
  await assert.rejects(() => readStateWithdrawingOnFailure({ read: async () => { throw boom; }, prelude: async () => { throw new Error("prelude failed"); } }), /prelude failed/);
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  assert.ok(/readStateWithdrawingOnFailure\(\{ read: readState, prelude: runHiddenPrelude/.test(src), "compile() reads the state through it");
});

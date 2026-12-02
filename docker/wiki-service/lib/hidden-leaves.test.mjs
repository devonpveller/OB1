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
import { sweepHiddenSourceLeaves, hiddenIdsQuery, entitiesCitingNewlyHidden, hiddenSinceQuery, entitiesOfSourcesQuery } from "./hidden-leaves.mjs";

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

test("race: the change watermark is taken before the dirty set / sweeps read the database, never at the end of the compile", () => {
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8");
  const mark = src.indexOf("const compileWatermarkIso = new Date().toISOString();");
  const dirty = src.indexOf("const dirty = await dirtyEntityIds(prevIso);");
  const sweep = src.indexOf("await sweepHiddenSourceLeaves(");
  const state = src.indexOf("last_compile_iso: compileWatermarkIso");
  assert.ok(mark > 0 && dirty > mark && sweep > dirty && state > sweep, "mark < dirty set < hidden sweep < writeState(mark)");
  assert.ok(!/last_compile_iso:\s*new Date\(\)/.test(src), "writeState never stamps the end-of-compile time");
});

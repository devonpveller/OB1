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
import { sweepHiddenSourceLeaves, hiddenIdsQuery } from "./hidden-leaves.mjs";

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

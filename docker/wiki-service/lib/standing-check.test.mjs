// node --test docker/wiki-service/lib/standing-check.test.mjs
// rw-wiki-sweep-guard review 1 (F1): the compile's check of what STANDS, run for real when its record cannot be written. The block
// is cut out of wiki-service.mjs (that file starts a server when it is loaded) and run with the real guard, the real proof and the
// real decisions; the database's answers, the page removal and the state save are fakes. A page of an erased source that had to
// stay must not be remembered as withdrawn, or the next compile takes it for a page that is back for another reason and leaves it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyProof, citedIn, judgeStanding, standingSources } from "./hidden-leaves.mjs";
import { createSweepGuard, STATE_FILE } from "./sweep-guard.mjs";
import { proveGone } from "./sweep-proof.mjs";

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [KEPT, ERASED, HIDDEN, LACKING] = [uuid(1), uuid(2), uuid(3), uuid(4)]; // LACKING: it exists, but the list of sources came without it

const service = readFileSync(new URL("../wiki-service.mjs", import.meta.url), "utf8");
const FROM = "      if (srcErr) throw srcErr;\n";
const TO = "      await save({ standing: j.next });\n";
function standingBlock() {
  const text = service.replace(/\r\n/g, "\n");
  assert.equal(text.split(FROM).length, 2, "the start of the standing check is where this test looks for it");
  assert.equal(text.split(TO).length, 2, "and its end");
  return text.slice(text.indexOf(FROM), text.indexOf(TO) + TO.length);
}

function world() {
  const dir = mkdtempSync(join(tmpdir(), "standing-check-"));
  const w = { dir, st: { standing: {}, urgent: [] }, removed: [] };
  // slug -> the ids its file and its row name
  w.pages = new Map([["content/person/erased", new Set([ERASED])], ["content/person/hidden", new Set([HIDDEN])], ["content/person/good", new Set([KEPT])]]);
  const srcList = [{ id: KEPT, retraction_committed_at: null }, { id: HIDDEN, retraction_committed_at: "2026-12-01T00:00:00Z" }];
  const guard = createSweepGuard({ dir, notify: async () => true, forget: () => {}, log: () => {} });
  const save = async (patch) => { w.st = { ...w.st, ...patch }; };
  const deps = {
    srcErr: null, srcList, rowCites: w.pages, sweepLeaves: { cites: w.pages }, isRegenerable: () => true, sweepGuard: guard,
    standingSources, applyProof, judgeStanding, citedIn, save, WIKI_GIT_DIR: dir, WAITS: {},
    proveIds: async ({ sources }) => ({ sources: (await proveGone({ ids: sources, known: srcList.map((r) => r.id), lookup: async (l) => [...srcList, { id: LACKING }].filter((r) => l.includes(r.id)) })).gone }),
    linkData: { entities: [] }, entitySlug: () => "", slugifyEntity: () => "", recordWithdrawn: () => {}, makeUrgent: (s) => s, putOnRecord: (s) => s,
    withdrawSlugPages: async ({ slugs }) => { for (const s of slugs) { w.pages.delete(s); w.removed.push(s); } }, rm: async () => {}, deleteWithdrawnRows: async () => {},
    console: { log: () => {}, error: () => {} },
  };
  const AsyncFunction = (async () => {}).constructor;
  const run = new AsyncFunction(...Object.keys(deps), "st", `let waiting = 0, tail = "", standingHeld = null;\n${standingBlock()}\nreturn standingHeld;`);
  w.compile = async () => { await guard.begin(); w.removed = []; w.held = await run(...Object.values(deps), w.st); return w.removed; };
  w.failed = guard.failed;
  w.done = () => rmSync(dir, { recursive: true, force: true });
  return w;
}

test("the standing check withdraws at once the pages of a source proven gone and of a hidden one, and no other", async () => {
  const w = world();
  assert.deepEqual((await w.compile()).sort(), ["content/person/erased", "content/person/hidden"]);
  assert.deepEqual([...w.pages.keys()], ["content/person/good"]);
  w.done();
});

test("its record cannot be written: the erased source's page stays this once, the hidden one's still goes", async () => {
  const w = world();
  mkdirSync(join(w.dir, STATE_FILE)); // a folder where the state file belongs: every write fails
  assert.deepEqual(await w.compile(), ["content/person/hidden"], "no record, no delete; a hidden source never waits for the record");
  assert.ok(w.failed() > 0, "the failure is counted, so the compile ends unfinished and comes again");
  w.done();
});

test("a page that stayed for want of a record is not remembered as withdrawn: the first compile that can write withdraws it", async () => {
  const w = world();
  mkdirSync(join(w.dir, STATE_FILE));
  await w.compile(); await w.compile();
  assert.ok(w.pages.has("content/person/erased"));
  assert.equal("content/person/erased" in w.st.standing, false, "nothing says it was withdrawn");
  rmSync(join(w.dir, STATE_FILE), { recursive: true });
  assert.deepEqual(await w.compile(), ["content/person/erased"], "the text of the erased source is readable no longer than that");
  w.done();
});

test("a page whose source is only missing from the list stays, and the compile result gets the held clean-up (T54)", async () => {
  const w = world(); w.pages.set("content/person/lacking", new Set([LACKING]));
  assert.ok(!(await w.compile()).includes("content/person/lacking"));
  assert.match(w.held, /^1 of 4 pages that name sources: the database's list of sources lacked/);
  w.done();
});

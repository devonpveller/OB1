// node --test docker/wiki-service/lib/state-baseline.test.mjs
// rw-v8-chores chore 3 (wiki-hidden-source review F1): with NO state file the compile used to skip the hidden-source prelude
// (a null baseline returned [] at once) and ran a batch-limited full rebuild, so pages built before a hide kept the hidden title.
// The prelude must run with the epoch baseline whenever there is no watermark. Fail closed.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStateFile, readStateWithdrawingOnFailure, EPOCH_ISO, preludeBaseline } from "./state-file.mjs";
import { hiddenPrelude } from "./hidden-leaves.mjs";

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HIDDEN = [uuid(1), uuid(2)];

// The compile's state -> prelude steps, wired exactly as wiki-service.mjs wires them (readState, withdraw-on-failure, baseline,
// prelude). `db` plays the readers: hidden sources with the time they were hidden; the pages built before the hide.
function harness({ stateFile, preludeFails = false }) {
  const calls = [];
  const pages = new Map([[`content/source/${HIDDEN[0]}`, "Hidden Title One"], [`content/source/${HIDDEN[1]}`, "Hidden Title Two"], ["content/notebooks/hub", "hub citing Hidden Title One"], ["content/source/visible", "ok"]]);
  const prelude = async (sinceIso) => {
    calls.push(sinceIso);
    if (preludeFails) throw new Error("prelude failed");
    return hiddenPrelude({
      sinceIso,
      fetchHiddenSince: async (iso) => (iso === EPOCH_ISO ? HIDDEN.map((id) => ({ id })) : []),
      fetchEntityIds: async () => [{ entity_id: "e1" }],
      withdraw: async (ids) => { pages.delete("content/entity/e1"); return ids.length; },
      fetchRows: async () => [{ slug: "content/notebooks/hub", page_class: "note", frontmatter: {}, links: HIDDEN.map((id) => `content/source/${id}`) }],
      isRegenerable: (rel) => rel === "content/notebooks/hub.md",
      withdrawSlugs: async (slugs) => { for (const s of slugs) pages.delete(s); return slugs.length; },
    });
  };
  const run = async () => {
    const state = await readStateWithdrawingOnFailure({ read: () => readStateFile(stateFile), prelude });
    const prevIso = state.last_compile_iso || null;
    const hiddenCiting = await prelude(preludeBaseline(prevIso));
    return { prevIso, hiddenCiting };
  };
  return { calls, pages, run };
}
const tmpState = () => join(mkdtempSync(join(tmpdir(), "state-base-")), ".wikistate.json");

test("preludeBaseline: no watermark -> epoch; a watermark is kept as it is", () => {
  assert.equal(preludeBaseline(null), EPOCH_ISO);
  assert.equal(preludeBaseline(undefined), EPOCH_ISO);
  assert.equal(preludeBaseline(""), EPOCH_ISO);
  assert.equal(preludeBaseline("2026-12-02T00:00:00.000Z"), "2026-12-02T00:00:00.000Z");
});

test("(a) NO state file: the prelude runs once with the epoch baseline and withdraws every hidden leaf and the referencing hub; the full rebuild still follows (prevIso stays null)", async () => {
  const h = harness({ stateFile: tmpState() });
  const { prevIso, hiddenCiting } = await h.run();
  assert.deepEqual(h.calls, [EPOCH_ISO]);
  assert.equal(prevIso, null, "dirtyEntityIds still sees no baseline, so the batch-limited full rebuild proceeds");
  assert.deepEqual(hiddenCiting, ["e1"]);
  assert.deepEqual([...h.pages.keys()].sort(), ["content/source/visible"], "the planted hidden titles are gone from every page built before the hide");
});

test("(b) a readable state file with a watermark: the prelude runs with that watermark, not the epoch", async () => {
  const f = tmpState();
  writeFileSync(f, JSON.stringify({ last_compile_iso: "2026-12-02T00:00:00.000Z", last_commit: "abc" }));
  const h = harness({ stateFile: f });
  const { prevIso } = await h.run();
  assert.deepEqual(h.calls, ["2026-12-02T00:00:00.000Z"]);
  assert.equal(prevIso, "2026-12-02T00:00:00.000Z");
});

test("(c) an unreadable file: the prelude runs with the epoch, then the original error is thrown (unchanged)", async () => {
  const f = tmpState();
  writeFileSync(f, "not json");
  const h = harness({ stateFile: f });
  await assert.rejects(() => h.run(), /unreadable/);
  assert.deepEqual(h.calls, [EPOCH_ISO], "one prelude, and the compile stops there");
  assert.deepEqual([...h.pages.keys()].sort(), ["content/source/visible"]);
});

test("(d) a failing prelude with no file fails the compile at once: nothing after it runs, so no recipe and no watermark write", async () => {
  const h = harness({ stateFile: tmpState(), preludeFails: true });
  await assert.rejects(() => h.run(), /prelude failed/);
  assert.deepEqual(h.calls, [EPOCH_ISO]);
});

test("the unreadable-file message no longer routes the operator into an unguarded 'delete it'", async () => {
  const f = tmpState();
  writeFileSync(f, "{");
  await assert.rejects(() => readStateFile(f), (e) => /unreadable/.test(e.message) && /withdraws every hidden source/.test(e.message));
});

test("wiring: wiki-service.mjs gives the prelude the epoch baseline when there is no watermark, and still gives dirtyEntityIds the raw one", () => {
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
  assert.ok(/import \{[^}]*\bpreludeBaseline\b[^}]*\} from "\.\/lib\/state-file\.mjs"/.test(src), "preludeBaseline is imported");
  assert.ok(/await runHiddenPrelude\(preludeBaseline\(prevIso\)\)/.test(src), "the compile's prelude call takes the baseline");
  assert.ok(/await dirtyEntityIds\(prevIso, hiddenInfo\.hiddenCiting\)/.test(src), "the dirty set still reads the raw watermark (null = full rebuild)");
  assert.ok(!/runHiddenPrelude\(prevIso\)/.test(src), "the bare prevIso call is gone");
});

// node --test docker/wiki-service/lib/state-baseline.test.mjs
// rw-v8-chores chore 3 (wiki-hidden-source review F1): with NO state file the compile used to skip the hidden-source prelude
// (a null baseline returned [] at once) and ran a batch-limited full rebuild, so pages built before a hide kept the hidden title.
// Since rw-wiki-compile-portions a missing file is the loop's matter (diffHidden: no mark and no list = every hidden source,
// hidden-leaves.test.mjs); an UNREADABLE one is still answered here, with the epoch. Fail closed.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStateFile, readStateWithdrawingOnFailure, EPOCH_ISO } from "./state-file.mjs";
import { hiddenPrelude } from "./hidden-leaves.mjs";

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HIDDEN = [uuid(1), uuid(2)];

// The compile's state -> prelude step, wired as wiki-service.mjs wires it (readState, withdraw-on-failure,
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
    return { prevIso };
  };
  return { calls, pages, run };
}
const tmpState = () => join(mkdtempSync(join(tmpdir(), "state-base-")), ".wikistate.json");

test("no state file, or a readable one: the mark as it is, and reading it withdraws nothing (the loop does, by state: hidden-leaves.test.mjs)", async () => {
  const none = harness({ stateFile: tmpState() });
  assert.deepEqual([await none.run(), none.calls], [{ prevIso: null }, []]);
  const f = tmpState();
  writeFileSync(f, JSON.stringify({ last_compile_iso: "2026-12-02T00:00:00.000Z", last_commit: "abc" }));
  const h = harness({ stateFile: f });
  assert.deepEqual([await h.run(), h.calls], [{ prevIso: "2026-12-02T00:00:00.000Z" }, []]);
});

test("(c) an unreadable file: the prelude runs with the epoch, then the original error is thrown (unchanged)", async () => {
  const f = tmpState();
  writeFileSync(f, "not json");
  const h = harness({ stateFile: f });
  await assert.rejects(() => h.run(), /unreadable/);
  assert.deepEqual(h.calls, [EPOCH_ISO], "one prelude, and the compile stops there");
  assert.deepEqual([...h.pages.keys()].sort(), ["content/source/visible"]);
});

test("(d) an unreadable file and a failing prelude: the compile fails, the pages stay for the next try", async () => {
  const f = tmpState();
  writeFileSync(f, "not json");
  const h = harness({ stateFile: f, preludeFails: true });
  await assert.rejects(() => h.run(), /prelude failed/);
  assert.deepEqual(h.calls, [EPOCH_ISO]);
});

test("the unreadable-file message no longer routes the operator into an unguarded 'delete it'", async () => {
  const f = tmpState();
  writeFileSync(f, "{");
  await assert.rejects(() => readStateFile(f), (e) => /unreadable/.test(e.message) && /withdraws every hidden source/.test(e.message));
});

test("wiring: wiki-service.mjs hands the prelude the sources that became hidden, and with an unreadable file the epoch", () => {
  const src = readFileSync(fileURLToPath(new URL("../wiki-service.mjs", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
  assert.ok(/diffHidden\(s\.hidden_seen, await readById\([^\n]*hiddenListQuery\), s\.last_compile_iso\)/.test(src), "by state (hidden-leaves.test.mjs: no list and no mark = every hidden source)");
  assert.ok(/await runHiddenPrelude\("listed", d\.fresh\)/.test(src));
  assert.ok(/readStateWithdrawingOnFailure\(\{ read: readState, prelude: runHiddenPrelude/.test(src));
});

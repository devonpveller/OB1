// node --test docker/wiki-service/lib/sweep-told.test.mjs
// rw-wiki-sweep-guard review 1 (D1): "told" belongs to WHAT was told, not to the step. RED at 23dd69d6.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSweepGuard, STATE_FILE, RELEASE_FILE } from "./sweep-guard.mjs";

const names = (n, from = 0) => Array.from({ length: n }, (_, i) => `x${from + i}`);
function world() {
  const dir = mkdtempSync(join(tmpdir(), "sweep-told-")); const sent = [];
  const g = createSweepGuard({ dir, notify: async (n) => { sent.push(n.error); return true; }, forget: () => {}, log: () => {} });
  const compile = async (candidates, basisEmpty = false) => {
    g.beginCompile(); await g.tell();
    const r = await g.check({ step: "entity", label: "entity pages", candidates, total: 3000, basisEmpty, reason: "the database listed no entity with links" });
    await g.tell({ final: true }); return r;
  };
  return { dir, sent, compile, release: () => copyFileSync(join(dir, STATE_FILE), join(dir, RELEASE_FILE)), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a told hold of 300 pages, then an EMPTY list holds all 3,000: the person is told of that too", async () => {
  const w = world();
  await w.compile(names(300)); assert.equal(w.sent.length, 1);
  await w.compile(names(300)); assert.equal(w.sent.length, 1, "the same hold is told once");
  await w.compile(names(3000), true);
  assert.equal(w.sent.length, 2); assert.match(w.sent[1], /3000 of 3000/); assert.match(w.sent[1], /listed no entity with links/);
  await w.compile(names(3000), true); assert.equal(w.sent.length, 2, "and that one once");
  w.done();
});

test("a told hold that grows from 300 to 2,000 pages for the same reason is told again", async () => {
  const w = world();
  await w.compile(names(300)); await w.compile(names(2000));
  assert.equal(w.sent.length, 2); assert.match(w.sent[1], /2000 of 3000/);
  w.done();
});

test("after a release was used, what the same step holds back next is a new hold and is told", async () => {
  const w = world();
  await w.compile(names(300)); w.release();
  const r = await w.compile(names(1000));
  assert.equal(r.remove.length, 300); assert.equal(r.held.count, 700);
  assert.equal(w.sent.length, 2, "the notice of the first hold promised 'if more is held back after that'");
  w.done();
});

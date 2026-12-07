// node --test recipes/_shared/source-leaf.hidden.test.mjs
// rw-wiki-hidden-source: a suppressed or cut-loose source must never get a leaf page. "Hidden" is the database's own
// derivation (public.source_lifecycle_state, init-research-contract.sql): a committed retraction (retraction_committed_at)
// is suppressed, and unlinked is a suppressed source whose dependence reached zero - so hidden == retraction_committed_at set.
// unlinked_at alone (no committed retraction) is 'active'; suppression_reason alone is a PENDING retract, still visible.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const vault = mkdtempSync(join(tmpdir(), "hid-leaf-"));
process.env.WIKI_GIT_DIR = vault;
process.env.OPEN_BRAIN_URL = "http://127.0.0.1:9"; // never answers: leaf files are written first, rows queued only
const { writeSourceLeaves, renderSourceLeaf, isHiddenSource } = await import("./source-leaf.mjs");

const base = (id, extra = {}) => ({ id, title: `Title ${id}`, url: `https://example.org/${id}`, content: `Body of ${id}`, content_type: "web", ...extra });
const A = "00000000-0000-4000-8000-0000000000a1"; // visible
const S = "00000000-0000-4000-8000-0000000000a2"; // suppressed
const U = "00000000-0000-4000-8000-0000000000a3"; // cut loose (suppressed + unlinked)
const P = "00000000-0000-4000-8000-0000000000a4"; // reason typed, retraction not committed: still visible
const L = "00000000-0000-4000-8000-0000000000a5"; // unlinked_at without a committed retraction: the database says 'active'
const rows = [
  base(A),
  base(S, { retraction_committed_at: "2026-11-01T00:00:00Z", suppression_reason: "wrong" }),
  base(U, { retraction_committed_at: "2026-11-01T00:00:00Z", unlinked_at: "2026-11-02T00:00:00Z" }),
  base(P, { suppression_reason: "pending" }),
  base(L, { unlinked_at: "2026-11-02T00:00:00Z" }),
];

test("isHiddenSource mirrors source_lifecycle_state: only a committed retraction hides", () => {
  assert.deepEqual(rows.map(isHiddenSource), [false, true, true, false, false]);
  assert.equal(isHiddenSource(null), false);
});

test("a suppressed or cut-loose source gets no leaf file; visible sources are written", () => {
  const out = join(vault, "content");
  const n = writeSourceLeaves(rows, out);
  const has = (id) => existsSync(join(out, "source", `${id}.md`));
  assert.deepEqual([A, S, U, P, L].map(has), [true, false, false, true, true]);
  assert.equal(n, 3, "the count is of leaves written");
  const body = readFileSync(join(out, "source", `${A}.md`), "utf8");
  assert.equal(body, renderSourceLeaf(rows[0]), "a visible leaf renders exactly as before");
  assert.ok(!existsSync(join(out, "source", `${S}.md`)));
});

test("restoring the source (the retraction cleared) brings its leaf back on the next write", () => {
  const out = join(vault, "content2");
  const hidden = base("00000000-0000-4000-8000-0000000000a6", { retraction_committed_at: "2026-11-01T00:00:00Z" });
  assert.equal(writeSourceLeaves([hidden], out), 0);
  assert.ok(!existsSync(join(out, "source", `${hidden.id}.md`)));
  const restored = { ...hidden, retraction_committed_at: null, suppression_reason: null, unlinked_at: null };
  assert.equal(writeSourceLeaves([restored], out), 1);
  assert.equal(readFileSync(join(out, "source", `${hidden.id}.md`), "utf8"), renderSourceLeaf(restored));
});

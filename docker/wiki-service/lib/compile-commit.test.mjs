// node --test docker/wiki-service/lib/compile-commit.test.mjs
// rw-vault-commit-scope: the compile's commit (and its RECOVERY commit, the same function) holds only what the compile
// generates; a person's note, a document draft and a file somebody else staged stay out and stay where they were; the
// next pull --rebase still finds a tree it can rebase.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { commitGenerated, generatedChanges, isPersonNote, parseStatusZ } from "./compile-commit.mjs";

const pexec = promisify(execFile);
// git may still be running its detached `gc --auto` in the vault when a test ends (Linux: ENOTEMPTY on .git): retry the removal
const cleanup = (d) => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const sh = (d, ...a) => execFileSync("git", ["-C", d, ...a], { encoding: "utf8" });
function put(d, rel, text) {
  mkdirSync(dirname(join(d, rel)), { recursive: true });
  writeFileSync(join(d, rel), text);
}
function vault() {
  const d = mkdtempSync(join(tmpdir(), "compile-commit-"));
  sh(d, "init", "-q", "-b", "main");
  sh(d, "config", "user.email", "wiki@lab.local");
  sh(d, "config", "user.name", "openbrain-wiki");
  sh(d, "config", "gc.auto", "0"); // no detached housekeeping writing into the vault while a test removes it
  sh(d, "config", "maintenance.auto", "false");
  put(d, "notes/README.md", "# Notes\n");
  put(d, "content/index.md", "index\n");
  put(d, "content/notebooks/nb1/nb1.md", "hub v1\n");
  put(d, "content/notebooks/nb1/nb1-note-aaaa1111.md", "alice structured note v1\n");
  put(d, "notes/notebooks/nb1/mine.md", "bob note v1\n");
  put(d, "documents/bob.md", "bob doc v1\n");
  sh(d, "add", "-A");
  sh(d, "commit", "-q", "-m", "seed");
  return d;
}
const gitFor = (d) => (args) => pexec("git", ["-C", d, ...args], { maxBuffer: 8 * 1024 * 1024 });
const headFiles = (d) => sh(d, "show", "--no-renames", "--name-only", "--format=", "HEAD").split("\n").filter(Boolean).sort();
const staged = (d) => sh(d, "diff", "--cached", "--name-only").split("\n").filter(Boolean);

test("isPersonNote: a person's note is any note-tree file except the notebook's own hub page", () => {
  for (const p of ["notes/notebooks/nb1/x.md", "notes/notebooks/nb1/nb1.md", "content/notebooks/nb1/nb1-note-aaaa1111.md", "content/notebooks/nb1/sub/nb1.md", "content/notebooks/nb1/x.md"]) {
    assert.equal(isPersonNote(p), true, p);
  }
  for (const p of ["content/notebooks/nb1/nb1.md", "content/person/ada.md", "content/index.md", ".gitignore", "notes/README.md"]) {
    assert.equal(isPersonNote(p), false, p);
  }
});

test("parseStatusZ reads -z porcelain, spaces and all", () => {
  assert.deepEqual(parseStatusZ(" M content/a b.md\0?? content/c.md\0"), ["content/a b.md", "content/c.md"]);
});

test("the compile commit lists no note path and nothing outside what it generated; the notes stay uncommitted, staged files stay staged", async () => {
  const d = vault();
  try {
    put(d, "content/person/ada.md", "generated\n");
    put(d, "content/notebooks/nb1/nb1.md", "hub v2\n");
    rmSync(join(d, "content/index.md")); // a swept page: a deletion is the compile's too
    put(d, ".gitignore", ".wikistate.json\n");
    // dirt that is NOT the compile's
    put(d, "content/notebooks/nb1/nb1-note-aaaa1111.md", "alice structured note v2 UNCOMMITTED\n");
    put(d, "content/notebooks/nb1/nb1-note-bbbb2222.md", "bob NEW structured note UNCOMMITTED\n");
    put(d, "notes/notebooks/nb1/mine.md", "bob note v2 UNCOMMITTED\n");
    put(d, "documents/bob.md", "bob doc v2 draft\n");
    put(d, "documents/third.md", "staged by a third party\n");
    sh(d, "add", "--", "documents/third.md");
    const r = await commitGenerated(gitFor(d), d, "wiki compile T (test) - x");
    assert.equal(r.committed, true);
    assert.deepEqual(headFiles(d), [".gitignore", "content/index.md", "content/notebooks/nb1/nb1.md", "content/person/ada.md"]);
    assert.equal(sh(d, "log", "-1", "--format=%s"), "wiki compile T (test) - x\n");
    assert.deepEqual(staged(d), ["documents/third.md"], "the third party's staged file is still staged and was not committed");
    assert.match(readFileSync(join(d, "content/notebooks/nb1/nb1-note-aaaa1111.md"), "utf8"), /UNCOMMITTED/);
    assert.ok(existsSync(join(d, "content/notebooks/nb1/nb1-note-bbbb2222.md")));
    assert.match(sh(d, "status", "--porcelain"), /notes\/notebooks\/nb1\/mine\.md/);
    assert.match(sh(d, "status", "--porcelain"), /documents\/bob\.md/);
    // a second compile with nothing new of its own makes no commit
    const before = sh(d, "rev-parse", "HEAD");
    assert.equal((await commitGenerated(gitFor(d), d, "again")).committed, false);
    assert.equal(sh(d, "rev-parse", "HEAD"), before);
  } finally { cleanup(d); }
});

test("the RECOVERY commit is the same function: a recipe that wrote and threw leaves a person's note out", async () => {
  const d = vault();
  try {
    put(d, "content/person/partial.md", "half-written by the recipe\n");
    put(d, "notes/notebooks/nb1/mine.md", "bob note, uncommitted\n");
    put(d, "content/notebooks/nb1/nb1-note-cccc3333.md", "alice note, uncommitted\n");
    const r = await commitGenerated(gitFor(d), d, "wiki compile RECOVERY T - partial work after error: boom");
    assert.equal(r.committed, true);
    assert.deepEqual(headFiles(d), ["content/person/partial.md"]);
    assert.deepEqual(await generatedChanges(gitFor(d), d), [], "nothing generated is left dirty");
  } finally { cleanup(d); }
});

test("a staged untracking of an old ledger (ensureRepo's `git rm --cached`, file still on disk) is left staged and does not break the commit", async () => {
  const d = vault();
  try {
    put(d, "content/.unsynced-rows.json", "[]\n");
    sh(d, "add", "-f", "--", "content/.unsynced-rows.json");
    sh(d, "commit", "-q", "-m", "an earlier image tracked a ledger");
    sh(d, "rm", "--cached", "-q", "--", "content/.unsynced-rows.json");
    writeFileSync(join(d, ".git/info/exclude"), "content/.unsynced-rows.json\n"); // the vault .gitignore lists it
    put(d, "content/person/ada.md", "generated\n");
    const r = await commitGenerated(gitFor(d), d, "compile");
    assert.equal(r.committed, true);
    assert.deepEqual(headFiles(d), ["content/person/ada.md"]);
    assert.deepEqual(staged(d), ["content/.unsynced-rows.json"], "the untracking stays staged");
  } finally { cleanup(d); }
});

test("the next pull --rebase (with --autostash) still succeeds while a person's note and a draft sit uncommitted", async () => {
  const d = vault();
  const remote = mkdtempSync(join(tmpdir(), "compile-remote-"));
  const other = mkdtempSync(join(tmpdir(), "compile-other-"));
  try {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    sh(d, "remote", "add", "origin", remote);
    sh(d, "push", "-q", "origin", "main");
    execFileSync("git", ["clone", "-q", remote, other]);
    sh(other, "config", "user.email", "o@lab.local");
    sh(other, "config", "user.name", "other");
    put(other, "content/person/remote.md", "from the remote\n");
    sh(other, "add", "-A");
    sh(other, "commit", "-q", "-m", "remote work");
    sh(other, "push", "-q", "origin", "main");
    put(d, "content/person/ada.md", "generated\n");
    put(d, "notes/notebooks/nb1/mine.md", "bob note, uncommitted\n");
    put(d, "documents/bob.md", "bob doc, draft\n");
    await commitGenerated(gitFor(d), d, "compile");
    sh(d, "fetch", "-q", "origin", "main");
    sh(d, "rebase", "--autostash", "origin/main");
    assert.ok(existsSync(join(d, "content/person/remote.md")), "the remote's page arrived");
    assert.match(readFileSync(join(d, "notes/notebooks/nb1/mine.md"), "utf8"), /uncommitted/);
    assert.match(readFileSync(join(d, "documents/bob.md"), "utf8"), /draft/);
    assert.deepEqual(headFiles(d), ["content/person/ada.md"]);
  } finally { for (const x of [d, remote, other]) cleanup(x); }
});

test("wiki-service.mjs: both compile commits go through commitGenerated; only the initial-repo commit still adds everything", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "wiki-service.mjs"), "utf8").replace(/\r\n/g, "\n");
  assert.equal((src.match(/commitGenerated\(git, WIKI_GIT_DIR/g) || []).length, 2, "the compile commit and the RECOVERY commit");
  const adds = [...src.matchAll(/git\(\["add", "-A"\]\)/g)];
  assert.equal(adds.length, 1, "one `git add -A` is left");
  assert.match(src.slice(src.lastIndexOf("if (freshRepo)"), adds[0].index), /freshRepo/, "and it is the initial-repo commit");
  assert.match(src, /rebaseKeepingDrafts\(/, "the pull goes through lib/pull-rebase.mjs, not a bare `rebase --autostash`");
  assert.doesNotMatch(src, /"rebase", "--autostash"/);
});

// w4 (fix round 1): the compile names its paths LITERALLY. A generated file whose NAME is a glob (a notebook called `*` has the
// hub content/notebooks/*/*.md) must commit only itself: without --literal-pathspecs the same pathspec also matches a person's
// uncommitted note under content/notebooks/nb1/, which would ride in the compile's commit. (Linux: `*` is not a Windows name.)
test("a generated path that is a glob commits only itself, never the person's note it would match", { skip: process.platform === "win32" }, async () => {
  const d = vault();
  try {
    put(d, "content/notebooks/*/*.md", "generated hub of a notebook named star\n");
    put(d, "content/notebooks/nb1/nb1-note-aaaa1111.md", "alice structured note, UNCOMMITTED GLOB MARKER\n");
    const r = await commitGenerated(gitFor(d), d, "compile");
    assert.equal(r.committed, true);
    assert.deepEqual(headFiles(d), ["content/notebooks/*/*.md"]);
    assert.doesNotMatch(sh(d, "log", "-p", "--format="), /GLOB MARKER/);
    assert.match(sh(d, "status", "--porcelain"), /nb1-note-aaaa1111\.md/, "the person's note is still uncommitted");
  } finally { cleanup(d); }
});

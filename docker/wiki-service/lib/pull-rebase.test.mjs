// node --test docker/wiki-service/lib/pull-rebase.test.mjs
// rw-vault-commit-scope fix round 1 (finding 6): the compile's rebase never turns a person's draft into conflict markers and
// never leaves a third party's staged change unstaged.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { rebaseKeepingDrafts, repairUnmerged } from "./pull-rebase.mjs";

const pexec = promisify(execFile);
const cleanup = (d) => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const sh = (d, ...a) => execFileSync("git", ["-C", d, "-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@lab.local", ...a], { encoding: "utf8" });
const put = (d, rel, text) => { mkdirSync(dirname(join(d, rel)), { recursive: true }); writeFileSync(join(d, rel), text); };
const read = (d, rel) => readFileSync(join(d, rel), "utf8");
const gitFor = (d) => (args) => pexec("git", ["-C", d, ...args], { maxBuffer: 8 * 1024 * 1024 });
const staged = (d) => sh(d, "diff", "--cached", "--name-only").split("\n").filter(Boolean).sort();

// a vault with a bare remote, and a second clone that moves the remote
function setup(remoteChange) {
  const d = mkdtempSync(join(tmpdir(), "pr-vault-")), bare = mkdtempSync(join(tmpdir(), "pr-bare-")), other = mkdtempSync(join(tmpdir(), "pr-other-"));
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  sh(d, "init", "-q", "-b", "main"); sh(d, "config", "core.autocrlf", "false");
  sh(d, "config", "gc.auto", "0"); sh(d, "config", "maintenance.auto", "false");
  sh(d, "config", "user.name", "lab"); sh(d, "config", "user.email", "lab@lab.local"); // gitFor() runs git without the -c identity of sh(): a clean container has none
  put(d, "documents/k1/doc.md", "doc0\n"); put(d, "notes/n.md", "n0\n"); put(d, "content/person/p.md", "p0\n");
  sh(d, "add", "-A"); sh(d, "commit", "-q", "-m", "seed");
  sh(d, "remote", "add", "origin", bare); sh(d, "push", "-q", "origin", "main");
  execFileSync("git", ["clone", "-q", "-c", "core.autocrlf=false", bare, other]);
  put(other, remoteChange[0], remoteChange[1]);
  sh(other, "add", "-A"); sh(other, "commit", "-q", "-m", "remote"); sh(other, "push", "-q", "origin", "main");
  sh(d, "fetch", "-q", "origin", "main");
  return { d, bare, other, all: [d, bare, other] };
}
const noMarkers = (t) => assert.doesNotMatch(t, /<<<<<<<|>>>>>>>/);

test("the remote changed the SAME file as a person's draft: the rebase is skipped, the draft is byte-for-byte intact, no markers, nothing unmerged, no stash", async () => {
  const { d, all } = setup(["documents/k1/doc.md", "REMOTE changed doc\n"]);
  try {
    put(d, "documents/k1/doc.md", "PERSON DRAFT doc\n");
    const r = await rebaseKeepingDrafts(gitFor(d), "origin/main");
    assert.equal(r.ok, false);
    assert.equal(r.skipped, true);
    assert.deepEqual(r.overlap, ["documents/k1/doc.md"]);
    assert.equal(read(d, "documents/k1/doc.md"), "PERSON DRAFT doc\n");
    assert.equal(sh(d, "diff", "--name-only", "--diff-filter=U").trim(), "", "nothing unmerged");
    assert.equal(sh(d, "stash", "list").trim(), "", "no autostash left behind");
    // the next commit of that document (as the workbench does it) holds the draft, not markers
    sh(d, "add", "--", "documents/k1/doc.md"); sh(d, "commit", "-q", "--only", "-m", "documents: commit doc", "--", "documents/k1/doc.md");
    noMarkers(sh(d, "show", "HEAD:documents/k1/doc.md"));
    assert.equal(sh(d, "show", "HEAD:documents/k1/doc.md"), "PERSON DRAFT doc\n");
  } finally { all.forEach(cleanup); }
});

test("the remote changed ANOTHER file: the rebase runs, the remote's work arrives, every draft is intact, a third party's staged files stay staged", async () => {
  const { d, all } = setup(["content/person/q.md", "remote q\n"]);
  try {
    put(d, "content/person/p.md", "p1 local compile\n"); sh(d, "add", "-A"); sh(d, "commit", "-q", "-m", "local compile");
    put(d, "documents/k1/doc.md", "PERSON DRAFT doc\n"); // tracked, unstaged
    put(d, "notes/n.md", "STAGED n\n"); sh(d, "add", "--", "notes/n.md"); // a third party's staged modification
    put(d, "documents/k2/new.md", "STAGED new\n"); sh(d, "add", "--", "documents/k2/new.md"); // and a staged new file
    put(d, "notes/untracked.md", "UNTRACKED\n");
    const r = await rebaseKeepingDrafts(gitFor(d), "origin/main");
    assert.equal(r.ok, true);
    assert.equal(read(d, "content/person/q.md"), "remote q\n");
    assert.equal(read(d, "documents/k1/doc.md"), "PERSON DRAFT doc\n");
    assert.equal(read(d, "notes/n.md"), "STAGED n\n");
    assert.equal(read(d, "notes/untracked.md"), "UNTRACKED\n");
    assert.deepEqual(staged(d), ["documents/k2/new.md", "notes/n.md"], "the staged changes are still staged");
    noMarkers(read(d, "documents/k1/doc.md"));
  } finally { all.forEach(cleanup); }
});

test("the rebase itself conflicts (local commit against the remote): aborted, the history is as it was, drafts intact and staged files still staged", async () => {
  const { d, all } = setup(["content/person/p.md", "REMOTE p\n"]);
  try {
    put(d, "content/person/p.md", "LOCAL p conflicting\n"); sh(d, "add", "-A"); sh(d, "commit", "-q", "-m", "local compile");
    const head = sh(d, "rev-parse", "HEAD");
    put(d, "documents/k1/doc.md", "PERSON DRAFT doc\n");
    put(d, "notes/n.md", "STAGED n\n"); sh(d, "add", "--", "notes/n.md");
    const r = await rebaseKeepingDrafts(gitFor(d), "origin/main");
    assert.equal(r.ok, false);
    assert.equal(sh(d, "rev-parse", "HEAD"), head, "HEAD is where it was");
    assert.equal(read(d, "documents/k1/doc.md"), "PERSON DRAFT doc\n");
    assert.equal(read(d, "content/person/p.md"), "LOCAL p conflicting\n");
    assert.deepEqual(staged(d), ["notes/n.md"]);
    assert.equal(sh(d, "diff", "--name-only", "--diff-filter=U").trim(), "");
  } finally { all.forEach(cleanup); }
});

test("repairUnmerged: a stash re-apply that conflicted anyway is put back as the person's text, unstaged, no markers, stash dropped", async () => {
  const d = mkdtempSync(join(tmpdir(), "pr-repair-"));
  try {
    sh(d, "init", "-q", "-b", "main"); sh(d, "config", "core.autocrlf", "false"); sh(d, "config", "user.name", "lab"); sh(d, "config", "user.email", "lab@lab.local");
    put(d, "documents/doc.md", "doc0\n"); sh(d, "add", "-A"); sh(d, "commit", "-q", "-m", "seed");
    put(d, "documents/doc.md", "PERSON DRAFT\n"); sh(d, "stash", "push", "-q");
    put(d, "documents/doc.md", "UPSTREAM\n"); sh(d, "commit", "-aq", "-m", "upstream");
    try { sh(d, "stash", "apply", "-q"); } catch { /* conflicts: the point */ }
    assert.match(sh(d, "status", "--porcelain"), /^UU /m);
    assert.deepEqual(await repairUnmerged(gitFor(d)), ["documents/doc.md"]);
    assert.equal(read(d, "documents/doc.md"), "PERSON DRAFT\n");
    assert.equal(sh(d, "diff", "--name-only", "--diff-filter=U").trim(), "");
    assert.equal(sh(d, "stash", "list").trim(), "");
  } finally { cleanup(d); }
});

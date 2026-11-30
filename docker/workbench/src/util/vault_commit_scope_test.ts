// deno test -A --no-check src/util/vault_commit_scope_test.ts - rw-vault-commit-scope. No database, no server: a REAL git vault
// in a temp directory. Every helper in util/vault.ts that commits is run with an UNRELATED file staged first, and its commit
// must hold only its own paths (author and subject its own); two writers at once never see each other's file in their
// commit and never get a bare 500; a held index.lock past the bound is a VaultBusy (503), not a failure after the write.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";

const vault = await Deno.makeTempDir({ prefix: "vault-scope-" });
Deno.env.set("WIKI_GIT_DIR", vault);
const dec = new TextDecoder();
const git = async (...a: string[]) => {
  const r = await new Deno.Command("git", { args: ["-C", vault, ...a], stdout: "piped", stderr: "piped" }).output();
  if (!r.success) throw new Error(`git ${a.join(" ")}: ${dec.decode(r.stderr)}`);
  return dec.decode(r.stdout);
};
await git("init", "-q");
await git("config", "user.email", "t@lab.local");
await git("config", "user.name", "lab");
const vlt = await import("./vault.ts");
// deno-lint-ignore no-explicit-any
const V = vlt as any;

let n = 0;
const uid = () => `${Date.now().toString(36)}-${++n}`;
const head = async () => (await git("rev-parse", "HEAD").catch(() => "none")).trim();
const lastFiles = async () => (await git("show", "--no-renames", "--name-only", "--format=", "HEAD")).split("\n").filter(Boolean).sort();
const lastMeta = async () => (await git("show", "-s", "--format=%an%x1f%s", "HEAD")).trim().split("\x1f");
const stagedNames = async () => (await git("diff", "--cached", "--name-only")).split("\n").filter(Boolean);
async function commitAll(msg: string) {
  await git("add", "-A");
  await git("-c", "user.name=lab", "-c", "user.email=l@x", "commit", "-q", "--allow-empty", "-m", msg);
}
// the third party: a path staged directly in the vault (the wiki service, a hand `git add`)
async function stageOther(tag: string) {
  const other = `notes/other-${tag}.md`;
  await vlt.vaultWrite(other, "someone else's note, staged by a third party\n");
  await git("add", "--", other);
  return other;
}
async function assertOtherStays(other: string) {
  assert((await stagedNames()).includes(other), "the unrelated file is still staged afterwards");
  assert(!(await lastFiles()).includes(other), "and it is not in the commit");
}
await commitAll("seed");

Deno.test("vaultCommitPath: a file staged by a third party stays out of the commit and stays staged", async () => {
  const t = uid(), rel = `notes/vcp-${t}.md`;
  const other = await stageOther(t);
  await vlt.vaultWrite(rel, "mine\n");
  const r = await vlt.vaultCommitPath(rel, `notes: commit ${rel}`, "Alice");
  assertEquals(r, { committed: true });
  assertEquals(await lastFiles(), [rel]);
  assertEquals(await lastMeta(), ["Alice", `notes: commit ${rel}`]);
  await assertOtherStays(other);
  await commitAll("clear");
});

Deno.test("vaultCommitPath on a directory commits only that directory's changes", async () => {
  const t = uid(), dir = `notes/dir-${t}`;
  await vlt.vaultWrite(`${dir}/a.md`, "a\n");
  const other = `documents/other-${t}.md`;
  await vlt.vaultWrite(other, "a document of someone else\n");
  await git("add", "--", other);
  await vlt.vaultCommitPath(`${dir}/`, "notes: folder", "Alice");
  assertEquals(await lastFiles(), [`${dir}/a.md`]);
  await assertOtherStays(other);
  await commitAll("clear");
});

Deno.test("a request that wrote nothing makes no commit (and does not commit what a third party staged)", async () => {
  const t = uid(), rel = `notes/nothing-${t}.md`;
  await vlt.vaultWrite(rel, "same\n");
  await vlt.vaultCommitPath(rel, "first", "Alice");
  const other = await stageOther(t);
  const before = await head();
  assertEquals(await vlt.vaultCommitPath(rel, "again", "Alice"), { committed: false });
  assertEquals(await head(), before, "HEAD did not move");
  assert((await stagedNames()).includes(other));
  await commitAll("clear");
});

Deno.test("vaultCommitFiles (the structured note's write and the changes log): only the named paths", async () => {
  assertEquals(typeof V.vaultCommitFiles, "function", "vaultCommitFiles exists");
  const t = uid(), rel = `notes/nb-${t}/note.md`;
  const other = await stageOther(t);
  await vlt.vaultWrite(rel, "structured\n");
  assertEquals(await V.vaultCommitFiles([rel], `ai-note: write ${rel}`), { committed: true });
  assertEquals(await lastFiles(), [rel]);
  assertEquals((await lastMeta())[1], `ai-note: write ${rel}`);
  await assertOtherStays(other);
  assertEquals(await V.vaultCommitFiles([rel], "again"), { committed: false });
  await commitAll("clear");
});

Deno.test("the changes log commits only its own file", async () => {
  const { logChange } = await import("./changeslog.ts");
  const t = uid();
  const other = await stageOther(t);
  await logChange({ action: "retract", detail: `x ${t}` });
  const date = new Date().toISOString().slice(0, 10);
  assertEquals(await lastFiles(), [`notes/Changes/${date}.md`]);
  assertEquals((await lastMeta())[1], "changes-log: retract");
  await assertOtherStays(other);
  await commitAll("clear");
});

Deno.test("gitMv (tracked and untracked draft): only its own paths", async () => {
  const t = uid(), a = `documents/mv-${t}.md`, b = `documents/.trash/mv-${t}.md`;
  await vlt.vaultWrite(a, "doc\n");
  await vlt.vaultCommitPath(a, "documents: create", "Alice");
  const other = await stageOther(t);
  await vlt.gitMv(a, b, `documents: trash ${a}`, "Alice");
  assertEquals(await lastFiles(), [a, b].sort());
  assertEquals(await lastMeta(), ["Alice", `documents: trash ${a}`]);
  assert((await stagedNames()).includes(other));
  await commitAll("clear");
  const d = `documents/draft-${t}.md`, d2 = `documents/.trash/draft-${t}.md`;
  const other2 = await stageOther(`${t}b`);
  await vlt.vaultWrite(d, "draft never committed\n");
  await vlt.gitMv(d, d2, `documents: trash ${d}`, "Alice");
  assertEquals(await lastFiles(), [d2]);
  await assertOtherStays(other2);
  await commitAll("clear");
});

Deno.test("gitRm: only its own removal", async () => {
  const t = uid(), rel = `notes/rm-${t}.md`;
  await vlt.vaultWrite(rel, "x\n");
  await vlt.vaultCommitPath(rel, "notes: create", "Alice");
  const other = await stageOther(t);
  assertEquals(await vlt.gitRm(rel, `notes: remove ${rel}`, "Alice"), { committed: true });
  assertEquals(await lastFiles(), [rel]);
  assertEquals(await lastMeta(), ["Alice", `notes: remove ${rel}`]);
  await assertOtherStays(other);
  await commitAll("clear");
});

Deno.test("gitRmRecursive: only its own folder", async () => {
  const t = uid(), dir = `notes/rmdir-${t}`;
  await vlt.vaultWrite(`${dir}/a.md`, "a\n");
  await vlt.vaultWrite(`${dir}/b.md`, "b\n");
  await vlt.vaultCommitPath(`${dir}/`, "notes: create", "Alice");
  const other = await stageOther(t);
  assertEquals(await vlt.gitRmRecursive(dir, `notes: remove folder ${dir}`, "Alice"), { committed: true });
  assertEquals(await lastFiles(), [`${dir}/a.md`, `${dir}/b.md`]);
  await assertOtherStays(other);
  await commitAll("clear");
});

Deno.test("two writers at once, 50 times: each commit holds only its own writer's paths, author and subject", async () => {
  const bad: string[] = [];
  const planted = `MARKER-B-${uid()}`;
  for (let i = 0; i < 50; i++) {
    const a = `notes/race-${i}-alice.md`, b = `notes/race-${i}-bob.md`;
    await vlt.vaultWrite(a, `alice ${i}\n`);
    await vlt.vaultWrite(b, `bob ${i} ${planted}\n`);
    const rs = await Promise.allSettled([
      vlt.vaultCommitPath(a, `notes: commit ${a}`, "Alice"),
      vlt.vaultCommitPath(b, `notes: commit ${b}`, "Bob"),
    ]);
    for (const r of rs) if (r.status === "rejected") bad.push(`round ${i}: ${(r.reason as Error).message.slice(0, 80)}`);
  }
  assertEquals(bad, [], "no request failed");
  const log = (await git("log", "--name-only", "--format=%x1e%an%x1f%s", "--grep=^notes: commit notes/race-")).split("\x1e").filter((x) => x.trim());
  assertEquals(log.length, 100, "one commit per request");
  for (const blk of log) {
    const [head0, ...files] = blk.split("\n");
    const [author, subject] = head0.split("\x1f");
    const fs = files.filter(Boolean);
    const who = author.toLowerCase();
    assertEquals(fs.length, 1, `commit '${subject}' lists one file, got ${fs}`);
    assert(fs[0].endsWith(`-${who}.md`), `${author}'s commit lists ${fs[0]}`);
    assert(subject.includes(fs[0]), "subject names its own file");
  }
  // the planted marker of B is in no commit whose author is A
  const aShow = await git("log", "-p", "--author=Alice", "--format=", "--grep=^notes: commit notes/race-");
  assert(!aShow.includes(planted), "B's text is in none of A's commits");
  await commitAll("clear");
});

Deno.test("an index.lock held past the bound answers VaultBusy (503), never a bare failure; a lock freed inside the bound just works", async () => {
  assertEquals(typeof V.VaultBusy, "function", "VaultBusy exists");
  const lock = `${vault}/.git/index.lock`;
  const t = uid(), rel = `notes/lock-${t}.md`;
  Deno.env.set("VAULT_GIT_LOCK_BOUND_MS", "400");
  try {
    await vlt.vaultWrite(rel, "held\n");
    await Deno.writeTextFile(lock, "");
    const err = await assertRejects(() => vlt.vaultCommitPath(rel, "notes: held", "Alice"));
    assert(err instanceof V.VaultBusy, `a VaultBusy, got ${(err as Error).constructor.name}: ${(err as Error).message}`);
    await Deno.remove(lock);
    assertEquals(await vlt.vaultCommitPath(rel, "notes: after", "Alice"), { committed: true }, "the file is still there to commit once the lock is gone");
    // freed inside the bound (the wiki service finishing its commit)
    Deno.env.set("VAULT_GIT_LOCK_BOUND_MS", "5000");
    const rel2 = `notes/lock2-${t}.md`;
    await vlt.vaultWrite(rel2, "later\n");
    await Deno.writeTextFile(lock, "");
    setTimeout(() => Deno.remove(lock).catch(() => {}), 1300);
    assertEquals(await vlt.vaultCommitPath(rel2, "notes: later", "Alice"), { committed: true });
    assertEquals(await lastFiles(), [rel2]);
  } finally {
    Deno.env.delete("VAULT_GIT_LOCK_BOUND_MS");
    await Deno.remove(lock).catch(() => {});
  }
  await commitAll("clear");
});

Deno.test("48 writes at once all succeed (the rw-note-write-guard load), mixed with a held lock that clears", async () => {
  Deno.env.set("VAULT_GIT_LOCK_BOUND_MS", "6000");
  const lock = `${vault}/.git/index.lock`;
  try {
    const t = uid();
    const paths = Array.from({ length: 48 }, (_, i) => `notes/burst-${t}-${i}.md`);
    for (const p of paths) await vlt.vaultWrite(p, `body ${p}\n`);
    await Deno.writeTextFile(lock, "");
    setTimeout(() => Deno.remove(lock).catch(() => {}), 500); // an outside process's commit finishing mid-burst
    const rs = await Promise.allSettled(paths.map((p, i) =>
      V.vaultCommitFiles ? V.vaultCommitFiles([p], `ai-note: write ${p}`) : vlt.vaultCommitPath(p, `ai-note: write ${p}`)
    ));
    const failed = rs.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason?.message?.slice(0, 80));
    assertEquals(failed, [], "no write failed");
    for (const p of paths) assert((await git("log", "--format=%s", "-1", "--", p)).trim() === `ai-note: write ${p}`, `${p} is committed`);
    const files = (await git("log", "--name-only", "--format=%x1e", `-48`)).split("\x1e").filter((x) => x.trim()).map((b) => b.split("\n").filter(Boolean));
    assert(files.every((f) => f.length === 1), "one file per commit");
  } finally {
    Deno.env.delete("VAULT_GIT_LOCK_BOUND_MS");
    await Deno.remove(lock).catch(() => {});
  }
  await commitAll("clear");
});

Deno.test("source: no whole-vault commit is left, every writing step is behind the one queue, and 503 is the busy answer", async () => {
  const rd = (p: string) => Deno.readTextFile(new URL(`../${p}`, import.meta.url));
  const vsrc = await rd("util/vault.ts");
  assert(!/\["add", "-A"\]/.test(vsrc) && !/export async function vaultCommit\(/.test(vsrc), "vault.ts has no `git add -A` and no vaultCommit()");
  assert(!/\.test\(\w+\.err\)\) \{\s*await new Promise\(\(r\) => setTimeout\(r, 500\)\)/.test(vsrc), "no single 500 ms retry is left");
  const notes = await rd("repositories/notes.ts");
  assert(!/\bvaultCommit\(/.test(notes) && /vaultCommitFiles\(\[rel\], `ai-note: write \$\{rel\}`\)/.test(notes), "the structured note commits only its own file");
  const cl = await rd("util/changeslog.ts");
  assert(!/\bvaultCommit\(/.test(cl) && /vaultCommitFiles\(\[rel\]/.test(cl), "the changes log commits only its own file");
  const errs = await rd("middleware/errors.ts");
  assert(/busy/.test(errs) && /503/.test(errs), "a busy error is answered 503");
});

Deno.test("an UNDONE move that lost the race for HEAD (MoveNotCommitted, moved false) is a busy 503 too; one that could not be undone is not", async () => {
  const { internalError } = await import("../middleware/errors.ts");
  const { Hono } = await import("hono");
  const app = new Hono();
  app.onError(internalError);
  app.get("/undone", () => {
    throw new V.MoveNotCommitted("not committed; the move was undone", false);
  });
  app.get("/stuck", () => {
    throw new V.MoveNotCommitted("not committed; could NOT be undone", true);
  });
  assertEquals((await app.request("/undone")).status, 503);
  assertEquals((await app.request("/stuck")).status, 500);
});

Deno.test("VaultBusy through the app's error handler answers 503 with a Retry-After, not 500", async () => {
  assertEquals(typeof V.VaultBusy, "function");
  const { internalError } = await import("../middleware/errors.ts");
  const { Hono } = await import("hono");
  const app = new Hono();
  app.onError(internalError);
  app.get("/busy", () => {
    throw new V.VaultBusy("git commit");
  });
  const r = await app.request("/busy");
  assertEquals(r.status, 503);
  assert(r.headers.get("retry-after"));
  const body = await r.json();
  assert(/busy/i.test(body.error));
  assert(!/git|index\.lock/i.test(body.error), "no git detail in the answer");
});

Deno.test("publicError lets a VaultBusy through every route's catch (so it is a 503, not a 400)", async () => {
  const { publicError } = await import("./public-error.ts");
  let thrown: unknown;
  try {
    publicError(new V.VaultBusy("git add"), "the note could not be written", "notes");
  } catch (e) {
    thrown = e;
  }
  assert(thrown instanceof V.VaultBusy, "VaultBusy is re-thrown");
  assertEquals(publicError(new Error("other"), "fixed", "notes"), "fixed", "any other error still answers the fixed text");
});

Deno.test("compile-start pending commit: a person's uncommitted notebook note is committed, the notebook hub (the compile's) is not", async () => {
  const t = uid(), nb = `nb-${t}`;
  const note = `content/notebooks/${nb}/${nb}-note-ab12cd34.md`, hub = `content/notebooks/${nb}/${nb}.md`;
  await vlt.vaultWrite(note, "pending structured note\n");
  await vlt.vaultWrite(hub, "generated hub\n");
  const other = await stageOther(t);
  const locked: string[] = [];
  const lock = <T>(p: string, fn: () => Promise<T>) => {
    locked.push(p);
    return fn();
  };
  assertEquals(await V.vaultCommitPendingNotebookNotes("notes: commit pending notebook notes (compile)", lock), { committed: true });
  assertEquals(locked, [note], "each file is committed under its own write lock");
  assertEquals(await lastFiles(), [note]);
  await assertOtherStays(other);
  assert((await git("status", "--porcelain", "--", hub)).includes("??"), "the hub is still the compile's to commit");
  assertEquals(await V.vaultCommitPendingNotebookNotes("again"), { committed: false });
  await commitAll("clear");
});

Deno.test("carried in from rw-note-write-guard review 1: a structured note's file on disk between its write and its undo is in no other request's commit", async () => {
  const t = uid(), nb = `nbx-${t}`;
  const inflight = `content/notebooks/${nb}/${nb}-note-ee55ff66.md`; // written, not yet committed or undone (a refused one is removed a moment later)
  await vlt.vaultWrite(inflight, "THE WRITER'S OWN PRIVATE SENTENCE\n");
  const mine = `notes/carry-${t}.md`, doc = `documents/user-a/carry-${t}.md`, doc2 = `documents/user-a/.trash/carry-${t}.md`;
  await vlt.vaultWrite(mine, "another writer's note\n");
  await vlt.vaultWrite(doc, "a document\n");
  await vlt.vaultCommitPath(doc, "documents: create", "Alice");
  const steps: [string, () => Promise<unknown>][] = [
    ["vaultCommitPath", () => vlt.vaultCommitPath(mine, `notes: commit ${mine}`, "Bob")],
    ["vaultCommitPath(notes/)", () => vlt.vaultCommitPath("notes/", "notes: commit pending edits (compile)")],
    ["vaultCommitFiles", () => V.vaultCommitFiles([`notes/carry2-${t}.md`], "ai-note: write")],
    ["gitMv", () => vlt.gitMv(doc, doc2, "documents: trash", "Alice")],
    ["gitRm", () => vlt.gitRm(doc2, "documents: remove for good", "Alice")],
    ["changes log", async () => (await import("./changeslog.ts")).logChange({ action: "retract", detail: t })],
  ];
  await vlt.vaultWrite(`notes/carry2-${t}.md`, "second note\n");
  for (const [name, run] of steps) {
    await run();
    const all = (await git("log", "--name-only", "--format=", "-5")).split("\n");
    assert(!all.includes(inflight), `${name}: the in-flight file is in no commit`);
    assert(!(await git("log", "-p", "-5", "--format=")).includes("PRIVATE SENTENCE"), `${name}: its text is in no commit`);
  }
  assert((await git("status", "--porcelain", "--", inflight)).includes("??"), "and it is still there, uncommitted");
  await vlt.vaultDelete(inflight);
  await commitAll("clear");
});

Deno.test("against a second writer committing in a loop (the wiki service on the same volume), 120 mixed requests all succeed and each commit holds only its own paths", async () => {
  Deno.env.set("VAULT_GIT_LOCK_BOUND_MS", "20000");
  const t = uid();
  let stop = false;
  const other = (async () => {
    let n = 0;
    while (!stop) {
      await vlt.vaultWrite(`content/person/wiki-${t}-${n}.md`, `generated ${n}\n`);
      const run = (...a: string[]) => new Deno.Command("git", { args: ["-C", vault, ...a], stdout: "null", stderr: "null" }).output();
      await run("add", "--", "content/person");
      await run("commit", "-q", "-m", `wiki compile ${t} ${n++}`, "--only", "--", "content/person");
      await new Promise((r) => setTimeout(r, 1000)); // a compile commits once per cycle, minutes apart: this is far harsher
    }
  })();
  const failures: string[] = [], busy: string[] = [];
  const mine: string[] = [];
  try {
    await Promise.all(Array.from({ length: 120 }, async (_, i) => {
      const who = i % 2 ? "Bob" : "Alice", kind = i % 4;
      try {
        if (kind === 0) {
          const p = `content/notebooks/nb-${t}-${who}/nb-${t}-${who}-note-${i}.md`;
          mine.push(p);
          await vlt.vaultWrite(p, `s ${i}\n`);
          await V.vaultCommitFiles([p], `ai-note: write ${p}`);
        } else if (kind === 1) {
          const p = `notes/s-${t}-${who}-${i}.md`;
          mine.push(p);
          await vlt.vaultWrite(p, `n ${i}\n`);
          await vlt.vaultCommitPath(p, `notes: commit ${p}`, who);
        } else if (kind === 2) {
          const p = `documents/${who}/s-${t}-${i}.md`, to = `documents/${who}/.trash/s-${t}-${i}.md`;
          mine.push(p, to);
          await vlt.vaultWrite(p, `d ${i}\n`);
          await vlt.vaultCommitPath(p, `documents: create ${p}`, who);
          await vlt.gitMv(p, to, `documents: trash ${p}`, who);
        } else {
          const p = `notes/s-${t}-${who}-rm-${i}.md`;
          mine.push(p);
          await vlt.vaultWrite(p, `r ${i}\n`);
          await vlt.vaultCommitPath(p, `notes: commit ${p}`, who);
          await vlt.gitRm(p, `notes: remove ${p}`, who);
        }
      } catch (e) {
        // "busy" is the honest 503 answer (the index lock held past the bound, or an undone move that lost the race for HEAD);
        // anything else is a failure
        if ((e as { busy?: boolean }).busy === true) busy.push(`${i}/${who}`);
        else failures.push(`${i}/${who}: ${(e as Error).name}: ${(e as Error).message.slice(0, 120)}`);
      }
    }));
  } finally {
    stop = true;
    await other;
    Deno.env.delete("VAULT_GIT_LOCK_BOUND_MS");
  }
  assertEquals(failures, [], "no request failed with anything but a busy answer");
  console.log(`[stress] 120 requests, ${120 - busy.length} done, ${busy.length} answered busy (503), ${mine.length} paths`);
  const log = (await git("log", "--no-renames", "--name-only", "--format=%x1e%an%x1f%s")).split("\x1e").filter((x) => x.includes(`-${t}-`) && !x.includes("wiki compile"));
  for (const blk of log) {
    const [h, ...files] = blk.split("\n");
    const [author, subject] = h.split("\x1f");
    const fs = files.filter(Boolean);
    const writers = new Set<string>(fs.map((f) => (/Alice/i.test(f) ? "alice" : /Bob/i.test(f) ? "bob" : "-")).filter((x) => x !== "-"));
    assert(writers.size <= 1, `a commit with files of two writers: ${subject} ${fs}`);
    if (/^(notes|documents): /.test(subject)) assert(!writers.size || writers.has(author.toLowerCase()), `author ${author} on ${subject}: ${fs}`);
    assert(fs.length <= 2 && fs.every((f) => !f.startsWith("content/person/")), `only own paths: ${fs}`);
  }
  await commitAll("clear");
});

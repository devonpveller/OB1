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

// ───────────────────────── fix round 1 (tester attempt 1) ─────────────────────────
const lf = (s: string) => s.replaceAll("\r\n", "\n"); // a Windows host checks files out with CRLF
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, "0")).join("");

// Case 8 / finding 5: trash, restore, trash-folder, restore-folder and recover do their read-modify-write under the same per-path
// lock a path-locked PUT takes. Alice's op reads slowly (so a PUT lands in the middle if nothing serialises them); Bob's PUT is
// the real putNote on its path-locked branch (authorSub set), committing as Bob.
async function rmwRace(kind: "trash" | "restore" | "folder-trash" | "folder-restore" | "recover", rounds: number) {
  const rmw = await import("./note-rmw.ts");
  const put = await import("./note-put.ts");
  let lost = 0, carried = 0, bobWon = 0;
  for (let i = 0; i < rounds; i++) {
    const t = uid();
    const isFolder = kind.startsWith("folder");
    const dir = `notes/rmw-${t}`;
    const rel = isFolder ? `${dir}/a.md` : `notes/rmw-${t}.md`;
    const seed = kind === "restore" || kind === "folder-restore" ? rmw.setTrashed("v0\n", true, "2026-01-01T00:00:00Z") : "v0\n";
    await vlt.vaultWrite(rel, seed);
    await vlt.vaultCommitPath(rel, "seed", "Alice");
    let recoverFrom = "";
    let current = seed;
    if (kind === "recover") {
      recoverFrom = (await git("rev-parse", "HEAD")).trim();
      current = "v1 current\n";
      await vlt.vaultWrite(rel, current);
      await vlt.vaultCommitPath(rel, "v1", "Alice");
    }
    const marker = `BOB EDIT ${t}`;
    const slowRead = async (r: string) => {
      const c = await vlt.vaultRead(r);
      await sleep(Math.random() * 6);
      return c;
    };
    const aliceDeps = {
      exists: vlt.vaultExists, read: slowRead, write: vlt.vaultWrite, syncRow: async () => {},
      commitPath: vlt.vaultCommitPath,
      commitPaths: V.vaultCommitFiles,
      listMd: async () => [rel],
    };
    const bobDeps = {
      exists: vlt.vaultExists, read: vlt.vaultRead, write: vlt.vaultWrite, del: vlt.vaultDelete, commitPath: vlt.vaultCommitPath, sha256: sha,
      ask: () => () => Promise.resolve(false), syncRow: async () => {},
    };
    const alice = (async () => {
      if (kind === "trash") return await rmw.trashNoteOp(aliceDeps, rel, "Alice", "alice");
      if (kind === "restore") return await rmw.restoreNoteOp(aliceDeps, rel, "Alice", "alice");
      if (kind === "folder-trash") return await rmw.trashFolderOp(aliceDeps, dir, `rmw-${t}`, "Alice", "alice");
      if (kind === "folder-restore") return await rmw.restoreFolderOp(aliceDeps, dir, `rmw-${t}`, "Alice", "alice");
      return await rmw.recoverNoteOp(aliceDeps, rel, (await vlt.vaultGitShow(recoverFrom, rel)) ?? "", recoverFrom, "Alice", "alice");
    })();
    const bob = (async () => {
      await sleep(Math.random() * 4);
      return await put.putNote(bobDeps as never, rel, `${marker}\n`, await sha(current), { commit: true, author: "Bob", authorSub: "bob" });
    })();
    const [, b] = await Promise.all([alice, bob]);
    const final = await Deno.readTextFile(`${vault}/${rel}`);
    const bobOk = !("conflict" in (b as object));
    if (bobOk) bobWon++;
    // Bob was answered 200: his edit is in the file (a trash / restore that ran AFTER it keeps his text; one that ran before it
    // made his If-Match stale, a conflict). Recover is "put this old text back", so it may legitimately overwrite a later edit.
    if (kind !== "recover" && bobOk && !final.includes(marker)) lost++;
    // an Alice-authored commit whose TREE holds Bob's text where its parent's did not: Bob's text committed under Alice's name
    const aliceCommits = (await git("log", "--author=^Alice", "--format=%H", "--", rel)).split("\n").filter(Boolean);
    for (const h of aliceCommits) {
      const blob = await git("show", `${h}:${rel}`).catch(() => "");
      const parent = await git("show", `${h}~1:${rel}`).catch(() => "");
      if (blob.includes(marker) && !parent.includes(marker)) carried++;
    }
  }
  await commitAll("clear");
  return { lost, carried, bobWon };
}

for (const kind of ["trash", "restore", "folder-trash", "folder-restore", "recover"] as const) {
  Deno.test(`finding 5: ${kind} racing a path-locked PUT of the same note loses no edit and commits no one else's text under Alice's name`, async () => {
    const r = await rmwRace(kind, kind.startsWith("folder") ? 20 : 40);
    assertEquals(r.lost, 0, `Bob was answered 200 and his edit is gone (${JSON.stringify(r)})`);
    assertEquals(r.carried, 0, `an Alice commit carried Bob's text (${JSON.stringify(r)})`);
  });
}

Deno.test("finding 5: a folder operation takes every note's lock in one fixed order, so two folder operations at once cannot deadlock", async () => {
  const rmw = await import("./note-rmw.ts");
  const order: string[] = [];
  const mk = (tag: string, paths: string[]) => rmw.withPathLocks(paths, async () => { order.push(`${tag}-in`); await sleep(15); order.push(`${tag}-out`); });
  let guard = 0;
  try {
    await Promise.race([
      Promise.all([mk("x", ["notes/q/b.md", "notes/q/a.md"]), mk("y", ["notes/q/a.md", "notes/q/b.md"])]),
      new Promise((_, rej) => { guard = setTimeout(() => rej(new Error("deadlock")), 3000); }),
    ]);
  } finally {
    clearTimeout(guard);
  }
  assertEquals(order.length, 4);
  assertEquals(order[0].slice(0, 1) === order[1].slice(0, 1), true, "one ran entirely before the other");
});

Deno.test("source: the notes repository's trash / restore / folder / recover run through the locked operations", async () => {
  const src = await Deno.readTextFile(new URL("../repositories/notes.ts", import.meta.url));
  for (const f of ["trashNoteOp", "restoreNoteOp", "trashFolderOp", "restoreFolderOp", "recoverNoteOp"]) {
    assert(new RegExp(`return await ${f}\\(rmwDeps`).test(src), `${f} is what the repository calls`);
  }
  assert(!/function setTrashed/.test(src), "no second, unlocked copy of the read-modify-write is left in the repository");
});

// m6 (tester): `--literal-pathspecs` was removable without a test noticing. A note whose NAME is a glob (`[b]1.md` is legal on
// every OS; `*` is the Linux case) must act on itself only. Another person's `b1.md` matches the glob and must not be touched.
async function globSetup() {
  const t = uid(), dir = `notes/glob-${t}`, g = `${dir}/[b]1.md`, other = `${dir}/b1.md`;
  await vlt.vaultWrite(other, "bob's note\n");
  await vlt.vaultCommitPath(other, `SECRET bob subject ${t}`, "Bob");
  await vlt.vaultWrite(g, "alice's note\n");
  await vlt.vaultCommitPath(g, `alice subject ${t}`, "Alice");
  return { t, dir, g, other };
}

Deno.test("m6: vaultCommitPath of a note named like a glob commits only itself, and another person's draft the glob matches stays uncommitted", async () => {
  const { g, other } = await globSetup();
  await vlt.vaultWrite(other, "bob's UNCOMMITTED draft\n");
  await vlt.vaultWrite(g, "alice's second version\n");
  await vlt.vaultCommitPath(g, "notes: edit glob", "Alice");
  assertEquals(await lastFiles(), [g]);
  assert((await git("status", "--porcelain", "--", other)).includes("M"), "Bob's draft is still modified, uncommitted");
  await git("checkout", "--", other);
  await commitAll("clear");
});

Deno.test("m6: gitRm / gitRmRecursive / gitMv of a glob-named note touch only that note", async () => {
  const { dir, g, other } = await globSetup();
  await vlt.gitMv(g, `${dir}/moved.md`, "documents: move glob", "Alice");
  assertEquals(await lastFiles(), [g, `${dir}/moved.md`].sort());
  assertEquals(await git("show", `HEAD:${other}`), "bob's note\n");
  const g2 = `${dir}/[c]2.md`, o2 = `${dir}/c2.md`;
  await vlt.vaultWrite(o2, "c2\n"); await vlt.vaultCommitPath(o2, "c2", "Bob");
  await vlt.vaultWrite(g2, "[c]2\n"); await vlt.vaultCommitPath(g2, "[c]2", "Alice");
  await vlt.gitRm(g2, "notes: rm glob", "Alice");
  assertEquals(await lastFiles(), [g2]);
  assert(await vlt.vaultExists(o2), "c2.md still there");
  await vlt.vaultWrite(`${dir}/[d]/x.md`, "x\n"); await vlt.vaultWrite(`${dir}/d/y.md`, "y\n");
  await vlt.vaultCommitFiles([`${dir}/[d]/x.md`, `${dir}/d/y.md`], "both", "Alice");
  await vlt.gitRmRecursive(`${dir}/[d]`, "notes: rm folder glob", "Alice");
  assertEquals(await lastFiles(), [`${dir}/[d]/x.md`]);
  assert(await vlt.vaultExists(`${dir}/d/y.md`), "the folder d/ is untouched");
  await commitAll("clear");
});

Deno.test("m6 / privacy: the history of a note named like a glob lists only that note's own commits (not another person's authors and subjects)", async () => {
  const { t, g } = await globSetup();
  const h = await vlt.vaultFileHistory(g);
  assertEquals(h.map((x) => x.message), [`alice subject ${t}`]);
  assertEquals(h.map((x) => x.author), ["Alice"]);
  assert(!JSON.stringify(h).includes("SECRET bob subject"), "no other note's subject");
  const f = await vlt.vaultFolderHistory(g);
  assertEquals(f.map((x) => x.message), [`alice subject ${t}`]);
  await commitAll("clear");
});

Deno.test("m6: vaultDiscard of a glob-named note restores only it (and a note never committed is a quiet no-op)", async () => {
  const { g, other, dir } = await globSetup();
  await vlt.vaultWrite(g, "alice unsaved\n");
  await vlt.vaultWrite(other, "bob unsaved draft\n");
  await vlt.vaultDiscard(g);
  assertEquals(lf(await Deno.readTextFile(`${vault}/${g}`)), "alice's note\n");
  assertEquals(lf(await Deno.readTextFile(`${vault}/${other}`)), "bob unsaved draft\n", "Bob's draft was not discarded");
  await vlt.vaultWrite(`${dir}/never.md`, "never committed\n");
  await vlt.vaultDiscard(`${dir}/never.md`);
  await git("checkout", "--", other);
  await commitAll("clear");
});

Deno.test("vaultDiscard is in the one git queue, retries the index lock and does not swallow a refusal", async () => {
  const { g } = await globSetup();
  await vlt.vaultWrite(g, "unsaved\n");
  Deno.env.set("VAULT_GIT_LOCK_BOUND_MS", "300");
  await Deno.writeTextFile(`${vault}/.git/index.lock`, "");
  try {
    const e = await assertRejects(() => vlt.vaultDiscard(g));
    assertEquals((e as { busy?: boolean }).busy, true, "a lock held past the bound is the busy answer, not a silent success");
  } finally {
    await Deno.remove(`${vault}/.git/index.lock`).catch(() => {});
    Deno.env.delete("VAULT_GIT_LOCK_BOUND_MS");
  }
  await vlt.vaultDiscard(g);
  assertEquals(lf(await Deno.readTextFile(`${vault}/${g}`)), "alice's note\n");
  await commitAll("clear");
});

Deno.test("git mv names its paths after `--`: a path that begins with a dash moves like any other", async () => {
  const t = uid(), a = `-dash-${t}/d.md`, b = `moved-${t}/-dash.md`;
  await vlt.vaultWrite(a, "dash\n");
  await vlt.vaultCommitPath(a, "documents: create dash", "Alice");
  await vlt.gitMv(a, b, "documents: move dash", "Alice");
  assertEquals(await lastFiles(), [a, b].sort());
  await commitAll("clear");
});

// m7 (tester): the in-process queue could be removed without a test noticing. Every writing helper must WAIT for work already in
// the queue, not just survive on the bounded retries.
Deno.test("m7: every writing helper waits behind work already in the one git queue", async () => {
  const t = uid();
  const probes: [string, () => Promise<unknown>][] = [];
  const f1 = `notes/q-${t}-1.md`; await vlt.vaultWrite(f1, "1\n");
  probes.push(["vaultCommitPath", () => vlt.vaultCommitPath(f1, "q1", "Alice")]);
  const f2 = `notes/q-${t}-2.md`; await vlt.vaultWrite(f2, "2\n");
  probes.push(["vaultCommitFiles", () => V.vaultCommitFiles([f2], "q2", "Alice")]);
  const f3 = `documents/q-${t}-3.md`; await vlt.vaultWrite(f3, "3\n"); await vlt.vaultCommitPath(f3, "seed3", "Alice");
  probes.push(["gitMv", () => vlt.gitMv(f3, `documents/.trash/q-${t}-3.md`, "q3", "Alice")]);
  const f4 = `notes/q-${t}-4.md`; await vlt.vaultWrite(f4, "4\n"); await vlt.vaultCommitPath(f4, "seed4", "Alice");
  probes.push(["gitRm", () => vlt.gitRm(f4, "q4", "Alice")]);
  const f5 = `notes/q5-${t}/x.md`; await vlt.vaultWrite(f5, "5\n"); await vlt.vaultCommitPath(f5, "seed5", "Alice");
  probes.push(["gitRmRecursive", () => vlt.gitRmRecursive(`notes/q5-${t}`, "q5", "Alice")]);
  const f6 = `notes/q-${t}-6.md`; await vlt.vaultWrite(f6, "6\n"); await vlt.vaultCommitPath(f6, "seed6", "Alice"); await vlt.vaultWrite(f6, "6 unsaved\n");
  probes.push(["vaultDiscard", () => vlt.vaultDiscard(f6)]);
  for (const [name, op] of probes) {
    const ev: string[] = [];
    const hold = V.withVaultGit(async () => { ev.push("hold-start"); await sleep(400); ev.push("hold-end"); });
    await sleep(20);
    await op().then(() => ev.push("op-done"), () => ev.push("op-done"));
    await hold;
    assertEquals(ev, ["hold-start", "hold-end", "op-done"], `${name} ran while the queue was busy`);
  }
  await commitAll("clear");
});

// m10 (tester): the re-stage retry. Another process's `git commit --only` can write back an index that lacks what this request
// staged a moment ago; its own commit then fails with "did not match any file(s) known to git". The seam makes that happen once.
Deno.test("m10: a staged path that another process's index write undid is staged again and committed (not a failure)", async () => {
  const t = uid(), rel = `notes/restage-${t}.md`;
  await vlt.vaultWrite(rel, "new note\n");
  let ran = 0;
  V.vaultTestHooks.beforeCommit = async () => {
    ran++;
    if (ran === 1) await git("reset", "-q", "--", rel); // the other process's index write: our staging is gone, the file is still on disk
  };
  try {
    assertEquals(await vlt.vaultCommitPath(rel, `notes: commit ${rel}`, "Alice"), { committed: true });
  } finally {
    V.vaultTestHooks.beforeCommit = undefined;
  }
  assertEquals(ran, 1, "the hook ran once (the retry does not go back through it)");
  assertEquals(await lastFiles(), [rel]);
  assertEquals(await lastMeta(), ["Alice", `notes: commit ${rel}`]);
  await commitAll("clear");
});

// m6, Linux form (a file NAMED `*.md` is not a Windows name): the glob matches every other .md beside it, so a pathspec that is
// not literal would commit / remove / restore another person's notes too.
Deno.test("m6 (Linux): a note literally named `*.md` is committed, moved, discarded and removed alone; its neighbours' drafts are untouched", { ignore: Deno.build.os === "windows" }, async () => {
  const t = uid(), dir = `notes/star-${t}`, star = `${dir}/*.md`, nb = `${dir}/b.md`, nc = `${dir}/c.md`;
  for (const f of [nb, nc]) { await vlt.vaultWrite(f, "neighbour\n"); await vlt.vaultCommitPath(f, `seed ${f}`, "Bob"); }
  await vlt.vaultWrite(star, "star v1\n");
  await vlt.vaultCommitPath(star, "notes: star", "Alice");
  assertEquals(await lastFiles(), [star], "a first commit of the star note holds only it");
  await vlt.vaultWrite(nb, "bob DRAFT b\n"); await vlt.vaultWrite(nc, "bob DRAFT c\n"); await vlt.vaultWrite(star, "star v2\n");
  await vlt.vaultCommitPath(star, "notes: star 2", "Alice");
  assertEquals(await lastFiles(), [star]);
  await vlt.vaultWrite(star, "star unsaved\n");
  await vlt.vaultDiscard(star);
  assertEquals(await Deno.readTextFile(`${vault}/${star}`), "star v2\n");
  assertEquals(await Deno.readTextFile(`${vault}/${nb}`), "bob DRAFT b\n", "the discard did not reach b.md");
  const h = await vlt.vaultFileHistory(star);
  assertEquals(h.map((x) => x.author), ["Alice", "Alice"], "the history lists only the star note's own commits");
  await vlt.gitMv(star, `${dir}/moved.md`, "notes: move star", "Alice");
  assertEquals(await lastFiles(), [star, `${dir}/moved.md`].sort());
  assertEquals(await Deno.readTextFile(`${vault}/${nc}`), "bob DRAFT c\n");
  await vlt.vaultWrite(star, "star again\n");
  await vlt.vaultCommitPath(star, "notes: star 3", "Alice");
  await vlt.gitRm(star, "notes: rm star", "Alice");
  assertEquals(await lastFiles(), [star]);
  assert(await vlt.vaultExists(nb) && await vlt.vaultExists(nc), "the neighbours are still there");
  await git("checkout", "--", nb, nc);
  await commitAll("clear");
});

// Fix round 2 (tester attempt 2, folder-sweep): a folder trash / restore commits only the notes it listed. A note another person
// autosaves into the folder AFTER the listing is an uncommitted draft of theirs: it must not ride in the trasher's commit.
for (const kind of ["trash", "restore"] as const) {
  Deno.test(`fix round 2: folder ${kind} does not sweep a draft saved into the folder after the listing into the commit`, async () => {
    const rmw = await import("./note-rmw.ts");
    const t = uid(), dir = `notes/fs-${t}`, a = `${dir}/a.md`, draft = `${dir}/bob-draft.md`;
    await vlt.vaultWrite(a, kind === "restore" ? rmw.setTrashed("a\n", true, "2026-01-01T00:00:00Z") : "a\n");
    await vlt.vaultCommitPath(a, "seed", "Alice");
    const deps = {
      exists: vlt.vaultExists, read: vlt.vaultRead, write: vlt.vaultWrite, syncRow: async () => {},
      commitPath: vlt.vaultCommitPath, commitPaths: V.vaultCommitFiles,
      listMd: async () => {
        const list = [a];
        await vlt.vaultWrite(draft, "BOB PRIVATE DRAFT, never committed\n"); // Bob's autosave lands right after the listing
        return list;
      },
    };
    const r = kind === "trash"
      ? await rmw.trashFolderOp(deps, dir, `fs-${t}`, "Alice", "alice")
      : await rmw.restoreFolderOp(deps, dir, `fs-${t}`, "Alice", "alice");
    assertEquals((r as { count: number }).count, 1);
    assertEquals(await lastFiles(), [a], "Alice's commit holds only the note she listed");
    assertEquals((await lastMeta())[0], "Alice");
    assert(!(await git("log", "-p", "--format=", "--", draft)).includes("BOB PRIVATE"), "Bob's draft is in no commit");
    assert((await git("status", "--porcelain", "--", draft)).startsWith("??"), "and it is still an uncommitted file");
    await git("clean", "-fdq", "--", dir);
    await commitAll("clear");
  });
}

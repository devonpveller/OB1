// Vault read/write + git commit (P3/P4/P6). The workbench's OWN programmatic
// commits INSIDE the vault repo are the sanctioned exception to G1 (that IS the
// notes + Changes-log write mechanism) — LOCAL only, no remote push (the
// wiki-service handles any remote). All writes go through the shared path
// validator (safeJoin) so nothing escapes the vault.
import { config } from "../config.ts";
import { safeJoin } from "./paths.ts";

const dec = new TextDecoder();

export async function git(args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const cmd = new Deno.Command("git", {
    args: ["-C", config.vault.gitDir, ...args],
    stdout: "piped",
    stderr: "piped",
  });
  const { success, stdout, stderr } = await cmd.output();
  return { ok: success, out: dec.decode(stdout), err: dec.decode(stderr) };
}

// rw-vault-commit-scope. Every git step that WRITES the vault's index (add, mv, rm, commit) goes through two things:
//  1. ONE in-process queue (`withVaultGit`): the notes paths, the documents API and the changes log all share it, so two
//     requests of this process never interleave their add / commit steps. (documents/repo.ts takes its own VAULT_GIT lock
//     around some of these calls; that one is always taken FIRST and this one is the innermost, so they cannot deadlock.)
//  2. A BOUNDED retry on `index.lock`, with backoff: the wiki service is a second process on the same volume and no
//     in-process lock can see it. A lock still held at the end of the bound throws VaultBusy (answered 503), never a bare 500.
// And every commit names its own paths (`git commit --only -- <paths>`, after `git add -- <paths>`): whatever anyone else
// has staged stays staged and never rides in this request's commit under this request's author and subject.
const vaultGitQueue: { tail: Promise<unknown> } = { tail: Promise.resolve() };

export function withVaultGit<T>(fn: () => Promise<T>): Promise<T> {
  const run = vaultGitQueue.tail.then(fn, fn);
  vaultGitQueue.tail = run.catch(() => {});
  return run;
}

// A git step could not get the vault's index lock inside the retry bound. The caller answers 503 (middleware/errors.ts).
export class VaultBusy extends Error {
  readonly busy = true;
  override name = "VaultBusy";
  constructor(readonly step: string) {
    super(`the vault is busy (git index lock held); ${step} did not run, try again shortly`);
  }
}

// The bound, in ms (env VAULT_GIT_LOCK_BOUND_MS, read at each call so a test can shorten it). Default 8 s.
function lockBoundMs(): number {
  const raw = Deno.env.get("VAULT_GIT_LOCK_BOUND_MS");
  const n = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(n) && n >= 0 ? n : 8000;
}

// What another git process on the same volume makes a step fail with for a moment, and a retry fixes: the index lock is held,
// the branch moved while a commit was being made ("cannot lock ref 'HEAD': is at X but expected Y": the other writer's
// commit landed first, nothing of ours was recorded), or the new index could not be written under a competing lock.
const TRANSIENT_GIT = /index\.lock|cannot lock ref|unable to write new index file|Unable to create '[^']*\.lock'/i;

// One git step that writes the repo, retried with backoff while another process holds it. Any other failure is returned to
// the caller as before (ok false); a conflict still there when the bound is spent throws VaultBusy.
export async function gitLocked(args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const deadline = Date.now() + lockBoundMs();
  for (let n = 0;; n++) {
    const r = await git(args);
    if (r.ok || !TRANSIENT_GIT.test(r.err)) return r;
    if (Date.now() >= deadline) throw new VaultBusy(`git ${args.find((a) => !a.startsWith("-")) ?? "step"}`);
    const wait = Math.min(25 * 2 ** Math.min(n, 5), 400) + Math.floor(Math.random() * 25);
    await new Promise((res) => setTimeout(res, Math.max(0, Math.min(wait, deadline - Date.now()))));
  }
}

// Ensure the vault is a git repo the workbench can commit to (notes + Changes
// log). Idempotent — `git init` is a no-op on an existing repo, and we only set
// a default identity if none exists, so this never disturbs the wiki-service's
// repo config in prod. Best-effort; logged, never fatal.
export async function ensureVaultRepo(): Promise<void> {
  try {
    await Deno.mkdir(config.vault.gitDir, { recursive: true });
    if (!(await vaultExists(".git"))) {
      await git(["init", "-q"]);
    }
    const who = await git(["config", "user.email"]);
    if (!who.out.trim()) {
      await git(["config", "user.email", "workbench@openbrain.local"]);
      await git(["config", "user.name", "openbrain-workbench"]);
    }
  } catch (e) {
    console.error("[workbench] ensureVaultRepo (non-fatal):", (e as Error).message);
  }
}

export async function vaultRead(relPath: string): Promise<string> {
  return await Deno.readTextFile(safeJoin(config.vault.gitDir, relPath));
}

// Commit ONLY the given path (a note, or a dir like "notes/") if it has changes, optionally attributing the commit to
// `author` (the Authelia user, for note "commit now" / Done). P4.7-style working-draft model for notes: writes don't commit;
// this does. The commit names its path (`--only`), so a file anyone else staged stays staged and out of it.
export async function vaultCommitPath(
  relPath: string,
  message: string,
  author?: string,
): Promise<{ committed: boolean }> {
  return await vaultCommitFiles([relPath], message, author);
}

// Commit exactly these paths (files or directories), if any of them has a change. The shared body of vaultCommitPath and of
// the two callers that used the whole-vault commit (a structured note's write, the changes log).
export async function vaultCommitFiles(
  relPaths: string[],
  message: string,
  author?: string,
): Promise<{ committed: boolean }> {
  if (!relPaths.length) return { committed: false };
  return await withVaultGit(async () => {
    const stage = async () => {
      const added = await gitLocked(["--literal-pathspecs", "add", "--", ...relPaths]);
      // a path that is not there (a vanished draft) is "nothing to commit"; any other refusal must not be mistaken for it
      if (!added.ok && !/did not match any files/i.test(added.err)) throw new Error(`git add failed: ${added.err.slice(0, 300)}`);
    };
    await stage();
    const status = await git(["--literal-pathspecs", "status", "--porcelain", "--", ...relPaths]);
    if (!status.out.trim()) return { committed: false };
    await commitOnly(relPaths, message, author, stage);
    return { committed: true };
  });
}

// The structured notes a person wrote that are not committed yet (a write that answered 503 because the index lock stayed held,
// or one in flight): files under content/notebooks/ that are NOT a notebook's hub page (content/notebooks/<nb>/<nb>.md, which
// the wiki compile writes and commits itself). The compile-start call (POST /workbench/note-commit with no path) commits them,
// because the compile no longer sweeps them into its own commit (docker/wiki-service/lib/compile-commit.mjs).
export function isNotebookHubPath(rel: string): boolean {
  const p = rel.split("/");
  return p.length === 4 && p[0] === "content" && p[1] === "notebooks" && p[3] === `${p[2]}.md`;
}

// Each file is committed on its OWN, inside `lock(path, ...)` (the caller passes the structured note's per-path write lock): a
// structured note that is mid-write (its file is on disk until the pre-commit check passes or the undo removes it) is waited
// for, never committed half-way, and a refused one that the undo removed has nothing left to commit.
export async function vaultCommitPendingNotebookNotes(
  message: string,
  lock: <T>(path: string, fn: () => Promise<T>) => Promise<T> = (_p, fn) => fn(),
): Promise<{ committed: boolean }> {
  const st = await git(["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", "content/notebooks/"]);
  const paths = [...new Set(st.out.split("\0").filter(Boolean).map((e) => e.slice(3)))].filter((p) => !isNotebookHubPath(p));
  let committed = false;
  for (const p of paths) {
    if ((await lock(p, () => vaultCommitFiles([p], message))).committed) committed = true;
  }
  return { committed };
}

// `git commit --only -- <paths>` with the bounded lock retry; throws on a real failure. Call inside withVaultGit.
// `git commit --only` of ANOTHER process (the wiki service's compile commit) reads the index and then locks it, so it can write
// back an index that lacks a path we staged a moment ago: our commit then says "pathspec ... did not match any file(s) known to
// git" for a path we just added. Nothing was committed, so the step is staged again (`reStage`) and tried again, a few times.
async function commitOnly(relPaths: string[], message: string, author?: string, reStage?: () => Promise<void>): Promise<void> {
  const args = ["--literal-pathspecs", "commit", "-q"];
  if (author) args.push(`--author=${author} <${author}@notes.local>`);
  args.push("-m", message, "--only", "--", ...relPaths);
  for (let attempt = 0;; attempt++) {
    if (attempt === 0 && vaultTestHooks.beforeCommit) await vaultTestHooks.beforeCommit();
    const res = await gitLocked(args);
    if (res.ok) return;
    if (attempt < COMMIT_UNSTAGED_TRIES && /did not match any file/i.test(res.err)) {
      await new Promise((r) => setTimeout(r, 20 * (attempt + 1) + Math.floor(Math.random() * 20)));
      if (reStage) await reStage();
      continue;
    }
    throw new Error(`git commit failed: ${res.err.slice(0, 300)}`);
  }
}
const COMMIT_UNSTAGED_TRIES = 8;

// A seam for tests only (never set in production): `beforeCommit` runs just before the FIRST attempt of a path-limited commit,
// which is where another process's index write can undo what this request staged. The re-stage retry is tested with it.
export const vaultTestHooks: { beforeCommit?: () => Promise<void> } = {};

// File content at a specific commit (for revert) — `git show <hash>:<path>`.
export async function vaultGitShow(hash: string, relPath: string): Promise<string | null> {
  const r = await git(["show", `${hash}:${relPath}`]);
  return r.ok ? r.out : null;
}

// Discard uncommitted working changes to a file — restore it from HEAD.
// It writes the index and the working file, so it goes through the one git queue, the bounded lock retry and literal pathspecs
// like every other write (a note whose name has glob characters restores only itself); a refusal is not swallowed. A note that
// was never committed has nothing in HEAD to restore: "did not match" is the honest no-op.
export function vaultDiscard(relPath: string): Promise<void> {
  return withVaultGit(async () => {
    const r = await gitLocked(["--literal-pathspecs", "checkout", "HEAD", "--", relPath]);
    if (!r.ok && !/did not match any file/i.test(r.err)) throw new Error(`git checkout failed: ${r.err.slice(0, 300)}`);
  });
}

// Git history of a single file: recent commits (hash, author, date, message) +
// the file content at each (for line diffs). Bounded to `limit` commits.
export async function vaultFileHistory(
  relPath: string,
  limit = 20,
): Promise<{ hash: string; author: string; date: string; message: string; content: string }[]> {
  const log = await git([
    "--literal-pathspecs",
    "log",
    `-n${limit}`,
    "--format=%H%x1f%an%x1f%aI%x1f%s",
    "--",
    relPath,
  ]);
  if (!log.ok) return [];
  const rows = log.out.split("\n").filter((l) => l.trim());
  const out: { hash: string; author: string; date: string; message: string; content: string }[] = [];
  for (const r of rows) {
    const [hash, author, date, message] = r.split("\x1f");
    const show = await git(["show", `${hash}:${relPath}`]);
    out.push({ hash, author, date, message, content: show.ok ? show.out : "" });
  }
  return out;
}

// The COMMITTER date of the latest commit touching `relPath` (the trash move's, for a trashed file): the
// date git stamped when the commit was made, not the author date a caller can pass. null when unknown.
export async function vaultLastCommitDate(relPath: string): Promise<Date | null> {
  const r = await git(["--literal-pathspecs", "log", "-1", "--format=%cI", "--", relPath]);
  if (!r.ok || !r.out.trim()) return null;
  const d = new Date(r.out.trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

// Recent git history of a DIRECTORY: commits touching anything under it, each with
// its changed-file list + status (A/M/D/R…). Powers the folder-history view and
// recover-a-trashed-note. Bounded to `limit` commits.
export async function vaultFolderHistory(
  relDir: string,
  limit = 40,
): Promise<
  { hash: string; author: string; date: string; message: string; files: { status: string; path: string }[] }[]
> {
  const log = await git(["--literal-pathspecs", "log", `-n${limit}`, "--name-status", "--format=%x1e%H%x1f%an%x1f%aI%x1f%s", "--", relDir]);
  if (!log.ok) return [];
  const out: { hash: string; author: string; date: string; message: string; files: { status: string; path: string }[] }[] = [];
  for (const block of log.out.split("\x1e").filter((b) => b.trim())) {
    const lines = block.split("\n");
    const [hash, author, date, message] = (lines.shift() || "").split("\x1f");
    if (!hash) continue;
    const files = lines
      .filter((l) => l.trim())
      .map((l) => {
        const parts = l.split("\t");
        return { status: parts[0], path: parts[parts.length - 1] };
      });
    out.push({ hash, author, date, message, files });
  }
  return out;
}

export async function vaultExists(relPath: string): Promise<boolean> {
  try {
    await Deno.stat(safeJoin(config.vault.gitDir, relPath));
    return true;
  } catch {
    return false;
  }
}

export async function vaultWrite(relPath: string, content: string): Promise<string> {
  const abs = safeJoin(config.vault.gitDir, relPath);
  const dir = abs.slice(0, abs.lastIndexOf("/"));
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(abs, content);
  return abs;
}

// Binary write — used for image assets under assets/<source-id>/ (P5.6). These
// live on the wiki-assets volume (gitignored), so they never enter vault git.
export async function vaultWriteBinary(relPath: string, bytes: Uint8Array): Promise<string> {
  const abs = safeJoin(config.vault.gitDir, relPath);
  const dir = abs.slice(0, abs.lastIndexOf("/"));
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeFile(abs, bytes);
  return abs;
}

export async function vaultDelete(relPath: string): Promise<void> {
  try {
    await Deno.remove(safeJoin(config.vault.gitDir, relPath));
  } catch { /* already gone */ }
}

// Move/rename a file with `git mv` (history preserved), then commit — optionally
// authored. Falls back to a plain filesystem move for an untracked draft note
// (never-committed); git still detects the rename by content at diff time, so
// `log --follow` history survives. Creates the destination's parent dir first;
// retries once on the wiki-service's index lock (same volume).
export function gitMv(
  fromRel: string,
  toRel: string,
  message: string,
  author?: string,
): Promise<{ committed: boolean }> {
  return withVaultGit(() => gitMvLocked(fromRel, toRel, message, author));
}

async function gitMvLocked(
  fromRel: string,
  toRel: string,
  message: string,
  author?: string,
): Promise<{ committed: boolean }> {
  const absFrom = safeJoin(config.vault.gitDir, fromRel);
  const absTo = safeJoin(config.vault.gitDir, toRel);
  await Deno.mkdir(absTo.slice(0, absTo.lastIndexOf("/")), { recursive: true });

  const mv = await gitLocked(["--literal-pathspecs", "mv", "--", fromRel, toRel]);
  // The commit below is limited to this move's own paths (git commit --only): a file that anyone else has staged (a whole-tree
  // `git add -A` of a note write, the wiki compile, a hand-staged change) stays staged and never rides in this commit under this
  // move's subject. `from` is a pathspec only when git knew it (a plain-renamed untracked draft was never in the index).
  const paths = mv.ok ? [fromRel, toRel] : [toRel];
  if (!mv.ok) {
    if (/not under version control|bad source|source.*not exist|did not match/i.test(mv.err)) {
      // Untracked draft (autosave never committed): git mv can't move it. Plain
      // rename, then stage ONLY the new path — the old path was never tracked, so
      // there is nothing in the index to clean up (and `git add` of a now-deleted
      // untracked pathspec errors and stages nothing).
      await Deno.rename(absFrom, absTo);
      await gitLocked(["--literal-pathspecs", "add", "--", toRel]);
    } else {
      throw new Error(`git mv failed: ${mv.err.slice(0, 300)}`);
    }
  }

  // A TRACKED file's move is committed ALONE and AS STAGED (renameCommit), and ONLY that way: never `git commit -- <paths>`, which
  // takes the WORKING-TREE text of the moved file - an autosave left unsaved on disk would then ride in the move commit and,
  // when it rewrites most of the file, turn the rename into a delete plus an add and cut the document's numbered history
  // (rwr-doc-versions-api attempts 5 and 6). Anything anyone else has staged stays staged, and the moved file's unsaved text stays
  // unsaved. When another writer's commit lands inside renameCommit's window, `update-ref HEAD <new> <old>` refuses (it must:
  // that is what keeps the other commit); the move is then rebuilt on the new HEAD and tried again, a few times with a short
  // backoff. If it still cannot be committed, the move is UNDONE (git mv back) and fails with an error: nothing is committed.
  if (mv.ok) {
    let last: "cas" | "fail" = "cas";
    for (let attempt = 0; attempt < RENAME_TRIES; attempt++) {
      const r = await renameCommit(fromRel, toRel, message, author);
      if (r === "done") return { committed: true };
      last = r;
      if (r === "fail") break;
      await new Promise((res) => setTimeout(res, 20 * (attempt + 1) + Math.floor(Math.random() * 20)));
    }
    // The staged rename goes back: the file, its index entry and its text as they were. The undo writes the index like the forward
    // move does, and a held index.lock (the wiki service writes the same volume) is exactly what is likely when the tries ran out
    // because other writers were busy: it is retried on the lock, a few times, before it is given up.
    let undone = await git(["--literal-pathspecs", "mv", "--", toRel, fromRel]);
    for (let n = 0; !undone.ok && /index\.lock/.test(undone.err) && n < UNDO_TRIES; n++) {
      await new Promise((res) => setTimeout(res, 100 * (n + 1)));
      undone = await git(["--literal-pathspecs", "mv", "--", toRel, fromRel]);
    }
    throw new MoveNotCommitted(
      `git move of ${fromRel} not committed (${last === "cas" ? `HEAD kept moving, ${RENAME_TRIES} tries` : "a plumbing step failed"}); ` +
        `${undone.ok ? "the move was undone" : "the move could NOT be undone: " + undone.err.slice(0, 120)}`,
      !undone.ok,
    );
  }

  // An untracked draft that git mv could not move (never in the index, so no history to lose): a commit limited to its new path
  // (`git commit --only`), so a file that anyone else has staged still never rides in it.
  await commitOnly(paths, message, author, () => gitLocked(["--literal-pathspecs", "add", "--", toRel]).then(() => {}));
  return { committed: true };
}

// how many times a tracked move is rebuilt on a new HEAD after another writer's commit landed in its window
const RENAME_TRIES = 10;
// how many more times the undo of a move that could not be committed is tried when it meets a held index.lock
const UNDO_TRIES = 8;

// A tracked move that could not be committed. `moved` false: it was UNDONE (the file, its index entry and its text are as they
// were; nothing was committed). `moved` true: the undo itself failed, so the file sits at the destination with its rename staged
// and not committed - the caller that keeps a record of where the file is (the documents listing) must follow the file.
export class MoveNotCommitted extends Error {
  // `busy` (rw-vault-commit-scope): an UNDONE move lost the race for HEAD to other writers; nothing changed, so a caller that does
  // not handle it itself (the notes' move) answers 503 "busy, try again" (middleware/errors.ts), not a 400 or a 500.
  readonly busy: boolean;
  constructor(message: string, readonly moved: boolean) {
    super(message);
    this.busy = !moved;
  }
}

// Commit exactly the staged rename `from` -> `to`: HEAD's tree, minus `from`, plus `to` with the blob and mode the INDEX
// holds (what `git mv` staged), through a private index file and git's plumbing; the real index and the working tree are
// not touched. "cas": HEAD moved while this was built (update-ref refused: the other commit is kept, nothing of ours is
// recorded); "fail": a plumbing step failed. The branch moves only if HEAD is still the commit this was built on.
async function renameCommit(fromRel: string, toRel: string, message: string, author?: string): Promise<"done" | "cas" | "fail"> {
  const gd = await git(["rev-parse", "--absolute-git-dir"]);
  const head = await git(["rev-parse", "--verify", "-q", "HEAD"]);
  if (!gd.ok || !head.ok) return "fail";
  const tmp = `${gd.out.trim()}/index.rename.${crypto.randomUUID().slice(0, 8)}`;
  const run = async (args: string[], env: Record<string, string> = {}) => {
    const r = await new Deno.Command("git", {
      args: ["-C", config.vault.gitDir, "--literal-pathspecs", ...args], env: { GIT_INDEX_FILE: tmp, ...env }, stdout: "piped", stderr: "piped",
    }).output();
    return { ok: r.success, out: dec.decode(r.stdout) };
  };
  try {
    const staged = await git(["--literal-pathspecs", "ls-files", "-s", "-z", "--", toRel]);
    const m = /^(\d{6}) ([0-9a-f]{40}) \d\t/.exec(staged.out);
    if (!staged.ok || !m) return "fail";
    if (!(await run(["read-tree", head.out.trim()])).ok) return "fail";
    if (!(await run(["update-index", "--force-remove", "--", fromRel])).ok) return "fail";
    if (!(await run(["update-index", "--add", "--cacheinfo", `${m[1]},${m[2]},${toRel}`])).ok) return "fail";
    const tree = await run(["write-tree"]);
    if (!tree.ok) return "fail";
    const env: Record<string, string> = {};
    if (author) Object.assign(env, { GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: `${author}@notes.local` });
    const made = await run(["commit-tree", tree.out.trim(), "-p", head.out.trim(), "-m", message], env);
    if (!made.ok) return "fail";
    const moved = await git(["update-ref", "-m", message.split("\n")[0], "HEAD", made.out.trim(), head.out.trim()]);
    return moved.ok ? "done" : "cas";
  } catch {
    return "fail";
  } finally {
    await Deno.remove(tmp).catch(() => {});
  }
}

// Commit whatever is currently staged under `pathspec` (if anything), optionally authored, and ONLY that pathspec
// (`--only`): another request's staged file never rides in. Used by the delete ops, where `git rm` has already staged the
// removal. Call inside withVaultGit.
async function commitIfStaged(
  pathspec: string,
  message: string,
  author?: string,
): Promise<{ committed: boolean }> {
  // A removal that this request staged (`git rm`) shows as a change under the pathspec; if another process's index write dropped
  // the staging, the file is still gone and still in HEAD, which `commit --only` records just the same.
  const changed = await git(["--literal-pathspecs", "status", "--porcelain", "--", pathspec]);
  if (!changed.out.trim()) return { committed: false };
  await commitOnly([pathspec], message, author);
  return { committed: true };
}

// Delete a single file: `git rm` the tracked file (the removal is a recorded
// commit, so the prior content stays recoverable via history), then commit. An
// untracked draft (never committed) is just removed — no revision to preserve.
// `strict`: a file that is not there at all is not "removed" - it throws VaultNotFound, so a second
// caller racing the first learns it removed nothing (rwr-docs-lifecycle-api).
export class VaultNotFound extends Error {
  constructor(relPath: string) {
    super(`not in the vault: ${relPath}`);
  }
}

export function gitRm(
  relPath: string,
  message: string,
  author?: string,
  opts: { strict?: boolean } = {},
): Promise<{ committed: boolean }> {
  return withVaultGit(() => gitRmLocked(relPath, message, author, opts));
}

async function gitRmLocked(
  relPath: string,
  message: string,
  author?: string,
  opts: { strict?: boolean } = {},
): Promise<{ committed: boolean }> {
  const rm = await gitLocked(["--literal-pathspecs", "rm", "--quiet", "--", relPath]);
  if (!rm.ok) {
    if (/did not match|not under version control/i.test(rm.err)) {
      try {
        await Deno.remove(safeJoin(config.vault.gitDir, relPath));
      } catch (e) {
        if (opts.strict && e instanceof Deno.errors.NotFound) throw new VaultNotFound(relPath);
        /* already gone */
      }
      return { committed: false };
    }
    throw new Error(`git rm failed: ${rm.err.slice(0, 300)}`);
  }
  return await commitIfStaged(relPath, message, author);
}

// Delete a folder and ALL its contents: `git rm -r` the tracked files (recorded
// for recovery), then remove the directory (sweeping any untracked drafts), then
// commit. `--ignore-unmatch` so a folder of only-untracked files doesn't error.
export function gitRmRecursive(
  relPath: string,
  message: string,
  author?: string,
): Promise<{ committed: boolean }> {
  return withVaultGit(async () => {
    await gitLocked(["--literal-pathspecs", "rm", "-r", "--quiet", "--ignore-unmatch", "--", relPath]);
    try {
      await Deno.remove(safeJoin(config.vault.gitDir, relPath), { recursive: true });
    } catch { /* already gone */ }
    return await commitIfStaged(relPath, message, author);
  });
}

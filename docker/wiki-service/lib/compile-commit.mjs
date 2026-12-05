/**
 * compile-commit - what the wiki compile's git commit is allowed to hold (rw-vault-commit-scope).
 *
 * The compile used to `git add -A` the whole vault and commit it, under the service's own author and a "wiki compile"
 * subject. That swept in whatever anyone else had written or staged in the meantime: a person's note, a document draft,
 * a path the workbench had just staged. The compile now commits ONLY what it generates:
 *   content/                    the generated pages, hubs, leaf pages, indexes (minus a person's note, see below)
 *   .gitignore                  the vault's ignore file, merged at boot
 *   notes/README.md             the one file the service writes under the human-owned notes/
 *   .wikistate.json             only the untracking of an old tracked state file
 * A person's NOTE FILE is never one of them: anything under notes/notebooks/ and every file under content/notebooks/ other
 * than the notebook's own hub page (content/notebooks/<nb>/<nb>.md, the only file there the compile writes). Those are the
 * workbench's to commit (in the request that wrote them, or through its note-commit call at compile start).
 *
 * The commit names its paths (`git commit --only --pathspec-from-file`), so a file somebody else staged stays staged and
 * out of it; and `git add` names them too. A held index.lock (the workbench is a second process on the same volume) is
 * retried with a bound, not failed on the first miss.
 */
import { writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";

export const GENERATED_ROOTS = ["content", ".gitignore", "notes/README.md", ".wikistate.json"];
export const NOTE_TREES = ["notes/notebooks/", "content/notebooks/"];

/** true: this vault-relative path is a person's note file, never the compile's to commit. */
export function isPersonNote(rel) {
  if (rel.startsWith("notes/notebooks/")) return true;
  if (!rel.startsWith("content/notebooks/")) return false;
  const parts = rel.split("/"); // content / notebooks / <nb> / <file...>
  const isHub = parts.length === 4 && parts[3] === `${parts[2]}.md`;
  return !isHub;
}

/** Parse `git status --porcelain=v1 -z` into the paths it names (renames list both ends; the compile makes none). */
export function parseStatusZ(out) {
  return parseStatusEntries(out).map((e) => e.path);
}

/** `git status --porcelain=v1 -z` as [{ xy, path }]. */
export function parseStatusEntries(out) {
  const entries = [];
  const items = out.split("\0");
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it) continue;
    const xy = it.slice(0, 2);
    entries.push({ xy, path: it.slice(3) });
    if (/[RC]/.test(xy)) { i++; if (items[i]) entries.push({ xy, path: items[i] }); }
  }
  return entries;
}

/** The changed paths the compile may commit (generated, never a person's note). */
export async function generatedChanges(git, gitDir) {
  const { stdout } = await git(["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--no-renames",
    "--untracked-files=all", "--", ...GENERATED_ROOTS]);
  // An index-only removal (`git rm --cached` of a ledger an earlier image tracked, file still on disk and ignored) is not
  // committable by path (`commit --only` and `add` both refuse it): it is left staged, as it was until a whole-index commit
  // swept it, and is not a change of the compile's pages.
  return [...new Set(parseStatusEntries(stdout)
    .filter((e) => !(e.xy[0] === "D" && gitDir && existsSync(`${gitDir}/${e.path}`)))
    .map((e) => e.path))].filter((p) => !isPersonNote(p));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function gitLockRetry(git, args, boundMs) {
  const deadline = Date.now() + boundMs;
  for (let n = 0; ; n++) {
    try {
      return await git(args);
    } catch (e) {
      const m = `${e?.stderr || ""} ${e?.message || ""}`;
      if (!/index\.lock|cannot lock ref/.test(m) || Date.now() >= deadline) throw e;
      await sleep(Math.min(25 * 2 ** Math.min(n, 5), 400));
    }
  }
}

/**
 * Commit the compile's generated changes, and only those. `message` is a string. -> { committed, paths }.
 * `gitDir` is the vault (the pathspec file lives inside .git, so it is never a vault path).
 */
export async function commitGenerated(git, gitDir, message, { lockBoundMs = 8000 } = {}) {
  const paths = await generatedChanges(git, gitDir);
  if (!paths.length) return { committed: false, paths };
  const listFile = `${gitDir}/.git/compile-paths.${process.pid}.${Date.now()}`;
  await writeFile(listFile, paths.join("\0") + "\0");
  try {
    const from = [`--pathspec-from-file=${listFile}`, "--pathspec-file-nul"];
    // `git commit --only` of another process (the workbench commits notes and documents on this volume) reads the index and
    // then locks it, so it can write back an index without what we staged a moment ago; our commit then fails with "pathspec
    // ... did not match any file(s) known to git". Nothing was committed: stage again and retry, a few times.
    for (let attempt = 0; ; attempt++) {
      await gitLockRetry(git, ["--literal-pathspecs", "add", "-A", ...from], lockBoundMs);
      try {
        await gitLockRetry(git, ["--literal-pathspecs", "commit", "-q", "-m", message, "--only", ...from], lockBoundMs);
        break;
      } catch (e) {
        if (attempt >= 8 || !/did not match any file/.test(`${e?.stderr || ""} ${e?.message || ""}`)) throw e;
        await sleep(25 * (attempt + 1));
      }
    }
  } finally {
    await rm(listFile, { force: true }).catch(() => {});
  }
  return { committed: true, paths };
}

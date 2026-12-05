/**
 * pull-rebase - the compile's `git rebase` onto the remote, without ever turning a person's draft into conflict markers
 * (rw-vault-commit-scope fix round 1, finding 6).
 *
 * `git rebase --autostash` stashes a dirty tree, rebases, and re-applies the stash. When the remote changed the SAME file
 * as a person's uncommitted draft, the re-apply conflicts: git still reports success, the person's file is now
 * `<<<<<<< Updated upstream ... >>>>>>> Stashed changes` (index entry UU), and the next commit of that document records the
 * markers under the person's name. So:
 *   1. A draft the remote also changed is detected BEFORE the rebase (dirty paths against the paths the remote changed
 *      since the merge base); the cycle is skipped, nothing is touched, the next cycle tries again (by then the workbench
 *      has usually committed the draft). Returns { ok: false, skipped: true, ... }.
 *   2. Otherwise the rebase runs with --autostash. A re-apply that conflicts anyway is repaired (repairUnmerged): the
 *      person's version is put back, unstaged, and the stash entry dropped; markers are never left on disk.
 *   3. What a third party had STAGED (the workbench's `git add`, the ledger untracking) is staged again afterwards: stash
 *      re-apply and `rebase --abort` bring it back as an unstaged change.
 * `git` is `(args) => Promise<{ stdout }>` (rejects on a non-zero exit), run in the vault.
 */

const lit = (args) => ["--literal-pathspecs", ...args];
const zlist = (s) => s.split("\0").filter(Boolean);

/** `status --porcelain=v1 -z` of tracked paths -> { dirty: all changed tracked paths, staged: paths with an index change }. */
async function dirtyState(git) {
  const { stdout } = await git(lit(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no"]));
  const dirty = [], staged = [];
  for (const it of stdout.split("\0")) {
    if (!it) continue;
    const xy = it.slice(0, 2), path = it.slice(3);
    dirty.push(path);
    if (xy[0] !== " " && xy[0] !== "?") staged.push(path);
  }
  return { dirty, staged };
}

/**
 * Put the person's version back for every path left unmerged by a stash re-apply (their text is the "theirs" side of that
 * merge), unstaged, and drop the autostash entry. -> the repaired paths.
 */
export async function repairUnmerged(git) {
  const { stdout } = await git(lit(["diff", "--name-only", "--diff-filter=U", "-z"]));
  const paths = zlist(stdout);
  if (!paths.length) return [];
  for (const p of paths) {
    await git(lit(["checkout", "--theirs", "--", p]));
    await git(lit(["reset", "-q", "--", p]));
  }
  await git(["stash", "drop", "-q"]).catch(() => {});
  return paths;
}

async function restage(git, staged) {
  const now = new Set((await dirtyState(git)).staged);
  for (const p of staged) {
    if (now.has(p)) continue;
    // a staged removal (file gone, or untracked-and-ignored on disk) or a staged change that went back to unstaged
    await git(lit(["rm", "--cached", "-q", "--ignore-unmatch", "--", p])).catch(() => {});
    await git(lit(["add", "--", p])).catch(() => {});
  }
}

/** Rebase the current branch onto `ref` (e.g. "origin/main"). -> { ok, skipped?, overlap?, repaired?, error? }. */
export async function rebaseKeepingDrafts(git, ref) {
  const before = await dirtyState(git);
  if (before.dirty.length) {
    const { stdout } = await git(lit(["diff", "--name-only", "-z", "--no-renames", `HEAD...${ref}`]));
    const upstream = new Set(zlist(stdout));
    const overlap = before.dirty.filter((p) => upstream.has(p));
    if (overlap.length) {
      return { ok: false, skipped: true, overlap, error: "the remote changed a file that has an uncommitted draft; rebase skipped this cycle" };
    }
  }
  let result = { ok: true };
  try {
    await git(["rebase", "--autostash", ref]);
    const repaired = await repairUnmerged(git);
    if (repaired.length) result = { ok: true, repaired };
  } catch (e) {
    const error = (e?.stderr || e?.message || String(e)).toString().slice(0, 400);
    await git(["rebase", "--abort"]).catch(() => {});
    result = { ok: false, error };
    await repairUnmerged(git).catch(() => {});
  }
  await restage(git, before.staged);
  return result;
}

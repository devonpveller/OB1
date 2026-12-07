// Vault git maintenance (rw-wiki-git-maint-cause).
//
// Cause: from git 2.54 the auto-maintenance that every commit spawns
// (`git maintenance run --auto --detach`) uses the "geometric" strategy, which
// repacks with `git repack -d --geometric`. Up to git 2.55 the maintenance lock
// is released when the parent exits at --detach, so the detached repacks are
// unlocked: back-to-back commits start overlapping repacks (8-18 at once in the
// stress runs) that delete each other's packs, and objects, refs and reflog
// entries go missing (upstream fix: "builtin/maintenance: fix locking with
// --detach", git 2.55.0). The older default ("gc" strategy) was protected by
// gc's own gc.pid lock, which is why git 2.47 stayed clean.
//
// Fix: no writer of the vault (this service or the workbench, any git version)
// runs auto-maintenance; the vault's .git/config says so. This service runs it
// at ONE safe point instead - after its own compile commit, inside the compile
// (compiles never overlap) - in the foreground, so git's maintenance lock is
// held until the last task ends and a second maintenance cannot start.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const pexec = promisify(execFile);

// Written into the vault's .git/config on every start (idempotent), so vaults
// created before this existed get it too, and every git that touches the
// vault - not only this service's - reads it.
export const VAULT_MAINTENANCE_CONFIG = Object.freeze([
  // No commit, fetch, rebase or merge spawns auto-maintenance (git 2.29+).
  ["maintenance.auto", "false"],
  // Belt and braces: should anything run auto-maintenance anyway, it runs in
  // the foreground, where the lock covers the whole run.
  ["maintenance.autoDetach", "false"],
]);

export const VAULT_MAINTENANCE_ARGS = Object.freeze(["maintenance", "run", "--auto", "--no-detach", "--quiet"]);

function defaultRun(gitDir, args) {
  return pexec("git", ["-C", gitDir, ...args], { maxBuffer: 8 * 1024 * 1024 });
}

export async function applyVaultMaintenanceConfig(gitDir, run = defaultRun) {
  for (const [key, value] of VAULT_MAINTENANCE_CONFIG) await run(gitDir, ["config", key, value]);
}

// The safe point: call only where no other maintenance of this vault can be
// running (after the compile's own commit). `--auto` keeps git's thresholds, so
// most calls do nothing; `--no-detach` keeps the lock for the whole run.
// Never throws: a failed maintenance must not fail the compile it follows.
export async function runVaultMaintenance(gitDir, run = defaultRun) {
  const t0 = Date.now();
  try {
    await run(gitDir, [...VAULT_MAINTENANCE_ARGS]);
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: (e?.stderr || e?.message || String(e)).toString().slice(0, 400) };
  }
}

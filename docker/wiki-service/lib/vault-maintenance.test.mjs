// node --test docker/wiki-service/lib/vault-maintenance.test.mjs
// rw-wiki-git-maint-cause: the vault never runs git's detached auto-maintenance
// (overlapping unlocked geometric repacks lose objects on git 2.54); the wiki
// runs maintenance itself, in the foreground, once per compile.
// Runs the image's real git. Deterministic: it checks WHICH maintenance runs and
// how, not whether a race happens to corrupt (that stress lives in the lab
// runner - see the findings note).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyVaultMaintenanceConfig, runVaultMaintenance, VAULT_MAINTENANCE_ARGS,
} from "./vault-maintenance.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function g(dir, args, env = {}) {
  return execFileSync("git", ["-C", dir, ...args], { env: { ...process.env, ...env }, encoding: "utf8" });
}
function repo() {
  const d = mkdtempSync(join(tmpdir(), "vault-maint-"));
  g(d, ["init", "-q", "-b", "main"]);
  g(d, ["config", "user.email", "t@x"]);
  g(d, ["config", "user.name", "t"]);
  return d;
}
function commits(d, n, trace) {
  for (let i = 0; i < n; i++) {
    writeFileSync(join(d, `f${i}.md`), `page ${i}\n`);
    g(d, ["add", "--", `f${i}.md`], { GIT_TRACE2_EVENT: trace });
    g(d, ["commit", "-q", "-m", `c ${i}`], { GIT_TRACE2_EVENT: trace });
  }
}
const events = (trace) => (existsSync(trace) ? readFileSync(trace, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const isMaintRun = (argv = []) => argv.some((a, i) => a === "maintenance" && argv[i + 1] === "run");
const maintStarts = (trace) => events(trace).filter((e) => e.event === "start" && isMaintRun(e.argv));
const detached = (trace) => events(trace).some((e) => e.event === "region_enter" && e.category === "maintenance" && e.label === "detach");

test("control: on this image's git a plain commit spawns detached auto-maintenance (the hazard is real here)", () => {
  const d = repo();
  const t = `${d}.trace`;
  try {
    commits(d, 3, t);
    const runs = maintStarts(t);
    assert.ok(runs.length >= 3, `expected one auto-maintenance per commit, saw ${runs.length}`);
    assert.ok(runs.every((e) => e.argv.includes("--auto") && e.argv.includes("--detach")), "auto-maintenance is spawned with --auto --detach");
  } finally { rmSync(d, { recursive: true, force: true, maxRetries: 5 }); rmSync(t, { force: true }); }
});

test("with the vault config, commits spawn NO auto-maintenance", async () => {
  const d = repo();
  const t = `${d}.trace`;
  try {
    await applyVaultMaintenanceConfig(d);
    assert.equal(g(d, ["config", "maintenance.auto"]).trim(), "false");
    assert.equal(g(d, ["config", "maintenance.autoDetach"]).trim(), "false");
    commits(d, 5, t);
    assert.equal(maintStarts(t).length, 0, "a commit spawned git maintenance despite maintenance.auto=false");
    await applyVaultMaintenanceConfig(d); // idempotent: every start rewrites it
    assert.equal(g(d, ["config", "--get-all", "maintenance.auto"]).trim(), "false");
  } finally { rmSync(d, { recursive: true, force: true }); rmSync(t, { force: true }); }
});

test("the safe-point run is foreground: no detach, tasks done and the lock gone when it returns", async () => {
  const d = repo();
  const t = `${d}.trace`;
  try {
    await applyVaultMaintenanceConfig(d);
    commits(d, 4, "");
    g(d, ["config", "maintenance.geometric-repack.auto", "-1"]); // force the repack task now
    const r = await runVaultMaintenance(d, (dir, args) => {
      execFileSync("git", ["-C", dir, ...args], { env: { ...process.env, GIT_TRACE2_EVENT: t } });
    });
    assert.equal(r.ok, true, r.error);
    assert.ok(maintStarts(t).length >= 1, "git maintenance did not run");
    assert.equal(detached(t), false, "maintenance detached: its lock is dropped and repacks can overlap");
    assert.ok(readdirSync(join(d, ".git/objects/pack")).some((f) => f.endsWith(".pack")), "the repack had not finished when the call returned");
    assert.equal(existsSync(join(d, ".git/objects/maintenance.lock")), false, "maintenance lock left behind");
    g(d, ["fsck", "--full", "--no-progress"]);
  } finally { rmSync(d, { recursive: true, force: true }); rmSync(t, { force: true }); }
});

test("the safe-point command is exactly maintenance run --auto --no-detach --quiet", () => {
  assert.deepEqual([...VAULT_MAINTENANCE_ARGS], ["maintenance", "run", "--auto", "--no-detach", "--quiet"]);
});

test("a failed maintenance never throws (the compile it follows must not fail)", async () => {
  const r = await runVaultMaintenance("/nonexistent", async () => { throw Object.assign(new Error("boom"), { stderr: "fatal: boom" }); });
  assert.equal(r.ok, false);
  assert.match(r.error, /boom/);
});

test("wiki-service wires it: config in ensureRepo, one run after the compile commit", () => {
  const src = readFileSync(join(HERE, "..", "wiki-service.mjs"), "utf8");
  const ensure = src.slice(src.indexOf("async function ensureRepo()"), src.indexOf("async function gitPullRebase()"));
  assert.match(ensure, /await applyVaultMaintenanceConfig\(WIKI_GIT_DIR\)/, "ensureRepo must write the maintenance config");
  assert.ok(ensure.indexOf("applyVaultMaintenanceConfig") < ensure.indexOf('"commit"'), "config before the initial commit");
  const compile = src.slice(src.indexOf("async function compile("));
  const commitAt = compile.indexOf("wiki compile ${ts}");
  const maintAt = compile.indexOf("runVaultMaintenance(WIKI_GIT_DIR)");
  assert.ok(commitAt > 0 && maintAt > commitAt, "the maintenance run follows the compile commit");
  assert.ok(maintAt < compile.indexOf("finally {"), "inside the compile (running=true), not after it");
});

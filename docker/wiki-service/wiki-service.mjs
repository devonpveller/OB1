/**
 * openbrain-wiki — compiler + scheduler + on-demand trigger.
 *
 * Runs recipes/entity-wiki/generate-wiki.mjs (--batch) into the shared
 * wiki volume, then git-commits the result (D16: local commits only, no
 * remote, no secrets). Compiles are DEMAND-DRIVEN and coalesced
 * (research-workbench P1c, operator 2026-09-25 20:21): on boot (opt-out),
 * when new research/sources/thoughts settle (change-watch), and on
 * POST /recompile - no daily recompile, and nothing waits for the viewer to
 * be idle (20:27). The wiki is fully regenerable: delete the volume
 * and the next compile rebuilds it from OpenBrain.
 *
 * No npm deps — Node builtins only. Env:
 *   OPEN_BRAIN_URL EMBEDDING_BASE_URL EMBEDDING_API_KEY EMBEDDING_MODEL
 *   EMBEDDING_DIMENSION LLM_BASE_URL LLM_API_KEY LLM_MODEL
 *   OPEN_BRAIN_SERVICE_KEY MCP_ACCESS_KEY
 *   WIKI_OUT_DIR (=/wiki/content)  WIKI_GIT_DIR (=/wiki)
 *   RECIPE_PATH (=/recipes/entity-wiki/generate-wiki.mjs)
 *   COMPILE_ON_BOOT (=true)
 *   WIKI_WATCH_ENABLED (=true) WIKI_WATCH_INTERVAL_MIN (=3)
 *   WIKI_BATCH_MIN_LINKED (=1)  WIKI_MAX_SOURCES (=5)  PORT (=8000)
 *   TZ (log and commit times in local time)
 */
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile, readFile, copyFile, chmod, rm, readdir, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
// Canonical slug algorithm — shared single source of truth (G5, plan §14.1).
// Imported from the bind-mounted recipes dir (../recipes:/recipes:ro), the
// same mount this service already reads the recipe from (RECIPE_PATH). The
// hand-synced slugifyEntity/slugifyNotebook copies are gone — no more drift.
import { slugifyEntity, slugifyNotebook } from "file:///recipes/_shared/slug.mjs";
// Idempotent writes (churn fix): an unchanged file keeps its mtime so the
// viewer's polling watcher does not see a phantom change every compile.
import { writeIfChanged } from "file:///recipes/_shared/write-if-changed.mjs";
// One definition of "which entities have earned a page" — shared by the
// orphan sweep, the planned manifest, and the backfill slice (see the
// module header for the 2026-08-25 churn-loop invariant).
import {
  mergeLinkCounts,
  keptEntityPages,
  planEntityQueue,
  backfillSlice,
  entitySlug,
} from "./lib/entity-links.mjs";
import { shouldSupervisorCompile } from "./lib/drain-supervisor.mjs";
// rw-wiki-compile-portions: the changed entities are worked through in portions, and a stopped step says why it stopped.
// The decisions are in lib/compile-loop.mjs (unit-tested); this file supplies their effects.
import { readChanged, portionProblem, portionLimit, STUCK_MS } from "./lib/catch-up.mjs";
import { runCatchUp, closing, continueIn, owedWork, waitingPages, backfillCandidates, soberState } from "./lib/compile-loop.mjs";
import { childError, describeChildFailure } from "./lib/child-failure.mjs";
// The sweeps are the DELETE half of the wiki_pages contract: a page removed
// from disk must lose its row, or search/nav would keep serving a dead link
// (wiki-dynamic-index P1). Best-effort: never fails a compile.
// The pages this service writes itself (the vault-root index, notes/README)
// get their rows through the same queue + flush as every compiled page (D13:
// compiled means the row landed).
import {
  deleteWikiPages, deleteWikiPagesUnder, queueWikiPage, queueWikiPageIfRowDiffers, writeWikiPage, finishWikiPages, retryUnsyncedRows, recordDriftedRows, EXIT_COMPLETED_WITH_FAILURES, EXIT_UNFINISHED,
  isDatabaseUnavailableError,
} from "file:///recipes/_shared/wiki-pages.mjs";
// rw-p1a-deploy-prep (RV-5): the vault .gitignore is MERGED, never rewritten.
import { mergeGitignore } from "./lib/vault-gitignore.mjs";
// research-workbench P1c (rw-p1b-ready review R-1): a hard kill's staged leftovers.
// rw-wiki-hidden-source round 5: which vault files are compiler-owned output (never notes/, never AI notes)
import { isRegenerable } from "file:///recipes/_shared/page-classes.mjs";
// rw-wiki-hidden-source round 3: a bounded retry of failed entities.
import { planRetry, watchGate } from "./lib/retry-backoff.mjs";
import { readStateFile, writeStateFile, readStateWithdrawingOnFailure } from "./lib/state-file.mjs";
import { sweepStaged } from "./lib/staged-sweep.mjs";
// rw-vault-commit-scope: the compile commits only what it generates, never a person's note or anything anyone staged
import { commitGenerated } from "./lib/compile-commit.mjs";
import { rebaseKeepingDrafts } from "./lib/pull-rebase.mjs";
// rw-wiki-git-maint-cause: no auto-maintenance on the vault; one foreground run per compile.
import { applyVaultMaintenanceConfig, runVaultMaintenance } from "./lib/vault-maintenance.mjs";
// rw-wiki-hidden-source: a suppressed / cut-loose source's leaf page is removed, linked or not.
import { sweepHiddenSourceLeaves, hiddenIdsQuery, hiddenPrelude, hiddenSinceQuery, hiddenListQuery, allSourcesQuery, readById, diffHidden, citedIn, standingSources, judgeStanding, entitiesOfSourcesQuery, withdrawEntityPages, withdrawSlugPages, mergeWithdrawn, pendingWithdrawn, WITHDRAWN_FILE } from "./lib/hidden-leaves.mjs";
// rw-p1a-render attempt 4 (tester NA3-3): a compile the database outage
// stopped sends one transient notification per outage (lib/outage-notify.mjs).
import { notify, forgetNotification } from "file:///recipes/_shared/compile-notify.mjs";
import { createOutageNotifier } from "./lib/outage-notify.mjs";
// D13 item 4: the files-vs-rows check runs after every compile.
import { reconcile, formatReport, compileOwns, HEAL_MAX } from "file:///recipes/_shared/reconcile-wiki-pages.mjs";
// D13 item 6: the compile's open structural failures (skipped until their
// inputs change; listed in /status and by the reconciliation).
import { listOpen, codeFingerprint } from "file:///recipes/_shared/structural-ledger.mjs";

const pexec = promisify(execFile);

const ENV = process.env;
const PORT = parseInt(ENV.PORT || "8000", 10);
const MCP_ACCESS_KEY = ENV.MCP_ACCESS_KEY || "";
const WIKI_OUT_DIR = ENV.WIKI_OUT_DIR || "/wiki/content";
const WIKI_GIT_DIR = ENV.WIKI_GIT_DIR || "/wiki";
const RECIPE_PATH = ENV.RECIPE_PATH || "/recipes/entity-wiki/generate-wiki.mjs";
const SYNTH_PATH = ENV.SYNTH_PATH || "/recipes/wiki-synthesis/scripts/synthesize-notebooks.mjs";
// research-workbench P1c: no daily recompile (it went with the rest of the
// rebuild machinery - the 04:00 clean recompile existed for the retired
// builder's orphan HTML; rows are what is presented). WIKI_RECOMPILE_HOUR is
// no longer read.
const COMPILE_ON_BOOT = (ENV.COMPILE_ON_BOOT || "true") !== "false";
// Change-driven recompile: poll OpenBrain for new/edited sources or
// thoughts since the last compile; when activity settles (no new arrivals
// for one watch interval = debounce/coalesce a research burst), compile.
const WATCH_ENABLED = (ENV.WIKI_WATCH_ENABLED || "true") !== "false";
const WATCH_INTERVAL_MIN = Math.max(1, Number(ENV.WIKI_WATCH_INTERVAL_MIN || "3"));
const BATCH_MIN_LINKED = ENV.WIKI_BATCH_MIN_LINKED || "1";
// rw-wiki-compile-portions (lib/catch-up.mjs): the entity pages of a compile are written in portions of about PORTION_MS each,
// one child process per portion, the progress saved after each; after ROUND_MS no new portion starts, the once-per-compile
// steps run (notebooks, sweeps, manifest, reconciliation, commit), and the next compile goes on CONTINUE_MS later.
// WIKI_BATCH_LIMIT is no longer read: no number of changes turns a compile into a FULL one.
const PORTION_MS = Math.max(0.1, Number(ENV.WIKI_PORTION_MIN || "10")) * 60_000;
const ROUND_MS = Math.max(0.1, Number(ENV.WIKI_ROUND_MIN || "60")) * 60_000;
const CONTINUE_MS = 60_000;
const STUCK_LIMIT_MS = Math.max(0.05, Number(ENV.WIKI_STUCK_MIN || STUCK_MS / 60_000)) * 60_000;
// how long an entity is left alone after its stamp: the worker links the evidence after it
const SETTLE_MS = Math.max(0, Number(ENV.WIKI_SETTLE_S || "60")) * 1000;
const MAX_SOURCES = ENV.WIKI_MAX_SOURCES || "5";
// Bounded queue drain: each incremental compile ALSO generates this many
// pages from the planned manifest (most-recently-active first), so the
// registered-but-never-built backlog shrinks steadily instead of sitting
// "queued" forever. 0 disables.
const BACKFILL_PER_COMPILE = Math.max(0, Number(ENV.WIKI_BACKFILL_PER_COMPILE || "25"));
// Self-continuing drain (operator 2026-08-23: "all compilations should be
// working towards a completed state"): backfill only rides compiles, and
// compiles only fire on research activity (P1c: no daily) — on a quiet day the
// queue stalled. When a compile backfilled pages AND the queue is still
// non-empty, another compile is scheduled after this delay, so the drain
// converges continuously in bounded slices. 0 disables (queue then drains
// only on organic compiles).
const BACKFILL_CONTINUE_MIN = Math.max(0, Number(ENV.WIKI_BACKFILL_CONTINUE_MIN || "10"));
// Drain SUPERVISOR (incident 2026-08-29). The backfill chain is re-armed at
// the end of a SUCCESSFUL compile, so one failure ends it silently - a boot
// compile that hit a PostgREST 503 left 6,274 pages queued for 3h35m. This is
// the floor: every SUPERVISOR_MIN, if eligible pages are queued and no compile
// has finished for SUPERVISOR_FLOOR_MIN, restart the chain. 0 disables.
const BACKFILL_SUPERVISOR_MIN = Math.max(0, Number(ENV.WIKI_BACKFILL_SUPERVISOR_MIN || "15"));
const BACKFILL_SUPERVISOR_FLOOR_MIN = Math.max(
  1,
  Number(ENV.WIKI_BACKFILL_SUPERVISOR_FLOOR_MIN || "45"),
);
// research-workbench P1c (operator 2026-09-25 20:27, "purely performance-
// based"): the viewer-idle gate is GONE - the bulk backfill no longer defers
// while a reader uses the wiki (it read the viewer's /__last-access, which the
// viewer no longer serves). Pages are rows, so nothing a reader sees waits on
// the drain, and the drain's LLM calls run under the wiki's own caller key
// (LLM_API_KEY = OB_WIKI_LLM_KEY, compose), which llm-queue ranks below every
// interactive caller (inference/llm-queue policy.py "ob-wiki" rank 3). The
// gate returns only as a measured remedy: a P1 measurement on record showing
// the backfill breaking the P1 floors. WIKI_BACKFILL_IDLE_MIN and VIEWER_URL
// are no longer read.

// Pre-compile entity extraction. The worker drains the thought + source
// queues so entity/source_entities links are fresh before the wiki is
// built (this is what makes sources attach to the RIGHT entity). Each
// worker call processes a bounded batch; we loop until both queues are
// empty or WORKER_DRAIN_MAX_MIN is hit. Non-fatal: a compile still runs
// on whatever has been extracted so far.
const WORKER_URL = ENV.WORKER_URL || "http://openbrain-entity-worker:8000";
const DRAIN_BEFORE_COMPILE = (ENV.DRAIN_BEFORE_COMPILE || "true") !== "false";
const WORKER_DRAIN_MAX_MIN = Math.max(1, Number(ENV.WORKER_DRAIN_MAX_MIN || "30"));

// The longest ONE child process may run: a portion of entity pages gets less
// (portionLimit, and WIKI_STUCK_MIN without a line of output), the graph step
// and the notebook synthesis get theirs in full.
const COMPILE_TIMEOUT_MS = Math.max(1, Number(ENV.WIKI_COMPILE_TIMEOUT_MIN || "120")) * 60_000;
const SYNTH_TIMEOUT_MS = Math.max(1, Number(ENV.WIKI_SYNTH_TIMEOUT_MIN || "60")) * 60_000;

// Optional private-remote push (opt-in; unset = D16 local-commits-only,
// unchanged). WIKI_GIT_REMOTE is an SSH URL; WIKI_GIT_SSH_KEY is the
// mounted (gitignored) deploy private key; pushes go to WIKI_GIT_BRANCH.
const GIT_REMOTE = ENV.WIKI_GIT_REMOTE || "";
const GIT_SSH_KEY = ENV.WIKI_GIT_SSH_KEY || "/secrets/deploy_key";
const GIT_BRANCH = ENV.WIKI_GIT_BRANCH || "main";
// This service is the SOLE generator of the wiki repo's content and the
// content is fully regenerable, so on any non-fast-forward rejection it
// reconciles with an unconditional `git push --force` (always overwrite
// — user-directed). Set "false" to require manual reconciliation.
// Evolving-vault model: pull --rebase before compile keeps pushes
// fast-forward, so force is OFF by default (manual escape only).
const GIT_FORCE = ENV.WIKI_GIT_FORCE || "false";
const OB_URL = (ENV.OPEN_BRAIN_URL || "http://openbrain-rest").replace(/\/+$/, "");
// IdentitiesOnly so it can't fall back to other keys; accept-new trusts
// github.com's host key on first contact (written to a tmp known_hosts).
const GIT_SSH_COMMAND =
  `ssh -i ${GIT_SSH_KEY} -o IdentitiesOnly=yes ` +
  `-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/tmp/known_hosts`;

let running = false;
let outage = null; // createOutageNotifier(...), made once WIKI_OUT_DIR is known (below)
// When the last compile FINISHED, whatever its outcome. The supervisor uses
// this rather than "last success" on purpose: a compile that fails but keeps
// cycling is a different problem from a chain that has stopped cycling.
let lastCompileEndedAt = Date.now();
let lastCompileThrew = false; // the last compile THREW (the watermark was held); set in compile()
let lastStatus = { state: "idle", at: null, ok: null, summary: null, error: null };
let progress = null; // how far the catch-up is (GET /status); set per portion, kept between compiles
let backfillContinueTimer = null; // single continuation timer (see compile()); null when no compile is scheduled

async function git(args) {
  return pexec("git", ["-C", WIKI_GIT_DIR, ...args], { maxBuffer: 8 * 1024 * 1024 });
}

const NOTES_DIR = `${WIKI_GIT_DIR}/notes`;
const STATE_FILE = `${WIKI_GIT_DIR}/.wikistate.json`;

// round 6 (review 5): see lib/state-file.mjs - atomic write, and an unreadable file fails the compile closed
const readState = () => readStateFile(STATE_FILE);
const writeState = (s) => writeStateFile(STATE_FILE, s);

let _stagedSwept = false;
async function ensureRepo() {
  await mkdir(WIKI_OUT_DIR, { recursive: true });
  // notes/ is the human-owned layer — created once, then never touched
  // by the compiler (it only writes under content/).
  await mkdir(NOTES_DIR, { recursive: true });
  const freshRepo = !existsSync(`${WIKI_GIT_DIR}/.git`);
  if (freshRepo) {
    await git(["init", "-q"]);
    await git(["config", "user.email", "wiki@openbrain.local"]);
    await git(["config", "user.name", "openbrain-wiki"]);
  }
  // a kill between `git init` and `git config` on an empty vault left a repository without an identity: every commit failed
  if (!(await git(["config", "user.email"]).catch(() => null))) {
    await git(["config", "user.email", "wiki@openbrain.local"]);
    await git(["config", "user.name", "openbrain-wiki"]);
  }
  // A hard kill's staged leftovers (P1c): swept once per process, before the
  // first compile - every writer is a child of this process, so none runs yet.
  if (!_stagedSwept) {
    _stagedSwept = true;
    const removed = await sweepStaged(WIKI_GIT_DIR).catch((e) => { console.error(`[wiki-service] staged sweep failed: ${e?.message || e}`); return []; });
    if (removed.length) console.log(`[wiki-service] staged sweep: removed ${removed.length} leftover staged file(s): ${removed.slice(0, 5).join(" ")}${removed.length > 5 ? " ..." : ""}`);
  }
  // Idempotent every run (existing repos created before these existed
  // must still get them): pull.rebase, .gitignore (so .wikistate.json is
  // never committed/pulled), notes/ README.
  await git(["config", "pull.rebase", "true"]).catch(() => {});
  // Explicit maintenance settings (rw-wiki-git-maint-cause): git 2.54's
  // detached auto-maintenance runs unlocked geometric repacks that overlap and
  // lose objects. Written every run, before any commit of this process.
  await applyVaultMaintenanceConfig(WIKI_GIT_DIR).catch((e) => {
    console.error(`[wiki-service] vault maintenance config NOT written: ${(e?.stderr || e?.message || e).toString().slice(0, 300)}`);
  });
  // assets/ is the wiki-assets volume (binaries, D-I) — keep it OUT of vault
  // git so the workbench's note commits never stage images.
  // Every operator line is kept; only the missing service entries (state
  // files, the P1a ledgers and their locks) are appended (RV-5: this used to
  // rewrite the file wholesale and drop the operator's lines).
  let curIgnore = "";
  try { curIgnore = await readFile(`${WIKI_GIT_DIR}/.gitignore`, "utf8"); } catch { /* */ }
  const ignore = mergeGitignore(curIgnore);
  if (ignore.changed) {
    await writeFile(`${WIKI_GIT_DIR}/.gitignore`, ignore.text);
    console.log(`[wiki-service] vault .gitignore: added ${ignore.added.join(" ")} (existing lines kept)`);
  }
  // A ledger committed by an earlier image is untracked (the file stays on disk).
  await git(["rm", "--cached", "-q", "--ignore-unmatch", "--",
    "content/.structural-failures.json", "content/.unsynced-rows.json"]).catch(() => {});
  // If a prior (pre-fix) run already tracked the state file, untrack it.
  await git(["rm", "--cached", "-q", "--ignore-unmatch", ".wikistate.json"]).catch(() => {});
  if (!existsSync(`${NOTES_DIR}/README.md`)) {
    // A page like any other (rw-p1b-ready round 4, tester attempt 3 F-T3-1): written
    // through writeWikiPage and its row flushed NOW. It used to be a raw writeFile whose
    // row was only queued with the first compile and landed 1.1-1.7 s later - past the
    // reconcile's 270 ms missing re-check, so every start on a vault without the README
    // read drift 1 (missing: notes/README). Now file -> row is one upsert.
    writeWikiPage(
      `${NOTES_DIR}/README.md`,
      "# Notes\n\nHand-written notes live here. The wiki compiler NEVER " +
        "edits this folder. Each note is tethered to one OpenBrain record " +
        "(by path) and ingested back so it joins the research effort. " +
        "Link freely into `content/` with [[wikilinks]].\n",
    );
    // flushed at once, as its own run: the boot's row is not counted in the first compile's
    // "all N written page row(s) landed" (P1a C12: per cycle), and a row the database
    // refused now is ledgered for the next cycle's retry like any unsynced row
    await finishWikiPages("boot", { outDir: WIKI_OUT_DIR });
  }
  if (freshRepo) {
    await git(["add", "-A"]);
    await git(["commit", "-q", "-m", "wiki: initial repo"]).catch(() => {});
    console.log("[wiki-service] initialized git repo at", WIKI_GIT_DIR);
  }
  if (GIT_REMOTE) {
    try {
      await git(["remote", "set-url", "origin", GIT_REMOTE]);
    } catch {
      await git(["remote", "add", "origin", GIT_REMOTE]).catch(() => {});
    }
  }
}

// Pull the user's note commits before regenerating, so their notes/
// edits and our content/ regen interleave as a normal evolving repo
// (rebase: our generated commits replay on top of theirs). On conflict
// (only if a human edited content/, which they shouldn't) we abort and
// skip this cycle rather than clobber — never force in normal flow.
async function gitPullRebase() {
  if (!GIT_REMOTE || !existsSync(GIT_SSH_KEY)) return { ok: true, skipped: true };
  const key = await preparedKeyPath();
  const sshCmd =
    `ssh -i ${key} -o IdentitiesOnly=yes ` +
    `-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/tmp/known_hosts`;
  const gitEnv = { env: { ...ENV, GIT_SSH_COMMAND: sshCmd }, maxBuffer: 8 * 1024 * 1024 };
  try {
    await pexec("git", ["-C", WIKI_GIT_DIR, "fetch", "origin", GIT_BRANCH], gitEnv);
    // No-op if origin/<branch> doesn't exist yet (fresh remote).
    const { stdout: refs } = await pexec(
      "git", ["-C", WIKI_GIT_DIR, "ls-remote", "--heads", "origin", GIT_BRANCH], gitEnv,
    );
    if (!refs.trim()) return { ok: true, fresh: true };
    // rebaseKeepingDrafts (lib/pull-rebase.mjs): never turns a person's uncommitted draft into conflict markers; skips the
    // cycle when the remote changed the same file, keeps a third party's staged change staged.
    const r = await rebaseKeepingDrafts(
      (a) => pexec("git", ["-C", WIKI_GIT_DIR, ...a], gitEnv), `origin/${GIT_BRANCH}`,
    );
    if (!r.ok) console.error("[wiki-service] pull --rebase did not run:", r.error);
    return r;
  } catch (e) {
    const msg = (e?.stderr || e?.message || String(e)).toString().slice(0, 400);
    console.error("[wiki-service] pull --rebase failed; aborting rebase:", msg);
    await pexec("git", ["-C", WIKI_GIT_DIR, "rebase", "--abort"], gitEnv).catch(() => {});
    return { ok: false, error: msg };
  }
}

// Push to the private remote over SSH with the mounted deploy key.
// Pushes whatever HEAD is to <branch>; never blocks the compile result.
// SSH refuses a key file with group/other-readable perms. Bind mounts
// from a Windows host expose the key as 0644, so copy it to a private
// 0600 path inside the container and point ssh at that.
async function preparedKeyPath() {
  const dst = "/tmp/wiki_deploy_key";
  await copyFile(GIT_SSH_KEY, dst);
  await chmod(dst, 0o600);
  return dst;
}

async function gitPush() {
  if (!GIT_REMOTE) return { pushed: false, reason: "no remote configured" };
  if (!existsSync(GIT_SSH_KEY)) {
    return { pushed: false, error: `deploy key missing at ${GIT_SSH_KEY}` };
  }
  try {
    const key = await preparedKeyPath();
    const sshCmd =
      `ssh -i ${key} -o IdentitiesOnly=yes ` +
      `-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/tmp/known_hosts`;
    const gitEnv = { env: { ...ENV, GIT_SSH_COMMAND: sshCmd }, maxBuffer: 8 * 1024 * 1024 };
    try {
      await pexec(
        "git",
        ["-C", WIKI_GIT_DIR, "push", "origin", `HEAD:refs/heads/${GIT_BRANCH}`],
        gitEnv,
      );
      console.log(`[wiki-service] pushed to ${GIT_REMOTE} (${GIT_BRANCH})`);
      return { pushed: true };
    } catch (e) {
      const msg = (e?.stderr || e?.message || "").toString();
      const nonFF = /\[rejected\]|fetch first|non-fast-forward/i.test(msg);
      // Sole generator + regenerable content: a non-FF rejection only
      // ever means an earlier auto-snapshot is on the remote, superseded
      // by this compile. Unconditionally overwrite it (user-directed).
      if (!nonFF || GIT_FORCE !== "true") throw e;
      console.warn("[wiki-service] non-FF; reconciling with --force (sole generator)");
      await pexec(
        "git",
        ["-C", WIKI_GIT_DIR, "push", "--force", "origin", `HEAD:refs/heads/${GIT_BRANCH}`],
        gitEnv,
      );
      console.log(`[wiki-service] force-pushed to ${GIT_REMOTE} (${GIT_BRANCH})`);
      return { pushed: true, reconciled: true };
    }
  } catch (e) {
    const msg = (e?.stderr || e?.message || String(e)).toString().slice(0, 500);
    console.error("[wiki-service] git push failed:", msg);
    return { pushed: false, error: msg };
  }
}

// Drain one worker queue (suffix "" = thoughts, "/sources" = sources)
// until empty or the shared time budget is exhausted.
async function drainQueue(suffix, label, deadlineMs) {
  let totalProcessed = 0;
  let calls = 0;
  let connErrs = 0;
  while (Date.now() < deadlineMs) {
    let j;
    try {
      const r = await fetch(`${WORKER_URL}${suffix}?limit=50`, {
        method: "POST",
        headers: { "x-brain-key": MCP_ACCESS_KEY, "content-type": "application/json" },
      });
      if (!r.ok) {
        console.error(`[wiki-service] worker ${label} drain HTTP ${r.status}`);
        break;
      }
      j = await r.json();
      connErrs = 0;
    } catch (e) {
      // Worker may not be listening yet on a cold boot — retry a few
      // times before giving up rather than skipping extraction.
      connErrs++;
      if (connErrs > 6) {
        console.error(`[wiki-service] worker ${label} unreachable, giving up:`, e?.message || e);
        break;
      }
      console.warn(`[wiki-service] worker ${label} not ready (try ${connErrs}); retrying in 10s`);
      await new Promise((r) => setTimeout(r, 10_000));
      continue;
    }
    calls++;
    const processed = Number(j?.processed ?? 0);
    totalProcessed += processed;
    if (processed === 0) break; // queue empty
  }
  console.log(`[wiki-service] drained ${label}: ${totalProcessed} processed in ${calls} call(s)`);
  return totalProcessed;
}

async function drainWorkerQueues() {
  if (!DRAIN_BEFORE_COMPILE) return;
  const deadline = Date.now() + WORKER_DRAIN_MAX_MIN * 60_000;
  try {
    await drainQueue("", "thoughts", deadline);
    await drainQueue("/sources", "sources", deadline);
  } catch (e) {
    console.error("[wiki-service] pre-compile drain failed (non-fatal):", e?.message || e);
  }
}

// ── OpenBrain (PostgREST via Caddy) client + tethered note ingest ───────────

// Offset-paginated fetch-ALL (pathq MUST carry a stable order=). The flat
// `limit=` caps this file used silently clipped once tables outgrew them —
// found 2026-08-23 with 68,712 entities vs the sweep's unordered limit=20000:
// the kept-set was an ARBITRARY 20k-entity window and every other entity's
// page was deleted as an "orphan" (the operator's "anthropic organization is
// a 404, I'm sure there are many others"), and the planned manifest missed
// the same rows. The hard ceiling is a runaway guard, far above real scale.
async function obFetchAll(pathq, pageSize = 5000, hardCeiling = 500000) {
  const out = [];
  for (let offset = 0; ; offset += pageSize) {
    const rows = await obFetch("GET", `${pathq}&limit=${pageSize}&offset=${offset}`);
    if (!Array.isArray(rows) || rows.length === 0) break;
    out.push(...rows);
    if (out.length > hardCeiling) throw new Error(`fetch exceeded ${hardCeiling} rows: ${pathq}`);
    if (rows.length < pageSize) break;
  }
  return out;
}

async function obFetch(method, pathq, body) {
  const r = await fetch(`${OB_URL}/rest/v1/${pathq}`, {
    method,
    headers: {
      "content-type": "application/json",
      // rw-rest-door-auth: this service's own token (the door refuses a request without one).
      ...restAuth(),
      prefer: method === "POST" ? "return=representation" : "return=minimal",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`OB ${method} ${pathq}: ${r.status} ${(await r.text()).slice(0, 300)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

// One note file ↔ one OpenBrain thought, tethered by metadata.note_path.
// Edit a note → PATCH the SAME row (no duplicate); the content-change
// trigger re-enqueues entity extraction. Delete a note → delete its row.
// Author-owned content trees (operator layout #4/#5):
//   notes/notebooks/<nb>/…    user notes  (user_note)
//   content/notebooks/<nb>/…  AI-generated from external inlets  (ai_note)
// The Changes log (notes/Changes/…) is excluded — it's a log, not a note.
const NOTE_TREES = ["notes/notebooks/", "content/notebooks/"];

// rw-inlet-stamp (plan 08 PD2, slot 470): a note is its owner's. The vault is an inlet connection (INLET_CONNECTION,
// compose: `vault`); its owner is what the database records for it (public.inlet_connections, read through
// rpc/inlet_connection_owner) - never a constant. Every note thought is written with that owner (thoughts.user_id) and
// names its connection; with no connection or no recorded owner, a NEW note is not written (the database would refuse
// it anyway) - an edit of an existing note's row still lands.
const NOTE_INLET = (ENV.INLET_CONNECTION || "").trim();
let noteOwnerKnown = null;
function subjectOk(s) {
  return typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._@|+=:\/-]{0,254}$/.test(s) &&
    !/^(service|system|anonymous):/i.test(s) && s.toLowerCase() !== "operator";
}
async function noteOwner() {
  if (noteOwnerKnown) return noteOwnerKnown;
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(NOTE_INLET)) {
    throw new Error("inlet owner: INLET_CONNECTION is not set (the vault's inlet connection) - the note is not written");
  }
  const v = await obFetch("POST", "rpc/inlet_connection_owner", { p_id: NOTE_INLET });
  if (!subjectOk(v)) throw new Error("inlet owner: no valid owner is recorded for the vault's inlet connection - the note is not written");
  noteOwnerKnown = v;
  return v;
}
function isExcludedNote(file) {
  return !file.endsWith(".md") || /(^|\/)README\.md$/i.test(file) || file.startsWith("notes/Changes/");
}
async function ingestNotes(prevCommit) {
  let changed = [];
  let deleted = [];
  try {
    if (prevCommit) {
      const { stdout } = await git([
        "diff", "--name-status", `${prevCommit}..HEAD`, "--", ...NOTE_TREES,
      ]);
      for (const line of stdout.split("\n")) {
        const m = line.match(/^([ACMRD])\S*\t(.+?)(?:\t(.+))?$/);
        if (!m) continue;
        const status = m[1];
        const file = (m[3] || m[2]).trim();
        if (isExcludedNote(file)) continue;
        if (status === "D") deleted.push(file);
        else changed.push(file);
      }
    } else {
      const { stdout } = await git(["ls-files", ...NOTE_TREES]);
      changed = stdout.split("\n").filter((f) => f && !isExcludedNote(f));
    }
  } catch (e) {
    console.error("[wiki-service] note diff failed (non-fatal):", e?.message || e);
    return { ingested: 0, deleted: 0 };
  }

  let ingested = 0;
  for (const rel of changed) {
    try {
      const abs = `${WIKI_GIT_DIR}/${rel}`;
      if (!existsSync(abs)) continue;
      const content = await readFile(abs, "utf8");
      // notebook = the segment right after "notebooks/"; title = filename.
      const parts = rel.split("/"); // <tree>/notebooks/<nb-slug>/file.md
      const nbIdx = parts.indexOf("notebooks");
      const notebook = nbIdx >= 0 && parts[nbIdx + 1] ? parts[nbIdx + 1] : "notes";
      const title = parts[parts.length - 1].replace(/\.md$/, "");
      // Authorship: content/notebooks/ defaults to ai_note, notes/ to user_note;
      // frontmatter `source:` overrides either way (P3.4 / #5).
      const isAiTree = rel.startsWith("content/notebooks/");
      const fmBlock = content.match(/^---\n([\s\S]*?)\n---/);
      const fmSource = fmBlock?.[1].match(/^source:\s*(\S+)/m)?.[1];
      const fmAgent = fmBlock?.[1].match(/^agent:\s*"?([^"\n]+)"?/m)?.[1];
      const source = fmSource === "ai_note" || (isAiTree && fmSource !== "user_note")
        ? "ai_note"
        : "user_note";
      // THE PLANE, STATED BY THIS PRODUCER (DFU C.9 H3, operator 2026-08-31). It lives on
      // `meta` rather than at the POST below because this same object is the body of the
      // idempotent PATCH above, which REPLACES `metadata` wholesale - without the key
      // there, every edited note silently loses its mirror. The COLUMN is stated at the
      // POST itself. 'ops': a note in the wiki vault is published wiki material, which is
      // the ops surface, and it is the plane U5's backfill already put this corpus on.
      const meta = { source, note_path: rel, notebook, title, exposure: "ops" };
      if (NOTE_INLET) meta.inlet_connection = NOTE_INLET; // rw-inlet-stamp: the row names its connection (PATCH keeps it)
      if (source === "ai_note" && fmAgent) meta.agent = fmAgent;
      const enc = encodeURIComponent(rel);
      const existing = await obFetch(
        "GET",
        `thoughts?select=id&metadata->>note_path=eq.${enc}&limit=1`,
      );
      if (Array.isArray(existing) && existing[0]) {
        await obFetch("PATCH", `thoughts?id=eq.${existing[0].id}`, { content, metadata: meta });
      } else {
        // `exposure` the COLUMN as well as the mirror inside `meta`: the H3 policies read
        // the column, the currently deployed U5 policy reads the mirror, and this insert
        // bypasses `upsert_thought`, which is where the door's own stamp lives.
        // rw-inlet-stamp: and the note's owner (the vault connection's recorded owner)
        await obFetch("POST", "thoughts", { content, metadata: meta, exposure: "ops", user_id: await noteOwner() });
      }
      ingested++;
    } catch (e) {
      console.error(`[wiki-service] note ingest failed for ${rel}:`, e?.message || e);
    }
  }
  let delc = 0;
  for (const rel of deleted) {
    try {
      const enc = encodeURIComponent(rel);
      await obFetch("DELETE", `thoughts?metadata->>note_path=eq.${enc}`);
      delc++;
    } catch (e) {
      console.error(`[wiki-service] note delete failed for ${rel}:`, e?.message || e);
    }
  }
  console.log(`[wiki-service] notes ingested: ${ingested} upserted, ${delc} deleted`);
  return { ingested, deleted: delc };
}

// The failed-page ledger generate-wiki keeps (pages the model or the database did not answer for). A slice of it is retried in
// every compile; before the ledger, a failure exited 0, the watermark advanced, and the page froze stale forever.
const FAILED_LEDGER = `${WIKI_OUT_DIR}/.failed-entity-ids.json`;
async function readFailedLedger() {
  try {
    const j = JSON.parse(await readFile(FAILED_LEDGER, "utf8"));
    return Array.isArray(j) ? j : [];
  } catch { return []; } // no ledger - nothing failed
}

// Rows of WITHDRAWN pages: a delete that did not land fails the compile (deleteWikiPages only says so).
async function deleteWithdrawnRows(slugs) {
  if (!(await deleteWikiPages(slugs))) throw new Error("the rows of withdrawn pages could not be deleted (the compile fails closed)");
}

// One child process, its failure named with the time it ran and its limit (lib/child-failure.mjs).
// stuckMs: a child that prints nothing for that long is stopped, whatever is left of its limit.
async function runStep(step, args, { env, limitMs, stuckMs = 0 }) {
  const t0 = Date.now();
  let quiet = null;
  let stuck = false;
  try {
    const p = pexec("node", args, { env, maxBuffer: 32 * 1024 * 1024, timeout: limitMs });
    if (stuckMs) {
      const again = () => { clearTimeout(quiet); quiet = setTimeout(() => { stuck = true; p.child.kill(); }, stuckMs); };
      again();
      p.child.stdout.on("data", again);
      p.child.stderr.on("data", again);
    }
    const { stdout, stderr } = await p;
    return { stdout, stderr, code: 0, ms: Date.now() - t0 };
  } catch (e) {
    // A run that COMPLETED with structural failures or unsynced rows: the pages that compiled landed, the failures are
    // recorded, and the cycle goes on - a structural failure is never retried by the next cycle (D13 item 6).
    if (e?.code === EXIT_COMPLETED_WITH_FAILURES) {
      return { stdout: String(e.stdout || ""), stderr: String(e.stderr || ""), code: e.code, ms: Date.now() - t0 };
    }
    throw childError(e, { step, elapsedMs: Date.now() - t0, limitMs, stuckMs: stuck ? stuckMs : 0 });
  } finally {
    clearTimeout(quiet);
  }
}

// ── Orphan sweep ────────────────────────────────────────────────────────────
// slugifyEntity / slugifyNotebook are imported from the shared canonical
// module (top of file). Only used when an entity has no pinned wiki_slug yet.

// Walks one level under outDir/<subdir>/ and returns absolute paths of
// .md files, skipping README.md.
async function listEntityFiles(outDir) {
  const out = [];
  let typeDirs;
  try {
    typeDirs = await readdir(outDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of typeDirs) {
    if (!d.isDirectory()) continue;
    // Non-entity page classes, each with its OWN kept-set, skipped here so the
    // entity sweep never deletes them against the wrong set: `notebook/` (P2
    // hubs → sweepOrphanNotebookPages), `topic/` (retired, swept wholesale),
    // `thought/`+`source/` (P1 leaves → sweepOrphanLeafPages).
    // `notebooks/` (plural) holds AI-authored notes (content/notebooks/<nb>/) —
    // author-owned-in-content, never swept. `notebook/` (singular) = the hubs.
    if (
      d.name === "notebook" || d.name === "notebooks" || d.name === "topic" ||
      d.name === "thought" || d.name === "source"
    ) continue;
    const dirPath = `${outDir}/${d.name}`;
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch { continue; }
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (!e.name.endsWith(".md")) continue;
      if (/^README\.md$/i.test(e.name)) continue;
      out.push(`${dirPath}/${e.name}`);
    }
  }
  return out;
}

// Brain → wiki delete-propagation. After each compile, query the
// authoritative kept-set from OpenBrain (entities meeting the
// BATCH_MIN_LINKED threshold) and remove any content/<type>/<slug>.md
// not in that set. This is what makes a thought-delete in the brain
// erase the corresponding wiki page on the next compile.
// The compile's shared Open-Brain snapshot: every entity + link counts
// across BOTH junction tables. Paginated fetch-ALL — a partial result
// deletes real pages downstream, so any failure (including the runaway
// ceiling) makes the caller skip both consumers. SOURCE links count too
// (tombstone-filtered), mirroring generate-wiki listBatchCandidates:
// counting only thought links once made research-derived source-only
// pages vanish in the same cycle they were written.
async function fetchEntityLinkData() {
  const entities = await obFetchAll(
    "entities?select=id,canonical_name,entity_type,metadata,updated_at&order=id.asc",
  );
  // rw-inlet-owner (slot 440): only SHARED thoughts (user_id NULL) count as a link - a page is shared output, and a
  // thought with an owner is that owner's alone (the compile reads the same set: recipes/entity-wiki/generate-wiki.mjs)
  const tRows = await obFetchAll(
    "thought_entities?select=entity_id,thoughts!inner(id)&thoughts.user_id=is.null&order=entity_id.asc,thought_id.asc",
  );
  const sRows = await obFetchAll(
    "source_entities?select=entity_id,sources!inner(id)&sources.retraction_committed_at=is.null&order=entity_id.asc,source_id.asc",
  );
  return { entities, counts: mergeLinkCounts(tRows, sRows) };
}

// Takes the compile's shared link snapshot (fetchEntityLinkData) so the
// kept-set here and the planned manifest are computed from the SAME data —
// they can never disagree about who deserves a page (lib/entity-links.mjs
// holds the invariant + the churn story). null snapshot → skip: a partial
// kept-set deletes real pages.
async function sweepOrphanEntityPages(linkData) {
  const minLinked = Math.max(1, Number(BATCH_MIN_LINKED) || 1);
  if (!linkData) {
    console.error("[wiki-service] orphan-sweep skipped: no entity link data this compile");
    return { kept: 0, deleted: 0, error: true };
  }
  const kept = keptEntityPages(linkData.entities, linkData.counts, minLinked, slugifyEntity);
  const files = await listEntityFiles(WIKI_OUT_DIR);
  let deleted = 0;
  const droppedSlugs = [];
  for (const abs of files) {
    // listEntityFiles joins with "/": a "\" here is part of a file name (Linux),
    // never a separator - the dropped row is the file's own (rw-p1a-deploy-prep attempt 2)
    const rel = abs.slice(WIKI_OUT_DIR.length + 1);
    if (kept.has(rel)) continue;
    try {
      await rm(abs, { force: true });
      deleted++;
      droppedSlugs.push(`content/${rel.replace(/\.md$/, "")}`);
    } catch (e) {
      console.error(`[wiki-service] orphan-sweep delete failed for ${rel}:`, e?.message || e);
    }
  }
  if (deleted > 0) {
    console.log(`[wiki-service] orphan-sweep: deleted ${deleted} stale entity page(s)`);
    await deleteWikiPages(droppedSlugs);
  }
  return { kept: kept.size, deleted };
}

// P2.3 — notebook hubs replace topic pages. Keep only `content/notebook/<slug>.md`
// for an ACTIVE thread (the slug kept-set comes from threads.slug), and RETIRE
// the old `topic/` layer wholesale (synthesis now lands in notebook/). The
// `notebook/` dir has its own kept-set here, exactly as `topic/` used to —
// don't let the entity sweep eat hubs (same bug-class as the leaf sweep).
async function sweepOrphanNotebookPages() {
  // 1. Retire the old layers (one-time, idempotent): `topic/` (research
  //    synthesis, superseded) and the SINGULAR `notebook/` (hubs moved into
  //    content/notebooks/<slug>/<slug>.md).
  let retired = 0;
  for (const d of ["topic", "notebook"]) {
    const dir = `${WIKI_OUT_DIR}/${d}`;
    if (existsSync(dir)) {
      try { await rm(dir, { recursive: true, force: true }); retired++; }
      catch (e) { console.error(`[wiki-service] ${d}/ retire failed:`, e?.message || e); }
    }
  }
  await rm(`${WIKI_OUT_DIR}/topic.md`, { force: true }).catch(() => {});
  await rm(`${WIKI_OUT_DIR}/notebook.md`, { force: true }).catch(() => {});
  // ...and their ROWS, every cycle (rw-p1a-deploy-prep, NA4-2): the layers are
  // retired wholesale, so every row under them goes too - with or without a
  // file, including one a writer racing this sweep (a backfill) left. Same
  // DELETE half as the other sweeps; a failed delete is logged, the
  // reconciliation names the orphans, and the renderer never presents one.
  const retiredRows = await deleteWikiPagesUnder(["content/topic", "content/notebook"]);
  if (retiredRows) console.log(`[wiki-service] orphan-sweep: deleted ${retiredRows} row(s) of the retired topic/+notebook/ layers`);

  // 2. Sweep notebook HUB pages (content/notebooks/<slug>/<slug>.md) whose
  //    thread is gone/archived. The folder also holds author-owned AI notes —
  //    only the hub file (named after its folder) is swept; AI notes are left.
  const nbDir = `${WIKI_OUT_DIR}/notebooks`;
  if (!existsSync(nbDir)) return { kept: 0, deleted: retired };
  let active = new Set();
  try {
    const rows = (await obFetch(
      "GET",
      "threads?select=slug,status&status=eq.active&slug=not.is.null&limit=20000",
    )) || [];
    for (const r of rows) if (r.slug) active.add(r.slug);
  } catch (e) {
    console.error("[wiki-service] notebook-sweep query failed (skipping):", e?.message || e);
    return { kept: 0, deleted: retired, error: true };
  }
  let entries;
  try { entries = await readdir(nbDir, { withFileTypes: true }); } catch { return { kept: active.size, deleted: retired }; }
  let deleted = 0;
  const droppedHubSlugs = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const slug = e.name;
    if (active.has(slug)) continue;
    const hub = `${nbDir}/${slug}/${slug}.md`;
    if (existsSync(hub)) {
      try {
        await rm(hub, { force: true });
        deleted++;
        droppedHubSlugs.push(`content/notebooks/${slug}/${slug}`); // the slug form the entity sweep uses
      } catch (err) { console.error(`[wiki-service] notebook hub delete failed for ${slug}:`, err?.message || err); }
    }
  }
  // The DELETE half, as the entity and leaf sweeps do: a swept hub must lose
  // its row too, or the live renderer keeps presenting it (rw-p1a-render
  // attempt 2: the hub sweep removed the file and left an orphan row).
  if (droppedHubSlugs.length) await deleteWikiPages(droppedHubSlugs);
  if (deleted > 0 || retired > 0) {
    console.log(`[wiki-service] orphan-sweep: deleted ${deleted} stale notebook hub(s)${retired ? " + retired topic/+notebook/ layers" : ""}`);
  }
  return { kept: active.size, deleted: deleted + retired };
}

// Recursively collect absolute paths of .md files under `dir`, skipping any
// directory whose absolute path is in `skip` (plus the usual build/git dirs).
async function collectMarkdown(dir, skip, acc = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const abs = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (skip.has(abs)) continue;
      if (/^(\.git|\.quartz-cache|public|node_modules)$/.test(e.name)) continue;
      await collectMarkdown(abs, skip, acc);
    } else if (e.isFile() && e.name.endsWith(".md")) {
      acc.push(abs);
    }
  }
  return acc;
}

// P1.5 — sweep provenance leaf pages (content/thought/<id>.md,
// content/source/<uuid>.md) no longer cited by ANY vault page. A leaf exists
// only to back a citation; once nothing links to it, remove it. CRITICAL: the
// kept-set is read from ON-DISK citations ([[thought/<id>…]] /
// [[source/<uuid>…]]) across every content/ + notes/ page — NOT from "ids
// cited this compile" — so an incremental compile (which regenerates only
// dirty pages) never deletes a leaf still cited by an unchanged page. This is
// a DEDICATED sweep, never the entity sweep (which keys on entity slugs and
// would delete every leaf — the P1.5 data-loss bug).
async function sweepOrphanLeafPages() {
  const thoughtDir = `${WIKI_OUT_DIR}/thought`;
  const sourceDir = `${WIKI_OUT_DIR}/source`;
  const droppedLeafSlugs = [];
  // Scan content/ (minus the leaf dirs themselves) + the author-owned notes/
  // layer, since a hand-written note may also [[source/…]] a leaf.
  const skip = new Set([thoughtDir, sourceDir]);
  const pages = [
    ...(await collectMarkdown(WIKI_OUT_DIR, skip)),
    ...(await collectMarkdown(NOTES_DIR, skip)),
  ];
  const keptThoughts = new Set();
  const keptSources = new Set();
  // Match BOTH the bare (`[[source/<uuid>]]`) and content-prefixed
  // (`[[content/source/<uuid>]]`) link forms. The compiler emits the prefixed
  // form (viewer's Quartz root is the whole vault, so leaf slugs are
  // `content/source/<uuid>`); the bare form is kept for backward-compat. If this
  // regex misses the emitted form, the keep-set is empty and EVERY leaf is
  // wrongly swept as an orphan.
  const reThought = /\[\[(?:content\/)?thought\/(\d+)/g;
  const reSource = /\[\[(?:content\/)?source\/([0-9a-fA-F-]{36})/g;
  const cites = new Map(); // slug -> the source ids its FILE names (the hidden-source check of what stands reads it)
  for (const p of pages) {
    let text;
    try { text = await readFile(p, "utf8"); } catch { continue; }
    let m;
    while ((m = reThought.exec(text)) !== null) keptThoughts.add(m[1]);
    while ((m = reSource.exec(text)) !== null) keptSources.add(m[1].toLowerCase());
    if (p.startsWith(`${WIKI_OUT_DIR}/`)) { const c = citedIn(text); if (c.size) cites.set(`content/${p.slice(WIKI_OUT_DIR.length + 1).replace(/\.md$/, "")}`, c); }
  }
  // rw-wiki-hidden-source round 6 (review c): a notebook hub withdrawn for a hidden source and not back yet (the model is down)
  // takes its VISIBLE leaves with it in this sweep (no page links them). Keep the leaves the ledger says it linked.
  try {
    for (const e of await pendingWithdrawnPages()) for (const id of e.leaves || []) keptSources.add(String(id).toLowerCase());
  } catch { /* the ledger is best effort; the leaves come back with the hub */ }
  let deleted = 0;
  for (const [dir, kept, isSource] of [
    [thoughtDir, keptThoughts, false],
    [sourceDir, keptSources, true],
  ]) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      const id = e.name.replace(/\.md$/, "");
      const key = isSource ? id.toLowerCase() : id;
      if (kept.has(key)) continue;
      try {
        await rm(`${dir}/${e.name}`, { force: true });
        deleted++;
        droppedLeafSlugs.push(`content/${isSource ? "source" : "thought"}/${id}`);
      } catch (err) {
        console.error(`[wiki-service] leaf orphan delete failed for ${e.name}:`, err?.message || err);
      }
    }
  }
  if (deleted > 0) {
    console.log(`[wiki-service] orphan-sweep: deleted ${deleted} stale leaf page(s)`);
    await deleteWikiPages(droppedLeafSlugs);
  }
  return { kept: keptThoughts.size + keptSources.size, deleted, cites };
}

// The truthful "wiki filler" queue (2026-08-23). Entities the brain knows
// about whose page does NOT exist on disk yet. serve.mjs reads this from the
// shared volume and turns what used to be a bare 404 into an honest status
// page. Derived data: gitignored, quartz-ignored, rewritten (write-if-
// changed) each compile.
//
// Split since 2026-08-25 (churn fix): entries below the sweep's link
// threshold carry `unlinked: true` — the sweep would delete their page the
// same compile it was written, so the backfill must never generate them.
// They stay in the manifest only for the viewer. Returns the count of
// BACKFILL-ELIGIBLE pages (the continue-loop must stop when the real work
// is done, not idle forever on unlinked residue).
async function writePlannedManifest(linkData) {
  if (!linkData) {
    console.error("[wiki-service] planned-manifest skipped: no entity link data (kept last manifest)");
    return 0;
  }
  try {
    // The queue must be TRUE: types the compiler no longer emits (topic layer
    // retired P2.3 — swept wholesale) would sit "queued" forever.
    const RETIRED_TYPES = new Set(["topic"]);
    const minLinked = Math.max(1, Number(BATCH_MIN_LINKED) || 1);
    const { planned, linkedQueued, unlinkedQueued } = planEntityQueue({
      entities: linkData.entities,
      counts: linkData.counts,
      minLinked,
      retiredTypes: RETIRED_TYPES,
      slugifyEntity,
      pageExists: (rel) => existsSync(`${WIKI_OUT_DIR}/${rel}`),
    });
    writeIfChanged(
      `${WIKI_GIT_DIR}/planned.json`,
      JSON.stringify({ generated_at: new Date().toISOString(), planned }) + "\n",
    );
    console.log(
      `[wiki-service] planned manifest: ${linkedQueued} queued page(s)` +
        ` (+${unlinkedQueued} unlinked, not backfill-eligible)`,
    );
    return linkedQueued;
  } catch (e) {
    console.error("[wiki-service] planned-manifest write failed (non-fatal):", e?.message || e);
    return 0;
  }
}

// P4.7 — commit working source-content edits as revisions, ONE per compile.
// The workbench tracks edits as a working head; this snapshots every dirty head
// into source_revisions (stamped with its author). Best-effort: a failure must
// never abort the compile.
const WORKBENCH_URL = ENV.WORKBENCH_URL || "http://openbrain-workbench:8000";
async function commitSourceEdits() {
  try {
    const r = await fetch(`${WORKBENCH_URL}/workbench/source-commit`, {
      method: "POST",
      headers: { "X-Brain-Key": ENV.WORKBENCH_KEY || "" },
    });
    if (r.ok) {
      const j = await r.json().catch(() => ({}));
      if (j.committed) console.log(`[wiki-service] committed ${j.committed} source revision(s)`);
    } else {
      console.error(`[wiki-service] source-commit HTTP ${r.status} (non-fatal)`);
    }
  } catch (e) {
    console.error(`[wiki-service] source-commit failed (non-fatal): ${e.message}`);
  }
}

// P4.7 — commit any still-uncommitted NOTE edits (working-draft model) as git
// revisions before the compile reads/commits the tree. Authored "commit now"
// happens in the workbench; this is the catch-all. Best-effort.
async function commitNoteEdits() {
  try {
    const r = await fetch(`${WORKBENCH_URL}/workbench/note-commit`, {
      method: "POST",
      headers: { "X-Brain-Key": ENV.WORKBENCH_KEY || "" },
    });
    if (r.ok) {
      const j = await r.json().catch(() => ({}));
      if (j.committed) console.log(`[wiki-service] committed pending note edits`);
    }
  } catch (e) {
    console.error(`[wiki-service] note-commit failed (non-fatal): ${e.message}`);
  }
}

function outageNotifier() {
  if (!outage) {
    outage = createOutageNotifier({
      isUnavailable: isDatabaseUnavailableError, notify, forget: forgetNotification, outDir: WIKI_OUT_DIR,
    });
  }
  return outage;
}

// the hidden-source prelude with this service's readers and withdrawers (used by compile() and, with an epoch baseline, when the
// state file is unreadable)
// ids: withdraw exactly these; without them, everything hidden since sinceIso (the unreadable state file: the epoch)
function runHiddenPrelude(sinceIso, ids = null) {
  return hiddenPrelude({
      sinceIso,
      fetchHiddenSince: async (iso) => (ids ? ids.map((id) => ({ id })) : obFetchAll(hiddenSinceQuery(iso))),
      fetchEntityIds: (list) => obFetch("GET", entitiesOfSourcesQuery(list)),
      // the page of an entity that cites a newly hidden source is withdrawn (file + row) BEFORE the recipe regenerates it
      // (round 3, fail closed): a failed regeneration leaves the pending screen, never the old page with the hidden title
      withdraw: (ids) => withdrawEntityPages({
        ids,
        fetchEntities: (list) => obFetch("GET", `entities?select=id,canonical_name,entity_type,metadata&id=in.(${list.join(",")})`),
        slugifyEntity,
        outDir: WIKI_OUT_DIR,
        remove: (f) => rm(f, { force: true }),
        deleteRows: deleteWithdrawnRows,
      }),
      // round 5: every other compiler-owned page that names a newly hidden source (the notebook hub above all) is
      // withdrawn the same way and ledgered, so the retry fires until it is back
      fetchRows: (q) => obFetch("GET", q),
      isRegenerable,
      withdrawSlugs: (slugs) => withdrawSlugPages({ slugs, vaultRoot: WIKI_GIT_DIR, remove: (f) => rm(f, { force: true }), deleteRows: deleteWithdrawnRows }),
      record: (items) => recordWithdrawn(items),
      log: (m) => console.log(`[wiki-service] ${m}`),
    });
}

async function compile(reason) {
  if (running) return { skipped: true, reason: "compile already in progress" };
  running = true;
  lastCompileThrew = false;
  lastStatus = { state: "running", at: new Date().toISOString(), ok: null, summary: null, error: null };
  console.log(`[wiki-service] compile start (${reason})`);
  try {
    await ensureRepo();
    // P4.7 — commit dirty source working-heads + pending note edits as revisions
    // (one per compile) BEFORE the compile reads/commits the tree.
    await commitSourceEdits();
    await commitNoteEdits();
    // Pull the user's note commits first (evolving repo; no wipe/force).
    const pull = await gitPullRebase();
    // an unreadable state file withdraws every hidden source's pages first, then fails the compile (round 6, coordinator)
    const state = await readStateWithdrawingOnFailure({ read: readState, prelude: runHiddenPrelude, log: (m) => console.error(`[wiki-service] ${m}`) });
    const prevCommit = state.last_commit || null;
    const sober = soberState(state, Date.now());
    if (sober && state.watch_iso) console.error("[wiki-service] a progress mark lies in the future (the clock was set back): going back one day");
    let st = sober || state;
    const save = async (patch) => { st = { ...st, ...patch }; await writeState(st); };

    // Tethered note ingest → enqueues extraction for changed notes.
    await ingestNotes(prevCommit);
    // Extract from the freshly-ingested notes + any pending sources.
    await drainWorkerQueues();
    // Rows an earlier portion or cycle left unsynced (the database did not answer, or the reconciliation found them old) are
    // written from their files, before each portion (rw-p1a-render attempt 3; per portion since rw-wiki-compile-portions).
    const retryRows = async () => {
      try {
        await retryUnsyncedRows({ outDir: WIKI_OUT_DIR, vaultDir: WIKI_GIT_DIR, log: (m) => console.log(m) });
      } catch (e) {
        console.error(`[wiki-service] unsynced-row retry FAILED (kept for the next portion): ${e?.message || e}`);
      }
    };

    const childEnv = {
      ...ENV,
      OPEN_BRAIN_URL: OB_URL,
      OPEN_BRAIN_SERVICE_KEY: ENV.OPEN_BRAIN_SERVICE_KEY || ENV.OPEN_BRAIN_REST_TOKEN || "local-trust",
      OB_WIKI_OUT_DIR: WIKI_OUT_DIR,
    };
    // rw-wiki-hidden-source: the change watch's watermark is taken HERE, before anything of this compile reads the database,
    // not at its end: a source changed after this point is newer than it, and the next tick counts it.
    const compileWatermarkIso = new Date().toISOString();
    // FAIL CLOSED (round 4): the newly hidden sources and the pages citing them are read, and those pages withdrawn, BEFORE
    // any page is written, and before every portion: a catch-up runs for hours. A failed read or withdrawal fails the compile
    // here - no recipe run, no mark moved - and the change watch retries. By state, not by time (hidden-leaves.mjs
    // diffHidden). The entities to write again are saved with the new list in one write, so a kill neither forgets them nor
    // withdraws their new pages a second time. No state file = every hidden source (rw-v8-chores).
    const entitiesOf = async (sourceIds) => {
      const out = new Set();
      for (let i = 0; i < sourceIds.length; i += 100) for (const r of await obFetch("GET", entitiesOfSourcesQuery(sourceIds.slice(i, i + 100)))) out.add(r.entity_id);
      return [...out];
    };
    const withdrawHidden = async (s) => {
      const d = diffHidden(s.hidden_seen, await readById((q) => obFetch("GET", q), hiddenListQuery), s.last_compile_iso);
      const citing = d.fresh.length ? await runHiddenPrelude("listed", d.fresh) : [];
      if (d.restored.length) citing.push(...await entitiesOf(d.restored));
      return { hidden_seen: d.seen, urgent: [...new Set([...(s.urgent || []), ...citing])] };
    };
    const recipeFailures = [];
    // Write one portion: a child process over these ids. Resolves only when each page landed or stands on a record that
    // retries it; throws otherwise (compile-loop.mjs says what follows).
    const writePages = async (ids, what) => {
      const args = [
        RECIPE_PATH, "--ids", ids.join(","),
        "--include-sources", "--max-sources", String(MAX_SOURCES),
        "--no-graph", "--out-dir", WIKI_OUT_DIR,
      ];
      if (ENV.WIKI_NOTEBOOK) args.push("--notebook", ENV.WIKI_NOTEBOOK);
      let r;
      try {
        r = await runStep(what, args, { env: childEnv, limitMs: portionLimit({ pages: ids.length, secPerPage: st.sec_per_page, limitMs: COMPILE_TIMEOUT_MS }), stuckMs: STUCK_LIMIT_MS });
      } catch (e) {
        _stagedSwept = false; // the stopped child's staged files are swept at the next start (no writer runs then)
        // the database was away, or the child could not even be started: that says nothing about the pages
        const k = e.failure?.kind;
        e.away = k === "start" || (k === "exit" && (e.failure.code === EXIT_UNFINISHED || isDatabaseUnavailableError(e.message)));
        throw e;
      }
      if (r.code) {
        const why = r.stderr.split("\n").filter((l) => /run FAILED|UNSYNCED/.test(l)).slice(-2).join(" | ");
        recipeFailures.push((why || `${what} completed with failures`).slice(0, 600));
        console.error(`[wiki-service] ${what} completed WITH FAILURES (exit ${r.code}); the cycle continues: ${recipeFailures.at(-1)}`);
      }
      // Surface the recipe's per-entity failures: they exit 0 (the rest of the portion still lands).
      const errLines = r.stderr.trim().split("\n").filter((l) => l.trim()).slice(-3);
      if (errLines.length) console.error(`[wiki-service] recipe stderr tail: ${errLines.join(" | ").slice(-600)}`);
      const problem = portionProblem({ ids, failedLedger: await readFailedLedger(), stdout: r.stdout, stderr: r.stderr, allowAll: !what.startsWith("portion") });
      if (problem) throw Object.assign(new Error(`${what} does not count as done: ${problem}`), { away: true, stderr: r.stderr });
      return { ms: r.ms };
    };
    const code = codeFingerprint([RECIPE_PATH]) + (ENV.LLM_MODEL || "");
    const run = await runCatchUp({
      state: st,
      cfg: { portionMs: PORTION_MS, roundMs: ROUND_MS, limitMs: COMPILE_TIMEOUT_MS, settleMs: SETTLE_MS, backfill: BACKFILL_PER_COMPILE },
      io: {
        save: async (s) => { st = s; await writeState(s); },
        withdraw: withdrawHidden,
        retryRows,
        list: (mark) => readChanged((q) => obFetch("GET", q), mark),
        write: writePages,
        failed: readFailedLedger,
        setAside: async (id, reason) => {
          try {
            await runStep("setting a page aside", [RECIPE_PATH, "--set-aside", String(id), "--reason", String(reason).split("; end of its error output")[0].slice(0, 300), "--out-dir", WIKI_OUT_DIR], { env: childEnv, limitMs: 5 * 60_000 });
            return true;
          } catch (e) {
            console.error(`[wiki-service] ${e.message}`);
            return false;
          }
        },
        planned: async () => {
          let planned;
          try { planned = JSON.parse(await readFile(`${WIKI_GIT_DIR}/planned.json`, "utf8")).planned; } catch { return []; } // no manifest yet - nothing to drain
          // Only backfill-eligible entries (entity-links.mjs): generating a page the sweep deletes the same compile is the churn
          // loop. The list is the LAST compile's: a page written since has its file.
          const slugOf = new Map(Object.entries(planned).map(([slug, p]) => [p.id, slug]));
          return backfillCandidates(backfillSlice(planned, Number.MAX_SAFE_INTEGER), {
            hasPage: (id) => existsSync(`${WIKI_GIT_DIR}/${slugOf.get(id)}.md`), open: openEntityIds(), codeChanged: st.code !== code,
          });
        },
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        log: (m) => console.log(`[wiki-service] ${m}`),
        error: (m) => console.error(`[wiki-service] ${m}`),
        progress: (p) => { progress = p; },
      },
    });
    const { pending, pagesDone, firstRun, backfillAdded, backfillLeft } = run;
    let waiting = pending;
    for (const e of run.failures) recipeFailures.push(e.message);

    // The whole-graph files (graph.json, entities.md), once per compile: the recipe with no ids. Its failure is reported and
    // never keeps the sweeps and the hidden-source checks behind it from running.
    let agg = { stdout: "", code: 0 };
    try {
      agg = await runStep("the graph and index step", [RECIPE_PATH, "--ids", "", "--out-dir", WIKI_OUT_DIR], { env: childEnv, limitMs: COMPILE_TIMEOUT_MS });
      if (agg.code) recipeFailures.push("the graph and index step completed with failures");
    } catch (e) {
      recipeFailures.push(e.message);
      console.error(`[wiki-service] ${e.message}`);
    }
    let tail = `${pagesDone} page(s) worked through, ${waiting} waiting | ` + agg.stdout.trim().split("\n").slice(-2).join(" | ");
    const recipeFailed = recipeFailures.length ? recipeFailures.slice(-3).join(" ; ").slice(0, 1200) : null;

    // Notebook hub synthesis. Its failure no longer reads as a clean compile
    // (D13 item 1: the same for notebook synthesis): the rest of the compile
    // still runs and commits what landed, then the compile reports FAILED.
    let synthFailed = null;
    const synthStart = Date.now();
    try {
      const { stdout: so } = await pexec("node", [SYNTH_PATH], {
        env: childEnv,
        maxBuffer: 32 * 1024 * 1024,
        timeout: SYNTH_TIMEOUT_MS,
      });
      tail += " | " + so.trim().split("\n").slice(-1)[0];
    } catch (e) {
      synthFailed = describeChildFailure(e, { step: "notebook synthesis", elapsedMs: Date.now() - synthStart, limitMs: SYNTH_TIMEOUT_MS }).text;
      console.error("[wiki-service] notebook synthesis FAILED:", synthFailed);
    }

    // Vault-root home (Quartz `/`). Compiler-owned, distinct basename
    // from content/entities.md and notes/. Links across both layers. Its row
    // (and notes/README's, written by ensureRepo) is queued every compile,
    // changed or not (F-T3: both used to be written with no row).
    const homeMd =
      [
        "---",
        'title: "Knowledge Vault"',
        "tags: [wiki, home]",
        "---",
        "",
        "# Knowledge Vault",
        "",
        "Generated from OpenBrain; your notes evolve alongside it.",
        "",
        "- [[entities|Entities]] — people, tools, projects, orgs (auto-generated)",
        "- [[notebooks|Notebooks]] — research groups: synthesis + sources + notes per notebook (auto-generated)",
        "- `notes/` — your own notes (hand-written; tethered back into OpenBrain)",
        "",
        "Generated pages regenerate from OpenBrain; never hand-edit them — " +
          "edit the source/thought (or your note) and the next compile reflects it.",
        "",
      ].join("\n");
    writeWikiPage(`${WIKI_GIT_DIR}/index.md`, homeMd); // row first for an update (rw-p1b-ready round 2), and the row queued
    try {
      queueWikiPageIfRowDiffers(`${NOTES_DIR}/README.md`, await readFile(`${NOTES_DIR}/README.md`, "utf8"));
    } catch { /* removed by hand: nothing to publish */ }

    // Brain → wiki delete-propagation. Run AFTER the recipe writes
    // dirty entity pages and BEFORE we git-commit, so deletions land in
    // the same commit as regenerations (the git log then shows the wiki
    // shrinking in lockstep with the brain). Non-fatal: a failed sweep
    // just leaves stale pages until next compile.
    let sweepEntities = { kept: 0, deleted: 0 };
    let sweepNotebooks = { kept: 0, deleted: 0 };
    let sweepLeaves = { kept: 0, deleted: 0 };
    // ONE Open-Brain link snapshot, shared by the entity sweep and the
    // planned manifest below: both verdicts ("delete this page" / "queue
    // this page for backfill") come from the same data, so they cannot
    // disagree. On failure both degrade safely (sweep skips, manifest
    // keeps last compile's file).
    let linkData = null;
    try {
      linkData = await fetchEntityLinkData();
    } catch (e) {
      console.error("[wiki-service] entity link-data fetch failed (sweep + manifest degrade):",
        e?.message || e);
    }
    try {
      sweepEntities = await sweepOrphanEntityPages(linkData);
      sweepNotebooks = await sweepOrphanNotebookPages();
      // P1.5 — run AFTER entity/notebook sweeps so the leaf kept-set reflects
      // the final on-disk page set (deleted entity pages no longer count as
      // citing their leaves).
      sweepLeaves = await sweepOrphanLeafPages();
      if (sweepEntities.deleted || sweepNotebooks.deleted || sweepLeaves.deleted) {
        tail += ` | swept ${sweepEntities.deleted}+${sweepNotebooks.deleted}+${sweepLeaves.deleted} orphan(s)`;
      }
    } catch (e) {
      console.error("[wiki-service] orphan-sweep failed (non-fatal):",
        e?.message || e);
    }

    // rw-wiki-hidden-source: the full-directory sweep of leaves of sources the database hides (second line; the prelude already
    // withdrew the leaves of everything hidden since the last compile). Round 6 (review blocker 1): it is OUTSIDE the non-fatal
    // blocks above and FAILS THE COMPILE when it errors - no watermark, the change watch retries through the backoff - instead
    // of logging "non-fatal" and letting the watermark pass a hide whose leaf is still served.
    try {
      const hid = await sweepHiddenSourceLeaves({
        sourceDir: `${WIKI_OUT_DIR}/source`,
        fetchHiddenIds: async (ids) => new Set((await obFetch("GET", hiddenIdsQuery(ids))).map((r) => r.id)),
        remove: (p) => rm(p, { force: true }),
        deleteRows: deleteWithdrawnRows,
      });
      if (hid.deleted) { sweepLeaves = { ...sweepLeaves, deleted: sweepLeaves.deleted + hid.deleted }; tail += ` | removed ${hid.deleted} hidden-source leaf page(s)`; }
    } catch (e) {
      throw new Error(`hidden-source leaf sweep failed (the compile fails closed, the watermark is not written): ${e?.message || e}`);
    }

    // rw-wiki-hidden-source round 5: a compile that leaves an artefact unregenerated says so and the retry is already
    // scheduled (the withdrawn-page ledger and the failed-entity ledger both feed the change watch). Never "ok" in silence.
    try {
      const unreg = await pendingWithdrawnPages();
      if (unreg.length) {
        console.log(`[wiki-service] ${unreg.length} withdrawn page(s) not regenerated this compile (ledgered, the change watch retries): ` +
          unreg.slice(0, 5).map((e) => e.slug).join(", "));
        tail += ` | ${unreg.length} withdrawn page(s) pending regeneration`;
      }
    } catch { /* the ledger is best effort here; the watch reads it itself */ }
    // AFTER pages + sweeps, so the on-disk diff is accurate.
    const plannedRemaining = await writePlannedManifest(linkData);

    // This service's own page rows land before the reconciliation measures.
    const rowsFailed = (await finishWikiPages("wiki-service", { outDir: WIKI_OUT_DIR })) !== 0;

    // Files-vs-rows reconciliation after the compile (D13 item 4): per
    // page_class, no file without a row, no row older than its file. Non-zero
    // drift is red and names the slugs; the viewer repairs it on (re)connect.
    let drift = null;
    let rowCites = null; // slug -> the source ids its ROW links
    try {
      const report = await reconcile({ vault: WIKI_GIT_DIR, onRows: (rows) => {
        rowCites = new Map();
        for (const [slug, r] of rows) {
          const c = new Set((Array.isArray(r.links) ? r.links : []).flatMap((l) => [...citedIn(l)]));
          if (c.size || slug.startsWith("content/source/")) rowCites.set(slug, c);
        }
      } });
      drift = {
        drift: report.drift, missing: report.missing.slice(0, 20), stale: report.stale.slice(0, 20),
        empty: report.empty.slice(0, 20), orphan: report.orphan.slice(0, 20), failed: report.failed.slice(0, 20),
      };
      const text = formatReport(report);
      if (report.drift > 0) console.error(text);
      else console.log(text.split("\n")[0]);
      // rows it found missing or old join the retry record: the next portion writes them again
      const again = recordDriftedRows(WIKI_OUT_DIR, [...report.missing, ...report.stale, ...report.empty].filter(compileOwns), { vaultDir: WIKI_GIT_DIR });
      if (again) console.log(`[wiki-service] ${again} page row(s) recorded to be written again`);
      // rows without a file: a delete that did not land. A few are deleted now; many mean the vault is not what it should be.
      const orphans = report.orphan.filter(compileOwns);
      if (orphans.length && orphans.length <= HEAL_MAX && await deleteWikiPages(orphans)) console.log(`[wiki-service] deleted ${orphans.length} row(s) without a file`);
    } catch (e) {
      drift = { error: String(e?.message || e) };
      console.error(`[reconcile] CANNOT CHECK after compile: ${e?.message || e}`);
    }
    // What STANDS on the pages (hidden-leaves.mjs standingSources): a hidden or erased source still named by a page's file or
    // row, whatever its time stamp and however it got there - a page written while its source was being hidden, a row an
    // abandoned request saved late, a hide an earlier version missed. Both lists were read above anyway. Fails closed.
    if (!rowCites) throw new Error("the page rows could not be read, so nobody has checked them for hidden sources (the compile fails closed)");
    {
      const sources = new Map((await readById((q) => obFetch("GET", q), allSourcesQuery)).map((r) => [String(r.id).toLowerCase(), !!r.retraction_committed_at]));
      if (!sources.size && rowCites.size) throw new Error("the database names no source at all, but pages do (the compile fails closed: nothing is withdrawn on that answer)");
      const list = standingSources({ files: sweepLeaves.cites || new Map(), rows: rowCites, sources, isRegenerable });
      const j = judgeStanding(list, st.standing);
      if (j.withdraw.length) {
        const idOf = new Map();
        for (const e of linkData?.entities || []) idOf.set(`content/${e.entity_type}/${entitySlug(e, slugifyEntity)}`, e.id);
        const ids = j.withdraw.map((s) => idOf.get(s)).filter((x) => x !== undefined);
        const hubs = j.withdraw.filter((s) => !idOf.has(s) && !s.startsWith("content/source/"));
        if (hubs.length) recordWithdrawn(hubs.map((slug) => ({ slug, leaves: [] })));
        // first what must be written again, then the withdrawal: a kill in between repeats it
        const aside = j.aside.map((s) => idOf.get(s)).filter((x) => x !== undefined);
        await save({ urgent: [...new Set([...(st.urgent || []), ...ids.filter((id) => !aside.includes(id))])], unfinished: true });
        await withdrawSlugPages({ slugs: j.withdraw, vaultRoot: WIKI_GIT_DIR, remove: (f) => rm(f, { force: true }), deleteRows: deleteWithdrawnRows });
        for (const id of aside) {
          await runStep("setting a page aside", [RECIPE_PATH, "--set-aside", String(id), "--reason", "it names a hidden source again after it was written again", "--out-dir", WIKI_OUT_DIR], { env: childEnv, limitMs: 5 * 60_000 });
        }
        waiting = Math.max(waiting, st.urgent.length);
        tail += ` | withdrew ${j.withdraw.length} page(s) naming a hidden or erased source`;
        console.log(`[wiki-service] withdrew ${j.withdraw.length} page(s) that still named a hidden or erased source (${ids.length} entity page(s) to be written again; e.g. ${j.withdraw.slice(0, 3).join(", ")})`);
      }
      await save({ standing: j.next });
    }
    // Keep the drain converging: this compile consumed a slice and more
    // remains → schedule the next attempt (single timer; any compile that runs
    // in the meantime re-schedules through this same path).
    // Changed pages still waiting: go on after a short pause, whatever the backfill's setting.
    const end = closing({ state: st, pending: waiting, failures: run.failures });
    const continueMs = continueIn(
      { pending: waiting, failures: run.failures, streak: end.fail_streak, backfillAdded, backfillLeft, plannedRemaining },
      { continueMs: CONTINUE_MS, backfillContinueMs: BACKFILL_CONTINUE_MIN * 60_000, retryBaseMs: RETRY_BASE_MS, retryCapMs: RETRY_CAP_MS },
    );
    if (continueMs > 0) {
      clearTimeout(backfillContinueTimer);
      backfillContinueTimer = setTimeout(
        () => { backfillContinueTimer = null; compile(waiting > 0 ? "catch-up" : "backfill-continue").catch(() => {}); },
        continueMs,
      );
      console.log(
        `[wiki-service] ${waiting > 0 ? `catch-up continues: ${waiting} changed page(s) waiting` : `backfill continues: ${plannedRemaining} still queued`} — next attempt in ${(continueMs / 60000).toFixed(1)}min`,
      );
    }

    // Commit only if the compile changed something - and only what the compile generated (lib/compile-commit.mjs): a
    // person's note, a document draft or a file someone else staged is not in this commit.
    const ts = new Date().toISOString();
    const { committed } = await commitGenerated(git, WIKI_GIT_DIR, `wiki compile ${ts} (${reason}) — ${tail}`);
    // Push when there's a new commit (or always, if a remote is set, to
    // recover from a prior failed push). Push failure never fails the
    // compile — the local commit (D16) is still the source of truth.
    let push = { pushed: false, reason: "skipped" };
    if (GIT_REMOTE && committed) push = await gitPush();
    // The vault's one maintenance point (rw-wiki-git-maint-cause): after our own
    // commit, inside the compile, so it never overlaps another of ours; in the
    // foreground, so git's lock covers every task. A failure is logged only.
    if (committed) {
      const maint = await runVaultMaintenance(WIKI_GIT_DIR);
      if (!maint.ok) console.error(`[wiki-service] vault maintenance failed (${maint.ms} ms): ${maint.error}`);
      else if (maint.ms > 5000) console.log(`[wiki-service] vault maintenance ran ${maint.ms} ms`);
    }

    // Persist the change watch's watermark and the commit. Use the
    // post-commit HEAD so the next note-diff starts after our own commit.
    let head = "";
    try { head = (await git(["rev-parse", "HEAD"])).stdout.trim(); } catch { /* */ }
    // (the entities' mark, last_compile_iso, was saved portion by portion)
    await save({
      watch_iso: compileWatermarkIso,
      last_commit: head || prevCommit || null,
      mode: firstRun ? "full" : "incremental",
      ...(waiting || run.failures.length ? {} : { code }), // the backfill had its turn: open structural failures were tried with this code
      ...end,
    });
    if (progress) progress = { ...progress, pages_waiting: waiting, pages_done_this_compile: pagesDone, at: new Date().toISOString() };
    for (const e of run.failures) {
      try {
        await outageNotifier().onFailed(e.message, String(e.stderr || ""), e.failure || null);
      } catch (ne) {
        console.error(`[wiki-service] outage notification FAILED: ${ne?.message || ne}`);
      }
    }
    if (!run.failures.length) outageNotifier().onCompleted(); // the compile got through the database: a database outage is over

    // The compile's failures, each already loud where it happened: a run
    // that completed with structural failures / unsynced rows, notebook
    // synthesis, this service's own rows. Open structural failures are
    // listed (they are skipped until their inputs change).
    const structuralOpen = (() => {
      try { return listOpen(WIKI_OUT_DIR).map((e) => ({ slug: e.slug, error: String(e.error).slice(0, 200), first_seen: e.first_seen })); } catch { return []; }
    })();
    if (structuralOpen.length) {
      console.error(`[wiki-service] ${structuralOpen.length} open structural failure(s), not retried until their inputs change: ` +
        structuralOpen.slice(0, 10).map((e) => e.slug).join(", "));
    }
    const failures = [
      recipeFailed && `generate-wiki: ${recipeFailed}`,
      synthFailed && `notebook synthesis failed: ${synthFailed}`,
      rowsFailed && "wiki-service page rows did not land (see [wiki-pages] above)",
    ].filter(Boolean);
    lastStatus = {
      state: "idle", at: new Date().toISOString(), ok: failures.length === 0,
      summary: tail, committed, push,
      mode: firstRun ? "full" : "incremental",
      pages_waiting: waiting,
      ...(run.failures.find((e) => e.failure) ? { failure: { ...run.failures.find((e) => e.failure).failure, text: undefined } } : {}),
      pull_ok: pull.ok !== false,
      reconcile: drift,
      structural_open: structuralOpen,
      ...(failures.length ? { error: failures.join(" ; ") } : {}),
    };
    if (failures.length) {
      console.error(
        `[wiki-service] compile FAILED (${failures.length} failure(s); committed=${committed}, ` +
          `pushed=${push.pushed}, watermark advanced): ${failures.join(" ; ").slice(0, 2000)}`,
      );
      return { ok: false, committed, summary: tail, error: lastStatus.error };
    }
    console.log(
      `[wiki-service] compile ok (committed=${committed}, ` +
        `pushed=${push.pushed}): ${tail}`,
    );
    return { ok: true, committed, summary: tail };
  } catch (e) {
    // rw-wiki-compile-portions: the reason first (time limit with the elapsed time, signal, exit code), then the END of the
    // child's stderr - never its start, where an old harmless warning stands.
    const msg = (e?.failure ? e.message : [e?.message || String(e), e?.stderr ? String(e.stderr).trim().slice(-600) : ""].filter(Boolean).join(" ; ")).slice(0, 1000);
    // Recovery commit: snapshot any files the recipe wrote before throwing,
    // so the next cycle's pull --rebase doesn't fail on a dirty tree
    // (otherwise: throw → unstaged files → rebase blocked → loop forever).
    let recoveryCommitted = false;
    try {
      // The same rule as the compile's own commit: its generated paths only, never a person's note.
      const ts = new Date().toISOString();
      const r = await commitGenerated(git, WIKI_GIT_DIR,
        `wiki compile RECOVERY ${ts} — partial work after error: ${msg.slice(0, 200)}`);
      if (r.committed) {
        recoveryCommitted = true;
        if (GIT_REMOTE) await gitPush().catch(() => {});
      }
    } catch (_) { /* recovery is best-effort; never mask the original error */ }
    lastStatus = {
      state: "idle", at: new Date().toISOString(), ok: false,
      error: msg, recovery_committed: recoveryCommitted,
      ...(e?.failure ? { failure: { ...e.failure, text: undefined } } : {}),
    };
    console.error(
      `[wiki-service] compile FAILED (recovery_committed=${recoveryCommitted}):`,
      msg,
    );
    // A database outage stopped the compile: ONE transient notification per
    // outage (NA3-3); a step stopped by the time limit or a signal: one with that reason. The portions finished
    // before it stay done; what it was doing is due again.
    try {
      await outageNotifier().onFailed(msg, String(e?.stderr || ""), e?.failure || null);
    } catch (ne) {
      console.error(`[wiki-service] outage notification FAILED: ${ne?.message || ne}`);
    }
    lastCompileThrew = true; // the watermark was held: the change watch retries through the capped backoff
    return { ok: false, error: msg, recovery_committed: recoveryCommitted };
  } finally {
    running = false;
    lastCompileEndedAt = Date.now();
  }
}

function authed(req) {
  const url = new URL(req.url, "http://x");
  const key = req.headers["x-brain-key"] || url.searchParams.get("key") || "";
  return MCP_ACCESS_KEY && key === MCP_ACCESS_KEY;
}

const send = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
};

const httpServer = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && url.pathname === "/healthz") {
    return send(res, 200, { ok: true, running });
  }
  if (req.method === "GET" && url.pathname === "/status") {
    if (!authed(req)) return send(res, 401, { error: "unauthorized" });
    return send(res, 200, { running, last: lastStatus, catch_up: progress });
  }
  if (req.method === "POST" && url.pathname === "/recompile") {
    if (!authed(req)) return send(res, 401, { error: "unauthorized" });
    if (running) return send(res, 409, { started: false, reason: "compile already in progress" });
    // Fire and forget; the caller polls /status or just trusts the schedule.
    compile("on-demand").catch(() => {});
    return send(res, 202, { started: true, message: "recompile started" });
  }
  return send(res, 404, { error: "not found" });
});

httpServer.listen(PORT, () => {
  console.log(
    `[wiki-service] listening on :${PORT} ` +
      `(demand-driven: boot ${COMPILE_ON_BOOT ? "on" : "off"}, ` +
      `change-watch ${WATCH_ENABLED ? `every ${WATCH_INTERVAL_MIN}m` : "off"}, POST /recompile; no daily compile)`,
  );
});

// ── Change-driven recompile (debounced) ─────────────────────────────────────
// Poll OpenBrain for sources/thoughts newer than the last compile. Only
// compile once activity SETTLES: a tick must see no growth vs the prior
// tick (so a research burst coalesces into one compile a few minutes
// after it stops landing) — no GPU churn while nothing changed.
let _watchPrevCount = -1;
// rw-wiki-hidden-source round 3: while the failed-entity ledger is not empty the watch retries the compile, with a doubling
// capped backoff (never a tight loop); an empty ledger resets it.
const RETRY_BASE_MS = Math.max(1, Number(ENV.WIKI_RETRY_BASE_MIN || "2")) * 60_000;
const RETRY_CAP_MS = Math.max(RETRY_BASE_MS, Number(ENV.WIKI_RETRY_MAX_MIN || "15") * 60_000);
let _retryState = { attempts: 0, notBefore: 0 };
let _failedCompile = { attempts: 0, notBefore: 0 };
const withdrawnFile = () => `${WIKI_OUT_DIR}/${WITHDRAWN_FILE}`;
async function readWithdrawnLedger() {
  try { const j = JSON.parse(await readFile(withdrawnFile(), "utf8")); return Array.isArray(j) ? j : []; } catch { return []; }
}
function recordWithdrawn(items) {
  let prev = [];
  try { prev = JSON.parse(readFileSync(withdrawnFile(), "utf8")); } catch { /* none yet */ }
  writeIfChanged(withdrawnFile(), JSON.stringify(mergeWithdrawn(prev, items, Date.now())) + "\n");
}
// withdrawn pages still absent (and young enough to be worth retrying)
async function pendingWithdrawnPages() {
  return pendingWithdrawn(await readWithdrawnLedger(), { exists: (slug) => existsSync(`${WIKI_GIT_DIR}/${slug}.md`), nowMs: Date.now() });
}
// entities on record as a structural failure (a page set aside among them)
function openEntityIds() {
  try { return new Set(listOpen(WIKI_OUT_DIR).map((e) => Number(e.entity)).filter(Number.isInteger)); } catch { return new Set(); }
}
async function failedLedgerCount() {
  try {
    return (await readFailedLedger()).length + (await pendingWithdrawnPages()).length;
  } catch { return 0; }
}
async function changeWatchTick() {
  try {
    // Stand down entirely while ANY compile (boot/on-demand/change/backfill)
    // is in progress. Firing compile() now would just skip (running
    // guard) without advancing last_compile_iso → the watcher would
    // re-detect the same rows forever (infinite-loop bug). Let the
    // running compile finish and advance the watermark first.
    if (running) return;
    let st;
    try {
      st = await readState();
      // a clock that was set back is noticed here, within one tick, not at some later compile
      const sober = soberState(st, Date.now());
      if (sober && st.watch_iso) { st = sober; await writeState(st); console.error("[wiki-service] change-watch: a progress mark lay in the future (the clock was set back): going back one day"); }
    } catch (e) {
      // an unreadable state file: do not go quiet - retry the (failing-closed) compile through the capped backoff
      console.error(`[wiki-service] change-watch: ${e?.message || e}`);
      const gate = watchGate(_failedCompile, { lastCompileThrew: true, nowMs: Date.now(), baseMs: RETRY_BASE_MS, capMs: RETRY_CAP_MS });
      _failedCompile = gate.state;
      if (gate.proceed) {
        console.log(`[wiki-service] change-watch: state file unreadable, retry ${_failedCompile.attempts} (next not before ${new Date(_failedCompile.notBefore).toISOString()})`);
        await compile("retry").catch(() => ({ skipped: true }));
      }
      return;
    }
    // work a stopped compile left behind (saved portion by portion), or a compile that threw: retried below, though no
    // source or thought is new
    const owed = owedWork(st, { threw: lastCompileThrew, scheduled: backfillContinueTimer !== null });
    const since = st.watch_iso || st.last_compile_iso;
    if (!since && !owed) return; // no baseline yet (pre-first-compile)
    const enc = encodeURIComponent(since || "1970-01-01T00:00:00Z");
    const orF = `or=(created_at.gt.${enc},updated_at.gt.${enc})`;
    let n = 0;
    for (const tbl of ["sources", "thoughts"]) {
      const rows = await obFetch("GET", `${tbl}?select=id&${orF}&limit=200`);
      n += Array.isArray(rows) ? rows.length : 0;
    }
    // User notes are FILES first (working-draft model): a new/edited note is
    // uncommitted vault dirt, not a DB row, so the DB polls above never saw
    // it — a lone note waited for the 01:00 daily compile ("overnight" bug).
    // Count dirty note-tree files so a note triggers the same settled-compile.
    try {
      const { stdout } = await git(["status", "--porcelain", "--", ...NOTE_TREES]);
      n += stdout.split("\n").filter(Boolean).length;
    } catch { /* status failure — DB signal still applies */ }
    if (n === 0) {
      _watchPrevCount = -1;
      const plan = planRetry(_retryState, { nowMs: Date.now(), failedCount: owed + await failedLedgerCount(), baseMs: RETRY_BASE_MS, capMs: RETRY_CAP_MS });
      _retryState = plan.state;
      if (plan.fire) {
        console.log(`[wiki-service] change-watch: work left by the last compile, retry ${_retryState.attempts} (next not before ${new Date(_retryState.notBefore).toISOString()})`);
        await compile("retry").catch(() => ({ skipped: true }));
      } else if (!running) {
        // nothing to compile: rows whose retry is due are written now, not at some later compile
        await retryUnsyncedRows({ outDir: WIKI_OUT_DIR, vaultDir: WIKI_GIT_DIR, log: (m) => { if (!/waiting out/.test(m)) console.log(m); } });
      }
      return;
    }
    if (_watchPrevCount === n) {
      // Settled (no new arrivals since the previous tick) → compile.
      // compile() advances last_compile_iso on success, so the next
      // tick's query returns ~0 and the watcher goes quiet.
      console.log(`[wiki-service] change-watch: ${n} new since last compile, settled → compiling`);
      // back off ONLY after a compile that THREW (watermark held); a compile that completed with failures does not delay a hide
      const gate = watchGate(_failedCompile, { lastCompileThrew, nowMs: Date.now(), baseMs: RETRY_BASE_MS, capMs: RETRY_CAP_MS });
      _failedCompile = gate.state;
      if (!gate.proceed) {
        console.log(`[wiki-service] change-watch: last compile failed; retry not before ${new Date(_failedCompile.notBefore).toISOString()}`);
        return;
      }
      if (lastCompileThrew) console.log(`[wiki-service] change-watch: last compile failed, retry ${_failedCompile.attempts} (next not before ${new Date(_failedCompile.notBefore).toISOString()})`);
      _watchPrevCount = -1;
      const r = await compile("change").catch(() => ({ skipped: true }));
      // If it skipped (a compile slipped in), keep the count so the
      // next idle tick retries rather than dropping the signal.
      if (r && r.skipped) _watchPrevCount = n;
    } else {
      console.log(`[wiki-service] change-watch: ${n} new (was ${_watchPrevCount}); waiting for quiet`);
      _watchPrevCount = n;
    }
  } catch (e) {
    console.error("[wiki-service] change-watch error (non-fatal):", e?.message || e);
  }
}

// ── Drain supervisor (incident 2026-08-29) ──────────────────────────────────
// How many BACKFILL-ELIGIBLE pages are waiting, without running a compile.
// Reuses backfillSlice so "eligible" means exactly what the drain means by it
// (unlinked entities sit in planned.json by design and are not work).
async function queuedBackfillPages() {
  try {
    const manifest = JSON.parse(await readFile(`${WIKI_GIT_DIR}/planned.json`, "utf8"));
    // Count them ALL, not a slice of 1: this number goes into the stall
    // warning, and "1 page(s) queued" while 7,026 wait would mislead exactly
    // when someone is reading the log under pressure. Runs every
    // SUPERVISOR_MIN over a few thousand entries — noise.
    return backfillSlice(manifest.planned, Number.MAX_SAFE_INTEGER).length;
  } catch {
    return 0; // no manifest yet -> nothing to drain
  }
}

async function backfillSupervisorTick() {
  try {
    let owed = 0;
    try { const s = await readState(); owed = waitingPages(s); } catch { /* the change watch handles an unreadable file */ }
    const queued = owed + await queuedBackfillPages();
    const msSinceCompile = Date.now() - lastCompileEndedAt;
    if (
      !shouldSupervisorCompile({
        running,
        queued,
        msSinceCompile,
        idleFloorMs: BACKFILL_SUPERVISOR_FLOOR_MIN * 60_000,
      })
    ) {
      return;
    }
    console.warn(
      `[wiki-service] drain supervisor: ${queued} page(s) queued and no compile finished for ` +
        `${(msSinceCompile / 60000).toFixed(1)}min — the chain is not running; restarting it`,
    );
    await compile("backfill-supervisor").catch(() => {});
  } catch (e) {
    console.error("[wiki-service] drain supervisor error (non-fatal):", e?.message || e);
  }
}

// ── Boot: wait for OpenBrain before the first compile ───────────────────────
// The boot compile is ONE shot. On 2026-08-29 the containers restarted and
// wiki-service came up before PostgREST was serving; the compile died on a 503
// and took the drain chain with it. Poll until the dependency answers instead
// of spending the only attempt on a race we can see coming.
async function waitForOpenBrain(maxMs = 180_000) {
  const started = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      await obFetch("GET", "entities?select=id&limit=1");
      if (attempt > 1) {
        console.log(
          `[wiki-service] OpenBrain ready after ${((Date.now() - started) / 1000).toFixed(0)}s ` +
            `(${attempt} attempts)`,
        );
      }
      return true;
    } catch (e) {
      const waited = Date.now() - started;
      if (waited >= maxMs) {
        console.error(
          `[wiki-service] OpenBrain still unready after ${(waited / 1000).toFixed(0)}s ` +
            `(${e?.message || e}) — compiling anyway; the supervisor will retry if this fails`,
        );
        return false;
      }
      const backoff = Math.min(10_000, 1_000 * attempt);
      console.log(
        `[wiki-service] waiting for OpenBrain (attempt ${attempt}): ${e?.message || e} ` +
          `— retry in ${(backoff / 1000).toFixed(0)}s`,
      );
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
}

if (COMPILE_ON_BOOT) {
  (async () => {
    await waitForOpenBrain();
    await compile("boot").catch(() => {});
  })();
}
if (WATCH_ENABLED) setInterval(() => changeWatchTick(), WATCH_INTERVAL_MIN * 60_000);
if (BACKFILL_SUPERVISOR_MIN > 0) {
  setInterval(() => backfillSupervisorTick(), BACKFILL_SUPERVISOR_MIN * 60_000);
}

// rw-rest-door-auth: the REST door (openbrain-rest -> PostgREST) refuses a request that does not carry this caller's own
// token - a JWT minted per caller whose role holds only what the caller uses. OPEN_BRAIN_REST_TOKEN, or
// OPEN_BRAIN_SERVICE_KEY (the name the wiki compile hands its child scripts). No token = no header = 401 at the door.
function restAuth() {
  const t = String(process.env.OPEN_BRAIN_REST_TOKEN || process.env.OPEN_BRAIN_SERVICE_KEY || "").trim();
  return t && t !== "local-trust" ? { authorization: `Bearer ${t}` } : {};
}

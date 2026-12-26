// openbrain-workbench - the process: the app (src/app.ts) plus the vault repo, the nightly
// empty-trash, the start-up reconcile and the server.
import { app, docDeps, scanDeps, seam, uploadCfg, uploads } from "./app.ts";
import { config } from "./config.ts";
import { ready } from "./textcheck/rule.ts";
import { emptyDocumentsTrash, reconcileOnStart } from "./routes/documents.ts";
import { ensureVaultRepo } from "./util/vault.ts";
import { emptyTrash } from "./repositories/notes.ts";
import { sweepExpiredImpersonations, users as workspaceUsers } from "./identity/store.ts";
import { jobConfig, startNightlyScan } from "./contracts/scan_job.ts";
import { flushExpiredRefusals, logRefusal } from "./identity/refusal_log.ts";
import { sweepStaleJobs } from "./intake/repo.ts";
import { reasonOf, waitForDatabase } from "./db/start_wait.ts";
import { untilDone } from "./db/startup_step.ts";
import { purgeOlderThan } from "./contracts/repo/attention.ts";
import { startExpirySweeper } from "./data_export/jobs.ts";
import { DEFAULT_IDENTITY_LOG, privateViewConfig, privateViewsMode } from "./identity/private_view.ts";

// rw-research-text-check: the first look at a text builds the word list; done here, not in a person's request
await ready();

// Make sure we can commit notes / the Changes log into the vault (best-effort).
await ensureVaultRepo();

// review 1 B2: the pool is lazy, so a start while the database is down does not exit (the old server did not either: it listened and skipped the
// clean-up). Wait here, before every step that needs the database (the reconcile, the sweep of interrupted jobs, the recovery of interrupted uploads) and
// before the listener, so each of them runs once, after the database answers.
await waitForDatabase();

// Nightly: empty the notes trash (hard-remove `trashed: true` notes) just before
// the viewer's daily clean rebuild, so they're gone for good ahead of the 1am
// compile. Local time; defaults to 23:55. Reschedules itself each run.
function scheduleEmptyTrash(): void {
  const hh = Math.min(23, Math.max(0, parseInt(Deno.env.get("WB_EMPTY_TRASH_HOUR") ?? "23", 10)));
  const mm = Math.min(59, Math.max(0, parseInt(Deno.env.get("WB_EMPTY_TRASH_MIN") ?? "55", 10)));
  const arm = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(hh, mm, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    setTimeout(async () => {
      try {
        const { removed } = await emptyTrash("nightly-cleanup");
        if (removed.length) console.log(`[workbench] nightly empty-trash removed ${removed.length} note(s)`);
        const docs = await emptyDocumentsTrash(docDeps);
        if (docs.removed.length) console.log(`[workbench] nightly empty-trash removed ${docs.removed.length} user document(s)`);
      } catch (e) {
        console.error("[workbench] nightly empty-trash failed:", (e as Error).message);
      }
      // rwr-attention-api: attention events older than 12 weeks are removed (its own try: a failure here never skips the trash above)
      try {
        const n = await purgeOlderThan(docDeps.db);
        if (n) console.log(`[workbench] nightly attention retention removed ${n} event(s) older than 12 weeks`);
      } catch (e) {
        console.error("[workbench] nightly attention retention failed:", (e as Error).message);
      }
      arm();
    }, next.getTime() - now.getTime());
  };
  arm();
}
scheduleEmptyTrash();
// D12 truth and repair: the documents listing is rebuilt from the documents tree where it drifted.
reconcileOnStart(docDeps);
// rw-p5a-intake round 3 (R2): imports and adds that were in flight when the last process stopped are failed (retryable)
// round 4 (reviewer N4): AWAITED, before the listener starts - no request can see (or retry) a job the sweep is about to fail
// rw-upload-pool-reconnect: tried again until it has run (the database can answer waitForDatabase()'s probe and go away again): no start that skips it
try {
  const n = await untilDone("the start-up sweep of interrupted jobs", () => sweepStaleJobs(docDeps.db), { reason: reasonOf });
  if (n) console.log(`[intake] ${n} job(s) interrupted by the restart marked failed`);
} catch (e) {
  console.error("[intake] the start-up sweep failed:", (e as Error).message, "- the service starts without it: an import that was interrupted by the restart stays \"embedding\" (no Retry or Cancel is offered for it) until the next restart");
}

// rwr-cleanup-scan: the nightly cleanup scan, off hours, once a night, PROPOSALS only. Shipped inert: WORKBENCH_CLEANUP_SCAN=on starts it.
{
  const view = privateViewConfig();
  const jc = jobConfig();
  startNightlyScan(jc, {
    scan: scanDeps, view, log: (m) => console.log(m),
    // with sign-in on, the people the workbench has seen sign in; with it off, the one default identity (when one is named)
    people: async () => view.signIn ? (await workspaceUsers(docDeps.db, 500)).map((u) => u.sub) : view.defaultSub ? [view.defaultSub] : [],
  });
  if (jc.enabled) console.log(`[cleanup-scan] nightly scan on, window ${jc.window.from}-${jc.window.to} local`);
}
// rwr-data-export: an export file is deleted when it expires (the sweep also runs on every read of the exports); stale queued / running jobs are failed
startExpirySweeper(docDeps.db);

// rwr-upload-sessions: a finish the last process did not complete reopens (before the listener); then the sweep removes
// uploads untouched for UPLOAD_ABANDON_HOURS with their pieces, and any directory on the volume that is no session's
try {
  const n = await untilDone("the start-up recovery of interrupted uploads", () => uploads.recoverOnStart(), { reason: reasonOf });
  if (n) console.log(`[uploads] ${n} finish(es) interrupted by the restart reopened`);
} catch (e) {
  console.error("[uploads] the start-up recovery failed:", (e as Error).message, "- the service starts without it: an upload whose finish was interrupted by the restart stays \"finishing\" until the next restart");
}
{
  const sweepUploads = async () => {
    try {
      const r = await uploads.sweep();
      if (r.sessions || r.orphans) console.log(`[uploads] sweep removed ${r.sessions} abandoned upload(s) and ${r.orphans} orphan folder(s), freeing ${r.bytes} bytes`);
    } catch (e) {
      console.error("[uploads] the sweep failed:", (e as Error).message);
    }
  };
  sweepUploads();
  setInterval(sweepUploads, uploadCfg.sweepMs);
}

// rw-identity-harden F-c: with sign-in configured, impersonations past their expiry end (recorded, one
// transaction each) every 30 s - not only when that admin sends another request.
const SWEEP_MS = 30_000;
if (seam.fa && seam.db) {
  const db = seam.db;
  const sweep = async () => {
    try {
      const n = await sweepExpiredImpersonations(db);
      if (n) console.log(`[identity] ${n} expired impersonation(s) ended`);
    } catch (e) {
      logRefusal("impersonation sweep failed", `[identity] the impersonation sweep failed: ${(e as Error).message}`);
    }
  };
  sweep();
  setInterval(sweep, SWEEP_MS);
}
// rw-owner-private-view (D4): say once that the private views serve the default identity while sign-in is off
if (privateViewsMode(privateViewConfig()) === "default-identity") console.log(DEFAULT_IDENTITY_LOG);
// N2: the counted refusals of each ended minute get their one line, even if no refusal follows
setInterval(() => flushExpiredRefusals(), 60_000);

Deno.serve({ port: config.port }, app.fetch);
console.log(`[workbench] listening on :${config.port} (auth=${config.workbenchKey ? "on" : "OPEN — set WORKBENCH_KEY"}, ` +
  `sign-in=${seam.fa ? `forward-auth ${new URL(seam.fa.issuer).host}` : seam.cfg.header ? "identity header" : "off (one default identity)"})`);

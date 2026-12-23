// rw-wb-db-pool-reconnect, review 1 B2: wait for the database before the start-up clean-up of interrupted jobs and before the listener.
//
// Why wait and not run the clean-up later: the pool is lazy, so a workbench that starts while the database is down no longer exits (it used to, and the
// container's restart policy started it again until the database answered, so the clean-up ran then). A clean-up that runs LATER, with the listener already
// up, could mark a job this very process started after the database came back (`sweepStaleJobs` fails every active job), and it would have to be told apart
// from the interrupted ones; waiting keeps round 4's N4 rule as it is: the sweep and the recovery run before anybody can send a request.
// While it waits nothing listens, so the compose healthcheck (fetch of /health) fails: the container reads "starting" for the 20 s start period and then
// "unhealthy" - true - and Docker does not restart an unhealthy container (restart policy unless-stopped acts on exit, not on health); this process does not exit.
// How long: for ever, in steps of `everyMs`. A database that never answers leaves the workbench unhealthy and not listening, which is what the old
// crash loop amounted to, and the log says so: one line when it starts to wait, one a minute while it waits, one when the database answers.
import { dbHealthy } from "./pool.ts";

export interface StartWaitOptions {
  probe?: () => Promise<boolean>;
  everyMs?: number;
  remindMs?: number;
  log?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

// Resolves once the database answers; resolves with the milliseconds it waited (0 when it answered at once and nothing was logged).
export async function waitForDatabase(opts: StartWaitOptions = {}): Promise<number> {
  const probe = opts.probe ?? (() => dbHealthy());
  const everyMs = opts.everyMs ?? 2000;
  const remindMs = opts.remindMs ?? 60_000;
  const log = opts.log ?? ((m: string) => console.log(m));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? (() => performance.now());
  if (await probe()) return 0;
  const t0 = now();
  let lastLine = t0;
  log("[workbench] the database does not answer: waiting for it before the start-up clean-up and before listening (the container reads unhealthy meanwhile; it is not restarted)");
  for (;;) {
    await sleep(everyMs);
    if (await probe()) break;
    if (now() - lastLine >= remindMs) {
      lastLine = now();
      log(`[workbench] still waiting for the database (${Math.round((now() - t0) / 1000)} s)`);
    }
  }
  const waited = now() - t0;
  log(`[workbench] the database answered after ${Math.round(waited / 1000)} s: starting`);
  return waited;
}

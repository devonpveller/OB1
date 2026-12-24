// rw-wb-db-pool-reconnect, review 1 B2 and B3: wait for the database before the start-up clean-up of interrupted jobs and before the listener, and say WHY it
// cannot be used yet.
//
// Why wait and not run the clean-up later: the pool is lazy, so a workbench that starts while the database is down does not exit (the old one did not either: it listened, its start-up clean-up failed once,
// was logged and was never tried again, so the interrupted jobs stayed interrupted). A clean-up that runs LATER, with the listener already
// up, could mark a job this very process started after the database came back (`sweepStaleJobs` fails every active job), and it would have to be told apart
// from the interrupted ones; waiting keeps round 4's N4 rule as it is: the sweep and the recovery run before anybody can send a request.
// While it waits nothing listens, so the compose healthcheck (fetch of /health) fails: the container reads "starting" while Docker's start period (20 s) and
// retries (3 x 30 s) run, and it reads "unhealthy" after about a minute and a half (measured: 85 s). Docker does not restart an unhealthy container (restart policy unless-stopped acts on
// exit, not on health) and this process does not exit, so there is no restart loop.
// How long: for ever, in steps of `everyMs`. A database that never answers leaves the workbench unhealthy and not listening, which is worse than the old server only in that it
// does not listen: the old one listened and skipped the clean-up. The log says so: one line when it starts to wait, one a minute while it waits, one when the database can be used.
// The reason (B3): "cannot be used yet" is not "does not answer": a running database can refuse a wrong password or a missing database name. The probe is a real
// `SELECT 1` through the pool and keeps the error; the log carries the driver's message and code of the CURRENT failure, in the first line and in every reminder.
// Never a password or a connection string: reasonOf() strips URLs and password assignments and the configured password itself.
import { config } from "../config.ts";
import { query } from "./pool.ts";

// true = the database answered a SELECT 1; a string = why it cannot be used yet
export type ProbeResult = true | string;

export interface StartWaitOptions {
  probe?: () => Promise<ProbeResult>;
  everyMs?: number;
  remindMs?: number;
  log?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

// The driver's message and code, nothing else. Secrets are removed before the text is cut to a log-line length.
export function reasonOf(e: unknown, secrets: string[] = [config.db.password]): string {
  const err = e as { message?: unknown; code?: unknown; fields?: { code?: unknown } };
  const code = String(err?.fields?.code ?? err?.code ?? "");
  let msg = String(err?.message ?? e ?? "unknown error").replace(/\s+/g, " ");
  for (const s of secrets) if (s) msg = msg.split(s).join("***");
  msg = msg.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url removed>").replace(/\b(password|passwd|pwd)\s*[=:]\s*\S+/gi, "$1=***");
  const text = `${code && code !== "undefined" ? code + ": " : ""}${msg}`;
  return text.length > 200 ? text.slice(0, 200) + "..." : text;
}

const defaultProbe = async (): Promise<ProbeResult> => {
  try {
    await query("SELECT 1");
    return true;
  } catch (e) {
    return reasonOf(e);
  }
};

// Resolves once the database can be used; resolves with the milliseconds it waited (0 when it answered at once and nothing was logged).
export async function waitForDatabase(opts: StartWaitOptions = {}): Promise<number> {
  const probe = opts.probe ?? defaultProbe;
  const everyMs = opts.everyMs ?? 2000;
  const remindMs = opts.remindMs ?? 60_000;
  const log = opts.log ?? ((m: string) => console.log(m));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? (() => performance.now());
  let r = await probe();
  if (r === true) return 0;
  const t0 = now();
  let lastLine = t0;
  log(`[workbench] the database cannot be used yet: ${r}; waiting for it before the start-up clean-up and before listening (the container turns unhealthy if this lasts; it is not restarted)`);
  for (;;) {
    await sleep(everyMs);
    r = await probe();
    if (r === true) break;
    if (now() - lastLine >= remindMs) {
      lastLine = now();
      log(`[workbench] still waiting for the database (${Math.round((now() - t0) / 1000)} s): ${r}`);
    }
  }
  const waited = now() - t0;
  log(`[workbench] the database can be used after ${Math.round(waited / 1000)} s: starting`);
  return waited;
}

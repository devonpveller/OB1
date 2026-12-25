// rw-upload-pool-reconnect: a start-up clean-up step that is tried again until it has run (the start-up half of the item; review 1 of
// rw-wb-db-pool-reconnect found it in B2, and the second look found the part B2 did not close).
//
// Why: waitForDatabase() (start_wait.ts) answers when ONE `SELECT 1` works. A database that answers that probe and goes away again within a
// couple of seconds (it was still starting, a restart in a series, a connection limit) made the next step fail once - "the start-up sweep failed" /
// "the start-up recovery failed", logged and never tried again - and the interrupted imports stayed "in progress" (no Retry, no Cancel) and the
// interrupted uploads "finishing" until some later restart (2 of 12 starts in the lab). So each step is run through untilDone(): a failure that is NOT
// the database's own answer to the statement is logged and the step is tried again after `everyMs`, for ever, before main.ts goes on and before
// anything listens.
//
// What is retried and what is not: a failure the server ANSWERED with severity ERROR (a missing table, a constraint) is a fault of the statement, not of the
// connection: tried again it fails the same way, so it is thrown at once and main.ts logs it as before and goes on (no start that never ends because of a bug).
// Everything else - a refused or reset connection, a connect that did not answer within the pool's bound, a FATAL / PANIC from a database shutting down
// (57P01, 53300, 28P01), the pool's own "no connection free" - is the outage this item is about.
//
// No job of THIS process can be failed by a late try: the steps run before the listener (and before anything in main.ts that starts a job), so the sweep
// of interrupted jobs only ever meets jobs of an earlier process, whatever the number of tries; the statement is one UPDATE (all or nothing) and is
// idempotent. Never a statement twice by the POOL: this loop is the only repetition, and it repeats a whole step, not a statement inside one.
// The log is bounded: one line at the first failure (with the reason), one a minute while it lasts (with the CURRENT reason), one when the step ran
// (how long, how many tries). Never a password: the reason goes through reasonOf() (reason.ts). Stopping the container works at once: nothing here holds
// a signal handler, so SIGTERM ends the process whatever the loop is doing.
import { PostgresError } from "postgres";

export interface StepOptions {
  everyMs?: number;
  remindMs?: number;
  log?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  reason?: (e: unknown) => string;
  retryable?: (e: unknown) => boolean;
}

// true unless the server answered the statement with an ERROR of its own
export function isOutage(e: unknown): boolean {
  if (e instanceof PostgresError) {
    const f = e.fields as { severity?: string };
    return f.severity === "FATAL" || f.severity === "PANIC";
  }
  return true;
}

export async function untilDone<T>(name: string, step: () => Promise<T>, opts: StepOptions = {}): Promise<T> {
  const everyMs = opts.everyMs ?? 2000;
  const remindMs = opts.remindMs ?? 60_000;
  const log = opts.log ?? ((m: string) => console.log(m));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? (() => performance.now());
  const reason = opts.reason ?? ((e: unknown) => String((e as Error)?.message ?? e).slice(0, 200));
  const retryable = opts.retryable ?? isOutage;
  let tries = 0;
  let t0 = 0;
  let lastLine = 0;
  for (;;) {
    tries++;
    try {
      const v = await step();
      if (tries > 1) log(`[workbench] ${name}: done after ${Math.round((now() - t0) / 1000)} s (${tries} tries)`);
      return v;
    } catch (e) {
      if (!retryable(e)) throw e;
      if (tries === 1) {
        t0 = now();
        lastLine = t0;
        log(`[workbench] ${name} could not run yet: ${reason(e)}; trying again every ${Math.round(everyMs / 1000)} s, and nothing is served until it has run (the container is not restarted)`);
      } else if (now() - lastLine >= remindMs) {
        lastLine = now();
        log(`[workbench] ${name} still cannot run (${Math.round((now() - t0) / 1000)} s, ${tries} tries): ${reason(e)}`);
      }
    }
    await sleep(everyMs);
  }
}

// rw-db-query-timeout (review 1): ONE answer to "is the outcome of this database write unknown?" for every caller that undoes its other half
// (a vault file, a state set to 'failed', a sentence that says "nothing was saved"). A caller that treats an unknown outcome as a failure
// destroys or misstates what the database may have applied.
//
// UNKNOWN (the write may have been applied, the caller cannot tell):
//   - DbTimeoutError: the database did not answer within the limit; the pool closed the connection (src/db/errors.ts). A statement is atomic, but a
//     COMMIT whose answer never came may have been applied, and so may an autocommit write.
//   - the connection was lost while the call was in flight: a socket / protocol failure of the driver (ConnectionError, Deno's ConnectionReset,
//     ConnectionAborted, BrokenPipe, UnexpectedEof, NotConnected, TimedOut), or the server closing the session (a PostgresError of severity FATAL or PANIC:
//     57P01 admin_shutdown, 57P02 crash_shutdown). A dropped connection during COMMIT is just as unknown as a time-out.
// CERTAIN (the write was not applied, or the caller knows it): every other PostgresError (the server ANSWERED with an error: the statement or the
//   transaction is rolled back, including 42501 and 57014 statement_timeout, which the SERVER ends), and every error that is not the driver's (a
//   TypeError, a refusal of our own, a connect that never sent anything).
// Conservative on purpose: a lost connection BEFORE the COMMIT (the transaction is rolled back for sure) is also reported unknown, because the
// error alone does not say which statement it came from. The cost of "unknown" is a file kept and a sentence that says "may or may not"; the cost of
// "certain" when it was not is a deleted file or a wrong "nothing was saved".
import { PostgresError } from "postgres";
import { DbTimeoutError } from "./errors.ts";

// The one sentence people get for it: the operator's approved wording of version 15 (workbench-app/src/lib/lost-answer.ts LOST_UNSURE).
export const OUTCOME_UNKNOWN_TEXT =
  "The answer did not come back, so this may or may not have been saved. Reload the page to see what is saved.";

const LOST_CONNECTION = new Set([
  "ConnectionError",
  "ConnectionReset",
  "ConnectionAborted",
  "BrokenPipe",
  "UnexpectedEof",
  "NotConnected",
  "TimedOut",
]);

export function isOutcomeUnknown(e: unknown): boolean {
  if (e instanceof DbTimeoutError) return true;
  if (e instanceof PostgresError) {
    const severity = (e.fields as { severity?: string }).severity;
    return severity === "FATAL" || severity === "PANIC";
  }
  const name = (e as { name?: unknown } | null)?.name;
  return typeof name === "string" && LOST_CONNECTION.has(name);
}

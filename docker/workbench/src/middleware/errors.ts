// The app's last-resort error answer (rw-identity-harden, review r-identity2/3 F-h): an error no route
// answered itself is logged here and answered without its text - no request URL, no exception message,
// no stack ever reaches a caller (as the contract API's fail() already does).
import type { Context } from "hono";
import { isOutcomeUnknown, OUTCOME_UNKNOWN_TEXT } from "../db/outcome.ts";
import { READ_METHODS } from "../util/public-error.ts";

export function internalError(err: unknown, c: Context): Response {
  // rw-vault-commit-scope: the vault's git index lock stayed held past the bounded retry (the wiki service is another process on
  // the same volume). Not a server fault and nothing of the caller's is lost beyond a commit: answer "busy", say when to retry.
  if ((err as { busy?: unknown } | null)?.busy === true) {
    console.error("[workbench] vault busy:", (err as Error).message);
    c.header("Retry-After", "5");
    return c.json({ error: "the vault is busy, try again in a few seconds" }, 503);
  }
  // rw-db-query-timeout (review 1, test 5 D2): a WRITE whose database answer never came may have been applied: the approved sentence, 503 (a GET/HEAD keeps "internal")
  if (isOutcomeUnknown(err) && !READ_METHODS.has(c.req.method.toUpperCase())) {
    console.error("[workbench] a write was not answered (outcome unknown):", (err as Error)?.message || err);
    return c.json({ error: OUTCOME_UNKNOWN_TEXT }, 503);
  }
  console.error("[workbench] error:", (err as Error)?.message || err);
  return c.json({ error: "internal" }, 500);
}

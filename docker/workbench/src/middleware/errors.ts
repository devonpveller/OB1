// The app's last-resort error answer (rw-identity-harden, review r-identity2/3 F-h): an error no route
// answered itself is logged here and answered without its text - no request URL, no exception message,
// no stack ever reaches a caller (as the contract API's fail() already does).
import type { Context } from "hono";
import { VaultBusy } from "../util/vault.ts";

export function internalError(err: unknown, c: Context): Response {
  // rw-vault-commit-scope: the vault's git index lock stayed held past the bounded retry (the wiki service is another process on
  // the same volume). Not a server fault and nothing of the caller's is lost beyond a commit: answer "busy", say when to retry.
  if (err instanceof VaultBusy) {
    console.error("[workbench] vault busy:", err.message);
    c.header("Retry-After", "5");
    return c.json({ error: "the vault is busy, try again in a few seconds" }, 503);
  }
  console.error("[workbench] error:", (err as Error)?.message || err);
  return c.json({ error: "internal" }, 500);
}

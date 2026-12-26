// rw-identity-harden round 2 (tester t-id-harden D1): what a route's own catch may answer. An
// exception's own text never reaches a caller - an OS error names the vault's absolute path, a fetch
// error the upstream URL. Only the fixed messages the workbench's path validators throw
// (util/paths.ts, repositories/notes.ts, documents/paths.ts, the note routes' readPath/notePath) are
// answered as they are - the UI shows them; anything else is logged here and answered with the route's
// own fixed message.
import { logRefusal } from "../identity/refusal_log.ts";
import { isOutcomeUnknown } from "../db/outcome.ts";

const VALIDATOR_MESSAGES = new Set([
  "empty path",
  "path traversal rejected",
  "invalid path char",
  "invalid folder name",
  "notes must be .md files",
  "path must be a .md file",
  "path must be a notes/*.md file",
  "a user document is a .md file",
]);

export const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

export function isValidatorMessage(e: unknown): boolean {
  return VALIDATOR_MESSAGES.has(String((e as Error)?.message ?? ""));
}

// The message to answer for `e`: the validator's own text, or `fallback` (and the real one is logged,
// once a minute per route - a client can cause these at will).
// `method` is the request's: a route that WRITES passes it so that an error whose outcome is unknown (db/outcome.ts isOutcomeUnknown: a time-out, a lost connection) is not
// worded as "could not be ...": it is rethrown to the app's error handler (middleware/errors.ts), which answers 503 with the approved sentence. A GET/HEAD, and a caller that
// gives no method (export/exporter.ts, which has its own json()), keeps the route's fixed text as before.
export function publicError(e: unknown, fallback: string, where = "workbench", method?: string): string {
  // rw-vault-commit-scope: "the vault was busy" (VaultBusy, or an undone move that lost the race for HEAD) is not the route's fixed failure (a 400 the caller cannot
  // act on): it passes through every route's catch to the app's error handler, which answers 503 + Retry-After.
  if ((e as { busy?: unknown } | null)?.busy === true) throw e;
  if (method !== undefined && !READ_METHODS.has(method.toUpperCase()) && isOutcomeUnknown(e)) throw e;
  if (isValidatorMessage(e)) return String((e as Error).message);
  const m = String((e as Error)?.message ?? e);
  logRefusal(`${where}: ${fallback}`, `[${where}] ${fallback}: ${m}`);
  return fallback;
}

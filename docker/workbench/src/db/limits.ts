// rw-db-query-timeout: the time limits of ONE statement sent through the shared pool (db/pool.ts). One statement, not a transaction or a request.
//
// The default is the single named bound (QUERY_TIMEOUT_MS = 10 s, the same figure as CONNECT_BOUND_MS and the contract's read limit). A statement that
// can legitimately run longer says so ON ITS OWN SQL TEXT, as a leading tag comment: `/*limit:scan*/ SELECT ...`. The tag names a limit in LIMITS
// below; a statement with no tag has the default. Why a tag on the text and not a wrapper or a parameter: the statement itself carries its limit
// through every layer (Db seam, withTransaction, a PoolClient used directly) with no plumbing, `grep "limit:"` lists every long statement, and a
// tag cannot be forgotten by a later caller of the same function.
//
// Every limit is the SERVER's statement_timeout (a cancelled statement is rolled back for certain: the same figure a read has today). The CLIENT gives up
// CLIENT_GRACE_MS later (the pool closes the connection and rejects), so the client deadline only ever fires when the server did not answer (outcome
// unknown). A limit is never tighter than the 10 s the contract's reads have today. See resilient_pool.ts.
export const QUERY_TIMEOUT_MS = 10_000;
// A read that scans a lot (the clean-up scans and lists, library and insight reads, free-text search, the intake job list, vector searches).
export const SCAN_QUERY_TIMEOUT_MS = 60_000;
// A statement waiting for a lock whose holder is a whole transaction that also writes the vault (an advisory lock per document, per idea, per upload owner).
// By reading, not measuring: the holder runs a few git steps (util/vault.ts gitLocked, each retried up to its 8 s bound, VAULT_GIT_LOCK_BOUND_MS), so a holder can
// hold for about 3 x 8 s = 24 s in the worst case and well under a second normally; 120 s is five times the worst case.
export const LOCK_QUERY_TIMEOUT_MS = 120_000;
// A statement that carries or returns a large value (an export file) or deletes in bulk (the retention delete): its time is mostly the size of the
// data, and deno-postgres encodes bytea on the calling thread (about 0.5 s per MiB).
export const BULK_QUERY_TIMEOUT_MS = 180_000;
// The upload store's pool (util/upload_store_worker.ts) has its own default: a save carries up to 32 MiB as one bytea parameter that deno-postgres encodes
// on the calling thread (about 0.5 s per MiB) and a read returns it. The request's own clock (upload_store.ts storeLimits: 60 s + 3 s per MiB, 156 s at the
// 32 MiB cap; a read 120 s) ends first, so this limit is above 156 s and only ever fires on a database that stopped answering.
export const UPLOAD_QUERY_TIMEOUT_MS = 180_000;
// How much later than the server the client gives up.
export const CLIENT_GRACE_MS = 1_500;
// A client deadline that fires more than this late was late because the event loop was blocked (the request thread encoding a big value), not because the database
// was silent: resilient_pool.ts then waits once more for what is already in the socket before it cuts.
export const LOOP_LAG_MS = 250;
// A note on the tag (test 1, S3): a tag sets the server limit with a session SET that a ROLLBACK (or ROLLBACK TO a savepoint) undoes. The pool forgets the session value after
// a ROLLBACK and sends it again, but a SAVEPOINT inside a tagged statement's transaction followed by `ROLLBACK TO` with an UNtagged statement in between is not tracked: no code
// path does it today (ideas.ts, podcasts.ts and references.ts only use savepoints around untagged writes). Do not tag a statement inside such a transaction.

export const LIMITS: Readonly<Record<string, number>> = {
  scan: SCAN_QUERY_TIMEOUT_MS,
  lock: LOCK_QUERY_TIMEOUT_MS,
  bulk: BULK_QUERY_TIMEOUT_MS,
};

const TAG = /^\s*\/\*\s*limit:([a-z]+)\s*\*\//;
export function tagOf(sql: string): string | null {
  return TAG.exec(sql)?.[1] ?? null;
}
// The client deadline for a statement's text. An unknown tag gets the default (a test lists every tag in src/ against LIMITS, so a typo does not ship).
export function limitOf(sql: string, limits: Readonly<Record<string, number>> = LIMITS, dflt = QUERY_TIMEOUT_MS): number {
  const t = tagOf(sql);
  return t !== null && t in limits ? limits[t] : dflt;
}

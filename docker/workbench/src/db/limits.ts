// rw-db-query-timeout: the time limits of ONE statement sent through the shared pool (db/pool.ts). One statement, not a transaction or a request.
//
// The default is the single named bound (QUERY_TIMEOUT_MS = 10 s, the same figure as CONNECT_BOUND_MS and the contract's read limit). A statement that
// can legitimately run longer says so ON ITS OWN SQL TEXT, as a leading tag comment: `/*limit:scan*/ SELECT ...`. The tag names a limit in LIMITS
// below; a statement with no tag has the default. Why a tag on the text and not a wrapper or a parameter: the statement itself carries its limit
// through every layer (Db seam, withTransaction, a PoolClient used directly) with no plumbing, `grep "limit:"` lists every long statement, and a
// tag cannot be forgotten by a later caller of the same function.
//
// Every limit is the CLIENT's deadline (the pool closes the connection and rejects). The server's own statement_timeout is set to the limit minus
// SERVER_MARGIN_MS, so while the server is alive IT cancels first (a cancelled statement is rolled back for certain) and the client deadline only
// ever fires when the server did not answer (outcome unknown). See resilient_pool.ts.
export const QUERY_TIMEOUT_MS = 10_000;
// A read that scans a lot (the clean-up scans and lists, library and insight reads, free-text search, the intake job list, vector searches).
export const SCAN_QUERY_TIMEOUT_MS = 60_000;
// A statement waiting for a lock whose holder is a whole transaction that also writes the vault (an advisory lock per document, per idea, per upload owner).
export const LOCK_QUERY_TIMEOUT_MS = 30_000;
// A statement that carries or returns a large value (an export file) or deletes in bulk (the retention delete): its time is mostly the size of the
// data, and deno-postgres encodes bytea on the calling thread (about 0.5 s per MiB).
export const BULK_QUERY_TIMEOUT_MS = 180_000;
// How much sooner the server cancels than the client gives up.
export const SERVER_MARGIN_MS = 1_500;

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
export function serverLimitOf(clientMs: number, margin = SERVER_MARGIN_MS): number {
  return Math.max(1, clientMs - margin);
}

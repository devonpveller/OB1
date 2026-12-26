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
// How long the client waits for the ANSWER of something that may already be committing (amended anchor, v16 landing test B1): a COMMIT / END, and a write
// outside an explicit transaction (its implicit commit). The SERVER's limit stays what it is (10 s: a slow or lock-waiting statement is cancelled there, a certain
// outcome); this is only the CLIENT deadline, for the case the server does NOT answer: a COMMIT held behind a stuck disk or a standby wait is applied when the hold
// ends, and a client that cut at 11.5 s answered "unknown" while the write landed a few seconds later, so the app read the old value back and said "Not saved". The
// app's own write limit is 30 s (workbench-app/src/lib/lost-answer.ts WRITE_LIMIT): this is below it, so the app hears the server's answer, not its own timer. A
// longer tag (scan, lock, bulk) stays longer; a read keeps limit + grace; a statement INSIDE an explicit transaction keeps limit + grace (only its COMMIT waits).
export const WRITE_ANSWER_MS = 25_000;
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
// Whitespace and any number of comments, /* */ or --, before the first word of a statement
const LEAD = String.raw`^(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|--[^\n]*(?:\n|$))*`;
const COMMITS = new RegExp(LEAD + String.raw`(?:COMMIT|END)\b`, "i");
// a statement whose FIRST word writes (or does something that commits by itself), or a WITH that contains a writing word
const WRITES = new RegExp(LEAD + String.raw`(?:(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|COPY|CALL|DO|REFRESH|NOTIFY|CREATE|ALTER|DROP)\b|WITH\b[^]*?\b(?:INSERT|UPDATE|DELETE|MERGE)\b)`, "i");
// EVERY SQL function of docker/init*.sql that writes, itself or through a function it calls (trigger functions aside), called by src/ or not. A statement that calls one commits by itself
// like an INSERT, wherever the call stands: `SELECT f()`, `SELECT * FROM public.f()`, inside COALESCE, after a comment. db/writing_functions_test.ts WF1 derives this set from the init SQL
// and fails on any difference. A name here that only runs inside transactions does no harm: inside one the pool waits for the COMMIT, not the statement.
export const WRITING_FUNCTIONS = [
  "admin_setting_clear", "admin_setting_write", "claim_rescore_one", "contract_record_query_hit", "credibility_apply_d15_trigger", "credibility_record_confirmation", "episode_cloud_tag",
  "episode_cloud_untag", "find_or_create_claim", "find_or_create_source", "fold_held_source", "handback_claim", "handback_deliver", "handback_delivered", "handback_open", "idea_capture",
  "idea_deliver_dossier", "idea_edit", "idea_handback_add_jobs", "idea_handback_decide", "idea_handback_run_private", "idea_handback_settle", "idea_handback_stamp", "idea_promote",
  "idea_research", "idea_research_now", "idea_resurface", "idea_room", "idea_schedule_drain", "idea_schedule_set", "io_sweep", "link_claim_to_claim", "link_claim_to_source",
  "link_source_to_thread", "post_research_notification", "private_report_claim_edge", "private_report_claim_file", "recompute_claim_confidence", "recompute_claims_for_source",
  "refinery_engage", "research_idea_queue", "research_sources_deploy_rescore", "retract_claim", "run_view_archive", "run_view_unarchive", "sc_memo", "set_thread_source_status",
  "settings_limits_apply", "settings_limits_reset", "source_classes_reclassify", "thought_edges_upsert", "upsert_thought", "user_setting_clear", "user_setting_set",
] as const;
// a CALL: the name (quoted or not), then an opening bracket. A schema or an opening quote before it needs no mention: only a longer NAME is excluded
const WRITING_CALL = new RegExp(String.raw`(?<![A-Za-z0-9_$])(?:` + WRITING_FUNCTIONS.join("|") + String.raw`)"?\s*\(`, "i");
// true when this statement's own implicit or explicit commit may be what the database holds: a COMMIT / END, or a write (by its first word, a WITH that contains one, or a call of a
// writing function anywhere in it) sent outside an explicit transaction. `inTx` is what the pool saw go by (BEGIN answered, no COMMIT / ROLLBACK since).
export function mayBeCommitting(sql: string, inTx: boolean): boolean {
  return COMMITS.test(sql) || (!inTx && (WRITES.test(sql) || WRITING_CALL.test(sql)));
}
// The client deadline for a statement's text. An unknown tag gets the default (a test lists every tag in src/ against LIMITS, so a typo does not ship).
export function limitOf(sql: string, limits: Readonly<Record<string, number>> = LIMITS, dflt = QUERY_TIMEOUT_MS): number {
  const t = tagOf(sql);
  return t !== null && t in limits ? limits[t] : dflt;
}

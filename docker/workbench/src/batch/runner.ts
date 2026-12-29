// One batch job, end to end (rwr-import-batch-api). A job is a row of import_jobs that a batch item names; this is what runs it.
// rw-imports-any-place: an item may land in one of the person's documents or ideas instead of the Library. WHO sees it is decided exactly as
// below; then "kept as Only me" is a source HELD in that document or idea, and "shared" is the shared library AND a source there.
//
//   queued -> fetching   a LINK, through the search gate's /v1/fetch ONLY (fetch-gate/client.ts: the workbench never fetches a
//                        user's link itself, never through the research service's proxy, never direct)
//          -> extracting a FILE's bytes (kept with the job row), through the workbench's extractor, as the file import does
//          -> done       landed in the Library, by the batch's WHO SEES:
//                          only_me   a library_private_items row for the owner: no refinery, no document, in no table a shared
//                                    reader reads. A URL the library has a tombstone for is refused here as a held add is.
//                          everyone  who the item is SHOWN to is decided by a score (rw-import-file-score). A LINK: the contract's
//                                    admission call (a tombstoned address comes back only through its reopen rules) and the D15
//                                    score against its floor. A FILE has no address: its own content is scored by the research
//                                    service's file-score door (batch/file_score.ts), the untrusted-text screen runs fail-closed as
//                                    part of it, and the text is compared with every OTHER person's private and held text. At or
//                                    above the floor, clean and matching nothing it may not share: it lands in the shared library.
//                                    BELOW the floor, or the same text as another person's private one: it is KEPT, as Only me, and
//                                    the uploader is told so with the score (the operator: everything a person adds is kept; the
//                                    score decides visibility only). A score that cannot be had, or a text that attacks a reader:
//                                    nothing is kept or shared, and the item says so. The user_provided term counts ZERO for
//                                    admission: a person's say-so never raises a score.
//          -> failed      with ONE fixed or gate-given reason; a cancel while queued / fetching / extracting stops it.
// Once the item is shared the job knows it (after_share.ts): every later failure says so, and its Retry only adds the source to its document or
// idea. Nothing is read, scored or shared a second time, and a source that was withdrawn meanwhile is added to nothing.
// Everything a person is told about a job is a fixed text or the gate's allow-listed one: another service's words go to the log.
import { PostgresError } from "postgres";
import { isOutcomeUnknown, OUTCOME_UNKNOWN_TEXT } from "../db/outcome.ts";
import type { Db } from "../contracts/db.ts";
import type { RegistryReader } from "../contracts/registry.ts";
import type { AdmissionScorer } from "../contracts/logic/reopen.ts";
import { admission } from "../contracts/repo/lifecycle.ts";
import { tombstoneForUrl } from "../contracts/repo/sources.ts";
import { type GateFetch, GATE_LOOKUP_REASON, GateRefusal, GateUnavailable, isGateError, LOOKUP_FAILED_TEXT } from "../fetch-gate/client.ts";
import { fileContentType, type IntakeContentType } from "../intake/content_types.ts";
import type { Extract } from "../intake/pipeline.ts";
import * as repo from "./repo.ts";
import { DECISION_TEXT, type FileScorer, fileVerdict } from "./file_score.ts";
import { hasTarget, type TargetDeps, TargetRefused } from "./target.ts";
import { AFTER_SHARE, LANDED_SHARED } from "./after_share.ts";

export type ReadPayload = (jobId: string) => Promise<{ filename: string; bytes: Uint8Array } | null>;
export type Ingest = (o: {
  markdown: string; title: string; contentType: string; url?: string | null; metadata?: Record<string, unknown>;
  onShared?: (t: Db, sourceId: string) => Promise<void>; // called in the transaction that shares it
}) => Promise<{ sourceId: string; chunkCount: number; wasDuplicate: boolean }>;

export interface BatchRunDeps {
  db: Db;
  gate: GateFetch;
  extract: Extract;
  readPayload: ReadPayload;
  dropPayload: (jobId: string) => Promise<void>;
  ingest: Ingest;
  reg: RegistryReader;
  scorer: AdmissionScorer;
  fileScorer: FileScorer;
  // rw-imports-any-place: an item that lands in a document or an idea
  target?: TargetDeps;
  log?: (m: string) => void;
}

// What a failed batch job records (fixed text; the gate's own reason is passed through only from its allow-list)
export const FAIL = {
  tombstoned: "refused: this address was removed from the library and comes back only through its reopen rules",
  unreadable: "the file could not be read",
  type: "a file add is a PDF or a saved web page",
  empty: "no readable text in it",
  gone: "the file is gone; add it again",
  fetch: "the link could not be fetched",
  failed: "it could not be added to the Library",
  notScored: "it could not be scored just now, so nothing was added and nothing is shared on a guess (try it again, or add it as Only me)",
  screen: "its text tries to instruct a reader, so it was not added",
  moved: "the job moved on",
  // rw-imports-any-place
  noTarget: "the document or idea it was to land in is no longer there, so nothing was added",
} as const;
async function advance(db: Db, id: string, to: string, from: string[]): Promise<boolean> {
  return (await db.query(`UPDATE public.import_jobs SET status = $2 WHERE id = $1::uuid AND status = ANY($3) RETURNING id`, [id, to, from])).length > 0;
}
// `shared`: what it says instead when the item is in the shared library already (the table decides: a COMMIT whose answer was lost counts)
async function fail(db: Db, id: string, why: string, shared: string = AFTER_SHARE.notAttached): Promise<void> {
  // rw-db-query-timeout (review 1): never over a job that LANDED ('done', 'held'): a COMMIT whose answer was lost may have been applied
  await db.query(
    `UPDATE public.import_jobs SET status = 'failed', error = CASE WHEN ${LANDED_SHARED("$1::uuid")} THEN $3 ELSE $2 END WHERE id = $1::uuid AND status NOT IN ('cancelled', 'done', 'held')`,
    [id, why.slice(0, 400), shared],
  );
}

// The decision "everyone" makes before it lands anything: PURE over the answers it needs (the contract's admission call, the D15 score,
// the file score and the cross-owner match). Three outcomes, never a guess:
//   admit    lands shared (record: cleared)
//   keep     lands Only me for its uploader, with the score recorded (record: kept_private)
//   refuse   lands nowhere: the item fails with one fixed or gate-given reason
export type EveryoneDecision =
  | { admit: true; keep?: false; readmittedSourceId?: string; record: repo.DecisionRecord }
  | { admit: false; keep: true; reason: string; record: repo.DecisionRecord }
  | { admit: false; keep: false; reason: string };
export async function everyoneGate(
  deps: Pick<BatchRunDeps, "db" | "reg" | "scorer" | "fileScorer">,
  c: { url: string | null; title: string; content: string; content_type: string; owner_sub?: string },
): Promise<EveryoneDecision> {
  if (c.url) {
    const d = await admission(deps.db, deps.reg, deps.scorer, { url: c.url, path: "intake", candidate: { title: c.title, content: c.content, content_type: c.content_type } });
    if (!d.admits) return { admit: false, keep: false, reason: `refused by the admission gate: ${d.reason}`.slice(0, 400) };
    if (d.source_id) return { admit: true, readmittedSourceId: d.source_id, record: { decision: "shared", reason_code: "cleared", value: null, floor: null, version: null, factors: [] } };
    const s = await deps.scorer.score({ url: c.url, title: c.title, content: c.content, content_type: c.content_type });
    if (!s.available || s.value === null || s.floor === null || !Number.isFinite(s.value) || !Number.isFinite(s.floor)) return { admit: false, keep: false, reason: FAIL.notScored };
    const rec = { value: s.value, floor: s.floor, version: s.version ?? null, factors: [] };
    return s.value < s.floor
      ? { admit: false, keep: true, reason: DECISION_TEXT.kept_private, record: { decision: "kept_private", reason_code: "kept_private", ...rec } }
      : { admit: true, record: { decision: "shared", reason_code: "cleared", ...rec } };
  }
  // a FILE: scored from its own content
  const v = fileVerdict(await deps.fileScorer.score({ title: c.title, content: c.content, content_type: c.content_type }).catch(() => ({
    available: false, value: null, floor: null, version: null, screen: "error", signals: [], reason_judged: "none",
  })));
  if (v.kind === "not_scored") return { admit: false, keep: false, reason: FAIL.notScored };
  // a file the safety screen flagged, and a file whose text another person holds privately, get ONE answer: kept as Only me, the same
  // generic sentence, and NO score, floor or factors written (a cleared score beside "kept" would tell which one it was)
  const checks: EveryoneDecision = {
    admit: false, keep: true, reason: DECISION_TEXT.kept_checks,
    record: { decision: "kept_private", reason_code: "kept_checks", value: null, floor: null, version: null, factors: [] },
  };
  if (v.kind === "screen_failed") return checks;
  const base = { value: v.value, floor: v.floor, version: v.version, factors: v.signals };
  // below the floor: kept, with the numbers that explain it (they say nothing about anyone else's text)
  if (v.kind === "kept_private") return { admit: false, keep: true, reason: DECISION_TEXT.kept_private, record: { decision: "kept_private", reason_code: "kept_private", ...base } };
  if (await repo.matchesOtherOwner(deps.db, c.owner_sub ?? "", c.content)) return checks;
  return { admit: true, record: { decision: "shared", reason_code: "cleared", ...base } };
}

export async function runBatchJob(deps: BatchRunDeps, jobId: string): Promise<void> {
  const db = deps.db;
  const row = await repo.runRow(db, jobId);
  if (!row || row.status !== "queued") return;
  const log = deps.log ?? ((m) => console.error(m));
  // how far it got, for the reason it gives if it stops: the shared source, whether that was added to its target, whether it is being held there
  let shared = row.shared_id, added = false, holding = false;
  try {
    let title: string, content: string, contentType: IntakeContentType | "web_article";
    let metadata: Record<string, unknown>;
    const target = hasTarget(row) ? deps.target : undefined;
    if (hasTarget(row) && !target) throw new Error("this runner has no target deps");
    // the last step of a shared item: it becomes a source of its document or idea too
    const finishShared = async (sourceId: string) => {
      if (!(await repo.isShared(db, sourceId))) throw new TargetRefused("withdrawn");
      await target?.attach(row, sourceId);
      added = true;
      await repo.markDone(db, row);
      await deps.dropPayload(jobId).catch(() => {});
    };
    if (shared) { // an earlier run shared it: only the adding is left
      if (await advance(db, jobId, "holding", ["queued"])) await finishShared(shared);
      return;
    }
    // Everyone, into a document or an idea: gone meanwhile = nothing is fetched, scored or shared. Asked again right before the landing.
    if (target) await target.check(row);
    if (target && row.url && row.who_sees === "everyone") {
      // the page is in the shared library already: nothing is fetched or judged again, it becomes a source here too
      const there = await repo.sharedCopy(db, await repo.keyOf(db, row.url));
      if (there) {
        if (!(await advance(db, jobId, "holding", ["queued"]))) return;
        shared = there;
        await db.tx((t) => repo.recordShared(t, row, there, null, false));
        return void await finishShared(there);
      }
    }
    if (row.url) {
      if (!(await advance(db, jobId, "fetching", ["queued"]))) return;
      const page = await deps.gate(row.url); // the ONE fetch: the search gate
      title = page.title ?? row.url;
      content = page.text;
      contentType = "web_article";
      metadata = { batch: { id: row.batch_id }, fetch: page.provenance, media_type: page.mediaType };
      if (!content.trim()) return void await fail(db, jobId, FAIL.empty);
    } else {
      const p = await deps.readPayload(jobId);
      if (!p) return void await fail(db, jobId, FAIL.gone);
      const type = fileContentType(p.filename, p.bytes);
      if (!type) return void await fail(db, jobId, FAIL.type);
      if (!(await advance(db, jobId, "extracting", ["queued"]))) return;
      const ex = await deps.extract(p.bytes, p.filename).catch(() => null);
      if (!ex?.markdown?.trim()) return void await fail(db, jobId, FAIL.unreadable);
      title = ex.title || p.filename;
      content = ex.markdown;
      contentType = type;
      metadata = { batch: { id: row.batch_id }, file: p.filename };
    }
    if (!(await advance(db, jobId, "holding", ["fetching", "extracting"]))) return;
    const url = row.url;
    const keepPrivate = async (record?: repo.DecisionRecord): Promise<boolean> => {
      if (target) {
        holding = true;
        const held = await target.hold(row, { title, content, url: url ?? undefined, content_type: contentType, metadata, who_sees: row.who_sees });
        if (record) await repo.recordDecision(db, row.item_id, record);
        await repo.markHeld(db, row, held);
        return true;
      }
      if (url && await tombstoneForUrl(db, url)) { await fail(db, jobId, FAIL.tombstoned); return false; }
      const key = url ? await repo.keyOf(db, url) : null;
      await repo.landPrivate(db, row, { url, url_key: key, title, content, content_type: contentType, metadata }, record);
      return true;
    };
    if (row.who_sees === "only_me") {
      if (!(await keepPrivate())) return;
    } else {
      const d = await everyoneGate(deps, { url, title, content, content_type: contentType, owner_sub: row.owner_sub });
      if (!d.admit && !d.keep) return void await fail(db, jobId, d.reason);
      if (!d.admit) {
        if (!(await keepPrivate(d.record))) return;
      } else {
        const know = (t: Db, id: string) => repo.recordShared(t, row, id, d.record, !target);
        if (d.readmittedSourceId) { // the admission call has put it back in the library already
          const id = shared = d.readmittedSourceId;
          await db.tx((t) => know(t, id));
        } else {
          if (target) await target.check(row);
          shared = (await deps.ingest({ markdown: content, title, contentType, url, metadata, onShared: know })).sourceId;
        }
        if (target) return void await finishShared(shared);
      }
    }
    await deps.dropPayload(jobId).catch(() => {});
  } catch (e) {
    if (shared) {
      log(`[batch] job ${jobId}: shared, and not finished: ${String((e as Error)?.message ?? e).slice(0, 300)}`);
      const why = !hasTarget(row) ? OUTCOME_UNKNOWN_TEXT
        : e instanceof TargetRefused && e.why === "gone" ? AFTER_SHARE.noTarget
        : e instanceof TargetRefused && e.why === "withdrawn" ? AFTER_SHARE.withdrawn
        : added || isOutcomeUnknown(e) ? AFTER_SHARE.unknown
        : AFTER_SHARE.notAttached;
      return void await fail(db, jobId, why, why);
    }
    // rw-link-lookup-repair: a lookup that did not answer is not the gate judging the page: its own words
    if (e instanceof GateRefusal) return void await fail(db, jobId, e.reason === GATE_LOOKUP_REASON ? LOOKUP_FAILED_TEXT : e.reason);
    if (e instanceof GateUnavailable) return void await fail(db, jobId, e.message);
    if (isGateError(e)) return void await fail(db, jobId, FAIL.fetch);
    if (e instanceof TargetRefused) return void await fail(db, jobId, e.why === "gone" ? FAIL.noTarget : FAIL.tombstoned);
    log(`[batch] job ${jobId} failed: ${String((e as Error)?.message ?? e).slice(0, 500)}`);
    // rw-db-query-timeout (review 1, follow-up 1): a database write that was not answered may have been applied (the text may be shared): "could not be added" would be untrue
    // rw-imports-any-place: holding is more than one write, so a database error in the middle of it leaves the same doubt
    await fail(db, jobId, isOutcomeUnknown(e) || (holding && e instanceof PostgresError) ? OUTCOME_UNKNOWN_TEXT : FAIL.failed, AFTER_SHARE.unknown);
  }
}

// Run a batch's jobs a few at a time (the gate takes up to 80 s a link; the workbench's one thread must stay free)
// `one` runs a job (rw-imports-any-place: the app passes the add pipeline's runAdd, which hands every job that is this runner's back to it)
export async function runJobs(deps: BatchRunDeps, jobIds: string[], width = 3, one = (id: string) => runBatchJob(deps, id)): Promise<void> {
  const queue = [...jobIds];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      await one(id).catch((e) => (deps.log ?? console.error)(`[batch] job ${id}: ${(e as Error).message}`));
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, jobIds.length) }, worker));
}

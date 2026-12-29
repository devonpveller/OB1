// The batch's reads and writes (rwr-import-batch-api; slot 794). Every function takes the identity seam's subject (`sub`) and
// reads or writes THAT person's rows: a batch, an item and a private Library item are the owner's, and a batch that is not the
// caller's answers exactly like one that does not exist (null; the route's 404 "no such batch").
import type { Db } from "../contracts/db.ts";
import type { Existing, PlannedItem } from "./plan.ts";
import { DECISION_TEXT, type DecisionCode, type FileFactorView } from "./file_score.ts";
import { USER_SOURCES } from "../contracts/repo/ideas.ts";
import { SHOWN_ERROR } from "./after_share.ts";

export type WhoSees = "only_me" | "everyone";
export const isWhoSees = (v: unknown): v is WhoSees => v === "only_me" || v === "everyone";
export const WHO_SEES_ASK = "choose who sees what you add: who_sees is only_me or everyone";

export interface BatchWho {
  sub: string;
  actor: string;
  name: string;
}

// the database's own URL key, so two spellings of one page are one (the same function a tombstone matches on)
export async function keyOf(db: Db, url: string): Promise<string> {
  return (await db.query<{ k: string | null }>(`SELECT public.contract_url_key($1) AS k`, [url]))[0]?.k ?? url;
}

// The existing copy of each key that THIS person may be shown, in the order they would want it linked:
//   own      their private "only me" Library item
//   held     a source held in one of THEIR refineries (never another person's: the idea's owner is the filter)
//   shared   an active source in the shared library (anyone may see it, so anyone may be linked to it)
// Another person's private item or held source is not looked at: for this person it does not exist.
// `sharedOnly`: the shared library's copies alone.
export async function existingCopies(db: Db, sub: string, keys: string[], sharedOnly = false): Promise<Map<string, Existing>> {
  const out = new Map<string, Existing>();
  if (!keys.length) return out;
  const rows = await db.query<{ k: string; kind: "shared" | "own" | "held"; id: string }>(
    `/*limit:scan*/ SELECT DISTINCT ON (k) k, kind, id FROM (
       SELECT p.url_key AS k, 'own' AS kind, p.id::text AS id, 1 AS rank, p.created_at
         FROM public.library_private_items p WHERE p.owner_sub = $1 AND p.url_key = ANY($2::text[])
       UNION ALL
       SELECT public.contract_url_key(h.url) AS k, 'held', h.id::text, 2, h.created_at
         FROM public.held_sources h JOIN public.ideas i ON i.id = h.refinery_id
        WHERE i.owner_sub = $1 AND h.url IS NOT NULL AND public.contract_url_key(h.url) = ANY($2::text[])
       UNION ALL
       SELECT public.contract_url_key(s.url) AS k, 'shared', s.id::text, 3, s.created_at
         FROM public.sources s
        WHERE s.url IS NOT NULL AND public.contract_url_key(s.url) = ANY($2::text[])
          AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'
     ) x WHERE NOT $3::boolean OR kind = 'shared' ORDER BY k, rank, created_at`,
    [sub, keys, sharedOnly],
  );
  for (const r of rows) out.set(r.k, { kind: r.kind, id: r.id });
  return out;
}

// rw-imports-any-place: the copies that are already sources of ONE document or idea of the person's (an import with a target skips those and
// nothing else: a page in the library or in another idea can still become a source here)
export async function targetCopies(db: Db, sub: string, keys: string[], t: BatchTarget, sharedOnly = false): Promise<Map<string, Existing>> {
  const out = new Map<string, Existing>();
  if (!keys.length) return out;
  const id = t.refinery_id ?? (await db.query<{ id: string | null }>(
    `SELECT refinery_id::text AS id FROM public.user_document_listings WHERE path = $1 AND owner_sub = $2`, [t.doc_path, sub]))[0]?.id;
  if (!id) return out; // a document with nothing prepared has no source yet
  const rows = await db.query<{ k: string; kind: "shared" | "held"; id: string }>(
    `/*limit:scan*/ SELECT DISTINCT ON (k) k, kind, id FROM (
       SELECT public.contract_url_key(COALESCE(h.url, s.url)) AS k, CASE WHEN h.id IS NOT NULL THEN 'held' ELSE 'shared' END AS kind, u.source_id::text AS id
         FROM (${USER_SOURCES("$1")}) u
         LEFT JOIN public.held_sources h ON h.id = u.source_id
         LEFT JOIN public.sources s ON s.id = u.source_id AND h.id IS NULL AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'
        WHERE EXISTS (SELECT 1 FROM public.ideas i WHERE i.id = $1::uuid AND i.owner_sub = $2)
     ) x WHERE k = ANY($3::text[]) AND (NOT $4::boolean OR kind = 'shared') ORDER BY k, kind`,
    [id, sub, keys, sharedOnly],
  );
  for (const r of rows) out.set(r.k, { kind: r.kind, id: r.id });
  return out;
}

// where a batch's items land: one of the person's ideas or documents (a job carries exactly one of the two); null = the library
export interface BatchTarget {
  refinery_id: string | null;
  doc_path: string | null;
}
// A job for the library carries its batch's id; a job with a target carries the target instead (never both: import_jobs_batch_landing_check)
export const BATCH_JOB_SQL = `INSERT INTO public.import_jobs (status, mode, origin, owner_sub, actor_sub, actor_name, url, filename, batch_id, refinery_id, doc_path)
  VALUES ('queued', 'add', 'workspace', $1, $2, $3, $4, $5, $6::uuid, $7::uuid, $8) RETURNING id::text AS id`;
export const batchJobArgs = (who: BatchWho, url: string | null, filename: string | null, batchId: string, target: BatchTarget | null = null) =>
  [who.sub, who.actor, who.name, url, filename, target ? null : batchId, target?.refinery_id ?? null, target?.doc_path ?? null];

export async function createBatch(db: Db, who: BatchWho, kind: "links" | "files", whoSees: WhoSees): Promise<string> {
  return (await db.query<{ id: string }>(
    `INSERT INTO public.import_batches (owner_sub, actor_sub, kind, who_sees) VALUES ($1, $2, $3, $4) RETURNING id::text AS id`,
    [who.sub, who.actor, kind, whoSees],
  ))[0].id;
}

// record a link batch's plan: one job row for each job item (the job's id goes on its item)
export async function recordLinkPlan(db: Db, who: BatchWho, batchId: string, plan: PlannedItem[], target: BatchTarget | null = null): Promise<string[]> {
  const jobIds: string[] = [];
  for (const it of plan) {
    if (it.outcome === "job") {
      const jobId = (await db.query<{ id: string }>(BATCH_JOB_SQL, batchJobArgs(who, it.url, null, batchId, target)))[0].id;
      jobIds.push(jobId);
      await db.query(
        `INSERT INTO public.import_batch_items (id, batch_id, position, outcome, input, url_key, job_id) VALUES ($1::uuid, $2::uuid, $3, 'job', $4, $5, $6::uuid)`,
        [it.item_id, batchId, it.n, it.input, it.url_key, jobId],
      );
    } else if (it.outcome === "skipped") {
      await db.query(
        `INSERT INTO public.import_batch_items (batch_id, position, outcome, input, url_key, reason, existing_kind, existing_id)
         VALUES ($1::uuid, $2, 'skipped', $3, $4, $5, $6, $7::uuid)`,
        [batchId, it.n, it.input, it.url_key, it.reason, it.existing.kind, it.existing.id],
      );
    } else {
      await db.query(
        `INSERT INTO public.import_batch_items (batch_id, position, outcome, input, reason) VALUES ($1::uuid, $2, 'left_out', $3, $4)`,
        [batchId, it.n, it.input, it.reason],
      );
    }
  }
  return jobIds;
}

export async function recordLeftOutFile(db: Db, batchId: string, position: number, filename: string, reason: string): Promise<void> {
  await db.query(
    `INSERT INTO public.import_batch_items (batch_id, position, outcome, input, reason) VALUES ($1::uuid, $2, 'left_out', $3, $4)`,
    [batchId, position, filename, reason],
  );
}
export async function recordFileJob(db: Db, batchId: string, position: number, filename: string, jobId: string): Promise<void> {
  await db.query(
    `INSERT INTO public.import_batch_items (batch_id, position, outcome, input, job_id) VALUES ($1::uuid, $2, 'job', $3, $4::uuid)`,
    [batchId, position, filename, jobId],
  );
}

// one file as a batch of its own, inside the caller's transaction (a big file that came in pieces, uploads/sessions.ts)
export async function insertBatchOfOneFile(t: Db, who: BatchWho, whoSees: WhoSees, filename: string, target: BatchTarget | null): Promise<string> {
  const batchId = await createBatch(t, who, "files", whoSees);
  const jobId = (await t.query<{ id: string }>(BATCH_JOB_SQL, batchJobArgs(who, null, filename, batchId, target)))[0].id;
  await recordFileJob(t, batchId, 1, filename, jobId);
  return jobId;
}

// ── the views (the owner's alone) ──────────────────────────────────────────────────────────────
// the decision on an item (rw-import-file-score, slot 799): the owner's alone, in fixed sentences and numbers
export interface DecisionView {
  outcome: "shared" | "kept_private";
  reason_code: DecisionCode;
  reason: string;
  score: number | null;
  floor: number | null;
  version: string | null;
  factors: FileFactorView[];
  rescored: number;
  can_rescore: boolean;
}
export interface BatchItemView {
  position: number;
  input: string;
  outcome: "job" | "left_out" | "skipped";
  reason: string | null;
  job: { id: string; status: string; error: string | null } | null;
  existing: { kind: string; id: string } | null;
  landed: { kind: string; id: string } | null;
  decision: DecisionView | null;
  // rw-import-admin-override (slot 806): an administrator's pending request to share this file with Everyone, with what would be shared.
  // Present only while it is pending, only for the uploader, and it names no administrator.
  override_request: OverrideRequestView | null;
}
export interface OverrideRequestView {
  state: "pending";
  sentence: string;
  title: string;
  file_name: string;
  text: string;
}
export interface BatchTotals {
  lines: number;
  jobs: number;
  left_out: number;
  skipped: number;
  queued: number;
  running: number;
  landed: number;
  failed: number;
  cancelled: number;
}
export interface BatchSummary {
  id: string;
  kind: "links" | "files";
  who_sees: WhoSees;
  created_at: string;
  totals: BatchTotals;
}
export interface BatchView extends BatchSummary {
  items: BatchItemView[];
}

const TOTALS_SQL = `
  count(i.id)::int AS lines,
  count(i.id) FILTER (WHERE i.outcome = 'job')::int AS jobs,
  count(i.id) FILTER (WHERE i.outcome = 'left_out')::int AS left_out,
  count(i.id) FILTER (WHERE i.outcome = 'skipped')::int AS skipped,
  count(i.id) FILTER (WHERE j.status = 'queued')::int AS queued,
  count(i.id) FILTER (WHERE j.status IN ('fetching', 'extracting', 'embedding', 'linking', 'holding'))::int AS running,
  count(i.id) FILTER (WHERE j.status IN ('done', 'held'))::int AS landed,
  count(i.id) FILTER (WHERE j.status = 'failed')::int AS failed,
  count(i.id) FILTER (WHERE j.status = 'cancelled')::int AS cancelled`;

type SummaryRow = BatchTotals & { id: string; kind: "links" | "files"; who_sees: WhoSees; created_at: string };
const summaryOf = (r: SummaryRow): BatchSummary => ({
  id: r.id, kind: r.kind, who_sees: r.who_sees, created_at: r.created_at,
  totals: {
    lines: r.lines, jobs: r.jobs, left_out: r.left_out, skipped: r.skipped, queued: r.queued, running: r.running,
    landed: r.landed, failed: r.failed, cancelled: r.cancelled,
  },
});

export async function listBatches(db: Db, sub: string, limit = 50): Promise<BatchSummary[]> {
  const rows = await db.query<SummaryRow>(
    `SELECT b.id::text AS id, b.kind, b.who_sees, b.created_at, ${TOTALS_SQL}
       FROM public.import_batches b
       LEFT JOIN public.import_batch_items i ON i.batch_id = b.id
       LEFT JOIN public.import_jobs j ON j.id = i.job_id
      WHERE b.owner_sub = $1 GROUP BY b.id ORDER BY b.created_at DESC, b.id LIMIT $2`,
    [sub, limit],
  );
  return rows.map(summaryOf);
}

// the decision columns of an item (slot 799), and the one view of them: fixed sentences, the registry's numbers, the factor labels
export interface DecisionRow {
  decision: "shared" | "kept_private" | null;
  reason_code: DecisionCode | null;
  score_value: number | string | null;
  score_floor: number | string | null;
  score_version: string | null;
  factors: FileFactorView[] | null;
  rescored: number;
  promoted_at: string | null;
  url_key: string | null;
  landed_kind?: string | null;
}
export const MAX_RESCORES = 3;
// the database driver may hand a double precision column back as text: the contract says a number
const num = (v: number | string | null): number | null => (v === null || v === undefined ? null : Number(v));
export function decisionOf(r: DecisionRow): DecisionView | null {
  if (!r.decision || !r.reason_code || !(r.reason_code in DECISION_TEXT)) return null;
  return {
    outcome: r.decision, reason_code: r.reason_code, reason: DECISION_TEXT[r.reason_code],
    score: num(r.score_value), floor: num(r.score_floor), version: r.score_version, factors: r.factors ?? [], rescored: r.rescored,
    // a FILE kept private, not yet promoted, with re-judgements left: its uploader may say why it deserves more
    // (rw-imports-any-place: only a Library item: one kept in a document or an idea is a held source, which rescoreRow does not read)
    can_rescore: r.landed_kind === "own_private" && r.decision === "kept_private" && r.reason_code === "kept_private" && r.url_key === null && !r.promoted_at && r.rescored < MAX_RESCORES,
  };
}

// the ONE sentence the uploader reads about a request (no administrator is named), and the one refusal every answer that cannot share it gives
export const OVERRIDE_TEXT = {
  asked: "An administrator asks to share this file with Everyone. It stays Only me unless you agree. If you accept, the title, the file name and the text below become findable by everyone.",
  refused: "this file cannot be shared with Everyone",
  notYours: "only the person who added the file can answer a request about it",
  adminRefused: "this file cannot be asked about: only a file kept as Only me for a low score, not shared, with no request waiting and a request left, can be",
  audit: "this action could not be recorded in the audit log, so it was not run",
  notScored: "it could not be checked just now; nothing changed (try again later)",
} as const;
export const MAX_OVERRIDE_REQUESTS = 2;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// a request an administrator made that the uploader has not answered, on a file still kept as Only me for a low score (the one state the uploader is asked about)
const PENDING_SQL = `(i.override_requested_at IS NOT NULL AND i.override_answer IS NULL AND i.decision = 'kept_private' AND i.reason_code = 'kept_private'
  AND i.promoted_at IS NULL AND i.url_key IS NULL AND i.landed_kind = 'own_private')`;

export async function getBatch(db: Db, sub: string, id: string): Promise<BatchView | null> {
  if (!UUID.test(id)) return null;
  const head = (await db.query<SummaryRow>(
    `SELECT b.id::text AS id, b.kind, b.who_sees, b.created_at, ${TOTALS_SQL}
       FROM public.import_batches b
       LEFT JOIN public.import_batch_items i ON i.batch_id = b.id
       LEFT JOIN public.import_jobs j ON j.id = i.job_id
      WHERE b.id = $1::uuid AND b.owner_sub = $2 GROUP BY b.id`,
    [id.toLowerCase(), sub],
  ))[0];
  if (!head) return null;
  const rows = await db.query<{
    position: number; input: string; outcome: BatchItemView["outcome"]; reason: string | null; job_id: string | null; job_status: string | null;
    job_error: string | null; existing_kind: string | null; existing_id: string | null; landed_kind: string | null; landed_id: string | null; held_id?: string | null;
    ov_pending: boolean; ov_title: string | null; ov_text: string | null;
  } & DecisionRow>(
    `SELECT i.position, i.input, i.outcome, i.reason, i.job_id::text AS job_id, j.status AS job_status, ${SHOWN_ERROR("j", "i")} AS job_error,
            i.existing_kind, i.existing_id::text AS existing_id, i.landed_kind, i.landed_id::text AS landed_id, j.held_source_id::text AS held_id,
            i.decision, i.reason_code, i.score_value, i.score_floor, i.score_version, i.factors, i.rescored, i.promoted_at, i.url_key,
            (${PENDING_SQL} AND lp.id IS NOT NULL) AS ov_pending, CASE WHEN ${PENDING_SQL} THEN lp.title END AS ov_title,
            CASE WHEN ${PENDING_SQL} THEN lp.content END AS ov_text
       FROM public.import_batch_items i LEFT JOIN public.import_jobs j ON j.id = i.job_id
       LEFT JOIN public.library_private_items lp ON lp.id = i.landed_id AND lp.batch_id = i.batch_id AND i.landed_kind = 'own_private'
      WHERE i.batch_id = $1::uuid ORDER BY i.position`,
    [id.toLowerCase()],
  );
  return {
    ...summaryOf(head),
    items: rows.map((r) => ({
      position: r.position, input: r.input, outcome: r.outcome, reason: r.reason,
      job: r.job_id ? { id: r.job_id, status: r.job_status ?? "queued", error: r.job_error } : null,
      existing: r.existing_kind && r.existing_id ? { kind: r.existing_kind, id: r.existing_id } : null,
      landed: r.landed_kind && r.landed_id ? { kind: r.landed_kind, id: r.landed_id } : r.held_id ? { kind: "held", id: r.held_id } : null,
      decision: decisionOf(r),
      override_request: r.ov_pending && r.ov_title !== null && r.ov_text !== null
        ? { state: "pending", sentence: OVERRIDE_TEXT.asked, title: r.ov_title, file_name: r.input, text: r.ov_text }
        : null,
    })),
  };
}

// ── what the runner reads and writes ────────────────────────────────────────────────────────────
export interface RunRow {
  job_id: string;
  status: string;
  url: string | null;
  filename: string | null;
  owner_sub: string;
  batch_id: string;
  who_sees: WhoSees;
  item_id: string;
  actor_sub: string | null;
  actor_name: string | null;
  // the target, when the item lands in an idea or a document
  refinery_id: string | null;
  doc_path: string | null;
  // the shared source this job's item already is (recordShared): an earlier run shared it and did not finish the adding
  shared_id: string | null;
}
export async function runRow(db: Db, jobId: string): Promise<RunRow | null> {
  return (await db.query<RunRow>(
    `SELECT j.id::text AS job_id, j.status, j.url, j.filename, j.owner_sub, b.id::text AS batch_id, b.who_sees, i.id::text AS item_id,
            j.actor_sub, j.actor_name, j.refinery_id::text AS refinery_id, j.doc_path,
            CASE WHEN i.landed_kind = 'shared' THEN i.landed_id::text END AS shared_id
       FROM public.import_jobs j JOIN public.import_batch_items i ON i.job_id = j.id JOIN public.import_batches b ON b.id = i.batch_id
      WHERE j.id = $1::uuid AND b.owner_sub = j.owner_sub`,
    [jobId],
  ))[0] ?? null;
}

export async function insertPrivateItem(db: Db, r: RunRow, it: { url: string | null; url_key: string | null; title: string; content: string; content_type: string; metadata: Record<string, unknown> }): Promise<string> {
  return (await db.query<{ id: string }>(
    `INSERT INTO public.library_private_items (owner_sub, batch_id, url, url_key, title, content, content_type, content_hash, norm_hash, metadata)
     VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, md5($6), public.text_norm_hash($6), $8::jsonb) RETURNING id::text AS id`,
    [r.owner_sub, r.batch_id, it.url, it.url_key, it.title, it.content, it.content_type, JSON.stringify(it.metadata)],
  ))[0].id;
}

// kept in the person's Library, with its decision if one was made: all of it or none of it
export async function landPrivate(db: Db, r: RunRow, it: Parameters<typeof insertPrivateItem>[2], d?: DecisionRecord): Promise<void> {
  await db.tx(async (t) => {
    const id = await insertPrivateItem(t, r, it);
    if (d) await recordDecision(t, r.item_id, d);
    await t.query(`UPDATE public.import_batch_items SET landed_kind = $2, landed_id = $3::uuid WHERE id = $1::uuid`, [r.item_id, "own_private", id]);
    await markDone(t, r);
  });
}

// The item IS in the shared library. Called inside the transaction that shares it: the job can never have shared something and not know it.
// `done`: there is nothing left to do (the library alone). Else the job ends when the source is added to its document or idea too.
export async function recordShared(t: Db, r: RunRow, sourceId: string, d: DecisionRecord | null, done: boolean): Promise<void> {
  if (d) await recordDecision(t, r.item_id, d);
  await t.query(`UPDATE public.import_batch_items SET landed_kind = $2, landed_id = $3::uuid WHERE id = $1::uuid`, [r.item_id, "shared", sourceId]);
  await t.query(`UPDATE public.import_jobs SET source_id = $2::uuid WHERE id = $1::uuid`, [r.job_id, sourceId]);
  if (done) await markDone(t, r);
}

export async function markDone(db: Db, r: RunRow): Promise<void> {
  await db.query(`UPDATE public.import_jobs SET status = 'done', error = NULL WHERE id = $1::uuid AND status <> 'cancelled'`, [r.job_id]);
}

// is this source still in the shared library?
export async function isShared(db: Db, id: string): Promise<boolean> {
  return (await db.query(
    `SELECT s.id FROM public.sources s WHERE s.id = $1::uuid AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'`, [id])).length > 0;
}

// the item was kept as a held source of its target (rw-imports-any-place): the job says so, as a single add's does
export async function markHeld(db: Db, r: RunRow, heldId: string): Promise<void> {
  await db.query(`UPDATE public.import_jobs SET status = 'held', held_source_id = $2::uuid, error = NULL WHERE id = $1::uuid AND status <> 'cancelled'`, [r.job_id, heldId]);
}

// the active shared source of this address, if there is one (anyone may see it, so anyone may add it to something of theirs)
export async function sharedCopy(db: Db, urlKey: string): Promise<string | null> {
  return (await db.query<{ id: string }>(
    `/*limit:scan*/ SELECT s.id::text AS id FROM public.sources s WHERE s.url IS NOT NULL AND public.contract_url_key(s.url) = $1
        AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active' ORDER BY s.created_at LIMIT 1`, [urlKey]))[0]?.id ?? null;
}

// ── the decision record and the cross-owner match (rw-import-file-score, slot 799) ──────────────────────────────────────────────
export interface DecisionRecord {
  decision: "shared" | "kept_private";
  reason_code: DecisionCode;
  value: number | null;
  floor: number | null;
  version: string | null;
  factors: FileFactorView[];
}
export async function recordDecision(db: Db, itemId: string, d: DecisionRecord): Promise<void> {
  await db.query(
    `UPDATE public.import_batch_items SET decision = $2, reason_code = $3, score_value = $4, score_floor = $5, score_version = $6,
            factors = $7::jsonb, screened_at = now() WHERE id = $1::uuid`,
    [itemId, d.decision, d.reason_code, d.value, d.floor, d.version, JSON.stringify(d.factors)],
  );
}

// Does ANOTHER person's private or held text equal this text? The database answers one boolean (a SECURITY DEFINER function that
// names no owner, id or text); the caller treats a yes exactly like a score under the floor (the uploader's answer does not differ).
export async function matchesOtherOwner(db: Db, owner: string, content: string): Promise<boolean> {
  const r = await db.query<{ m: boolean }>(`/*limit:scan*/ SELECT public.library_text_matches_other_owner($1, md5($2), public.text_norm_hash($2)) AS m`, [owner, content]);
  return r[0]?.m === true;
}

// The item a person may ask to have re-judged: theirs, a file, kept private, not promoted, with re-judgements left.
export interface RescoreRow {
  item_id: string;
  job_id: string;
  private_id: string;
  title: string;
  content: string;
  content_type: string;
}
export async function rescoreRow(db: Db, sub: string, batchId: string, position: number): Promise<RescoreRow | null> {
  if (!UUID.test(batchId)) return null;
  return (await db.query<RescoreRow>(
    `SELECT i.id::text AS item_id, i.job_id::text AS job_id, p.id::text AS private_id, p.title, p.content, p.content_type
       FROM public.import_batches b JOIN public.import_batch_items i ON i.batch_id = b.id
       JOIN public.library_private_items p ON p.id = i.landed_id AND p.owner_sub = b.owner_sub
      WHERE b.id = $1::uuid AND b.owner_sub = $2 AND i.position = $3 AND i.url_key IS NULL AND i.landed_kind = 'own_private'
        AND i.decision = 'kept_private' AND i.reason_code = 'kept_private' AND i.promoted_at IS NULL AND i.rescored < ${MAX_RESCORES}`,
    [batchId.toLowerCase(), sub, position],
  ))[0] ?? null;
}

// A re-judgement that kept it private: the new score and its reasons, the argument, one more try used (guarded: never past the limit)
export async function recordRescore(db: Db, itemId: string, d: DecisionRecord, said: string): Promise<boolean> {
  return (await db.query(
    `UPDATE public.import_batch_items SET decision = 'kept_private', reason_code = 'kept_private', score_value = $2, score_floor = $3, score_version = $4,
            factors = $5::jsonb, screened_at = now(), uploader_reason = $6, rescored = rescored + 1
      WHERE id = $1::uuid AND decision = 'kept_private' AND reason_code = 'kept_private' AND promoted_at IS NULL AND rescored < ${MAX_RESCORES} RETURNING id`,
    [itemId, d.value, d.floor, d.version, JSON.stringify(d.factors), said],
  )).length > 0;
}

// A re-judgement that ends in "checks": the file is flagged by the screen, or another person holds the same text. ONE statement for both, with
// no number and no factor, exactly the record the upload path writes (reason code kept_checks); the try is used, and the item is out of any
// later re-judgement (the guards of rescoreRow, recordRescore and promote all require reason code kept_private).
export async function recordChecks(db: Db, itemId: string, said: string): Promise<boolean> {
  return (await db.query(
    `UPDATE public.import_batch_items SET decision = 'kept_private', reason_code = 'kept_checks', score_value = NULL, score_floor = NULL, score_version = NULL,
            factors = '[]'::jsonb, screened_at = now(), uploader_reason = $2, rescored = rescored + 1
      WHERE id = $1::uuid AND decision = 'kept_private' AND reason_code = 'kept_private' AND promoted_at IS NULL AND rescored < ${MAX_RESCORES} RETURNING id`,
    [itemId, said],
  )).length > 0;
}

// A re-judgement that cleared it: the shared source it became, the marker on both rows, the item landed shared (one transaction)
export async function promote(db: Db, r: RescoreRow, sourceId: string, d: DecisionRecord, said: string): Promise<boolean> {
  return await db.tx(async (t) => {
    const won = (await t.query(
      `UPDATE public.import_batch_items SET decision = 'shared', reason_code = 'cleared', score_value = $2, score_floor = $3, score_version = $4,
              factors = $5::jsonb, screened_at = now(), uploader_reason = $6, rescored = rescored + 1, promoted_at = now(),
              landed_kind = 'shared', landed_id = $7::uuid
        WHERE id = $1::uuid AND decision = 'kept_private' AND reason_code = 'kept_private' AND promoted_at IS NULL AND rescored < ${MAX_RESCORES} RETURNING id`,
      [r.item_id, d.value, d.floor, d.version, JSON.stringify(d.factors), said, sourceId],
    )).length > 0;
    if (!won) return false;
    await t.query(`UPDATE public.library_private_items SET promoted_source_id = $2::uuid, promoted_at = now() WHERE id = $1::uuid`, [r.private_id, sourceId]);
    await t.query(`UPDATE public.import_jobs SET source_id = $2::uuid WHERE id = $1::uuid`, [r.job_id, sourceId]);
    return true;
  });
}

// ── the admin override REQUEST (rw-import-admin-override, slot 806) ─────────────────────────────────────────────────────────────
// A request changes NOTHING but its own five columns: the score, the floor, the version, the factors, the decision and the file stay as
// they were. The only item a request can be made on: a FILE (no url key), kept as Only me for a low score (reason code kept_private; a
// file kept after the checks, kept_checks, is never eligible), not shared, not another request pending, fewer than 2 requests made
// (a request and one more after a decline), and not the administrator's own file.
const ELIGIBLE_SQL = `i.url_key IS NULL AND i.landed_kind = 'own_private' AND i.decision = 'kept_private' AND i.reason_code = 'kept_private'
  AND i.promoted_at IS NULL`;
export type RequestOutcome = { kind: "none" } | { kind: "refused" } | { kind: "made"; owner: string; requests: number };

/** Asks to share ONE kept-private file. `onMade` runs in the same transaction (the audit row): when it throws nothing is recorded. */
export async function requestOverride(
  db: Db, admin: string, batchId: string, position: number, onMade: (t: Db, made: { owner: string; requests: number }) => Promise<void>,
): Promise<RequestOutcome> {
  if (!UUID.test(batchId) || !Number.isInteger(position) || position < 1) return { kind: "none" };
  return await db.tx(async (t) => {
    const won = await t.query<{ owner: string; requests: number }>(
      `UPDATE public.import_batch_items i SET override_requested_by = $3, override_requested_at = now(), override_requests = i.override_requests + 1,
              override_answer = NULL, override_answered_at = NULL
         FROM public.import_batches b
        WHERE i.batch_id = b.id AND b.id = $1::uuid AND i.position = $2 AND b.owner_sub <> $3 AND ${ELIGIBLE_SQL}
          AND i.override_requests < ${MAX_OVERRIDE_REQUESTS} AND (i.override_requested_at IS NULL OR i.override_answer = 'declined')
          AND EXISTS (SELECT 1 FROM public.library_private_items p WHERE p.id = i.landed_id AND p.batch_id = b.id AND p.owner_sub = b.owner_sub)
        RETURNING b.owner_sub AS owner, i.override_requests AS requests`,
      [batchId.toLowerCase(), position, admin],
    );
    if (won.length) {
      await onMade(t, { owner: won[0].owner, requests: Number(won[0].requests) });
      return { kind: "made" as const, owner: won[0].owner, requests: Number(won[0].requests) };
    }
    const there = await t.query(`SELECT 1 FROM public.import_batch_items i WHERE i.batch_id = $1::uuid AND i.position = $2`, [batchId.toLowerCase(), position]);
    return there.length ? { kind: "refused" as const } : { kind: "none" as const };
  });
}

/** The pending request's row plus whether the text is still what was stored when the file landed (rw-override-pool-fix, F4). */
export interface OverrideRow extends RescoreRow {
  content_same: boolean;
}

/** The pending request on the UPLOADER's own item, locked for the answer (the guards are the pending state: nothing else is answerable).
 *  content_same is read in the SAME statement as the text, under the same lock: md5(content) against the content_hash written when the file
 *  landed, so the text that is screened, matched and shared is the text the hash vouches for (nothing in src edits the content; a grant lets a
 *  writer do it, and then the accept is refused, not shared). */
export async function pendingOverrideRow(t: Db, sub: string, batchId: string, position: number): Promise<OverrideRow | null> {
  if (!UUID.test(batchId) || !Number.isInteger(position) || position < 1) return null;
  return (await t.query<OverrideRow>(
    `SELECT i.id::text AS item_id, i.job_id::text AS job_id, p.id::text AS private_id, p.title, p.content, p.content_type,
            (md5(p.content) IS NOT DISTINCT FROM p.content_hash) AS content_same
       FROM public.import_batches b JOIN public.import_batch_items i ON i.batch_id = b.id
       JOIN public.library_private_items p ON p.id = i.landed_id AND p.batch_id = b.id AND p.owner_sub = b.owner_sub
      WHERE b.id = $1::uuid AND b.owner_sub = $2 AND i.position = $3 AND ${ELIGIBLE_SQL}
        AND i.override_requested_at IS NOT NULL AND i.override_answer IS NULL
        FOR UPDATE OF i`,
    [batchId.toLowerCase(), sub, position],
  ))[0] ?? null;
}

/** The uploader accepted and the file is now a shared source: the item lands shared with reason code override. The score, floor, version and
 *  factors are NOT written (they stay what the scoring wrote); the answer's time and the promotion marker are. */
export async function acceptOverride(t: Db, r: RescoreRow, sourceId: string): Promise<boolean> {
  const won = (await t.query(
    `UPDATE public.import_batch_items SET decision = 'shared', reason_code = 'override', promoted_at = now(), landed_kind = 'shared', landed_id = $2::uuid,
            override_answer = 'accepted', override_answered_at = now()
      WHERE id = $1::uuid AND decision = 'kept_private' AND reason_code = 'kept_private' AND promoted_at IS NULL
        AND override_requested_at IS NOT NULL AND override_answer IS NULL RETURNING id`,
    [r.item_id, sourceId],
  )).length > 0;
  if (!won) return false;
  await t.query(`UPDATE public.library_private_items SET promoted_source_id = $2::uuid, promoted_at = now() WHERE id = $1::uuid`, [r.private_id, sourceId]);
  await t.query(`UPDATE public.import_jobs SET source_id = $2::uuid WHERE id = $1::uuid`, [r.job_id, sourceId]);
  return true;
}

/** The uploader declined: the file stays Only me, the request is answered, nothing else changes. */
export async function declineOverride(t: Db, r: RescoreRow): Promise<boolean> {
  return (await t.query(
    `UPDATE public.import_batch_items SET override_answer = 'declined', override_answered_at = now()
      WHERE id = $1::uuid AND decision = 'kept_private' AND reason_code = 'kept_private' AND promoted_at IS NULL
        AND override_requested_at IS NOT NULL AND override_answer IS NULL RETURNING id`,
    [r.item_id],
  )).length > 0;
}

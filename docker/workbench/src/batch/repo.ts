// The batch's reads and writes (rwr-import-batch-api; slot 794). Every function takes the identity seam's subject (`sub`) and
// reads or writes THAT person's rows: a batch, an item and a private Library item are the owner's, and a batch that is not the
// caller's answers exactly like one that does not exist (null; the route's 404 "no such batch").
import type { Db } from "../contracts/db.ts";
import type { Existing, PlannedItem } from "./plan.ts";
import { DECISION_TEXT, type DecisionCode, type FileFactorView } from "./file_score.ts";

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
export async function existingCopies(db: Db, sub: string, keys: string[]): Promise<Map<string, Existing>> {
  const out = new Map<string, Existing>();
  if (!keys.length) return out;
  const rows = await db.query<{ k: string; kind: "shared" | "own" | "held"; id: string }>(
    `SELECT DISTINCT ON (k) k, kind, id FROM (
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
     ) x ORDER BY k, rank, created_at`,
    [sub, keys],
  );
  for (const r of rows) out.set(r.k, { kind: r.kind, id: r.id });
  return out;
}

const JOB_LINK_SQL = `INSERT INTO public.import_jobs (status, mode, origin, owner_sub, actor_sub, actor_name, url, filename, batch_id)
  VALUES ('queued', 'add', 'workspace', $1, $2, $3, $4, $5, $6::uuid) RETURNING id::text AS id`;
export const BATCH_FILE_JOB_SQL = JOB_LINK_SQL;
export const batchJobArgs = (who: BatchWho, url: string | null, filename: string | null, batchId: string) =>
  [who.sub, who.actor, who.name, url, filename, batchId];

export async function createBatch(db: Db, who: BatchWho, kind: "links" | "files", whoSees: WhoSees): Promise<string> {
  return (await db.query<{ id: string }>(
    `INSERT INTO public.import_batches (owner_sub, actor_sub, kind, who_sees) VALUES ($1, $2, $3, $4) RETURNING id::text AS id`,
    [who.sub, who.actor, kind, whoSees],
  ))[0].id;
}

// record a link batch's plan: one job row for each job item (the job's id goes on its item)
export async function recordLinkPlan(db: Db, who: BatchWho, batchId: string, plan: PlannedItem[]): Promise<string[]> {
  const jobIds: string[] = [];
  for (const it of plan) {
    if (it.outcome === "job") {
      const jobId = (await db.query<{ id: string }>(JOB_LINK_SQL, batchJobArgs(who, it.url, null, batchId)))[0].id;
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
    can_rescore: r.decision === "kept_private" && r.reason_code === "kept_private" && r.url_key === null && !r.promoted_at && r.rescored < MAX_RESCORES,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    job_error: string | null; existing_kind: string | null; existing_id: string | null; landed_kind: string | null; landed_id: string | null;
  } & DecisionRow>(
    `SELECT i.position, i.input, i.outcome, i.reason, i.job_id::text AS job_id, j.status AS job_status, j.error AS job_error,
            i.existing_kind, i.existing_id::text AS existing_id, i.landed_kind, i.landed_id::text AS landed_id,
            i.decision, i.reason_code, i.score_value, i.score_floor, i.score_version, i.factors, i.rescored, i.promoted_at, i.url_key
       FROM public.import_batch_items i LEFT JOIN public.import_jobs j ON j.id = i.job_id
      WHERE i.batch_id = $1::uuid ORDER BY i.position`,
    [id.toLowerCase()],
  );
  return {
    ...summaryOf(head),
    items: rows.map((r) => ({
      position: r.position, input: r.input, outcome: r.outcome, reason: r.reason,
      job: r.job_id ? { id: r.job_id, status: r.job_status ?? "queued", error: r.job_error } : null,
      existing: r.existing_kind && r.existing_id ? { kind: r.existing_kind, id: r.existing_id } : null,
      landed: r.landed_kind && r.landed_id ? { kind: r.landed_kind, id: r.landed_id } : null,
      decision: decisionOf(r),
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
}
export async function runRow(db: Db, jobId: string): Promise<RunRow | null> {
  return (await db.query<RunRow>(
    `SELECT j.id::text AS job_id, j.status, j.url, j.filename, j.owner_sub, b.id::text AS batch_id, b.who_sees, i.id::text AS item_id
       FROM public.import_jobs j JOIN public.import_batch_items i ON i.job_id = j.id JOIN public.import_batches b ON b.id = i.batch_id
      WHERE j.id = $1::uuid AND j.batch_id IS NOT NULL AND b.owner_sub = j.owner_sub`,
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

export async function markLanded(db: Db, r: RunRow, kind: "shared" | "own_private", landedId: string): Promise<void> {
  await db.tx(async (t) => {
    await t.query(`UPDATE public.import_batch_items SET landed_kind = $2, landed_id = $3::uuid WHERE id = $1::uuid`, [r.item_id, kind, landedId]);
    await t.query(
      `UPDATE public.import_jobs SET status = 'done', error = NULL, source_id = CASE WHEN $2 = 'shared' THEN $3::uuid ELSE source_id END WHERE id = $1::uuid AND status <> 'cancelled'`,
      [r.job_id, kind, landedId],
    );
  });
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
  const r = await db.query<{ m: boolean }>(`SELECT public.library_text_matches_other_owner($1, md5($2), public.text_norm_hash($2)) AS m`, [owner, content]);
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

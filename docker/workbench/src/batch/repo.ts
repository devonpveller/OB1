// The batch's reads and writes (rwr-import-batch-api; slot 794). Every function takes the identity seam's subject (`sub`) and
// reads or writes THAT person's rows: a batch, an item and a private Library item are the owner's, and a batch that is not the
// caller's answers exactly like one that does not exist (null; the route's 404 "no such batch").
import type { Db } from "../contracts/db.ts";
import type { Existing, PlannedItem } from "./plan.ts";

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
export interface BatchItemView {
  position: number;
  input: string;
  outcome: "job" | "left_out" | "skipped";
  reason: string | null;
  job: { id: string; status: string; error: string | null } | null;
  existing: { kind: string; id: string } | null;
  landed: { kind: string; id: string } | null;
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
  }>(
    `SELECT i.position, i.input, i.outcome, i.reason, i.job_id::text AS job_id, j.status AS job_status, j.error AS job_error,
            i.existing_kind, i.existing_id::text AS existing_id, i.landed_kind, i.landed_id::text AS landed_id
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
    `INSERT INTO public.library_private_items (owner_sub, batch_id, url, url_key, title, content, content_type, content_hash, metadata)
     VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, md5($6), $8::jsonb) RETURNING id::text AS id`,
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

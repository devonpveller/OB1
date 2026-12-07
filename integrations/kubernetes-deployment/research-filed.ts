/**
 * research-filed.ts - rw-curator-filed. The typed 'filed' event (research_job_events, P4a +
 * docker/init-research-filed.sql), written by POST /research/persist INSIDE the filing transaction:
 * the synthesis, its sessions and sources, and the event commit together or not at all. The research
 * service reads the event to learn whether a curator call it gave up on actually filed the run.
 *
 * No imports: the module takes any client with queryObject, so the lab e2e drives the very SQL
 * persist runs.
 */
export interface FiledClient {
  queryObject<T>(sql: string, args?: unknown[]): Promise<{ rows: T[] }>;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A job id as persist accepts it: absent/blank = no event (an interactive or legacy caller), else a UUID. */
export function parseFiledJobId(raw: unknown): { jobId: string | null; error: string | null } {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return { jobId: null, error: null };
  if (typeof raw !== "string" || !UUID_RE.test(raw.trim())) return { jobId: null, error: "job_id must be a uuid" };
  return { jobId: raw.trim().toLowerCase(), error: null };
}

/**
 * Record that `jobId` was filed as `synthesisId`. Call it on the filing's transaction client, before
 * COMMIT. rw-report-isolation: an idea job's report is filed privately (research_private_reports), so
 * `synthesisId` is null and the event says `report: "private"` - never the private report's id (the
 * event is read by the research service and the job routes, not only by the idea's owner). Throws when the job does not exist (the whole filing then rolls back: an event without a
 * job, or a filing the research service cannot find, is refused). A second call for the same job
 * (a retried hand-off) updates the one event instead of adding another.
 */
export async function recordFiledEvent(
  c: FiledClient,
  f: { jobId: string; researchKey: string; synthesisId: string | null; sourcesWritten: number; threadId: string | null; sessionId: string },
): Promise<number> {
  const r = await c.queryObject<{ id: string }>(
    `INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload)
     SELECT j.id, COALESCE(j.root_job_id, j.id), 'filed', 'due_process', $2::jsonb
       FROM public.research_jobs j WHERE j.id = $1
     ON CONFLICT (job_id) WHERE type = 'filed'
     DO UPDATE SET payload = EXCLUDED.payload, created_at = now()
     RETURNING id::text AS id`,
    [f.jobId, JSON.stringify({
      synthesis_id: f.synthesisId,
      ...(f.synthesisId ? {} : { report: "private" }),
      research_key: f.researchKey,
      sources_written: f.sourcesWritten,
      thread_id: f.threadId,
      session_id: f.sessionId,
    })],
  );
  if (r.rows.length === 0) throw new Error(`filed event: research job ${f.jobId} does not exist`);
  return Number(r.rows[0].id);
}

/**
 * rw-personal-reports-private (slot 796): is this job's report PRIVATE? The database's one rule
 * (research_job_report_owner: an idea's research, or - since slot 796 - a 'personal' request's) decides; never the
 * job's text. FAIL CLOSED: a job whose tree root is a 'personal' request while the rule names no owner row (a database
 * without slot 796) is refused - its report is never filed as a shared source for want of the rule.
 */
export const REPORT_PRIVACY_SQL =
  `SELECT EXISTS (SELECT 1 FROM public.research_job_report_owner($1::uuid)) AS private_report,
          coalesce((SELECT r.request_kind = 'personal' FROM public.research_jobs j JOIN public.research_jobs r ON r.id = coalesce(j.root_job_id, j.id)
                     WHERE j.id = $1::uuid), false) AS personal`;
export class PersonalReportUnruled extends Error {}
export async function reportIsPrivate(c: FiledClient, jobId: string): Promise<boolean> {
  const row = (await c.queryObject<{ private_report: boolean; personal: boolean }>(REPORT_PRIVACY_SQL, [jobId])).rows[0];
  if (row?.private_report) return true;
  if (row?.personal) {
    throw new PersonalReportUnruled(`research job ${jobId} is a personal request but the database names no owner for its report (slot 796 not applied): not filed`);
  }
  return false;
}

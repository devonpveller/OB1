/**
 * report-privacy.ts - rw-personal-reports-private (slot 796). Is a run's report PRIVATE? The database's one rule
 * (research_job_report_owner: an idea's research, or - since slot 796 - a 'personal' request's) decides; never the
 * job's text. The persist door asks the same question (kubernetes-deployment/research-filed.ts reportIsPrivate).
 *
 * FAIL CLOSED: a job whose tree root is a 'personal' request while the rule names no owner row (a database without
 * slot 796) is refused - the filing stops before anything is written, so a personal report is never filed as a shared
 * source, its claims never into the shared claims table, for want of the rule. No job id = not a private run (an
 * interactive or legacy caller).
 *
 * No imports: the module takes any client with queryObject (the curator's pool connection; a fake in the unit test).
 */
export interface PrivacyClient {
  queryObject<T>(sql: string, args?: unknown[]): Promise<{ rows: T[] }>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REPORT_PRIVACY_SQL =
  `SELECT EXISTS (SELECT 1 FROM public.research_job_report_owner($1::uuid)) AS private_report,
          coalesce((SELECT r.request_kind = 'personal' FROM public.research_jobs j JOIN public.research_jobs r ON r.id = coalesce(j.root_job_id, j.id)
                     WHERE j.id = $1::uuid), false) AS personal`;

export class PersonalReportUnruled extends Error {}

export async function isPrivateRun(c: PrivacyClient, jobIdRaw: string | undefined): Promise<boolean> {
  const jobId = (jobIdRaw || "").trim();
  if (!UUID_RE.test(jobId)) return false; // no job: not a private run
  const row = (await c.queryObject<{ private_report: boolean; personal: boolean }>(REPORT_PRIVACY_SQL, [jobId])).rows[0];
  if (row?.private_report) return true;
  if (row?.personal) {
    throw new PersonalReportUnruled(`research job ${jobId} is a personal request but the database names no owner for its report (slot 796 not applied): not filed`);
  }
  return false;
}

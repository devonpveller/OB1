/**
 * rewrite-report.ts - THE ONE STEP that writes the report again for a finished run whose report is missing
 * (rw-report-never-empty). From the run's stored findings; no search, no fetch, nothing re-gathered.
 *
 *   WHO     the operator, with docker access on the host. It is not an HTTP endpoint: nobody else can start it, and it
 *           prints sizes and states, never the report text (a private idea's report stays private).
 *   WHERE   inside the research service's own container, which already holds the database settings and the service's
 *           own LiteLLM key (the model is reached through the gateway like every other call of the service):
 *
 *     docker exec openbrain-research deno run --allow-net --allow-env rewrite-report.ts <job-id>            # preview
 *     docker exec openbrain-research deno run --allow-net --allow-env rewrite-report.ts <job-id> --apply    # write
 *
 *   WHAT    refuses unless the run is `done`, has findings, and has no written report (a report of any length, even a
 *           bad one, is never overwritten: only an empty one, or the notice of a missing one, is replaced). The write
 *           itself carries the same condition, so a report that arrives between the check and the write is kept. It
 *           replaces the run's stored report in `research_jobs.result` (prose, rendered) and the copy the curator
 *           filed (`sources.metadata.prose_synthesis`, or the idea's private report), and leaves the findings, the
 *           claims, the sources and the credibility record exactly as they were.
 *
 * Exit status: 0 written (or previewed), 2 refused, 3 the model still wrote nothing, 1 an error.
 */
import { Pool } from "postgres";
import { createChat, ModelHealth } from "./llm.ts";
import { type ReportPatch, rewriteReport, type RewriteStore, type StoredJob } from "./report-rewrite.ts";
import { REPORT_NOTICE } from "./report-text.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;

/** Where the stored report is still empty or the notice (SQL twin of report-text.ts startsWithNotice). */
const EMPTY_OR_NOTICE = (col: string, notice: string) => `(coalesce(${col}, '') = '' OR starts_with(ltrim(${col}), ${notice}))`;

export function dbStore(pool: Pool): RewriteStore {
  return {
    async load(jobId) {
      const c = await pool.connect();
      try {
        const r = await c.queryObject<StoredJob>(
          `SELECT id::text AS id, query, status, request_kind, result, metrics FROM research_jobs WHERE id = $1::uuid`, [jobId]);
        return r.rows[0] ?? null;
      } finally { c.release(); }
    },
    async save(job, patch: ReportPatch) {
      const c = await pool.connect();
      try {
        const stamp = JSON.stringify({ prose: patch.prose, rendered: patch.rendered, report_type: patch.report_type, report_rewritten: patch.rewritten });
        const res = await c.queryObject(
          `UPDATE research_jobs SET result = result || $2::jsonb
            WHERE id = $1::uuid AND status = 'done' AND ${EMPTY_OR_NOTICE("result->>'prose'", "$3::text")} RETURNING id`,
          [job.id, stamp, REPORT_NOTICE]);
        const persist = ((job.result?.curator as Record<string, unknown> | undefined)?.persist ?? {}) as Record<string, unknown>;
        let stored = false;
        const meta = JSON.stringify({ prose_synthesis: patch.curator_prose, report_type: patch.report_type });
        if (res.rows.length && typeof persist.synthesis_id === "string" && persist.synthesis_id) {
          const s = await c.queryObject(
            `UPDATE public.sources SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb
              WHERE id = $1::uuid AND ${EMPTY_OR_NOTICE("metadata->>'prose_synthesis'", "$3::text")} RETURNING id`,
            [persist.synthesis_id, meta, REPORT_NOTICE]);
          stored = s.rows.length > 0;
        } else if (res.rows.length && persist.report === "private") {
          const s = await c.queryObject(
            `UPDATE public.research_private_reports SET metadata = metadata || $2::jsonb
              WHERE job_id = $1::uuid AND ${EMPTY_OR_NOTICE("metadata->>'prose_synthesis'", "$3::text")} RETURNING job_id`,
            [job.id, meta, REPORT_NOTICE]);
          stored = s.rows.length > 0;
        }
        return { result: res.rows.length > 0, stored_report: stored };
      } finally { c.release(); }
    },
  };
}

async function main(): Promise<number> {
  const args = Deno.args.filter((a) => !a.startsWith("--"));
  const apply = Deno.args.includes("--apply");
  const jobId = args[0] ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) {
    console.error("usage: rewrite-report.ts <job-id (full uuid)> [--apply]");
    return 1;
  }
  const pool = new Pool({ hostname: env("DB_HOST", "openbrain-db"), port: parseInt(env("DB_PORT", "5432"), 10), database: env("DB_NAME", "openbrain"),
    user: env("DB_USER", "postgres"), password: env("DB_PASSWORD") }, 2, true);
  const MIN = 60_000;
  const llm = createChat({
    base: env("CHAT_API_BASE", "http://llama-cpp:8080/v1").replace(/\/+$/, ""), apiKey: env("CHAT_API_KEY", "not-needed"), model: env("CHAT_MODEL", "local-large"),
    nothinkSuffix: env("NOTHINK_SUFFIX", ":nothink"), retryBudgetMs: 25 * MIN, downBudgetMs: 3 * MIN, fetchTimeoutMs: 45 * MIN, probeTimeoutMs: MIN, health: new ModelHealth(),
  });
  try {
    const out = await rewriteReport(jobId, { store: dbStore(pool), chat: (s, u, o) => llm.chat(s, u, o ?? {}) }, { apply });
    console.log(JSON.stringify({ job: jobId, apply, ...out, ...(out.state === "still_missing" ? { trace: { reason: out.trace.reason, finish: out.trace.finish, tries: out.trace.tries.length } } : {}) }));
    return out.state === "refused" ? 2 : out.state === "still_missing" ? 3 : 0;
  } catch (e) {
    console.error(`rewrite-report: ${(e as Error).message}`);
    return 1;
  } finally { await pool.end(); }
}

if (import.meta.main) Deno.exit(await main());

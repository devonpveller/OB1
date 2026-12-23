/**
 * One start, one job (rw-research-text-check). A caller that may not have seen the answer to a start sends it again with the
 * same `request_ref` (a hash it makes for that start: the person, the place and the words); the first one's job is answered and
 * nothing new is written. The reference lives in research_jobs.options, so there is no migration, and it is optional: without it
 * a start is served exactly as before.
 */
import type { Q } from "./tree.ts";

const REF = /^[0-9a-f]{32,64}$/;
export function requestRef(body: Record<string, unknown>): string | null {
  const v = body.request_ref;
  return typeof v === "string" && REF.test(v) ? v : null;
}

/** Inside the caller's transaction: waits for a twin that is being written, then looks for it. */
export async function startedBefore(c: Q, caller: string, ref: string): Promise<{ id: string; status: string } | null> {
  await c.queryObject(`SELECT pg_advisory_xact_lock(hashtextextended('research-start:' || $1, 0))`, [ref]);
  const r = await c.queryObject<{ id: string; status: string }>(
    `SELECT id::text AS id, status FROM public.research_jobs
      WHERE caller = $1 AND options ->> 'request_ref' = $2 AND created_at > now() - interval '7 days' ORDER BY created_at LIMIT 1`, [caller, ref]);
  const row = r.rows[0];
  return row ? { id: row.id, status: row.status } : null;
}

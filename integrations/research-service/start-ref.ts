/**
 * One research, one job (rw-research-text-check). A caller that may not have seen the answer to a start sends it again with the
 * same `request_ref` (a hash it makes of WHAT is started: the person, the place and the words); the run that is there is answered
 * and nothing new is written. A run "is there" while it waits or works, and for ONCE_FOR_S after its start when it ended well. One
 * that failed or was stopped is not: asking again is then how it is repeated. The same words can be researched again on purpose
 * once the first run has ended and that time is over. The reference lives in research_jobs.options, so there is no migration, and it is optional: without it
 * a start is served exactly as before.
 */
import type { Q } from "./tree.ts";

/** Counted from the run's start (created_at). The answers name it in seconds, so that a page can say a time and not a rule. */
export const ONCE_FOR_S = 900;
/** ... and from when the same words start a new run (SQL, whole seconds from now; for a run that has ended well). */
export const AGAIN_IN_S = (j: string) => `greatest(0, ceil(extract(epoch FROM ${j}.created_at + interval '${ONCE_FOR_S} seconds' - now())))::int`;
/** Is job `j` a run that a repeated request is answered with? (SQL) */
export const IS_THERE = (j: string) => `(${j}.status IN ('queued', 'running') OR (${j}.status = 'done' AND ${j}.created_at > now() - interval '${ONCE_FOR_S} seconds'))`;

const REF = /^[0-9a-f]{32,64}$/;
export function requestRef(body: Record<string, unknown>): string | null {
  const v = body.request_ref;
  return typeof v === "string" && REF.test(v) ? v : null;
}

/** Inside the caller's transaction: waits for a twin that is being written, then looks for it. */
export async function startedBefore(c: Q, caller: string, ref: string): Promise<{ id: string; status: string; again_in_s: number } | null> {
  await c.queryObject(`SELECT pg_advisory_xact_lock(hashtextextended('research-start:' || $1, 0))`, [ref]);
  const r = await c.queryObject<{ id: string; status: string; again_in_s: number }>(
    `SELECT j.id::text AS id, j.status, ${AGAIN_IN_S("j")} AS again_in_s FROM public.research_jobs j
      WHERE j.caller = $1 AND j.options ->> 'request_ref' = $2 AND ${IS_THERE("j")} ORDER BY j.created_at DESC LIMIT 1`, [caller, ref]);
  const row = r.rows[0];
  return row ? { id: row.id, status: row.status, again_in_s: row.again_in_s } : null;
}

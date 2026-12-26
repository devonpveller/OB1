// What a start's answer means (rw-research-text-check). The research service said yes, said no, or gave no clear answer - and
// then the run may exist. Asking for the same research again is answered with the run that is there (research-service/start-ref.ts:
// while it waits or works, or `once_for_s` from its start); its answers say so, and an older service says nothing.
import { DbTimeoutError } from "../db/errors.ts";
export class StartUnknown extends Error {
  constructor() { super("no clear answer to the start"); }
  readonly status = 502 as const;
  get body() { return { error: this.message, code: "start_unknown" }; }
}
export class StartRefused extends Error {
  readonly status = 502 as const;
  get body() { return { error: "the research service refused the start; nothing was started", code: "start_refused" }; }
}

/** The research service took the job, and then a write of the workbench failed: known to have started, not known here. The same
 *  request again gets the same job and does the write. */
export class StartNotNoted extends Error {
  constructor(readonly onceForS: number | null) { super("the research started, but the workbench could not note it"); }
  readonly status = 502 as const;
  get body() { return { error: this.message, code: "start_not_noted", ...(this.onceForS ? { once_for_s: this.onceForS } : {}) }; }
}
/** In the body of a refusal that came before anything was sent: the page may then say that nothing started. A bare 5xx may not be. */
export const NOT_STARTED = { code: "not_started" };
export type StartAnswer = StartUnknown | StartRefused | StartNotNoted;
export const isStartAnswer = (e: unknown): e is StartAnswer => e instanceof StartUnknown || e instanceof StartRefused || e instanceof StartNotNoted;
/** The run that was there already: still going, or ended a short while ago. */
export type Repeated = "running" | "done";
/** What an accepted start says besides its job: that run was there already; `again_in_s`, from when the
 *  same research would start anew; `once_for_s`, that this service keeps the reference, and for how long. */
export type Accepted = { job_id: string; repeated?: Repeated; again_in_s?: number; once_for_s?: number };
const seconds = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 86_400 ? v as number : null);
export const acceptedOf = (j: Record<string, unknown>): Omit<Accepted, "job_id"> => {
  const again = seconds(j.again_in_s), once = seconds(j.once_for_s);
  return {
    ...(j.repeated === true ? j.status === "done" ? { repeated: "done" as const, ...(again !== null ? { again_in_s: again } : {}) } : { repeated: "running" as const } : {}),
    ...(once ? { once_for_s: once } : {}),
  };
};

/** A write that must follow an accepted start: once more when it fails. */
export async function twice<T>(work: () => Promise<T>): Promise<T> {
  // rw-db-query-timeout: a statement the database did not answer (DbTimeoutError: held, outcome unknown) is not sent again. A LOST CONNECTION (a database restart) is: the first
  // send never reached it and the second recovers (review 1, test 5 D1). Safe because every caller's write is the same when done again: documents/refinery.ts queueResearch
  // (INSERT research_prompts ... ON CONFLICT (job_id) DO NOTHING; UPDATE research_jobs SET refinery_id ... WHERE refinery_id IS NULL) and contracts/repo/gaps.ts researchGaps
  // (UPDATE document_gaps SET job_id ... WHERE ... AND job_id IS NULL).
  try { return await work(); } catch (e) { if (e instanceof DbTimeoutError) throw e; return await work(); }
}

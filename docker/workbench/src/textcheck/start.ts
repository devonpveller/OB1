// What a start's answer means (rw-research-text-check). The research service said yes, said no, or gave no clear answer - and
// then the run may exist. The page may promise that pressing again starts nothing twice only while the service in use keeps the
// start's reference (integrations/research-service/start-ref.ts) and only for as long as it does: `once_for_s` in its /health and its
// answers, counted from the start. A service that does not say it is not promised for.
export class StartUnknown extends Error {
  constructor(readonly onceForS: number | null) { super("no clear answer to the start"); }
  readonly status = 502 as const;
  get body() { return { error: this.message, code: "start_unknown", ...(this.onceForS ? { once_for_s: this.onceForS } : {}) }; }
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
  try { return await work(); } catch { return await work(); }
}

export async function startsOnce(base: string): Promise<number | null> {
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
    return seconds((await r.json())?.once_for_s) || null;
  } catch { return null; }
}
/** For a start that threw, timed out or was answered with a server error. */
export const unknownStart = async (base: string) => new StartUnknown(await startsOnce(base));

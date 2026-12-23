// What a start's answer means (rw-research-text-check). The research service said yes, said no, or gave no clear answer - and
// then the run may exist. The page may promise "the same text starts only once" only while the service in use keeps the start's
// reference (integrations/research-service/start-ref.ts); it says so in its /health, and a service that does not is not promised for.
export class StartUnknown extends Error {
  constructor(readonly once: boolean) { super("no clear answer to the start"); }
  readonly status = 502 as const;
  get body() { return { error: this.message, code: "start_unknown", ...(this.once ? { once: true } : {}) }; }
}
export class StartRefused extends Error {
  readonly status = 502 as const;
  get body() { return { error: "the research service refused the start; nothing was started", code: "start_refused" }; }
}

/** The research service took the job, and then a write of the workbench failed: known to have started, not known here. The same
 *  request again gets the same job and does the write. */
export class StartNotNoted extends Error {
  constructor(readonly once: boolean) { super("the research started, but the workbench could not note it"); }
  readonly status = 502 as const;
  get body() { return { error: this.message, code: "start_not_noted", ...(this.once ? { once: true } : {}) }; }
}
/** In the body of a refusal that came before anything was sent: the page may then say that nothing started. A bare 5xx may not be. */
export const NOT_STARTED = { code: "not_started" };
export type StartAnswer = StartUnknown | StartRefused | StartNotNoted;
export const isStartAnswer = (e: unknown): e is StartAnswer => e instanceof StartUnknown || e instanceof StartRefused || e instanceof StartNotNoted;
/** The run that was there already: still going, or ended a short while ago. */
export type Repeated = "running" | "done";
/** What an accepted start says besides its job: that run was there already; and `once`, that this service keeps the reference. */
export type Accepted = { job_id: string; repeated?: Repeated; once?: true };
export const acceptedOf = (j: Record<string, unknown>): { repeated?: Repeated; once?: true } => ({
  ...(j.repeated === true ? { repeated: j.status === "done" ? "done" as const : "running" as const } : {}), ...(j.starts_once === true ? { once: true as const } : {}),
});

/** A write that must follow an accepted start: once more when it fails. */
export async function twice<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch { return await work(); }
}

export async function startsOnce(base: string): Promise<boolean> {
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
    return (await r.json())?.starts_once === true;
  } catch { return false; }
}
/** For a start that threw, timed out or was answered with a server error. */
export const unknownStart = async (base: string) => new StartUnknown(await startsOnce(base));

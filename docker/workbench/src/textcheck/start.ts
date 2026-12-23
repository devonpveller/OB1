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

export async function startsOnce(base: string): Promise<boolean> {
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
    return (await r.json())?.starts_once === true;
  } catch { return false; }
}
/** For a start that threw, timed out or was answered with a server error. */
export const unknownStart = async (base: string) => new StartUnknown(await startsOnce(base));

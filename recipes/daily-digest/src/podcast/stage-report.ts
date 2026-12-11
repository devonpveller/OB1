/**
 * Which step a render is on (research-workbench-redesign rwr-pod-progress-api, slot 809). The render service tells the request's own
 * row three things as it goes - the stage ('script' | 'voices' | 'mixing'), how far through it (0..1), when it began - and, when it
 * finishes, how long each stage took (the basis of the workbench's "ready in about N min"). It reports numbers and stage names only:
 * never a title, a turn, a path or an error text, so nothing private leaves the render through this door.
 *
 * Best-effort by design: a report that cannot be written (a database that has not got slot 809 yet, a refused write) is dropped, the
 * reporter stops trying for this request, and the render goes on. A render never fails, waits or changes its output for a report.
 * Writes are chained so they land in order, and progress inside a stage is throttled (MIN_GAP_MS) so a long script is not a PATCH per turn.
 */
export type StageKey = "script" | "voices" | "mixing";

export interface StageReport {
  /** the render has begun this stage (closes the one before it) */
  enter(stage: StageKey): void;
  /** how far through the current stage, 0..1 */
  progress(fraction: number): void;
}

export interface RequestPatcher {
  updateRequest(id: string, patch: Record<string, unknown>): Promise<void>;
}

export const MIN_GAP_MS = 1500;

export class RequestStageReport implements StageReport {
  readonly #store: RequestPatcher;
  readonly #id: string;
  readonly #now: () => number;
  readonly #log: (m: string) => void;
  readonly #durations: Record<string, number> = {};
  #current: StageKey | null = null;
  #startedAt = 0;
  #sent = -1;
  #sentAt = 0;
  #dead = false;
  #chain: Promise<void> = Promise.resolve();

  constructor(store: RequestPatcher, requestId: string, o: { now?: () => number; log?: (m: string) => void } = {}) {
    this.#store = store;
    this.#id = requestId;
    this.#now = o.now ?? Date.now;
    this.#log = o.log ?? (() => {});
  }

  #send(patch: Record<string, unknown>): void {
    if (this.#dead) return;
    this.#chain = this.#chain.then(async () => {
      if (this.#dead) return;
      try {
        await this.#store.updateRequest(this.#id, patch);
      } catch (e) {
        this.#dead = true; // the status only; never the body (it can echo what was sent)
        const status = /: (\d{3}) /.exec(String((e as Error)?.message ?? ""))?.[1];
        this.#log(`[podcast-render] progress reports stopped for this request${status ? ` (${status})` : ""}`);
      }
    });
  }

  #close(): void {
    if (this.#current) this.#durations[this.#current] = Math.max(0, Math.round(this.#now() - this.#startedAt));
  }

  /** A render begins: whatever an earlier attempt left on the row goes first (the row may still say 'mixing'), then the script stage. */
  start(): void {
    this.#send({ stage: null, stage_progress: null, stage_started_at: null, stage_durations: {} });
    this.enter("script");
  }

  enter(stage: StageKey): void {
    this.#close();
    this.#current = stage;
    this.#startedAt = this.#now();
    this.#sent = 0;
    this.#sentAt = this.#startedAt;
    this.#send({ stage, stage_progress: 0, stage_started_at: new Date(this.#startedAt).toISOString() });
  }

  progress(fraction: number): void {
    if (!this.#current || !Number.isFinite(fraction)) return;
    const f = Math.min(1, Math.max(0, fraction));
    const at = this.#now();
    if (f <= this.#sent || (f < 1 && at - this.#sentAt < MIN_GAP_MS)) return;
    this.#sent = f;
    this.#sentAt = at;
    this.#send({ stage_progress: f });
  }

  /** The render is done: close the last stage, write the stage times, wait for every report to land. Never throws. */
  async finish(): Promise<void> {
    this.#close();
    this.#current = null;
    this.#send({ stage_durations: { ...this.#durations } });
    await this.#chain;
  }

  durations(): Record<string, number> {
    return { ...this.#durations };
  }
}

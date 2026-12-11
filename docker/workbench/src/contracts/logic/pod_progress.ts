// rwr-pod-progress-api: the pure side of "which step is this episode on and when will it be ready" - no database, no network.
// repo/podcasts.ts reads the request rows (slot 809's stage columns) and the requester's own past stage durations and calls these.
//
// Three rules:
//  1. A stage is NEVER passed through as the service wrote it. The three stages the app knows are mapped to fixed sentences;
//     anything else (a newer service, a bad write, text) becomes one generic line with no step number.
//  2. "Ready in about N min" has a basis or it is absent: the requester's own median of past stage durations for the stages
//     still to run (at least MIN_SAMPLES renders each). No basis, a stage already past its median, or nothing left = no value;
//     never 0, never a guess.
//  3. The kind line names only what the CALLER can open now: the caller passes the title of the thing, found by the owner-checked
//     resolver, or null. Null (another user's, deleted, not resolvable) is the neutral line. The title recorded on the request row
//     is never used for it.
import { labelOf } from "./episode_inputs.ts";

export const STAGES = [
  { key: "script", step: 1, label: "Writing the script - step 1 of 3" },
  { key: "voices", step: 2, label: "Recording voices - step 2 of 3" },
  { key: "mixing", step: 3, label: "Mixing the audio - step 3 of 3" },
] as const;
export const STAGE_COUNT = STAGES.length;
/** what an unknown stage reads as: no step, so no progress either */
export const GENERIC_STAGE = "Working on it";
/** past renders (the requester's own, done) a median needs before it may be shown */
export const MIN_SAMPLES = 3;

export interface StageView {
  stage: string | null;
  stage_step: number | null;
  stage_of: number | null;
  progress: number | null;
  ready_in_min: number | null;
}

export const NO_STAGE: StageView = { stage: null, stage_step: null, stage_of: null, progress: null, ready_in_min: null };

export interface StageRow {
  state?: unknown;
  stage?: unknown;
  stage_progress?: unknown;
  stage_started_at?: unknown;
}

/** Per stage key: how many past done renders of the requester's and their median duration in ms. */
export type Medians = Partial<Record<(typeof STAGES)[number]["key"], { n: number; median_ms: number }>>;

const timeMs = (v: unknown): number | null => {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

export function stageView(row: StageRow, medians: Medians, nowMs: number): StageView {
  // only a request that is being rendered has a stage: a queued one has none (not "stage 0"), a finished one is not in progress
  if (row.state !== "rendering") return NO_STAGE;
  const known = STAGES.find((s) => s.key === row.stage);
  if (!known) {
    // rendering, no stage reported yet (the service has not said), or a stage this app does not know: one safe line, no number
    return row.stage == null ? NO_STAGE : { ...NO_STAGE, stage: GENERIC_STAGE };
  }
  const within = clamp01(num(row.stage_progress) ?? 0);
  const progress = Math.round(((known.step - 1 + within) / STAGE_COUNT) * 1000) / 1000;
  return {
    stage: known.label, stage_step: known.step, stage_of: STAGE_COUNT, progress,
    ready_in_min: readyInMin(known.key, timeMs(row.stage_started_at), medians, nowMs),
  };
}

/** Whole minutes (at least 1) until the render is done, or null when there is no basis for one. */
export function readyInMin(current: string, stageStartedMs: number | null, medians: Medians, nowMs: number): number | null {
  const at = STAGES.findIndex((s) => s.key === current);
  if (at < 0 || stageStartedMs === null) return null;
  let left = 0;
  for (let i = at; i < STAGES.length; i++) {
    const m = medians[STAGES[i].key];
    if (!m || m.n < MIN_SAMPLES || !(m.median_ms > 0)) return null;
    left += i === at ? m.median_ms - Math.max(0, nowMs - stageStartedMs) : m.median_ms;
  }
  if (!(left > 0)) return null; // already past what it usually takes: no estimate, never 0
  return Math.max(1, Math.ceil(left / 60000));
}

/** The line that says what an in-progress request is. `title` is the caller's own thing found now, or null. */
export function kindLine(input: unknown, title: string | null): string {
  const i = input as { radio?: { name?: unknown }; source?: unknown } | null;
  // a radio's weekly episode (a standing series of the caller's own; the series writes its name on the request it makes)
  if (i && typeof i === "object" && i.radio && typeof i.radio.name === "string" && i.radio.name.trim()) {
    return `Radio '${labelOf(i.radio.name)}', this week's episode`;
  }
  if (i && typeof i === "object" && i.source && title && title.trim()) return `New episode for '${labelOf(title)}'`;
  return "New episode";
}

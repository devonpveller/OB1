// rwr-pod-failed: the pure side of "what happened to my failed episode, can I fix it, what happens next" - no database, no network.
// A failed request's stored `error` is the renderer's own text (render-service.ts writes String(e) or, for a personal input, a class
// line). It is NEVER returned as written: it is read here only to choose one of three classes by a WHOLE-LINE shape, so a lookalike
// (a longer line, a service's body with the words inside it) is a server failure. The view carries the class, whether the person can
// fix it, which fix, the step it stopped at, and one fixed sentence for what happens next; none of it is the stored text.
import { STAGES } from "./pod_progress.ts";

export type FailureClass = "team" | "team_gone" | "sections" | "server";
export type FailureFix = "cast" | "fewer-sections";
export interface FailureView {
  class: FailureClass;
  fixable: boolean;
  fix: FailureFix | null;
  step: 1 | 2 | 3 | null;
  next: string;
}

/** The sentence for "What happens next", per class: fixed text. The app words the same classes itself (its sentences are literals). */
export const FAILURE_NEXT: Record<FailureClass, string> = {
  team: "Nothing happens until you check that the team has the presenters the script names. Then Retry queues it again.",
  // a request keeps the team it was made with and nothing can change it: Retry would fail the same way
  team_gone: "Retry would fail the same way, because a request keeps its team. Make the episode again with one of your teams.",
  sections: "Nothing happens until you choose fewer sections. Then make the episode again.",
  server: "Nothing is retried on its own yet. Retry queues it again; if it fails again, tell an administrator.",
};

const ID = String.raw`[^\s"]{1,80}`;
const TEAM_GONE = [new RegExp(`^Error: team ${ID} is not the requester's$`)];
const TEAM = [
  new RegExp(String.raw`^Error: presenter ${ID} is not in team "[^"\n]{1,200}"$`),
  new RegExp(String.raw`^Error: the script has [A-Z0-9 ]{1,40} but team "[^"\n]{1,200}" has \d{1,3} presenter\(s\)$`),
];
const SECTIONS = [/^Error: too many sections( \(\d{1,5} of at most \d{1,5}\))?$/];

export interface FailureRow {
  state?: unknown;
  error?: unknown;
  stage?: unknown;
}

const stepOf = (stage: unknown): 1 | 2 | 3 | null => {
  const s = STAGES.find((x) => x.key === stage);
  return s ? (s.step as 1 | 2 | 3) : null;
};

export function failureView(row: FailureRow): FailureView | null {
  if (row.state !== "failed") return null;
  const line = typeof row.error === "string" ? row.error : "";
  const step = stepOf(row.stage);
  if (TEAM_GONE.some((re) => re.test(line))) return { class: "team_gone", fixable: false, fix: null, step, next: FAILURE_NEXT.team_gone };
  if (TEAM.some((re) => re.test(line))) return { class: "team", fixable: true, fix: "cast", step, next: FAILURE_NEXT.team };
  if (SECTIONS.some((re) => re.test(line))) return { class: "sections", fixable: true, fix: "fewer-sections", step, next: FAILURE_NEXT.sections };
  return { class: "server", fixable: false, fix: null, step, next: FAILURE_NEXT.server };
}

/**
 * report-text.ts - a finished research always ends with a readable report, or says at the top that it could not
 * be written (rw-report-never-empty). The rule it is built on, so that "never worse than the base" follows from the
 * structure and not from a list of cases:
 *
 *   1. ERRORS ARE THE BASE'S BUSINESS. The first answer of a step is the call the base made, made the same way. If it is an
 *      error (500, 503, 429, 400, 401, too long, a cut stream, an outage, a time-out) it leaves here untouched: no try of ours.
 *   2. A RETRY IS A PURE EXTRA. Only when the first answer is EMPTY (no word a reader could see: llm.ts hasReadableText) does
 *      this module ask again, at most twice more, the last time with the ":nothink" alias, which on this gateway's model
 *      (since 2026-12-21) is the LOWEST reasoning effort (`reasoning_effort: low`), not none (inference/README.md). Whatever
 *      happens in a retry - an error, an outage, too slow, not enough time - ends the retries and returns the outcome that
 *      was held when the first answer came back empty. Only a person's stop (JobCancelled / AbortError) goes through.
 *   3. THE RETRIES ARE BOUNDED: one clock per STEP for its retries (REPORT_RETRY_BUDGET_MS, 15 minutes; a run has three such steps at
 *      most, so at most 45 minutes in all) and each is held to what is left; a retry starts only if a try as long as the first fits.
 *      The caller decides whether retries are allowed at all (`extra`): the service gives none to a caller that set a deadline of
 *      its own. An outage a retry meets is told to nobody (no latch, no pause): the next ordinary call finds out by itself.
 *
 * Pure of I/O: the model arrives as `ask`, the clock as `now`.
 */
import { hasReadableText, isEmptyAnswerError, type EmptyReason } from "./llm.ts";
import { withoutPromptSpans } from "./prompt-private.ts";

/** The first line of a report that could not be written. One sentence, plain words, in the same place everywhere. */
export const REPORT_NOTICE = "**The readable report could not be written. The findings follow.**";

/** At most this many tries in all: the first, and two more. */
export const REPORT_MAX_TRIES = 3;
/** The retries of ONE step together may not run longer than this (ms) unless the env says otherwise (three steps at most: 45 minutes in all). */
export const REPORT_RETRY_BUDGET_MS = 900_000;

/** `gateway_error`: the call ended in an error: a retry met one, or the FIRST answer of the report did (the base swallows that and ends the run without a report: the notice says so). */
export type MissingReason = EmptyReason | "gateway_error";

export interface TryRecord {
  n: number; // 1 = the first, as it always was
  nothink: boolean; // asked at the lowest reasoning effort
  outcome: "text" | "empty" | "error";
  reason?: MissingReason;
  finish?: string | null; // the stop reason the gateway gave, when it gave one
  chars: number;
  ms: number;
}

export interface ReportTrace {
  /** `written_after_retry`: the text came on a later try. `missing`: it did not. `rewritten`: it did not, and the operator's rewrite step has since written it. */
  state: "written_after_retry" | "missing" | "rewritten";
  reason: MissingReason | null; // the reason of the LAST empty answer or error
  stopped: "no_time_left" | null; // why no further try was made, when the tries were cut short by the clock
  finish: string | null;
  tries: TryRecord[];
  findings_chars: number;
  added_ms: number; // how long the tries after the first took
}

export interface AskOpts { nothink?: boolean; timeoutMs?: number; extra?: true }
export type Ask = (o?: AskOpts) => Promise<string>;

/** Only a person's stop (and the deadline abort that is one) goes through a retry. */
const isStop = (e: unknown) => ["JobCancelled", "AbortError"].includes((e as { name?: string })?.name ?? "");

export async function askWithExtraTries(
  ask: Ask, o: { extra: boolean; findingsChars: number; budgetMs?: number; now?: () => number },
): Promise<{ text: string; trace: ReportTrace | null }> {
  const now = o.now ?? Date.now;
  // 1. the base's own call, made the base's way: no options. An error leaves here as it is.
  const t0 = now();
  let reason: MissingReason = "no_text";
  let finish: string | null = null;
  try {
    const first = await ask();
    if (hasReadableText(first)) return { text: first.trim(), trace: null };
  } catch (e) {
    if (!isEmptyAnswerError(e)) throw e;
    reason = e.reason; finish = e.finish;
  }
  // 2. EMPTY. The outcome the base would have had is held; everything below is an extra that can only improve it.
  const t1 = now();
  const ms1 = Math.max(1, t1 - t0);
  const tries: TryRecord[] = [{ n: 1, nothink: false, outcome: "empty", reason, finish, chars: 0, ms: ms1 }];
  let stopped: "no_time_left" | null = null;
  const budget = o.budgetMs ?? REPORT_RETRY_BUDGET_MS;
  const trace = (state: ReportTrace["state"]): ReportTrace => ({
    state, reason, stopped, finish, tries, findings_chars: o.findingsChars, added_ms: tries.slice(1).reduce((s, t) => s + t.ms, 0),
  });
  for (let n = 2; o.extra && n <= REPORT_MAX_TRIES; n++) {
    const left = budget - (now() - t1);
    if (ms1 > left) { stopped = "no_time_left"; break; }
    const t = now();
    try {
      const text = await ask({ extra: true, ...(n === REPORT_MAX_TRIES ? { nothink: true } : {}), timeoutMs: left });
      if (hasReadableText(text)) {
        tries.push({ n, nothink: n === REPORT_MAX_TRIES, outcome: "text", chars: text.trim().length, ms: now() - t });
        return { text: text.trim(), trace: trace("written_after_retry") };
      }
      reason = "no_text"; finish = null;
      tries.push({ n, nothink: n === REPORT_MAX_TRIES, outcome: "empty", reason, finish, chars: 0, ms: now() - t });
    } catch (e) {
      if (isStop(e)) throw e;
      const empty = isEmptyAnswerError(e);
      reason = empty ? e.reason : "gateway_error"; finish = empty ? e.finish : null;
      tries.push({ n, nothink: n === REPORT_MAX_TRIES, outcome: empty ? "empty" : "error", reason, finish, chars: 0, ms: now() - t });
      if (!empty) break; // any error ends the retries
    }
  }
  return { text: "", trace: trace("missing") };
}

/** The main findings step got no text after its tries: a run without any findings is not a finished research. It ends `error`;
 *  `stored` says truly what the run did keep. */
export class NoFindingsError extends Error {
  readonly code = "no_findings";
  constructor(readonly what: string, readonly trace: ReportTrace, stored: string) {
    super(`the model wrote no text for ${what} after ${trace.tries.length} ${trace.tries.length === 1 ? "try" : "tries"} (${trace.reason}${trace.finish ? `, stop reason ${trace.finish}` : ""}); ${stored}`);
    this.name = "NoFindingsError";
  }
}

/** The text of a report that could not be written: the notice, then the findings, whole. */
export function reportMissingText(synthesis: string): string {
  return `${REPORT_NOTICE}\n\n${synthesis}`;
}

/** The text a FILED copy carries: the question's own words withheld from the report, the notice (which is not the question's text, so a short
 *  question such as "report" must not blank a word of it) put back untouched at the top. One function: the filing, the re-stated footer and the rewrite use it. */
export function withheldCopy(prose: string, question: string): string {
  if (!startsWithNotice(prose)) return withoutPromptSpans(prose, question);
  const rest = prose.trimStart().slice(REPORT_NOTICE.length);
  return REPORT_NOTICE + withoutPromptSpans(rest, question);
}

/** The chat message for a run that ended in error. One sentence about what was kept, and it is true: a run without findings keeps its pages. */
export function failedMessage(jobId: string, failure: string, noFindings: boolean): string {
  return [
    "",
    "",
    "> \u26a0 Deep research job `" + jobId + "` FAILED: " + failure,
    ">",
    "> " + (noFindings ? "" : "Nothing was grounded and nothing was stored. ") + "Do NOT answer the question from " +
      "your own knowledge or other web/fetch tools \u2014 say the research failed and " +
      "offer to re-run it.",
  ].join("\n");
}

/** Does a stored report text begin with the notice? (the rewrite step may replace exactly these, and a missing one) */
export function startsWithNotice(prose: unknown): boolean {
  return typeof prose === "string" && prose.trimStart().startsWith(REPORT_NOTICE);
}

/** What the service counts for /health: runs that ended without a written report, runs that needed a retry, runs that ended for lack of findings. */
export class ReportStats {
  #missing = 0;
  #retried = 0;
  #by: Record<string, number> = {};
  #last: string | null = null;
  #findings = 0;
  #findingsBy: Record<string, number> = {};
  constructor(private readonly now: () => number = Date.now) {}
  noteFindings(e: NoFindingsError): void {
    this.#findings++;
    this.#findingsBy[e.trace.reason ?? "no_text"] = (this.#findingsBy[e.trace.reason ?? "no_text"] ?? 0) + 1;
  }
  note(t: ReportTrace | null | undefined): void {
    if (!t) return;
    if (t.state === "missing") {
      this.#missing++;
      this.#by[t.reason ?? "no_text"] = (this.#by[t.reason ?? "no_text"] ?? 0) + 1;
      this.#last = new Date(this.now()).toISOString();
    } else this.#retried++;
  }
  snapshot() {
    return { without_report: this.#missing, written_after_retry: this.#retried, by_reason: { ...this.#by }, last_without_report: this.#last,
      findings_missing: this.#findings, findings_missing_by_reason: { ...this.#findingsBy } };
  }
}

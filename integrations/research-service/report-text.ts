/**
 * report-text.ts - a finished research always ends with a readable report, or says at the top that it could not
 * be written (rw-report-never-empty, 2026-12-24).
 *
 * The fault: on 2026-12-23 a run ended `done` / `complete` with findings of 10,800 characters and a report of 0,
 * because llm.ts took a missing answer as "" and harness.ts, the step that writes the report, asked once and
 * said nothing about the empty text. The reader got the raw grounded lines and their sources as if that were the
 * report.
 *
 * The rule here:
 *   - the report step asks at most THREE times: the first as it always was, then at most two more. The last try
 *     asks with the ":nothink" alias, which on this gateway's model (since 2026-12-21) is the LOWEST reasoning
 *     effort (`reasoning_effort: low`), not none: its reasoning cannot be switched off (inference/README.md,
 *     llama-swap.config.yaml entry qwen36-27b), and the plain id runs at the model's default, `xhigh`. No other
 *     switch for it is documented (LiteLLM drops unknown request parameters), so none is used.
 *   - every try gets the WHOLE findings. Nothing is shortened. When the input is too long for the model, a
 *     retry can only fail again, so the step does not retry and says why in the record.
 *   - the retries are bounded in time (see writeWithRetries): each is at most as long as the first try was, the
 *     total retry time stays under a budget, and none starts unless the caller's own deadline leaves room for it
 *     AND for what comes after the report (the fidelity and grounding checks, the hand-over to the curator): that
 *     reserve is kept back, and the retry's request is held to what is left after it.
 *   - ONLY an empty answer is a case for this module on the findings steps: an error of the call (a 500, a 400,
 *     a 401, an input too long) is raised exactly as before the change. A run never ends worse than on the base.
 *   - when no text comes, the run still finishes with its findings, and the report text is the NOTICE below, then
 *     the findings. The same string reaches Open Brain's stored report, the chat message and the workbench.
 *   - an answer with text at the first try is returned untouched and nothing about the retries is recorded.
 *
 * Pure of I/O: the model arrives as `chat`, the clock as `now`, so every case runs against a stand-in.
 */
import { hasReadableText, isEmptyAnswerError, isModelDownError, type EmptyReason } from "./llm.ts";

/** The first line of a report that could not be written. One sentence, plain words, in the same place everywhere. */
export const REPORT_NOTICE = "**The readable report could not be written. The findings follow.**";

/** At most this many tries in all: the first, and two more. */
export const REPORT_MAX_TRIES = 3;
/** The retries together may not run longer than this (ms) unless the env says otherwise. */
export const REPORT_RETRY_BUDGET_MS = 900_000;
/** Kept back from the caller's deadline for what comes AFTER the report: the fidelity and grounding checks, the hand-over
 *  to the curator, the credibility records. The larger of this and the first try's own duration is kept (the checks are
 *  model calls of the same kind on the same text, so one report call is a safe proxy for them together). */
export const REPORT_RESERVE_MS = 180_000;

export type MissingReason = EmptyReason | "gateway_error" | "input_too_long";

export interface TryRecord {
  /** 1 = the first, as it always was */
  n: number;
  /** asked without reasoning */
  nothink: boolean;
  outcome: "text" | "empty" | "error";
  /** why it was empty or failed */
  reason?: MissingReason;
  /** the stop reason the gateway gave, when it gave one */
  finish?: string | null;
  /** characters of text that came back */
  chars: number;
  ms: number;
}

export interface ReportTrace {
  /** `written_after_retry`: the text came on a later try. `missing`: it did not. `rewritten`: it did not, and the operator's
   *  rewrite step has since written it (rewrite-report.ts). */
  state: "written_after_retry" | "missing" | "rewritten";
  /** the reason of the LAST failed try (never replaced by why a further try was not made: see `stopped`) */
  reason: MissingReason | null;
  /** why no further try was made, when the tries were cut short: the time (retry budget, caller's deadline less the reserve) */
  stopped: "no_time_left" | null;
  /** the stop reason of the last empty answer */
  finish: string | null;
  tries: TryRecord[];
  /** characters of findings every try was given, whole */
  findings_chars: number;
  /** how long the tries after the first took, ms */
  added_ms: number;
}

export interface WriteResult {
  text: string;
  /** null when the first try gave text: nothing is recorded for a run that went as it always did */
  trace: ReportTrace | null;
}

export interface WriteOptions {
  /** characters of findings in the user message, for the record */
  findingsChars: number;
  budgetMs?: number;
  /** `throw`: an error of the call (not an empty answer) is raised at once, as before the change (the findings steps). `retry`
   *  (default, the report step): it is tried again like an empty answer, then recorded; the base swallowed it. */
  onError?: "retry" | "throw";
  /** kept back from the caller's deadline for the steps after this one; default REPORT_RESERVE_MS (and never less than the first try's duration) */
  reserveMs?: number;
  /** epoch ms: the caller's own time limit (the digest's per-job deadline); no try starts that cannot end before it */
  deadlineAtMs?: number;
  now?: () => number;
}

type Chat = (system: string, user: string, opts?: { json?: boolean; nothink?: boolean; timeoutMs?: number }) => Promise<string>;

/** A 4xx that means the input does not fit: the same input fails again, so no retry. */
const TOO_LONG = /context (length|size|window)|too long|exceeds? the (maximum|max|available)|maximum context|n_ctx|prompt is too|input is too|reduce the length|requested \d+ tokens/i;

function classify(e: unknown): { reason: MissingReason; finish: string | null } {
  if (isEmptyAnswerError(e)) return { reason: e.reason, finish: e.finish };
  const msg = String((e as Error)?.message ?? e);
  if (TOO_LONG.test(msg)) return { reason: "input_too_long", finish: null };
  return { reason: "gateway_error", finish: null };
}

/** Never retried and never swallowed here: the job layer decides (pause for a model outage, cancel for a stop). */
function mustPropagate(e: unknown): boolean {
  const n = (e as { name?: string })?.name;
  return isModelDownError(e) || n === "JobCancelled" || n === "AbortError" || n === "TimeoutError";
}

export async function writeWithRetries(chat: Chat, system: string, user: string, o: WriteOptions): Promise<WriteResult> {
  const now = o.now ?? Date.now;
  const budget = o.budgetMs ?? REPORT_RETRY_BUDGET_MS;
  const tries: TryRecord[] = [];
  let stopped: "no_time_left" | null = null;
  let firstMs = 0;
  let retryStart = 0;
  let last: { reason: MissingReason; finish: string | null } | null = null;
  for (let n = 1; n <= REPORT_MAX_TRIES; n++) {
    const nothink = n === REPORT_MAX_TRIES;
    let timeoutMs: number | undefined;
    if (n > 1) {
      // A retry is at most as long as the first try was (it is the same call), so it is only started when that fits in
      // what is left of the retry budget and of the caller's own deadline.
      const spent = now() - retryStart;
      const est = Math.max(firstMs, 1);
      const roomBudget = budget - spent;
      // what comes after the report must still fit before the caller's deadline: that is kept back first
      const reserve = Math.max(o.reserveMs ?? REPORT_RESERVE_MS, firstMs);
      const roomDeadline = o.deadlineAtMs === undefined ? Infinity : o.deadlineAtMs - now() - reserve;
      if (last?.reason === "input_too_long" || est > roomBudget || est > roomDeadline) {
        if (last?.reason !== "input_too_long") stopped = "no_time_left";
        break;
      }
      // the request itself is held to what is left (never more), so the retry cannot eat the reserve either
      timeoutMs = Math.max(1, Math.min(roomBudget, roomDeadline));
    }
    const t = now();
    try {
      const raw = n === 1
        ? await chat(system, user)
        : await chat(system, user, { ...(nothink ? { nothink: true } : {}), timeoutMs });
      // a text is something that shows a word to a reader (llm.ts hasReadableText: the one line); an answer that does not is empty
      const text = hasReadableText(String(raw ?? "")) ? String(raw).trim() : "";
      const ms = now() - t;
      if (n === 1) { firstMs = ms; retryStart = now(); }
      if (text) {
        tries.push({ n, nothink, outcome: "text", chars: text.length, ms });
        return { text, trace: n === 1 ? null : trace("written_after_retry", null, null, tries, o) };
      }
      // the stand-in or a caller that hands back "" without throwing: still not an answer
      tries.push({ n, nothink, outcome: "empty", reason: "no_text", finish: null, chars: 0, ms });
      last = { reason: "no_text", finish: null };
    } catch (e) {
      if (mustPropagate(e)) throw e;
      if (o.onError === "throw" && !isEmptyAnswerError(e)) throw e;
      const ms = now() - t;
      if (n === 1) { firstMs = ms; retryStart = now(); }
      const c = classify(e);
      last = c;
      tries.push({ n, nothink, outcome: isEmptyAnswerError(e) ? "empty" : "error", reason: c.reason, finish: c.finish, chars: 0, ms });
    }
  }
  return { text: "", trace: trace("missing", last?.reason ?? "no_text", last?.finish ?? null, tries, o, stopped) };
}

function trace(state: ReportTrace["state"], reason: MissingReason | null, finish: string | null, tries: TryRecord[], o: WriteOptions, stopped: "no_time_left" | null = null): ReportTrace {
  return {
    state, reason, stopped, finish, tries,
    findings_chars: o.findingsChars,
    added_ms: tries.slice(1).reduce((s, t) => s + t.ms, 0),
  };
}

/** The findings step got no text after its tries. A run without any findings is not a finished research: it ends `error`,
 *  with this message, and the chat is told that it FAILED (as for any error of the findings call). Counted and recorded. */
export class NoFindingsError extends Error {
  readonly code = "no_findings";
  constructor(readonly what: string, readonly trace: ReportTrace) {
    super(`the model wrote no text for ${what} after ${trace.tries.length} ${trace.tries.length === 1 ? "try" : "tries"} (${trace.reason}${trace.finish ? `, stop reason ${trace.finish}` : ""}); nothing was found out, nothing was stored`);
    this.name = "NoFindingsError";
  }
}

/** The text of a report that could not be written: the notice, then the findings, whole. */
export function reportMissingText(synthesis: string): string {
  return `${REPORT_NOTICE}\n\n${synthesis}`;
}

/** Does a stored report text begin with the notice? (the rewrite step may replace exactly these, and a missing one) */
export function startsWithNotice(prose: unknown): boolean {
  return typeof prose === "string" && prose.trimStart().startsWith(REPORT_NOTICE);
}

/** What the service counts for /health: runs that ended without a written report, and runs that needed a retry. */
export class ReportStats {
  #missing = 0;
  #retried = 0;
  #by: Record<string, number> = {};
  #findingsMissing = 0;
  #findingsBy: Record<string, number> = {};
  #last: string | null = null;
  constructor(private readonly now: () => number = Date.now) {}
  /** a run that ended `error` because the findings step got no text */
  noteFindings(e: NoFindingsError): void {
    this.#findingsMissing++;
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
      findings_missing: this.#findingsMissing, findings_missing_by_reason: { ...this.#findingsBy } };
  }
}

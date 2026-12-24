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
 *     asks without reasoning (the ":nothink" alias), the one that cannot spend its answer on thinking.
 *   - every try gets the WHOLE findings. Nothing is shortened. When the input is too long for the model, a
 *     retry can only fail again, so the step does not retry and says why in the record.
 *   - the retries are bounded in time (see writeWithRetries): each is at most as long as the first try was, the
 *     total retry time stays under a budget, and none starts if the caller's own deadline would pass first.
 *   - when no text comes, the run still finishes with its findings, and the report text is the NOTICE below, then
 *     the findings. The same string reaches Open Brain's stored report, the chat message and the workbench.
 *   - an answer with text at the first try is returned untouched and nothing about the retries is recorded.
 *
 * Pure of I/O: the model arrives as `chat`, the clock as `now`, so every case runs against a stand-in.
 */
import { isEmptyAnswerError, isModelDownError, type EmptyReason } from "./llm.ts";

/** The first line of a report that could not be written. One sentence, plain words, in the same place everywhere. */
export const REPORT_NOTICE = "**The readable report could not be written. The findings follow.**";

/** At most this many tries in all: the first, and two more. */
export const REPORT_MAX_TRIES = 3;
/** The retries together may not run longer than this (ms) unless the env says otherwise. */
export const REPORT_RETRY_BUDGET_MS = 900_000;

export type MissingReason = EmptyReason | "gateway_error" | "input_too_long" | "no_time_left";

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
  /** `written_after_retry`: the text came on a later try. `missing`: it did not. */
  state: "written_after_retry" | "missing";
  /** the reason of the LAST failed try, or why no further try was made */
  reason: MissingReason | null;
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
      const roomDeadline = o.deadlineAtMs === undefined ? Infinity : o.deadlineAtMs - now();
      if (last?.reason === "input_too_long" || est > roomBudget || est > roomDeadline) {
        if (last?.reason !== "input_too_long") last = { reason: "no_time_left", finish: last?.finish ?? null };
        break;
      }
      // the request itself is held to what is left, with a floor so a short first try cannot starve the next
      timeoutMs = Math.max(30_000, Math.min(roomBudget, roomDeadline));
    }
    const t = now();
    try {
      const raw = n === 1
        ? await chat(system, user)
        : await chat(system, user, { ...(nothink ? { nothink: true } : {}), timeoutMs });
      const text = String(raw ?? "").trim();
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
      const ms = now() - t;
      if (n === 1) { firstMs = ms; retryStart = now(); }
      const c = classify(e);
      last = c;
      tries.push({ n, nothink, outcome: isEmptyAnswerError(e) ? "empty" : "error", reason: c.reason, finish: c.finish, chars: 0, ms });
    }
  }
  return { text: "", trace: trace("missing", last?.reason ?? "no_text", last?.finish ?? null, tries, o) };
}

function trace(state: ReportTrace["state"], reason: MissingReason | null, finish: string | null, tries: TryRecord[], o: WriteOptions): ReportTrace {
  return {
    state, reason, finish, tries,
    findings_chars: o.findingsChars,
    added_ms: tries.slice(1).reduce((s, t) => s + t.ms, 0),
  };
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
  #last: string | null = null;
  constructor(private readonly now: () => number = Date.now) {}
  note(t: ReportTrace | null | undefined): void {
    if (!t) return;
    if (t.state === "missing") {
      this.#missing++;
      this.#by[t.reason ?? "no_text"] = (this.#by[t.reason ?? "no_text"] ?? 0) + 1;
      this.#last = new Date(this.now()).toISOString();
    } else this.#retried++;
  }
  snapshot() {
    return { without_report: this.#missing, written_after_retry: this.#retried, by_reason: { ...this.#by }, last_without_report: this.#last };
  }
}

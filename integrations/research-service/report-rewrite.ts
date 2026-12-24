/**
 * report-rewrite.ts - write the report again for a FINISHED run, from its stored findings, with no new searches
 * (rw-report-never-empty). The logic behind `rewrite-report.ts`, the one documented step; pure of I/O (the store and
 * the model arrive as parameters) so every refusal and every write is tested against stand-ins.
 *
 * What it does, in order:
 *   1. loads the run; refuses unless it is finished (`done`), has findings, and has NO written report. A run that
 *      has a report of any length is never touched: the notice of a missing report counts as no report.
 *   2. asks for the report the way the run does (classify the template as the run did, the same writer prompt, the same
 *      tries: report-text.ts writeWithRetries), always with the WHOLE stored findings.
 *   3. runs the same render-fidelity check, then adds the same footer the run adds, from the stored record.
 *   4. without `apply` it stops there and says what it would write (sizes only: report text is never printed).
 *      With `apply` it writes the run's result and the stored report, each only where the stored report is still empty
 *      or the notice (the write itself carries that condition, so a report written in the meantime is not overwritten).
 */
import { checkRenderFidelity, type FidelityRecord } from "./fidelity.ts";
import type { Deps } from "./harness.ts";
import { type EntailmentFooter, coverageFooter, entailmentFooterLine, shouldClassifyTemplate, type NeedState, type SearchRecord, emptySearchRecord } from "./report.ts";
import { classifyReport, DEFAULT_TEMPLATE_ID, renderSys, templateById } from "./templates.ts";
import { renderResult } from "./lib.ts";
import { askWithExtraTries, REPORT_RETRY_BUDGET_MS, REPORT_NOTICE, startsWithNotice, type ReportTrace, withheldCopy } from "./report-text.ts";

/** What the step says about the filed copy (the shared `sources` row or the idea's private report). */
export type FiledNote = "written" | "no_filed_copy" | "shared_with_newer_run" | "hidden" | "has_report" | "question_unrecorded";

export interface StoredJob {
  id: string;
  query: string;
  /** the question the run asked and filed under: for a steered branch the query plus the origin question and the topic AT THE TIME, from the
   *  steer's own record (tree.ts steeredQuery); absent = `query` */
  run_query?: string;
  /** a steered branch whose record does not say which words its question held: its report is written, its filed copy is not */
  question_unrecorded?: boolean;
  status: string;
  request_kind: string | null;
  result: Record<string, unknown> | null;
  metrics: Record<string, unknown> | null;
}

export interface ReportPatch {
  prose: string;
  /** the chat-facing markdown, re-rendered from the stored fields and the new report */
  rendered: string;
  report_type: string;
  /** the copy the curator stores (the prompt's spans withheld, as at the run) */
  curator_prose: string;
  /** false: the filed copy is not written (the question the run asked under is not on record) */
  shared: boolean;
  rewritten: { at: string; replaced: "nothing" | "notice"; tries: number; added_ms: number };
  /** the run's record of the miss, now marked `rewritten` (absent when the run had none) */
  report_trace?: ReportTrace;
}

export interface RewriteStore {
  load(jobId: string): Promise<StoredJob | null>;
  /** Writes only where the stored report is still empty or the notice. Says which of the two places it wrote, and why not the
   *  filed copy when it did not (a copy that is shared with a NEWER run, or hidden, is left alone). */
  save(job: StoredJob, patch: ReportPatch): Promise<{ result: boolean; stored_report: boolean; filed_note?: FiledNote }>;
}

export type RewriteOutcome =
  | { state: "refused"; why: "not_found" | "not_finished" | "no_findings" | "has_report" | "report_arrived" }
  | { state: "still_missing"; trace: ReportTrace }
  | { state: "preview"; chars: number; replaced: "nothing" | "notice"; tries: number }
  | { state: "written"; chars: number; replaced: "nothing" | "notice"; tries: number; wrote: { result: boolean; stored_report: boolean; filed_note?: FiledNote } };

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function rewriteReport(
  jobId: string,
  io: { store: RewriteStore; chat: Deps["chat"]; now?: () => number; check?: typeof checkRenderFidelity },
  o: { apply: boolean; budgetMs?: number },
): Promise<RewriteOutcome> {
  const now = io.now ?? Date.now;
  const job = await io.store.load(jobId);
  if (!job) return { state: "refused", why: "not_found" };
  if (job.status !== "done") return { state: "refused", why: "not_finished" };
  const r = job.result ?? {};
  const synthesis = str(r.synthesis);
  if (!synthesis.trim()) return { state: "refused", why: "no_findings" };
  const had = str(r.prose);
  if (had.trim() && !startsWithNotice(had)) return { state: "refused", why: "has_report" };

  const needsStatus = (Array.isArray(r.needs_status) ? r.needs_status : []) as NeedState[];
  const answered = needsStatus.filter((n) => n.status === "answered").length;
  const partial = needsStatus.filter((n) => n.status === "partial").length;
  const deps = { chat: io.chat } as unknown as Deps;
  const query = job.run_query ?? job.query; // what the run itself asked and filed under
  const choice = shouldClassifyTemplate(answered, partial)
    ? await classifyReport(deps, query, synthesis)
    : { template: templateById(DEFAULT_TEMPLATE_ID), purpose: "" as const };
  const sys = renderSys(choice.template), user = `QUESTION: ${query}\n\nGROUNDED ANSWER:\n${synthesis}`;
  const w = await askWithExtraTries((opt) => (opt ? io.chat(sys, user, opt) : io.chat(sys, user)),
    { extra: true, findingsChars: synthesis.length, budgetMs: o.budgetMs ?? REPORT_RETRY_BUDGET_MS, now });
  if (!w.text) return { state: "still_missing", trace: w.trace! };

  const fid = await (io.check ?? checkRenderFidelity)(deps, w.text, synthesis, query);
  let body = fid.rendered;
  const rec: FidelityRecord = fid.record;
  // the footer: the same functions the run uses, over what the run stored
  const ent = r.entailment as { lines?: number; demoted?: number } | null | undefined;
  const entFooter: EntailmentFooter | null = ent && typeof ent.lines === "number" ? { lines: ent.lines, demoted: ent.demoted ?? 0 } : null;
  const cred = (job.metrics?.credibility ?? null) as { value?: number | null; model_version?: string; kind?: string; not_filed?: string | null } | null;
  const credFooter = cred && typeof cred.model_version === "string"
    ? { value: cred.value ?? null, model_version: cred.model_version, kind: String(cred.kind ?? ""), not_filed: (cred.not_filed ?? null) as never }
    : null;
  const backstop = str(r.backstop) || "complete";
  const footer = needsStatus.length
    ? coverageFooter(needsStatus, { ...emptySearchRecord(), ...((r.search_record ?? {}) as Partial<SearchRecord>) } as SearchRecord,
      backstop, (r.gap_pass ?? null) as never, rec, entFooter, credFooter)
    : entailmentFooterLine(entFooter, credFooter);
  body = `${body}\n\n_— ${footer}_`;

  const prose = body;
  const replaced = had.trim() ? "notice" : "nothing";
  const patch: ReportPatch = {
    prose,
    rendered: renderResult({
      synthesis, prose, report_type: choice.template.id,
      cited_sources: (r.cited_sources ?? []) as never, gaps: (r.gaps ?? []) as never, backstop,
      needs_status: needsStatus, search_record: r.search_record as never, gap_pass: (r.gap_pass ?? null) as never, render_fidelity: rec as never,
    }),
    report_type: choice.template.id,
    // the shared copy never carries the question's own words (a privacy rule; the run's own report may): the SAME function and the
    // SAME question the run's filing uses (harness.ts), for a steered branch the origin question and topic included
    curator_prose: withheldCopy(prose, query),
    shared: !job.question_unrecorded,
    ...(r.report_trace ? { report_trace: { ...(r.report_trace as ReportTrace), state: "rewritten" as const } } : {}),
    rewritten: { at: new Date(now()).toISOString(), replaced, tries: w.trace ? w.trace.tries.length : 1, added_ms: w.trace?.added_ms ?? 0 },
  };
  if (!o.apply) return { state: "preview", chars: prose.length, replaced, tries: patch.rewritten.tries };
  const wrote = await io.store.save(job, patch);
  // a report that arrived between the check and the write is kept: nothing was written, and the step says so
  if (!wrote.result) return { state: "refused", why: "report_arrived" };
  return { state: "written", chars: prose.length, replaced, tries: patch.rewritten.tries, wrote };
}

export { REPORT_NOTICE };

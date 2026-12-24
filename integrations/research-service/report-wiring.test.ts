/**
 * report-wiring.test.ts - the places where index.ts hands the report step's record on (rw-report-never-empty).
 * index.ts starts a server when imported, so its wiring is pinned by reading it: the record is stored with the run's
 * result, counted, shown in /health, and the caller's own deadline reaches the retries.
 *
 * Run: deno test --allow-read report-wiring.test.ts
 */
import { assert, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const index = Deno.readTextFileSync(new URL("./index.ts", import.meta.url));

Deno.test("the run's record is stored with its result, and counted, only when there is one", () => {
  assertStringIncludes(index, "...(res.reportTrace ? { report_trace: res.reportTrace } : {}),");
  assertStringIncludes(index, "reportStats.note(res.reportTrace);");
  // counted after the row is built and before it is written
  assert(index.indexOf("reportStats.note(res.reportTrace);") < index.indexOf("UPDATE research_jobs SET status=$6, finished_at=now(), error=$5,"));
});

Deno.test("/health carries the count of runs without a report and the model's empty answers by reason and stop reason", () => {
  assertStringIncludes(index, "reports: reportStats.snapshot()");
  assertStringIncludes(index, "answers: mergeAnswerStats(llm.stats(), branchLlm.stats())");
  // `ok` stays DB-only: a model fault never makes the container look unhealthy
  assertStringIncludes(index, "{ ok: db, db, service: \"openbrain-research\"");
});

Deno.test("the caller's deadline reaches the report step, so no retry runs past it", () => {
  assertStringIncludes(index, "deadlineAtMs: typeof options?.deadline_at === \"string\"");
});

Deno.test("D11: a run that ends in error because the findings step got no text is counted", () => {
  assertStringIncludes(index, "if (e instanceof NoFindingsError) reportStats.noteFindings(e);");
  // counted in the error path, before the row is written as error
  assert(index.indexOf("reportStats.noteFindings(e)") < index.indexOf("UPDATE research_jobs SET status='error', finished_at=now(), error=$2 WHERE id=$1"));
});

Deno.test("a caller with a deadline gets no retries: the harness allows extra tries only without one, for the report and the findings alike", () => {
  const h = Deno.readTextFileSync(new URL("./harness.ts", import.meta.url));
  assertStringIncludes(h, "const extraTries = opts.deadlineAtMs === undefined;");
  assert((h.match(/extra: extraTries/g) ?? []).length === 2, "both the report step and the findings steps");
});

Deno.test("a retry's outage never pauses its run: the job seam does not record a latched outage met by an EXTRA call", () => {
  assertStringIncludes(index, "(e as ModelDownError).latched && !o?.extra) state.modelDown ??= e as ModelDownError;");
});

Deno.test("a steered run's question is built by ONE function, used by the run and by the rewrite step", () => {
  assertStringIncludes(index, "runQuery = steeredQuery(query, job.anchor, estimate);");
  // F2: the rewrite takes the topic and anchor OF THE TIME from the steer's own record, never the tree's topic of today
  assertStringIncludes(Deno.readTextFileSync(new URL("./rewrite-report.ts", import.meta.url)), "FROM public.research_steers WHERE child_job_id");
  assert(!Deno.readTextFileSync(new URL("./rewrite-report.ts", import.meta.url)).includes("treeEstimate"));
  assertStringIncludes(Deno.readTextFileSync(new URL("./rewrite-report.ts", import.meta.url)), "row.run_query = steeredQuery(row.query, st.rows[0].anchor, st.rows[0].topic_estimate)");
});

Deno.test("E5: a re-stated footer is stored with the question's words withheld, as the first filing does", () => {
  const h = Deno.readTextFileSync(new URL("./harness.ts", import.meta.url));
  assertStringIncludes(h, "JSON.stringify({ prose_synthesis: withheldCopy(prose, query) })");
});

Deno.test("F3: the failure message sent to the chat is built by failedMessage (one sentence about what was kept)", () => {
  assertStringIncludes(index, "failedMessage(jobId, failure, e instanceof NoFindingsError)");
});

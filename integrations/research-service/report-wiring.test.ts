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

Deno.test("D2: the reserve kept back from the caller's deadline reaches both the report step and the findings steps", () => {
  const h = Deno.readTextFileSync(new URL("./harness.ts", import.meta.url));
  assert((h.match(/deadlineAtMs: opts\.deadlineAtMs, reserveMs: REPORT_RESERVE/g) ?? []).length === 2);
});

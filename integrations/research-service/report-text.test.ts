/**
 * report-text.test.ts - the one rule behind the report and findings steps (rw-report-never-empty):
 *   1. an ERROR of the first answer is the base's business (it leaves untouched, no try of ours);
 *   2. only an EMPTY first answer is asked again, as a pure extra: whatever happens in a retry ends the retries and returns the
 *      held outcome; only a person's stop goes through;
 *   3. the retries are bounded by one clock, and only if the caller allows them (`extra`).
 * A virtual clock: each stand-in answer costs a stated number of milliseconds.
 *
 * Run: deno test --allow-net --allow-env --allow-read report-text.test.ts
 */
import { assert, assertEquals, assertRejects, assertStrictEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { EmptyAnswerError, ModelDownError } from "./llm.ts";
import {
  askWithExtraTries, NoFindingsError, REPORT_MAX_TRIES, REPORT_NOTICE, REPORT_RETRY_BUDGET_MS, reportMissingText, ReportStats, startsWithNotice,
} from "./report-text.ts";

type Step = string | Error | { cost: number; text: string | Error };
function stand(steps: Step[]) {
  let t = 1_000_000;
  const calls: Array<{ argc: number; opts?: { nothink?: boolean; timeoutMs?: number; extra?: true } }> = [];
  const ask = (...rest: Array<{ nothink?: boolean; timeoutMs?: number; extra?: true } | undefined>) => {
    calls.push({ argc: rest.length, opts: rest[0] });
    const s = steps[Math.min(calls.length - 1, steps.length - 1)];
    const cost = typeof s === "object" && !(s instanceof Error) ? s.cost : 1000;
    const r = typeof s === "object" && !(s instanceof Error) ? s.text : s;
    t += cost;
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  };
  return { ask, calls, now: () => t };
}
const empty = (reason: "no_text" | "reasoning_only" | "cut_off" | "model_error" = "no_text", finish: string | null = "stop") => new EmptyAnswerError(reason, finish, 0);
const run = (s: ReturnType<typeof stand>, o: Partial<Parameters<typeof askWithExtraTries>[1]> = {}) =>
  askWithExtraTries(s.ask, { extra: true, findingsChars: 100, now: s.now, ...o });

Deno.test("1. a good first answer: ONE call made with no options (the base's call), trimmed, no record", async () => {
  const s = stand(["\n # Report\nBody. \n"]);
  assertEquals(await run(s), { text: "# Report\nBody.", trace: null });
  assertEquals(s.calls, [{ argc: 0, opts: undefined }]);
});

Deno.test("1. an ERROR of the first answer leaves untouched - the same object, no second call, whether extras are allowed or not", async () => {
  const errors = [new Error("chat 500: health check timed out"), new Error("chat 503: busy"), new Error("chat 429: slow down"), new Error("chat 400: bad"),
    new Error("chat 401: key"), new Error("chat 400: the request exceeds the available context size"), new SyntaxError("Unexpected end of JSON input"),
    new ModelDownError("gone", true), new DOMException("aborted", "AbortError"), Object.assign(new Error("cancelled"), { name: "JobCancelled" })];
  for (const extra of [true, false]) for (const e of errors) {
    const s = stand([e]);
    assertStrictEquals(await assertRejects(() => run(s, { extra })), e);
    assertEquals(s.calls.length, 1);
  }
});

Deno.test("2. an EMPTY first answer (thrown or a blank string) with extras off: the held outcome, no further call", async () => {
  for (const first of [empty("reasoning_only", "length"), "   ", "---", "​"] as Step[]) {
    const s = stand([first, "never"]);
    const r = await run(s, { extra: false });
    assertEquals([r.text, s.calls.length, r.trace?.state, r.trace?.tries.length], ["", 1, "missing", 1]);
  }
  const s = stand([empty("reasoning_only", "length")]);
  const r = await run(s, { extra: false });
  assertEquals([r.trace?.reason, r.trace?.finish, r.trace?.stopped], ["reasoning_only", "length", null]);
});

Deno.test("2. empty then text: the second try keeps reasoning; the third, and only it, asks at the lowest effort; every retry is marked extra", async () => {
  const s = stand([empty(), "   ", "# Report"]);
  const r = await run(s);
  assertEquals(r.text, "# Report");
  assertEquals(r.trace?.state, "written_after_retry");
  assertEquals(s.calls.map((c) => c.opts?.nothink ?? false), [false, false, true]);
  assertEquals(s.calls.map((c) => c.opts?.extra ?? false), [false, true, true]);
  assertEquals(s.calls[0].argc, 0);
  assertEquals(r.trace?.tries.map((t) => [t.n, t.nothink, t.outcome]), [[1, false, "empty"], [2, false, "empty"], [3, true, "text"]]);
});

Deno.test("2. three empties: three calls, no fourth; held outcome, reason and stop reason of the last", async () => {
  const s = stand([empty("no_text"), empty("reasoning_only", "stop"), empty("cut_off", "length")]);
  const r = await run(s);
  assertEquals([r.text, s.calls.length, REPORT_MAX_TRIES], ["", 3, 3]);
  assertEquals([r.trace?.state, r.trace?.reason, r.trace?.finish], ["missing", "cut_off", "length"]);
});

Deno.test("2. WHATEVER happens in a retry ends the retries and returns the held outcome: any error, an outage, a cut stream", async () => {
  for (const e of [new Error("chat 500: x"), new Error("chat 503: x"), new Error("chat 400: the request exceeds the available context size"),
    new ModelDownError("gone", true), new SyntaxError("cut"), new Error("chat: no response within 5ms")]) {
    const s = stand([empty("reasoning_only", "length"), e, "never asked"]);
    const r = await run(s);
    assertEquals([r.text, s.calls.length, r.trace?.state, r.trace?.reason], ["", 2, "missing", "gateway_error"], String(e));
    assertEquals(r.trace?.tries[1].outcome, "error");
  }
});

Deno.test("2. only a person's stop goes through a retry (JobCancelled, AbortError); no call after it", async () => {
  for (const e of [Object.assign(new Error("cancelled: x"), { name: "JobCancelled" }), new DOMException("aborted", "AbortError")]) {
    const s = stand([empty(), e, "never"]);
    await assertRejects(() => run(s));
    assertEquals(s.calls.length, 2);
  }
});

Deno.test("3. extras off (a caller with a deadline): never a second call", async () => {
  const s = stand([empty(), "text"]);
  const r = await run(s, { extra: false });
  assertEquals([r.text, s.calls.length], ["", 1]);
});

Deno.test("3. one clock: a retry starts only if a try as long as the first fits in what is left; each is held to what is left", async () => {
  // first try 6 min; budget 10 min: one more fits (6 <= 10), the next does not (6 > 4)
  const s = stand([{ cost: 6 * 60_000, text: empty() }, { cost: 6 * 60_000, text: empty() }, "never"]);
  const r = await run(s, { budgetMs: 10 * 60_000 });
  assertEquals([s.calls.length, r.trace?.reason, r.trace?.stopped, r.trace?.added_ms], [2, "no_text", "no_time_left", 6 * 60_000]);
  assertEquals(s.calls[1].opts?.timeoutMs, 10 * 60_000);
  const s2 = stand([{ cost: 2 * 60_000, text: empty() }, { cost: 3 * 60_000, text: empty() }, "ok"]);
  await run(s2, { budgetMs: 15 * 60_000 });
  assertEquals([s2.calls[1].opts?.timeoutMs, s2.calls[2].opts?.timeoutMs], [15 * 60_000, 12 * 60_000]);
  assertEquals(REPORT_RETRY_BUDGET_MS, 900_000);
});

Deno.test("the notice is one sentence, first, then the findings whole; a good report never carries it", () => {
  assertEquals(REPORT_NOTICE, "**The readable report could not be written. The findings follow.**");
  const t = reportMissingText("F1\nF2");
  assertEquals(t, `${REPORT_NOTICE}\n\nF1\nF2`);
  assert(startsWithNotice(t) && startsWithNotice(`  \n${t}`));
  assert(!startsWithNotice("# Report") && !startsWithNotice("") && !startsWithNotice(null));
});

Deno.test("NoFindingsError says what is true: the reason, and what the run kept", () => {
  const tr = { state: "missing" as const, reason: "cut_off" as const, stopped: null, finish: "length", tries: [{ n: 1 }, { n: 2 }, { n: 3 }] as never, findings_chars: 1, added_ms: 0 };
  const e = new NoFindingsError("the findings", tr, "the pages gathered were kept as the run's sources, but no findings, claims or report were written");
  assertEquals(e.message, "the model wrote no text for the findings after 3 tries (cut_off, stop reason length); the pages gathered were kept as the run's sources, but no findings, claims or report were written");
  assertEquals(e.code, "no_findings");
});

Deno.test("ReportStats: only a missing run is 'without_report'; a late text and a findings failure are counted apart", () => {
  const st = new ReportStats(() => 1_800_000_000_000);
  const base = { stopped: null, finish: null, tries: [], findings_chars: 1, added_ms: 1 };
  st.note(null);
  st.note({ state: "written_after_retry", reason: null, ...base });
  st.note({ state: "missing", reason: "reasoning_only", ...base });
  st.note({ state: "missing", reason: "reasoning_only", ...base, stopped: "no_time_left" });
  st.noteFindings(new NoFindingsError("the findings", { state: "missing", reason: "cut_off", ...base }, "x"));
  assertEquals(st.snapshot(), { without_report: 2, written_after_retry: 1, by_reason: { reasoning_only: 2 }, last_without_report: "2027-01-15T08:00:00.000Z",
    findings_missing: 1, findings_missing_by_reason: { cut_off: 1 } });
});

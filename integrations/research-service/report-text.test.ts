/**
 * report-text.test.ts - the report step's tries (rw-report-never-empty): at most three, the last without reasoning, the
 * whole findings every time, bounded in time, never past the caller's deadline, never after a stop or an outage.
 * A virtual clock: each stand-in answer costs a stated number of milliseconds.
 *
 * Run: deno test --allow-net --allow-env --allow-read report-text.test.ts
 */
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { EmptyAnswerError, ModelDownError } from "./llm.ts";
import {
  NoFindingsError, REPORT_MAX_TRIES, REPORT_NOTICE, REPORT_RETRY_BUDGET_MS, REPORT_RESERVE_MS, reportMissingText, ReportStats, startsWithNotice, writeWithRetries,
} from "./report-text.ts";

type Step = string | Error | { cost: number; text: string | Error };
function stand(steps: Step[]) {
  let t = 1_000_000;
  const calls: Array<{ system: string; user: string; opts: { nothink?: boolean; timeoutMs?: number } | undefined; argc: number }> = [];
  const chat = (system: string, user: string, ...rest: Array<{ nothink?: boolean; timeoutMs?: number } | undefined>) => {
    calls.push({ system, user, opts: rest[0], argc: 2 + rest.length });
    const s = steps[Math.min(calls.length - 1, steps.length - 1)];
    const cost = typeof s === "object" && !(s instanceof Error) ? s.cost : 1000;
    const r = typeof s === "object" && !(s instanceof Error) ? s.text : s;
    t += cost;
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  };
  return { chat, calls, now: () => t, advance: (ms: number) => { t += ms; } };
}
const FINDINGS = "[SOURCED] A finding that is long enough to matter. [Source 1]\n".repeat(200);
const USER = `QUESTION: q\n\nGROUNDED ANSWER:\n${FINDINGS}`;
const empty = (reason: "no_text" | "reasoning_only" | "cut_off" | "model_error" = "no_text", finish: string | null = "stop") => new EmptyAnswerError(reason, finish, 0);

Deno.test("a first answer with text: ONE call, exactly the call it always was, no record", async () => {
  const s = stand(["# Report\nBody."]);
  const r = await writeWithRetries(s.chat, "SYS", USER, { findingsChars: FINDINGS.length, now: s.now });
  assertEquals(r, { text: "# Report\nBody.", trace: null });
  assertEquals(s.calls.length, 1);
  assertEquals(s.calls[0].argc, 2, "no third argument: the request is the one the base sent");
  assertEquals([s.calls[0].system, s.calls[0].user], ["SYS", USER]);
});

Deno.test("an answer is trimmed as before", async () => {
  const s = stand(["\n  text \n"]);
  assertEquals((await writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now })).text, "text");
});

Deno.test("empty first, text second: the second try is the same call (reasoning allowed), recorded as written_after_retry", async () => {
  const s = stand([empty("reasoning_only", "length"), "# Report\nBody."]);
  const r = await writeWithRetries(s.chat, "SYS", USER, { findingsChars: FINDINGS.length, now: s.now });
  assertEquals(r.text, "# Report\nBody.");
  assertEquals(s.calls.length, 2);
  assertEquals(s.calls[1].opts?.nothink, undefined, "the second try keeps reasoning");
  assertEquals(r.trace?.state, "written_after_retry");
  assertEquals(r.trace?.tries.map((t) => [t.n, t.nothink, t.outcome, t.reason ?? null, t.finish ?? null]),
    [[1, false, "empty", "reasoning_only", "length"], [2, false, "text", null, null]]);
});

Deno.test("empty twice, text third: the THIRD try, and only it, asks without reasoning", async () => {
  const s = stand([empty(), "   ", "# Report"]); // a thrown empty, then a blank string handed back
  const r = await writeWithRetries(s.chat, "SYS", USER, { findingsChars: FINDINGS.length, now: s.now });
  assertEquals(r.text, "# Report");
  assertEquals(s.calls.map((c) => c.opts?.nothink ?? false), [false, false, true]);
  assertEquals(r.trace?.tries.map((t) => t.nothink), [false, false, true]);
});

Deno.test("three empties: three calls, no fourth; missing, with the reason and stop reason of the last", async () => {
  const s = stand([empty("no_text"), empty("reasoning_only", "stop"), empty("cut_off", "length")]);
  const r = await writeWithRetries(s.chat, "SYS", USER, { findingsChars: FINDINGS.length, now: s.now });
  assertEquals(r.text, "");
  assertEquals(s.calls.length, REPORT_MAX_TRIES);
  assertEquals(REPORT_MAX_TRIES, 3);
  assertEquals([r.trace?.state, r.trace?.reason, r.trace?.finish], ["missing", "cut_off", "length"]);
  assertEquals(r.trace?.tries.length, 3);
  assertEquals(r.trace?.findings_chars, FINDINGS.length);
});

Deno.test("every try gets the WHOLE findings: the same user message, character for character, nothing shortened", async () => {
  const s = stand([empty(), empty(), "ok"]);
  await writeWithRetries(s.chat, "SYS", USER, { findingsChars: FINDINGS.length, now: s.now });
  assertEquals(s.calls.map((c) => c.user.length), [USER.length, USER.length, USER.length]);
  assert(s.calls.every((c) => c.user === USER && c.system === "SYS"));
});

Deno.test("an input too long for the model: no retry (it can only fail again), the reason says so, nothing shortened", async () => {
  const s = stand([new Error("chat 400: {\"error\":{\"message\":\"the request exceeds the available context size (n_ctx 32768)\"}}")]);
  const r = await writeWithRetries(s.chat, "SYS", USER, { findingsChars: FINDINGS.length, now: s.now });
  assertEquals(s.calls.length, 1);
  assertEquals([r.text, r.trace?.state, r.trace?.reason], ["", "missing", "input_too_long"]);
});

Deno.test("any other gateway failure is retried like an empty one, and recorded as gateway_error", async () => {
  const s = stand([new Error("chat 500: internal"), new Error("chat 500: internal"), "ok"]);
  const r = await writeWithRetries(s.chat, "SYS", USER, { findingsChars: 1, now: s.now });
  assertEquals([r.text, s.calls.length, r.trace?.tries.map((t) => t.reason ?? null)], ["ok", 3, ["gateway_error", "gateway_error", null]]);
  const s2 = stand([new Error("chat 500: x")]);
  assertEquals((await writeWithRetries(s2.chat, "S", USER, { findingsChars: 1, now: s2.now })).trace?.reason, "gateway_error");
});

Deno.test("a stop, a deadline abort or a model outage between tries: no further call, the error goes up to the job layer", async () => {
  for (const e of [new ModelDownError("gone", true), Object.assign(new Error("cancelled: x"), { name: "JobCancelled" }), new DOMException("aborted", "AbortError")]) {
    const s = stand([empty(), e]);
    await assertRejects(() => writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now }));
    assertEquals(s.calls.length, 2, `${(e as Error).name}: the call that raised it was the last`);
  }
  // raised by the very first try: the same
  const s = stand([new ModelDownError("gone", true)]);
  await assertRejects(() => writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now }), ModelDownError);
  assertEquals(s.calls.length, 1);
});

Deno.test("time: a retry starts only if a try as long as the first fits in the retry budget; the added time is the tries after the first", async () => {
  // the first try took 6 min; a 10 min budget has room for ONE more such try (6 <= 10), not two (6 > 4)
  const s = stand([{ cost: 6 * 60_000, text: empty() }, { cost: 6 * 60_000, text: empty() }, "never asked"]);
  const r = await writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now, budgetMs: 10 * 60_000 });
  assertEquals(s.calls.length, 2);
  assertEquals([r.trace?.reason, r.trace?.stopped], ["no_text", "no_time_left"], "the reason of the empty answer is kept; the stop is told apart");
  assertEquals(r.trace?.added_ms, 6 * 60_000);
  assertEquals(r.trace?.state, "missing");
});

Deno.test("time: each retry is held to what is left of the budget (timeoutMs), never to more than that", async () => {
  const s = stand([{ cost: 2 * 60_000, text: empty() }, { cost: 3 * 60_000, text: empty() }, "ok"]);
  await writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now, budgetMs: 15 * 60_000 });
  assertEquals(s.calls[0].argc, 2);
  assertEquals(s.calls[1].opts?.timeoutMs, 15 * 60_000);
  assertEquals(s.calls[2].opts?.timeoutMs, 12 * 60_000);
});

Deno.test("time: the default budget is 15 minutes, so a run is delayed by at most that much plus the last try's own bound", () => {
  assertEquals(REPORT_RETRY_BUDGET_MS, 900_000);
});

Deno.test("the caller's own deadline: no try starts that could not end before it", async () => {
  const s = stand([{ cost: 5 * 60_000, text: empty() }, "never asked"]);
  const deadline = s.now() + 7 * 60_000; // 5 min used, 2 left; a try as long as the first needs 5
  const r = await writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now, deadlineAtMs: deadline });
  assertEquals(s.calls.length, 1);
  assertEquals([r.trace?.state, r.trace?.reason, r.trace?.stopped, r.trace?.added_ms], ["missing", "no_text", "no_time_left", 0]);
  // with room (the reserve for what comes after the report included), it does retry
  const s2 = stand([{ cost: 5 * 60_000, text: empty() }, "ok"]);
  const r2 = await writeWithRetries(s2.chat, "S", USER, { findingsChars: 1, now: s2.now, deadlineAtMs: s2.now() + 30 * 60_000 });
  assertEquals([r2.text, s2.calls.length], ["ok", 2]);
  assert(s2.calls[1].opts!.timeoutMs! <= 15 * 60_000);
});

Deno.test("the notice: one sentence, first, then the findings whole; a good report never carries it", () => {
  assertEquals(REPORT_NOTICE, "**The readable report could not be written. The findings follow.**");
  const t = reportMissingText(FINDINGS);
  assertEquals(t, `${REPORT_NOTICE}\n\n${FINDINGS}`);
  assertEquals(t.split("\n")[0], REPORT_NOTICE);
  assert(startsWithNotice(t) && startsWithNotice(`  \n${t}`));
  assert(!startsWithNotice("# Report\nBody") && !startsWithNotice("") && !startsWithNotice(null));
});

Deno.test("ReportStats: only a missing run is 'without_report'; a late text is counted apart", () => {
  const st = new ReportStats(() => 1_800_000_000_000);
  st.note(null);
  st.note({ state: "written_after_retry", reason: null, stopped: null, finish: null, tries: [], findings_chars: 1, added_ms: 1 });
  st.note({ state: "missing", reason: "reasoning_only", stopped: null, finish: "length", tries: [], findings_chars: 1, added_ms: 1 });
  st.note({ state: "missing", reason: "reasoning_only", stopped: "no_time_left", finish: "stop", tries: [], findings_chars: 1, added_ms: 1 });
  assertEquals(st.snapshot(), { without_report: 2, written_after_retry: 1, by_reason: { reasoning_only: 2 }, last_without_report: "2027-01-15T08:00:00.000Z",
    findings_missing: 0, findings_missing_by_reason: {} });
  // D9: a stop for lack of time does not hide why the answer was empty (the count is by the empty answer's reason)
  // D11: a run that ended `error` for lack of findings is counted apart
  st.noteFindings(new NoFindingsError("the findings", { state: "missing", reason: "cut_off", stopped: null, finish: "length", tries: [], findings_chars: 1, added_ms: 0 }));
  assertEquals([st.snapshot().findings_missing, st.snapshot().findings_missing_by_reason], [1, { cut_off: 1 }]);
});

// -- D1: an error of the call is an error (the findings steps), as before the change ------------------------------------
Deno.test("D1: onError throw - a 500, 400, 401 or too-long input of the call is raised at once, never turned into an empty answer", async () => {
  for (const msg of ["chat 500: health check timed out", "chat 400: bad request", "chat 401: invalid key", "chat 400: the request exceeds the available context size"]) {
    const s = stand([new Error(msg)]);
    const e = await assertRejects(() => writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now, onError: "throw" }), Error, msg);
    assertEquals(s.calls.length, 1);
    assert(!(e instanceof EmptyAnswerError));
  }
  // an error on a LATER try is raised too
  const s = stand([empty(), new Error("chat 500: x")]);
  await assertRejects(() => writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now, onError: "throw" }), Error, "chat 500");
  assertEquals(s.calls.length, 2);
  // empty answers still go through the tries
  const s2 = stand([empty(), empty(), "text"]);
  assertEquals((await writeWithRetries(s2.chat, "S", USER, { findingsChars: 1, now: s2.now, onError: "throw" })).text, "text");
});

// -- D2/T1: what comes after the report is kept back from the caller's deadline; the retry is held to the rest -------------
Deno.test("D2/T1: a retry is held to the caller's deadline LESS the reserve for the steps after the report", async () => {
  const s = stand([{ cost: 60_000, text: empty() }, "ok"]);
  const deadline = s.now() + 20 * 60_000;
  await writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now, deadlineAtMs: deadline, reserveMs: 5 * 60_000 });
  // 1 min used, 19 left, 5 kept back: the request may take at most 14 min; never more, and no 30 s floor
  assertEquals(s.calls[1].opts?.timeoutMs, 14 * 60_000);
});

Deno.test("D2: if the reserve does not fit, no retry at all: straight to the notice path (missing, stopped no_time_left)", async () => {
  const s = stand([{ cost: 60_000, text: empty("reasoning_only", "length") }, "never"]);
  const r = await writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now, deadlineAtMs: s.now() + 5 * 60_000, reserveMs: 5 * 60_000 });
  assertEquals(s.calls.length, 1);
  assertEquals([r.trace?.state, r.trace?.reason, r.trace?.stopped, r.trace?.finish], ["missing", "reasoning_only", "no_time_left", "length"]);
  // the default reserve is at least 3 minutes, and never less than the first try's own duration
  assertEquals(REPORT_RESERVE_MS, 180_000);
  const s2 = stand([{ cost: 10 * 60_000, text: empty() }, "never"]);
  const r2 = await writeWithRetries(s2.chat, "S", USER, { findingsChars: 1, now: s2.now, deadlineAtMs: s2.now() + 25 * 60_000 });
  assertEquals([s2.calls.length, r2.trace?.stopped], [1, "no_time_left"]); // 15 min left, 10 est + 10 reserve = 20 > 15
});

Deno.test("D2: a retry that is slower than the first is cut at the held bound (the stand-in honours timeoutMs), leaving the reserve", async () => {
  // the retry would take 12 min; it is held to 8, so the stand-in ends it at 8: the deadline less the reserve is never passed
  let t = 0;
  const deadline = 20 * 60_000;
  const chat = (_s: string, _u: string, ...rest: Array<{ timeoutMs?: number } | undefined>) => {
    const cost = rest.length ? Math.min(12 * 60_000, rest[0]!.timeoutMs!) : 60_000;
    t += cost;
    return rest.length ? Promise.reject(new Error("chat: no response within " + cost + "ms")) : Promise.resolve("");
  };
  const r = await writeWithRetries(chat, "S", USER, { findingsChars: 1, now: () => t, deadlineAtMs: deadline, reserveMs: 10 * 60_000 });
  assert(t <= deadline - 10 * 60_000 + 1, "the reserve was left: " + t);
  assertEquals(r.trace?.state, "missing");
});

Deno.test("D2b: when little is left the retry's request is held to that little: no 30-second floor above it", async () => {
  const s = stand([{ cost: 1000, text: empty() }, "ok"]);
  // 70 s to the deadline, 1 s used, 60 s kept back: 9 s are left for the retry
  await writeWithRetries(s.chat, "S", USER, { findingsChars: 1, now: s.now, deadlineAtMs: s.now() + 70_000, reserveMs: 60_000 });
  assertEquals(s.calls[1].opts?.timeoutMs, 9000);
});

/**
 * report-rewrite.test.ts - the one documented step that writes the report again for a finished run from its stored
 * findings (rw-report-never-empty): a copy of a run like 30019e04 (findings of ~10,800 characters, a report of 0,
 * status done), with MADE-UP content. No search, no fetch: the only thing the step is given is a model.
 *
 * Run: deno test --allow-net --allow-env --allow-read report-rewrite.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type ReportPatch, rewriteReport, type RewriteStore, type StoredJob } from "./report-rewrite.ts";
import { failedMessage, REPORT_NOTICE, reportMissingText, startsWithNotice, withheldCopy } from "./report-text.ts";
import { steeredQuery } from "./tree.ts";
import { withoutPromptSpans } from "./prompt-private.ts";
import { dbStore } from "./rewrite-report.ts";

const MADE_UP = (i: number) => `[SOURCED] Made-up finding ${i}: the Harbourlight 9 lamp holds its colour for ${1000 + i} hours. [Source ${1 + (i % 3)}]`;
const FINDINGS = Array.from({ length: 95 }, (_, i) => MADE_UP(i)).join("\n"); // ~10,800 characters
const REPORT = "# Harbourlight 9 lamp\n\nThe lamp holds its colour for about a thousand hours [Source 1]. The ballast is the usual failure [Source 2].";

function copyOf30019e04(over: Partial<StoredJob> & { prose?: string } = {}): StoredJob {
  return {
    id: "30019e04-0000-4000-8000-000000000001", query: "How long does a Harbourlight 9 lamp keep its colour?", status: "done", request_kind: "typed",
    result: {
      synthesis: FINDINGS, prose: over.prose ?? "", report_type: "", needs: ["n1", "n2"], gaps: [],
      cited_sources: [{ url: "https://a.example/1", title: "A" }, { url: "https://b.example/2", title: "B" }, { url: "https://c.example/3", title: "C" }],
      backstop: "complete", outcome: "complete",
      needs_status: [{ need: "n1", status: "answered" }, { need: "n2", status: "partial" }],
      search_record: {}, gap_pass: null, entailment: { lines: 95, demoted: 3 },
      curator: { persist: { synthesis_id: "11111111-1111-4111-8111-111111111111" } },
    },
    metrics: { credibility: { value: 0.62, kind: "practical", model_version: "v-made-up", not_filed: null } },
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== "prose")),
  } as StoredJob;
}

function fakeStore(job: StoredJob | null, o: { meanwhile?: boolean } = {}) {
  const saved: ReportPatch[] = [];
  const store: RewriteStore = {
    load: () => Promise.resolve(job),
    save: (_j, p) => { saved.push(p); return Promise.resolve(o.meanwhile ? { result: false, stored_report: false } : { result: true, stored_report: true }); },
  };
  return { store, saved };
}

/** the model stand-in: answers the template classifier and the fidelity judge, and the writer as scripted */
function model(writer: string[]) {
  const calls: Array<{ sys: string; user: string; opts: unknown }> = [];
  let w = 0;
  const chat = (sys: string, user: string, opts?: { json?: boolean; nothink?: boolean; timeoutMs?: number }) => {
    calls.push({ sys, user, opts });
    if (sys.includes("You choose the best REPORT TEMPLATE")) return Promise.resolve(JSON.stringify({ template: "general-report" }));
    if (sys.includes("research writer")) return Promise.resolve(writer[Math.min(w++, writer.length - 1)]);
    return Promise.resolve(JSON.stringify({ verdicts: [] }));
  };
  return { chat, calls, writerCalls: () => calls.filter((c) => c.sys.includes("research writer")) };
}

Deno.test("preview: the report is written from the stored findings and NOTHING is stored", async () => {
  const { store, saved } = fakeStore(copyOf30019e04());
  const m = model([REPORT]);
  const out = await rewriteReport("30019e04-0000-4000-8000-000000000001", { store, chat: m.chat }, { apply: false });
  assertEquals(out.state, "preview");
  assertEquals(saved.length, 0);
  assertEquals(m.writerCalls().length, 1);
  // the whole stored findings went to the writer
  assertStringIncludes(m.writerCalls()[0].user, FINDINGS);
  // the answer carries sizes, never the report text
  assert(!JSON.stringify(out).includes("Harbourlight"));
});

Deno.test("apply: the run's report is written, with its footer and the sources list, and the findings are untouched", async () => {
  const job = copyOf30019e04();
  const { store, saved } = fakeStore(job);
  const m = model([REPORT]);
  const out = await rewriteReport(job.id, { store, chat: m.chat, now: () => 1_800_000_000_000 }, { apply: true });
  assertEquals(out.state, "written");
  assertEquals(saved.length, 1);
  const p = saved[0];
  assertStringIncludes(p.prose, "Harbourlight 9 lamp");
  assertStringIncludes(p.prose, "needs answered 1 of 2 (1 partly)");
  assertStringIncludes(p.prose, "report credibility 0.62 (v-made-up, kind practical)");
  assertEquals(p.report_type, "general-report");
  assertStringIncludes(p.rendered, "**Sources**");
  assert(p.rendered.startsWith("# Harbourlight 9 lamp"), "the chat copy starts with the report, not with raw findings");
  assertEquals(p.rewritten, { at: "2027-01-15T08:00:00.000Z", replaced: "nothing", tries: 1, added_ms: 0 });
  assertEquals(job.result!.synthesis, FINDINGS, "the stored findings are not modified by the step");
});

Deno.test("a stored report of ANY length is never overwritten, and the model is not even asked", async () => {
  for (const prose of ["x", "# An old report that is bad but there.", REPORT.repeat(20)]) {
    const { store, saved } = fakeStore(copyOf30019e04({ prose }));
    const m = model([REPORT]);
    const out = await rewriteReport("j", { store, chat: m.chat }, { apply: true });
    assertEquals(out, { state: "refused", why: "has_report" });
    assertEquals([saved.length, m.calls.length], [0, 0]);
  }
});

Deno.test("the notice of a missing report counts as no report: it is replaced", async () => {
  const job = copyOf30019e04({ prose: reportMissingText(FINDINGS) });
  const { store, saved } = fakeStore(job);
  const out = await rewriteReport(job.id, { store, chat: model([REPORT]).chat }, { apply: true });
  assertEquals([out.state, saved.length, saved[0]?.rewritten.replaced], ["written", 1, "notice"]);
  assert(!saved[0].prose.includes(REPORT_NOTICE));
});

Deno.test("refusals, each without a model call and without a write: not found, not finished, no findings", async () => {
  const cases: Array<[StoredJob | null, string]> = [
    [null, "not_found"],
    [copyOf30019e04({ status: "running" }), "not_finished"],
    [copyOf30019e04({ status: "error" }), "not_finished"],
    [{ ...copyOf30019e04(), result: { ...copyOf30019e04().result, synthesis: "  " } }, "no_findings"],
    [{ ...copyOf30019e04(), result: null }, "no_findings"],
  ];
  for (const [job, why] of cases) {
    const { store, saved } = fakeStore(job);
    const m = model([REPORT]);
    assertEquals(await rewriteReport("j", { store, chat: m.chat }, { apply: true }), { state: "refused", why } as never);
    assertEquals([saved.length, m.calls.length], [0, 0], why);
  }
});

Deno.test("the model still writes nothing: three tries (the last without reasoning), nothing is stored, the state says so", async () => {
  const { store, saved } = fakeStore(copyOf30019e04());
  const m = model(["", "   ", ""]);
  const out = await rewriteReport("j", { store, chat: m.chat }, { apply: true });
  assertEquals(out.state, "still_missing");
  assertEquals(saved.length, 0);
  assertEquals(m.writerCalls().length, 3);
  assertEquals((m.writerCalls()[2].opts as { nothink?: boolean }).nothink, true);
  assertEquals((m.writerCalls()[0].opts as unknown), undefined);
});

Deno.test("D7: a report that arrived between the check and the write is kept: the step says it wrote NOTHING (refused, not written)", async () => {
  const { store } = fakeStore(copyOf30019e04(), { meanwhile: true });
  const out = await rewriteReport("j", { store, chat: model([REPORT]).chat }, { apply: true });
  assertEquals(out, { state: "refused", why: "report_arrived" });
});

/** A fake pool: answers by what the SQL asks. `newer` = later runs sharing the filed copy, `hidden` = the copy is retracted. */
function fakePool(o: { newer?: number; hidden?: boolean; ownWrite?: boolean; sourceRow?: boolean; sourceWrite?: boolean } = {}) {
  const sql: Array<{ text: string; args: unknown[] }> = [];
  const pool = {
    connect: () => Promise.resolve({
      queryObject: (text: string, args: unknown[]) => {
        sql.push({ text, args });
        if (/^\s*UPDATE research_jobs/.test(text)) return Promise.resolve({ rows: o.ownWrite === false ? [] : [{ id: "x" }] });
        if (/count\(\*\)/.test(text)) return Promise.resolve({ rows: [{ n: o.newer ?? 0 }] });
        if (/retraction_committed_at IS NOT NULL AS hidden/.test(text)) return Promise.resolve({ rows: o.sourceRow === false ? [] : [{ hidden: o.hidden ?? false }] });
        if (/^\s*UPDATE public\.sources/.test(text)) return Promise.resolve({ rows: o.sourceWrite === false ? [] : [{ id: "s" }] });
        return Promise.resolve({ rows: [{ id: "x" }] });
      },
      release: () => {},
    }),
  };
  return { pool, sql };
}
const PATCH: ReportPatch = { prose: "P", rendered: "R", report_type: "general-report", curator_prose: "C", rewritten: { at: "t", replaced: "nothing", tries: 1, added_ms: 0 } };

Deno.test("the database write carries the same condition itself: only an empty report or the notice, and only a finished run", async () => {
  const { pool, sql } = fakePool();
  assertEquals(await dbStore(pool as never).save(copyOf30019e04(), PATCH), { result: true, stored_report: true, filed_note: "written" });
  const writes = sql.filter((q) => /^\s*UPDATE/.test(q.text));
  assertEquals(writes.length, 2);
  for (const q of writes) {
    assertStringIncludes(q.text, "starts_with(ltrim(");
    assertStringIncludes(q.text, "coalesce(");
    assert(q.args.includes(REPORT_NOTICE));
  }
  assertStringIncludes(writes[0].text, "status = 'done'");
  assertStringIncludes(writes[0].text, "UPDATE research_jobs SET result = result ||");
  assertStringIncludes(writes[1].text, "UPDATE public.sources");
  // the stored report copy is the curator's copy, not the chat's
  assertStringIncludes(String(writes[1].args[1]), '"prose_synthesis":"C"');
  // when the run's own write found a report there, the filed copy is not touched either
  const none = fakePool({ ownWrite: false });
  assertEquals(await dbStore(none.pool as never).save(copyOf30019e04(), PATCH), { result: false, stored_report: false, filed_note: "no_filed_copy" });
  assertEquals(none.sql.filter((q) => /^\s*UPDATE public\.sources/.test(q.text)).length, 0);
});

Deno.test("D4: the shared copy is ONE row per question: a run that a NEWER run shares it with leaves it alone, and says so", async () => {
  const { pool, sql } = fakePool({ newer: 1 });
  const out = await dbStore(pool as never).save(copyOf30019e04(), PATCH);
  assertEquals(out, { result: true, stored_report: false, filed_note: "shared_with_newer_run" });
  assertEquals(sql.filter((q) => /^\s*UPDATE public\.sources/.test(q.text)).length, 0, "no write to the shared row");
  // E8: the question to the database is the right one: runs that name the same filed copy and FILED later (the 'filed' events are
  // numbered in filing order); a run without a filed event is ordered by its finish time
  const q = sql.find((x) => /count\(\*\)/.test(x.text))!;
  assertStringIncludes(q.text, "synthesis_id");
  assertStringIncludes(q.text, "e.type = 'filed'");
  assertStringIncludes(q.text, "THEN coalesce((SELECT max(e.id)"); // the LATEST filing, not the first
  assertStringIncludes(q.text, "e.type = 'filed'), 0) > me.fe"); // U4: a later filing is a LARGER id; the turned-round order would write over the newer run
  assertStringIncludes(q.text, "coalesce(o.finished_at, o.created_at) > me.ft");
  assertEquals(q.args, [copyOf30019e04().id, "11111111-1111-4111-8111-111111111111"]);
});

Deno.test("D10: a hidden (retracted) filed copy is left alone and the step says so; the run's own report is still written", async () => {
  const { pool, sql } = fakePool({ hidden: true });
  assertEquals(await dbStore(pool as never).save(copyOf30019e04(), PATCH), { result: true, stored_report: false, filed_note: "hidden" });
  assertEquals(sql.filter((q) => /^\s*UPDATE public\.sources/.test(q.text)).length, 0);
  // and the write itself carries the condition, in case it is hidden between the check and the write
  const ok = fakePool();
  await dbStore(ok.pool as never).save(copyOf30019e04(), PATCH);
  assertStringIncludes(ok.sql.find((x) => /^\s*UPDATE public\.sources/.test(x.text))!.text, "retraction_committed_at IS NULL");
});

Deno.test("D8: after a successful rewrite the run's record no longer says `missing`: state `rewritten`, the tries kept", async () => {
  const job = copyOf30019e04({ prose: reportMissingText(FINDINGS) });
  (job.result as Record<string, unknown>).report_trace = { state: "missing", reason: "reasoning_only", stopped: null, finish: "length", tries: [{ n: 1 }, { n: 2 }, { n: 3 }], findings_chars: FINDINGS.length, added_ms: 5 };
  const { store, saved } = fakeStore(job);
  await rewriteReport(job.id, { store, chat: model([REPORT]).chat }, { apply: true });
  const t = saved[0].report_trace!;
  assertEquals([t.state, t.reason, t.finish, t.tries.length], ["rewritten", "reasoning_only", "length", 3]);
  // a run with no record (an old one, like 30019e04) gets none invented
  const { store: s2, saved: sv2 } = fakeStore(copyOf30019e04());
  await rewriteReport("j", { store: s2, chat: model([REPORT]).chat }, { apply: true });
  assertEquals(sv2[0].report_trace, undefined);
  // and the SQL stamps it onto the run's result
  const { pool, sql } = fakePool();
  await dbStore(pool as never).save(job, { ...PATCH, report_trace: t });
  assertStringIncludes(String(sql[0].args[1]), '"report_trace":{"state":"rewritten"');
});

Deno.test("T9: the SHARED copy never carries the question's own words (a privacy rule); the run's own report keeps them", async () => {
  const q = "How long does the Harbourlight nine lamp keep its colour overall?";
  const withQuestion = `# Answer\n\nYou asked: ${q} It keeps it for about a thousand hours [Source 1].`;
  const job = { ...copyOf30019e04(), query: q };
  const { store, saved } = fakeStore(job);
  await rewriteReport(job.id, { store, chat: model([withQuestion]).chat }, { apply: true });
  assertStringIncludes(saved[0].prose, "Harbourlight nine lamp keep its colour");
  assert(!saved[0].curator_prose.includes("Harbourlight nine lamp keep its colour"), "the question's words are withheld from the shared copy");
  assertStringIncludes(saved[0].curator_prose, "a thousand hours");
});

Deno.test("E4: a STEERED run asked and filed under its steered question: the shared copy withholds the ORIGIN question's words too", async () => {
  const origin = "Which harbour lantern keeps its amber colour longest in salt air overall?";
  const steered = steeredQuery("only the brass ones", origin, "brass harbour lanterns in salt air");
  assertEquals(steered, `only the brass ones (origin question: ${origin}; current topic: brass harbour lanterns in salt air)`);
  const report = `# Lanterns\n\nYou asked: ${origin} Brass ones keep colour about a thousand hours [Source 1].`;
  const job = { ...copyOf30019e04(), query: "only the brass ones", run_query: steered };
  const { store, saved } = fakeStore(job);
  const m = model([report]);
  await rewriteReport(job.id, { store, chat: m.chat }, { apply: true });
  assertStringIncludes(m.writerCalls()[0].user, `QUESTION: ${steered}`); // the run's own question, as the run asked it
  assertStringIncludes(saved[0].prose, "Which harbour lantern keeps its amber colour longest");
  assert(!saved[0].curator_prose.includes("Which harbour lantern keeps its amber colour longest"), "the origin question's words are withheld from the shared copy");
  // and it is the SAME function and question the run's filing uses (harness.ts): withoutPromptSpans(prose, runQuery)
  assertEquals(saved[0].curator_prose, withoutPromptSpans(saved[0].prose, steered));
});

Deno.test("T10: the report written is the text the fidelity check CORRECTED, not the model's first text", async () => {
  const { store, saved } = fakeStore(copyOf30019e04());
  const check = (_d: unknown, text: string) => Promise.resolve({ rendered: text.replace("about a thousand hours", "CORRECTED hours"), record: { units: 0 } as never });
  await rewriteReport("j", { store, chat: model([REPORT]).chat, check: check as never }, { apply: true });
  assertStringIncludes(saved[0].prose, "CORRECTED hours");
  assert(!saved[0].prose.includes("about a thousand hours"));
  assertStringIncludes(saved[0].curator_prose, "CORRECTED hours");
});

Deno.test("an idea's private report is updated by its job, never by a shared source row", async () => {
  const sql: string[] = [];
  const pool = { connect: () => Promise.resolve({ queryObject: (t: string) => { sql.push(t); return Promise.resolve({ rows: [{ id: 1 }] }); }, release: () => {} }) };
  const job = copyOf30019e04();
  (job.result!.curator as Record<string, unknown>).persist = { report: "private" };
  await dbStore(pool as never).save(job, { prose: "P", rendered: "R", report_type: "r", curator_prose: "C", rewritten: { at: "t", replaced: "nothing", tries: 1, added_ms: 0 } });
  const w = sql.filter((t) => /^\s*UPDATE/.test(t));
  assertEquals(w.length, 2);
  assertStringIncludes(w[1], "research_private_reports");
  assertStringIncludes(w[1], "WHERE job_id = $1::uuid");
  assert(!sql.some((t) => t.includes("public.sources")));
});

// -- F2 (privacy): a steer of a steer is asked and filed under the topic and anchor OF THE TIME, which the steer's own record holds ----------------
function steerPool(o: { steer: { topic_estimate: string; anchor: string } | null; words?: string[] }) {
  const sql: string[] = [];
  const ROOT = "Which harbour lantern keeps its amber colour longest in salt air overall?";
  const pool = {
    connect: () => Promise.resolve({
      queryObject: (text: string) => {
        sql.push(text);
        if (/FROM research_jobs WHERE id = \$1::uuid/.test(text) && /parent_job_id::text AS parent/.test(text)) {
          return Promise.resolve({ rows: [{ ...copyOf30019e04(), query: "and only brass ones", request_kind: "direct", parent: "p-1", root: "r-1", anchor: "and only brass lanterns" }] });
        }
        if (/FROM public\.research_steers WHERE child_job_id/.test(text)) return Promise.resolve({ rows: o.steer ? [o.steer] : [] });
        if (/type = 'topic'/.test(text)) return Promise.resolve({ rows: (o.words ?? []).map((q) => ({ q })) });
        // anything that asks for the tree's topic of TODAY (a later re-estimate) must not be used: it would answer with other words
        if (/topic_estimate FROM public\.research_jobs/.test(text)) return Promise.resolve({ rows: [{ query: ROOT, topic_estimate: "brass lanterns, salt air, long-term colour" }] });
        return Promise.resolve({ rows: [{ id: "x" }] });
      },
      release: () => {},
    }),
  };
  return { pool, sql, ROOT };
}

Deno.test("F2: a steer of a steer: the shared copy withholds the ROOT question's words, from the topic of THEN on the steer's record, not the tree's topic of today", async () => {
  const { pool, ROOT } = steerPool({ steer: { topic_estimate: ROOT_Q, anchor: "and only brass lanterns" } });
  const store = dbStore(pool as never);
  const job = (await store.load("30019e04-0000-4000-8000-000000000001"))!;
  assertEquals(job.run_query, steeredQuery("and only brass ones", "and only brass lanterns", ROOT_Q));
  const report = `# Lanterns\n\nYou asked: ${ROOT} Brass keeps colour about a thousand hours [Source 1].`;
  const saved: ReportPatch[] = [];
  const out = await rewriteReport(job.id, { store: { load: () => Promise.resolve(job), save: (_j, p) => { saved.push(p); return Promise.resolve({ result: true, stored_report: true }); } }, chat: model([report]).chat }, { apply: true });
  assertEquals(out.state, "written");
  assert(!saved[0].curator_prose.includes("harbour lantern keeps its amber colour longest"), "no word of the root question on the shared copy");
  assertStringIncludes(saved[0].prose, "harbour lantern keeps its amber colour longest"); // the run's own report may carry it
});
const ROOT_Q = "Which harbour lantern keeps its amber colour longest in salt air overall?";

Deno.test("R1: the topic the run STARTED with is not the one on the steer's record: no word of any question or topic of the tree reaches the shared copy", async () => {
  const START = "keeping an amber harbour lantern bright through ten winters"; // set while the steer waited in the queue: its record holds an older one
  for (const steer of [{ topic_estimate: "brass lamps", anchor: "and only brass lanterns" }, null]) {
    const { pool, sql, ROOT } = steerPool({ steer, words: [ROOT_Q, "and only brass lanterns", "brass lamps", START] });
    const job = (await dbStore(pool as never).load("30019e04-0000-4000-8000-000000000001"))!;
    const report = `# Lanterns\n\nOn ${START}: ${ROOT} The brass lamps keep colour about a thousand hours [Source 1].`;
    const saved: ReportPatch[] = [];
    await rewriteReport(job.id, { store: { load: () => Promise.resolve(job), save: (_j, p) => { saved.push(p); return Promise.resolve({ result: true, stored_report: true }); } }, chat: model([report]).chat }, { apply: true });
    assert(!saved[0].curator_prose.includes("harbour lantern bright"), "the topic the run started with is withheld");
    assert(!saved[0].curator_prose.includes("keeps its amber colour"), "the root question is withheld");
    assertStringIncludes(saved[0].curator_prose, "The brass lamps keep colour about a thousand hours"); // a short topic blanks nothing by itself
    assertStringIncludes(saved[0].prose, START); // the run's own report keeps everything
    assertStringIncludes(sql.find((t) => /type = 'topic'/.test(t))!, "branch_kind NOT IN ('gap', 'interhub')"); // a claim is no question
  }
});

// -- a short question must not blank a word of the NOTICE in the stored copy: withhold first, put the notice on afterwards ---------------------------
Deno.test("the filed copy of a notice keeps the notice whole whatever the question was; the findings below it are still withheld", () => {
  for (const q of ["report", "the findings", "readable report could not be written", "findings follow"]) {
    const copy = withheldCopy(reportMissingText(`[SOURCED] The ${q} of the lamp is long. [Source 1]`), q);
    assertEquals(copy.split("\n")[0], REPORT_NOTICE, `question: ${q}`);
    assert(startsWithNotice(copy));
  }
  // a report (no notice) is simply withheld
  assertEquals(withheldCopy("# Report\n\nBody", "nothing here"), "# Report\n\nBody");
  // the question's own words, 5 or more in a row, are withheld below the notice
  const q5 = "which harbour lantern keeps its colour longest";
  assert(!withheldCopy(reportMissingText(`You asked: ${q5} overall`), q5).includes("harbour lantern keeps"));
});

// -- F3: the chat message for a run that ended for lack of findings says one true thing about what was kept ---------------------------------------
Deno.test("F3: the WHOLE chat message for empty findings has one sentence about what was kept and does not contradict it; other failures keep their sentence", () => {
  const sentence = "the pages gathered were kept as the run's sources, but no findings, claims or report were written";
  const msg = failedMessage("job-1", `the model wrote no text for the findings after 3 tries (no_text); ${sentence}`, true);
  assertEquals((msg.match(/kept/g) ?? []).length, 1);
  assert(!/nothing was stored/i.test(msg) && !/nothing was grounded/i.test(msg), msg);
  assertStringIncludes(msg, "FAILED: the model wrote no text for the findings");
  assertStringIncludes(msg, "Do NOT answer the question from your own knowledge");
  const other = failedMessage("job-2", "chat 500: boom", false);
  assertStringIncludes(other, "Nothing was grounded and nothing was stored.");
});

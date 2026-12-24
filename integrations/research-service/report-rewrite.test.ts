/**
 * report-rewrite.test.ts - the one documented step that writes the report again for a finished run from its stored
 * findings (rw-report-never-empty): a copy of a run like 30019e04 (findings of ~10,800 characters, a report of 0,
 * status done), with MADE-UP content. No search, no fetch: the only thing the step is given is a model.
 *
 * Run: deno test --allow-net --allow-env --allow-read report-rewrite.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type ReportPatch, rewriteReport, type RewriteStore, type StoredJob } from "./report-rewrite.ts";
import { REPORT_NOTICE, reportMissingText } from "./report-text.ts";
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

Deno.test("a report that arrived between the check and the write is kept: the write says it wrote nothing", async () => {
  const { store } = fakeStore(copyOf30019e04(), { meanwhile: true });
  const out = await rewriteReport("j", { store, chat: model([REPORT]).chat }, { apply: true });
  assertEquals(out.state === "written" && out.wrote, { result: false, stored_report: false });
});

Deno.test("the database write carries the same condition itself: only an empty report or the notice, and only a finished run", async () => {
  const sql: Array<{ text: string; args: unknown[] }> = [];
  const pool = {
    connect: () => Promise.resolve({
      queryObject: (text: string, args: unknown[]) => { sql.push({ text, args }); return Promise.resolve({ rows: [{ id: "x" }] }); },
      release: () => {},
    }),
  };
  const store = dbStore(pool as never);
  const job = copyOf30019e04();
  const patch: ReportPatch = { prose: "P", rendered: "R", report_type: "general-report", curator_prose: "C", rewritten: { at: "t", replaced: "nothing", tries: 1, added_ms: 0 } };
  assertEquals(await store.save(job, patch), { result: true, stored_report: true });
  assertEquals(sql.length, 2);
  for (const q of sql) {
    assertStringIncludes(q.text, "starts_with(ltrim(");
    assertStringIncludes(q.text, "coalesce(");
    assert(q.args.includes(REPORT_NOTICE));
  }
  assertStringIncludes(sql[0].text, "status = 'done'");
  assertStringIncludes(sql[0].text, "UPDATE research_jobs SET result = result ||");
  assertStringIncludes(sql[1].text, "UPDATE public.sources");
  // the stored report copy is the curator's copy, not the chat's
  assertStringIncludes(String(sql[1].args[1]), '"prose_synthesis":"C"');
  // when the run's own write found a report there, the filed copy is not touched either
  sql.length = 0;
  const none = { connect: () => Promise.resolve({ queryObject: (t: string) => { sql.push({ text: t, args: [] }); return Promise.resolve({ rows: [] }); }, release: () => {} }) };
  assertEquals(await dbStore(none as never).save(job, patch), { result: false, stored_report: false });
  assertEquals(sql.length, 1);
});

Deno.test("an idea's private report is updated by its job, never by a shared source row", async () => {
  const sql: string[] = [];
  const pool = { connect: () => Promise.resolve({ queryObject: (t: string) => { sql.push(t); return Promise.resolve({ rows: [{ id: 1 }] }); }, release: () => {} }) };
  const job = copyOf30019e04();
  (job.result!.curator as Record<string, unknown>).persist = { report: "private" };
  await dbStore(pool as never).save(job, { prose: "P", rendered: "R", report_type: "r", curator_prose: "C", rewritten: { at: "t", replaced: "nothing", tries: 1, added_ms: 0 } });
  assertEquals(sql.length, 2);
  assertStringIncludes(sql[1], "research_private_reports");
  assertStringIncludes(sql[1], "WHERE job_id = $1::uuid");
  assert(!sql[1].includes("public.sources"));
});

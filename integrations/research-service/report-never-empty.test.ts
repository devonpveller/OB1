/**
 * report-never-empty.test.ts - a finished research always ends with a readable report, or says at the top that it could
 * not be written (rw-report-never-empty). The whole chain, from the stand-in gateway's answer to what the run hands back
 * and what the curator is given, with the REAL chat() (llm.ts) and the REAL runResearch (harness.ts): only the model,
 * the search, the page fetch and the database are stand-ins.
 *
 * The run is the shape of the live run of 2026-12-23: findings of about 10,800 characters, a report of 0.
 *
 * This file imports no module that the base lacks and states the notice as a literal, so it runs UNCHANGED on the base
 * commit (red there) and on the change (green): `deno test --allow-net --allow-env --allow-read report-never-empty.test.ts`.
 *
 * Run: deno test --allow-net --allow-env --allow-read report-never-empty.test.ts
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { credibilityRows } from "./fixtures/credibility-seeds.ts";
import { type Deps, type FetchResult, type QueryClient, runResearch, type SearchHit } from "./harness.ts";
import { createChat, ModelHealth } from "./llm.ts";
import { renderResult } from "./lib.ts";

const NOTICE = "**The readable report could not be written. The findings follow.**";
const QUERY = "Dell OptiPlex 3050 used purchase: common failure modes, known defects, red flags";
const GOOD = JSON.parse(Deno.readTextFileSync(new URL("./fixtures/search-good-optiplex.json", import.meta.url))).hits as SearchHit[];
const MIN = 60_000;
const NL = String.fromCharCode(10);

function stubClient(): QueryClient {
  return {
    queryObject<T>(sql: string): Promise<{ rows: T[] }> {
      const cred = credibilityRows(sql);
      if (cred) return Promise.resolve({ rows: cred as T[] });
      if (/INSERT INTO public\.sessions/i.test(sql)) return Promise.resolve({ rows: [{ id: "00000000-0000-0000-0000-000000000001" }] as unknown as T[] });
      return Promise.resolve({ rows: [] as T[] });
    },
  };
}

/** ~10,800 characters of cited findings, as the live run had. */
const LINE = (i: number) => `[SOURCED] The OptiPlex 3050 finding number ${i} is reported by the cited page and is stated plainly here. [Source ${1 + (i % 3)}]`;
const FINDINGS = Array.from({ length: 80 }, (_, i) => LINE(i)).join("\n");

type Answer = { content?: string | null; reasoning_content?: string; finish?: string | null; raw?: string; status?: number };
const gatewayBody = (a: Answer): Response => {
  if (a.raw !== undefined) return new Response(a.raw, { status: a.status ?? 200 });
  const message: Record<string, unknown> = {};
  if (a.content !== undefined) message.content = a.content;
  if (a.reasoning_content) message.reasoning_content = a.reasoning_content;
  return new Response(JSON.stringify({ choices: [{ message, ...(a.finish === null ? {} : { finish_reason: a.finish ?? "stop" }) }] }), { status: 200 });
};

interface Rig {
  deps: Deps;
  /** every request the stand-in gateway got for the REPORT WRITER's prompt, in order */
  writer: Array<{ model: string; user: string; body: string }>;
  curator: Array<Record<string, unknown>>;
  /** the order things happened in: "writer" / "curator" */
  order: string[];
}
/** The model stand-in: a real chat() over a fetch that answers each prompt as the gateway would. */
function rig(writerAnswers: Answer[], o: { findings?: string; synth?: Answer[]; open?: number[] } = {}): Rig {
  const writer: Rig["writer"] = [];
  const curator: Rig["curator"] = [];
  const order: string[] = [];
  let synthCalls = 0;
  let t = 1_760_000_000_000;
  const text = (s: string) => gatewayBody({ content: s });
  const gateway = (_url: string, init: RequestInit): Promise<Response> => {
    const raw = String(init.body);
    const req = JSON.parse(raw) as { model: string; messages: Array<{ role: string; content: string }> };
    const sys = req.messages[0].content;
    const user = req.messages[1]?.content ?? "";
    if (sys.includes("ENTAILMENT JUDGE")) return Promise.resolve(text(JSON.stringify({ verdict: "supports" })));
    if (sys.includes("research planner")) return Promise.resolve(text(JSON.stringify({ needs: ["What failure modes are reported?", "What defects are known?"] })));
    if (sys.includes("web-search queries")) return Promise.resolve(text(JSON.stringify({ entity: "OptiPlex 3050", queries: ["OptiPlex 3050 failure modes", "OptiPlex 3050 defects"] })));
    if (sys.includes("already covered by KNOWN CLAIMS")) return Promise.resolve(text(JSON.stringify({ covered: [], gaps: [0, 1] })));
    if (sys.includes("GATHERED SOURCES")) return Promise.resolve(text(JSON.stringify({ covered: [], open: o.open ?? [] })));
    if (sys.includes("research strategist")) return Promise.resolve(text(JSON.stringify({ queries: [] })));
    if (sys.includes("You screen a fetched web page")) return Promise.resolve(text("RELEVANT"));
    if (sys.includes("You screen fetched web content")) return Promise.resolve(text("CLEAN"));
    if (sys.includes("grounded synthesizer")) {
      order.push("synth");
      if (o.synth) return Promise.resolve(gatewayBody(o.synth[Math.min(synthCalls++, o.synth.length - 1)]));
      return Promise.resolve(text(o.findings ?? FINDINGS));
    }
    if (sys.includes("You choose the best REPORT TEMPLATE")) return Promise.resolve(text(JSON.stringify({ template: "general-report" })));
    if (sys.includes("research writer")) {
      writer.push({ model: req.model, user, body: raw });
      order.push("writer");
      const a = writerAnswers[Math.min(writer.length - 1, writerAnswers.length - 1)];
      return Promise.resolve(gatewayBody(a));
    }
    return Promise.resolve(text("{}"));
  };
  const llm = createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "local-large", nothinkSuffix: ":nothink",
    retryBudgetMs: 25 * MIN, downBudgetMs: 3 * MIN, fetchTimeoutMs: 45 * MIN, probeTimeoutMs: MIN, health: new ModelHealth(() => {}),
    now: () => t, sleep: (ms) => { t += ms; return Promise.resolve(); }, log: () => {},
    fetch: gateway as unknown as typeof fetch,
  });
  const deps: Deps = {
    embed: () => Promise.resolve(new Array(1024).fill(0)),
    chat: (s, u, opts) => llm.chat(s, u, opts),
    searchWeb: () => Promise.resolve(GOOD),
    fetchPage: (url: string): Promise<FetchResult> => Promise.resolve({
      page: { url, title: url.replace(/^https?:\/\//, "").slice(0, 60), content: "OptiPlex 3050 ".repeat(120), domain: "example.com" }, outcome: "ok",
    }),
    delegateToCurator: (pkg) => { curator.push(pkg); order.push("curator"); return Promise.resolve({ thread_id: null, persist: {}, claims: {} }); },
  };
  return { deps, writer, curator, order };
}

const REPORT = "# OptiPlex 3050 buyer's report\n\nThe machine has known socket and PSU faults [Source 1]. Check them before buying [Source 2].";
const run = (r: Rig, opts: Record<string, unknown> = {}) => runResearch(r.deps, stubClient(), QUERY, { origin: "owui", ...opts });

// -- the fault, and every way a model answer has no text for the report ---------------------------------------------
const NO_TEXT: Array<[string, Answer]> = [
  ["content missing", {}],
  ["content null", { content: null }],
  ["content blank", { content: "" }],
  ["content only whitespace", { content: "  \n " }],
  ["only reasoning", { content: "", reasoning_content: "I should write a report. First the question... ".repeat(50), finish: "stop" }],
  ["only reasoning, cut off by the length limit", { content: "", reasoning_content: "thinking ".repeat(2000), finish: "length" }],
  ["cut off by length with nothing written", { content: "", finish: "length" }],
  ["an error in the stream (200 with an error body)", { raw: JSON.stringify({ error: { message: "llama-server: slot released" } }) }],
];

for (const [name, answer] of NO_TEXT) {
  Deno.test(`RED FIRST - ${name}: every try is empty -> the run still finishes, the notice is the first line, the findings follow whole`, async () => {
    const r = rig([answer]);
    const res = await run(r);
    assertEquals(res.outcome, "complete");
    assert(res.synthesis.length > 5000, `the findings are complete (${res.synthesis.length} chars)`);
    // the base ends here: prose is "" - a report of 0 characters
    assert(res.prose.trim().length > 0, "the report is not empty");
    assertEquals(res.prose.split("\n")[0], NOTICE, "the first line says so in plain words");
    assertStringIncludes(res.prose, res.synthesis, "the findings follow, whole");
    assertEquals(r.writer.length, 3, "the report step tried three times and no more");
    // what the curator stores is what the reader gets
    assertEquals(r.curator.length, 1);
    assertEquals(String(r.curator[0].prose).split("\n")[0], NOTICE);
    assertStringIncludes(String(r.curator[0].prose), String(r.curator[0].synthesis));
    assertEquals(r.curator[0].report_type, undefined, "no template rendered, so none is claimed");
  });
}

// -- tries ----------------------------------------------------------------------------------------------------------
Deno.test("the second try gets the text: that report ships, no notice, the checks after it ran, the record says it took two tries", async () => {
  const r = rig([{ content: "", reasoning_content: "hm" }, { content: REPORT }]);
  const res = await run(r);
  assertEquals(r.writer.length, 2);
  assertStringIncludes(res.prose, "buyer's report");
  assert(!res.prose.includes("could not be written"), "no notice beside a good report");
  assertStringIncludes(res.prose, "needs answered", "the footer is stamped as on any report");
  assert(res.renderFidelity !== null, "the fidelity check ran on it");
  assert(res.proseUngrounded !== null, "the grounding check ran on it");
  const t = (res as unknown as { reportTrace?: { state: string; tries: unknown[] } }).reportTrace;
  assertEquals([t?.state, t?.tries.length], ["written_after_retry", 2]);
});

Deno.test("the third try is the one without reasoning, and gets the text; the first two kept reasoning", async () => {
  const r = rig([{ content: "" }, { content: null }, { content: REPORT }]);
  const res = await run(r);
  assertEquals(r.writer.map((w) => w.model), ["local-large", "local-large", "local-large:nothink"]);
  assertStringIncludes(res.prose, "buyer's report");
  assert(!res.prose.includes("could not be written"));
});

Deno.test("every try is given the WHOLE findings: the user message is identical and holds them in full", async () => {
  const r = rig([{ content: "" }, { content: "" }, { content: "" }]);
  const res = await run(r);
  assertEquals(new Set(r.writer.map((w) => w.user)).size, 1);
  assertStringIncludes(r.writer[0].user, res.synthesis);
});

// -- ERRORS ARE THE BASE'S BUSINESS: an error of the FIRST report answer is swallowed by the report step as on the base (no try, no other change); the run is finished
// WITHOUT a report, so it now says so at the top: the notice, with the record and the reason
for (const [name, a] of [["500", { raw: "boom", status: 500 }], ["400", { raw: "bad", status: 400 }], ["401", { raw: "key", status: 401 }],
  ["an input too long", { raw: JSON.stringify({ error: { message: "the request exceeds the available context size (n_ctx = 32768)" } }), status: 400 }],
  ["a body cut off", { raw: '{"choices":[{"message":{"content":"# Rep' }]] as Array<[string, Answer]>) {
  Deno.test(`the first report answer is an ERROR (${name}): one call, no retry; the run finishes without a report and the notice says so`, async () => {
    const r = rig([a]);
    const said: string[] = [];
    const res = await runResearch(r.deps, stubClient(), QUERY, { origin: "owui" }, (_p, m) => { said.push(m); return Promise.resolve(); });
    assertEquals(r.writer.length, 1);
    assertEquals(res.outcome, "complete");
    assertEquals(res.prose.split(NL)[0], NOTICE);
    assertStringIncludes(res.prose, res.synthesis);
    const t = (res as unknown as { reportTrace?: { state: string; reason: string; tries: Array<{ outcome: string }> } }).reportTrace;
    assertEquals([t?.state, t?.reason, t?.tries.map((x) => x.outcome)], ["missing", "gateway_error", ["error"]]);
    assert(said.some((m) => /report rendering skipped/.test(m)), said.join(" | "));
  });
}

// -- A RETRY IS A PURE EXTRA: whatever happens in it returns the held outcome (the notice and the findings) and nothing reaches the job layer
for (const [name, second] of [["500", { raw: "boom", status: 500 }], ["400", { raw: "bad", status: 400 }], ["a cut body", { raw: '{"choices":[{"mess' }],
  ["an outage", { raw: "llm-queue: [Errno -3] Temporary failure in name resolution", status: 502 }]] as Array<[string, Answer]>) {
  Deno.test(`the first report answer is empty, the retry meets ${name}: the run is done with the notice and the findings, nothing is raised`, async () => {
    const r = rig([{ content: "" }, second]);
    const res = await run(r);
    assertEquals(res.outcome, "complete");
    assertEquals(res.prose.split(NL)[0], NOTICE);
    assertStringIncludes(res.prose, res.synthesis);
    // (an outage is waited out INSIDE the one retry call, by chat() itself, so the gateway sees several requests; a third try is never made)
    if (name !== "an outage") assertEquals(r.writer.length, 2, "a retry that meets anything ends the retries");
    else assert(!r.writer.some((w) => w.model.endsWith(":nothink")), "no third try");
    assertEquals(r.curator.length, 1);
  });
}

Deno.test("a caller with a deadline of its own gets NO retry of an empty report (the digest reads the findings): the notice at once", async () => {
  const r = rig([{ content: "" }, { content: REPORT }]);
  const res = await run(r, { deadlineAtMs: Date.now() + 3_600_000 });
  assertEquals(r.writer.length, 1);
  assertEquals(res.prose.split(NL)[0], NOTICE);
});

// -- the record -----------------------------------------------------------------------------------------------------
Deno.test("the record holds the reason and the stop reason, and the findings stay complete", async () => {
  const r = rig([{ content: "", reasoning_content: "x".repeat(900), finish: "length" }]);
  const res = await run(r);
  const t = (res as unknown as { reportTrace?: { state: string; reason: string; finish: string; tries: Array<{ n: number; nothink: boolean; outcome: string }>; findings_chars: number } }).reportTrace;
  assertEquals([t?.state, t?.reason, t?.finish], ["missing", "reasoning_only", "length"]);
  assertEquals(t?.tries.map((x) => [x.n, x.nothink, x.outcome]), [[1, false, "empty"], [2, false, "empty"], [3, true, "empty"]]);
  assertEquals(t?.findings_chars, res.synthesis.length);
});

// -- an answer with text at the first try: nothing else changes ----------------------------------------------------
Deno.test("a good first answer: ONE writer call, no notice, no record, the same request as ever", async () => {
  const r = rig([{ content: REPORT }]);
  const res = await run(r);
  assertEquals(r.writer.length, 1);
  assertEquals(r.writer[0].model, "local-large");
  assertEquals(Object.keys(JSON.parse(r.writer[0].body)).sort(), ["messages", "model", "temperature"]);
  assert(!res.prose.includes("could not be written"));
  assertEquals((res as unknown as { reportTrace?: unknown }).reportTrace, undefined);
  assertStringIncludes(res.prose, "buyer's report");
});

Deno.test("the notice is built after the checks and the curator is handed over once, after the last try", async () => {
  const r = rig([{ content: "" }]);
  await run(r);
  assertEquals(r.order.filter((x) => x !== "synth"), ["writer", "writer", "writer", "curator"]);
});

Deno.test("no findings at all: no report to miss, so no notice (the failure notice of an empty search is untouched)", async () => {
  const r = rig([{ content: "" }]);
  r.deps.searchWeb = () => Promise.resolve([]);
  const res = await run(r);
  assertEquals(r.writer.length, 0);
  assert(!res.prose.includes("could not be written"));
});

// -- the same first line where it is read: Open WebUI's message, the stored result, the workbench's reader ------------
Deno.test("Open WebUI's message (renderResult over the run's result): the notice first, the findings, then the sources", async () => {
  const r = rig([{ content: "" }]);
  const res = await run(r);
  const rendered = renderResult({
    synthesis: res.synthesis, prose: res.prose, report_type: res.reportType, cited_sources: res.citedSources, gaps: res.gaps, backstop: res.backstop,
    needs_status: res.needsStatus, search_record: res.searchRecord, gap_pass: res.gapPass, render_fidelity: res.renderFidelity,
  });
  assertEquals(rendered.split(NL)[0], NOTICE);
  assertStringIncludes(rendered, res.synthesis);
  assertStringIncludes(rendered, "**Sources**");
  assert(rendered.indexOf(NOTICE) < rendered.indexOf(res.synthesis) && rendered.indexOf(res.synthesis) < rendered.indexOf("**Sources**"));
  // the workbench reads the report as `prose.trim() || synthesis.trim()` (docker/workbench/src/contracts/repo/research_runs.ts reportOf)
  assertEquals(res.prose.trim().split(NL)[0], NOTICE);
  // and what is stored for the curator (sources.metadata.prose_synthesis) is the same text
  assertEquals(String(r.curator[0].prose).split(NL)[0], NOTICE);
});

// -- the other calls that need text: the findings themselves -------------------------------------------------------------
Deno.test("the findings: an empty answer is asked again (the last time without reasoning); text on the third try is used", async () => {
  const r = rig([{ content: REPORT }], { synth: [{ content: "" }, { content: "", reasoning_content: "thinking" }, { content: FINDINGS }] });
  const res = await run(r);
  assertEquals(r.order.filter((x) => x === "synth").length, 3);
  assertEquals(res.synthesis.length > 5000, true);
  assertStringIncludes(res.prose, "buyer's report");
});

Deno.test("the findings: no text after three tries - a run without any findings is not a finished research: it ends in ERROR, saying why", async () => {
  const r = rig([{ content: REPORT }], { synth: [{ content: "" }] });
  const said: string[] = [];
  const e = await assertRejects(() => runResearch(r.deps, stubClient(), QUERY, { origin: "owui" }, (_p, m) => { said.push(m); return Promise.resolve(); }), Error);
  assertEquals(r.order.filter((x) => x === "synth").length, 3);
  assertEquals((e as { code?: string }).code, "no_findings");
  assertStringIncludes((e as Error).message, "no text for the findings after 3 tries (no_text, stop reason stop); the pages gathered were kept as the run's sources, but no findings, claims or report were written");
  assertEquals(r.writer.length, 0, "no findings, no report to write");
  assertEquals(r.curator.length, 0, "nothing is filed");
  assert(said.some((m) => /the findings could not be written: no text after 3 tries/.test(m)), said.join(" | "));
});

// -- D1: an error of the findings call is an error, as on the base ---------------------------------------------------
for (const [name, status, body] of [["500", 500, "health check timed out"], ["400", 400, "bad request"], ["401", 401, "invalid api key"],
  ["input too long", 400, JSON.stringify({ error: { message: "the request exceeds the available context size (n_ctx = 32768)" } })]] as const) {
  Deno.test(`D1 - the findings call answers ${name}: the run ENDS IN ERROR (as on the base), one call, nothing filed`, async () => {
    const r = rig([{ content: REPORT }], { synth: [{ raw: body, status }] });
    const e = await assertRejects(() => run(r), Error);
    assertEquals(r.order.filter((x) => x === "synth").length, 1, "an error is not an empty answer: no tries");
    assertStringIncludes((e as Error).message, `chat ${status}`);
    assertEquals([r.writer.length, r.curator.length], [0, 0]);
  });
}

Deno.test("the gap-closing pass: a second synthesis with no text never replaces the first one that has text", async () => {
  const THIN = [LINE(1), LINE(2), "[GAP] What thermal issues are reported?"].join(NL);
  const r = rig([{ content: REPORT }], { synth: [{ content: THIN }, { content: "" }], open: [0, 1] });
  const said: string[] = [];
  // the first round finds three pages; the gap-closing pass finds the rest, so a second synthesis is asked for
  let second = false;
  r.deps.searchWeb = () => Promise.resolve(second ? GOOD : GOOD.slice(0, 3));
  const res = await runResearch(r.deps, stubClient(), QUERY, { origin: "owui", dryRun: true }, (_p, m) => { if (/^First pass complete/.test(m)) second = true; said.push(m); return Promise.resolve(); });
  assert(res.gapPass && res.gapPass.added > 0, "the gap-closing pass ran and added sources: " + said.join(" | "));
  assertStringIncludes(res.synthesis, "finding number 1");
  assert(said.some((m) => /the first findings stand/.test(m)), said.join(" | "));
});

// -- T12: an exception that leaves the report step (a stop, a latched outage) still leaves a record and the notice text ------------
Deno.test("T12: a stop that reaches the report step is swallowed by that step as on the base (the job layer ends the run, so nothing is stored or counted); the result carries the record", async () => {
  const r = rig([{ content: REPORT }]);
  const inner = r.deps.chat;
  r.deps.chat = (s, u, o) => {
    if (s.includes("research writer")) return Promise.reject(Object.assign(new Error("cancelled: stop pressed"), { name: "JobCancelled" }));
    return inner(s, u, o);
  };
  const said: string[] = [];
  const res = await runResearch(r.deps, stubClient(), QUERY, { origin: "owui" }, (_p, m) => { said.push(m); return Promise.resolve(); });
  assert(said.some((m) => /report rendering skipped: cancelled: stop pressed/.test(m)), said.join(" | "));
  assertEquals((res as unknown as { reportTrace?: { state: string } }).reportTrace?.state, "missing");
  assertEquals(res.prose.split(NL)[0], NOTICE);
});

Deno.test("the FIRST call of every findings step and of the report is the base's own call: two arguments, no options", async () => {
  const r = rig([{ content: REPORT }]);
  const seen: Array<[string, number]> = [];
  const inner = r.deps.chat;
  r.deps.chat = (s, u, ...rest: Array<unknown>) => {
    if (/grounded synthesizer|research writer/.test(s)) seen.push([/research writer/.test(s) ? "report" : "findings", rest.length]);
    return (inner as (...a: unknown[]) => Promise<string>)(s, u, ...rest);
  };
  await run(r);
  assertEquals(seen, [["findings", 0], ["report", 0]]);
});

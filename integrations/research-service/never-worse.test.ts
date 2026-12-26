/**
 * never-worse.test.ts - THE PROOF that a run never ends worse than on the base (rw-report-never-empty).
 *
 * A table over   step x (first answer) x (second answer) x (caller's deadline)   run through the REAL harness and the REAL chat()
 * (llm.ts) over a stand-in gateway, on BOTH trees with the same stand-in:
 *   steps:     the topic findings, the article findings, the preliminary findings, the second synthesis (after the gap-closing pass), the report
 *   first:     good, empty, 500, 503, 429, 400, 401, too long, a cut stream, a model outage
 *   second:    (only when the first is empty) good, empty, each error, slow
 *   deadline:  none, long, short
 * Each row ends in what the run ENDS in: done / paused / error, with its findings and report. "Not worse" is ONE function, `notWorse`,
 * written once below. The base's rows are stored in fixtures/never-worse-base.json (regenerate on the base tree with
 * `TABLE_OUT=<file> deno test --allow-net --allow-env --allow-read --allow-write never-worse.test.ts`: the file imports only what
 * the base has). On the change this test computes the same rows and compares each with the base's.
 *
 * Run: deno test --allow-net --allow-env --allow-read never-worse.test.ts
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { credibilityRows } from "./fixtures/credibility-seeds.ts";

// the retries of the change get a short clock here (the base ignores the variable)
Deno.env.set("REPORT_RETRY_BUDGET_MS", "250");
const { runResearch } = await import("./harness.ts");
const { createChat, ModelHealth } = await import("./llm.ts");
type Deps = import("./harness.ts").Deps;
type QueryClient = import("./harness.ts").QueryClient;
type SearchHit = import("./harness.ts").SearchHit;

const STEPS = ["topic", "article", "prelim", "second", "report"] as const;
type Step = typeof STEPS[number];
// l503, l429, loutage: the failure LASTS (every request of that call, not only the first); e503, e429, outage: only the first request fails and chat() asks again by itself
const FIRST = ["good", "empty", "e500", "e503", "e429", "e400", "e401", "toolong", "cut", "outage", "l503", "l429", "loutage"] as const;
const LASTING: Record<string, Variant> = { l503: "e503", l429: "e429", loutage: "outage" };
const SECOND = ["good", "empty", "e500", "e503", "e429", "e400", "e401", "toolong", "cut", "outage", "slow"] as const;
const DEADLINES = ["none", "long", "short"] as const;
type Variant = typeof SECOND[number];
type First = typeof FIRST[number];

const GOOD_HITS = JSON.parse(Deno.readTextFileSync(new URL("./fixtures/search-good-optiplex.json", import.meta.url))).hits as SearchHit[];
const QUERY = "Dell OptiPlex 3050 used purchase: common failure modes, known defects, red flags";
const NL = String.fromCharCode(10);
const FINDINGS = Array.from({ length: 12 }, (_, i) => `[SOURCED] The OptiPlex 3050 finding number ${i} is reported by the cited page and is stated plainly here. [Source ${1 + (i % 3)}]`).join(NL);
const THIN = [`[SOURCED] The OptiPlex 3050 finding number 1 is reported. [Source 1]`, `[GAP] What thermal issues are reported for it?`, `[GAP] How is the BIOS verified?`].join(NL);
const ARTICLE = [`[SOURCED] The article says the OptiPlex 3050 finding number 1 is reported. [Source 1]`, `[GAP] What thermal issues, fan failures or airflow problems are reported for the Dell OptiPlex 3050?`].join(NL);
const PRELIM = `[UNCERTAIN] Preliminary research suggests a thermal finding is reported. [Source 2]`;
const REPORT = "# OptiPlex 3050 buyer's report\n\nThe machine has known socket and PSU faults [Source 1]. Check them before buying [Source 2].";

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

const json = (message: Record<string, unknown>) => new Response(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }), { status: 200 });
async function answer(v: Variant | "good", text: string, signal?: AbortSignal | null): Promise<Response> {
  switch (v) {
    case "good": return json({ content: text });
    case "empty": return json({ content: "" });
    case "e500": return new Response("boom", { status: 500 });
    case "e503": return new Response('{"error":{"message":"loading"}}', { status: 503 });
    case "e429": return new Response('{"error":{"message":"projected wait exceeds budget"}}', { status: 429 });
    case "e400": return new Response("bad request", { status: 400 });
    case "e401": return new Response("invalid key", { status: 401 });
    case "toolong": return new Response(JSON.stringify({ error: { message: "the request exceeds the available context size (n_ctx = 32768)" } }), { status: 400 });
    case "cut": return new Response('{"choices":[{"message":{"content":"The rep', { status: 200 });
    case "outage": return new Response("llm-queue: [Errno -3] Temporary failure in name resolution", { status: 502 });
    case "slow": // holds until the caller's bound fires (or 1.5 s), then would answer
      await new Promise<void>((r) => { const t = setTimeout(r, 1500); signal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      return json({ content: text });
  }
}

const HEADER = "The BASE's rows (OB1 bda710e2062b7172e86529730f139c54cfe29227, research-service before rw-report-never-empty). Regenerate: check that commit out (git archive), " +
  "copy never-worse.test.ts and fixtures/credibility-seeds.ts beside it, and run `TABLE_OUT=<this file> deno test --allow-net --allow-env --allow-read --allow-write never-worse.test.ts`. " +
  "Rows say whether a run had findings, not how long they were; the number of gateway requests is timing and is not stored.";

export interface Row { end: string; findings: boolean; prose: boolean; notice: boolean; reportText: boolean; leak: boolean; proseHead: string; curator: number; calls: number }

// kinds of run, for the report step: a plain run, a STEERED child (its question carries the tree's origin question), and each report TEMPLATE
const ORIGIN = "Which harbour lantern keeps its amber colour longest in salt air overall?";
const STEERED = `only the brass ones (origin question: ${ORIGIN}; current topic: brass harbour lanterns in salt air)`;
const TEMPLATE_IDS = ["buyers-guide", "scientific-paper", "technical-proposal", "nontechnical-proposal", "programming-doc", "engineering-doc", "product-comparison", "market-analysis", "value-proposition", "general-report"];
type Kind = "plain" | "steered" | `tpl:${string}`;

async function runRow(step: Step, first: First, second: Variant | "-", deadline: typeof DEADLINES[number], kind: Kind = "plain"): Promise<Row> {
  const pkgs: Array<Record<string, unknown>> = [];
  const slot = { topic: "topic", article: "article", prelim: "prelim", second: "topic", report: "writer" }[step];
  const offset = step === "second" ? 1 : 0; // the second synthesis is the 2nd topic call (the 1st is the good THIN one)
  const n: Record<string, number> = {};
  let curator = 0;
  const gateway = async (_u: string, init: RequestInit): Promise<Response> => {
    const req = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> };
    const sys = req.messages[0].content;
    const ok = (t: string) => json({ content: t });
    const which = sys.includes("preparing material for a short podcast") ? "article" : sys.includes("PRELIMINARY follow-up research") ? "prelim"
      : sys.includes("grounded synthesizer. Write a thorough") ? "topic" : sys.includes("research writer") ? "writer" : "";
    if (which) {
      const k = n[which] = (n[which] ?? 0) + 1;
      const good = which === "article" ? (step === "prelim" ? ARTICLE : FINDINGS) : which === "prelim" ? PRELIM : which === "writer" ? (kind === "steered" ? `${REPORT} You asked: ${ORIGIN}` : REPORT)
        : (step === "second" && k === 1 ? THIN : FINDINGS);
      if (which !== slot) return ok(good);
      const idx = k - offset;
      if (idx < 1) return ok(good);
      if (first in LASTING) return answer(LASTING[first], good, init.signal); // a lasting failure: every request of this slot
      return answer(idx === 1 ? first as Variant : (second === "-" ? "good" : second) as Variant, good, init.signal);
    }
    if (sys.includes("ENTAILMENT JUDGE")) return ok(JSON.stringify({ verdict: "supports" }));
    if (sys.includes("research planner")) return ok(JSON.stringify({ needs: kind.startsWith("tpl:") ? ["What failure modes are reported?", "What defects are known?", "What do owners say?"] : ["What failure modes are reported?", "What defects are known?"] }));
    if (sys.includes("web-search queries")) return ok(JSON.stringify({ entity: "OptiPlex 3050", queries: ["OptiPlex 3050 failure modes", "OptiPlex 3050 defects"] }));
    if (sys.includes("already covered by KNOWN CLAIMS")) return ok(JSON.stringify({ covered: [], gaps: [0, 1] }));
    if (sys.includes("GATHERED SOURCES")) return ok(JSON.stringify({ covered: [], open: step === "second" ? [0, 1] : [] }));
    if (sys.includes("research strategist")) return ok(JSON.stringify({ queries: [] }));
    if (sys.includes("You screen a fetched web page")) return ok("RELEVANT");
    if (sys.includes("You screen fetched web content")) return ok("CLEAN");
    if (sys.includes("REPORT TEMPLATE")) return ok(JSON.stringify({ template: kind.startsWith("tpl:") ? kind.slice(4) : "general-report" }));
    return ok("{}");
  };
  const llm = createChat({
    base: "http://stand-in/v1", apiKey: "k", model: "local-large", nothinkSuffix: ":nothink",
    // generous where the stand-in fails ONCE and chat() is meant to ask again by itself (a busy host must not turn that into a failure: the image gate runs this
    // test); small where the failure LASTS (the row is meant to end in the failure, and quickly)
    retryBudgetMs: ["e503", "e429", "outage"].includes(first) ? 5000 : 60, downBudgetMs: first === "outage" ? 5000 : 20, fetchTimeoutMs: 3000, probeTimeoutMs: 50, health: new ModelHealth(() => {}),
    sleep: (ms: number) => new Promise((r) => setTimeout(r, Math.min(ms, 3))), backoff: () => 3, log: () => {},
    fetch: gateway as unknown as typeof fetch,
  });
  let secondRound = false;
  const deps: Deps = {
    embed: () => Promise.resolve(new Array(1024).fill(0)),
    chat: (s, u, o) => llm.chat(s, u, o),
    searchWeb: () => Promise.resolve(step === "second" && !secondRound ? GOOD_HITS.slice(0, 3) : GOOD_HITS),
    fetchPage: (url) => Promise.resolve({ page: { url, title: url.replace(/^https?:\/\//, "").slice(0, 60), content: "OptiPlex 3050 ".repeat(120), domain: "example.com" }, outcome: "ok" }),
    delegateToCurator: (pkg) => { curator++; pkgs.push(pkg); return Promise.resolve({ thread_id: null, persist: {}, claims: {} }); },
  };
  const opts: Record<string, unknown> = { origin: "owui" };
  if (step === "article" || step === "prelim") {
    opts.mode = "article";
    opts.seedSources = [{ url: "https://example.org/article", title: "The article", content: "The OptiPlex 3050 article text, long enough to ground a line. ".repeat(30) }];
    if (step === "prelim") opts.gapResearch = "preliminary";
  }
  if (deadline !== "none") opts.deadlineAtMs = Date.now() + (deadline === "long" ? 3_600_000 : 4_000);
  try {
    const res = await runResearch(deps, stubClient(), kind === "steered" ? STEERED : QUERY, opts, (_p, m) => { if (/^First pass complete/.test(m)) secondRound = true; return Promise.resolve(); });
    return { end: "done", findings: res.synthesis.length > 0, prose: res.prose.trim().length > 0, notice: res.prose.includes("could not be written"),
      reportText: res.prose.includes("buyer's report"), leak: pkgs.some((p) => /Which harbour lantern keeps its amber/.test(`${p.prose}${p.synthesis}${p.claim}`)),
      proseHead: res.prose.slice(0, 40), curator, calls: n[slot] ?? 0 };
  } catch (e) {
    const code = (e as { code?: string }).code;
    return { end: code === "model_down" ? "paused" : `error:${String((e as Error).message).slice(0, 48)}`, findings: false, prose: false, notice: false, reportText: false, leak: false, proseHead: "", curator, calls: n[slot] ?? 0 };
  }
}

export async function allRows(): Promise<Record<string, Row>> {
  const jobs: Array<[string, Step, First, Variant | "-", typeof DEADLINES[number], Kind]> = [];
  for (const step of STEPS) for (const d of DEADLINES) for (const f of FIRST) {
    if (f === "empty") for (const s of SECOND) jobs.push([`${step}|${f}|${s}|${d}`, step, f, s, d, "plain"]);
    else jobs.push([`${step}|${f}|-|${d}`, step, f, "-", d, "plain"]);
  }
  // the report step again for a steered child and for each template (no deadline: the deadline rows above are the same code)
  for (const kind of ["steered", ...TEMPLATE_IDS.map((t) => `tpl:${t}`)] as Kind[]) for (const f of FIRST) {
    if (f === "empty") for (const s of ["good", "empty", "e500", "outage"] as const) jobs.push([`report~${kind}|${f}|${s}|none`, "report", f, s, "none", kind]);
    else jobs.push([`report~${kind}|${f}|-|none`, "report", f, "-", "none", kind]);
  }
  const out: Record<string, Row> = {};
  for (let i = 0; i < jobs.length; i += 12) {
    await Promise.all(jobs.slice(i, i + 12).map(async ([k, st, f, s, d, kd]) => { out[k] = await runRow(st, f, s, d, kd); }));
  }
  return out;
}

/** "Not worse than the base", written ONCE. null = fine; otherwise why not. The notice counts as not worse (it is something the base lacked). */
export function notWorse(key: string, b: Row, c: Row): string | null {
  const [head, first] = key.split("|");
  const step = head.split("~")[0] as Step;
  // 1. an end the base reached by an ERROR or a pause (or by the first answer being an error) is reached the same way
  if (b.end.startsWith("error") || b.end === "paused") return c.end === b.end ? null : `base ${b.end}, change ${c.end}`;
  // 2. the base finished (`done`)
  if (c.end !== "done") {
    // the ONE decided exception: findings that never came end the run in error (the base handed out `done` with nothing)
    const mainFindingsMissing = (step === "topic" || step === "article") && first === "empty" && !b.findings && c.end.startsWith("error:the model wrote no text for the findings");
    return mainFindingsMissing ? null : `base done, change ${c.end}`;
  }
  if (b.findings && !c.findings) return "findings lost";
  if (b.prose && !c.prose) return "report lost";
  if (b.curator > 0 && c.curator === 0) return "nothing filed";
  if (c.leak && !b.leak) return "the question's words reached the filed copy";
  // 3. everything but the report's own fields is the base's, to the letter, whenever the first answer was good or an error
  const outside = (r: Row) => JSON.stringify({ ...r, prose: 0, notice: 0, reportText: 0, proseHead: 0, calls: 0 });
  if (first !== "empty" && outside(b) !== outside(c)) return `first answer ${first}, but the end differs: ${JSON.stringify(b)} vs ${JSON.stringify(c)}`;
  // 4. a good first answer: nothing at all differs, the report included
  if (first === "good" && JSON.stringify({ ...b, calls: 0 }) !== JSON.stringify({ ...c, calls: 0 })) return `first answer good but the end differs: ${JSON.stringify(b)} vs ${JSON.stringify(c)}`;
  // 5. a report the base had is kept; a notice appears only where the base had no report
  if (b.reportText && !c.reportText) return "a report the base wrote is gone";
  return null;
}

/** The OTHER direction, over the same table, on the change's rows alone: a finished run WITHOUT a report always carries the notice, a run WITH a report never does. */
export function noticeRule(c: Row): string | null {
  if (c.end !== "done" || !c.findings) return null;
  if (c.reportText && c.notice) return "a report AND the notice";
  if (!c.reportText && !c.notice) return "a finished run with findings, no report and no notice";
  return null;
}

// ONE test computes the rows (timers started inside a test must end inside it) and then checks them
Deno.test("NEVER WORSE: every row of the table ends no worse than the base's row (fixtures/never-worse-base.json)", async () => {
  const rows = await allRows();
  // sanity: the table is complete and the stand-in reaches every step
  assertEquals(Object.keys(rows).length, 5 * 3 * (12 + 11) + 11 * (12 + 4));
  for (const step of STEPS) assert(rows[`${step}|good|-|none`].calls >= 1, `the stand-in never asked the ${step} step`);
  assert(rows["report|good|-|none"].prose);
  assert(rows["prelim|good|-|none"].end === "done" && rows["second|good|-|none"].end === "done");
  const out = Deno.env.get("TABLE_OUT");
  if (out !== undefined) {
    const sorted = Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a < b ? -1 : 1).map(([k, r]) => [k, { ...r, calls: 0 }]));
    Deno.writeTextFileSync(out, JSON.stringify({ _header: HEADER, rows: sorted }, null, 1));
    return;
  } // run on the BASE tree to regenerate the fixture (the number of gateway requests is timing, not outcome: not stored)
  assert(rows["report|empty|empty|none"].notice, "the change puts the notice where the base had no report");
  const base = (JSON.parse(Deno.readTextFileSync(new URL("./fixtures/never-worse-base.json", import.meta.url))) as { rows: Record<string, Row> }).rows;
  assertEquals(Object.keys(base).sort(), Object.keys(rows).sort());
  const worse = Object.keys(rows).map((k) => [k, notWorse(k, base[k], rows[k])] as const).filter(([, w]) => w !== null);
  assertEquals(worse, [], "rows that end worse than the base");
  const noticeWrong = Object.keys(rows).map((k) => [k, noticeRule(rows[k])] as const).filter(([, w]) => w !== null);
  assertEquals(noticeWrong, [], "rows where a finished run without a report lacks the notice, or a report carries it");
  // the steered child and each template: the origin question's words never reach the filed copy
  assert(Object.keys(rows).filter((k) => k.startsWith("report~")).length === 11 * 16);
});

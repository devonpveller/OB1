/**
 * personal-reports.e2e.test.ts - rw-personal-reports-private (slot 796) against a LAB database carrying the full initdb
 * chain (796 included), as the production app role (ob_app_memory). run-personal-reports-lab.ps1 runs it in two phases.
 *
 * A 'personal' research request NOT tied to an idea (the owner's own question, request_kind 'personal', the owner's prompt
 * row) and a 'direct' one of another user are queued; the REAL research service (index.ts) runs both through stubs (the
 * gateway, search and the curator are stubs inside this test: no LiteLLM, no network).
 *   phase "ruled" (796 applied):
 *     P1  the rule names the owner of the personal run's report (research_job_report_owner = the owner, no idea);
 *     P2  the second user's every read of it (GET /research/jobs/:id, /tree, /events, the jobs list) carries neither its
 *         report nor its question; the owner reads the report in their own job view;
 *     P3  the direct run (side by side) stays shared: the owner of the personal run reads ITS report (the shared view);
 *     P4  the curator was handed the personal run's package WITH its job id (the curator files it privately by that id).
 *   phase "unruled" (the lab reverted 796 on the same database): the research service FAILS CLOSED - a personal run the
 *     rule no longer covers still shows its report to nobody but its prompt's owner.
 * IGNORED unless PRP_E2E_DB_HOST is set. Never point it at a live database. Counts and pass/fail only, never content.
 */
import { assert, assertEquals, assertFalse } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { Pool } from "postgres";

const DB_HOST = Deno.env.get("PRP_E2E_DB_HOST") ?? "";
const DB_PASSWORD = Deno.env.get("PRP_E2E_DB_PASSWORD") ?? "";
const APP_PASSWORD = Deno.env.get("PRP_E2E_APP_PASSWORD") ?? "";
const PHASE = Deno.env.get("PRP_E2E_PHASE") ?? "";
const SERVICE_DIR: string | URL = Deno.env.get("PRP_E2E_SERVICE_DIR") ?? new URL(".", import.meta.url);
const ignore = !DB_HOST || !PHASE;
const ruled = { ignore: ignore || PHASE !== "ruled", sanitizeOps: false, sanitizeResources: false };
const unruled = { ignore: ignore || PHASE !== "unruled", sanitizeOps: false, sanitizeResources: false };
const SHARED = "e2e-shared-key-000000";
const OWUI = "e2e-owui-key-0000000000", WORKSPACE = "e2e-workspace-key-00000";
const OWNER = "prp-owner-sub-dana";
const BEE = "prp-user-bee-second";
const PQ = "zqPRQm3c5e7a9b";   // the owner's own words in the personal question (private by the owner's choice)
const SYN = "zqSYNm8d2f4b6a";   // a word only the synthesizer writes into the PERSONAL run's report
const SYD = "zqSYDm2e4a6c8b";   // ... and into the DIRECT run's report
const DQ = "zqDRQm1a3c5e7f";    // the second user's direct question
const SEEDP = "personalseedpage", SEEDD = "directseedpage"; // which run's seed page the synthesizer is reading

function pool(user: "postgres" | "ob_app_memory") {
  return new Pool({ hostname: DB_HOST, port: 5432, database: "openbrain", user, password: user === "postgres" ? DB_PASSWORD : APP_PASSWORD }, 2, true);
}
const su = ignore ? null : pool("postgres");
async function q<T = Record<string, unknown>>(p: Pool | null, text: string, args: unknown[] = []): Promise<T[]> {
  const c = await p!.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => Promise<boolean>, ms = 120000): Promise<void> {
  for (let t = 0; t < ms; t += 500) { if (await f()) return; await sleep(500); }
  throw new Error(`timed out: ${what}`);
}

// ── the stubs: the gateway (chat + embeddings), search, the curator ─────────────────────────────────────────────────
const VEC = (() => { const v = new Array(1024).fill(0); v[0] = 1; return v; })();
function stubs() {
  const log = { search: [] as string[], curator: [] as string[] };
  const ac = new AbortController();
  const server = Deno.serve({ port: 0, hostname: "0.0.0.0", signal: ac.signal, onListen: () => {} }, async (req) => {
    const u = new URL(req.url);
    if (u.pathname.endsWith("/observe/queue/estimate")) return Response.json({ max_concurrency: 2, capacity_declared: true });
    if (u.pathname === "/search") {
      log.search.push(u.searchParams.get("q") ?? "");
      return Response.json({ results: [] });
    }
    const raw = await req.text();
    if (u.pathname.endsWith("/ingest/research-package")) {
      log.curator.push(raw);
      return Response.json({ thread_id: null, persist: { sources_written: 0, source_ids: [], report: "private" }, claims: { claimsWritten: 0, filed: [] } });
    }
    if (u.pathname.startsWith("/research/filed")) return Response.json({ filed: null });
    // deno-lint-ignore no-explicit-any
    const body: any = (() => { try { return JSON.parse(raw); } catch { return {}; } })();
    if (u.pathname.endsWith("/embeddings")) return Response.json({ data: [{ embedding: VEC }] });
    const sys = String(body?.messages?.[0]?.content ?? "");
    const user = String(body?.messages?.[1]?.content ?? "");
    if (body?.max_tokens === 1) return Response.json({ choices: [{ message: { content: "ok" } }] });
    let content = "{}";
    if (sys.includes("INJECTION or CLEAN") || sys.includes("You screen fetched web content")) content = "CLEAN";
    else if (sys.includes("RELEVANT or IRRELEVANT") || sys.includes("You screen a fetched web page")) content = "RELEVANT";
    else if (sys.includes("ENTAILMENT JUDGE")) content = JSON.stringify({ verdict: "supports" });
    else if (sys.includes("research planner")) content = JSON.stringify({ needs: ["What is known about garden soil?"] });
    else if (sys.includes("web-search queries")) content = JSON.stringify({ entity: "garden soil", queries: ["garden soil"] });
    else if (sys.includes("grounded synthesizer")) {
      const m = user.includes(SEEDP) ? SYN : user.includes(SEEDD) ? SYD : "zqNONEm0000000";
      content = `[SOURCED] The ${m} soil result was measured in a garden survey of 40 plots. [Source 1]`;
    }
    else if (sys.includes("CURRENT TOPIC")) content = JSON.stringify({ topic: "garden soil" });
    else if (!body?.response_format) content = "A short report.";
    return Response.json({ choices: [{ message: { content } }] });
  });
  return { base: `http://127.0.0.1:${server.addr.port}`, log, async close() { ac.abort(); await server.finished; } };
}
function freePort(): number { const l = Deno.listen({ port: 0, hostname: "127.0.0.1" }); const p = (l.addr as Deno.NetAddr).port; l.close(); return p; }
async function startService(stubBase: string) {
  const port = freePort();
  const child = new Deno.Command(Deno.execPath(), {
    args: ["run", "--unstable-net", "--allow-net", "--allow-env", "index.ts"], cwd: SERVICE_DIR,
    env: {
      PORT: String(port), DB_HOST, DB_PORT: "5432", DB_NAME: "openbrain", DB_USER: "ob_app_memory", DB_PASSWORD: APP_PASSWORD,
      MCP_ACCESS_KEY: SHARED, RESEARCH_CALLERS: `owui-tool=owui:${OWUI};workspace=workspace:${WORKSPACE}`, RESEARCH_SERVICE_CALLERS: "",
      CHAT_API_BASE: `${stubBase}/v1`, EMBEDDING_API_BASE: `${stubBase}/v1`, CURATOR_URL: stubBase, SEARCH_API_BASE: stubBase,
      CHAT_API_KEY: "lab-stub-key", RESEARCH_BRANCH_LLM_KEY: "lab-stub-branch-key", RESEARCH_LANE_REFRESH_MS: "1000",
      FETCH_PROXY_URL: "", OWUI_BASE_URL: "", CALLBACK_MIN_AGE_MS: "0", CURATOR_FILE_ATTEMPTS: "1", BOUNDARY_IDEA_DRAIN_MS: "500",
      CHAT_DOWN_BUDGET_MS: "4000", RESEARCH_MODEL_PROBE_MS: "1000", RESEARCH_MODEL_PROBE_TIMEOUT_MS: "3000", NO_COLOR: "1", WORKSPACE_DEFAULT_SUB: "",
    },
    stdout: "piped", stderr: "piped",
  }).spawn();
  let log = "";
  const pump = async (s: ReadableStream<Uint8Array>) => { for await (const ch of s.pipeThrough(new TextDecoderStream())) log += ch; };
  const pumps = Promise.all([pump(child.stdout), pump(child.stderr)]);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    try { const r = await fetch(`${base}/health`); await r.body?.cancel(); if (r.ok) break; } catch { /* booting */ }
    await sleep(200);
  }
  return { base, get log() { return log; }, async stop() { try { child.kill(); } catch { /* gone */ } await child.status; await pumps.catch(() => {}); } };
}
const read = async (base: string, path: string, who: string) => {
  const r = await fetch(`${base}${path}`, { headers: { "x-brain-key": OWUI, "x-on-behalf-of": who } });
  return { status: r.status, text: await r.text() };
};
const hits = (text: string, words: string[]) => words.filter((w) => text.includes(w));

// the two runs: queued the way a door queues them (the job row and its owner's prompt row in one go)
async function queue(kind: "personal" | "direct", owner: string, question: string, seedWord: string): Promise<string> {
  const id = crypto.randomUUID();
  // strictly its seed page (sources_only: no web search, no brain-wide reuse) - a public page; which one tells the stub
  const options = { queue_origin: "manual", sources_only: true, seed_sources: [{ url: `https://example.org/${seedWord}`, title: "Garden soil survey",
    content: `A garden survey (${seedWord}) measured soil in 40 plots over two seasons and reported the result in detail. `.repeat(6) }] };
  await q(su, `INSERT INTO public.research_jobs (id, status, origin, query, options, request_kind, branch_kind)
               VALUES ($1, 'queued', 'manual', $2, $4::jsonb, $3, 'root')`, [id, question, kind, JSON.stringify(options)]);
  await q(su, `INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, $3)`, [id, owner, question]);
  return id;
}
async function plantRecord(): Promise<{ jP: string; jD: string }> {
  const r = await q<{ v: { jP: string; jD: string } }>(su, `SELECT v FROM public.lab_prp_e2e WHERE k = 'jobs'`);
  return r[0].v;
}
async function readsOf(base: string, j: string, who: string): Promise<string> {
  let all = "";
  for (const s of ["", "/tree", "/events"]) all += (await read(base, `/research/jobs/${j}${s}`, who)).text + "\n";
  all += (await read(base, `/research/jobs?limit=50`, who)).text;
  return all;
}

Deno.test({ name: "ruled: P1-P4 a personal run's report is its owner's alone (rule, reads, the curator's hand-off); a direct run's stays shared", ...ruled, fn: async () => {
  await q(su, `INSERT INTO public.workspace_users (sub, name, email) VALUES ($1, 'Dana Lab', 'dana@example.net'), ($2, 'Bee Second', 'bee@example.net') ON CONFLICT (sub) DO NOTHING`, [OWNER, BEE]);
  const jP = await queue("personal", OWNER, `What is known about my own ${PQ} garden soil?`, SEEDP);
  const jD = await queue("direct", BEE, `What is known about ${DQ} garden soil in general?`, SEEDD);
  await q(su, `CREATE TABLE IF NOT EXISTS public.lab_prp_e2e (k TEXT PRIMARY KEY, v JSONB NOT NULL)`);
  await q(su, `INSERT INTO public.lab_prp_e2e (k, v) VALUES ('jobs', $1::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`, [JSON.stringify({ jP, jD })]);
  const st = stubs();
  const svc = await startService(st.base);
  try {
    await until("both runs finished", async () =>
      (await q<{ n: number }>(su, `SELECT count(*)::int AS n FROM public.research_jobs WHERE id = ANY($1::uuid[]) AND status IN ('done', 'error')`, [[jP, jD]]))[0].n === 2);
    const done = await q<{ id: string; status: string; syn: string }>(su, `SELECT id::text, status, coalesce(result ->> 'synthesis', '') AS syn FROM public.research_jobs WHERE id = ANY($1::uuid[])`, [[jP, jD]]);
    for (const d of done) assert(d.status === "done" && d.syn.includes(d.id === jP ? SYN : SYD), `the run finished with its own report (${d.status})`);
    // P1 the rule
    const ro = await q<{ o: string | null; i: string | null }>(su, `SELECT owner_sub AS o, idea_id::text AS i FROM public.research_job_report_owner($1::uuid)`, [jP]);
    assertEquals(ro.map((r) => [r.o, r.i]), [[OWNER, null]], "P1: the personal run's report is its owner's (no idea)");
    assertEquals((await q(su, `SELECT * FROM public.research_job_report_owner($1::uuid)`, [jD])).length, 0, "P1: the direct run's report has no owner (shared)");
    // P2 the second user reads nothing of it; the owner reads the report
    const bee = await readsOf(svc.base, jP, BEE);
    assertEquals(hits(bee, [SYN, PQ]), [], "P2: the second user's job view, tree, events and list carry neither the report nor the question");
    const mine = await read(svc.base, `/research/jobs/${jP}`, OWNER);
    assertEquals(mine.status, 200);
    assert(String(JSON.parse(mine.text).result?.synthesis ?? "").includes(SYN), "P2: the owner reads the report in their own job view");
    // P3 the direct run, side by side: shared - the personal run's owner (another user) reads its report
    const other = await read(svc.base, `/research/jobs/${jD}`, OWNER);
    assert(other.text.includes(SYD), `P3: another user reads the direct run's report (shared, as before) (${other.status})`);
    assertFalse(other.text.includes(DQ), "P3: but never its owner's question (rw-identity, unchanged)");
    // P4 the curator was handed the personal run with its job id (it files privately by the database's rule)
    const pkg = st.log.curator.map((x) => { try { return JSON.parse(x); } catch { return {}; } }).find((x) => x.job_id === jP);
    assert(pkg, `P4: the curator received the personal run's package with its job id (${st.log.curator.length} package(s))`);
    console.log(`ruled: P1-P4 green; curator packages ${st.log.curator.length}; search calls ${st.log.search.length}`);
  } finally {
    await svc.stop();
    await st.close();
  }
}});

Deno.test({ name: "unruled: without slot 796 the research service fails closed - a personal run's report reaches nobody but its prompt's owner", ...unruled, fn: async () => {
  const { jP, jD } = await plantRecord();
  assertEquals((await q(su, `SELECT * FROM public.research_job_report_owner($1::uuid)`, [jP])).length, 0, "the rule no longer covers the personal run (796 reverted)");
  const st = stubs();
  const svc = await startService(st.base);
  try {
    const bee = await readsOf(svc.base, jP, BEE);
    assertEquals(hits(bee, [SYN, PQ]), [], "the second user still reads neither the report nor the question");
    const mine = await read(svc.base, `/research/jobs/${jP}`, OWNER);
    assert(String(JSON.parse(mine.text).result?.synthesis ?? "").includes(SYN), "the owner still reads it");
    const other = await read(svc.base, `/research/jobs/${jD}`, OWNER);
    assert(other.text.includes(SYD), "the direct run's report stays shared");
    console.log("unruled: fail-closed green");
  } finally {
    await svc.stop();
    await st.close();
  }
}});

Deno.test({ name: "teardown", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => { await su?.end(); } });

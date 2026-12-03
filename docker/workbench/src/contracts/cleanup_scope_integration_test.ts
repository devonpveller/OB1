// deno test src/contracts/cleanup_scope_integration_test.ts - rwr-cleanup-counts-scoped: GET
// /workbench/contract/cleanup/sources answers the CALLER's own dependence on a shared source and nothing of
// another user's. Over a REAL workbench and database, as TWO users.
//
//   S1  user B plants private work that depends on a shared suppressed source - a document linking it
//       (document_link), a reference held by a document of B's (reference_record), a research session of B's
//       (report_session) and a report of B's session that cites it (report_citation). A's whole listing is
//       BYTE-IDENTICAL with and without those rows (counts, blocking, severable, total, erase_allowed).
//   S2  the planted rows are real: the database's own source_dependence() counts them (so S1 is not vacuous)
//   S3  A's own dependence is still reported (her document's link is counted), and B reads his own, not hers
//   L*  the LIVE shape. Production never writes research_jobs.session_id: a persist session is tied to its job by the
//       curator's 'filed' event (payload.session_id) and the job's result.curator.persist; the research service's
//       staging session only by research_admission_trail(job_id, session_id); a started run is a derived job whose
//       owner is its user-start hand-back (slot 780's run_owned_by). Each is planted that way, one at a time, and A's listing must not move.
//   K*  one kind per source, so a mutant that drops any ONE of the four owner filters turns exactly that kind red
//   M*  review 1 (F1): the decision is made on each job ALONE. One report / session tied to BOTH A's job and B's (the same
//       prompt re-files the same synthesis) reads as it would without B's job; B gains nothing of A's; a shared run (service,
//       derived with no owner) and an untied session count for everyone, as before this item
//   F   what cannot be anyone's private work (no job tie, a tie to a missing job, the dead research_jobs.session_id column) is
//       shared and counts for everyone; a job nobody recorded a prompt for is the operator's and counts for neither test user
//   C   a child job (root_job_id = B's run) and a `Documents/` (capital D) legacy_note holder of B's change nothing for A
//   P   volume: 500 listed sources, ~3000 jobs, the listing answers right and its time is recorded
//
// SKIPPED unless DOCS_TEST_BASE and CONTRACT_TEST_DB_HOST are set. contract-test/run-cleanup-scope-tests.ps1 runs
// it in a disposable lab. Never point it at a live stack: it writes rows.
// Environment: DOCS_TEST_BASE, DOCS_TEST_KEY, DOCS_TEST_SUB_HEADER (default X-Test-Sub),
// CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser: plants rows the doors would write).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("DOCS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DOCS_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("DOCS_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;

async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const A = `scope-a-${rnd()}`;
const B = `scope-b-${rnd()}`;
async function call(who: string, method: string, path: string, body?: unknown) {
  const r = await fetch(BASE + path, {
    method, headers: { "content-type": "application/json", "x-brain-key": KEY, [SUB_HEADER]: who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const C = "/workbench/contract";
const LIST = `${C}/cleanup/sources?limit=500`;

const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");
// the curator's filing: the typed 'filed' event names the persist session and the synthesis (rw-curator-filed)
async function tieFiled(job: string, sess: string, syn: string | null) {
  await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload) VALUES ($1, $1, 'filed', 'due_process', $2::jsonb)`,
    [job, JSON.stringify({ synthesis_id: syn, research_key: `scope-${job}`, sources_written: 1, thread_id: null, session_id: sess })]);
}
// a research job in the shape production writes it: no session_id; the owner's prompt row (null owner = nobody recorded one)
async function liveJob(owner: string | null, result: unknown = {}): Promise<string> {
  const job = crypto.randomUUID();
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, result, created_at) VALUES ($1, 'done', 'owui', 'private scope question', $2::jsonb, now())`,
    [job, JSON.stringify(result)]);
  if (owner) await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'private scope question')`, [job, owner]);
  return job;
}
// a started (derived) run: no prompt row; its user-start hand-back is the record of whose it is (slots 420 / 640)
async function startedRun(owner: string): Promise<string> {
  const job = crypto.randomUUID();
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, anchor, caller, request_kind, boundary, progress, result, started_at)
             VALUES ($1, 'done', 'owui', 'A public question formed by the boundary?', 'A public question formed by the boundary?', 'boundary', 'derived', $2::jsonb, '{"phase":"done"}', '{}', now())`,
    [job, JSON.stringify({ version: "b1", lexicon: hex64(), verdict_id: hex64(), topic: "scope" })]);
  await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, 'document', $2, 'user-start', $3, 'queued')`,
    [owner, `documents/${owner}/scope-${rnd()}.md#s1`, job]);
  return job;
}
async function session(): Promise<string> {
  const sess = crypto.randomUUID();
  await sql(`INSERT INTO public.sessions (id, origin_tool, query_text, metadata) VALUES ($1, 'owui', 'research run (the question is private to its owner)', '{"research_key":"scope"}'::jsonb)`, [sess]);
  return sess;
}
async function synthesis(citing: string): Promise<string> {
  const syn = crypto.randomUUID();
  await sql(`INSERT INTO public.sources (id, title, content, content_type, metadata) VALUES ($1, 'private scope report', 'report text', 'research_synthesis', $2::jsonb)`,
    [syn, JSON.stringify({ source_ids: [citing] })]);
  return syn;
}
async function suppressedSource(tag: string): Promise<string> {
  const S = crypto.randomUUID();
  await sql(`INSERT INTO public.sources (id, url, title, content) VALUES ($1, $2, $3, 'probe text')`,
    [S, `https://example.org/cleanup-scope/${tag}/${S}`, `scope ${tag} ${S.slice(0, 8)}`]);
  await sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, 'a chunk')`, [S]);
  const r = await call(A, "POST", `${C}/sources/${S}/suppress`, { reason: `scope ${tag}` });
  assertEquals(r.status, 200, r.text);
  return S;
}
const rowOf = async (who: string, S: string) => (await call(who, "GET", LIST)).json.sources.find((x: any) => x.id === S);
const depOf = async (S: string) => Object.fromEntries((await sql<{ kind: string; n: number }>(
  `SELECT kind, count(*)::int AS n FROM public.source_dependence($1) GROUP BY kind`, [S])).map((r) => [r.kind, r.n]));
// the one check every live-shape case makes: plant B's connection, the database really counts it, A's whole answer is
// byte-identical, and B reads exactly his own
async function bPlantsAndAIsUnmoved(tag: string, kind: string, plant: (S: string) => Promise<void>) {
  const S = await suppressedSource(tag);
  const before = await call(A, "GET", LIST);
  await plant(S);
  assertEquals((await depOf(S))[kind], 1, `the planted ${kind} is real dependence (source_dependence counts it)`);
  const after = await call(A, "GET", LIST);
  assertEquals(after.status, 200, after.text);
  const ra = after.json.sources.find((x: any) => x.id === S);
  console.log(`${tag}: counts after B's ${kind}: ${JSON.stringify(ra.counts)} blocking=${ra.blocking}`);
  assertEquals(after.text, before.text, `${tag}: B's ${kind} moved A's listing`);
  assertEquals(ra.counts[kind] ?? 0, 0, `${tag}: A reads no ${kind}`);
  assertEquals((await rowOf(B, S)).counts[kind] ?? 0, 1, `${tag}: B reads 1 of his own ${kind}`);
  return S;
}

Deno.test({ name: "S1-S3: another user's private dependence on a shared source changes nothing in the caller's cleanup listing", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  // a shared source of this test's own: a chunk and a claim edge, then suppressed
  const S = crypto.randomUUID();
  await sql(`INSERT INTO public.sources (id, url, title, content) VALUES ($1, $2, $3, 'scope text')`,
    [S, `https://example.org/cleanup-scope/${S}`, `scope source ${S.slice(0, 8)}`]);
  await sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, 'a chunk')`, [S]);
  const claim = crypto.randomUUID();
  await sql(`INSERT INTO public.claims (id, text) VALUES ($1, $2)`, [claim, `claim on ${S}`]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [claim, S]);
  assertEquals((await call(A, "POST", `${C}/sources/${S}/suppress`, { reason: "scope test" })).status, 200);

  // A's own private work: a document that links S
  const docA = await call(A, "POST", "/workbench/documents", { title: `scope A ${rnd()}`, body: `See [[source:${S}|it]].` });
  assertEquals(docA.status, 201, docA.text);

  const before = await call(A, "GET", LIST);
  assertEquals(before.status, 200, before.text);
  const rowBefore = before.json.sources.find((x: any) => x.id === S);
  // S3: A's own link is counted
  assertEquals([rowBefore.counts.document_link, rowBefore.counts.chunk, rowBefore.counts.claim_edge], [1, 1, 1], "A's own document link is reported");
  assertEquals(rowBefore.blocking, 3);

  // B's private work, all depending on the same shared source
  const docB = await call(B, "POST", "/workbench/documents", { title: `scope B ${rnd()}`, body: `Mine, [[source:${S}|it]].` });
  assertEquals(docB.status, 201, docB.text);
  const bPath: string = docB.json.path ?? docB.json.document?.path;
  assert(bPath?.startsWith("documents/"), `B's document path: ${docB.text}`);
  // a reference held by B's document (a legacy_note holder counts as dependence; the path is B's)
  const ref = crypto.randomUUID();
  await sql(`INSERT INTO public.reference_records (id, source_id, selectors, provenance, pinned_revision)
             VALUES ($1, $2, $3::jsonb, 'user', 1)`,
    [ref, S, JSON.stringify({ quote: { exact: "scope", prefix: "", suffix: " text" }, position: { start: 0, end: 5 } })]);
  await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number)
             VALUES ('legacy_note', $1, $2, $3, 'cited', 0, 1)`, [bPath, ref, S]);
  // a research session of B's (a job B owns) that holds S, and B's report (a synthesis of that session) citing S
  const sess = crypto.randomUUID(), job = crypto.randomUUID(), syn = crypto.randomUUID();
  await sql(`INSERT INTO public.sessions (id, origin_tool, query_text) VALUES ($1, 'manual', $2)`, [sess, `B private question ${rnd()}`]);
  // the LIVE shape: research_jobs.session_id stays NULL; the 'filed' event ties the persist session (and its report) to the job
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller, created_at)
             VALUES ($1, 'done', 'workspace', 'B private question', 'workspace', now())`, [job]);
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'B private question')`, [job, B]);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
  await tieFiled(job, sess, syn);
  await sql(`INSERT INTO public.sources (id, title, content, content_type, metadata)
             VALUES ($1, 'B private report', 'report text', 'research_synthesis', $2::jsonb)`, [syn, JSON.stringify({ source_ids: [S] })]);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, syn]);

  // S2: the database really counts them
  const raw = Object.fromEntries((await sql<{ kind: string; n: number }>(
    `SELECT kind, count(*)::int AS n FROM public.source_dependence($1) GROUP BY kind`, [S])).map((r) => [r.kind, r.n]));
  assertEquals([raw.document_link, raw.reference_record, raw.report_session, raw.report_citation], [2, 1, 1, 1],
    `the planted rows are real dependence: ${JSON.stringify(raw)}`);

  // S1: A's answer is byte-identical
  const after = await call(A, "GET", LIST);
  assertEquals(after.status, 200, after.text);
  assertEquals(after.text, before.text, "B's private document link / reference / report change nothing in A's listing");

  // S3: B reads his own work (and not A's document)
  const rowB = (await call(B, "GET", LIST)).json.sources.find((x: any) => x.id === S);
  assertEquals([rowB.counts.document_link, rowB.counts.reference_record, rowB.counts.report_session, rowB.counts.report_citation], [1, 1, 1, 1],
    "B's own dependence is reported to B, and A's document link is not");
} });

// ---- L: the live shape, one tie at a time ----
Deno.test({ name: "L1 report_session: B's persist session, tied to B's job only by the curator's 'filed' event, changes nothing in A's listing", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("l1", "report_session", async (S) => {
    const sess = await session();
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    await tieFiled(await liveJob(B), sess, null);
  });
} });

Deno.test({ name: "L2 report_session: tied only by job.result.curator.persist", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("l2", "report_session", async (S) => {
    const sess = await session();
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    await liveJob(B, { curator: { persist: { synthesis_id: null, session_id: sess } } });
  });
} });

Deno.test({ name: "L3 report_session: B's research STAGING session (tied to no job but by the admission trail) changes nothing in A's listing", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("l3", "report_session", async (S) => {
    const sess = await session();
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    const job = await liveJob(B);
    await sql(`INSERT INTO public.research_admission_trail (job_id, session_id, url, url_key, kind) VALUES ($1, $2, $3, $3, 'admitted')`,
      [job, sess, `https://example.org/scope-trail/${sess}`]);
  });
} });

Deno.test({ name: "L4 report_session: a run B STARTED from the Start dialog (derived, no prompt row; the user-start hand-back is the owner)", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("l4", "report_session", async (S) => {
    const sess = await session();
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    await tieFiled(await startedRun(B), sess, null);
  });
} });

Deno.test({ name: "L6 report_citation: B's filed report (a synthesis citing S, a member of B's persist session) changes nothing in A's listing", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("l6", "report_citation", async (S) => {
    const sess = await session(), syn = await synthesis(S);
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, syn]);
    await tieFiled(await liveJob(B), sess, syn);
  });
} });

Deno.test({ name: "L7 report_citation: a synthesis tied to B's job only by the filed event / persist result (not a session member)", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("l7a", "report_citation", async (S) => {
    const syn = await synthesis(S);
    await tieFiled(await liveJob(B), await session(), syn);
  });
  await bPlantsAndAIsUnmoved("l7b", "report_citation", async (S) => {
    const syn = await synthesis(S);
    await liveJob(B, { curator: { persist: { synthesis_id: syn } } });
  });
} });

Deno.test({ name: "L8 report_citation: a report of a run B STARTED (derived, hand-back)", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("l8", "report_citation", async (S) => {
    const sess = await session(), syn = await synthesis(S);
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, syn]);
    await tieFiled(await startedRun(B), sess, syn);
  });
} });

Deno.test({ name: "L9 the caller's OWN live-shape session and report are still counted (A reads 1 of each, B reads none of A's)", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const S = await suppressedSource("l9");
  const sess = await session(), syn = await synthesis(S);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, syn]);
  await tieFiled(await liveJob(A), sess, syn);
  const ra = await rowOf(A, S), rb = await rowOf(B, S);
  assertEquals([ra.counts.report_session, ra.counts.report_citation], [1, 1], "A reads her own research session and report");
  assertEquals([rb.counts.report_session ?? 0, rb.counts.report_citation ?? 0], [0, 0], "B reads none of A's");
  // a run A started is A's too
  const S2 = await suppressedSource("l9b");
  const sess2 = await session();
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess2, S2]);
  await tieFiled(await startedRun(A), sess2, null);
  assertEquals([(await rowOf(A, S2)).counts.report_session, (await rowOf(B, S2)).counts.report_session ?? 0], [1, 0], "a run A started is counted for A and not B");
} });

// ---- M: the decision is made on each job alone (review 1, F1/F2) ----
Deno.test({ name: "M1 report_citation: A's report that B's job (the same prompt, no thread) re-files reads exactly as without B's job; B gains nothing of A's", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const S = await suppressedSource("m1");
  const sess = await session(), syn = await synthesis(S);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, syn]);
  await tieFiled(await liveJob(A), sess, syn);
  const aBefore = await call(A, "GET", LIST), bBefore = await rowOf(B, S);
  assertEquals((await rowOf(A, S)).counts.report_citation, 1, "A reads her own report");
  assertEquals(bBefore.counts.report_citation ?? 0, 0, "B reads none of A's report before his own run");
  // B asks the same prompt: the curator's ON CONFLICT (research_key) hands B's job A's synthesis id
  const sessB = await session();
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sessB, syn]);
  await tieFiled(await liveJob(B), sessB, syn);
  const aAfter = await call(A, "GET", LIST);
  assertEquals(aAfter.text, aBefore.text, "B's job filing A's synthesis id moved A's listing");
  assertEquals((await rowOf(A, S)).counts.report_citation, 1, "A still reads her report");
  assertEquals((await rowOf(B, S)).counts.report_citation, 1, "B reads the report his own job filed");
} });

Deno.test({ name: "M2 report_session: one session tied to A's job and B's job reads as without B's job; B's own job makes it B's too", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const S = await suppressedSource("m2");
  const sess = await session();
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
  await tieFiled(await liveJob(A), sess, null);
  const aBefore = await call(A, "GET", LIST);
  assertEquals((await rowOf(A, S)).counts.report_session, 1, "A reads her session");
  assertEquals((await rowOf(B, S)).counts.report_session ?? 0, 0, "B reads none of A's session before his own job is tied to it");
  await tieFiled(await liveJob(B), sess, null);
  assertEquals((await call(A, "GET", LIST)).text, aBefore.text, "B's job tied to the same session moved A's listing");
  assertEquals((await rowOf(B, S)).counts.report_session, 1, "B reads the session his own job is tied to");
  // the same by the other two links (the persist result and the admission trail)
  const S2 = await suppressedSource("m2b");
  const sess2 = await session();
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess2, S2]);
  await liveJob(A, { curator: { persist: { synthesis_id: null, session_id: sess2 } } });
  const aBefore2 = await call(A, "GET", LIST);
  const jb = await liveJob(B);
  await sql(`INSERT INTO public.research_admission_trail (job_id, session_id, url, url_key, kind) VALUES ($1, $2, $3, $3, 'admitted')`,
    [jb, sess2, `https://example.org/scope-m2/${sess2}`]);
  assertEquals((await call(A, "GET", LIST)).text, aBefore2.text, "B's admission trail on A's session moved A's listing");
} });

Deno.test({ name: "M3 shared runs count for everyone as before this item: a service run's session and report, a derived run nobody owns, an untied session", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const S = await suppressedSource("m3");
  const sSvc = await session(), synSvc = await synthesis(S), sDer = await session(), sUntied = await session();
  for (const x of [sSvc, sDer, sUntied]) await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [x, S]);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sSvc, synSvc]);
  // a research-service caller's run (request_kind 'service'): its service:<caller> prompt is shared
  const svc = await liveJob(null);
  await sql(`UPDATE public.research_jobs SET request_kind = 'service' WHERE id = $1`, [svc]);
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, 'service:digest', 'service:digest', 'digest question')`, [svc]);
  await tieFiled(svc, sSvc, synSvc);
  // a derived run with no hand-back: nobody's
  const der = crypto.randomUUID();
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, anchor, caller, request_kind, boundary, progress, result, started_at)
             VALUES ($1, 'done', 'owui', 'A public question formed by the boundary?', 'A public question formed by the boundary?', 'boundary', 'derived', $2::jsonb, '{"phase":"done"}', '{}', now())`,
    [der, JSON.stringify({ version: "b1", lexicon: hex64(), verdict_id: hex64(), topic: "scope" })]);
  await tieFiled(der, sDer, null);
  for (const who of [A, B, `scope-c-${rnd()}`]) {
    const row = await rowOf(who, S);
    assertEquals([row.counts.report_session, row.counts.report_citation], [3, 1], `${who} reads the shared runs' sessions and the shared report`);
  }
  assert(sUntied);
} });

// ---- F: what cannot be anyone's private work is shared ----
Deno.test({ name: "F no job tie, a tie to a missing job and the dead research_jobs.session_id column are shared (count for everyone); a job nobody recorded a prompt for is the operator's (counts for neither test user)", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const S = await suppressedSource("f");
  const untied = await session(), ownerless = await session(), orphan = await session(), dead = await session(), syn = await synthesis(S), untiedSyn = await synthesis(S);
  for (const x of [untied, ownerless, orphan, dead]) await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [x, S]);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [ownerless, syn]);
  await tieFiled(await liveJob(null), ownerless, syn);
  // a trail row of a job that no longer exists ties the session to nothing
  await sql(`INSERT INTO public.research_admission_trail (job_id, session_id, url, url_key, kind) VALUES ($1, $2, $3, $3, 'admitted')`,
    [crypto.randomUUID(), orphan, `https://example.org/scope-orphan/${orphan}`]);
  // the dead column: research_jobs.session_id is written by nothing in production and is NOT a tie, even to B's own job
  await sql(`UPDATE public.research_jobs SET session_id = $2 WHERE id = $1`, [await liveJob(B), dead]);
  const dep = await depOf(S);
  assertEquals([dep.report_session, dep.report_citation], [4, 2], `the planted sessions and reports are real dependence: ${JSON.stringify(dep)}`);
  for (const who of [A, B]) {
    const row = await rowOf(who, S);
    assertEquals([row.counts.report_session, row.counts.report_citation], [3, 1], `${who}: untied, orphan and dead-column sessions and the untied report are shared; the operator's ownerless run's session and report are not`);
  }
  assert(untied && untiedSyn);
} });

// ---- C: a child job, and a Documents/ holder ----
Deno.test({ name: "C1 a child job (root_job_id = B's run) that files a session changes nothing in A's listing", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("c1", "report_session", async (S) => {
    const sess = await session();
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    const root = await liveJob(B);
    const child = crypto.randomUUID();
    await sql(`INSERT INTO public.research_jobs (id, status, origin, query, root_job_id, parent_job_id, branch_kind, rooted_step_id, anchor, created_at) VALUES ($1, 'done', 'owui', 'child step', $2, $2, 'steer', 's1', 'child anchor', now())`, [child, root]);
    await tieFiled(child, sess, null);
  });
} });

Deno.test({ name: "C2 a legacy_note holder under `Documents/` (capital D) that is B's changes nothing in A's listing; B reads it", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await bPlantsAndAIsUnmoved("c2", "reference_record", async (S) => {
    const d = await call(B, "POST", "/workbench/documents", { title: `scope B caps ${rnd()}`, body: `plain` });
    assertEquals(d.status, 201, d.text);
    const p: string = d.json.path ?? d.json.document?.path;
    const caps = "Documents/" + p.slice("documents/".length);
    const ref = crypto.randomUUID();
    await sql(`INSERT INTO public.reference_records (id, source_id, selectors, provenance, pinned_revision) VALUES ($1, $2, $3::jsonb, 'user', 1)`,
      [ref, S, JSON.stringify({ quote: { exact: "scope", prefix: "", suffix: " text" }, position: { start: 0, end: 5 } })]);
    await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number) VALUES ('legacy_note', $1, $2, $3, 'cited', 0, 1)`, [caps, ref, S]);
  });
} });

// ---- K: one kind per source (a mutant dropping ONE owner filter turns exactly that kind red) ----
const kinds: Record<string, (S: string) => Promise<void>> = {
  document_link: async (S) => {
    const d = await call(B, "POST", "/workbench/documents", { title: `scope B ${rnd()}`, body: `[[source:${S}|it]]` });
    assertEquals(d.status, 201, d.text);
  },
  reference_record: async (S) => {
    const d = await call(B, "POST", "/workbench/documents", { title: `scope B holder ${rnd()}`, body: `plain` });
    assertEquals(d.status, 201, d.text);
    const p: string = d.json.path ?? d.json.document?.path;
    const ref = crypto.randomUUID();
    await sql(`INSERT INTO public.reference_records (id, source_id, selectors, provenance, pinned_revision) VALUES ($1, $2, $3::jsonb, 'user', 1)`,
      [ref, S, JSON.stringify({ quote: { exact: "scope", prefix: "", suffix: " text" }, position: { start: 0, end: 5 } })]);
    await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number) VALUES ('legacy_note', $1, $2, $3, 'cited', 0, 1)`, [p, ref, S]);
  },
  report_session: async (S) => {
    const sess = await session();
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    await tieFiled(await liveJob(B), sess, null);
  },
  report_citation: async (S) => {
    const sess = await session(), syn = await synthesis(S);
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, syn]);
    await tieFiled(await liveJob(B), sess, syn);
  },
};
const kindSources: Record<string, string> = {};
for (const [kind, plant] of Object.entries(kinds)) {
  Deno.test({ name: `K ${kind}: B's ${kind} alone changes nothing in A's listing (B reads 1)`, ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
    kindSources[kind] = await bPlantsAndAIsUnmoved(`k-${kind}`, kind, plant);
  } });
}

Deno.test({ name: "E a fresh user C reads only shared counts on every K source (all four private kinds 0)", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const r = await call(`scope-c-${rnd()}`, "GET", LIST);
  assertEquals(r.status, 200, r.text);
  for (const [kind, S] of Object.entries(kindSources)) {
    const row = r.json.sources.find((x: any) => x.id === S);
    assert(row, `C sees source ${kind}`);
    for (const k of ["document_link", "reference_record", "report_session", "report_citation"]) {
      assertEquals(row.counts[k] ?? 0, 0, `C's ${k} count on the ${kind} source`);
    }
    assertEquals(row.counts.chunk, 1, `C reads the shared chunk on the ${kind} source`);
  }
} });

// ---- P: volume (review 1, F3). Runs LAST: its sources are the newest, so they would crowd the K sources out of the E case's page ----
Deno.test({ name: "P 500 listed sources, ~3000 jobs, 1500 sessions: the listing is right for A and B and its time is recorded", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const tag = rnd(), N = 500; // the route's limit is 500, so every perf source is on the page
  const id = (kind: string, i: string) => `md5('${tag}-${kind}-' || ${i})::uuid`;
  await sql(`INSERT INTO public.sources (id, url, title, content, retraction_committed_at, suppression_reason)
             SELECT ${id("src", "i::text")}, 'https://example.org/perf/${tag}/' || i, 'perf ' || i, 'probe text', now() + (i * interval '1 millisecond'), 'perf'
               FROM generate_series(1, ${N}) i`);
  // k = 0: a session of A's job (filed event); k = 1: a session of B's job (persist result); k = 2: an untied session
  await sql(`INSERT INTO public.sessions (id, origin_tool, query_text) SELECT ${id("sess", "i || '-' || k")}, 'manual', 'perf session' FROM generate_series(1, ${N}) i, generate_series(0, 2) k`);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) SELECT ${id("sess", "i || '-' || k")}, ${id("src", "i::text")} FROM generate_series(1, ${N}) i, generate_series(0, 2) k`);
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller, created_at, result)
             SELECT ${id("job", "i || '-' || k")}, 'done', 'workspace', 'perf', 'workspace', now(),
                    CASE WHEN k = 1 THEN jsonb_build_object('curator', jsonb_build_object('persist', jsonb_build_object('session_id', ${id("sess", "i || '-' || k")}::text))) ELSE '{}'::jsonb END
               FROM generate_series(1, ${N}) i, generate_series(0, 1) k`);
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt)
             SELECT ${id("job", "i || '-' || k")}, CASE WHEN k = 0 THEN $1 ELSE $2 END, CASE WHEN k = 0 THEN $1 ELSE $2 END, 'perf'
               FROM generate_series(1, ${N}) i, generate_series(0, 1) k`, [A, B]);
  // one 'filed' event per job (uq_research_job_events_filed; the CHECK wants synthesis_id and research_key): A's job files its session, and the report of every even
  // source; B's job (its session is tied by its persist result) files the report of every odd source
  await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload)
             SELECT ${id("job", "i || '-0'")}, ${id("job", "i || '-0'")}, 'filed', 'due_process',
                    jsonb_build_object('session_id', ${id("sess", "i || '-0'")}::text, 'synthesis_id', CASE WHEN i % 2 = 0 THEN ${id("syn", "i::text")}::text END, 'research_key', 'perf-' || i || '-a', 'thread_id', NULL::text, 'sources_written', 1)
               FROM generate_series(1, ${N}) i`);
  await sql(`INSERT INTO public.sources (id, title, content, content_type, metadata)
             SELECT ${id("syn", "i::text")}, 'perf report', 'report', 'research_synthesis', jsonb_build_object('source_ids', jsonb_build_array(${id("src", "i::text")}::text))
               FROM generate_series(1, ${N}) i`);
  await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload)
             SELECT ${id("job", "i || '-1'")}, ${id("job", "i || '-1'")}, 'filed', 'due_process',
                    jsonb_build_object('synthesis_id', CASE WHEN i % 2 = 1 THEN ${id("syn", "i::text")}::text END, 'research_key', 'perf-' || i || '-b', 'thread_id', NULL::text, 'sources_written', 1)
               FROM generate_series(1, ${N}) i`);
  // filler jobs so the job tables are a realistic size (some with the persist shape, none tied to a listed source)
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller, created_at, result)
             SELECT ${id("fill", "i::text")}, 'done', 'workspace', 'filler', 'workspace', now(),
                    jsonb_build_object('curator', jsonb_build_object('persist', jsonb_build_object('session_id', ${id("fsess", "i::text")}::text, 'synthesis_id', ${id("fsyn", "i::text")}::text)))
               FROM generate_series(1, 2000) i`);
  const times: Record<string, number> = {};
  for (const who of [A, B]) {
    const t0 = performance.now();
    const r = await call(who, "GET", LIST);
    times[who] = Math.round(performance.now() - t0);
    console.log(`P: ${who === A ? "A" : "B"}'s GET cleanup/sources?limit=500 over ${N} listed sources, ${N * 2 + 2000} jobs: ${times[who]} ms`);
    assertEquals(r.status, 200, r.text);
    const rows = r.json.sources.filter((x: any) => String(x.url ?? "").includes(`/perf/${tag}/`));
    assertEquals(rows.length, N, "every perf source is listed");
    for (const row of rows) {
      const i = Number(String(row.url).split("/").pop());
      assertEquals(row.counts.report_session, 2, `${who} source ${i}: its own session plus the untied one`);
      assertEquals(row.counts.report_citation ?? 0, (i % 2 === 0) === (who === A) ? 1 : 0, `${who} source ${i}: the report counts for its own owner only`);
    }
  }
  // the isolation sweep runs after this file in the same lab and harvests ids from A's listing: 500 extra listed sources would
  // be re-suppressed by its routes and push its own planted source off the page. Leave the listing as found.
  await sql(`UPDATE public.sources SET retraction_committed_at = NULL, suppression_reason = NULL WHERE url LIKE $1`, [`https://example.org/perf/${tag}/%`]);
  console.log(`P: GET cleanup/sources?limit=500 over ${N} listed sources, ~${N * 2 + 2000} jobs, ${N * 3} sessions: A ${times[A]} ms, B ${times[B]} ms`);
  for (const who of [A, B]) assert(times[who] < 15000, `${who}: the listing took ${times[who]} ms (bar 15000)`);
} });

Deno.test({ name: "close the pool", ignore, fn: async () => { await pool!.end(); }, sanitizeOps: false, sanitizeResources: false });

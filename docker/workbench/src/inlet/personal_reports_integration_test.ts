// deno test src/inlet/personal_reports_integration_test.ts - slot 796 (research-workbench rw-personal-reports-private): a
// research run a person chose to run privately (request kind 'personal') keeps its report and every claim drawn from it
// private to that person on every shared read - also when the run is not tied to an idea.
//
// SKIPPED unless PRP_PHASE, PRP_WB and CONTRACT_TEST_DB_HOST are set. contract-test/run-personal-reports-lab.ps1 runs it in
// phases on a DISPOSABLE internal network, around psql runs of init- / revert- / check-personal-reports-private.sql:
//   plant     (after the lab REVERTED the chain's 796: the rule knows only the idea shapes) B's personal run filed the way the
//             persist door and the curator filed it before 796 - a SHARED synthesis, its claims in the shared table, their
//             edges, a contradicts edge onto a shared claim, another job's reuse list naming one, its wiki leaf, a page
//             linking it, a page carrying a claim's sentence, a corroboration line, its thread; an ownerless personal run;
//             a personal report a shared job also filed; the controls - a 'direct' and a 'derived' run, filed shared
//   red       before 796: every [leak] / [db] case FAILS; every [control] / [owner] / [regress] case passes
//   migrated  after 796: every case passes (a new personal filing the persist door's and the curator's way included)
// Identities: B is the owner (PRP_B); A (PRP_A) another user; C (PRP_C) an admin signed in (forward-auth, the admin group) who
// owns nothing; the lane (no identity header: the default subject the MCP lanes act as); a service key.
// Every red / migrated case first asserts the plant LANDED. Only counts, route names and pass/fail are printed, never a
// report's or a claim's text. Never point it at a live stack.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const PHASE = Deno.env.get("PRP_PHASE") ?? "";
const WB = (Deno.env.get("PRP_WB") ?? "").replace(/\/+$/, "");          // header-identity workbench
const WB_FA = (Deno.env.get("PRP_WB_FA") ?? "").replace(/\/+$/, "");    // forward-auth (signed-in) workbench
const KEY = Deno.env.get("PRP_KEY") ?? "";
const DOOR = Deno.env.get("PRP_DOOR") ?? "";
const SVC_KEY = Deno.env.get("PRP_SVC_KEY") ?? "";
const A = Deno.env.get("PRP_A") ?? "";
const B = Deno.env.get("PRP_B") ?? "";
const C = Deno.env.get("PRP_C") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const off = !PHASE || !WB || !HOST || !A || !B;
const pool = !off
  ? new Pool({
    hostname: HOST!, port: 5432, database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 2, true)
  : null;
// the services' REAL login (ob_app_memory, non-superuser), as the persist door and the curator connect
const APP_PW = Deno.env.get("PRP_APP_PASSWORD") ?? "";
const appPool = !off && APP_PW
  ? new Pool({ hostname: HOST!, port: 5432, database: "openbrain", user: "ob_app_memory", password: APP_PW }, 2, true)
  : null;
const t = (phases: string[], name: string, fn: () => Promise<void>) =>
  Deno.test({ name: `[${phases.join("|")}] ${name}`, ignore: off || !phases.includes(PHASE), fn, sanitizeOps: false, sanitizeResources: false });
const BOTH = ["red", "migrated"];

// deno-lint-ignore no-explicit-any
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
// one transaction as a role, always rolled back (a probe changes nothing)
// deno-lint-ignore no-explicit-any
async function probe<T = Record<string, any>>(role: string | null, text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    await c.queryObject("BEGIN");
    if (role) await c.queryObject(`SET LOCAL ROLE ${role}`);
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    try { await c.queryObject("ROLLBACK"); } catch { /* broken */ }
    c.release();
  }
}
// as the services' real login; commit = false rolls back
// deno-lint-ignore no-explicit-any
async function asApp<T = Record<string, any>>(text: string, args: unknown[] = [], commit = false): Promise<T[]> {
  if (!appPool) throw new Error("PRP_APP_PASSWORD is not set: the services' real login is required");
  const c = await appPool.connect();
  try {
    await c.queryObject("BEGIN");
    const rows = (await c.queryObject<T>(text, args)).rows;
    await c.queryObject(commit ? "COMMIT" : "ROLLBACK");
    return rows;
  } catch (e) {
    try { await c.queryObject("ROLLBACK"); } catch { /* broken */ }
    throw e;
  } finally { c.release(); }
}
async function errCode(fn: () => Promise<unknown>): Promise<string> {
  try { await fn(); return ""; } catch (e) { return String((e as { fields?: { code?: string } }).fields?.code ?? (e as Error).message); }
}
const rnd = () => crypto.randomUUID().slice(0, 8);
const VEC = `[${Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)).join(",")}]`; // the lab embedder's vector
const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");

// the lab signer: Authentik's outpost token (HS256 with the lab proxy provider's client secret)
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encJ = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
async function token(sub: string, groups: string[]): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: Deno.env.get("PRP_FA_ISSUER"), aud: Deno.env.get("PRP_FA_CLIENT"), sub, iat: now, exp: now + 3600, name: sub, preferred_username: sub, groups };
  const data = `${encJ({ alg: "HS256", typ: "JWT" })}.${encJ(claims)}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(Deno.env.get("PRP_FA_SECRET") ?? ""), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}
type Viewer = { name: string; base: string; headers: () => Promise<Record<string, string>> };
const VIEWERS_NOT_B: Viewer[] = [
  { name: "A", base: WB, headers: () => Promise.resolve({ "x-brain-key": KEY, "X-Test-Sub": A }) },
  { name: "lane", base: WB, headers: () => Promise.resolve({ "x-brain-key": KEY }) },
  { name: "service", base: WB, headers: () => Promise.resolve({ "x-brain-key": SVC_KEY }) },
  ...(WB_FA ? [
    { name: "A signed in", base: WB_FA, headers: async () => ({ "x-brain-key": DOOR, "x-authentik-jwt": await token(A, ["lab-users"]) }) },
    { name: "admin C signed in", base: WB_FA, headers: async () => ({ "x-brain-key": DOOR, "x-authentik-jwt": await token(C, ["lab-users", "lab-admins"]) }) },
  ] : []),
];
const B_VIEWERS: Viewer[] = [
  { name: "B", base: WB, headers: () => Promise.resolve({ "x-brain-key": KEY, "X-Test-Sub": B }) },
  ...(WB_FA ? [{ name: "B signed in", base: WB_FA, headers: async () => ({ "x-brain-key": DOOR, "x-authentik-jwt": await token(B, ["lab-users"]) }) }] : []),
];
async function get(v: Viewer, path: string) {
  const r = await fetch(v.base + path, { headers: await v.headers() });
  const text = await r.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, json };
}

// deno-lint-ignore no-explicit-any
type Plant = Record<string, any>;
async function plant(): Promise<Plant> {
  const r = await sql<{ v: Plant }>(`SELECT v FROM public.lab_prp_plant WHERE k = 'plant'`).catch(() => [] as { v: Plant }[]);
  const p = r[0]?.v;
  if (!p || !p.R) throw new Error("plant did not land: no plant record");
  await landed(p);
  return p;
}
// the plant is where the phase expects it (in its shared table, an owner store or an archive) - before any absence check
async function landed(p: Plant): Promise<void> {
  const n = (await sql<{ syn: number; cl: number; jobs: number; pages: number }>(
    `SELECT (SELECT count(*)::int FROM unnest($1::uuid[]) x
              WHERE EXISTS (SELECT 1 FROM public.sources s WHERE s.id = x)
                 OR EXISTS (SELECT 1 FROM public.research_report_isolation_archive a WHERE a.action = 's' AND a.source_id = x AND a.restored_at IS NULL)) AS syn,
            (SELECT count(*)::int FROM unnest($2::uuid[]) x
              WHERE EXISTS (SELECT 1 FROM public.claims c WHERE c.id = x)
                 OR EXISTS (SELECT 1 FROM public.inlet_private_claims c WHERE c.id = x)
                 OR EXISTS (SELECT 1 FROM public.private_report_claims_archive a WHERE a.action IN ('k', 'x') AND a.ref = x::text AND a.restored_at IS NULL)) AS cl,
            (SELECT count(*)::int FROM public.research_jobs WHERE id = ANY($3::uuid[])) AS jobs,
            (SELECT count(*)::int FROM unnest($4::text[]) x
              WHERE EXISTS (SELECT 1 FROM public.wiki_pages w WHERE w.slug = x)
                 OR EXISTS (SELECT 1 FROM public.research_report_isolation_archive a WHERE a.action = 'w' AND a.row_data ->> 'slug' = x AND a.restored_at IS NULL)
                 OR EXISTS (SELECT 1 FROM public.private_report_claims_archive a WHERE a.action = 'w' AND a.ref = x AND a.restored_at IS NULL)) AS pages`,
    [[p.synB, p.synO, p.synMix, p.synDir, p.synDer], [p.b1, p.b2, p.o1, p.m1, p.d1, p.der1, p.ctl], [p.jB, p.jO, p.jM, p.jD2, p.jDir, p.jDer, p.jSt],
     [p.leaf, p.linkPage, p.claimPage, p.clean]]))[0];
  const want = { syn: 5, cl: 7, jobs: 7, pages: 4 };
  if (JSON.stringify(n) !== JSON.stringify(want)) throw new Error(`plant did not land: ${JSON.stringify(n)} (want ${JSON.stringify(want)})`);
}

// ── plant: the pre-796 shape ─────────────────────────────────────────────────────────────────────────────────────────
t(["plant"], "plant B's personal run filed shared (the pre-796 persist door and curator), an ownerless one, a mixed one, and the direct / derived controls", async () => {
  const R = rnd();
  const w = { b: `prpb${R}`, o: `prpo${R}`, mix: `prpmix${R}`, dir: `prpdir${R}`, der: `prpder${R}`, ctl: `prpctl${R}`, q: `prpq${R}`, bnew: `prpbnew${R}` };
  const one = async (q: string, args: unknown[] = []) => (await sql<{ id: string }>(q, args))[0].id;
  const thread = (name: string) => one(`INSERT INTO public.threads (name, description, status, slug) VALUES ($1, $2, 'active', $3) RETURNING id::text AS id`,
    [name, `Research on: ${name}`, name.toLowerCase().replace(/[^a-z0-9]+/g, "-")]);
  const tB = await thread(`Personal thread ${w.b}`);
  const tC = await thread(`Shared thread ${R}`);
  const src = (title: string) => one(`INSERT INTO public.sources (title, content, content_type, url) VALUES ($1, $2, 'web_article', $3) RETURNING id::text AS id`,
    [title, `shared page text ${title} `.repeat(4), `https://example.org/prp-${R}/${title.replace(/\W+/g, "-")}`]);
  const s1 = await src(`Shared source one ${R}`);
  const s2 = await src(`Shared source two ${R}`);
  const synth = (key: string, title: string, body: string, notebook: string | null) => one(
    `INSERT INTO public.sources (title, content, content_type, research_key, research_query, notebook, embedding) VALUES ($1, $2, 'research_synthesis', $3, $1, $4, $5::vector) RETURNING id::text AS id`,
    [title, body, key, notebook, VEC]);
  const claim = async (text: string, th: string | null, synthesis: string | null) => {
    const id = await one(`SELECT f.id::text AS id FROM public.find_or_create_claim($1, $2::uuid, $3::uuid, 'sourced', NULL, NULL, $4::vector, '{"claim_kind":"descriptive"}'::jsonb) f`,
      [text, th, synthesis, VEC]);
    await sql(`SELECT public.link_claim_to_source($1::uuid, $2::uuid, 'states', 1.0)`, [id, s1]);
    return id;
  };
  const job = async (kind: string, owner: string | null, query: string, result: unknown, extra: { root?: string } = {}) => {
    const id = crypto.randomUUID();
    if (kind === "derived") {
      await sql(`INSERT INTO public.research_jobs (id, status, origin, query, anchor, caller, request_kind, boundary, progress, result, started_at, finished_at)
                 VALUES ($1, 'done', 'owui', $2, $2, 'boundary', 'derived', $3::jsonb, '{"phase":"done"}', $4::jsonb, now(), now())`,
        [id, query, JSON.stringify({ version: "b1", lexicon: hex64(), verdict_id: hex64(), topic: "prp" }), JSON.stringify(result)]);
    } else if (extra.root) {
      await sql(`INSERT INTO public.research_jobs (id, status, origin, query, anchor, request_kind, branch_kind, root_job_id, parent_job_id, rooted_step_id, result, finished_at)
                 VALUES ($1, 'done', 'manual', $2, $2, $3, 'steer', $4, $4, 'synthesize', $5::jsonb, now())`, [id, query, kind, extra.root, JSON.stringify(result)]);
    } else {
      await sql(`INSERT INTO public.research_jobs (id, status, origin, query, request_kind, branch_kind, result, finished_at)
                 VALUES ($1, 'done', 'manual', $2, $3, 'root', $4::jsonb, now())`, [id, query, kind, JSON.stringify(result)]);
    }
    if (owner) await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, $3)`, [id, owner, query]);
    return id;
  };
  const filed = (j: string, syn: string, th: string | null) => sql(
    `INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload) VALUES ($1, $1, 'filed', 'due_process', $2::jsonb)`,
    [j, JSON.stringify({ synthesis_id: syn, research_key: `prp-${j}`, sources_written: 1, thread_id: th, session_id: null })]);

  // the controls first: A's DIRECT run and a DERIVED run, each filed shared, each with a claim
  const synDir = await synth(`rk-prp-dir-${R}`, `Direct report ${R}`, `A direct run. The ${w.dir} delta result was measured twice in 2024.`, `Shared thread ${R}`);
  const d1 = await claim(`The ${w.dir} delta result was measured twice in 2024.`, tC, synDir);
  const ctl = await claim(`The ${w.ctl} control result was replicated by three independent groups.`, tC, synDir);
  const synDer = await synth(`rk-prp-der-${R}`, `Derived report ${R}`, `A derived run. The ${w.der} epsilon result held in a field study of 90 homes.`, null);
  const der1 = await claim(`The ${w.der} epsilon result held in a field study of 90 homes.`, tC, synDer);
  const jDer = await job("derived", null, `A public question ${R}?`, { outcome: "answered", synthesis: "a derived report", curator: { persist: { synthesis_id: synDer } } });
  await filed(jDer, synDer, tC);

  // B's PERSONAL run (not tied to an idea), filed the pre-796 way: a shared synthesis in B's minted thread, its claims shared
  const bText1 = `The ${w.b} alpha result reproduced in 12 trials across two labs.`;
  const bText2 = `The ${w.b} beta result held for 40 participants over six months.`;
  const synB = await synth(`rk-prp-b-${R}`, `B private question ${w.q}`, `B's personal report. ${bText1} ${bText2}`, `Personal thread ${w.b}`);
  await sql(`INSERT INTO public.thread_sources (thread_id, source_id) VALUES ($1, $2)`, [tB, synB]);
  const b1 = await claim(bText1, tB, synB);
  const b2 = await claim(bText2, tB, synB);
  const jB = await job("personal", B, `B private question ${w.q}`, {
    outcome: "answered", synthesis: `B's personal report. ${bText1} ${bText2}`, claims: [{ id: b1 }, { id: b2 }],
    curator: { thread_id: tB, thread_name: `Personal thread ${w.b}`, persist: { synthesis_id: synB } },
  });
  await filed(jB, synB, tB);
  // a steer branch of B's run (its root is the personal run)
  const jSt = await job("personal", B, `B steer ${R}`, {}, { root: jB });
  // a shared claim with a contradicts edge onto B's claim (the conflict detector drew it before 796)
  await sql(`INSERT INTO public.claim_sources (claim_id, parent_claim_id, edge_type, weight) VALUES ($1, $2, 'contradicts', 1.0)`, [ctl, b1]);
  // A's direct run reused B's claim (its result names it; claims_reused counts it) and filed the direct report
  const jDir = await job("direct", A, `A direct question ${R}`, {
    outcome: "answered", synthesis: "a direct report", reuse_claims: [{ id: b1 }, { id: ctl }], curator: { persist: { synthesis_id: synDir } },
  });
  await sql(`UPDATE public.research_jobs SET metrics = '{"claims_reused": 2}'::jsonb WHERE id = $1`, [jDir]);
  await filed(jDir, synDir, tC);
  // an ownerless personal run (no prompt, no hand-back): its report is nobody's - withheld
  const synO = await synth(`rk-prp-o-${R}`, `Ownerless report ${R}`, `An ownerless personal report. The ${w.o} omega result was noted in one survey.`, null);
  const o1 = await claim(`The ${w.o} omega result was noted in one survey only.`, null, synO);
  const jO = await job("personal", null, `An ownerless question ${R}`, { outcome: "answered", synthesis: "an ownerless report", curator: { persist: { synthesis_id: synO } } });
  // a personal run whose only recorded "owner" is a service subject (never a person): its report is nobody's
  const jSvc = await job("personal", "service:prp-lab", `A service-owned question ${R}`, {});
  // a personal run whose records name TWO people (B's prompt, A's hand-back): its report is nobody's
  const jTwo = await job("personal", B, `A two-owner question ${R}`, {});
  await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, 'document', $2, 'user-start', $3, 'queued')`,
    [A, `documents/${A}/prp-${R}.md#s1`, jTwo]);
  // a personal report a shared (direct) job ALSO filed: shared knowledge, left shared and counted
  const synMix = await synth(`rk-prp-mix-${R}`, `Mixed report ${R}`, `A report two runs filed. The ${w.mix} sigma result appeared in both.`, null);
  const m1 = await claim(`The ${w.mix} sigma result appeared in both runs.`, null, synMix);
  const jM = await job("personal", B, `B second question ${R}`, { outcome: "answered", synthesis: "x", curator: { persist: { synthesis_id: synMix } } });
  const jD2 = await job("direct", A, `A second question ${R}`, { outcome: "answered", synthesis: "y", curator: { persist: { synthesis_id: synMix } } });
  // the wiki: B's report's leaf, a page linking it, a page carrying B's claim's sentence, a clean page
  const leaf = `content/source/${synB}`, linkPage = `content/topic/prp-link-${R}`, claimPage = `content/topic/prp-claim-${R}`, clean = `content/topic/prp-clean-${R}`;
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body) VALUES ($1, 'entity', $2, $3), ($4, 'entity', $5, $6), ($7, 'entity', $8, $9), ($10, 'entity', $11, 'nothing private here at all')`,
    [leaf, `B private question ${w.q}`, `B's personal report. ${bText1}`, linkPage, `Link ${R}`, `See [[content/source/${synB}]] for more.`,
     claimPage, `Topic ${R}`, `Some notes. ${bText1} More notes.`, clean, `Clean ${R}`]);
  // a corroboration line of B's run
  await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version, job_id)
             VALUES ($1, $2, 'strong', 0.5, $3, 'descriptive', 'supports', 'lab', $4)`, [s2, s1, bText1, jB]);
  await sql(`CREATE TABLE IF NOT EXISTS public.lab_prp_plant (k TEXT PRIMARY KEY, v JSONB NOT NULL)`);
  await sql(`INSERT INTO public.lab_prp_plant (k, v) VALUES ('plant', $1::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`,
    [JSON.stringify({ R, w, tB, tC, s1, s2, synB, synO, synMix, synDir, synDer, b1, b2, o1, m1, d1, der1, ctl, jB, jSt, jO, jM, jD2, jDir, jDer, jSvc, jTwo,
      leaf, linkPage, claimPage, clean, bText1, tBname: `Personal thread ${w.b}` })]);
  await landed(await plant());
});

// ── migrated only: a NEW personal filing the persist door's and the curator's way (before the reads, so they see it) ──
t(["migrated"], "a new personal run files its report private (the persist door's rule) and its claims into B's store (the curator's write); a new direct run's report stays shared", async () => {
  const p = await plant();
  const jN = crypto.randomUUID();
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, request_kind, branch_kind, finished_at) VALUES ($1, 'done', 'manual', $2, 'personal', 'root', now())`, [jN, `B third question ${p.R}`]);
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'B third question')`, [jN, B]);
  // the persist door (kubernetes-deployment/index.ts POST /research/persist) as the services' login: the rule says private,
  // so the report goes to research_private_reports, never sources
  const ro = await asApp<{ owner_sub: string | null; idea_id: string | null }>(`SELECT owner_sub, idea_id::text FROM public.research_job_report_owner($1::uuid)`, [jN]);
  assertEquals(ro.map((r) => [r.owner_sub, r.idea_id]), [[B, null]], "the rule: a personal run's report is B's (no idea)");
  const key = `rk-prp-new-${p.R}-${rnd()}`;
  await asApp(`INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, job_id, title, content, claim, researched_on, metadata)
               SELECT $1, o.owner_sub, o.idea_id, $2::uuid, 'B third question', $3, 'a claim', CURRENT_DATE, '{"source":"deep-research"}'::jsonb
                 FROM public.research_job_report_owner($2::uuid) o`, [key, jN, `B's new personal report. The ${p.w.bnew} zeta result.`], true);
  // the curator's write of one claim (private_report_claim_file, slot 570) - the owner is the report's
  const f = await asApp<{ id: string }>(`SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL, 'sourced', NULL, NULL, $4::vector, '{"claim_kind":"descriptive"}'::jsonb) f`,
    [key, jN, `The ${p.w.bnew} zeta result was observed after the slot ran.`, VEC], true);
  const where = (await sql<{ src: number; shared: number; owner: string }>(
    `SELECT (SELECT count(*)::int FROM public.sources WHERE research_key = $1) AS src,
            (SELECT count(*)::int FROM public.claims WHERE id = $2::uuid) AS shared,
            (SELECT inlet_owner_sub FROM public.inlet_private_claims WHERE id = $2::uuid) AS owner`, [key, f[0].id]))[0];
  assertEquals([where.src, where.shared, where.owner === B], [0, 0, true], "nothing shared: the report is private, the claim in B's store");
  // a new DIRECT run: the rule names no owner (its report is shared, as before)
  const jN2 = crypto.randomUUID();
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, request_kind, branch_kind) VALUES ($1, 'done', 'manual', 'a direct question', 'direct', 'root')`, [jN2]);
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'a direct question')`, [jN2, A]);
  assertEquals((await asApp(`SELECT * FROM public.research_job_report_owner($1::uuid)`, [jN2])).length, 0, "a direct run's report has no owner: shared");
  await sql(`UPDATE public.lab_prp_plant SET v = v || jsonb_build_object('jN', $1::text, 'bnewId', $2::text, 'newKey', $3::text) WHERE k = 'plant'`, [jN, f[0].id, key]);
});

// ── the reads: one case per shared read path, every non-owner viewer ─────────────────────────────────────────────────
const READS: Array<[string, (p: Plant) => string]> = [
  ["contract/claims?q (B's claims' word)", (p) => `/workbench/contract/claims?q=${p.w.b}&limit=200`],
  ["contract/claims?q (the ownerless report's word)", (p) => `/workbench/contract/claims?q=${p.w.o}&limit=200`],
  ["contract/claims?thread_id (B's thread)", (p) => `/workbench/contract/claims?thread_id=${p.tB}&limit=200`],
  ["contract/claims?source_id", (p) => `/workbench/contract/claims?source_id=${p.s1}&limit=200`],
  ["contract/claims (all)", () => `/workbench/contract/claims?limit=200`],
  ["contract/search (claims, pages, sources: the word)", (p) => `/workbench/contract/search?q=${p.w.b}&kinds=claim,page,source`],
  ["contract/search (the report's question word)", (p) => `/workbench/contract/search?q=${p.w.q}&kinds=claim,page,source`],
  ["contract/search (a claim's sentence)", () => `/workbench/contract/search?q=${encodeURIComponent("alpha result reproduced")}&kinds=claim,page,source`],
  ["contract/neighbours (the report's leaf)", (p) => `/workbench/contract/neighbours?id=${encodeURIComponent(p.leaf)}&depth=2`],
  ["contract/neighbours (the shared source)", (p) => `/workbench/contract/neighbours?id=${p.s1}&depth=2`],
  ["contract/timeline", () => `/workbench/contract/timeline?limit=200`],
  ["contract/timeline?source_id", (p) => `/workbench/contract/timeline?source_id=${p.s1}&limit=200`],
  ["contract/sources/{shared source}/quality", (p) => `/workbench/contract/sources/${p.s1}/quality`],
  ["contract/sources/{the report}/quality", (p) => `/workbench/contract/sources/${p.synB}/quality`],
  ["contract/sources/{shared source}/dependence", (p) => `/workbench/contract/sources/${p.s1}/dependence`],
  ["contract/sources/{the report}/dependence", (p) => `/workbench/contract/sources/${p.synB}/dependence`],
  ["contract/sources/{the report}/reader", (p) => `/workbench/contract/sources/${p.synB}/reader`],
  ["contract/reports/{the report}/credibility", (p) => `/workbench/contract/reports/${p.synB}/credibility`],
  ["contract/chunks/{shared source}/context", (p) => `/workbench/contract/chunks/${p.s1}:0/context`],
  ["contract/trail?source_id (the report)", (p) => `/workbench/contract/trail?source_id=${p.synB}`],
  ["contract/source-states (the report)", (p) => `/workbench/contract/source-states?ids=${p.synB}`],
  ["contract/references?source_id (the report)", (p) => `/workbench/contract/references?source_id=${p.synB}`],
  ["contract/library/recent", () => `/workbench/contract/library/recent?limit=200`],
  ["contract/jobs", () => `/workbench/contract/jobs?limit=200`],
  ["contract/sessions/{A's direct run that reused B's claim}", (p) => `/workbench/contract/sessions/${p.jDir}`],
  ["contract/sessions/{B's personal run}", (p) => `/workbench/contract/sessions/${p.jB}`],
  ["contract/research/runs/{B's personal run}", (p) => `/workbench/contract/research/runs/${p.jB}`],
  ["workbench/sources/{the report} (the reader)", (p) => `/workbench/sources/${p.synB}`],
];
// what of B's (and of nobody's) a non-owner must never read: the words, the ids, the key
const secretsOf = (p: Plant) =>
  [p.w.b, p.w.o, p.w.q, p.w.bnew, p.synB, p.synO, p.b1, p.b2, p.o1, p.bnewId, `rk-prp-b-${p.R}`, p.newKey].filter(Boolean) as string[];
const kindOf = (p: Plant, s: string) => ([p.synB, p.synO].includes(s) ? "report id" : [p.b1, p.b2, p.o1, p.bnewId].includes(s) ? "claim id" : "word or key");
for (const [name, path] of READS) {
  t(BOTH, `[leak] ${name}: no non-owner reads B's personal report or its claims (text, ids, nested fields)`, async () => {
    const p = await plant();
    const hits: string[] = [];
    for (const v of VIEWERS_NOT_B) {
      const r = await get(v, path(p));
      // a search echoes its own query, a neighbours read its root: judge the results / the graph only
      const body = path(p).includes("/search?") ? JSON.stringify((r.json as { results?: unknown }).results ?? [])
        : path(p).includes("/neighbours?") ? JSON.stringify({ nodes: (r.json as { nodes?: unknown }).nodes ?? [], links: (r.json as { links?: unknown }).links ?? [] })
        : r.text;
      for (const s of secretsOf(p)) if (body.includes(s)) hits.push(`${v.name} -> ${r.status} carries a ${kindOf(p, s)}`);
    }
    assertEquals(hits, [], name);
  });
}
t(BOTH, "[leak] counts: B's thread lists and counts none of B's claims for a non-owner; the shared source's claims count only the shared ones", async () => {
  const p = await plant();
  for (const v of VIEWERS_NOT_B) {
    const r = await get(v, `/workbench/contract/claims?thread_id=${p.tB}&limit=200`);
    assertEquals(r.status, 200, `${v.name}: ${r.text.slice(0, 120)}`);
    assertEquals(r.json.count, 0, `${v.name}: B's thread's claim count`);
    const s = await get(v, `/workbench/contract/claims?source_id=${p.s1}&limit=200`);
    const ids = ((s.json.claims ?? []) as { id: string }[]).map((c) => c.id);
    assert(!ids.includes(p.b1) && !ids.includes(p.b2) && !ids.includes(p.o1), `${v.name}: the shared source lists none of the personal claims`);
    assertEquals(s.json.count, ids.length, `${v.name}: the count is what is listed`);
  }
});

// ── controls: direct and derived runs stay shared exactly as before (side by side with B's personal one) ──────────
t(BOTH, "[regress] a 'direct' and a 'derived' run's reports and claims stay shared: every viewer, B included, reads them", async () => {
  const p = await plant();
  const n = (await sql<{ s: number; c: number }>(
    `SELECT (SELECT count(*)::int FROM public.sources WHERE id = ANY($1::uuid[])) AS s,
            (SELECT count(*)::int FROM public.claims WHERE id = ANY($2::uuid[])) AS c`, [[p.synDir, p.synDer], [p.d1, p.der1, p.ctl]]))[0];
  assertEquals([n.s, n.c], [2, 3], "the direct and derived syntheses and their claims are in the shared tables");
  for (const v of [...VIEWERS_NOT_B, ...B_VIEWERS]) {
    for (const [word, id] of [[p.w.dir, p.d1], [p.w.der, p.der1]]) {
      const r = await get(v, `/workbench/contract/claims?q=${word}`);
      assert(((r.json.claims ?? []) as { id: string }[]).some((c) => c.id === id), `${v.name}: the shared claim is listed (${r.status})`);
      const s = await get(v, `/workbench/contract/search?q=${word}&kinds=claim,source`);
      assert(((s.json.results ?? []) as { id: string }[]).some((h) => h.id === id), `${v.name}: search finds the shared claim`);
    }
  }
  for (const j of [p.jDir, p.jDer]) assertEquals((await sql(`SELECT * FROM public.research_job_report_owner($1::uuid)`, [j])).length, 0, "no report owner");
});
t(BOTH, "[control] a personal report a shared job also filed stays shared (with its claim); the clean page stays", async () => {
  const p = await plant();
  const n = (await sql<{ s: number; c: number; w: number }>(
    `SELECT (SELECT count(*)::int FROM public.sources WHERE id = $1) AS s, (SELECT count(*)::int FROM public.claims WHERE id = $2) AS c,
            (SELECT count(*)::int FROM public.wiki_pages WHERE slug = $3) AS w`, [p.synMix, p.m1, p.clean]))[0];
  assertEquals([n.s, n.c, n.w], [1, 1, 1]);
});

// ── the owner ───────────────────────────────────────────────────────────────────────────────────────────────────────
t(BOTH, "[owner] B opens B's own personal run (header and signed in); its claims are B's (migrated: in B's private claims)", async () => {
  const p = await plant();
  for (const v of B_VIEWERS) {
    const r = await get(v, `/workbench/contract/research/runs/${p.jB}`);
    assertEquals(r.status, 200, `${v.name}: B's run (${r.text.slice(0, 160)})`);
    // the private views answer the SIGNED-IN owner only (slot 480's rule: a header identity is never eligible)
    if (PHASE === "migrated" && v.base === WB_FA) {
      const c = await get(v, `/workbench/contract/private/claims?limit=200`);
      assertEquals(c.status, 200, `${v.name}: private claims (${c.text.slice(0, 160)})`);
      const ids = JSON.stringify(c.json);
      for (const id of [p.b1, p.b2, p.bnewId]) assert(ids.includes(id), `${v.name}: B's private claims list B's personal claim`);
      assert(!ids.includes(p.o1), `${v.name}: a withheld claim is nobody's`);
    }
  }
  if (PHASE === "migrated") {
    const own = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_private_reports WHERE owner_sub = $1 AND idea_id IS NULL AND job_id = ANY($2::uuid[])`, [B, [p.jB, p.jN]]))[0];
    assertEquals(own.n, 2, "B's two personal reports are filed in B's private reports (the moved one and the new one)");
  }
});

// ── the database surfaces ──────────────────────────────────────────────────────────────────────────────────────────
t(BOTH, "[db] the rule: B's personal run and its steer are B's; the ownerless one is nobody's; direct / derived / idea-less shared jobs have no owner", async () => {
  const p = await plant();
  const ro = async (j: string) => (await sql<{ o: string | null }>(`SELECT owner_sub AS o FROM public.research_job_report_owner($1::uuid)`, [j])).map((r) => r.o);
  assertEquals(await ro(p.jB), [B], "B's personal run");
  assertEquals(await ro(p.jSt), [B], "its steer branch");
  assertEquals(await ro(p.jO), [null], "the ownerless personal run: a row, owner NULL (nobody)");
  assertEquals(await ro(p.jM), [B], "B's other personal run");
  assertEquals(await ro(p.jSvc), [null], "a personal run whose only recorded owner is a service subject: nobody's");
  assertEquals(await ro(p.jTwo), [null], "a personal run whose records name two people: nobody's");
});
t(BOTH, "[db] B's report and the ownerless one are out of sources (vector recall included); B's is in B's private reports, the ownerless one is nobody's", async () => {
  const p = await plant();
  const n = (await sql<{ s: number; bo: string | null; oo: number; on: number }>(
    `SELECT (SELECT count(*)::int FROM public.sources WHERE id = ANY($1::uuid[])) AS s,
            (SELECT owner_sub FROM public.research_private_reports WHERE migrated_source_id = $2::uuid) AS bo,
            (SELECT count(*)::int FROM public.research_private_reports WHERE migrated_source_id = $3::uuid) AS oo,
            (SELECT count(*)::int FROM public.research_private_reports WHERE migrated_source_id = $3::uuid AND owner_sub IS NULL) AS on`,
    [[p.synB, p.synO], p.synB, p.synO]))[0];
  assertEquals([n.s, n.bo, n.oo, n.on], [0, B, 1, 1]);
  const near = await probe<{ id: string }>("ob_app_memory",
    `SELECT s.id::text AS id FROM public.sources s WHERE s.content_type = 'research_synthesis' AND s.embedding IS NOT NULL ORDER BY s.embedding <=> $1::vector LIMIT 100`, [VEC]);
  assertEquals(near.filter((r) => [p.synB, p.synO].includes(r.id)).length, 0, "the report recall serves neither");
  assert(near.some((r) => r.id === p.synDir), "the report recall still serves the direct control");
});
t(BOTH, "[db] no shared claim row carries B's or the ownerless report's claims (claims, edges, text, semantic recall); B's are in B's store, linked", async () => {
  const p = await plant();
  const ids = [p.b1, p.b2, p.o1];
  const n = (await sql<{ c: number; e: number; t: number; mine: number; linked: number; held: number }>(
    `SELECT (SELECT count(*)::int FROM public.claims WHERE id = ANY($1::uuid[])) AS c,
            (SELECT count(*)::int FROM public.claim_sources WHERE claim_id = ANY($1::uuid[]) OR parent_claim_id = ANY($1::uuid[])) AS e,
            (SELECT count(*)::int FROM public.claims WHERE text LIKE '%' || $2 || '%' OR text LIKE '%' || $3 || '%') AS t,
            (SELECT count(*)::int FROM public.inlet_private_claims WHERE id = ANY($4::uuid[]) AND inlet_owner_sub = $5) AS mine,
            (SELECT count(*)::int FROM public.research_private_report_claims pc JOIN public.research_private_reports r ON r.id = pc.report_id
              WHERE pc.claim_id = ANY($4::uuid[]) AND r.owner_sub = $5) AS linked,
            (SELECT count(*)::int FROM public.private_report_claims_archive a WHERE a.action = 'x' AND a.ref = $6 AND a.restored_at IS NULL) AS held`,
    [ids, p.w.b, p.w.o, [p.b1, p.b2], B, p.o1]))[0];
  assertEquals([n.c, n.e, n.t, n.mine, n.linked, n.held], [0, 0, 0, 2, 2, 1], "shared claims / edges / text; B's store; links; the withheld one");
  const near = await probe<{ id: string }>("ob_app_memory",
    `SELECT c.id::text AS id FROM public.claims c WHERE c.status = 'active' AND c.embedding IS NOT NULL ORDER BY c.embedding <=> $1::vector LIMIT 200`, [VEC]);
  assertEquals(near.filter((r) => ids.includes(r.id)).length, 0, "the claim recall (the research service's reuse) serves none of them");
  assert(near.some((r) => r.id === p.ctl), "the claim recall still serves the shared control");
});
t(BOTH, "[db] A's direct run no longer names B's claim (its result and its count); the shared claim B's contradicted keeps no edge onto it", async () => {
  const p = await plant();
  const j = (await sql<{ result: { reuse_claims: { id: string }[] }; metrics: { claims_reused: number } }>(`SELECT result, metrics FROM public.research_jobs WHERE id = $1`, [p.jDir]))[0];
  assertEquals([j.result.reuse_claims.map((c) => c.id), j.metrics.claims_reused], [[p.ctl], 1]);
  const e = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.claim_sources WHERE claim_id = $1 AND parent_claim_id = $2`, [p.ctl, p.b1]))[0];
  assertEquals(e.n, 0);
});
t(BOTH, "[db] the report's leaf, the page linking it and the page carrying B's sentence are withheld and stay out (a rewrite is withheld); the clean page stays", async () => {
  const p = await plant();
  const n = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [[p.leaf, p.linkPage, p.claimPage]]))[0];
  assertEquals(n.n, 0, "the three pages are withheld");
  // a compile / the viewer's reconcile writing them back is withheld by the guards (390's leaf guard, 570's sentence guard):
  // each probe in a rolled-back transaction
  for (const [slug, body] of [[p.leaf, `B's personal report, written back.`], [p.claimPage, `Again: ${p.bText1}`]]) {
    const back = await probe<{ n: number }>(null,
      `WITH w AS (INSERT INTO public.wiki_pages (slug, page_class, title, body) VALUES ($1, 'entity', 'again', $2)
                  ON CONFLICT (slug) DO UPDATE SET body = EXCLUDED.body RETURNING 1) SELECT count(*)::int AS n FROM w`, [slug, body]);
    assertEquals(back[0].n, 0, `a rewrite of ${slug === p.leaf ? "the leaf" : "the claim page"} is withheld`);
  }
  const clean = await probe<{ n: number }>(null,
    `WITH w AS (INSERT INTO public.wiki_pages (slug, page_class, title, body) VALUES ($1, 'entity', 'clean', 'still nothing private') RETURNING 1) SELECT count(*)::int AS n FROM w`,
    [`content/topic/prp-clean2-${p.R}`]);
  assertEquals(clean[0].n, 1, "a clean page goes in (the guards are not vacuous)");
});
t(BOTH, "[db] B's run's corroboration line no longer carries B's sentence; B's thread is renamed and keeps no description from the report", async () => {
  const p = await plant();
  const c = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.source_corroborations WHERE job_id = $1 AND claim_text LIKE '%' || $2 || '%'`, [p.jB, p.w.b]))[0];
  assertEquals(c.n, 0, "the line is neutral");
  const th = (await sql<{ name: string; description: string | null; slug: string | null }>(`SELECT name, description, slug FROM public.threads WHERE id = $1`, [p.tB]))[0];
  assert(!th.name.includes(p.w.b) && !(th.description ?? "").includes(p.w.b) && !(th.slug ?? "").includes(p.w.b), "the thread carries no word of the report");
  const nb = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.sources WHERE notebook = $1`, [p.tBname]))[0];
  assertEquals(nb.n, 0, "no shared source is labelled with the old name");
});
t(BOTH, "[guard] the slot's own tables (the saved rule, the batch record) are closed to every app role", async () => {
  await plant();
  // (the lab's red run follows a revert of the chain's 796, which keeps the tables: they exist in both phases)
  assert((await sql<{ t: string | null }>(`SELECT to_regclass('public.personal_reports_batches')::text AS t`))[0].t !== null, "slot 796's tables exist");
  for (const role of ["service_role", "authenticated", "anon"]) {
    for (const tbl of ["personal_reports_saved", "personal_reports_batches"]) {
      assertEquals(await errCode(() => probe(role, `SELECT count(*) FROM public.${tbl}`)), "42501", `${role} reads ${tbl}`);
    }
  }
  assertEquals(await errCode(() => asApp(`SELECT count(*) FROM public.personal_reports_saved`)), "42501", "ob_app_memory reads the saved rule");
});

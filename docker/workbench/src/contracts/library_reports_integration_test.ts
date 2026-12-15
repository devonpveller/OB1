// deno test src/contracts/library_reports_integration_test.ts - rwr-lib-reports-api over a REAL database, as several identities.
// GET contract/library/reports (Discover nodes), contract/library/reports/{id} (the side card), contract/library/reports/linked
// ("Cited by reports" / "Produced by reports").
//
// SKIPPED unless CONTRACT_TEST_DB_HOST is set. contract-test/run-library-reports-lab.ps1 runs it in its disposable lab (the real initdb
// chain, fixtures.sql). The routes run in-process over a pool logged in as the app role (CONTRACT_TEST_DB_USER: ob_workbench, as compose
// runs the workbench); the rows are planted over a second pool as the superuser (LRA_FIX_DB_USER), because the slot-570 link guard lets
// only a superuser session link a SHARED claim to a private report (the "mixed" claim). The identity is set on the request as the seam
// would set it (sign-in on: rule D2 decides who owns a private report). Never point it at a live database: every planted row carries this
// run's marker and is deleted at the end.
//
// The cast: alice (A) and bob (B), two ordinary signed-in people; an admin (C) as themselves; the admin acting as alice (C -> A).
//   Y_S  shared report, filed by a SERVICE run (shared research): cites S1 and the suppressed S_HID; produced C_S and C_MIX
//   Y_U  shared report tied to no run: cites S1
//   Y_A  report filed by alice's own typed run (shared knowledge since the 2026-12-15 "Share every report" decision; the RUN stays hers):
//        cites S3; produced C_A
//   Y_B  the same for bob: cites S1
//   Y_SUP a suppressed (hidden) report: nobody's node
//   Y_BIDEA, Y_BSTART, Y_OL  reports of bob's idea-derived run, bob's Start-dialog run and a run with no recorded owner (L12)
//   P_NULL, P_EMPTY, P_BUP  private reports owned by NULL, by '' and by bob's subject in upper case (fix round 1, D4: TM10, TM9):
//        nobody's, nobody's, and not bob's
//   P_A  alice's PRIVATE report (created in the "private" phase): cites S1 and S2; produced PC (her private claim, no shared row), C_PO (a
//        private-only claim in the shared table, the pre-570 shape) and C_MIX (a shared claim it also filed); run J_A2 (alice's own)
//   P_B  bob's private report: cites S1
// L-cases read as bob BEFORE P_A exists and again after; every one of bob's answers must be byte-identical (the "database where it was never
// created" comparison), and no answer of bob's or the admin's may carry P_A's id, title, question or a planted marker.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { Hono } from "hono";
import { type Db, poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { createContractApp } from "./app.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { chunkText } from "../util/chunk.ts";
import type { Identity } from "../middleware/identity.ts";

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !HOST;
const mk = (user: string, password: string) =>
  new Pool({ hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain", user, password }, 4, true);
const appPool = HOST ? mk(Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "") : null;
const fixPool = HOST
  ? mk(Deno.env.get("LRA_FIX_DB_USER") ?? Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres",
    Deno.env.get("LRA_FIX_DB_PASSWORD") ?? Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "")
  : null;
const realDb = appPool ? poolDb(appPool) : null;
// every statement the routes send is counted (the bounded-work case)
let queries = 0;
const db: Db | null = realDb
  ? { query: <T>(s: string, a?: unknown[]) => { queries++; return realDb.query<T>(s, a); }, tx: (fn) => realDb.tx(fn) }
  : null;
const app = db
  ? createContractApp({
    db, registry: new RegistryReader(db, 0), scorer: unavailableScorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
    embed: () => Promise.resolve(Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))), streamPollMs: 20, log: () => {},
    privateView: { signIn: true, defaultSub: "" },
  })
  : null;
const RUN = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const MARK = `lra-${RUN}`;
const A = `lab-lra-alice-${RUN}`, B = `lab-lra-bob-${RUN}`, C = `lab-lra-admin-${RUN}`;
const user = (sub: string, o: Partial<Identity> = {}): Identity => ({ sub, actor: sub, name: sub, key: sub, kind: "user", admin: false, impersonating: null, ...o });
const WHO: Record<string, Identity> = {
  alice: user(A), bob: user(B), admin: user(C, { admin: true }),
  actingAsAlice: user(A, { actor: C, admin: true, impersonating: { reason: "support", since: "2026-12-14T00:00:00Z" } }),
  mcpForAlice: user(A, { kind: "on-behalf", actor: "service:mcp" }),
};
let front: Hono | null = null;
let current: Identity = WHO.bob;
if (app) {
  front = new Hono();
  front.use("*", async (c, next) => { c.set("identity" as never, current as never); await next(); });
  front.route("/", app);
}
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });
// deno-lint-ignore no-explicit-any
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await fixPool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
// deno-lint-ignore no-explicit-any
interface Res { status: number; json: any; text: string; cache: string | null; headers: string }
async function get(path: string, as: keyof typeof WHO): Promise<Res> {
  current = WHO[as];
  const r = await front!.request("/workbench/contract/library" + path);
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  const headers = JSON.stringify([...r.headers.entries()].filter(([k]) => !["date", "content-length"].includes(k)).sort());
  return { status: r.status, json, text, cache: r.headers.get("cache-control"), headers };
}

// ── the planted world ───────────────────────────────────────────────────────────────────────────────────
const id = () => crypto.randomUUID();
const X: Record<string, string> = {};
// markers that must never reach anyone but alice: P_A's title and question, and her claim texts
const SECRET = { title: `LraSecretTitle${RUN}`, question: `LraSecretQuestion${RUN}`, claim: `LraSecretClaim${RUN}` };
const BOB_SECRET = { title: `LraBobTitle${RUN}`, question: `LraBobQuestion${RUN}` };

async function source(key: string, suppressed = false) {
  X[key] = id();
  await sql(
    `INSERT INTO public.sources (id, url, title, content, retraction_committed_at) VALUES ($1, $2, $3, 'body', CASE WHEN $4::boolean THEN now() ELSE NULL END)`,
    [X[key], `https://example.org/${MARK}/${key}`, `${MARK} source ${key}`, suppressed],
  );
}
async function synthesis(key: string, cites: string[], ageMin: number) {
  X[key] = id();
  await sql(
    `INSERT INTO public.sources (id, url, title, content, content_type, research_query, researched_on, created_at, metadata)
     VALUES ($1, NULL, $2, 'Synthesis body.', 'research_synthesis', $3, CURRENT_DATE, now() - make_interval(mins => $4::int), $5::jsonb)`,
    [X[key], `${MARK} report ${key}`, `${MARK} query ${key}`, ageMin, JSON.stringify({ source_ids: cites })],
  );
}
// a root run: `owner` its research_prompts owner (a person, or a service), tied to synthesis `syn` by the curator's hand-off
async function run(key: string, owner: string | null, kind: "direct" | "service", syn: string | null, inlet: Record<string, string> | null = null) {
  X[key] = id();
  await sql(
    `INSERT INTO public.research_jobs (id, status, origin, query, result, caller, inlet_ref, request_kind, started_at, finished_at)
     VALUES ($1, 'done', 'owui', $2, $3::jsonb, 'owui-tool', $4::jsonb, $5, now(), now())`,
    [X[key], `${MARK} run question ${key}`, JSON.stringify(syn ? { curator: { persist: { synthesis_id: syn } } } : {}), inlet ? JSON.stringify(inlet) : null, kind],
  );
  if (owner) await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, $3)`, [X[key], owner, `${MARK} run question ${key}`]);
}
// a private hand-back naming `owner` for run `job` (slot 420 / 640: an idea-research run, or a Start-dialog run)
// (an idea hand-back must name an idea its owner owns: init-boundary-ideas.sql's guard; the idea is planted with it)
async function handback(owner: string, job: string, kind: "idea" | "chat", purpose: "idea-research" | "user-start") {
  let inlet = `${MARK}-${purpose}-${job}`;
  if (kind === "idea") {
    inlet = id();
    await sql(`INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub) VALUES ($1, $2, 'vol', 'researched', 1, $3, $3)`,
      [inlet, `${MARK} idea ${job}`, owner]);
  }
  await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, $2, $3, $4, $5, 'delivered')`,
    [owner, kind, inlet, purpose, job]);
}
async function claim(key: string, synthesisId: string | null, text = `${MARK} claim ${key}`) {
  X[key] ??= id();
  await sql(`INSERT INTO public.claims (id, text, synthesis_id) VALUES ($1, $2, $3)`, [X[key], text, synthesisId]);
}
async function privateReport(key: string, owner: string | null, cites: string[], jobId: string | null, title: string, question: string) {
  X[key] = id();
  await sql(
    `INSERT INTO public.research_private_reports (id, research_key, owner_sub, job_id, title, content, research_query, researched_on, metadata)
     VALUES ($1, $2, $3, $4, $5, 'Private body.', $6, CURRENT_DATE, $7::jsonb)`,
    [X[key], `${MARK}-${key}`, owner, jobId, title, question, JSON.stringify({ source_ids: cites })],
  );
}
const link = (report: string, claimId: string) => sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [report, claimId]);

let base: Promise<void> | undefined;
const setup = () => (base ??= plantBase());
async function plantBase() {
  for (const s of ["S1", "S2", "S3"]) await source(s);
  await source("S_HID", true);
  await synthesis("Y_S", [X.S1, X.S_HID], 30);
  await synthesis("Y_U", [X.S1], 25);
  await synthesis("Y_A", [X.S3], 20);
  await synthesis("Y_B", [X.S1], 15);
  await synthesis("Y_SUP", [X.S1], 12);
  await sql(`UPDATE public.sources SET retraction_committed_at = now() WHERE id = $1`, [X.Y_SUP]);
  await run("J_S", "service:digest", "service", X.Y_S);
  await run("J_A", A, "direct", X.Y_A, { kind: "chat_id", id: `owui-chat-${RUN}` });
  await run("J_B", B, "direct", X.Y_B);
  await run("J_A2", A, "direct", null, { kind: "chat_id", id: `owui-chat2-${RUN}` });
  await claim("C_S", X.Y_S);
  await claim("C_MIX", X.Y_S);
  await claim("C_A", X.Y_A);
  await privateReport("P_B", B, [X.S1], X.J_B, BOB_SECRET.title, BOB_SECRET.question);
}
let priv: Promise<void> | undefined;
const plantPrivate = () => (priv ??= (async () => {
  await privateReport("P_A", A, [X.S1, X.S2], X.J_A2, SECRET.title, SECRET.question);
  X.PC = id();
  await link(X.P_A, X.PC); // her private claim (no shared row: slot 570 files it in her own store)
  X.C_PO = id();
  await link(X.P_A, X.C_PO); // marker FIRST, then the shared row: a private-only claim in public.claims (the pre-570 shape)
  await claim("C_PO", null, `${SECRET.claim} private-only`);
  await link(X.P_A, X.C_MIX); // a shared claim her private report also filed ("mixed"): stays shared knowledge
  // fix round 1 (D4): private reports nobody owns, and one whose owner differs from bob's subject only by letter case
  await privateReport("P_NULL", null, [X.S1, X.S2], null, `${SECRET.title}-null`, SECRET.question);
  await privateReport("P_EMPTY", "", [X.S1, X.S2], null, `${SECRET.title}-empty`, SECRET.question);
  await privateReport("P_BUP", B.toUpperCase(), [X.S1, X.S2], X.J_B, `${SECRET.title}-bup`, SECRET.question);
  await link(X.P_NULL, X.C_S);
  await link(X.P_BUP, X.C_MIX);
})());

async function cleanup() {
  const reports = [X.P_A, X.P_B, X.P_NULL, X.P_EMPTY, X.P_BUP].filter(Boolean);
  if (reports.length) await sql(`DELETE FROM public.research_private_report_claims WHERE report_id = ANY($1::uuid[])`, [reports]);
  await sql(`DELETE FROM public.research_private_reports WHERE research_key LIKE $1`, [`${MARK}%`]);
  await sql(`DELETE FROM public.claims WHERE text LIKE $1 OR text LIKE $2`, [`${MARK}%`, `${SECRET.claim}%`]);
  await sql(`DELETE FROM public.research_prompts WHERE prompt LIKE $1`, [`${MARK}%`]);
  await sql(`DELETE FROM public.research_handbacks WHERE inlet_id LIKE $1 OR inlet_id IN (SELECT id::text FROM public.ideas WHERE title LIKE $1)`, [`${MARK}%`]);
  // best effort: an idea may refuse deletion by its own lifecycle rule; the lab database is thrown away after the run
  try { await sql(`DELETE FROM public.ideas WHERE title LIKE $1`, [`${MARK}%`]); } catch { /* left in the disposable lab */ }
  await sql(`DELETE FROM public.research_jobs WHERE query LIKE $1`, [`${MARK}%`]);
  await sql(`DELETE FROM public.sources WHERE title LIKE $1`, [`${MARK}%`]);
}

// what bob (and the admins) answered before P_A existed: every one must be identical after
const PROBES: [string, keyof typeof WHO][] = [];
const before = new Map<string, Res>();
const probeKeys = () => [
  `/reports?limit=200`,
  `/reports/${X.Y_S}`,
  `/reports/${X.Y_U}`,
  `/reports/${X.Y_B}`,
  `/reports/linked?ids=${[X.S1, X.S2, X.S3, X.C_S, X.C_MIX, X.C_A].join(",")}`,
];
const reportIds = (r: Res) => (r.json?.reports ?? []).map((x: { id: string }) => x.id) as string[];
const linkedOf = (r: Res, item: string) => (r.json?.items ?? []).find((x: { id: string }) => x.id === item);
const noSecret = (r: Res, what: string) => {
  for (const m of [SECRET.title, SECRET.question, SECRET.claim, X.P_A, X.PC, X.C_PO, X.P_NULL, X.P_EMPTY, X.P_BUP].filter(Boolean)) {
    assert(!r.text.includes(m), `${what}: carries ${m}`);
  }
};

t("L0 baseline: the cast is planted and bob's answers are recorded BEFORE alice's private report exists", async () => {
  await setup();
  for (const who of ["bob", "admin", "actingAsAlice", "mcpForAlice"] as const) {
    for (const p of probeKeys()) {
      PROBES.push([p, who]);
      before.set(`${who} ${p}`, await get(p, who));
    }
  }
  // alice's own answer for S1 is recorded too: it MUST change (the comparison below is not blind)
  before.set("alice S1", await get(`/reports/linked?ids=${X.S1}`, "alice"));
  // the probes answer (a broken route would make every later comparison trivially equal)
  assertEquals(before.get(`bob /reports?limit=200`)!.status, 200);
  assertEquals(before.get(`bob /reports/${X.Y_S}`)!.status, 200);
  await plantPrivate();
});

t("L1 red-first: alice's PRIVATE report citing a shared source is in alice's 'Cited by reports' and nowhere in bob's", async () => {
  await setup();
  await plantPrivate();
  const a = await get(`/reports/linked?ids=${X.S1}`, "alice");
  assertEquals(a.status, 200);
  const aS1 = linkedOf(a, X.S1);
  assert(aS1, "S1 is answered for alice");
  assertEquals(aS1.relation, "cited_by");
  assert(aS1.reports.some((r: { id: string; private: boolean }) => r.id === X.P_A && r.private), "alice sees her private report citing S1");
  const b = await get(`/reports/linked?ids=${X.S1}`, "bob");
  assertEquals(b.status, 200);
  const bS1 = linkedOf(b, X.S1);
  assert(bS1, "S1 is answered for bob");
  assert(!bS1.reports.some((r: { id: string }) => r.id === X.P_A), "bob is NOT sent alice's private report");
  noSecret(b, "bob's cited-by");
  // bob's own private report cites S1 too: he sees his, alice does not
  assert(bS1.reports.some((r: { id: string }) => r.id === X.P_B));
  assert(!aS1.reports.some((r: { id: string }) => r.id === X.P_B));
  assert(!a.text.includes(BOB_SECRET.title));
});

t("L2 two identities, nodes: alice lists her private report and her own run's report; bob lists neither; shared reports are in both", async () => {
  await setup();
  await plantPrivate();
  const a = await get(`/reports?limit=200`, "alice");
  const b = await get(`/reports?limit=200`, "bob");
  assertEquals([a.status, b.status], [200, 200]);
  const ai = reportIds(a), bi = reportIds(b);
  // every finished report is shared ("Share every report", 2026-12-15): each sees the other's run's report; private reports stay their owner's
  for (const k of ["P_A", "Y_A", "Y_B", "Y_S", "Y_U"]) assert(ai.includes(X[k]), `alice lists ${k}`);
  for (const k of ["P_B", "Y_SUP", "P_NULL", "P_EMPTY", "P_BUP"]) assert(!ai.includes(X[k]), `alice does not list ${k}`);
  for (const k of ["P_B", "Y_A", "Y_B", "Y_S", "Y_U"]) assert(bi.includes(X[k]), `bob lists ${k}`);
  for (const k of ["P_A", "Y_SUP", "P_NULL", "P_EMPTY", "P_BUP"]) assert(!bi.includes(X[k]), `bob does not list ${k}`);
  const pa = a.json.reports.find((r: { id: string }) => r.id === X.P_A);
  assertEquals(pa, { id: X.P_A, kind: "report", title: SECRET.title, date: pa.date, sources: 2, claims: 3, private: true });
  const ys = b.json.reports.find((r: { id: string }) => r.id === X.Y_S);
  assertEquals([ys.kind, ys.private, ys.sources, ys.claims], ["report", false, 1, 2]); // S_HID is suppressed: not counted
  noSecret(b, "bob's nodes");
  // the total is every report the caller sees: alice's is bob's minus his two plus her two
  assertEquals(a.json.total - b.json.total, 0);
});

t("L3 the side card: alice reads hers in full; for bob it is the SAME 404 as a missing, a malformed, a hidden and a source id", async () => {
  await setup();
  await plantPrivate();
  const a = await get(`/reports/${X.P_A}`, "alice");
  assertEquals(a.status, 200);
  assertEquals([a.json.title, a.json.question, a.json.sources, a.json.claims, a.json.private, a.json.run_id],
    [SECRET.title, SECRET.question, 2, 3, true, X.J_A2]);
  assertEquals(a.json.started_from, { kind: "chat_id", id: `owui-chat2-${RUN}` });
  const upper = await get(`/reports/${X.P_A.toUpperCase()}`, "alice");
  assertEquals(upper.json, a.json);
  const theirs = await get(`/reports/${X.P_A}`, "bob");
  const ghost = await get(`/reports/${id()}`, "bob");
  const malformed = await get(`/reports/not-a-report`, "bob");
  const hidden = await get(`/reports/${X.Y_SUP}`, "bob"); // a suppressed (hidden) report
  const asSource = await get(`/reports/${X.S1}`, "bob"); // a source id is not a report
  const claimId = await get(`/reports/${X.C_PO}`, "bob");
  for (const r of [theirs, ghost, malformed, hidden, asSource, claimId]) {
    assertEquals(r.status, 404);
    assertEquals(r.json, { error: "not found" });
    assertEquals(r.headers, theirs.headers);
    noSecret(r, "a 404");
  }
  // a shared report: both read it; the run is named only to its owner
  const sb = await get(`/reports/${X.Y_S}`, "bob");
  const sa = await get(`/reports/${X.Y_S}`, "alice");
  assertEquals([sb.status, sa.status], [200, 200]);
  assertEquals(sb.json, sa.json);
  assertEquals([sb.json.run_id, sb.json.question, sb.json.started_from], [null, null, null]);
  // alice's run's report is shared with bob; the run is not: no run id, no question, no started-from
  const othersRun = await get(`/reports/${X.Y_A}`, "bob");
  assertEquals([othersRun.status, othersRun.json.run_id, othersRun.json.question, othersRun.json.started_from], [200, null, null, null]);
  noSecret(othersRun, "bob's card of alice's run's report");
  assert(!othersRun.text.includes(`run question J_A`) && !othersRun.text.includes(`owui-chat-${RUN}`));
  for (const k of ["P_NULL", "P_EMPTY", "P_BUP"]) {
    const x = await get(`/reports/${X[k]}`, "bob");
    assertEquals([x.status, x.json], [404, { error: "not found" }], `bob reads ${k}`);
  }
  const own = await get(`/reports/${X.Y_A}`, "alice");
  assertEquals([own.status, own.json.run_id, own.json.question], [200, X.J_A, `${MARK} run question J_A`]);
  assertEquals(own.json.started_from, { kind: "chat_id", id: `owui-chat-${RUN}` });
});

t("L4 Produced by reports: alice's private claims name her report; bob gets the shared side only, and never her private-only claim", async () => {
  await setup();
  await plantPrivate();
  const ids = [X.C_PO, X.PC, X.C_MIX, X.C_S].join(",");
  const a = await get(`/reports/linked?ids=${ids}`, "alice");
  assertEquals(a.status, 200);
  assertEquals(linkedOf(a, X.C_PO)?.reports.map((r: { id: string }) => r.id), [X.P_A]);
  assertEquals(linkedOf(a, X.PC)?.reports.map((r: { id: string }) => r.id), [X.P_A]);
  assertEquals(linkedOf(a, X.C_MIX)?.total, 2);
  assertEquals(new Set(linkedOf(a, X.C_MIX)?.reports.map((r: { id: string }) => r.id)), new Set([X.Y_S, X.P_A]));
  assertEquals(linkedOf(a, X.C_S)?.relation, "produced_by");
  const b = await get(`/reports/linked?ids=${ids}`, "bob");
  assertEquals(b.status, 200);
  assertEquals(linkedOf(b, X.C_PO), undefined);
  assertEquals(linkedOf(b, X.PC), undefined);
  assertEquals(linkedOf(b, X.C_MIX), { id: X.C_MIX, kind: "claim", relation: "produced_by", total: 1, reports: [{ id: X.Y_S, title: `${MARK} report Y_S`, date: linkedOf(b, X.C_MIX).reports[0].date, private: false }] });
  assertEquals(linkedOf(b, X.C_S)?.total, 1);
  noSecret(b, "bob's produced-by");
  // the answer for alice's hidden ids is the answer for ids that do not exist
  const ghosts = await get(`/reports/linked?ids=${[id(), id(), X.C_MIX, X.C_S].join(",")}`, "bob");
  assertEquals(ghosts.json, b.json);
});

t("L5 hostile id lists: a report id, a synthesis as a source, a missing id are absent; malformed, too long, repeated and empty are ONE 400", async () => {
  await setup();
  await plantPrivate();
  const ghost = await get(`/reports/linked?ids=${id()}`, "bob");
  assertEquals([ghost.status, ghost.json], [200, { per_item: 20, items: [] }]);
  for (const hostile of [X.P_A, X.P_B, X.Y_S, X.Y_A, X.Y_SUP, X.S_HID, X.PC, X.P_NULL, X.P_EMPTY, X.P_BUP]) {
    const r = await get(`/reports/linked?ids=${hostile}`, "bob");
    assertEquals([r.status, r.json], [200, ghost.json], `bob's answer for ${hostile}`);
    assertEquals(r.headers, ghost.headers);
  }
  const refusals = [
    `/reports/linked?ids=${X.S1},not-a-uuid`,
    `/reports/linked?ids=${X.P_A},${X.P_A}`,
    `/reports/linked?ids=${X.S1},${X.S1.toUpperCase()}`,
    `/reports/linked?ids=${Array.from({ length: 201 }, () => id()).join(",")}`,
    `/reports/linked?ids=${[X.P_A, ...Array.from({ length: 200 }, () => id())].join(",")}`,
    `/reports/linked?ids=`,
    `/reports/linked`,
    `/reports/linked?ids=${X.P_A}'%3B--`,
  ];
  let first: Res | null = null;
  for (const p of refusals) {
    for (const who of ["bob", "alice"] as const) {
      const r = await get(p, who);
      assertEquals(r.status, 400, `${who} ${p.slice(0, 80)}`);
      first ??= r;
      assertEquals(r.json, first.json);
      assertEquals(r.headers, first.headers);
      noSecret(r, "a 400");
    }
  }
  assertEquals(first!.json, { error: "ids must be 1 to 200 distinct source or claim ids, comma-separated" });
  // exactly 200 distinct ids is allowed
  const full = await get(`/reports/linked?ids=${[X.S1, ...Array.from({ length: 199 }, () => id())].join(",")}`, "bob");
  assertEquals(full.status, 200);
  assertEquals(full.json.items.map((x: { id: string }) => x.id), [X.S1]);
});

t("L6 acting as alice (admin override), an admin as themselves and an on-behalf caller see none of alice's private report", async () => {
  await setup();
  await plantPrivate();
  for (const who of ["actingAsAlice", "admin", "mcpForAlice"] as const) {
    const n = await get(`/reports?limit=200`, who);
    assertEquals(n.status, 200);
    assert(!reportIds(n).includes(X.P_A), `${who} lists alice's private report`);
    noSecret(n, `${who} nodes`);
    const c = await get(`/reports/${X.P_A}`, who);
    assertEquals([c.status, c.json], [404, { error: "not found" }]);
    const l = await get(`/reports/linked?ids=${[X.S1, X.S2, X.C_PO, X.PC, X.C_MIX].join(",")}`, who);
    assertEquals(l.status, 200);
    noSecret(l, `${who} linked`);
    assertEquals(linkedOf(l, X.C_PO), undefined);
    assertEquals(linkedOf(l, X.PC), undefined);
    assertEquals(linkedOf(l, X.C_MIX)?.total, 1);
  }
  // acting as alice is alice for the existing act-as rules for RUNS (her run's report names her run) and NOT for her private report
  const c = await get(`/reports/${X.Y_A}`, "actingAsAlice");
  assertEquals([c.status, c.json.run_id], [200, X.J_A]);
});

t("L7 counts and totals: every answer bob and the admins got equals the answer from before alice's private report existed", async () => {
  await setup();
  await plantPrivate();
  assert(PROBES.length >= 20, "L0 recorded the probes");
  for (const [p, who] of PROBES) {
    const now = await get(p, who);
    const was = before.get(`${who} ${p}`)!;
    assertEquals(now.status, was.status, `${who} ${p}`);
    assertEquals(now.json, was.json, `${who} ${p}`);
    assertEquals(now.headers, was.headers, `${who} ${p}`);
  }
  // and alice's DID change (the private report is really there): the probe is not blind
  const a = await get(`/reports/linked?ids=${X.S1}`, "alice");
  assertNotEquals(a.json, before.get("alice S1")!.json);
  assertEquals(linkedOf(a, X.S1).total, linkedOf(before.get("alice S1")!, X.S1).total + 1);
});

t("L8 a shared report is visible to both; a source is answered only while it is active; a hidden synthesis and its claims are nobody's", async () => {
  await setup();
  await plantPrivate();
  // a suppressed (hidden) report citing S1, with a claim of its own
  await synthesis("Y_HID", [X.S1], 10);
  await sql(`UPDATE public.sources SET retraction_committed_at = now() WHERE id = $1`, [X.Y_HID]);
  await claim("C_HID", X.Y_HID);
  for (const who of ["alice", "bob", "admin"] as const) {
    const l = await get(`/reports/linked?ids=${[X.S1, X.S_HID, X.C_HID].join(",")}`, who);
    const s1 = linkedOf(l, X.S1);
    for (const k of ["Y_S", "Y_U"]) assert(s1.reports.some((r: { id: string }) => r.id === X[k]), `${who}: S1 cited by ${k}`);
    assert(!s1.reports.some((r: { id: string }) => r.id === X.Y_HID), `${who}: a hidden report cites nothing`);
    assertEquals(linkedOf(l, X.S_HID), undefined, `${who}: a suppressed source is not answered`);
    assertEquals(linkedOf(l, X.C_HID), undefined, `${who}: a hidden synthesis's claim is not answered`);
    const n = await get(`/reports?limit=200`, who);
    assert(!reportIds(n).includes(X.Y_HID), `${who}: a hidden report is no node`);
    assertEquals((await get(`/reports/${X.Y_HID}`, who)).status, 404);
  }
});

t("L9 bounded work: one statement for 'Cited by' whether 1 or 30 reports cite the source; the answer is capped at 20 with the exact total", async () => {
  await setup();
  await source("S_MANY");
  await source("S_ONE");
  for (let i = 0; i < 30; i++) await synthesis(`Y_MANY_${i}`, [X.S_MANY], 100 + i);
  await synthesis("Y_ONE", [X.S_ONE], 99);
  queries = 0;
  const one = await get(`/reports/linked?ids=${X.S_ONE}`, "bob");
  const qOne = queries;
  queries = 0;
  const many = await get(`/reports/linked?ids=${X.S_MANY}`, "bob");
  const qMany = queries;
  assertEquals([one.status, many.status], [200, 200]);
  assertEquals(qMany, qOne, "the number of statements does not grow with the number of reports");
  assertEquals(qOne, 1, "one statement");
  assertEquals(linkedOf(one, X.S_ONE).total, 1);
  const m = linkedOf(many, X.S_MANY);
  assertEquals([m.total, m.reports.length], [30, 20]);
  // newest first: the 20 newest of the 30 (Y_MANY_0 is the newest)
  assertEquals(m.reports[0].id, X.Y_MANY_0);
  // the node list: one statement, capped at 200
  queries = 0;
  const big = await get(`/reports?limit=9999`, "bob");
  assertEquals(big.status, 200);
  assertEquals(queries, 1);
  assertEquals(big.json.limit, 200);
  assert(big.json.reports.length <= 200);
  const small = await get(`/reports?limit=2`, "bob");
  assertEquals(small.json.reports.length, 2);
  assertEquals(small.json.total, big.json.total);
});

t("L10 every answer, 200, 400 and 404, is Cache-Control: private, no-store", async () => {
  await setup();
  for (const p of [`/reports`, `/reports/${X.Y_S}`, `/reports/${id()}`, `/reports/linked?ids=${X.S1}`, `/reports/linked?ids=x`]) {
    const r = await get(p, "bob");
    assertEquals(r.cache, "private, no-store", p);
  }
});

t("L12 share every report (operator 2026-12-15): bob's typed run, his idea-derived run, his Start-dialog run and an ownerless run each show their report to alice; no run is named to her", async () => {
  await setup();
  await source("S4");
  await synthesis("Y_BIDEA", [X.S4], 8);
  await synthesis("Y_BSTART", [X.S4], 7);
  await synthesis("Y_OL", [X.S4], 6);
  await run("J_BIDEA", null, "direct", X.Y_BIDEA);
  await handback(B, X.J_BIDEA, "idea", "idea-research");
  await run("J_BSTART", null, "direct", X.Y_BSTART);
  await handback(B, X.J_BSTART, "chat", "user-start");
  await run("J_OL", null, "direct", X.Y_OL); // no research_prompts row, no hand-back: a run with no recorded owner
  const n = await get(`/reports?limit=200`, "alice");
  for (const k of ["Y_B", "Y_BIDEA", "Y_BSTART", "Y_OL"]) {
    assert(reportIds(n).includes(X[k]), `alice lists ${k}`);
    const c = await get(`/reports/${X[k]}`, "alice");
    assertEquals([c.status, c.json.run_id, c.json.question, c.json.started_from], [200, null, null, null], `alice's card of ${k}`);
    assert(!c.text.includes("run question"), `${k}: no run question`);
  }
  const l = await get(`/reports/linked?ids=${X.S4}`, "alice");
  assertEquals(new Set(linkedOf(l, X.S4).reports.map((r: { id: string }) => r.id)), new Set([X.Y_BIDEA, X.Y_BSTART, X.Y_OL]));
  assertEquals(linkedOf(l, X.S4).total, 3);
  // the run stays its owner's: bob's own typed run is named to bob. (The planted Start-dialog run is a hand-back on a plain job, not the
  // boundary's derived root a real one is, so the runs rule does not call it bob's either; only alice's view of its REPORT is judged here.)
  assertEquals((await get(`/reports/${X.Y_B}`, "bob")).json.run_id, X.J_B);
});

t("L11 the existing library reads are unchanged by the new routes (recent and joined answer as before)", async () => {
  await setup();
  const r = await get(`/recent?days=7&limit=5`, "bob");
  assertEquals(r.status, 200);
  const j = await get(`/joined?ids=${X.S1}`, "bob");
  assertEquals([j.status, j.json.items.length], [200, 1]);
});

t("L99 cleanup", async () => {
  await cleanup();
  const left = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.sources WHERE title LIKE $1`, [`${MARK}%`]);
  assertEquals(left[0].n, 0);
  await appPool?.end();
  await fixPool?.end();
});

// deno test src/contracts/claim_read_integration_test.ts - rw-claim-read (GET contract/claims/{id}) over a REAL database.
//
// SKIPPED unless CONTRACT_TEST_DB_HOST (a DISPOSABLE database) is set; contract-test/run-contract-tests.ps1 [4a4] sets it,
// running the workbench side as ob_workbench and planting as a superuser (CR_ADMIN_USER / CR_ADMIN_PASSWORD), as the
// source reader's test does. Never point it at a live database: it plants rows (and removes them again).
// Identity: the identity seam with WORKSPACE_IDENTITY_HEADER = X-Test-Sub; x-test-inject sets a whole identity (an admin,
// an admin acting as somebody, an on-behalf caller).
//
// TWO PEOPLE: alice owns every private row, each of which carries the marker A.MARK in every text column it has; bob's
// answers, headers included, are searched for it.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { Hono } from "hono";
import { type Db, poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { createContractApp } from "./app.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { chunkText } from "../util/chunk.ts";
import { identitySeam, seamDeps } from "../middleware/identity.ts";
import { ClaimRead } from "./schemas/claim_read.ts";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !HOST;
const mk = (user: string, password: string) =>
  new Pool({ hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain", user, password }, 3, true);
const appPool = HOST ? mk(Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "") : null;
const adminPool = HOST ? mk(Deno.env.get("CR_ADMIN_USER") ?? "postgres", Deno.env.get("CR_ADMIN_PASSWORD") ?? Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "") : null;
const admin = adminPool ? poolDb(adminPool) : null;
// the services' own database login (ob_app_memory): it files a private report's claims, as the research service does
const servicePool = HOST ? mk(Deno.env.get("CR_APP_USER") ?? "ob_app_memory", Deno.env.get("CR_APP_PASSWORD") ?? Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "") : null;
const asService = servicePool ? poolDb(servicePool) : null;

// every statement the route runs is counted (a transaction's too)
let statements = 0;
const asked: string[] = []; // their text, in order (CR31)
let broken: Error | null = null; // while set, every statement fails with it (CR11)
let brokenSql: string | null = null; // while set, the database itself is asked this instead, and raises (CR28)
const counted = (d: Db): Db => ({
  query: (s: string, a?: unknown[]) => (statements++, asked.push(s), broken ? Promise.reject(broken) : brokenSql ? d.query(brokenSql) : d.query(s, a)),
  tx: (fn) => d.tx((t) => fn(counted(t))),
}) as Db;
const db = appPool ? counted(poolDb(appPool)) : null;

const logs: string[] = [];
const SERVICE_KEY = "claim-read-service-key-0123456789";
// openbrain-mcp's lane, the real one: its service key plus the user's own signed access token (middleware/identity.ts)
const MCP_KEY = "claim-read-mcp-key-0123456789abcdef";
const OIDC = { iss: "https://auth.lab.invalid/application/o/owui/", aud: "owui-lab" };
const rsa = await generateKeyPair("RS256", { extractable: true });
const jwk = { ...(await exportJWK(rsa.publicKey)), kid: "lab", use: "sig", alg: "RS256" };
const userToken = (sub: string) =>
  new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "lab" }).setIssuer(OIDC.iss).setAudience(OIDC.aud)
    .setSubject(sub).setIssuedAt().setExpirationTime("1h").sign(rsa.privateKey);
const front = db
  ? (() => {
    const app = createContractApp({
      db, registry: new RegistryReader(db, 0), scorer: unavailableScorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
      embed: () => Promise.reject(new Error("claim read calls no model")), streamPollMs: 20, log: (m) => logs.push(m),
      privateView: { signIn: true, defaultSub: "" },
    });
    const h = new Hono();
    const env = (k: string) => ({
      WORKSPACE_SERVICE_KEYS: `cr-test=${SERVICE_KEY};mcp=${MCP_KEY}`, WORKSPACE_IDENTITY_HEADER: "X-Test-Sub",
      MCP_OWUI_OIDC_ISSUER: OIDC.iss, MCP_OWUI_OIDC_AUDIENCE: OIDC.aud, MCP_OWUI_OIDC_JWKS: JSON.stringify({ keys: [jwk] }),
    } as Record<string, string>)[k];
    h.use("*", identitySeam(seamDeps(null, env)));
    h.use("*", async (c, next) => {
      const inj = c.req.header("x-test-inject");
      const who = c.get("identity" as never) as { kind?: string; sub: string } | undefined;
      if (inj) c.set("identity" as never, JSON.parse(inj) as never);
      else if (who?.kind === "header") c.set("identity" as never, { ...who, kind: "user", actor: who.sub } as never);
      await next();
    });
    h.route("/", app);
    return h;
  })()
  : null;

const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });
const sql = <T = Record<string, unknown>>(text: string, args: unknown[] = []) => admin!.query<T>(text, args);
const uuid = () => crypto.randomUUID();
const R = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const A = { sub: `lab-cr-alice-${R}`, MARK: `ALICEMARK${R}` };
const B = { sub: `lab-cr-bob-${R}` };
const ADMIN = `lab-cr-admin-${R}`;
const BATCH = uuid();

type Opts = { service?: boolean; token?: string; inject?: Record<string, unknown>; query?: string };
async function read(id: string, as: string | null, o: Opts = {}) {
  const r = await front!.request(`/workbench/contract/claims/${id}${o.query ?? ""}`, {
    headers: {
      ...(as ? { "X-Test-Sub": as } : {}), ...(o.service ? { "x-brain-key": SERVICE_KEY } : {}),
      ...(o.token ? { "x-brain-key": MCP_KEY, "x-ob-user-token": o.token } : {}),
      ...(o.inject ? { "x-test-inject": JSON.stringify(o.inject) } : {}),
    },
  });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  const head = JSON.stringify([...r.headers.entries()]);
  return { status: r.status, text, json, head, all: `${head}\n${text}` };
}
async function listed(q: string, as: string) {
  const r = await front!.request(`/workbench/contract/claims?q=${encodeURIComponent(q)}`, { headers: { "X-Test-Sub": as } });
  return await r.json() as { claims: any[] };
}
async function reader(source: string, as: string) {
  const r = await front!.request(`/workbench/contract/sources/${source}/reader`, { headers: { "X-Test-Sub": as } });
  return await r.json() as { chunks: { idx: number; content: string; claims: { claim_id: string }[] }[] };
}

// ── planting ────────────────────────────────────────────────────────────────────────────────────────────────────────
const made = { jobs: [] as string[], filed: [] as string[], claims: [] as string[], sources: [] as string[], threads: [] as string[], pages: [] as string[], reports: [] as string[], held: [] as string[], ideas: [] as string[] };

async function source(chunks: string[], o: { title?: string; url?: string | null; type?: string; id?: string } = {}) {
  const id = o.id ?? uuid();
  await sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, $4, $5, 'example.org', '{}')`,
    [id, o.url === undefined ? `https://example.org/cr/${id}` : o.url, o.title ?? `Source ${id.slice(0, 8)}`, chunks.join("\n\n") || "no chunks", o.type ?? "web_article"]);
  if (chunks.length) {
    await sql(`INSERT INTO public.source_chunks (source_id, idx, content) SELECT $1, o - 1, c FROM unnest($2::text[]) WITH ORDINALITY x(c, o)`,
      [id, chunks]);
  }
  made.sources.push(id);
  return id;
}
async function claim(text: string, o: { thread?: string | null; synthesis?: string | null; id?: string; at?: string } = {}) {
  const id = o.id ?? uuid();
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, thread_id, synthesis_id, created_at) VALUES ($1, $2, 'sourced', $3, $4, COALESCE($5::timestamptz, now()))`,
    [id, text, o.thread ?? null, o.synthesis ?? null, o.at ?? null]);
  made.claims.push(id);
  return id;
}
const edge = (c: string, s: string, type = "states") => sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, $3)`, [c, s, type]);
const parent = (c: string, p: string, type = "inferred_from") => sql(`INSERT INTO public.claim_sources (claim_id, parent_claim_id, edge_type) VALUES ($1, $2, $3)`, [c, p, type]);
async function privateReportClaim(text: string) {
  const id = await claim(text);
  const report = uuid();
  await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content, research_query) VALUES ($1, $2, $3, $4, $5, $6)`,
    [report, `cr-${report}`, A.sub, `${A.MARK} report title`, `${A.MARK} report body`, `${A.MARK} question?`]);
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [report, id]);
  made.reports.push(report);
  return id;
}

// alice's private report and its claim THE WAY THE STACK FILES THEM (slot 570): the report row, then private_report_claim_file
// and private_report_claim_edge, all as the services' login. The claim lands in the owner-only store, its edges to shared sources.
async function filedReportClaim(text: string, idea: string, thread: string | null, edges: [string, string][]) {
  const job = (await sql<{ id: string }>(
    `INSERT INTO public.research_jobs (status, origin, query, refinery_id, branch_kind, finished_at) VALUES ('done', 'manual', $1, $2, 'idea', now()) RETURNING id::text AS id`,
    [`${A.MARK} question`, idea],
  ))[0].id;
  made.jobs.push(job);
  const key = `cr-filed-${uuid()}`;
  await asService!.query(`INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, job_id, title, content) VALUES ($1, $2, $3, $4, $5, $6)`,
    [key, A.sub, idea, job, `${A.MARK} filed report`, `${A.MARK} filed body`]);
  const id = (await asService!.query<{ id: string }>(
    `SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, $4::uuid, 'sourced', NULL, NULL, NULL, '{}'::jsonb) f`,
    [key, job, text, thread],
  ))[0].id;
  for (const [source_, type] of edges) await asService!.query(`SELECT public.private_report_claim_edge($1::uuid, $2::uuid, $3, 1.0)`, [id, source_, type]);
  made.filed.push(id);
  return id;
}

const colsOf = async (table: string) =>
  (await sql<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [table])).map((r) => r.column_name);
// out of a shared table into alice's owner-only copy of it (only the columns both have: a later slot may add one)
async function move(table: string, priv: string, id: string) {
  const there = new Set(await colsOf(priv));
  const cols = (await colsOf(table)).filter((c) => there.has(c)).join(", ");
  await sql(`INSERT INTO public.${priv} (${cols}, inlet_owner_sub, inlet_batch) SELECT ${cols}, $1, $2 FROM public.${table} WHERE id = $3`, [A.sub, BATCH, id]);
  await sql(`DELETE FROM public.${table} WHERE id = $1`, [id]);
}

const world = {} as Record<string, any>;
let planted: Promise<void> | null = null;
const ready = () => planted ??= plant();

async function plant() {
  const thread = uuid();
  const slug = `cr-topic-${R}`;
  await sql(`INSERT INTO public.threads (id, name, slug) VALUES ($1, $2, $3)`, [thread, `Claim read topic ${R}`, slug]);
  made.threads.push(thread);
  const page = `content/notebooks/${slug}/${slug}`;
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'note', $2, 'hub', '[]'::jsonb)`, [page, `Topic hub ${R}`]);
  made.pages.push(page);
  const bare = uuid();
  await sql(`INSERT INTO public.threads (id, name, slug) VALUES ($1, $2, $3)`, [bare, `No page ${R}`, `cr-nopage-${R}`]);
  made.threads.push(bare);
  Object.assign(world, { thread, page, bare });

  // the shared claim bob and alice both read: every way something private or hidden can hang off it
  const words = `Tidal plants reached ninety four percent availability ${R}`;
  const open = await source([`Intro text.`, `Over two years the survey found that ${words.toLowerCase()} across sites. It was stable.`], { title: `Open study ${R}` });
  const hidden = await source([`${words}. HIDDENTEXT${R}`], { title: `HIDDENTITLE${R}`, type: "paper", url: `https://example.org/HIDDENURL${R}` });
  const cut = await source([`${words}. CUTTEXT${R}`], { title: `CUTTITLE${R}`, url: `https://example.org/CUTURL${R}` });
  const gone = await source([`${words}. ERASEDTEXT${R}`], { title: `ERASEDTITLE${R}` });
  const shared = await claim(words, { thread, at: "2026-01-01T00:00:00Z" });
  await edge(shared, open, "states");
  await edge(shared, hidden, "corroborates");
  await edge(shared, cut, "states");
  await edge(shared, gone, "states");
  const basis = await claim(`Basis claim ${R}`);
  await edge(basis, open);
  await parent(shared, basis, "inferred_from");
  const alices = await privateReportClaim(`${A.MARK} alice private report says the plants are overrated`);
  await edge(alices, open, "states");
  await parent(shared, alices, "contradicts"); // newer than `shared`: contradicted_by_newer only for who may see it
  const synthesis = await source([`A hidden synthesis. SYNTHTEXT${R}`], { type: "research_synthesis", url: null, title: `SYNTHTITLE${R}` });
  const ofHidden = await claim(`OFHIDDEN${R} a claim of a hidden report contradicts this`, { synthesis });
  await edge(ofHidden, open);
  await parent(shared, ofHidden, "contradicts");

  // alice's WAITING source (held, her idea's) and her PRIVATE (inlet) source linked to the shared claim
  const idea = uuid();
  await sql(`INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub) VALUES ($1, $2, $3, 'engaged', 1, $4, $4)`,
    [idea, `${A.MARK} idea`, `${A.MARK} idea summary`, A.sub]);
  made.ideas.push(idea);
  const held = uuid();
  await sql(`INSERT INTO public.held_sources (id, refinery_id, url, title, content, content_type, content_hash, added_by) VALUES ($1, $2, $3, $4, $5, 'web_article', md5($5), $6)`,
    [held, idea, `https://example.org/${A.MARK}/held`, `${A.MARK} waiting source`, `${A.MARK} ${words}`, A.sub]);
  made.held.push(held);
  // as slot 440 leaves a private source: planted shared, copied to the owner-only store, deleted (470 refuses a shared transcript)
  const inlet = await source([], { id: uuid(), title: `${A.MARK} private transcript`, url: `https://example.org/${A.MARK}/inlet` });
  await sql(`UPDATE public.sources SET content = $2 WHERE id = $1`, [inlet, `${A.MARK} ${words}`]);
  await move("sources", "inlet_private_sources", inlet);
  await sql(`UPDATE public.inlet_private_sources SET content_type = 'podcast_transcript' WHERE id = $1`, [inlet]);
  await sql(`INSERT INTO public.inlet_private_claim_links (claim_id, source_id, owner_sub, batch, row_data) VALUES ($1, $2, $3, $4, '{"edge_type":"states"}')`,
    [shared, inlet, A.sub, BATCH]);
  await sql(`INSERT INTO public.user_document_listings (owner_sub, path, title, outbound_links) VALUES ($1, $2, $3, $4::jsonb)`,
    [A.sub, `documents/${A.MARK}.md`, `${A.MARK} document`, JSON.stringify([{ kind: "claim", id: shared }])]).catch((e) => console.log("no listing planted:", e.message));

  // alice's own private claim (moved out of public.claims, slot 440) on her private source, with a private parent
  const parentPriv = uuid(), mine = uuid();
  for (const [id, text] of [[parentPriv, `${A.MARK} private parent claim`], [mine, `${A.MARK} my private claim`]]) {
    await claim(text, { id });
    await move("claims", "inlet_private_claims", id);
  }
  await sql(`INSERT INTO public.inlet_private_claim_sources (claim_id, edge_ref, owner_sub, batch, source_id, row_data) VALUES ($1::uuid, md5($1::text || 's'), $2, $3, $4, '{"edge_type":"states"}')`,
    [mine, A.sub, BATCH, inlet]);
  await sql(`INSERT INTO public.inlet_private_claim_sources (claim_id, edge_ref, owner_sub, batch, parent_claim_id, row_data) VALUES ($1::uuid, md5($1::text || 'p'), $2, $3, $4, '{"edge_type":"inferred_from"}')`,
    [mine, A.sub, BATCH, parentPriv]);

  // only now hide, cut loose, erase and suppress: the edges exist, as for a source that was used and then withdrawn
  await sql(`UPDATE public.sources SET retracted_at = now(), retraction_committed_at = now() WHERE id = ANY($1::uuid[])`, [[hidden, synthesis]]);
  await sql(`UPDATE public.sources SET retracted_at = now(), retraction_committed_at = now(), unlinked_at = now() WHERE id = $1`, [cut]);
  await sql(`DELETE FROM public.sources WHERE id = $1`, [gone]);

  // the report claim as the stack files it, with edges to shared sources (one of them hidden), on a thread that has a page
  const filed = await filedReportClaim(`${A.MARK} filed: the plants fell short`, idea, thread, [[open, "states"], [hidden, "corroborates"]]);
  // a claim of a HIDDEN report that also carries alice's private link: hidden from her like from anyone who is not an administrator
  const mixedHidden = await claim(`OFHIDDENMIXED${R} a claim of a hidden report with her link`, { synthesis });
  await edge(mixedHidden, open);
  await sql(`INSERT INTO public.inlet_private_claim_links (claim_id, source_id, owner_sub, batch, row_data) VALUES ($1, $2, $3, $4, '{"edge_type":"states"}')`,
    [mixedHidden, inlet, A.sub, BATCH]);

  Object.assign(world, { words, shared, open, hidden, cut, gone, basis, alices, synthesis, ofHidden, held, inlet, mine, parentPriv, filed, mixedHidden });
}

async function unplant() {
  await sql(`DELETE FROM public.inlet_private_claim_links WHERE batch = $1`, [BATCH]);
  await sql(`DELETE FROM public.inlet_private_claim_sources WHERE batch = $1`, [BATCH]);
  await sql(`DELETE FROM public.inlet_private_claims WHERE inlet_batch = $1`, [BATCH]);
  await sql(`DELETE FROM public.inlet_private_sources WHERE inlet_batch = $1`, [BATCH]);
  await sql(`DELETE FROM public.user_document_listings WHERE owner_sub = $1`, [A.sub]);
  await sql(`DELETE FROM public.inlet_private_claim_sources WHERE claim_id = ANY($1::uuid[])`, [made.filed]);
  await sql(`DELETE FROM public.research_private_report_claims WHERE claim_id = ANY($1::uuid[])`, [made.filed]);
  await sql(`DELETE FROM public.inlet_private_claims WHERE id = ANY($1::uuid[])`, [made.filed]);
  await sql(`DELETE FROM public.research_private_reports WHERE id = ANY($1::uuid[]) OR job_id = ANY($2::uuid[])`, [made.reports, made.jobs]);
  await sql(`DELETE FROM public.research_jobs WHERE id = ANY($1::uuid[])`, [made.jobs]);
  await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [made.claims]);
  await sql(`DELETE FROM public.held_sources WHERE id = ANY($1::uuid[])`, [made.held]);
  await sql(`DELETE FROM public.ideas WHERE id = ANY($1::uuid[])`, [made.ideas]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [made.sources]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [made.pages]);
  await sql(`DELETE FROM public.threads WHERE id = ANY($1::uuid[])`, [made.threads]);
}

const bySource = (json: any, id: string) => json.sources.find((s: any) => s.source_id === id);
const ok = (r: { status: number; text: string; json: any; head: string }) => {
  assertEquals(r.status, 200, r.text);
  const p = ClaimRead.safeParse(r.json);
  assert(p.success, JSON.stringify(p.error?.issues));
  assert(r.head.includes('["cache-control","private, no-store"]'), r.head);
};

// ── the tests ───────────────────────────────────────────────────────────────────────────────────────────────────────
t("CR1 claims with 0, 1, 3, 40 and 60 sources: every source with its relation up to 50, the exact total", async () => {
  await ready();
  const types = ["states", "corroborates", "inferred_from", "contradicts"];
  for (const n of [0, 1, 3, 40, 60]) {
    const c = await claim(`Sized sources claim ${n} ${R}`);
    const want: [string, string][] = [];
    for (let i = 0; i < n; i++) {
      const s = await source([`Passage says Sized sources claim ${n} ${R} here.`]);
      await edge(c, s, types[i % 4]);
      want.push([s, types[i % 4]]);
    }
    const r = await read(c, B.sub);
    ok(r);
    assertEquals(r.json.sources_total, n);
    assertEquals(r.json.sources.map((s: any) => [s.source_id, s.edge_type]), want.slice(0, 50));
    for (const s of r.json.sources) {
      assertEquals(s.content_type, "web_article");
      assertEquals(s.quote.exact, true, s.quote.text);
    }
  }
});

t("CR2 0, 2, 30 and 60 related claims: each with its relation, text and status; contradicting first; the exact total", async () => {
  await ready();
  for (const n of [0, 2, 30, 60]) {
    const c = await claim(`Related claim base ${n} ${R}`);
    const want: string[] = [];
    for (let i = 0; i < n; i++) {
      const p = await claim(`Other ${n}/${i} ${R}`);
      const type = i % 2 ? "contradicts" : "inferred_from";
      await parent(c, p, type);
      want.push(`${type === "contradicts" ? 0 : 1}:${String(i).padStart(3, "0")}:${p}:${type}`);
    }
    if (n) await sql(`UPDATE public.claims SET status = 'retracted' WHERE text = $1`, [`Other ${n}/0 ${R}`]);
    const r = await read(c, B.sub);
    ok(r);
    assertEquals(r.json.related_total, n);
    assertEquals(r.json.related.map((x: any) => `${x.id}:${x.relation}`), want.sort().slice(0, 50).map((w) => w.split(":").slice(2).join(":")));
    if (n) assertEquals(r.json.related.filter((x: any) => x.status === "retracted").length, 1);
    assert(r.json.related.every((x: any) => x.text.startsWith(`Other ${n}/`)));
  }
});

t("CR3 the fields of the claim are the list's, field for field", async () => {
  await ready();
  for (const as of [B.sub, A.sub]) {
    const mine = (await read(world.shared, as)).json;
    const theirs = (await listed(world.words, as)).claims.find((c) => c.id === world.shared);
    assert(theirs);
    for (const k of Object.keys(theirs)) {
      if (k === "sources") continue;
      // the one field where the two differ: a claim of a hidden report is not allowed to flag this one here (CR6)
      if (k === "contradicted_by_newer") continue;
      assertEquals(mine[k], theirs[k], k);
    }
    assertEquals(mine.sources.map(({ content_type: _c, quote: _q, ...e }: any) => e), theirs.sources);
  }
});

t("CR4 quotes: cut from the stored text, at most 400 characters, exact only word for word, null when not found", async () => {
  await ready();
  const long = "This sentence only pads the passage out with many other words. ".repeat(20);
  const cases: [string, string, string[], boolean | null][] = [
    ["verbatim", "The reactor ran for ninety days", [`${long}The reactor ran for ninety days. ${long}`], true],
    ["other case and spacing", "The reactor ran for ninety days", ["THE REACTOR  ran\nfor ninety days, they said."], true],
    ["number cut short", "Interest rates rose 5", ["Interest rates rose 50 points."], false],
    ["decimal cut short", "Interest rates rose 5", ["Interest rates rose 5.5 points."], false],
    ["word cut short", "toxic waste was found", ["non-toxic waste was found."], false],
    ["plural", "the pump seals the pipe", ["the pump seals the pipes."], false],
    ["a later whole occurrence", "rose 5", ["It rose 50. Later it rose 5."], true],
    ["loose", "Availability averaged ninety four percent across all studied sites", [`${long}Across the studied sites availability was ninety four percent. ${long}`], false],
    ["loose, one long line", "harbour dredging happens every second spring season", [`${"filler ".repeat(300)}dredging of the harbour happens each second spring ${"filler ".repeat(300)}`], false],
    ["astral characters", "rocket launch window", ["\u{1F680}".repeat(300) + " rocket launch window " + "\u{1F680}".repeat(300)], true],
    ["longer than the limit", Array.from({ length: 90 }, (_, i) => `word${i}`).join(" "), [Array.from({ length: 90 }, (_, i) => `word${i}`).join(" ")], true],
    ["not found", "Penguins navigate by starlight", ["Nothing here is about that at all."], null],
    ["no chunks", "Anything at all here", [], null],
  ];
  for (const [name, text, chunks, exact] of cases) {
    const c = await claim(text);
    const s = await source(chunks);
    await edge(c, s);
    const q = bySource((await read(c, B.sub)).json, s).quote;
    if (exact === null) {
      assertEquals(q, null, name);
      continue;
    }
    assert(q, name);
    assertEquals(q.exact, exact, `${name}: ${q.text}`);
    assert(q.text.length > 0 && q.text.length <= 400, `${name}: ${q.text.length}`);
    assert(chunks[q.passage].includes(q.text), `${name}: not cut out of the stored text: ${q.text}`);
    assert(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(q.text), `${name}: half a character`);
    if (name === "loose") assert(q.text.includes("availability was ninety four percent"), q.text);
    if (name === "a later whole occurrence") assert(q.text.includes("rose 5."), q.text);
  }
});

t("CR5 the source reader puts the claim in the same passage", async () => {
  await ready();
  const c = await claim(`Sensors recorded turbine output every ten minutes ${R}`);
  const verbatim = await source(["Intro.", "Method.", `Sensors recorded turbine output every ten minutes ${R}.`, `Sensors recorded turbine output every ten minutes ${R}.`]);
  const loose = await source(["Intro.", `turbine sensors: output recorded at ten minute intervals, every one of the ${R}`, "End."]);
  await edge(c, verbatim);
  await edge(c, loose);
  const r = await read(c, B.sub);
  ok(r);
  for (const s of [verbatim, loose]) {
    const q = bySource(r.json, s).quote;
    const placed = (await reader(s, B.sub)).chunks.filter((k) => k.claims.some((x) => x.claim_id === c)).map((k) => k.idx);
    assertEquals(placed, [q.passage]);
  }
});

t("CR6 two people: bob reads nothing of alice's - related claims, totals, sources and contradicted_by_newer agree with what he may see", async () => {
  await ready();
  const w = world;
  const b = await read(w.shared, B.sub);
  ok(b);
  assert(!b.all.includes(A.MARK), "alice's marker in bob's answer");
  for (const hidden of [`OFHIDDEN${R}`, `HIDDENTITLE${R}`, `HIDDENTEXT${R}`, `HIDDENURL${R}`, `CUTTITLE${R}`, `CUTTEXT${R}`, `CUTURL${R}`, `ERASEDTITLE${R}`, `ERASEDTEXT${R}`, `SYNTHTITLE${R}`, `SYNTHTEXT${R}`]) {
    assert(!b.all.includes(hidden), hidden);
  }
  for (const id of [w.alices, w.ofHidden, w.held, w.inlet, w.gone, w.filed, w.mixedHidden]) assert(!b.all.includes(id), id);
  assertEquals(b.json.related.map((x: any) => [x.id, x.relation]), [[w.basis, "inferred_from"]]);
  assertEquals(b.json.related_total, 1);
  assertEquals(b.json.contradicted_by_newer, false);
  assertEquals(b.json.private, false);
  assertEquals(b.json.sources_total, 3);
  for (const [id, state] of [[w.hidden, "suppressed"], [w.cut, "unlinked"]]) {
    const s = bySource(b.json, id);
    assert(s.edge_id !== null && s.edge_type);
    assertEquals([s.lifecycle, s.title, s.url, s.content_type, s.quote], [state, "", null, null, null]);
  }
  assertEquals(bySource(b.json, w.open).quote.exact, true);
  assertEquals(b.json.topics, [{ id: w.page, title: `Topic hub ${R}` }]);

  // alice sees her own private report claim among the related ones, and the flag with it
  const a = await read(w.shared, A.sub);
  ok(a);
  assertEquals(a.json.related.map((x: any) => x.id), [w.alices, w.basis]);
  assertEquals(a.json.related_total, 2);
  assertEquals(a.json.contradicted_by_newer, true);
  assert(!a.text.includes(`OFHIDDEN${R}`));

  // an administrator as themselves sees what is hidden, never alice's private claim or private source
  const ad = await read(w.shared, null, { inject: { sub: ADMIN, actor: ADMIN, kind: "user", admin: true } });
  ok(ad);
  assert(!ad.all.includes(A.MARK));
  assertEquals(ad.json.related.map((x: any) => x.id), [w.ofHidden, w.basis]);
  assertEquals(ad.json.contradicted_by_newer, true);
  assertEquals(bySource(ad.json, w.hidden).title, `HIDDENTITLE${R}`);
  assert(bySource(ad.json, w.hidden).quote.text.includes("percent"));
  assertEquals(bySource(ad.json, w.hidden).content_type, "paper");

  // acting as alice, on behalf of alice, a service, nobody: bob's view
  const real = await userToken(A.sub);
  assertEquals((await read(w.shared, null, { token: `${real.slice(0, -6)}AAAAAA` })).status, 401); // the token is verified
  const others: Opts[] = [
    { token: real },
    { inject: { sub: A.sub, actor: ADMIN, kind: "user", admin: true, impersonating: true } },
    { inject: { sub: A.sub, actor: "openbrain-mcp", kind: "on-behalf" } },
    { service: true },
    {},
  ];
  for (const o of others) {
    const r = await read(w.shared, null, o);
    ok(r);
    assert(!r.all.includes(A.MARK), JSON.stringify(o));
    assertEquals(r.json.related_total, 1, JSON.stringify(o));
    assertEquals(r.json.contradicted_by_newer, false);
    assertEquals(bySource(r.json, w.hidden).title, "");
  }
});

t("CR7 every claim the caller may not have is the one 404: body, headers and statements run", async () => {
  await ready();
  const w = world;
  const actAs = { inject: { sub: A.sub, actor: ADMIN, kind: "user", admin: true, impersonating: true } };
  const behalf = { inject: { sub: A.sub, actor: "openbrain-mcp", kind: "on-behalf" } };
  const admin_ = { inject: { sub: ADMIN, actor: ADMIN, kind: "user", admin: true } };
  const callers: [string, string | null, Opts, string[]][] = [
    ["openbrain-mcp's key with alice's token", null, { token: await userToken(A.sub) }, [w.alices, w.ofHidden, w.mine, w.filed, w.mixedHidden]],
    ["bob", B.sub, {}, [w.alices, w.ofHidden, w.mine, w.parentPriv, w.filed, w.mixedHidden]],
    ["admin", null, admin_, [w.alices, w.mine, w.parentPriv, w.filed]],
    ["admin acting as alice", null, actAs, [w.alices, w.ofHidden, w.mine, w.filed, w.mixedHidden]],
    ["on behalf of alice", null, behalf, [w.alices, w.mine, w.filed, w.mixedHidden]],
    ["service", null, { service: true }, [w.alices, w.ofHidden, w.mine, w.filed]],
    ["nobody", null, {}, [w.alices, w.mine, w.filed]],
    ["alice", A.sub, {}, [w.ofHidden, w.mixedHidden]],
  ];
  for (const [who, as, o, ids] of callers) {
    statements = 0;
    const missing = await read(uuid(), as, o);
    const ran = statements;
    assertEquals(missing.status, 404, who);
    assertEquals(JSON.parse(missing.text), { error: "no claim with this id" });
    assert(missing.head.includes('["cache-control","private, no-store"]'), missing.head);
    for (const id of [...ids, "not-a-uuid", "1", `${w.shared}x`, "%27%20OR%201=1"]) {
      statements = 0;
      const r = await read(id, as, o);
      assertEquals([r.status, r.text, r.head, statements], [404, missing.text, missing.head, ran], `${who} ${id}`);
    }
    // the cloud door's filter gets nothing, for a claim everyone may read too
    const f = await read(w.shared, as, { ...o, query: "?metadata_filter=%7B%22share%22%3A%22cloud%22%7D" });
    assertEquals([f.status, f.text], [404, missing.text], who);
  }
  assertEquals((await read(w.ofHidden, null, admin_)).status, 200);
  assertEquals((await read(w.mixedHidden, null, admin_)).status, 200);
  // the time: the same statements for every one of them; the medians of 25 reads are printed and may not differ by more than 25 ms
  const median = async (id: string) => {
    const ms: number[] = [];
    for (let i = 0; i < 25; i++) {
      const from = performance.now();
      await read(id, B.sub);
      ms.push(performance.now() - from);
    }
    return ms.sort((x, y) => x - y)[12];
  };
  const times = { missing: await median(uuid()), private: await median(w.alices), hiddenReport: await median(w.ofHidden), malformed: await median("not-a-uuid") };
  console.log(`CR7 median ms of a 404: ${Object.entries(times).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", ")}`);
  for (const [k, v] of Object.entries(times)) assert(Math.abs(v - times.missing) < 25, `${k} ${v} vs missing ${times.missing}`);
});

t("CR8 the owner's private claims: private, no quote; anyone else gets the 404 (CR7)", async () => {
  await ready();
  const w = world;
  const mine = await read(w.mine, A.sub);
  ok(mine);
  assertEquals(mine.json.private, true);
  assertEquals(mine.json.text, `${A.MARK} my private claim`);
  assertEquals(mine.json.sources.length, 1);
  assertEquals([mine.json.sources[0].source_id, mine.json.sources[0].quote, mine.json.sources[0].content_type], [w.inlet, null, "podcast"]);
  assertEquals(mine.json.related.map((x: any) => x.id), [w.parentPriv]);
  // what the owner-only function cannot supply is null, never 0, empty or false (CR19 names every field)
  assertEquals([mine.json.sources_total, mine.json.related_total], [null, null]);
  // from her private REPORT: still in public.claims, hers, and marked private; its sources are shared, so it is quoted
  const rep = await read(w.alices, A.sub);
  ok(rep);
  assertEquals(rep.json.private, true);
  assertEquals(rep.json.sources_total, 1);
});

t("CR19 her report claim, filed the way the stack files it: nothing the owner-only read cannot supply is made up", async () => {
  await ready();
  const w = world;
  const stored = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.inlet_private_claim_sources WHERE claim_id = $1`, [w.filed]);
  assertEquals([stored[0].n, (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.claims WHERE id = $1`, [w.filed]))[0].n], [2, 0]);
  const r = await read(w.filed, A.sub);
  ok(r);
  const { id, text, epistemic_tag, status, private: priv, ...rest } = r.json;
  assertEquals([id, text, epistemic_tag, status, priv], [w.filed, `${A.MARK} filed: the plants fell short`, "sourced", "active", true]);
  assertEquals(rest, Object.fromEntries([
    "confidence", "contradicted", "grounded", "state", "state_detail", "thread_id", "synthesis_id", "edges_by_type", "verdict",
    "corroborations", "contradicted_by_newer", "community_only", "community_consensus", "sources", "sources_total", "related",
    "related_total", "topics",
  ].map((k) => [k, null])));
  // a value the function really gives is not blanked
  await sql(`UPDATE public.inlet_private_claims SET confidence = 0.5, contradicted = true WHERE id = $1`, [w.filed]);
  const kept = await read(w.filed, A.sub);
  assertEquals([kept.json.confidence, kept.json.contradicted], [0.5, true]);
});

t("CR12 a very long claim: the claim read and the source reader answer, and no line of the log holds it", async () => {
  await ready();
  for (const size of [20_000, 200_000]) {
    const text = `LONGCLAIM${R} ${"the tidal plant ran for ninety days ".repeat(size / 36)}`.slice(0, size).trim();
    const c = await claim(text);
    const s = await source([`Intro. ${text}. End.`, "Another passage."]);
    await edge(c, s);
    const r = await read(c, B.sub);
    ok(r);
    assertEquals([r.json.sources[0].quote.exact, r.json.sources[0].quote.passage], [true, 0]);
    const placed = (await reader(s, B.sub)).chunks.filter((k) => k.claims.some((x) => x.claim_id === c)).map((k) => k.idx);
    assertEquals(placed, [0]);
  }
  assertEquals(logs.filter((l) => l.includes(`LONGCLAIM${R}`)), []);
});

t("CR9 topics: the thread's page only when it exists", async () => {
  await ready();
  const none = await claim(`No page claim ${R}`, { thread: world.bare });
  const loose = await claim(`No thread claim ${R}`);
  for (const c of [none, loose]) assertEquals((await read(c, B.sub)).json.topics, []);
});

t("CR10 a fixed number of statements, and 40 sources of 200 passages each under 500 ms", async () => {
  await ready();
  const words = `Offshore turbines needed fewer repairs than onshore turbines during the study ${R}`;
  const one = await claim(`${words} one`);
  const forty = await claim(words);
  const passage = (i: number) =>
    `Passage ${i}. The operators logged wind speed, blade pitch and gearbox temperature for every turbine on the site. ` +
    "Maintenance crews visited by boat when the sea allowed it and by helicopter otherwise, and each visit was recorded. ".repeat(6);
  for (let n = 0; n < 40; n++) {
    const chunks = Array.from({ length: 200 }, (_, i) => passage(i));
    // half hold the words word for word near the end, half only loosely: both searches run over long sources
    chunks[190] += n % 2 ? ` ${words}.` : ` During the study, onshore turbines needed more repairs than offshore turbines ${R}.`;
    await edge(forty, await source(chunks));
    if (n === 0) await edge(one, (await sql<{ source_id: string }>(`SELECT source_id::text FROM public.claim_sources WHERE claim_id = $1 AND source_id IS NOT NULL`, [forty]))[0].source_id);
  }
  await sql(`ANALYZE public.source_chunks`);
  await read(one, B.sub);
  statements = 0;
  ok(await read(one, B.sub));
  const forOne = statements;
  const times: number[] = [];
  let last: any;
  for (let i = 0; i < 7; i++) {
    statements = 0;
    const from = performance.now();
    last = await read(forty, B.sub);
    times.push(performance.now() - from);
    assertEquals(statements, forOne, "the number of statements grows with the sources");
  }
  ok(last);
  assertEquals(last.json.sources.length, 40);
  assert(last.json.sources.every((s: any) => s.quote && s.quote.passage === 190));
  assertEquals(last.json.sources.filter((s: any) => s.quote.exact).length, 20);
  times.sort((a, b) => a - b);
  console.log(`CR10 statements ${forOne}; 40 x 200 passages, 7 reads, ms: ${times.map((x) => x.toFixed(0)).join(" ")}`);
  assert(times[3] < 500, `median ${times[3].toFixed(0)} ms`);
});

t("CR11 nothing of a claim reaches a log line; a database failure is a bare 500, never cached", async () => {
  await ready();
  const seen: string[] = [];
  const keep = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a: unknown[]) => void seen.push(a.map(String).join(" "));
  try {
    await read(world.shared, A.sub);
    await read(world.mine, A.sub);
    await read(world.alices, B.sub);
    await read("not-a-uuid", B.sub);
    await read(`${A.MARK}`, B.sub);
  } finally {
    Object.assign(console, keep);
  }
  for (const line of [...seen, ...logs]) assert(!line.includes(A.MARK) && !line.includes(world.words), line);
  // a database (or runtime) error that quotes what it choked on: a bare 500, never cached, and the log gets no message, on both routes
  const lines: string[] = [];
  const keepError = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    broken = new Error(`invalid input: ${A.MARK} the words of a claim`);
    for (const r of [await read(world.shared, B.sub), { ...(await (async () => {
      const x = await front!.request(`/workbench/contract/sources/${world.open}/reader`, { headers: { "X-Test-Sub": B.sub } });
      return { status: x.status, text: await x.text(), head: JSON.stringify([...x.headers.entries()]) };
    })()) }]) {
      assertEquals([r.status, r.text], [500, JSON.stringify({ error: "internal" })]);
    }
    assert((await read(world.shared, B.sub)).head.includes('["cache-control","private, no-store"]'));
  } finally {
    broken = null;
    console.error = keepError;
  }
  assert(lines.length >= 2, String(lines.length));
  assert(!lines.join("\n").includes(A.MARK), lines.join("\n"));
});

t("CR28 a database error that quotes a claim: a bare 500 on both routes, and the log gets its name and code only", async () => {
  await ready();
  const lines: string[] = [];
  const keep = console.error;
  console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    for (const code of ["P0001", "XX000"]) {
      brokenSql = `DO $x$ BEGIN RAISE EXCEPTION '${A.MARK} the words of a claim' USING ERRCODE = '${code}', DETAIL = '${A.MARK} detail', HINT = '${A.MARK} hint'; END $x$`;
      lines.length = 0;
      const claimAnswer = await read(world.shared, B.sub);
      const x = await front!.request(`/workbench/contract/sources/${world.open}/reader`, { headers: { "X-Test-Sub": B.sub } });
      assertEquals([claimAnswer.status, claimAnswer.text, x.status, await x.text()], [500, '{"error":"internal"}', 500, '{"error":"internal"}']);
      const line = `[contract] error: PostgresError (database ${code})`;
      assertEquals(lines, [line, line]);
    }
  } finally {
    brokenSql = null;
    console.error = keep;
  }
});

t("CR29 a private claim with 60 private sources and 60 private parents: 50 of each, and no total said", async () => {
  await ready();
  const many = await claim(`${A.MARK} many-sided private claim ${R}`);
  await move("claims", "inlet_private_claims", many);
  for (let i = 0; i < 60; i++) {
    const s = await source([], { title: `${A.MARK} private source ${i}` });
    await move("sources", "inlet_private_sources", s);
    const p = await claim(`${A.MARK} private parent ${i} ${R}`);
    await move("claims", "inlet_private_claims", p);
    await sql(`INSERT INTO public.inlet_private_claim_sources (claim_id, edge_ref, owner_sub, batch, source_id, row_data) VALUES ($1::uuid, md5($4::text || 's'), $2, $3, $4::uuid, '{"edge_type":"states"}')`,
      [many, A.sub, BATCH, s]);
    await sql(`INSERT INTO public.inlet_private_claim_sources (claim_id, edge_ref, owner_sub, batch, parent_claim_id, row_data) VALUES ($1::uuid, md5($4::text || 'p'), $2, $3, $4::uuid, '{"edge_type":"inferred_from"}')`,
      [many, A.sub, BATCH, p]);
  }
  const r = await read(many, A.sub);
  ok(r);
  assertEquals([r.json.private, r.json.sources.length, r.json.sources_total, r.json.related.length, r.json.related_total], [true, 50, null, 50, null]);
});

t("CR30 a topic page with no title is named by the last part of its address", async () => {
  await ready();
  const thread = uuid(), slug = `cr-untitled-${R}`, page = `content/notebooks/${slug}/${slug}`;
  await sql(`INSERT INTO public.threads (id, name, slug) VALUES ($1, $2, $3)`, [thread, `Untitled ${R}`, slug]);
  made.threads.push(thread);
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'note', '', 'hub', '[]'::jsonb)`, [page]);
  made.pages.push(page);
  const c = await claim(`Untitled topic claim ${R}`, { thread });
  assertEquals((await read(c, B.sub)).json.topics, [{ id: page, title: slug }]);
});

t("CR31 a metadata_filter that is there at all, whatever its value or how often: the missing id's 404, to a caller who reads the claim", async () => {
  await ready();
  const w = world;
  const json = "%7B%22share%22%3A%22cloud%22%7D";
  const queries = [
    "?metadata_filter=", "?metadata_filter", "?metadata_filter=x", `?metadata_filter=&metadata_filter=${json}`,
    `?metadata_filter=${json}&metadata_filter=`, "?a=1&metadata_filter",
    // the name percent-encoded is the same parameter
    "?%6Detadata_filter=", "?metadata%5Ffilter", `?%6D%65tadata_filter=${json}`,
  ];
  const bad: string[] = [];
  for (const as of [B.sub, A.sub]) {
    assertEquals((await read(w.shared, as)).status, 200);
    asked.length = 0;
    const missing = await read(uuid(), as);
    const ran = [...asked];
    assertEquals(missing.status, 404);
    for (const query of queries) {
      asked.length = 0;
      const r = await read(w.shared, as, { query });
      if (r.status !== 404 || r.text !== missing.text || r.head !== missing.head || JSON.stringify(asked) !== JSON.stringify(ran)) {
        bad.push(`${as === A.sub ? "alice" : "bob"} ${query}: ${r.status}`);
      }
    }
    // another parameter's name or value is not this one
    for (const query of ["?metadata_filters=x", "?q=metadata_filter", "?Metadata_Filter="]) {
      assertEquals((await read(w.shared, as, { query })).status, 200, query);
    }
  }
  assertEquals(bad, []);
});

t("CR99 cleanup", async () => {
  if (planted) await planted.catch(() => {});
  await unplant();
  await appPool!.end();
  await adminPool!.end();
});

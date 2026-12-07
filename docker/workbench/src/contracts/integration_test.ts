// deno test src/contracts/integration_test.ts - the contract over a REAL database.
//
// SKIPPED unless CONTRACT_TEST_DB_HOST is set. contract-test/run-contract-tests.ps1 sets it to a
// DISPOSABLE Postgres it creates on its own internal network (the pinned pgvector image, the
// real initdb chain from compose, contract-test/fixtures.sql). Never point it at a live
// database: the tests suppress, sever and erase rows.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { createContractApp, openApiDocument } from "./app.ts";
import type { AdmissionScorer, ScoreResult } from "./logic/reopen.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { chunkText } from "../util/chunk.ts";
import { postNotification } from "./repo/system.ts";
import * as S from "./schemas/sources.ts";
import * as K from "./schemas/knowledge.ts";
import * as I from "./schemas/ideas.ts";
import { Notifications, Setting } from "./schemas/system.ts";
import { FX } from "./schemas/fixtures.ts";
import { Hono } from "hono";
import { identitySeam, seamDeps } from "../middleware/identity.ts";

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !HOST;
const pool = HOST
  ? new Pool({
    hostname: HOST, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 4, true)
  : null;
const db = pool ? poolDb(pool) : null;
let scoreNext: ScoreResult | null = null;
const scorer: AdmissionScorer = { score: (x) => scoreNext ? Promise.resolve(scoreNext) : unavailableScorer.score(x) };
const embedded: string[] = [];
const app = db
  ? createContractApp({
    db, registry: new RegistryReader(db, 0), scorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
    embed: (t) => {
      embedded.push(t);
      return Promise.resolve(Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)));
    },
    streamPollMs: 20, log: () => {},
  })
  : null;

const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });
const sql = <T = Record<string, unknown>>(text: string, args: unknown[] = []) => db!.query<T>(text, args);
const B = "/workbench/contract";
// rw-p8a2-cleanup2 (review M1): an eraser other than a user is a service's (or an admin's) to declare. The contract
// is served here behind the identity seam with one service key, and a call whose body declares such an eraser sends
// it - every other call is the seam's default identity, as before.
const SERVICE_KEY = "contract-integration-service-key-0123";
const front = app ? new Hono() : null;
if (front) {
  // rw-inlet-stamp: the seam's test identity header (as the workbench labs run it), for the P7a cases' real-shaped owner
  const env = (k: string) => ({ WORKSPACE_SERVICE_KEYS: `contract-test=${SERVICE_KEY}`, WORKSPACE_IDENTITY_HEADER: "X-Test-Sub" } as Record<string, string>)[k];
  front.use("*", identitySeam(seamDeps(null, env)));
  // rw-hidden-source-reads: x-test-inject sets a full identity (an admin: only a signed-in admin reads a hidden source's title, link and context;
  // the single-user default identity is reduced like anyone)
  front.use("*", async (c, next) => {
    const inj = c.req.header("x-test-inject");
    if (inj) c.set("identity" as never, JSON.parse(inj) as never);
    await next();
  });
  front.route("/", app!);
}
const ADMIN = JSON.stringify({ sub: "it-admin", actor: "it-admin", name: "admin", key: "it-admin", kind: "user", admin: true, impersonating: null });
async function call(method: string, path: string, body?: unknown, opts: { asDefault?: boolean; as?: string; admin?: boolean } = {}) {
  const eraser = (body as { eraser?: { kind?: string } } | undefined)?.eraser;
  const service = !opts.asDefault && !!eraser && eraser.kind !== "user";
  const r = await front!.request(B + path, {
    method, headers: { "content-type": "application/json", ...(service ? { "x-brain-key": SERVICE_KEY } : {}), ...(opts.as ? { "X-Test-Sub": opts.as } : {}), ...(opts.admin ? { "x-test-inject": ADMIN } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* SSE */ }
  return { status: r.status, json, text, headers: r.headers };
}
const uuid = () => crypto.randomUUID();
async function newSource(over: { url?: string | null; title?: string; content?: string } = {}) {
  const id = uuid();
  await sql(`INSERT INTO public.sources (id, url, title, content) VALUES ($1, $2, $3, $4)`,
    [id, over.url === undefined ? `https://example.org/t/${id}` : over.url, over.title ?? `test ${id}`, over.content ?? `content ${id}`]);
  return id;
}

// ── acceptance 2: D5 stage 1 ───────────────────────────────────────────────────────────────
t("suppressed source by id: state suppressed with reason and original context, never 404, never unmarked", async () => {
  const r = await call("GET", `/references/${FX.sourceSuppressed}`, undefined, { admin: true });
  assertEquals(r.status, 200);
  assert(S.Reference.safeParse(r.json).success);
  assertEquals(r.json.state, "suppressed");
  assertEquals(r.json.lifecycle, "suppressed");
  assertEquals(r.json.state_detail.reason, "misattributed quote");
  assertEquals(r.json.state_detail.context.url, "https://example.org/suppressed");
  // rw-hidden-source-reads: the single-user default identity is not an admin: state and reason, no context (no title or link)
  const d = await call("GET", `/references/${FX.sourceSuppressed}`);
  assertEquals([d.json.state, d.json.state_detail], ["suppressed", { reason: "misattributed quote" }]);
});

t("evidence_only=true omits a suppressed source (single fetch: state omitted, no body)", async () => {
  const r = await call("GET", `/references/${FX.sourceSuppressed}?evidence_only=true`);
  assertEquals(r.status, 200);
  assertEquals(r.json.state, "omitted");
  assertEquals(r.json.source, null);
  const c = await call("GET", `/chunks/${FX.sourceSuppressed}:0/context?evidence_only=true`);
  assertEquals([c.status, c.json.state, c.json.chunks.length], [200, "omitted", 0]);
  const s = await call("GET", `/search?q=misattributed&kinds=source&evidence_only=true`);
  assertEquals(s.json.results.some((h: any) => h.id === FX.sourceSuppressed), false);
  const cl = await call("GET", `/claims?source_id=${FX.sourceActive}&evidence_only=true`);
  for (const claim of cl.json.claims) assertEquals(claim.sources.some((e: any) => e.source_id === FX.sourceSuppressed), false);
});

t("a suppressed source is absent from retrieval for generation (match_sources, match_source_chunks)", async () => {
  const vec = `[${Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)).join(",")}]`;
  await sql(`UPDATE public.sources SET embedding = $1::vector WHERE id IN ($2, $3)`, [vec, FX.sourceSuppressed, FX.sourceActive]);
  await sql(`UPDATE public.source_chunks SET embedding = $1::vector WHERE source_id IN ($2, $3)`, [vec, FX.sourceSuppressed, FX.sourceActive]);
  const m = await sql<{ id: string }>(`SELECT id FROM public.match_sources($1::vector, -1, 50)`, [vec]);
  assert(m.some((r) => r.id === FX.sourceActive));
  assertEquals(m.some((r) => r.id === FX.sourceSuppressed), false);
  const ch = await sql<{ source_id: string }>(`SELECT source_id FROM public.match_source_chunks($1::vector, -1, 50)`, [vec]);
  assertEquals(ch.some((r) => r.source_id === FX.sourceSuppressed), false);
});

t("a suppressed source lends no grounding, corroboration or authority (scoring excludes it)", async () => {
  const [{ confidence }] = await sql<{ confidence: number }>(`SELECT confidence FROM public.claims WHERE id = $1`, [FX.claim]);
  // states edge from the active source only: 0.90 x 0.85 authority; the suppressed corroborator adds nothing
  assertEquals(Number(confidence).toFixed(3), "0.765");
  const c = uuid();
  await sql(`INSERT INTO public.claims (id, text) VALUES ($1, 'grounded only by a suppressed source')`, [c]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [c, FX.sourceSuppressed]);
  const [g] = await sql<{ grounded: boolean; conf: number }>(
    `SELECT public.claim_is_grounded($1) AS grounded, (SELECT confidence FROM public.claims WHERE id = $1) AS conf`, [c]);
  assertEquals([g.grounded, Number(g.conf)], [false, 0]);
  const reuse = await sql(`SELECT id FROM public.reusable_claims WHERE id = $1`, [c]);
  assertEquals(reuse.length, 0, "a claim grounded only by a suppressed source must not be reusable");
});

t("suppress via the contract re-scores the claims and records a trail event", async () => {
  const s = await newSource();
  const c = uuid();
  await sql(`INSERT INTO public.claims (id, text) VALUES ($1, 'claim on a source about to be suppressed')`, [c]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [c, s]);
  const before = Number((await sql<{ c: number }>(`SELECT confidence AS c FROM public.claims WHERE id = $1`, [c]))[0].c);
  assert(before > 0);
  const r = await call("POST", `/sources/${s}/suppress`, { reason: "test", by: "tester" });
  assertEquals(r.status, 200);
  assertEquals(r.json.rescored_claims, 1);
  const after = Number((await sql<{ c: number }>(`SELECT confidence AS c FROM public.claims WHERE id = $1`, [c]))[0].c);
  assertEquals(after, 0);
  const tr = await call("GET", `/trail?source_id=${s}`);
  assert(tr.json.entries.some((e: any) => e.kind === "suppressed" && e.counts_as_evidence === false));
});

// ── acceptance 3: D5 stages 2-3 ───────────────────────────────────────────────────────────
t("dependence lists and counts claims by edge type, chunks, citing pages, reports, trail events and found_via leads", async () => {
  const r = await call("GET", `/sources/${FX.sourceSuppressed}/dependence`);
  assertEquals(r.status, 200);
  assert(S.Dependence.safeParse(r.json).success);
  for (const k of ["claim_edge", "chunk", "citing_page", "entity_grounding", "report_session", "report_citation", "found_via_lead"]) {
    assert((r.json.counts[k] ?? 0) >= 1, `no ${k}`);
  }
  assertEquals(r.json.claims_by_edge_type.corroborates, 1);
  assertEquals(r.json.erase_allowed, false);
});

t("erase is refused while dependence is non-zero, and from any state but unlinked", async () => {
  const r = await call("POST", `/sources/${FX.sourceSuppressed}/erase`, { reason_type: "debunked", eraser: { kind: "user", user: "t" } });
  assertEquals(r.status, 409);
  const exists = await sql(`SELECT 1 FROM public.sources WHERE id = $1`, [FX.sourceSuppressed]);
  assertEquals(exists.length, 1, "the source must still exist");
  const active = await newSource();
  const a = await call("POST", `/sources/${active}/erase`, { reason_type: "debunked", eraser: { kind: "user", user: "t" } });
  assertEquals(a.status, 409, "an active source cannot be erased");
});

t("sever(id, connection) removes one connection, re-scores claims, marks pages pending-compile; all -> unlinked -> erase", async () => {
  // a fresh suppressed source with a claim edge, a chunk and a citing page
  const s = await newSource();
  const c = uuid();
  await sql(`INSERT INTO public.claims (id, text, synthesis_id) VALUES ($1, 'claim to sever', $2)`, [c, FX.synthesis]);
  const [{ id: edge }] = await sql<{ id: number }>(
    `INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states') RETURNING id`, [c, s]);
  await sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, 'x')`, [s]);
  const page = `content/tool/sever-${s}`;
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, links) VALUES ($1, 'entity', 'p', $2::jsonb)`,
    [page, JSON.stringify([`content/source/${s}`])]);
  await call("POST", `/sources/${s}/suppress`, { reason: "to sever" });
  const one = await call("POST", `/sources/${s}/sever`, { kind: "claim_edge", ref: String(edge) });
  assertEquals(one.status, 200);
  assert(S.SeverResult.safeParse(one.json).success);
  assertEquals(one.json.severed, [{ kind: "claim_edge", ref: String(edge) }]);
  assertEquals(one.json.rescored_claims, 1);
  assert(one.json.pending_compile.includes(`content/source/${FX.synthesis}`));
  assertEquals(one.json.lifecycle, "suppressed");
  const edges = await sql(`SELECT 1 FROM public.claim_sources WHERE id = $1`, [edge]);
  assertEquals(edges.length, 0);
  const all = await call("POST", `/sources/${s}/sever`, { all: true });
  assertEquals([all.status, all.json.lifecycle, all.json.blocking], [200, "unlinked", 0]);
  assert(all.json.pending_compile.includes(page));
  const nb = await call("GET", `/neighbours?id=${page}&depth=1`);
  assertEquals(nb.json.nodes.find((n: any) => n.id === page)?.state, "pending_compile");
  const e = await call("POST", `/sources/${s}/erase`, { reason_type: "deliberate", note: "gone", eraser: { kind: "user", user: "tester" } });
  assertEquals(e.status, 200);
  assertEquals(e.json.tombstone.source_id, s);
});

// ── acceptance 12: D5 stage 4 ─────────────────────────────────────────────────────────────
t("an erased source resolves to a tombstone (URL, reason type, note, batch run id); re-intake is refused, named", async () => {
  const url = `https://example.org/erase-me/${uuid()}`;
  const s = await newSource({ url });
  await call("POST", `/sources/${s}/suppress`, { reason: "bad" });
  const e = await call("POST", `/sources/${s}/erase`, {
    reason_type: "credibility", note: "low credibility", batch_run_id: "batch-7", eraser: { kind: "automation", run_id: "run-7" },
  });
  assertEquals(e.status, 200);
  const tb = e.json.tombstone;
  // rw-hidden-source-reads (operator 2026-11-30): the automation's erase goes out under a SERVICE key, and a service is not an admin: the
  // erased source's URL and title are not read back to it (title and url null); everything else the erase records is unchanged
  assertEquals([tb.url, tb.title, tb.reason_type, tb.note, tb.batch_run_id, tb.eraser_kind, tb.eraser_run_id],
    [null, null, "credibility", "low credibility", "batch-7", "automation", "run-7"]);
  // D2 (operator 2026-12-02): a service reads no fingerprint and no confidence of a tombstone (an admin does, below)
  assertEquals([tb.fingerprint, tb.confidence], [null, null]);
  // an admin still reads the URL; the service and the default identity read none
  const ref = await call("GET", `/references/${s}`, undefined, { admin: true });
  assertEquals([ref.status, ref.json.state, ref.json.tombstone.url], [200, "erased", url]);
  const svcRef = await front!.request(`${B}/references/${s}`, { headers: { "x-brain-key": SERVICE_KEY } });
  const svcJson = await svcRef.json();
  assertEquals([svcRef.status, svcJson.state, svcJson.tombstone.url, svcJson.tombstone.title, svcJson.tombstone.reason_type], [200, "erased", null, null, "credibility"]);
  const adminTomb = await call("GET", `/tombstones/${tb.id}`, undefined, { admin: true });
  assertEquals([adminTomb.status, adminTomb.json.url], [200, url]);
  assertEquals(adminTomb.json.fingerprint.length, 64, "an admin reads the fingerprint");
  assertEquals((await call("GET", `/tombstones/${tb.id}`)).json.url, null, "the default identity is reduced too");
  // every door: the sources gate refuses the URL (find_or_create_source is how the doors insert)
  let refused = "";
  try {
    await sql(`SELECT * FROM public.find_or_create_source($1, 'back again', NULL, 't')`, [url + "/"]);
  } catch (err) {
    refused = String((err as Error).message);
  }
  assert(refused.includes(tb.id), `re-intake was not refused with the tombstone named: ${refused}`);
  const adm = await call("POST", `/admission`, { url, path: "intake" });
  assertEquals([adm.json.outcome, adm.json.admits, adm.json.tombstone.id], ["refused", false, tb.id]);
  // a tombstone without a URL or a reason cannot exist
  let noUrl = false;
  try {
    await sql(`INSERT INTO public.source_tombstones (source_id, url, url_key, reason_type, eraser_kind) VALUES ($1, NULL, 'x', 'deliberate', 'user')`, [uuid()]);
  } catch {
    noUrl = true;
  }
  assert(noUrl);
});

t("erase validates its eraser: automation must name a run, a user must be named, the reason must be registered", async () => {
  const s = await newSource();
  await call("POST", `/sources/${s}/suppress`, { reason: "x" });
  assertEquals((await call("POST", `/sources/${s}/erase`, { reason_type: "debunked", eraser: { kind: "automation" } })).status, 409);
  // rw-p8a2-cleanup2 (M1): the same automation eraser from the default identity (not a service, not an admin) is 403
  assertEquals((await call("POST", `/sources/${s}/erase`, { reason_type: "debunked", eraser: { kind: "automation", run_id: "r" } }, { asDefault: true })).status, 403);
  assertEquals((await call("POST", `/sources/${s}/erase`, { reason_type: "nope", eraser: { kind: "user", user: "u" } })).status, 409);
});

t("a lifted tombstone admits its URL again", async () => {
  const url = `https://example.org/lift/${uuid()}`;
  const s = await newSource({ url });
  await call("POST", `/sources/${s}/suppress`, { reason: "x" });
  const e = await call("POST", `/sources/${s}/erase`, { reason_type: "deliberate", eraser: { kind: "user", user: "u" } });
  const l = await call("POST", `/tombstones/${e.json.tombstone.id}/lift`, { by: "operator" });
  assertEquals(l.status, 200);
  assert(l.json.lifted_at);
  const ins = await sql<{ id: string }>(`SELECT id FROM public.find_or_create_source($1, 'back', NULL, 't')`, [url]);
  assert(ins[0].id);
});

// ── acceptance 13: D5 items 6-7 ───────────────────────────────────────────────────────────
async function erased(reason: string, eraser: { kind: string; run_id?: string; user?: string }) {
  const url = `https://example.org/reopen/${uuid()}`;
  const s = await newSource({ url, content: "original content" });
  await call("POST", `/sources/${s}/suppress`, { reason: "x" });
  await sql(`UPDATE public.sources SET suppression_context = suppression_context || '{"score_at_removal":{"value":0.3,"version":"claim-confidence-mean-v2"}}'::jsonb WHERE id = $1`, [s]);
  const e = await call("POST", `/sources/${s}/erase`, { reason_type: reason, eraser });
  assertEquals(e.status, 200);
  return { url, tomb: e.json.tombstone };
}
const clears = (value = 0.8): ScoreResult => ({ available: true, value, floor: 0.5, version: "v2", reason: "stub scorer" });

t("automation-erased debunked: re-scored, clears its floor -> contesting source, debunking attached as criticism, a dispute", async () => {
  const { url, tomb } = await erased("debunked", { kind: "automation", run_id: "run-a" });
  scoreNext = clears();
  const r = await call("POST", `/admission`, { url, path: "query", candidate: { title: "back", content: "new content" } });
  scoreNext = null;
  assertEquals([r.json.outcome, r.json.admits], ["admitted_contesting", true]);
  const [src] = await sql<{ metadata: any }>(`SELECT metadata FROM public.sources WHERE id = $1`, [r.json.source_id]);
  assertEquals(src.metadata.contesting, true);
  assertEquals(src.metadata.criticism.tombstone_id, tomb.id);
  const d = await sql(`SELECT 1 FROM public.source_disputes WHERE id = $1 AND tombstone_id = $2`, [r.json.dispute_id, tomb.id]);
  assertEquals(d.length, 1);
  assertEquals(r.json.tombstone.attempts.at(-1).outcome, "admitted_contesting");
});

t("automation-erased credibility: admitted outright when confidence, score version and fingerprint show the bar cleared", async () => {
  const { url } = await erased("credibility", { kind: "automation", run_id: "run-b" });
  scoreNext = clears(0.9);
  const r = await call("POST", `/admission`, { url, path: "watch", candidate: { content: "revised content" } });
  scoreNext = null;
  assertEquals([r.json.outcome, r.json.admits], ["admitted", true]);
});

t("credibility reopen without the bar computable is refused (no score yet = P3a not landed)", async () => {
  const { url } = await erased("credibility", { kind: "automation", run_id: "run-c" });
  const r = await call("POST", `/admission`, { url, path: "found_via", candidate: { content: "revised" } });
  assertEquals([r.json.outcome, r.json.admits], ["refused", false]);
  const t2 = await erased("credibility", { kind: "automation", run_id: "run-c2" });
  await sql(`UPDATE public.source_tombstones SET confidence = NULL WHERE id = $1`, [t2.tomb.id]);
  scoreNext = clears(0.99);
  const r2 = await call("POST", `/admission`, { url: t2.url, path: "intake", candidate: { content: "revised" } });
  scoreNext = null;
  assertEquals(r2.json.admits, false, "a tombstone without its recorded confidence cannot readmit");
});

t("user-erased tombstones land only as candidates; deliberate appends a note and admits nothing", async () => {
  for (const reason of ["debunked", "credibility"]) {
    const { url } = await erased(reason, { kind: "user", user: "operator" });
    scoreNext = clears(0.95);
    const r = await call("POST", `/admission`, { url, path: "intake", candidate: { content: "new" } });
    scoreNext = null;
    assertEquals([r.json.outcome, r.json.admits, r.json.source_id], ["candidate", false, null], reason);
  }
  const { url, tomb } = await erased("deliberate", { kind: "automation", run_id: "run-d" });
  scoreNext = clears(0.99);
  const r = await call("POST", `/admission`, { url, path: "query", session_id: "sess-9", note: "returned by a query; looks promising" });
  scoreNext = null;
  assertEquals([r.json.outcome, r.json.admits], ["note_appended", false]);
  const att = await sql<{ note: string; session_id: string }>(
    `SELECT note, session_id FROM public.source_tombstone_attempts WHERE tombstone_id = $1 ORDER BY id DESC LIMIT 1`, [tomb.id]);
  assertEquals([att[0].session_id, att[0].note], ["sess-9", "returned by a query; looks promising"]);
});

t("the tombstone stores eraser, reason type, confidence, score version, fingerprint and every attempt", async () => {
  const { url, tomb } = await erased("debunked", { kind: "automation", run_id: "run-e" });
  await call("POST", `/admission`, { url, path: "intake" });
  await call("POST", `/admission`, { url, path: "watch" });
  const r = await call("GET", `/tombstones/${tomb.id}`, undefined, { admin: true }); // D2: the fingerprint and confidence are an admin's
  assertEquals([r.json.eraser_kind, r.json.eraser_run_id, r.json.reason_type, r.json.score_version], ["automation", "run-e", "debunked", "claim-confidence-mean-v2"]);
  assertEquals(Number(r.json.confidence).toFixed(1), "0.3");
  assertEquals(r.json.fingerprint.length, 64);
  assertEquals(r.json.attempts.map((a: any) => a.path), ["intake", "watch"]);
});

t("a tombstoned URL met as a query hit is recorded on its tombstone and dropped (the research doors call this)", async () => {
  const deb = await erased("debunked", { kind: "automation", run_id: "run-q" });
  const del = await erased("deliberate", { kind: "user", user: "u" });
  const [a] = await sql<{ id: string | null }>(`SELECT public.contract_record_query_hit($1, 'sess-q', 'hit') AS id`, [deb.url]);
  const [b] = await sql<{ id: string | null }>(`SELECT public.contract_record_query_hit($1, 'sess-q', 'hit') AS id`, [del.url]);
  const [c] = await sql<{ id: string | null }>(`SELECT public.contract_record_query_hit($1, 'sess-q', 'hit') AS id`, ["https://example.org/never-erased"]);
  assertEquals([a.id, b.id, c.id], [deb.tomb.id, del.tomb.id, null]);
  const outcomes = await sql<{ outcome: string }>(
    `SELECT outcome FROM public.source_tombstone_attempts WHERE tombstone_id = ANY($1::uuid[]) AND path = 'query' ORDER BY tombstone_id = $2 DESC`,
    [[deb.tomb.id, del.tomb.id], deb.tomb.id]);
  assertEquals(outcomes.map((o) => o.outcome), ["refused", "note_appended"]);
});

// ── acceptance 9: D13 notification event ──────────────────────────────────────────────────
t("a notification posted by a stubbed producer round-trips with class, subject, slug, error and count", async () => {
  const subject = `compile structural failure: test-${uuid()}`;
  await postNotification(db!, { class: "structural", subject, slug: "content/x", error: "ReferenceError: extractLinks" });
  await postNotification(db!, { class: "structural", subject, slug: "content/x", error: "second error" });
  const r = await call("GET", `/notifications?class=structural`);
  assert(Notifications.safeParse(r.json).success);
  const n = r.json.notifications.find((x: any) => x.subject === subject);
  assertEquals([n.class, n.slug, n.error, n.count], ["structural", "content/x", "ReferenceError: extractLinks", 2]);
  assert(n.first_seen <= n.last_seen);
  let refused = false;
  try {
    await postNotification(db!, { class: "not-a-class", subject: "x" });
  } catch {
    refused = true;
  }
  assert(refused, "an unregistered class must be refused");
});

// ── acceptance 15-16: ideas and the refinery ──────────────────────────────────────────────
t("a new idea and a dossier delivery each post a notification event", async () => {
  const id = uuid();
  await sql(`INSERT INTO public.ideas (id, title) VALUES ($1, 'notify me')`, [id]);
  await sql(`UPDATE public.ideas SET dossier_source_id = $2 WHERE id = $1`, [id, FX.synthesis]);
  const r = await call("GET", `/notifications?class=informational`);
  const mine = r.json.notifications.filter((n: any) => String(n.entity).startsWith(`idea:${id}`));
  assertEquals(mine.map((n: any) => n.subject).sort(), ["a new idea has been added", "dossier delivered"]);
});

t("ideas() and idea(id) return the aggregate: revisions, sessions, dossier, draft, room, produced sources and claims", async () => {
  const l = await call("GET", `/ideas`);
  assert(I.Ideas.safeParse(l.json).success);
  const r = await call("GET", `/ideas/${FX.idea}`);
  assertEquals(r.status, 200);
  assert(I.Idea.safeParse(r.json).success, JSON.stringify(I.Idea.safeParse(r.json).error));
  assertEquals(r.json.revisions[0].research_job_id, FX.job);
  assertEquals(r.json.sessions[0].id, FX.job);
  assertEquals(r.json.dossier.source_id, FX.synthesis);
  // rw-p8a4-ideas: the room is the workspace room (none opened for the fixture yet), the draft a field on it
  assertEquals([r.json.draft.state, r.json.room.state, r.json.room.room_id], ["empty", "not_opened", null]);
  assert(r.json.produced.sources.some((s: any) => s.id === FX.sourceActive));
  assert(r.json.produced.claims.some((c: any) => c.id === FX.claim));
});

t("the refinery: members, its one document, context graph incl. document links, origin; pins only where the document pinned", async () => {
  const r = await call("GET", `/ideas/${FX.idea}`);
  const ref = r.json.refinery;
  assertEquals(ref.members.document.path, FX.documentPath);
  assertEquals(ref.members.sessions, [FX.job]);
  assert(ref.members.podcasts.includes("podcast-fixture-1"));
  assertEquals(ref.origin.kind, "captured_idea");
  const docLinks = ref.context_graph.links.filter((l: any) => l.kind === "document_link");
  assertEquals(docLinks.find((l: any) => l.target === FX.sourceActive)?.pin, 2);
  assertEquals(docLinks.find((l: any) => l.target === FX.heldLinked)?.pin, null);
  for (const l of ref.context_graph.links.filter((x: any) => x.kind !== "document_link")) assertEquals(l.pin, null);
  assert(ref.context_graph.nodes.some((n: any) => n.kind === "page" && n.id === FX.pageEntity), "links picked up from the document");
  // the session job carries the refinery
  assertEquals((await call("GET", `/sessions/${FX.job}`)).json.refinery_id, FX.idea);
});

t("more than one document per refinery is impossible", async () => {
  let refused = false;
  try {
    await sql(`INSERT INTO public.user_document_listings (path, refinery_id) VALUES ($1, $2)`, [`documents/${uuid()}.md`, FX.idea]);
  } catch {
    refused = true;
  }
  assert(refused);
});

t("hiding a node changes nothing outside the refinery: node, link, score and dependence count unchanged", async () => {
  const snap = async () => ({
    dep: (await call("GET", `/sources/${FX.sourceActive}/dependence`)).json.total,
    conf: (await sql<{ c: number }>(`SELECT confidence AS c FROM public.claims WHERE id = $1`, [FX.claim]))[0].c,
    edges: (await sql(`SELECT * FROM public.claim_sources WHERE source_id = $1 ORDER BY id`, [FX.sourceActive])).length,
    src: JSON.stringify((await sql(`SELECT title, content, metadata, retraction_committed_at FROM public.sources WHERE id = $1`, [FX.sourceActive]))[0]),
    page: JSON.stringify((await sql(`SELECT links, updated_at FROM public.wiki_pages WHERE slug = $1`, [FX.pageEntity]))[0]),
  });
  const before = await snap();
  const h = await call("POST", `/ideas/${FX.idea}/hidden`, { node_kind: "source", node_ref: FX.sourceActive, hidden: true });
  assertEquals([h.status, h.json.hidden], [200, true]);
  assertEquals(await snap(), before);
  const r = await call("GET", `/ideas/${FX.idea}`);
  assertEquals(r.json.refinery.context_graph.nodes.find((n: any) => n.id === FX.sourceActive)?.hidden, true);
  await call("POST", `/ideas/${FX.idea}/hidden`, { node_kind: "source", node_ref: FX.sourceActive, hidden: false });
  // the hidden flag lives on the refinery only: no column on any knowledge table carries it
  const cols = await sql(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name IN ('sources','claims','claim_sources','wiki_pages','held_sources') AND column_name ILIKE '%hidden%'`);
  assertEquals(cols.length, 0);
});

t("refinery membership is not page dependence (D17 item 6)", async () => {
  const d = await call("GET", `/sources/${FX.sourceActive}/dependence`);
  const kinds = Object.keys(d.json.counts);
  assertEquals(kinds.some((k) => k.includes("refinery")), false);
});

// ── acceptance 17: held sources ───────────────────────────────────────────────────────────
t("a user-provided source is held: stored, chunked, embedded, revision 1, in exactly one refinery's user source list", async () => {
  embedded.length = 0;
  const r = await call("POST", `/ideas/${FX.idea}/user-sources`, {
    title: "held by test", content: "Held test text about zebra quokkas. Second sentence.", url: `https://example.org/held/${uuid()}`,
  });
  assertEquals(r.status, 200);
  assert(I.UserSourceAdded.safeParse(r.json).success);
  const id = r.json.source.source_id;
  assertEquals([r.json.source.status, r.json.source.state, r.json.source.revision, r.json.embedded], ["held", "held", 1, true]);
  assert(embedded.length >= 2, "the source and its chunk(s) were embedded");
  const [{ n }] = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.held_source_chunks WHERE held_source_id = $1 AND embedding IS NOT NULL`, [id]);
  assert(n >= 1);
  const list = (await call("GET", `/ideas/${FX.idea}`)).json.refinery.user_sources;
  assert(list.some((u: any) => u.source_id === id && u.status === "held"));
  const ref = await call("GET", `/references/${id}`);
  assertEquals([ref.json.state, ref.json.held.refinery_id], ["held", FX.idea]);
  const noRefinery = await call("POST", `/ideas/${uuid()}/user-sources`, { title: "x", content: "y" });
  assertEquals(noRefinery.status, 404, "a user source needs a pre-existing refinery");
});

t("a held source is absent from every database-wide search, compile, corroboration and credibility computation", async () => {
  const vec = `[${Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)).join(",")}]`;
  const m = await sql<{ id: string }>(`SELECT id FROM public.match_sources($1::vector, -1, 1000)`, [vec]);
  assertEquals(m.some((r) => r.id === FX.heldLinked), false);
  const ch = await sql<{ source_id: string }>(`SELECT source_id FROM public.match_source_chunks($1::vector, -1, 1000)`, [vec]);
  assertEquals(ch.some((r) => r.source_id === FX.heldLinked), false);
  const wide = await call("GET", `/search?q=refinery&kinds=source`);
  assertEquals(wide.json.results.some((h: any) => h.id === FX.heldLinked), false, "surfaced outside its refinery");
  const scoped = await call("GET", `/search?q=refinery&kinds=source&refinery_id=${FX.idea}`);
  assert(scoped.json.results.some((h: any) => h.id === FX.heldLinked), "missing inside its refinery");
  const other = await call("GET", `/search?q=refinery&kinds=source&refinery_id=${uuid()}`);
  assertEquals(other.json.results.some((h: any) => h.id === FX.heldLinked), false, "surfaced in another refinery");
  let corroborates = true;
  try {
    await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'corroborates')`, [FX.claim, FX.heldLinked]);
  } catch {
    corroborates = false;
  }
  assertEquals(corroborates, false, "a held source must not corroborate a database claim");
  const inSources = await sql(`SELECT 1 FROM public.sources WHERE id = $1`, [FX.heldLinked]);
  assertEquals(inSources.length, 0, "compile reads `sources`; a held source is not in it");
});

t("user_provided is a versioned refinery-scoped term, zero for admission", async () => {
  const q = await call("GET", `/sources/${FX.heldLinked}/quality`);
  assertEquals(q.status, 200);
  assertEquals([q.json.score.value, q.json.score.refinery_scoped], [0, 0.15]);
  assertEquals(q.json.score.version, "user_provided-v1");
});

t("a held source counts as its document's dependence; removing it is refused while a document links it", async () => {
  const d = await call("GET", `/sources/${FX.heldLinked}/dependence`);
  assertEquals([d.json.lifecycle, d.json.counts.document_link], ["held", 1]);
  const r = await call("DELETE", `/ideas/${FX.idea}/user-sources/${FX.heldLinked}`);
  assertEquals(r.status, 409);
  assertEquals(r.json.detail.documents, [FX.documentPath]);
  assertEquals((await sql(`SELECT 1 FROM public.held_sources WHERE id = $1`, [FX.heldLinked])).length, 1);
});

t("removing an unlinked held source erases it outright, with no tombstone", async () => {
  const add = await call("POST", `/ideas/${FX.idea}/user-sources`, { title: "to remove", content: "remove me", url: `https://example.org/rm/${uuid()}` });
  const id = add.json.source.source_id;
  const r = await call("DELETE", `/ideas/${FX.idea}/user-sources/${id}`);
  assertEquals([r.status, r.json.removed, r.json.tombstoned], [200, true, false]);
  assertEquals((await sql(`SELECT 1 FROM public.held_sources WHERE id = $1`, [id])).length, 0);
  assertEquals((await sql(`SELECT 1 FROM public.source_tombstones WHERE source_id = $1`, [id])).length, 0);
  assertEquals((await sql(`SELECT 1 FROM public.refinery_user_sources WHERE source_id = $1`, [id])).length, 0);
});

t("a held add of a tombstoned URL is refused (held does not bypass the reopen path)", async () => {
  const { url } = await erased("deliberate", { kind: "user", user: "u" });
  const r = await call("POST", `/ideas/${FX.idea}/user-sources`, { title: "x", content: "y", url });
  assertEquals(r.status, 409);
});

// ── acceptance 14: D12 ────────────────────────────────────────────────────────────────────
t("user documents are never pages: the listing is four fields, search and page calls never return one", async () => {
  const r = await call("GET", `/documents`);
  assertEquals(r.status, 200);
  for (const d of r.json.documents) assertEquals(Object.keys(d).sort(), ["id", "outbound_links", "path", "title", "updated"]);
  const cols = (await sql<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'user_document_listings'`)).map((x) => x.c);
  assertEquals(cols.some((c) => /body|content|text/.test(c)), false, `listing record has a body-like column: ${cols}`);
  const s = await call("GET", `/search?q=Fixture`);
  assertEquals(s.json.results.some((h: any) => h.kind === "document" || String(h.id).startsWith("documents/")), false);
  const nb = await call("GET", `/neighbours?id=${FX.pageEntity}&depth=2`);
  assertEquals(nb.json.nodes.some((n: any) => n.kind === "document" || String(n.id).startsWith("documents/")), false);
});

// ── acceptance 13 (D6 item 5): settings ───────────────────────────────────────────────────
t("the archive destination: defaults to the named mount, a write is read back", async () => {
  const d = await call("GET", `/settings/podcast.archive_destination`);
  assert(Setting.safeParse(d.json).success);
  assertEquals([d.json.is_default, d.json.value, d.json.resolved.via], [true, { mount: "podcast-archive" }, "mount:podcast-archive"]);
  assertEquals(d.json.resolved.path, "/tmp/contract-mounts/podcast-archive");
  const w = await call("PUT", `/settings/podcast.archive_destination`, { value: { path: "/tmp/contract-mounts/podcast-archive/alt" }, by: "t" });
  assertEquals(w.status, 200, w.text);
  const back = await call("GET", `/settings/podcast.archive_destination`);
  assertEquals([back.json.is_default, back.json.value.path, back.json.version], [false, "/tmp/contract-mounts/podcast-archive/alt", 1]);
  assertEquals((await call("PUT", `/settings/podcast.archive_destination`, { value: { path: "relative/dir" } })).status, 400);
  // rw-p7a-tts round 2 (tester D3): only a directory inside an ALLOWED archive mount - no free path
  for (const bad of [{ path: "/srv/optiplex/podcasts" }, { path: "/tmp/tester-ephemeral" }, { path: "/app" }, { mount: "other-mount" },
    { path: "/tmp/contract-mounts/podcast-archive/../../etc" }, { path: "/tmp/contract-mounts/podcast-archive-alt" }, { path: "/tmp/contract-mounts" },
    { mount: "podcast-archive", path: "/x" }, { mount: "../podcast-archive" }]) {
    const r = await call("PUT", `/settings/podcast.archive_destination`, { value: bad, by: "t" });
    assertEquals(r.status, 400, `${JSON.stringify(bad)} -> ${r.status} ${r.text}`);
  }
  assertEquals((await call("GET", `/settings/podcast.archive_destination`)).json.version, 1, "a refused write changes nothing");
  assertEquals((await call("PUT", `/settings/not.a.setting`, { value: { path: "/x" } })).status, 404);
  await sql(`DELETE FROM public.contract_settings WHERE key = 'podcast.archive_destination'`);
});

// ── acceptance 19: expansion by registration ──────────────────────────────────────────────
t("a new registry entry lands with every existing entry and every existing call untouched", async () => {
  const docBefore = JSON.stringify(openApiDocument(app!));
  const entriesBefore = await sql(`SELECT registry, key, version, definition FROM public.contract_registry_entries ORDER BY 1, 2`);
  const registryBefore = (await call("GET", `/registries/notification_classes`)).json;
  const callsBefore = [(await call("GET", `/references/${FX.sourceActive}`)).json, (await call("GET", `/claims?source_id=${FX.sourceActive}`)).json];
  for (const [reg, key] of [["notification_classes", "test-expansion"], ["origins", "test-origin"], ["source_families", "test-family"],
    ["learning_record_fidelities", "test-fidelity"], ["page_classes", "test-page-class"]]) {
    await sql(`INSERT INTO public.contract_registry_entries (registry, key, label) VALUES ($1, $2, 'added by a test')`, [reg, key]);
  }
  await sql(`INSERT INTO public.content_types (value, label, category) VALUES ('test-type', 'test', 'test')`);
  assertEquals(JSON.stringify(openApiDocument(app!)), docBefore, "a new entry needed a schema change");
  const entriesAfter = await sql(`SELECT registry, key, version, definition FROM public.contract_registry_entries
     WHERE key NOT LIKE 'test-%' ORDER BY 1, 2`);
  assertEquals(entriesAfter, entriesBefore, "an existing entry changed");
  const regAfter = (await call("GET", `/registries/notification_classes`)).json;
  assertEquals(regAfter.entries.length, registryBefore.entries.length + 1);
  assertEquals([(await call("GET", `/references/${FX.sourceActive}`)).json, (await call("GET", `/claims?source_id=${FX.sourceActive}`)).json], callsBefore);
  // the new entries work where their registry is enforced
  await postNotification(db!, { class: "test-expansion", subject: "a new class, no schema change" });
  await sql(`INSERT INTO public.research_jobs (status, origin, query) VALUES ('queued', 'test-origin', 'q')`);
  let bogus = false;
  try {
    await sql(`INSERT INTO public.research_jobs (status, origin, query) VALUES ('queued', 'unregistered', 'q')`);
  } catch {
    bogus = true;
  }
  assert(bogus, "an unregistered origin must be refused");
  await sql(`DELETE FROM public.research_jobs WHERE origin = 'test-origin'`);
});

t("ideas.status is the idea_states registry: a new state is one registry INSERT, no DDL (attempt 2, tester F4)", async () => {
  await sql(`INSERT INTO public.contract_registry_entries (registry, key, label) VALUES ('idea_states', 'test-idea-state', 'added by a test')`);
  const id = uuid();
  await sql(`INSERT INTO public.ideas (id, title, status) VALUES ($1, 'idea in a newly registered state', 'test-idea-state')`, [id]);
  assertEquals((await sql<{ status: string }>(`SELECT status FROM public.ideas WHERE id = $1`, [id]))[0].status, "test-idea-state");
  let refused = false;
  try {
    await sql(`INSERT INTO public.ideas (id, title, status) VALUES ($1, 'idea in an unregistered state', 'unregistered-state')`, [uuid()]);
  } catch {
    refused = true;
  }
  assert(refused, "an unregistered idea state must be refused");
  await sql(`DELETE FROM public.ideas WHERE id = $1`, [id]);
  await sql(`DELETE FROM public.contract_registry_entries WHERE registry = 'idea_states' AND key = 'test-idea-state'`);
});

// ── stream / session / jobs ───────────────────────────────────────────────────────────────
t("stream(sessionId) emits a typed snapshot and ends for a finished session", async () => {
  const r = await call("GET", `/sessions/${FX.job}/stream`);
  assertEquals(r.status, 200);
  assert(r.text.includes("event: snapshot") && r.text.includes("event: end"));
  const data = r.text.split("\n").find((l) => l.startsWith("data: ") && l.includes('"snapshot"'))!;
  assertEquals(JSON.parse(data.slice(6)).session.id, FX.job);
});

t("the metadata filter fails closed for record kinds that carry no metadata", async () => {
  const f = encodeURIComponent(JSON.stringify({ share: "cloud" }));
  assertEquals((await call("GET", `/neighbours?id=${FX.pageEntity}&metadata_filter=${f}`)).json.nodes.length, 0);
  assertEquals((await call("GET", `/documents?metadata_filter=${f}`)).json.documents.length, 0);
  assertEquals((await call("GET", `/ideas?metadata_filter=${f}`)).json.ideas.length, 0);
  assertEquals((await call("GET", `/references/${FX.sourceActive}?metadata_filter=${f}`)).status, 404);
  await sql(`UPDATE public.sources SET metadata = metadata || '{"share":"cloud"}' WHERE id = $1`, [FX.sourceLead]);
  assertEquals((await call("GET", `/references/${FX.sourceLead}?metadata_filter=${f}`)).status, 200);
});

// rw-p0-contract2 (reviewer reject of rw-p0-contract): dependence and tombstone honour the filter
t("dependence and tombstone fail closed under the metadata filter; erase snapshots the source metadata", async () => {
  const f = encodeURIComponent(JSON.stringify({ share: "cloud" }));
  // a fixture source with no share=cloud: unknown under the filter, listed without it
  const out = await call("GET", `/sources/${FX.sourceSuppressed}/dependence?metadata_filter=${f}`);
  assertEquals(out.status, 404);
  assertEquals(out.json.connections, undefined);
  assertEquals((await call("GET", `/sources/${FX.sourceSuppressed}/dependence`)).status, 200);
  // an in-scope source: its own chunk, the in-scope claim; the metadata-less page is dropped
  const s = await newSource();
  await sql(`UPDATE public.sources SET metadata = '{"share":"cloud"}' WHERE id = $1`, [s]);
  await sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, 'c')`, [s]);
  const [cIn, cOut] = [uuid(), uuid()];
  await sql(`INSERT INTO public.claims (id, text, metadata) VALUES ($1, 'in', '{"share":"cloud"}'), ($2, 'out', '{}')`, [cIn, cOut]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $3, 'states'), ($2, $3, 'states')`, [cIn, cOut, s]);
  const page = `content/scope-test/${s}`;
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'entity', 'p', 'b', $2::jsonb)`,
    [page, JSON.stringify([`content/source/${s}`])]);
  const scoped = await call("GET", `/sources/${s}/dependence?metadata_filter=${f}`);
  assertEquals(scoped.status, 200);
  assert(S.Dependence.safeParse(scoped.json).success);
  assertEquals(scoped.json.counts, { chunk: 1, claim_edge: 1 });
  assertEquals(scoped.json.connections.find((c: any) => c.kind === "claim_edge").detail.claim_id, cIn);
  assertEquals(scoped.json.erase_allowed, false);
  const all = await call("GET", `/sources/${s}/dependence`);
  assertEquals(all.json.counts, { chunk: 1, claim_edge: 2, citing_page: 1 });
  await sql(`DELETE FROM public.wiki_pages WHERE slug = $1`, [page]);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = $1`, [s]);
  await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [[cIn, cOut]]);
  // erase snapshots metadata: the cloud source's tombstone resolves under the filter, a local one does not
  const tomb = async (meta: string) => {
    const x = await newSource();
    await sql(`UPDATE public.sources SET metadata = $2::jsonb WHERE id = $1`, [x, meta]);
    await call("POST", `/sources/${x}/suppress`, { reason: "scope test" });
    const e = await call("POST", `/sources/${x}/erase`, { reason_type: "deliberate", eraser: { kind: "user", user: "t" } });
    assertEquals(e.status, 200, JSON.stringify(e.json));
    return e.json.tombstone.id as string;
  };
  const tIn = await tomb('{"share":"cloud"}');
  const tOut = await tomb("{}");
  const a = await call("GET", `/tombstones/${tIn}?metadata_filter=${f}`);
  assertEquals(a.status, 200);
  assert(S.Tombstone.safeParse(a.json).success);
  const b = await call("GET", `/tombstones/${tOut}?metadata_filter=${f}`);
  assertEquals(b.status, 404);
  assertEquals(b.json.url, undefined);
  assertEquals((await call("GET", `/tombstones/${tOut}`)).status, 200);
  // a fixture tombstone written with no snapshot never resolves under a filter
  assertEquals((await call("GET", `/tombstones/${FX.tombstoneAutomation}?metadata_filter=${f}`)).status, 404);
});

// rw-p0-contract2 attempt 2 (tester t-rw-p0 finding N1-N4): what an in-scope row CARRIES is scoped too
t("under the metadata filter nested collections are scoped: claims' sources, quality's aggregates, malformed ids", async () => {
  const f = encodeURIComponent(JSON.stringify({ share: "cloud" }));
  const [sIn, sOut] = [await newSource(), await newSource()];
  await sql(`UPDATE public.sources SET metadata = '{"share":"cloud"}' WHERE id = $1`, [sIn]);
  const [cIn, cOut] = [uuid(), uuid()];
  await sql(`INSERT INTO public.claims (id, text, metadata) VALUES ($1, 'nested in', '{"share":"cloud"}'), ($2, 'nested out', '{}')`, [cIn, cOut]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $3, 'states'), ($1, $4, 'states'), ($2, $3, 'states')`,
    [cIn, cOut, sIn, sOut]);
  const scoped = await call("GET", `/claims?q=nested&metadata_filter=${f}`);
  assertEquals(scoped.status, 200);
  assertEquals(scoped.json.claims.map((c: any) => c.id), [cIn]);
  assertEquals(scoped.json.claims[0].sources.map((x: any) => x.source_id), [sIn]);
  assertEquals((await call("GET", `/claims?source_id=${sOut}&metadata_filter=${f}`)).json.count, 0);
  const all = await call("GET", `/claims?q=nested`);
  assertEquals(all.json.claims.find((c: any) => c.id === cIn).sources.length, 2);
  // quality (the D15 record since P3a): under the filter an out-of-scope source is neither named
  // (co-grounding, corroboration) nor counted in the rolling total; unfiltered it is both.
  await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version)
             VALUES ($1, $2, 'weak', 0.1, 'nested corroboration', 'general_theory', 'supports', 'd15 weights v1 paper p1')`, [sOut, sIn]);
  const qf = (await call("GET", `/sources/${sIn}/quality?metadata_filter=${f}`)).json;
  const qu = (await call("GET", `/sources/${sIn}/quality`)).json;
  assert(S.Quality.safeParse(qf).success, JSON.stringify(qf));
  const named = (q: any) => [...q.corroborated_by, ...q.contradicted_by].map((x: any) => x.source_id);
  assert(!named(qf).includes(sOut), `scoped quality names the out-of-scope source: ${JSON.stringify(qf)}`);
  assert(named(qu).includes(sOut), "the control: unfiltered quality names it");
  const received = (q: any) => q.factors.filter((x: any) => x.name === "corroboration_received").length;
  assertEquals(received(qf), 0);
  assertEquals(received(qu), 1);
  assert(qu.score.value < 1, `precondition: the unscoped total is not capped (${qu.score.value})`);
  assert(Math.abs(qu.score.value - qf.score.value - 0.1) < 1e-4, `scoped ${qf.score.value} vs unscoped ${qu.score.value}`);
  // rw-p3a-entail attempt 2 (tester t-rw-p3a finding 1): an IN-SCOPE giver whose corroboration LINE is
  // an OUT-OF-SCOPE claim's text ('nested out' = cOut). Under the filter the giver and its amount stay
  // (the number is the accepted residual), the line's text never does; a line that IS an in-scope
  // claim's text ('nested in' = cIn) is served. Unfiltered, both texts are served.
  const sGiver = await newSource();
  await sql(`UPDATE public.sources SET metadata = '{"share":"cloud"}' WHERE id = $1`, [sGiver]);
  await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version)
             VALUES ($1, $2, 'weak', 0.03, 'nested out', 'general_theory', 'supports', 'd15 weights v1 paper p1'),
                    ($1, $2, 'weak', 0.02, 'nested in', 'general_theory', 'supports', 'd15 weights v1 paper p1')`, [sGiver, sIn]);
  const qf2 = (await call("GET", `/sources/${sIn}/quality?metadata_filter=${f}`)).json;
  const qu2 = (await call("GET", `/sources/${sIn}/quality`)).json;
  assert(S.Quality.safeParse(qf2).success, JSON.stringify(qf2));
  const giverRows = (q: any) => q.corroborated_by.filter((x: any) => x.source_id === sGiver).map((x: any) => `${x.amount} ${x.claim}`).sort();
  assertEquals(giverRows(qf2), ["0.02 nested in", "0.03 null"], JSON.stringify(qf2.corroborated_by));
  assertEquals(giverRows(qu2), ["0.02 nested in", "0.03 nested out"], JSON.stringify(qu2.corroborated_by));
  assert(!JSON.stringify(qf2).includes("nested out"), `the scoped answer names an out-of-scope claim's text: ${JSON.stringify(qf2)}`);
  await sql(`DELETE FROM public.source_corroborations WHERE to_source_id = $1`, [sIn]);
  for (const p of [`/sources/not-a-uuid/dependence`, `/references/not-a-uuid`, `/tombstones/not-a-uuid?metadata_filter=${f}`]) {
    const r = await call("GET", p);
    assertEquals(r.status, 400, p);
    assert(!JSON.stringify(r.json).includes("invalid input syntax"), p);
  }
  await sql(`DELETE FROM public.claim_sources WHERE claim_id = ANY($1::uuid[])`, [[cIn, cOut]]);
  await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [[cIn, cOut]]);
});

t("every read the fixture answers validates against its schema (live conformance)", async () => {
  const reads: [string, { safeParse: (x: unknown) => { success: boolean } }][] = [
    [`/references/${FX.sourceActive}`, S.Reference], [`/chunks/${FX.sourceActive}:1/context`, S.ChunkContext],
    [`/sources/${FX.sourceActive}/quality`, S.Quality], [`/neighbours?id=${FX.pageEntity}`, K.Neighbours],
    [`/claims`, K.Claims], [`/search?q=fixture`, K.Search], [`/timeline`, K.Timeline], [`/trail`, K.Trail],
    [`/documents`, I.Documents], [`/ideas`, I.Ideas], [`/tombstones/${FX.tombstoneAutomation}`, S.Tombstone],
  ];
  for (const [p, schema] of reads) {
    const r = await call("GET", p);
    assertEquals(r.status, 200, p);
    assert(schema.safeParse(r.json).success, p);
  }
  assertNotEquals((await call("GET", `/references/${uuid()}`)).status, 200);
});

// ── the pre-contract doors honour the D5 lifecycle (attempt 2, tester findings F2) ──────────────
// The workbench's own /workbench/sources router (routes/sources.ts), driven in-process on the same
// disposable database: its pool reads DB_* at import, so they are set from CONTRACT_TEST_* first.
const legacy = HOST
  ? await (async () => {
    Deno.env.set("DB_HOST", HOST);
    Deno.env.set("DB_PORT", Deno.env.get("CONTRACT_TEST_DB_PORT") ?? "5432");
    Deno.env.set("DB_USER", Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres");
    Deno.env.set("DB_PASSWORD", Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "");
    Deno.env.set("DB_POOL_SIZE", "2");
    Deno.env.set("WIKI_GIT_DIR", "/tmp/rwp0-legacy-vault"); // the Changes log is best-effort
    return { routes: await import("../routes/sources.ts"), pool: (await import("../db/pool.ts")).pool };
  })()
  : null;
async function legacyPost(path: string, body: unknown = {}) {
  const r = await legacy!.routes.sources.request(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) as Record<string, any> };
}
async function lifeOf(id: string) {
  return (await sql<{ life: string; committed: boolean; unlinked: boolean; reason: string | null }>(
    `SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS life,
            retraction_committed_at IS NOT NULL AS committed, unlinked_at IS NOT NULL AS unlinked, suppression_reason AS reason
       FROM public.sources WHERE id = $1`, [id]))[0];
}
const trailKinds = async (id: string) =>
  (await sql<{ kind: string; detail: Record<string, unknown> }>(
    `SELECT kind, detail FROM public.source_trail_events WHERE source_id = $1 ORDER BY created_at, id`, [id]));
// a suppressed source WITH dependence (one claim edge), so it stays 'suppressed', not 'unlinked'
async function suppressedWithDependence() {
  const s = await newSource();
  const c = uuid();
  await sql(`INSERT INTO public.claims (id, text) VALUES ($1, 'claim on a source the legacy doors meet')`, [c]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [c, s]);
  assertEquals((await call("POST", `/sources/${s}/suppress`, { reason: "legacy door test", by: "tester" })).json.lifecycle, "suppressed");
  return { s, c };
}

t("a staged retract on a suppressed or unlinked source is refused: it never un-commits the suppression", async () => {
  const { s } = await suppressedWithDependence();
  const u = await newSource();
  assertEquals((await call("POST", `/sources/${u}/suppress`, { reason: "legacy door test", by: "tester" })).json.lifecycle, "unlinked");
  for (const [id, life] of [[s, "suppressed"], [u, "unlinked"]]) {
    const before = await trailKinds(id);
    const r = await legacyPost(`/${id}/retract`, { scope: "global", by: "tester" });
    assertEquals(r.status, 409, `staged retract on a ${life} source`);
    assertEquals(r.json.lifecycle, life);
    assertEquals(await lifeOf(id), { life, committed: true, unlinked: life === "unlinked", reason: "legacy door test" });
    assertEquals(await trailKinds(id), before, "a refused retract writes nothing");
    // retraction_committed_at stays set (committed: true above): every consumer that filters
    // it (match_sources, match_source_chunks, ...) still excludes the source
  }
});

t("a staged retract and a restore on an ACTIVE source work as before, with no lifecycle trail event", async () => {
  const s = await newSource();
  const r = await legacyPost(`/${s}/retract`, { scope: "global", by: "tester" });
  assertEquals([r.status, r.json.staged], [200, true]);
  assertEquals((await lifeOf(s)).life, "active"); // staged = still active until the compile commits it
  const back = await legacyPost(`/${s}/restore`);
  assertEquals(back.status, 200);
  assertEquals(await lifeOf(s), { life: "active", committed: false, unlinked: false, reason: null });
  assertEquals((await trailKinds(s)).length, 0);
});

t("a restore of a suppressed or unlinked source is a recorded transition: trail event, state cleared, claims re-scored", async () => {
  const { s, c } = await suppressedWithDependence();
  assertEquals(Number((await sql<{ c: number }>(`SELECT confidence AS c FROM public.claims WHERE id = $1`, [c]))[0].c), 0);
  const u = await newSource();
  await call("POST", `/sources/${u}/suppress`, { reason: "legacy door test", by: "tester" });
  for (const [id, from] of [[s, "suppressed"], [u, "unlinked"]]) {
    const r = await legacyPost(`/${id}/restore`, {});
    assertEquals(r.status, 200, `restore of a ${from} source`);
    assertEquals(r.json.transition, { from, to: "active" });
    assertEquals(await lifeOf(id), { life: "active", committed: false, unlinked: false, reason: null });
    const ev = (await trailKinds(id)).filter((e) => e.kind === "restored");
    assertEquals(ev.length, 1, "exactly one 'restored' trail event");
    assertEquals([ev[0].detail.from, ev[0].detail.to, ev[0].detail.reason], [from, "active", "legacy door test"]);
    const ref = await call("GET", `/references/${id}`);
    assertEquals([ref.json.state, ref.json.lifecycle], ["active", "active"]);
  }
  assert(Number((await sql<{ c: number }>(`SELECT confidence AS c FROM public.claims WHERE id = $1`, [c]))[0].c) > 0,
    "the restored source grounds its claim again (re-scored)");
});

t("restore still refuses a purged source", async () => {
  const s = await newSource();
  await sql(`UPDATE public.sources SET metadata = metadata || '{"purged": true}', retracted_at = now(), retraction_committed_at = now() WHERE id = $1`, [s]);
  const r = await legacyPost(`/${s}/restore`);
  assertEquals(r.status, 404);
  assertEquals((await lifeOf(s)).committed, true);
});


// ── research-workbench P3a (rw-p3a-entail): quality(id) names its sources, never a bare number ──
t("P3a: quality(id) names the corroborating and contradicting sources behind the D15 score, with reasons and history", async () => {
  const subject = await newSource({ url: "https://blog.example.com/p3a-subject", title: "a post that links a paper" });
  const paper = await newSource({ url: "https://journal.example.org/p3a-paper", title: "the linked paper" });
  const peer = await newSource({ url: "https://news.example.net/p3a-peer", title: "a peer that co-grounds" });
  const against = await newSource({ url: "https://forum.example.com/p3a-against", title: "a source that contradicts" });
  await sql(`UPDATE public.sources SET metadata = metadata || $2::jsonb WHERE id = $1`, [paper, JSON.stringify({
    credibility: { family: "scholarly", claim_kind: "general_theory", score: 0.8, total: 0.8, model_version: "d15 weights v1 paper p1",
      signals: { cited_by: 40, author_works_count: 90, age_years: 3 }, reasons: ["fixture"] } })]);
  await sql(`UPDATE public.sources SET metadata = metadata || $2::jsonb WHERE id = $1`, [subject, JSON.stringify({
    credibility: { family: "general", claim_kind: "general_theory", score: 0.27, total: 0.535, model_version: "d15 weights v1 paper p1",
      signals: { author_identity: "A. Blogger", domain_class: "general", primary: false,
        link_structure: { inbound_corroborations: 1, found_via: 0 }, entailment_agreement: { supports: 1, partial: 0, unsupported: 0 } },
      reasons: ["domain class general: 0.22", "author stated (A. Blogger): +0.05"] } })]);
  await sql(`INSERT INTO public.source_credibility_history (source_id, family, claim_kind, score, total, model_version, signals, reasons)
             VALUES ($1, 'general', 'general_theory', 0.27, 0.535, 'd15 weights v1 paper p1', '{}', '[]')`, [subject]);
  await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version)
             VALUES ($1, $2, 'strong', 0.4, 'the claim both state', 'general_theory', 'supports', 'd15 weights v1 paper p1')`, [paper, subject]);
  // a partial verdict cannot transfer (OBC02)
  let refused = "";
  try {
    await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version)
               VALUES ($1, $2, 'weak', 0.1, 'x', 'general_theory', 'partial', 'd15 weights v1 paper p1')`, [subject, paper]);
  } catch (e) { refused = (e as Error).message; }
  assert(/does not transfer/.test(refused), `a partial verdict transferred: ${refused}`);
  const claim = uuid();
  await sql(`INSERT INTO public.claims (id, text, metadata) VALUES ($1, 'P3a quality fixture claim', '{"claim_kind":"general_theory"}')`, [claim]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states'), ($1, $3, 'corroborates'), ($1, $4, 'contradicts')`,
    [claim, subject, peer, against]);
  const q = await call("GET", `/sources/${subject}/quality`);
  assertEquals(q.status, 200);
  assert(S.Quality.safeParse(q.json).success, JSON.stringify(S.Quality.safeParse(q.json).error?.issues ?? []));
  assertEquals(q.json.family, "general");
  assertEquals(q.json.claim_kind, "general_theory");
  assert(typeof q.json.score.value === "number" && q.json.score.value > 0, "the D15 total");
  assertEquals(q.json.score.version, "d15 weights v1 paper p1");
  const by = (list: Array<Record<string, unknown>>) => list.map((x) => x.source_id);
  assert(by(q.json.corroborated_by).includes(paper), "the paper whose corroboration is in the score is named");
  assert(by(q.json.corroborated_by).includes(peer), "the co-grounding source is named");
  assertEquals(q.json.corroborated_by.find((x: Record<string, unknown>) => x.source_id === paper).amount, 0.4);
  assert(by(q.json.contradicted_by).includes(against), "the contradicting source is named");
  assertEquals(q.json.signals.domain_class, "general");
  assertEquals(q.json.history.length, 1);
  assert(q.json.factors.some((f: Record<string, unknown>) => f.name === "corroboration_received"), "the received corroboration is a factor");
});
// rw-p3a-entail attempt 2 (tester t-rw-p3a finding 3): a scholarly reason or a credibility reason line
// that carries the OpenAlex key, the mailto or a request URL (attempt 1 stored the fetch error's
// message) is never served - not through the local door, not through the cloud door.
t("P3a attempt 2: quality(id) never serves a stored credential-shaped reason (signals.scholarly.reason is an allow-listed code)", async () => {
  const secret = `SECRETKEY-${uuid().slice(0, 8)}`;
  const leaky = `OpenAlex error: error sending request for url (https://api.openalex.org/works/doi%3A10.1%2Fx?api_key=${secret}&mailto=tester%40example.invalid)`;
  const s1 = await newSource({ url: "https://blog.example.com/p3a-secret" });
  await sql(`UPDATE public.sources SET metadata = $2::jsonb WHERE id = $1`, [s1, JSON.stringify({
    share: "cloud", scholarly: { state: "unresolved", identifier: { kind: "doi", value: "10.1/x" }, doi: "10.1/x", cited_by: null, reason: leaky } })]);
  const s2 = await newSource({ url: "https://blog.example.com/p3a-secret-2" });
  await sql(`UPDATE public.sources SET metadata = $2::jsonb WHERE id = $1`, [s2, JSON.stringify({
    share: "cloud", credibility: { family: "general", claim_kind: "practical", score: 0.22, total: 0.22, model_version: "d15 weights v1 paper p1",
      signals: { domain_class: "general", primary: false, author_identity: null }, reasons: [`doi 10.1/x UNRESOLVED (${leaky}): scored as general`, "domain class general: 0.22"] },
    scholarly: { state: "unresolved", reason: "OpenAlex 404 (api.openalex.org); Crossref 503 (api.crossref.org)" } })]);
  const f = encodeURIComponent(JSON.stringify({ share: "cloud" }));
  for (const path of [`/sources/${s1}/quality`, `/sources/${s1}/quality?metadata_filter=${f}`, `/sources/${s2}/quality`, `/sources/${s2}/quality?metadata_filter=${f}`]) {
    const r = await call("GET", path);
    assertEquals(r.status, 200, path);
    assert(S.Quality.safeParse(r.json).success, JSON.stringify(r.json));
    const text = JSON.stringify(r.json);
    for (const bad of [secret, "api_key", "mailto", "tester%40example.invalid"]) assert(!text.includes(bad), `${path} serves '${bad}': ${text}`);
  }
  const q1 = (await call("GET", `/sources/${s1}/quality`)).json;
  assertEquals(q1.signals.scholarly.state, "unresolved");
  assertEquals(q1.signals.scholarly.reason, "reason redacted (not an allow-listed reason code)");
  const q2 = (await call("GET", `/sources/${s2}/quality`)).json;
  assert(q2.factors.some((x: any) => x.name === "reason" && /redacted/.test(x.reason)), JSON.stringify(q2.factors));
  assert(q2.factors.some((x: any) => x.name === "reason" && x.reason === "domain class general: 0.22"), "a clean reason line is served as is");
});

// attempt 3 (tester t-rw-p3a-2 (4)): a bare key and a fully percent-encoded query passed the serving
// side's credential test on both doors, and the scholarly record's data fields (doi, identifier,
// authors) were served unscanned. Planted directly in the DB (no writer forms them).
t("P3a attempt 3: quality(id) serves no bare key, no percent-encoded query and no tainted scholarly field - on either door", async () => {
  const secret = `SECRETKEY-${uuid().slice(0, 8)}`;
  const s = await newSource({ url: "https://blog.example.com/p3a-secret-3" });
  await sql(`UPDATE public.sources SET metadata = $2::jsonb WHERE id = $1`, [s, JSON.stringify({
    share: "cloud",
    credibility: { family: "general", claim_kind: "practical", score: 0.22, total: 0.22, model_version: "d15 weights v1 paper p1",
      signals: { domain_class: "general", primary: false, author_identity: `Jane ${secret}`,
        scholarly: { state: "resolved", identifier: { kind: "doi", value: `10.1/x?api_key=${secret}` }, doi: `https://api.openalex.org/w?mailto=t%40x.invalid`,
          authors: [{ id: secret, name: `https%3A%2F%2Fapi.openalex.org%2Fw%3Fapi_key%3D${secret}`, works_count: 3 }], via: "openalex", cited_by: 2 } },
      reasons: [`OpenAlex 401 bare ${secret} rejected`, `see https%3A%2F%2Fapi.openalex.org%2Fworks%2Fx%3Fapi_key%3D${secret}`, "domain class general: 0.22"] },
  })]);
  const f = encodeURIComponent(JSON.stringify({ share: "cloud" }));
  for (const path of [`/sources/${s}/quality`, `/sources/${s}/quality?metadata_filter=${f}`]) {
    const r = await call("GET", path);
    assertEquals(r.status, 200, path);
    assert(S.Quality.safeParse(r.json).success, JSON.stringify(r.json));
    const text = JSON.stringify(r.json);
    for (const bad of [secret, "api_key", "mailto", "x.invalid", "api.openalex.org%2F", "%3Fapi_key"]) assert(!text.includes(bad), `${path} serves '${bad}': ${text}`);
    const q = r.json;
    assertEquals(q.signals.scholarly.identifier, null, path);
    assertEquals(q.signals.scholarly.doi, null, path);
    assertEquals(q.signals.scholarly.authors, [{ id: null, name: null, works_count: 3 }], path);
    assertEquals(q.factors.filter((x: any) => x.name === "reason" && /redacted/.test(x.reason)).length, 2, JSON.stringify(q.factors));
    assert(q.factors.some((x: any) => x.name === "reason" && x.reason === "domain class general: 0.22"), "a clean reason line is served as is");
  }
});

t("P3a attempt 4: quality(id) history serves a claim_kind / model_version label only when it names a registry row (else null) - on either door", async () => {
  const s = await newSource({ url: "https://blog.example.com/p3a-history-4" });
  const junk = `LABELKIND-${uuid().slice(0, 8)}`;
  await sql(`UPDATE public.sources SET metadata = $2::jsonb WHERE id = $1`, [s, JSON.stringify({
    share: "cloud", credibility: { family: "general", claim_kind: "practical", score: 0.22, total: 0.22, model_version: "d15 weights v1 paper p1", signals: {}, reasons: [] },
  })]);
  // oldest first: a good row, a junk kind, a junk model label (out-of-scope text), an unregistered paper key
  for (const [kind, mv, at] of [["practical", "d15 weights v1 paper p1", "2026-10-01"], [junk, "d15 weights v1 paper p1", "2026-10-02"],
    ["release", `LABELMV out-of-scope claim ${junk}`, "2026-10-03"], ["price", "d15 weights v1 paper p9", "2026-10-04"],
    // attempt 5: zero-padded / signed / spaced versions are not the label the model prints (exact text, no numeric coercion)
    ["practical", "d15 weights v0001 paper p1", "2026-10-05"], ["practical", "d15 weights v01 paper p1", "2026-10-06"],
    ["practical", "d15 weights v+1 paper p1", "2026-10-07"], ["practical", "d15 weights v1.0 paper p1", "2026-10-08"],
    ["practical", "d15 weights v0 paper p1", "2026-10-09"]]) {
    await sql(`INSERT INTO public.source_credibility_history (source_id, family, claim_kind, score, total, model_version, computed_at)
               VALUES ($1, 'general', $2, 0.22, 0.22, $3, $4::timestamptz)`, [s, kind, mv, at]);
  }
  const f = encodeURIComponent(JSON.stringify({ share: "cloud" }));
  for (const path of [`/sources/${s}/quality`, `/sources/${s}/quality?metadata_filter=${f}`]) {
    const r = await call("GET", path);
    assertEquals(r.status, 200, path);
    assert(S.Quality.safeParse(r.json).success, JSON.stringify(r.json));
    const h = r.json.history.map((x: any) => [x.claim_kind, x.model_version]);
    assertEquals(h, [["practical", "d15 weights v0 paper p1"], ["practical", null], ["practical", null], ["practical", null], ["practical", null],
      ["price", null], ["release", null], [null, "d15 weights v1 paper p1"], ["practical", "d15 weights v1 paper p1"]], path);
    assert(!JSON.stringify(r.json).includes(junk), `${path} serves the junk label`);
  }
});

// ── the legacy purge door (DELETE /workbench/sources/:id) through the D5 lifecycle ──────────────
// rw-p0b-purge-door, tester finding T2-1: the purge moved an ACTIVE source to suppressed with no
// trail event, no reason, a stale cached claims.confidence, and no way back (restore refused it).
async function legacyDelete(path: string, body: unknown, actor = "purge-tester") {
  const r = await legacy!.routes.sources.request(path, {
    method: "DELETE", headers: { "content-type": "application/json", "Remote-User": actor }, body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) as Record<string, any> };
}
const confidences = async (claim: string) =>
  (await sql<{ cached: number; live: number }>(
    `SELECT confidence AS cached, public.claim_confidence(id) AS live FROM public.claims WHERE id = $1`, [claim]))[0];
// an ACTIVE source grounding one claim, its cached confidence current and above 0
async function activeWithClaim() {
  const s = await newSource();
  const c = uuid();
  await sql(`INSERT INTO public.claims (id, text) VALUES ($1, 'claim on a source the legacy purge meets')`, [c]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [c, s]);
  await sql(`SELECT public.recompute_claim_confidence($1)`, [c]);
  const k = await confidences(c);
  assert(Number(k.cached) > 0 && Number(k.cached) === Number(k.live), "fixture: the claim's cached confidence is current and above 0");
  return { s, c };
}

t("the legacy purge of an ACTIVE source without a registered reason type is refused, naming the missing reason", async () => {
  const { s, c } = await activeWithClaim();
  const before = await confidences(c);
  for (const body of [{ confirm: true }, { confirm: true, reason_type: "" }, { confirm: true, reason_type: "not-a-registered-reason" }]) {
    const r = await legacyDelete(`/${s}`, body);
    assertEquals(r.status, 400, `purge with ${JSON.stringify(body)}`);
    assert(/reason_type/.test(String(r.json.error)), `the refusal names the reason type: ${r.json.error}`);
    assertEquals(r.json.missing, "reason_type");
    assertEquals(await lifeOf(s), { life: "active", committed: false, unlinked: false, reason: null }, "a refused purge changes nothing");
    assertEquals((await trailKinds(s)).length, 0, "a refused purge writes no trail event");
  }
  assertEquals(await confidences(c), before);
});

t("the legacy purge with a reason type is a recorded D5 suppression: one trail event (from, to, actor, reason), claims re-scored", async () => {
  const { s, c } = await activeWithClaim();
  const r = await legacyDelete(`/${s}`, { confirm: true, reason_type: "deliberate", note: "operator purge in a test" });
  assertEquals(r.status, 200, JSON.stringify(r.json));
  assertEquals([r.json.purged, r.json.lifecycle, r.json.transition], [true, "suppressed", { from: "active", to: "suppressed" }]);
  assertEquals(await lifeOf(s), { life: "suppressed", committed: true, unlinked: false, reason: "deliberate" });
  const ev = await sql<{ kind: string; detail: Record<string, unknown>; actor: string | null }>(
    `SELECT kind, detail, actor FROM public.source_trail_events WHERE source_id = $1 ORDER BY created_at, id`, [s]);
  assertEquals(ev.length, 1, "exactly one trail event");
  assertEquals([ev[0].kind, ev[0].detail.from, ev[0].detail.to, ev[0].detail.reason, ev[0].actor],
    // edge-b5-portal-retire: the actor is the seam's - here (no seam mounted) the fallback - never the
    // Remote-User legacyDelete sends
    ["suppressed", "active", "suppressed", "deliberate", "operator"]);
  assertEquals(ev[0].detail.door, "DELETE /workbench/sources/:id");
  const k = await confidences(c);
  assertEquals(Number(k.cached), Number(k.live), "claims.confidence equals the live claim_confidence after the purge");
  assertEquals(Number(k.live), 0, "the suppressed source lends no credit");
  // the contract reads it as a suppression with its recorded reason, not a synthesized legacy one
  const ref = await call("GET", `/references/${s}`);
  assertEquals([ref.json.state, ref.json.state_detail?.reason], ["suppressed", "deliberate"]);
  // a second purge of the now-suppressed source is refused by the lifecycle, nothing written
  const again = await legacyDelete(`/${s}`, { confirm: true, reason_type: "deliberate" });
  assertEquals([again.status, again.json.lifecycle], [409, "suppressed"]);
  assertEquals((await trailKinds(s)).length, 1);
});

t("a purged source stays reversible through the restore door until a gated erase", async () => {
  const { s, c } = await activeWithClaim();
  assertEquals((await legacyDelete(`/${s}`, { confirm: true, reason_type: "credibility" })).status, 200);
  // erase is gated: refused while the source is suppressed (not unlinked)
  const er = await call("POST", `/sources/${s}/erase`, { reason_type: "credibility", eraser: { kind: "user", user: "purge-tester" } });
  assertEquals(er.status, 409, `erase before unlinked: ${er.text}`);
  const back = await legacyPost(`/${s}/restore`);
  assertEquals(back.status, 200, "restore of a purged source");
  assertEquals(back.json.transition, { from: "suppressed", to: "active" });
  assertEquals(await lifeOf(s), { life: "active", committed: false, unlinked: false, reason: null });
  assertEquals((await trailKinds(s)).map((e) => e.kind), ["suppressed", "restored"], "the purge and the restore are both recorded");
  const k = await confidences(c);
  assert(Number(k.cached) > 0 && Number(k.cached) === Number(k.live), "the restored source grounds its claim again");
});

// rw-p0b-purge-door attempt 2, tester finding F2: a RETIRED erasure_reasons key was accepted by the
// purge door (and by the contract's erase door) - RegistryReader.has ignored retired_at. A retired
// entry "stays readable, never reused" (init-research-contract.sql): the shared lookup now refuses it.
t("a RETIRED erasure reason is refused at the purge door (400 naming it) and at the contract's erase door", async () => {
  const key = `zz-retired-${uuid().slice(0, 8)}`;
  await sql(`INSERT INTO public.contract_registry_entries (registry, key, label, retired_at) VALUES ('erasure_reasons', $1, 'retired by a test', now())`, [key]);
  try {
    legacy!.routes.purgeRegistry.invalidate(); // the router's reader caches for 30 s
    const { s, c } = await activeWithClaim();
    const before = await confidences(c);
    const r = await legacyDelete(`/${s}`, { confirm: true, reason_type: key });
    assertEquals(r.status, 400, `purge with the retired reason ${key}: ${JSON.stringify(r.json)}`);
    assertEquals(r.json.missing, "reason_type");
    assert(String(r.json.error).includes(key) && /retired/.test(String(r.json.error)), `the refusal names the retired reason: ${r.json.error}`);
    assertEquals(await lifeOf(s), { life: "active", committed: false, unlinked: false, reason: null }, "a refused purge changes nothing");
    assertEquals((await trailKinds(s)).length, 0, "a refused purge writes no trail event");
    assertEquals(await confidences(c), before);
    // the contract's erase door reads the same registry through the same lookup
    const u = await newSource();
    assertEquals((await call("POST", `/sources/${u}/suppress`, { reason: "retired reason test", by: "tester" })).json.lifecycle, "unlinked");
    const e = await call("POST", `/sources/${u}/erase`, { reason_type: key, eraser: { kind: "user", user: "tester" } });
    assert(e.status >= 400 && e.status < 500, `erase with the retired reason ${key}: ${e.status} ${e.text}`);
    assertEquals((await lifeOf(u)).life, "unlinked", "a refused erase leaves the source unlinked");
    assertEquals((await sql(`SELECT 1 FROM public.source_tombstones WHERE source_id = $1`, [u])).length, 0, "no tombstone");
    // a live key still works at both doors
    assertEquals((await call("POST", `/sources/${u}/erase`, { reason_type: "deliberate", eraser: { kind: "user", user: "tester" } })).status, 200);
  } finally {
    await sql(`DELETE FROM public.contract_registry_entries WHERE registry = 'erasure_reasons' AND key = $1`, [key]);
    legacy!.routes.purgeRegistry.invalidate();
  }
});

// rw-p0b-purge-door attempt 2, tester finding F3: body.by named the trail actor ahead of the
// authenticated user. The actor is the authenticated user; a body 'by' is kept as a note.
// edge-b5-portal-retire (tester t-edge-b5 D1): the authenticated user is the identity seam's, never a
// client-sent Remote-User - this router is mounted without the seam, so the actor is the route's
// fallback ("operator") and the Remote-User legacyDelete sends ("purge-tester") is ignored.
t("the purge's trail actor is the authenticated user; a body 'by' is a note and a Remote-User nothing", async () => {
  const { s } = await activeWithClaim();
  const r = await legacyDelete(`/${s}`, { confirm: true, reason_type: "deliberate", by: "body-actor" }, "purge-tester");
  assertEquals(r.status, 200, JSON.stringify(r.json));
  const ev = await sql<{ kind: string; detail: Record<string, unknown>; actor: string | null }>(
    `SELECT kind, detail, actor FROM public.source_trail_events WHERE source_id = $1 ORDER BY created_at, id`, [s]);
  assertEquals(ev.length, 1);
  assertEquals([ev[0].kind, ev[0].actor], ["suppressed", "operator"], "the trail actor is the seam's (here the fallback), not body.by and not the Remote-User");
  // rw-p8a2-cleanup2 (review N2): a body `by` is no longer copied into the shared trail at all
  assertEquals(ev[0].detail.claimed_by, undefined, "the body's 'by' is not recorded");
  assert(!JSON.stringify(ev[0].detail).includes("body-actor"));
});

// ── rw-p7a-tts: podcasts, presenters, teams, render requests (the caller is the podcast model's owner, PODCASTER:
// a real-shaped lab subject through the seam's test identity header - rw-inlet-stamp: an owner is never the literal
// 'operator') ──
const PODCASTER = "lab-podcaster-0001";
const asPod = { as: PODCASTER };
t("P7a presenters() and teams() are the caller's presenter model; podcasts() never lists an archived ON episode", async () => {
  const pres = await call("GET", `/presenters`, undefined, asPod);
  assertEquals(pres.status, 200, pres.text);
  assertEquals(pres.json.presenters.map((p: any) => [p.id, p.voice.voice]), [["pod-fx-presenter-a", "bm_george"], ["pod-fx-presenter-b", "bf_emma"]]);
  const teams = await call("GET", `/teams`, undefined, asPod);
  assertEquals(teams.json.teams[0].presenters.map((p: any) => p.presenter_id), ["pod-fx-presenter-a", "pod-fx-presenter-b"]);
  // another user's presenter model is invisible
  await sql(`INSERT INTO public.podcast_voice_links (id, owner_sub, route, voice) VALUES ('p7a-int-v', 'p7a-other', 'local-tts', 'af_bella') ON CONFLICT DO NOTHING`);
  await sql(`INSERT INTO public.podcast_presenters (id, owner_sub, name, voice_link_id) VALUES ('p7a-int-p', 'p7a-other', 'OtherUsersPresenter', 'p7a-int-v') ON CONFLICT DO NOTHING`);
  assert(!(await call("GET", `/presenters`, undefined, asPod)).text.includes("OtherUsersPresenter"));
  const pods = await call("GET", `/podcasts`, undefined, asPod);
  assertEquals(pods.json.podcasts.map((p: any) => [p.id, p.mine]), [["e7000000-0000-4000-8000-000000000001", true], ["e7000000-0000-4000-8000-000000000002", false]]);
  assertEquals(pods.json.podcasts[1].team_id, null, "a shared render does not name its owner's team");
  // an ON archive item can never be a row: the table admits origin 'render' only
  // (a valid owner, so the ORIGIN is what refuses it)
  let refusal = "";
  try {
    await sql(`INSERT INTO public.podcast_episodes (owner_sub, origin, title, audio_format, archive_dir) VALUES ('${PODCASTER}', 'on-archive', 'x', 'mp3', '/x')`);
  } catch (e) {
    refusal = String((e as Error).message);
  }
  assert(/origin/i.test(refusal), `podcast_episodes refuses origin on-archive, naming origin: ${refusal}`);
});

t("P7a a render request records the CALLER as requester; another user's team or a stray presenter is not found; only the requester lists it", async () => {
  const body = { team_id: "pod-fx-team", title: "p7a integration", transcript: { title: "p7a integration", turns: [{ presenterId: "pod-fx-presenter-a", text: "PrivatePromptP7a" }] } };
  const r = await call("POST", `/podcasts/requests`, body, asPod);
  assertEquals(r.status, 202, r.text);
  assertEquals([r.json.state, r.json.turns], ["queued", 1]);
  const row = (await sql<{ requester_sub: string; actor_sub: string }>(`SELECT requester_sub, actor_sub FROM public.podcast_render_requests WHERE id = $1`, [r.json.id]))[0];
  assertEquals([row.requester_sub, row.actor_sub], [PODCASTER, PODCASTER]);
  // a body cannot name a requester: unknown keys are not stored anywhere
  const spoof = await call("POST", `/podcasts/requests`, { ...body, requester_sub: "p7a-other", owner_sub: "p7a-other" }, asPod);
  assert(spoof.status === 202 || spoof.status === 400, spoof.text);
  if (spoof.status === 202) {
    assertEquals((await sql<{ requester_sub: string }>(`SELECT requester_sub FROM public.podcast_render_requests WHERE id = $1`, [spoof.json.id]))[0].requester_sub, PODCASTER);
  }
  await sql(`INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ('p7a-int-team', 'p7a-other', 'others') ON CONFLICT DO NOTHING`);
  assertEquals((await call("POST", `/podcasts/requests`, { ...body, team_id: "p7a-int-team" }, asPod)).status, 404);
  assertEquals((await call("POST", `/podcasts/requests`, { ...body, transcript: { title: "x", turns: [{ presenterId: "p7a-int-p", text: "x" }] } }, asPod)).status, 404);
  await sql(`INSERT INTO public.podcast_render_requests (requester_sub, actor_sub, team_id, title, input) VALUES ('p7a-other', 'p7a-other', 'p7a-int-team', 'OthersRequestTitle', '{"transcript":{"title":"t","turns":[]}}')`);
  const mine = await call("GET", `/podcasts/requests`, undefined, asPod);
  assert(mine.json.requests.some((x: any) => x.id === r.json.id));
  assert(!mine.text.includes("OthersRequestTitle"), "another user's request is not listed");
  assertEquals((await call("POST", `/podcasts/requests`, { team_id: "pod-fx-team", title: "x", transcript: { title: "x", turns: [] } }, asPod)).status, 400);
});

t("P7a the three appendix stubs are backed: their not_implemented registry entries are retired", async () => {
  const rows = await sql<{ key: string; retired: boolean }>(
    `SELECT key, retired_at IS NOT NULL AS retired FROM public.contract_registry_entries WHERE registry = 'implementation_states' AND key IN ('podcasts','presenters','teams') ORDER BY key`);
  assertEquals(rows.map((x) => [x.key, x.retired]), [["podcasts", true], ["presenters", true], ["teams", true]]);
  for (const p of ["/podcasts", "/presenters", "/teams"]) assertEquals((await call("GET", p)).status, 200, p);
});

// ── rwr-podcast-audio-api: episode audio and retry over the real tables. The fixture archive
// (contract-test/podcast-archive) is mounted READ-ONLY at /tmp/contract-mounts/podcast-archive by
// run-contract-tests.ps1 (step 4), as compose mounts the real one at /mounts/podcast-archive. Two
// real-shaped identities, AU_A and AU_B, through the seam's test header. ──
const AU_A = "rwr-audio-user-a", AU_B = "rwr-audio-user-b";
const ARC = "/tmp/contract-mounts/podcast-archive/renders";
const AU_BYTES = "ID3fixture-audio-0123456789"; // contract-test/podcast-archive/renders/fixture/audio.mp3
async function raw(method: string, path: string, as: string, headers: Record<string, string> = {}) {
  const r = await front!.request(B + path, { method, headers: { "X-Test-Sub": as, ...headers } });
  const text = new TextDecoder().decode(new Uint8Array(await r.arrayBuffer()));
  return { status: r.status, headers: r.headers, text };
}
async function auEpisode(owner: string, shared: boolean, dir: string) {
  return (await sql<{ id: string }>(
    `INSERT INTO public.podcast_episodes (owner_sub, shared, title, audio_format, archive_dir) VALUES ($1, $2, 'rwr audio', 'mp3', $3) RETURNING id::text AS id`,
    [owner, shared, dir],
  ))[0].id;
}
async function auRequest(requester: string, state: string, error: string | null = null) {
  return (await sql<{ id: string }>(
    `INSERT INTO public.podcast_render_requests (requester_sub, actor_sub, team_id, title, input, state, error)
     VALUES ($1, $1, 'pod-fx-team', 'rwr retry', '{"transcript":{"title":"t","turns":[]}}', $2, $3) RETURNING id::text AS id`,
    [requester, state, error],
  ))[0].id;
}

t("rwr-podcast-audio-api: B gets 404 for A's unshared episode (the same as no row) and 200 for a shared one; A hears their own", async () => {
  const own = await auEpisode(AU_A, false, `${ARC}/fixture`);
  const shared = await auEpisode(AU_A, true, `${ARC}/fixture`);
  const a = await raw("GET", `/podcasts/${own}/audio`, AU_A);
  assertEquals([a.status, a.text, a.headers.get("content-type")], [200, AU_BYTES, "audio/mpeg"]);
  const b = await raw("GET", `/podcasts/${own}/audio`, AU_B);
  const none = await raw("GET", `/podcasts/${uuid()}/audio`, AU_B);
  assertEquals([b.status, b.text], [404, none.text], "A's unshared episode is, to B, no row at all");
  assert(!b.text.includes("ID3"));
  const s = await raw("GET", `/podcasts/${shared}/audio`, AU_B);
  assertEquals([s.status, s.text], [200, AU_BYTES]);
  // and B's list never shows A's unshared episode, while the shared one carries mine=false and no team
  const list = await call("GET", `/podcasts?limit=200`, undefined, { as: AU_B });
  const ids = list.json.podcasts.map((p: any) => p.id);
  assert(!ids.includes(own) && ids.includes(shared));
  assertEquals(list.json.podcasts.find((p: any) => p.id === shared).mine, false);
});

t("rwr-podcast-audio-api: a range request is 206 with the right Content-Range and bytes; past the end is 416", async () => {
  const id = await auEpisode(AU_A, false, `${ARC}/fixture`);
  const n = AU_BYTES.length;
  for (const [range, s, e] of [["bytes=0-3", 0, 3], ["bytes=10-", 10, n - 1], ["bytes=-5", n - 5, n - 1]] as [string, number, number][]) {
    const r = await raw("GET", `/podcasts/${id}/audio`, AU_A, { range });
    assertEquals([r.status, r.headers.get("content-range"), r.text], [206, `bytes ${s}-${e}/${n}`, AU_BYTES.slice(s, e + 1)], range);
  }
  const past = await raw("GET", `/podcasts/${id}/audio`, AU_A, { range: `bytes=${n}-` });
  assertEquals([past.status, past.headers.get("content-range")], [416, `bytes */${n}`]);
});

t("rwr-podcast-audio-api: ids that are no row, and rows whose stored path escapes the archive root (planted), are 404 with no file bytes", async () => {
  const none = await raw("GET", `/podcasts/${uuid()}/audio`, AU_A);
  assertEquals(none.status, 404);
  const planted = [
    "/etc", "/tmp/contract-mounts/podcast-archive/../../../etc", `${ARC}/../../../../etc`, "/tmp/contract-mounts-alt/x",
    `${ARC}/escape-sidecar`, // its sidecar names ../fixture/audio.mp3
    "/app", `${ARC}/does-not-exist`,
  ];
  for (const dir of planted) {
    const id = await auEpisode(AU_A, true, dir); // shared, and A's own: only the path can refuse it
    const r = await raw("GET", `/podcasts/${id}/audio`, AU_A);
    assertEquals([r.status, r.text], [404, none.text], dir);
    assert(!r.text.includes("ID3") && !r.text.includes("root:"), dir);
  }
  for (const id of ["not-a-uuid", "00000000-0000-0000-0000-000000000000"]) {
    const r = await raw("GET", `/podcasts/${id}/audio`, AU_A);
    assertEquals([r.status, r.text], [404, none.text], id);
  }
});

t("rwr-podcast-audio-api: audio responses carry no public or shared-cache header", async () => {
  const own = await auEpisode(AU_A, false, `${ARC}/fixture`);
  for (const range of ["", "bytes=0-1"]) {
    const r = await raw("GET", `/podcasts/${own}/audio`, AU_A, range ? { range } : {});
    assertEquals(r.headers.get("cache-control"), "private, no-store", range);
    assert(!r.headers.get("expires") && !r.headers.get("cdn-cache-control") && !r.headers.get("surrogate-control"));
  }
});

t("rwr-podcast-audio-api: retry moves failed -> queued once (also under a race); a second retry and a non-failed request are refused", async () => {
  const id = await auRequest(AU_A, "failed", "renderer fell over");
  const rs = await Promise.all([1, 2, 3].map(() => call("POST", `/podcasts/requests/${id}/retry`, undefined, { as: AU_A })));
  assertEquals(rs.map((r) => r.status).sort(), [200, 409, 409], rs.map((r) => r.text).join(" | "));
  const ok = rs.find((r) => r.status === 200)!;
  assertEquals([ok.json.id, ok.json.state, ok.json.error], [id, "queued", null]);
  const row = (await sql<{ state: string; error: string | null }>(`SELECT state, error FROM public.podcast_render_requests WHERE id = $1`, [id]))[0];
  assertEquals([row.state, row.error], ["queued", null]);
  assertEquals((await call("POST", `/podcasts/requests/${id}/retry`, undefined, { as: AU_A })).status, 409);
  for (const st of ["queued", "rendering", "done"]) {
    const other = await auRequest(AU_A, st);
    assertEquals((await call("POST", `/podcasts/requests/${other}/retry`, undefined, { as: AU_A })).status, 409, st);
    assertEquals((await sql<{ state: string }>(`SELECT state FROM public.podcast_render_requests WHERE id = $1`, [other]))[0].state, st);
  }
});

t("rwr-podcast-audio-api: another user's retry is the same response as a missing request, and moves nothing; nothing of A's leaks to B", async () => {
  const a = await auRequest(AU_A, "failed", "A-private-error-text");
  const missing = await call("POST", `/podcasts/requests/${uuid()}/retry`, undefined, { as: AU_B });
  const theirs = await call("POST", `/podcasts/requests/${a}/retry`, undefined, { as: AU_B });
  assertEquals([theirs.status, theirs.text], [missing.status, missing.text]);
  assertEquals(missing.status, 404);
  assert(!theirs.text.includes("A-private-error-text") && !theirs.text.includes("failed"));
  assertEquals((await sql<{ state: string }>(`SELECT state FROM public.podcast_render_requests WHERE id = $1`, [a]))[0].state, "failed");
  const listB = await call("GET", `/podcasts/requests?limit=200`, undefined, { as: AU_B });
  assert(!listB.text.includes(a) && !listB.text.includes("A-private-error-text"), "B's request list holds nothing of A's");
});


// ── rwr-picker: the fields a list of hits filters and sorts on, and the two-identity rule for cited_by ──────
t("search hits carry topics, date, quality, cited_by and author - additive, from the rows themselves", async () => {
  const tag = `pk${uuid().slice(0, 8)}`;
  const src = uuid(), cl = uuid(), th = uuid();
  await sql(`INSERT INTO public.sources (id, url, title, content, tags, metadata) VALUES ($1, $2, $3, $3, ARRAY['cooling','vrm'], $4::jsonb)`,
    [src, `https://example.org/${tag}`, `${tag} source`, JSON.stringify({ author: "Ada Lovelace", credibility: { score: 0.8, family: "general" } })]);
  await sql(`INSERT INTO public.threads (id, name) VALUES ($1, $2)`, [th, `${tag} thread`]);
  await sql(`INSERT INTO public.claims (id, text, thread_id, confidence) VALUES ($1, $2, $3, 0.6)`, [cl, `${tag} claim text`, th]);
  const r = await call("GET", `/search?q=${tag}`);
  assertEquals(r.status, 200);
  assert(K.Search.safeParse(r.json).success, JSON.stringify(K.Search.safeParse(r.json).error?.issues?.slice(0, 2)));
  const s1 = r.json.results.find((h: any) => h.id === src);
  const c1 = r.json.results.find((h: any) => h.id === cl);
  assertEquals([s1.topics, s1.quality, s1.author, s1.cited_by], [["cooling", "vrm"], 0.8, "Ada Lovelace", 0]);
  assert(Date.parse(s1.date) > 0);
  assertEquals([c1.topics, c1.quality, c1.cited_by, c1.author], [[`${tag} thread`], 0.6, null, null]);
  assert(Date.parse(c1.date) > 0);
  // a source with no stamp, no author: nulls, never a derived number
  const plain = await newSource({ title: `${tag} plain` });
  const p = (await call("GET", `/search?q=${tag}%20plain&kinds=source`)).json.results.find((h: any) => h.id === plain);
  assertEquals([p.quality, p.author, p.topics], [null, null, []]);
  // the same hits, the same order, with the fields as without (the fields add nothing to matching)
  const ids = r.json.results.map((h: any) => h.id);
  assertEquals(ids.includes(src) && ids.includes(cl), true);
});

t("a search answer is never cacheable by the browser: Cache-Control no-store, private on its 2xx", async () => {
  const ok = await call("GET", `/search?q=fixture`);
  assertEquals(ok.status, 200);
  assertEquals(ok.headers.get("cache-control"), "no-store, private");
  const held = await call("GET", `/search?q=refinery&kinds=source&refinery_id=${FX.idea}`);
  assertEquals([held.status, held.headers.get("cache-control")], [200, "no-store, private"]);
});

t("cited_by counts only the CALLER's own documents: another user's private documents never change a count", async () => {
  const src = await newSource({ title: `pkcite ${uuid().slice(0, 8)}` });
  const A = `pk-a-${uuid().slice(0, 8)}`, Bu = `pk-b-${uuid().slice(0, 8)}`, C = `pk-c-${uuid().slice(0, 8)}`;
  await sql(`UPDATE public.sources SET metadata = '{"share":"cloud"}'::jsonb WHERE id = $1`, [src]);
  const link = JSON.stringify([{ kind: "source", id: src, pin: null, reference_id: null }]);
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, 'a1', $4::jsonb, $5), ($2, 'b1', $4::jsonb, $6), ($3, 'b2', $4::jsonb, $6)`,
    [`documents/pk-${uuid()}.md`, `documents/pk-${uuid()}.md`, `documents/pk-${uuid()}.md`, link, A, Bu]);
  const title = (await sql<{ title: string }>(`SELECT title FROM public.sources WHERE id = $1`, [src]))[0].title;
  const count = async (as: string, qs = "") => (await call("GET", `/search?q=${encodeURIComponent(title)}&kinds=source${qs}`, undefined, { as })).json.results.find((h: any) => h.id === src).cited_by;
  assertEquals(await count(A), 1);   // A's one document, not B's two
  assertEquals(await count(Bu), 2);  // B's two, not A's one
  assertEquals(await count(C), 0);   // C holds none: no inference from A or B
  // a document of B's that does not link the source changes nothing for anyone
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, 'b3', '[]'::jsonb, $2)`, [`documents/pk-${uuid()}.md`, Bu]);
  assertEquals([await count(A), await count(C)], [1, 0]);
  // rwr-picker-r2 F3: A's documents in the trash (top-level and in a folder, slot 510) are not "your documents"
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, 'at1', $3::jsonb, $4), ($2, 'at2', $3::jsonb, $4)`,
    [`documents/.trash/pk-${uuid()}.md`, `documents/pkf/.trash/pk-${uuid()}.md`, link, A]);
  assertEquals(await count(A), 1);
  // a folder whose name merely contains "trash" is a live document and counts
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, 'a2', $2::jsonb, $3)`, [`documents/trash-notes/pk-${uuid()}.md`, link, A]);
  assertEquals(await count(A), 2);
  // under a metadata filter (the cloud door) no document count is read at all
  const f = encodeURIComponent(JSON.stringify({ share: "cloud" }));
  const filtered = (await call("GET", `/search?q=${encodeURIComponent(title)}&kinds=source&metadata_filter=${f}`, undefined, { as: A })).json.results;
  assertEquals(filtered.length > 0 && filtered.every((h: any) => h.cited_by === null), true);
});

// ── rwr-picker: two-identity attacks on the new hit fields (the tester's T1-T3, committed as part of the gate) ──
t("rwr-picker T1 cited_by: A's private docs never change B / admin / service / anonymous counts; ownerless docs counted for nobody", async () => {
  const run = uuid().slice(0, 8);
  const src = await newSource({ title: `tkcite ${run}` });
  const A = `tk-a-${run}`, Bu = `tk-b-${run}`, ADM = `tk-adm-${run}`;
  await sql(`INSERT INTO public.workspace_users (sub, name, is_admin) VALUES ($1, 'admin', true)`, [ADM]);
  const link = JSON.stringify([{ kind: "source", id: src, pin: null, reference_id: null }]);
  const count = async (as?: string, qs = "") => {
    const r = await call("GET", `/search?q=${encodeURIComponent(`tkcite ${run}`)}&kinds=source${qs}`, undefined, as ? { as } : {});
    return r.json.results.find((h: any) => h.id === src)?.cited_by;
  };
  const before = { B: await count(Bu), ADM: await count(ADM), DEF: await count() };
  // A plants 3 private documents linking the source (one links it twice), plus an ownerless (legacy) document
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1,'A-PRIV-1',$4::jsonb,$5),($2,'A-PRIV-2',$4::jsonb,$5),($3,'A-PRIV-3',$6::jsonb,$5)`,
    [`documents/tk-${uuid()}.md`, `documents/tk-${uuid()}.md`, `documents/tk-${uuid()}.md`, link, A, JSON.stringify([...JSON.parse(link), ...JSON.parse(link)])]);
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links) VALUES ($1, 'ownerless', $2::jsonb)`, [`documents/tk-${uuid()}.md`, link]);
  const after = { A: await count(A), B: await count(Bu), ADM: await count(ADM), DEF: await count() };
  console.log("rwr-picker T1", JSON.stringify({ before, after }));
  assertEquals(after.A, 3, "A counts its own 3 documents (distinct paths; a doubled link counts once)");
  assertEquals([after.B, after.ADM], [before.B, before.ADM], "B and a non-owner admin see the same count before and after A's private documents");
  assertEquals([after.B, after.ADM], [0, 0]);
  // the default (no header) identity: ownerless docs belong to the default owner elsewhere; record what it sees
  console.log("rwr-picker T1 default identity before/after", before.DEF, after.DEF);
  // under ANY metadata filter (not only the cloud one) cited_by is null for A
  for (const f of [{ share: "cloud" }, { x: "y" }]) {
    const r = await call("GET", `/search?q=${encodeURIComponent(`tkcite ${run}`)}&kinds=source&metadata_filter=${encodeURIComponent(JSON.stringify(f))}`, undefined, { as: A });
    assert(r.json.results.every((h: any) => h.cited_by === null), `cited_by under ${JSON.stringify(f)}: ${JSON.stringify(r.json.results.map((h: any) => h.cited_by))}`);
  }
  // a link stored with an upper-case uuid (correctness probe, not privacy)
  const C = `tk-c-${run}`;
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, 'c1', $2::jsonb, $3)`,
    [`documents/tk-${uuid()}.md`, JSON.stringify([{ kind: "source", id: src.toUpperCase(), pin: null }]), C]);
  console.log("rwr-picker T1 upper-case link counted for its owner:", await count(C));
  // response headers of the search: is a private-bearing answer marked no-store?
  const raw = await front!.request(`${B}/search?q=${encodeURIComponent(`tkcite ${run}`)}`, { headers: { "X-Test-Sub": A } });
  assertEquals(raw.headers.get("cache-control"), "no-store, private");
  await raw.text();
});

t("rwr-picker T2 held source of A: B naming A's refinery gets no hit, no date, no count change; A gets it with a date only", async () => {
  const run = uuid().slice(0, 8);
  const A = `tk-ha-${run}`, Bu = `tk-hb-${run}`;
  const idea = uuid();
  await sql(`INSERT INTO public.ideas (id, title, owner_sub) VALUES ($1, $2, $3)`, [idea, `tk idea ${run}`, A]);
  const held = uuid();
  await sql(`INSERT INTO public.held_sources (id, refinery_id, title, content, metadata) VALUES ($1, $2, $3, 'x', $4::jsonb)`,
    [held, idea, `HELDSECRET ${run} note`, JSON.stringify({ author: "A-AUTHOR-SECRET", credibility: { score: 0.9 }, share: "cloud" })]);
  const q = encodeURIComponent(`HELDSECRET ${run}`);
  const ra = await call("GET", `/search?q=${q}&refinery_id=${idea}`, undefined, { as: A });
  const h = ra.json.results.find((x: any) => x.id === held);
  console.log("rwr-picker T2 A's held hit", JSON.stringify(h));
  assert(h && h.lifecycle === "held" && Date.parse(h.date) > 0);
  assertEquals([h.quality, h.author, h.cited_by, h.topics], [null, null, null, []]);
  assert(K.Search.safeParse(ra.json).success);
  for (const qs of [`&refinery_id=${idea}`, "", `&refinery_id=${idea}&metadata_filter=${encodeURIComponent('{"share":"cloud"}')}`]) {
    const rb = await call("GET", `/search?q=${q}${qs}`, undefined, { as: Bu });
    assertEquals([rb.status, rb.json.count, rb.json.results.length], [200, 0, 0], `B ${qs}`);
    // the route echoes the caller's OWN query, so the whole body legitimately contains it: assert on `results`
    // and on every field except the echoed `query` (a leak would show in results, count or scope)
    const rest = JSON.stringify({ ...rb.json, query: undefined });
    assert(!JSON.stringify(rb.json.results).includes("HELDSECRET") && !rest.includes("HELDSECRET") && !rest.includes("A-AUTHOR-SECRET"), rest);
  }
  // A under the cloud filter: the held source is out of scope even though its own metadata says share=cloud
  const rf = await call("GET", `/search?q=${q}&refinery_id=${idea}&metadata_filter=${encodeURIComponent('{"share":"cloud"}')}`, undefined, { as: A });
  assertEquals(rf.json.results.length, 0, JSON.stringify(rf.json.results));
});

t("rwr-picker T3 metadata_filter (cloud view): new fields carry nothing local-only (thread names, pages, local sources, doc counts)", async () => {
  const run = uuid().slice(0, 8);
  const LOC = `TKLOCAL-${run}`;
  const A = `tk-fa-${run}`;
  const th = uuid(), cl = uuid(), clLocal = uuid(), sc = uuid(), sl = uuid();
  await sql(`INSERT INTO public.threads (id, name) VALUES ($1, $2)`, [th, `${LOC} thread`]);
  await sql(`INSERT INTO public.claims (id, text, thread_id, confidence, metadata) VALUES ($1, $2, $3, 0.7, '{"share":"cloud"}'), ($4, $5, $3, 0.7, '{}')`,
    [cl, `tkfilter ${run} cloud claim`, th, clLocal, `tkfilter ${run} ${LOC} local claim`]);
  await sql(`INSERT INTO public.sources (id, url, title, content, tags, metadata) VALUES
      ($1, $2, $3, 'c', ARRAY['cloudtag'], '{"share":"cloud","author":"Cloud Author","credibility":{"score":0.7}}'::jsonb),
      ($4, $5, $6, 'c', ARRAY[$7], '{"author":"${LOC}-author","credibility":{"score":0.2}}'::jsonb)`,
    [sc, `https://example.org/tk/${sc}`, `tkfilter ${run} cloud source`, sl, `https://example.org/tk/${sl}`, `tkfilter ${run} local source`, `${LOC}-tag`]);
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links, tags) VALUES ($1, 'concept', $2, $3, '[]'::jsonb, $4::jsonb)`,
    [`tk-${run}`, `tkfilter ${run} page`, `tkfilter ${run} body`, JSON.stringify([`${LOC}-pagetag`])]); // wiki_pages.tags is jsonb (a JSON array), not text[]
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, $2, $3::jsonb, $4)`,
    [`documents/${LOC}.md`, `${LOC} doc`, JSON.stringify([{ kind: "source", id: sc, pin: null }]), A]);
  const f = encodeURIComponent(JSON.stringify({ share: "cloud" }));
  const r = await call("GET", `/search?q=tkfilter%20${run}&metadata_filter=${f}`, undefined, { as: A });
  console.log("rwr-picker T3 filtered", r.text.slice(0, 1500));
  assertEquals(r.status, 200);
  assert(K.Search.safeParse(r.json).success);
  assert(!r.text.includes(LOC), "the filtered answer carries a local-only string");
  const ids = r.json.results.map((h: any) => h.id).sort();
  assertEquals(ids, [cl, sc].sort());
  const c = r.json.results.find((h: any) => h.id === cl), s = r.json.results.find((h: any) => h.id === sc);
  assertEquals([c.topics, c.cited_by, c.author], [[], null, null]);
  assertEquals([s.topics, s.author, s.quality, s.cited_by], [["cloudtag"], "Cloud Author", 0.7, null]);
  // unfiltered, the same caller sees the thread name and its doc count (the local view), proving the filter is what hid them
  const u = await call("GET", `/search?q=tkfilter%20${run}`, undefined, { as: A });
  assert(u.text.includes(`${LOC} thread`));
  assertEquals(u.json.results.find((h: any) => h.id === sc).cited_by, 1);
  // the other filter values, as parseMetadataFilter (logic/scope.ts) defines them: an EMPTY object is no filter at all
  // (the caller's own local view, the same answer as no metadata_filter - the cloud door never sends it, it forces
  // {"share":"cloud"}); a non-object is refused (400, no results); a non-empty object is a real filter (the cloud view:
  // cited_by null and no local-only string in the new fields).
  const asked = (raw: string) => call("GET", `/search?q=tkfilter%20${run}&metadata_filter=${raw.startsWith("%") ? raw : encodeURIComponent(raw)}`, undefined, { as: A });
  const empty = await asked("{}");
  assertEquals(empty.status, 200);
  assertEquals(empty.json.results, u.json.results, "an empty filter object is no filter: the unfiltered answer");
  for (const raw of ["[]", "null"]) {
    const rr = await asked(raw);
    assertEquals(rr.status, 400, raw);
    assert(!rr.text.includes(LOC) && !("results" in (rr.json ?? {})), `a refused filter ${raw} carries no result`);
  }
  for (const raw of ["%7B%22share%22%3A%22cloud%22%2C%22x%22%3A1%7D", encodeURIComponent('{"share":"cloud"}')]) {
    const rr = await asked(raw);
    assertEquals(rr.status, 200, raw);
    for (const h of rr.json.results ?? []) {
      assertEquals(h.cited_by, null, `cited_by under filter ${raw}`);
      assert(!JSON.stringify([h.topics, h.author, h.cited_by, h.quality]).includes(LOC), `a local-only string in the new fields under filter ${raw}`);
    }
  }
});

Deno.test({ name: "close the pool", ignore, fn: async () => {
  await pool!.end();
  await legacy?.pool.end();
}, sanitizeOps: false, sanitizeResources: false });

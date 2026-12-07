// deno test src/contracts/hidden_source_reads_integration_test.ts - rw-hidden-source-reads over a REAL database.
//
// Operator decision 2026-11-30: a hidden (suppressed or cut loose) or erased source is hidden from everyone who is not an
// admin. They see its state and the reason and NOTHING else about it: no title, link, excerpt or text, on any route.
//
// SKIPPED unless CONTRACT_TEST_DB_HOST (a DISPOSABLE database) is set; contract-test/run-contract-tests.ps1 [4a3] runs it
// as ob_workbench (the workbench's own role), planting as a superuser (HS_ADMIN_USER / HS_ADMIN_PASSWORD), with DB_HOST /
// DB_USER / DB_PASSWORD naming the same role for the legacy /workbench/sources router's own pool. Never point it at a
// live database: it plants rows (and removes them again).
//
// Callers: A and B (signed-in people, not admins), an admin acting as themselves, an admin impersonating B, openbrain-mcp's
// lane (on-behalf B), a service key, an anonymous caller, and the single-user default identity (NOT an admin: it is reduced like anyone; the admin of single-user
// mode). The table-driven sweep at the end (the route inventory) seeds a suppressed, a cut-loose and an erased source with
// distinctive title, link, excerpt, body and note, calls every route of the inventory as each non-admin caller and scans the
// FULL serialized response for every distinctive string.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { Hono } from "hono";
import { poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { createContractApp } from "./app.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { chunkText } from "../util/chunk.ts";
import { identitySeam, seamDeps } from "../middleware/identity.ts";
import { sources as legacySources } from "../routes/sources.ts";
import { search as wikiSearch } from "../routes/search.ts";
import { noteRefs } from "../routes/note-refs.ts";
import { documentsRouter } from "../routes/documents.ts";
import { ensureVaultRepo, vaultCommitPath, vaultDelete, vaultWrite } from "../util/vault.ts";
import { noteHistory } from "../routes/note-history.ts";
import { grounding } from "../routes/grounding.ts";
import { placeReference } from "./repo/references.ts";
import { extractRows, listJobs } from "../intake/repo.ts";
import { hiddenSourceUrls } from "./repo/sources.ts";
import { graph as wikiGraph } from "../routes/graph.ts";

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !HOST;
const mk = (user: string, password: string) =>
  new Pool({ hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain", user, password }, 3, true);
const appPool = HOST ? mk(Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "") : null;
const adminPool = HOST ? mk(Deno.env.get("HS_ADMIN_USER") ?? Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres",
  Deno.env.get("HS_ADMIN_PASSWORD") ?? Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "") : null;
const db = appPool ? poolDb(appPool) : null;
const admin = adminPool ? poolDb(adminPool) : null;
const SERVICE_KEY = "hidden-source-service-key-0123456789";
const front = db
  ? (() => {
    const app = createContractApp({
      db, registry: new RegistryReader(db, 0), scorer: unavailableScorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
      embed: () => Promise.resolve(Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))), streamPollMs: 20, log: () => {},
      privateView: { signIn: true, defaultSub: "" },
    });
    const h = new Hono();
    const env = (k: string) => ({ WORKSPACE_SERVICE_KEYS: `hs-test=${SERVICE_KEY}`, WORKSPACE_IDENTITY_HEADER: "X-Test-Sub" } as Record<string, string>)[k];
    h.use("*", identitySeam(seamDeps(null, env)));
    // lab identities: x-test-inject sets a full identity; otherwise a named X-Test-Sub subject is a signed-in user acting as themselves
    h.use("*", async (c, next) => {
      const inj = c.req.header("x-test-inject");
      const who = c.get("identity" as never) as { kind?: string; sub: string } | undefined;
      if (inj) c.set("identity" as never, JSON.parse(inj) as never);
      else if (who?.kind === "header") c.set("identity" as never, { ...who, kind: "user", actor: who.sub } as never);
      await next();
    });
    h.route("/", app);
    h.route("/workbench/sources", legacySources);
    h.route("/workbench/search", wikiSearch);
    h.route("/workbench/graph", wikiGraph);
    h.route("/workbench/note-refs", noteRefs);
    h.route("/workbench/note-history", noteHistory);
    h.route("/workbench/grounding", grounding);
    h.route("/workbench/documents", documentsRouter({
      db, reg: new RegistryReader(db, 0), embed: () => Promise.resolve(Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))),
      chunk: chunkText, research: null, refetch: null,
    }));
    return h;
  })()
  : null;

const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });
const sql = <T = Record<string, unknown>>(text: string, args: unknown[] = []) => admin!.query<T>(text, args);
const uuid = () => crypto.randomUUID();
const R = crypto.randomUUID().replace(/-/g, "").slice(0, 10);

// ── callers ────────────────────────────────────────────────────────────────────────────────────────
const inj = (o: Record<string, unknown>) => ({ "x-test-inject": JSON.stringify(o) });
const userId = (sub: string, over: Record<string, unknown> = {}) =>
  ({ sub, actor: sub, name: sub, key: sub, kind: "user", admin: false, impersonating: null, ...over });
const SUB = { a: `hs-a-${R}`, b: `hs-b-${R}`, admin: `hs-admin-${R}` };
interface Caller { name: string; headers: Record<string, string>; admin: boolean }
const CALLERS: Caller[] = [
  { name: "A", headers: { "X-Test-Sub": SUB.a }, admin: false },
  { name: "B", headers: { "X-Test-Sub": SUB.b }, admin: false },
  { name: "admin impersonating B", headers: inj(userId(SUB.b, { admin: true, actor: SUB.admin, impersonating: { reason: "lab", since: new Date().toISOString() } })), admin: false },
  { name: "mcp lane (on-behalf B)", headers: inj({ sub: SUB.b, actor: "service:mcp", name: SUB.b, key: SUB.b, kind: "on-behalf", admin: false, impersonating: null }), admin: false },
  { name: "service key", headers: { "x-brain-key": SERVICE_KEY }, admin: false },
  { name: "anonymous", headers: inj({ sub: "anonymous:", actor: "anonymous:", name: "", key: "h-anonymous", kind: "anonymous", admin: false, impersonating: null }), admin: false },
  { name: "admin as themselves", headers: inj(userId(SUB.admin, { admin: true })), admin: true },
  { name: "single-user default identity (no sign-in; not an admin)", headers: {}, admin: false },
];
const NON_ADMINS = CALLERS.filter((c) => !c.admin);

async function ask(caller: Caller, method: string, path: string, body?: unknown) {
  const r = await front!.request(path, {
    method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...caller.headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, text, json };
}

// ── plants ─────────────────────────────────────────────────────────────────────────────────────────
const C = "/workbench/contract";
interface Planted { id: string; title: string; url: string; exc: string; body: string; reason: string; tomb?: string; note?: string }
const mkPlan = (tag: string): Planted => ({
  id: uuid(), title: `${tag}TITLE${R}`, url: `https://example.org/${tag.toLowerCase()}-${R}`, exc: `${tag}EXCERPT${R}`, body: `${tag}BODYTEXT${R}`,
  reason: `reason-${tag.toLowerCase()}-${R}`,
});
const SUP = mkPlan("HSUP"), CUT = mkPlan("HCUT"), ERA = mkPlan("HERA");
ERA.note = `HERANOTE${R}`;
const ACTIVE = mkPlan("HACT");
const CLAIM = { id: uuid(), text: `A claim grounded in the hidden sources ${R}` };
const OWNER = (id: string) => `content/source/${id}`;

async function plantSource(p: Planted) {
  const filler = "x".repeat(600);
  const content = `${p.exc} ${filler} ${p.body}`;
  await sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, $4, 'web_article', 'example.org', '{}')`,
    [p.id, p.url, p.title, content]);
  await sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, $2), ($1, 1, $3)`, [p.id, `${p.exc} ${filler}`, p.body]);
  await sql(`INSERT INTO public.source_revisions (source_id, revision, content, title) VALUES ($1, 1, $2, $3)`, [p.id, content, p.title]);
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'source', $2, $3, '[]'::jsonb)`,
    [OWNER(p.id), p.title, `${p.title} ${p.exc} ${p.body}`]);
  // (the erased source holds no claim edge: a claim edge blocks an erase)
  if (p !== ERA) await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [CLAIM.id, p.id]);
}

async function suppress(p: Planted) {
  const r = await ask(CALLERS[6], "POST", `${C}/sources/${p.id}/suppress`, { reason: p.reason });
  assertEquals(r.status, 200, r.text);
}

t("setup: plant a suppressed, a cut-loose and an erased source (title, link, excerpt, body, note) and an active one", async () => {
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag) VALUES ($1, $2, 'sourced')`, [CLAIM.id, CLAIM.text]);
  for (const p of [SUP, CUT, ERA, ACTIVE]) await plantSource(p);
  await suppress(SUP);
  await suppress(CUT);
  await sql(`UPDATE public.sources SET unlinked_at = now() WHERE id = $1`, [CUT.id]);
  await suppress(ERA);
  // (chunks are blocking connections of an erase)
  await sql(`DELETE FROM public.source_chunks WHERE source_id = $1`, [ERA.id]);
  await sql(`UPDATE public.sources SET unlinked_at = now() WHERE id = $1`, [ERA.id]);
  const e = await ask(CALLERS[6], "POST", `${C}/sources/${ERA.id}/erase`, { reason_type: "deliberate", note: ERA.note, eraser: { kind: "user", user: "operator" } });
  assertEquals(e.status, 200, e.text);
  ERA.tomb = e.json.tombstone.id;
  // an admission attempt on the erased URL makes its tombstone a reopen candidate (the cleanup list of tombstones waiting for a person)
  const att = await ask(CALLERS[6], "POST", `${C}/admission`, { url: ERA.url, path: "intake", candidate: { content: "x" } });
  assertEquals(att.status, 200, att.text);
  assertEquals(e.json.tombstone.title, ERA.title, "the admin reads the full tombstone");
  assertEquals((await sql(`SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l FROM public.sources WHERE id = $1`, [SUP.id]))[0].l, "suppressed");
  assertEquals((await sql(`SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l FROM public.sources WHERE id = $1`, [CUT.id]))[0].l, "unlinked");
  assertEquals((await sql(`SELECT 1 FROM public.sources WHERE id = $1`, [ERA.id])).length, 0, "an erased source's row is gone");
});

// every string that must never reach a non-admin
const FORBIDDEN = [SUP, CUT, ERA].flatMap((p) => [p.title, p.url, p.exc, p.body]);
const leaks = (text: string) => FORBIDDEN.filter((m) => text.includes(m));

// ── acceptance 1: the references route, the tombstone, the reader, the legacy source ───────────────────
for (const [label, p] of [["suppressed", SUP], ["cut loose", CUT]] as const) {
  t(`references/<id> of a ${label} source: a non-admin gets state and reason only; an admin keeps the full view`, async () => {
    for (const c of NON_ADMINS) {
      const r = await ask(c, "GET", `${C}/references/${p.id}`);
      assertEquals(r.status, 200, `${c.name}: ${r.text}`);
      assertEquals(leaks(r.text), [], `${c.name} reads a hidden source's title, link, excerpt or text: ${r.text}`);
      assertEquals(r.json.state, label === "suppressed" ? "suppressed" : "unlinked", c.name);
      assertEquals(r.json.state_detail, { reason: p.reason }, c.name);
      assertEquals(r.json.source, null, c.name);
    }
    for (const c of CALLERS.filter((x) => x.admin)) {
      const r = await ask(c, "GET", `${C}/references/${p.id}`);
      assertEquals(r.json.source.title, p.title, c.name);
      assertEquals(r.json.source.url, p.url, c.name);
      assert(r.json.source.excerpt.includes(p.exc), c.name);
      assertEquals(r.json.state_detail.context.title, p.title, c.name);
    }
  });
}

t("the reduced answer for a hidden source is byte-identical for every non-admin caller", async () => {
  for (const p of [SUP, CUT, ERA]) {
    const texts = new Set<string>();
    for (const c of NON_ADMINS) texts.add((await ask(c, "GET", `${C}/references/${p.id}`)).text);
    assertEquals(texts.size, 1, `the callers read different answers for ${p.id}`);
  }
});

t("erased: the tombstone read and references/<id> keep reason_type, erased_at and state; title and link are null for a non-admin", async () => {
  for (const c of NON_ADMINS) {
    const tb = await ask(c, "GET", `${C}/tombstones/${ERA.tomb}`);
    assertEquals(tb.status, 200, `${c.name}: ${tb.text}`);
    assertEquals(leaks(tb.text), [], `${c.name}: ${tb.text}`);
    assertEquals([tb.json.title, tb.json.url], [null, null], c.name);
    assertEquals(tb.json.reason_type, "deliberate", c.name);
    assert(typeof tb.json.erased_at === "string", c.name);
    const rf = await ask(c, "GET", `${C}/references/${ERA.id}`);
    assertEquals(rf.status, 200, c.name);
    assertEquals(leaks(rf.text), [], `${c.name}: ${rf.text}`);
    assertEquals(rf.json.state, "erased", c.name);
    assertEquals([rf.json.tombstone.title, rf.json.tombstone.url], [null, null], c.name);
    assertEquals(rf.json.state_detail.reason_type, "deliberate", c.name);
    assert(!("url" in rf.json.state_detail), `${c.name}: state_detail.url`);
  }
  for (const c of CALLERS.filter((x) => x.admin)) {
    const tb = await ask(c, "GET", `${C}/tombstones/${ERA.tomb}`);
    assertEquals([tb.json.title, tb.json.url], [ERA.title, ERA.url], c.name);
    const rf = await ask(c, "GET", `${C}/references/${ERA.id}`);
    assertEquals(rf.json.state_detail.url, ERA.url, c.name);
  }
});

t("GET /workbench/sources/<id> of a hidden source: the same state and reason as references, never the row", async () => {
  for (const p of [SUP, CUT]) {
    const texts = new Set<string>();
    for (const c of NON_ADMINS) {
      const r = await ask(c, "GET", `/workbench/sources/${p.id}`);
      assertEquals(r.status, 200, `${c.name}: ${r.text}`);
      assertEquals(leaks(r.text), [], `${c.name}: ${r.text}`);
      assertEquals(r.json.source, null, c.name);
      const ref = await ask(c, "GET", `${C}/references/${p.id}`);
      assertEquals([r.json.state, r.json.lifecycle, r.json.state_detail], [ref.json.state, ref.json.lifecycle, ref.json.state_detail], c.name);
      texts.add(r.text);
    }
    assertEquals(texts.size, 1, "byte-identical for every non-admin");
    for (const c of CALLERS.filter((x) => x.admin)) {
      const r = await ask(c, "GET", `/workbench/sources/${p.id}`);
      assertEquals(r.json.source.title, p.title, c.name);
      assert(String(r.json.source.content).includes(p.body), c.name);
    }
  }
});

// ── acceptance 2: no new oracle ────────────────────────────────────────────────────────────────────
t("an id that is not a source, held source or tombstone: the answer is the same 404 for a non-admin and an admin", async () => {
  const missing = uuid();
  const base = await ask(CALLERS[6], "GET", `${C}/references/${missing}`);
  assertEquals(base.status, 404);
  for (const c of NON_ADMINS) {
    const r = await ask(c, "GET", `${C}/references/${missing}`);
    assertEquals([r.status, r.text], [base.status, base.text], c.name);
    const s = await ask(c, "GET", `/workbench/sources/${missing}`);
    assertEquals(s.status, 404, c.name);
    const tb = await ask(c, "GET", `${C}/tombstones/${missing}`);
    assertEquals(tb.status, 404, c.name);
  }
});

// ── acceptance 5: active sources are untouched ─────────────────────────────────────────────────────
t("an active shared source reads identically for B, the admin and the service (reference, quality, /workbench/sources/<id>)", async () => {
  for (const path of [`${C}/references/${ACTIVE.id}`, `${C}/sources/${ACTIVE.id}/quality`, `/workbench/sources/${ACTIVE.id}`]) {
    const answers = new Map<string, string>();
    for (const c of [CALLERS[1], CALLERS[6], CALLERS[4]]) {
      const r = await ask(c, "GET", path);
      assertEquals(r.status, 200, `${c.name} ${path}: ${r.text}`);
      answers.set(c.name, r.text);
    }
    assertEquals(new Set(answers.values()).size, 1, `${path}: ${[...answers.keys()].join(", ")} differ`);
  }
  const ref = await ask(CALLERS[1], "GET", `${C}/references/${ACTIVE.id}`);
  assertEquals(ref.json.source.title, ACTIVE.title);
});

// a search answers its own query back at the top level (query: <the q it was asked>): judge everything else it says. Only that ONE
// top-level field is dropped (as cast_integration_test.ts does), never a quoted string elsewhere in the body.
// (the admission answer echoes the URL it was asked about, top level `url`: the same kind of echo)
function withoutQueryEcho(text: string, path: string): string {
  if (/\/admission$/.test(path)) {
    try {
      const b = JSON.parse(text);
      if (b && typeof b === "object" && !Array.isArray(b)) {
        delete b.url;
        return JSON.stringify(b);
      }
    } catch { /* not json */ }
    return text;
  }
  const q = decodeURIComponent((path.match(/[?&]q=([^&]*)/) ?? [, ""])[1]);
  try {
    const body = JSON.parse(text);
    if (body && typeof body === "object" && !Array.isArray(body) && body.query === q) {
      delete body.query;
      return JSON.stringify(body);
    }
  } catch { /* not json: judged whole */ }
  return text;
}

// ── acceptance 3: the route inventory, table-driven ────────────────────────────────────────────────
interface InvRoute { route: string; method?: string; path: (p: Planted) => string; body?: (p: Planted) => unknown; each?: Planted[]; once?: boolean }
const HIDDEN = [SUP, CUT, ERA];
const INVENTORY: InvRoute[] = [
  { route: "GET contract/references/:id", path: (p) => `${C}/references/${p.id}`, each: HIDDEN },
  { route: "GET contract/references/:id?version=1", path: (p) => `${C}/references/${p.id}?version=1`, each: HIDDEN },
  { route: "GET contract/tombstones/:id", path: (p) => `${C}/tombstones/${p.tomb}`, each: [ERA] },
  { route: "GET contract/chunks/:id:0/context", path: (p) => `${C}/chunks/${p.id}:0/context?window=1`, each: HIDDEN },
  { route: "GET contract/sources/:id/reader", path: (p) => `${C}/sources/${p.id}/reader`, each: HIDDEN },
  { route: "GET contract/sources/:id/quality", path: (p) => `${C}/sources/${p.id}/quality`, each: HIDDEN },
  { route: "GET contract/sources/:id/dependence", path: (p) => `${C}/sources/${p.id}/dependence`, each: HIDDEN },
  { route: "GET contract/neighbours (leaf page)", path: (p) => `${C}/neighbours?id=${encodeURIComponent(OWNER(p.id))}&depth=1`, each: HIDDEN },
  { route: "GET contract/search (title)", path: (p) => `${C}/search?q=${encodeURIComponent(p.title)}`, each: HIDDEN },
  { route: "GET contract/search (body)", path: (p) => `${C}/search?q=${encodeURIComponent(p.body)}`, each: HIDDEN },
  { route: "GET contract/search (excerpt)", path: (p) => `${C}/search?q=${encodeURIComponent(p.exc)}&kinds=source,page`, each: HIDDEN },
  { route: "GET contract/claims?source_id=", path: (p) => `${C}/claims?source_id=${p.id}`, each: HIDDEN },
  { route: "GET contract/claims (claim edges)", path: () => `${C}/claims?q=${encodeURIComponent(CLAIM.text.slice(0, 20))}`, once: true },
  { route: "GET contract/timeline?source_id=", path: (p) => `${C}/timeline?source_id=${p.id}`, each: HIDDEN },
  { route: "GET contract/trail?source_id=", path: (p) => `${C}/trail?source_id=${p.id}`, each: HIDDEN },
  { route: "GET contract/trail (unscoped)", path: () => `${C}/trail?limit=500`, once: true },
  { route: "POST contract/source-states", method: "POST", path: () => `${C}/source-states`, body: () => ({ ids: HIDDEN.map((p) => p.id) }), once: true },
  { route: "GET contract/cleanup/sources", path: () => `${C}/cleanup/sources?limit=500`, once: true },
  { route: "GET contract/cleanup/reopen-candidates", path: () => `${C}/cleanup/reopen-candidates?limit=500`, once: true },
  { route: "POST contract/admission (the erased URL)", method: "POST", path: () => `${C}/admission`, body: (p) => ({ url: p.url, path: "intake", candidate: { content: "x" } }), each: [ERA] },
  { route: "GET workbench/sources/:id", path: (p) => `/workbench/sources/${p.id}`, each: [SUP, CUT] },
  { route: "GET workbench/sources/:id/revisions", path: (p) => `/workbench/sources/${p.id}/revisions`, each: [SUP, CUT] },
  { route: "GET workbench/sources/:id/notebooks", path: (p) => `/workbench/sources/${p.id}/notebooks`, each: [SUP, CUT] },
  { route: "PATCH workbench/sources/:id", method: "PATCH", path: (p) => `/workbench/sources/${p.id}`, body: () => ({ title: "x" }), each: [SUP, CUT] },
  { route: "POST workbench/sources/:id/commit", method: "POST", path: (p) => `/workbench/sources/${p.id}/commit`, body: () => ({}), each: [SUP, CUT] },
  { route: "POST workbench/sources/:id/discard", method: "POST", path: (p) => `/workbench/sources/${p.id}/discard`, body: () => ({}), each: [SUP, CUT] },
  { route: "GET workbench/sources (the shared list)", path: () => `/workbench/sources?q=${encodeURIComponent(R)}`, once: true },
  { route: "GET workbench/search (wiki pages)", path: (p) => `/workbench/search?q=${encodeURIComponent(p.exc)}`, each: HIDDEN },
  { route: "GET workbench/graph (leaf page)", path: (p) => `/workbench/graph?slug=${encodeURIComponent(OWNER(p.id))}&depth=1`, each: HIDDEN },
];

t("the route inventory: no non-admin response of any listed route carries a hidden or erased source's title, link, excerpt, body or text", async () => {
  const hits: string[] = [];
  let calls = 0;
  for (const inv of INVENTORY) {
    for (const p of inv.once ? [SUP] : inv.each ?? HIDDEN) {
      for (const c of NON_ADMINS) {
        const r = await ask(c, inv.method ?? "GET", inv.path(p), inv.body?.(p));
        // a search answer echoes the query it was asked (as a refusal echoes its own input): that echo is not a leak
        if (/search|admission/.test(inv.route)) r.text = withoutQueryEcho(r.text, inv.path(p));
        calls++;
        assert(r.status < 500, `${inv.route} as ${c.name}: ${r.status} ${r.text.slice(0, 300)}`);
        const found = leaks(r.text);
        if (found.length) hits.push(`${inv.route} for ${p.id} as ${c.name}: ${found.join(", ")}`);
      }
    }
  }
  assert(calls > 300, `the inventory ran only ${calls} calls`);
  assertEquals(hits, [], hits.join("\n"));
});

t("the inventory has teeth: an admin reads a distinctive string on the references, tombstone, reader, search and trail routes", async () => {
  const adminCaller = CALLERS[6];
  const seen = new Map<string, boolean>();
  for (const inv of INVENTORY) {
    let any = false;
    // the admin's own writes would change the planted rows (a PATCH renames the source); the teeth are read on the reads
    if ((inv.method ?? "GET") !== "GET" && inv.route !== "POST contract/source-states" && !/admission/.test(inv.route)) {
      seen.set(inv.route, false);
      continue;
    }
    for (const p of inv.once ? [SUP] : inv.each ?? HIDDEN) {
      const r = await ask(adminCaller, inv.method ?? "GET", inv.path(p), inv.body?.(p));
      if (/search|admission/.test(inv.route)) r.text = withoutQueryEcho(r.text, inv.path(p));
      if (leaks(r.text).length) any = true;
    }
    seen.set(inv.route, any);
  }
  for (const route of ["GET contract/references/:id", "GET contract/tombstones/:id", "GET contract/sources/:id/reader", "GET contract/chunks/:id:0/context",
    "GET contract/search (title)", "GET contract/trail?source_id=", "GET contract/cleanup/sources", "GET workbench/sources/:id", "GET workbench/sources/:id/revisions",
    "GET contract/claims?source_id=", "GET workbench/search (wiki pages)", "GET contract/neighbours (leaf page)"]) {
    assertEquals(seen.get(route), true, `the admin does not read a distinctive string on ${route} - the scan would pass a reduction that removes everything`);
  }
});

t("source-states by URL: a hidden or erased source answers its state and id, its link null (the key is the URL the caller itself asked for)", async () => {
  for (const c of NON_ADMINS) {
    const r = await ask(c, "POST", `${C}/source-states`, { ids: HIDDEN.map((p) => p.id), urls: HIDDEN.map((p) => p.url) });
    assertEquals(r.status, 200, c.name);
    // judged without the by_url KEYS (the caller's own input echoed back): every value must carry no link
    const values = JSON.stringify({ by_id: r.json.by_id, by_url: Object.values(r.json.by_url) });
    assertEquals(leaks(values), [], `${c.name}: ${values}`);
    for (const p of HIDDEN) assert(r.json.by_url[p.url], `${c.name}: the state of ${p.url} is still answered`);
    for (const v of Object.values(r.json.by_url) as any[]) assertEquals(v.url, null, c.name);
  }
  const full = await ask(CALLERS[6], "POST", `${C}/source-states`, { ids: [SUP.id], urls: [] });
  assertEquals(full.json.by_id[SUP.id].url, SUP.url, "the admin reads the link");
});

// ── acceptance 4: trail and timeline ───────────────────────────────────────────────────────────────
// V6 landing fix 3 (T7 x hidden-source-reads): the trail is PER CALLER since rw-cleanup-doors-scope (operator O2/R2, 2026-12-04): a source stored
// 'suppressed' whose every blocking connection is ANOTHER user's private work reads, to that caller, as the null world's settled one - its entries'
// lifecycle (and a 'suppressed' entry's state) 'unlinked', plus ONE read-time {kind 'unlinked', state 'current', reason null} entry. That is
// decided per caller, the admin included (an admin does not read another person's private document either); the owner of the hold reads the
// stored state. So "every non-admin reads the admin's entries, only reduced" holds AFTER each side's derived view is folded back to the stored
// one. Fixture example: d0000000-...-d2 is held only by documents/links-suppressed.md, owned by 'operator' (the column default): the admin and
// A, B, ... derive it; the single-user default identity (sub 'operator') owns that hold and reads it suppressed.
async function storedLifecycles(ids: string[]): Promise<Map<string, string>> {
  const rows = await sql<{ id: string; l: string }>(
    `SELECT id::text AS id, public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l FROM public.sources WHERE id = ANY($1::uuid[])`, [ids]);
  return new Map(rows.map((r) => [r.id, r.l]));
}
// the caller's derived sources (stored 'suppressed', read 'unlinked') and its entries with that view folded back to the stored state: each such
// source's ONE synthetic 'unlinked' entry removed, its entries' lifecycle and a derived 'unlinked' state put back to 'suppressed'
function foldDerived(entries: any[], stored: Map<string, string>) {
  const derived = new Set(entries.filter((e) => e.source_id && e.lifecycle === "unlinked" && stored.get(String(e.source_id)) === "suppressed").map((e) => String(e.source_id)));
  const synthetic = new Set<string>();
  const folded = entries.flatMap((e) => {
    const id = String(e.source_id);
    if (!derived.has(id)) return [e];
    if (!synthetic.has(id) && e.kind === "unlinked" && e.state === "current" && e.reason === null) {
      synthetic.add(id);
      return [];
    }
    return [{ ...e, lifecycle: "suppressed", state: e.state === "unlinked" ? "suppressed" : e.state }];
  });
  return { derived, synthetic, folded };
}

t("trail: a hidden or erased source's entry carries no title or link for a non-admin; the entries, kinds, reasons and order are unchanged (each caller's T7-derived view folded back)", async () => {
  const full = await ask(CALLERS[6], "GET", `${C}/trail?limit=500`);
  const strip = (e: any) => ({ kind: e.kind, source_id: e.source_id, state: e.state, reason: e.reason, lifecycle: e.lifecycle, at: e.at });
  const stored = await storedLifecycles([...new Set((full.json.entries as any[]).filter((e) => e.source_id).map((e) => String(e.source_id)))]);
  const fa = foldDerived(full.json.entries, stored);
  assertEquals([...fa.synthetic].sort(), [...fa.derived].sort(), "the admin: one read-time 'unlinked' entry per derived source");
  for (const c of NON_ADMINS) {
    const r = await ask(c, "GET", `${C}/trail?limit=500`);
    assertEquals(leaks(r.text), [], c.name);
    const f = foldDerived(r.json.entries, stored);
    assertEquals([...f.synthetic].sort(), [...f.derived].sort(), `${c.name}: one read-time 'unlinked' entry per derived source`);
    assert(!f.derived.has(SUP.id), `${c.name}: a source a SHARED claim holds is never derived`);
    // the doors agree: what the trail derives is what the caller's cleanup listing reads as 'unlinked'
    const listed = new Map(((await ask(c, "GET", `${C}/cleanup/sources?limit=500`)).json.sources as any[]).map((x) => [String(x.id), x.lifecycle]));
    for (const id of f.derived) assertEquals(listed.get(id), "unlinked", `${c.name}: the cleanup listing reads derived ${id} as unlinked too`);
    assertEquals(f.folded.map(strip), fa.folded.map(strip), `${c.name}: counts, order, kinds, reasons unchanged once each side's derived view is folded back`);
    const e = r.json.entries.find((x: any) => x.source_id === SUP.id && x.kind === "suppressed");
    assertEquals(e.reason, SUP.reason, c.name);
  }
  const fullE = full.json.entries.find((x: any) => x.source_id === SUP.id && x.kind === "suppressed");
  assertEquals(fullE.context.title, SUP.title, "the admin still sees the entry in full");
  const tl = await ask(CALLERS[1], "GET", `${C}/timeline?limit=500`);
  assertEquals(leaks(tl.text), []);
  assertEquals(tl.json.events.length, (await ask(CALLERS[6], "GET", `${C}/timeline?limit=500`)).json.events.length);
});

t("claims: a hidden source's edge stays (id, type, lifecycle) without its title and link; the claim and its counts are unchanged", async () => {
  const q = `${C}/claims?q=${encodeURIComponent(CLAIM.text.slice(0, 20))}`;
  const full = (await ask(CALLERS[6], "GET", q)).json.claims.find((c: any) => c.id === CLAIM.id);
  assert(full, "the admin reads the claim");
  const mine = (await ask(CALLERS[1], "GET", q)).json.claims.find((c: any) => c.id === CLAIM.id);
  assertEquals(mine.sources.length, full.sources.length);
  assertEquals(mine.edges_by_type, full.edges_by_type);
  for (const s of mine.sources) {
    if (s.lifecycle !== "active") assertEquals([s.title, s.url], ["", null]);
  }
});

t("search: a hidden or erased source is never a hit for a non-admin (nor its leaf page); the admin finds it", async () => {
  for (const p of HIDDEN) {
    for (const c of NON_ADMINS) {
      const r = await ask(c, "GET", `${C}/search?q=${encodeURIComponent(p.title)}`);
      assertEquals(r.json.results.filter((h: any) => String(h.id).includes(p.id)), [], c.name);
    }
  }
  const a = await ask(CALLERS[6], "GET", `${C}/search?q=${encodeURIComponent(SUP.title)}`);
  const direct = await sql(`SELECT x.id, x.title, x.retraction_committed_at IS NOT NULL AS hidden FROM public.sources x WHERE x.title ILIKE $1`, [`%${SUP.title}%`]);
  assert(a.json.results.some((h: any) => h.id === SUP.id), `the admin finds the suppressed source: ${a.text.slice(0, 600)} / direct rows: ${JSON.stringify(direct)}`);
});

// ── MCP: the same HTTP routes, with openbrain-mcp's lane ───────────────────────────────────────────
t("MCP lane: contract_reference and contract_tombstone are the references and tombstones routes called with the on-behalf identity", async () => {
  const mcp = CALLERS[3];
  for (const p of HIDDEN) {
    const r = await ask(mcp, "GET", `${C}/references/${p.id}`);
    assertEquals(leaks(r.text), [], r.text);
  }
  const tb = await ask(mcp, "GET", `${C}/tombstones/${ERA.tomb}`);
  assertEquals(leaks(tb.text), [], tb.text);
  assertEquals([tb.json.title, tb.json.url], [null, null]);
});


// ── round 2 (tester attempt 1): L1 to L7, the survivors, the research run link ─────────────────────────
const Bwho = userId(SUB.b);
const Adminwho = userId(SUB.admin, { admin: true });
const registry = db ? new RegistryReader(db, 0) : (null as unknown as RegistryReader);
const HOLD = { kind: "legacy_note", ref: `notes/hs-${R}-place.md` };
const attempt = async (fn: () => Promise<unknown>) => {
  try {
    return { ok: true as const, value: await fn() };
  } catch (e) {
    return { ok: false as const, name: (e as Error).constructor.name, message: (e as Error).message };
  }
};

t("L1 GET /workbench/note-refs: an old note citing a hidden source names it by neither title nor link to a non-admin", async () => {
  const vault = Deno.env.get("WIKI_GIT_DIR") ?? "";
  assert(vault, "WIKI_GIT_DIR must name the lab's scratch vault");
  await Deno.mkdir(`${vault}/notes`, { recursive: true });
  const rel = `notes/hs-${R}.md`;
  await Deno.writeTextFile(`${vault}/${rel}`, `# a legacy note\n\nSee [[content/source/${SUP.id}|one]] and [[content/source/${CUT.id}|two]] and [[content/source/${ACTIVE.id}|three]].\n`);
  for (const c of NON_ADMINS) {
    const r = await ask(c, "GET", `/workbench/note-refs?path=${encodeURIComponent(rel)}`);
    assertEquals(r.status, 200, `${c.name}: ${r.text}`);
    assertEquals(leaks(r.text), [], `${c.name}: ${r.text}`);
    const cited = [...(r.json.cited ?? []), ...(r.json.added ?? [])];
    assertEquals(cited.length, 3, `${c.name}: the citations are still listed`);
    for (const x of cited) {
      if (x.id === ACTIVE.id) assertEquals(x.title, ACTIVE.title, c.name);
      else assertEquals([x.title, x.url, x.content_type], ["", null, null], c.name);
    }
  }
  const adm = await ask(CALLERS[6], "GET", `/workbench/note-refs?path=${encodeURIComponent(rel)}`);
  assert(adm.text.includes(SUP.title) && adm.text.includes(CUT.url), "the admin reads the hidden sources' titles and links");
});

t("L2 and L3: placing a reference on a hidden or erased source answers a non-admin exactly as a missing id (no opening text, no context around a guess)", async () => {
  const missing = uuid();
  for (const p of [SUP, CUT, ERA]) {
    for (const input of [{}, { exact: p.exc }, { exact: p.body }]) {
      const base = await attempt(() => placeReference(db!, registry, { source_id: missing, who: Bwho, holder: HOLD, ...input }));
      const got = await attempt(() => placeReference(db!, registry, { source_id: p.id, who: Bwho, holder: HOLD, ...input }));
      assertEquals(base.ok, false);
      assertEquals(got, base, `${p.id} ${JSON.stringify(input)}`);
      assertEquals(leaks(JSON.stringify(got)), []);
    }
  }
  const placed: string[] = [];
  for (const p of [SUP, CUT]) {
    const ok = await attempt(() => placeReference(db!, registry, { source_id: p.id, who: Adminwho, holder: { kind: "legacy_note", ref: `notes/hs-${R}-place-${p === SUP ? 1 : 2}.md` } }));
    assertEquals(ok.ok, true, `the admin places a reference on a hidden source: ${JSON.stringify(ok)}`);
    assert(JSON.stringify((ok as { value: unknown }).value).includes(p.exc), "the admin's record carries the quote");
    placed.push((ok as unknown as { value: { record: { id: string } } }).value.record.id);
  }
  await sql(`DELETE FROM public.reference_holders WHERE reference_id = ANY($1::uuid[])`, [placed]);
  await sql(`DELETE FROM public.reference_records WHERE id = ANY($1::uuid[])`, [placed]);
});

t("L4 POST /workbench/contract/references: a hidden source answers a guessed quote of its text or title exactly as a missing id (no 201 / 422 oracle)", async () => {
  const guess = (p: Planted | null, kind: "text-right" | "text-wrong" | "title-right" | "title-wrong") => ({
    source_id: p ? p.id : uuid(), provenance: "user",
    selectors: kind.startsWith("text")
      ? { quote: { exact: kind === "text-right" ? (p?.exc ?? "x") : "WRONGGUESS", prefix: "", suffix: "" }, position: { start: 0, end: kind === "text-right" ? (p?.exc.length ?? 1) : "WRONGGUESS".length } }
      : { quote: { exact: kind === "title-right" ? (p?.title.slice(0, 6) ?? "x") : "WRONGG", prefix: "", suffix: "" }, position: { start: 0, end: 6, field: "title" } },
  });
  for (const c of [CALLERS[0], CALLERS[1], CALLERS[2], CALLERS[7]]) {
    for (const p of [SUP, CUT]) {
      for (const kind of ["text-right", "text-wrong", "title-right", "title-wrong"] as const) {
        const miss = await ask(c, "POST", `${C}/references`, guess(null, kind));
        const hid = await ask(c, "POST", `${C}/references`, guess(p, kind));
        assertEquals([hid.status, hid.text], [miss.status, miss.text], `${c.name} ${p.id} ${kind}`);
        assertEquals(miss.status, 404, `${c.name} ${kind}: a missing id is 404`);
      }
    }
  }
  const right = await ask(CALLERS[6], "POST", `${C}/references`, guess(SUP, "text-right"));
  assertEquals(right.status, 201, `the admin's right guess: ${right.text}`);
  assertEquals((await ask(CALLERS[6], "POST", `${C}/references`, guess(SUP, "text-wrong"))).status, 422);
  await sql(`DELETE FROM public.reference_records WHERE id = $1`, [right.json.record.id]);
});

t("L5 cast share-preview: a presenter grounded in a hidden source names it to a non-admin by no title; the digest is the same for the admin", async () => {
  const mkPresenter = async (c: Caller) => {
    const v = await ask(c, "POST", `${C}/cast/voices`, { route: "local-tts", voice: "bm_george", speed: 1.1 });
    assertEquals(v.status, 201, `${c.name}: ${v.text}`);
    const pr = await ask(c, "POST", `${C}/cast/presenters`, {
      name: `hs presenter ${c.name}`, voice_id: v.json.id, grounded_in: [{ kind: "source", ref: SUP.id }, { kind: "source", ref: CUT.id }],
    });
    assertEquals(pr.status, 201, `${c.name}: ${pr.text}`);
    return pr.json.id as string;
  };
  const bp = await mkPresenter(CALLERS[1]);
  const prev = await ask(CALLERS[1], "GET", `${C}/cast/presenters/${bp}/share-preview`);
  assertEquals(prev.status, 200, prev.text);
  assertEquals(leaks(prev.text), [], prev.text);
  assertEquals(prev.json.would_share.filter((w: any) => w.detail.includes("grounded-in")).map((w: any) => w.label), ["", ""]);
  const ap = await mkPresenter(CALLERS[6]);
  const aprev = await ask(CALLERS[6], "GET", `${C}/cast/presenters/${ap}/share-preview`);
  assert(aprev.text.includes(SUP.title) && aprev.text.includes(CUT.title), "the admin reads the titles");
  const again = await ask(CALLERS[1], "GET", `${C}/cast/presenters/${bp}/share-preview`);
  assertEquals(again.json.share_digest, prev.json.share_digest, "the digest is stable");
});

t("L6 intake: the uploader of a now-hidden source reads no title, link or file name of it; an admin uploader does", async () => {
  const q = async (id: string) =>
    await sql(`INSERT INTO public.source_extraction_queue (source_id, status) VALUES ($1, 'pending') ON CONFLICT (source_id) DO UPDATE SET status = 'pending'`, [id]);
  await q(SUP.id);
  await q(CUT.id);
  await sql(`INSERT INTO public.import_jobs (status, source_id, mode, owner_sub, url, filename) VALUES ('done', $1, 'import', $2, $3, $4)`, [SUP.id, SUB.b, SUP.url, `file-${SUP.body}.pdf`]);
  await sql(`INSERT INTO public.import_jobs (status, source_id, mode, owner_sub, url, filename) VALUES ('done', $1, 'import', $2, $3, $4)`, [CUT.id, SUB.admin, CUT.url, `file-${CUT.body}.pdf`]);
  const forB = await listJobs(db!, Bwho as never, ["import", "extract"], null, 100);
  const bRows = JSON.stringify(forB);
  assert(forB.jobs.some((j) => j.kind === "extract" && j.id === SUP.id), "the uploader still sees the job and its state");
  assert(forB.jobs.some((j) => j.kind === "import"), "and the import");
  for (const m of [SUP.title, SUP.url, SUP.body, SUP.exc]) assert(!bRows.includes(m), `the uploader reads ${m}: ${bRows}`);
  const adm = await extractRows(db!, Adminwho as never, null, 100);
  assert(adm.some((j) => j.id === CUT.id && (j.detail as { title: string }).title === CUT.title), "an admin who is the uploader reads the title");
  const admJobs = JSON.stringify(await listJobs(db!, Adminwho as never, ["import"], null, 100));
  assert(admJobs.includes(CUT.url), "and the link");
  await sql(`DELETE FROM public.import_jobs WHERE source_id = ANY($1::uuid[])`, [[SUP.id, CUT.id]]);
});

t("L7 POST /workbench/sources/<id>/restore: only an admin un-hides a hidden source; anyone else is refused and it stays hidden", async () => {
  // D4 (operator 2026-12-02): the single-user default identity (sign-in off) MAY restore - it is the install's one person; it has its own test (D4 below,
  // on a source of its own, so this planted one stays hidden for the tests after this one)
  for (const c of NON_ADMINS.filter((x) => x !== CALLERS[7])) {
    const r = await ask(c, "POST", `/workbench/sources/${SUP.id}/restore`, {});
    assertEquals(r.status, 403, `${c.name}: ${r.text}`);
    assertEquals(leaks(r.text), [], c.name);
    assertEquals((await sql(`SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l FROM public.sources WHERE id = $1`, [SUP.id]))[0].l, "suppressed", c.name);
  }
  // D3 (operator 2026-12-02): a source is shared knowledge unless a user owns it, and whoever hid a SHARED source has no more authority over it than
  // anyone else: the hider is refused too (restore is an admin's)
  const OWN = mkPlan("HOWN");
  await plantSource(OWN);
  const sup = await ask(CALLERS[1], "POST", `${C}/sources/${OWN.id}/suppress`, { reason: "b hides its own" });
  assertEquals(sup.status, 200, sup.text);
  const other = await ask(CALLERS[0], "POST", `/workbench/sources/${OWN.id}/restore`, {});
  assertEquals(other.status, 403, "another person is refused");
  assertEquals(leaks(other.text).concat([OWN.title, OWN.url, OWN.exc, OWN.body].filter((m) => other.text.includes(m))), [], `the refusal names the source: ${other.text}`);
  assertEquals(other.json.source, null);
  assertEquals((await sql(`SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l FROM public.sources WHERE id = $1`, [OWN.id]))[0].l, "suppressed",
    "nothing changed: a source B hid is still hidden after A's refused restore");
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.source_trail_events WHERE source_id = $1 AND kind = 'restored'`, [OWN.id]))[0].n, 0, "no restore was recorded");
  const hider = await ask(CALLERS[1], "POST", `/workbench/sources/${OWN.id}/restore`, {});
  assertEquals(hider.status, 403, `the person who hid a shared source is refused too: ${hider.text}`);
  assertEquals((await sql(`SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l FROM public.sources WHERE id = $1`, [OWN.id]))[0].l, "suppressed", "nothing changed after the hider's refused restore");
  assertEquals((await sql(`SELECT count(*)::int AS n FROM public.source_trail_events WHERE source_id = $1 AND kind = 'restored'`, [OWN.id]))[0].n, 0, "no restore was recorded for the hider");
  // an admin restores it
  assertEquals((await ask(CALLERS[6], "POST", `/workbench/sources/${OWN.id}/restore`, {})).status, 200, "an admin restores it");
  await sql(`DELETE FROM public.claim_sources WHERE source_id = $1`, [OWN.id]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = $1`, [OWNER(OWN.id)]);
  await sql(`DELETE FROM public.sources WHERE id = $1`, [OWN.id]);
  // an admin restores (a dedicated source, so the planted ones stay hidden)
  const RES = mkPlan("HRES");
  await plantSource(RES);
  await suppress(RES);
  const adm = await ask(CALLERS[6], "POST", `/workbench/sources/${RES.id}/restore`, {});
  assertEquals(adm.status, 200, adm.text);
  assertEquals((await sql(`SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l FROM public.sources WHERE id = $1`, [RES.id]))[0].l, "active");
  await sql(`DELETE FROM public.claim_sources WHERE source_id = $1`, [RES.id]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = $1`, [OWNER(RES.id)]);
  await sql(`DELETE FROM public.sources WHERE id = $1`, [RES.id]);
});

t("reopen candidates: a tombstone waiting for a person is listed to a non-admin without its title and link; the admin reads both", async () => {
  const adm = await ask(CALLERS[6], "GET", `${C}/cleanup/reopen-candidates?limit=500`);
  assert(adm.text.includes(ERA.title) && adm.text.includes(ERA.url), `the admin reads the candidate: ${adm.text.slice(0, 400)}`);
  for (const c of NON_ADMINS) {
    const r = await ask(c, "GET", `${C}/cleanup/reopen-candidates?limit=500`);
    assertEquals(r.status, 200, c.name);
    assertEquals(leaks(r.text), [], `${c.name}: ${r.text}`);
    const mine = (r.json.candidates ?? []).find((x: any) => x.tombstone.id === ERA.tomb);
    assert(mine, `${c.name}: the candidate is still listed`);
    assertEquals([mine.tombstone.title, mine.tombstone.url], [null, null], c.name);
  }
});

t("erase and lift answers: a non-admin who erases or lifts a cut-loose source reads back no title and no link", async () => {
  const E2 = mkPlan("HER2");
  await plantSource(E2);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = $1`, [E2.id]);
  await suppress(E2);
  await sql(`DELETE FROM public.source_chunks WHERE source_id = $1`, [E2.id]);
  await sql(`UPDATE public.sources SET unlinked_at = now() WHERE id = $1`, [E2.id]);
  const e = await ask(CALLERS[1], "POST", `${C}/sources/${E2.id}/erase`, { reason_type: "deliberate", note: "n", eraser: { kind: "user", user: "b" } });
  assertEquals(e.status, 200, e.text);
  for (const m of [E2.title, E2.url, E2.exc, E2.body]) assert(!e.text.includes(m), `the erase answer names ${m}: ${e.text}`);
  assertEquals([e.json.tombstone.title, e.json.tombstone.url, e.json.tombstone.reason_type], [null, null, "deliberate"]);
  const adm = await ask(CALLERS[6], "GET", `${C}/tombstones/${e.json.tombstone.id}`);
  assertEquals([adm.json.title, adm.json.url], [E2.title, E2.url], "the stored tombstone is unchanged");
  const l = await ask(CALLERS[1], "POST", `${C}/tombstones/${e.json.tombstone.id}/lift`, { note: "x" });
  assertEquals(l.status, 200, l.text);
  for (const m of [E2.title, E2.url]) assert(!l.text.includes(m), `the lift answer names ${m}: ${l.text}`);
  assertEquals([l.json.title, l.json.url], [null, null]);
  await sql(`DELETE FROM public.source_trail_events WHERE source_id = $1`, [E2.id]);
  await sql(`DELETE FROM public.source_tombstones WHERE source_id = $1`, [E2.id]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = $1`, [OWNER(E2.id)]);
});

t("a research run's link to a hidden or erased source is found by URL (the run detail blanks exactly these)", async () => {
  const hid = await hiddenSourceUrls(db!, [SUP.url, CUT.url, ERA.url, ACTIVE.url, "https://example.org/never-seen"]);
  assertEquals([...hid].sort(), [SUP.url, CUT.url, ERA.url].sort());
});

// ── round 2, condition 2b: a document that links a hidden source ───────────────────────────────────────
t("2b a document linking a hidden source: its owner reads no source-side field of it (title, link, quote, revision numbers), nor does anyone else", async () => {
  await ensureVaultRepo();
  const lc = (x: unknown) => JSON.stringify(x).toLowerCase();
  const markers = [SUP, CUT].flatMap((p) => [p.title, p.url, p.exc, p.body]).map((m) => m.toLowerCase());
  const noMarkers = (label: string, x: unknown) => {
    const text = lc(x);
    for (const m of markers) assert(!text.includes(m), `${label} carries ${m}: ${text.slice(0, 400)}`);
  };
  const mk = async (c: Caller) => {
    const r = await ask(c, "POST", "/workbench/documents", { title: `hs doc ${c.name}`, body: `See [[source:${SUP.id}|my own words]] and [[source:${CUT.id}|more of mine]].\n` });
    assert(r.status === 201 || r.status === 207, `${c.name}: ${r.status} ${r.text}`);
    return r.json.path as string;
  };
  const B = CALLERS[1], A = CALLERS[0], ADMIN = CALLERS[6];
  const bPath = await mk(B);
  const aPath = await mk(ADMIN);
  const links = (list: any, path: string) => (list.documents.find((d: any) => d.path === path)?.outbound_links ?? []).filter((l: any) => l.kind === "source");
  // the contract's listing
  const bList = await ask(B, "GET", `${C}/documents?limit=500`);
  assertEquals(bList.status, 200, bList.text);
  const bLinks = links(bList.json, bPath);
  assertEquals(bLinks.map((l: any) => l.id).sort(), [SUP.id, CUT.id].sort(), "the document's own links are listed");
  for (const l of bLinks) assertEquals([l.pin, typeof l.reference_id], [null, "string"], `the pin of a hidden source is masked: ${JSON.stringify(l)}`);
  noMarkers("the listing", bList.json);
  // the admin's own document: the same links keep their pins (the mask is for non-admins)
  const aLinks = links((await ask(ADMIN, "GET", `${C}/documents?limit=500`)).json, aPath);
  assert(aLinks.length === 2 && aLinks.every((l: any) => typeof l.pin === "number"), `an admin's links keep their pins: ${JSON.stringify(aLinks)}`);
  // the references panel
  const panel = await ask(B, "GET", `/workbench/documents/references?path=${encodeURIComponent(bPath)}`);
  assertEquals(panel.status, 200, panel.text);
  noMarkers("the references panel", panel.json);
  for (const r of panel.json.references) assertEquals([r.title, r.pinned_revision], ["", null], JSON.stringify(r));
  for (const r of panel.json.listed) assertEquals(r.title, "", JSON.stringify(r));
  // the body-less holder list and the diff-check of the holder
  const hold = await ask(B, "GET", `${C}/holders/user_document/references?ref=${encodeURIComponent(bPath)}`);
  assertEquals(hold.status, 200, hold.text);
  noMarkers("the holder list", hold.json);
  for (const r of hold.json.references) assertEquals(r.pinned_revision, null, JSON.stringify(r));
  const diff = await ask(B, "POST", `${C}/diff-check`, { holder: { kind: "user_document", ref: bPath } });
  assertEquals(diff.status, 200, diff.text);
  noMarkers("the diff-check", diff.json);
  // an ALLOW-LIST scan of the whole result: only the ids, the state and the two fixed flags may be non-null; any other field (a revision, a chunk
  // index, a chunk id, one added later) must be null, so a field nobody thought of fails closed
  const KEEP = new Set(["reference_id", "source_id", "lifecycle", "out_of_date", "anchor", "state"]);
  assert(diff.json.results.length === 2, `both links are answered: ${diff.text}`);
  for (const r of diff.json.results) {
    for (const [k, v] of Object.entries(r)) if (!KEEP.has(k)) assertEquals(v, null, `diff-check ${k} of a hidden source: ${JSON.stringify(r)}`);
    assertEquals([r.out_of_date, r.anchor], [false, "none"], JSON.stringify(r));
  }
  const adminDiff = await ask(ADMIN, "POST", `${C}/diff-check`, { holder: { kind: "user_document", ref: aPath } });
  assert(adminDiff.json.results.every((r: any) => typeof r.pinned_revision === "number" && typeof r.current_revision === "number"), `an admin's own diff-check keeps its numbers: ${adminDiff.text}`);
  // the record behind each link, and the source's own revision count, read by the document's owner
  for (const l of bLinks) {
    const rec = await ask(B, "GET", `${C}/references/${l.reference_id}`);
    assertEquals(rec.status, 200, rec.text);
    assertEquals([rec.json.version, rec.json.requested_version, rec.json.source], [null, null, null], rec.text);
    assertEquals([rec.json.record.selectors, rec.json.record.pinned_revision, rec.json.record.chunk_idx], [null, null, null], rec.text);
    noMarkers("a reference record of a hidden source", rec.json);
  }
  for (const l of aLinks) {
    const rec = await ask(ADMIN, "GET", `${C}/references/${l.reference_id}`);
    assert(typeof rec.json.record.pinned_revision === "number" && rec.json.record.selectors, `the admin reads the record: ${rec.text}`);
  }
  // the document itself holds only what B wrote
  const file = await ask(B, "GET", `/workbench/documents/file?path=${encodeURIComponent(bPath)}`);
  noMarkers("the file", file.json);
  // a viewer who does not own the document reads nothing of it (404, the same as a missing path)
  const missing = `documents/${SUB.b}/no-such-doc-${R}.md`;
  for (const path of [`/workbench/documents/file?path=${encodeURIComponent(bPath)}`, `/workbench/documents/references?path=${encodeURIComponent(bPath)}`,
    `/workbench/documents/state?path=${encodeURIComponent(bPath)}`, `${C}/holders/user_document/references?ref=${encodeURIComponent(bPath)}`]) {
    const r = await ask(A, "GET", path);
    assert(r.status === 404 || r.status === 403, `${path} for another user: ${r.status} ${r.text}`);
    noMarkers(`a non-owner on ${path}`, r.json);
    assert(!r.text.includes(bPath) || r.status >= 400, "no document path of B is echoed on success");
    void missing;
  }
  const aDiff = await ask(A, "POST", `${C}/diff-check`, { holder: { kind: "user_document", ref: bPath } });
  assert(aDiff.status >= 400, `another user's holder diff-check is refused: ${aDiff.status} ${aDiff.text}`);
  const aList = await ask(A, "GET", `${C}/documents?limit=500`);
  assert(!aList.text.includes(bPath), "another user's listing does not name B's document");
  noMarkers("another user's listing", aList.json);
  await sql(`DELETE FROM public.reference_holders WHERE holder_ref = ANY($1::text[])`, [[bPath, aPath]]);
  await sql(`DELETE FROM public.reference_records WHERE source_id = ANY($1::uuid[]) AND id NOT IN (SELECT reference_id FROM public.reference_holders WHERE reference_id IS NOT NULL)`, [[SUP.id, CUT.id]]);
  await sql(`DELETE FROM public.user_document_listings WHERE path = ANY($1::text[])`, [[bPath, aPath]]);
});

t("D1 a hidden source's revision numbers: the reader's revision and the timeline's revision events carry none for a non-admin", async () => {
  for (const c of NON_ADMINS) {
    const rd = await ask(c, "GET", `${C}/sources/${SUP.id}/reader`);
    assertEquals([rd.status, rd.json.revision], [200, null], `${c.name}: ${rd.text}`);
    const tl = await ask(c, "GET", `${C}/timeline?source_id=${SUP.id}&limit=100`);
    const rev = tl.json.events.filter((e: any) => e.kind === "source_revision");
    assert(rev.length >= 1, `${c.name}: the revision event is still listed (count and order unchanged)`);
    for (const e of rev) assertEquals([e.ref, e.summary], [SUP.id, "revision"], `${c.name}: ${JSON.stringify(e)}`);
  }
  const adm = await ask(CALLERS[6], "GET", `${C}/timeline?source_id=${SUP.id}&limit=100`);
  assert(adm.json.events.some((e: any) => e.kind === "source_revision" && /@\d+$/.test(e.ref) && /^revision \d+ by /.test(e.summary)), `the admin reads the revision number and editor: ${adm.text}`);
  assertEquals((await ask(CALLERS[6], "GET", `${C}/sources/${SUP.id}/reader`)).json.revision, 1);
  // quality(): a hidden source's credibility figures are its own; a non-admin reads ids and state (and the reason) only - an ALLOW-LIST scan
  const QKEEP = new Set(["source_id", "lifecycle", "state", "state_detail", "corroborated_by", "contradicted_by", "history", "factors", "signals"]);
  for (const c of NON_ADMINS) {
    for (const p of [SUP, CUT]) {
      const q = await ask(c, "GET", `${C}/sources/${p.id}/quality`);
      assertEquals(q.status, 200, `${c.name}: ${q.text}`);
      for (const [k, v] of Object.entries(q.json)) {
        if (!QKEEP.has(k)) assertEquals(v, null, `${c.name}: quality ${k} of a hidden source: ${q.text}`);
        else if (Array.isArray(v)) assertEquals(v.length, 0, `${c.name}: quality ${k}: ${q.text}`);
        else if (k === "signals") assertEquals(v, {}, `${c.name}: quality signals: ${q.text}`);
      }
      assertEquals(q.json.state_detail, { reason: p.reason }, c.name);
    }
  }
  const aq = await ask(CALLERS[6], "GET", `${C}/sources/${SUP.id}/quality`);
  assert(aq.json.family !== null && aq.json.score !== null && aq.json.factors.length > 0, `an admin reads the credibility figures: ${aq.text.slice(0, 300)}`);
});

// ── round 3 (re-test 3): an idea's user sources carry no revision or corroboration of a hidden source; the one reducer ────
t("R3 an idea's refinery: a hidden user source reaches a non-admin as ids and state only (no revision, no corroboration), its dossier likewise; a hidden dossier is not copied into a seeded document", async () => {
  await ensureVaultRepo();
  const Z = mkPlan("HUSR"), G = mkPlan("HGIV"), DOS = mkPlan("HDOS");
  for (const p of [Z, G, DOS]) await plantSource(p);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [[Z.id, G.id, DOS.id]]);
  await sql(`INSERT INTO public.source_revisions (source_id, revision, content, title, edited_by) VALUES ($1, 2, 'x', $2, 'e')`, [Z.id, Z.title]);
  const idea = uuid(), idea2 = uuid();
  await sql(`INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub, dossier_source_id) VALUES ($1, 'R3 idea', 'seed me', 'researched', 1, $2, $2, $3)`, [idea, SUB.b, DOS.id]);
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'active', $3), ($1, $4, 'active', $3)`, [idea, Z.id, SUB.b, G.id]);
  // G corroborates Z, so Z's row carries givers and an amount until Z is hidden
  await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version) VALUES ($1, $2, 'weak', 0.1, 'c', 'general_theory', 'supports', 'd15 weights v1 paper p1')`, [G.id, Z.id]);
  const B = CALLERS[1];
  const row = async (c: Caller) => {
    const r = await ask(c, "GET", `${C}/ideas/${idea}`);
    assertEquals(r.status, 200, `${c.name}: ${r.text}`);
    return { r, z: (r.json.refinery.user_sources as any[]).find((u) => u.source_id === Z.id), g: (r.json.refinery.user_sources as any[]).find((u) => u.source_id === G.id) };
  };
  const before = await row(B);
  assertEquals([before.z.revision, before.z.corroboration.givers, before.z.title], [2, 1, Z.title], `the planted data is non-zero while Z is visible: ${JSON.stringify(before.z)}`);
  await suppress(Z);
  await suppress(DOS);
  const KEEP = new Set(["source_id", "refinery_id", "status", "state", "found_via", "title"]);
  for (const c of [CALLERS[1], CALLERS[2], CALLERS[3]]) {
    const { r, z, g } = await row(c);
    assert(z, `${c.name}: the row is still listed`);
    assertEquals([z.state, z.title], ["suppressed", ""], `${c.name}: ${JSON.stringify(z)}`);
    for (const [k, v] of Object.entries(z)) if (!KEEP.has(k)) assertEquals(v, null, `${c.name}: user_sources ${k} of a hidden source: ${JSON.stringify(z)}`);
    assertEquals(typeof g.revision, "number", `${c.name}: an active user source keeps its revision`);
    assertEquals(g.corroboration?.state, "scoped", c.name);
    const d = r.json.dossier;
    assertEquals([d.source_id, d.title, d.lifecycle], [DOS.id, "", "suppressed"], `${c.name}: the dossier: ${JSON.stringify(d)}`);
    for (const m of [Z.title, Z.url, Z.exc, Z.body, DOS.title, DOS.url, DOS.exc, DOS.body]) assert(!r.text.includes(m), `${c.name} reads ${m}`);
  }
  // seeding a document from the idea: the hidden dossier is a chip only, its opening text is not copied in
  const seed = await ask(B, "POST", "/workbench/documents/seed", { idea_id: idea });
  assertEquals(seed.status, 201, seed.text);
  const file = await ask(B, "GET", `/workbench/documents/file?path=${encodeURIComponent(seed.json.path)}`);
  for (const m of [DOS.title, DOS.exc, DOS.body, Z.exc]) assert(!file.text.includes(m), `the seeded document copied ${m}`);
  // the control: a visible dossier IS transcluded
  const VIS = mkPlan("HVIS");
  await plantSource(VIS);
  await sql(`INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub, dossier_source_id) VALUES ($1, 'R3 idea two', 'seed me too', 'researched', 1, $2, $2, $3)`, [idea2, SUB.b, VIS.id]);
  const seed2 = await ask(B, "POST", "/workbench/documents/seed", { idea_id: idea2 });
  assertEquals(seed2.status, 201, seed2.text);
  const file2 = await ask(B, "GET", `/workbench/documents/file?path=${encodeURIComponent(seed2.json.path)}`);
  assert(file2.text.includes(VIS.exc), `a visible dossier's opening text is copied (the control): ${file2.text.slice(0, 300)}`);
  // teardown
  await sql(`DELETE FROM public.user_document_listings WHERE path = ANY($1::text[])`, [[seed.json.path, seed2.json.path]]);
  await sql(`DELETE FROM public.reference_holders WHERE holder_ref = ANY($1::text[])`, [[seed.json.path, seed2.json.path]]);
  await sql(`DELETE FROM public.refinery_user_sources WHERE refinery_id = ANY($1::uuid[])`, [[idea, idea2]]);
  await sql(`DELETE FROM public.source_corroborations WHERE to_source_id = $1`, [Z.id]);
  await sql(`DELETE FROM public.refinery_state WHERE refinery_id = ANY($1::uuid[])`, [[idea, idea2]]).catch(() => {});
  await sql(`DELETE FROM public.ideas WHERE id = ANY($1::uuid[])`, [[idea, idea2]]).catch(() => {});
  await sql(`DELETE FROM public.reference_records WHERE source_id = ANY($1::uuid[]) AND id NOT IN (SELECT reference_id FROM public.reference_holders WHERE reference_id IS NOT NULL)`, [[DOS.id, VIS.id]]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [[Z, G, DOS, VIS].map((p) => OWNER(p.id))]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [[Z.id, G.id, DOS.id, VIS.id]]).catch(() => {});
});

// ── round 4 (re-test 4, F1): a hidden contributor lends a visible row's aggregate nothing; a hidden dossier's claims go with it ────
t("R4 aggregates: a hidden giver (suppressed or cut loose) is not counted in a visible user source's corroboration, nor listed by quality(); a hidden dossier's claims are not produced.claims", async () => {
  const V = mkPlan("AVIS"), Z = mkPlan("AZSUP"), U = mkPlan("AUCUT"), W = mkPlan("AWVIS"), DOS = mkPlan("ADOS"), VD = mkPlan("AVDOS");
  for (const p of [V, Z, U, W, DOS, VD]) await plantSource(p);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [[V.id, Z.id, U.id, W.id, DOS.id, VD.id]]);
  const idea = uuid(), idea2 = uuid(), K1 = uuid(), K2 = uuid();
  const K1T = `AKCLAIM hidden dossier ${R}`, K2T = `AKCLAIM visible dossier ${R}`;
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3), ($4, $5, 'sourced', $6)`, [K1, K1T, DOS.id, K2, K2T, VD.id]);
  await sql(`INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub, dossier_source_id) VALUES ($1, 'R4 idea', 's', 'researched', 1, $2, $2, $3), ($4, 'R4 idea two', 's', 'researched', 1, $2, $2, $5)`, [idea, SUB.b, DOS.id, idea2, VD.id]);
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'active', $3), ($1, $4, 'active', $3), ($1, $5, 'active', $3), ($1, $6, 'active', $3)`, [idea, V.id, SUB.b, Z.id, U.id, W.id]);
  for (const [g, amt] of [[Z, 0.2], [U, 0.3], [W, 0.1]] as const) {
    await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version) VALUES ($1, $2, 'weak', $3, 'c', 'general_theory', 'supports', 'd15 weights v1 paper p1')`, [g.id, V.id, amt]);
  }
  const B = CALLERS[1];
  const vRow = async (c: Caller) => {
    const r = await ask(c, "GET", `${C}/ideas/${idea}`);
    assertEquals(r.status, 200, `${c.name}: ${r.text}`);
    return { r, v: (r.json.refinery.user_sources as any[]).find((u) => u.source_id === V.id) };
  };
  const before = await vRow(B);
  assertEquals([before.v.corroboration.givers, Math.round(before.v.corroboration.amount * 100)], [3, 60], `all three givers count while visible: ${JSON.stringify(before.v)}`);
  assert(before.r.json.produced.claims.some((k: any) => k.id === K1), "the dossier's claim is produced while the dossier is visible");
  const qb = await ask(B, "GET", `${C}/sources/${V.id}/quality`);
  assertEquals((qb.json.corroborated_by as any[]).map((x) => x.source_id).sort(), [Z.id, U.id, W.id].sort(), "all three givers are listed while visible");
  await suppress(Z);
  await suppress(U);
  await sql(`UPDATE public.sources SET unlinked_at = now() WHERE id = $1`, [U.id]);
  await suppress(DOS);
  for (const c of [CALLERS[1], CALLERS[2], CALLERS[3]]) {
    const { r, v } = await vRow(c);
    assertEquals([v.corroboration.givers, Math.round(v.corroboration.amount * 100)], [1, 10], `${c.name}: only the visible giver counts: ${JSON.stringify(v)}`);
    assertEquals((r.json.produced.claims as any[]).filter((k) => k.id === K1 || k.text === K1T), [], `${c.name}: a hidden dossier's claims go with it`);
    assert(!r.text.includes(K1T), `${c.name} reads the hidden dossier's claim text`);
    const q = await ask(c, "GET", `${C}/sources/${V.id}/quality`);
    assertEquals((q.json.corroborated_by as any[]).map((x) => x.source_id), [W.id], `${c.name}: quality lists only the visible giver`);
    for (const m of [Z.title, Z.url, U.title, U.url]) assert(!q.text.includes(m) && !r.text.includes(m), `${c.name} reads ${m}`);
  }
  // the admin acting as themselves, on their OWN idea (ideas are their owner's): the full view - every giver counts, the hidden dossier's claims are produced
  const V3 = mkPlan("A3VIS"), Z3 = mkPlan("A3ZSUP"), DOS3 = mkPlan("A3DOS");
  for (const p of [V3, Z3, DOS3]) await plantSource(p);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [[V3.id, Z3.id, DOS3.id]]);
  const idea3 = uuid(), K3 = uuid();
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3)`, [K3, `A3CLAIM admin own ${R}`, DOS3.id]);
  await sql(`INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub, dossier_source_id) VALUES ($1, 'R4 admin idea', 's', 'researched', 1, $2, $2, $3)`, [idea3, SUB.admin, DOS3.id]);
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'active', $3), ($1, $4, 'active', $3)`, [idea3, V3.id, SUB.admin, Z3.id]);
  await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version) VALUES ($1, $2, 'weak', 0.2, 'c', 'general_theory', 'supports', 'd15 weights v1 paper p1')`, [Z3.id, V3.id]);
  await suppress(Z3);
  await suppress(DOS3);
  const adm = await ask(CALLERS[6], "GET", `${C}/ideas/${idea3}`);
  assertEquals(adm.status, 200, adm.text);
  const av = (adm.json.refinery.user_sources as any[]).find((u) => u.source_id === V3.id);
  assertEquals([av.corroboration.givers, Math.round(av.corroboration.amount * 100)], [1, 20], `an admin's count keeps the hidden giver: ${JSON.stringify(av)}`);
  assert((adm.json.produced.claims as any[]).some((k) => k.id === K3), "an admin's produced.claims keeps the hidden dossier's claims");
  const az = (adm.json.refinery.user_sources as any[]).find((u) => u.source_id === Z3.id);
  assertEquals(az.title, Z3.title, "an admin reads a hidden user source's title");
  // the control: a visible dossier's claims stay
  const c2 = await ask(B, "GET", `${C}/ideas/${idea2}`);
  assert((c2.json.produced.claims as any[]).some((k) => k.id === K2), "a visible dossier's claims are produced (the control)");
  await sql(`DELETE FROM public.refinery_user_sources WHERE refinery_id = ANY($1::uuid[])`, [[idea, idea2, idea3]]);
  await sql(`DELETE FROM public.source_corroborations WHERE to_source_id = ANY($1::uuid[])`, [[V.id, V3.id]]);
  await sql(`DELETE FROM public.refinery_state WHERE refinery_id = ANY($1::uuid[])`, [[idea, idea2, idea3]]).catch(() => {});
  await sql(`DELETE FROM public.ideas WHERE id = ANY($1::uuid[])`, [[idea, idea2, idea3]]).catch(() => {});
  await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [[K1, K2, K3]]).catch(() => {});
  await sql(`DELETE FROM public.reference_records WHERE source_id = ANY($1::uuid[]) AND id NOT IN (SELECT reference_id FROM public.reference_holders WHERE reference_id IS NOT NULL)`, [[DOS.id, VD.id, DOS3.id]]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [[V, Z, U, W, DOS, VD, V3, Z3, DOS3].map((p) => OWNER(p.id))]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [[V.id, Z.id, U.id, W.id, DOS.id, VD.id, V3.id, Z3.id, DOS3.id]]).catch(() => {});
});

// ── review 1, blocker: the vault leaf page of a hidden or erased source and its git history ──────────────────────
t("N1 note-history: the leaf page file of a hidden or erased source (and its past versions) is a missing note to a non-admin, in every path form and letter case", async () => {
  await ensureVaultRepo();
  const leafText = (p: Planted, v: string) => `---
title: ${p.title}
url: ${p.url}
---
${v} ${p.exc} ${p.body}
`;
  const OLD = `LEAFOLDVERSION${R}`;
  const planted: { p: Planted; rels: string[] }[] = [];
  for (const p of [SUP, CUT, ERA]) planted.push({ p, rels: [`content/source/${p.id}.md`, ...(p === SUP ? [`source/${p.id}.md`] : [])] });
  for (const { p, rels } of planted) {
    for (const rel of rels) {
      await vaultWrite(rel, leafText(p, OLD));
      await vaultCommitPath(rel, `leaf ${rel} v1`);
      await vaultWrite(rel, leafText(p, "LEAFNEWVERSION"));
      await vaultCommitPath(rel, `leaf ${rel} v2`);
    }
  }
  // the control: an active source's leaf is readable
  const actRel = `content/source/${ACTIVE.id}.md`;
  await vaultWrite(actRel, leafText(ACTIVE, OLD));
  await vaultCommitPath(actRel, "leaf active");
  const missing = await ask(CALLERS[1], "GET", `/workbench/note-history?path=${encodeURIComponent(`content/source/${uuid()}.md`)}`);
  assertEquals(missing.status, 404, missing.text);
  const forms = (rel: string) => [rel, rel.replace(/[0-9a-f]{8}-.*\.md$/, (m) => m.slice(0, -3).toUpperCase() + ".md"), rel.toUpperCase().replace(/\.MD$/, ".md"), `./${rel.replace("/", "//")}`, rel.replaceAll("/", "\\"), `/${rel}`];
  for (const { p, rels } of planted) {
    for (const rel of rels) {
      for (const form of forms(rel)) {
        for (const c of NON_ADMINS) {
          const r = await ask(c, "GET", `/workbench/note-history?path=${encodeURIComponent(form)}`);
          assertEquals([r.status, r.text], [404, missing.text], `${c.name} reads the leaf of a hidden source (${form}): ${r.text.slice(0, 200)}`);
          assert(!r.text.includes(p.title) && !r.text.includes(OLD), `${c.name} reads the leaf text (${form})`);
        }
      }
      // an admin acting as themselves keeps the full view: the file and its history
      const a = await ask(CALLERS[6], "GET", `/workbench/note-history?path=${encodeURIComponent(rel)}`);
      assertEquals(a.status, 200, `the admin reads the leaf ${rel}: ${a.text.slice(0, 200)}`);
      assert(a.text.includes(p.title) && a.text.includes(OLD), "the admin reads the leaf and its history");
    }
  }
  const ok = await ask(CALLERS[1], "GET", `/workbench/note-history?path=${encodeURIComponent(actRel)}`);
  assertEquals(ok.status, 200, `an active source's leaf stays readable (the control): ${ok.text.slice(0, 200)}`);
  assert(ok.text.includes(ACTIVE.title), "the active leaf's title is served");
  for (const { rels } of planted) for (const rel of rels) await vaultDelete(rel);
  await vaultDelete(actRel);
});

// ── review 1, finding 8: the grounding backlog does not count a hidden source's queued extraction ──────────────────
t("G1 grounding: an entity's extraction backlog counts only an active source's queued extraction", async () => {
  const ent = (await sql(`INSERT INTO public.entities (entity_type, canonical_name, normalized_name) VALUES ('topic', $1, $1) RETURNING id`, [`hs-ent-${R}`]))[0].id;
  await sql(`INSERT INTO public.source_entities (source_id, entity_id) VALUES ($1, $3), ($2, $3)`, [SUP.id, ACTIVE.id, ent]);
  // (a new source is queued by the source graph's trigger already: set the status instead of inserting)
  await sql(`INSERT INTO public.source_extraction_queue (source_id, status) VALUES ($1, 'pending') ON CONFLICT (source_id) DO UPDATE SET status = 'pending'`, [SUP.id]);
  await sql(`UPDATE public.source_extraction_queue SET status = 'done' WHERE source_id = $1`, [ACTIVE.id]);
  const hidden = await ask(CALLERS[1], "GET", `/workbench/grounding/${ent}`);
  assertEquals(hidden.status, 200, hidden.text);
  assertEquals(hidden.json.extraction_backlog, 0, `a suppressed source's queued extraction is not a backlog: ${hidden.text}`);
  await sql(`INSERT INTO public.source_extraction_queue (source_id, status) VALUES ($1, 'pending') ON CONFLICT (source_id) DO UPDATE SET status = 'pending'`, [ACTIVE.id]);
  const act = await ask(CALLERS[1], "GET", `/workbench/grounding/${ent}`);
  assertEquals(act.json.extraction_backlog, 1, `an active source's queued extraction is (the control): ${act.text}`);
  await sql(`DELETE FROM public.source_extraction_queue WHERE source_id = ANY($1::uuid[])`, [[SUP.id, ACTIVE.id]]);
  await sql(`DELETE FROM public.source_entities WHERE entity_id = $1`, [ent]);
  await sql(`DELETE FROM public.entities WHERE id = $1`, [ent]);
});

// ── D1 (operator 2026-12-02): a hidden source's claims are an admin's, on every route ────────────────────────────────
t("D1 claims: the claims filed from a hidden synthesis are not listed, found, dated or quoted for a non-admin; an id that names a hidden source answers like a missing id; an admin keeps them", async () => {
  const HS = mkPlan("DHSYN"), VS = mkPlan("DVSYN");
  for (const p of [HS, VS]) await plantSource(p);
  const KH = uuid(), KV = uuid();
  const KHT = `DKCLAIM hidden synthesis ${R}`, KVT = `DKCLAIM visible synthesis ${R}`;
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3), ($4, $5, 'sourced', $6)`, [KH, KHT, HS.id, KV, KVT, VS.id]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [KH, HS.id]);
  await suppress(HS);
  const ids = (r: { json: Record<string, any> }) => (r.json.claims as any[]).map((c) => c.id);
  const q = encodeURIComponent("DKCLAIM");
  const missing = await ask(CALLERS[1], "GET", `${C}/claims?synthesis_id=${uuid()}`);
  for (const c of NON_ADMINS) {
    const list = await ask(c, "GET", `${C}/claims?q=${q}&limit=100`);
    assertEquals(list.status, 200, list.text);
    assertEquals([ids(list).includes(KH), ids(list).includes(KV)], [false, true], `${c.name}: claims list: ${list.text.slice(0, 200)}`);
    for (const sel of [`synthesis_id=${HS.id}`, `source_id=${HS.id}`]) {
      const r = await ask(c, "GET", `${C}/claims?${sel}`);
      assertEquals([r.status, r.text], [missing.status, missing.text], `${c.name}: ?${sel} answers like a missing id`);
    }
    const found = await ask(c, "GET", `${C}/search?q=${q}&kinds=claim`);
    assert(!found.text.includes(KHT) && !found.text.includes(KH), `${c.name}: search claim hit: ${found.text.slice(0, 200)}`);
    assert(found.text.includes(KV), `${c.name}: the visible synthesis's claim is still found (the control)`);
    const tl = await ask(c, "GET", `${C}/timeline?limit=500`);
    assert(!tl.text.includes(KH) && !tl.text.includes(KHT), `${c.name}: timeline claim_created`);
    assert(tl.text.includes(KV), `${c.name}: the visible claim's creation is in the timeline (the control)`);
    const dep = await ask(c, "GET", `${C}/sources/${HS.id}/dependence`);
    assertEquals(dep.status, 200, dep.text);
    assert(!dep.text.includes(KHT), `${c.name}: dependence claim_text of a hidden source`);
  }
  const adm = CALLERS[6];
  assert(ids(await ask(adm, "GET", `${C}/claims?q=${q}&limit=100`)).includes(KH), "an admin lists the hidden synthesis's claim");
  assert((await ask(adm, "GET", `${C}/claims?synthesis_id=${HS.id}`)).text.includes(KHT), "an admin selects by the hidden id");
  assert((await ask(adm, "GET", `${C}/search?q=${q}&kinds=claim`)).text.includes(KHT), "an admin finds it");
  assert((await ask(adm, "GET", `${C}/timeline?limit=500`)).text.includes(KH), "an admin sees its creation");
  assert((await ask(adm, "GET", `${C}/sources/${HS.id}/dependence`)).text.includes(KHT), "an admin reads the dependence claim text");
  await sql(`DELETE FROM public.claim_sources WHERE claim_id = ANY($1::uuid[])`, [[KH, KV]]);
  await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [[KH, KV]]);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [[HS.id, VS.id]]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [[HS, VS].map((p) => OWNER(p.id))]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [[HS.id, VS.id]]).catch(() => {});
});

// ── D1 round 7: the claims of a hidden synthesis are hidden through an ACTIVE source too ───────────────────────────────
// (attempt 6 case 3: reader and quality of an active source, and the reader of a source with a contradicts edge, quoted them)
t("D1 round 7: an active source's reader and quality, the reader of a source that contradicts such a claim, an idea's context graph and a document's hub never quote or name a hidden synthesis's claim; the admin and the control claim still read", async () => {
  const HS = mkPlan("R7HSYN"), HC = mkPlan("R7HCUT"), VS = mkPlan("R7VSYN"), V = mkPlan("R7ACTV"), W = mkPlan("R7ACTW"), X = mkPlan("R7ACTX"), Z = mkPlan("R7ACTZ");
  const WA = mkPlan("R7ACTWA"), XC = mkPlan("R7ACTXC"), XA = mkPlan("R7ACTXA"), ZA = mkPlan("R7ACTZA"); // one source per claim: a quality row names one claim per source
  const ZB = mkPlan("R7ACTZB");
  const ALL = [HS, HC, VS, V, W, WA, X, XC, XA, Z, ZA, ZB];
  for (const p of ALL) await plantSource(p);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [ALL.map((p) => p.id)]);
  const KH = uuid(), KC = uuid(), KA = uuid(), KM = uuid(), KM2 = uuid(), KB = uuid();
  const KHT = `R7KCLAIM suppressed synthesis ${R}`, KCT = `R7KCLAIM cut loose synthesis ${R}`, KAT = `R7KCLAIM active synthesis ${R}`, KMT = `R7KCLAIM mine ${R}`, KBT = `R7KCLAIM only through a hidden claim ${R}`;
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3), ($4, $5, 'sourced', $6), ($7, $8, 'sourced', $9), ($10, $11, 'sourced', $9), ($12, $13, 'sourced', $3), ($14, $15, 'sourced', $9)`,
    [KH, KHT, HS.id, KC, KCT, HC.id, KA, KAT, VS.id, KM, KMT, KM2, `R7KCLAIM own hidden ${R}`, KB, KBT]);
  const edge = (claim: string, src: string, type: string) =>
    sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, $3)`, [claim, src, type]);
  // V (active) grounds the hidden claims and the control; X, XC, XA (active) co-ground KH, KC, KA; W contradicts KH, WA contradicts KA
  for (const [k, o] of [[KH, X], [KC, XC], [KA, XA]] as const) { await edge(k, V.id, "states"); await edge(k, o.id, "states"); }
  await edge(KH, W.id, "contradicts"); await edge(KA, WA.id, "contradicts");
  // the parent-claim branch of quality(): V grounds KM, and KM contradicts KH (a claim edge), which Z (active) grounds; likewise KA via Z
  await edge(KM, V.id, "states"); await edge(KH, Z.id, "states"); await edge(KA, ZA.id, "states");
  await sql(`INSERT INTO public.claim_sources (claim_id, parent_claim_id, edge_type) VALUES ($1, $2, 'contradicts'), ($1, $3, 'contradicts')`, [KM, KH, KA]);
  // V grounds KM2 (filed from the suppressed synthesis), KM2 contradicts KB, which ZB (active) grounds: no row for a non-admin (the own-claim guard)
  await edge(KM2, V.id, "states"); await edge(KB, ZB.id, "states");
  await sql(`INSERT INTO public.claim_sources (claim_id, parent_claim_id, edge_type) VALUES ($1, $2, 'contradicts')`, [KM2, KB]);
  await suppress(HS); await suppress(HC);
  await sql(`UPDATE public.sources SET unlinked_at = now() WHERE id = $1`, [HC.id]);
  const hidden = [[KH, KHT], [KC, KCT]] as const;
  const scan = (name: string, text: string) => {
    const low = text.toLowerCase();
    for (const [id, tx] of hidden) {
      assert(!low.includes(tx.toLowerCase()), `${name}: reads the text of ${tx}`);
      assert(!low.includes(id.toLowerCase()) && !text.includes(id.toUpperCase()), `${name}: names the claim ${id}`);
    }
  };
  for (const c of NON_ADMINS) {
    const rv = await ask(c, "GET", `${C}/sources/${V.id}/reader`);
    assertEquals(rv.status, 200, `${c.name}: ${rv.text}`);
    scan(`${c.name} reader of V`, rv.text);
    assert(rv.text.includes(KAT) && rv.text.includes(KMT), `${c.name}: the control claims of V are still in its reader: ${rv.text.slice(0, 300)}`);
    const rw = await ask(c, "GET", `${C}/sources/${W.id}/reader`);
    assertEquals(rw.status, 200, `${c.name}: ${rw.text}`);
    scan(`${c.name} reader of W (contradicts edge)`, rw.text);
    const rwa = await ask(c, "GET", `${C}/sources/${WA.id}/reader`);
    assert(rwa.text.includes(KAT), `${c.name}: the control claim WA contradicts is in its reader: ${rwa.text.slice(0, 300)}`);
    const q = await ask(c, "GET", `${C}/sources/${V.id}/quality`);
    assertEquals(q.status, 200, `${c.name}: ${q.text}`);
    scan(`${c.name} quality of V`, q.text);
    assert(!q.text.includes(KBT) && !(q.json.contradicted_by as any[]).some((x) => x.source_id === ZB.id), `${c.name}: quality names a source through a hidden claim of V's own: ${q.text.slice(0, 300)}`);
    const claimsOf = (list: any[]) => list.map((x) => x.claim);
    assert(claimsOf(q.json.corroborated_by).includes(KAT), `${c.name}: quality co-grounds keeps the control claim: ${q.text.slice(0, 400)}`);
    assert(claimsOf(q.json.contradicted_by).includes(KAT), `${c.name}: quality contradicted_by keeps the control claim: ${q.text.slice(0, 400)}`);
  }
  // the admin reads them all (the full view)
  const adm = CALLERS[6];
  const arv = await ask(adm, "GET", `${C}/sources/${V.id}/reader`);
  assert(arv.text.includes(KHT) && arv.text.includes(KCT) && arv.text.includes(KAT), `the admin reads V's reader in full: ${arv.text.slice(0, 300)}`);
  assert((await ask(adm, "GET", `${C}/sources/${W.id}/reader`)).text.includes(KHT), "the admin reads the claim W contradicts");
  const aq = await ask(adm, "GET", `${C}/sources/${V.id}/quality`);
  assert(aq.text.includes(KHT) && aq.text.includes(KCT), `the admin reads quality co-grounds: ${aq.text.slice(0, 400)}`);
  assert((aq.json.contradicted_by as any[]).some((x) => x.claim === KHT), "the admin reads quality contradicted_by (a source contradicts the claim)");
  assert((aq.json.contradicted_by as any[]).some((x) => x.source_id === Z.id && x.claim === KHT), "the admin reads quality contradicted_by (the parent-claim branch)");
  assert((aq.json.contradicted_by as any[]).some((x) => x.source_id === ZB.id && x.claim === KBT), "the admin reads the row through V's own hidden claim");
  // an idea's context graph (the idea's own reader): V is a user source; its hidden-synthesis claims are not nodes
  const idea = uuid(), idea2 = uuid();
  await sql(`INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub, dossier_source_id) VALUES ($1, 'R7 idea', 's', 'researched', 1, $2, $2, $3), ($4, 'R7 idea hub', 's', 'researched', 1, $2, $2, $3)`, [idea, SUB.b, VS.id, idea2]);
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'active', $3)`, [idea, V.id, SUB.b]);
  const g = await ask(CALLERS[1], "GET", `${C}/ideas/${idea}`);
  assertEquals(g.status, 200, g.text);
  scan("B idea", g.text);
  const graph = JSON.stringify(g.json.refinery?.context_graph ?? {});
  assert(graph.includes(KAT), `the control claim is in the idea's graph: ${graph.slice(0, 300)}`);
  // a document's hub: a document of B's linking W (contradicts KH) and WA (contradicts the control KA): its contested claims
  const seed = await ask(CALLERS[1], "POST", "/workbench/documents/seed", { idea_id: idea2 });
  assertEquals(seed.status, 201, seed.text);
  await sql(`UPDATE public.user_document_listings SET outbound_links = $2::jsonb WHERE path = $1`, [seed.json.path, JSON.stringify([{ kind: "source", id: W.id, pin: null }, { kind: "source", id: WA.id, pin: null }])]);
  const hub = await ask(CALLERS[1], "GET", `/workbench/documents/hub-context?path=${encodeURIComponent(seed.json.path)}`);
  assertEquals(hub.status, 200, hub.text);
  scan("B hub-context", hub.text);
  assert(hub.text.includes(KAT), `the control claim is a contested claim of the hub: ${hub.text.slice(0, 400)}`);
  // teardown
  await sql(`DELETE FROM public.user_document_listings WHERE path = $1`, [seed.json.path]);
  await sql(`DELETE FROM public.reference_holders WHERE holder_ref = $1`, [seed.json.path]);
  await sql(`DELETE FROM public.refinery_user_sources WHERE refinery_id = ANY($1::uuid[])`, [[idea, idea2]]);
  await sql(`DELETE FROM public.refinery_state WHERE refinery_id = ANY($1::uuid[])`, [[idea, idea2]]).catch(() => {});
  await sql(`DELETE FROM public.ideas WHERE id = ANY($1::uuid[])`, [[idea, idea2]]).catch(() => {});
  await sql(`DELETE FROM public.claim_sources WHERE claim_id = ANY($1::uuid[]) OR parent_claim_id = ANY($1::uuid[])`, [[KH, KC, KA, KM, KM2, KB]]);
  await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [[KH, KC, KA, KM, KM2, KB]]);
  const all = ALL;
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [all.map((p) => OWNER(p.id))]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [all.map((p) => p.id)]).catch(() => {});
});

// ── D1 round 8: the LINE an entailment corroboration was judged on is the text of a claim (source_corroborations.claim_text) ─────────
t("D1 round 8: quality() of an active source does not quote, in corroborated_by, the line of a claim filed from a hidden synthesis (any letter case or padding); the giver row stays; the admin and a control line still read", async () => {
  const HS = mkPlan("R8HSYN"), VS = mkPlan("R8VSYN"), Z = mkPlan("R8ACTZ"), G1 = mkPlan("R8ACTG1"), G2 = mkPlan("R8ACTG2"), G3 = mkPlan("R8ACTG3");
  const ALL = [HS, VS, Z, G1, G2, G3];
  for (const p of ALL) await plantSource(p);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [ALL.map((p) => p.id)]);
  const KH = uuid(), KA = uuid();
  const LH = `R8LINE hidden synthesis line ${R}`, LA = `R8LINE active synthesis line ${R}`;
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3), ($4, $5, 'sourced', $6)`, [KH, LH, HS.id, KA, LA, VS.id]);
  const cor = (g: Planted, line: string) =>
    sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version) VALUES ($1, $2, 'weak', 0.1, $3, 'general_theory', 'supports', 'd15 weights v1 paper p1')`, [g.id, Z.id, line]);
  await cor(G1, LH); await cor(G2, LA); await cor(G3, `  ${LH.toUpperCase()}  `);
  await suppress(HS);
  for (const c of NON_ADMINS) {
    const q = await ask(c, "GET", `${C}/sources/${Z.id}/quality`);
    assertEquals(q.status, 200, `${c.name}: ${q.text}`);
    assert(!q.text.toLowerCase().includes(LH.toLowerCase()), `${c.name}: quality quotes the line of a hidden synthesis's claim: ${q.text.slice(0, 400)}`);
    const rows = q.json.corroborated_by as any[];
    for (const g of [G1, G3]) {
      const row = rows.find((x) => x.source_id === g.id);
      assert(row, `${c.name}: the giver row stays (it feeds the score): ${q.text.slice(0, 300)}`);
      assertEquals(row.claim, null, `${c.name}: the line is blank`);
    }
    assertEquals(rows.find((x) => x.source_id === G2.id)?.claim, LA, `${c.name}: the control line (an active synthesis's claim) is served`);
  }
  const aq = await ask(CALLERS[6], "GET", `${C}/sources/${Z.id}/quality`);
  const arows = aq.json.corroborated_by as any[];
  assertEquals([arows.find((x) => x.source_id === G1.id)?.claim, arows.find((x) => x.source_id === G2.id)?.claim], [LH, LA], "the admin reads both lines");
  await sql(`DELETE FROM public.source_corroborations WHERE to_source_id = $1`, [Z.id]);
  await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [[KH, KA]]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [ALL.map((p) => OWNER(p.id))]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [ALL.map((p) => p.id)]).catch(() => {});
});

// ── D1 round 9: the corroboration line is NOT the claim's text (entailment.ts citedLines vs claim-list.ts cleanClaimText) - keyed on provenance ──
t("D1 round 9: a corroboration whose line is a hidden synthesis's claim in any realistic shape (tab/newline, double space, bullet, plus a second sentence, NBSP, cut at 2000 chars) or that a hidden synthesis's job recorded is blank for every non-admin; the admin and a control read", async () => {
  const HS = mkPlan("R9HSYN"), HC = mkPlan("R9HCUT"), VS = mkPlan("R9VSYN"), Z = mkPlan("R9ACTZ");
  const shapes = ["f", "g", "h", "i", "j", "k", "c", "job", "ctl"];
  const G: Record<string, Planted> = Object.fromEntries(shapes.map((k) => [k, mkPlan(`R9G${k.toUpperCase()}`)]));
  const ALL = [HS, HC, VS, Z, ...Object.values(G)];
  for (const p of ALL) await plantSource(p);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [ALL.map((p) => p.id)]);
  const base = `R9CLAIM hidden synthesis claim ${R}`;
  const long = `R9LONG ${R} ` + "word ".repeat(500);          // 2500 chars: stored as its first 2000
  const K: Record<string, string> = {};
  const ins: unknown[] = [];
  const rows: string[] = [];
  const addClaim = (key: string, text: string, syn: string) => { const id = uuid(); K[key] = id; ins.push(id, text, syn); rows.push(`($${ins.length - 2}, $${ins.length - 1}, 'sourced', $${ins.length})`); };
  const baseF = `${base} f`, baseG = `${base} g`, baseH = `${base} h`, baseI = `${base} i`, baseJ = `${base} j`;
  addClaim("f", baseF, HS.id); addClaim("g", baseG, HS.id); addClaim("h", baseH, HS.id); addClaim("i", baseI, HS.id); addClaim("j", baseJ, HC.id);
  addClaim("k", long.trim(), HS.id); addClaim("ctl", `R9CLAIM control active ${R}`, VS.id);
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ${rows.join(", ")}`, ins);
  // a job that persisted the suppressed synthesis HS and filed claim K.f; its corroboration line shares NO text with any claim
  const job = uuid();
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, result, caller, started_at, finished_at) VALUES ($1, 'done', 'workspace', 'r9', $2::jsonb, 'workbench', now(), now())`,
    [job, JSON.stringify({ curator: { persist: { synthesis_id: HS.id }, claims: { filed: [K.f] } } })]);
  const lines: Record<string, [string, string | null]> = {
    f: [`\t${baseF}\n`, null],
    g: [baseG.replace(" synthesis ", "  synthesis  "), null],
    h: [`- ${baseH}`, null],
    i: [`${baseI}. A second sentence the claim list cut away.`, null],
    j: [`\u00a0${baseJ}\u00a0`, null],
    k: [long.slice(0, 2000), null],
    c: [`R9 completely unrelated words ${R}`, job],       // keyed by the job alone (a line that matches no claim text)
    job: [`R9 another unrelated line ${R}`, job],
    ctl: [`R9CLAIM control active ${R}`, null],
  };
  for (const k of shapes) {
    await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version, job_id) VALUES ($1, $2, 'weak', 0.1, $3, 'general_theory', 'supports', 'd15 weights v1 paper p1', $4)`,
      [G[k].id, Z.id, lines[k][0], lines[k][1]]);
  }
  await suppress(HS); await suppress(HC);
  await sql(`UPDATE public.sources SET unlinked_at = now() WHERE id = $1`, [HC.id]);
  const secrets = [baseF, baseG, baseH, baseI, baseJ, long.slice(0, 600), "unrelated words", "another unrelated line"];
  for (const c of NON_ADMINS) {
    const q = await ask(c, "GET", `${C}/sources/${Z.id}/quality`);
    assertEquals(q.status, 200, `${c.name}: ${q.text}`);
    const rowsOut = q.json.corroborated_by as any[];
    for (const k of shapes.filter((x) => x !== "ctl")) {
      const row = rowsOut.find((x) => x.source_id === G[k].id);
      assert(row, `${c.name}: giver ${k} stays listed`);
      assertEquals(row.claim, null, `${c.name}: shape ${k} is blank: ${JSON.stringify(row.claim).slice(0, 120)}`);
    }
    assertEquals(rowsOut.find((x) => x.source_id === G.ctl.id)?.claim, lines.ctl[0], `${c.name}: the control line is served`);
    const flat = q.text.toLowerCase().replace(/\s+/g, " ");
    for (const m of secrets) assert(!flat.includes(m.toLowerCase().replace(/\s+/g, " ")), `${c.name}: quality quotes ${m.slice(0, 40)}`);
  }
  const aq = await ask(CALLERS[6], "GET", `${C}/sources/${Z.id}/quality`);
  const arows = aq.json.corroborated_by as any[];
  for (const k of shapes) assertEquals(arows.find((x) => x.source_id === G[k].id)?.claim, lines[k][0], `the admin reads line ${k}`);
  await sql(`DELETE FROM public.source_corroborations WHERE to_source_id = $1`, [Z.id]);
  await sql(`DELETE FROM public.research_jobs WHERE id = $1`, [job]);
  await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [Object.values(K)]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [ALL.map((p) => OWNER(p.id))]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [ALL.map((p) => p.id)]).catch(() => {});
});

// ── D2 (operator 2026-12-02): a hidden source's removal-time figures are an admin's, as quality() is ──────────────────
t("D2 scores: a tombstone's fingerprint and confidence, a reopen candidate's confidence and the trail's score_at_removal are not a non-admin's; an admin reads all four", async () => {
  await sql(`UPDATE public.source_tombstones SET confidence = 0.42, fingerprint = $2 WHERE id = $1`, [ERA.tomb, `dfp-${R}`]);
  const adm = CALLERS[6];
  const at = await ask(adm, "GET", `${C}/tombstones/${ERA.tomb}`);
  assertEquals([at.json.fingerprint, Math.round(at.json.confidence * 100)], [`dfp-${R}`, 42], `the admin reads the tombstone's fingerprint and confidence: ${at.text.slice(0, 300)}`);
  const ac = (await ask(adm, "GET", `${C}/cleanup/reopen-candidates?limit=500`)).json.candidates.find((x: any) => x.tombstone.id === ERA.tomb);
  assertEquals(Math.round(ac.tombstone.confidence * 100), 42, "the admin reads the candidate's confidence");
  const atr = (await ask(adm, "GET", `${C}/trail?limit=500`)).json.entries.find((x: any) => x.source_id === SUP.id && x.kind === "suppressed");
  assert(atr.context.score_at_removal !== undefined, `the admin reads the removal score: ${JSON.stringify(atr.context)}`);
  for (const c of NON_ADMINS) {
    const tb = await ask(c, "GET", `${C}/tombstones/${ERA.tomb}`);
    assertEquals([tb.json.fingerprint, tb.json.confidence], [null, null], `${c.name}: tombstone: ${tb.text.slice(0, 300)}`);
    assert(!tb.text.includes(`dfp-${R}`), c.name);
    const cand = (await ask(c, "GET", `${C}/cleanup/reopen-candidates?limit=500`)).json.candidates.find((x: any) => x.tombstone.id === ERA.tomb);
    assertEquals(cand.tombstone.confidence, null, `${c.name}: candidate confidence`);
    const tr = (await ask(c, "GET", `${C}/trail?limit=500`)).json.entries.find((x: any) => x.source_id === SUP.id && x.kind === "suppressed");
    assertEquals(tr.context.score_at_removal, undefined, `${c.name}: trail context ${JSON.stringify(tr.context)}`);
  }
});

// V7 integration (landing fix 4): the cleanup row's confidence passes TWO rules: a non-admin reads none (D2, above) and nobody reads a figure under a label
// other than the shared-claims one (rw-trail-score-shared maskHistoricConfidence). The second is visible only to the one reader who sees confidences.
t("D2 historic: an admin reads a reopen candidate's confidence under the v2 label and null under any other (maskHistoricConfidence on the cleanup row)", async () => {
  const adm = CALLERS[6];
  const cand = async () => (await ask(adm, "GET", `${C}/cleanup/reopen-candidates?limit=500`)).json.candidates.find((x: any) => x.tombstone.id === ERA.tomb);
  try {
    await sql(`UPDATE public.source_tombstones SET confidence = 0.4333, score_version = 'claim-confidence-mean-v2' WHERE id = $1`, [ERA.tomb]);
    assertEquals(Math.round((await cand()).tombstone.confidence * 10000), 4333, "under the v2 label the admin reads the figure");
    await sql(`UPDATE public.source_tombstones SET score_version = 'claim-confidence-mean-v1' WHERE id = $1`, [ERA.tomb]);
    const h = await cand();
    assert(h, "the tombstone is still a candidate (its reason does not reopen by the bar)");
    assertEquals(h.tombstone.confidence, null, "under the pre-fix label the figure reads null, for the admin too");
  } finally {
    await sql(`UPDATE public.source_tombstones SET confidence = 0.42, score_version = 'claim-confidence-mean-v2' WHERE id = $1`, [ERA.tomb]);
  }
});

// ── D4 (operator 2026-12-02): sign-in off, the single-user default may restore (the 400-A4 rule); its reads stay masked ──
t("D4 single-user: the default identity (sign-in off) restores a hidden shared source, and still reads it reduced; another user does not", async () => {
  const DEF = mkPlan("HDEF");
  await plantSource(DEF);
  await suppress(DEF);
  const def = CALLERS[7];
  const read = await ask(def, "GET", `${C}/references/${DEF.id}`);
  assertEquals(read.status, 200, read.text);
  assert(!read.text.includes(DEF.title) && !read.text.includes(DEF.url), `the default identity still reads a hidden source reduced: ${read.text.slice(0, 200)}`);
  const other = await ask(CALLERS[1], "POST", `/workbench/sources/${DEF.id}/restore`, {});
  assertEquals(other.status, 403, other.text);
  const r = await ask(def, "POST", `/workbench/sources/${DEF.id}/restore`, {});
  assertEquals(r.status, 200, `the single-user default restores: ${r.text}`);
  assertEquals((await sql(`SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l FROM public.sources WHERE id = $1`, [DEF.id]))[0].l, "active");
  await sql(`DELETE FROM public.claim_sources WHERE source_id = $1`, [DEF.id]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = $1`, [OWNER(DEF.id)]);
  await sql(`DELETE FROM public.sources WHERE id = $1`, [DEF.id]);
});

// ── C1 (V6 integration review 1; V6 landing fix 3): the ADMIN path of the composed doors through a source T7 derives ─────────────
// A source stored 'suppressed' whose only blocking connection is B's private document reads 'unlinked' (rw-cleanup-doors-scope R2) to everyone
// but B, the admin included. The admin (seesHiddenSources) reads the cleanup listing, the trail and dependence of it UNREDUCED (title, link)
// with that derived lifecycle; A and the single-user default identity read the same derived lifecycle REDUCED; B, who holds it, reads the stored
// 'suppressed' state, reduced. Over the real routes (identityOf, claimOwner and seesHiddenSources wired as production wires them).
t("C1 an admin reads the cleanup listing, trail and dependence of a T7-derived 'unlinked' source unreduced with the derived lifecycle; non-admins read it reduced; the holder reads it suppressed", async () => {
  const DU = mkPlan("HDERIV");
  const docPath = `documents/hs-b-${R}/c1-hold-${R}.md`;
  try {
    // no chunk, claim or page: B's private document is the ONLY blocking connection (planted before the suppress, so the settle leaves it suppressed)
    await sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, $4, 'web_article', 'example.org', '{}')`,
      [DU.id, DU.url, DU.title, `${DU.exc} ${DU.body}`]);
    await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, $2, $3::jsonb, $4)`,
      [docPath, `c1 hold ${R}`, JSON.stringify([{ kind: "source", id: DU.id, pin: null }]), SUB.b]);
    await suppress(DU);
    const st = (await sql<{ l: string; ul: string | null }>(`SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS l, unlinked_at AS ul FROM public.sources WHERE id = $1`, [DU.id]))[0];
    assertEquals([st.l, st.ul], ["suppressed", null], "precondition: stored suppressed, the real unlinked_at NULL");
    const marks = [DU.title, DU.url, DU.exc, DU.body];
    const leaked = (text: string) => marks.filter((m) => text.includes(m));
    const read = async (c: Caller) => {
      const list = await ask(c, "GET", `${C}/cleanup/sources?limit=500`);
      const tr = await ask(c, "GET", `${C}/trail?source_id=${DU.id}&limit=100`);
      const dep = await ask(c, "GET", `${C}/sources/${DU.id}/dependence`);
      assertEquals([list.status, tr.status, dep.status], [200, 200, 200], `${c.name}: ${list.text.slice(0, 200)} | ${tr.text.slice(0, 200)} | ${dep.text.slice(0, 200)}`);
      return { row: (list.json.sources as any[]).find((x) => x.id === DU.id), entries: tr.json.entries as any[], dep: dep.json, text: list.text + tr.text + dep.text,
        rowText: JSON.stringify((list.json.sources as any[]).find((x) => x.id === DU.id) ?? null) };
    };
    // ---- the admin: derived lifecycle, unreduced ----
    const adm = await read(CALLERS[6]);
    assert(adm.row, "the admin's listing carries the source");
    assertEquals(adm.row.lifecycle, "unlinked", `the admin's listing reads T7's derived lifecycle: ${adm.rowText}`);
    assertEquals([adm.row.title, adm.row.url], [DU.title, DU.url], "the admin's listing row is unreduced (title, link)");
    assert(adm.entries.length >= 2 && adm.entries.every((e) => e.lifecycle === "unlinked"), `the admin's trail entries carry the derived lifecycle: ${JSON.stringify(adm.entries.map((e) => [e.kind, e.lifecycle]))}`);
    assertEquals(adm.entries.filter((e) => e.kind === "unlinked" && e.reason === null && e.state === "current").length, 1, "the admin's trail: ONE read-time 'unlinked' entry");
    const sup = adm.entries.find((e) => e.kind === "suppressed");
    assertEquals([sup?.state, sup?.reason], ["unlinked", DU.reason], "the admin's 'suppressed' entry reads the derived state and the reason");
    assert(JSON.stringify(sup?.context ?? {}).includes(DU.title), `the admin's trail entry is unreduced (its context names the source): ${JSON.stringify(sup)}`);
    assertEquals(adm.dep.lifecycle, "unlinked", `the admin's dependence reads the derived lifecycle: ${JSON.stringify(adm.dep).slice(0, 300)}`);
    assert(!adm.text.includes(docPath), "the admin is not shown B's private document either");
    // ---- non-admins who do not hold it: derived lifecycle, reduced ----
    for (const c of [CALLERS[0], CALLERS[7]]) {
      const r = await read(c);
      assertEquals(leaked(r.text), [], `${c.name} reads the source's title, link or text: ${r.text.slice(0, 400)}`);
      assert(!r.text.includes(docPath), `${c.name}: B's private document`);
      assertEquals([r.row?.lifecycle, r.row?.title, r.row?.url ?? null], ["unlinked", "", null], `${c.name}: the listing row, derived and reduced: ${r.rowText}`);
      assert(r.entries.every((e) => e.lifecycle === "unlinked"), `${c.name}: trail lifecycle`);
      assertEquals(r.entries.filter((e) => e.kind === "unlinked" && e.reason === null && e.state === "current").length, 1, `${c.name}: ONE read-time 'unlinked' entry`);
      assertEquals(r.entries.map((e) => [e.kind, e.state, e.reason, e.lifecycle, e.at]), adm.entries.map((e) => [e.kind, e.state, e.reason, e.lifecycle, e.at]), `${c.name}: the admin's entries, reduced`);
      assertEquals(r.dep.lifecycle, "unlinked", `${c.name}: dependence lifecycle`);
    }
    // ---- B holds it: the stored state, reduced (B is not an admin) ----
    const b = await read(CALLERS[1]);
    assertEquals(leaked(b.text), [], `B reads the source's title, link or text: ${b.text.slice(0, 400)}`);
    assertEquals([b.row?.lifecycle, b.row?.title], ["suppressed", ""], `B's listing row: stored state, reduced: ${b.rowText}`);
    assert(b.entries.every((e) => e.lifecycle === "suppressed") && !b.entries.some((e) => e.kind === "unlinked"), `B's trail: stored, no read-time entry: ${JSON.stringify(b.entries.map((e) => [e.kind, e.lifecycle]))}`);
    assertEquals(b.dep.lifecycle, "suppressed", "B's dependence: stored");
  } finally {
    await sql(`DELETE FROM public.user_document_listings WHERE path = $1`, [docPath]);
    await sql(`DELETE FROM public.source_trail_events WHERE source_id = $1`, [DU.id]);
    await sql(`DELETE FROM public.sources WHERE id = $1`, [DU.id]);
  }
});

// ── teardown ───────────────────────────────────────────────────────────────────────────────────────
t("teardown: the planted rows are removed", async () => {
  const ids = [SUP, CUT, ERA, ACTIVE].map((p) => p.id);
  await sql(`DELETE FROM public.reference_holders WHERE holder_ref LIKE $1`, [`notes/hs-${R}%`]);
  await sql(`DELETE FROM public.reference_holder_state WHERE holder_ref LIKE $1`, [`notes/hs-${R}%`]);
  await sql(`DELETE FROM public.reference_holders WHERE reference_id IN (SELECT id FROM public.reference_records WHERE source_id = ANY($1::uuid[]))`, [ids]);
  await sql(`DELETE FROM public.reference_records WHERE source_id = ANY($1::uuid[])`, [ids]);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [ids]);
  await sql(`DELETE FROM public.claims WHERE id = $1`, [CLAIM.id]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [ids.map(OWNER)]);
  await sql(`DELETE FROM public.source_trail_events WHERE source_id = ANY($1::uuid[])`, [ids]);
  await sql(`DELETE FROM public.source_tombstones WHERE source_id = ANY($1::uuid[])`, [ids]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [ids]);
  assertNotEquals(1, 2);
});

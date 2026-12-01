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
// lane (on-behalf B), a service key, an anonymous caller, and the single-user default identity (the admin of single-user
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
  { name: "single-user default identity", headers: {}, admin: true },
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
  const r = await ask(CALLERS[7], "POST", `${C}/sources/${p.id}/suppress`, { reason: p.reason });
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
  const e = await ask(CALLERS[7], "POST", `${C}/sources/${ERA.id}/erase`, { reason_type: "deliberate", note: ERA.note, eraser: { kind: "user", user: "operator" } });
  assertEquals(e.status, 200, e.text);
  ERA.tomb = e.json.tombstone.id;
  assertEquals(e.json.tombstone.title, ERA.title, "the single-user default identity (the admin of single-user mode) reads the full tombstone");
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
t("trail: a hidden or erased source's entry carries no title or link for a non-admin; the entries, kinds, reasons and order are unchanged", async () => {
  const full = await ask(CALLERS[6], "GET", `${C}/trail?limit=500`);
  const strip = (e: any) => ({ kind: e.kind, source_id: e.source_id, state: e.state, reason: e.reason, lifecycle: e.lifecycle, at: e.at });
  for (const c of NON_ADMINS) {
    const r = await ask(c, "GET", `${C}/trail?limit=500`);
    assertEquals(leaks(r.text), [], c.name);
    assertEquals(r.json.entries.map(strip), full.json.entries.map(strip), `${c.name}: counts, order, kinds, reasons unchanged`);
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

// ── teardown ───────────────────────────────────────────────────────────────────────────────────────
t("teardown: the planted rows are removed", async () => {
  const ids = [SUP, CUT, ERA, ACTIVE].map((p) => p.id);
  await sql(`DELETE FROM public.claim_sources WHERE source_id = ANY($1::uuid[])`, [ids]);
  await sql(`DELETE FROM public.claims WHERE id = $1`, [CLAIM.id]);
  await sql(`DELETE FROM public.wiki_pages WHERE slug = ANY($1::text[])`, [ids.map(OWNER)]);
  await sql(`DELETE FROM public.source_trail_events WHERE source_id = ANY($1::uuid[])`, [ids]);
  await sql(`DELETE FROM public.source_tombstones WHERE source_id = ANY($1::uuid[])`, [ids]);
  await sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [ids]);
  assertNotEquals(1, 2);
});

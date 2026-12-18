// deno test src/contracts/ref_title_private_integration_test.ts - rw-ref-title-private over a REAL database.
//
// A source cited by a document, whose reference record has a CACHED CSL resolution (a hostile marker title), is later MOVED PRIVATE
// (the report / inlet moves delete its public.sources row; reference_records has no foreign key onto sources, so the record, its holder
// and its resolutions survive). GET /workbench/documents/references must then answer '' for that reference's title (the client shows its
// plain label), in `references` and in `listed`, to the document's owner, an admin owner too; any other caller gets 404 for the document;
// the marker is in no response body. A source still shared keeps its cached title; a retitled one keeps the P6b rule (cached CSL, else the
// pinned revision, else the current title).
//
// SKIPPED unless CONTRACT_TEST_DB_HOST (a DISPOSABLE database) is set; contract-test/run-contract-tests.ps1 [4a3] runs it (with the
// hidden-source files) as ob_workbench, planting as a superuser (HS_ADMIN_USER / HS_ADMIN_PASSWORD). It plants rows and removes them.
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


const SUB = { a: `rt-a-${R}`, b: `rt-b-${R}`, admin: `rt-admin-${R}` };
const inj = (o: Record<string, unknown>) => ({ "x-test-inject": JSON.stringify(o) });
const userId = (sub: string, over: Record<string, unknown> = {}) =>
  ({ sub, actor: sub, name: sub, key: sub, kind: "user", admin: false, impersonating: null, ...over });
interface Caller { name: string; headers: Record<string, string>; admin: boolean }
const A: Caller = { name: "A", headers: { "X-Test-Sub": SUB.a }, admin: false };
const B: Caller = { name: "B", headers: { "X-Test-Sub": SUB.b }, admin: false };
const ADMIN: Caller = { name: "admin as themselves", headers: inj(userId(SUB.admin, { admin: true })), admin: true };
const ADMIN_ON_B: Caller = { name: "admin impersonating B", headers: inj(userId(SUB.b, { admin: true, actor: SUB.admin, impersonating: { reason: "lab", since: new Date().toISOString() } })), admin: false };
const SERVICE: Caller = { name: "service key", headers: { "x-brain-key": SERVICE_KEY }, admin: false };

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

const C = "/workbench/contract";
const MARK = `PRIVATE-TITLE-XYZ-${R}`; // the hostile cached CSL title
const PANEL = (path: string) => `/workbench/documents/references?path=${encodeURIComponent(path)}`;

interface Plant { id: string; title: string; url: string }
async function plantSource(title: string): Promise<Plant> {
  const p = { id: uuid(), title, url: `https://example.org/rt-${R}-${uuid().slice(0, 8)}` };
  const content = `RTQUOTE${R} ${"x".repeat(600)} tail`;
  await sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, $4, 'web_article', 'example.org', $5::jsonb)`,
    [p.id, p.url, p.title, content, JSON.stringify({ doi: `10.1234/rt-${R}` })]); // (the identifier the cached resolution is keyed by: the panel's `listed` reads the cache only for it)
  await sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, $2)`, [p.id, content]);
  await sql(`INSERT INTO public.source_revisions (source_id, revision, content, title) VALUES ($1, 1, $2, $3)`, [p.id, content, p.title]);
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'source', $2, $3, '[]'::jsonb)`, [`content/source/${p.id}`, p.title, content]);
  return p;
}
// what the report / inlet moves do to a shared source: its row leaves public.sources (chunks, revisions cascade); the reference system
// has no foreign key onto it, so the record, the holder and the cached resolutions stay
async function movePrivate(p: Plant) {
  await sql(`DELETE FROM public.wiki_pages WHERE slug = $1`, [`content/source/${p.id}`]);
  await sql(`DELETE FROM public.sources WHERE id = $1`, [p.id]);
  assertEquals((await sql(`SELECT 1 FROM public.sources WHERE id = $1`, [p.id])).length, 0);
}
async function newDoc(c: Caller, tag: string): Promise<string> {
  await ensureVaultRepo();
  const r = await ask(c, "POST", "/workbench/documents", { title: `rt ${tag} ${c.name} ${R}`, body: "Plain text, no citation.\n" });
  assert(r.status === 201 || r.status === 207, `${c.name}: ${r.status} ${r.text}`);
  return r.json.path as string;
}
async function cite(c: Caller, path: string, p: Plant, cachedTitle: string | null) {
  const r = await ask(c, "POST", "/workbench/documents/references", { path, source_id: p.id, exact: `RTQUOTE${R}`, form: "added" });
  assertEquals(r.status, 201, r.text);
  const rec = r.json.record as { id: string; pinned_revision: number };
  if (cachedTitle !== null) {
    await sql(`INSERT INTO public.reference_resolutions (reference_id, identifier, pinned_revision, csl, via) VALUES ($1, $2, $3, $4::jsonb, 'crossref')`,
      [rec.id, `doi:10.1234/rt-${R}`, rec.pinned_revision, JSON.stringify({ type: "article", title: cachedTitle })]);
  }
  return rec.id;
}
const rowOf = (panel: { json: Record<string, any> }, refId: string) => (panel.json.references as any[]).find((x) => x.reference_id === refId);

const SHARED = { src: null as unknown as Plant, path: "", ref: "" };
const MOVED_B = { src: null as unknown as Plant, path: "", ref: "" };
const MOVED_ADMIN = { src: null as unknown as Plant, path: "", ref: "" };
const RETITLED = { src: null as unknown as Plant, path: "", ref: "" };

t("setup: B cites a shared source whose CSL is cached with the marker; another of B's sources is retitled after the pin; an admin cites one too", async () => {
  SHARED.src = await plantSource(`RTSRC-shared-${R}`);
  SHARED.path = await newDoc(B, "shared");
  SHARED.ref = await cite(B, SHARED.path, SHARED.src, MARK);
  RETITLED.src = await plantSource(`RTSRC-pinned-${R}`);
  RETITLED.path = await newDoc(B, "retitled");
  RETITLED.ref = await cite(B, RETITLED.path, RETITLED.src, null);
  await sql(`UPDATE public.sources SET title = $2 WHERE id = $1`, [RETITLED.src.id, `RTSRC-new-${R}`]);
  MOVED_B.src = await plantSource(`RTSRC-moved-b-${R}`);
  MOVED_B.path = await newDoc(B, "moved");
  MOVED_B.ref = await cite(B, MOVED_B.path, MOVED_B.src, MARK);
  MOVED_ADMIN.src = await plantSource(`RTSRC-moved-admin-${R}`);
  MOVED_ADMIN.path = await newDoc(ADMIN, "moved");
  MOVED_ADMIN.ref = await cite(ADMIN, MOVED_ADMIN.path, MOVED_ADMIN.src, MARK);
});

t("RT0 before the move: the marker IS the cached title of the shared source, in references and in listed (the base behaviour the fix keeps)", async () => {
  const p = await ask(B, "GET", PANEL(MOVED_B.path));
  assertEquals(p.status, 200, p.text);
  assertEquals(rowOf(p, MOVED_B.ref)?.title, MARK, p.text);
  assertEquals(p.json.listed.map((l: any) => l.title), [MARK], "the export prints the cached title for a source that is shared");
});

t("RT1 a source that is still shared keeps its cached title; a retitled one keeps the P6b rule (the title at the pin, not the current one)", async () => {
  const s = await ask(B, "GET", PANEL(SHARED.path));
  assertEquals(rowOf(s, SHARED.ref)?.title, MARK, s.text);
  assertEquals(s.json.listed.map((l: any) => l.title), [MARK]);
  const r = await ask(B, "GET", PANEL(RETITLED.path));
  assertEquals(rowOf(r, RETITLED.ref)?.title, RETITLED.src.title, "the pinned revision's title (cached CSL, else the pin, else current)");
  assertEquals(r.json.listed.map((l: any) => l.title), [RETITLED.src.title]);
});

t("RT2 after the source moves private: references[].title and listed[].title are not the marker for the owner, and the marker is in no body", async () => {
  await movePrivate(MOVED_B.src);
  const p = await ask(B, "GET", PANEL(MOVED_B.path));
  assertEquals(p.status, 200, p.text);
  assertEquals(rowOf(p, MOVED_B.ref)?.title, "", `references: ${p.text}`);
  for (const l of p.json.listed) assert(!String(l.title).includes(MARK) && l.title !== MOVED_B.src.title, `listed: ${JSON.stringify(l)}`);
  assert(!p.text.includes(MARK) && !p.text.includes(MOVED_B.src.title), "no marker, no private title, anywhere in the body");
  // the panel and the file agree: the reference is a source that resolves to nothing, so the list prints the plain label for it
  assertEquals(p.json.listed.map((l: any) => l.title), ["Untitled source"]);
  // the other routes that list this document's references
  const hold = await ask(B, "GET", `${C}/holders/user_document/references?ref=${encodeURIComponent(MOVED_B.path)}`);
  assert(!hold.text.includes(MARK), `the holder list: ${hold.text.slice(0, 300)}`);
});

t("RT3 the same for an ADMIN owner (the arm is not an admin's to skip), and a retitled / shared neighbour is untouched", async () => {
  await movePrivate(MOVED_ADMIN.src);
  const p = await ask(ADMIN, "GET", PANEL(MOVED_ADMIN.path));
  assertEquals(p.status, 200, p.text);
  assertEquals(rowOf(p, MOVED_ADMIN.ref)?.title, "", p.text);
  assert(!p.text.includes(MARK), "no marker for an admin owner");
  for (const l of p.json.listed) assert(!String(l.title).includes(MARK), JSON.stringify(l));
  const s = await ask(B, "GET", PANEL(SHARED.path));
  assertEquals(rowOf(s, SHARED.ref)?.title, MARK, "the shared one is untouched");
});

t("RT4 any other caller asks for that document and gets the same 404 as a made-up path: no body, no marker", async () => {
  const miss = await ask(A, "GET", PANEL(MOVED_B.path.replace(/\.md$/, "-nope.md")));
  for (const c of [A, ADMIN, SERVICE]) {
    const r = await ask(c, "GET", PANEL(MOVED_B.path));
    assert(r.status >= 400, `${c.name}: ${r.status}`);
    assert(!r.text.includes(MARK) && !r.text.includes(MOVED_B.src.title), `${c.name}: ${r.text}`);
  }
  assertEquals(miss.status, 404);
});

t("cleanup", async () => {
  for (const x of [SHARED, RETITLED, MOVED_B, MOVED_ADMIN]) {
    await sql(`DELETE FROM public.reference_holders WHERE holder_ref = $1`, [x.path]);
    await sql(`DELETE FROM public.reference_records WHERE source_id = $1`, [x.src.id]);
    await sql(`DELETE FROM public.sources WHERE id = $1`, [x.src.id]);
    await sql(`DELETE FROM public.wiki_pages WHERE slug = $1`, [`content/source/${x.src.id}`]);
  }
});

// deno test src/contracts/data_export_integration_test.ts - the data export (rwr-data-export) over a REAL workbench and database, as TWO users
// with a planted marker in EVERY catalogued kind of data. SKIPPED unless DX_TEST_BASE and CONTRACT_TEST_DB_HOST are set;
// contract-test/run-data-export-tests.ps1 runs it in its disposable lab (the real initdb chain incl. 793-init-data-export.sql, fixtures.sql, the :wt
// workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub, a vault). Never point it at a live stack.
// Environment: DX_TEST_BASE, DX_TEST_KEY, DX_TEST_SUB_HEADER (default X-Test-Sub), CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser: plants).
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { KIND_NAMES } from "../data_export/catalog.ts";
import { zipEntries } from "../export/zip_read.ts";

const BASE = (Deno.env.get("DX_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DX_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("DX_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
// E1..E16 name the acceptance statements (test-plans/rwr-data-export.md)
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });

// deno-lint-ignore no-explicit-any
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const R = rnd();
const A = `dx-a-${R}`;
const B = `dx-b-${R}`;
const C = `dx-c-${R}`;
const MA = `DX-MARK-A-${R}`; // user A's marker, planted in every kind
const MB = `DX-MARK-B-${R}`; // user B's marker, planted in every kind
const EX = "/workbench/contract/data-exports";
const SRC = "11111111-1111-4111-8111-111111111111"; // fixtures.sql: the active source
const MISSING = "00000000-0000-4000-8000-00000000dead";
const dec = new TextDecoder();

async function call(who: string, method: string, path: string, body?: unknown, raw?: string) {
  const headers: Record<string, string> = { "x-brain-key": KEY, [SUB_HEADER]: who };
  if (body !== undefined || raw !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const buf = new Uint8Array(await r.arrayBuffer());
  const text = dec.decode(buf);
  // deno-lint-ignore no-explicit-any
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text, buf, type: r.headers.get("content-type") ?? "", headers: r.headers };
}
const make = (who: string, scope = "all", format = "markdown_json") => call(who, "POST", EX, { scope, format });
async function ready(who: string, id: string, ms = 90000) {
  const end = Date.now() + ms;
  for (;;) {
    const g = await call(who, "GET", `${EX}/${id}`);
    if (g.status === 200 && (g.json.state === "ready" || g.json.state === "failed")) return g;
    if (Date.now() > end) throw new Error(`export ${id} not ready: ${g.text}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}
async function exportOf(who: string, scope = "all", format = "markdown_json") {
  const m = await make(who, scope, format);
  assertEquals(m.status, 202, m.text);
  const g = await ready(who, m.json.id);
  assertEquals(g.json.state, "ready", g.text);
  const f = await call(who, "GET", `${EX}/${m.json.id}/file`);
  assertEquals(f.status, 200);
  const files = await zipEntries(f.buf);
  return { id: m.json.id as string, job: g.json, files, text: (n: string) => dec.decode(files.get(n)!), file: f };
}

// ── the plants: a marker of A's and B's in every catalogued kind ───────────────────────────────────────────
const P: Record<string, { idea: string; doc: string; privSource: string; privClaim: string; heldSource: string; sharedSource: string; saved: string }> = {};
let planted = false;
async function plantFor(sub: string, M: string) {
  const idea = (await sql<{ id: string }>(`INSERT INTO public.ideas (title, summary, owner_sub) VALUES ($1, $2, $3) RETURNING id`, [`Idea ${M}`, `idea summary ${M}`, sub]))[0].id;
  // revisions the way the idea functions write them: the owner's private plane (private_owner, no corpus thought), which is what the read policy shows
  await sql(`INSERT INTO public.idea_revisions (idea_id, revision, summary, private_owner) VALUES ($1, 1, $2, $4), ($1, 2, $3, $4) ON CONFLICT DO NOTHING`,
    [idea, `idea summary ${M}`, `idea revision two ${M}`, sub]);
  await sql(`UPDATE public.ideas SET current_revision = 2 WHERE id = $1`, [idea]);
  const privSource = crypto.randomUUID();
  await sql(
    `INSERT INTO public.inlet_private_sources
     SELECT (jsonb_populate_record(NULL::public.inlet_private_sources, to_jsonb(s) || jsonb_build_object(
               'id', $1::uuid, 'url', $2::text, 'title', $3::text, 'content', $4::text, 'content_hash', md5($1::text),
               'content_type', 'email_body', 'inlet_owner_sub', $5::text))).*
       FROM public.sources s WHERE s.id = $6::uuid`,
    [privSource, `https://mail.example.org/${M}`, `Private mail ${M}`, `private mail body ${M}`, sub, SRC],
  );
  // a private claim in the owner's store (the way slot 570 moved them), and a report of the idea that links it
  const privClaim = crypto.randomUUID();
  await sql(`INSERT INTO public.claims (id, text) VALUES ($1, $2)`, [privClaim, `The ${M} private claim, reproduced across twelve trials.`]);
  await sql(`INSERT INTO public.inlet_private_claims SELECT (jsonb_populate_record(NULL::public.inlet_private_claims, to_jsonb(c) || jsonb_build_object('inlet_owner_sub', $2::text))).*
               FROM public.claims c WHERE c.id = $1`, [privClaim, sub]);
  await sql(`DELETE FROM public.claims WHERE id = $1`, [privClaim]);
  const rep = (await sql<{ id: string }>(
    `INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [`rk-${M}`, sub, idea, `Private report ${M}`, `private report body ${M}`]))[0].id;
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, privClaim]);
  // a held source (still private) and an admitted one (now in the shared library), both added by this person to their idea
  const heldSource = crypto.randomUUID();
  await sql(`INSERT INTO public.held_sources (id, refinery_id, url, title, content, added_by) VALUES ($1, $2, $3, $4, $5, $6)`, [heldSource, idea, `https://held.example.org/${M}`, `Held ${M}`, `held body ${M}`, sub]);
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'held', $3)`, [idea, heldSource, sub]);
  const sharedSource = (await sql<{ id: string }>(`INSERT INTO public.sources (url, title, content, content_type) VALUES ($1, $2, 'shared text', 'web_article') RETURNING id`, [`https://shared.example.org/${M}`, `Shared ${M}`]))[0].id;
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'active', $3)`, [idea, sharedSource, sub]);
  // settings, saved item (through the API: the real path), a document with three versions (through the API)
  const sv = await call(sub, "POST", "/workbench/contract/saved", { item_kind: "source", item_id: sharedSource, kind: "favourite" });
  assertEquals(sv.status, 201, sv.text);
  const d = await call(sub, "POST", "/workbench/documents", { title: `Doc ${M}`, body: `body one ${M}` });
  assertEquals(d.status, 201, d.text);
  const path = d.json.path as string;
  for (const n of [2, 3]) {
    const e = await call(sub, "PUT", `/workbench/documents/file?path=${encodeURIComponent(path)}&commit=1`, { content: `---\ntitle: "Doc ${M}"\n---\n\nbody ${n} ${M}\n` });
    assert(e.status === 200 || e.status === 207, e.text);
  }
  // a setting of this person's own: the document they keep locked (a path of theirs, so it carries their folder)
  const st = await call(sub, "PUT", "/workbench/settings/ui.locked_document", { value: path });
  assert(st.status === 200, `setting not written: ${st.status}`);
  // a notification of this person's own (an event on their idea): the idea insert's trigger posted one; and one on their document
  P[sub] = { idea, doc: path, privSource, privClaim, heldSource, sharedSource, saved: sv.json.id };
}
async function plant() {
  if (planted) return;
  await plantFor(A, MA);
  await plantFor(B, MB);
  planted = true;
}

t("E1 completeness (catalog-driven): the zip holds a file for EVERY catalogued kind, and A's marker is in each kind that holds content", async () => {
  await plant();
  const x = await exportOf(A);
  const missing = KIND_NAMES.filter((k) => !x.files.has(`${k}.json`));
  assertEquals(missing, [], `catalogued kinds with no file in the zip: ${missing.join(", ")}`);
  for (const k of ["documents", "ideas", "private_claims", "private_sources", "settings", "saved_items", "notifications"]) assert(KIND_NAMES.includes(k), k);
  const man = JSON.parse(x.text("export.json"));
  assertEquals(man.kinds.map((k: { kind: string }) => k.kind), KIND_NAMES);
  // the marker is in each content kind's own file (a collector that returned nothing would fail here)
  const inFile = (f: string) => assert(x.text(f).includes(MA), `${f} has no marker of A's`);
  for (const f of ["ideas.json", "private_claims.json", "private_sources.json", "private_reports.json", "held_sources.json"]) inFile(f);
  assert(x.text("settings.json").includes(P[A].doc), "A's setting (the locked document) is not in settings.json");
  // saved items hold a reference only: A's saved row id and the item id, never the item's words
  assert(x.text("saved_items.json").includes(P[A].saved), "A's saved row id is not in saved_items.json");
  assert(x.text("saved_items.json").includes(P[A].sharedSource), "A's saved item id is not in saved_items.json");
  assert(x.text("added_shared_sources.json").includes(MA), `added_shared_sources.json: ${x.text("added_shared_sources.json").slice(0, 300)}`);
  // documents: the file and ALL THREE versions
  const docs = JSON.parse(x.text("documents.json"));
  const mine = docs.find((d: { path: string }) => d.path === P[A].doc);
  assert(mine, "A's document is not in documents.json");
  assertEquals(mine.versions.map((v: { version: number }) => v.version), [1, 2, 3]);
  assert(x.text(`${mine.folder}/current.md`).includes(MA), "current.md has no marker");
  for (const n of [1, 2, 3]) assert(x.text(`${mine.folder}/versions/v${n}.md`).includes(MA), `version ${n} is not exported`);
  // ideas: with their revisions
  const idea = JSON.parse(x.text("ideas.json")).find((i: { id: string }) => i.id === P[A].idea);
  assert(idea, "A's idea is not in ideas.json");
  assert(idea.revisions.some((r: { summary: string }) => r.summary.includes("revision two")), `the idea's revisions: ${JSON.stringify(idea.revisions)}`);
  // private sources and held sources carry their own Markdown
  assert(x.text(`private_sources/${P[A].privSource}.md`).includes(MA), "private source file has no marker");
  assert(x.text(`held_sources/${P[A].heldSource}.md`).includes(MA), "held source file has no marker");
  // private claims: both the owner-store read and the report read give the claim, once
  const claims = JSON.parse(x.text("private_claims.json")).filter((c: { id: string }) => c.id === P[A].privClaim);
  assertEquals(claims.length, 1, "the private claim is exported once");
  // download headers
  assertEquals(x.file.type, "application/zip");
  assertEquals(x.file.headers.get("cache-control"), "private, no-store");
});

t("E2 user B's planted marker is in NO file of A's zip, nor any id of B's rows; and B's own zip has B's and none of A's", async () => {
  await plant();
  const x = await exportOf(A);
  const bIds = [P[B].idea, P[B].privSource, P[B].privClaim, P[B].heldSource, P[B].sharedSource, P[B].saved, P[B].doc, "documents/" + B];
  for (const [name, bytes] of x.files) {
    const s = dec.decode(bytes);
    assert(!s.includes(MB), `B's marker is in ${name}`);
    assert(!s.includes(B), `B's subject is in ${name}`);
    for (const id of bIds) assert(!s.includes(id), `a B id (${id}) is in ${name}`);
  }
  for (const n of x.files.keys()) assert(!n.includes(MB) && !n.includes(P[B].idea), `a B name: ${n}`);
  const y = await exportOf(B);
  let hasB = false;
  for (const [name, bytes] of y.files) {
    const s = dec.decode(bytes);
    assert(!s.includes(MA), `A's marker is in B's ${name}`);
    if (s.includes(MB)) hasB = true;
  }
  assert(hasB, "B's export holds B's marker (the plant is real)");
});

t("E3 the download link refuses another identity with the same response as a missing file; the list, the job and the totals are the owner's alone", async () => {
  await plant();
  const x = await exportOf(A);
  const mine = await call(B, "GET", `${EX}/${x.id}/file`);
  const gone = await call(B, "GET", `${EX}/${MISSING}/file`);
  assertEquals(mine.status, 404);
  assertEquals([mine.status, mine.text, mine.type], [gone.status, gone.text, gone.type]);
  const job = await call(B, "GET", `${EX}/${x.id}`);
  const nojob = await call(B, "GET", `${EX}/${MISSING}`);
  assertEquals([job.status, job.text], [nojob.status, nojob.text]);
  const junk = await call(B, "GET", `${EX}/not-an-id/file`);
  assertEquals([junk.status, junk.text], [gone.status, gone.text]);
  const lb = await call(B, "GET", EX);
  assertEquals(lb.status, 200);
  assert(!lb.text.includes(x.id), "A's export id is in B's list");
  const la = await call(A, "GET", EX);
  assert(la.json.total >= 1 && la.json.exports.some((e: { id: string }) => e.id === x.id));
  assertEquals(lb.json.total, (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_jobs WHERE owner_sub = $1`, [B]))[0].n);
  // a job row and its file row exist for A; no body in an unauthenticated call
  const nokey = await fetch(BASE + `${EX}/${x.id}/file`);
  assert(nokey.status === 401 || nokey.status === 403 || nokey.status === 404, `no key: ${nokey.status}`);
  await nokey.body?.cancel();
});

t("E4 the file expires and is then gone: past its expiry it is the same 404 as a missing file, the bytes are deleted, the job reads expired", async () => {
  await plant();
  const x = await exportOf(A, "private");
  const tm = (await sql<{ d: number }>(`SELECT round(extract(epoch FROM (expires_at - ready_at)) / 86400)::int AS d FROM public.data_export_jobs WHERE id = $1`, [x.id]))[0].d;
  assertEquals(tm, 7, "the retention is seven days by default");
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_files WHERE job_id = $1`, [x.id]))[0].n, 1);
  await sql(`UPDATE public.data_export_jobs SET expires_at = now() - interval '1 minute' WHERE id = $1`, [x.id]);
  const f = await call(A, "GET", `${EX}/${x.id}/file`);
  const gone = await call(A, "GET", `${EX}/${MISSING}/file`);
  assertEquals([f.status, f.text], [gone.status, gone.text]);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_files WHERE job_id = $1`, [x.id]))[0].n, 0, "the bytes are gone, not hidden");
  assertEquals((await call(A, "GET", `${EX}/${x.id}`)).json.state, "expired");
  const l = (await call(A, "GET", EX)).json.exports.find((e: { id: string }) => e.id === x.id);
  assertEquals([l.state, l.expires_at !== null], ["expired", true]);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_files WHERE bytes IS NOT NULL AND job_id = $1`, [x.id]))[0].n, 0);
});

t("E4b a file whose sweep has not yet run is still refused once past its expiry (the read checks the clock itself)", async () => {
  const x = await exportOf(A, "private");
  // keep the file row but move the expiry back inside one statement that the sweep cannot interleave with
  await sql(`UPDATE public.data_export_jobs SET expires_at = now() - interval '1 second' WHERE id = $1`, [x.id]);
  const f = await call(A, "GET", `${EX}/${x.id}/file`);
  assertEquals(f.status, 404);
});

t("E5 each scope produces the right subset: private has no shared kind, shared has only the shared kind, all has both; csl_json is references only", async () => {
  await plant();
  const kinds = async (scope: string) => {
    const x = await exportOf(A, scope);
    return { x, names: [...x.files.keys()].filter((n) => /^[a-z_]+\.json$/.test(n) && n !== "export.json").map((n) => n.replace(/\.json$/, "")).sort() };
  };
  const priv = await kinds("private");
  const shared = await kinds("shared");
  const all = await kinds("all");
  assertEquals(shared.names, ["added_shared_sources"]);
  assertEquals(priv.names, KIND_NAMES.filter((k) => k !== "added_shared_sources").sort());
  assertEquals(all.names, [...KIND_NAMES].sort());
  assert(shared.x.text("added_shared_sources.json").includes(MA) && !shared.x.text("export.json").includes("documents"));
  assert(!priv.x.text("held_sources.json").includes("added_shared") && !priv.names.includes("added_shared_sources"));
  assert(priv.x.text("held_sources.json").includes(MA) && !shared.x.files.has("held_sources.json"), "the held (still private) source is in private only");
  for (const x of [priv, shared, all]) for (const [n, b] of x.x.files) assert(!dec.decode(b).includes(MB), `B's marker in ${n}`);
  // csl_json: CSL items, nothing else
  const csl = await exportOf(A, "shared", "csl_json");
  assertEquals([...csl.files.keys()].sort(), ["README.txt", "export.json", "references.csl.json"]);
  const items = JSON.parse(csl.text("references.csl.json"));
  assert(items.length >= 1 && items.every((i: { id: string; type: string; title: string }) => i.id && i.type && typeof i.title === "string"));
  assert(items.some((i: { title: string }) => i.title.includes(MA)) && !JSON.stringify(items).includes(MB));
  const csl2 = await exportOf(A, "all", "csl_json");
  assertEquals([...csl2.files.keys()].some((n) => n.startsWith("documents")), false);
});

t("E6 a notification says when it is ready: the owner's bell has it, nobody else's does, and it names no content", async () => {
  await plant();
  const x = await exportOf(A, "private");
  const n = (await call(A, "GET", "/workbench/contract/notifications?limit=200")).json.notifications as { entity: string; subject: string; class: string }[];
  const mine = n.filter((e) => e.entity?.endsWith(`/exports/${x.id}`));
  assertEquals(mine.length, 1, "one 'ready' notification for this export");
  assertEquals([mine[0].class, mine[0].subject], ["informational", "Your data export is ready to download"]);
  const b = await call(B, "GET", "/workbench/contract/notifications?limit=200");
  assert(!b.text.includes(x.id), "B sees A's export notification");
});

t("E7 validation: an unknown scope or format is 422, an unknown or user-shaped field and a non-JSON body are 400, a second export while one runs is 409; none leaks anyone else's data", async () => {
  assertEquals((await make(A, "everything")).status, 422);
  assertEquals((await make(A, "all", "docx")).status, 422);
  assertEquals((await call(A, "POST", EX, { scope: "all", format: "markdown_json", owner_sub: B })).status, 400);
  assertEquals((await call(A, "POST", EX, { scope: "all", format: "markdown_json", user: B })).status, 400);
  assertEquals((await call(A, "POST", EX, undefined, "{not json")).status, 400);
  assertEquals((await call(A, "GET", `${EX}?limit=abc`)).status, 400);
  // C already has an export being made (a queued row planted): a second ask is refused, and says nothing of anyone
  await sql(`INSERT INTO public.data_export_jobs (owner_sub, scope, format, state) VALUES ($1, 'all', 'markdown_json', 'queued')`, [C]);
  const busy = await make(C);
  assertEquals(busy.status, 409);
  assert(!busy.text.includes(A) && !busy.text.includes(B));
  // A is not blocked by C's
  assertEquals((await exportOf(A, "private")).job.state, "ready");
});

t("E8 two-identity: B's lists, totals, notifications and errors carry nothing of A's per-user data, including nested fields", async () => {
  await plant();
  await exportOf(A);
  const surfaces = [await call(B, "GET", EX), await call(B, "GET", `${EX}?limit=200`), await call(B, "GET", "/workbench/contract/notifications?limit=200"),
    await call(B, "GET", `${EX}/${MISSING}`), await call(B, "GET", `${EX}/${MISSING}/file`), await make(B, "nope")];
  for (const s of surfaces) {
    for (const m of [MA, A, P[A].idea, P[A].doc, P[A].saved, P[A].privSource]) assert(!s.text.includes(m), `${m} in a surface B reads: ${s.text.slice(0, 200)}`);
  }
  // B's counts are B's own
  const b = await call(B, "GET", EX);
  assertEquals(b.json.total, (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_jobs WHERE owner_sub = $1`, [B]))[0].n);
});

t("E9 nothing private from this item is on a shared surface: the job rows, the notification rows, the shared tables and the shared search hold no marker", async () => {
  await plant();
  await exportOf(A);
  for (const tb of ["data_export_jobs", "research_notifications", "contract_settings"]) {
    const n = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.${tb} x WHERE x::text LIKE $1`, [`%${MA}%`]))[0].n;
    assertEquals(n, 0, `${tb} holds A's marker`);
  }
  // the shared search and the shared reads, as B and as the default identity, never return the marker
  for (const q of [`/workbench/contract/search?q=${MA}`, `/workbench/contract/sources?limit=200`, `/workbench/contract/claims?limit=200`]) {
    for (const who of [B, "operator-" + R]) {
      const r = await call(who, "GET", q);
      for (const m of [`Private mail ${MA}`, `private mail body ${MA}`, `Held ${MA}`, `held body ${MA}`, `${MA} private claim`, `Private report ${MA}`]) {
        assert(!r.text.includes(m), `${q} as ${who} shows A's private material (${m})`);
      }
    }
  }
});

t("E10 the grants: ob_workbench alone has select, insert, delete and update of the seven progress columns; nobody else has any right; the private-sources list is executable by the workbench role alone", async () => {
  const g = await sql<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE table_name = 'data_export_jobs' AND grantee = 'ob_workbench' ORDER BY 1`);
  assertEquals(g.map((r) => r.p), ["DELETE", "INSERT", "SELECT"]);
  const c = await sql<{ c: string }>(`SELECT column_name AS c FROM information_schema.column_privileges WHERE table_name = 'data_export_jobs' AND grantee = 'ob_workbench' AND privilege_type = 'UPDATE' ORDER BY 1`);
  assertEquals(c.map((r) => r.c), ["entries", "expires_at", "problem", "ready_at", "size_bytes", "started_at", "state"]);
  const f = await sql<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE table_name = 'data_export_files' AND grantee = 'ob_workbench' ORDER BY 1`);
  assertEquals(f.map((r) => r.p), ["DELETE", "INSERT", "SELECT"]);
  const others = await sql<{ grantee: string; t: string; p: string }>(
    `SELECT grantee, table_name AS t, privilege_type AS p FROM information_schema.role_table_grants WHERE table_name IN ('data_export_jobs', 'data_export_files')
        AND grantee NOT IN ('ob_workbench', 'postgres') ORDER BY 1, 2, 3`);
  assertEquals(others, [], "a role other than the workbench's has a right on an export table");
  const cols = await sql<{ grantee: string }>(`SELECT grantee FROM information_schema.column_privileges WHERE table_name IN ('data_export_jobs', 'data_export_files') AND grantee NOT IN ('ob_workbench', 'postgres')`);
  assertEquals(cols, []);
  assertEquals((await sql<{ f: boolean }>(`SELECT bool_and(relforcerowsecurity) AS f FROM pg_class WHERE relname IN ('data_export_jobs', 'data_export_files')`))[0].f, true);
  const ex = await sql<{ a: boolean; b: boolean; w: boolean | null }>(
    `SELECT has_function_privilege('service_role', 'public.data_export_private_sources(text,uuid,int)', 'EXECUTE') AS a,
            has_function_privilege('public', 'public.data_export_private_sources(text,uuid,int)', 'EXECUTE') AS b,
            CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN has_function_privilege('ob_workbench', 'public.data_export_private_sources(text,uuid,int)', 'EXECUTE') END AS w`);
  assertEquals([ex[0].a, ex[0].b], [false, false]);
  assert(ex[0].w !== false);
});

// run one statement as another role (the superuser session SETs ROLE), answering the error code or the row count
async function asRole(role: string, text: string): Promise<string> {
  const c = await pool!.connect();
  try {
    await c.queryObject(`SET ROLE ${role}`);
    try {
      return `rows:${(await c.queryObject(text)).rows.length}`;
    } catch (e) {
      return `code:${(e as { fields?: { code?: string } }).fields?.code ?? String(e)}`;
    }
  } finally {
    try { await c.queryObject("RESET ROLE"); } catch { /* connection is dropped */ }
    c.release();
  }
}

t("E13 the shared service login cannot read an export: ob_app_memory and service_role are refused (42501) on both tables, the private-sources list and by write; the workbench's own role reads", async () => {
  await plant();
  const x = await exportOf(A);
  assert(x.files.size > 0);
  const readSql = [`SELECT bytes FROM public.data_export_files`, `SELECT job_id FROM public.data_export_files`, `SELECT owner_sub FROM public.data_export_jobs`,
    `SELECT count(*) FROM public.data_export_jobs`, `SELECT * FROM public.data_export_private_sources('${A}', NULL, 50)`,
    `DELETE FROM public.data_export_files`, `INSERT INTO public.data_export_jobs (owner_sub, scope, format) VALUES ('x', 'all', 'markdown_json')`,
    `UPDATE public.data_export_jobs SET state = 'ready'`];
  const have = (await sql<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname IN ('ob_app_memory', 'service_role', 'anon', 'authenticated')`)).map((r) => r.rolname);
  assert(have.includes("ob_app_memory") && have.includes("service_role"), `the roles of the shared login exist in the lab (${have})`);
  for (const role of have) {
    for (const q of readSql) assertEquals(await asRole(role, q), "code:42501", `${role}: ${q}`);
  }
  // the workbench's own role reads (its rows), so the refusal above is the grants, not a broken table
  const own = await asRole("ob_workbench", `SELECT job_id FROM public.data_export_files WHERE job_id = '${x.id}'`);
  assertEquals(own, "rows:1");
  assertEquals(await asRole("ob_workbench", `SELECT * FROM public.data_export_private_sources('${A}', NULL, 50)`), "rows:1");
});

t("E14 references: a reference in A's document is in A's references.json and CSL; one in B's document is in neither", async () => {
  await plant();
  const mk = async (sub: string, M: string) => {
    const ref = crypto.randomUUID();
    await sql(`INSERT INTO public.reference_records (id, source_id, selectors, provenance, pinned_revision) VALUES ($1, $2, $3::jsonb, 'user', 1)`,
      [ref, P[sub].sharedSource, JSON.stringify({ quote: { exact: `quote ${M}`, prefix: "", suffix: "" }, position: { start: 0, end: 5 } })]);
    await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number) VALUES ('user_document', $1, $2, $3, 'cited', 0, 1)`,
      [P[sub].doc, ref, P[sub].sharedSource]);
    return ref;
  };
  const ra = await mk(A, MA);
  const rb = await mk(B, MB);
  const x = await exportOf(A);
  const refs = x.text("references.json");
  assert(refs.includes(ra), "A's reference is not in A's references.json");
  assert(!refs.includes(rb) && !refs.includes(MB), "B's reference is in A's references.json");
  const csl = await exportOf(A, "all", "csl_json");
  const items = csl.text("references.csl.json");
  assert(items.includes(ra) && items.includes(`quote ${MA}`), "A's reference is not a CSL item of A's");
  assert(!items.includes(rb) && !items.includes(MB), "B's reference is in A's CSL");
  for (const [n, b] of x.files) assert(!dec.decode(b).includes(rb), `B's reference id in ${n}`);
});

// V7 landing fix 5: the integrator's `s.retraction_committed_at IS NULL` on the two source joins of data_export/catalog.ts (added_shared_sources and
// references). The marker is planted as a source whose retraction is COMMITTED while retracted_at stays NULL, so the older `retracted_at IS NULL`
// filter does not hide it and only the committed-retraction condition (V6's definition of a hidden source) can.
t("E17 a hidden (committed-retraction) shared source the caller added or cited is exported without its title and link; the same source visible is exported", async () => {
  await plant();
  const H = `DX-HIDDEN-${R}`;
  const src = (await sql<{ id: string }>(`INSERT INTO public.sources (url, title, content, content_type) VALUES ($1, $2, 'hidden text', 'web_article') RETURNING id`,
    [`https://hidden.example.org/${H}`, `Hidden ${H}`]))[0].id;
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'active', $3)`, [P[A].idea, src, A]);
  const ref = crypto.randomUUID();
  await sql(`INSERT INTO public.reference_records (id, source_id, selectors, provenance, pinned_revision) VALUES ($1, $2, $3::jsonb, 'user', 1)`,
    [ref, src, JSON.stringify({ quote: { exact: `quote ${H}`, prefix: "", suffix: "" }, position: { start: 0, end: 5 } })]);
  await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number) VALUES ('user_document', $1, $2, $3, 'cited', 9, 9)`,
    [P[A].doc, ref, src]);
  const before = await exportOf(A);
  assert(before.text("added_shared_sources.json").includes(`Hidden ${H}`), "control: the visible source's title is in added_shared_sources.json");
  assert(before.text("references.json").includes(`https://hidden.example.org/${H}`), "control: the visible source's link is in references.json");
  await sql(`UPDATE public.sources SET retraction_committed_at = now() WHERE id = $1`, [src]);
  const after = await exportOf(A);
  for (const [n, b] of after.files) {
    const text = dec.decode(b);
    assert(!text.includes(`Hidden ${H}`) && !text.includes(`hidden.example.org/${H}`), `a hidden source's title or link is in ${n}`);
  }
});

t("E15 notifications: an event on B's document (new path, legacy listing path) or B's idea that A has an ack row for never rides along in A's notifications.json; A's own does", async () => {
  await plant();
  const ev = async (subject: string, entity: string, key: string) =>
    (await sql<{ id: string }>(`INSERT INTO public.research_notifications (class, subject, entity, dedup_key) VALUES ('informational', $1, $2, $3) RETURNING id::text AS id`, [subject, entity, key]))[0].id;
  const nb1 = await ev(`doc event ${MB}`, `document:documents/${B}/secret-${MB}.md`, `dx-e15a-${R}`);
  const nb2 = await ev(`idea event ${MB}`, `idea:${P[B].idea}`, `dx-e15b-${R}`);
  const nb3 = await ev(`legacy doc ${MB}`, `document:${P[B].doc}`, `dx-e15c-${R}`);
  const na = await ev(`a doc event ${MA}`, `document:${P[A].doc}`, `dx-e15d-${R}`);
  for (const id of [nb1, nb2, nb3]) await sql(`INSERT INTO public.notification_acks (owner_sub, actor_sub, notification_id) VALUES ($1, $1, $2) ON CONFLICT DO NOTHING`, [A, id]);
  const x = await exportOf(A);
  const n = x.text("notifications.json");
  for (const id of [nb1, nb2, nb3]) assert(!n.includes(id), `B's event ${id} is in A's notifications.json`);
  assert(!n.includes(MB), "B's marker in A's notifications.json");
  assert(n.includes(na), "A's own document event is not in A's notifications.json");
});

t("E16 one at a time under a race: five simultaneous asks of one person make exactly one export; the other four are 409; the table holds one active row", async () => {
  const D = `dx-d-${R}`;
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => make(D, "private")));
  assertEquals(rs.map((r) => r.status).sort(), [202, 409, 409, 409, 409], rs.map((r) => r.text.slice(0, 80)).join(" | "));
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_jobs WHERE owner_sub = $1`, [D]))[0].n, 1);
  const done = await ready(D, rs.find((r) => r.status === 202)!.json.id);
  assertEquals(done.json.state, "ready");
  // and once it is done the person can ask again
  assertEquals((await make(D, "private")).status, 202);
});

t("E11 the private-sources list answers nothing for another subject, nor for a subject that is not a user", async () => {
  await plant();
  const rows = async (sub: string) => (await sql<{ id: string }>(`SELECT id::text FROM public.data_export_private_sources($1, NULL, 50)`, [sub])).map((r) => r.id);
  assertEquals(await rows(A), [P[A].privSource]);
  assertEquals(await rows(B), [P[B].privSource]);
  assertEquals(await rows("service:probe"), []);
  assertEquals(await rows("operator"), []);
  assertEquals(await rows("nobody-" + R), []);
});

t("E12 an export changes nothing it reads: the shared tables and the owner stores are byte-identical before and after", async () => {
  await plant();
  const TB = ["sources", "claims", "reference_records", "wiki_pages", "ideas", "idea_revisions", "inlet_private_sources", "inlet_private_claims", "held_sources", "user_settings", "saved_items", "user_document_listings"];
  const snap = async () => {
    const o: Record<string, string> = {};
    for (const tb of TB) {
      const r = await sql<{ n: number; h: string }>(`SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '' ORDER BY x::text)), '') AS h FROM public.${tb} x`);
      o[tb] = `${r[0].n}:${r[0].h}`;
    }
    return o;
  };
  const before = await snap();
  await exportOf(A);
  assertEquals(await snap(), before);
  assertNotEquals(Object.keys(before).length, 0);
});

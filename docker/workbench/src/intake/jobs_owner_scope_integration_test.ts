// deno test src/intake/jobs_owner_scope_integration_test.ts - rw-jobs-owner-scope (slot 804) over a REAL workbench and database, two identities
// (the identity header), a service key, anonymous, and every role that must NOT reach the import job tables.
//
// SKIPPED unless JOS_TEST_BASE is set. contract-test/run-jobs-owner-scope-tests.ps1 sets it to the :wt workbench on its DISPOSABLE internal
// network (the real initdb chain with slot 804, the workbench logging in as ob_workbench). Never point it at a live stack: it writes jobs.
//
// Environment: JOS_TEST_BASE, JOS_TEST_KEY (the door key), JOS_TEST_SERVICE_KEY, JOS_TEST_TARGET (stub target site), JOS_TEST_PGRST (PostgREST,
// direct), JOS_TEST_REST (the OB1 rest Caddy), DOCS_TEST_SUB_HEADER (default X-Test-Sub), CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser).
//   J1  GRANTS: as service_role, ob_app_memory, anon, an arbitrary other role and PUBLIC, SELECT/INSERT/UPDATE/DELETE/TRUNCATE on import_jobs and
//       import_job_payloads is permission denied (42501); as ob_workbench every statement the workbench issues works; ob_workbench holds its
//       rights DIRECTLY (not through a membership); RLS is enabled and forced and the one policy is ob_workbench's
//   J2  PLANTED ROW, two identities: A's only-me link batch and A's only-me file that FAILS (its bytes stay in import_job_payloads) leave a marker
//       in the link, the file name and the bytes; no shared role reads it (SET ROLE as each, PostgREST direct and through the OB1 rest door);
//       A reads it back through the workbench; B, a service key and anonymous do not
//   J3  F7: GET /workbench/jobs answers the caller's own newest 50 (both modes) however many newer jobs other people made: A's three survive B's
//       250, B sees exactly B's newest 50, none of A's; newest first; the row shape is the table's
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("JOS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("JOS_TEST_KEY") ?? "";
const SVC_KEY = Deno.env.get("JOS_TEST_SERVICE_KEY") ?? "";
const TARGET = (Deno.env.get("JOS_TEST_TARGET") ?? "").replace(/\/+$/, "");
const PGRST = (Deno.env.get("JOS_TEST_PGRST") ?? "").replace(/\/+$/, "");
const REST = (Deno.env.get("JOS_TEST_REST") ?? "").replace(/\/+$/, "");
const SUB = Deno.env.get("DOCS_TEST_SUB_HEADER") ?? "X-Test-Sub";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !BASE || !HOST || !TARGET;
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const A = `jos-ann-${rnd()}`;
const B = `jos-bob-${rnd()}`;
const C = `jos-cat-${rnd()}`;
const opts = { sanitizeOps: false, sanitizeResources: false, ignore };

function pool() {
  return new Pool({ hostname: HOST!, port: 5432, database: "openbrain", user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "" }, 1, true);
}
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const p = pool();
  const c = await p.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
    await p.end();
  }
}
// run one statement as `role` (SET LOCAL ROLE in a transaction that is always rolled back); returns the SQLSTATE of the failure, or "ok"
async function asRole(role: string, stmt: string, setting?: string): Promise<string> {
  const p = pool();
  const c = await p.connect();
  try {
    await c.queryArray("BEGIN");
    await c.queryArray(`SET LOCAL ROLE ${role === "PUBLIC" ? "jos_nobody" : role}`);
    // the probe's text is read from a setting, so a refused statement (which the server logs) never carries the marker itself
    if (setting !== undefined) await c.queryArray("SELECT set_config('jos.m', $1, true)", [setting]);
    try {
      await c.queryArray(stmt);
      return "ok";
    } catch (e) {
      return String((e as { fields?: { code?: string } }).fields?.code ?? e);
    } finally {
      try { await c.queryArray("ROLLBACK"); } catch { /* the tx is gone */ }
    }
  } finally {
    c.release();
    await p.end();
  }
}

type Res = { status: number; json: Record<string, any>; text: string };
async function call(method: string, path: string, o: { as?: string | null; body?: unknown; form?: FormData; key?: string | null } = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.key !== null) headers["x-brain-key"] = o.key ?? KEY;
  if (o.as) headers[SUB] = o.as;
  let body: BodyInit | undefined;
  if (o.form) body = o.form;
  else if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  const r = await fetch(BASE + path, { method, headers, body });
  const text = await r.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
const link = (x: string) => `${TARGET}/page/${x}`;
async function settle(as: string, id: string, secs = 90): Promise<Record<string, any>> {
  for (let i = 0; i < secs * 2; i++) {
    const r = await call("GET", `/workbench/intake/batches/${id}`, { as });
    assertEquals(r.status, 200, r.text);
    const t = r.json.totals;
    if (t.queued + t.running === 0) return r.json;
    await new Promise((ok) => setTimeout(ok, 500));
  }
  throw new Error(`batch ${id} did not settle`);
}

const TABLES = ["import_jobs", "import_job_payloads"];
const state: { jobId?: string; marker?: string; linkMarker?: string; fileMarker?: string; failedJob?: string } = {};

Deno.test({ name: "J1: only ob_workbench reaches import_jobs and import_job_payloads - every other role is permission denied; RLS forced; one ob_workbench policy", ...opts, fn: async () => {
  await sql(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jos_nobody') THEN CREATE ROLE jos_nobody NOLOGIN; END IF; END $$`);
  await sql(`INSERT INTO public.import_jobs (id, status, mode, owner_sub, url, filename) VALUES ('00000000-0000-4000-8000-0000000008a4', 'failed', 'import', $1, 'http://x.example/j1', 'j1.pdf') ON CONFLICT DO NOTHING`, [A]);
  const stmts: Record<string, string[]> = {
    import_jobs: ["SELECT count(*) FROM public.import_jobs", "SELECT url, filename FROM public.import_jobs LIMIT 1",
      "INSERT INTO public.import_jobs (status, mode, owner_sub) VALUES ('queued', 'import', 'x')", "UPDATE public.import_jobs SET status = status", "DELETE FROM public.import_jobs", "TRUNCATE public.import_jobs"],
    import_job_payloads: ["SELECT count(*) FROM public.import_job_payloads", "SELECT bytes FROM public.import_job_payloads LIMIT 1",
      "INSERT INTO public.import_job_payloads (job_id, filename, bytes) VALUES ('00000000-0000-4000-8000-0000000008a4', 'p.pdf', 'x')",
      "UPDATE public.import_job_payloads SET filename = filename", "DELETE FROM public.import_job_payloads", "TRUNCATE public.import_job_payloads"],
  };
  const open: string[] = [];
  for (const role of ["service_role", "ob_app_memory", "anon", "jos_nobody", "PUBLIC"]) {
    const exists = (await sql(`SELECT to_regrole($1) IS NOT NULL AS ok`, [role === "PUBLIC" ? "jos_nobody" : role]))[0].ok;
    if (!exists) continue;
    for (const t of TABLES) for (const s of stmts[t]) {
      const r = await asRole(role, s);
      if (r !== "42501") open.push(`${role}: ${s} -> ${r}`);
    }
  }
  assertEquals(open, [], "every statement by every other role must be permission denied (42501)");
  // the workbench's own login role: everything it issues works (rolled back)
  const wb: string[] = [];
  for (const s of ["SELECT count(*) FROM public.import_jobs", "SELECT url, filename, owner_sub FROM public.import_jobs LIMIT 1",
    "INSERT INTO public.import_jobs (status, mode, owner_sub, url) VALUES ('queued', 'import', 'x', 'http://wb.example/')",
    "UPDATE public.import_jobs SET source_id = NULL WHERE id = '00000000-0000-4000-8000-0000000008a4'",
    "DELETE FROM public.import_jobs WHERE id = '00000000-0000-4000-8000-0000000008a4'",
    "INSERT INTO public.import_job_payloads (job_id, filename, bytes) VALUES ('00000000-0000-4000-8000-0000000008a4', 'p.pdf', 'x')",
    "SELECT filename, bytes FROM public.import_job_payloads LIMIT 1", "UPDATE public.import_job_payloads SET filename = filename",
    "DELETE FROM public.import_job_payloads WHERE job_id = '00000000-0000-4000-8000-0000000008a4'"]) {
    const r = await asRole("ob_workbench", s);
    if (r !== "ok") wb.push(`${s} -> ${r}`);
  }
  assertEquals(wb, [], "ob_workbench keeps every statement the workbench issues");
  // ob_workbench holds the rights DIRECTLY (a membership would not survive the revoke from service_role)
  const direct = await sql(`SELECT c.relname, string_agg(a.privilege_type, ',' ORDER BY a.privilege_type) AS p
      FROM pg_class c, aclexplode(c.relacl) a JOIN pg_roles ro ON ro.oid = a.grantee
     WHERE c.relname IN ('import_jobs', 'import_job_payloads') AND c.relnamespace = 'public'::regnamespace AND ro.rolname = 'ob_workbench' GROUP BY 1 ORDER BY 1`);
  assertEquals(direct.map((r) => `${r.relname}:${r.p}`), ["import_job_payloads:DELETE,INSERT,SELECT,UPDATE", "import_jobs:DELETE,INSERT,SELECT,UPDATE"]);
  const rls = await sql(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid IN ('public.import_jobs'::regclass, 'public.import_job_payloads'::regclass) ORDER BY 1`);
  assertEquals(rls.map((r) => [r.relname, r.relrowsecurity, r.relforcerowsecurity]), [["import_job_payloads", true, true], ["import_jobs", true, true]]);
  const pol = await sql(`SELECT c.relname, p.polcmd, p.polroles::regrole[]::text AS roles, pg_get_expr(p.polqual, p.polrelid) AS q, pg_get_expr(p.polwithcheck, p.polrelid) AS w
      FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relname IN ('import_jobs', 'import_job_payloads') ORDER BY 1`);
  assertEquals(pol.map((r) => [r.relname, r.polcmd, r.roles, r.q, r.w]), [["import_job_payloads", "*", "{ob_workbench}", "true", "true"], ["import_jobs", "*", "{ob_workbench}", "true", "true"]]);
  await sql(`DELETE FROM public.import_jobs WHERE id = '00000000-0000-4000-8000-0000000008a4'`);
}});

Deno.test({ name: "J2: planted rows - A's only-me link and failed file (bytes kept) are readable by no shared role, only by A through the workbench", ...opts, fn: async () => {
  const marker = `JOSMARK${rnd()}`;
  state.marker = marker;
  const url = link(`${marker}-link`);
  state.linkMarker = url;
  const b1 = await call("POST", "/workbench/intake/batch", { as: A, body: { text: url, who_sees: "only_me" } });
  assertEquals(b1.status, 202, b1.text);
  const done1 = await settle(A, b1.json.id);
  state.jobId = done1.items[0].job.id;
  // a file that fails (the lab extractor refuses names holding fail-extract): its bytes stay in import_job_payloads
  const fname = `fail-extract-${marker}.pdf`;
  const fd = new FormData();
  fd.append("who_sees", "only_me");
  fd.append("files", new File([`%PDF-1.4\n${marker}-bytes\n`], fname));
  const b2 = await call("POST", "/workbench/intake/batch/files", { as: A, form: fd });
  assertEquals(b2.status, 202, b2.text);
  const done2 = await settle(A, b2.json.id);
  const failed = done2.items[0].job;
  assertEquals(failed.status, "failed", JSON.stringify(failed));
  state.failedJob = failed.id;
  state.fileMarker = fname;
  const pl = await sql(`SELECT filename, convert_from(bytes, 'LATIN1') AS b FROM public.import_job_payloads WHERE job_id = $1::uuid`, [failed.id]);
  assertEquals(pl.length, 1, "the failed file's bytes are kept for Retry");
  assert(String(pl[0].b).includes(`${marker}-bytes`) && pl[0].filename === fname);
  // no shared role reads the marker: SET ROLE as each
  for (const role of ["service_role", "ob_app_memory", "anon", "jos_nobody"]) {
    const exists = (await sql(`SELECT to_regrole($1) IS NOT NULL AS ok`, [role]))[0].ok;
    if (!exists) continue;
    const r1 = await asRole(role, `SELECT 1 FROM public.import_jobs WHERE url ILIKE '%' || current_setting('jos.m') || '%' OR filename ILIKE '%' || current_setting('jos.m') || '%' HAVING count(*) >= 0`, marker);
    const r2 = await asRole(role, `SELECT 1 FROM public.import_job_payloads WHERE filename ILIKE '%' || current_setting('jos.m') || '%' OR convert_from(bytes, 'LATIN1') ILIKE '%' || current_setting('jos.m') || '%' HAVING count(*) >= 0`, marker);
    assertEquals([role, r1, r2], [role, "42501", "42501"]);
  }
  // PostgREST (its anon role is service_role in the lab, as on live) directly and through the OB1 rest door: no row names the marker
  if (PGRST) {
    for (const [base, path] of [[PGRST, "/import_jobs?select=url,filename"], [PGRST, "/import_job_payloads?select=filename,bytes"],
      [REST, "/rest/v1/import_jobs?select=url,filename"], [REST, "/rest/v1/import_job_payloads?select=filename,bytes"]]) {
      if (!base) continue;
      for (const hdr of [{}, { authorization: "Bearer not-a-real-token", apikey: "not-a-real-token" }] as Record<string, string>[]) {
        const r = await fetch(base + path, { headers: hdr });
        const t = await r.text();
        assert(!t.includes(marker), `${base}${path} returned the marker`);
        assert(r.status === 401 || r.status === 403 || r.status === 404 || (r.status === 200 && t.trim() === "[]") || r.status === 400 || (r.status === 500 && t.includes("PGRST300")), `${base}${path} answered ${r.status} ${t.slice(0, 120)}`);
      }
    }
  }
  // A reads their own back through the workbench; B, a service key, anonymous and a wrong key do not
  const own = await call("GET", "/workbench/jobs", { as: A });
  assertEquals(own.status, 200);
  assert(own.text.includes(`${marker}-link`) && own.text.includes(fname), "A still sees their own link and file name");
  assertEquals((await call("GET", `/workbench/jobs/${state.jobId}`, { as: A })).status, 200);
  assertEquals((await call("GET", `/workbench/jobs/${failed.id}`, { as: A })).status, 200);
  for (const who of [{ as: B }, { key: SVC_KEY }, { key: null }, { key: "wrong-key", as: A }] as { as?: string; key?: string | null }[]) {
    const label = JSON.stringify(who).replace(SVC_KEY, "<svc>");
    for (const p of ["/workbench/jobs", `/workbench/jobs/${state.jobId}`, `/workbench/jobs/${failed.id}`, "/workbench/intake/jobs?kinds=add&limit=200", "/workbench/intake/batches"]) {
      const r = await call("GET", p, who);
      assert(!r.text.includes(marker), `${label} ${p} returned the marker`);
      if (p.startsWith("/workbench/jobs/")) assert(r.status === 404 || r.status === 401 || r.status === 403, `${label} ${p} answered ${r.status}`);
    }
  }
  // the workbench log is checked by the runner; a shared search holds none of it
  for (const as of [A, B]) {
    const s = await call("GET", `/workbench/contract/search?q=${marker}`, { as });
    const t = (() => { try { const j = JSON.parse(s.text); delete j.query; delete j.q; return JSON.stringify(j); } catch { return s.text; } })();
    assert(!t.includes(marker), `${as} found the marker in the shared search`);
  }
}});

Deno.test({ name: "J3 (F7): GET /workbench/jobs is the caller's own newest 50 however much other people uploaded; newest first; the row shape is the table's", ...opts, fn: async () => {
  const FA = `jos-fa-${rnd()}`, FB = `jos-fb-${rnd()}`, FC = `jos-fc-${rnd()}`; // fresh people: J2 left A's own jobs of today
  const t0 = Date.now() - 6 * 3600 * 1000; // A's jobs are the OLDEST: 6 hours ago, B's 250 and C's 80 are newer
  const aIds: string[] = [];
  for (const [i, mode] of ["import", "add", "add"].entries()) {
    const id = crypto.randomUUID();
    aIds.push(id);
    await sql(`INSERT INTO public.import_jobs (id, status, mode, owner_sub, url, filename, refinery_id, created_at) VALUES ($1::uuid, 'done', $2, $3, $4, $5, $6, to_timestamp($7 / 1000.0))`,
      [id, mode, FA, `http://f7.example/a${i}`, `a${i}.pdf`, mode === "add" ? crypto.randomUUID() : null, t0 + i * 1000]);
  }
  const bIds: string[] = [];
  for (let i = 0; i < 250; i++) {
    const id = crypto.randomUUID();
    bIds.push(id);
    await sql(`INSERT INTO public.import_jobs (id, status, mode, owner_sub, url, refinery_id, created_at) VALUES ($1::uuid, 'done', $2, $3, $4, $5, to_timestamp($6 / 1000.0))`,
      [id, i % 2 ? "add" : "import", FB, `http://f7.example/b${i}`, i % 2 ? crypto.randomUUID() : null, t0 + 3600 * 1000 + i * 1000]);
  }
  for (let i = 0; i < 80; i++) {
    await sql(`INSERT INTO public.import_jobs (id, status, mode, owner_sub, url, created_at) VALUES ($1::uuid, 'done', 'import', $2, $3, to_timestamp($4 / 1000.0))`,
      [crypto.randomUUID(), FC, `http://f7.example/c${i}`, t0 + 7200 * 1000 + i * 1000]);
  }
  const ra = await call("GET", "/workbench/jobs", { as: FA });
  assertEquals(ra.status, 200, ra.text);
  const ga = ra.json.jobs.map((j: any) => j.id);
  assertEquals(ga, [...aIds].reverse(), "A sees all three of their own jobs, newest first, after 330 newer jobs of other people");
  const rb = await call("GET", "/workbench/jobs", { as: FB });
  assertEquals(rb.status, 200, rb.text);
  const gb = rb.json.jobs.map((j: any) => j.id);
  assertEquals(gb, [...bIds].reverse().slice(0, 50), "B sees exactly their own newest 50, newest first");
  assert(!rb.json.jobs.some((j: any) => aIds.includes(j.id) || j.owner_sub !== FB), "B never sees another person's job");
  assert(!ra.json.jobs.some((j: any) => j.owner_sub !== FA));
  // both modes are in the list; the row is the table's own row (the shape is unchanged)
  assertEquals(new Set(ra.json.jobs.map((j: any) => j.mode)), new Set(["import", "add"]));
  const cols = (await sql(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'import_jobs' ORDER BY ordinal_position`)).map((r) => r.column_name).sort();
  assertEquals(Object.keys(ra.json.jobs[0]).sort(), cols);
  assertEquals(Object.keys(ra.json), ["jobs"]);
  // a person with no jobs gets an empty list, as before
  assertEquals((await call("GET", "/workbench/jobs", { as: `jos-nobody-${rnd()}` })).json.jobs, []);
  // the by-id read of someone else's job is still a 404
  assertEquals((await call("GET", `/workbench/jobs/${aIds[0]}`, { as: FB })).status, 404);
}});

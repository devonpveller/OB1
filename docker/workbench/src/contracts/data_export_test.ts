// deno test src/contracts/data_export_test.ts - the data export (rwr-data-export), no database: the zip, the catalog (every catalogued kind is in
// every zip; scope picks the right subset), every statement scoped to the seam's subject, one answer for another person's export and a missing
// one, expiry, the contract document, USER_ONLY and the migration files. The real-database cases are data_export_integration_test.ts.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createContractApp, openApiDocument } from "./app.ts";
import { RegistryReader, UnregisteredValue } from "./registry.ts";
import type { Db } from "./db.ts";
import { EXPORT_KINDS, type ExportContext, type ExportKind, KIND_NAMES, kindsFor } from "../data_export/catalog.ts";
import { buildExportZip, createJob, fileOf, getJob, listJobs, ttlDays } from "../data_export/jobs.ts";
import { crc32, safeEntryName, zipStore } from "../data_export/zip.ts";
import { zipEntries } from "../export/zip_read.ts";
import { DataExportCreate, DataExportJob } from "./schemas/data_export.ts";
import { USER_ONLY } from "../middleware/identity.ts";
import { Conflict } from "./repo/lifecycle.ts";

const text = (b: Uint8Array) => new TextDecoder().decode(b);
// the kinds the acceptance names: documents with versions, ideas and revisions, private claims and sources, settings, saved items,
// notification history. A catalogued-kind test that reads only the catalog would pass if a kind were never catalogued: this list is the bar.
const ACCEPTANCE_KINDS = ["documents", "ideas", "private_claims", "private_sources", "settings", "saved_items", "notifications"];

// a database that holds rows of two people and answers the way the SQL filters: a statement whose first argument is the subject sees only
// that subject's rows; every statement is recorded
type Row = Record<string, unknown> & { owner: string };
function fakeDb(rows: Row[]) {
  const log: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      log.push({ sql: sql.replace(/\s+/g, " ").trim(), args });
      return Promise.resolve(rows.filter((r) => r.owner === args[0]).map(({ owner: _o, ...r }) => r) as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log };
}
const MARK_B = "B-ONLY-MARKER-0001";
const planted: Row[] = [
  { owner: "user-a", id: "a1", title: "a mine", summary: "mine", key: "k", value: 1, content: "A text" },
  { owner: "user-b", id: "b1", title: MARK_B, summary: MARK_B, key: MARK_B, value: MARK_B, content: MARK_B },
];

Deno.test("zip: a stored zip reads back entry for entry; crc and names are right", async () => {
  const z = zipStore([{ name: "a.txt", data: new TextEncoder().encode("hello") }, { name: "d/b.json", data: new TextEncoder().encode("{}") }]);
  const m = await zipEntries(z);
  assertEquals([...m.keys()], ["a.txt", "d/b.json"]);
  assertEquals(text(m.get("a.txt")!), "hello");
  assertEquals(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const dv = new DataView(z.buffer);
  assertEquals(dv.getUint32(14, true), crc32(new TextEncoder().encode("hello")));
});

Deno.test("zip: an entry name that could leave the folder is refused", () => {
  for (const n of ["../x", "/abs", "a/../b", "a\\b", "", "a//b", "./a"]) {
    assertEquals(safeEntryName(n), false, n);
    try {
      zipStore([{ name: n, data: new Uint8Array() }]);
      throw new Error("accepted " + n);
    } catch (e) {
      assertEquals((e as Error).message, "unsafe entry name");
    }
  }
  try {
    zipStore([{ name: "a", data: new Uint8Array() }, { name: "a", data: new Uint8Array() }]);
    throw new Error("accepted a duplicate");
  } catch (e) {
    assertEquals((e as Error).message, "duplicate entry name");
  }
});

// the completeness check the lab uses too: which catalogued kinds have no file in the zip
function missingKinds(files: Iterable<string>, catalog: ExportKind[]): string[] {
  const have = new Set(files);
  return catalog.filter((k) => !have.has(`${k.kind}.json`)).map((k) => k.kind);
}

Deno.test("catalog: every kind the acceptance lists is catalogued, and every kind has a label and a scope", () => {
  for (const k of ACCEPTANCE_KINDS) assert(KIND_NAMES.includes(k), `the catalog lacks ${k}`);
  assertEquals(new Set(KIND_NAMES).size, KIND_NAMES.length, "a kind name is used twice");
  for (const k of EXPORT_KINDS) assert(k.label && (k.scope === "private" || k.scope === "shared"), k.kind);
});

Deno.test("completeness (catalog-driven): the zip of scope all has a file for EVERY catalogued kind, and the manifest lists them", async () => {
  const { db } = fakeDb(planted);
  const { zip } = await buildExportZip({ db, sub: "user-a" }, "all", "markdown_json");
  const files = await zipEntries(zip);
  assertEquals(missingKinds(files.keys(), EXPORT_KINDS), []);
  const man = JSON.parse(text(files.get("export.json")!));
  assertEquals(man.kinds.map((k: { kind: string }) => k.kind), KIND_NAMES);
  assertEquals(man.scope, "all");
});

Deno.test("completeness MUTANT: a catalogued kind that is not written FAILS the check", async () => {
  const { db } = fakeDb(planted);
  const withoutSaved = EXPORT_KINDS.filter((k) => k.kind !== "saved_items");
  const { zip } = await buildExportZip({ db, sub: "user-a" }, "all", "markdown_json", withoutSaved);
  assertEquals(missingKinds((await zipEntries(zip)).keys(), EXPORT_KINDS), ["saved_items"]);
});

Deno.test("scope: private holds the private kinds only, shared the shared kinds only, all both", async () => {
  const { db } = fakeDb(planted);
  const names = async (scope: string) => [...(await zipEntries((await buildExportZip({ db, sub: "user-a" }, scope, "markdown_json")).zip)).keys()].filter((n) => /^[a-z_]+\.json$/.test(n) && n !== "export.json");
  const priv = EXPORT_KINDS.filter((k) => k.scope === "private").map((k) => `${k.kind}.json`);
  const shared = EXPORT_KINDS.filter((k) => k.scope === "shared").map((k) => `${k.kind}.json`);
  assert(priv.length > 0 && shared.length > 0);
  assertEquals((await names("private")).sort(), priv.sort());
  assertEquals((await names("shared")).sort(), shared.sort());
  assertEquals((await names("all")).sort(), [...priv, ...shared].sort());
  assertEquals(kindsFor("nonsense").length, 0);
});

Deno.test("csl_json: a references-only zip, CSL items, no other kind's file", async () => {
  const refs: ExportKind[] = [{ kind: "references", label: "r", scope: "private", collect: () => Promise.resolve({ rows: [{ id: "r1", title: "T", url: "https://e.org/x", quote: "q" }] }),
    csl: (rows) => (rows as { id: string; title: string; url: string }[]).map((r) => ({ id: r.id, type: "webpage", title: r.title, URL: r.url })) }, ...EXPORT_KINDS.filter((k) => k.kind === "settings")];
  const { db } = fakeDb(planted);
  const files = await zipEntries((await buildExportZip({ db, sub: "user-a" }, "all", "csl_json", refs)).zip);
  assertEquals([...files.keys()].sort(), ["README.txt", "export.json", "references.csl.json"]);
  assertEquals(JSON.parse(text(files.get("references.csl.json")!)), [{ id: "r1", type: "webpage", title: "T", URL: "https://e.org/x" }]);
});

Deno.test("per user: every catalogued statement is keyed by the subject, and another person's marker is in no file", async () => {
  const { db, log } = fakeDb(planted);
  const ctx: ExportContext = { db, sub: "user-a", exportDocuments: () => Promise.resolve([]) };
  const { zip } = await buildExportZip(ctx, "all", "markdown_json");
  assert(log.length > 0);
  for (const l of log.filter((x) => !/^(SAVEPOINT|RELEASE|ROLLBACK)/.test(x.sql))) assert(l.args.includes("user-a"), `a statement not keyed by the subject: ${l.sql.slice(0, 80)}`);
  for (const [n, b] of await zipEntries(zip)) assert(!text(b).includes(MARK_B), `user B's marker is in ${n}`);
  const forB = fakeDb(planted);
  const zb = await buildExportZip({ db: forB.db, sub: "user-b" }, "all", "markdown_json");
  assert([...await zipEntries(zb.zip)].some(([, b]) => text(b).includes(MARK_B)), "the marker is in B's own export (the plant is real)");
});

// a job store that answers by owner, like the SQL
function jobDb() {
  const log: { sql: string; args: unknown[] }[] = [];
  const job = { id: "5b0e0000-0000-4000-8000-000000000001", scope: "all", format: "markdown_json", state: "ready", created_at: "t", ready_at: "t", expires_at: "t", size_bytes: 1, entries: 1, problem: null };
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ").trim();
      log.push({ sql: s, args });
      if (/^SELECT .* FROM public\.data_export_jobs WHERE id = \$1 AND owner_sub = \$2/.test(s)) return Promise.resolve((args[1] === "user-a" ? [job] : []) as T[]);
      if (/FROM public\.data_export_files f JOIN/.test(s)) return Promise.resolve((args[1] === "user-a" ? [{ bytes: new Uint8Array([80, 75]), sha256: "x" }] : []) as T[]);
      if (/count\(\*\)::int AS n FROM public\.data_export_jobs WHERE owner_sub = \$1/.test(s)) return Promise.resolve([{ n: args[0] === "user-a" ? 1 : 0 }] as T[]);
      if (/^SELECT .* FROM public\.data_export_jobs WHERE owner_sub = \$1 ORDER BY/.test(s)) return Promise.resolve((args[0] === "user-a" ? [job] : []) as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log, job };
}

Deno.test("jobs: another person's export, its file and its list are one answer - null / empty - for get, file and list", async () => {
  const { db, job } = jobDb();
  assertEquals((await getJob(db, { sub: "user-a" }, job.id))?.id, job.id);
  assertEquals(await getJob(db, { sub: "user-b" }, job.id), null);
  assertEquals(await getJob(db, { sub: "user-b" }, "5b0e0000-0000-4000-8000-0000000000ff"), null);
  assert(await fileOf(db, { sub: "user-a" }, job.id));
  assertEquals(await fileOf(db, { sub: "user-b" }, job.id), null);
  assertEquals(await listJobs(db, { sub: "user-b" }, 50), { exports: [], total: 0 });
});

Deno.test("jobs: every statement over the job tables filters on the owner, and the file read also needs a ready, unexpired job", async () => {
  const { db, log, job } = jobDb();
  await getJob(db, { sub: "user-a" }, job.id);
  await fileOf(db, { sub: "user-a" }, job.id);
  await listJobs(db, { sub: "user-a" }, 10);
  const reads = log.filter((l) => /^SELECT/.test(l.sql));
  assert(reads.length >= 3);
  for (const l of reads) assert(/owner_sub = \$[12]/.test(l.sql), l.sql);
  const f = log.find((l) => /data_export_files f JOIN/.test(l.sql))!;
  assert(/j\.state = 'ready' AND j\.expires_at > now\(\)/.test(f.sql), "the file read checks the expiry itself");
});

Deno.test("expiry: every read sweeps first, and the sweep deletes the file rows of expired jobs", async () => {
  const { db, log, job } = jobDb();
  await getJob(db, { sub: "user-a" }, job.id);
  const sweep = log.find((l) => /^DELETE FROM public\.data_export_files/.test(l.sql));
  assert(sweep && /j\.state = 'ready' AND j\.expires_at <= now\(\)/.test(sweep.sql), "the sweep deletes the bytes");
  assertEquals(ttlDays(() => undefined), 7);
  assertEquals(ttlDays(() => "3"), 3);
  assertEquals(ttlDays(() => "0"), 7);
  assertEquals(ttlDays(() => "99"), 7);
});

Deno.test("create: scope and format are registry keys (422 otherwise), and a second export while one runs is a 409", async () => {
  const REG = [["data_export_scopes", "all"], ["data_export_scopes", "private"], ["data_export_scopes", "shared"], ["data_export_formats", "markdown_json"], ["data_export_formats", "csl_json"]]
    .map(([registry, key]) => ({ registry, key, version: 1, label: key, definition: {}, retired_at: null, superseded_by: null }));
  const busy = { v: false };
  const db: Db = {
    query: <T>(sql: string) => Promise.resolve((/state IN \('queued', 'running'\) LIMIT 1/.test(sql) && busy.v ? [{ "?column?": 1 }] : /^INSERT INTO public\.data_export_jobs/.test(sql.trim()) ? [{ id: "x" }] : []) as T[]),
    tx: (fn) => fn(db),
  };
  const registry = new RegistryReader(db);
  // deno-lint-ignore no-explicit-any
  (registry as any).all = () => Promise.resolve(REG);
  const deps = { db, registry, log: () => {} };
  await assertRejects(() => createJob(deps, { sub: "user-a" }, { scope: "everything", format: "markdown_json" }), UnregisteredValue);
  await assertRejects(() => createJob(deps, { sub: "user-a" }, { scope: "all", format: "docx" }), UnregisteredValue);
  busy.v = true;
  await assertRejects(() => createJob(deps, { sub: "user-a" }, { scope: "all", format: "markdown_json" }), Conflict);
});

Deno.test("create: the database's one-active-export index (23505) is the 409 too, however many asks race", async () => {
  const REG = [["data_export_scopes", "all"], ["data_export_formats", "markdown_json"]]
    .map(([registry, key]) => ({ registry, key, version: 1, label: key, definition: {}, retired_at: null, superseded_by: null }));
  const db: Db = {
    query: <T>(sql: string) => /^INSERT INTO public\.data_export_jobs/.test(sql.trim()) ? Promise.reject(Object.assign(new Error("duplicate key"), { fields: { code: "23505" } })) : Promise.resolve([] as T[]),
    tx: (fn) => fn(db),
  };
  const registry = new RegistryReader(db);
  // deno-lint-ignore no-explicit-any
  (registry as any).all = () => Promise.resolve(REG);
  await assertRejects(() => createJob({ db, registry, log: () => {} }, { sub: "user-a" }, { scope: "all", format: "markdown_json" }), Conflict);
});

Deno.test("schemas: a body has no user field and refuses an unknown one; a job carries no owner", () => {
  assertEquals(DataExportCreate.safeParse({ scope: "all", format: "markdown_json" }).success, true);
  assertEquals(DataExportCreate.safeParse({ scope: "all", format: "markdown_json", owner_sub: "x" }).success, false);
  assert(!("owner_sub" in DataExportJob.shape) && !("owner" in DataExportJob.shape));
});

Deno.test("contract document: the four operations exist, the file one is a zip, and nothing is an MCP tool", () => {
  const app = createContractApp({ db: fakeDb([]).db, registry: {} as never, scorer: {} as never, embed: () => Promise.resolve([]), chunk: () => [], mountsRoot: "/m", streamPollMs: 1, log: () => {} });
  // deno-lint-ignore no-explicit-any
  const doc = openApiDocument(app) as any;
  const p = doc.paths;
  assert(p["/workbench/contract/data-exports"].get && p["/workbench/contract/data-exports"].post);
  assert(p["/workbench/contract/data-exports/{id}"].get);
  assertEquals(Object.keys(p["/workbench/contract/data-exports/{id}/file"].get.responses["200"].content), ["application/zip"]);
  for (const path of Object.keys(p).filter((x) => x.includes("data-exports"))) for (const o of Object.values(p[path]) as { "x-mcp-tool"?: string }[]) assertEquals(o["x-mcp-tool"], undefined);
});

Deno.test("USER_ONLY: a service key has no data exports", () => {
  assert(USER_ONLY.test("/workbench/contract/data-exports"));
  assert(USER_ONLY.test("/workbench/contract/data-exports/abc/file"));
});

Deno.test("migration files: init, revert and check exist; the init refuses without 480; the revert drops what the init made", async () => {
  const d = (f: string) => Deno.readTextFile(new URL(`../../../${f}`, import.meta.url)).catch(() => null);
  const init = await d("init-data-export.sql"), rev = await d("revert-data-export.sql"), chk = await d("check-data-export.sql");
  if (init === null) return; // inside the image the migrations are not in the build context
  assert(rev && chk);
  assert(/owner_private_subject_ok/.test(init!) && /ERRCODE = '55000'/.test(init!), "refuses without slot 480");
  assert(/GRANT SELECT, INSERT, DELETE ON public\.data_export_jobs TO ob_workbench/.test(init!) && /FORCE ROW LEVEL SECURITY/.test(init!), "ob_workbench alone, RLS forced");
  assert(!/TO service_role/.test(init!.replace(/--.*$/gm, "")), "no grant or policy for service_role (the shared login inherits it)");
  assert(/CREATE UNIQUE INDEX IF NOT EXISTS uq_data_export_jobs_active[^;]*WHERE state IN \('queued', 'running'\)/.test(init!), "one active export per person is an index");
  for (const o of ["data_export_files", "data_export_jobs", "data_export_private_sources"]) assert(new RegExp(`DROP (TABLE|FUNCTION) IF EXISTS public\\.${o}`).test(rev!), o);
  assert(/data_export_scopes/.test(rev!) && /data_export_formats/.test(rev!));
  const compose = await Deno.readTextFile(new URL("../../../docker-compose.yml", import.meta.url)).catch(() => "");
  if (compose) assert(compose.includes("793-init-data-export.sql"), "mounted at slot 793");
});

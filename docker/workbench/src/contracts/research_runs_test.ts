// deno test src/contracts/research_runs_test.ts - rwr-research-runs, no database: the grouping and counts, the one ownership
// query, the archive going through slot 640's functions only (never the table), the report-as-document seam, the contract
// document, the user-only rule and the slot's files. The database half (two identities, planted markers, the round trip) is
// the lab's: research_runs_integration_test.ts via contract-test/run-research-runs-tests.ps1.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createContractApp, openApiDocument } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import type { Identity } from "../middleware/identity.ts";
import { USER_ONLY } from "../middleware/identity.ts";
import { FOREIGN_JOB } from "../documents/ownership.ts";
import { OWN_QUERY } from "./repo/sessions.ts";
import { countsOf, groupOf, listRuns, OWN_RUNS_SQL, reportAsDocument, reportOf, runDetail, type RunRow, setArchived } from "./repo/research_runs.ts";
import { Conflict, NotFound } from "./repo/lifecycle.ts";

const WHO: Identity = { sub: "user-a", actor: "user-a", name: "A", key: "user-a" };
const src = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));
const docker = new URL("../../../", import.meta.url);
const haveRepo = (() => { try { Deno.statSync(new URL("init-research-run-views.sql", docker)); return true; } catch { return false; } })();
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, docker)).split("\r").join("");

const row = (over: Partial<RunRow> = {}): RunRow => ({
  id: "r", question: "q", topic: null, document: null, status: "done", group: "done", branches: 0,
  created_at: "t", finished_at: null, archived: false, archived_at: null, can_archive: true, ...over,
});

Deno.test("a run's group: queued, running (or an open branch), done, stopped", () => {
  assertEquals(groupOf("queued", 0), "queued");
  assertEquals(groupOf("running", 0), "running");
  assertEquals(groupOf("done", 2), "running", "a finished root with an open branch is still running");
  assertEquals(groupOf("done", 0), "done");
  assertEquals(groupOf("error", 0), "stopped");
  assertEquals(groupOf("cancelled", 0), "stopped");
});

Deno.test("counts: archived runs are counted apart and never in a state or in the total", () => {
  const c = countsOf([row({ group: "running" }), row({ group: "done" }), row({ group: "done", archived: true }), row({ group: "stopped" }), row({ group: "queued" })]);
  assertEquals(c, { running: 1, queued: 1, done: 1, stopped: 1, archived: 1, total: 4 });
});

Deno.test("the list asks the database for the identity seam's subject only, through one ownership query", async () => {
  const seen: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      seen.push({ sql, args });
      return Promise.resolve([
        { id: "a", status: "done", question: "A one", topic: "t", created_at: new Date("2026-11-01T10:00:00Z"), finished_at: null, branches: 0, open_branches: 0, document: null, archived_at: null },
        { id: "b", status: "running", question: "B", topic: null, created_at: new Date("2026-11-02T10:00:00Z"), finished_at: null, branches: 1, open_branches: 1, document: "documents/x.md", archived_at: new Date("2026-11-03T10:00:00Z") },
      ] as T[]);
    },
    tx: (fn) => fn(db),
  };
  const all = await listRuns(db, WHO, "all", 200);
  assertEquals(seen.length, 1, "one read, no per-run follow-up");
  assertEquals(seen[0].args[0], "user-a");
  assertEquals(all.counts, { running: 0, queued: 0, done: 1, stopped: 0, archived: 1, total: 1 }, "an archived running run is archived, not running");
  assertEquals((await listRuns(db, WHO, "active", 200)).runs.map((r) => r.id), ["a"]);
  assertEquals((await listRuns(db, WHO, "archived", 200)).runs.map((r) => r.id), ["b"]);
  // the ownership rule: prompt owner, the hand-back owner, or the ownerless default subject - and nothing else
  assert(/p\.owner_sub = \$1/.test(OWN_RUNS_SQL) && /run_owned_by\(j\.id, \$1\) = 'mine'/.test(OWN_RUNS_SQL) && !/EXISTS \(SELECT 1 FROM public\.run_handbacks_of/.test(OWN_RUNS_SQL) && /\$2::text = \$1/.test(OWN_RUNS_SQL));
  assert(/request_kind <> 'derived'/.test(OWN_RUNS_SQL), "an ownerless claim never takes a derived run");
  assert(!/FROM public\.research_run_views/.test(OWN_RUNS_SQL + src("repo/research_runs.ts")), "the table is reached through slot 640's functions only");
});

Deno.test("fix round 1 (case 4): a run's question is read through OWN_QUERY, and the ownerless arm never takes another owner's idea", () => {
  const flat = (x: string) => x.replace(/\s+/g, " ");
  const q = flat(OWN_QUERY("j", "$1", { sub: "", key: "" } as never, "$1"));
  assert(flat(OWN_RUNS_SQL).includes(`${q} AS question`), "the selected question IS the shared rule's text, not a copy");
  assert(!/j\.query/.test(OWN_RUNS_SQL.replace(q, "")), "no raw j.query outside the rule");
  const ownerless = OWN_RUNS_SQL;
  // review 1 R1: the ownerless arm applies the codebase's ONE foreign-job rule (no admin exemption), not a narrower copy
  assert(flat(ownerless).includes(`NOT ${flat(FOREIGN_JOB("j", "$1", "$5"))}`), "the WHERE is NOT FOREIGN_JOB(j, sub, key)");
  assert(/research_job_report_owner\(j\.id\)/.test(ownerless) && /inlet_ref ->> 'kind' = 'refinery'/.test(ownerless) && /user_document_listings/.test(ownerless), "report owner, refinery inlet and document inlet are all in it");
  assert(!/r\.query/.test(src("repo/research_runs.ts")), "the row shaper reads the already-filtered column");
});

Deno.test({ ignore: !haveRepo, name: "fix round 1 (tester gap): slot 640's run_view_archive checks the owner in SQL for prompt, hand-back, derived and idea runs", fn: () => {
  const sql = read("init-research-run-views.sql");
  const fn = sql.slice(sql.indexOf("FUNCTION public.run_view_archive"), sql.indexOf("FUNCTION public.run_view_unarchive"));
  assert(/research_prompts p WHERE p\.job_id = p_job AND p\.owner_sub <> p_sub/.test(fn), "the prompt owner");
  assert(/research_handbacks h WHERE h\.job_id = p_job AND h\.purpose = 'user-start' AND h\.owner_sub <> p_sub/.test(fn), "another person's hand-back");
  assert(/request_kind = 'derived'\)\s+AND NOT EXISTS \(SELECT 1 FROM public\.research_handbacks h WHERE h\.job_id = p_job AND h\.purpose = 'user-start' AND h\.owner_sub = p_sub\)/.test(fn), "a derived run needs the caller's own hand-back");
  assert(/public\.ideas i ON i\.id::text = j\.refinery_id::text WHERE j\.id = p_job AND i\.owner_sub <> p_sub/.test(fn), "another owner's idea");
}});

Deno.test("archive and unarchive: a run that is not the caller's is NotFound and nothing is written; a repeat is a Conflict", async () => {
  const writes: string[] = [];
  const mk = (owned: boolean, fnOk: boolean) => {
    const db: Db = {
      query: <T>(sql: string) => {
        if (/run_view_(un)?archive/.test(sql)) { writes.push(sql.replace(/\s+/g, " ").trim()); return Promise.resolve([{ ok: fnOk }] as T[]); }
        return Promise.resolve((owned ? [{ id: "r", status: "done", question: "q", topic: null, created_at: new Date(), finished_at: null, branches: 0, open_branches: 0, document: null, archived_at: null, can_archive: true }] : []) as T[]);
      },
      tx: (fn) => fn(db),
    };
    return db;
  };
  await assertRejects(() => setArchived(mk(false, true), WHO, "r", true), NotFound);
  assertEquals(writes.length, 0, "no write for another person's run");
  await assertRejects(() => setArchived(mk(true, false), WHO, "r", true), Conflict, "already archived");
  await assertRejects(() => setArchived(mk(true, false), WHO, "r", false), Conflict, "not archived");
  assertEquals(writes, ["SELECT public.run_view_archive($1, $2::uuid) AS ok", "SELECT public.run_view_unarchive($1, $2::uuid) AS ok"]);
});

Deno.test("rw-own-runs-complete: a run that can't be archived is refused with its own sentence, before any write; acting binds $6 and reads no owner-only text", async () => {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (/FROM public\.research_jobs j\b/.test(sql)) return Promise.resolve([{ id: "r", status: "done", question: "q", topic: null, created_at: new Date(), finished_at: null, branches: 0, open_branches: 0, document: null, archived_at: null, can_archive: false }] as T[]);
      if (/FROM public\.research_jobs WHERE coalesce/.test(sql)) return Promise.resolve([{ id: "r", result: { synthesis: "SHARED TEXT" } }] as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  await assertRejects(() => setArchived(db, WHO, "r", true), Conflict, "can't be archived");
  assert(!calls.some((c) => /run_view_archive/.test(c.sql)), "nothing is written");
  const acting = { ...WHO, actor: "lab-admin", impersonating: { reason: "x", since: "now" } } as Identity;
  const seam = { createOwnDocument: () => Promise.resolve({ path: "documents/user-a/x.md" }) };
  calls.length = 0;
  await reportAsDocument(db, seam, acting, "r");
  assert(!calls.some((c) => /inlet_private_job/.test(c.sql)), "the owner-only store is not read for a caller acting as the owner");
  assertEquals(calls.find((c) => /FROM public\.research_jobs j\b/.test(c.sql))!.args[5], true, "$6: acting");
  calls.length = 0;
  await reportAsDocument(db, seam, WHO, "r");
  assert(calls.some((c) => /inlet_private_job/.test(c.sql)), "the owner reads their own");
  assertEquals(calls.find((c) => /FROM public\.research_jobs j\b/.test(c.sql))!.args[5], false);
});

Deno.test("the report as a document: the owner's report only, one document through the seam, nothing else written", async () => {
  const sqls: string[] = [];
  const db: Db = {
    query: <T>(sql: string) => {
      sqls.push(sql);
      if (/FROM public\.research_jobs j\b/.test(sql)) return Promise.resolve([{ id: "r", status: "done", question: "How  do\nthe sensors compare?", topic: null, created_at: new Date(), finished_at: null, branches: 0, open_branches: 0, document: null, archived_at: null }] as T[]);
      if (/inlet_private_job/.test(sql)) return Promise.resolve([] as T[]);
      if (/FROM public\.research_jobs WHERE coalesce/.test(sql)) return Promise.resolve([{ id: "r", result: { prose: "", synthesis: "THE REPORT TEXT" } }] as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  const made: unknown[] = [];
  const seam = { createOwnDocument: (i: unknown, w: Identity) => { made.push([i, w.sub]); return Promise.resolve({ path: "documents/user-a/x.md" }); } };
  const d = await reportAsDocument(db, seam, WHO, "r");
  assertEquals(d, { path: "documents/user-a/x.md", title: "How do the sensors compare?" });
  assertEquals(made, [[{ title: "How do the sensors compare?", body: "THE REPORT TEXT\n", fields: { research_run: "r" } }, "user-a"]]);
  assert(!sqls.some((s) => /^\s*(INSERT|UPDATE|DELETE)/i.test(s)), "no database write");
  await assertRejects(() => reportAsDocument(db, {}, WHO, "r"), Error, "not available");
  assertEquals(reportOf({ prose: " ", synthesis: "" }), "");
  assertEquals(reportOf({ prose: "P", synthesis: "S" }), "P");
});

Deno.test("the contract document has the five routes, user-only, no MCP tool, and the list names no person", () => {
  const db: Db = { query: () => Promise.resolve([]), tx: (fn) => fn(db) };
  const doc = openApiDocument(createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.resolve([]), chunk: (s) => [s],
    mountsRoot: "/tmp", streamPollMs: 1000, log: () => {},
  })) as any;
  const P = "/workbench/contract/research/runs";
  assertEquals(doc.paths[P].get.operationId, "researchRuns");
  assertEquals(doc.paths[`${P}/{id}`].get.operationId, "researchRun");
  assertEquals(doc.paths[`${P}/{id}/archive`].post.operationId, "archiveResearchRun");
  assertEquals(doc.paths[`${P}/{id}/unarchive`].post.operationId, "unarchiveResearchRun");
  assertEquals(doc.paths[`${P}/{id}/document`].post.operationId, "researchRunDocument");
  for (const p of [P, `${P}/{id}`, `${P}/{id}/archive`, `${P}/{id}/unarchive`, `${P}/{id}/document`]) {
    for (const o of Object.values(doc.paths[p]) as any[]) assert(o["x-mcp-tool"] === undefined, "a person's runs are not an MCP read");
  }
  assertEquals((doc.paths[P].get.parameters ?? []).map((x: any) => x.name).sort(), ["limit", "view"]);
  assert(USER_ONLY.test(P) && USER_ONLY.test(`${P}/abc/archive`), "a service key has no runs (403)");
  const row = doc.components.schemas.ResearchRunRow;
  assertEquals(Object.keys(row.properties).sort(), ["archived", "archived_at", "branches", "can_archive", "created_at", "document", "finished_at", "group", "id", "question", "status", "topic"]);
});

Deno.test({ ignore: !haveRepo, name: "slot 640: one table, four functions, ob_workbench alone, no right on the table; revert drops them and nothing else; mounted after 420 and 480", fn: () => {
  const up = read("init-research-run-views.sql");
  assert(/PRIMARY KEY \(owner_sub, job_id\)/.test(up) && /ON DELETE CASCADE/.test(up));
  assert(/FORCE ROW LEVEL SECURITY/.test(up) && !/CREATE POLICY/.test(up), "forced RLS with no policy");
  assertEquals((up.match(/^SECURITY DEFINER$/gm) ?? []).length, 4);
  assert(/GRANT EXECUTE ON FUNCTION public\.%s TO ob_workbench/.test(up));
  assert(!/GRANT\s+[A-Z, ]+\s+ON\s+(TABLE\s+)?public\.research_run_views/i.test(up), "no grant on the table");
  assert(!/(UPDATE|DELETE FROM|INSERT INTO) public\.(research_jobs|claims|sources|claim_sources|research_job_events|research_handbacks)\b/.test(up), "no run, claim or source row is written");
  const down = read("revert-research-run-views.sql");
  const stmts = down.split("\n").filter((l) => /^(DROP|ALTER|REVOKE|DELETE|UPDATE)/i.test(l));
  assertEquals(stmts, [
    "DROP FUNCTION IF EXISTS public.run_view_archive(TEXT, UUID);", "DROP FUNCTION IF EXISTS public.run_view_unarchive(TEXT, UUID);",
    "DROP FUNCTION IF EXISTS public.run_views_of(TEXT);", "DROP FUNCTION IF EXISTS public.run_handbacks_of(TEXT);", "DROP TABLE IF EXISTS public.research_run_views;",
  ]);
  const compose = read("docker-compose.yml");
  const nums = compose.split("\n").filter((l) => /docker-entrypoint-initdb\.d\/\d{3}-/.test(l)).map((l) => /initdb\.d\/(\d{3})-/.exec(l)![1]);
  assert(/640-init-research-run-views\.sql/.test(compose));
  assert(nums.indexOf("640") > nums.indexOf("420") && nums.indexOf("640") > nums.indexOf("480") && nums.indexOf("640") > nums.indexOf("600"));
  assertEquals(nums.filter((n) => n === "640").length, 1);
} });

// review 2 R2: the prompt and hand-back arms are filtered by FOREIGN_JOB too, and the card's own foreign flag is a second guard
// (defence in depth) that detail, document and archive all honour - removing either goes red here, without the lab.
Deno.test("review 2 R2: FOREIGN_JOB filters the whole WHERE, and a foreign card is a 404 for detail, document, archive and unarchive", async () => {
  const flat = (x: string) => x.replace(/\s+/g, " ");
  const where = flat(OWN_RUNS_SQL.slice(OWN_RUNS_SQL.indexOf("WHERE j.parent_job_id IS NULL")));
  const rule = `AND NOT ${flat(FOREIGN_JOB("j", "$1", "$5"))}`;
  const at = where.indexOf(rule);
  assert(at > where.indexOf("run_started_by(j.id, $1)") && at > where.indexOf("p.owner_sub = $1"), "the rule comes after the prompt arm and the hand-back arm, over all of them");
  const own = { id: "r", status: "done", question: "q", topic: null, created_at: new Date(), finished_at: null, branches: 0, open_branches: 0, document: null, archived_at: null };
  const mk = (foreign: boolean) => {
    const db: Db = {
      query: <T>(sql: string) => {
        if (/run_view_(un)?archive/.test(sql)) return Promise.resolve([{ ok: true }] as T[]);
        if (/FROM public\.research_jobs WHERE coalesce/.test(sql)) return Promise.resolve([{ id: "r", result: { synthesis: "FOREIGN-MARKER" } }] as T[]);
        if (/AS foreign_/.test(sql)) return Promise.resolve([{ ...own, foreign_: foreign }] as T[]); // the sessions card's own read
        return Promise.resolve([own] as T[]); // the ownership query lists it
      },
      tx: (fn) => fn(db),
    };
    return db;
  };
  const made: unknown[] = [];
  const seam = { createOwnDocument: (i: unknown) => { made.push(i); return Promise.resolve({ path: "documents/user-a/x.md" }); } };
  // the control: a card that is not foreign opens, so the 404s below come from the foreign flag alone
  assertEquals((await reportAsDocument(mk(false), seam, WHO, "r")).path, "documents/user-a/x.md");
  assertEquals(made.length, 1);
  assert((await runDetail(mk(false), WHO, "r", "")) !== null, "the control: detail opens");
  assertEquals(await runDetail(mk(true), WHO, "r", ""), null, "detail of a foreign card is null (404)");
  await assertRejects(() => reportAsDocument(mk(true), seam, WHO, "r"), NotFound);
  await assertRejects(() => setArchived(mk(true), WHO, "r", true), NotFound);
  await assertRejects(() => setArchived(mk(true), WHO, "r", false), NotFound);
  assertEquals(made.length, 1, "no document was made for a foreign card");
});

Deno.test("rw-report-never-empty: a run whose report could not be written shows the notice first, then its findings, in the workbench", () => {
  const notice = "**The readable report could not be written. The findings follow.**";
  const stored = { prose: `${notice}\n\n[SOURCED] A finding. [Source 1]`, synthesis: "[SOURCED] A finding. [Source 1]" };
  assertEquals(reportOf(stored).split("\n")[0], notice);
  // an older run with no prose still reads its findings (the rewrite step puts a report there)
  assertEquals(reportOf({ prose: "", synthesis: stored.synthesis }), stored.synthesis);
});

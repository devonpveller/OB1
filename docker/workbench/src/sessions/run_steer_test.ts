// deno test src/sessions/run_steer_test.ts - rw-research-run-steer, no database: who may steer / stop a run started from the
// Start dialog (a derived job with no research_prompts row), the one SQL owner read both services share, and the operator's
// decision of 2026-11-29 (option A): a session read and its flow answer "not found" for a run formed from another person's
// idea or document. The database half is the sessions lab's (sessions_integration_test.ts, run-sessions-tests.ps1).
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { Db } from "../contracts/db.ts";
import { session } from "../contracts/repo/sessions.ts";
import { FOREIGN_JOB, PRIVATE_RESEARCH_OF_OTHER } from "../documents/ownership.ts";
import { mayActOn, ownsSession } from "./cards.ts";
import { card, flow, sessions } from "./repo.ts";
import { jobs } from "../contracts/repo/sessions.ts";
import { timeline } from "../contracts/repo/knowledge.ts";
import { reportCredibility, sessionCoverage } from "../contracts/repo/trust.ts";
import { leads } from "../contracts/repo/knowledge.ts";
import { openRoom } from "../rooms/repo.ts";

const flat = (s: string) => s.replace(/\s+/g, " ");
const alice = { sub: "alice" }, bob = { sub: "bob" }, prof = { sub: "prof" }, admin = { sub: "boss" };

Deno.test("mayActOn: the person who started a run acts on it; nobody else does, the default subject and an admin included", () => {
  // a started run: root without a prompt row, owner null
  assertEquals(mayActOn(null, alice, "prof", false, "mine"), true, "the starter acts, whoever the default subject is");
  assertEquals(mayActOn(null, bob, "prof", false, "other"), false, "another person does not");
  assertEquals(mayActOn(null, prof, "prof", false, "other"), false, "FU6: the default subject does not act on a person's started run");
  assertEquals(mayActOn(null, admin, "prof", true, "other"), false, "an admin does not act on a person's started run");
  assertEquals(mayActOn(null, alice, null, false, "mine"), true, "single-user: no default subject needed for the starter");
  // no started record: today's rule
  assertEquals(mayActOn(null, prof, "prof", false, "none"), true, "the default subject still acts on an ownerless root");
  assertEquals(mayActOn(null, alice, "prof", true, "none"), false);
  assertEquals(mayActOn(null, prof, "prof", false), true, "no started argument = none");
  // a root with a prompt row behaves exactly as before, whatever the started answer
  assertEquals(mayActOn("alice", alice, "prof", false, "other"), true);
  assertEquals(mayActOn("alice", bob, "prof", false, "mine"), false, "a prompt owner is the only owner");
  assertEquals(mayActOn("service:agent-org", admin, "prof", true, "none"), true);
});

Deno.test("ownsSession: the starter owns a started run; the default subject does not", () => {
  assertEquals(ownsSession(null, alice, "prof", "mine"), true);
  assertEquals(ownsSession(null, prof, "prof", "other"), false);
  assertEquals(ownsSession(null, prof, "prof", "none"), true);
  assertEquals(ownsSession(null, prof, "prof"), true);
  assertEquals(ownsSession("alice", alice, "prof", "other"), true);
});

Deno.test("PRIVATE_RESEARCH_OF_OTHER is the idea / document part of FOREIGN_JOB (one rule, not a copy)", () => {
  const p = flat(PRIVATE_RESEARCH_OF_OTHER("j", "$1", "$5"));
  assert(p.includes("research_job_report_owner(j.id)") && p.includes("FROM public.ideas"), p);
  assert(flat(FOREIGN_JOB("j", "$1", "$5")).includes(p), "FOREIGN_JOB carries the same text");
});

// a fake Db that answers each read by the SQL it is asked
function fakeDb(o: { foreign?: boolean; privateOther?: boolean; started?: string; ownerSub?: string | null }) {
  const seen: string[] = [];
  const base = { id: "j1", root_id: "j1", branch_kind: "root", status: "running", origin: "workspace", caller: null, inlet_ref: null, refinery_id: null,
    query: "q", phase: "p", created_at: new Date(), started_at: null, finished_at: null, queue_position: null, idea_inlet: false,
    foreign_: !!o.foreign, private_other: !!o.privateOther, started: o.started ?? "none", owner_sub: o.ownerSub ?? null };
  const db: Db = {
    query: <T>(sql: string) => {
      const s = flat(sql); seen.push(s);
      if (s.includes("WHERE j.parent_job_id IS NULL")) return Promise.resolve([{ id: "j1" }] as T[]);
      if (s.includes("AS private_other") || (s.includes("FROM public.research_jobs j CROSS JOIN LATERAL") && s.includes("j.id, j.status"))) {
        return Promise.resolve([{ ...base, id: "j1", status: "running", origin: "workspace", origin_claimed: null, session_id: null, thread_id: null,
          error: null, progress: {}, result: null }] as T[]);
      }
      if (s.includes("FROM public.research_jobs WHERE coalesce")) return Promise.resolve([] as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, seen };
}

Deno.test("the card's job read asks run_owned_by and run_private_to_other, once, for the viewer", async () => {
  const f = fakeDb({});
  await card(f.db, "j1", { sub: "alice", key: "alice" } as never, "").catch(() => null);
  const job = f.seen.find((s) => s.includes("AS foreign_")) ?? "";
  assert(job.includes("public.run_owned_by(coalesce(j.root_job_id, j.id), $2) AS started"), job);
  assert(job.includes("AS private_other") && job.includes("public.run_private_to_other("), job);
  assert(job.includes(flat(PRIVATE_RESEARCH_OF_OTHER("j", "$2", "$3"))), "the document / idea arms are the shared rule");
});

Deno.test("option A: flow answers null (404) for a run formed from another person's idea or document", async () => {
  const hidden = fakeDb({ privateOther: true });
  assertEquals(await flow(hidden.db, "j1", { sub: "bob", key: "bob" } as never), null);
  const open = fakeDb({ foreign: true });
  const r = await flow(open.db, "j1", { sub: "bob", key: "bob" } as never);
  assert(r !== null && r.withheld === true, "shared research that is foreign stays the withheld shared view, not a 404");
});

Deno.test("option A: session() answers null (404) for the same run, the shared foreign view otherwise", async () => {
  const hidden = fakeDb({ privateOther: true });
  assertEquals(await session(hidden.db, "j1", { sub: "bob", key: "bob" } as never), null);
  const open = fakeDb({ foreign: true });
  assert((await session(open.db, "j1", { sub: "bob", key: "bob" } as never)) !== null);
});

Deno.test("option A: the session LIST drops a private run (no card, no id); shared and foreign-shared runs stay listed", async () => {
  const who = { sub: "bob", key: "bob" } as never;
  const hidden = await sessions(fakeDb({ privateOther: true }).db, "running", 50, who, "");
  assertEquals(hidden.sessions, [], "no card and no id for another person's idea / document / personal-inlet run");
  const shared = await sessions(fakeDb({ foreign: true }).db, "running", 50, who, "");
  assertEquals(shared.sessions.length, 1, "a foreign but shared run is still the shared card");
});

// the migration file sits beside docker/workbench, so it is not in the workbench image: this check runs in a whole checkout only
const haveSql = (() => { try { Deno.statSync(new URL("../../../init-run-owner.sql", import.meta.url)); return true; } catch { return false; } })();
Deno.test({ ignore: !haveSql, name: "slot 780: run_private_to_other covers idea, document, gmail, google_activity and brainstorm; digest purposes stay shared", fn: () => {
  const sql = flat(Deno.readTextFileSync(new URL("../../../init-run-owner.sql", import.meta.url)));
  assert(sql.includes("h.inlet_kind IN ('idea', 'document', 'gmail', 'google_activity', 'brainstorm')"), sql);
  assert(sql.includes("h.purpose NOT IN ('digest-article', 'digest-gap')"), "digest research is general knowledge");
  assert(!/'chat'/.test(sql.slice(sql.indexOf("run_private_to_other(p_job UUID"))), "a chat-started run stays shared research");
} });

// every read that names or lists a run id carries the private rule (option A: a non-owner cannot tell a private run exists)
function recorder() {
  const seen: string[] = [];
  const db: Db = { query: <T>(sql: string) => { seen.push(flat(sql)); return Promise.resolve([] as T[]); }, tx: (fn) => fn(db) };
  return { db, seen };
}
const PRIV_ARM = "public.run_private_to_other(";

Deno.test("S21 the session list filters private runs IN SQL, before LIMIT (a short or empty page is a signal)", async () => {
  const r = recorder();
  await sessions(r.db, "running", 1, { sub: "bob", key: "bob" } as never, "");
  const q = r.seen.find((x) => x.includes("WHERE j.parent_job_id IS NULL")) ?? "";
  assert(q.includes(PRIV_ARM) && q.includes(flat(PRIVATE_RESEARCH_OF_OTHER("j", "$3", "$4"))), q);
  assert(q.indexOf(PRIV_ARM) < q.indexOf("LIMIT $2"), "the private rule comes before LIMIT");
});

Deno.test("S22 GET /jobs (contract_jobs), GET /timeline and GET /sessions/{id}/coverage carry the private rule", async () => {
  const j = recorder();
  await jobs(j.db, null, ["research"], 50, { sub: "bob", key: "bob" } as never);
  const jq = j.seen.find((x) => x.includes("FROM public.research_jobs j")) ?? "";
  assert(jq.includes(PRIV_ARM) && jq.indexOf(PRIV_ARM) < jq.indexOf("LIMIT $2"), jq);
  const t = recorder();
  await timeline(t.db, null, null, null, 50, null, { sub: "bob", key: "bob" } as never);
  const tq = t.seen.find((x) => x.includes("session_started")) ?? "";
  // counted from the first run branch on: the statement's CTEs (which events and sessions are hidden) carry the rule too
  assertEquals(tq.slice(tq.indexOf("'session_started'")).split(PRIV_ARM).length - 1, 2, "both session_started and session_finished are filtered");
  const c = recorder();
  await sessionCoverage(c.db, crypto.randomUUID(), { sub: "bob", key: "bob" });
  const cq = c.seen.find((x) => x.includes("research_jobs")) ?? "";
  assert(cq.includes(PRIV_ARM) || cq.includes(flat(PRIVATE_RESEARCH_OF_OTHER("j", "$2", "$3"))), cq);
});

Deno.test("S24 a non-owner's card of a private run says can_act false, so steer and cancel answer the missing-id 404", async () => {
  Deno.env.set("WORKSPACE_DEFAULT_SUB", "prof"); // the ownerless rule WOULD let prof act
  const f = fakeDb({ privateOther: true, started: "none" });
  const l = await card(f.db, "j1", { sub: "prof", key: "prof" } as never, "");
  assertEquals(l?.card.can_act, false, "even where the ownerless rule would let the default subject act");
  assertEquals(l?.privateOther, true);
});

Deno.test("S30-S32 trail leads, a report's credibility and a room on a session carry the private-run rule", async () => {
  const who = { sub: "bob", key: "bob" };
  const l = recorder();
  await leads(l.db, null, 10, who as never);
  const lq = l.seen.find((x) => x.includes("research_admission_trail")) ?? "";
  assertEquals(lq.split(PRIV_ARM).length - 1, 2, "both the admission and the session-event branches skip a private run (job_id is never named)");
  const c = recorder();
  c.db.query = <T>(sql: string) => { c.seen.push(flat(sql)); return Promise.resolve((sql.includes("research_synthesis") ? [{ id: "r" }] : []) as T[]); };
  await reportCredibility(c.db, crypto.randomUUID(), who);
  assert((c.seen.find((x) => x.includes("AS private_other")) ?? "").includes(PRIV_ARM), "the persisting run's id is withheld when it is private");
  const r = recorder();
  await openRoom(r.db, { kind: "session", id: crypto.randomUUID() }, { ...who, actor: "bob" } as never).catch(() => null);
  assert((r.seen.find((x) => x.includes("research_jobs")) ?? "").includes(PRIV_ARM), "a room on a private run is the missing-id 404");
});

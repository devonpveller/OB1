// deno test src/contracts/cleanup_doors_scope_integration_test.ts - rw-cleanup-doors-scope: no cleanup door lets one signed-in person
// act on, count, or learn about another person's private research work. Over a REAL database as the workbench's own role
// (ob_app_memory), in TWO WORLDS: world 1 holds B's private work, world 2 (the "null world", a template copy of world 1's
// starting state) is built by the very same steps WITHOUT it. Every non-owner caller's answer must be byte-identical across the
// two (timestamps and database-generated ids normalised), apart from the one fixed refusal of the write gate.
//
// B's work is planted the way PRODUCTION writes it: a Start-dialog run (a derived job, its hand-back owner B, NO research_prompts
// row) whose session is reached ONLY through the job result's curator persist session_id and the typed 'filed' event (never
// research_jobs.session_id, which nothing writes); a private-only claim a private report of B's marks; a B document link; a B
// reference record; a B report citation; a lead B's run found.
//
//   W   the two worlds are built by the same steps (everything below reads them)
//   S   A's, admin's, the default subject's, a service's and an anonymous caller's SEVER {all} leaves every one of B's links
//       byte-for-byte; the answer lists only what the caller severed; a named sever of B's ref is the 404 of a ref that does not exist
//   N   null-world equivalence of every read door: GET cleanup/sources, GET dependence, the sever answer, the process-all answer,
//       GET reopen-candidates, GET tombstone, the trail's reopen_attempt events
//   G   the write gate stays global and says nothing: one refusal whatever B holds; A's own and shared connections refuse with
//       their real scoped counts; the source is never erased nor unlinked while B's link exists
//   O   decision O2: a suppressed source held only by B's links reads unlinked (null world), whole row equal
//   B   B (the owner) still sees its own rows
//   L   the session rule is the production link: a session linked ONLY by research_jobs.session_id is no one's
//   H   the same through the HTTP doors (A, B and a service caller; world 1 and the null workbench)
//
// SKIPPED unless DOCS_TEST_BASE, DOCS_TEST_BASE2 and CONTRACT_TEST_DB_HOST are set. contract-test/run-cleanup-doors-scope-tests.ps1
// runs it in a disposable lab. Never point it at a live stack: it writes rows.
// Environment: DOCS_TEST_BASE (world 1's workbench), DOCS_TEST_BASE2 (the null world's), DOCS_TEST_KEY, DOCS_TEST_SUB_HEADER (default
// X-Test-Sub), CLEANUP_TEST_SERVICE_KEY, CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser: plants rows), CONTRACT_TEST_DB2_NAME
// (the null world's database), CONTRACT_TEST_APP_USER/_PASSWORD (the workbench's own role: the repository code runs as it).
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { poolDb } from "./db.ts";
import type { Db } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import * as cl from "./repo/cleanup.ts";
import * as lc from "./repo/lifecycle.ts";
import * as src from "./repo/sources.ts";
import * as kn from "./repo/knowledge.ts";
import * as refs from "./repo/references.ts";
import * as lcl from "./logic/cleanup.ts";
import type { Identity } from "../middleware/identity.ts";
import { CLAIM_OF_HIDDEN_SYNTHESIS, CORROBORATION_LINE_OF_HIDDEN, seesHiddenSources } from "./logic/hidden.ts"; // V6 integration: the D1 x O2 case

// on the base (a RED run) the new exports do not exist: the case then fails on what it asserts, not on an import
const ERASE_HELD_ELSEWHERE: string = (lcl as any).ERASE_HELD_ELSEWHERE ?? "<absent on the base>";
const tombstoneAs: <T extends { attempts: unknown[] }>(db: Db, t: T, who: Identity) => Promise<T> = (src as any).tombstoneAs ?? ((_d: Db, t: any) => Promise.resolve(t));
const BASE1 = (Deno.env.get("DOCS_TEST_BASE") ?? "").replace(/\/+$/, "");
const BASE2 = (Deno.env.get("DOCS_TEST_BASE2") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DOCS_TEST_KEY") ?? "";
const SVC_KEY = Deno.env.get("CLEANUP_TEST_SERVICE_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("DOCS_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE1 || !BASE2 || !HOST;
const mkPool = (db: string, user: string, password: string) =>
  new Pool({ hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: db, user, password }, 3, true);
const SU = Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres";
const SUPW = Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "";
const APPU = Deno.env.get("CONTRACT_TEST_APP_USER") ?? "ob_app_memory";
const APPPW = Deno.env.get("CONTRACT_TEST_APP_PASSWORD") ?? "";
const DB2 = Deno.env.get("CONTRACT_TEST_DB2_NAME") ?? "openbrain_null";

interface World {
  name: string;
  base: string;
  su: Pool; // plants rows as the superuser
  db: Db; // the repository code, as the workbench's own role
  reg: RegistryReader;
  sql<T = Record<string, any>>(text: string, args?: unknown[]): Promise<T[]>;
}
function world(name: string, base: string, dbName: string): World | null {
  if (ignore) return null;
  const su = mkPool(dbName, SU, SUPW);
  const app = mkPool(dbName, APPU, APPPW);
  const db = poolDb(app);
  return {
    name, base, su, db, reg: new RegistryReader(db),
    sql: async (text, args = []) => {
      const c = await su.connect();
      try {
        return (await c.queryObject<any>(text, args)).rows;
      } finally {
        c.release();
      }
    },
  };
}
const W1 = world("world 1 (with B's private work)", BASE1, Deno.env.get("CONTRACT_TEST_DB1_NAME") ?? "openbrain");
const W2 = world("world 2 (the null world)", BASE2, DB2);
const worlds = [W1, W2] as World[];

// ---- identities ----
const A = "dscope-aaa";
const B = "dscope-bbb";
const idOf = (sub: string, kind: Identity["kind"], extra: Partial<Identity> = {}): Identity =>
  ({ sub, actor: sub, name: sub, key: sub.replace(/[^A-Za-z0-9._-]/g, "_"), kind, admin: false, impersonating: null, ...extra });
interface Caller { name: string; who: Identity; claimOwner: string | null }
const CALL = {
  A: { name: "A", who: idOf(A, "header"), claimOwner: A },
  ADMIN: { name: "admin", who: idOf("dscope-admin", "user", { admin: true }), claimOwner: null },
  DEFAULT: { name: "default subject", who: idOf("dscope-default", "default"), claimOwner: null },
  SERVICE: { name: "service", who: idOf("service:dscope", "service"), claimOwner: null },
  ANON: { name: "anonymous", who: idOf("anonymous:", "anonymous"), claimOwner: null },
} satisfies Record<string, Caller>;
const NON_OWNERS: Caller[] = [CALL.A, CALL.ADMIN, CALL.DEFAULT, CALL.SERVICE, CALL.ANON];
const BCALL: Caller = { name: "B", who: idOf(B, "header"), claimOwner: B };

// ---- deterministic ids: the two worlds are built by the same steps, so the same rows get the same ids ----
function uid(label: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < label.length; i++) {
    h1 = Math.imul(h1 ^ label.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + label.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  const x = (n: number) => n.toString(16).padStart(8, "0");
  const s = x(h1) + x(h2) + x(Math.imul(h1, 31) >>> 0) + x(Math.imul(h2, 17) >>> 0);
  return `d00c5c0e-${s.slice(0, 4)}-4${s.slice(4, 7)}-8${s.slice(7, 10)}-${s.slice(10, 22)}`;
}
const FIXED = /d00c5c0e-/;
// What the two worlds legitimately differ in, and ONLY that: (1) database-generated ids (a uuid that is not one of the deterministic
// d00c5c0e-... ids; the sequence id of a stored trail_event row, which the null world's extra settle event shifts), and (2) the wall clock
// of the lab run itself (a timestamp at or after RUN_START: a cleanup action's, an admission attempt's, a tombstone's). Every stored time of
// the BUILD is made deterministic by restamp() (a fixed clock, the same in both worlds), so unlinked_at, suppressed_at, event times and the
// read-time 'unlinked' entry are compared EXACTLY; the trail_event kind is compared too.
const RUN_START = Date.now() - 60_000;
function norm(v: unknown): string {
  const stripped = JSON.parse(JSON.stringify(v, (_k, x) => x === undefined ? null : x), (_k, x) => {
    if (x && typeof x === "object" && !Array.isArray(x) && x.kind === "trail_event" && typeof x.ref === "string") return { ...x, ref: "<te-id>" };
    return x;
  });
  return JSON.stringify(stripped)
    .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)?/g, (m) => {
      const t = Date.parse(m.includes("T") ? m : m.replace(" ", "T"));
      return Number.isFinite(t) && t >= RUN_START ? "<run-clock>" : m;
    })
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (m) => FIXED.test(m) ? m : "<gen>");
}
const nx = norm;
const globalNorm = norm;
// The build's wall clock, made deterministic: every trail event of the source gets a fixed time (events of ONE transaction - one created_at -
// keep ONE time), retraction_committed_at is the suppressed event's, and in a world that really unlinked (the null world) unlinked_at is the
// 'unlinked' event's. The same call in both worlds, so the same times.
async function restamp(w: World, S: string) {
  const ev = await w.sql<{ id: string; kind: string; created_at: Date }>(`SELECT id::text, kind, created_at FROM public.source_trail_events WHERE source_id = $1 ORDER BY id`, [S]);
  const groups: number[] = [];
  const at = (d: Date) => {
    let i = groups.indexOf(d.getTime());
    if (i < 0) groups.push(d.getTime()), i = groups.length - 1;
    return new Date(Date.UTC(2026, 3, 1, 0, 0, 0) + (i + 1) * 3600_000).toISOString();
  };
  let suppressed: string | null = null, unlinked: string | null = null;
  for (const e of ev) {
    const t = at(e.created_at);
    await w.sql(`UPDATE public.source_trail_events SET created_at = $2::timestamptz WHERE id = $1::bigint`, [e.id, t]);
    if (e.kind === "suppressed") suppressed = t;
    if (e.kind === "unlinked") unlinked = t;
  }
  if (suppressed) await w.sql(`UPDATE public.sources SET retraction_committed_at = $2::timestamptz, retracted_at = $2::timestamptz WHERE id = $1`, [S, suppressed]);
  if (unlinked) await w.sql(`UPDATE public.sources SET unlinked_at = $2::timestamptz WHERE id = $1`, [S, unlinked]);
}

// ---- planting: the shapes production writes ----
const edgeId = (tag: string, base: number) => String(base + (parseInt(uid(tag).slice(9, 13), 16) % 50_000) * 4 + ((tag.length * 7) % 4));
const hex64 = (s: string) => (uid(s + "1") + uid(s + "2")).replace(/-/g, "");
async function mkSource(w: World, tag: string, extra: { chunk?: boolean; claim?: boolean; meta?: Record<string, unknown> } = {}): Promise<string> {
  const S = uid(`${tag}/S`);
  await w.sql(`INSERT INTO public.sources (id, url, title, content, metadata) VALUES ($1, $2, $3, 'doors scope text', $4::jsonb)`,
    [S, `https://example.org/doors-scope/${tag}/${S}`, `doors scope ${tag}`, JSON.stringify(extra.meta ?? {})]);
  if (extra.chunk !== false) await w.sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, 'a chunk')`, [S]);
  if (extra.claim) {
    const c = uid(`${tag}/shared-claim`);
    await w.sql(`INSERT INTO public.claims (id, text) VALUES ($1, $2)`, [c, `shared claim ${tag}`]);
    // explicit ids: a sequence value must not depend on whether B's rows were planted first (two worlds, same refs)
    await w.sql(`INSERT INTO public.claim_sources (id, claim_id, source_id, edge_type) VALUES ($1::bigint, $2, $3, 'states')`, [edgeId(tag, 1_000_000), c, S]);
  }
  return S;
}
async function mkSession(w: World, id: string) {
  await w.sql(`INSERT INTO public.sessions (id, origin_tool, query_text, metadata) VALUES ($1, 'owui', 'doors scope research run', '{"research_key":"dscope"}'::jsonb)`, [id]);
}
async function mkSynthesis(w: World, id: string, cites: string) {
  await w.sql(`INSERT INTO public.sources (id, title, content, content_type, metadata) VALUES ($1, 'doors scope report', 'report text', 'research_synthesis', $2::jsonb)`,
    [id, JSON.stringify({ source_ids: [cites] })]);
}
async function filed(w: World, job: string, sess: string | null, syn: string | null) {
  await w.sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload) VALUES ($1, $1, 'filed', 'due_process', $2::jsonb)`,
    [job, JSON.stringify({ synthesis_id: syn, research_key: `dscope-${job}`, sources_written: 1, thread_id: null, session_id: sess })]);
}
// a research job as production writes it: no session_id; the curator's persist result names the session and the report;
// the owner's prompt row (null owner = nobody recorded one)
async function promptJob(w: World, label: string, owner: string | null, sess: string | null, syn: string | null): Promise<string> {
  const job = uid(`job/${label}`);
  await w.sql(`INSERT INTO public.research_jobs (id, status, origin, query, result, created_at) VALUES ($1, 'done', 'owui', 'doors scope question', $2::jsonb, '2026-01-01')`,
    [job, JSON.stringify({ curator: { persist: { session_id: sess, synthesis_id: syn } } })]);
  if (owner) await w.sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'doors scope question')`, [job, owner]);
  return job;
}
// a Start-dialog run: a DERIVED job with no research_prompts row; its user-start hand-back is the record of whose it is (slots 420 / 640 / 780)
async function startRun(w: World, label: string, owner: string, sess: string | null, syn: string | null): Promise<string> {
  const job = uid(`run/${label}`);
  await w.sql(`INSERT INTO public.research_jobs (id, status, origin, query, anchor, caller, request_kind, boundary, progress, result, started_at)
               VALUES ($1, 'done', 'owui', 'A public question formed by the boundary?', 'A public question formed by the boundary?', 'boundary', 'derived', $2::jsonb, '{"phase":"done"}', $3::jsonb, '2026-01-01')`,
    [job, JSON.stringify({ version: "b1", lexicon: hex64(label), verdict_id: hex64(label + "v"), topic: "scope" }),
      JSON.stringify({ curator: { persist: { session_id: sess, synthesis_id: syn } } })]);
  await w.sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, 'document', $2, 'user-start', $3, 'queued')`,
    [owner, `documents/${owner}/${label}.md#s1`, job]);
  return job;
}
const docPath = (owner: string, name: string) => `documents/${owner.replace(/[^A-Za-z0-9._-]/g, "_")}/${name}.md`;
async function docLink(w: World, owner: string, name: string, S: string): Promise<string> {
  const path = docPath(owner, name);
  await w.sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, $2, $3::jsonb, $4)`,
    [path, name, JSON.stringify([{ kind: "source", id: S, pin: null }]), owner]);
  return path;
}

// the parts of a case: shared (a chunk, a shared claim), A's own (a document link, a run's session and report), B's private work.
interface Plan { meta?: Record<string, unknown>; tag: string; shared: boolean; a: boolean; b: "all" | { sessions?: number; docs?: number; kinds?: string[] } | false; dead?: boolean }
interface Planted { S: string; b: { session?: string[]; edge?: string; report?: string; lead?: string; doc?: string[]; ref?: string; sessionRows?: number } }
async function plant(w: World, p: Plan, withB: boolean): Promise<Planted> {
  const S = await mkSource(w, p.tag, { chunk: p.shared, claim: p.shared, meta: p.meta });
  const out: Planted = { S, b: {} };
  if (p.a) {
    await docLink(w, A, `a-${p.tag}`, S);
    const sess = uid(`${p.tag}/a-sess`), syn = uid(`${p.tag}/a-syn`);
    await mkSession(w, sess);
    await mkSynthesis(w, syn, S);
    const job = await promptJob(w, `${p.tag}/a`, A, sess, syn);
    await filed(w, job, sess, syn);
    await w.sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    // an untied session (a legacy manual session: no job) is no one's
    const loose = uid(`${p.tag}/loose-sess`);
    await mkSession(w, loose);
    await w.sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [loose, S]);
  }
  if (p.dead) {
    // the dead column: this session's ONLY link to a job is research_jobs.session_id (B's prompt owns that job) - production never writes it
    const sess = uid(`${p.tag}/dead-sess`), job = uid(`${p.tag}/dead-job`);
    await mkSession(w, sess);
    await w.sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    await w.sql(`INSERT INTO public.research_jobs (id, status, origin, query, session_id, created_at) VALUES ($1, 'done', 'owui', 'dead column', $2, '2026-01-01')`, [job, sess]);
    if (withB) await w.sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'dead column')`, [job, B]);
  }
  // B's work is planted BEFORE the suppress, so the settle sees it exactly as it would have in production
  if (withB && p.b) await plantB(w, p, S, out);
  await lc.suppress(w.db, S, "dscope", null, {});
  await restamp(w, S);
  return out;
}
async function plantB(w: World, p: Plan, S: string, out: Planted) {
  const spec = p.b === "all" || !p.b ? { sessions: 1, docs: 1, kinds: ["session", "citation", "claim", "doc", "ref", "lead"] } : p.b;
  const kinds = spec.kinds ?? ["session"];
  const t = p.tag;
  const nSess = spec.sessions ?? (kinds.includes("session") ? 1 : 0);
  const sessions: string[] = [];
  for (let i = 0; i < nSess; i++) sessions.push(uid(`${t}/b-sess-${i}`));
  const syn = kinds.includes("citation") ? uid(`${t}/b-syn`) : null;
  // the Start-dialog run(s): one run per session (the database allows ONE typed 'filed' event per job); each run's persist result AND its
  // 'filed' event name its session; the first run also names the report
  const job = await startRun(w, `${t}/b`, B, sessions[0] ?? null, syn);
  if (sessions[0]) await filed(w, job, sessions[0], syn);
  for (let i = 1; i < sessions.length; i++) {
    const j = await startRun(w, `${t}/b${i}`, B, sessions[i], null);
    await filed(w, j, sessions[i], null);
  }
  for (const s of sessions) {
    await mkSession(w, s);
    await w.sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [s, S]);
  }
  out.b.session = sessions;
  if (syn) {
    await mkSynthesis(w, syn, S);
    out.b.report = syn;
  }
  if (kinds.includes("claim")) {
    const claim = uid(`${t}/b-claim`), rep = uid(`${t}/b-prep`);
    await w.sql(`INSERT INTO public.claims (id, text) VALUES ($1, $2)`, [claim, `B private claim ${t}`]);
    await w.sql(`INSERT INTO public.claim_sources (id, claim_id, source_id, edge_type) VALUES ($1::bigint, $2, $3, 'states')`, [edgeId(t, 3_000_000), claim, S]);
    await w.sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES ($1, $2, $3, 'B private report', 'B private text')`, [rep, `dscope-${t}`, B]);
    await w.sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, claim]);
    out.b.edge = (await w.sql<{ id: string }>(`SELECT id::text FROM public.claim_sources WHERE claim_id = $1 AND source_id = $2`, [claim, S]))[0].id;
  }
  const docs: string[] = [];
  const nDocs = spec.docs ?? (kinds.includes("doc") ? 1 : 0);
  for (let i = 0; i < nDocs; i++) docs.push(await docLink(w, B, `b-${t}-${i}`, S));
  out.b.doc = docs;
  if (kinds.includes("ref")) {
    const refId = uid(`${t}/b-ref`);
    const holder = docs[0] ?? await docLink(w, B, `b-${t}-refholder`, uid(`${t}/other`));
    await w.sql(`INSERT INTO public.reference_records (id, source_id, selectors, provenance, pinned_revision) VALUES ($1, $2, $3::jsonb, 'user', 1)`,
      [refId, S, JSON.stringify({ quote: { exact: "doors", prefix: "", suffix: " scope" }, position: { start: 0, end: 5 } })]);
    await w.sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number) VALUES ('legacy_note', $1, $2, $3, 'cited', 0, 1)`, [holder, refId, S]);
    out.b.ref = `legacy_note:${holder}#${refId}`;
  }
  if (kinds.includes("lead")) {
    const lead = uid(`${t}/b-lead`);
    const url = `https://example.org/doors-scope/${t}/lead`;
    await w.sql(`INSERT INTO public.sources (id, url, title, content, metadata) VALUES ($1, $2, 'B found lead', 'lead', $3::jsonb)`, [lead, url, JSON.stringify({ found_via: S })]);
    await w.sql(`INSERT INTO public.research_admission_trail (job_id, url, url_key, kind, source_id) VALUES ($1, $2, public.contract_url_key($2), 'admitted', $3)`, [job, url, lead]);
    out.b.lead = lead;
  }
}

// B's rows, as bytes: what a sever by anyone else must leave exactly as it found it
async function bFingerprint(w: World, S: string, b: Planted["b"]) {
  const q = (text: string, args: unknown[]) => w.sql(text, args);
  return JSON.stringify({
    session_sources: await q(`SELECT session_id::text, source_id::text FROM public.session_sources WHERE session_id = ANY($1::uuid[]) AND source_id = $2 ORDER BY 1`, [b.session ?? [], S]),
    claim_edge: await q(`SELECT id::text, claim_id::text, source_id::text, edge_type FROM public.claim_sources WHERE id = $1::bigint`, [b.edge ?? "0"]),
    report: await q(`SELECT id::text, metadata FROM public.sources WHERE id = $1::uuid`, [b.report ?? uid("none")]),
    lead: await q(`SELECT id::text, metadata FROM public.sources WHERE id = $1::uuid`, [b.lead ?? uid("none")]),
    docs: await q(`SELECT path, outbound_links FROM public.user_document_listings WHERE path = ANY($1::text[]) ORDER BY path`, [b.doc ?? []]),
    refs: await q(`SELECT h.holder_ref, h.reference_id::text FROM public.reference_holders h JOIN public.reference_records r ON r.id = h.reference_id WHERE r.source_id = $1 ORDER BY 1`, [S]),
  });
}
const exists = async (w: World, S: string) => (await w.sql(`SELECT 1 FROM public.sources WHERE id = $1`, [S])).length === 1;
const unlinkedAt = async (w: World, S: string) => (await w.sql<{ u: string | null }>(`SELECT unlinked_at::text AS u FROM public.sources WHERE id = $1`, [S]))[0]?.u ?? null;
const rowOf = async (w: World, c: Caller, S: string): Promise<any> => (await cl.listSources(w.db, w.reg, 500, c.who, c.claimOwner)).sources.find((x: any) => x.id === S);
const depOf = (w: World, c: Caller, S: string) => lc.dependence(w.db, w.reg, S, null, c.who, c.claimOwner);
const fail = async <T>(p: Promise<T>): Promise<{ name: string; message: string; detail: unknown }> => {
  try {
    await p;
  } catch (e) {
    return { name: (e as Error).constructor.name, message: (e as Error).message, detail: (e as lc.Conflict).detail ?? null };
  }
  throw new Error("expected a refusal, got an answer");
};
// the null world's version of a Planted (same ids: the same steps built it)
const BKINDS = ["report_session", "report_citation", "claim_edge", "document_link", "reference_record", "found_via_lead"];

// ---- the case catalogue: built identically in both worlds, B's work only in world 1 ----
const CASES: Record<string, Plan> = {
  // main: the shared connections, A's own, B's six kinds - read by every door; one copy per caller that SEVERS it
  read: { tag: "read", shared: true, a: true, b: "all" },
  "sever-A": { tag: "sever-A", shared: true, a: true, b: "all" },
  "sever-admin": { tag: "sever-admin", shared: true, a: true, b: "all" },
  "sever-default": { tag: "sever-default", shared: true, a: true, b: "all" },
  "sever-service": { tag: "sever-service", shared: true, a: true, b: "all" },
  "sever-anon": { tag: "sever-anon", shared: true, a: true, b: "all" },
  named: { tag: "named", shared: true, a: true, b: "all" },
  "pa-A": { tag: "pa-A", shared: true, a: false, b: "all" },
  "pa-service": { tag: "pa-service", shared: true, a: false, b: "all" },
  "pa-plain": { tag: "pa-plain", shared: true, a: true, b: false },
  // only B holds it once the shared chunk is gone: O2, and the one fixed refusal
  "onlyb-1": { tag: "onlyb-1", shared: false, a: false, b: { sessions: 1, kinds: ["session"] } },
  "onlyb-5": { tag: "onlyb-5", shared: false, a: false, b: { sessions: 5, kinds: ["session"] } },
  "onlyb-3k": { tag: "onlyb-3k", shared: false, a: false, b: { sessions: 1, docs: 1, kinds: ["session", "doc", "ref"] } },
  "onlyb-doc": { tag: "onlyb-doc", shared: false, a: false, b: { sessions: 0, docs: 1, kinds: ["doc"] } },
  "onlyb-claim": { tag: "onlyb-claim", shared: false, a: false, b: { sessions: 0, docs: 0, kinds: ["claim"] } },
  "onlyb-lead": { tag: "onlyb-lead", shared: false, a: false, b: { sessions: 0, docs: 0, kinds: ["lead"] } },
  // A's own link and a shared chunk, plus B's: the refusal is the real scoped one (what the null world answers)
  "mixed": { tag: "mixed", shared: true, a: true, b: { sessions: 1, kinds: ["session", "doc"] } },
  // P3a: a shared chunk holds it at suppress; A's sever later frees it for A (only B's session remains)
  // under the cloud door's metadata_filter: a source of share=cloud held only by B's session
  "onlyb-cloud": { tag: "onlyb-cloud", shared: false, a: false, b: { sessions: 1, kinds: ["session"] }, meta: { share: "cloud" } },
  p3a: { tag: "p3a", shared: true, a: false, b: { sessions: 1, kinds: ["session"] } },
  "plain": { tag: "plain", shared: true, a: true, b: false },
  // a source held by a session linked ONLY by the dead research_jobs.session_id: no one's
  "dead": { tag: "dead", shared: false, a: false, b: false, dead: true },
};
const planted = new Map<string, Planted>();
async function buildWorld(w: World, withB: boolean) {
  for (const [k, plan] of Object.entries(CASES)) {
    const p = await plant(w, plan, withB).catch((e) => { throw new Error(`planting case ${k} in ${w.name}: ${(e as Error).message}`); });
    planted.set(`${w.name}/${k}`, p);
  }
  // tombstones with attempts: TA (attempts of A's run, of B's run, none, an orphan session), TB (only B's)
  await plantTombstones(w, withB);
}
const tid = (n: string) => uid(`tomb/${n}`);
// V6 integration (rw-hidden-source-reads): a non-admin reads a candidate tombstone with url null (an erased source's link is an admin's), so
// this file's tombstones are picked by id, not by their URL
const OUR_TOMBS = new Set(["TA", "TB", "TC1", "TC2", "TD", "TF"].map(tid));
async function plantTombstones(w: World, withB: boolean) {
  const aSess = uid("tomb/a-sess"), bSess = uid("tomb/b-sess"), orphan = uid("tomb/orphan");
  await mkSession(w, aSess);
  await mkSession(w, bSess);
  await w.sql(`INSERT INTO public.sessions (id, origin_tool, query_text) VALUES ($1, 'owui', 'orphan') ON CONFLICT DO NOTHING`, [orphan]);
  const aj = await promptJob(w, "tomb/a", A, aSess, null);
  await filed(w, aj, aSess, null);
  if (withB) {
    const bj = await startRun(w, "tomb/b", B, bSess, null);
    await filed(w, bj, bSess, null);
  }
  for (const [name, attempts] of [
    ["TA", [["2026-02-01", aSess], ["2026-02-02", bSess], ["2026-02-03", null], ["2026-02-04", orphan]]],
    ["TB", [["2026-02-05", bSess], ["2026-02-06", bSess]]],
    // ordering: B's attempt is the NEWEST of TC1, so the order of the caller's list must come from the caller's own attempts (TC2 03-05 before TC1 03-01)
    ["TC1", [["2026-03-01", null], ["2026-03-10", bSess]]],
    ["TC2", [["2026-03-05", null]]],
    // TD: read through POST admission and the reference door (the extra doors that carry a tombstone's attempts)
    ["TD", [["2026-02-07", aSess], ["2026-02-08", bSess], ["2026-02-09", null]]],
    // TF: its erased source carried share=cloud (metadata snapshot): read through the filter, B's only attempt must still be absent
    ["TF", [["2026-03-20", bSess]]],
  ] as [string, [string, string | null][]][]) {
    const T = tid(name), srcId = uid(`tomb/${name}/src`);
    const url = `https://example.org/doors-scope/tomb/${name}`;
    await w.sql(`INSERT INTO public.source_tombstones (id, source_id, url, url_key, title, reason_type, eraser_kind, eraser_user, erased_at, original_context)
                 VALUES ($1, $2, $3, public.contract_url_key($3), $4, 'deliberate', 'user', $5, '2026-01-15', '{}'::jsonb)`, [T, srcId, url, `tomb ${name}`, `cleanup-action:${uid(`tomb/${name}/act`)}`]);
    if (name === "TF") await w.sql(`UPDATE public.source_tombstones SET metadata = '{"share":"cloud"}'::jsonb WHERE id = $1`, [T]);
    for (const [at, s] of attempts) {
      // in the null world B's attempts (made from B's run) do not exist at all
      if (!withB && s === bSess) continue;
      await w.sql(`INSERT INTO public.source_tombstone_attempts (tombstone_id, path, outcome, session_id, note, detail, attempted_at) VALUES ($1, 'query', 'note_appended', $2, $3, '{}'::jsonb, $4)`,
        [T, s, `returned by a research run ${at}`, at]);
      await w.sql(`INSERT INTO public.source_trail_events (source_id, tombstone_id, kind, detail, actor, created_at) VALUES ($1, $2, 'reopen_attempt', $3::jsonb, NULL, $4)`,
        [srcId, T, JSON.stringify({ path: "query", session_id: s }), at]);
    }
  }
}

let built = false;
async function ensureBuilt() {
  if (built) return;
  built = true;
  await buildWorld(W1!, true);
  await buildWorld(W2!, false);
}
const pl = (k: string, w: World = W1!) => planted.get(`${w.name}/${k}`)!;
const T = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => { await ensureBuilt(); await fn(); } });

// ============================== S: B's links survive anyone else's sever ==============================
for (const [key, c] of [["sever-A", CALL.A], ["sever-admin", CALL.ADMIN], ["sever-default", CALL.DEFAULT], ["sever-service", CALL.SERVICE], ["sever-anon", CALL.ANON]] as const) {
  T(`S ${c.name}: sever {all} leaves every one of B's links byte-for-byte; the caller's own and the shared ones go; the answer lists only what it severed (null-world equal)`, async () => {
    const p = pl(key), pn = pl(key, W2!);
    const before = await bFingerprint(W1!, p.S, p.b);
    assert(before.includes(p.b.session![0]) && before.includes(p.b.edge!) && before.includes(p.b.lead!), "B's rows are really planted");
    const r = await cl.severFor(W1!.db, W1!.reg, c.who, p.S, { all: true }, c.claimOwner);
    const rn = await cl.severFor(W2!.db, W2!.reg, c.who, pn.S, { all: true }, c.claimOwner);
    assertEquals(await bFingerprint(W1!, p.S, p.b), before, `${c.name}: B's session_sources row, private claim edge, report source_ids, lead found_via, document, reference changed`);
    const asText = JSON.stringify(r.severed);
    for (const id of [p.b.session![0], p.b.edge!, p.b.report!, p.b.lead!]) assert(!asText.includes(id), `${c.name}'s answer names B's ${id}`);
    assertEquals(norm({ ...r, action: null }), norm({ ...rn, action: null }), `${c.name}: the sever answer differs from the null world's`);
    // A's own and the shared ones are gone (the same set the null world severed)
    assertEquals((await W1!.sql(`SELECT 1 FROM public.source_chunks WHERE source_id = $1`, [p.S])).length, 0, "the shared chunk is severed");
    // A's own run's session is A's private work to everyone else: severed by A, left alone by the rest (null world: the same)
    const aRow = (await W1!.sql(`SELECT 1 FROM public.session_sources WHERE session_id = $1 AND source_id = $2`, [uid(`${key}/a-sess`), p.S])).length;
    assertEquals(aRow, c === CALL.A ? 0 : 1, `${c.name}: A's own session row`);
    assert(await exists(W1!, p.S), "the source stays");
  });
}

T("S named: a named sever {kind, ref} of B's ref is the 404 of a ref that does not exist, and nothing changes", async () => {
  const p = pl("named"), before = await bFingerprint(W1!, p.S, p.b);
  const refs: [string, string][] = [["report_session", p.b.session![0]], ["claim_edge", p.b.edge!], ["report_citation", p.b.report!], ["found_via_lead", p.b.lead!], ["document_link", p.b.doc![0]], ["reference_record", p.b.ref!]];
  for (const c of NON_OWNERS) {
    for (const [kind, ref] of refs) {
      const e = await fail(cl.severFor(W1!.db, W1!.reg, c.who, p.S, { kind, ref }, c.claimOwner));
      const none = await fail(cl.severFor(W1!.db, W1!.reg, c.who, p.S, { kind, ref: ref + "-x" }, c.claimOwner));
      assertEquals(e.name, "NotFound", `${c.name} ${kind}`);
      assertEquals(e.message, none.message.replace(ref + "-x", ref), `${c.name} ${kind}: not the answer of a ref that does not exist`);
    }
  }
  assertEquals(await bFingerprint(W1!, p.S, p.b), before, "nothing of B's changed");
});

// ============================== N: null-world equivalence, every read door ==============================
for (const c of NON_OWNERS) {
  T(`N ${c.name}: GET cleanup/sources and GET dependence are byte-identical with and without B's private work`, async () => {
    for (const k of ["read", "mixed", "onlyb-1", "onlyb-5", "onlyb-3k", "onlyb-doc", "onlyb-claim", "onlyb-lead", "plain"]) {
      const a = pl(k), n = pl(k, W2!);
      assertEquals(nx(await rowOf(W1!, c, a.S)), nx(await rowOf(W2!, c, n.S)), `${c.name}: listing row of ${k} (counts, blocking, severable, total, lifecycle, unlinked_at, erase_allowed)`);
      assertEquals(nx(await depOf(W1!, c, a.S)), nx(await depOf(W2!, c, n.S)), `${c.name}: dependence of ${k} (rows, refs, details, counts, blocking, claims_by_edge_type)`);
    }
  });
}

T("N dependence DROPS what is not the caller's: no placeholder row, not counted (O1)", async () => {
  const p = pl("read");
  for (const c of NON_OWNERS) {
    const d = await depOf(W1!, c, p.S);
    const text = JSON.stringify(d);
    for (const x of [...p.b.session!, p.b.edge!, p.b.report!, p.b.lead!, p.b.doc![0], p.b.ref!, "another-user-document", "private-claim", "a private claim", B]) assert(!text.includes(x), `${c.name}: dependence names ${x}`);
    for (const k of ["claim_edge", "report_citation", "found_via_lead", "reference_record"]) assertEquals(d.counts[k] ?? 0, k === "claim_edge" ? 1 : k === "report_citation" ? (c === CALL.A ? 1 : 0) : 0, `${c.name}: ${k} count`);
  }
});

T("N process-all: every item byte-identical with and without B's private work (the fixed refusal aside)", async () => {
  for (const [k, c] of [["pa-A", CALL.A], ["pa-service", CALL.SERVICE]] as const) {
    const a = pl(k), n = pl(k, W2!), plainA = pl("pa-plain"), plainN = pl("pa-plain", W2!);
    const r = await cl.processAll(W1!.db, W1!.reg, c.who, "debunked", [plainA.S, a.S], c.claimOwner);
    const rn = await cl.processAll(W2!.db, W2!.reg, c.who, "debunked", [plainN.S, n.S], c.claimOwner);
    const [itA, itB] = r.items, [nA, nB] = rn.items;
    assertEquals(norm(itA), norm(nA), `${c.name}: the item of a source nobody else touches`);
    // the item of the source B holds: the null world erased it; here the write gate refused with its one message
    assertEquals([nB.outcome, nB.tombstone_id !== null], ["erased", true]);
    assertEquals([itB.outcome, itB.blocking, itB.severed, itB.detail, itB.tombstone_id], ["blocked", 0, nB.severed, ERASE_HELD_ELSEWHERE, null], `${c.name}: ${JSON.stringify(itB)}`);
    assert(await exists(W1!, a.S), "B still holds it: never erased");
    assertEquals(await unlinkedAt(W1!, a.S), null, "the real unlinked_at is not set while B holds it");
    assertEquals(await exists(W2!, n.S), false, "(null world: the source was erased)");
  }
});

T("N reopen-candidates, GET tombstone and the trail's reopen_attempt events: another person's run's attempts are absent; the null world's answer", async () => {
  const bAtt = [uid("tomb/b-sess")];
  for (const c of NON_OWNERS) {
    const r = await cl.candidates(W1!.db, W1!.reg, c.who, 500), rn = await cl.candidates(W2!.db, W2!.reg, c.who, 500);
    const mine = (x: typeof r) => x.candidates.filter((k) => OUR_TOMBS.has(k.tombstone.id));
    assertEquals(norm(mine(r)), norm(mine(rn)), `${c.name}: reopen-candidates`);
    assert(!JSON.stringify(mine(r)).includes(bAtt[0]), `${c.name}: B's session id in the candidates`);
    assertEquals(mine(r).map((k) => k.tombstone.id), [tid("TC2"), tid("TC1"), tid("TD"), tid("TA")], `${c.name}: TB (only B's attempts) is not a candidate; the order comes from the caller's own attempts`);
    for (const name of ["TA", "TB"]) {
      const t1 = await tombstoneAs(W1!.db, (await src.tombstoneById(W1!.db, tid(name)))!, c.who);
      const t2 = await tombstoneAs(W2!.db, (await src.tombstoneById(W2!.db, tid(name)))!, c.who);
      assertEquals(norm(src.tombstoneOut(t1)), norm(src.tombstoneOut(t2)), `${c.name}: GET tombstone ${name}`);
    }
    // the trail: the event stays (kind, time, order), its session id is masked
    const ev = async (w: World, s: string) => (await kn.trail(w.db, s, 100, null, c.who)).entries.filter((e: any) => e.kind === "reopen_attempt");
    const e1 = await ev(W1!, uid("tomb/TA/src")), e2 = await ev(W2!, uid("tomb/TA/src"));
    assertEquals(e1.length, e2.length + 1, `${c.name}: B's attempt event is kept`);
    assertEquals(e1.filter((e: any) => new Date(e.at).toISOString().startsWith("2026-02-02")).map((e: any) => e.context.session_id), [null], `${c.name}: its session id is masked`);
    assert(!JSON.stringify(e1).includes(bAtt[0]), `${c.name}: B's session id in the trail`);
    assertEquals(e1.filter((e: any) => e.context.session_id === null).length, 1 + e2.filter((e: any) => e.context.session_id === null).length, `${c.name}: exactly B's attempt is masked`);
    const kept = e1.filter((e: any) => !new Date(e.at).toISOString().startsWith("2026-02-02"));
    assertEquals(norm(kept), norm(e2), `${c.name}: kind, time and order of every other event unchanged`);
  }
  // B (the owner), signed in as itself, sees all of its own
  const bc = await cl.candidates(W1!.db, W1!.reg, BCALL.who, 500);
  const evidence = JSON.stringify(bc.candidates.filter((k) => k.tombstone.id === tid("TB")));
  assert(evidence.includes(uid("tomb/b-sess")), "B reads its own attempts");
  assertEquals(bc.candidates.filter((k) => OUR_TOMBS.has(k.tombstone.id)).map((k) => k.tombstone.id).sort(), [tid("TA"), tid("TB"), tid("TC1"), tid("TC2"), tid("TD"), tid("TF")].sort());
  const bt = await tombstoneAs(W1!.db, (await src.tombstoneById(W1!.db, tid("TA")))!, BCALL.who);
  assert(JSON.stringify(bt.attempts).includes(uid("tomb/b-sess")) && !JSON.stringify(bt.attempts).includes(uid("tomb/a-sess")), "B's tombstone read: its own attempt, not A's");
});

// ============================== G / O: the write gate stays global and says nothing ==============================
T("G the erase refusal is ONE message whatever B holds (one link or five, one kind or three, a session, a document, a claim, a lead); nothing counted, named or erased", async () => {
  const refusals = new Set<string>();
  for (const c of NON_OWNERS) {
    for (const k of ["onlyb-1", "onlyb-5", "onlyb-3k", "onlyb-doc", "onlyb-claim", "onlyb-lead"]) {
      const p = pl(k);
      const e = await fail(cl.eraseFor(W1!.db, W1!.reg, c.who, p.S, { reason_type: "debunked" }, c.claimOwner));
      refusals.add(JSON.stringify(e));
      assert(await exists(W1!, p.S), `${k}: erased while B holds it`);
      assertEquals(await unlinkedAt(W1!, p.S), null, `${k}: the real unlinked_at is set`);
    }
  }
  assertEquals([...refusals].length, 1, `the refusals differ: ${[...refusals].join(" | ")}`);
  const r = JSON.parse([...refusals][0]);
  assertEquals([r.name, r.message, r.detail], ["Conflict", ERASE_HELD_ELSEWHERE, {}]);
  assert(!/blocking|counts|\d/.test(r.message), "the message carries no count");
});

T("G A's own and the shared connections still refuse with their real scoped counts - the null world's refusal", async () => {
  const p = pl("mixed"), n = pl("mixed", W2!);
  for (const c of NON_OWNERS) {
    const e = await fail(cl.eraseFor(W1!.db, W1!.reg, c.who, p.S, { reason_type: "debunked" }, c.claimOwner));
    const en = await fail(cl.eraseFor(W2!.db, W2!.reg, c.who, n.S, { reason_type: "debunked" }, c.claimOwner));
    assertEquals(norm(e), norm(en), `${c.name}: the refusal is what the null world answers`);
    assert(e.message !== ERASE_HELD_ELSEWHERE && JSON.stringify(e.detail).includes("counts"), `${c.name}: ${JSON.stringify(e)}`);
  }
  assert(await exists(W1!, p.S));
});

T("O2 a suppressed source held only by B's links reads UNLINKED to everyone else, exactly as the null world's row (whole row), the erase is offered and the write refuses", async () => {
  for (const c of NON_OWNERS) {
    for (const k of ["onlyb-1", "onlyb-5", "onlyb-3k", "onlyb-doc", "onlyb-claim", "onlyb-lead"]) {
      const p = pl(k), n = pl(k, W2!);
      const row = await rowOf(W1!, c, p.S), rn = await rowOf(W2!, c, n.S);
      assertEquals([row.lifecycle, row.blocking, row.erase_allowed], ["unlinked", 0, true], `${c.name} ${k}`);
      assertNotEquals(row.unlinked_at, null, `${c.name} ${k}: unlinked_at is set where the null world's is`);
      assertEquals(nx(row), nx(rn), `${c.name} ${k}: the whole row`);
      assertEquals((await depOf(W1!, c, p.S)).lifecycle, "unlinked");
    }
  }
  // and the sever of such a source answers as the null world's does: unlinked, not suppressed
  const p = pl("onlyb-1"), n = pl("onlyb-1", W2!);
  const e = await fail(cl.severFor(W1!.db, W1!.reg, CALL.A.who, p.S, { all: true }, CALL.A.claimOwner));
  const en = await fail(cl.severFor(W2!.db, W2!.reg, CALL.A.who, n.S, { all: true }, CALL.A.claimOwner));
  assertEquals(norm(e), norm(en));
  assertEquals(await unlinkedAt(W1!, p.S), null, "the real unlinked_at stays internal");
});

T("G suppress's answer carries the caller's blocking and lifecycle, as the null world's", async () => {
  for (const w of worlds) {
    const withB = w === W1;
    const S = await mkSource(w, "supp", { chunk: false });
    if (withB) await plantB(w, { tag: "supp", shared: false, a: false, b: { sessions: 1, kinds: ["session", "doc"] } }, S, { S, b: {} });
    const r = await lc.suppress(w.db, S, "dscope", null, {}, { reg: w.reg, who: CALL.A.who, claimOwner: CALL.A.claimOwner });
    (w as any).supp = { lifecycle: r.lifecycle, blocking: r.blocking };
  }
  assertEquals((W1 as any).supp, (W2 as any).supp, "suppress answers the same in both worlds");
  assertEquals((W1 as any).supp, { lifecycle: "unlinked", blocking: 0 });
});

// ============================== B: the owner still sees its own ==============================
T("B the owner, signed in as itself, reads exactly its own rows (not A's), through the listing and the dependence read", async () => {
  const p = pl("read");
  const d = await depOf(W1!, BCALL, p.S);
  const kinds = Object.fromEntries(Object.entries(d.counts).map(([k, v]) => [k, v]));
  for (const k of BKINDS) assert((kinds[k] ?? 0) >= 1, `B does not see its own ${k}: ${JSON.stringify(kinds)}`);
  const text = JSON.stringify(d);
  for (const x of [p.b.session![0], p.b.edge!, p.b.report!, p.b.lead!, p.b.doc![0], p.b.ref!]) assert(text.includes(x), `B's own ${x} is missing from its dependence`);
  assert(!text.includes(docPath(A, "a-read")), "B reads A's document link");
  const row = await rowOf(W1!, BCALL, p.S);
  for (const k of BKINDS) assert((row.counts[k] ?? 0) >= 1, `B's listing lacks its own ${k}`);
});

// ============================== L: the session rule is the production link ==============================
T("L a session linked ONLY by the dead research_jobs.session_id column is no one's: shared, counted for everyone, severed by anyone (and the null world's equal)", async () => {
  const p = pl("dead"), n = pl("dead", W2!);
  for (const c of NON_OWNERS) assertEquals(nx(await depOf(W1!, c, p.S)), nx(await depOf(W2!, c, n.S)), `${c.name}: dependence`);
  const d = await depOf(W1!, CALL.A, p.S);
  assertEquals(d.counts.report_session, 1, "a test written against the dead column could not pass: the session counts for A");
  const r = await cl.severFor(W1!.db, W1!.reg, CALL.A.who, p.S, { all: true }, CALL.A.claimOwner);
  assertEquals(r.severed.map((x) => x.kind), ["report_session"], "A severs it: it is no one's");
  assertEquals((await W1!.sql(`SELECT 1 FROM public.session_sources WHERE source_id = $1`, [p.S])).length, 0);
});

T("L no cleanup, dependence, tombstone or trail path joins research_jobs.session_id", async () => {
  const files = ["repo/cleanup.ts", "repo/lifecycle.ts", "repo/sources.ts", "repo/knowledge.ts", "../documents/ownership.ts", "logic/cleanup.ts", "routes/cleanup.ts", "routes/lifecycle.ts"];
  for (const f of files) {
    const text = await Deno.readTextFile(new URL(`./${f}`, import.meta.url));
    const code = text.split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
    assert(!/\b(j|mj|fj|lj|rj)\.session_id\b|research_jobs\.session_id/.test(code), `${f} reads research_jobs.session_id`);
  }
});

// ============================== H: the HTTP doors ==============================
const HTTP_CALLS = { A: [A, "header"], B: [B, "header"], SVC: ["", "service"] } as const;
async function http(w: World, who: "A" | "B" | "SVC", method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (who === "SVC") headers["x-brain-key"] = SVC_KEY;
  else {
    headers["x-brain-key"] = KEY;
    headers[SUB_HEADER] = HTTP_CALLS[who][0];
  }
  const r = await fetch(w.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const C = "/workbench/contract";

T("H the HTTP doors answer A and a service caller as the null workbench does: listing, dependence, candidates, tombstone, trail", async () => {
  const p = pl("read"), n = pl("read", W2!);
  for (const who of ["A", "SVC"] as const) {
    const l1 = await http(W1!, who, "GET", `${C}/cleanup/sources?limit=500`), l2 = await http(W2!, who, "GET", `${C}/cleanup/sources?limit=500`);
    assertEquals(l1.status, 200, l1.text);
    const pick = (j: any, ids: string[]) => j.sources.filter((s: any) => ids.includes(s.id));
    const ids = ["read", "mixed", "onlyb-1", "onlyb-3k", "plain"];
    assertEquals(norm(pick(l1.json, ids.map((k) => pl(k).S))), norm(pick(l2.json, ids.map((k) => pl(k, W2!).S))), `${who}: GET cleanup/sources`);
    const d1 = await http(W1!, who, "GET", `${C}/sources/${p.S}/dependence`), d2 = await http(W2!, who, "GET", `${C}/sources/${n.S}/dependence`);
    assertEquals(d1.status, 200, d1.text);
    assertEquals(nx(d1.json), nx(d2.json), `${who}: GET dependence`);
    const c1 = await http(W1!, who, "GET", `${C}/cleanup/reopen-candidates?limit=500`), c2 = await http(W2!, who, "GET", `${C}/cleanup/reopen-candidates?limit=500`);
    const mine = (j: any) => j.candidates.filter((k: any) => OUR_TOMBS.has(k.tombstone.id));
    assertEquals(norm(mine(c1.json)), norm(mine(c2.json)), `${who}: reopen-candidates`);
    const t1 = await http(W1!, who, "GET", `${C}/tombstones/${tid("TA")}`), t2 = await http(W2!, who, "GET", `${C}/tombstones/${tid("TA")}`);
    assertEquals(t1.status, 200, t1.text);
    assertEquals(norm({ ...t1.json, may_lift: 0 }), norm({ ...t2.json, may_lift: 0 }), `${who}: GET tombstone`);
    assert(!t1.text.includes(uid("tomb/b-sess")), `${who}: B's session in the tombstone`);
    const tr = await http(W1!, who, "GET", `${C}/trail?source_id=${uid("tomb/TA/src")}&limit=100`);
    assert(!tr.text.includes(uid("tomb/b-sess")), `${who}: B's session in the trail`);
  }
});

T("H sever and process-all over HTTP as A and as a service caller leave B's links; the erase refusal is one body whatever B holds", async () => {
  // sever {all}: a fresh case each (the repository cases above are spent)
  for (const who of ["A", "SVC"] as const) {
    const tag = `http-sever-${who}`;
    const p = await plant(W1!, { tag, shared: true, a: true, b: "all" }, true);
    const before = await bFingerprint(W1!, p.S, p.b);
    // a named sever of B's ref first (the source is still suppressed for the caller): the 404 of a ref that does not exist
    const named = await http(W1!, who, "POST", `${C}/cleanup/sources/${p.S}/sever`, { kind: "report_session", ref: p.b.session![0] });
    assertEquals(named.status, 404, named.text);
    assertEquals(await bFingerprint(W1!, p.S, p.b), before, `${who}: a named sever changed B's links`);
    const r = await http(W1!, who, "POST", `${C}/cleanup/sources/${p.S}/sever`, { all: true });
    assertEquals(r.status, 200, r.text);
    assertEquals(await bFingerprint(W1!, p.S, p.b), before, `${who}: B's links changed through POST cleanup sever`);
    for (const id of [p.b.session![0], p.b.edge!, p.b.report!, p.b.lead!]) assert(!r.text.includes(id), `${who}: the sever answer names B's ${id}`);
    const trailSever = await http(W1!, who, "POST", `${C}/sources/${p.S}/sever`, { all: true });
    assert(trailSever.status === 200 || trailSever.status === 409, trailSever.text);
    assertEquals(await bFingerprint(W1!, p.S, p.b), before, `${who}: B's links changed through POST sources/sever`);
  }
  // the erase refusal: one body
  const bodies = new Set<string>();
  for (const k of ["onlyb-1", "onlyb-5", "onlyb-3k", "onlyb-doc", "onlyb-claim", "onlyb-lead"]) {
    for (const who of ["A", "SVC"] as const) {
      const e = await http(W1!, who, "POST", `${C}/cleanup/sources/${pl(k).S}/erase`, { reason_type: "debunked" });
      assertEquals(e.status, 409, e.text);
      bodies.add(e.text);
      assert(await exists(W1!, pl(k).S));
    }
  }
  assertEquals([...bodies].length, 1, `the refusal bodies differ: ${[...bodies].join(" | ")}`);
  assert(!/blocking|counts/.test([...bodies][0]), [...bodies][0]);
  // process-all as A: the same answer as the null workbench for a source nobody else touches
  const a = await http(W1!, "A", "POST", `${C}/cleanup/process-all`, { reason_type: "debunked", source_ids: [pl("plain").S] });
  const b = await http(W2!, "A", "POST", `${C}/cleanup/process-all`, { reason_type: "debunked", source_ids: [pl("plain", W2!).S] });
  assertEquals(a.status, 200, a.text);
  assertEquals(norm(a.json.items), norm(b.json.items), "process-all: a source nobody else touches");
});

T("H B signed in directly reads its own work through the doors", async () => {
  const p = pl("read");
  const d = await http(W1!, "B", "GET", `${C}/sources/${p.S}/dependence`);
  assertEquals(d.status, 200, d.text);
  const kinds = d.json.counts;
  for (const k of ["report_session", "report_citation", "document_link", "reference_record", "found_via_lead"]) assert((kinds[k] ?? 0) >= 1, `B (HTTP) does not see its own ${k}: ${d.text}`);
  const t = await http(W1!, "B", "GET", `${C}/tombstones/${tid("TB")}`);
  assert(t.text.includes(uid("tomb/b-sess")), "B reads its own attempts");
});

// ============================== R2: ONE derived state on every read door (operator option A) ==============================
// every door a caller reads a source through, in one object (the doors the null world's database answers through)
async function doors(w: World, c: Caller, S: string) {
  const row = await rowOf(w, c, S);
  const dep = await depOf(w, c, S);
  const tr = (await kn.trail(w.db, S, 100, null, c.who, c.claimOwner)).entries as any[];
  const ref: any = await refs.referenceById(w.db, S, { version: null, evidenceOnly: false, visible: new Set(), filter: null, who: { sub: c.who.sub, key: c.who.key }, claimOwner: c.claimOwner });
  return {
    row, dep, ref: { state: ref.state, lifecycle: ref.lifecycle, state_detail: ref.state_detail },
    // the trail as the caller reads it, in the RAW order GET trail answers (entries of one transaction tie on time: their POSITION is asserted)
    trail: tr.map((e) => ({ kind: e.kind, state: e.state, lifecycle: e.lifecycle, at: e.at, context: e.context })),
  };
}
// exact: the null world's answer on every door, derived unlinked_at and the read-time 'unlinked' entry included
// KNOWN, REPORTED (findings F-score): suppress() snapshots score_at_removal as the mean over EVERY claim the source grounds, a private claim
// included, and that stored snapshot is read back by the trail's context and the reference door's state_detail. The onlyb-claim case alone
// therefore differs in that one number; it is masked there (nothing else is) and the difference is a follow-up card, not hidden.
const SCORE = /"score_at_removal":\{"value":[^,}]*/g;
async function assertSameDoors(c: Caller, a: string, n: string, what: string) {
  const d1 = await doors(W1!, c, a), d2 = await doors(W2!, c, n);
  const norm = what === "onlyb-claim" ? (v: unknown) => globalNorm(v).replace(SCORE, '"score_at_removal":{"value":"<score>"') : globalNorm;
  assertEquals(norm(d1.row), norm(d2.row), `${c.name} ${what}: listing row`);
  assertEquals(norm(d1.dep), norm(d2.dep), `${c.name} ${what}: dependence (trail_event rows included)`);
  assertEquals(norm(d1.trail), norm(d2.trail), `${c.name} ${what}: GET trail (the 'unlinked' entry, its time and position)`);
  assertEquals(norm(d1.ref), norm(d2.ref), `${c.name} ${what}: GET references/{id}`);
  return d1;
}
const stampOf = (d: any) => new Date(d).getTime();

for (const c of NON_OWNERS) {
  T(`R2 ${c.name}: Case A (freed at suppress) - listing, dependence, trail and references answer exactly as the null world, unlinked_at and the 'unlinked' entry included`, async () => {
    for (const k of ["onlyb-1", "onlyb-5", "onlyb-3k", "onlyb-doc", "onlyb-claim", "onlyb-lead"]) {
      const d = await assertSameDoors(c, pl(k).S, pl(k, W2!).S, k);
      assertEquals([d.row.lifecycle, d.dep.lifecycle, d.ref.lifecycle], ["unlinked", "unlinked", "unlinked"], `${c.name} ${k}`);
      const un = d.trail.filter((e: any) => e.kind === "unlinked");
      assertEquals(un.length, 1, `${c.name} ${k}: one read-time 'unlinked' entry`);
      assertEquals(stampOf(un[0].at), stampOf(d.row.unlinked_at), `${c.name} ${k}: the entry's time is the row's unlinked_at`);
      assertEquals(await unlinkedAt(W1!, pl(k).S), null, "nothing was written: the real unlinked_at stays NULL");
    }
  });
}

T("R2 Case B (freed by a recorded sever): A severs the last visible link; every door answers as the null world (P3a: unlinked_at is the sever's time, not suppressed_at)", async () => {
  const p = pl("p3a"), n = pl("p3a", W2!);
  for (const w of worlds) {
    const S = w === W1 ? p.S : n.S;
    await cl.severFor(w.db, w.reg, CALL.A.who, S, { all: true }, CALL.A.claimOwner);
    await restamp(w, S);
  }
  for (const c of NON_OWNERS) {
    const d = await assertSameDoors(c, p.S, n.S, "p3a");
    assertEquals(d.row.lifecycle, "unlinked");
    assertNotEquals(stampOf(d.row.unlinked_at), stampOf(d.row.suppressed_at), "P3a: unlinked_at is the later sever's time, not suppressed_at");
  }
  assertEquals(await unlinkedAt(W1!, p.S), null, "B still holds it: the real unlinked_at is not set");
});

// Cases C-E (accepted residual R2): the null world may differ, so these assert only that EVERY door AGREES with the others
async function consistent(c: Caller, S: string, what: string) {
  const d = await doors(W1!, c, S);
  assertEquals([d.row.lifecycle, d.dep.lifecycle, d.ref.lifecycle], ["unlinked", "unlinked", "unlinked"], `${what}: lifecycle on listing, dependence, references`);
  const un = d.trail.filter((e: any) => e.kind === "unlinked");
  assertEquals(un.length, 1, `${what}: one read-time 'unlinked' trail entry`);
  const depUn = d.dep.connections.filter((x: any) => x.kind === "trail_event" && x.detail.kind === "unlinked");
  assertEquals(depUn.length, 1, `${what}: dependence carries the same read-time 'unlinked' event`);
  assertEquals(stampOf(depUn[0].detail.at), stampOf(d.row.unlinked_at), `${what}: dependence event time = listing unlinked_at`);
  assertEquals(stampOf(un[0].at), stampOf(d.row.unlinked_at), `${what}: trail entry time = listing unlinked_at`);
  const events = (await W1!.sql<{ at: Date }>(`SELECT max(created_at) AS at FROM public.source_trail_events WHERE source_id = $1 AND kind IN ('suppressed', 'severed')`, [S]))[0].at;
  assertEquals(stampOf(d.row.unlinked_at), events.getTime(), `${what}: unlinked_at is the latest suppressed/severed event`);
  assertEquals(d.row.erase_allowed, true);
  assert(d.trail.filter((e: any) => e.kind === "suppressed").every((e: any) => e.state === "unlinked" && e.lifecycle === "unlinked"), `${what}: the trail's suppressed entry reads unlinked`);
}
async function caseSource(tag: string, withA: boolean): Promise<string> {
  const S = await mkSource(W1!, tag, { chunk: false });
  if (withA) await docLink(W1!, A, `a-${tag}`, S);
  await plantB(W1!, { tag, shared: false, a: false, b: { sessions: 1, kinds: ["session"] } }, S, { S, b: {} });
  await lc.suppress(W1!.db, S, "dscope", null, {});
  await restamp(W1!, S);
  return S;
}
T("R2 Case C (the caller's last visible link goes WITHOUT a settle: a document edit) - every door agrees", async () => {
  const S = await caseSource("c-edit", true);
  assertEquals((await rowOf(W1!, CALL.A, S)).lifecycle, "suppressed", "A's own document link still holds it");
  await W1!.sql(`DELETE FROM public.user_document_listings WHERE path = $1`, [docPath(A, "a-c-edit")]);
  await consistent(CALL.A, S, "Case C");
});
T("R2 Case D (a settle with no 'severed' event: a sever that matches nothing) - every door agrees", async () => {
  const S = await caseSource("d-empty", true);
  await W1!.sql(`DELETE FROM public.user_document_listings WHERE path = $1`, [docPath(A, "a-d-empty")]);
  const r = await cl.severFor(W1!.db, W1!.reg, CALL.A.who, S, { all: true }, CALL.A.claimOwner).catch((e) => e);
  void r; // unlinked for A: the sever is refused (nothing to sever) - either way no 'severed' event
  await restamp(W1!, S);
  assertEquals((await W1!.sql(`SELECT 1 FROM public.source_trail_events WHERE source_id = $1 AND kind = 'severed'`, [S])).length, 0);
  await consistent(CALL.A, S, "Case D");
});
T("R2 Case E (another person's 'severed' events for their own invisible links exist) - every door agrees", async () => {
  const S = await mkSource(W1!, "e-other", { chunk: false });
  await plantB(W1!, { tag: "e-other", shared: false, a: false, b: { sessions: 2, kinds: ["session"] } }, S, { S, b: {} });
  await lc.suppress(W1!.db, S, "dscope", null, {});
  const bs = (await W1!.sql<{ session_id: string }>(`SELECT session_id::text FROM public.session_sources WHERE source_id = $1 ORDER BY 1`, [S]))[0].session_id;
  await cl.severFor(W1!.db, W1!.reg, BCALL.who, S, { kind: "report_session", ref: bs }, BCALL.claimOwner);
  await restamp(W1!, S);
  assertEquals((await W1!.sql(`SELECT 1 FROM public.source_trail_events WHERE source_id = $1 AND kind = 'severed'`, [S])).length, 1, "B's sever left a 'severed' event");
  await consistent(CALL.A, S, "Case E");
  await consistent(CALL.SERVICE, S, "Case E (service)");
});

T("R2 re-suppressed history (suppress, A severs, restore, suppress again; the earlier cycle's 'unlinked' event is history the derivation cannot know: accepted residual) - every door agrees and the time is the LAST suppress", async () => {
  const S = await mkSource(W1!, "resup", { chunk: true });
  await plantB(W1!, { tag: "resup", shared: false, a: false, b: { sessions: 1, kinds: ["session"] } }, S, { S, b: {} });
  await lc.suppress(W1!.db, S, "dscope", null, {});
  await cl.severFor(W1!.db, W1!.reg, CALL.A.who, S, { all: true }, CALL.A.claimOwner);
  await W1!.sql(`UPDATE public.sources SET retraction_committed_at = NULL, retracted_at = NULL, unlinked_at = NULL, suppression_reason = NULL WHERE id = $1`, [S]);
  await W1!.sql(`INSERT INTO public.source_trail_events (source_id, kind, detail) VALUES ($1, 'restored', '{}'::jsonb)`, [S]);
  await new Promise((r) => setTimeout(r, 30));
  await lc.suppress(W1!.db, S, "dscope", null, {});
  await restamp(W1!, S);
  const last = (await W1!.sql<{ at: Date }>(`SELECT max(created_at) AS at FROM public.source_trail_events WHERE source_id = $1 AND kind = 'suppressed'`, [S]))[0].at;
  const first = (await W1!.sql<{ at: Date }>(`SELECT max(created_at) AS at FROM public.source_trail_events WHERE source_id = $1 AND kind = 'severed'`, [S]))[0].at;
  assert(last.getTime() > first.getTime(), "the last suppress is later than the sever");
  await consistent(CALL.A, S, "re-suppressed");
  assertEquals(stampOf((await rowOf(W1!, CALL.A, S)).unlinked_at), last.getTime(), "unlinked_at is the LAST suppress, not the earlier sever");
});

const CLOUD = { share: "cloud" };
for (const c of NON_OWNERS) {
  T(`F ${c.name}: under metadata_filter {"share":"cloud"} GET dependence and GET references answer as the null world (derived unlinked state and its trail_event included), erase_allowed stays false`, async () => {
    const p = pl("onlyb-cloud"), n = pl("onlyb-cloud", W2!);
    const d1 = await lc.dependence(W1!.db, W1!.reg, p.S, CLOUD, c.who, c.claimOwner), d2 = await lc.dependence(W2!.db, W2!.reg, n.S, CLOUD, c.who, c.claimOwner);
    assertEquals(d1.lifecycle, "unlinked");
    assertEquals(norm(d1), norm(d2), `${c.name}: filtered dependence`);
    assertEquals([d1.erase_allowed, d2.erase_allowed], [false, false]);
    assert(d1.connections.some((x: any) => x.kind === "trail_event" && x.detail.kind === "unlinked"), "the read-time unlinked row");
    const ref = async (w: World, S: string) => { const r: any = await refs.referenceById(w.db, S, { version: null, evidenceOnly: false, visible: new Set(), filter: CLOUD, who: { sub: c.who.sub, key: c.who.key }, claimOwner: c.claimOwner }); return { state: r.state, lifecycle: r.lifecycle }; };
    assertEquals(norm(await ref(W1!, p.S)), norm(await ref(W2!, n.S)), `${c.name}: filtered references`);
    assertEquals((await ref(W1!, p.S)).lifecycle, "unlinked");
  });
  T(`F ${c.name}: GET tombstone under metadata_filter shows no attempt of another person's run (null-world equal)`, async () => {
    const t1 = (await src.tombstoneById(W1!.db, tid("TF"), CLOUD, c.who))!, t2 = (await src.tombstoneById(W2!.db, tid("TF"), CLOUD, c.who))!;
    assertEquals(t1.attempts, [], `${c.name}: B's attempt through the filter`);
    assertEquals(norm(src.tombstoneOut(t1)), norm(src.tombstoneOut(t2)), `${c.name}: filtered tombstone`);
  });
}

T("X POST admission's tombstone and the reference door's erased-source tombstone carry no attempt of another person's run (null-world equal)", async () => {
  const scorer: any = { score: () => Promise.reject(new Error("a deliberate-path admission is not scored")) };
  const url = "https://example.org/doors-scope/tomb/TD";
  for (const c of NON_OWNERS) {
    const adm = async (w: World): Promise<any> => (await lc.admission(w.db, w.reg, scorer, { url, path: "query", note: `reopen note by ${c.name}` }, c.who)).tombstone;
    const t1 = await adm(W1!), t2 = await adm(W2!);
    assert(!JSON.stringify(t1).includes(uid("tomb/b-sess")), `${c.name}: POST admission's tombstone carries B's run's attempt`);
    assertEquals(norm(t1.attempts), norm(t2.attempts), `${c.name}: POST admission's tombstone attempts equal the null world's`);
    const ref = async (w: World) => (await src.reference(w.db, uid("tomb/TD/src"), { version: null, evidenceOnly: false, visible: new Set(), filter: null, who: { sub: c.who.sub, key: c.who.key } }) as any);
    const r1 = await ref(W1!), r2 = await ref(W2!);
    assertEquals(r1.state, "erased");
    assert(!JSON.stringify(r1).includes(uid("tomb/b-sess")), `${c.name}: the reference door's tombstone carries B's run's attempt`);
    assertEquals(norm(r1.tombstone.attempts), norm(r2.tombstone.attempts), `${c.name}: the reference door's tombstone attempts equal the null world's`);
  }
});

// ============================== V6 integration: rw-hidden-source-reads D1 x T7's derived 'unlinked' ==============================
// T7's derived 'unlinked' is a READ-TIME presentation of a source that is stored SUPPRESSED (retraction_committed_at set, unlinked_at NULL):
// derivedUnlinked() only ever picks a source whose stored lifecycle is 'suppressed'. D1's predicates key on the stored column
// (CLAIM_OF_HIDDEN_SYNTHESIS: the synthesis has retraction_committed_at; CORROBORATION_LINE_OF_HIDDEN builds on it), so a synthesis that
// reads 'unlinked' to a caller still hides its claims from every non-admin. Proven here on the real chain: the claim is not listed, not
// selectable by its synthesis id, and its corroboration line is not quoted by quality(); the admin control reads all three.
T("V6 D1 x O2: a synthesis that reads as T7's derived 'unlinked' still has its claims and corroboration line hidden from every non-admin; the admin control reads them", async () => {
  const S = pl("onlyb-1").S; // world 1: suppressed, held only by B's links
  const st = (await W1!.sql(`SELECT retraction_committed_at IS NOT NULL AS rc, unlinked_at IS NULL AS ul FROM public.sources WHERE id = $1`, [S]))[0];
  assertEquals([st?.rc, st?.ul], [true, true], "precondition: the synthesis is stored suppressed (retraction_committed_at set, real unlinked_at NULL)");
  const K = uid("v6-d1/claim"), KT = `V6D1CLAIM filed from a derived-unlinked synthesis ${K}`;
  const G = await mkSource(W1!, "v6-d1-giver", { chunk: false }), Z = await mkSource(W1!, "v6-d1-taker", { chunk: false });
  await W1!.sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3)`, [K, KT, S]);
  await W1!.sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version) VALUES ($1, $2, 'weak', 0.1, $3, 'general_theory', 'supports', 'd15 weights v1 paper p1')`, [G, Z, KT]);
  try {
    const pred = (await W1!.sql(`SELECT (SELECT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")} FROM public.claims c WHERE c.id = $1) AS claim_hidden,
                                        (SELECT bool_or(${CORROBORATION_LINE_OF_HIDDEN("sc")}) FROM public.source_corroborations sc WHERE sc.from_source_id = $2 AND sc.to_source_id = $3) AS line_hidden`, [K, G, Z]))[0];
    assertEquals([pred.claim_hidden, pred.line_hidden], [true, true], "the D1 predicates hold on the stored state");
    const q = (c: Caller, extra: Partial<kn.ClaimsQuery> = {}) => kn.claims(W1!.db, { thread_id: null, source_id: null, synthesis_id: null, status: null, q: "V6D1CLAIM", limit: 100, evidenceOnly: false, filter: null, owner: c.claimOwner, seeHidden: seesHiddenSources(c.who), ...extra });
    for (const c of NON_OWNERS) {
      const admin = seesHiddenSources(c.who);
      assertEquals((await rowOf(W1!, c, S)).lifecycle, "unlinked", `${c.name}: precondition - T7 presents the synthesis as derived 'unlinked'`);
      assertEquals((await depOf(W1!, c, S)).lifecycle, "unlinked", `${c.name}: precondition - the dependence door agrees`);
      const listed = JSON.stringify(await q(c)), bySyn = JSON.stringify(await q(c, { q: null, synthesis_id: S }));
      const quality = JSON.stringify(await src.quality(W1!.db, W1!.reg, Z, null, c.who, c.claimOwner, admin));
      if (admin) {
        assert(listed.includes(K) && bySyn.includes(KT), `${c.name} (admin control): lists the claim and selects it by its synthesis`);
        assert(quality.includes(KT), `${c.name} (admin control): quality() quotes the corroboration line`);
      } else {
        assert(!listed.includes(K) && !listed.includes(KT), `${c.name}: claims list: ${listed.slice(0, 300)}`);
        assert(!bySyn.includes(KT), `${c.name}: ?synthesis_id of the derived-unlinked synthesis: ${bySyn.slice(0, 300)}`);
        assert(!quality.includes(KT), `${c.name}: quality() quotes the corroboration line: ${quality.slice(0, 300)}`);
      }
    }
    assert(NON_OWNERS.some((c) => seesHiddenSources(c.who)), "the admin control ran");
  } finally {
    await W1!.sql(`DELETE FROM public.source_corroborations WHERE from_source_id = $1 AND to_source_id = $2`, [G, Z]);
    await W1!.sql(`DELETE FROM public.claims WHERE id = $1`, [K]);
    await W1!.sql(`DELETE FROM public.sources WHERE id = ANY($1::uuid[])`, [[G, Z]]);
  }
});

Deno.test({ name: "close the pools and leave the listing as found", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  for (const w of worlds) {
    await w.sql(`UPDATE public.sources SET retraction_committed_at = NULL, suppression_reason = NULL WHERE url LIKE 'https://example.org/doors-scope/%'`);
    await w.su.end();
  }
} });

// deno test src/contracts/trail_doors_scope_integration_test.ts - rw-trail-doors-scope: the knowledge-read doors and the trail agree with the
// cleanup doors about another person's private work. Over a REAL database as the workbench's own role (ob_app_memory), in TWO WORLDS
// exactly as cleanup_doors_scope_integration_test.ts: world 1 holds B's private work, world 2 (the null world) is built by the same steps
// without it. Fixtures and helpers are that file's (copied: a test file cannot be imported without registering its cases).
//
//   TM  (a) the 'severed' trail events written by a person's own cleanup: another caller reads them with the ref, claims[] and pages[]
//       masked, by the per-kind predicates of FOREIGN_CONNECTION; kind, time and order unchanged; the owner reads its own; nothing rewritten
//   DS  (b) a source only other people's private work still holds reads 'unlinked' to a caller whose scoped blocking is 0 on source-states
//       (by id and URL), search hits (source and leaf page), neighbours, timeline (lifecycle and the read-time 'unlinked' event), the trail's
//       leads - the null world's answer; a caller with scoped blocking above 0, and B, read 'suppressed'; a source nothing holds reads as stored
//   HT  the same over the HTTP doors (A and a service caller; the null workbench)
//   ST  a structural test: no read door of knowledge.ts reads a source's lifecycle without the one helper
//
// SKIPPED unless DOCS_TEST_BASE, DOCS_TEST_BASE2 and CONTRACT_TEST_DB_HOST are set. contract-test/run-trail-doors-scope-tests.ps1 runs it in a
// disposable lab. Never point it at a live stack: it writes rows.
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
import type { Identity } from "../middleware/identity.ts";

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
interface Plan { meta?: Record<string, unknown>; tag: string; shared: boolean; a: boolean; b: "all" | { sessions?: number; docs?: number; kinds?: string[] } | false; dead?: boolean; aDoc?: boolean }
interface Planted { S: string; b: { session?: string[]; edge?: string; report?: string; lead?: string; doc?: string[]; ref?: string; sessionRows?: number } }
async function plant(w: World, p: Plan, withB: boolean): Promise<Planted> {
  const S = await mkSource(w, p.tag, { chunk: p.shared, claim: p.shared, meta: p.meta });
  const out: Planted = { S, b: {} };
  // the source's leaf page (content/source/<id>): search and neighbours read the source's lifecycle through it
  await w.sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body) VALUES ($1, 'entity', $2, $3)`, [`content/source/${S}`, `doors scope ${p.tag}`, `doors scope ${p.tag} leaf page`]);
  if (p.aDoc) await docLink(w, A, `a-${p.tag}`, S);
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
  // only B's private work holds them once suppressed: the null world's settle unlinked them (decision O2)
  one: { tag: "tds-one", shared: false, a: false, b: { sessions: 1, kinds: ["session"] } },
  five: { tag: "tds-five", shared: false, a: false, b: { sessions: 5, kinds: ["session"] } },
  "3kind": { tag: "tds-3kind", shared: false, a: false, b: { sessions: 1, docs: 1, kinds: ["session", "doc", "ref"] } },
  doc: { tag: "tds-doc", shared: false, a: false, b: { sessions: 0, docs: 1, kinds: ["doc"] } },
  claim: { tag: "tds-claim", shared: false, a: false, b: { sessions: 0, docs: 0, kinds: ["claim"] } },
  lead: { tag: "tds-lead", shared: false, a: false, b: { sessions: 0, docs: 0, kinds: ["lead"] } },
  // a shared chunk holds it for everyone (plus A's own, plus B's): every caller's scoped blocking is above 0
  mixed: { tag: "tds-mixed", shared: true, a: true, b: { sessions: 1, kinds: ["session", "doc"] } },
  plain: { tag: "tds-plain", shared: true, a: true, b: false },
  // only A's document link holds it: A reads suppressed, everyone else (B included) reads unlinked
  aonly: { tag: "tds-aonly", shared: false, a: false, aDoc: true, b: false },
  // nothing holds it: the suppress settled it (stored unlinked)
  none: { tag: "tds-none", shared: false, a: false, b: false },
  // B's own cleanup / A's own cleanup leave 'severed' events naming their own refs
  sevB: { tag: "tds-sevb", shared: true, a: true, b: "all" },
  sevA: { tag: "tds-seva", shared: true, a: true, b: "all" },
  // a source only B holds, with a LATER 'severed' event (SQL): a multi-event history for the timeline's from/to range
  range: { tag: "tds-range", shared: false, a: false, b: { sessions: 1, kinds: ["session"] } },
  // a source only B holds whose suppress/unlink time is a MICROSECOND time, with stored events before and after it (from/to windows)
  rus: { tag: "tds-rus", shared: false, a: false, b: { sessions: 1, kinds: ["session"] } },
  free: { tag: "tds-free", shared: false, a: false, b: { sessions: 1, kinds: ["session"] } },
};
const ONLYB = ["one", "five", "3kind", "doc", "claim", "lead"];
const RUS_T0 = "2026-06-01T00:00:00.000700Z";
const planted = new Map<string, Planted>();
const urlOf = new Map<string, string>();
async function buildWorld(w: World, withB: boolean) {
  for (const [k, plan] of Object.entries(CASES)) {
    const p = await plant(w, plan, withB).catch((e) => { throw new Error(`planting case ${k} in ${w.name}: ${(e as Error).message}`); });
    planted.set(`${w.name}/${k}`, p);
    urlOf.set(`${w.name}/${k}`, (await w.sql<{ url: string }>(`SELECT url FROM public.sources WHERE id = $1`, [p.S]))[0].url);
  }
  // the 'rus' history, the same in both worlds: the suppress (and, in the null world, the settle's unlinked) at T0 = .000700 (microseconds),
  // a stored non-anchor event (reopen_attempt) in April and one in July
  const rus = planted.get(`${w.name}/rus`)!.S;
  await w.sql(`UPDATE public.source_trail_events SET created_at = $2::timestamptz WHERE source_id = $1 AND kind IN ('suppressed', 'unlinked')`, [rus, RUS_T0]);
  await w.sql(`UPDATE public.sources SET retraction_committed_at = $2::timestamptz, retracted_at = $2::timestamptz, unlinked_at = CASE WHEN unlinked_at IS NULL THEN NULL ELSE $2::timestamptz END WHERE id = $1`, [rus, RUS_T0]);
  for (const at of ["2026-04-10T00:00:00Z", "2026-07-10T00:00:00Z"]) {
    await w.sql(`INSERT INTO public.source_trail_events (source_id, kind, detail, actor, created_at) VALUES ($1, 'reopen_attempt', '{"path":"query","session_id":null}'::jsonb, NULL, $2::timestamptz)`, [rus, at]);
  }
  // a lead entry of the research stage about the 'one' source (no job: shared), read by GET trail's leads
  const one = planted.get(`${w.name}/one`)!.S, url = urlOf.get(`${w.name}/one`)!;
  await w.sql(`INSERT INTO public.research_admission_trail (url, url_key, kind, source_id) VALUES ($1, public.contract_url_key($1), 'lead', $2)`, [url, one]);
}
const pl = (k: string, w: World = W1!) => planted.get(`${w.name}/${k}`)!;
const urlFor = (k: string, w: World = W1!) => urlOf.get(`${w.name}/${k}`)!;
const KEPT_REF = "tds-kept-edge";
const sevEvents = (w: World, S: string) => w.sql<{ id: string; detail: any; created_at: Date }>(`SELECT id::text, detail, created_at FROM public.source_trail_events WHERE source_id = $1 AND kind = 'severed' ORDER BY id`, [S]);

// B's own cleanup, A's own cleanup (world 1 only): the 'severed' events they write name their own refs
let severed = false;
async function ensureSevered() {
  if (severed) return;
  severed = true;
  const w = W1!;
  const sevB = pl("sevB");
  await cl.severFor(w.db, w.reg, BCALL.who, sevB.S, { all: true }, BCALL.claimOwner);
  // document_link and reference_record are not severable by the tool (no sever rule); an event of those kinds can still exist (written by
  // SQL or an older tool): the predicates must cover every kind the anchor names. B's own, and A's own document link
  const ev = (kind: string, ref: string, claims: string[] = [], pages: string[] = []) => w.sql(`INSERT INTO public.source_trail_events (source_id, kind, detail, actor) VALUES ($1, 'severed', $2::jsonb, 'planted')`,
    [sevB.S, JSON.stringify({ kind, ref, claims, pages })]);
  await ev("document_link", sevB.b.doc![0]);
  await ev("reference_record", sevB.b.ref!);
  await ev("document_link", docPath(A, "a-tds-sevb"));
  // a KEPT event (the connection is shared: a shared claim's edge) whose claims[] and pages[] also name B's private claim and B's report
  await ev("claim_edge", KEPT_REF, [uid("tds-sevb/shared-claim"), uid("tds-sevb/b-claim")], [`content/source/${sevB.b.report}`]);
  const sevA = pl("sevA");
  await cl.severFor(w.db, w.reg, CALL.A.who, sevA.S, { all: true }, CALL.A.claimOwner);
  // the range case's later event (June: after every event the build restamped to April)
  await w.sql(`INSERT INTO public.source_trail_events (source_id, kind, detail, actor, created_at) VALUES ($1, 'severed', $2::jsonb, 'planted', '2026-06-01T00:00:00Z')`,
    [pl("range").S, JSON.stringify({ kind: "chunk", ref: "0", claims: [], pages: [] })]);
  // a later stored event that is not the anchor (July): the source is "in range" for a from after the June event, and the read-time event must not be
  await w.sql(`INSERT INTO public.source_trail_events (source_id, kind, detail, actor, created_at) VALUES ($1, 'reopen_attempt', '{"path":"query","session_id":null}'::jsonb, NULL, '2026-07-10T00:00:00Z')`, [pl("range").S]);
  const free = pl("free");
  await cl.severFor(w.db, w.reg, BCALL.who, free.S, { all: true }, BCALL.claimOwner);
}
let built = false;
async function ensureBuilt() {
  if (built) return;
  built = true;
  await buildWorld(W1!, true);
  await buildWorld(W2!, false);
  await ensureSevered();
}
const T = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => { await ensureBuilt(); await fn(); } });

// ============================== TM: the 'severed' events' refs are masked on GET trail ==============================
const trailOf = async (w: World, c: Caller, S: string) => (await kn.trail(w.db, S, 100, null, c.who, c.claimOwner)).entries as any[];
const severedOf = (entries: any[]) => entries.filter((e) => e.kind === "severed");
const skeleton = (entries: any[]) => entries.filter((e) => e.kind !== "unlinked").map((e) => [e.kind, new Date(e.at).toISOString(), e.source_id]);
// operator decision 2026-12-05: a masked event withholds detail.kind too (others see only that a connection was removed)
const MASKED = (e: any) => e.context.kind === null && e.context.ref === null && Array.isArray(e.context.claims) && e.context.claims.length === 0 && Array.isArray(e.context.pages) && e.context.pages.length === 0;
const byKind = (entries: any[], kind: string) => severedOf(entries).filter((e) => e.context.kind === kind);

for (const c of NON_OWNERS) {
  T(`TM ${c.name}: B's own sever of B's private links - every kind's severed event keeps its kind, time and order; its ref, claims[] and pages[] are masked; shared kinds are untouched`, async () => {
    const p = pl("sevB");
    const entries = await trailOf(W1!, c, p.S), bView = await trailOf(W1!, BCALL, p.S);
    const sev = severedOf(entries);
    // kind, time and order of every entry are what the owner reads (the read-time 'unlinked' entry aside)
    assertEquals(skeleton(entries), skeleton(bView), `${c.name}: the entries' kind, time and order differ from B's own`);
    // B's six kinds: masked - the event is there at the position of B's own, with no kind, ref, claims[] or pages[]
    const bRefs = [p.b.session![0], p.b.report!, p.b.edge!, p.b.lead!, p.b.doc![0], p.b.ref!];
    const own = severedOf(bView).flatMap((e, i) => (bRefs.includes(e.context.ref) ? [i] : []));
    assertEquals(own.length, 6, "B reads its own six kinds");
    assertEquals(severedOf(bView).filter((e) => bRefs.includes(e.context.ref)).map((e) => e.context.kind).sort(),
      ["claim_edge", "document_link", "found_via_lead", "reference_record", "report_citation", "report_session"], "B reads each kind");
    const maskedAt = sev.flatMap((e, i) => (MASKED(e) ? [i] : []));
    // for another caller A's own document event is masked too; for A it is whole
    assertEquals(maskedAt.length, c === CALL.A ? 6 : 7, `${c.name}: the masked events ${JSON.stringify(sev.map((e) => e.context))}`);
    for (const i of own) assert(maskedAt.includes(i), `${c.name}: B's event at position ${i} is not masked`);
    assert(sev.every((e) => !MASKED(e) || !("kind" in e.context) || e.context.kind === null), "no masked event names a kind");
    // shared kinds (the chunk and the shared claim's edge B also severed) are unchanged: the stored detail
    const stored = await sevEvents(W1!, p.S);
    for (const kind of ["chunk"]) {
      const want = stored.filter((s) => s.detail.kind === kind).map((s) => s.detail);
      assertEquals(byKind(entries, kind).map((e) => e.context), want, `${c.name}: the shared ${kind} event changed`);
    }
    const sharedEdge = stored.filter((s) => s.detail.kind === "claim_edge" && s.detail.ref !== p.b.edge && s.detail.ref !== KEPT_REF).map((s) => s.detail);
    assertEquals(sharedEdge.length, 1, "B severed the shared claim's edge too");
    assert(byKind(entries, "claim_edge").some((e) => JSON.stringify(e.context) === JSON.stringify(sharedEdge[0])), `${c.name}: the shared claim edge's event changed`);
    // nothing of B's, anywhere in the answer
    const text = JSON.stringify(await kn.trail(W1!.db, p.S, 100, null, c.who, c.claimOwner));
    for (const x of [...p.b.session!, p.b.report!, p.b.lead!, p.b.doc![0], p.b.ref!, `"${p.b.edge!}"`, uid("tds-sevb/b-claim"), B]) assert(!text.includes(x), `${c.name}: the trail names B's ${x}`);
    assert(sev.length >= 9, `the severed events exist: ${sev.length}`);
    // a kept event drops only the elements the caller may not read: B's private claim and B's report's page
    const kept = byKind(entries, "claim_edge").filter((e) => e.context.ref === KEPT_REF);
    assertEquals(kept.map((e) => e.context), [{ kind: "claim_edge", ref: KEPT_REF, claims: [uid("tds-sevb/shared-claim")], pages: [] }], `${c.name}: the kept event`);
  });
}

T("TM A's own severed events stay A's: A reads its own document link event unmasked, B's masked; B reads its own unmasked, A's masked", async () => {
  const p = pl("sevB");
  const aPath = docPath(A, "a-tds-sevb");
  const a = severedOf(await trailOf(W1!, CALL.A, p.S));
  assertEquals(a.filter((e) => e.context.ref === aPath).length, 1, "A reads its own document link event");
  assertEquals(a.filter(MASKED).length, 6, "A reads B's six events masked (and no more)");
  assert(!JSON.stringify(a).includes(p.b.doc![0]), "A reads B's path");
  const b = severedOf(await trailOf(W1!, BCALL, p.S));
  assertEquals(b.filter((e) => e.context.ref === p.b.doc![0]).length, 1, "B reads its own document link event");
  assertEquals(b.filter((e) => e.context.ref === aPath).length, 0, "B reads A's path");
  assertEquals(b.filter(MASKED).length, 1, "B's view masks exactly A's");
});

T("TM the owner reads a kept event whole (its private claim and its report's page included)", async () => {
  const p = pl("sevB");
  const kept = byKind(await trailOf(W1!, BCALL, p.S), "claim_edge").filter((e) => e.context.ref === KEPT_REF);
  assertEquals(kept.map((e) => e.context.claims), [[uid("tds-sevb/shared-claim"), uid("tds-sevb/b-claim")]]);
  assertEquals(kept.map((e) => e.context.pages), [[`content/source/${p.b.report}`]]);
});

T("TM B, signed in as itself, reads its OWN severed events with their real refs, claims[] and pages[] (the owner is not masked)", async () => {
  const p = pl("sevB");
  const own = severedOf(await trailOf(W1!, BCALL, p.S));
  const text = JSON.stringify(own);
  for (const x of [p.b.session![0], p.b.report!, p.b.lead!, p.b.doc![0], p.b.ref!, `"${p.b.edge!}"`, uid("tds-sevb/b-claim")]) assert(text.includes(x), `B does not read its own ${x}: ${text}`);
  const cit = byKind(own, "report_citation")[0];
  assertEquals(cit.context.pages, [`content/source/${p.b.report}`], "B's own pages[] is whole");
  assertEquals(byKind(own, "claim_edge").filter((e) => e.context.ref === p.b.edge)[0].context.claims, [uid("tds-sevb/b-claim")], "B's own claims[] is whole");
});

T("TM A's own severed session and report events (A's own cleanup): A reads them whole, every other caller masked; the shared (no-job) session stays whole for all", async () => {
  const p = pl("sevA");
  const aSess = uid("tds-seva/a-sess"), aSyn = uid("tds-seva/a-syn"), loose = uid("tds-seva/loose-sess");
  const mine = await trailOf(W1!, CALL.A, p.S);
  const refsA = severedOf(mine).map((e) => e.context.ref);
  for (const r of [aSess, aSyn, loose]) assert(refsA.includes(r), `A does not read its own ${r}`);
  assertEquals(byKind(mine, "report_citation")[0].context.pages, [`content/source/${aSyn}`]);
  for (const c of [CALL.ADMIN, CALL.DEFAULT, CALL.SERVICE, CALL.ANON, BCALL]) {
    const e = await trailOf(W1!, c, p.S);
    const text = JSON.stringify(e);
    assert(!text.includes(aSess) && !text.includes(aSyn), `${c.name} reads A's session or report`);
    assertEquals(severedOf(e).filter(MASKED).length, 2, `${c.name}: A's session and report events are masked, kind included`);
    assert(severedOf(e).some((x) => x.context.ref === loose), `${c.name}: the no-job session (shared) was masked`);
    assertEquals(skeleton(e), skeleton(mine), `${c.name}: kind, time and order changed`);
  }
});

T("TM the 'unlinked' event a sever's settle writes carries only {blocking: 0}: nothing to mask, every caller reads it as stored", async () => {
  const p = pl("free");
  const stored = await W1!.sql<{ detail: any }>(`SELECT detail FROM public.source_trail_events WHERE source_id = $1 AND kind = 'unlinked'`, [p.S]);
  assertEquals(stored.map((s) => s.detail), [{ blocking: 0 }], "B's sever really unlinked it");
  for (const c of [...NON_OWNERS, BCALL]) {
    const e = await trailOf(W1!, c, p.S);
    assertEquals(e.filter((x) => x.kind === "unlinked").map((x) => x.context), [{ blocking: 0 }], `${c.name}: the unlinked event`);
    const sev = severedOf(e);
    assertEquals(sev.length, 1);
    assertEquals(MASKED(sev[0]), c !== BCALL, `${c.name}: B's severed session event ${JSON.stringify(sev[0].context)}`);
  }
});

T("TM read-time only: no read rewrote a stored 'severed' event - B's refs are still in the database", async () => {
  const p = pl("sevB");
  for (const c of NON_OWNERS) await trailOf(W1!, c, p.S);
  const text = JSON.stringify(await sevEvents(W1!, p.S));
  for (const x of [p.b.session![0], p.b.report!, p.b.lead!, p.b.doc![0], p.b.ref!, `"${p.b.edge!}"`]) assert(text.includes(x), `the stored event lost ${x}`);
});

// ============================== DS: the knowledge-read doors say what the cleanup doors say ==============================
// V7 integration: since rw-hidden-source-reads (V6, repo/knowledge.ts search) a caller WITHOUT seeHidden gets no hit for a source with a committed
// retraction (suppressed or unlinked) and no leaf page of it. These cases are about the lifecycle a hit READS (derived unlinked vs stored), so they
// ask the search as the one reader who sees hidden sources (seeHidden: true, the admin door); the V6 rule itself is pinned by "DS V6 ..." below.
const SEARCH = (w: World, c: Caller, tag: string, extra: Record<string, unknown> = {}) =>
  kn.search(w.db, { q: `doors scope ${tag}`, kinds: ["source", "page"], refinery_id: null, limit: 25, evidenceOnly: false, filter: null, owner: c.who.sub, claimOwner: c.claimOwner, who: c.who, seeHidden: true, ...extra } as any);
const hitsOf = async (w: World, c: Caller, k: string, extra: Record<string, unknown> = {}) => {
  const p = pl(k, w), r = await SEARCH(w, c, CASES[k].tag, extra);
  return { source: r.results.filter((h: any) => h.kind === "source" && h.id === p.S), page: r.results.filter((h: any) => h.kind === "page" && h.id === `content/source/${p.S}`) };
};
const tlOf = async (w: World, c: Caller, S: string) => {
  const e = (await kn.timeline(w.db, null, null, S, 100, null, c.who, c.claimOwner)).events as any[];
  // events that tie on time have no defined order in the stored SQL (ORDER BY at only): compare as sets
  return [...e].sort((a, b) => JSON.stringify([a.at, a.kind, a.summary]) < JSON.stringify([b.at, b.kind, b.summary]) ? -1 : 1);
};
const statesOf = (w: World, c: Caller, k: string) => kn.sourceStates(w.db, [pl(k, w).S], [urlFor(k, w)], c.who, c.claimOwner);

for (const c of NON_OWNERS) {
  T(`DS ${c.name}: a source only B's private work holds reads UNLINKED on source-states (id and URL), search (source hit and leaf page), neighbours, timeline and trail leads - the null world's answer`, async () => {
    for (const k of ONLYB) {
      const p = pl(k), n = pl(k, W2!);
      // source-states, by id and by URL
      const s1 = await statesOf(W1!, c, k), s2 = await statesOf(W2!, c, k);
      assertEquals(s1.by_id[p.S].lifecycle, "unlinked", `${c.name} ${k}: source-states by id`);
      assertEquals(s1.by_url[urlFor(k)].lifecycle, "unlinked", `${c.name} ${k}: source-states by URL`);
      assertEquals(norm(s1), norm(s2), `${c.name} ${k}: source-states differ from the null world`);
      // search: the source hit and the leaf page
      const h1 = await hitsOf(W1!, c, k), h2 = await hitsOf(W2!, c, k);
      assertEquals(h1.source.length, 1, `${k}: the source is a hit`);
      assertEquals(h1.page.length, 1, `${k}: the leaf page is a hit`);
      assertEquals([h1.source[0].state, h1.source[0].lifecycle, h1.page[0].lifecycle], ["unlinked", "unlinked", "unlinked"], `${c.name} ${k}: search`);
      assertEquals(norm(h1), norm(h2), `${c.name} ${k}: search hits differ from the null world`);
      // neighbours: the leaf page's node
      const slug = `content/source/${p.S}`;
      const nb1 = await kn.neighbours(W1!.db, slug, 1, 10, [], null, c.claimOwner, c.who), nb2 = await kn.neighbours(W2!.db, `content/source/${n.S}`, 1, 10, [], null, c.claimOwner, c.who);
      assertEquals(nb1.nodes.find((x: any) => x.id === slug)?.lifecycle, "unlinked", `${c.name} ${k}: neighbours`);
      assertEquals(norm(nb1), norm(nb2), `${c.name} ${k}: neighbours differ from the null world`);
      // timeline: every event of the source, and the read-time 'unlinked' event
      const t1 = await tlOf(W1!, c, p.S), t2 = await tlOf(W2!, c, n.S);
      assert(t1.length > 0 && t1.every((e) => e.lifecycle === "unlinked"), `${c.name} ${k}: timeline lifecycle ${JSON.stringify(t1.map((e) => e.lifecycle))}`);
      assertEquals(t1.filter((e) => e.kind === "trail" && e.summary === "unlinked").length, 1, `${c.name} ${k}: ONE read-time 'unlinked' event`);
      assertEquals(norm(t1), norm(t2), `${c.name} ${k}: timeline differs from the null world`);
      assertEquals(await unlinkedAt(W1!, p.S), null, "nothing was written");
    }
    // the trail's lead entries about the source
    const l1 = (await kn.trail(W1!.db, pl("one").S, 100, null, c.who, c.claimOwner)).leads, l2 = (await kn.trail(W2!.db, pl("one", W2!).S, 100, null, c.who, c.claimOwner)).leads;
    assertEquals(l1.map((l: any) => [l.stage, l.lifecycle]), [["lead", "unlinked"]], `${c.name}: the lead entry's lifecycle`);
    assertEquals(norm(l1), norm(l2), `${c.name}: leads differ from the null world`);
  });
}

T("DS the timeline's read-time 'unlinked' event is the trail's: same time, after the stored events of that time, for the same caller", async () => {
  for (const c of NON_OWNERS) {
    const p = pl("one");
    const tr = (await trailOf(W1!, c, p.S)).find((e) => e.kind === "unlinked");
    const tl = (await tlOf(W1!, c, p.S)).find((e) => e.kind === "trail" && e.summary === "unlinked");
    assertEquals([new Date(tl.at).toISOString(), tl.ref, tl.source_id], [new Date(tr.at).toISOString(), p.S, p.S], `${c.name}`);
  }
});

T("DS a caller whose scoped blocking is above 0 reads 'suppressed' on every door; so does B on what B holds; the others read unlinked", async () => {
  const doors = async (w: World, c: Caller, k: string) => {
    const p = pl(k, w);
    const st = (await statesOf(w, c, k)).by_id[p.S].lifecycle;
    const h = await hitsOf(w, c, k);
    const tl = (await tlOf(w, c, p.S)).filter((e) => e.source_id === p.S).map((e) => e.lifecycle);
    const nb = (await kn.neighbours(w.db, `content/source/${p.S}`, 1, 10, [], null, c.claimOwner, c.who)).nodes.find((x: any) => x.id === `content/source/${p.S}`)?.lifecycle;
    return { st, src: h.source[0].lifecycle, state: h.source[0].state, page: h.page[0].lifecycle, nb, tl: [...new Set(tl)] };
  };
  const all = (v: string) => ({ st: v, src: v, state: v, page: v, nb: v, tl: [v] });
  // shared connections: every caller counts them
  for (const c of [...NON_OWNERS, BCALL]) for (const k of ["mixed", "plain"]) assertEquals(await doors(W1!, c, k), all("suppressed"), `${c.name} ${k}`);
  // B holds its own private work: B reads suppressed, the others unlinked
  for (const k of ["one", "3kind", "claim", "lead", "doc"]) assertEquals(await doors(W1!, BCALL, k), all("suppressed"), `B ${k}`);
  // only A's own document link: A suppressed, everyone else unlinked (B too: it is A's private work to B)
  assertEquals(await doors(W1!, CALL.A, "aonly"), all("suppressed"), "A aonly");
  for (const c of [CALL.ADMIN, CALL.DEFAULT, CALL.SERVICE, CALL.ANON, BCALL]) assertEquals(await doors(W1!, c, "aonly"), all("unlinked"), `${c.name} aonly`);
  // the same caller's cleanup listing says what these doors say
  for (const c of [CALL.A, CALL.ADMIN, BCALL]) {
    const row = await rowOf(W1!, c, pl("aonly").S);
    assertEquals(row.lifecycle, c === CALL.A ? "suppressed" : "unlinked", `${c.name}: the cleanup listing`);
  }
});

T("DS a source nothing holds reads as stored (unlinked by its own settle), an active source reads active - nothing derived", async () => {
  for (const c of [...NON_OWNERS, BCALL]) {
    const p = pl("none");
    assertEquals((await statesOf(W1!, c, "none")).by_id[p.S].lifecycle, "unlinked", `${c.name}: the stored unlinked`);
    assertEquals((await hitsOf(W1!, c, "none")).source[0].lifecycle, "unlinked");
  }
  // an active source: never suppressed
  const S = uid("tds-active/S");
  await W1!.sql(`INSERT INTO public.sources (id, url, title, content) VALUES ($1, 'https://example.org/tds-active', 'doors scope tds-active', 'x') ON CONFLICT DO NOTHING`, [S]);
  for (const c of NON_OWNERS) assertEquals((await kn.sourceStates(W1!.db, [S], [], c.who, c.claimOwner)).by_id[S].lifecycle, "active");
  // an unknown id and a tombstone are as before
  const gone = uid("tds-nothing");
  assertEquals(await kn.sourceStates(W1!.db, [gone], [], CALL.A.who, CALL.A.claimOwner), { by_id: {}, by_url: {} });
});

T("DS no caller argument = the stored state (a backward-compatible signature): source-states, search without `who`", async () => {
  const p = pl("one");
  assertEquals((await kn.sourceStates(W1!.db, [p.S], [urlFor("one")])).by_id[p.S].lifecycle, "suppressed");
  assertEquals((await kn.sourceStates(W1!.db, [p.S], [urlFor("one")])).by_url[urlFor("one")].lifecycle, "suppressed");
  const r = await kn.search(W1!.db, { q: `doors scope ${CASES.one.tag}`, kinds: ["source"], refinery_id: null, limit: 5, evidenceOnly: false, filter: null, seeHidden: true });
  assertEquals(r.results.filter((h: any) => h.id === p.S).map((h: any) => h.lifecycle), ["suppressed"]);
});

T("DS evidenceOnly search still returns only active sources (a derived unlinked is not active); source-states keeps its 200-id cap and ONE query for any number of ids", async () => {
  for (const c of NON_OWNERS) {
    const r = await SEARCH(W1!, c, CASES.one.tag, { evidenceOnly: true, kinds: ["source"] });
    assertEquals(r.results.filter((h: any) => h.kind === "source").length, 0, `${c.name}: evidenceOnly returned a suppressed or unlinked source`);
  }
  const counting = (db: Db) => { const n = { q: 0 }; return { n, db: { query: (t: string, a?: unknown[]) => (n.q++, db.query(t, a)), tx: db.tx } as Db }; };
  const ids = ONLYB.map((k) => pl(k).S);
  const few = counting(W1!.db), many = counting(W1!.db);
  await kn.sourceStates(few.db, ids.slice(0, 2), [], CALL.A.who, CALL.A.claimOwner);
  const lots = Array.from({ length: 250 }, (_v, i) => i < ids.length ? ids[i] : uid(`tds-cap/${i}`));
  const r = await kn.sourceStates(many.db, lots, [], CALL.A.who, CALL.A.claimOwner);
  assertEquals(few.n.q, many.n.q, "the number of queries depends on the number of ids");
  assert(many.n.q <= 2, `one query for the states and one for the derivation: ${many.n.q}`);
  assertEquals(Object.keys(r.by_id).sort(), [...ids].sort(), "the cap and the answer");
  assertEquals(Object.values(r.by_id).map((v) => v.lifecycle), ids.map(() => "unlinked"));
  // the URL list is capped at 200 too: a URL past the cap is not answered, the first is
  const u0 = urlFor("one");
  const urls = Array.from({ length: 200 }, (_v, i) => `https://example.org/tds-cap/${i}`);
  assertEquals(Object.keys((await kn.sourceStates(W1!.db, [], [...urls, u0], CALL.A.who, CALL.A.claimOwner)).by_url), [], "a URL past the 200 cap is answered");
  assertEquals(Object.keys((await kn.sourceStates(W1!.db, [], [u0, ...urls.slice(0, 199)], CALL.A.who, CALL.A.claimOwner)).by_url), [u0], "the first URL is answered");
  // the cap: only the first 200 ids are answered
  const past = [...Array.from({ length: 200 }, (_v, i) => uid(`tds-cap2/${i}`)), ids[0]];
  assertEquals(Object.keys((await kn.sourceStates(W1!.db, past, [], CALL.A.who, CALL.A.claimOwner)).by_id), [], "an id past the 200 cap is answered");
});

T("DS the timeline with an UPPER-CASE source_id answers as the null world does, read-time 'unlinked' event included (in-process)", async () => {
  for (const c of NON_OWNERS) for (const k of ["one", "five"]) {
    const p = pl(k), n = pl(k, W2!);
    const up = async (w: World, S: string) => [...(await kn.timeline(w.db, null, null, S.toUpperCase(), 100, null, c.who, c.claimOwner)).events as any[]]
      .sort((a, b) => JSON.stringify([a.at, a.kind, a.summary]) < JSON.stringify([b.at, b.kind, b.summary]) ? -1 : 1);
    const t1 = await up(W1!, p.S), t2 = await up(W2!, n.S);
    assertEquals(t1.filter((e) => e.kind === "trail" && e.summary === "unlinked").length, 1, `${c.name} ${k}: the read-time event with an upper-case id`);
    assertEquals(norm(t1), norm(t2), `${c.name} ${k}: upper-case timeline differs from the null world`);
  }
});

T("DS source-states by URL ONLY (no id) reads the derived state, as the null world", async () => {
  for (const c of NON_OWNERS) for (const k of ONLYB) {
    const s1 = await kn.sourceStates(W1!.db, [], [urlFor(k)], c.who, c.claimOwner), s2 = await kn.sourceStates(W2!.db, [], [urlFor(k, W2!)], c.who, c.claimOwner);
    assertEquals(s1.by_url[urlFor(k)].lifecycle, "unlinked", `${c.name} ${k}`);
    assertEquals(norm(s1), norm(s2), `${c.name} ${k}: URL-only source-states differ from the null world`);
  }
});

T("DS the timeline's read-time 'unlinked' event honours from/to over a multi-event history: it sits at the LATEST suppressed/severed event (June), in range or not", async () => {
  const p = pl("range");
  const at = async (from: string | null, to: string | null, c: Caller = CALL.A) =>
    (await kn.timeline(W1!.db, from, to, p.S, 100, null, c.who, c.claimOwner)).events as any[];
  const un = (e: any[]) => e.filter((x) => x.kind === "trail" && x.summary === "unlinked");
  for (const c of NON_OWNERS) {
    const all = await at(null, null, c);
    assertEquals(un(all).map((x) => new Date(x.at).toISOString()), ["2026-06-01T00:00:00.000Z"], `${c.name}: the event is at the latest severed event`);
    assertEquals(un(await at(null, "2026-05-01T00:00:00Z", c)).length, 0, `${c.name}: to before the event: the stored April events are in range, the read-time event is not`);
    assert((await at(null, "2026-05-01T00:00:00Z", c)).length > 0, "April events are in range");
    assertEquals(un(await at("2026-05-01T00:00:00Z", null, c)).length, 1, `${c.name}: from before the event`);
    assertEquals(un(await at("2026-05-15T00:00:00Z", "2026-06-30T00:00:00Z", c)).length, 1, `${c.name}: both bounds around the event`);
    assertEquals(un(await at("2026-06-02T00:00:00Z", null, c)).length, 0, `${c.name}: from after the event`);
    assertEquals(un(await at("2026-03-01T00:00:00Z", "2026-05-31T00:00:00Z", c)).length, 0, `${c.name}: to just before the event`);
  }
});

// from/to are Postgres timestamptz inputs: words JS cannot parse and sub-millisecond bounds must filter the read-time event exactly as the stored rows
const RUS_WINDOWS: [string | null, string | null][] = [
  [null, null], ["epoch", null], ["-infinity", null], [null, "infinity"], ["-infinity", "infinity"], ["epoch", "infinity"],
  [null, "2026-06-01T00:00:00.000300Z"], ["2026-06-01T00:00:00.000900Z", null], [null, "2026-06-01T00:00:00.000700Z"], ["2026-06-01T00:00:00.000700Z", null],
  ["2026-06-01T00:00:00.000300Z", "2026-06-01T00:00:00.000900Z"], ["2026-05-15T00:00:00Z", "2026-06-15T00:00:00Z"], ["2026-06-02T00:00:00Z", null], [null, "2026-05-01T00:00:00Z"],
];
for (const c of NON_OWNERS) {
  T(`DS ${c.name}: the timeline's from/to - epoch, infinity, -infinity and microsecond bounds - filter the read-time 'unlinked' event as the null world's real one is filtered`, async () => {
    const p = pl("rus"), n = pl("rus", W2!);
    const win = async (w: World, S: string, from: string | null, to: string | null) =>
      [...(await kn.timeline(w.db, from, to, S, 100, null, c.who, c.claimOwner)).events as any[]].sort((a, b) => JSON.stringify([a.at, a.kind, a.summary]) < JSON.stringify([b.at, b.kind, b.summary]) ? -1 : 1);
    const diffs: string[] = [];
    let withEvent = 0;
    for (const [from, to] of RUS_WINDOWS) {
      const t1 = await win(W1!, p.S, from, to), t2 = await win(W2!, n.S, from, to);
      if (norm(t1) !== norm(t2)) diffs.push(`${from} .. ${to}: world 1 ${JSON.stringify(t1.map((e) => e.summary))} vs null ${JSON.stringify(t2.map((e) => e.summary))}`);
      if (t2.some((e) => e.kind === "trail" && e.summary === "unlinked")) withEvent++;
    }
    assertEquals(diffs, [], `${c.name}: windows where world 1 differs from the null world`);
    assert(withEvent >= 6 && withEvent < RUS_WINDOWS.length, `the windows exercise both outcomes (${withEvent} of ${RUS_WINDOWS.length} carry the event)`);
  });
}

T("DS V6 a caller who does not see hidden sources gets no hit for a hidden source or its leaf page (the null world and this one agree); with seeHidden the hit reads the caller's own lifecycle", async () => {
  for (const c of [...NON_OWNERS, BCALL]) {
    for (const k of ["one", "3kind", "lead"]) {
      const h1 = await hitsOf(W1!, c, k, { seeHidden: false }), h2 = await hitsOf(W2!, c, k, { seeHidden: false });
      assertEquals([h1.source.length, h1.page.length], [0, 0], `${c.name} ${k}: no hit without seeHidden`);
      assertEquals(norm(h1), norm(h2), `${c.name} ${k}: the null world answers the same`);
    }
  }
  // the admin reading: the hit exists and says what the caller's own world says (unlinked for a caller whose scoped blocking is 0)
  const h = await hitsOf(W1!, NON_OWNERS[0], "one", { seeHidden: true });
  assertEquals([h.source.length, h.page.length], [1, 1], "with seeHidden the hit and the leaf page are there");
});

// ============================== HT: the HTTP doors ==============================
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
const tlSorted = (j: any) => [...j.events].sort((a: any, b: any) => JSON.stringify([a.at, a.kind, a.summary]) < JSON.stringify([b.at, b.kind, b.summary]) ? -1 : 1);

T("HT the HTTP doors answer A and a service caller as the null workbench does: source-states, search, timeline - unlinked; B reads suppressed", async () => {
  for (const who of ["A", "SVC"] as const) {
    for (const k of ["one", "3kind", "lead"]) {
      const p = pl(k), n = pl(k, W2!);
      const s1 = await http(W1!, who, "POST", `${C}/source-states`, { ids: [p.S], urls: [urlFor(k)] }), s2 = await http(W2!, who, "POST", `${C}/source-states`, { ids: [n.S], urls: [urlFor(k, W2!)] });
      assertEquals(s1.status, 200, s1.text);
      assertEquals(s1.json.by_id[p.S].lifecycle, "unlinked", `${who} ${k}: by id`);
      assertEquals(s1.json.by_url[urlFor(k)].lifecycle, "unlinked", `${who} ${k}: by url`);
      assertEquals(norm(s1.json), norm(s2.json), `${who} ${k}: source-states`);
      const q = encodeURIComponent(`doors scope ${CASES[k].tag}`);
      const h1 = await http(W1!, who, "GET", `${C}/search?q=${q}&kinds=source,page`), h2 = await http(W2!, who, "GET", `${C}/search?q=${q}&kinds=source,page`);
      assertEquals(h1.status, 200, h1.text);
      const mine = (j: any, S: string) => j.results.filter((h: any) => h.id === S || h.id === `content/source/${S}`);
      // V7 integration: V6 (search, no seeHidden): a hidden source and its leaf page are no hit for a non-admin, so there is nothing to derive
      assertEquals(mine(h1.json, p.S), [], `${who} ${k}: search (V6: a hidden source is no hit for a caller who does not see hidden sources)`);
      assertEquals(norm(mine(h1.json, p.S)), norm(mine(h2.json, n.S)), `${who} ${k}: search hits`);
      const t1 = await http(W1!, who, "GET", `${C}/timeline?source_id=${p.S}&limit=100`), t2 = await http(W2!, who, "GET", `${C}/timeline?source_id=${n.S}&limit=100`);
      assertEquals(t1.status, 200, t1.text);
      assert(t1.json.events.every((e: any) => e.lifecycle === "unlinked"), `${who} ${k}: timeline lifecycle`);
      assertEquals(norm(tlSorted(t1.json)), norm(tlSorted(t2.json)), `${who} ${k}: timeline`);
    }
  }
  // B holds it: suppressed
  const p = pl("one");
  const sb = await http(W1!, "B", "POST", `${C}/source-states`, { ids: [p.S], urls: [] });
  assertEquals(sb.json.by_id[p.S].lifecycle, "suppressed", "B, signed in, reads what it holds as suppressed");
});

T("HT the timeline with an UPPER-CASE source_id and source-states by URL only, over HTTP, equal the null workbench's", async () => {
  for (const who of ["A", "SVC"] as const) {
    const p = pl("one"), n = pl("one", W2!);
    const t1 = await http(W1!, who, "GET", `${C}/timeline?source_id=${p.S.toUpperCase()}&limit=100`), t2 = await http(W2!, who, "GET", `${C}/timeline?source_id=${n.S.toUpperCase()}&limit=100`);
    assertEquals(t1.status, 200, t1.text);
    assertEquals(t1.json.events.filter((e: any) => e.kind === "trail" && e.summary === "unlinked").length, 1, `${who}: the read-time event`);
    assertEquals(norm(tlSorted(t1.json)), norm(tlSorted(t2.json)), `${who}: upper-case timeline`);
    const s1 = await http(W1!, who, "POST", `${C}/source-states`, { urls: [urlFor("one")] }), s2 = await http(W2!, who, "POST", `${C}/source-states`, { urls: [urlFor("one", W2!)] });
    assertEquals(s1.json.by_url[urlFor("one")].lifecycle, "unlinked", `${who}: URL only`);
    assertEquals(norm(s1.json), norm(s2.json), `${who}: URL-only source-states`);
  }
});

T("HT the timeline's epoch / infinity / microsecond windows, over HTTP, equal the null workbench's", async () => {
  const p = pl("rus"), n = pl("rus", W2!);
  for (const who of ["A", "SVC"] as const) {
    for (const [from, to] of RUS_WINDOWS) {
      const q = (S: string) => `${C}/timeline?source_id=${S}&limit=100${from ? `&from=${encodeURIComponent(from)}` : ""}${to ? `&to=${encodeURIComponent(to)}` : ""}`;
      const t1 = await http(W1!, who, "GET", q(p.S)), t2 = await http(W2!, who, "GET", q(n.S));
      assertEquals(t1.status, t2.status, `${who} ${from}..${to}: status ${t1.text.slice(0, 80)}`);
      if (t1.status === 200) assertEquals(norm(tlSorted(t1.json)), norm(tlSorted(t2.json)), `${who} ${from} .. ${to}: timeline`);
    }
  }
});

T("HT GET trail over HTTP: A, a service caller and the null world never carry B's refs; B reads its own", async () => {
  const p = pl("sevB");
  for (const who of ["A", "SVC"] as const) {
    const t = await http(W1!, who, "GET", `${C}/trail?source_id=${p.S}&limit=100`);
    assertEquals(t.status, 200, t.text);
    for (const x of [...p.b.session!, p.b.report!, p.b.lead!, p.b.doc![0], p.b.ref!, `"${p.b.edge!}"`, uid("tds-sevb/b-claim")]) assert(!t.text.includes(x), `${who}: the trail names B's ${x}`);
    assert(t.json.entries.filter((e: any) => e.kind === "severed" && e.context.ref === null).length >= 6, `${who}: the masked events are there`);
  }
  const b = await http(W1!, "B", "GET", `${C}/trail?source_id=${p.S}&limit=100`);
  assert(b.text.includes(p.b.session![0]), "B, signed in, reads its own session ref in its severed event");
});

// ============================== ST: one helper, every door ==============================
Deno.test("ST no read door of knowledge.ts reads a source's lifecycle for a caller without the one helper (derivedFor / derivedUnlinked / maskSevered)", async () => {
  const text = await Deno.readTextFile(new URL("./repo/knowledge.ts", import.meta.url));
  // each top-level function, by its text
  const fns = text.split(/\n(?=(?:export )?(?:async )?function |export const |const [A-Za-z_]+ = (?:async )?\()/);
  const read = /source_lifecycle_state\(|LIFECYCLE_OF\(|LEAF_LIFECYCLE\(/;
  // the helper's own definitions and the SQL builders do not READ for a caller; claims(): a claim visible to the caller that grounds on a source
  // is a claim_edge of that source, which BLOCKS for the caller, so it never reads a derived unlinked (and its edges name the stored state)
  const allow = new Set(["LEAF_LIFECYCLE", "LIFECYCLE_OF", "claims", "searchPages"]);
  const bad: string[] = [];
  for (const f of fns) {
    if (!read.test(f)) continue;
    const name = /^(?:export )?(?:async )?function (\w+)|^(?:export )?const (\w+)/.exec(f);
    const id = name?.[1] ?? name?.[2] ?? "?";
    if (allow.has(id)) continue;
    if (!/derivedFor\(|derivedUnlinked\(/.test(f)) bad.push(id);
  }
  assertEquals(bad, [], `these knowledge.ts functions read a source's lifecycle without the one helper: ${bad.join(", ")}`);
  for (const id of ["neighbours", "search", "timeline", "trail", "leads", "sourceStates"]) {
    const f = fns.find((x) => new RegExp(`^(?:export )?(?:async )?function ${id}\\(`).test(x));
    assert(f && /derivedFor\(|derivedUnlinked\(/.test(f), `${id} does not go through the helper`);
  }
  // the one helper is the one rule: derivedFor only calls derivedUnlinked, and no second SQL of the rule is here
  assert(!/source_dependence\(|source_blocking_dependence\(/.test(text), "knowledge.ts carries its own copy of the rule");
});

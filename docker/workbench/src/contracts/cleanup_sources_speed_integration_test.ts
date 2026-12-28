// deno test src/contracts/cleanup_sources_speed_integration_test.ts - rw-cleanup-sources-speed: GET contract/cleanup/sources answers in
// work that does not grow with the number of sources a person has set aside, and answers exactly what the per-row path answered.
//
// Over a REAL database as the workbench's own role (ob_app_memory), the repository code in process (listSources), with 312 suppressed
// sources (13 shapes x 24): shared connections, a person's own (document link, run session, report), another person's private work of every
// kind (session, report citation, claim, document link, reference, lead), sources held ONLY by another person's work (the derived 'unlinked'
// state), a session linked only by the dead research_jobs.session_id, sources nothing holds, and active sources that must not be listed.
//
//   E  EQUALITY  the ORACLE below is the per-row listSources of the base 4c0b452c (and the per-row derivedUnlinked it used), copied here
//                verbatim; for A, B, an admin acting as A, an admin, the default subject, a service and an anonymous caller, at limit 500
//                and at a small limit, the real listSources returns byte-identical JSON. Each caller's answer differs from the others' on
//                this fixture (the case is not vacuous): a mutant that drops a dependence kind, or that resolves the caller as the owner,
//                fails here (contract-test/cleanup-sources-speed-mutants.json).
//   K  KINDS     the set-based dependence the listing reads equals public.source_dependence() row for row, for every source, so a kind
//                the SQL function gains or changes cannot drift from it unseen.
//   Q  BOUNDED   one list call issues the same number of SQL round trips AND runs public.source_dependence() / source_blocking_dependence()
//                the same number of times at 10 rows and at 312 (pg_stat_user_functions; track_functions = all). On the base the second
//                count grows with the rows: that is the RED.
//   T  TIMING    limit=500 over the fixture, per caller, per-row oracle against the real path (printed, recorded in the findings).
//
// SKIPPED unless CONTRACT_TEST_DB_HOST is set. contract-test/run-cleanup-sources-speed-tests.ps1 runs it in a disposable lab. Never point
// it at a live stack: it writes rows. Environment: CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser: plants rows and reads the
// function counters), CONTRACT_TEST_DB_NAME, CONTRACT_TEST_APP_USER/_PASSWORD (the workbench's own role: the repository code runs as it).
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { type Db, poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import * as cl from "./repo/cleanup.ts";
import * as lc from "./repo/lifecycle.ts";
import { fullCounts, eraseOffered, tallyCounts } from "./logic/cleanup.ts";
import { kindDefs } from "./logic/dependence.ts";
import { reduceIfHidden, seesHiddenSources } from "./logic/hidden.ts";
import { FOREIGN_CONNECTION } from "./repo/derived_unlinked.ts";
import { eyesOf, FOREIGN_HELD_TARGET, HIDDEN_EVENTS_CTE, HIDDEN_RUN_SETS_CTE } from "../documents/ownership.ts";
import type { Identity } from "../middleware/identity.ts";

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !HOST;
const mkPool = (user: string, password: string) =>
  new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432),
    database: Deno.env.get("CONTRACT_TEST_DB_NAME") ?? "openbrain", user, password,
  }, 4, true);
const su = ignore ? null : mkPool(Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "");
const app = ignore ? null : mkPool(Deno.env.get("CONTRACT_TEST_APP_USER") ?? "ob_app_memory", Deno.env.get("CONTRACT_TEST_APP_PASSWORD") ?? "");
const db: Db = ignore ? (null as unknown as Db) : poolDb(app!);
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await su!.connect();
  try {
    return (await c.queryObject<any>(text, args)).rows;
  } finally {
    c.release();
  }
}

// ---- identities ----
const A = "sspeed-aaa", B = "sspeed-bbb", C = "sspeed-ccc";
const idOf = (sub: string, kind: Identity["kind"], extra: Partial<Identity> = {}): Identity =>
  ({ sub, actor: sub, name: sub, key: sub.replace(/[^A-Za-z0-9._-]/g, "_"), kind, admin: false, impersonating: null, ...extra });
interface Caller { name: string; who: Identity; claimOwner: string | null }
const CALLERS: Caller[] = [
  { name: "A", who: idOf(A, "header"), claimOwner: A },
  { name: "B", who: idOf(B, "header"), claimOwner: B },
  // an admin acting as A: subject A, actor the admin; the D2 subject is nobody (act-as is the person's view without their private claims)
  { name: "admin acting as A", who: idOf(A, "user", { admin: true, actor: "sspeed-admin", impersonating: { reason: "support", since: "2026-12-01T00:00:00Z" } }), claimOwner: null },
  { name: "admin", who: idOf("sspeed-admin", "user", { admin: true }), claimOwner: null },
  { name: "default subject", who: idOf("sspeed-default", "default"), claimOwner: null },
  { name: "service", who: idOf("service:sspeed", "service"), claimOwner: null },
  { name: "anonymous", who: idOf("anonymous:", "anonymous"), claimOwner: null },
];

// ======================================================================================================================================
// THE ORACLE: the per-row path of the base (OB1 4c0b452c), copied verbatim from repo/cleanup.ts listSources and repo/derived_unlinked.ts
// derivedUnlinked. It must not be edited to follow a change of the real path: it is what "the same answer" is measured against.
// ======================================================================================================================================
interface ListedRow {
  id: string; title: string; url: string | null; lifecycle: string; reason: string | null; suppressed_at: string; unlinked_at: string | null;
  counts: Record<string, number>;
}
async function oracleDerived(d: Db, who: Identity, claimOwner: string | null, ids: string[]) {
  const want = [...new Set(ids)];
  const out = new Map<string, { at: Date; at_json: string; anchor_id: string | null }>();
  if (!want.length) return out;
  const eyes = eyesOf(who);
  const rows = await d.query<{ id: string; at: Date; at_json: string; anchor_id: string | null }>(
    `WITH ${HIDDEN_RUN_SETS_CTE("$1", "$2", eyes)},
     ${HIDDEN_EVENTS_CTE("$1", "$2", eyes.acting, "ev_te.source_id = ANY($4::uuid[])")},
     cand AS (SELECT s.id, s.retraction_committed_at AS rc FROM public.sources s
               WHERE s.id = ANY($4::uuid[]) AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'suppressed'
                 AND public.source_blocking_dependence(s.id) > 0)
     SELECT c.id::text AS id, a.at, to_jsonb(a.at) #>> '{}' AS at_json, a.anchor_id::text AS anchor_id
       FROM cand c
      CROSS JOIN LATERAL (
        SELECT COALESCE((SELECT max(e.created_at) FROM public.source_trail_events e WHERE e.source_id = c.id AND e.kind IN ('suppressed', 'severed')), c.rc) AS at,
               (SELECT e2.id FROM public.source_trail_events e2 WHERE e2.source_id = c.id AND e2.kind IN ('suppressed', 'severed')
                 ORDER BY e2.created_at DESC, e2.id DESC LIMIT 1) AS anchor_id) a
      WHERE NOT EXISTS (
        SELECT 1 FROM public.source_dependence(c.id) d
          LEFT JOIN public.contract_registry_entries k ON k.registry = 'dependence_kinds' AND k.key = d.kind
         WHERE COALESCE((k.definition ->> 'blocks_erase')::boolean, true)
           AND NOT ${FOREIGN_CONNECTION("d", "$1", "$2", "$3", eyes)}
           AND NOT (d.kind = 'document_link' AND EXISTS (
                 SELECT 1 FROM public.user_document_listings hl WHERE hl.path = d.ref AND ${FOREIGN_HELD_TARGET("c.id", "hl.owner_sub")})))`,
    [who.sub, who.key, claimOwner, want],
  );
  for (const r of rows) out.set(r.id, { at: r.at, at_json: r.at_json, anchor_id: r.anchor_id });
  return out;
}
async function oracleListSources(d: Db, reg: RegistryReader, limit: number, who: Identity, claimOwner: string | null = null, seeHidden = false) {
  const defs = kindDefs(await reg.entries("dependence_kinds"));
  const eyes = eyesOf(who);
  const rows = await d.query<ListedRow>(
    `WITH ${HIDDEN_RUN_SETS_CTE("$2", "$3", eyes)},
     ${HIDDEN_EVENTS_CTE("$2", "$3", eyes.acting, "ev_te.source_id IN (SELECT es.id FROM public.sources es WHERE es.retraction_committed_at IS NOT NULL)")}
     SELECT s.id, s.title, s.url,
            public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) AS lifecycle,
            s.suppression_reason AS reason, s.retraction_committed_at AS suppressed_at, s.unlinked_at,
            COALESCE((SELECT jsonb_object_agg(x.kind, x.n)
                        FROM (SELECT d.kind, count(*)::int AS n FROM public.source_dependence(s.id) d
                               WHERE NOT ${FOREIGN_CONNECTION("d", "$2", "$3", "$4", eyes)} GROUP BY d.kind) x),
                     '{}'::jsonb) AS counts
       FROM public.sources s
      WHERE s.retraction_committed_at IS NOT NULL
      ORDER BY s.retraction_committed_at DESC, s.id
      LIMIT $1`,
    [limit, who.sub, who.key, claimOwner],
  );
  const total = (await d.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.sources WHERE retraction_committed_at IS NOT NULL`))[0].n;
  const derived = await oracleDerived(d, who, claimOwner, rows.filter((r) => r.lifecycle === "suppressed").map((r) => r.id));
  return {
    total,
    sources: rows.map((r) => {
      const dv = derived.get(r.id);
      const counts = dv ? { ...(r.counts ?? {}), trail_event: ((r.counts ?? {}).trail_event ?? 0) + 1 } : (r.counts ?? {});
      const t = tallyCounts(fullCounts(counts), defs);
      const lifecycle = dv ? "unlinked" : r.lifecycle;
      return reduceIfHidden({ ...r, lifecycle, unlinked_at: dv ? dv.at : r.unlinked_at, ...t, erase_allowed: eraseOffered(lifecycle, t.blocking) }, true, seeHidden,
        ["id", "lifecycle", "reason", "suppressed_at", "unlinked_at", "counts", "blocking", "severable", "total", "erase_allowed"], { title: "" });
    }),
  };
}

// ---- deterministic ids ----
function uid(label: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < label.length; i++) {
    h1 = Math.imul(h1 ^ label.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + label.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  const x = (n: number) => n.toString(16).padStart(8, "0");
  const s = x(h1) + x(h2) + x(Math.imul(h1, 31) >>> 0) + x(Math.imul(h2, 17) >>> 0);
  return `5eed5eed-${s.slice(0, 4)}-4${s.slice(4, 7)}-8${s.slice(7, 10)}-${s.slice(10, 22)}`;
}
const edgeId = (tag: string, base: number) => String(base + (parseInt(uid(tag).slice(9, 13), 16) % 50_000) * 4 + ((tag.length * 7) % 4));
const hex64 = (s: string) => (uid(s + "1") + uid(s + "2")).replace(/-/g, "");

// ---- planting: the shapes production writes (as cleanup_doors_scope_integration_test.ts) ----
async function mkSource(tag: string, extra: { chunk?: boolean; claim?: boolean } = {}): Promise<string> {
  const S = uid(`${tag}/S`);
  await sql(`INSERT INTO public.sources (id, url, title, content, metadata) VALUES ($1, $2, $3, 'sources speed text', '{}'::jsonb)`,
    [S, `https://example.org/sources-speed/${tag}/${S}`, `sources speed ${tag}`]);
  if (extra.chunk !== false) await sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, 'a chunk')`, [S]);
  if (extra.claim) {
    const c = uid(`${tag}/shared-claim`);
    await sql(`INSERT INTO public.claims (id, text) VALUES ($1, $2)`, [c, `shared claim ${tag}`]);
    await sql(`INSERT INTO public.claim_sources (id, claim_id, source_id, edge_type) VALUES ($1::bigint, $2, $3, 'states')`, [edgeId(tag, 1_000_000), c, S]);
  }
  return S;
}
const mkSession = (id: string) =>
  sql(`INSERT INTO public.sessions (id, origin_tool, query_text, metadata) VALUES ($1, 'owui', 'sources speed run', '{"research_key":"sspeed"}'::jsonb)`, [id]);
const mkSynthesis = (id: string, cites: string) =>
  sql(`INSERT INTO public.sources (id, title, content, content_type, metadata) VALUES ($1, 'sources speed report', 'report text', 'research_synthesis', $2::jsonb)`,
    [id, JSON.stringify({ source_ids: [cites] })]);
const filed = (job: string, sess: string | null, syn: string | null) =>
  sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload) VALUES ($1, $1, 'filed', 'due_process', $2::jsonb)`,
    [job, JSON.stringify({ synthesis_id: syn, research_key: `sspeed-${job}`, sources_written: 1, thread_id: null, session_id: sess })]);
async function promptJob(label: string, owner: string, sess: string | null, syn: string | null): Promise<string> {
  const job = uid(`job/${label}`);
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, result, created_at) VALUES ($1, 'done', 'owui', 'sources speed question', $2::jsonb, '2026-01-01')`,
    [job, JSON.stringify({ curator: { persist: { session_id: sess, synthesis_id: syn } } })]);
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'sources speed question')`, [job, owner]);
  return job;
}
async function startRun(label: string, owner: string, sess: string | null, syn: string | null): Promise<string> {
  const job = uid(`run/${label}`);
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, anchor, caller, request_kind, boundary, progress, result, started_at)
             VALUES ($1, 'done', 'owui', 'A public question formed by the boundary?', 'A public question formed by the boundary?', 'boundary', 'derived', $2::jsonb, '{"phase":"done"}', $3::jsonb, '2026-01-01')`,
    [job, JSON.stringify({ version: "b1", lexicon: hex64(label), verdict_id: hex64(label + "v"), topic: "scope" }),
      JSON.stringify({ curator: { persist: { session_id: sess, synthesis_id: syn } } })]);
  await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, 'document', $2, 'user-start', $3, 'queued')`,
    [owner, `documents/${owner}/${label}.md#s1`, job]);
  return job;
}
const docPath = (owner: string, name: string) => `documents/${owner.replace(/[^A-Za-z0-9._-]/g, "_")}/${name}.md`;
async function docLink(owner: string, name: string, S: string): Promise<string> {
  const path = docPath(owner, name);
  await sql(`INSERT INTO public.user_document_listings (path, title, outbound_links, owner_sub) VALUES ($1, $2, $3::jsonb, $4)`,
    [path, name, JSON.stringify([{ kind: "source", id: S, pin: null }]), owner]);
  return path;
}
type BKind = "session" | "citation" | "claim" | "doc" | "ref" | "lead";
interface Plan { name: string; shared: boolean; a: boolean; aClaim?: boolean; c?: boolean; b: { sessions?: number; docs?: number; kinds: BKind[] } | false; dead?: boolean; wiki?: boolean }
// 13 shapes; every dependence kind appears in at least one
const PLANS: Plan[] = [
  { name: "shared", shared: true, a: false, b: false },
  { name: "own", shared: true, a: true, aClaim: true, b: false },
  { name: "all", shared: true, a: true, b: { sessions: 1, docs: 1, kinds: ["session", "citation", "claim", "doc", "ref", "lead"] } },
  { name: "onlyb-session", shared: false, a: false, b: { sessions: 1, kinds: ["session"] } },
  { name: "onlyb-doc", shared: false, a: false, b: { sessions: 0, docs: 1, kinds: ["doc"] } },
  { name: "onlyb-claim", shared: false, a: false, b: { sessions: 0, docs: 0, kinds: ["claim"] } },
  { name: "onlyb-lead", shared: false, a: false, b: { sessions: 0, docs: 0, kinds: ["lead"] } },
  { name: "onlyb-3k", shared: false, a: false, b: { sessions: 1, docs: 1, kinds: ["session", "doc", "ref", "citation"] } },
  { name: "mixed", shared: true, a: true, aClaim: true, b: { sessions: 1, kinds: ["session", "doc"] } },
  { name: "owna", shared: false, a: true, b: false },
  { name: "dead", shared: false, a: false, b: false, dead: true },
  { name: "b5", shared: false, a: false, b: { sessions: 5, kinds: ["session"] }, c: true },
  { name: "bare", shared: false, a: false, b: false, wiki: true },
];
// SSPEED_PER_PLAN=1 plants 13 sources (the sweep's scale): run with --filter "/^T /" only, the other cases need the full 312
const PER_PLAN = Number(Deno.env.get("SSPEED_PER_PLAN") ?? 24);
async function plant(p: Plan, tag: string) {
  const S = await mkSource(tag, { chunk: p.shared, claim: p.shared });
  if (p.a) {
    await docLink(A, `a-${tag}`, S);
    const sess = uid(`${tag}/a-sess`), syn = uid(`${tag}/a-syn`);
    await mkSession(sess);
    await mkSynthesis(syn, S);
    const job = await promptJob(`${tag}/a`, A, sess, syn);
    await filed(job, sess, syn);
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    const loose = uid(`${tag}/loose-sess`); // a session no job is tied to: nobody's
    await mkSession(loose);
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [loose, S]);
  }
  if (p.aClaim) await privateClaim(A, tag, S); // a claim only A's private report marks (the D2 subject sees it; an admin acting as A does not)
  if (p.c) await docLink(C, `c-${tag}`, S); // a third person's document link
  if (p.wiki) {
    await sql(`INSERT INTO public.wiki_pages (slug, title, page_class, body, links) VALUES ($1, 'cites it', 'entity', 'x', $2::jsonb)`,
      [`content/sspeed/${tag}`, JSON.stringify([`content/source/${S}`])]);
  }
  if (p.dead) {
    const sess = uid(`${tag}/dead-sess`), job = uid(`${tag}/dead-job`);
    await mkSession(sess);
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, S]);
    await sql(`INSERT INTO public.research_jobs (id, status, origin, query, session_id, created_at) VALUES ($1, 'done', 'owui', 'dead column', $2, '2026-01-01')`, [job, sess]);
    await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'dead column')`, [job, B]);
  }
  if (p.b) await plantB(p.b, tag, S);
  await lc.suppress(db, S, "sspeed", null, {});
  return S;
}
async function privateClaim(owner: string, t: string, S: string) {
  const claim = uid(`${t}/${owner}-claim`), rep = uid(`${t}/${owner}-prep`);
  await sql(`INSERT INTO public.claims (id, text) VALUES ($1, $2)`, [claim, `${owner} private claim ${t}`]);
  await sql(`INSERT INTO public.claim_sources (id, claim_id, source_id, edge_type) VALUES ($1::bigint, $2, $3, 'states')`, [edgeId(`${owner}${t}`, 3_000_000), claim, S]);
  await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES ($1, $2, $3, 'private report', 'private text')`, [rep, `sspeed-${owner}-${t}`, owner]);
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, claim]);
}
async function plantB(spec: Exclude<Plan["b"], false>, t: string, S: string) {
  const kinds = spec.kinds;
  const nSess = spec.sessions ?? (kinds.includes("session") ? 1 : 0);
  const sessions: string[] = [];
  for (let i = 0; i < nSess; i++) sessions.push(uid(`${t}/b-sess-${i}`));
  const syn = kinds.includes("citation") ? uid(`${t}/b-syn`) : null;
  const job = await startRun(`${t}/b`, B, sessions[0] ?? null, syn);
  if (sessions[0]) await filed(job, sessions[0], syn);
  for (let i = 1; i < sessions.length; i++) {
    const j = await startRun(`${t}/b${i}`, B, sessions[i], null);
    await filed(j, sessions[i], null);
  }
  for (const s of sessions) {
    await mkSession(s);
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [s, S]);
  }
  if (syn) await mkSynthesis(syn, S);
  if (kinds.includes("claim")) await privateClaim(B, t, S);
  const docs: string[] = [];
  const nDocs = spec.docs ?? (kinds.includes("doc") ? 1 : 0);
  for (let i = 0; i < nDocs; i++) docs.push(await docLink(B, `b-${t}-${i}`, S));
  if (kinds.includes("ref")) {
    const refId = uid(`${t}/b-ref`);
    const holder = docs[0] ?? await docLink(B, `b-${t}-refholder`, uid(`${t}/other`));
    await sql(`INSERT INTO public.reference_records (id, source_id, selectors, provenance, pinned_revision) VALUES ($1, $2, $3::jsonb, 'user', 1)`,
      [refId, S, JSON.stringify({ quote: { exact: "sources", prefix: "", suffix: " speed" }, position: { start: 0, end: 5 } })]);
    await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number) VALUES ('legacy_note', $1, $2, $3, 'cited', 0, 1)`, [holder, refId, S]);
  }
  if (kinds.includes("lead")) {
    const lead = uid(`${t}/b-lead`);
    const url = `https://example.org/sources-speed/${t}/lead`;
    await sql(`INSERT INTO public.sources (id, url, title, content, metadata) VALUES ($1, $2, 'B found lead', 'lead', $3::jsonb)`, [lead, url, JSON.stringify({ found_via: S })]);
    await sql(`INSERT INTO public.research_admission_trail (job_id, url, url_key, kind, source_id) VALUES ($1, $2, public.contract_url_key($2), 'admitted', $3)`, [job, url, lead]);
  }
}

let built: Promise<string[]> | null = null;
function ensureBuilt(): Promise<string[]> {
  built ??= (async () => {
    const ids: string[] = [];
    for (let k = 0; k < PER_PLAN; k++) for (const p of PLANS) ids.push(await plant(p, `${p.name}-${k}`));
    // active sources (not set aside): never listed
    for (let k = 0; k < 5; k++) await mkSource(`active-${k}`, { chunk: true, claim: true });
    // a plain stored gap: one source of each plan is unlinked by an old settle (lifecycle 'unlinked' stored), the rest stay as lc.suppress left them
    await sql(`ANALYZE`);
    return ids;
  })();
  return built;
}
const T = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => { await ensureBuilt(); await fn(); } });

// byte equality of two long JSON strings; on a difference, name the first one (the line diff of two 100 kB strings takes minutes)
function sameBytes(got: string, exp: string, what: string) {
  if (got === exp) return;
  let i = 0;
  while (i < got.length && got[i] === exp[i]) i++;
  throw new Error(`${what}: first difference at character ${i} of ${got.length} / ${exp.length}
  got: ...${got.slice(Math.max(0, i - 160), i + 160)}
  exp: ...${exp.slice(Math.max(0, i - 160), i + 160)}`);
}

const real = (reg: RegistryReader, c: Caller, limit: number, d: Db = db) => cl.listSources(d, reg, limit, c.who, c.claimOwner, seesHiddenSources(c.who));
const want = (reg: RegistryReader, c: Caller, limit: number) => oracleListSources(db, reg, limit, c.who, c.claimOwner, seesHiddenSources(c.who));

T("E  the fixture holds what the cases need", async () => {
  const n = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.sources WHERE retraction_committed_at IS NOT NULL`))[0].n;
  assert(n >= 300, `suppressed sources: ${n}`);
  const kinds = new Set((await sql<{ kind: string }>(
    `SELECT DISTINCT d.kind FROM public.sources s, LATERAL public.source_dependence(s.id) d WHERE s.retraction_committed_at IS NOT NULL`)).map((r) => r.kind));
  for (const k of ["claim_edge", "chunk", "report_session", "report_citation", "found_via_lead", "document_link", "reference_record", "trail_event", "citing_page"]) {
    assert(kinds.has(k), `the fixture plants kind ${k} (has: ${[...kinds].join(", ")})`);
  }
});

T("E  every caller's answer equals the per-row path's, byte for byte (limit 500 and a small limit)", async () => {
  const reg = new RegistryReader(db);
  const answers: Record<string, string> = {};
  for (const c of CALLERS) {
    for (const limit of [500, 7]) {
      const got = JSON.stringify(await real(reg, c, limit));
      const exp = JSON.stringify(await want(reg, c, limit));
      sameBytes(got, exp, `${c.name} at limit ${limit}: the answer differs from the per-row path's`);
      if (limit === 500) answers[c.name] = got;
    }
  }
  // not vacuous: what each person reads differs, so a caller resolved as someone else cannot pass
  const rows = (k: string) => (JSON.parse(answers[k]).sources as { id: string; lifecycle: string; counts: Record<string, number>; erase_allowed: boolean }[]);
  assert(rows("A").length >= 300, `A reads ${rows("A").length} rows`);
  assertNotEquals(answers["A"], answers["B"], "A and B read different dependence");
  assertNotEquals(answers["A"], answers["admin acting as A"], "acting as A is not A's own view (no private claims)");
  assertNotEquals(answers["A"], answers["service"], "a service reads another view");
  const unlinkedForA = rows("A").filter((r) => r.lifecycle === "unlinked").length;
  const unlinkedForB = rows("B").filter((r) => r.lifecycle === "unlinked").length;
  assert(unlinkedForA > 0 && unlinkedForB > 0 && unlinkedForA !== unlinkedForB, `derived unlinked: A ${unlinkedForA}, B ${unlinkedForB}`);
  const kindsOf = (k: string) => new Set(rows(k).flatMap((r) => Object.entries(r.counts).filter(([, n]) => n > 0).map(([kind]) => kind)));
  for (const kind of ["claim_edge", "chunk", "report_session", "report_citation", "found_via_lead", "document_link", "reference_record", "trail_event"]) {
    assert(kindsOf("B").has(kind), `B reads a ${kind} connection`);
  }
  assert(!rows("A").some((r) => r.counts.reference_record > 0), "A reads no reference_record (all are B's)");
});

// the set-based dependence the listing reads equals the SQL function, row for row (a kind it gains cannot drift unseen)
T("K  the set-based dependence equals public.source_dependence() for every set-aside source", async () => {
  let mod: { DEPENDENCE_OF_SET?: (ids: string) => string } = {};
  try {
    mod = await import("./repo/dependence_set.ts");
  } catch { /* the base has no such module */ }
  assert(mod.DEPENDENCE_OF_SET, "repo/dependence_set.ts exports DEPENDENCE_OF_SET (absent on the base)");
  const ids = (await sql<{ id: string }>(`SELECT id::text FROM public.sources WHERE retraction_committed_at IS NOT NULL ORDER BY id`)).map((r) => r.id);
  const norm = (rows: { source_id?: string; kind: string; ref: string; detail: unknown }[]) =>
    rows.map((r) => JSON.stringify([r.source_id ?? "", r.kind, r.ref, r.detail])).sort();
  const set = norm(await sql(`SELECT d.source_id::text AS source_id, d.kind, d.ref, d.detail FROM (${mod.DEPENDENCE_OF_SET("$1::uuid[]")}) d`, [ids]));
  const fn = norm(await sql(`SELECT s.id::text AS source_id, d.kind, d.ref, d.detail FROM unnest($1::uuid[]) s(id), LATERAL public.source_dependence(s.id) d`, [ids]));
  assertEquals(set.length, fn.length, "the same number of connections");
  const k = set.findIndex((r, i) => r !== fn[i]);
  assert(k < 0, `the same connections, kind, ref and detail: first difference at ${k}: set ${set[k]} / function ${fn[k]}`);
});

// SQL round trips and function executions of ONE list call. A backend reports its function counters when it goes idle - normally within a second, at
// most ~10 s later - so a reading is taken 12 s after the last call: each call's count is the difference of two such readings.
const settled = async () => {
  await new Promise((r) => setTimeout(r, 12_000));
  return Number((await sql<{ n: string }>(
    `SELECT coalesce(sum(calls), 0)::text AS n FROM pg_stat_user_functions WHERE funcname IN ('source_dependence', 'source_blocking_dependence')`))[0].n);
};
async function measure(c: Caller, limit: number, before: number) {
  let trips = 0;
  const counting: Db = {
    query: (text, args) => (trips++, db.query(text, args)),
    tx: (fn) => (trips++, db.tx(fn)),
  };
  const out = await real(new RegistryReader(counting), c, limit, counting);
  const after = await settled();
  return { rows: out.sources.length, trips, calls: after - before, after };
}
T("Q  one list call: SQL round trips and source_dependence() executions do not grow with the rows (10 vs 312)", async () => {
  assertEquals((await sql<{ t: string }>(`SELECT current_setting('track_functions') AS t`))[0].t, "all", "the lab database runs with track_functions = all");
  let reading = await settled(); // the earlier cases ran thousands of function executions on pooled connections: let them all land first
  for (const c of [CALLERS[0], CALLERS[1], CALLERS[2]]) {
    const small = await measure(c, 10, reading);
    const large = await measure(c, 500, small.after);
    reading = large.after;
    console.log(`Q ${c.name}: ${small.rows} rows -> ${small.trips} round trips, ${small.calls} dependence function runs; ${large.rows} rows -> ${large.trips} round trips, ${large.calls} dependence function runs`);
    assertEquals(small.rows, 10);
    assert(large.rows >= 300, `rows ${large.rows}`);
    assertEquals(large.trips, small.trips, `${c.name}: round trips at ${large.rows} rows vs ${small.rows}`);
    assertEquals(large.calls, small.calls, `${c.name}: source_dependence() executions at ${large.rows} rows (${large.calls}) vs ${small.rows} rows (${small.calls})`);
  }
});

// the real path's statements, each timed; one slower than 250 ms is also EXPLAINed (ANALYZE), the plan printed to the log
async function profile(c: Caller) {
  async function run<R>(text: string, args?: unknown[]): Promise<R[]> {
    const t0 = performance.now();
    const rows = await db.query<R>(text, args);
    const ms = Math.round(performance.now() - t0);
    console.log(`T   ${c.name}: statement "${text.replace(/\s+/g, " ").trim().slice(0, 60)}..." ${ms} ms`);
    if (ms > 250 && Deno.env.get("SSPEED_EXPLAIN") === "1") {
      const plan = await db.query<Record<string, string>>(`EXPLAIN (ANALYZE, BUFFERS OFF, TIMING ON) ${text}`, args);
      console.log(plan.map((r) => `T     | ${Object.values(r)[0]}`).join("\n"));
    }
    return rows;
  }
  const timed: Db = { query: run, tx: (fn) => db.tx(fn) };
  await real(new RegistryReader(timed), c, 500, timed);
  // the per-statement fixed cost both statements share (the hidden-run sets, read once per statement): each set alone
  for (const set of ["tie_s", "tie_y", "seen_job", "hidden_sessions", "hidden_reports"]) {
    const t0 = performance.now();
    await db.query(`WITH ${HIDDEN_RUN_SETS_CTE("$1", "$2", eyesOf(c.who))} SELECT count(*) FROM ${set}`, [c.who.sub, c.who.key]);
    console.log(`T   ${c.name}: the hidden-run set ${set} alone: ${Math.round(performance.now() - t0)} ms`);
  }
}
T("T  limit=500 over the fixture: the per-row path against the real one (printed)", async () => {
  const reg = new RegistryReader(db);
  await profile(CALLERS[0]);
  for (const c of CALLERS.slice(0, 3)) {
    const t0 = performance.now();
    const o = await want(reg, c, 500);
    const t1 = performance.now();
    const r = await real(reg, c, 500);
    const t2 = performance.now();
    console.log(`T ${c.name}: ${r.sources.length} rows; per-row path ${Math.round(t1 - t0)} ms; real path ${Math.round(t2 - t1)} ms`);
    assertEquals(JSON.stringify(r), JSON.stringify(o));
    // a generous guard far under the sweep's 8 s bound on an unloaded lab (the base takes seconds)
    assert(t2 - t1 < 3000, `${c.name}: limit=500 took ${Math.round(t2 - t1)} ms`);
  }
  // the sweep's own scale: a handful of rows. The per-statement fixed cost (JIT, the hidden-run sets) is what a small list pays.
  for (const c of CALLERS.slice(0, 2)) {
    const t0 = performance.now();
    await want(reg, c, 5);
    const t1 = performance.now();
    await real(reg, c, 5);
    const t2 = performance.now();
    console.log(`T ${c.name} at limit 5: per-row path ${Math.round(t1 - t0)} ms; real path ${Math.round(t2 - t1)} ms`);
  }
});

Deno.test({ name: "pool close", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => { await app?.end(); await su?.end(); } });

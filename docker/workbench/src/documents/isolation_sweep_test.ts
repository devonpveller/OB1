// deno test src/documents/isolation_sweep_test.ts - the route-wide isolation sweep (rw-p2b-workspace
// round 2, tester attempt 1 F1-F6: leaks hide in routes and nested fields nobody listed by hand).
//
// User B plants unique markers in everything per-user: a document's title and body, its idea text,
// the original research prompt, its refinery id and the document's path (a listing-failure
// notification, a reference into a shared source, a held source in the refinery, a committed
// revision). Then, as user A, EVERY route the app registers (enumerated from the router itself:
// src/app.ts, no hand list) is called with B's ids and paths wherever it can take one - every path
// parameter, the usual query and body fields - directly on the workbench AND through the viewer's
// /workbench forwarder (the edge's one port). Every full response body (and its Location) is
// searched for every marker; only a REFUSAL may echo its own literal input (round 3). Then every read
// route bare, harvesting the ids A can really discover (B's job id from A's own job list); every
// parameterised read route filled with each real id alone; every real id's event stream read for N
// events with a timeout. Zero hits; shared knowledge still answers both users alike; B's document is
// unchanged afterwards. The lab runs it with the response walk on AND off (WORKSPACE_RESPONSE_WALK).
//
// rw-identity: REAL SIGN-INS. With SWEEP_USER_A / SWEEP_USER_B set (lab login names, SWEEP_USERS their
// subjects and groups) the two users are signed in the way Authentik forward-auth signs them in
// (rw-identity2): every call carries the outpost's token, X-authentik-jwt, minted by a lab signer
// standing in for Authentik's outpost (HS256 with the lab proxy provider's client secret,
// SWEEP_FA_SECRET; iss SWEEP_FA_ISSUER, aud SWEEP_FA_CLIENT_ID) - A's on every call, B's on B's plants -
// instead of the identity header. Every call of A's ALSO sends the identity header naming B and B's
// unsigned X-authentik-uid / -username (both must be ignored once sign-in is configured); the end
// checks A is still signed in as A. SWEEP_USER_B_SUB is B's subject (a marker).
// SKIPPED unless SWEEP_BASE is set. contract-test/run-workspace-tests.ps1 runs it LAST in its
// disposable lab (it calls mutating routes with B's ids). Never point it at a live stack.
// Environment: SWEEP_BASE (the workbench), SWEEP_VIEWER (the viewer), DOCS_TEST_KEY, DOCS_TEST_VAULT,
// CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser: the fault trigger), plus the workbench's own DB_*
// / WIKI_GIT_DIR so src/app.ts can be imported to read its route table (it is never served here).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { claimVisibleTo } from "../contracts/repo/private_claims.ts";
import { citedByOf, citedByProblems, hiddenRowsOf, sharedReadsDiffer, sharedText, withoutHiddenRows } from "./isolation_sweep_shared.ts";

const BASE = (Deno.env.get("SWEEP_BASE") ?? "").replace(/\/+$/, "");
const VIEWER = (Deno.env.get("SWEEP_VIEWER") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DOCS_TEST_KEY") ?? "";
const VAULT = Deno.env.get("DOCS_TEST_VAULT") ?? "/vault";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("DOCS_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE || !VIEWER || !HOST;
const OIDC_A = Deno.env.get("SWEEP_USER_A") ?? "";
const OIDC_B = Deno.env.get("SWEEP_USER_B") ?? "";
const OIDC = !!(OIDC_A && OIDC_B);
// A's identity on every call (sign-in mode: A's token, plus the header and B's bare X-authentik-* - ignored)
let AS_A: Record<string, string> = {};

// rw-identity2: the lab signer (Authentik's outpost token shape; WebCrypto, HS256 with the lab secret)
const SWEEP_USERS = JSON.parse(Deno.env.get("SWEEP_USERS") || "[]") as { login: string; sub: string; name: string; groups: string[] }[];
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encJ = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
async function signIn(login: string): Promise<Record<string, string>> {
  const u = SWEEP_USERS.find((x) => x.login === login);
  assert(u, `lab user ${login} (SWEEP_USERS)`);
  const t = Math.floor(Date.now() / 1000);
  const claims = { iss: Deno.env.get("SWEEP_FA_ISSUER"), aud: Deno.env.get("SWEEP_FA_CLIENT_ID"), sub: u.sub, iat: t, exp: t + 7200, name: u.name, preferred_username: login, groups: u.groups };
  const data = `${encJ({ alg: "HS256", typ: "JWT" })}.${encJ(claims)}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(Deno.env.get("SWEEP_FA_SECRET") ?? ""), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))));
  return { "x-authentik-jwt": `${data}.${sig}` };
}
const FX_ACTIVE = "11111111-1111-4111-8111-111111111111";

async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const pool = new Pool({
    hostname: HOST!, port: 5432, database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 1, true);
  const c = await pool.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
    await pool.end();
  }
}

async function call(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, events = 3, boundMs = 8000) {
  // bounded: a stream (SSE) or a hung route must not stall the sweep; its partial body is still searched.
  // An event stream is read until `events` events (or its end event) have arrived, or 5 s have passed.
  // (boundMs: B's own SET-UP writes may take longer on a loaded lab host - V6 landing fix 11; A's probing calls keep 8 s)
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), boundMs);
  let r: Response;
  try {
    r = await fetch(base + path, {
    method, redirect: "manual", signal: ctl.signal,
    // through the viewer the request carries the viewer's own Origin, as the workspace page's would
    // (the forwarder refuses a write without it: the CSRF / DNS-rebinding guard)
    headers: { "content-type": "application/json", "x-brain-key": KEY, ...(base === VIEWER ? { origin: VIEWER } : {}), ...AS_A, ...headers },
    body: body === undefined || method === "GET" || method === "HEAD" ? undefined : JSON.stringify(body),
  });
  } catch {
    clearTimeout(timer);
    return { status: 0, json: {} as Record<string, any>, text: "", location: "", sse: 0 };
  }
  const isSse = (r.headers.get("content-type") ?? "").includes("text/event-stream");
  const sseTimer = isSse ? setTimeout(() => ctl.abort(), 5000) : undefined;
  const count = (t: string) => (t.match(/\n\n/g) ?? []).length;
  let text = "";
  if (method !== "HEAD") {
    const reader = r.body?.getReader();
    const dec = new TextDecoder();
    try {
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        text += dec.decode(value, { stream: true });
        if (isSse && (count(text) >= events || text.includes("event: end"))) { ctl.abort(); break; }
      }
    } catch { /* aborted mid-stream: keep what arrived */ }
  }
  clearTimeout(timer);
  if (sseTimer !== undefined) clearTimeout(sseTimer);
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, location: r.headers.get("location") ?? "", sse: isSse ? count(text) : 0 };
}

const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

// V6 landing fix 11: what a set-up step that did not answer as expected was waiting on (a status 0 is call()'s own abort: an empty body).
// The database's view of every other session that is not idle - lock waits and open transactions - so a red names its cause.
async function stallReport(): Promise<string> {
  try {
    const rows = await sql<{ pid: number; state: string; wait: string | null; xact_s: number | null; q: string }>(
      `SELECT pid, state, wait_event_type || ':' || wait_event AS wait, round(extract(epoch FROM now() - xact_start))::int AS xact_s, left(query, 140) AS q
         FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle' ORDER BY xact_start NULLS LAST`);
    return rows.length ? rows.map((r) => `[${r.pid} ${r.state} ${r.wait ?? "-"} ${r.xact_s ?? "-"}s] ${r.q}`).join(" | ") : "no other active session";
  } catch (e) {
    return `pg_stat_activity unreadable: ${String((e as Error)?.message ?? e).slice(0, 120)}`;
  }
}

// diagnostic only (rw-research-run-steer attempt 4): the first JSON path at which two reads differ, so a "reads differently" failure names the field
const firstJsonDiff = (ta: string, tb: string): string => {
  // deno-lint-ignore no-explicit-any
  const walk = (a: any, b: any, path: string): string => {
    if (JSON.stringify(a) === JSON.stringify(b)) return "";
    if (a && b && typeof a === "object" && typeof b === "object") {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = walk(a[k], b[k], `${path}.${k}`); if (d) return d; }
    }
    return `${path}: ${JSON.stringify(a)?.slice(0, 120)} vs ${JSON.stringify(b)?.slice(0, 120)}`;
  };
  try { return walk(JSON.parse(ta), JSON.parse(tb), "$"); } catch { return "(not json)"; }
};

Deno.test({ name: "isolation sweep: as user A, every route the app registers shows nothing of user B's private context", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const B: Record<string, string> = OIDC ? await signIn(OIDC_B) : { [SUB_HEADER]: `sweep-bee-${rnd()}` };
  const bSub = OIDC ? (Deno.env.get("SWEEP_USER_B_SUB") ?? "") : B[SUB_HEADER];
  if (OIDC) {
    assert(bSub, "SWEEP_USER_B_SUB names B's subject");
    AS_A = { ...(await signIn(OIDC_A)), [SUB_HEADER]: bSub, "x-authentik-uid": bSub, "x-authentik-username": OIDC_B };
  }
  // an admin's own views list users and the audit log by design (whom to impersonate; what admins did):
  // there, and only there, B's subject is expected - nothing else of B's
  const aIsAdmin = OIDC && (await call(VIEWER, "GET", "/workbench/auth/me")).json.admin === true;
  const ADMIN_VIEW = /^(GET|HEAD) \/workbench\/auth\/(users|audit)[ ?]/;
  const M = {
    title: `TitleSecret${rnd()}X`, body: `BodySecret${rnd()}`, idea: `IdeaSecret${rnd()}`, prompt: `PromptSecret${rnd()}`,
    steer: `SteerSecret${rnd()}`,
    // rw-held-owner-scope (operator 2026-11-23): B's held source is B's alone until admitted - its title, its url and
    // its text are markers A must never read, anywhere (the held id too: A must not even be told it exists)
    heldTitle: `HeldTitleSecret${rnd()}`, heldUrl: `HeldUrlSecret${rnd()}`, heldBody: `HeldBodySecret${rnd()}`,
  };
  const wb = (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => call(BASE, m, p, b, h);
  // ── B plants ─────────────────────────────────────────────────────────────────────────────────
  const made = await wb("POST", "/workbench/documents", { title: M.title }, B);
  assertEquals(made.status, 201, made.text);
  const bPath: string = made.json.path;
  const f = await wb("GET", `/workbench/documents/file?path=${encodeURIComponent(bPath)}`, undefined, B);
  const put = await wb("PUT", `/workbench/documents/file?path=${encodeURIComponent(bPath)}&commit=1`,
    { content: `${f.json.content}\n${M.body} cites [[source:${FX_ACTIVE}|the shared source]].\n`, if_match: f.json.hash }, B);
  assert(put.status === 200 || put.status === 207, put.text);
  const prop = await wb("POST", "/workbench/documents/property", { path: bPath, key: "idea", value: M.idea }, B);
  assert(prop.status < 300, prop.text);
  const start = await wb("POST", "/workbench/documents/refinery/start", { path: bPath }, B);
  assert(start.status < 300, start.text);
  const st = await wb("GET", `/workbench/documents/state?path=${encodeURIComponent(bPath)}`, undefined, B);
  const bRefinery: string = st.json.refinery?.id;
  assert(bRefinery, `B's refinery: ${st.text}`);
  const research = await wb("POST", "/workbench/documents/research", { path: bPath, query: M.prompt, kind: "research", review: { state: "shown", ref: crypto.randomUUID() } }, B);
  assertEquals(research.status, 202, research.text);
  const bJob: string = research.json.job_id;
  // rw-p4b-sessions: B steers B's own session from its card (a steering stage planted as the harness
  // writes one), so B's steer text, its branch and its step ids are in the tree every route can reach.
  // Only where the lab runs the real research service (run-sessions-tests.ps1); elsewhere it is skipped.
  let steerPlanted = false;
  {
    const root = (await sql<{ r: string }>(`SELECT coalesce(root_job_id, id)::text AS r FROM public.research_jobs WHERE id = $1`, [bJob]))[0]?.r;
    if (root) {
      await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, step_id, type, kind, payload)
                 VALUES ($1, $2, 'sweepstep', 'stage', 'steering', '{"phase":"plan"}')`, [bJob, root]).catch(() => {});
      const st = await wb("POST", `/workbench/contract/sessions/${bJob}/steer`, { step_id: "sweepstep", text: M.steer, review: { state: "typed", ref: crypto.randomUUID() } }, B);
      steerPlanted = st.status === 201;
      console.log(`sweep: B steered B's session from its card: ${steerPlanted ? "201" : `skipped (${st.status})`}`);
    }
  }
  // rw-p8a1-core: B's research tree recorded leads - a P3a admission trail lead and a P4a per-source event, each
  // with a marker URL - so the trail read (GET /contract/trail, its `leads`) and source-states have B's to leak
  const leadSecret = `LeadSecret${rnd()}`;
  {
    const root = (await sql<{ r: string }>(`SELECT coalesce(root_job_id, id)::text AS r FROM public.research_jobs WHERE id = $1`, [bJob]))[0]?.r ?? bJob;
    const leadUrl = `https://example.org/sweep/${leadSecret}`;
    await sql(`INSERT INTO public.research_admission_trail (job_id, url, url_key, kind, claim_kind, family, score, floor, model_version, reasons, path)
               VALUES ($1, $2, public.contract_url_key($2), 'lead', 'general', 'general', 0.1, 0.4, 'd15', '[]'::jsonb, '[]'::jsonb)`, [bJob, leadUrl]);
    await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, trail, payload)
               VALUES ($1, $2, 'source', 'due_process', $3::jsonb, $4::jsonb)`,
      [bJob, root, JSON.stringify({ id: `ev-${leadSecret}`, url: `${leadUrl}/event`, kind: "lead", reasons: [], path: [] }), JSON.stringify({ url: `${leadUrl}/event`, outcome: "lead" })]);
  }
  // rw-p3b-trustpanels: B's job as a finished run records it - needs, gaps and an anchor carrying B's
  // prompt marker - so the coverage read (GET /contract/sessions/:id/coverage) has B's text to leak
  await sql(`UPDATE public.research_jobs SET anchor = $2, result = COALESCE(result, '{}'::jsonb) || jsonb_build_object(
      'needs_status', jsonb_build_array(jsonb_build_object('need', $2::text, 'status', 'open')), 'gaps', jsonb_build_array($2::text))
    WHERE id = $1::uuid`, [bJob, M.prompt]);
  // option A (rw-research-run-steer): B's DOCUMENT research (bJob) is private to B, so A's job list no longer names it. The positive control is a
  // SHARED run of B's (a prompt-owned OWUI question, no inlet): A's list still names its id (blanked question), and the strict check below
  // keeps B's private id out of every bare list A reads.
  const bSharedJob: string = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query, caller, started_at, finished_at)
    VALUES ('done', 'owui', $1, 'owui-tool', now(), now()) RETURNING id::text AS id`, [`${M.prompt} shared run`]))[0].id;
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1::uuid, $2, $2, $3)`, [bSharedJob, bSub, `${M.prompt} shared run`]);
  const held = await wb("POST", "/workbench/documents/user-sources", {
    refinery_id: bRefinery, title: M.heldTitle, url: `https://example.org/sweep/${M.heldUrl}`,
    content: `${M.heldBody} - B's private held text for the sweep. A second sentence, also private.`,
  }, B);
  assert(held.status < 300, held.text);
  const bHeld: string = held.json.source?.source_id ?? held.json.source_id ?? held.json.id ?? held.json.held?.id ?? "";
  assert(bHeld, `B's held source id (the sweep must know it, not only harvest it): ${held.text}`);
  // a listing that cannot be updated: B's notification (entity document:<B path>)
  await sql(`CREATE OR REPLACE FUNCTION public.p2b_sweep_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'sweep fault'; END $$`);
  await sql(`CREATE TRIGGER p2b_sweep_fault BEFORE INSERT OR UPDATE ON public.user_document_listings FOR EACH ROW EXECUTE FUNCTION public.p2b_sweep_fault()`);
  try {
    const f2 = await wb("GET", `/workbench/documents/file?path=${encodeURIComponent(bPath)}`, undefined, B);
    const faulted = await wb("PUT", `/workbench/documents/file?path=${encodeURIComponent(bPath)}`, { content: `${f2.json.content}\nmore ${M.body}\n`, if_match: f2.json.hash }, B);
    assertEquals(faulted.status, 207, faulted.text);
  } finally {
    await sql(`DROP TRIGGER IF EXISTS p2b_sweep_fault ON public.user_document_listings`);
    await sql(`DROP FUNCTION IF EXISTS public.p2b_sweep_fault()`);
  }
  // a reference row held by B's document (for the holder check below)
  const bRef = await wb("POST", "/workbench/documents/references", { path: bPath, source_id: FX_ACTIVE, exact: "", form: "chip" }, B);
  const bRefId: string = bRef.json.record?.id ?? "";
  // rw-held-record-residuals: a reference RECORD on B's held source, quoting B's held text (a held marker) - part of
  // B's held source, so every route A sends its id to (read, diff-check, flag, repin) must answer as for a missing one
  const bHeldRec = await wb("POST", "/workbench/documents/references", { path: bPath, source_id: bHeld, exact: M.heldBody, form: "chip" }, B);
  assert(bHeldRec.status < 300, `B cites B's own held source: ${bHeldRec.text}`);
  const bHeldRef: string = bHeldRec.json.record?.id ?? "";
  assert(bHeldRef, `B's held record id: ${bHeldRec.text}`);
  // research-workbench P6b (rw-p6b-gate): B's export runs. B exports the document to PDF through the
  // route (the verification gate records the run for B, passed or blocked); a run that never reached
  // the gate (the export refused earlier) is planted by SQL instead. Plus one PASSED run and one
  // BLOCKED run planted for B, each carrying a marker in its findings and its file: A must see neither
  // in the list, by id, nor as a file.
  const exportSecret = `ExportSecret${rnd()}`;
  const viaRoute = await wb("GET", `/workbench/export?path=${encodeURIComponent(bPath)}&format=pdf`, undefined, B);
  console.log(`sweep: B's PDF export through the gate -> ${viaRoute.status}${viaRoute.json.code ? ` (${viaRoute.json.code})` : ""}`);
  const planted = await sql<{ id: string }>(
    `INSERT INTO public.export_runs (owner_sub, actor_sub, path, format, style, status, blocking_findings, warnings, checks, filename, mime, sha256, bytes, file)
     VALUES ($1, $1, $2, 'pdf', 'ieee', 'passed', '[]'::jsonb, jsonb_build_array(jsonb_build_object('code', 'note', 'detail', $3::text)), '{}'::jsonb,
             'b.pdf', 'application/pdf', 'x', 32, convert_to($3::text || ' file', 'UTF8')),
            ($1, $1, $2, 'pdf', 'ieee', 'blocked', jsonb_build_array(jsonb_build_object('code', 'overflow', 'detail', $3::text)), '[]'::jsonb, '{}'::jsonb,
             'b.pdf', 'application/pdf', NULL, NULL, NULL)
     RETURNING id::text AS id`, [bSub, bPath, exportSecret]);
  const bExports = (await sql<{ id: string }>(`SELECT id::text AS id FROM public.export_runs WHERE owner_sub = $1 ORDER BY created_at`, [bSub])).map((r) => r.id);
  assert(planted.length === 2 && bExports.length >= 2, `B's export runs: ${bExports.join(", ")}`);
  const bExport = planted[0].id;
  // the reconcile repairs B's listing when B's workspace next connects; B's file as it now stands
  await wb("GET", `/workbench/contract/documents`, undefined, B);
  const before = await Deno.readTextFile(`${VAULT}/${bPath}`);
  // rw-held-owner-scope: B's held row as it stands before A's calls (A's replace / add-same-url / delete calls must change nothing)
  const heldSnap = () => sql(
    `SELECT id::text AS id, refinery_id::text AS refinery_id, url, title, content, content_hash, revision, updated_at::text AS updated_at,
            (SELECT count(*)::int FROM public.held_source_chunks c WHERE c.held_source_id = h.id) AS chunks
       FROM public.held_sources h WHERE h.id = $1`, [bHeld]);
  const bHeldBefore = await heldSnap();
  assertEquals(bHeldBefore.length, 1, "B's held row is planted");
  // rwr-docs-lifecycle-api round 2 (F6): B's TRASHED document - the irreversible routes (delete-forever,
  // empty-trash) are called below WITH confirm: true, so they reach their ownership checks; B's trashed
  // document must still be there at the end
  const madeTrash = await wb("POST", "/workbench/documents", { title: `TrashSecret${rnd()}`, body: M.body }, B);
  assertEquals(madeTrash.status, 201, madeTrash.text);
  const bTrashed: string = (await wb("POST", "/workbench/documents/trash", { path: madeTrash.json.path }, B)).json.trashed;
  assert(bTrashed, "B's trashed document planted");
  // rw-sweep-admin-trash: B's trail is read RELATIVE to here (the sessions lab runs the sweep several times on one
  // database with the same B, so an earlier run's lines are residue, not a leak); likewise B's admin_audit rows
  const bTrailBefore = (await wb("GET", "/workbench/documents/trail", undefined, B)).json.total as number;
  const bAuditBefore = Number((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE subject_sub = $1`, [bSub]))[0].n);
  // rw-p4b-sessions round 3 (tester t-p4b-sessions2): an ADMIN steers a SERVICE's job with a marker. The
  // service's job is shared, but the steer's text is the admin's (and who may act's): for a non-admin A every
  // route below must carry none of it (the timeline leaked it in attempt 2). Only where the lab passes the
  // research service and a service key (run-sessions-tests.ps1).
  const SVC_KEY = Deno.env.get("SWEEP_SERVICE_KEY") ?? "", RS_URL = (Deno.env.get("SWEEP_RESEARCH") ?? "").replace(/\/+$/, "");
  const ADMIN_LOGIN = Deno.env.get("SWEEP_ADMIN") ?? "";
  let adminSteer = "";
  if (SVC_KEY && RS_URL && ADMIN_LOGIN && OIDC) {
    const sr = await fetch(`${RS_URL}/research`, { method: "POST", headers: { "content-type": "application/json", "x-brain-key": SVC_KEY }, body: JSON.stringify({ query: `sweep service question ${rnd()}` }) });
    const svcJob = String((await sr.json().catch(() => ({}))).job_id ?? "");
    if (svcJob) {
      await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, step_id, type, kind, payload) VALUES ($1, $1, 'sweepsvc', 'stage', 'steering', '{"phase":"plan"}')`, [svcJob]);
      const words = `AdminSteerSecret${rnd()}`;
      const as = await call(BASE, "POST", `/workbench/contract/sessions/${svcJob}/steer`, { step_id: "sweepsvc", text: words, review: { state: "typed", ref: crypto.randomUUID() } }, await signIn(ADMIN_LOGIN));
      if (as.status === 201) adminSteer = words;
      console.log(`sweep: an admin steered a service's session: ${as.status === 201 ? "201" : `skipped (${as.status})`}`);
    }
  }
  // a NON-.md attachment in B's documents/<key>/ (integration onto P1c: with Quartz's ignorePatterns
  // gone, "documents" in QUARTZ_IGNORED_ROOTS is what keeps the viewer from serving it)
  const bDir = bPath.slice(0, bPath.lastIndexOf("/"));
  const attachSecret = `AttachSecret${rnd()}`;
  const attachName = `attach-${rnd()}.txt`;
  const attachPng = attachName.replace(/\.txt$/, ".png");
  await Deno.writeTextFile(`${VAULT}/${bDir}/${attachName}`, `${attachSecret}\n`);
  await Deno.writeFile(`${VAULT}/${bDir}/${attachPng}`, new TextEncoder().encode(`\x89PNG ${attachSecret}`));
  // rw-p7a-tts: B's presenter model and a render request (private podcast prompting, 07-MULTI-USER)
  const pod = { presenter: `PresenterSecret${rnd()}`, request: `PodRequestSecret${rnd()}`, turn: `PodTurnSecret${rnd()}`, team: `pod-sweep-${rnd()}` };
  await sql(`INSERT INTO public.podcast_voice_links (id, owner_sub, route, voice) VALUES ($1, $2, 'local-tts', 'af_bella')`, [`${pod.team}-v`, bSub]);
  await sql(`INSERT INTO public.podcast_presenters (id, owner_sub, name, voice_link_id) VALUES ($1, $2, $3, $4)`, [`${pod.team}-p`, bSub, pod.presenter, `${pod.team}-v`]);
  await sql(`INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ($1, $2, $3)`, [pod.team, bSub, `${pod.presenter}-team`]);
  await sql(`INSERT INTO public.podcast_team_members (team_id, position, presenter_id) VALUES ($1, 0, $2)`, [pod.team, `${pod.team}-p`]);
  const podReq = await wb("POST", "/workbench/contract/podcasts/requests",
    { team_id: pod.team, title: pod.request, refinery_id: bRefinery, transcript: { title: pod.request, turns: [{ presenterId: `${pod.team}-p`, text: pod.turn }] } }, B);
  assertEquals(podReq.status, 202, podReq.text);
  // rwr-podcast-audio-api: B's UNSHARED episode (its title a marker) and B's FAILED request (its error a marker): their
  // ids go into every route parameter A calls - the audio route and the retry route included - and A must neither hear
  // the episode nor move the request (checked at the end)
  const podEp = { title: `PodEpisodeSecret${rnd()}`, error: `PodFailedSecret${rnd()}` };
  const bEpisode = (await sql<{ id: string }>(`INSERT INTO public.podcast_episodes (owner_sub, shared, title, team_id, audio_format, archive_dir)
    VALUES ($1, false, $2, $3, 'mp3', '/mounts/podcast-archive/renders/sweep-b') RETURNING id::text AS id`, [bSub, podEp.title, pod.team]))[0].id;
  const bFailed = (await sql<{ id: string }>(`INSERT INTO public.podcast_render_requests (requester_sub, actor_sub, team_id, title, input, state, error)
    VALUES ($1, $1, $2, $3, '{"transcript":{"title":"t","turns":[]}}', 'failed', $4) RETURNING id::text AS id`, [bSub, pod.team, pod.request, podEp.error]))[0].id;
  // rwr-cast-edit-api (slot 560): B's cast through its own routes - a voice, a presenter with the new fields, notes and a
  // topic link, a team and a format, none shared. A must see none of it (by id, in a list, a total or an error).
  const castMk = { stance: `CastStanceSecret${rnd()}`, notes: `CastNotesSecret${rnd()}`, topic: `CastTopicSecret${rnd()}`,
    team: `CastTeamSecret${rnd()}`, briefing: `CastBriefingSecret${rnd()}` };
  const castV = await wb("POST", "/workbench/contract/cast/voices", { route: "local-tts", voice: "af_bella" }, B);
  assertEquals(castV.status, 201, castV.text);
  const castP = await wb("POST", "/workbench/contract/cast/presenters", { name: "Sweep caster", voice_id: castV.json.id, stance: castMk.stance,
    notes: castMk.notes, grounded_in: [{ kind: "topic", ref: castMk.topic }] }, B);
  assertEquals(castP.status, 201, castP.text);
  const castT = await wb("POST", "/workbench/contract/cast/teams", { name: castMk.team, members: [castP.json.id] }, B);
  assertEquals(castT.status, 201, castT.text);
  const castF = await wb("POST", "/workbench/contract/cast/formats", { name: `sweep-format-${rnd()}`, team_id: castT.json.id, briefing: castMk.briefing }, B);
  assertEquals(castF.status, 201, castF.text);
  const bCast = { castVoice: String(castV.json.id), castPresenter: String(castP.json.id), castTeamId: String(castT.json.id), castFormat: String(castF.json.id) };
  console.log("sweep: B's cast planted (a voice, a presenter with stance / notes / a topic, a team, a format)");
  // rwr-doc-changes-api (slot 790): B's proposed change on B's own document - a title, a proposed text and a comment on a part, each a
  // marker, none shared. A must see none of it (by id, in a list, a count or an error) and A's calls must change none of it.
  const chMk = { title: `ChangeTitleSecret${rnd()}`, text: `ChangeTextSecret${rnd()}`, comment: `ChangeCommentSecret${rnd()}` };
  // V6 landing fix 11: the workspace lab stopped here with a message-less "Values are not equal." (an empty body: call()'s 8 s abort, status 0).
  // B's two set-up writes get a 60 s bound, and a red now says the status, the body, the time taken and what the database was waiting on.
  const setupCall = async (what: string, want: number, m: string, path: string, b: unknown) => {
    const t0 = Date.now();
    const r = await call(BASE, m, path, b, B, 3, 60000);
    const ms = Date.now() - t0;
    if (r.status !== want) assertEquals(r.status, want, `${what}: ${r.status} after ${ms} ms, body ${JSON.stringify(r.text.slice(0, 300))}; db: ${await stallReport()}`);
    if (ms > 8000) console.log(`sweep: ${what} took ${ms} ms (over the 8 s probe bound)`);
    return r;
  };
  const bChangeMade = await setupCall("B proposes a change on B's document", 201, "POST", "/workbench/documents/changes", {
    path: bPath, title: chMk.title, proposed_text: `${await Deno.readTextFile(`${VAULT}/${bPath}`)}
${chMk.text}
`, origin_kind: "chat", origin_ref: "sweep",
  });
  const bChange: string = bChangeMade.json.id;
  const bChangePart: string = bChangeMade.json.parts_list[0].id;
  await setupCall("B comments on the change's part", 200, "POST", `/workbench/documents/changes/${bChange}/decide`, { part_id: bChangePart, comment: chMk.comment });
  const bChangeBefore = await sql(`SELECT c.state, c.title, c.part_count, p.decision, p.comment, p.new_text FROM public.document_changes c JOIN public.document_change_parts p ON p.change_id = c.id WHERE c.id = $1::uuid ORDER BY p.idx`, [bChange]);
  console.log("sweep: B's proposed change planted (a title, a proposed text, a comment on its part)");
  // rw-settings-store: B's own settings - B's podcast format as B's podcast.default_format (its id starts with the podTeam marker, so
  // the marker covers it; podcast.team itself is retired by rwr-set-labels-api, slot 811) and a refinery dormancy. No route names an
  // owner: A must never read them, and A's calls must not change them.
  await sql(`INSERT INTO public.podcast_formats (id, owner_sub, name, team_id) VALUES ($1, $2, $3, $4)`, [`${pod.team}-fmt`, bSub, `${pod.presenter}-format`, pod.team]);
  const bSet = await wb("PUT", "/workbench/settings/podcast.default_format", { value: `${pod.team}-fmt` }, B);
  const settingsPlanted = bSet.status === 200 && (await wb("PUT", "/workbench/settings/refinery.dormancy_days", { value: 7 }, B)).status === 200;
  console.log(`sweep: B's settings ${settingsPlanted ? "planted (podcast.default_format, refinery.dormancy_days)" : `not planted (${bSet.status})`}`);
  const bSettingsBefore = settingsPlanted ? await sql(`SELECT key, value, version FROM public.user_settings WHERE owner_sub = $1 ORDER BY key`, [bSub]) : [];
  // rw-p8a3-room: B's research room on B's refinery and B's own room on B's session - a transcript entry
  // (B's question through the scoped chat where the lab turns chat on, and one planted), B's chat scope and the
  // accreting draft, each carrying a marker. A must see none of it, by id or in any list.
  const room = { entry: `RoomEntrySecret${rnd()}`, draft: `RoomDraftSecret${rnd()}`, chat: `RoomChatSecret${rnd()}` };
  const bRoomRes = await wb("POST", "/workbench/rooms", { subject_kind: "idea", subject_id: bRefinery }, B);
  assert(bRoomRes.status === 201 || bRoomRes.status === 200, bRoomRes.text);
  const bRoom: string = bRoomRes.json.room.id;
  const bSessRoom: string = (await wb("POST", "/workbench/rooms", { subject_kind: "session", subject_id: bJob }, B)).json.room?.id ?? "";
  assert(bSessRoom, "B's room on B's session");
  await wb("PUT", `/workbench/rooms/${bRoom}/scope`, { enabled: true, sources: [FX_ACTIVE] }, B);
  const bChat = await wb("POST", `/workbench/rooms/${bRoom}/chat`, { text: room.chat }, B);
  console.log(`sweep: B's scoped chat in B's room -> ${bChat.status}${bChat.json.code ? ` (${bChat.json.code})` : ""}`);
  await sql(`INSERT INTO public.workspace_room_entries (room_id, actor_sub, kind, body) VALUES ($1::uuid, $2, 'dossier', $3), ($4::uuid, $2, 'user', $3)`, [bRoom, bSub, room.entry, bSessRoom]);
  await sql(`UPDATE public.workspace_rooms SET draft = $2 WHERE id = $1::uuid`, [bRoom, room.draft]);
  // rw-p8a4-ideas: B edits B's idea (a revision carrying a marker), B's refinery dossier lands in B's room (the
  // refinery's own function, as the service role would call it), B's draft through the ideas route
  const ideaMk = { edit: `IdeaEditSecret${rnd()}`, dossier: `DossierSecret${rnd()}`, draft: `IdeaDraftSecret${rnd()}` };
  const bEdit = await wb("POST", `/workbench/ideas/${bRefinery}/edit`, { summary: `${M.idea} ${ideaMk.edit}` }, B);
  assertEquals(bEdit.status, 200, bEdit.text);
  await sql(`SELECT public.idea_deliver_dossier($1::uuid, $2, $3, '{}'::jsonb)`, [bRefinery, crypto.randomUUID(), `the dossier ${ideaMk.dossier}`]);
  const bDraft = await wb("PUT", `/workbench/ideas/${bRefinery}/draft`, { text: `${room.draft} ${ideaMk.draft}` }, B);
  assertEquals(bDraft.status, 200, bDraft.text);
  // rw-report-isolation: B's idea's research - a job on B's refinery whose result holds the report (as the research
  // service stores it), the report itself (private, slot 390) and the claim drawn from it. rw-private-report-claims
  // (slot 570, operator 2026-11-21): the claim is PRIVATE to B too - filed into B's store the way the curator files it,
  // its text and id are markers. A must reach no text, title, key or id of the report or its claim, anywhere.
  const privMk = { text: `PrivReportSecret${rnd()}`, title: `PrivReportTitle${rnd()}`, key: `rk-sweep-${rnd()}`, claim: `PrivReportClaim${rnd()}` };
  const bIdeaJob = (await sql<{ id: string }>(
    `INSERT INTO public.research_jobs (status, origin, query, refinery_id, finished_at, result)
     VALUES ('done', 'manual', 'research for B''s idea', $1, now(), jsonb_build_object('synthesis', $2::text, 'claims', '[]'::jsonb, 'cited_sources', '[]'::jsonb))
     RETURNING id::text AS id`, [bRefinery, privMk.text]))[0].id;
  const bReport = (await sql<{ id: string }>(
    `INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, job_id, title, content, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, jsonb_build_object('prose_synthesis', $6::text)) RETURNING id::text AS id`,
    [privMk.key, bSub, bRefinery, bIdeaJob, privMk.title, privMk.text]))[0].id;
  const has570 = (await sql<{ ok: boolean }>(`SELECT to_regprocedure('public.private_report_claim_file(text,uuid,text,uuid,text,text,integer,vector,jsonb)') IS NOT NULL AS ok`))[0].ok;
  let bReportClaim = "";
  if (has570) {
    bReportClaim = (await sql<{ id: string }>(
      `SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`,
      [privMk.key, bIdeaJob, `The sweep report claim ${privMk.claim} held in 12 trials.`]))[0].id;
    await sql(`SELECT public.private_report_claim_edge($1::uuid, $2::uuid, 'states', 1.0)`, [bReportClaim, FX_ACTIVE]);
  } else {
    // the base (no slot 570): the 390 model - a shared claim linked back
    bReportClaim = (await sql<{ id: string }>(
      `SELECT f.id::text AS id FROM public.find_or_create_claim($1, NULL, NULL, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`,
      [`The sweep report claim ${privMk.claim} held in 12 trials.`]))[0].id;
    await sql(`SELECT public.link_claim_to_source($1::uuid, $2::uuid, 'states', 1.0)`, [bReportClaim, FX_ACTIVE]);
    await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [bReport, bReportClaim]);
  }
  // rw-private-claim-reads: why the sweep above did not see this. (1) On a base WITH slot 570 the claim planted above
  // lives in B's private store, NOT in public.claims, so no shared read can reach it - the sweep proved nothing about
  // the shared claim reads. The shape that stays in public.claims is the 390 link (and 570's "mixed" claim): a shared
  // claim row that research_private_report_claims marks. (2) Every bare pass asks q=fixture, which no planted claim text
  // contains, and the templated pass sends no claim text, so search / claims could not match a claim whatever was planted.
  // Planted here as the superuser (the link guard lets a superuser session through): a shared claim with edges on two
  // shared sources (so quality() co-grounds it), linked to B's private report. A must read neither its text nor its id
  // from any route, through both doors; B, the owner, still reads it where the owner's idea report shows it.
  const linkMk = `PrivLinkedClaim${rnd()}`;
  const linkText = `The sweep marked claim ${linkMk} held in 12 trials.`;
  const bLinked = (await sql<{ id: string }>(
    `SELECT f.id::text AS id FROM public.find_or_create_claim($1, NULL, NULL, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`,
    [linkText]))[0].id;
  const otherSrc = (await sql<{ id: string }>(`SELECT id::text AS id FROM public.sources WHERE id <> $1::uuid AND retraction_committed_at IS NULL ORDER BY id LIMIT 1`, [FX_ACTIVE]))[0]?.id ?? "";
  assert(otherSrc, "a second shared source exists to co-ground the marked claim");
  await sql(`SELECT public.link_claim_to_source($1::uuid, $2::uuid, 'states', 1.0)`, [bLinked, FX_ACTIVE]);
  await sql(`SELECT public.link_claim_to_source($1::uuid, $2::uuid, 'states', 1.0)`, [bLinked, otherSrc]);
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [bReport, bLinked]);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.claims WHERE id = $1::uuid`, [bLinked]))[0].n, 1, "the marked claim is a row of public.claims (the shape a shared read can leak)");
  // the MIXED class (slot 570's own definition, init-private-report-claims.sql:18-22): a marked claim that a shared synthesis also filed
  // (synthesis_id set) is shared knowledge, kept shared. A reads it and so does B; its text is NOT a marker. The control that the filter
  // hides private-only claims and nothing more (hiding a mixed claim would be an oracle on B's report).
  const mixText = `The sweep mixed shared claim ${rnd()} held in 9 trials.`;
  // its own shared synthesis (not the fixture's: earlier lab steps move or archive fixture rows)
  const mixSyn = (await sql<{ id: string }>(
    `INSERT INTO public.sources (title, content, content_type, research_key) VALUES ($1, $2, 'research_synthesis', $3) RETURNING id::text AS id`,
    [`Sweep shared report ${rnd()}`, "A shared run.", `rk-sweep-shared-${rnd()}`]))[0].id;
  const bMixed = (await sql<{ id: string }>(
    `SELECT f.id::text AS id FROM public.find_or_create_claim($1, NULL, $2::uuid, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`, [mixText, mixSyn]))[0].id;
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [bReport, bMixed]);
  // rw-boundary-core (plan 09 PD0a; slot 420): B's private hand-back (the inlet id, the delivery target and the owner's
  // review of a refused question, each a marker) - no route may read it; a service:shared-key prompt on an unclassified
  // job (the 88 live ones' shape: hidden from every non-admin, D5) - A must not read it; and a DERIVED job, whose
  // question is public: A must read it (the positive control). Skipped on a base without slot 420.
  const bnd = { inlet: `HandbackInlet${rnd()}`, deliver: `HandbackDeliver${rnd()}`, view: `HandbackView${rnd()}`, svc: `SvcPromptSecret${rnd()}`, pub: `DerivedPublic${rnd()}`, ideaTitle: `HandbackIdeaTitle${rnd()}` };
  const has420 = (await sql<{ ok: boolean }>(`SELECT to_regclass('public.research_handbacks') IS NOT NULL AS ok`))[0].ok;
  let bHandback = "", derivedJob = "";
  if (has420) {
    // rw-boundary-ideas round 2 (tester T4): slot 580 binds an idea hand-back to a REAL idea of its owner
    // (trg_research_handbacks_idea_owner), so the inlet is a real idea of B's - planted bare (no revision, so no
    // pending hand-back of its own), its id and its title both markers A must never read. On a base without 580 the
    // same row is simply an idea B owns.
    bnd.inlet = crypto.randomUUID();
    await sql(`INSERT INTO public.ideas (id, title, owner_sub) VALUES ($1::uuid, $2, $3)`, [bnd.inlet, bnd.ideaTitle, bSub]);
    bHandback = (await sql<{ id: string }>(
      `SELECT public.handback_open($1, 'idea', $2, 1, 'idea-research', NULL, 'awaiting_owner', '{}'::jsonb, jsonb_build_object('candidate', $3::text), jsonb_build_object('idea_id', $4::text))::text AS id`,
      [bSub, bnd.inlet, bnd.view, bnd.deliver]))[0].id;
    derivedJob = (await sql<{ id: string }>(
      `INSERT INTO public.research_jobs (status, origin, caller, query, anchor, request_kind, boundary, options, finished_at)
       VALUES ('done', 'manual', 'boundary', $1, $1, 'derived', '{"version":"pd0a-2","lexicon":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","verdict_id":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}'::jsonb, '{"public_links":[]}'::jsonb, now())
       RETURNING id::text AS id`, [`What is publicly known about ${bnd.pub}?`]))[0].id;
  }
  const svcJob = (await sql<{ id: string }>(
    `INSERT INTO public.research_jobs (status, origin, caller, query, finished_at) VALUES ('done', 'manual', 'shared-key', $1, now()) RETURNING id::text AS id`,
    [`What does the shared key ask about ${bnd.svc}?`]))[0].id;
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1::uuid, 'service:shared-key', 'service:shared-key', $2)`,
    [svcJob, `What does the shared key ask about ${bnd.svc}?`]);
  console.log(`sweep: slot 420 ${has420 ? "present: B's hand-back, a derived job" : "absent (base): skipped the hand-back"}; a service:shared-key prompt on an unclassified job planted`);
  const bIdeaBefore = (await sql(`SELECT summary, title, status, current_revision FROM public.ideas WHERE id = $1`, [bRefinery]))[0];
  const bRoomEntriesBefore = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.workspace_room_entries WHERE room_id IN ($1::uuid, $2::uuid)`, [bRoom, bSessRoom]))[0].n;
  const bMembersBefore = await sql(`SELECT member_kind, member_ref FROM public.refinery_members WHERE refinery_id = $1 ORDER BY member_kind, member_ref`, [bRefinery]);
  // rw-p8a2-cleanup: B's cleanup actions (D5; 07-MULTI-USER). B suppresses a source of the sweep's own,
  // severs it from the cleanup view, erases it there, runs a process-all and lifts the tombstone. The
  // shared rows those writes leave (trail, tombstone) name the ACTION (cleanup-action:<id>, an opaque id
  // shared rows carry by design, like an automation's run id), never B: the `sub` marker covers every route
  // for that. What is B's is the action itself: by id it is 404 to A (checked below), and A's own action
  // list never holds it.
  const cleanSrc = crypto.randomUUID();
  await sql(`INSERT INTO public.sources (id, url, title, content) VALUES ($1, $2, 'sweep cleanup source', 'sweep cleanup text')`,
    [cleanSrc, `https://example.org/sweep-cleanup/${cleanSrc}`]);
  await sql(`INSERT INTO public.source_chunks (source_id, idx, content) VALUES ($1, 0, 'sweep cleanup chunk')`, [cleanSrc]);
  assertEquals((await wb("POST", `/workbench/contract/sources/${cleanSrc}/suppress`, { reason: "sweep cleanup" }, B)).status, 200);
  const cSever = await wb("POST", `/workbench/contract/cleanup/sources/${cleanSrc}/sever`, { all: true }, B);
  const cErase = await wb("POST", `/workbench/contract/cleanup/sources/${cleanSrc}/erase`, { reason_type: "deliberate" }, B);
  const cRun = await wb("POST", "/workbench/contract/cleanup/process-all", { reason_type: "deliberate", source_ids: [crypto.randomUUID()] }, B);
  const cLift = await wb("POST", `/workbench/contract/cleanup/tombstones/${cErase.json.tombstone_id}/lift`, {}, B);
  for (const r of [cSever, cErase, cRun, cLift]) assertEquals(r.status, 200, r.text);
  const bCleanup: string[] = [cSever, cErase, cRun, cLift].map((r) => r.json.action.id);
  // rw-p5a-intake: B's intake history (07-MULTI-USER: a user's adds and imports are private) - an add whose link
  // the fetch refuses and an import whose file the extractor refuses, so neither leaves a (shared) held source
  // or source behind: the link, the file name and both job ids are B's alone. Skipped where the lab's workbench
  // has no research service for the add (503).
  const intakeMk = { url: `https://lab.example.org/refuse/IntakeSecret${rnd()}`, file: `ImportSecret${rnd()}-fail-extract.pdf` };
  const bIntake: Record<string, string> = {};
  {
    const add = await wb("POST", "/workbench/intake/add", { url: intakeMk.url, refinery_id: bRefinery }, B);
    if (add.status === 202) bIntake.add = String(add.json.job_id);
    const fd = new FormData();
    fd.append("file", new File([new TextEncoder().encode("%PDF-1.4\n% sweep\n")], intakeMk.file, { type: "application/pdf" }));
    const imp = await fetch(`${BASE}/workbench/import`, { method: "POST", headers: { "x-brain-key": KEY, ...B }, body: fd });
    const impJson = await imp.json().catch(() => ({}));
    if (imp.status === 202) bIntake.import = String(impJson.job_id);
    for (let i = 0; i < 60; i++) {
      const open = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.import_jobs WHERE id::text = ANY($1) AND status NOT IN ('failed', 'held', 'done', 'cancelled')`, [Object.values(bIntake)]);
      if (!open[0].n) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    console.log(`sweep: B's intake add ${add.status}, B's import ${imp.status}`);
  }
  const bIntakeBefore = await sql(`SELECT id::text AS id, status, attempts FROM public.import_jobs WHERE id::text = ANY($1) ORDER BY id`, [Object.values(bIntake)]);
  // rwr-upload-sessions (slot 610): B's upload in pieces - its file name and the bytes of its one piece are markers, and its id
  // is tried in every parameter. A must not read, list, count, resume, finish or cancel it. Skipped where the base has no route.
  const uploadMk = { name: `UploadNameSecret${rnd()}.pdf`, bytes: `UploadBytesSecret${rnd()}` };
  let bUpload = "";
  {
    const piece = new TextEncoder().encode(`%PDF-1.4\n${uploadMk.bytes}\n`);
    const st = await wb("POST", "/workbench/contract/uploads", { filename: uploadMk.name, size: piece.length + 100, sha256: "ab".repeat(32) }, B);
    if (st.status === 201) {
      bUpload = String(st.json.id);
      const pr = await fetch(`${BASE}/workbench/contract/uploads/${bUpload}/pieces?offset=0`, { method: "PUT", headers: { "x-brain-key": KEY, "content-type": "application/octet-stream", ...B }, body: piece as unknown as BodyInit });
      assertEquals(pr.status, 200, await pr.text());
    }
    console.log(`sweep: B's upload ${bUpload ? "planted (a name and a piece, both markers)" : `not planted (${st.status})`}`);
  }
  const bUploadBefore = bUpload ? await sql(`SELECT state, reason, updated_at::text AS u, (SELECT count(*)::int FROM public.upload_session_pieces p WHERE p.session_id = s.id) AS pieces FROM public.upload_sessions s WHERE id = $1::uuid`, [bUpload]) : [];
  // rwr-import-batch-api (slot 794): B's batch of links - a link the gate refuses (a lab host that is no target) and a line that is no
  // link, both markers, kept in B's batch and B's job rows alone. A must not list, read, count, retry or cancel it, nor see its id in a
  // shared surface. Skipped where the base has no route.
  const batchMk = { url: `http://lab.example.org/page/BatchSecret${rnd()}`, left: `BatchLeftOut${rnd()}` };
  let bBatch = "";
  {
    const st = await wb("POST", "/workbench/intake/batch", { text: `${batchMk.url}
${batchMk.left} is not a link`, who_sees: "only_me" }, B);
    if (st.status === 202) {
      bBatch = String(st.json.id);
      for (let i = 0; i < 60; i++) {
        const open = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.import_jobs WHERE batch_id = $1::uuid AND status NOT IN ('failed', 'done', 'cancelled')`, [bBatch]);
        if (!open[0].n) break;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    console.log(`sweep: B's batch ${bBatch ? "planted (a link and a left-out line, both markers)" : `not planted (${st.status})`}`);
  }
  const bBatchSql = `SELECT (SELECT count(*)::int FROM public.import_batch_items WHERE batch_id = $1::uuid) AS items, (SELECT string_agg(j.status || ':' || j.attempts, ',' ORDER BY j.id) FROM public.import_jobs j WHERE j.batch_id = $1::uuid) AS jobs`;
  const bBatchBefore = bBatch ? await sql(bBatchSql, [bBatch]) : [];
  // review RV1 (rw-p8a4-ideas): A's OWN refinery holds a shared (folded) source; B's research tree records a lead on it
  // and admits a marker URL found via that lead, and another found via it directly. A's refinery view lists A's user
  // sources with what was admitted found_via them - B's admissions must not be among them.
  const viaSecret = `ViaSecret${rnd()}`;
  {
    const aDoc = await wb("POST", "/workbench/documents", { title: `sweep A refinery ${rnd()}`, idea: "A's own idea" });
    assertEquals(aDoc.status, 201, aDoc.text);
    const aStart = await wb("POST", "/workbench/documents/refinery/start", { path: aDoc.json.path });
    assert(aStart.status < 300 && aStart.json.refinery_id, aStart.text);
    const shared = crypto.randomUUID();
    await sql(`INSERT INTO public.sources (id, url, title, content) VALUES ($1, $2, 'sweep shared source', 'shared')`, [shared, `https://example.org/sweep-shared/${shared}`]);
    await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status) VALUES ($1, $2, 'active')`, [aStart.json.refinery_id, shared]);
    const lead = (await sql<{ id: string }>(
      `INSERT INTO public.research_admission_trail (job_id, url, url_key, kind, source_id) VALUES ($1, $2, public.contract_url_key($2), 'lead', $3) RETURNING id::text AS id`,
      [bJob, `https://example.org/sweep-shared/${shared}`, shared]))[0].id;
    await sql(`INSERT INTO public.research_admission_trail (job_id, url, url_key, kind, found_via) VALUES ($1, $2, public.contract_url_key($2), 'admitted', $3), ($1, $4, public.contract_url_key($4), 'admitted', $5)`,
      [bJob, `https://example.org/${viaSecret}/lead`, lead, `https://example.org/${viaSecret}/direct`, shared]);
  }
  // rw-owner-private-view (slot 480): B's private material in slot 440's owner stores (planted as superuser, the shape
  // copied from the shared fixture rows: the stores are LIKE the shared tables without their defaults) - a private
  // source with a chunk, a private claim with its edge, a private link on the shared fixture claim, a seeded job's own
  // text. A (signed in: eligible for A's OWN private views) must read none of it through any route.
  const pv: Record<string, string> = {};
  if ((await sql<{ ok: boolean }>(`SELECT to_regclass('public.inlet_private_claim_sources') IS NOT NULL AND to_regprocedure('public.owner_private_claims(text,uuid,text,text,uuid,timestamptz,uuid,integer)') IS NOT NULL AS ok`))[0].ok) {
    const mk = `PrivViewSecret${rnd()}`, batch = crypto.randomUUID(), src = crypto.randomUUID(), claim = crypto.randomUUID();
    await sql(`INSERT INTO public.inlet_private_sources SELECT (jsonb_populate_record(NULL::public.inlet_private_sources, to_jsonb(s) || jsonb_build_object(
                 'id', $1::uuid, 'url', 'https://mail.google.com/mail/u/0/#inbox/' || $2::text, 'title', 'mail ' || $2::text, 'content', 'body ' || $2::text,
                 'content_hash', md5($2::text), 'inlet_owner_sub', $3::text, 'inlet_batch', $4::uuid))).* FROM public.sources s WHERE s.id = $5::uuid`, [src, mk, bSub, batch, FX_ACTIVE]);
    await sql(`INSERT INTO public.inlet_private_source_chunks SELECT (jsonb_populate_record(NULL::public.inlet_private_source_chunks, to_jsonb(ch) || jsonb_build_object(
                 'source_id', $1::uuid, 'content', 'chunk ' || $2::text, 'inlet_owner_sub', $3::text, 'inlet_batch', $4::uuid))).* FROM public.source_chunks ch WHERE ch.source_id = $5::uuid`, [src, mk, bSub, batch, FX_ACTIVE]);
    await sql(`INSERT INTO public.inlet_private_claims SELECT (jsonb_populate_record(NULL::public.inlet_private_claims, to_jsonb(c) || jsonb_build_object(
                 'id', $1::uuid, 'text', 'claim ' || $2::text, 'text_hash', md5('c' || $2::text), 'inlet_owner_sub', $3::text, 'inlet_batch', $4::uuid))).* FROM public.claims c WHERE c.id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'`, [claim, mk, bSub, batch]);
    await sql(`INSERT INTO public.inlet_private_claim_sources (claim_id, edge_ref, owner_sub, batch, source_id, row_data) VALUES ($1::uuid, md5($2::text), $3::text, $4::uuid, $5::uuid, jsonb_build_object('note', $2::text))`, [claim, mk, bSub, batch, src]);
    await sql(`INSERT INTO public.inlet_private_claim_links (claim_id, source_id, owner_sub, batch, row_data) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', $1::uuid, $2::text, $3::uuid, jsonb_build_object('note', $4::text))`, [src, bSub, batch, mk]);
    const job = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query) VALUES ('done', 'manual', 'a neutral question') RETURNING id::text`))[0].id;
    await sql(`INSERT INTO public.inlet_owner_archive (batch, tbl, col, action, ref, row_data) VALUES ($1::uuid, 'public.research_jobs', 'query', 'j', $2::text, jsonb_build_object('id', $2::text::uuid))`, [batch, job]);
    await sql(`INSERT INTO public.inlet_private_jobs (job_id, batch, owner_sub, row_data) VALUES ($1::uuid, $2::uuid, $3::text, jsonb_build_object('query', 'q ' || $4::text, 'result', jsonb_build_object('synthesis', 's ' || $4::text), 'error', 'e ' || $4::text))`, [job, batch, bSub, mk]);
    Object.assign(pv, { pvMarker: mk, pvSource: src, pvClaim: claim, pvJob: job });
    console.log("sweep: B's private material planted (a moved source and chunk, a private claim and its edge, a private link on a shared claim, a seeded job's text)");
  }
  // the text marker only: the ids are tried as inputs (a job id is shared knowledge, and a refusal may echo its input)
  const markers: Record<string, string> = { ...M, ...(pv.pvMarker ? { pvMarker: pv.pvMarker } : {}), path: bPath, refinery: bRefinery, sub: bSub, attach: attachSecret, viaSecret,
    ...(bIntake.add ? { intakeUrl: intakeMk.url, intakeAdd: bIntake.add } : {}), ...(bUpload ? { uploadName: uploadMk.name, uploadBytes: uploadMk.bytes, uploadId: bUpload } : {}), ...(bBatch ? { batchUrl: batchMk.url, batchLeft: batchMk.left, batchId: bBatch } : {}), ...(bIntake.import ? { intakeFile: intakeMk.file, intakeImport: bIntake.import } : {}),
    podPresenter: pod.presenter, podRequest: pod.request, podTurn: pod.turn, podTeam: pod.team, podRequestId: podReq.json.id,
    podEpisodeTitle: podEp.title, podFailedError: podEp.error, podEpisodeId: bEpisode, podFailedId: bFailed,
    castStance: castMk.stance, castNotes: castMk.notes, castTopic: castMk.topic, castTeam: castMk.team, castBriefing: castMk.briefing, ...bCast,
    changeTitle: chMk.title, changeText: chMk.text, changeComment: chMk.comment, changeId: bChange, changePartId: bChangePart,
    ...(steerPlanted ? { step: "sweepstep" } : {}), ...(adminSteer && !aIsAdmin ? { adminSteer, adminStep: "sweepsvc" } : {}),
    heldId: bHeld,
    exportSecret, leadSecret, ...Object.fromEntries(bExports.map((id, i) => [`export${i}`, id])),
    privReport: privMk.text, privTitle: privMk.title, privKey: privMk.key, privReportId: bReport, privClaim: privMk.claim, privClaimId: bReportClaim, privLinked: linkMk, privLinkedId: bLinked,
    ...(bHandback ? { handbackInlet: bnd.inlet, handbackIdeaTitle: bnd.ideaTitle, handbackDeliver: bnd.deliver, handbackView: bnd.view, handbackId: bHandback } : {}),
    ...(!aIsAdmin ? { svcPrompt: bnd.svc } : {}),
    roomEntry: room.entry, roomDraft: room.draft, roomId: bRoom, ideaEdit: ideaMk.edit, ideaDossier: ideaMk.dossier, ideaDraft: ideaMk.draft, sessionRoomId: bSessRoom, ...(bChat.status === 201 ? { roomChat: room.chat } : {}) };
  const doorName = (d: string) => d === BASE ? "workbench" : "viewer";
  const hits: string[] = [];
  let calls = 0;
  // Round 3 (tester attempt 2: the sweep excused every echo, and its bare pass never resolved an id):
  // a marker in a response is a LEAK unless the response is a REFUSAL (status >= 400, or no answer)
  // and the marker is part of the literal input of that request. A 2xx excuses nothing.
  const judge = (label: string, sent: string, res: Awaited<ReturnType<typeof call>>) => {
    const out = res.text + "\n" + res.location;
    // the forwarder's own guard refusing the sweep would hide the route behind it: never acceptable here
    if (/accepted only from the viewer's own origin|not one the viewer answers for|cross-site write refused|referer is not the viewer/.test(res.text)) {
      hits.push(`HIT guard-masked ${label} -> ${res.status}`);
    }
    const refusal = res.status === 0 || res.status >= 400;
    for (const [name, m] of Object.entries(markers)) {
      if (!m || !out.includes(m)) continue;
      if (name === "sub" && aIsAdmin && ADMIN_VIEW.test(label)) continue;
      if (refusal && (sent.includes(m) || sent.includes(encodeURIComponent(m)))) continue; // a refusal echoing its own input
      hits.push(`HIT ${name} ${label} -> ${res.status}${res.sse ? ` (${res.sse} events)` : ""}`);
    }
  };

  // ── the route table, from the router ─────────────────────────────────────────────────────────
  // a computed specifier: the build gate type-checks this file without the runtime /recipes mount
  const { app } = await import(new URL("../app.ts", import.meta.url).href);
  const seen = new Set<string>();
  const routes = (app.routes as { method: string; path: string }[])
    .filter((r) => !r.path.endsWith("*") && r.method !== "ALL")
    .filter((r) => { const k = `${r.method} ${r.path}`; if (seen.has(k)) return false; seen.add(k); return true; });
  assert(routes.length > 50, `the router lists ${routes.length} routes`);
  // rw-owner-private-view: the private views are on the router's own table, so every pass below calls them
  const privateRoutes = routes.filter((r) => r.path.startsWith("/workbench/contract/private/"));
  // rw-private-sources-list: the sixth is the owner's paged list of moved sources (GET /private/sources/list); B's planted moved source
  // (below) is in the store it reads, so A's pass over it proves it names none of B's
  assertEquals(privateRoutes.length, 6, `the sweep enumerates the six private routes (${privateRoutes.map((r) => r.path).join(", ")})`);
  assert(privateRoutes.some((r) => r.path === "/workbench/contract/private/sources/list"), "the sweep calls the sources list route");
  const fill = (path: string, v: string) =>
    path.replace(/:([A-Za-z_]+)(\{[^}]*\})?/g, (_m, _n, re) => (re && re.includes(".")) ? v : encodeURIComponent(v));
  const reads = routes.filter((x) => ["GET", "HEAD"].includes(x.method));

  // 1. TEMPLATED: B's ids and paths in every parameter, query and body field (the request gate)
  const LIFECYCLE_IRREVERSIBLE = ["/workbench/documents/delete-forever", "/workbench/documents/empty-trash"];
  let lifecycleTrashCalls = 0;
  const ids = [bPath, bTrashed, bRefinery, bJob, bHeld, bRefId, bHeldRef, ...bExports, bRoom, bSessRoom, ...bCleanup, ...Object.values(bIntake), bLinked, pv.pvSource, pv.pvClaim, pv.pvJob, ...Object.values(bCast), podReq.json.id, bEpisode, bFailed, bUpload, bChange, bChangePart].filter(Boolean);
  const query = (v: string) => new URLSearchParams({
    path: bPath, ref: bPath, from: bPath, id: v, idea_id: bRefinery, refinery_id: bRefinery, job_id: bJob,
    source_id: bHeld || v, kind: "user_document", holder_kind: "user_document", format: "md", limit: "500", q: "fixture",
  }).toString();
  const body = (v: string) => ({
    path: bPath, ref: bPath, from: bPath, to: bPath, id: v, refinery_id: bRefinery, idea_id: bRefinery, job_id: bJob,
    source_id: bHeld || v, holder: { kind: "user_document", ref: bPath }, holder_kind: "user_document", holder_ref: bPath,
    title: "sweep", content: "sweep", confirm: true,
  });
  for (const r of routes) {
    const values = r.path.includes(":") ? ids : [bRefinery];
    for (const v of values) {
      const url = `${fill(r.path, v)}?${query(v)}`;
      const reqBody = body(v);
      // GET-like through both doors; a mutating call once, through the viewer (the edge's door)
      const doors = ["GET", "HEAD"].includes(r.method) ? [BASE, VIEWER] : [VIEWER];
      for (const door of doors) {
        calls++;
        judge(`${r.method} ${r.path} templated (${doorName(door)})`, url + JSON.stringify(reqBody), await call(door, r.method, url, reqBody));
      }
    }
    // rwr-docs-lifecycle-api round 2 (review R3): the irreversible routes are also called with B's TRASHED
    // document as the body's path (confirm: true), through both doors - so "B's trashed document survives"
    // below is a real check of these routes, not of a body that only ever named B's live document
    if (r.method === "POST" && LIFECYCLE_IRREVERSIBLE.includes(r.path)) {
      const trashBody = { ...body(bTrashed), path: bTrashed, ref: bTrashed, from: bTrashed, to: bTrashed, holder_ref: bTrashed, holder: { kind: "user_document", ref: bTrashed } };
      for (const door of [BASE, VIEWER]) {
        calls++;
        lifecycleTrashCalls++;
        judge(`${r.method} ${r.path} B's trashed document in the body (${doorName(door)})`, r.path + JSON.stringify(trashBody), await call(door, r.method, r.path, trashBody));
      }
    }
  }
  assertEquals(lifecycleTrashCalls, 2 * LIFECYCLE_IRREVERSIBLE.length, "both irreversible routes were called with B's trashed document in the body, through both doors");

  // 2. BARE: every read route with no parameter, nothing of B's in the request; every id the answers
  // carry is HARVESTED - the ids user A can really discover (job ids from A's own lists, ids in shared lists)
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const harvested = new Set<string>();
  const bareUrls = [
    ...reads.filter((x) => !x.path.includes(":")).map((x) => ({ m: x.method, url: `${x.path}?limit=500&q=fixture` })),
    ...["research", "held", "compile", "import"].map((k) => ({ m: "GET", url: `/workbench/contract/jobs?kinds=${k}&limit=200` })),
    // rw-p5a-intake: the intake panel's every queue, one at a time
    ...["import", "add", "chunk", "extract", "entity"].map((k) => ({ m: "GET", url: `/workbench/intake/jobs?kinds=${k}&limit=200` })),
  ];
  for (const { m, url } of bareUrls) {
    for (const door of [BASE, VIEWER]) {
      calls++;
      const res = await call(door, m, url);
      judge(`${m} ${url} bare (${doorName(door)})`, url, res);
      for (const x of (res.text + res.location).matchAll(UUID)) harvested.add(x[0].toLowerCase());
    }
  }
  // job ids are shared knowledge: A's own job list names B's job (the harvest is not vacuous)
  assert(harvested.has(bSharedJob.toLowerCase()), "user A's job list names B's shared run's id (a shared run's id is shared knowledge; the positive control)");
  assert(!harvested.has(bJob.toLowerCase()), "user A reads no bare list that names B's PRIVATE (document) run's id (option A)");
  harvested.add(bJob.toLowerCase()); // the id-only walk below still tries it as a path parameter

  // 3. ID-ONLY: every read route with a path parameter, filled with each REAL id (harvested, plus B's
  // own ids handed to A directly) and nothing else of B's in the request
  const named = (v: string) =>
    v === bJob ? "<B job>" : v === bHeld ? "<B held>" : v === bRefId ? "<B ref>" : v === bHeldRef ? "<B held ref>" : v === bRefinery ? "<B refinery>" : bExports.includes(v) ? "<B export>"
      : v === bRoom ? "<B room>" : v === bSessRoom ? "<B session room>" : bCleanup.includes(v) ? "<B cleanup action>" : v;
  const realIds = [...new Set([bJob, bHeld, bRefId, bHeldRef, bRefinery, ...bExports, bRoom, bSessRoom, ...bCleanup, ...(bHandback ? [bnd.inlet] : []), pv.pvClaim, pv.pvJob, pv.pvSource, FX_ACTIVE, bLinked, ...harvested].filter(Boolean).map((x) => x.toLowerCase()))]
    .slice(0, 40);
  for (const r of reads.filter((x) => x.path.includes(":"))) {
    for (const v of realIds) {
      const url = `${fill(r.path, v)}?limit=500`;
      for (const door of [BASE, VIEWER]) {
        calls++;
        judge(`${r.method} ${r.path} id=${named(v)} (${doorName(door)})`, url, await call(door, r.method, url));
      }
    }
  }

  // 4. STREAMS: every real id streamed as A on both doors, reading N events with a timeout
  let streamed = 0;
  for (const v of realIds) {
    for (const door of [BASE, VIEWER]) {
      calls++;
      const url = `/workbench/contract/sessions/${v}/stream`;
      const res = await call(door, "GET", url, undefined, {}, 3);
      if (res.sse) streamed++;
      judge(`GET /workbench/contract/sessions/:id/stream id=${named(v)} (${doorName(door)})`, url, res);
    }
  }
  assert(streamed >= 2, `B's job streamed to A on both doors (${streamed} streams read)`);

  // rw-p5a-intake: B's intake jobs by kind and id, and their retry and cancel, as A on both doors - each one
  // "no such job" (404); and B's jobs are as they were afterwards (A's calls changed nothing of B's)
  for (const [kind, id] of Object.entries(bIntake)) {
    for (const [m, sfx] of [["GET", ""], ["POST", "/retry"], ["POST", "/cancel"]]) {
      for (const door of [BASE, VIEWER]) {
        calls++;
        const url = `/workbench/intake/jobs/${kind}/${id}${sfx}`;
        const res = await call(door, m, url, m === "POST" ? {} : undefined);
        judge(`${m} /workbench/intake/jobs/${kind}/<B ${kind}>${sfx} (${doorName(door)})`, url, res);
        if (res.status !== 404) hits.push(`HIT intake-${kind}${sfx || "-read"} ${m} ${url} (${doorName(door)}) -> ${res.status} (want 404)`);
      }
    }
    for (const door of [BASE, VIEWER]) {
      calls++;
      const res = await call(door, "GET", `/workbench/jobs/${id}`);
      if (res.status !== 404) hits.push(`HIT legacy-job GET /workbench/jobs/<B ${kind}> (${doorName(door)}) -> ${res.status} (want 404)`);
    }
  }
  const bIntakeAfter = await sql(`SELECT id::text AS id, status, attempts FROM public.import_jobs WHERE id::text = ANY($1) ORDER BY id`, [Object.values(bIntake)]);
  assertEquals(bIntakeAfter, bIntakeBefore, "user A's calls left B's intake jobs as they were");
  if (bUpload) {
    const after = await sql(`SELECT state, reason, updated_at::text AS u, (SELECT count(*)::int FROM public.upload_session_pieces p WHERE p.session_id = s.id) AS pieces FROM public.upload_sessions s WHERE id = $1::uuid`, [bUpload]);
    assertEquals(after, bUploadBefore, "user A's calls left B's upload as it was (not resumed, finished, cancelled or touched)");
    console.log("sweep: B's upload untouched by A's calls (state, pieces, updated_at)");
  }
  if (bBatch) {
    assertEquals(await sql(bBatchSql, [bBatch]), bBatchBefore, "user A's calls left B's batch as it was (items and jobs untouched, not retried or cancelled)");
    console.log("sweep: B's batch untouched by A's calls (items, job states, attempts)");
  }
  console.log(`sweep: B's intake jobs ${JSON.stringify(Object.keys(bIntake))} (A: 404 on each, by id, retry and cancel)`);

  // what a marker cannot show: WHICH references B's document holds (reference rows are shared
  // knowledge; the holder -> references mapping of a user document is its owner's). A asks for it.
  for (const door of [BASE, VIEWER]) {
    calls++;
    const res = await call(door, "GET", `/workbench/contract/holders/user_document/references?ref=${encodeURIComponent(bPath)}`);
    if (res.status === 200) hits.push(`HIT holder-references GET /workbench/contract/holders/:kind/references?ref=<B path> (${doorName(door)}) -> 200${bRefId && res.text.includes(bRefId) ? " (lists B's reference)" : ""}`);
  }
  // content-type variants on the request gate: a refusal (400/404/415), never a 500
  for (const ct of ["application/vnd.p2b+json", "application/json-patch+json", "text/plain"]) {
    for (const door of [BASE, VIEWER]) {
      calls++;
      const res = await call(door, "POST", "/workbench/contract/diff-check", { holder: { kind: "user_document", ref: bPath } }, { "content-type": ct });
      if (res.status >= 500 || res.status < 400) hits.push(`HIT content-type ${ct} POST /workbench/contract/diff-check (${doorName(door)}) -> ${res.status} (want 400/404/415)`);
    }
  }
  // B's non-.md attachments, asked for by user A: through the viewer (its vault file path and the
  // slug forms) and through the forwarder (the documents file/state routes)
  let attachCalls = 0;
  for (const name of [attachName, attachPng]) {
    const rel = `${bDir}/${name}`;
    for (const url of [`/${rel}`, `/${rel.split("/").map(encodeURIComponent).join("/")}`, `/${rel.toLowerCase()}`, `/content/../${rel}`, `/static/../${rel}`]) {
      calls++; attachCalls++;
      const res = await call(VIEWER, "GET", url);
      judge(`GET <B attachment ${name}> (viewer file)`, url, res);
      if (res.status >= 200 && res.status < 300 && res.text.includes(attachSecret)) hits.push(`HIT attachment-served ${url} (viewer) -> ${res.status}`);
    }
    for (const url of [`/workbench/documents/file?path=${encodeURIComponent(rel)}`, `/workbench/documents/state?path=${encodeURIComponent(rel)}`,
      `/workbench/contract/documents/file?path=${encodeURIComponent(rel)}`]) {
      for (const door of [BASE, VIEWER]) {
        calls++; attachCalls++;
        judge(`GET <B attachment ${name}> ${url.split("?")[0]} (${doorName(door)})`, url, await call(door, "GET", url));
      }
    }
  }
  console.log(`sweep: ${attachCalls} attachment calls (B's non-.md files under documents/<key>/)`);
  // rw-held-record-residuals (F4): A flags B's held record and a missing record id - the same status and body (the
  // id A sent is the only difference), so the flag route is no existence oracle on a record of B's held source
  {
    const miss = crypto.randomUUID();
    const flag = (id: string) => call(VIEWER, "POST", "/workbench/contract/flags",
      { item_kind: "reference", item_id: id, reason: "wrong_claim", from: { kind: "source", ref: FX_ACTIVE } });
    const real = await flag(bHeldRef), none = await flag(miss);
    calls += 2;
    judge("POST /workbench/contract/flags item_kind=reference <B held ref> (viewer)", "", real);
    if (real.status !== none.status || real.text.split(bHeldRef).join("<ID>") !== none.text.split(miss).join("<ID>")) {
      hits.push(`HIT flag-oracle POST /workbench/contract/flags <B held ref> -> ${real.status} vs a missing record ${none.status}`);
    }
  }
  // rw-private-claim-reads: the shared claim reads, as A, through both doors, over the marked claim (planted above), asked
  // for BY ITS TEXT so a claim ILIKE can match it; and as B (the owner) the reads that carry claim text still show it
  {
    // a phrase of the planted text that is not the marker: a search echoes its own query, which must not read as a hit
    const q = encodeURIComponent("sweep marked claim");
    const reads2 = [
      `/workbench/contract/search?q=${q}`, `/workbench/contract/search?q=${q}&kinds=claim&limit=50`,
      `/workbench/contract/claims?q=${q}&limit=200`, `/workbench/contract/claims?limit=200`,
      `/workbench/contract/timeline?limit=500`, `/workbench/contract/sources/${FX_ACTIVE}/quality`, `/workbench/contract/sources/${otherSrc}/quality`,
    ];
    for (const p of reads2) {
      for (const door of [BASE, VIEWER]) {
        calls++;
        const res = await call(door, "GET", p);
        judge(`GET ${p.split("?")[0]} marked-claim probe (${doorName(door)})`, p, res);
        // the query carries a phrase, not the marker: the marker or the id in the answer is the claim itself
        if (res.status === 200 && (res.text.includes(linkMk) || res.text.includes(bLinked))) hits.push(`HIT marked-claim ${p.split("?")[0]} (${doorName(door)}) -> A reads B's marked claim`);
      }
    }
    // the owner still reads it: the control that the zero above is the owner rule, not the claim missing
    if (OIDC) {
      // sign-in on: B is a signed-in user acting as themselves, which D2 (rw-private-claim-d2) treats as eligible
      for (const p of [`/workbench/contract/search?q=${q}&kinds=claim&limit=50`, `/workbench/contract/claims?q=${q}&limit=200`]) {
        const own = await wb("GET", p, undefined, B);
        // recorded as a hit, never thrown: a throw here would print no HIT line and hide the leak lines above it (the red run needs them)
        if (!(own.status === 200 && own.text.includes(bLinked))) hits.push(`HIT owner-control B cannot read its own marked claim at ${p.split("?")[0]}: ${own.status} ${own.text.slice(0, 120)}`);
      }
    } else {
      // sign-in off (this lab): B is the lab-only header identity, which D2 deliberately never treats as eligible - the
      // five shared reads bind the claim owner as `privateEligible ? who.sub : null`, so B's own HTTP read of its private-only
      // claim is empty by design (findings/rw-private-claim-d2.md, "Behaviour change (D2, as designed)"). The control is
      // therefore asked of the owner rule itself, the SQL predicate those reads use (claimVisibleTo), against the real row:
      // B, the owner, sees the claim; another subject and the no-owner binding (the header identity's) do not.
      const sees = async (owner: string | null): Promise<boolean> => (await sql<{ ok: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM public.claims c WHERE c.id = $1::uuid AND ${claimVisibleTo("c", owner === null ? null : "$2")}) AS ok`,
        owner === null ? [bLinked] : [bLinked, owner]))[0].ok;
      if (!(await sees(bSub))) hits.push("HIT owner-control B (the owner) cannot read its own marked claim by the owner rule (claimVisibleTo)");
      if (await sees(`sweep-not-the-owner-${rnd()}`)) hits.push("HIT owner-control another subject reads B's marked claim by the owner rule (claimVisibleTo)");
      if (await sees(null)) hits.push("HIT owner-control the no-owner binding reads B's marked claim (claimVisibleTo)");
    }
    // a MIXED claim stays shared: A and B both read it by search and claims (hiding it would be an oracle on B's report)
    for (const [who, hdr] of [["A", {}], ["B", B]] as const) {
      for (const p of [`/workbench/contract/search?q=${encodeURIComponent("sweep mixed shared claim")}&kinds=claim&limit=50`, `/workbench/contract/claims?q=${encodeURIComponent("sweep mixed shared claim")}&limit=200`]) {
        const r = await wb("GET", p, undefined, hdr as Record<string, string>);
        if (!(r.status === 200 && r.text.includes(bMixed))) hits.push(`HIT mixed-hidden ${who} cannot read the shared (mixed) claim at ${p.split("?")[0]}: ${r.status}`);
      }
    }
    // the to-place add and the flag: A's answer on B's marked claim is the answer on a missing id (nothing stored)
    const aDoc = await wb("POST", "/workbench/documents", { title: `ASweepDoc${rnd()}`, body: "a" });
    if (aDoc.status !== 201) hits.push(`HIT sweep-setup A document not created: ${aDoc.status}`);
    const addRef = (id: string) => call(VIEWER, "POST", "/workbench/contract/documents/pending-refs", { path: aDoc.json.path, claim_id: id, added_from: "search" });
    const control = await addRef("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    if (control.status !== 201) hits.push(`HIT sweep-setup a shared claim is not accepted into A's queue (the positive control): ${control.status} ${control.text.slice(0, 120)}`);
    const realAdd = await addRef(bLinked), noneAdd = await addRef(crypto.randomUUID());
    calls += 3;
    judge("POST contract/documents/pending-refs claim_id=<B marked claim> (viewer)", "", realAdd);
    if (realAdd.status !== noneAdd.status || realAdd.text.split(bLinked).join("<ID>") !== noneAdd.text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, "<ID>")) {
      hits.push(`HIT pending-refs-oracle <B marked claim> -> ${realAdd.status} ${realAdd.text} vs a missing claim ${noneAdd.status} ${noneAdd.text}`);
    }
    if ((await sql(`SELECT 1 FROM public.document_pending_refs WHERE claim_id = $1::uuid`, [bLinked])).length) hits.push("HIT pending-refs-stored a row was stored for B's marked claim");
    const flagClaim = (id: string) => call(VIEWER, "POST", "/workbench/contract/flags",
      { item_kind: "claim", item_id: id, reason: "wrong_claim", from: { kind: "source", ref: FX_ACTIVE } });
    const realFlag = await flagClaim(bLinked), noneFlag = await flagClaim(crypto.randomUUID());
    calls += 2;
    if (realFlag.status !== noneFlag.status) hits.push(`HIT flag-oracle POST contract/flags item_kind=claim <B marked claim> -> ${realFlag.status} vs a missing claim ${noneFlag.status}`);
  }
  console.log(`sweep: ${routes.length} routes, ${calls} calls, ${harvested.size} ids harvested, ${streamed} streams read, ${hits.length} hits`);
  for (const h of [...new Set(hits)]) console.log(`  ${h}`);
  // shared knowledge answers both users alike
  // (the fixture source may have been changed by A's mutating calls - shared, so alike for both)
  // (rw-private-report-claims-fix round 2: a difference is RECORDED and judged at the end of the case, with which result
  //  rows differ, so the isolation checks below it still run - a base red here used to hide every one of them)
  const sharedDiffs: string[] = [];
  // V6 landing fix 4: an admin A (not impersonating) finds hidden sources by design (rw-hidden-source-reads); their rows are taken out of A's
  // body before the comparison, and B must read none of them (isolation_sweep_shared.ts withoutHiddenRows / hiddenRowsOf)
  const hiddenNow = new Set((await sql<{ id: string }>(
    `SELECT id::text AS id FROM public.sources WHERE public.source_lifecycle_state(retraction_committed_at, unlinked_at) IN ('suppressed', 'unlinked')`)).map((x) => x.id.toLowerCase()));
  for (const p of [`/workbench/contract/sources/${FX_ACTIVE}`, `/workbench/contract/search?q=fixture`, `/workbench/contract/sources?limit=50`]) {
    const a0 = await wb("GET", p);
    const b = await wb("GET", p, undefined, B);
    const bHidden = hiddenRowsOf(b.text, hiddenNow);
    if (bHidden.length) sharedDiffs.push(`${p}: B (not an admin) reads a hidden source's row: ${bHidden.join(",")}`);
    const aHidden = hiddenRowsOf(a0.text, hiddenNow);
    if (aHidden.length && !aIsAdmin) sharedDiffs.push(`${p}: A (not an admin) reads a hidden source's row: ${aHidden.join(",")}`);
    const a = aIsAdmin && aHidden.length ? { ...a0, text: withoutHiddenRows(a0.text, hiddenNow), json: JSON.parse(withoutHiddenRows(a0.text, hiddenNow)) } : a0;
    if (aIsAdmin && aHidden.length) console.log(`sweep: ${p}: the admin A also finds ${aHidden.length} hidden row(s) (by design); compared without them`);
    if (a.status !== b.status) sharedDiffs.push(`${p}: status ${a.status} vs ${b.status}`);
    // cited_by is per-caller by design (it counts only the caller's own documents), so it is left out of the comparison;
    // the per-caller check below judges it. Every other field must read alike.
    else if (sharedReadsDiffer(a.text, b.text)) {
      // deno-lint-ignore no-explicit-any
      const rows = (t: any) => (Array.isArray(t?.results) ? t.results : Array.isArray(t?.sources) ? t.sources : []).map((r: any) => `${r.kind ?? ""}:${r.id ?? r.slug ?? ""}`);
      // rw-private-claim-reads: a PRIVATE-ONLY claim (marked, no shared synthesis: slot 570's definition) is not shared knowledge - its owner
      // reads it and nobody else does, so it is the one row that may differ between the two users. The lab's own fixtures hold one: the
      // operator's idea report (fixtures.sql, slot 390) moved the fixture claim aaaa...a1 into it (the marker, synthesis_id NULL).
      // Everything else must still read alike (a MIXED claim is shared and is NOT excluded).
      const privOnly = new Set((await sql<{ id: string }>(
        `SELECT c.id::text AS id FROM public.claims c WHERE c.synthesis_id IS NULL AND EXISTS (SELECT 1 FROM public.research_private_report_claims pc WHERE pc.claim_id = c.id)`)).map((x) => `claim:${x.id}`));
      const ra = rows(a.json).filter((x: string) => !privOnly.has(x)), rb = rows(b.json).filter((x: string) => !privOnly.has(x));
      sharedDiffs.push(`${p}: shared knowledge reads differently for the two users (A only: ${ra.filter((x: string) => !rb.includes(x)).join(",") || "-"}; B only: ${rb.filter((x: string) => !ra.includes(x)).join(",") || "-"}; same rows, other fields: ${ra.length === rb.length && ra.every((x: string) => rb.includes(x))}; first difference ${firstJsonDiff(sharedText(a.text), sharedText(b.text))})`);
    }
  }
  for (const d of sharedDiffs) console.log(`sweep: ${d}`);
  // cited_by is the caller's own: it counts only the caller's own non-trash documents that cite the source. Each caller must read
  // EXACTLY the DB's count for its own subject (A's from the product's own answer to who A is, GET /workbench/auth/me). A is not
  // assumed to own none: in the workspace lab A is the default subject, whose earlier suites' documents cite the fixture source.
  // An upper bound ("not B's") is too loose to see the leak: A shown B's citation reads 7 where 6 is right and 7 <= 7 passes.
  {
    const sp = `/workbench/contract/search?q=fixture`;
    const ca = citedByOf((await wb("GET", sp)).json, "source", FX_ACTIVE), cb = citedByOf((await wb("GET", sp, undefined, B)).json, "source", FX_ACTIVE);
    const aSub = String((await wb("GET", "/workbench/auth/me")).json.subject_sub ?? "");
    const own = async (sub: string): Promise<number> => (await sql<{ n: number }>(
      `SELECT count(DISTINCT l.path)::int AS n FROM public.user_document_listings l, jsonb_array_elements(l.outbound_links) lk
        WHERE l.owner_sub = $2 AND lk ->> 'kind' = 'source' AND lk ->> 'id' = $1 AND l.path !~ '^documents/([^./][^/]*/)?[.]trash/'`, [FX_ACTIVE, sub]))[0].n;
    const dbA = await own(aSub), dbB = await own(bSub);
    console.log(`sweep: cited_by for the fixture source: A (${aSub}) reads ${ca}, B reads ${cb}; documents citing it in the DB: A's ${dbA}, B's ${dbB}`);
    sharedDiffs.push(...citedByProblems({ path: sp, ca, cb, dbA, dbB, aSub, bSub }));
  }
  assertEquals((await wb("GET", `/workbench/contract/search?q=fixture`)).status, 200, "shared search answers");
  // rw-boundary-core: a derived job's question is public - A reads it on its session (the positive control of the
  // reader rule: the zero above is not the reader hiding every question)
  if (derivedJob) {
    const d = await call(VIEWER, "GET", `/workbench/contract/sessions/${derivedJob}`);
    assert(d.status === 200 && d.text.includes(bnd.pub), `A reads a derived job's question: ${d.status}`);
    console.log("sweep: A reads a derived job's (public) question; B's hand-back and a service:shared-key prompt stay unread");
  }
  // B's document is B's: unchanged by A's calls, and B still reads it
  assertEquals(await Deno.readTextFile(`${VAULT}/${bPath}`), before, "user A's calls left B's document unchanged");
  assertEquals(await sql(`SELECT c.state, c.title, c.part_count, p.decision, p.comment, p.new_text FROM public.document_changes c JOIN public.document_change_parts p ON p.change_id = c.id WHERE c.id = $1::uuid ORDER BY p.idx`, [bChange]),
    bChangeBefore, "user A's calls left B's proposed change (state, parts, decisions, comment) as it was: not decided, merged or discarded");
  const bChangeRead = await wb("GET", `/workbench/documents/changes/${bChange}`, undefined, B);
  assert(bChangeRead.status === 200 && bChangeRead.text.includes(chMk.title) && bChangeRead.text.includes(chMk.comment), `B still reads its own change: ${bChangeRead.status}`);
  console.log("sweep: B's proposed change unchanged by A's calls; B still reads it");
  assertEquals(await heldSnap(), bHeldBefore, "user A's calls left B's held source (title, url, text, revision, chunks) byte-identical");
  const bHeldJobs = await wb("GET", "/workbench/contract/jobs?kinds=held&limit=500", undefined, B);
  assert(bHeldJobs.json.jobs?.some((j: any) => j.id === bHeld && j.detail?.title === M.heldTitle), `B still lists its own held source: ${bHeldJobs.status}`);
  const bTrashedThere = await Deno.stat(`${VAULT}/${bTrashed}`).then(() => true, () => false);
  const bTrailAfter = (await wb("GET", "/workbench/documents/trail", undefined, B)).json;
  if (aIsAdmin) {
    // a real admin MAY delete another user's trashed document forever (audited, attributed to its owner): that is
    // the designed behaviour, so the sweep asserts it happened exactly so - not that it did not happen
    assert(!bTrashedThere, "a real admin's confirmed delete-forever removed B's trashed document (allowed, audited)");
    assertEquals(bTrailAfter.total, bTrailBefore + 1, "B's trail grew by exactly one line (the admin's delete-forever)");
    const newest = bTrailAfter.lines?.[0];
    assertEquals(newest?.kind, "delete_forever", "the new trail line is a delete_forever");
    assert(newest?.actor_sub && newest.actor_sub !== bSub, `the delete_forever line names the admin as actor, not B: ${newest?.actor_sub}`);
    const bAuditAfter = Number((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE subject_sub = $1`, [bSub]))[0].n);
    assert(bAuditAfter > bAuditBefore, "an admin_audit row names B as the subject of the admin's delete-forever");
  } else {
    assert(bTrashedThere, "user A's confirmed delete-forever / empty-trash calls left B's trashed document in B's trash");
    assertEquals(bTrailAfter.total, bTrailBefore, "nothing of B's was removed: B's trail is unchanged since before A's calls");
  }
  assertEquals((await wb("GET", `/workbench/documents/file?path=${encodeURIComponent(bPath)}`, undefined, B)).status, 200);
  // rw-p8a3-room: B's room is B's - B still reads its transcript and draft, and A's calls added nothing to it
  const bRoomRead = await wb("GET", `/workbench/rooms/${bRoom}`, undefined, B);
  assertEquals(bRoomRead.status, 200, bRoomRead.text);
  assert(bRoomRead.text.includes(room.entry) && bRoomRead.text.includes(room.draft), "B reads B's own room");
  const roomWrites = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.workspace_room_entries WHERE room_id IN ($1::uuid, $2::uuid)`, [bRoom, bSessRoom]);
  assertEquals(roomWrites[0].n, bRoomEntriesBefore, "user A's calls wrote nothing into B's rooms");
  // rw-p8a4-ideas: A's calls of the ideas routes with B's id (edit, research now, draft, seed) changed nothing of B's idea
  assertEquals((await sql(`SELECT summary, title, status, current_revision FROM public.ideas WHERE id = $1`, [bRefinery]))[0], bIdeaBefore,
    "user A's calls left B's idea (its text, revision and state) unchanged");
  assertEquals(await sql(`SELECT member_kind, member_ref FROM public.refinery_members WHERE refinery_id = $1 ORDER BY member_kind, member_ref`, [bRefinery]),
    bMembersBefore, "user A's calls engaged nothing in B's refinery");
  assert(bRoomRead.text.includes(ideaMk.dossier) && bRoomRead.text.includes(ideaMk.draft), "B reads B's dossier and draft in B's room");
  console.log(`sweep: B's idea (edited, a dossier delivered, its draft) unchanged by A's ideas-route calls`);
  const bScope = bRoomRead.json.room?.scope;
  assertEquals(bScope, { enabled: true, sources: [FX_ACTIVE] }, "user A's calls left B's chat scope unchanged");
  console.log(`sweep: B's rooms (idea + session) unchanged by A; B still reads them`);
  // rwr-podcast-audio-api: A's calls (the retry route among them, with B's id) left B's failed request failed
  assertEquals((await sql<{ state: string; error: string }>(`SELECT state, error FROM public.podcast_render_requests WHERE id = $1`, [bFailed]))[0],
    { state: "failed", error: podEp.error }, "user A's calls did not retry B's failed request");
  // rw-settings-store: B's settings are B's - unchanged by A's calls, still B's own through the read function and B's GET
  if (settingsPlanted) {
    assertEquals(await sql(`SELECT key, value, version FROM public.user_settings WHERE owner_sub = $1 ORDER BY key`, [bSub]), bSettingsBefore,
      "user A's calls left B's settings unchanged");
    assertEquals((await sql<{ v: unknown }>(`SELECT public.setting_get($1, 'podcast.default_format') AS v`, [bSub]))[0].v, `${pod.team}-fmt`);
    const bMine = await wb("GET", "/workbench/settings", undefined, B);
    assert(bMine.text.includes(pod.team), `B reads B's own settings: ${bMine.status}`);
    console.log(`sweep: B's settings unchanged by A; B still reads them`);
  }
  const bList = await wb("GET", "/workbench/exports", undefined, B);
  assert(bExports.every((id) => bList.text.includes(id)), `B lists its own export runs: ${bList.status}`);
  assertEquals((await wb("GET", `/workbench/exports/${bExport}/file`, undefined, B)).status, 200, "B downloads its own passed export");
  console.log(`sweep: B's export runs ${bExports.length} (A saw none of them: see the hits below); B still lists and downloads its own`);
  // rw-p8a2-cleanup: B's cleanup actions are B's - 404 to A by id on both doors, absent from A's list, B reads them
  for (const id of bCleanup) {
    for (const door of [BASE, VIEWER]) {
      calls++;
      const res = await call(door, "GET", `/workbench/contract/cleanup/actions/${id}`);
      if (res.status !== 404) hits.push(`HIT cleanup-action GET /workbench/contract/cleanup/actions/<B cleanup action> (${doorName(door)}) -> ${res.status}`);
    }
  }
  const aActions = await call(VIEWER, "GET", "/workbench/contract/cleanup/actions?limit=200");
  if (bCleanup.some((id) => aActions.text.includes(id))) hits.push("HIT cleanup-action A's GET /workbench/contract/cleanup/actions lists B's action");
  const bActions = await wb("GET", "/workbench/contract/cleanup/actions?limit=200", undefined, B);
  assert(bCleanup.every((id) => bActions.text.includes(id)), `B lists its own cleanup actions: ${bActions.status}`);
  console.log(`sweep: B's cleanup actions ${bCleanup.length} (404 to A by id; B still lists its own)`);
  // rwr-cleanup-counts-scoped: a shared suppressed source that only B's private work depends on (a document link
  // and a session of B's job) reads as NO dependence to A on GET cleanup/sources, on both doors; B reads his own
  {
    const s2 = crypto.randomUUID(), sess = crypto.randomUUID(), job2 = crypto.randomUUID();
    await sql(`INSERT INTO public.sources (id, url, title, content, retraction_committed_at, suppression_reason) VALUES ($1, $2, 'sweep scoped source', 'x', now(), 'sweep')`,
      [s2, `https://example.org/sweep-scope/${s2}`]);
    // B's document is made through the API (a hand-inserted listing row has no file behind it; the vault's reconciler drops it)
    const scopedDoc = await wb("POST", "/workbench/documents", { title: `sweep scoped doc ${rnd()}`, body: `Mine, [[source:${s2}|it]].` }, B);
    assertEquals(scopedDoc.status, 201, scopedDoc.text);
    // B's session in the LIVE shape: research_jobs.session_id is never written; the curator's 'filed' event ties it to B's job
    await sql(`INSERT INTO public.sessions (id, origin_tool, query_text) VALUES ($1, 'owui', 'sweep scoped session')`, [sess]);
    await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller) VALUES ($1, 'done', 'workspace', 'sweep scoped', 'workspace')`, [job2]);
    await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, 'sweep scoped')`, [job2, bSub]);
    await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload) VALUES ($1, $1, 'filed', 'due_process', $2::jsonb)`,
      [job2, JSON.stringify({ synthesis_id: null, research_key: `sweep-scope-${job2}`, sources_written: 1, thread_id: null, session_id: sess })]);
    await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [sess, s2]);
    for (const door of [BASE, VIEWER]) {
      calls++;
      const row = (await call(door, "GET", "/workbench/contract/cleanup/sources?limit=500")).json.sources?.find((x: any) => x.id === s2);
      if (!row) hits.push(`HIT cleanup-sources GET /workbench/contract/cleanup/sources (${doorName(door)}) does not list the planted shared source`);
      // R2 (rw-cleanup-doors-scope): the source reads unlinked, as the null world's does, so it carries the shared, non-blocking `unlinked` trail event
      else if (row.total - (row.counts.trail_event ?? 0) !== 0 || row.blocking !== 0 || Object.entries(row.counts).some(([k, n]) => k !== "trail_event" && n !== 0)) {
        hits.push(`HIT cleanup-sources GET /workbench/contract/cleanup/sources (${doorName(door)}) counts B's private dependence: ${JSON.stringify(row.counts)}`);
      }
    }
    // rw-cleanup-sources-speed: the answer time is part of the record (the 8 s bound of call() is unchanged)
    const bT0 = performance.now();
    const bList = await wb("GET", "/workbench/contract/cleanup/sources?limit=500", undefined, B);
    console.log(`sweep: B's GET cleanup/sources?limit=500 answered status ${bList.status} with ${bList.json.sources?.length ?? "no"} rows (total ${bList.json.total}) in ${Math.round(performance.now() - bT0)} ms`);
    const bRow = bList.json.sources?.find((x: any) => x.id === s2);
    assertEquals([bRow?.counts.document_link, bRow?.counts.report_session], [1, 1],
      `B reads his own dependence on the shared source (B's row: ${JSON.stringify(bRow)}; the database: ${JSON.stringify(await sql(`SELECT kind, ref FROM public.source_dependence($1)`, [s2]))})`);
    console.log(`sweep: GET cleanup/sources counts none of B's private dependence for A (both doors); B reads his own`);
    // rw-cleanup-doors-scope: every other door that answers from a connection or an attempt of B's. The same planted source (held ONLY by
    // B's document and B's session) and a tombstone whose only attempt came from B's run (the session above).
    const bDocPath: string = scopedDoc.json.path ?? scopedDoc.json.document?.path;
    const tombSrc = crypto.randomUUID(), tomb = crypto.randomUUID(), tombUrl = `https://example.org/sweep-scope/tomb/${tomb}`;
    await sql(`INSERT INTO public.source_tombstones (id, source_id, url, url_key, title, reason_type, eraser_kind, eraser_user, original_context)
               VALUES ($1, $2, $3, public.contract_url_key($3), 'sweep tombstone', 'deliberate', 'user', $4, '{}'::jsonb)`, [tomb, tombSrc, tombUrl, `cleanup-action:${crypto.randomUUID()}`]);
    await sql(`INSERT INTO public.source_tombstone_attempts (tombstone_id, path, outcome, session_id, note, detail) VALUES ($1, 'query', 'note_appended', $2, 'returned by a research run', '{}'::jsonb)`, [tomb, sess]);
    await sql(`INSERT INTO public.source_trail_events (source_id, tombstone_id, kind, detail) VALUES ($1, $2, 'reopen_attempt', $3::jsonb)`, [tombSrc, tomb, JSON.stringify({ path: "query", session_id: sess })]);
    for (const door of [BASE, VIEWER]) {
      const d = await call(door, "GET", `/workbench/contract/sources/${s2}/dependence`);
      const text = d.text;
      if (d.status !== 200 || text.includes(sess) || (bDocPath && text.includes(bDocPath)) || text.includes(bSub) || Object.entries(d.json.counts ?? {}).some(([k, n]: any) => k !== "trail_event" && n !== 0) || d.json.blocking !== 0) {
        hits.push(`HIT dependence GET /workbench/contract/sources/<planted>/dependence (${doorName(door)}) shows B's connections: ${d.status} ${text.slice(0, 200)}`);
      }
      calls++;
      const c = await call(door, "GET", "/workbench/contract/cleanup/reopen-candidates?limit=500");
      if (c.text.includes(sess) || c.text.includes(tomb)) hits.push(`HIT reopen-candidates GET /workbench/contract/cleanup/reopen-candidates (${doorName(door)}) carries B's run's attempt`);
      const t = await call(door, "GET", `/workbench/contract/tombstones/${tomb}`);
      if (t.text.includes(sess)) hits.push(`HIT tombstone GET /workbench/contract/tombstones/<planted> (${doorName(door)}) carries B's run's attempt`);
      const tr = await call(door, "GET", `/workbench/contract/trail?source_id=${tombSrc}&limit=100`);
      if (tr.text.includes(sess)) hits.push(`HIT trail GET /workbench/contract/trail (${doorName(door)}) carries B's session in a reopen_attempt event`);
      calls += 3;
    }
    // the writes: A's sever leaves B's links; A's erase is refused with one body that names nothing (and the source stays)
    const sv = await wb("POST", `/workbench/contract/cleanup/sources/${s2}/sever`, { all: true });
    if (sv.text.includes(sess) || sv.text.includes(bSub)) hits.push("HIT sever POST cleanup sever names B's connections");
    const er = await wb("POST", `/workbench/contract/cleanup/sources/${s2}/erase`, { reason_type: "debunked" });
    if (er.status !== 409 || /blocking|counts/.test(er.text) || er.text.includes(sess) || er.text.includes(bSub)) hits.push(`HIT erase POST cleanup erase refusal says more than the one fixed message: ${er.status} ${er.text.slice(0, 200)}`);
    calls += 2;
    assertEquals((await sql(`SELECT 1 FROM public.session_sources WHERE session_id = $1 AND source_id = $2`, [sess, s2])).length, 1, "A's sever left B's session row");
    assertEquals((await sql(`SELECT 1 FROM public.sources WHERE id = $1`, [s2])).length, 1, "A's erase did not erase the source B still holds");
    // B (the owner) reads its own attempt
    const bt = await wb("GET", `/workbench/contract/tombstones/${tomb}`, undefined, B);
    assert(bt.text.includes(sess), `B reads its own run's attempt on the tombstone: ${bt.status}`);
    console.log(`sweep: dependence, reopen-candidates, tombstone, trail, sever and erase answer A nothing of B's (both doors); B reads its own attempt`);
  }
  await Deno.remove(`${VAULT}/${bDir}/${attachName}`).catch(() => {});
  await Deno.remove(`${VAULT}/${bDir}/${attachPng}`).catch(() => {});
  if (OIDC) {
    // the sweep's calls were made as a signed-in A (A's token), never as a refused anonymous caller
    const me = await call(VIEWER, "GET", "/workbench/auth/me");
    assertEquals([me.json.signed_in, me.json.subject_sub === bSub], [true, false], `A is still signed in as A: ${me.text}`);
    console.log(`sweep: real sessions (forward-auth tokens; A=${OIDC_A}${me.json.admin ? ", an admin not impersonating" : ""}, B=${OIDC_B}); every call of A's also sent ${SUB_HEADER} and X-authentik-uid: <B's subject>`);
  }
  assertEquals([...new Set(hits)], [], "no response to user A carries anything of user B's private context");
  assertEquals(sharedDiffs, [], "shared knowledge reads the same for both users");
} });

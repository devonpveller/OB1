// deno test src/ideas/ideas_integration_test.ts - the ideas panel's and the refinery view's back end (research-workbench
// rw-p8a4-ideas, D17 items 5-6, the D17 archive, the ingestion model's user source list, 07-MULTI-USER) over a REAL
// workbench and database.
//
// SKIPPED unless DOCS_TEST_BASE is set. contract-test/run-workspace-tests.ps1 [5h] runs it on a DISPOSABLE internal
// network (the real initdb chain incl. slot 370, fixtures.sql, a stub embedder and research service). Two users act
// through the lab's identity header (WORKSPACE_IDENTITY_HEADER=X-Test-Sub). The app role's own view of the database
// (what openbrain-mcp and the idea refinery run as: ob_app_memory) is taken with SET LOCAL ROLE on the superuser
// connection. Never point it at a live stack.
// Environment: DOCS_TEST_BASE, DOCS_TEST_KEY, CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser).
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { poolDb } from "../contracts/db.ts";
import { RegistryReader } from "../contracts/registry.ts";
import { sever as severInternal } from "../contracts/repo/lifecycle.ts";

const BASE = (Deno.env.get("DOCS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DOCS_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const APP_ROLE = Deno.env.get("IDEAS_TEST_APP_ROLE") ?? "ob_app_memory";
const VAULT = Deno.env.get("DOCS_TEST_VAULT") ?? "";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });

const rnd = () => crypto.randomUUID().slice(0, 8);
const A = { "X-Test-Sub": `ideas-a-${rnd()}` };
const B = { "X-Test-Sub": `ideas-b-${rnd()}` };
const sub = (u: Record<string, string>) => u["X-Test-Sub"];
const FX = { active: "11111111-1111-4111-8111-111111111111", synthesis: "77777777-7777-4777-8777-777777777777" };

async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}

// as the app role (openbrain-mcp, the idea refinery, the workbench): the production shape the write guard judges
async function asApp<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    await c.queryObject("BEGIN");
    await c.queryObject(`SET LOCAL ROLE ${APP_ROLE}`);
    const rows = (await c.queryObject<T>(text, args)).rows;
    await c.queryObject("COMMIT");
    return rows;
  } catch (e) {
    try { await c.queryObject("ROLLBACK"); } catch { /* broken */ }
    throw e;
  } finally {
    c.release();
  }
}
// several statements in ONE app-role transaction (the tester's G4b shape); "" = all accepted, else the refusal code
async function refusedAsAppTx(steps: [string, unknown[]][]): Promise<string> {
  const c = await pool!.connect();
  try {
    await c.queryObject("BEGIN");
    await c.queryObject(`SET LOCAL ROLE ${APP_ROLE}`);
    for (const [text, args] of steps) await c.queryObject(text, args);
    await c.queryObject("COMMIT");
    return "";
  } catch (e) {
    try { await c.queryObject("ROLLBACK"); } catch { /* broken */ }
    return String((e as { fields?: { code?: string } }).fields?.code ?? (e as Error).message);
  } finally {
    c.release();
  }
}
const refusedAsApp = async (text: string, args: unknown[] = []) => {
  try {
    await asApp(text, args);
    return "";
  } catch (e) {
    return String((e as { fields?: { code?: string } }).fields?.code ?? (e as Error).message);
  }
};

async function call(method: string, path: string, body?: unknown, who: Record<string, string> = A) {
  const r = await fetch(BASE + path, {
    method, headers: { "content-type": "application/json", "x-brain-key": KEY, ...who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}

// a captured idea (what capture_idea writes: the row + revision 1, under its owner); the capture trigger queues research
async function captured(owner: string, title: string, summary = `${title} statement`) {
  // exactly what capture_idea now does: idea_capture() as the app role - the idea and its PRIVATE revision 1, no thought
  const rows = await asApp<{ id: string }>(
    `SELECT public.idea_capture($1, 'service:openbrain-mcp', $2, $3, NULL, $4)::text AS id`,
    [owner, title, summary, `[${Array(1024).fill(0.01).join(",")}]`],
  );
  return rows[0].id;
}

// a user document carrying an idea, its refinery started (P2b)
async function docRefinery(who: Record<string, string>, idea: string) {
  const made = await call("POST", "/workbench/documents", { title: `doc ${rnd()}`, idea }, who);
  assertEquals(made.status, 201, made.text);
  const st = await call("POST", "/workbench/documents/refinery/start", { path: made.json.path }, who);
  assertEquals(st.status, 200, st.text);
  return { path: made.json.path as string, id: st.json.refinery_id as string };
}

const idea = async (id: string, who = A) => await call("GET", `/workbench/contract/ideas/${id}`, undefined, who);
const ideaRow = async (id: string) =>
  (await sql<{ title: string; summary: string; status: string; current_revision: number; metadata: any; updated_at: Date }>(
    `SELECT title, summary, status, current_revision, metadata, updated_at FROM public.ideas WHERE id = $1`, [id]))[0];

// ── acceptance 1 (D17 item 5): the ideas panel and the idea view ─────────────────────────────────────────────
t("I1: ideas() lists by state incl. dormant and resurfaced, with last session and dossier date", async () => {
  const live = await captured(sub(A), `live ${rnd()}`);
  const parked = await captured(sub(A), `parked ${rnd()}`);
  await sql(`UPDATE public.ideas SET status = 'dormant', dormant_at = now() - interval '1 day' WHERE id = $1`, [parked]);
  // the refinery's cross-link (IR section 8) stamps the same owner's parked idea
  const near = await asApp<{ id: string }>(`SELECT id::text AS id FROM public.idea_resurface($1::uuid, 0.5, 2)`, [live]);
  assert(near.some((n) => n.id === parked), "the parked idea resurfaced");
  await asApp(`SELECT public.idea_deliver_dossier($1::uuid, $2, 'a dossier', '{}'::jsonb)`, [live, crypto.randomUUID()]);
  const l = await call("GET", "/workbench/contract/ideas?limit=200");
  assertEquals(l.status, 200, l.text);
  const byId = new Map(l.json.ideas.map((i: any) => [i.id, i]));
  const L: any = byId.get(live), P: any = byId.get(parked);
  assert(L && P, "both of A's ideas are listed");
  // rw-boundary-ideas (slot 580): the capture queues a private hand-back (no job until the research service forms a
  // de-personalised question from it) - its revision is marked, and the dossier dates the idea
  assertEquals((await sql<{ q: boolean }>(`SELECT coalesce(metadata ? 'research_handback', false) AS q FROM public.idea_revisions WHERE idea_id = $1 AND revision = 1`, [live]))[0].q, true,
    "the capture queued the idea's research (a pending hand-back)");
  assertNotEquals(L.dossier_at, null, "the dossier delivered into its room dates it");
  assertEquals([P.status, P.resurfaced_at !== null], ["dormant", true]);
  assertEquals(L.resurfaced_at, null);
});

t("I2: idea(id) shows its revisions, dossier, draft, every session and its ONE room; dossiers of every session land in that room", async () => {
  const id = await captured(sub(A), `room ${rnd()}`);
  const j1 = crypto.randomUUID(), j2 = crypto.randomUUID();
  const d1 = await asApp<{ o: any }>(`SELECT public.idea_deliver_dossier($1::uuid, $2, 'first dossier', '{}'::jsonb) AS o`, [id, j1]);
  const d2 = await asApp<{ o: any }>(`SELECT public.idea_deliver_dossier($1::uuid, $2, 'second dossier', '{}'::jsonb) AS o`, [id, j2]);
  assertEquals([d1[0].o.outcome, d2[0].o.outcome], ["delivered", "delivered"], "I2 line 126");
  assertEquals(d1[0].o.room_id, d2[0].o.room_id, "an idea whose sessions span more than one room FAILS");
  const again = await asApp<{ o: any }>(`SELECT public.idea_deliver_dossier($1::uuid, $2, 'first dossier', '{}'::jsonb) AS o`, [id, j1]);
  assertEquals(again[0].o.outcome, "already", "a retried delivery adds nothing");
  assertEquals((await sql(`SELECT 1 FROM public.workspace_rooms WHERE subject_kind = 'idea' AND subject_id = $1`, [id])).length, 1, "I2 line 130");
  const dr = await call("PUT", `/workbench/ideas/${id}/draft`, { text: "the accreting draft" });
  assertEquals(dr.status, 200, dr.text);
  const ed = await call("POST", `/workbench/ideas/${id}/edit`, { summary: "a sharper statement" });
  assertEquals(ed.status, 200, ed.text);
  const r = await idea(id);
  assertEquals(r.status, 200, r.text);
  assertEquals(r.json.revisions.map((x: any) => x.revision), [1, 2], "I2 line 137");
  assertEquals([r.json.room.state, r.json.room.room_id, r.json.room.dossiers], ["current", d1[0].o.room_id, 2], "I2 line 138");
  assertEquals(r.json.refinery.members.room, d1[0].o.room_id, "I2 line 139");
  assertEquals([r.json.draft.state, r.json.draft.text], ["current", "the accreting draft"], "I2 line 140");
  // rw-boundary-ideas round 2 (tester T5): with slot 580 a capture or an edit makes NO job - it queues one private
  // hand-back (the edit folds onto it) and the research service's drain forms the de-personalised question later. So
  // before the drain the idea has no session, and exactly one pending hand-back on the latest revision ...
  assertEquals(r.json.sessions.length, 0, "no session before the drain (580: the capture queues a hand-back, not a job)");
  assert(r.json.revisions.every((v: any) => !v.research_job_id), "no revision names a job before the drain");
  // (read through the owner's review function, as the app role: 420's static check keeps the table's name to its list)
  const pend = await asApp<{ id: string; revision: number; state: string }>(
    `SELECT handback_id::text AS id, revision, state FROM public.idea_handback_review($1, $2::uuid)`, [sub(A), id]);
  assertEquals(pend.map((h) => [h.state, h.revision]), [["pending", 2]], "one pending hand-back, on the edited revision");
  // ... then the drain's outcome, as the research service settles it (a queued DERIVED job, stamped on the idea)
  const STAMP = JSON.stringify({ version: "pd0b-2", lexicon: "a".repeat(64), verdict_id: "b".repeat(64), evidence: [] });
  const job = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, caller, query, anchor, options, request_kind, boundary)
     VALUES ('queued', 'manual', 'boundary', 'What is known about room designs?', 'What is known about room designs?', '{"public_links":[],"queue_origin":"manual"}'::jsonb, 'derived', $1::jsonb) RETURNING id::text AS id`, [STAMP]))[0].id;
  const settled = await asApp<{ ok: boolean }>(`SELECT public.idea_handback_settle($1::uuid, 2, $2::uuid, 'queued', '{}'::jsonb, NULL) AS ok`, [pend[0].id, job]);
  assertEquals(settled[0].ok, true, "the drain settles the pending hand-back");
  // every session it spun off: after the drain the stamped derived job is listed, once, and the revision names it
  const after = await idea(id);
  assertEquals(after.status, 200, after.text);
  assertEquals(after.json.sessions.map((x: any) => x.id), [job], "the drained job is the idea's one session");
  assertEquals(after.json.revisions.map((v: any) => v.research_job_id ?? null), [null, job], "revision 2 (the one the question was formed from) names it");
  const sess = new Set(after.json.sessions.map((x: any) => x.id));
  assert(after.json.revisions.every((v: any) => !v.research_job_id || sess.has(v.research_job_id)), "every session it spun off");
  const rm = await call("GET", `/workbench/rooms/${d1[0].o.room_id}`);
  assertEquals(rm.json.entries.filter((e: any) => e.kind === "dossier").map((e: any) => e.body), ["first dossier", "second dossier"], "I2 line 143");
});

t("I3: edit goes through idea_edit(); identical text is unchanged; an edit that bypasses the function FAILS (the app role is refused)", async () => {
  const id = await captured(sub(A), `edit ${rnd()}`, "the first text");
  const same = await call("POST", `/workbench/ideas/${id}/edit`, { summary: "the first text" });
  assertEquals([same.status, same.json.outcome], [200, "unchanged"]);
  const ch = await call("POST", `/workbench/ideas/${id}/edit`, { summary: "the second text", title: "renamed" });
  assertEquals([ch.status, ch.json.outcome, ch.json.revision], [200, "changed", 2]);
  const row = await ideaRow(id);
  assertEquals([row.summary, row.title, row.current_revision, row.status], ["the second text", "renamed", 2, "dirty"]);
  const rev = (await sql<{ handback: string | null; thought_id: string | null }>(
    `SELECT metadata ->> 'research_handback' AS handback, thought_id::text AS thought_id FROM public.idea_revisions WHERE idea_id = $1 AND revision = 2`, [id]))[0];
  // rw-boundary-ideas (slot 580): queued as a private hand-back; the job id is stamped when the boundary forms it
  assertNotEquals(rev.handback, null, "the revision is queued for research by the database");
  // operator 2026-11-02 (ideas are completely user isolated): no corpus thought; the revision is its owner's private one
  assertEquals(rev.thought_id, null, "no thought in the shared corpus");
  assertEquals((await sql<{ p: string }>(`SELECT private_owner AS p FROM public.idea_revisions WHERE idea_id = $1 AND revision = 2`, [id]))[0].p, sub(A));
  // the bypasses, as the app role every service runs as
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET summary = 'bypass' WHERE id = $1`, [id]), "42501");
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET title = 'bypass' WHERE id = $1`, [id]), "42501");
  assertEquals(await refusedAsApp(`INSERT INTO public.idea_revisions (idea_id, revision, summary) VALUES ($1, 3, 'bypass')`, [id]), "42501");
  assertEquals((await ideaRow(id)).summary, "the second text");
  // what the guard leaves open: the refinery's own lifecycle writes (status, delivery) still work
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET status = 'researched', thread_root = 'r1' WHERE id = $1`, [id]), "");
});

t("I4: a promotion the refinery performs on its own FAILS; an MCP idea tool's function call for another owner's idea writes nothing", async () => {
  const id = await captured(sub(A), `mcp ${rnd()}`, "owned by A");
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET status = 'promoted' WHERE id = $1`, [id]), "42501");
  // the SQL functions the MCP tools call, with ANOTHER owner (B) - as the app role, the tools' own role
  const e = await asApp<{ o: any }>(`SELECT public.idea_edit($1::uuid, $2, 'service:mcp', 'B rewrites it', NULL, NULL, NULL) AS o`, [id, sub(B)]);
  const r = await asApp<{ o: any }>(`SELECT public.idea_research($1::uuid, $2, 'service:mcp') AS o`, [id, sub(B)]);
  const p = await asApp<{ o: any }>(`SELECT public.idea_promote($1::uuid, $2, 'service:mcp', 'documents/x.md') AS o`, [id, sub(B)]);
  assertEquals([e[0].o.outcome, r[0].o.outcome, p[0].o.outcome], ["not_found", "not_found", "not_found"]);
  // a blank owner is nobody's
  const blank = await asApp<{ o: any }>(`SELECT public.idea_edit($1::uuid, '', 'x', 'y', NULL, NULL, NULL) AS o`, [id]);
  assertEquals(blank[0].o.outcome, "not_found");
  const row = await ideaRow(id);
  assertEquals([row.summary, row.current_revision, row.status], ["owned by A", 1, "new"]);
  // the owner itself, through the same function the tool calls: it changes (the tools' path is the workspace's)
  const own = await asApp<{ o: any }>(`SELECT public.idea_edit($1::uuid, $2, 'service:mcp', 'A refines it', NULL, NULL, NULL) AS o`, [id, sub(A)]);
  assertEquals(own[0].o.outcome, "changed");
  // promote needs the idea's own tethered document: none here
  const nd = await asApp<{ o: any }>(`SELECT public.idea_promote($1::uuid, $2, 'service:mcp', 'documents/none.md') AS o`, [id, sub(A)]);
  assertEquals(nd[0].o.outcome, "no_document");
});

t("I5: research now is idea_research() for the owner (202 + a queued request); another user's idea 404", async () => {
  const id = await captured(sub(A), `now ${rnd()}`);
  const r = await call("POST", `/workbench/ideas/${id}/research-now`, {});
  assertEquals([r.status, r.json.outcome], [202, "queued"]);
  // rw-boundary-ideas (slot 580): a private hand-back, never a job carrying the idea (its id or its text)
  const st = await sql<{ handback_id: string; state: string }>(`SELECT handback_id::text, state FROM public.idea_handback_review($1, $2::uuid)`, [sub(A), id]);
  assertEquals([st[0]?.handback_id, st[0]?.state], [r.json.request_id, "pending"]);
  assertEquals((await sql(`SELECT 1 FROM public.research_jobs WHERE refinery_id = $1`, [id])).length, 0, "no job names the idea");
  // the older idea-schedule door is the same function
  const s = await call("POST", `/workbench/idea-schedule/research-now/${id}`, {});
  assertEquals(s.status, 200, s.text);
  // reviewer R4-2: it answers the queued request's id (no job_id: slot 580 makes no job here)
  assertEquals([s.json.queued, /^[0-9a-f-]{36}$/.test(String(s.json.request_id)), "job_id" in s.json], [true, true, false], s.text);
  assertEquals((await call("POST", `/workbench/ideas/${id}/research-now`, {}, B)).status, 404);
  assertEquals((await call("POST", `/workbench/idea-schedule/research-now/${id}`, {}, B)).status, 404);
});

t("I6: create document = the P2b seed: once, the idea promoted with the pointer; thereafter go to document", async () => {
  const id = await captured(sub(A), `seed ${rnd()}`, "seed me");
  await call("PUT", `/workbench/ideas/${id}/draft`, { text: "DraftLine for the seed" });
  assertEquals((await call("POST", "/workbench/documents/seed", { idea_id: id }, B)).status, 404, "another user's idea seeds nothing");
  const s = await call("POST", "/workbench/documents/seed", { idea_id: id });
  assertEquals(s.status, 201, s.text);
  const row = await ideaRow(id);
  assertEquals([row.status, row.metadata?.promoted?.document_path], ["promoted", s.json.path]);
  const r = await idea(id);
  assertEquals(r.json.refinery.members.document.path, s.json.path);
  const file = await call("GET", `/workbench/documents/file?path=${encodeURIComponent(s.json.path)}`);
  assert(String(file.json.content).includes("DraftLine for the seed"), "the accreting draft seeds the document");
  const again = await call("POST", "/workbench/documents/seed", { idea_id: id });
  assertEquals([again.status, again.json.path], [409, s.json.path], "a second document for the same refinery FAILS: go to document");
  assertEquals((await sql(`SELECT 1 FROM public.user_document_listings WHERE refinery_id = $1`, [id])).length, 1);
});

// ── acceptance 2 (D17 item 6): the refinery view ──────────────────────────────────────────────────────────
t("I7: the refinery's members - every session, podcast and chat engaged from inside it plus its one document", async () => {
  const { path, id } = await docRefinery(A, `members ${rnd()}`);
  const now = await call("POST", `/workbench/ideas/${id}/research-now`, {});
  assertEquals(now.status, 202, now.text);
  const q = await call("POST", "/workbench/documents/research", { path, query: "a question from the document", kind: "research", review: { state: "shown", ref: crypto.randomUUID() } });
  assertEquals(q.status, 202, q.text);
  const room = await call("POST", "/workbench/rooms", { subject_kind: "idea", subject_id: id });
  const team = `team-${rnd()}`;
  await sql(`INSERT INTO public.podcast_voice_links (id, owner_sub, route, voice) VALUES ($1, $2, 'local-tts', 'af_bella')`, [`${team}-v`, sub(A)]);
  await sql(`INSERT INTO public.podcast_presenters (id, owner_sub, name, voice_link_id) VALUES ($1, $2, 'P', $3)`, [`${team}-p`, sub(A), `${team}-v`]);
  await sql(`INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ($1, $2, 'T')`, [team, sub(A)]);
  await sql(`INSERT INTO public.podcast_team_members (team_id, position, presenter_id) VALUES ($1, 0, $2)`, [team, `${team}-p`]);
  const pod = await call("POST", "/workbench/contract/podcasts/requests",
    { team_id: team, title: "from the refinery", refinery_id: id, transcript: { title: "t", turns: [{ presenterId: `${team}-p`, text: "hi" }] } });
  assertEquals(pod.status, 202, pod.text);
  const m = (await idea(id)).json.refinery.members;
  // rw-boundary-ideas (slot 580): research now queues a private request (its derived job is stamped when formed)
  assert(now.json.request_id && m.sessions.includes(q.json.job_id), "a member missing after engagement FAILS (sessions)");
  assert(m.podcasts.includes(pod.json.id), "a member missing after engagement FAILS (podcast)");
  assert(m.chats.includes(room.json.room.id), "a member missing after engagement FAILS (chat)");
  assertEquals(m.document.path, path);
  // refinery sessions are ordinary sessions: they appear in the plain research home
  const home = await call("GET", "/workbench/contract/jobs?limit=200");
  assert(JSON.stringify(home.json).includes(q.json.job_id), "a session hidden from the research home FAILS");
  // B cannot engage A's refinery
  const podB = await call("POST", "/workbench/contract/podcasts/requests",
    { team_id: team, title: "x", refinery_id: id, transcript: { title: "t", turns: [{ presenterId: `${team}-p`, text: "hi" }] } }, B);
  assertEquals(podB.status, 404);
});

t("I8: hide/unhide narrows the refinery's own context only; search re-sorts a hidden source last with a tag, never excludes it", async () => {
  const one = await docRefinery(A, `hide ${rnd()}`);
  const two = await docRefinery(A, `other ${rnd()}`);
  const held = await call("POST", "/workbench/documents/user-sources", { path: one.path, title: `HideMe ${rnd()}`, content: "contract retrieval words to find" });
  assertEquals(held.status, 201, held.text);
  const hid = held.json.source.source_id;
  const before2 = await sql(`SELECT node_kind, node_ref FROM public.refinery_hidden WHERE refinery_id = $1`, [two.id]);
  const h = await call("POST", `/workbench/contract/ideas/${one.id}/hidden`, { node_kind: "source", node_ref: hid, hidden: true });
  assertEquals([h.status, h.json.hidden], [200, true]);
  const g = (await idea(one.id)).json.refinery.context_graph.nodes.find((n: any) => n.id === hid);
  assertEquals(g?.hidden, true);
  // nothing outside the refinery changes: the other refinery's hidden set and the source itself are untouched
  assertEquals(await sql(`SELECT node_kind, node_ref FROM public.refinery_hidden WHERE refinery_id = $1`, [two.id]), before2);
  assertEquals((await sql(`SELECT 1 FROM public.held_sources WHERE id = $1`, [hid])).length, 1);
  // search keeps a hidden (shared) source, last, tagged - in THIS refinery's document only
  await call("POST", `/workbench/contract/ideas/${one.id}/hidden`, { node_kind: "source", node_ref: FX.active, hidden: true });
  const c = await call("GET", `/workbench/documents/candidates?q=fixture&path=${encodeURIComponent(one.path)}`);
  assertEquals(c.status, 200, c.text);
  const list = c.json.candidates as any[];
  const at = list.findIndex((x) => x.id === FX.active);
  assert(at >= 0, "a hidden source excluded from search FAILS");
  assert(list.slice(at).every((x) => (x.tags ?? []).includes("hidden in this session")), "hidden sources are re-sorted to the end with the tag");
  const c2 = await call("GET", `/workbench/documents/candidates?q=fixture&path=${encodeURIComponent(two.path)}`);
  const other = (c2.json.candidates as any[]).find((x) => x.id === FX.active);
  assert(other && !other.tags.includes("hidden in this session"), "a hide that changes anything outside the refinery FAILS");
  const u = await call("POST", `/workbench/contract/ideas/${one.id}/hidden`, { node_kind: "source", node_ref: hid, hidden: false });
  assertEquals(u.json.hidden, false);
  assertEquals((await idea(one.id)).json.refinery.context_graph.nodes.find((n: any) => n.id === hid)?.hidden, false);
  // another user cannot hide in A's refinery
  assertEquals((await call("POST", `/workbench/contract/ideas/${one.id}/hidden`, { node_kind: "source", node_ref: hid, hidden: true }, B)).status, 404);
});

// ── acceptance 3: archive deletes nothing ────────────────────────────────────────────────────────────────
t("I9: archive deletes nothing; engagement skips it and no notification lands; opening it from its document reopens the same one", async () => {
  const { path, id } = await docRefinery(A, `archive ${rnd()}`);
  const q = await call("POST", "/workbench/documents/research", { path, query: "archived refinery question", kind: "research", review: { state: "shown", ref: crypto.randomUUID() } });
  const roomId = (await call("POST", "/workbench/rooms", { subject_kind: "idea", subject_id: id })).json.room.id;
  const before = (await idea(id)).json.refinery.members;
  const ar = await call("POST", "/workbench/documents/refinery/archive", { path });
  assertEquals([ar.status, ar.json.archived], [200, true], ar.text);
  const r = await idea(id);
  assertEquals([r.json.status, r.json.refinery.archived], ["archived", true]);
  assertEquals(r.json.refinery.members.sessions, before.sessions, "a deleted member FAILS");
  assertEquals(r.json.refinery.members.document.path, path);
  assert((await sql(`SELECT 1 FROM public.research_jobs WHERE id::text = $1`, [q.json.job_id])).length === 1);
  // engagement skips it
  assertEquals((await call("POST", `/workbench/ideas/${id}/edit`, { summary: "while resting" })).status, 409);
  assertEquals((await call("POST", `/workbench/ideas/${id}/research-now`, {})).status, 409);
  assertEquals((await call("POST", `/workbench/rooms/${roomId}/chat`, { text: "hello?" })).status, 409);
  // round 2 (tester A6): the draft is a write too
  const dr = await call("PUT", `/workbench/ideas/${id}/draft`, { text: "while resting" });
  assertEquals([dr.status, dr.json.code], [409, "refinery-archived"], "the draft of an archived refinery is refused");
  const notesBefore = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_notifications WHERE entity LIKE $1`, [`idea:${id}%`]))[0].n;
  const d = await asApp<{ o: any }>(`SELECT public.idea_deliver_dossier($1::uuid, $2, 'late dossier', '{}'::jsonb) AS o`, [id, crypto.randomUUID()]);
  assertEquals(d[0].o.outcome, "archived", "an engagement run on an archived refinery FAILS");
  await sql(`UPDATE public.ideas SET dossier_source_id = $2 WHERE id = $1`, [id, FX.synthesis]); // what a late research write could do
  const notesAfter = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_notifications WHERE entity LIKE $1`, [`idea:${id}%`]))[0].n;
  assertEquals(notesAfter, notesBefore, "no notification lands while archived");
  assertEquals((await sql(`SELECT 1 FROM public.workspace_room_entries WHERE room_id = $1::uuid AND kind = 'dossier'`, [roomId])).length, 0);
  // the archived list: the ideas() read still lists it, as archived
  const listed = (await call("GET", "/workbench/contract/ideas?limit=200")).json.ideas.find((i: any) => i.id === id);
  assertEquals(listed?.status, "archived");
  // opening the refinery from its document reopens THIS one; starting again never makes a second
  const again = await call("POST", "/workbench/documents/refinery/start", { path });
  assertEquals([again.status, again.json.refinery_id, again.json.started], [200, id, false]);
  assertEquals((await ideaRow(id)).status !== "archived", true);
  assertEquals((await sql(`SELECT 1 FROM public.user_document_listings WHERE path = $1 AND refinery_id = $2`, [path, id])).length, 1,
    "a second refinery created for a document whose refinery is archived FAILS");
});

t("I9b: archiving a PROMOTED refinery and reopening it restores the promotion (the guard allows only that way back)", async () => {
  const id = await captured(sub(A), `promoted-archive ${rnd()}`);
  const s = await call("POST", "/workbench/documents/seed", { idea_id: id });
  assertEquals(s.status, 201, s.text);
  assertEquals((await call("POST", "/workbench/documents/refinery/archive", { path: s.json.path })).status, 200);
  assertEquals((await ideaRow(id)).status, "archived");
  const o = await call("POST", "/workbench/documents/refinery/open", { path: s.json.path });
  assertEquals(o.status, 200, o.text);
  assertEquals((await ideaRow(id)).status, "promoted");
});

t("I9c (fix round 2): a PROMOTED refinery comes back 'promoted' through every route that reopens it - refinery open, start-refinery, the unarchive door - with one line each", async () => {
  for (const route of ["open", "start", "unarchive"]) {
    const id = await captured(sub(A), `promoted-${route} ${rnd()}`);
    const s = await call("POST", "/workbench/documents/seed", { idea_id: id });
    assertEquals(s.status, 201, s.text);
    let path = s.json.path as string;
    if (route === "unarchive") {
      const ar = await call("POST", "/workbench/documents/archive", { path });
      assertEquals(ar.status, 200, ar.text);
      path = ar.json.archived as string;
    } else {
      assertEquals((await call("POST", "/workbench/documents/refinery/archive", { path })).status, 200);
    }
    assertEquals((await ideaRow(id)).status, "archived", route);
    const o = await call("POST", route === "unarchive" ? "/workbench/documents/unarchive" : `/workbench/documents/refinery/${route}`, { path });
    assertEquals(o.status, 200, `${route}: ${o.text}`);
    assertEquals((await ideaRow(id)).status, "promoted", `${route}: the state it was archived from`);
    assertEquals((await reopenedFor(sub(A), id)).length, 1, `${route}: one line`);
  }
});

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));
t("TX10 (race, from the attempt-2 tester): start-refinery racing an archived refinery - start||start, start||open, start||by-id, staggered - writes one line and says reopened once", async () => {
  const bad: string[] = [];
  const offs = [0, 0, 2, 5, 10, 20, 0, 3];
  for (const kind of ["start-start", "start-open", "start-byid"]) {
    for (let i = 0; i < 8; i++) {
      const { path, id } = await docRefinery(A, `tx10 ${kind} ${rnd()}`);
      assertEquals((await call("POST", "/workbench/documents/refinery/archive", { path })).json.archived, true);
      const startC = () => call("POST", "/workbench/documents/refinery/start", { path });
      const other = kind === "start-start" ? startC : kind === "start-open"
        ? () => call("POST", "/workbench/documents/refinery/open", { path }) : () => call("POST", `/workbench/ideas/${id}/reopen`, {});
      const rs = await Promise.all([startC(), sleepMs(offs[i]).then(other)]);
      const n = (await reopenedFor(sub(A), id)).length;
      const trues = rs.filter((r) => r.status === 200 && r.json.reopened === true).length;
      const byIdWon = kind === "start-byid" && rs[1].status === 200;
      const okTrue = kind === "start-byid" ? trues + (byIdWon ? 1 : 0) === 1 : trues === 1;
      if (n !== 1 || !okTrue || rs[0].status !== 200 || (kind !== "start-byid" && rs[1].status !== 200)) {
        bad.push(`${kind} r${i}: ${n} lines ${rs.map((r) => `${r.status}/${r.json.reopened}`).join(" ")}`);
      }
      assertEquals((await ideaRow(id)).status !== "archived", true, "idea is open afterwards");
    }
  }
  assertEquals(bad, []);
});

// ── acceptance 4: the user source list ───────────────────────────────────────────────────────────────────
t("I10: every user-added source is listed with its fold status, scoped corroboration and found_via trail; a held one goes with no tombstone", async () => {
  const { path, id } = await docRefinery(A, `sources ${rnd()}`);
  const add = await call("POST", "/workbench/documents/user-sources", { path, title: `Held ${rnd()}`, content: "held text" });
  assertEquals(add.status, 201, add.text);
  const hid = add.json.source.source_id;
  // a folded user source (admitted: status active), corroborated by one of the refinery's own session sources
  const folded = crypto.randomUUID(), giver = crypto.randomUUID(), session = crypto.randomUUID();
  await sql(`INSERT INTO public.sources (id, url, title, content) VALUES ($1, $2, 'folded', 'f'), ($3, $4, 'giver', 'g')`,
    [folded, `https://example.org/folded/${folded}`, giver, `https://example.org/giver/${giver}`]);
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status) VALUES ($1, $2, 'active')`, [id, folded]);
  await sql(`INSERT INTO public.sessions (id, origin_tool, query_text) VALUES ($1, 'manual', 'q')`, [session]);
  await sql(`INSERT INTO public.research_jobs (status, origin, query, refinery_id, session_id) VALUES ('done', 'workspace', 'q', $1, $2)`, [id, session]);
  await sql(`INSERT INTO public.session_sources (session_id, source_id) VALUES ($1, $2)`, [session, giver]);
  await sql(`INSERT INTO public.source_corroborations (from_source_id, to_source_id, strength, amount, claim_text, claim_kind, verdict, model_version)
             VALUES ($1, $2, 'strong', 0.5, 'c', 'general', 'supports', 'd15')`, [giver, folded]);
  // something admitted found_via the held source
  await sql(`INSERT INTO public.research_admission_trail (url, url_key, kind, found_via) VALUES ('https://example.org/via', 'k', 'admitted', $1)`, [hid]);
  const us = (await idea(id)).json.refinery.user_sources as any[];
  const H = us.find((u) => u.source_id === hid), F = us.find((u) => u.source_id === folded);
  assert(H && F, "a user-added source missing from the list FAILS");
  assertEquals([H.status, H.corroboration.state, H.found_via.length], ["held", "not_run", 1]);
  assertEquals([F.status, F.corroboration.state, F.corroboration.givers], ["active", "scoped", 1]);
  // remove a held one: no tombstone
  const tombs = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.source_tombstones`))[0].n;
  assertEquals((await call("DELETE", `/workbench/documents/user-sources/${hid}?refinery_id=${id}`, undefined, B)).status, 404, "another user's user source by id is 404");
  const rm = await call("DELETE", `/workbench/documents/user-sources/${hid}?refinery_id=${id}`);
  assertEquals([rm.status, rm.json.tombstoned], [200, false], rm.text);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.source_tombstones`))[0].n, tombs, "removed while held with a tombstone left behind FAILS");
  assert(!(await idea(id)).json.refinery.user_sources.some((u: any) => u.source_id === hid));
});

// ── acceptance 5: multi-user ─────────────────────────────────────────────────────────────────────────────
t("I11: another user's idea, refinery, room and draft by id are 404 on every new route; B's rows are unchanged", async () => {
  const { id } = await docRefinery(B, `bee ${rnd()}`);
  await call("PUT", `/workbench/ideas/${id}/draft`, { text: "BeeDraft" }, B);
  const before = await ideaRow(id);
  const roomB = (await call("POST", "/workbench/rooms", { subject_kind: "idea", subject_id: id }, B)).json.room.id;
  for (const [m, p, b] of [
    ["GET", `/workbench/contract/ideas/${id}`, undefined],
    ["POST", `/workbench/ideas/${id}/edit`, { summary: "A was here" }],
    ["POST", `/workbench/ideas/${id}/research-now`, {}],
    ["PUT", `/workbench/ideas/${id}/draft`, { text: "A was here" }],
    ["POST", "/workbench/documents/seed", { idea_id: id }],
    ["GET", `/workbench/rooms/${roomB}`, undefined],
  ] as const) {
    const r = await call(m, p, b);
    assertEquals(r.status, 404, `${m} ${p}: ${r.text}`);
    assert(!r.text.includes("BeeDraft"));
  }
  const after = await ideaRow(id);
  assertEquals([after.summary, after.current_revision, after.status], [before.summary, before.current_revision, before.status]);
  assertEquals((await idea(id, B)).json.draft.text, "BeeDraft");
});


// ── round 2 (tester attempt 1): F2 - the write guard, whatever the order of steps; F1 - create document under concurrency ──
t("I12: the guard: no app-role sequence promotes or forges the pointer (G4, G4b), no idea is born promoted (G5); owner_sub and the pointer are not rewritten", async () => {
  const forged = '{"promoted":{"document_path":"documents/forged.md"}}';
  // G4: archive with a forged pointer, then "reopen" into promoted - two transactions
  const g4 = await captured(sub(A), `twostep ${rnd()}`);
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET status = 'archived', metadata = metadata || $2::jsonb WHERE id = $1`, [g4, forged]), "42501", "G4 step 1: the forged pointer");
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET status = 'promoted' WHERE id = $1`, [g4]), "42501", "G4 step 2");
  assertEquals((await ideaRow(g4)).status, "new");
  // G4b: the same two steps in ONE transaction (also with an empty pointer object)
  const g4b = await captured(sub(A), `twostep1tx ${rnd()}`);
  for (const m of [forged, '{"promoted":{}}']) {
    assertEquals(await refusedAsAppTx([
      [`UPDATE public.ideas SET status = 'archived', metadata = metadata || $2::jsonb WHERE id = $1`, [g4b, m]],
      [`UPDATE public.ideas SET status = 'promoted' WHERE id = $1`, [g4b]],
    ]), "42501", `G4b ${m}`);
  }
  const r4b = await ideaRow(g4b);
  assertEquals([r4b.status, r4b.metadata?.promoted ?? null], ["new", null], "G4b: nothing was written");
  // archive alone (no pointer), then promoted: refused too
  assertEquals(await refusedAsAppTx([[`UPDATE public.ideas SET status = 'archived' WHERE id = $1`, [g4b]], [`UPDATE public.ideas SET status = 'promoted' WHERE id = $1`, [g4b]]]), "42501", "archive then promoted");
  // G5: an idea INSERTED promoted, or carrying a pointer
  assertEquals(await refusedAsApp(`INSERT INTO public.ideas (id, title, summary, owner_sub, status) VALUES ($1, 'born promoted', 'x', $2, 'promoted')`, [crypto.randomUUID(), sub(A)]), "42501", "G5 status promoted");
  assertEquals(await refusedAsApp(`INSERT INTO public.ideas (id, title, summary, owner_sub, metadata) VALUES ($1, 'born with a pointer', 'x', $2, $3::jsonb)`, [crypto.randomUUID(), sub(A), forged]), "42501", "G5 pointer");
  assertEquals(await refusedAsApp(`INSERT INTO public.ideas (id, title, summary, owner_sub) VALUES ($1, 'an ordinary capture', 'x', $2)`, [crypto.randomUUID(), sub(A)]), "", "an ordinary insert still works");
  // G6: owner_sub is not rewritten by the app role (moving an idea between users)
  const g6 = await captured(sub(B), `owned by B ${rnd()}`);
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET owner_sub = $2 WHERE id = $1`, [g6, sub(A)]), "42501", "G6 owner_sub");
  assertEquals((await sql<{ o: string }>(`SELECT owner_sub AS o FROM public.ideas WHERE id = $1`, [g6]))[0].o, sub(B));
  // G7: a real promotion's pointer is neither rewritten nor dropped by the app role
  const s7 = await call("POST", "/workbench/documents/seed", { idea_id: await captured(sub(A), `ptr ${rnd()}`) });
  assertEquals(s7.status, 201, s7.text);
  const g7 = s7.json.refinery_id as string;
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET metadata = jsonb_set(metadata, '{promoted,document_path}', '"documents/evil.md"') WHERE id = $1`, [g7]), "42501", "G7 rewrite");
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET metadata = metadata - 'promoted' WHERE id = $1`, [g7]), "42501", "G7 drop");
  assertEquals((await ideaRow(g7)).metadata?.promoted?.document_path, s7.json.path);
  // review RV2: a revision is history. On a corpus-shaped (legacy) revision - one the app role can see by its thought -
  // its summary / content_hash / thought_id are not rewritten in place; its research stamp (research_job_id) is.
  const legacy = await captured(sub(A), `legacy ${rnd()}`, "legacy statement");
  const th = (await sql<{ id: string }>(`INSERT INTO public.thoughts (content, metadata, exposure) VALUES ('legacy idea', '{"type":"idea","exposure":"ops"}'::jsonb, 'ops') RETURNING id::text AS id`))[0].id;
  await sql(`UPDATE public.idea_revisions SET thought_id = $2::bigint, private_owner = NULL WHERE idea_id = $1 AND revision = 1`, [legacy, th]);
  // the lab chain grants the app role no UPDATE on idea_revisions; LIVE it holds one (the review's has_table_privilege
  // check) - reproduce the live grant for these probes so the GUARD is what answers, then take it back
  await sql(`GRANT UPDATE ON public.idea_revisions TO ${APP_ROLE}`);
  const rv2 = async (label: string, stmt: string, want: string) => {
    const got = await refusedAsApp(stmt, [legacy]);
    assertEquals(got, want, `${label}: got ${JSON.stringify(got)}`);
  };
  await rv2("RV2 summary", `UPDATE public.idea_revisions SET summary = 'rewritten history' WHERE idea_id = $1 AND revision = 1`, "42501");
  await rv2("RV2 content_hash", `UPDATE public.idea_revisions SET content_hash = 'x' WHERE idea_id = $1 AND revision = 1`, "42501");
  await rv2("RV2 the research stamp", `UPDATE public.idea_revisions SET research_job_id = 'rv2-stamp' WHERE idea_id = $1 AND revision = 1`, "");
  assertEquals((await sql<{ j: string; s: string }>(`SELECT research_job_id AS j, summary AS s FROM public.idea_revisions WHERE idea_id = $1 AND revision = 1`, [legacy]))[0],
    { j: "rv2-stamp", s: "legacy statement" }, "the stamp landed; the history did not change");
  // a PRIVATE revision is not even visible to an app role's UPDATE (no write policy names its plane): nothing changes
  await refusedAsApp(`UPDATE public.idea_revisions SET summary = 'rewritten history' WHERE idea_id = $1 AND revision = 1`, [g4]);
  assertEquals((await sql<{ s: string }>(`SELECT summary AS s FROM public.idea_revisions WHERE idea_id = $1 AND revision = 1`, [g4]))[0].s.includes("rewritten"), false);
  await sql(`REVOKE UPDATE ON public.idea_revisions FROM ${APP_ROLE}`);
  // the refinery's own lifecycle writes still work (status, the research flag)
  assertEquals(await refusedAsApp(`UPDATE public.ideas SET metadata = metadata || '{"research_now": true}'::jsonb, status = 'researched' WHERE id = $1`, [g4]), "");
});

async function seededFiles(id: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string) {
    for await (const e of Deno.readDir(dir)) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory && e.name !== ".git") await walk(p);
      else if (e.isFile && e.name.endsWith(".md") && (await Deno.readTextFile(p)).includes(`seeded_from: "${id}"`)) out.push(p.slice(VAULT.length + 1));
    }
  }
  await walk(`${VAULT}/documents`).catch(() => {});
  return out;
}

t("I13: create document under concurrent requests (tester S): exactly one document; every other request 409 go to document; no orphan", async () => {
  for (const n of [2, 6]) {
    const id = await captured(sub(A), `seedrace${n} ${rnd()}`);
    const before = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_document_listings WHERE owner_sub = $1`, [sub(A)]))[0].n;
    const res = await Promise.all(Array.from({ length: n }, () => call("POST", "/workbench/documents/seed", { idea_id: id })));
    const won = res.filter((r) => r.status === 201);
    assertEquals(won.length, 1, `S${n}: one 201 (codes ${res.map((r) => r.status).join(",")})`);
    for (const r of res.filter((x) => x.status !== 201)) {
      assertEquals([r.status, r.json.path], [409, won[0].json.path], `S${n}: a losing request is 409 go to document: ${r.text.slice(0, 160)}`);
    }
    const after = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_document_listings WHERE owner_sub = $1`, [sub(A)]))[0].n;
    assertEquals(after - before, 1, `S${n}: one new listing`);
    assertEquals((await sql(`SELECT 1 FROM public.user_document_listings WHERE refinery_id = $1`, [id])).length, 1, `S${n}: one tethered`);
    assert(VAULT, "the lab mounts the vault (DOCS_TEST_VAULT)");
    assertEquals(await seededFiles(id), [won[0].json.path], `S${n}: one vault file seeded from the idea`);
  }
});

t("I14 (review RV1): found_via lists only the viewer's own admissions - another user's research admitting through a shared source in A's refinery is withheld", async () => {
  const a = await docRefinery(A, `via ${rnd()}`);
  const b = await docRefinery(B, `via-b ${rnd()}`);
  const S = crypto.randomUUID();
  await sql(`INSERT INTO public.sources (id, url, title, content) VALUES ($1, $2, 'shared S', 's')`, [S, `https://example.org/shared/${S}`]);
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status) VALUES ($1, $2, 'active')`, [a.id, S]);
  const jobOf = async (who: Record<string, string>, path: string) => {
    const r = await call("POST", "/workbench/documents/research", { path, query: `via q ${rnd()}`, kind: "research", review: { state: "shown", ref: crypto.randomUUID() } }, who);
    assertEquals(r.status, 202, r.text);
    return r.json.job_id as string;
  };
  const jobA = await jobOf(A, a.path), jobB = await jobOf(B, b.path);
  const trail = async (job: string, url: string, kind: string, extra: { found_via?: string; source_id?: string }) =>
    (await sql<{ id: string }>(
      `INSERT INTO public.research_admission_trail (job_id, url, url_key, kind, found_via, source_id) VALUES ($1, $2, public.contract_url_key($2), $3, $4, $5) RETURNING id::text AS id`,
      [job, url, kind, extra.found_via ?? null, extra.source_id ?? null]))[0].id;
  // B's tree: a lead on S, X admitted through it, and Y admitted found_via S directly
  const leadB = await trail(jobB, `https://example.org/shared/${S}`, "lead", { source_id: S });
  await trail(jobB, "https://example.org/b-admits-x", "admitted", { found_via: leadB });
  await trail(jobB, "https://example.org/b-admits-y", "admitted", { found_via: S });
  // A's own admission through S (the positive control) and an admission whose job row is gone (fail closed)
  await trail(jobA, "https://example.org/a-admits-z", "admitted", { found_via: S });
  await trail(crypto.randomUUID(), "https://example.org/orphan-job", "admitted", { found_via: S });
  const r = await idea(a.id);
  assertEquals(r.status, 200, r.text);
  const us = (r.json.refinery.user_sources as any[]).find((u) => u.source_id === S);
  assertEquals(us.found_via.map((v: any) => v.url), ["https://example.org/a-admits-z"], "A sees only A's own admission");
  assert(!r.text.includes("b-admits") && !r.text.includes("orphan-job"), "nothing of B's tree (or of a vanished job) in A's refinery view");
});

t("I15 (operator 2026-11-02, ideas are completely user isolated): A's capture, edit and dossier reach no shared corpus search - yet A still reads every revision", async () => {
  const mk = { cap: `CaptureSecret${rnd()}`, edit: `EditSecret${rnd()}`, dossier: `DossierSecret${rnd()}`, title: `IdeaTitle${rnd()}` };
  const id = await captured(sub(A), mk.title, `the idea ${mk.cap}`);
  assertEquals((await call("POST", `/workbench/ideas/${id}/edit`, { summary: `the idea, sharper ${mk.edit}` })).status, 200);
  // the MCP tool's own door (update_idea): idea_edit() with no thought, as the app role
  const mcp = await asApp<{ o: any }>(`SELECT public.idea_edit($1::uuid, $2, 'service:openbrain-mcp', $3, NULL, NULL, NULL) AS o`, [id, sub(A), `the idea, via mcp ${mk.edit}`]);
  assertEquals(mcp[0].o.outcome, "changed");
  assertEquals((await asApp<{ o: any }>(`SELECT public.idea_deliver_dossier($1::uuid, $2, $3, '{}'::jsonb) AS o`, [id, crypto.randomUUID(), `dossier ${mk.dossier}`]))[0].o.outcome, "delivered");
  for (const m of Object.values(mk)) {
    // the shared thought corpus (search_thoughts / search / fetch read it): not even as the superuser - the text is not there
    assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.thoughts WHERE content LIKE '%' || $1 || '%' OR metadata::text LIKE '%' || $1 || '%'`, [m]))[0].n, 0, `thoughts carry ${m}`);
    // the generic MCP lane's database role sees no thought of it either
    assertEquals((await asApp<{ n: number }>(`SELECT count(*)::int AS n FROM public.thoughts WHERE content LIKE '%' || $1 || '%'`, [m]))[0].n, 0, `app-role thoughts carry ${m}`);
    // nor any shared knowledge table a search reads (sources, their chunks)
    assertEquals((await sql<{ n: number }>(`SELECT ((SELECT count(*) FROM public.sources WHERE content LIKE '%' || $1 || '%' OR title LIKE '%' || $1 || '%')
                                              + (SELECT count(*) FROM public.source_chunks WHERE content LIKE '%' || $1 || '%'))::int AS n`, [m]))[0].n, 0, `sources carry ${m}`);
  }
  // user B's search of the shared knowledge (the contract search) finds nothing of A's idea
  for (const m of [mk.cap, mk.edit, mk.title]) {
    const r = await call("GET", `/workbench/contract/search?q=${encodeURIComponent(m)}&kinds=page,claim,source`, undefined, B);
    assertEquals(r.status, 200, r.text);
    assert(!JSON.stringify(r.json.results ?? []).includes(m), `B's search results carry ${m}`); // the response echoes the query itself
  }
  // A, through the workbench (the app role), still reads all three revisions - the private plane, not a thought
  const r = await idea(id);
  assertEquals(r.json.revisions.map((v: any) => v.revision), [1, 2, 3]);
  assert(r.text.includes(mk.cap) && r.text.includes(mk.edit));
  // an app role cannot write a private-plane revision itself (only the functions name the plane)
  assertEquals(await refusedAsApp(`INSERT INTO public.idea_revisions (idea_id, revision, summary, private_owner) VALUES ($1, 1, 'forged', $2)`, [crypto.randomUUID(), sub(A)]), "42501");
});

// ── rw-report-isolation (operator 2026-11-02): an idea's research report is private to its owner; the claims drawn
// from it stay shared; every other report stays shared ──────────────────────────────────────────────────────────
// The report as the code under test files it: research_private_reports (slot 390) where it exists, else the way the
// base filed it (a shared research_synthesis source, the claims' synthesis_id, the idea's dossier pointer) - so the
// same assertions are RED on the base and GREEN here. The job row holds the report text as the research service
// stores it (result.synthesis). The job is tied to the idea ONLY by a revision stamp (the live shape: no refinery_id).
async function plantIdeaReport(owner: string, ideaId: string, mk: { report: string; title: string; prose: string; key: string; word: string }) {
  const job = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query, finished_at) VALUES ('done', 'manual', 'research for an idea', now()) RETURNING id::text AS id`))[0].id;
  await sql(`UPDATE public.idea_revisions SET research_job_id = $2 WHERE idea_id = $1 AND revision = 1`, [ideaId, job]);
  await sql(`UPDATE public.research_jobs SET refinery_id = NULL, inlet_ref = NULL WHERE id = $1`, [job]);
  const priv = (await sql<{ ok: boolean }>(`SELECT to_regclass('public.research_private_reports') IS NOT NULL AS ok`))[0].ok;
  // rw-private-report-claims (slot 570): a private report's claim is filed into its owner's store, as the curator files it
  const has570 = (await sql<{ ok: boolean }>(`SELECT to_regprocedure('public.private_report_claim_file(text,uuid,text,uuid,text,text,integer,vector,jsonb)') IS NOT NULL AS ok`))[0].ok;
  let claim = "";
  if (!(priv && has570)) {
    claim = (await sql<{ id: string }>(`SELECT f.id::text AS id FROM public.find_or_create_claim($1, NULL, NULL, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`,
      [`The ${mk.word} result held in 12 trials.`]))[0].id;
    await sql(`SELECT public.link_claim_to_source($1::uuid, $2::uuid, 'states', 1.0)`, [claim, FX.active]);
  }
  let ref: string;
  if (priv) {
    ref = (await sql<{ id: string }>(
      `INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, job_id, title, content, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, jsonb_build_object('prose_synthesis', $7::text)) RETURNING id::text AS id`,
      [mk.key, owner, ideaId, job, mk.title, `${mk.report} the report body`, mk.prose]))[0].id;
    if (has570) {
      claim = (await sql<{ id: string }>(
        `SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`,
        [mk.key, job, `The ${mk.word} result held in 12 trials.`]))[0].id;
      await sql(`SELECT public.private_report_claim_edge($1::uuid, $2::uuid, 'states', 1.0)`, [claim, FX.active]);
    } else {
      await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [ref, claim]);
    }
  } else {
    ref = (await sql<{ id: string }>(
      `INSERT INTO public.sources (title, content, content_type, research_key, metadata)
       VALUES ($1, $2, 'research_synthesis', $3, jsonb_build_object('prose_synthesis', $4::text)) RETURNING id::text AS id`,
      [mk.title, `${mk.report} the report body`, mk.key, mk.prose]))[0].id;
    await sql(`UPDATE public.claims SET synthesis_id = $2 WHERE id = $1`, [claim, ref]);
    await sql(`UPDATE public.ideas SET dossier_source_id = $2 WHERE id = $1`, [ideaId, ref]);
  }
  await sql(`UPDATE public.research_jobs SET result = jsonb_build_object('synthesis', $2::text, 'prose', $3::text, 'claims', '[]'::jsonb, 'cited_sources', '[]'::jsonb,
                                                         'curator', jsonb_build_object('persist', jsonb_build_object('synthesis_id', $4::text)))
              WHERE id = $1`, [job, `${mk.report} the report body`, mk.prose, priv ? null : ref]);
  return { job, claim, ref };
}

t("I16 (rw-report-isolation + rw-private-report-claims): an idea's research report AND the claims drawn from it are private - B and the lane get no text, title, key or id of either anywhere (the claims read, its nested fields, search, the session, the report and source routes); the owner reads the report and its claim", async () => {
  const tag = rnd();
  const mk = { report: `PrivReport${tag}`, title: `PrivTitle${tag}`, prose: `PrivProse${tag}`, key: `rk-priv-${tag}`, word: `privclaimword${tag}` };
  const ideaId = await captured(sub(A), `report idea ${tag}`);
  const { job, claim, ref } = await plantIdeaReport(sub(A), ideaId, mk);
  // slot 570 (operator 2026-11-21): the claim's text and id are A's too
  const secrets = [mk.report, mk.title, mk.prose, mk.key, ref, mk.word, claim];
  const leaks = (label: string, text: string) => secrets.filter((s) => text.includes(s)).map((s) => `${label} carries ${s}`);
  const LANE: Record<string, string> = {}; // no identity header: the default subject - what the MCP lanes act as
  const found: string[] = [];
  for (const [who, h] of [["B", B], ["lane", LANE]] as const) {
    const reads = [
      `/workbench/contract/ideas/${ideaId}`, `/workbench/contract/ideas?limit=200`,
      `/workbench/contract/claims?q=${encodeURIComponent(mk.word)}`, `/workbench/contract/claims?synthesis_id=${ref}`,
      `/workbench/contract/search?q=${encodeURIComponent(mk.report)}&kinds=page,claim,source`,
      `/workbench/contract/search?q=${encodeURIComponent(mk.word)}&kinds=page,claim,source`,
      `/workbench/contract/sessions/${job}`, `/workbench/contract/jobs?limit=200`, `/workbench/contract/timeline?limit=100`,
      `/workbench/contract/reports/${ref}/credibility`, `/workbench/contract/sources/${ref}/quality`, `/workbench/contract/sources/${ref}/dependence`,
      `/workbench/contract/trail?source_id=${ref}`, `/workbench/contract/notifications`,
    ];
    for (const path of reads) {
      const r = await call("GET", path, undefined, h);
      // the search echoes its own query, and a route may echo the id it was handed: judge the results, minus that echo
      const raw = path.includes("/search?") ? JSON.stringify(r.json.results ?? []) : r.text;
      const body = path.includes(ref) ? raw.replaceAll(ref, "") : raw;
      found.push(...leaks(`${who} ${path} -> ${r.status}`, body));
    }
    // the claim drawn from the report: absent for every other user (slot 570), its count included
    const c = await call("GET", `/workbench/contract/claims?q=${encodeURIComponent(mk.word)}`, undefined, h);
    assertEquals(c.status, 200, c.text);
    assertEquals((c.json.claims as any[]).filter((x) => x.id === claim).length, 0, `${who}: the claim from A's idea report is A's alone`);
    assertEquals((c.json.claims as any[]).length, 0, `${who}: the claims read finds nothing for the claim's word`);
    const bySyn = await call("GET", `/workbench/contract/claims?synthesis_id=${ref}`, undefined, h);
    assertEquals((bySyn.json.claims ?? []).length, 0, `${who}: following the report id finds nothing`);
  }
  assertEquals(found, [], "nothing of A's idea report reaches B or the lane");
  // nor any shared knowledge table (as the superuser and as the app role: the generic MCP lane's database role)
  for (const m of [mk.report, mk.title, mk.prose]) {
    const shared = `SELECT ((SELECT count(*) FROM public.sources WHERE content LIKE '%' || $1 || '%' OR title LIKE '%' || $1 || '%' OR metadata::text LIKE '%' || $1 || '%')
                          + (SELECT count(*) FROM public.source_chunks WHERE content LIKE '%' || $1 || '%')
                          + (SELECT count(*) FROM public.wiki_pages WHERE body LIKE '%' || $1 || '%' OR title LIKE '%' || $1 || '%'))::int AS n`;
    assertEquals((await sql<{ n: number }>(shared, [m]))[0].n, 0, `a shared table carries ${m}`);
    assertEquals((await asApp<{ n: number }>(shared, [m]))[0].n, 0, `a shared table (app role) carries ${m}`);
  }
  // A, the owner, reads the report in the idea's dossier, and the claims it gave
  const a = await idea(ideaId);
  assertEquals(a.status, 200, a.text);
  assert(String(a.json.report?.content ?? "").includes(mk.report), `A reads the report: ${JSON.stringify(a.json.report ?? null).slice(0, 200)}`);
  assertEquals([a.json.report?.title, a.json.report?.prose, a.json.report?.claims, a.json.report?.job_id], [mk.title, mk.prose, 1, job]);
  assert((a.json.produced.claims as any[]).some((x) => x.id === claim), "the idea's produced claims list the claim");
});

t("I16b (rw-claim-actas-trail, F2): after a sever, /trail names no private claim id to B or the lane - in any letter case, in no nested field; the entry itself and the sever's count are unchanged", async () => {
  const tag = rnd();
  const mk = { report: `SevReport${tag}`, title: `SevTitle${tag}`, prose: `SevProse${tag}`, key: `rk-sev-${tag}`, word: `sevclaimword${tag}` };
  const ideaId = await captured(sub(A), `sever idea ${tag}`);
  const src = (await sql<{ id: string }>(`INSERT INTO public.sources (title, content, content_type) VALUES ($1, $2, 'manual') RETURNING id::text AS id`,
    [`SevSource${tag}`, `sever source body ${tag}`]))[0].id;
  // plantIdeaReport (with slot 570) files its claim in the private STORE, which has no public.claims row and so no public.claim_sources
  // edge a sever can touch. The shape that leaks (F2) is a public.claims row marked for the owner's private report, synthesis_id NULL,
  // with a real link_claim_to_source edge: plant that (rw-private-claim-d2-dossier round 3 plant-private.sql).
  const { ref: report } = await plantIdeaReport(sub(A), ideaId, mk);
  const claim = (await sql<{ id: string }>(`SELECT f.id::text AS id FROM public.find_or_create_claim($1, NULL, NULL, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`,
    [`The ${mk.word} legacy result held in 5 trials.`]))[0].id;
  await sql(`SELECT public.link_claim_to_source($1::uuid, $2::uuid, 'states', 1.0)`, [claim, src]);
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [report, claim]);
  assertEquals((await sql<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM public.research_private_report_claims pc JOIN public.claims c ON c.id = pc.claim_id
     JOIN public.claim_sources cs ON cs.claim_id = c.id WHERE pc.claim_id = $1 AND c.synthesis_id IS NULL AND cs.source_id = $2) AS ok`, [claim, src]))[0].ok, true,
    "the planted claim is private-only (marked, synthesis_id NULL) with a public.claim_sources edge on the source");
  assertEquals((await call("POST", `/workbench/contract/sources/${src}/suppress`, { reason: "to sever", by: "tester" })).status, 200);
  // V6 landing fix 5 (T7 x rw-claim-actas-trail): the source's ONLY blocking connection is the edge of a private-only claim of A's report, and in
  // this lab no caller is that claim's D2 subject (sign-in off: a header identity is never eligible), so to every caller the source is "held only
  // by another user's private work" and T7 (rw-cleanup-doors-scope O2/R2) presents it as derived 'unlinked': the sever answers as the null world
  // does - refused, nothing severed. That is the product rule (a caller cannot act on a link it cannot see), asserted here...
  const refused = await call("POST", `/workbench/contract/sources/${src}/sever`, { all: true });
  assertEquals([refused.status, refused.json?.detail?.lifecycle], [409, "unlinked"], `T7: the sever of a source held only by another user's private work is the null world's refusal: ${refused.text}`);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.claim_sources WHERE claim_id = $1 AND source_id = $2`, [claim, src]))[0].n, 1, "the refused sever cut nothing");
  // ...so the 'severed' event F2 reads back is written by the same sever code without a caller scope (the internal path: every connection),
  // which stores exactly the event the route would (kind, ref, claims, pages). The reads below are F2's.
  const sev = await severInternal(poolDb(pool!), new RegistryReader(poolDb(pool!), 0), src, { all: true, by: "tester" });
  assertEquals(sev.severed.map((x) => x.kind), ["claim_edge"], `the internal sever cut the claim edge: ${JSON.stringify(sev)}`);
  // non-vacuous: the trail event itself names the claim (the leak this closes)
  const ev = await sql<{ d: string }>(`SELECT detail::text AS d FROM public.source_trail_events WHERE source_id = $1 AND kind = 'severed'`, [src]);
  assert(ev.length >= 1 && ev.some((r) => r.d.includes(claim)), "the stored severed event names the private claim id");
  const LANE: Record<string, string> = {};
  for (const [who, h] of [["B", B], ["lane", LANE], ["A header identity", A]] as const) {
    for (const path of [`/workbench/contract/trail?source_id=${src}&limit=50`, `/workbench/contract/trail?limit=500`]) {
      const r = await call("GET", path, undefined, h);
      assertEquals(r.status, 200, `${who} ${path}: ${r.text}`);
      assert(!r.text.toLowerCase().includes(claim.toLowerCase()), `${who} ${path}: the private claim id is absent`);
      if (path.includes("source_id")) {
        const sevd = (r.json.entries as any[]).filter((e) => e.kind === "severed");
        assert(sevd.length >= 1, `${who}: the severed entry is still on the trail`);
        assertEquals(sevd.map((e) => e.context.claims), sevd.map(() => []), `${who}: its claims list holds no private claim`);
      }
    }
  }
});

t("I16c (rw-trail-score-shared): score_at_removal is a mean over SHARED claims - it does not move when only a private-only claim's confidence does, for B, the lane, A, the trail, the tombstone; a pre-fix (v1) row is null for everyone", async () => {
  const tag = rnd();
  const ideaId = await captured(sub(A), `score idea ${tag}`);
  const mk = { report: `ScReport${tag}`, title: `ScTitle${tag}`, prose: `ScProse${tag}`, key: `rk-sc-${tag}`, word: `scclaimword${tag}` };
  const { ref: report } = await plantIdeaReport(sub(A), ideaId, mk);
  const claim = async (text: string, conf: number, src: string) => {
    const id = (await sql<{ id: string }>(`SELECT f.id::text AS id FROM public.find_or_create_claim($1, NULL, NULL, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`, [text]))[0].id;
    await sql(`SELECT public.link_claim_to_source($1::uuid, $2::uuid, 'states', 1.0)`, [id, src]);
    await sql(`UPDATE public.claims SET confidence = $2 WHERE id = $1`, [id, conf]);
    return id;
  };
  // one source: two shared claims (0.4, 0.8 -> mean 0.6) and one private-only claim whose confidence is the variable
  const run = async (privConf: number) => {
    const src = (await sql<{ id: string }>(`INSERT INTO public.sources (title, content, content_type) VALUES ($1, $2, 'manual') RETURNING id::text AS id`,
      [`ScSource${rnd()}`, `score source body ${rnd()}`]))[0].id;
    await claim(`The ${mk.word} shared one ${rnd()} held.`, 0.4, src);
    await claim(`The ${mk.word} shared two ${rnd()} held.`, 0.8, src);
    const priv = await claim(`The ${mk.word} private ${rnd()} held.`, privConf, src);
    await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [report, priv]);
    assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.claim_sources WHERE source_id = $1`, [src]))[0].n, 3, "three edges on the source");
    assertEquals((await call("POST", `/workbench/contract/sources/${src}/suppress`, { reason: "score", by: "tester" })).status, 200);
    const read = async (who: Record<string, string>) => {
      const r = await call("GET", `/workbench/contract/references/${src}`, undefined, who);
      assertEquals(r.status, 200, `references status ${r.status}`);
      const t = await call("GET", `/workbench/contract/trail?source_id=${src}&limit=50`, undefined, who);
      assertEquals(t.status, 200, `trail status ${t.status}`);
      const sup = (t.json.entries as any[]).find((e) => e.kind === "suppressed");
      // V7 integration: since rw-hidden-source-reads (V6) a non-admin reads a hidden source's context reduced, so the figure may be ABSENT here;
      // what it may never be is a number that moved with the private claim (checked below); the admin read of the mask is pinned in trail_score_shared_test.ts
      return [r.json.state_detail?.context?.score_at_removal, sup?.context?.score_at_removal];
    };
    return { src, stored: (await sql<{ v: any }>(`SELECT suppression_context -> 'score_at_removal' AS v FROM public.sources WHERE id = $1`, [src]))[0].v,
      seen: { B: await read(B), lane: await read({}), A: await read(A) }, read };
  };
  const lo = await run(0.05), hi = await run(0.95);
  for (const r of [lo, hi]) {
    assert(r.stored.version === "claim-confidence-mean-v2", `the stored label is v2 -> ${r.stored.version === "claim-confidence-mean-v2"}`);
    assert(Math.abs(Number(r.stored.value) - 0.6) < 1e-6, `the stored mean is the two shared claims only (0.6000) -> ${Number(r.stored.value).toFixed(4)}`);
  }
  const vals = (x: Record<string, any[]>) => Object.entries(x).map(([w, a]) => `${w}:${a.map((v) => (v ? Number(v.value).toFixed(4) : "hidden")).join("/")}`).join(" ");
  assert(JSON.stringify(lo.seen) === JSON.stringify(hi.seen), `what B, the lane and A read is the same for private 0.05 and 0.95 -> false (lo ${vals(lo.seen)} | hi ${vals(hi.seen)})`);
  for (const w of ["B", "lane", "A"] as const) {
    for (const x of lo.seen[w]) assert(x === undefined || JSON.stringify(x) === JSON.stringify(lo.stored), `${w} reads the stored shared-only snapshot, or nothing (V6 reduction) -> false (${x ? Number(x.value).toFixed(4) : "hidden"})`);
  }
  // the erase path copies the same value onto the tombstone
  const sev = await call("POST", `/workbench/contract/sources/${lo.src}/sever`, { all: true });
  assertEquals(sev.status, 200, `sever status ${sev.status}`);
  // V7 integration: since rw-cleanup-doors-scope (T7) a sever acts only on the connections the caller may touch, so this caller cannot clear the
  // private-only claim's edge and the erase below would be refused (409) for a reason that is not under test here. The erase COPY is: clear the
  // remaining edges directly and settle the source to unlinked, then erase.
  await sql(`DELETE FROM public.claim_sources WHERE source_id = $1`, [lo.src]);
  await sql(`UPDATE public.sources SET unlinked_at = coalesce(unlinked_at, now()) WHERE id = $1`, [lo.src]);
  const er = await call("POST", `/workbench/contract/sources/${lo.src}/erase`, { reason_type: "debunked", eraser: { kind: "user", user: "t" } });
  assertEquals(er.status, 200, `erase status ${er.status}`);
  // V7 integration: since rw-hidden-source-reads (V6) the removal-time figure is an admin's, so this (non-admin) caller reads no confidence on the erase answer;
  // the copy itself is read from the row, and what the caller was shown must not be a number
  const tomb = (await sql<{ confidence: number | null; score_version: string | null }>(`SELECT confidence, score_version FROM public.source_tombstones WHERE source_id = $1`, [lo.src]))[0];
  assert(Math.abs(Number(tomb.confidence) - 0.6) < 1e-6 && tomb.score_version === "claim-confidence-mean-v2", `the tombstone carries the shared-only mean (0.6000) -> ${Number(tomb.confidence).toFixed(4)} ${tomb.score_version}`);
  assert(er.json.tombstone.confidence == null, `the erase answer shows a non-admin no figure -> ${er.json.tombstone.confidence}`);
  // a row written before the fix (version v1, a mean that counted the private claim): null for B, the lane and A, on both reads
  await sql(`UPDATE public.sources SET suppression_context = jsonb_set(suppression_context, '{score_at_removal}', '{"value":0.4333,"version":"claim-confidence-mean-v1"}'::jsonb) WHERE id = $1`, [hi.src]);
  for (const who of [B, {}, A]) {
    for (const x of await hi.read(who)) assert(x === undefined || (x.value === null && x.version === "claim-confidence-mean-v1"), `a historic score reads null or nothing -> ${x?.value === null} (value ${x?.value})`);
  }
});

t("I16d (rw-trail-score-shared round 2): a pre-fix (v1) tombstone's confidence reaches no reader through the admission gate - not its reason, not the attempt note, not the reopen candidates; the bar is not computable, so admit/refuse is no oracle; a v2 bar still compares", async () => {
  const V1 = "claim-confidence-mean-v1", V2 = "claim-confidence-mean-v2";
  const has = (s: string) => (s.match(/0\.4333\d*/) ?? ["none"])[0];
  // a credibility-erased source whose stored score was written pre-fix (v1, 0.4333); its URL scores high (0.9) in the lab stub.
  // Only numbers and booleans go into assertion messages (the evidence gate redacts quoted text).
  const tomb = async (label: string, version: string) => {
    const url = `https://example.org/tp/${label}/${rnd()}?score=high`;
    const src = (await sql<{ id: string }>(`INSERT INTO public.sources (title, content, content_type, url) VALUES ($1, $2, 'manual', $3) RETURNING id::text AS id`,
      [`I16dSource${rnd()}`, `i16d body ${rnd()}`, url]))[0].id;
    assertEquals((await call("POST", `/workbench/contract/sources/${src}/suppress`, { reason: label, by: "tester" })).status, 200);
    await sql(`UPDATE public.sources SET suppression_context = jsonb_set(suppression_context, '{score_at_removal}', $2::jsonb) WHERE id = $1`,
      [src, JSON.stringify({ value: 0.4333, version })]);
    await call("POST", `/workbench/contract/sources/${src}/sever`, { all: true });
    const er = await call("POST", `/workbench/contract/sources/${src}/erase`, { reason_type: "credibility", eraser: { kind: "user", user: "t" } });
    assertEquals(er.status, 200, `erase ${er.status}`);
    return { url, tid: er.json.tombstone.id as string };
  };
  const v1 = await tomb("i16d-v1", V1);
  const adm = await call("POST", `/workbench/contract/admission`, { url: v1.url, path: "watch", candidate: { content: `revised ${rnd()}` } }, B);
  assertEquals(adm.status, 200, `admission ${adm.status}`);
  assertEquals(has(adm.text), "none", "the admission answer carries no historic number");
  assertEquals(adm.json.outcome, "refused", "a historic bar is not computable: refused, no compare");
  assertEquals(adm.json.admits, false);
  assert(String(adm.json.reason).includes("pre-fix"), "the refusal names the pre-fix score, not a missing confidence");
  for (const [who, h] of [["B", B], ["lane", {}], ["A", A]] as const) {
    const tb = await call("GET", `/workbench/contract/tombstones/${v1.tid}`, undefined, h);
    assertEquals(tb.status, 200, `${who} tombstone ${tb.status}`);
    assertEquals(has(tb.text), "none", `${who}: the tombstone and its attempts carry no historic number`);
    const rc = await call("GET", `/workbench/contract/cleanup/reopen-candidates?limit=500`, undefined, h);
    assertEquals(rc.status, 200, `${who} candidates ${rc.status}`);
    assertEquals(has(rc.text), "none", `${who}: the reopen candidates carry no historic number`);
  }
  // non-vacuous: the same shape with a v2 (shared-only) bar is still compared (0.9 > 0.4333 -> a candidate for the operator)
  const v2 = await tomb("i16d-v2", V2);
  const a2 = await call("POST", `/workbench/contract/admission`, { url: v2.url, path: "watch", candidate: { content: `revised ${rnd()}` } }, B);
  assertEquals(a2.status, 200, `v2 admission ${a2.status}`);
  assertEquals(a2.json.outcome, "candidate", "a v2 bar is compared and clears: a candidate");
});

t("I16e (rw-trail-score-shared review 1): attempts stored BEFORE the fix on a pre-fix (v1) bar tombstone - number, reason and the old yes/no outcome - read masked at read time for B, the lane and A, on the tombstone, the answer that embeds it and the reopen candidates", async () => {
  const has = (s: string) => (s.match(/0\.4333\d*/) ?? ["none"])[0];
  const url = `https://example.org/tp/i16e/${rnd()}?score=high`;
  const src = (await sql<{ id: string }>(`INSERT INTO public.sources (title, content, content_type, url) VALUES ($1, $2, 'manual', $3) RETURNING id::text AS id`,
    [`I16eSource${rnd()}`, `i16e body ${rnd()}`, url]))[0].id;
  assertEquals((await call("POST", `/workbench/contract/sources/${src}/suppress`, { reason: "i16e", by: "tester" })).status, 200);
  await sql(`UPDATE public.sources SET suppression_context = jsonb_set(suppression_context, '{score_at_removal}', '{"value":0.4333,"version":"claim-confidence-mean-v1"}'::jsonb) WHERE id = $1`, [src]);
  await call("POST", `/workbench/contract/sources/${src}/sever`, { all: true });
  const er = await call("POST", `/workbench/contract/sources/${src}/erase`, { reason_type: "credibility", eraser: { kind: "user", user: "t" } });
  assertEquals(er.status, 200, `erase status ${er.status}`);
  const tid = er.json.tombstone.id as string;
  // what the pre-fix admission stored: the raw bar in the note and detail.reason, and the bar's yes/no as the outcome
  const reason = "now 0.9 > 0.4333 at removal and >= floor; user-erased: awaits the operator";
  await sql(`INSERT INTO public.source_tombstone_attempts (tombstone_id, path, outcome, session_id, note, detail) VALUES ($1, 'watch', 'candidate', NULL, $2, $3::jsonb)`,
    [tid, reason, JSON.stringify({ reason, score: { value: 0.9 } })]);
  // a user's own note on the query path is not the bar's and stays
  await sql(`INSERT INTO public.source_tombstone_attempts (tombstone_id, path, outcome, session_id, note) VALUES ($1, 'query', 'note_appended', NULL, 'user note 77')`, [tid]);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.source_tombstone_attempts WHERE tombstone_id = $1 AND note LIKE '%0.4333%'`, [tid]))[0].n, 1, "the planted pre-fix attempt carries the number");
  for (const [who, h] of [["B", B], ["lane", {}], ["A", A]] as const) {
    const tb = await call("GET", `/workbench/contract/tombstones/${tid}`, undefined, h);
    assertEquals(tb.status, 200, `${who} tombstone status ${tb.status}`);
    assertEquals(has(tb.text), "none", `${who}: the tombstone carries no historic number`);
    const att = tb.json.attempts as any[];
    const watch = att.find((a) => a.path === "watch");
    assert(!!watch && watch.outcome === "refused", `${who}: the pre-fix attempt's outcome reads refused, not candidate -> ${!!watch && watch.outcome === "refused"}`);
    assert(att.some((a) => a.path === "query" && a.note === "user note 77"), `${who}: the query-path note is untouched`);
    const rf = await call("GET", `/workbench/contract/references/${src}`, undefined, h);
    assertEquals(has(rf.text), "none", `${who}: the reference carries no historic number`);
    const rc = await call("GET", `/workbench/contract/cleanup/reopen-candidates?limit=500`, undefined, h);
    assertEquals(rc.status, 200, `${who} candidates status ${rc.status}`);
    // not has(rc.text): the list is global and I16d's v2 tombstone (a legitimately compared 0.4333) may be on it; this tombstone must not be
    assert(!((rc.json.candidates ?? []) as any[]).some((c) => c.tombstone?.id === tid || JSON.stringify(c).includes(tid)), `${who}: the pre-fix bar tombstone is no candidate`);
  }
  // the answer that embeds the tombstone (a fresh admission) carries the masked attempts too
  const adm = await call("POST", `/workbench/contract/admission`, { url, path: "watch", candidate: { content: `revised ${rnd()}` } }, B);
  assertEquals(has(adm.text), "none", "the admission answer carries no historic number");
});

t("I16f (rw-trail-score-shared attempt 3, TP6): the pre-fix reopen_attempt TRAIL EVENT of a v1 bar tombstone ({path, outcome}) shows the same outcome whether the old bar said candidate or refused - on /trail?source_id= and the global /trail - for B, the lane, A and the service", async () => {
  const V1 = "claim-confidence-mean-v1";
  const svc = { "x-brain-key": Deno.env.get("DOCS_TEST_SERVICE_KEY") ?? "" };
  const who: [string, Record<string, string>][] = [["B", B], ["lane", {}], ["A", A], ...(svc["x-brain-key"] ? [["svc", svc] as [string, Record<string, string>]] : [])];
  // numbers and booleans only in messages (the evidence gate redacts quoted text)
  const tomb = async (val: number, outcome: string) => {
    const url = `https://example.org/tp/i16f/${rnd()}?score=high`;
    const src = (await sql<{ id: string }>(`INSERT INTO public.sources (title, content, content_type, url) VALUES ($1, $2, 'manual', $3) RETURNING id::text AS id`,
      [`I16fSource${rnd()}`, `i16f body ${rnd()}`, url]))[0].id;
    assertEquals((await call("POST", `/workbench/contract/sources/${src}/suppress`, { reason: "i16f", by: "tester" })).status, 200);
    await sql(`UPDATE public.sources SET suppression_context = jsonb_set(suppression_context, '{score_at_removal}', $2::jsonb) WHERE id = $1`, [src, JSON.stringify({ value: val, version: V1 })]);
    await call("POST", `/workbench/contract/sources/${src}/sever`, { all: true });
    const er = await call("POST", `/workbench/contract/sources/${src}/erase`, { reason_type: "credibility", eraser: { kind: "user", user: "t" } });
    assertEquals(er.status, 200, `erase status ${er.status}`);
    const tid = er.json.tombstone.id as string;
    // what the pre-fix admission wrote besides the attempt row: the trail event {path, outcome} (outcome = the old bar's yes/no)
    await sql(`INSERT INTO public.source_trail_events (source_id, tombstone_id, kind, detail) VALUES ($1, $2, 'reopen_attempt', $3::jsonb)`, [src, tid, JSON.stringify({ path: "watch", outcome })]);
    // and a query-path event (no outcome), which must stay as it is
    await sql(`INSERT INTO public.source_trail_events (source_id, tombstone_id, kind, detail) VALUES ($1, $2, 'reopen_attempt', $3::jsonb)`, [src, tid, JSON.stringify({ path: "query", session_id: null })]);
    return { src, tid };
  };
  const x1 = await tomb(0.2137, "candidate");
  const x2 = await tomb(0.9561, "refused");
  const shape = async (x: { src: string; tid: string }, h: Record<string, string>) => {
    const per = await call("GET", `/workbench/contract/trail?source_id=${x.src}&limit=100`, undefined, h);
    const glob = await call("GET", `/workbench/contract/trail?limit=500`, undefined, h);
    assertEquals([per.status, glob.status], [200, 200], `trail status ${per.status}/${glob.status}`);
    const ev = (r: any) => ((r.json.entries ?? []) as any[]).filter((e) => e.kind === "reopen_attempt" && e.tombstone_id === x.tid)
      .map((e) => JSON.stringify(e.context)).sort();
    return { per: ev(per), glob: ev(glob), perText: per.text, globText: glob.text };
  };
  for (const [name, h] of who) {
    const s1 = await shape(x1, h), s2 = await shape(x2, h);
    assertEquals(s1.per.length, 2, `${name}: per-source trail shows both events -> ${s1.per.length}`);
    assertEquals(s1.glob.length, 2, `${name}: global trail shows both events -> ${s1.glob.length}`);
    assertEquals(JSON.stringify(s1.per), JSON.stringify(s2.per), `${name}: per-source trail shape is the same for the candidate and the refused plant -> false`);
    assertEquals(JSON.stringify(s1.glob), JSON.stringify(s2.glob), `${name}: global trail shape is the same for the candidate and the refused plant -> false`);
    assertEquals(s1.per.some((c) => c.includes("candidate")), false, `${name}: no candidate outcome on the per-source trail`);
    assertEquals(s1.glob.some((c) => c.includes("candidate")), false, `${name}: no candidate outcome on the global trail`);
    assert(s1.per.some((c) => c.includes("refused")), `${name}: the masked outcome reads refused`);
    assert(s1.per.some((c) => !c.includes("outcome") && c.includes("query")), `${name}: the query-path event is untouched`);
    // numbers: the planted v1 values appear nowhere on either read
    for (const txt of [s1.perText, s1.globText, s2.perText, s2.globText]) assertEquals((txt.match(/0\.2137\d*|0\.9561\d*/) ?? ["none"])[0], "none", `${name}: a planted v1 number is on a trail read`);
    // attribution of 0.4333 (TP6 unattributed hits): count on the global trail by entry kind; only a v2 suppression snapshot (I16d) may carry it
    const g = await call("GET", `/workbench/contract/trail?limit=500`, undefined, h);
    const carrying = ((g.json.entries ?? []) as any[]).filter((e) => JSON.stringify(e).includes("0.4333"));
    console.log(`  + I16f ${name}: 0.4333 on the global trail in ${carrying.length} entries, kinds ${[...new Set(carrying.map((e) => `${e.kind}/${e.context?.score_at_removal?.version ?? "-"}`))].join(",")}`);
    assert(carrying.every((e) => e.kind === "suppressed" && e.context?.score_at_removal?.version === "claim-confidence-mean-v2"), `${name}: 0.4333 on the trail only as a v2 snapshot`);
  }
});

t("I17 (rw-report-isolation): a non-idea research report is still a shared source, exactly as before - every user follows its claims to it", async () => {
  const tag = rnd();
  const job = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query, finished_at) VALUES ('done', 'manual', 'shared research', now()) RETURNING id::text AS id`))[0].id;
  const src = (await sql<{ id: string }>(
    `INSERT INTO public.sources (title, content, content_type, research_key) VALUES ($1, $2, 'research_synthesis', $3) RETURNING id::text AS id`,
    [`SharedTitle${tag}`, `SharedReport${tag} body`, `rk-shared-${tag}`]))[0].id;
  const claim = (await sql<{ id: string }>(`SELECT f.id::text AS id FROM public.find_or_create_claim($1, NULL, $2::uuid, 'sourced', NULL, NULL, NULL, '{"claim_kind":"descriptive"}'::jsonb) f`,
    [`The sharedclaimword${tag} result held.`, src]))[0].id;
  await sql(`SELECT public.link_claim_to_source($1::uuid, $2::uuid, 'states', 1.0)`, [claim, FX.active]);
  await sql(`UPDATE public.research_jobs SET result = jsonb_build_object('curator', jsonb_build_object('persist', jsonb_build_object('synthesis_id', $2::text))) WHERE id = $1`, [job, src]);
  for (const h of [A, B, {}]) {
    const c = await call("GET", `/workbench/contract/claims?synthesis_id=${src}`, undefined, h);
    assertEquals(c.status, 200, c.text);
    assertEquals((c.json.claims as any[]).map((x) => [x.id, x.synthesis_id]), [[claim, src]], "the claim points at its shared report");
  }
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.sources WHERE id = $1 AND content_type = 'research_synthesis'`, [src]))[0].n, 1);
});

t("I18 (rw-boundary-ideas round 2): a 'dossier delivered' event (entity idea:<id>:dossier:<source>) reaches its owner only - B never sees it", async () => {
  const id = await captured(sub(A), `dossier note ${rnd()}`);
  const since = (await sql<{ t: string }>(`SELECT (now() - interval '1 second')::text AS t`))[0].t;
  // what the research service's delivery does: the idea's dossier source is set, trg_ideas_notify posts the event
  await sql(`UPDATE public.ideas SET dossier_source_id = $2 WHERE id = $1`, [id, FX.synthesis]);
  const entity = `idea:${id}:dossier:${FX.synthesis}`;
  assertEquals((await sql(`SELECT 1 FROM public.research_notifications WHERE entity = $1`, [entity])).length, 1,
    "the dossier-shaped event exists (non-vacuous: the filter's :dossier: branch is exercised)");
  const read = async (who: Record<string, string>) => {
    const r = await call("GET", `/workbench/contract/notifications?limit=500&since=${encodeURIComponent(since)}`, undefined, who);
    assertEquals(r.status, 200, r.text);
    return r;
  };
  const a = await read(A);
  assert((a.json.notifications as any[]).some((n) => n.entity === entity), "the owner reads the dossier event");
  const b = await read(B);
  assertEquals((b.json.notifications as any[]).filter((n) => String(n.entity ?? "").includes(id)), [], "B reads no event naming A's idea");
  assertEquals([b.text.includes(id), b.text.includes(entity)], [false, false], "A's idea id appears nowhere in B's answer");
  // and the lane (no identity header): the shared default subject reads none of it either
  const lane = await read({});
  assertEquals(lane.text.includes(id), false, "the lane reads no event naming A's idea");
});

// ── rwr-idea-capture-api: POST /workbench/ideas - an idea written down in the workbench ───────────────────────────────
// Each case maps to an acceptance line of the anchor (C1 privacy, C2/C3 the schedule, C4 the owner, C5 the research
// path, C6 the two-identity sweep incl. counts and error bodies). Red before this item: the route does not exist (404).
const capture = (b: unknown, who: Record<string, string> = A) => call("POST", "/workbench/ideas", b, who);
const markerCount = async (m: string) => (await sql<{ n: number }>(
  `SELECT ((SELECT count(*) FROM public.thoughts WHERE content LIKE '%' || $1 || '%' OR metadata::text LIKE '%' || $1 || '%')
         + (SELECT count(*) FROM public.thought_entities WHERE evidence::text LIKE '%' || $1 || '%')
         + (SELECT count(*) FROM public.sources WHERE content LIKE '%' || $1 || '%' OR title LIKE '%' || $1 || '%')
         + (SELECT count(*) FROM public.source_chunks WHERE content LIKE '%' || $1 || '%'))::int AS n`, [m]))[0].n;

t("C1 (acceptance 1): a captured idea is invisible to B, to shared search and to the ops corpus - planted marker", async () => {
  const mk = { title: `CapTitle${rnd()}`, body: `CapBody${rnd()}` };
  const r = await capture({ title: mk.title, summary: `my idea ${mk.body}` });
  assertEquals(r.status, 201, r.text);
  const id = r.json.idea_id as string;
  assertEquals((await sql<{ owner_sub: string }>(`SELECT owner_sub FROM public.ideas WHERE id = $1`, [id]))[0].owner_sub, sub(A));
  // the ops corpus (the shared thought corpus, its entity evidence) and the shared knowledge tables: no marker at all
  for (const m of Object.values(mk)) assertEquals(await markerCount(m), 0, `a shared table carries ${m}`);
  // the app role (the generic MCP lane) finds no thought of it either
  for (const m of Object.values(mk)) {
    assertEquals((await asApp<{ n: number }>(`SELECT count(*)::int AS n FROM public.thoughts WHERE content LIKE '%' || $1 || '%'`, [m]))[0].n, 0);
  }
  // shared search, as B and as A (the search reads shared knowledge only)
  for (const who of [A, B]) {
    for (const m of Object.values(mk)) {
      const s = await call("GET", `/workbench/contract/search?q=${encodeURIComponent(m)}&kinds=page,claim,source`, undefined, who);
      assertEquals(s.status, 200, s.text);
      assert(!JSON.stringify(s.json.results ?? []).includes(m), `search results carry ${m}`);
    }
  }
  // B: not in the ideas list, the idea by id, the bell, the sessions or jobs reads, the rooms
  const reads = ["/workbench/contract/ideas?limit=200", `/workbench/contract/ideas/${id}`, "/workbench/contract/notifications",
    "/workbench/contract/sessions", "/workbench/contract/jobs", "/workbench/jobs", "/workbench/rooms"];
  for (const p of reads) {
    const b = await call("GET", p, undefined, B);
    for (const m of [id, ...Object.values(mk)]) assert(!b.text.includes(m), `B's ${p} carries ${m === id ? "the idea id" : m}`);
  }
  // A reads it back
  const own = await idea(id);
  assertEquals(own.status, 200, own.text);
  assert(own.text.includes(mk.body) && own.text.includes(mk.title));
});

const handbacks = async (id: string) => await sql<{ state: string; purpose: string; owner_sub: string; inlet_revision: number }>(
  `SELECT state, purpose, owner_sub, inlet_revision FROM public.research_handbacks WHERE inlet_kind = 'idea' AND inlet_id = $1`, [id]);

t("C2 (acceptance 2): with no schedule (immediate, the default) research is queued at capture as a private hand-back on revision 1 (slot 580)", async () => {
  const r = await capture({ summary: `immediate ${rnd()}` });
  assertEquals(r.status, 201, r.text);
  assertEquals([r.json.research.mode, r.json.research.queued, r.json.research.next_start], ["immediate", true, null]);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_jobs WHERE refinery_id = $1`, [r.json.idea_id]))[0].n, 0, "no job before the boundary forms the question");
  const hb = await handbacks(r.json.idea_id);
  assertEquals(hb.map((h) => [h.state, h.purpose, h.owner_sub, h.inlet_revision]), [["pending", "idea-research", sub(A), 1]]);
  assertEquals((await sql<{ h: string }>(`SELECT metadata->>'research_handback' AS h FROM public.idea_revisions WHERE idea_id = $1 AND revision = 1`, [r.json.idea_id]))[0].h !== null, true);
});

t("C3 (acceptance 2): a daily schedule holds research until the scheduled time, then the drain queues its hand-back once", async () => {
  const C = { "X-Test-Sub": `ideas-c-${rnd()}` };
  const at = new Date(Date.now() + 3 * 3600_000); // three hours from now, UTC
  const hhmm = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
  const s = await call("PUT", "/workbench/idea-schedule", { mode: "daily", at_time: hhmm, tz: "UTC" }, C);
  assertEquals(s.status, 200, s.text);
  const r = await capture({ summary: `scheduled ${rnd()}` }, C);
  assertEquals(r.status, 201, r.text);
  assertEquals([r.json.research.mode, r.json.research.queued, r.json.research.job_id], ["daily", false, null]);
  assertNotEquals(r.json.research.next_start, null);
  const id = r.json.idea_id as string;
  assertEquals((await handbacks(id)).length, 0, "nothing queued before the scheduled time");
  await sql(`SELECT public.idea_schedule_drain(now())`);
  assertEquals((await handbacks(id)).length, 0, "a drain before the time queues nothing");
  await sql(`SELECT public.idea_schedule_drain($1::timestamptz + interval '1 minute')`, [r.json.research.next_start]);
  assertEquals((await handbacks(id)).length, 1, "the drain after the time queues it");
  await sql(`SELECT public.idea_schedule_drain($1::timestamptz + interval '2 minutes')`, [r.json.research.next_start]);
  assertEquals((await handbacks(id)).length, 1, "once");
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_jobs WHERE refinery_id = $1`, [id]))[0].n, 0, "still no job: the boundary forms it");
});

t("C4 (acceptance 3): the idea is created only for the calling identity; a body naming another owner is refused and writes nothing", async () => {
  const mk = `OwnerProbe${rnd()}`;
  const before = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.ideas`))[0].n;
  for (const f of ["owner_sub", "owner", "sub", "user", "actor_sub", "subject_sub"]) {
    const r = await capture({ summary: `${mk} ${f}`, [f]: sub(B) });
    assertEquals(r.status, 400, `${f}: ${r.text}`);
  }
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.ideas`))[0].n, before, "no idea was written");
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.ideas WHERE summary LIKE '%' || $1 || '%'`, [mk]))[0].n, 0);
  // the identity comes from the seam (the lab's header), never the body: A's call is A's idea, B's call is B's
  const ra = await capture({ summary: `${mk} A` }), rb = await capture({ summary: `${mk} B` }, B);
  const owners = await sql<{ id: string; owner_sub: string; actor_sub: string }>(
    `SELECT id::text AS id, owner_sub, actor_sub FROM public.ideas WHERE id = ANY($1::uuid[])`, [[ra.json.idea_id, rb.json.idea_id]]);
  assertEquals(new Map(owners.map((o) => [o.id, [o.owner_sub, o.actor_sub]])), new Map([[ra.json.idea_id, [sub(A), sub(A)]], [rb.json.idea_id, [sub(B), sub(B)]]]));
});

t("C5 (acceptance 4): its research goes through the one idea hand-back path (PD0b), exactly as capture_idea's - no job, no corpus thought", async () => {
  const text = `queue path ${rnd()}`;
  const viaRoute = await capture({ title: "Same", summary: text });
  assertEquals(viaRoute.status, 201, viaRoute.text);
  const viaMcp = await captured(sub(A), "Same", text);
  const shape = async (id: string) => ({
    hb: (await handbacks(id)).map((h) => [h.state, h.purpose, h.owner_sub, h.inlet_revision]),
    jobs: (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_jobs WHERE refinery_id = $1`, [id]))[0].n,
  });
  const a = await shape(viaRoute.json.idea_id), b = await shape(viaMcp);
  assertEquals(a, b, "the same hand-back, the same (zero) jobs");
  assertEquals(a.hb.length, 1);
  assertEquals(await markerCount(text), 0);
});

t("C6 (acceptance 5, two identities): B never learns of A's captured idea - lists, counts, nested fields, and a refusal identical to a missing row", async () => {
  const listB = async () => await call("GET", "/workbench/contract/ideas?limit=200", undefined, B);
  const before = await listB();
  assertEquals(before.status, 200, before.text);
  const mk = `TwoId${rnd()}`;
  const r = await capture({ title: `T ${mk}`, summary: `S ${mk}` });
  assertEquals(r.status, 201, r.text);
  const id = r.json.idea_id as string;
  const after = await listB();
  assertEquals(after.json.ideas.length, before.json.ideas.length, "B's count does not move");
  assertEquals(after.text, before.text, "B's list is byte-identical");
  const missing = crypto.randomUUID();
  for (const [m, p, b] of [
    ["GET", "/workbench/contract/ideas/{}", undefined],
    ["POST", "/workbench/ideas/{}/edit", { summary: "B was here" }],
    ["POST", "/workbench/ideas/{}/research-now", {}],
    ["PUT", "/workbench/ideas/{}/draft", { text: "B was here" }],
    ["POST", "/workbench/idea-schedule/research-now/{}", {}],
    ["POST", "/workbench/ideas/{}/archive", {}],
    ["POST", "/workbench/ideas/{}/reopen", {}],
  ] as const) {
    const real = await call(m, p.replace("{}", id), b, B), none = await call(m, p.replace("{}", missing), b, B);
    assertEquals([real.status, real.text], [none.status, none.text.replaceAll(missing, id)], `${m} ${p}: A's idea reads like a missing one`);
    assert(!real.text.includes(mk));
  }
  // B's own capture answer carries nothing of A's
  const rb = await capture({ summary: `B's own ${rnd()}` }, B);
  assertEquals(rb.status, 201, rb.text);
  assert(!rb.text.includes(id) && !rb.text.includes(mk));
  assertEquals((await ideaRow(id)).current_revision, 1, "B's attempts changed nothing");
});

// ── rw-held-owner-scope (operator 2026-11-23): a held source is PRIVATE to its owner until admitted ────────
// Two real identities (the lab's X-Test-Sub seam), a real database. A holds a source whose title, url and text
// carry unique tokens; B, signed in as another user, gets exactly the answer a missing id gets on every route that
// takes a held id (same status, same body, same error text), and nothing B receives anywhere carries A's tokens.
// The owner's own reads still work, and B adding A's URL never touches A's row.
const D = "/workbench/documents";
const uid = rnd;
t("rw-held-owner-scope: another user's held source answers exactly like a missing one on every route; the owner's reads still work", async () => {
  const tok = () => uid().replace(/-/g, "");
  const urlTok = `UrlTok${tok()}`;
  const T = { title: `HeldTitleTok${tok()}`, url: `https://example.org/heldurl/${urlTok}`, body: `HeldBodyTok${tok()}` };
  const content = `${T.body} first sentence of A's private held text. Second sentence stays private too.`;
  const A = { "X-Test-Sub": `held-a-${uid()}` };
  const Bh = { "X-Test-Sub": `held-b-${uid()}` };
  const mk = async (h: Record<string, string>, title: string) => {
    const made = await call("POST", D, { title, body: "", idea: `held scope idea ${uid()}` }, h);
    assertEquals(made.status, 201, made.text);
    const st = await call("POST", `${D}/refinery/start`, { path: made.json.path }, h);
    assertEquals(st.status, 200, st.text);
    return { path: made.json.path as string, rid: st.json.refinery_id as string };
  };
  const a = await mk(A, `Held A ${uid()}`);
  const b = await mk(Bh, `Held B ${uid()}`);
  const addA = await call("POST", `${D}/user-sources`, { path: a.path, title: T.title, url: T.url, content }, A);
  assertEquals(addA.status, 201, addA.text);
  const hid = addA.json.source.source_id as string;
  const addB = await call("POST", `${D}/user-sources`, { path: b.path, title: `B own held ${uid()}`, content: "B's own held text to cite." }, Bh);
  assertEquals(addB.status, 201, addB.text);
  const bOwn = addB.json.source.source_id as string;
  const heldRow = async () => (await sql(
    `SELECT id::text AS id, refinery_id::text AS refinery_id, url, title, content, content_hash, revision, updated_at::text AS updated_at,
            (SELECT count(*)::int FROM public.held_source_chunks c WHERE c.held_source_id = h.id) AS chunks
       FROM public.held_sources h WHERE h.id = $1`, [hid],
  ))[0];
  const aBefore = JSON.stringify(await heldRow());

  const seen: string[] = []; // every response B gets, searched for A's tokens
  const hasTok = (s: string) => [T.title, urlTok, T.body].some((x) => s.includes(x));
  const miss = crypto.randomUUID();
  const norm = (s: string, id: string) => s.split(id).join("<ID>");
  // B asks about `id` and about a missing id: the status and the body must be the same, character for character
  // (the id the caller sent is the only thing allowed to differ)
  const asMissing = async (label: string, run: (id: string) => Promise<{ status: number; text: string }>) => {
    const real = await run(hid), none = await run(miss);
    seen.push(real.text);
    assertEquals(real.status, none.status, `${label}: status of a foreign held id vs a missing one: ${real.text}`);
    assertEquals(norm(real.text, hid), norm(none.text, miss), `${label}: body of a foreign held id vs a missing one`);
    assert(!hasTok(real.text), `${label}: carries A's text: ${real.text}`);
  };
  const C = "/workbench/contract";
  const sel = { quote: { exact: T.body, prefix: "", suffix: " first sentence" }, position: { start: 0, end: T.body.length } };
  await asMissing("GET /references/{id}", (id) => call("GET", `${C}/references/${id}`, undefined, Bh));
  await asMissing("GET /chunks/{id}:0/context", (id) => call("GET", `${C}/chunks/${id}:0/context?window=3`, undefined, Bh));
  await asMissing("GET /sources/{id}/quality", (id) => call("GET", `${C}/sources/${id}/quality`, undefined, Bh));
  await asMissing("GET /sources/{id}/dependence", (id) => call("GET", `${C}/sources/${id}/dependence`, undefined, Bh));
  await asMissing("POST /diff-check (bare pin)", (id) => call("POST", `${C}/diff-check`, { references: [{ source_id: id, revision: 1, chunk_idx: 0 }] }, Bh));
  await asMissing("POST /contract/references (a reference to the held id)", (id) =>
    call("POST", `${C}/references`, { source_id: id, provenance: "user", selectors: sel, holder: { kind: "user_document", ref: b.path } }, Bh));
  await asMissing("POST /documents/references (whole source: the quote would come from A's text)", (id) =>
    call("POST", `${D}/references`, { path: b.path, source_id: id, exact: "", form: "chip" }, Bh));
  await asMissing("POST /documents/references (a quote: the substring oracle)", (id) =>
    call("POST", `${D}/references`, { path: b.path, source_id: id, exact: T.body, form: "added" }, Bh));
  await asMissing("GET /documents/user-sources/{id}/locate", (id) => call("GET", `${D}/user-sources/${id}/locate`, undefined, Bh));
  await asMissing("POST /documents/user-sources/{id}/replace (a foreign id is never refetched or rewritten)", (id) =>
    call("POST", `${D}/user-sources/${id}/replace`, { path: b.path, content: "B overwrites A" }, Bh));
  await asMissing("DELETE /documents/user-sources/{id}", (id) =>
    call("DELETE", `${D}/user-sources/${id}?refinery_id=${b.rid}`, undefined, Bh));
  // the jobs list: A's held source is not in B's list (id, title and tokens absent); B's own is
  const jobs = await call("GET", `${C}/jobs?kinds=held&limit=500`, undefined, Bh);
  seen.push(jobs.text);
  assertEquals(jobs.status, 200, jobs.text);
  assert(!jobs.json.jobs.some((j: any) => j.id === hid), "B's held list names A's held source");
  assert(jobs.json.jobs.some((j: any) => j.id === bOwn), "B's held list still names B's own");
  assert(!hasTok(jobs.text) && !jobs.text.includes(hid), "B's held list carries A's id or text");
  // a document of B's that LINKS A's held id places no reference record (a link to nothing stays a live link)
  const cur = await call("GET", `${D}/file?path=${encodeURIComponent(b.path)}`, undefined, Bh);
  const linked = await call("PUT", `${D}/file?path=${encodeURIComponent(b.path)}`,
    { content: `${cur.json.content}\nLinks to [[source:${hid}|a private source]].\n`, if_match: cur.json.hash }, Bh);
  assertEquals(linked.status, 200, linked.text);
  assertEquals((await sql(`SELECT 1 FROM public.reference_records WHERE source_id = $1`, [hid])).length, 0, "a reference record points at A's held source");
  // a record that predates this fix (planted: B's document holds a record pointing at A's held id) shows nothing of A's
  const rec = (await sql<{ id: string }>(
    `INSERT INTO public.reference_records (source_id, scope, selectors, provenance, pinned_revision, chunk_idx, created_by)
     VALUES ($1, 'source', '{"quote":{"exact":"x","prefix":"","suffix":""},"position":{"start":0,"end":1}}'::jsonb, 'user', 1, 0, 'planted') RETURNING id::text AS id`, [hid],
  ))[0].id;
  await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number)
             VALUES ('user_document', $1, $2, $3, 'added', 0, 1)`, [b.path, rec, hid]);
  try {
    const viaRec = await call("GET", `${C}/references/${rec}`, undefined, Bh);
    seen.push(viaRec.text);
    assert(!hasTok(viaRec.text), `a record pointing at A's held id shows A's text: ${viaRec.text}`);
    assertEquals(viaRec.json.held ?? null, null, `a record pointing at A's held id carries a held block: ${viaRec.text}`);
    const diffRec = await call("POST", `${C}/diff-check`, { references: [{ reference_id: rec }] }, Bh);
    seen.push(diffRec.text);
    assertEquals(diffRec.json.results?.[0]?.lifecycle ?? null, null, `diff-check of that record names A's source state: ${diffRec.text}`);
    const panel = await call("GET", `${D}/references?path=${encodeURIComponent(b.path)}`, undefined, Bh);
    seen.push(panel.text);
    assertEquals(panel.status, 200, panel.text);
    assert(!hasTok(panel.text), `the references list titles B's reference with A's title: ${panel.text}`);
  } finally {
    await sql(`DELETE FROM public.reference_holders WHERE reference_id = $1`, [rec]);
    await sql(`DELETE FROM public.reference_records WHERE id = $1`, [rec]);
  }

  // dedupe: B adds A's URL: B gets a held row of B's own and A's row is untouched, byte for byte
  // (B sent A's URL itself, so B's own row naturally carries it: this response is not searched for A's tokens)
  const dup = await call("POST", `${D}/user-sources`, { path: b.path, title: `B's own take ${uid()}`, url: T.url, content: "B's different content for the same link" }, Bh);
  assertEquals(dup.status, 201, dup.text);
  assertNotEquals(dup.json.source.source_id, hid, "B was handed A's held id");
  assert(!dup.json.deduped, "B's add was deduped onto A's row");
  assertEquals(JSON.stringify(await heldRow()), aBefore, "A's held row changed after B added A's URL with other content");
  assertEquals((await sql<{ r: string }>(`SELECT refinery_id::text AS r FROM public.held_sources WHERE id = $1`, [dup.json.source.source_id]))[0].r, b.rid, "the new row belongs to B's refinery");
  // B adds the very same content under the same URL: still a row of B's own, A's untouched
  const same = await call("POST", `${D}/user-sources`, { path: b.path, title: T.title, url: T.url, content }, Bh);
  assertEquals(same.status, 201, same.text);
  assertNotEquals(same.json.source.source_id, hid, "B was handed A's held id for identical content");
  assertEquals(JSON.stringify(await heldRow()), aBefore, "A's held row changed after B added identical content");

  // nothing B received on the routes above carries A's title, url or text
  for (const s of seen) assert(!hasTok(s), `a response to B carries A's tokens: ${s.slice(0, 300)}`);

  // the owner: A's own reads, citations and re-add still work
  const ownRef = await call("GET", `${C}/references/${hid}`, undefined, A);
  assertEquals(ownRef.status, 200, ownRef.text);
  assertEquals(ownRef.json.held.title, T.title);
  assertEquals(ownRef.json.held.url, T.url);
  assert(ownRef.json.held.excerpt.includes(T.body), "the owner reads the excerpt");
  assertEquals(ownRef.json.held.refinery_id, a.rid, "the owner reads which idea holds it");
  const ownChunk = await call("GET", `${C}/chunks/${hid}:0/context`, undefined, A);
  assertEquals(ownChunk.status, 200, ownChunk.text);
  assert(ownChunk.json.chunks.some((c: any) => c.content.includes(T.body)), "the owner reads the chunk text");
  assertEquals((await call("GET", `${C}/sources/${hid}/quality`, undefined, A)).status, 200);
  const ownDep = await call("GET", `${C}/sources/${hid}/dependence`, undefined, A);
  assertEquals([ownDep.status, ownDep.json.lifecycle], [200, "held"]);
  const ownDiff = await call("POST", `${C}/diff-check`, { references: [{ source_id: hid, revision: 1, chunk_idx: 0 }] }, A);
  assertEquals(ownDiff.json.results[0].lifecycle, "held", ownDiff.text);
  const ownJobs = await call("GET", `${C}/jobs?kinds=held&limit=500`, undefined, A);
  assert(ownJobs.json.jobs.some((j: any) => j.id === hid && j.detail.title === T.title), "the owner's held list names the source and its title");
  const cite = await call("POST", `${D}/references`, { path: a.path, source_id: hid, exact: "", form: "chip" }, A);
  assertEquals(cite.status, 201, cite.text);
  const ownPanel = await call("GET", `${D}/references?path=${encodeURIComponent(a.path)}`, undefined, A);
  assert(ownPanel.json.references.some((r: any) => r.source_id === hid && r.title === T.title), "the owner's panel titles it");
  const again = await call("POST", `${D}/user-sources`, { path: a.path, title: T.title, url: T.url, content }, A);
  assertEquals(again.status, 201, again.text);
  assertEquals(again.json.source.source_id, hid, "the owner adding the same link again reuses the owner's own row");
  assert(again.json.deduped, "an own re-add is still deduped");
});

// ── rw-held-owner-scope round 2 (tester F1/F2): a reference RECORD that targets another user's held source ──
// The record carries the source id and a quote of the held text, so it is part of the held source: for any
// other user it is a MISSING record on every path (read, diff-check, re-pin), whether the owner placed it through
// the routes (a) or it predates the fix and was written straight into the table (b). The owner reads it as before (c).
t("rw-held-owner-scope round 2: a reference record on another user's held source answers exactly like a missing record", async () => {
  const tok = () => uid().replace(/-/g, "");
  const body = `RecHeldTok${tok()}`;
  const content = `${body} is the first private sentence of A's held text. A second private sentence.`;
  const A = { "X-Test-Sub": `rec-a-${uid()}` };
  const Bh = { "X-Test-Sub": `rec-b-${uid()}` };
  const mk = async (h: Record<string, string>, title: string) => {
    const made = await call("POST", D, { title, body: "", idea: `rec scope idea ${uid()}` }, h);
    assertEquals(made.status, 201, made.text);
    const st = await call("POST", `${D}/refinery/start`, { path: made.json.path }, h);
    assertEquals(st.status, 200, st.text);
    return { path: made.json.path as string, rid: st.json.refinery_id as string };
  };
  const a = await mk(A, `Rec A ${uid()}`);
  const b = await mk(Bh, `Rec B ${uid()}`);
  const add = await call("POST", `${D}/user-sources`, { path: a.path, title: `RecHeldTitle${tok()}`, content }, A);
  assertEquals(add.status, 201, add.text);
  const hid = add.json.source.source_id as string;
  const C = "/workbench/contract";
  const reads = (id: string) => [
    ["GET /references/{id}", () => call("GET", `${C}/references/${id}`, undefined, Bh)],
    ["POST /diff-check {reference_id}", () => call("POST", `${C}/diff-check`, { references: [{ reference_id: id }] }, Bh)],
    ["POST /documents/references/{id}/repin", () => call("POST", `${D}/references/${id}/repin?path=${encodeURIComponent(b.path)}`, undefined, Bh)],
  ] as [string, () => Promise<{ status: number; text: string }>][];
  const norm = (s: string, id: string) => s.split(id).join("<ID>");
  const sameAsMissing = async (what: string, id: string) => {
    const miss = crypto.randomUUID();
    const real = reads(id), none = reads(miss);
    for (let i = 0; i < real.length; i++) {
      const [label, run] = real[i];
      const x = await run(), y = await none[i][1]();
      assertEquals(x.status, y.status, `${what} ${label}: status ${x.status} vs a missing record's ${y.status}: ${x.text}`);
      assertEquals(norm(x.text, id), norm(y.text, miss), `${what} ${label}: body differs from a missing record's`);
      assert(!x.text.includes(body) && !x.text.includes(hid), `${what} ${label}: carries A's text or held id: ${x.text}`);
    }
  };
  // (a) A cites A's own held source: a real record R
  const cite = await call("POST", `${D}/references`, { path: a.path, source_id: hid, exact: body, form: "chip" }, A);
  assertEquals(cite.status, 201, cite.text);
  const R = cite.json.record.id as string;
  assertEquals((await sql<{ e: string }>(`SELECT selectors #>> '{quote,exact}' AS e FROM public.reference_records WHERE id = $1`, [R]))[0].e, body, "the record carries A's quote");
  await sameAsMissing("(a) A's real record,", R);
  // (b) a record that predates the fix: B's own document, A's held id, A's text in the selectors
  const legacy = (await sql<{ id: string }>(
    `INSERT INTO public.reference_records (source_id, scope, selectors, provenance, pinned_revision, chunk_idx, created_by)
     VALUES ($1, 'span', $2::jsonb, 'user', 1, 0, 'legacy') RETURNING id::text AS id`,
    [hid, JSON.stringify({ quote: { exact: body, prefix: "", suffix: " is the first" }, position: { start: 0, end: body.length } })],
  ))[0].id;
  await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number)
             VALUES ('user_document', $1, $2, $3, 'added', 0, 1)`, [b.path, legacy, hid]);
  try {
    await sameAsMissing("(b) a legacy record in B's document,", legacy);
    const panel = await call("GET", `${D}/references?path=${encodeURIComponent(b.path)}`, undefined, Bh);
    assertEquals(panel.status, 200, panel.text);
    assert(!panel.text.includes(body), `B's panel carries A's text: ${panel.text}`);
  } finally {
    await sql(`DELETE FROM public.reference_holders WHERE reference_id = $1`, [legacy]);
    await sql(`DELETE FROM public.reference_records WHERE id = $1`, [legacy]);
  }
  // a chip of A's record pasted into B's document is not held there (the record is missing for B)
  const cur = await call("GET", `${D}/file?path=${encodeURIComponent(b.path)}`, undefined, Bh);
  const pasted = await call("PUT", `${D}/file?path=${encodeURIComponent(b.path)}`,
    { content: `${cur.json.content}\n[@ref:${R}]\n`, if_match: cur.json.hash }, Bh);
  assert(pasted.status === 200 || pasted.status === 400 || pasted.status === 409, pasted.text);
  assertEquals((await sql(`SELECT 1 FROM public.reference_holders WHERE reference_id = $1 AND holder_ref = $2`, [R, b.path])).length, 0, "B's document came to hold A's record");
  // (c) the owner reads R as before
  const own = await call("GET", `${C}/references/${R}`, undefined, A);
  assertEquals(own.status, 200, own.text);
  assertEquals(own.json.record.source_id, hid);
  assertEquals(own.json.record.selectors.quote.exact, body);
  assertEquals(own.json.held.refinery_id, a.rid);
  const ownDiff = await call("POST", `${C}/diff-check`, { references: [{ reference_id: R }] }, A);
  assertEquals([ownDiff.status, ownDiff.json.results[0].lifecycle], [200, "held"], ownDiff.text);
});

// -- rwr-idea-archive-api: archive / reopen an idea by its own id ------------------------------------------------
const archivedFrom = async (id: string) =>
  (await sql<{ a: Date | null; f: string | null }>(`SELECT archived_at AS a, archived_from AS f FROM public.refinery_state WHERE refinery_id = $1`, [id]))[0];

t("AR1: a captured (doc-less) idea archives and reopens exactly as it was; its wording, revisions and runs are untouched", async () => {
  const id = await captured(sub(A), `ar1 ${rnd()}`);
  await sql(`UPDATE public.ideas SET status = 'dirty' WHERE id = $1`, [id]);
  const revs = async () => JSON.stringify(await sql(`SELECT revision, summary, research_job_id FROM public.idea_revisions WHERE idea_id = $1 ORDER BY revision`, [id]));
  const rev0 = await revs();
  const row0 = await ideaRow(id);
  const ar = await call("POST", `/workbench/ideas/${id}/archive`, {});
  assertEquals([ar.status, ar.json], [200, { idea_id: id, status: "archived", archived: true }], ar.text);
  assertEquals((await ideaRow(id)).status, "archived");
  assertEquals((await archivedFrom(id))?.f, "dirty", "archived_from remembers the state");
  assertEquals((await call("POST", `/workbench/ideas/${id}/archive`, {})).status, 409, "archive of an archived idea");
  assertEquals((await call("POST", `/workbench/ideas/${id}/edit`, { summary: "x" })).status, 409, "an archived idea takes no edit");
  const re = await call("POST", `/workbench/ideas/${id}/reopen`, {});
  assertEquals([re.status, re.json], [200, { idea_id: id, status: "dirty", archived: false }], re.text);
  const row1 = await ideaRow(id);
  assertEquals([row1.status, row1.title, row1.summary, row1.current_revision], [row0.status, row0.title, row0.summary, row0.current_revision]);
  assertEquals(await revs(), rev0);
  assertEquals((await archivedFrom(id))?.a, null);
  assertEquals((await call("POST", `/workbench/ideas/${id}/reopen`, {})).status, 409, "reopen of an open idea");
});

t("AR2: a document-tethered idea archives by id the same way the document route does, and the document route sees it", async () => {
  const { path, id } = await docRefinery(A, `ar2 ${rnd()}`);
  const before = (await ideaRow(id)).status;
  assertEquals((await call("POST", `/workbench/ideas/${id}/archive`, {})).status, 200);
  assertEquals((await call("POST", "/workbench/documents/refinery/archive", { path })).json.archived, true, "the document route agrees");
  assertEquals((await call("POST", `/workbench/ideas/${id}/reopen`, {})).status, 200);
  assertEquals((await ideaRow(id)).status, before);
});

// -- rw-idea-reopen-trail: a reopen leaves ONE owner-scoped trail line (kind 'reopened', subject = the idea id, no text) ------
const trailRows = (owner: string) => sql<Record<string, any>>(`SELECT * FROM public.user_document_trail WHERE owner_sub = $1 ORDER BY id`, [owner]);
const rowJson = (r: unknown) => JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v)); // the id is a BIGINT
const reopenedFor = async (owner: string, id: string) => (await trailRows(owner)).filter((r) => r.kind === "reopened" && r.idea_id === id);

t("RT1: POST /ideas/{id}/reopen writes one line for the caller (actor = the caller, no idea text); a refused reopen writes none", async () => {
  const MARK = `PLANTEDMARK${rnd()}`;
  const id = await captured(sub(A), `${MARK} title`, `${MARK} statement`);
  assertEquals((await call("POST", `/workbench/ideas/${id}/reopen`, {})).status, 409, "not archived");
  assertEquals((await reopenedFor(sub(A), id)).length, 0, "a 409 writes no line");
  assertEquals((await call("POST", `/workbench/ideas/${id}/archive`, {})).status, 200);
  assertEquals((await reopenedFor(sub(A), id)).length, 0, "archive writes no reopened line");
  // B: the same 404 as a missing idea, and no line anywhere
  const missing = await call("POST", `/workbench/ideas/${crypto.randomUUID()}/reopen`, {}, B);
  const foreign = await call("POST", `/workbench/ideas/${id}/reopen`, {}, B);
  assertEquals([foreign.status, foreign.text], [missing.status, missing.text], "B reopening A's idea answers like a missing idea");
  assertEquals(foreign.status, 404);
  assertEquals((await reopenedFor(sub(A), id)).length + (await reopenedFor(sub(B), id)).length, 0, "no line in either trail");
  assertEquals((await ideaRow(id)).status, "archived", "A's idea stays archived");
  // A reopens: exactly one line
  const ok = await call("POST", `/workbench/ideas/${id}/reopen`, {});
  assertEquals(ok.status, 200, ok.text);
  const lines = await reopenedFor(sub(A), id);
  assertEquals(lines.length, 1);
  assertEquals([lines[0].owner_sub, lines[0].actor_sub, lines[0].path, lines[0].document_id, lines[0].trashed_at], [sub(A), sub(A), null, null, null]);
  assertEquals((await reopenedFor(sub(B), id)).length, 0);
  assert(!rowJson(lines[0]).includes(MARK) && !ok.text.includes(MARK), "the planted marker is in neither the trail row nor the response");
  assertEquals((await call("POST", `/workbench/ideas/${id}/reopen`, {})).status, 409, "a second reopen is refused");
  assertEquals((await reopenedFor(sub(A), id)).length, 1, "and writes no second line");
  // the read: A sees the line (no marker), B's trail never shows A's lines
  const ta = await call("GET", "/workbench/documents/trail?limit=500", undefined, A);
  assertEquals(ta.status, 200, ta.text);
  assert(ta.json.lines.some((l: any) => l.kind === "reopened" && l.idea_id === id && l.path === null), "A's trail shows it");
  assert(!ta.text.includes(MARK), "the trail response carries no idea text");
  const tb = await call("GET", "/workbench/documents/trail?limit=500", undefined, B);
  assert(!tb.text.includes(id), "B's trail never shows A's line");
});

t("RT2: the refinery open writes one line when it reopens an archived refinery, none otherwise, none for another user", async () => {
  const MARK = `PLANTEDMARK${rnd()}`;
  const { path, id } = await docRefinery(A, `${MARK} rt2`);
  assertEquals((await call("POST", "/workbench/documents/refinery/open", { path })).json.reopened, false);
  assertEquals((await reopenedFor(sub(A), id)).length, 0, "opening an open refinery writes no line");
  assertEquals((await call("POST", "/workbench/documents/refinery/archive", { path })).json.archived, true);
  const foreign = await call("POST", "/workbench/documents/refinery/open", { path }, B);
  assert(foreign.status === 404, `B: ${foreign.status} ${foreign.text}`);
  assertEquals((await reopenedFor(sub(A), id)).length + (await reopenedFor(sub(B), id)).length, 0, "B's refused open writes no line");
  const o = await call("POST", "/workbench/documents/refinery/open", { path });
  assertEquals([o.status, o.json.reopened], [200, true], o.text);
  const lines = await reopenedFor(sub(A), id);
  assertEquals(lines.length, 1);
  assertEquals([lines[0].actor_sub, lines[0].path], [sub(A), null]);
  assert(!rowJson(lines[0]).includes(MARK) && !o.text.includes(MARK), "no idea text in the row or the response");
  assertEquals((await call("POST", "/workbench/documents/refinery/open", { path })).json.reopened, false);
  assertEquals((await reopenedFor(sub(A), id)).length, 1, "a second open writes no second line");
});

t("RT4 (race, fix round 1): two concurrent refinery opens of an archived refinery write exactly one line; one answers reopened:true", async () => {
  const bad: string[] = [];
  for (let i = 0; i < 5; i++) {
    const { path, id } = await docRefinery(A, `rt4 ${rnd()}`);
    assertEquals((await call("POST", "/workbench/documents/refinery/archive", { path })).json.archived, true);
    const rs = await Promise.all([call("POST", "/workbench/documents/refinery/open", { path }), call("POST", "/workbench/documents/refinery/open", { path })]);
    const n = (await reopenedFor(sub(A), id)).length;
    const won = rs.filter((r) => r.status === 200 && r.json.reopened === true).length;
    if (n !== 1 || won !== 1 || rs.some((r) => r.status !== 200)) bad.push(`round ${i}: ${n} lines, ${rs.map((r) => `${r.status}/${r.json.reopened}`).join(" ")}`);
  }
  assertEquals(bad, []);
});

t("RT5 (race, fix round 1): POST /ideas/{id}/reopen racing a refinery open writes exactly one line, and the loser says so", async () => {
  const bad: string[] = [];
  for (let i = 0; i < 5; i++) {
    const { path, id } = await docRefinery(A, `rt5 ${rnd()}`);
    assertEquals((await call("POST", "/workbench/documents/refinery/archive", { path })).json.archived, true);
    const [byId, open] = await Promise.all([call("POST", `/workbench/ideas/${id}/reopen`, {}), call("POST", "/workbench/documents/refinery/open", { path })]);
    const n = (await reopenedFor(sub(A), id)).length;
    const byIdWon = byId.status === 200, openWon = open.status === 200 && open.json.reopened === true;
    if (n !== 1 || byIdWon === openWon || (!byIdWon && byId.status !== 409) || open.status !== 200) {
      bad.push(`round ${i}: ${n} lines, idea ${byId.status}, open ${open.status}/${open.json.reopened}`);
    }
  }
  assertEquals(bad, []);
});

t("RT3: the table refuses a malformed reopened line (a path, a document id, no idea id) and a removal line with an idea id", async () => {
  const bad = async (text: string, args: unknown[]) => {
    try { await sql(text, args); return ""; } catch (e) { return String((e as { fields?: { code?: string } }).fields?.code ?? e); }
  };
  const ins = `INSERT INTO public.user_document_trail (owner_sub, actor_sub, kind, idea_id, path, document_id) VALUES ($1, $1, $2, $3, $4, $5)`;
  assertEquals(await bad(ins, ["rt3", "reopened", crypto.randomUUID(), "documents/x/y.md", null]), "23514", "reopened with a path");
  assertEquals(await bad(ins, ["rt3", "reopened", crypto.randomUUID(), null, crypto.randomUUID()]), "23514", "reopened with a document id");
  assertEquals(await bad(ins, ["rt3", "reopened", null, null, null]), "23514", "reopened with no idea id");
  assertEquals(await bad(ins, ["rt3", "restored", crypto.randomUUID(), "documents/x/y.md", null]), "23514", "a put-back line with an idea id");
  assertEquals(await bad(ins, ["rt3", "restored", null, null, null]), "23514", "a put-back line with no path");
  assertEquals((await trailRows("rt3")).length, 0);
});

t("AR3: scheduled research stops while the idea is archived; a reopened idea can be researched again", async () => {
  const C = { "X-Test-Sub": `ideas-ar-${rnd()}` };
  const at = new Date(Date.now() + 3 * 3600_000);
  const hhmm = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
  assertEquals((await call("PUT", "/workbench/idea-schedule", { mode: "daily", at_time: hhmm, tz: "UTC" }, C)).status, 200);
  const r = await call("POST", "/workbench/ideas", { summary: `ar3 ${rnd()}` }, C);
  assertEquals(r.status, 201, r.text);
  const id = r.json.idea_id as string;
  assertEquals((await call("POST", `/workbench/ideas/${id}/archive`, {}, C)).status, 200);
  await sql(`SELECT public.idea_schedule_drain($1::timestamptz + interval '1 minute')`, [r.json.research.next_start]);
  assertEquals((await handbacks(id)).length, 0, "an archived idea is not queued by the scheduled drain");
  assertEquals((await call("POST", `/workbench/ideas/${id}/research-now`, {}, C)).status, 409, "nor by research now");
  assertEquals((await call("POST", `/workbench/ideas/${id}/reopen`, {}, C)).status, 200);
  assertEquals((await call("POST", `/workbench/ideas/${id}/research-now`, {}, C)).status, 202, "reopened: research now works again");
});

t("AR4 (two identities): B's archive and reopen of A's idea answer like a missing idea and change nothing", async () => {
  const id = await captured(sub(A), `ar4 ${rnd()}`);
  assertEquals((await call("POST", `/workbench/ideas/${id}/archive`, {})).status, 200);
  const snap = async () => JSON.stringify([await ideaRow(id), await archivedFrom(id)]);
  const before = await snap();
  const missing = crypto.randomUUID();
  for (const verb of ["archive", "reopen"]) {
    const real = await call("POST", `/workbench/ideas/${id}/${verb}`, {}, B), none = await call("POST", `/workbench/ideas/${missing}/${verb}`, {}, B);
    assertEquals([real.status, real.text], [none.status, none.text.replaceAll(missing, id)], verb);
    assertEquals(real.status, 404);
  }
  assertEquals(await snap(), before, "B changed nothing");
  const open = await captured(sub(A), `ar4b ${rnd()}`);
  assertEquals((await call("POST", `/workbench/ideas/${open}/archive`, {}, B)).status, 404);
  assertEquals((await ideaRow(open)).status !== "archived", true);
});

t("AR5: archive and reopen are user-only paths: a service key is 403 before the route runs", async () => {
  const id = await captured(sub(A), `ar5 ${rnd()}`);
  const svc = Deno.env.get("DOCS_TEST_SERVICE_KEY") ?? "";
  if (!svc) { console.log("AR5: DOCS_TEST_SERVICE_KEY not set; the user-only path is pinned by the unit test"); return; }
  for (const verb of ["archive", "reopen"]) {
    const r = await fetch(`${BASE}/workbench/ideas/${id}/${verb}`, { method: "POST", headers: { "x-brain-key": svc, "content-type": "application/json" }, body: "{}" });
    assertEquals(r.status, 403, verb);
  }
  assertEquals((await ideaRow(id)).status !== "archived", true);
});
// -- TESTER PROBES (t-riaa, rwr-idea-archive-api attempt 1; NOT part of the deliverable) --------------------------
const tx = async (id: string) => (await sql<{ f: string | null; a: Date | null; ok: string | null; od: string | null }>(
  `SELECT archived_from AS f, archived_at AS a, origin_kind AS ok, origin_document_id::text AS od FROM public.refinery_state WHERE refinery_id = $1`, [id]))[0];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

t("XR1 (race): two simultaneous archives - exactly one 200 and one 409, archived_from is the real state", async () => {
  const out: string[] = [];
  for (let i = 0; i < 10; i++) {
    const id = await captured(sub(A), `xr1 ${rnd()}`);
    await sql(`UPDATE public.ideas SET status = 'dirty' WHERE id = $1`, [id]);
    const [p, q] = await Promise.all([call("POST", `/workbench/ideas/${id}/archive`, {}), call("POST", `/workbench/ideas/${id}/archive`, {})]);
    const st = [p.status, q.status].sort();
    const s = await tx(id);
    out.push(`${st.join("/")} from=${s?.f}`);
    assertEquals(st, [200, 409], `iter ${i}: ${p.text} | ${q.text}`);
    assertEquals(s?.f, "dirty", `iter ${i}`);
  }
  console.log("XR1", out.join("; "));
});

t("XR2 (race): two simultaneous reopens - exactly one 200 and one 409, status restored", async () => {
  for (let i = 0; i < 10; i++) {
    const id = await captured(sub(A), `xr2 ${rnd()}`);
    await sql(`UPDATE public.ideas SET status = 'researched' WHERE id = $1`, [id]);
    assertEquals((await call("POST", `/workbench/ideas/${id}/archive`, {})).status, 200);
    const [p, q] = await Promise.all([call("POST", `/workbench/ideas/${id}/reopen`, {}), call("POST", `/workbench/ideas/${id}/reopen`, {})]);
    assertEquals([p.status, q.status].sort(), [200, 409], `iter ${i}: ${p.text} | ${q.text}`);
    assertEquals((await ideaRow(id)).status, "researched", `iter ${i}`);
  }
});

// a reopen that waits on the row lock of an archive in flight: the archive's exact statements (archiveIdea), held open as
// the app role, then the HTTP reopen, then COMMIT. Correct: reopen restores 'dirty' (what the archive recorded).
async function reopenBehindHeldArchive(id: string, from: string) {
  const c = await pool!.connect();
  try {
    await c.queryObject("BEGIN");
    await c.queryObject(`SELECT status FROM public.ideas WHERE id = $1::uuid AND owner_sub = $2 FOR UPDATE`, [id, sub(A)]);
    await c.queryObject(
      `INSERT INTO public.refinery_state (refinery_id, archived_at, archived_from) VALUES ($1::uuid, now(), $2)
       ON CONFLICT (refinery_id) DO UPDATE SET archived_at = now(), archived_from = EXCLUDED.archived_from`, [id, from]);
    await c.queryObject(`UPDATE public.ideas SET status = 'archived', updated_at = now() WHERE id = $1::uuid`, [id]);
    const pending = call("POST", `/workbench/ideas/${id}/reopen`, {});
    await pause(1500);
    await c.queryObject("COMMIT");
    return await pending;
  } finally {
    c.release();
  }
}

t("XR3 (race, deterministic): a reopen queued behind an in-flight archive restores what that archive recorded (doc-less)", async () => {
  const id = await captured(sub(A), `xr3 ${rnd()}`);
  await sql(`UPDATE public.ideas SET status = 'dirty' WHERE id = $1`, [id]);
  const re = await reopenBehindHeldArchive(id, "dirty");
  const row = await ideaRow(id), s = await tx(id);
  console.log("XR3 reopen:", re.status, re.text, "final status:", row.status, "stamp:", JSON.stringify(s));
  assertEquals(re.status, 200, re.text);
  assertEquals(row.status, "dirty", "reopen must restore the state the archive recorded, not 'engaged'");
});

t("XR4 (race, deterministic): the same for a document-tethered idea (a refinery_state row already exists)", async () => {
  const { id } = await docRefinery(A, `xr4 ${rnd()}`);
  await sql(`UPDATE public.ideas SET status = 'researched' WHERE id = $1`, [id]);
  const re = await reopenBehindHeldArchive(id, "researched");
  const row = await ideaRow(id), s = await tx(id);
  console.log("XR4 reopen:", re.status, re.text, "final status:", row.status, "stamp:", JSON.stringify(s));
  assertEquals(re.status, 200, re.text);
  assertEquals(row.status, "researched", "reopen must restore the state the archive recorded, not 'engaged'");
});

t("XR5 (race, natural): archive racing reopen never leaves a state the idea was never in", async () => {
  const seen: string[] = [];
  let bad = 0;
  for (let i = 0; i < 25; i++) {
    const id = await captured(sub(A), `xr5 ${rnd()}`);
    await sql(`UPDATE public.ideas SET status = 'dirty' WHERE id = $1`, [id]);
    const [a, r] = await Promise.all([call("POST", `/workbench/ideas/${id}/archive`, {}), call("POST", `/workbench/ideas/${id}/reopen`, {})]);
    const st = (await ideaRow(id)).status;
    seen.push(`${a.status}/${r.status}->${st}`);
    if (!["dirty", "archived"].includes(st)) bad++;
  }
  console.log("XR5", seen.join(" "));
  assertEquals(bad, 0, "a status the idea was never in");
});

// ── rw-held-record-residuals (reviewer F4-F6 of rw-held-owner-scope): what is left of a held source's privacy ─────
// F4: the flag route is no existence oracle on a record of another user's held source (it answers like a missing
// record). F5: another user's [[source:<A's held id>]] is a link to nothing for that user - it does not block A's
// remove (no other_users_documents count) - while a link to an ADMITTED source still counts from every document.
// F6: removing a held source takes its reference records with it, so none is read afterwards as "erased" with the
// owner's quote by whoever holds the record id (A's own record, and a legacy record in B's document).
async function residualSetup() {
  const tok = () => uid().replace(/-/g, "");
  const A = { "X-Test-Sub": `res-a-${uid()}` };
  const Bh = { "X-Test-Sub": `res-b-${uid()}` };
  const C = "/workbench/contract";
  const mk = async (h: Record<string, string>, title: string) => {
    const made = await call("POST", D, { title, body: "", idea: `residual idea ${uid()}` }, h);
    assertEquals(made.status, 201, made.text);
    const st = await call("POST", `${D}/refinery/start`, { path: made.json.path }, h);
    assertEquals(st.status, 200, st.text);
    return { path: made.json.path as string, rid: st.json.refinery_id as string };
  };
  const a = await mk(A, `Residual A ${uid()}`);
  const b = await mk(Bh, `Residual B ${uid()}`);
  const plant = async (label: string) => {
    const T = { title: `ResTitle${label}${tok()}`, url: `https://example.org/res/ResUrl${label}${tok()}`, body: `ResBody${label}${tok()}` };
    const add = await call("POST", `${D}/user-sources`, { path: a.path, title: T.title, url: T.url, content: `${T.body} opens A's private held text. More private text.` }, A);
    assertEquals(add.status, 201, add.text);
    const hid = add.json.source.source_id as string;
    // A cites it (a chip): a real record whose selectors quote A's text
    const cite = await call("POST", `${D}/references`, { path: a.path, source_id: hid, exact: T.body, form: "chip" }, A);
    assertEquals(cite.status, 201, cite.text);
    return { T, hid, R: cite.json.record.id as string };
  };
  const one = await plant("One"), two = await plant("Two");
  const toks = [one, two].flatMap((x) => [x.T.title, x.T.url, x.T.body]);
  const hasTok = (s: string) => toks.some((x) => s.includes(x));
  const norm = (s: string, id: string) => s.split(id).join("<ID>");
  const sameAsMissing = async (label: string, id: string, run: (id: string) => Promise<{ status: number; text: string }>) => {
    const miss = crypto.randomUUID();
    const x = await run(id), y = await run(miss);
    assertEquals(x.status, y.status, `${label}: status ${x.status} vs a missing id's ${y.status}: ${x.text}`);
    assertEquals(norm(x.text, id), norm(y.text, miss), `${label}: body differs from a missing id's`);
    assert(!hasTok(x.text), `${label}: carries A's text: ${x.text}`);
  };
  const flag = (h: Record<string, string>, from: string) => (id: string) =>
    call("POST", `${C}/flags`, { item_kind: "reference", item_id: id, reason: "wrong_claim", from: { kind: "document", ref: from } }, h);

  return { A, Bh, C, a, b, one, two, hasTok, sameAsMissing, flag };
}

t("rw-held-record-residuals F4: flagging a record of another user's held source answers like a missing record", async () => {
  const { A, Bh, a, b, one, sameAsMissing, flag } = await residualSetup();
  // F4: B flags A's record: the answer a missing record gets, and no flag row is written for it
  await sameAsMissing("F4 POST /contract/flags item_kind=reference (A's record, as B)", one.R, flag(Bh, b.path));
  assertEquals((await sql(`SELECT 1 FROM public.user_flags WHERE item_id = $1 AND owner_sub = $2`, [one.R, sub(Bh)])).length, 0, "B's flag on A's record was written");
  // the owner flags their own record as before
  const ownFlag = await flag(A, a.path)(one.R);
  assertEquals(ownFlag.status, 201, ownFlag.text);
});

t("rw-held-record-residuals F5: another user's link to a held source does not block the owner's remove; a link to an admitted source still counts", async () => {
  const { A, Bh, a, b, one } = await residualSetup();
  // F5: B links A's held id in B's document; A's remove is not blocked by it and names nothing of B's
  const cur = await call("GET", `${D}/file?path=${encodeURIComponent(b.path)}`, undefined, Bh);
  const linked = await call("PUT", `${D}/file?path=${encodeURIComponent(b.path)}`,
    { content: `${cur.json.content}\nB links [[source:${one.hid}|a private source]] and [[source:${FX.active}|a shared one]].\n`, if_match: cur.json.hash }, Bh);
  assertEquals(linked.status, 200, linked.text);
  const loc = await call("GET", `${D}/user-sources/${one.hid}/locate`, undefined, A);
  assertEquals(loc.status, 200, loc.text);
  assertEquals(loc.json.others, 0, `B's link to A's held source counts against A: ${loc.text}`);
  // F5b (the sibling on the dependence route): A's own dependence read counts no connection from B's foreign link
  const foreignLinks = (j: any) => (j.connections ?? []).filter((c: any) => c.kind === "document_link" && String(c.ref).startsWith("another-user-document")).length;
  const dep = await call("GET", `/workbench/contract/sources/${one.hid}/dependence`, undefined, A);
  assertEquals(dep.status, 200, dep.text);
  assertEquals([dep.json.counts?.document_link ?? 0, foreignLinks(dep.json)], [0, 0], `F5b: B's link to A's held source is a connection in A's dependence: ${dep.text}`);
  assert(!dep.text.includes(b.path), `A's dependence names B's document: ${dep.text}`);
  // rw-cleanup-doors-scope (O1), changed deliberately from "counted but masked": B's link to an ADMITTED source is B's private
  // work, so it is neither listed nor counted in A's dependence read (the erase WRITE still refuses on it)
  const depShared = await call("GET", `/workbench/contract/sources/${FX.active}/dependence`, undefined, A);
  assertEquals(depShared.status, 200, depShared.text);
  assertEquals(foreignLinks(depShared.json), 0, `F5b control: B's link to a shared source is not in A's dependence: ${depShared.text}`);
  assert(!depShared.text.includes(b.path), `A's dependence names B's document: ${depShared.text}`);
  // the control's original purpose (review F1): B's link to an ADMITTED source is not excluded by the held-target rule - the database still counts it,
  // so the write gate (the internal view) still refuses an erase on it
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.source_dependence($1) WHERE kind = 'document_link' AND ref = $2`, [FX.active, b.path]))[0].n, 1,
    "B's link to a shared source still counts in the internal view (the write gate)");
  const rm1 = await call("DELETE", `${D}/user-sources/${one.hid}?refinery_id=${a.rid}`, undefined, A);
  assertEquals(rm1.status, 200, `F5: A's remove is blocked by B's link to A's held source: ${rm1.text}`);
  assert(!rm1.text.includes(b.path) && !rm1.text.includes("other_users_documents"), `A's remove names B's document: ${rm1.text}`);
  // the control: a link to an ADMITTED source still counts from another user's document (B's link above)
  const shared = await call("GET", `${D}/user-sources/${FX.active}/locate`, undefined, A);
  assertEquals(shared.status, 200, shared.text);
  assert(shared.json.others >= 1, `B's link to a shared source is no longer counted: ${shared.text}`);
});

t("rw-held-record-residuals F6: removing a held source leaves no record of it to be read as 'erased' with the owner's quote", async () => {
  const { A, Bh, C, a, b, two, hasTok, sameAsMissing, flag } = await residualSetup();
  // F6: a legacy record in B's document quoting A's second held source, written before rw-held-owner-scope
  const legacy = (await sql<{ id: string }>(
    `INSERT INTO public.reference_records (source_id, scope, selectors, provenance, pinned_revision, chunk_idx, created_by)
     VALUES ($1, 'span', $2::jsonb, 'user', 1, 0, 'legacy') RETURNING id::text AS id`,
    [two.hid, JSON.stringify({ quote: { exact: two.T.body, prefix: "", suffix: " opens" }, position: { start: 0, end: two.T.body.length } })],
  ))[0].id;
  await sql(`INSERT INTO public.reference_holders (holder_kind, holder_ref, reference_id, cited_ref, origin, seq, number)
             VALUES ('user_document', $1, $2, $3, 'added', 0, 1)`, [b.path, legacy, two.hid]);
  const rm2 = await call("DELETE", `${D}/user-sources/${two.hid}?refinery_id=${a.rid}`, undefined, A);
  assertEquals(rm2.status, 200, rm2.text);
  for (const [what, id] of [["A's own record", two.R], ["the legacy record in B's document", legacy]]) {
    await sameAsMissing(`F6 GET /contract/references/{${what}} after the remove, as B`, id, (x) => call("GET", `${C}/references/${x}`, undefined, Bh));
    await sameAsMissing(`F6 POST /contract/diff-check {${what}} after the remove, as B`, id, (x) => call("POST", `${C}/diff-check`, { references: [{ reference_id: x }] }, Bh));
    await sameAsMissing(`F6 POST /contract/flags {${what}} after the remove, as B`, id, flag(Bh, b.path));
    // the owner removed it outright (no tombstone): for the owner too the record is gone, not an "erased" quote
    await sameAsMissing(`F6 GET /contract/references/{${what}} after the remove, as the owner`, id, (x) => call("GET", `${C}/references/${x}`, undefined, A));
  }
  assertEquals((await sql(`SELECT 1 FROM public.reference_records WHERE source_id = ANY($1::uuid[])`, [[two.hid]])).length, 0, "a record of a removed held source survives");
  // B's holder row keeps its place with no reference (the "resolved to no source" state); B's panel shows nothing of A's
  const kept = await sql<{ r: string | null }>(`SELECT reference_id::text AS r FROM public.reference_holders WHERE holder_ref = $1 AND cited_ref = $2`, [b.path, two.hid]);
  assertEquals(kept.map((k) => k.r), [null], "B's legacy holder row");
  const panel = await call("GET", `${D}/references?path=${encodeURIComponent(b.path)}`, undefined, Bh);
  assertEquals(panel.status, 200, panel.text);
  assert(!hasTok(panel.text), `B's panel carries A's text: ${panel.text}`);
  await sql(`DELETE FROM public.reference_holders WHERE holder_ref = $1 AND cited_ref = $2`, [b.path, two.hid]);
});

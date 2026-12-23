// deno test src/sessions/sessions_integration_test.ts - research-workbench P4b (rw-p4b-sessions) end to
// end: the running-session cards, the stream, steer / cancel / narrow / add-source and the research flow,
// over the REAL research service (its P4a steer door) and the REAL workbench, signed in the way
// Authentik forward-auth signs users in (a lab signer mints the outpost's token, as in run-identity).
// Cases (the anchor's acceptance, numbered):
//   S1 every running session's card: phase, current artifact, waiting-on, next steering point, the tree
//   S2 a steer from the card is a pending branch in the steer's answer AND in the very next stream event
//   S3 a due-process step is not a steering point: refused 409, never offered by the card
//   S4 the flow: every source with its stages, each carrying its trail
//   S5 one card per origin (workspace, OWUI, Mattermost, notebook, Idea Refinery, manual), one shape,
//      a badge each, a working link where a reference exists; the admin steers the Mattermost job, the
//      steer is in the session, and agent-org's own poll (its post-back path) still reads the job
//   S6 an idea's session names the idea and links to its refinery room
//   S7 multi-user: another user's card carries no prompt, no inlet, no branch text, no step id; every
//      steer records actor_sub (an admin impersonating a user is recorded as the admin)
//   S8 authority: a service's job is steered / cancelled by an admin only (a non-admin 404, nothing
//      recorded; no other key may assert an admin); a user's job stays its owner's; single-user mode's
//      default subject counts as admin
//   S9 the OWUI link exists only under WORKSPACE_OWUI_BASE_URL; Mattermost / notebook are badge-only
// The research service in the lab has no model: every claimed job waits in a model call at a stub
// gateway that never answers, so it stays `running`. The stage events a real run would write while
// planning (a STEERING stage) and admitting a source (a source event with its trail) are written into
// research_job_events with the P4a schema's own constraints - the event SHAPES are P4a's, tested there.
// SKIPPED unless SESSIONS_TEST_VIEWER is set: contract-test/run-sessions-tests.ps1 runs it in its
// disposable lab. It imports nothing from the tree, so the RED run mounts it into the base image.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const E = (k: string) => Deno.env.get(k) ?? "";
const VIEWER = E("SESSIONS_TEST_VIEWER").replace(/\/+$/, "");
const WB_PLAIN = E("SESSIONS_TEST_WB_PLAIN").replace(/\/+$/, "");
const RS = E("SESSIONS_TEST_RESEARCH").replace(/\/+$/, "");
const INTERNAL = E("SESSIONS_TEST_INTERNAL_KEY");
const OWUI_BASE = E("SESSIONS_TEST_OWUI_BASE").replace(/\/+$/, "");
const K = { owui: E("SESSIONS_TEST_OWUI_KEY"), ao: E("SESSIONS_TEST_AO_KEY"), nb: E("SESSIONS_TEST_NB_KEY"), ws: E("SESSIONS_TEST_WS_KEY"), shared: INTERNAL };
const USERS = (E("SESSIONS_TEST_USERS") ? JSON.parse(E("SESSIONS_TEST_USERS")) : []) as { login: string; sub: string; name: string; groups: string[] }[];
const sub = (login: string) => USERS.find((u) => u.login === login)?.sub ?? "";
const FA = { iss: E("SESSIONS_TEST_FA_ISSUER"), aud: E("SESSIONS_TEST_FA_CLIENT_ID"), secret: E("SESSIONS_TEST_FA_SECRET") };
const ignore = !VIEWER;
const opts = { ignore, sanitizeOps: false, sanitizeResources: false };
const C = "/workbench/contract";
const CARD_KEYS = ["badge", "caller", "can_act", "created_at", "current_artifact", "finished_at", "id", "link", "mine", "next_steering_point",
  "origin", "phase", "query", "started_at", "state", "status", "tree", "waiting_on"];

async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const p = new Pool({ hostname: E("CONTRACT_TEST_DB_HOST"), port: 5432, user: "postgres", password: E("CONTRACT_TEST_DB_PASSWORD"), database: "openbrain" }, 1, true);
  const c = await p.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
    await p.end();
  }
}

// ── the lab signer (Authentik's outpost token shape, HS256 with the lab client secret) ──────────
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
async function mint(login: string) {
  const u = USERS.find((x) => x.login === login);
  assert(u, `lab user ${login}`);
  const t = Math.floor(Date.now() / 1000);
  const data = `${enc({ alg: "HS256", typ: "JWT" })}.${enc({ iss: FA.iss, aud: FA.aud, sub: u.sub, exp: t + 3600, iat: t, name: u.name, preferred_username: login, groups: u.groups })}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(FA.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}

// A browser behind the edge: the outpost's token on every request, the viewer's Origin on every write.
class Browser {
  token = "";
  constructor(readonly base = VIEWER, readonly key = "") {}
  async signIn(login: string) {
    this.token = await mint(login);
    return this;
  }
  async req(method: string, path: string, body?: unknown) {
    const h: Record<string, string> = this.token ? { "x-authentik-jwt": this.token } : {};
    if (this.key) h["x-brain-key"] = this.key;
    if (!["GET", "HEAD"].includes(method)) {
      h.origin = this.base;
      h["content-type"] = "application/json";
    }
    const r = await fetch(this.base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const text = await r.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text };
  }
  // the session stream, as the panel reads it: every SSE event with its arrival time
  stream(path: string) {
    const ctl = new AbortController();
    const got: { event: string; data: any; at: number }[] = [];
    const h: Record<string, string> = this.token ? { "x-authentik-jwt": this.token } : {};
    if (this.key) h["x-brain-key"] = this.key;
    const done = (async () => {
      const r = await fetch(this.base + path, { headers: h, signal: ctl.signal });
      const rd = r.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      try {
        while (true) {
          const { done, value } = await rd.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
            const data = /^data: (.*)$/m.exec(block)?.[1] ?? "";
            let j: any = data;
            try { j = JSON.parse(data); } catch { /* raw */ }
            got.push({ event: ev, data: j, at: Date.now() });
          }
        }
      } catch { /* aborted */ }
    })();
    return { got, stop: async () => { ctl.abort(); await done.catch(() => {}); } };
  }
}

async function submit(key: string, body: Record<string, unknown>) {
  const r = await fetch(`${RS}/research`, { method: "POST", headers: { "content-type": "application/json", "x-brain-key": key }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  assertEquals(r.status, 202, JSON.stringify(j));
  return String(j.job_id);
}
async function rs(method: string, path: string, key: string, headers: Record<string, string> = {}, body?: unknown) {
  const r = await fetch(`${RS}${path}`, { method, headers: { "content-type": "application/json", "x-brain-key": key, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = {};
  try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = () => crypto.randomUUID().slice(0, 8);

// The planning stage (steering) and an admitted source (due process, with its trail), written as the
// harness writes them (P4a appendEvent: root, kind, step id; the schema refuses a source without a trail).
async function plantEvents(job: string, n = 1) {
  const root = (await sql<{ r: string }>(`SELECT coalesce(root_job_id, id)::text AS r FROM public.research_jobs WHERE id = $1`, [job]))[0].r;
  await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, step_id, type, kind, payload)
             VALUES ($1, $2, 'p1', 'stage', 'due_process', '{"phase":"reuse","message":"recall"}'),
                    ($1, $2, 'p2', 'stage', 'steering', '{"phase":"plan","message":"planning"}')`, [job, root]);
  for (let i = 0; i < n; i++) {
    const url = `https://example.org/flow-${job.slice(0, 8)}-${i}`;
    const trail = { id: `t-${rnd()}`, url, kind: "admitted", claim_kind: "general", family: "general", score: 0.71, total: 0.71, floor: 0.4, model_version: "d15", signals: {}, reasons: ["lab"], found_via: null, path: [], source_url: null };
    await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, trail, payload)
               VALUES ($1, $2, 'source', 'due_process', $3::jsonb, $4::jsonb)`, [job, root, JSON.stringify(trail), JSON.stringify({ url, outcome: "admitted" })]);
    await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, trail, payload)
               VALUES ($1, $2, 'source', 'due_process', $3::jsonb, $4::jsonb)`, [job, root, JSON.stringify({ ...trail, kind: "lead_path" }), JSON.stringify({ url, outcome: "lead_path" })]);
  }
  await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, step_id, type, kind, payload)
             VALUES ($1, $2, 'p3', 'stage', 'due_process', '{"phase":"gather","message":"fetching"}')`, [job, root]);
}

// ── the lab's sessions, one per origin, made once ─────────────────────────────────────────────
interface Lab { jobs: Record<string, string>; prompts: Record<string, string>; idea: string; alicePath: string }
let labP: Promise<Lab> | null = null;
function lab(): Promise<Lab> {
  return labP ??= (async () => {
    const prompts = { owui: `OwuiSessionsSecret${rnd()}`, ws: `WsSessionsSecret${rnd()}`, ao: `AgentQuestion${rnd()} about soil`,
      nb: `DigestQuestion${rnd()}`, manual: `ManualQuestion${rnd()}`, owuiProf: `ProfOwui${rnd()}` };
    const jobs: Record<string, string> = {};
    jobs.owui = await submit(K.owui, { query: prompts.owui, origin: "owui", on_behalf_of: sub("alice"), callback: { chat_id: "chat-alice-p4b", message_id: "m-1" } });
    jobs.owuiProf = await submit(K.owui, { query: prompts.owuiProf, origin: "owui", on_behalf_of: sub("prof"), callback: { chat_id: "chat-prof-p4b", message_id: "m-2" } });
    jobs.ao = await submit(K.ao, { query: prompts.ao, origin: "agent-org-advisory" });
    jobs.nb = await submit(K.nb, { query: prompts.nb, origin: "notebook" });
    jobs.manual = await submit(K.shared, { query: prompts.manual });
    // the workspace: alice's own document, research queued from it (the workbench writes her prompt row)
    const a = await new Browser().signIn("alice");
    const made = await a.req("POST", "/workbench/documents", { title: `Sessions doc ${rnd()}` });
    assertEquals(made.status, 201, made.text);
    const alicePath = String(made.json.path);
    const q = await a.req("POST", "/workbench/documents/research", { path: alicePath, query: prompts.ws, kind: "research" });
    assertEquals(q.status, 202, q.text);
    jobs.ws = String(q.json.job_id);
    // the Idea Refinery (slot 580, rw-boundary-ideas): alice's idea captured; its revision queues ONE pending private
    // hand-back - no job. The research service's own drain (every BOUNDARY_IDEA_DRAIN_MS, in this lab) forms the question:
    // the lab has no model and the idea names no public link, so the boundary cannot phrase it and the hand-back waits
    // for its owner (awaiting_owner). Alice then "runs privately" (idea_handback_run_private, the owner's own decision):
    // the idea's tied, private session. No research_jobs row is written here for the idea.
    const idea = (await sql<{ id: string }>(`INSERT INTO public.ideas (title, summary, status, owner_sub, thread_root)
                   VALUES ($1, 'an idea to research', 'new', $2, 'mm-room-p4b') RETURNING id::text`, [`Idea ${rnd()}`, sub("alice")]))[0].id;
    await sql(`INSERT INTO public.idea_revisions (idea_id, revision, summary) VALUES ($1, 1, 'an idea to research')`, [idea]);
    const review = () => sql<{ handback_id: string; state: string }>(`SELECT handback_id::text, state FROM public.idea_handback_review($1, $2::uuid)`, [sub("alice"), idea]);
    const first = await review();
    assertEquals(first.length, 1, "the idea's revision queued one hand-back (580: no job)");
    assertEquals((await sql(`SELECT 1 FROM public.research_jobs WHERE refinery_id = $1`, [idea])).length, 0, "no job before the drain");
    let hb = first[0];
    for (let i = 0; i < 120 && hb.state === "pending"; i++) { // the drain's pass (the stub gateway holds the proposer until its timeout)
      await sleep(500);
      hb = (await review())[0];
    }
    assertEquals(hb.state, "awaiting_owner", "the research service's drain settled the hand-back: the boundary cannot phrase this idea");
    const run = await sql<{ j: string | null }>(`SELECT public.idea_handback_run_private($1, $2, $3::uuid, $4)::text AS j`,
      [sub("alice"), sub("alice"), hb.handback_id, `Which soil mixes suit raised beds ${rnd()}?`]);
    jobs.idea = String(run[0]?.j ?? "");
    assert(jobs.idea, "the owner's private run made the idea's session");
    // every job claimed (it then waits in the stub gateway) - or still queued; both are running sessions
    for (let i = 0; i < 60; i++) {
      const st = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_jobs WHERE id = ANY($1::uuid[]) AND status IN ('queued','running')`, [Object.values(jobs)]);
      if (st[0].n === Object.keys(jobs).length) break;
      await sleep(500);
    }
    for (const j of Object.values(jobs)) await plantEvents(j, j === jobs.ao ? 2 : 1);
    return { jobs, prompts, idea, alicePath };
  })();
}

const cardsOf = async (b: Browser) => {
  const r = await b.req("GET", `${C}/sessions?limit=200`);
  assertEquals(r.status, 200, r.text);
  return new Map<string, any>((r.json.sessions as any[]).map((s) => [s.id, s]));
};

Deno.test({ name: "S1 every running session's card shows phase, current artifact, waiting-on, next steering point and its tree", ...opts, fn: async () => {
  const L = await lab();
  const cards = await cardsOf(await new Browser().signIn("admin"));
  for (const [name, id] of Object.entries(L.jobs)) {
    const c = cards.get(id);
    // option A: alice's DOCUMENT research (ws) and her IDEA's session (idea) are private to her - the admin's list carries no card and no id
    if (name === "ws" || name === "idea") { assert(!c && !JSON.stringify([...cards.keys()]).includes(id), `${name}: a private run is absent from the admin's list`); continue; }
    assert(c, `${name}: no card`);
    assert(c.phase && c.current_artifact?.label && c.waiting_on?.kind, `${name}: ${JSON.stringify(c)}`);
    assert(Array.isArray(c.tree) && c.tree.length >= 1, `${name}: a card without its tree`);
    for (const b of c.tree) assert(typeof b.open === "boolean", `${name}: a branch neither open nor closed`);
    assertEquals(c.next_steering_point?.phase, "plan", `${name}: the next steering point is the planning stage`);
  }
} });

Deno.test({ name: "S2 a steer from the card is a pending branch in its answer and within one stream event", ...opts, fn: async () => {
  const L = await lab();
  const ad = await new Browser().signIn("admin");
  const s = ad.stream(`${C}/sessions/${L.jobs.ao}/stream`);
  try {
    for (let i = 0; i < 40 && !s.got.some((e) => e.event === "card"); i++) await sleep(250);
    assert(s.got.some((e) => e.event === "card"), `the stream sends the card while the session runs: ${JSON.stringify(s.got.map((e) => e.event))}`);
    const before = s.got.length;
    const r = await ad.req("POST", `${C}/sessions/${L.jobs.ao}/steer`, { step_id: "p2", text: `narrow to raised beds ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
    assertEquals(r.status, 201, r.text);
    const child = r.json.steer.child_job_id;
    const inAnswer = (r.json.card.tree as any[]).find((b) => b.id === child);
    assert(inAnswer?.pending && inAnswer.open, `the steer's answer shows the branch pending: ${JSON.stringify(r.json.card.tree)}`);
    for (let i = 0; i < 40 && !s.got.slice(before).some((e) => e.event === "card"); i++) await sleep(250);
    const next = s.got.slice(before).find((e) => e.event === "card");
    assert(next, "a card event followed the steer");
    assert((next.data.card.tree as any[]).some((b: any) => b.id === child), `the very next card event carries the new branch: ${JSON.stringify(next.data.card.tree)}`);
  } finally {
    await s.stop();
  }
} });

Deno.test({ name: "S3 a due-process step carries no steer: the card never offers one, the route refuses it 409", ...opts, fn: async () => {
  const L = await lab();
  const ad = await new Browser().signIn("admin");
  const c = (await cardsOf(ad)).get(L.jobs.nb);
  assertEquals(c.next_steering_point.step_id, "p2");
  const steps = await sql<{ step_id: string; kind: string }>(`SELECT step_id, kind FROM public.research_job_events WHERE job_id = $1 AND type = 'stage'`, [L.jobs.nb]);
  assertEquals(steps.find((x) => x.step_id === c.next_steering_point.step_id)?.kind, "steering");
  for (const step of ["p1", "p3"]) {
    const r = await ad.req("POST", `${C}/sessions/${L.jobs.nb}/steer`, { step_id: step, text: "steer at a fetch", review: { state: "typed", ref: crypto.randomUUID() } });
    assertEquals(r.status, 409, `${step}: ${r.text}`);
  }
  const n = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_steers WHERE parent_job_id = $1`, [L.jobs.nb]);
  assertEquals(n[0].n, 0, "nothing was recorded");
} });

Deno.test({ name: "S4 the research flow: every source with its stages, each stage carrying its trail", ...opts, fn: async () => {
  const L = await lab();
  const ad = await new Browser().signIn("admin");
  const f = await ad.req("GET", `${C}/sessions/${L.jobs.ao}/flow`);
  assertEquals(f.status, 200, f.text);
  assertEquals(f.json.withheld, false);
  assertEquals(f.json.sources.length, 2);
  for (const s of f.json.sources) {
    assertEquals(s.stages.map((x: any) => x.kind), ["admitted", "lead_path"], s.url);
    for (const st of s.stages) assert(st.trail && st.trail.url === s.url && typeof st.trail.score === "number", `a stage without its trail: ${JSON.stringify(st)}`);
  }
  // the schema itself refuses a source event without its trail (P4a)
  let refused = false;
  try {
    await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, payload) VALUES ($1, $1, 'source', 'due_process', '{}')`, [L.jobs.ao]);
  } catch { refused = true; }
  assert(refused, "a source event without a trail is refused by the database");
} });

Deno.test({ name: "S5 one card per origin, one shape, a badge each, working links; the admin's steer of the Mattermost job is in the session and agent-org's poll still reads the job", ...opts, fn: async () => {
  const L = await lab();
  const a = await new Browser().signIn("alice");
  const cards = await cardsOf(a);
  const want: Record<string, string> = { ws: "workspace", owui: "owui", ao: "mattermost", nb: "notebook", idea: "idea_refinery", manual: "manual" };
  const shapes = new Set<string>();
  for (const [name, badge] of Object.entries(want)) {
    const c = cards.get(L.jobs[name]);
    assert(c, `${name}: no card for alice`);
    assertEquals(Object.keys(c).sort(), CARD_KEYS, `${name}: the card's shape`);
    shapes.add(JSON.stringify(Object.keys(c).sort()));
    assertEquals(c.badge.key, badge, `${name}: badge`);
    assert(c.badge.label, `${name}: a badge label`);
  }
  assertEquals(shapes.size, 1, "one shape for every origin");
  // the links back, and that they work (each target answers alice)
  const ws = cards.get(L.jobs.ws).link;
  assertEquals([ws.kind, ws.panel, ws.params.path], ["panel", "document", L.alicePath]);
  assertEquals((await a.req("GET", `/workbench/documents/file?path=${encodeURIComponent(ws.params.path)}`)).status, 200);
  const ow = cards.get(L.jobs.owui).link;
  assertEquals(ow, { kind: "external", href: `${OWUI_BASE}/c/chat-alice-p4b`, panel: null, params: {} });
  const id = cards.get(L.jobs.idea).link;
  assertEquals([id.panel, id.params.idea_id, id.params.focus], ["refinery", L.idea, "room"]);
  const idea = await a.req("GET", `${C}/ideas/${id.params.idea_id}`);
  assertEquals(idea.status, 200, idea.text);
  const man = cards.get(L.jobs.manual).link;
  assertEquals([man.panel, man.params.session], ["sessions", L.jobs.manual]);
  assertEquals((await a.req("GET", `${C}/sessions/${man.params.session}`)).status, 200);
  assertEquals(cards.get(L.jobs.ao).link, null, "Mattermost: badge only (no permalink is sent)");
  assertEquals(cards.get(L.jobs.nb).link, null, "notebook: badge only (no run id is sent)");
  // the admin steers the Mattermost-started job from its card
  const ad = await new Browser().signIn("admin");
  const before = (await rs("GET", `/research/jobs/${L.jobs.ao}`, K.ao)).json;
  const r = await ad.req("POST", `${C}/sessions/${L.jobs.ao}/steer`, { step_id: "p2", text: `focus on clay soils ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(r.status, 201, r.text);
  const st = await sql<{ actor_sub: string; caller: string; steer_kind: string }>(`SELECT actor_sub, caller, steer_kind FROM public.research_steers WHERE id = $1`, [r.json.steer.steer_id]);
  assertEquals(st[0], { actor_sub: sub("admin"), caller: "workspace", steer_kind: "human" }, "the steer is recorded with its actor");
  const ev = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_job_events WHERE job_id = $1 AND type = 'human_steer' AND payload ->> 'steer_id' = $2`, [L.jobs.ao, r.json.steer.steer_id]);
  assertEquals(ev[0].n, 1, "the session records where it was steered");
  // the thread's post-back: agent-org polls its job with its own key - unchanged by the steer, and the
  // finished run is what it reads (the parent's status was never written by the steer)
  const after = (await rs("GET", `/research/jobs/${L.jobs.ao}`, K.ao)).json;
  assertEquals([after.id, after.status], [before.id, before.status]);
  await sql(`UPDATE public.research_jobs SET status = 'done', finished_at = now(), result = jsonb_build_object('synthesis', 'Clay soils hold water.', 'outcome', 'answered') WHERE id = $1`, [L.jobs.ao]);
  const done = await rs("GET", `/research/jobs/${L.jobs.ao}`, K.ao);
  assertEquals([done.status, done.json.status, done.json.result?.synthesis], [200, "done", "Clay soils hold water."], done.text);
} });

Deno.test({ name: "S6 an idea's session names the idea and links to its refinery room", ...opts, fn: async () => {
  const L = await lab();
  const a = await new Browser().signIn("alice");
  const c = (await cardsOf(a)).get(L.jobs.idea);
  assertEquals(c.badge, { key: "idea_refinery", label: "Idea Refinery" });
  assertEquals(c.link.params.idea_id, L.idea, "the idea is the inlet reference");
  // the link's target: the idea's refinery, whose room the refinery panel shows (focus: room)
  const idea = (await a.req("GET", `${C}/ideas/${L.idea}`)).json;
  assertEquals(idea.id, L.idea);
  // the idea API's room: state, room_id, thread_root and the inlet it names (there is no `location`)
  assertEquals([idea.room?.inlet, idea.room?.thread_root], ["mattermost:thread:mm-room-p4b", "mm-room-p4b"]);
  assertEquals(idea.refinery.members.sessions.includes(L.jobs.idea), true, "the idea lists the session it triggered");
  // 320's trigger: the idea's session is its owner's (not the default subject's), so alice may steer it
  const own = await sql<{ owner_sub: string; actor_sub: string }>(`SELECT owner_sub, actor_sub FROM public.research_prompts WHERE job_id = $1`, [L.jobs.idea]);
  assertEquals(own[0], { owner_sub: sub("alice"), actor_sub: "system:idea-engagement" });
  assertEquals(c.can_act, true, "the idea's owner may act on its session");
} });

Deno.test({ name: "S7 another user's card carries no prompt, inlet, branch text or step id; every steer records actor_sub", ...opts, fn: async () => {
  const L = await lab();
  const bo = await new Browser().signIn("bob");
  const all = await bo.req("GET", `${C}/sessions?limit=200`);
  for (const p of [L.prompts.owui, L.prompts.ws]) assert(!all.text.includes(p), "bob's list carries alice's prompt");
  for (const leak of ["chat-alice-p4b", L.alicePath, L.idea]) assert(!all.text.includes(leak), `bob's list carries ${leak}`);
  const cards = new Map<string, any>((all.json.sessions as any[]).map((s) => [s.id, s]));
  for (const name of ["owui", "ws", "idea"]) {
    if (name !== "owui") { // option A: alice's document / idea research is not in bob's list at all (no card, no id)
      assert(!cards.has(L.jobs[name]) && !all.text.includes(L.jobs[name]), `${name}: a private run is absent from bob's list`);
    }
    const c = cards.get(L.jobs[name]);
    if (name !== "owui") { /* checked absent above; its session reads are 404 below */ } else assert(c, `${name}: shared research is listed for bob`);
    if (c) assertEquals([c.query, c.link, c.can_act, c.next_steering_point?.step_id ?? null], ["", null, false, null], `${name}: ${JSON.stringify(c)}`);
    if (c) assert(c.tree.every((b: any) => b.query === "" && b.rooted_step_id === null), `${name}: branch text or step`);
    // rw-research-run-steer (operator 2026-11-29, option A): research formed from alice's DOCUMENT (ws) or IDEA (idea) is
    // "no session with this id" for bob, on the session, its flow and its stream - the same answer as a missing id. Alice's
    // plain OWUI question (owui) is shared research and stays open.
    if (name !== "owui") {
      const missing = await bo.req("GET", `${C}/sessions/${crypto.randomUUID()}`);
      assertEquals(missing.status, 404);
      for (const p of [`${C}/sessions/${L.jobs[name]}`, `${C}/sessions/${L.jobs[name]}/flow`, `${C}/sessions/${L.jobs[name]}/stream`]) {
        const r = await bo.req("GET", p);
        assertEquals([r.status, r.json], [404, missing.json], `${name}: ${p} reads as a missing id for bob`);
      }
      continue;
    }
    for (const p of [`${C}/sessions/${L.jobs[name]}/flow`, `${C}/sessions/${L.jobs[name]}`]) {
      const r = await bo.req("GET", p);
      assertEquals(r.status, 200, `${p}: shared research stays open`);
      for (const x of [L.prompts.owui, L.prompts.ws, "chat-alice-p4b", L.alicePath]) assert(!r.text.includes(x), `${p} carries ${x}`);
    }
    const s = bo.stream(`${C}/sessions/${L.jobs[name]}/stream`);
    await sleep(2500);
    await s.stop();
    const text = JSON.stringify(s.got);
    assert(s.got.some((e) => e.event === "card"), `${name}: bob's stream carries the shared card`);
    for (const x of [L.prompts.owui, L.prompts.ws, "chat-alice-p4b", L.alicePath, "\"p2\""]) assert(!text.includes(x), `${name}: bob's stream carries ${x}`);
    const fl = await bo.req("GET", `${C}/sessions/${L.jobs[name]}/flow`);
    assertEquals([fl.json.withheld, fl.json.sources.length], [true, 0]);
  }
  // alice steers her own job: the actor is alice
  const a = await new Browser().signIn("alice");
  const own = await a.req("POST", `${C}/sessions/${L.jobs.owui}/steer`, { step_id: "p2", text: `only peer-reviewed ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(own.status, 201, own.text);
  assertEquals((await sql(`SELECT actor_sub FROM public.research_steers WHERE id = $1`, [own.json.steer.steer_id]))[0].actor_sub, sub("alice"));
  // the admin, impersonating alice (a reason first), steers alice's job as alice - recorded as the admin
  const ad = await new Browser().signIn("admin");
  const go = await ad.req("POST", "/workbench/auth/impersonate", { sub: sub("alice"), reason: `checking alice's session card ${rnd()}` });
  assertEquals(go.status, 200, go.text);
  try {
    const imp = await ad.req("POST", `${C}/sessions/${L.jobs.ws}/steer`, { step_id: "p2", text: `steered while impersonating ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
    assertEquals(imp.status, 201, imp.text);
    assertEquals((await sql(`SELECT actor_sub FROM public.research_steers WHERE id = $1`, [imp.json.steer.steer_id]))[0].actor_sub, sub("admin"));
  } finally {
    await ad.req("POST", "/workbench/auth/impersonate/end", {});
  }
  const unrecorded = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_steers WHERE actor_sub IS NULL OR btrim(actor_sub) = ''`);
  assertEquals(unrecorded[0].n, 0);
} });

Deno.test({ name: "S8 a service's job is steered and cancelled by an admin only; a user's job stays its owner's; no other key asserts an admin", ...opts, fn: async () => {
  const L = await lab();
  const ca = await new Browser().signIn("carol");
  const c = (await cardsOf(ca)).get(L.jobs.nb);
  assertEquals([c.can_act, c.next_steering_point.step_id], [false, null], "a non-admin's card offers no steer or cancel");
  const n0 = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_steers`))[0].n;
  assertEquals((await ca.req("POST", `${C}/sessions/${L.jobs.nb}/steer`, { step_id: "p2", text: "carol narrows", review: { state: "typed", ref: crypto.randomUUID() } })).status, 404);
  assertEquals((await ca.req("POST", `${C}/sessions/${L.jobs.nb}/cancel`, {})).status, 404);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_steers`))[0].n, n0, "nothing recorded");
  // straight to the research service: only the workspace key may assert an admin
  for (const [who, key] of [["owui", K.owui], ["agent-org", K.ao], ["notebook", K.nb], ["shared", K.shared]] as const) {
    const r = await rs("POST", `/research/jobs/${L.jobs.nb}/steer`, key, { "x-on-behalf-of": sub("carol"), "x-actor-admin": "1" }, { step_id: "p2", text: "forged admin" });
    assert(r.status === 403, `${who} asserting an admin: ${r.status} ${r.text}`);
  }
  const wsNonAdmin = await rs("POST", `/research/jobs/${L.jobs.nb}/steer`, K.ws, { "x-on-behalf-of": sub("carol") }, { step_id: "p2", text: "carol direct" });
  assertEquals(wsNonAdmin.status, 404, "the workspace key on behalf of a non-admin: refused as today");
  // the admin: the service's job yes (steer and cancel), alice's job no
  const ad = await new Browser().signIn("admin");
  const cd = (await cardsOf(ad)).get(L.jobs.nb);
  assertEquals(cd.can_act, true);
  const stA = await ad.req("POST", `${C}/sessions/${L.jobs.nb}/steer`, { step_id: "p2", text: `narrow ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() }, contract: { budget: { max_fetch: 3 }, sources: { deny: ["example.com"] } } });
  assertEquals(stA.status, 201, stA.text);
  const childOpts = (await sql<{ o: any }>(`SELECT options AS o FROM public.research_jobs WHERE id = $1`, [stA.json.steer.child_job_id]))[0].o;
  assertEquals([childOpts.contract?.budget?.max_fetch, childOpts.contract?.sources?.deny], [3, ["example.com"]], "narrow: the branch's contract");
  const addS = await ad.req("POST", `${C}/sessions/${L.jobs.nb}/steer`, { step_id: "p2", text: "use this source", review: { state: "typed", ref: crypto.randomUUID() }, add_source: { url: "https://example.org/added", title: "Added", content: "the added text" } });
  assertEquals(addS.status, 201, addS.text);
  const seeded = (await sql<{ o: any }>(`SELECT options AS o FROM public.research_jobs WHERE id = $1`, [addS.json.steer.child_job_id]))[0].o;
  assertEquals(seeded.seed_sources?.[0]?.url, "https://example.org/added", "add-source: the branch is seeded");
  assertEquals((await ad.req("POST", `${C}/sessions/${L.jobs.owui}/steer`, { step_id: "p2", text: "admin on a user's job", review: { state: "typed", ref: crypto.randomUUID() } })).status, 404);
  assertEquals((await ad.req("POST", `${C}/sessions/${L.jobs.owui}/cancel`, {})).status, 404);
  const can = await ad.req("POST", `${C}/sessions/${L.jobs.manual}/cancel`, { reason: "admin cancels a service job" });
  assertEquals(can.status, 200, can.text);
  assert(["cancelled", "cancelling"].includes(can.json.status), can.text);
  // single-user mode (no sign-in configured): the default subject counts as admin
  if (WB_PLAIN) {
    const plain = new Browser(WB_PLAIN, INTERNAL);
    const pc = (await plain.req("GET", `${C}/sessions?limit=200`)).json.sessions.find((x: any) => x.id === L.jobs.nb);
    assertEquals(pc?.can_act, true, "single-user: the default subject may act on a service job");
    const ps = await plain.req("POST", `${C}/sessions/${L.jobs.nb}/steer`, { step_id: "p2", text: `single-user steer ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
    assertEquals(ps.status, 201, ps.text);
    assertEquals((await sql(`SELECT actor_sub FROM public.research_steers WHERE id = $1`, [ps.json.steer.steer_id]))[0].actor_sub, sub("prof"));
  }
} });

Deno.test({ name: "S9 the OWUI link only under WORKSPACE_OWUI_BASE_URL; Mattermost and notebook badge-only; nothing invented", ...opts, ignore: ignore || !WB_PLAIN, fn: async () => {
  const L = await lab();
  // the single-user workbench ships the setting blank: prof's own OWUI job has no link, keeps its badge
  const plain = new Browser(WB_PLAIN, INTERNAL);
  const cards = new Map<string, any>(((await plain.req("GET", `${C}/sessions?limit=200`)).json.sessions as any[]).map((s) => [s.id, s]));
  const c = cards.get(L.jobs.owuiProf);
  assertEquals([c.badge.key, c.link], ["owui", null]);
  // the signed-in workbench has it set: the same job links to its chat
  const pr = await new Browser().signIn("prof");
  const d = (await cardsOf(pr)).get(L.jobs.owuiProf);
  assertEquals(d.link?.href, `${OWUI_BASE}/c/chat-prof-p4b`);
  for (const k of ["ao", "nb"]) assertEquals((await cardsOf(pr)).get(L.jobs[k])?.link ?? null, null, `${k}: no link invented`);
} });

// ── round 2 (tester t-p4b-sessions attempt 1: F-cancel-actor-recorded, C2-service-step-ids-in-stream,
// the admin's steer text, a terminal session's steer) ────────────────────────────────────────────
async function serviceJob(prompt: string) {
  const id = await submit(K.ao, { query: prompt, origin: "agent-org-advisory" });
  await plantEvents(id, 1);
  return id;
}

Deno.test({ name: "S10 a cancel records its actor; an admin's steer or cancel of a service job is in admin_audit", ...opts, fn: async () => {
  const job = await serviceJob(`CancelMe${rnd()}`);
  const ad = await new Browser().signIn("admin");
  const audit0 = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE actor_sub = $1 AND action IN ('session.steer', 'session.cancel')`, [sub("admin")]))[0].n;
  const st = await ad.req("POST", `${C}/sessions/${job}/steer`, { step_id: "p2", text: `admin steer to audit ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(st.status, 201, st.text);
  const can = await ad.req("POST", `${C}/sessions/${job}/cancel`, { reason: "tester repro: the admin cancels a service job" });
  assertEquals(can.status, 200, can.text);
  const rec = await sql<{ actor_sub: string; caller: string; outcome: string; reason: string }>(
    `SELECT actor_sub, caller, outcome, reason FROM public.research_cancels WHERE job_id = $1`, [job]);
  assertEquals(rec.length, 1, `the cancel is recorded: ${JSON.stringify(rec)}`);
  assertEquals([rec[0].actor_sub, rec[0].caller], [sub("admin"), "workspace"]);
  assert(["cancelled", "cancelling"].includes(rec[0].outcome), rec[0].outcome);
  const aud = await sql<{ action: string; subject_sub: string; route: string }>(
    `SELECT action, subject_sub, route FROM public.admin_audit WHERE actor_sub = $1 AND action IN ('session.steer', 'session.cancel') ORDER BY id DESC LIMIT 2`, [sub("admin")]);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE actor_sub = $1 AND action IN ('session.steer', 'session.cancel')`, [sub("admin")]))[0].n, audit0 + 2);
  assertEquals(aud.map((a) => a.action).sort(), ["session.cancel", "session.steer"]);
  assert(aud.every((a) => a.subject_sub === "service:agent-org" && a.route.includes(job)), JSON.stringify(aud));
  // append-only, like steers
  let refused = "";
  try { await sql(`UPDATE public.research_cancels SET actor_sub = 'x' WHERE job_id = $1`, [job]); } catch (e) { refused = String(e); }
  assert(/append-only/.test(refused), `research_cancels is append-only: ${refused}`);
  let nn = "";
  try { await sql(`INSERT INTO public.research_cancels (job_id, actor_sub, outcome) VALUES ($1, NULL, 'cancelled')`, [job]); } catch (e) { nn = String(e); }
  assert(/null value|not-null|violates/.test(nn), `no cancel without an actor: ${nn}`);
  // a user cancelling their own job is recorded too, and is no admin action
  const a = await new Browser().signIn("alice");
  const own = await submit(K.owui, { query: `AliceCancels${rnd()}`, origin: "owui", on_behalf_of: sub("alice") });
  assertEquals((await a.req("POST", `${C}/sessions/${own}/cancel`, {})).status, 200);
  assertEquals((await sql(`SELECT actor_sub FROM public.research_cancels WHERE job_id = $1`, [own]))[0]?.actor_sub, sub("alice"));
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE route LIKE $1`, [`%${own}%`]))[0].n, 0);
} });

Deno.test({ name: "S11 the stream equals the card: a viewer who may not act gets no step id and no steer text of a service job", ...opts, fn: async () => {
  const job = await serviceJob(`StreamEqCard${rnd()}`);
  const words = `AdminSteerWords${rnd()}`;
  const ad = await new Browser().signIn("admin");
  assertEquals((await ad.req("POST", `${C}/sessions/${job}/steer`, { step_id: "p2", text: words, review: { state: "typed", ref: crypto.randomUUID() } })).status, 201);
  const ca = await new Browser().signIn("carol");
  const card = (await cardsOf(ca)).get(job);
  assertEquals([card.can_act, card.next_steering_point.step_id], [false, null]);
  const s = ca.stream(`${C}/sessions/${job}/stream`);
  await sleep(2500);
  await s.stop();
  const cards = s.got.filter((e) => e.event === "card");
  assert(cards.length > 0, "carol's stream sends the card");
  const text = JSON.stringify(s.got);
  assert(!text.includes('"p2"') && !text.includes('"p1"') && !text.includes('"p3"'), "no step id in carol's stream");
  assert(!text.includes(words), "no steer text in carol's stream");
  for (const e of cards) assertEquals(e.data.card.next_steering_point?.step_id ?? null, null);
  // the shared research stays in it: the source and its trail
  assert(cards.some((e) => (e.data.events ?? []).some((x: any) => x.type === "source" && x.trail)), "carol still sees the shared sources");
  // the admin (who may act) gets the step ids and the text
  const sa = ad.stream(`${C}/sessions/${job}/stream`);
  await sleep(2500);
  await sa.stop();
  const ta = JSON.stringify(sa.got);
  assert(ta.includes('"p2"') && ta.includes(words), "the admin's stream keeps step ids and the steer text");
} });

Deno.test({ name: "S12 an admin's steer text on a service job is the admin's (and the admins'): no other user reads it anywhere", ...opts, fn: async () => {
  const job = await serviceJob(`SteerTextPrivate${rnd()}`);
  const words = `AdminPrivateSteer${rnd()}`;
  const ad = await new Browser().signIn("admin");
  const st = await ad.req("POST", `${C}/sessions/${job}/steer`, { step_id: "p2", text: words, review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(st.status, 201, st.text);
  const child = st.json.steer.child_job_id;
  const ca = await new Browser().signIn("carol");
  for (const p of [`${C}/sessions?limit=200`, `${C}/sessions?state=recent&limit=200`, `${C}/sessions/${job}`, `${C}/sessions/${child}`,
    `${C}/sessions/${job}/flow`, `${C}/sessions/${child}/flow`, `${C}/jobs?kinds=research&limit=200`]) {
    const r = await ca.req("GET", p);
    assert(r.status < 500, `${p}: ${r.status}`);
    assert(!r.text.includes(words), `carol reads the admin's steer text at ${p}`);
  }
  // the service's own question stays shared
  assert((await ca.req("GET", `${C}/sessions/${job}`)).json.query.startsWith("SteerTextPrivate"), "the service job's question is shared");
  // the admin and another admin read it
  const tree = (await cardsOf(ad)).get(job).tree as any[];
  assertEquals(tree.find((b) => b.id === child)?.query, words);
} });

Deno.test({ name: "S13 a cancelled or failed session's card offers no steer", ...opts, fn: async () => {
  const job = await serviceJob(`TerminalNoSteer${rnd()}`);
  await sql(`UPDATE public.research_jobs SET status = 'error', finished_at = now(), error = 'lab: failed' WHERE id = $1`, [job]);
  const ad = await new Browser().signIn("admin");
  const r = await ad.req("GET", `${C}/sessions?state=recent&limit=200`);
  const c = (r.json.sessions as any[]).find((x) => x.id === job);
  assert(c, "the failed session is listed (recent)");
  assertEquals(c.next_steering_point, null);
  const s = await ad.req("POST", `${C}/sessions/${job}/steer`, { step_id: "p2", text: "steer a failed job", review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(s.status, 409, s.text);
} });

// ── round 3 (tester t-p4b-sessions2: the timeline, and the research service's own reads) ────────
Deno.test({ name: "S14 an admin's steer on a service job: its text and step ids reach no non-actor - timeline, every read, the research service on behalf of a user", ...opts, fn: async () => {
  const job = await serviceJob(`S14Service${rnd()}`);
  const words = `S14AdminSteer${rnd()}`;
  const ad = await new Browser().signIn("admin");
  const st = await ad.req("POST", `${C}/sessions/${job}/steer`, { step_id: "p2", text: words, review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(st.status, 201, st.text);
  const child = st.json.steer.child_job_id;
  // the workbench: carol's timeline (the tester's repro) and the contract reads naming either job
  const ca = await new Browser().signIn("carol");
  for (const p of [`${C}/timeline?limit=500`, `${C}/sessions/${child}`, `${C}/jobs?limit=200&kinds=research`]) {
    const r = await ca.req("GET", p);
    assertEquals(r.status, 200, `${p}: ${r.text.slice(0, 200)}`);
    assert(!r.text.includes(words), `carol reads the admin's steer text at ${p}`);
  }
  const adt = await ad.req("GET", `${C}/timeline?limit=500`);
  assert(adt.text.includes(words), "the admin (who may act on the service job) reads it in the timeline");
  // the research service's own reads, on behalf of carol (OWUI's key and the workspace's key)
  const reads = [`/research/jobs/${job}/tree`, `/research/jobs/${job}/events`, `/research/jobs/${job}`, `/research/jobs/${child}`,
    `/research/jobs/${child}/tree`, `/research/jobs/${child}/events`];
  for (const [who, key] of [["owui", K.owui], ["workspace", K.ws]] as const) {
    for (const p of reads) {
      const r = await rs("GET", p, key, { "x-on-behalf-of": sub("carol") });
      assertEquals(r.status, 200, `${who} ${p}: ${r.status}`);
      assert(!r.text.includes(words), `${who} on behalf of carol: the steer text at ${p}`);
      assert(!/"(rooted_)?step_id":"[^"]+"/.test(r.text) && !r.text.includes('"p2"'), `${who} on behalf of carol: a step id at ${p}: ${r.text.slice(0, 300)}`);
    }
  }
  // round 4 (tester t-p4b-sessions3): every step id of the tree, searched UNQUOTED in the whole body (a step
  // id in prose - learning_records' deviation / steer - is a step id too), at the tester's seven doors
  const steps = (await sql<{ s: string }>(
    `SELECT DISTINCT s FROM (
       SELECT step_id AS s FROM public.research_job_events WHERE root_job_id = $1::uuid
       UNION SELECT rooted_step_id FROM public.research_jobs WHERE coalesce(root_job_id, id) = $1::uuid
       UNION SELECT step_id FROM public.research_steers WHERE root_job_id = $1::uuid) x WHERE s IS NOT NULL`, [job])).map((r) => r.s);
  assert(steps.includes("p2"), `the tree's step ids: ${steps}`);
  const stepIn = (text: string) => steps.filter((s) => new RegExp(`(^|[^A-Za-z0-9_-])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_-]|$)`).test(text));
  const doors: [string, string, Record<string, string>][] = [
    ["owui on behalf of carol", K.owui, { "x-on-behalf-of": sub("carol") }],
    ["workspace on behalf of carol", K.ws, { "x-on-behalf-of": sub("carol") }],
    ["workspace on behalf of dave", K.ws, { "x-on-behalf-of": sub("dave") }],
    ["workspace on behalf of the admin, no admin flag", K.ws, { "x-on-behalf-of": sub("admin") }],
    ["owui, no user", K.owui, {}],
    ["notebook key", K.nb, {}],
    ["shared key", K.shared, {}],
  ];
  // round 5 (review r-p4b-sessions B1): SHARED output is never rewritten - plant step-id-looking words and an
  // s3 URL in the job's own research output; a non-actor reads it byte-identical to the owner
  const shared = { synthesis: `Per ${steps[0]} guidance see https://s3.amazonaws.com/b/p2.pdf and the s1 appendix (p2 tier).`, outcome: "answered",
    cited_sources: [{ title: "s1 appendix p2", url: "https://s3.us-east-1.amazonaws.com/p2/x.pdf" }], reuse_claims: [{ id: "c-s14", text: "AWS s3 buckets are p2-tier" }] };
  await sql(`UPDATE public.research_jobs SET result = $2::jsonb WHERE id = $1`, [job, JSON.stringify(shared)]);
  const ownerRead = await rs("GET", `/research/jobs/${job}`, K.ao);
  for (const [who, key, h] of doors) {
    for (const p of reads) {
      const r = await rs("GET", p, key, h);
      assertEquals(r.status, 200, `${who} ${p}: ${r.status}`);
      // step ids: no step_id / rooted_step_id key at all, and none in the only prose that names a step
      assert(!/"(rooted_)?step_id"\s*:/.test(r.text), `${who} ${p}: a step id key: ${r.text.slice(0, 300)}`);
      for (const rec of (r.json.learning_records ?? []) as { deviation?: string; steer?: string }[]) {
        const hit = [...stepIn(rec.deviation ?? ""), ...stepIn(rec.steer ?? "")];
        assertEquals(hit, [], `${who} ${p}: step id(s) ${hit} in learning_records prose: ${JSON.stringify(rec).slice(0, 300)}`);
      }
      if (who !== "workspace on behalf of the admin, no admin flag") assert(!r.text.includes(words), `${who} ${p}: the steer text`);
    }
    // the positive control: the shared result reads exactly as its owner reads it
    const d = await rs("GET", `/research/jobs/${job}`, key, h);
    for (const k of ["synthesis", "cited_sources", "reuse_claims"] as const) {
      assertEquals(d.json.result?.[k], ownerRead.json.result?.[k], `${who}: the shared ${k} was rewritten`);
    }
    assert(d.text.includes("https://s3.amazonaws.com/b/p2.pdf"), `${who}: the cited URL reads as written`);
  }
  // who may see it: the service that owns the job, and an admin (asserted by the workspace key only)
  const own = await rs("GET", `/research/jobs/${job}/tree`, K.ao);
  assert(own.text.includes(words), "the owning service reads its tree's steer");
  const adm = await rs("GET", `/research/jobs/${job}/tree`, K.ws, { "x-on-behalf-of": sub("admin"), "x-actor-admin": "1" });
  assert(adm.text.includes(words), "an admin (the workspace key asserting it) reads it");
  const forged = await rs("GET", `/research/jobs/${job}/tree`, K.owui, { "x-on-behalf-of": sub("carol"), "x-actor-admin": "1" });
  assertEquals(forged.status, 403, "no key but the workspace's asserts an admin on a read either");
} });

Deno.test({ name: "S15 research_cancels: the grants refuse UPDATE / DELETE / TRUNCATE to service_role (not only the trigger)", ...opts, fn: async () => {
  const g = await sql<{ p: string; ok: boolean }>(
    `SELECT p, has_table_privilege('service_role', 'public.research_cancels', p) AS ok FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p`);
  assertEquals(Object.fromEntries(g.map((r) => [r.p, r.ok])), { SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false });
} });

Deno.test({ name: "S16 rwr-shell-nav: `mine` is computed on the server from the caller's subject - alice's card is mine for alice only; an admin may act on a service job without owning it", ...opts, fn: async () => {
  const L = await lab();
  const view = async (who: string) => (await cardsOf(await new Browser().signIn(who)));
  const alice = await view("alice"), bob = await view("bob"), admin = await view("admin");
  assertEquals(alice.get(L.jobs.owui).mine, true, "alice's own card is mine for alice");
  assertEquals(bob.get(L.jobs.owui).mine, false, "...not for bob");
  assertEquals(admin.get(L.jobs.owui).mine, false, "...and not for an admin who is not alice");
  assertEquals(admin.get(L.jobs.owui).can_act, false, "(an admin may not act on a user's job either)");
  assertEquals([admin.get(L.jobs.nb).can_act, admin.get(L.jobs.nb).mine], [true, false], "a service's job: the admin may act on it, yet it is not theirs");
  assertEquals(alice.get(L.jobs.nb).mine, false);
  for (const [name, v] of [["alice", alice], ["bob", bob], ["admin", admin]] as const) {
    for (const c of v.values()) assertEquals(typeof c.mine, "boolean", `${name}: every card carries mine`);
  }
} });

// ── rw-research-run-steer ────────────────────────────────────────────────────────────────────────────────────────────────
// A run started from the Start dialog is a DERIVED job with no research_prompts row; whose it is lives in its user-start
// hand-back (a table no app role reads), read through run_started_by - by the workbench's card and by the research service's
// may-act check alike. Planted here the way the boundary writes it (research_runs_integration_test's shape).
const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");
async function plantStarted(owner: string, kind: "chat" | "document" | "idea" | "gmail" | "google_activity" | "brainstorm", purpose = "user-start", status = "running"): Promise<string> {
  const id = crypto.randomUUID();
  const terminal = status === "done" || status === "cancelled";
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, anchor, caller, request_kind, boundary, progress, started_at${terminal ? ", finished_at" : ""})
             VALUES ($1, $4, 'workspace', $2, $2, 'boundary', 'derived', $3, '{"phase":"searching"}', ${status === "queued" ? "NULL" : "now()"}${terminal ? ", now()" : ""})`,
    [id, `A public question formed by the boundary ${rnd()}?`, JSON.stringify({ version: "b1", lexicon: hex64(), verdict_id: hex64(), topic: "lab" }), status]);
  const inlet = kind === "chat" ? `chat-${rnd()}` : kind === "document" ? `documents/${owner}/${rnd()}.md#s1` : crypto.randomUUID();
  if (kind === "idea" || kind === "brainstorm") { // slot 580 binds an idea hand-back to a real idea of its owner
    await sql(`INSERT INTO public.ideas (id, title, owner_sub) VALUES ($1::uuid, $2, $3)`, [inlet, `Planted idea ${rnd()}`, owner]);
  }
  await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, $2, $3, $4, $5, 'queued')`,
    [owner, kind, inlet, purpose, id]);
  await plantEvents(id, 1);
  return id;
}
const steerCount = async (job: string) => Number((await sql(`SELECT count(*)::int AS n FROM public.research_steers WHERE root_job_id = $1`, [job]))[0].n);

Deno.test({ name: "S17 rw-research-run-steer: the person who started a run steers and stops it; nobody else does (404 as a missing id), the default subject and an admin included", ...opts, fn: async () => {
  const L = await lab();
  const run = await plantStarted(sub("alice"), "chat");
  const a = await new Browser().signIn("alice"), bo = await new Browser().signIn("bob"), pr = await new Browser().signIn("prof"), ad = await new Browser().signIn("admin");
  const missing = await bo.req("POST", `${C}/sessions/${crypto.randomUUID()}/steer`, { step_id: "p2", text: "x", review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(missing.status, 404);
  // the card: alice's can_act and mine; nobody else's
  const ac = (await cardsOf(a)).get(run);
  assertEquals([ac?.can_act, ac?.mine], [true, true], "alice's card of her started run");
  for (const [who, b] of [["bob", bo], ["prof", pr], ["admin", ad]] as const) {
    const c = (await cardsOf(b)).get(run);
    assertEquals([c?.can_act, c?.mine, c?.next_steering_point?.step_id ?? null], [false, false, null], `${who}: the foreign view of alice's started run`);
    assert(!JSON.stringify(c).includes('"p2"'), `${who}: no step id on the card`);
    const s = await b.req("POST", `${C}/sessions/${run}/steer`, { step_id: "p2", text: `intrusion ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
    assertEquals([s.status, s.json], [404, missing.json], `${who}: steer is the missing-id 404`);
    const c2 = await b.req("POST", `${C}/sessions/${run}/cancel`, {});
    assertEquals([c2.status, c2.json], [404, missing.json], `${who}: cancel is the missing-id 404`);
    // straight at the research service as that person (the workbench's card is not the only door)
    const direct = await rs("POST", `/research/jobs/${run}/cancel`, K.ws, { "x-on-behalf-of": sub(who) }, {});
    assertEquals(direct.status, 404, `${who}: the research service answers its own 404 (${direct.text})`);
  }
  assertEquals(await steerCount(run), 0, "no steer row written by anyone else");
  assertEquals(Number((await sql(`SELECT count(*)::int AS n FROM public.research_cancels WHERE job_id = $1`, [run]))[0].n), 0, "no cancel row");
  // alice: steer opens a branch (201), recorded as hers
  const own = await a.req("POST", `${C}/sessions/${run}/steer`, { step_id: "p2", text: `focus on loam ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(own.status, 201, own.text);
  assertEquals((await sql(`SELECT actor_sub FROM public.research_steers WHERE id = $1`, [own.json.steer.steer_id]))[0].actor_sub, sub("alice"));
  // bob still reads no steer text on the (public-question) run
  const seen = await bo.req("GET", `${C}/sessions/${run}`);
  assertEquals(seen.status, 200, "a chat-started run is shared research");
  assert(!seen.text.includes("focus on loam"), "bob's read carries no steer text");
  // alice stops it
  const stop = await a.req("POST", `${C}/sessions/${run}/cancel`, {});
  assertEquals(stop.status, 200, stop.text);
  // an ordinary prompt-owned run behaves as before; the default subject still acts on an ownerless root
  assertEquals((await cardsOf(bo)).get(L.jobs.owui)?.can_act, false);
  assertEquals((await cardsOf(a)).get(L.jobs.owui)?.can_act, true, "an ordinary prompt-owned run behaves as before");
  // an OWNERLESS root: no prompt row at all (a job the shared key submits gets a service: prompt row, so it is not ownerless; S8 also
  // cancelled L.jobs.manual). Planted as the legacy rows were: a root with no research_prompts row.
  const ownerless = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query, caller, started_at)
    VALUES ('running', 'manual', $1, 'lab', now()) RETURNING id::text AS id`, [`OwnerlessRoot${rnd()}`]))[0].id;
  await plantEvents(ownerless, 1);
  assertEquals((await sql(`SELECT 1 FROM public.research_prompts WHERE job_id = $1`, [ownerless])).length, 0, "no prompt row");
  assertEquals((await cardsOf(pr)).get(ownerless)?.can_act, true, "the default subject acts on an ownerless root");
  assertEquals((await cardsOf(bo)).get(ownerless)?.can_act, false, "...and nobody else does");
  // leave no promptless root behind for the later migration probe and the isolation sweeps (a lab-only cleanup of this case's own row)
  await sql(`DELETE FROM public.research_job_events WHERE job_id = $1`, [ownerless]);
  await sql(`DELETE FROM public.research_jobs WHERE id = $1`, [ownerless]);
} });

Deno.test({ name: "S18 rw-research-run-steer, option A: a run formed from another person's idea or document is 'no session with this id' to everyone but its owner; shared research stays open", ...opts, fn: async () => {
  const L = await lab();
  const idea = await plantStarted(sub("alice"), "idea", "idea-research");
  const doc = await plantStarted(sub("alice"), "document");
  const chat = await plantStarted(sub("alice"), "chat");
  // coordinator 11-30: personal inlets are private too (Gmail, Google activity, brainstorm); digest research stays shared
  const gmail = await plantStarted(sub("alice"), "gmail", "user-start");
  const gact = await plantStarted(sub("alice"), "google_activity", "user-start");
  const brain = await plantStarted(sub("alice"), "brainstorm", "brainstorm-gap");
  const digest = await plantStarted(sub("alice"), "gmail", "digest-article");
  const a = await new Browser().signIn("alice"), bo = await new Browser().signIn("bob"), pr = await new Browser().signIn("prof"), ad = await new Browser().signIn("admin");
  const missing = await bo.req("GET", `${C}/sessions/${crypto.randomUUID()}`);
  assertEquals(missing.status, 404);
  for (const [what, id] of [["idea", idea], ["document", doc], ["gmail", gmail], ["google_activity", gact], ["brainstorm", brain]] as const) {
    for (const [who, b] of [["bob", bo], ["prof (default subject)", pr], ["admin", ad]] as const) {
      for (const path of [`${C}/sessions/${id}`, `${C}/sessions/${id}/flow`, `${C}/sessions/${id}/stream`]) {
        const r = await b.req("GET", path);
        assertEquals([r.status, r.json], [404, missing.json], `${who}: ${what} run ${path} reads as a missing id`);
      }
    }
    for (const path of [`${C}/sessions/${id}`, `${C}/sessions/${id}/flow`]) assertEquals((await a.req("GET", path)).status, 200, `the owner reads ${path}`);
  }
  // the LIST: no card and no id of a private run for anyone but its owner; the owner and shared runs are listed
  for (const [who, b] of [["bob", bo], ["prof", pr], ["admin", ad]] as const) {
    const list = await b.req("GET", `${C}/sessions?limit=200`);
    for (const id of [idea, doc, gmail, gact, brain]) assert(!list.text.includes(id), `${who}: the session list carries a private run's id`);
    for (const id of [chat, digest]) assert(list.text.includes(id), `${who}: shared research (chat / digest) stays listed`);
  }
  const mine = await a.req("GET", `${C}/sessions?limit=200`);
  for (const id of [idea, doc, gmail, gact, brain]) assert(mine.text.includes(id), "the owner's list carries their own private runs");
  assertEquals((await bo.req("GET", `${C}/sessions/${digest}`)).status, 200, "digest research is shared");
  // shared research (a chat-started run, an OWUI question of alice's) stays open to bob
  for (const path of [`${C}/sessions/${chat}`, `${C}/sessions/${chat}/flow`, `${C}/sessions/${L.jobs.owui}`]) assertEquals((await bo.req("GET", path)).status, 200, `shared: ${path}`);
  // research of alice's idea, and of her document, formed through their own doors (not derived): the same 404
  assertEquals((await bo.req("GET", `${C}/sessions/${L.jobs.idea}`)).status, 404);
  assertEquals((await bo.req("GET", `${C}/sessions/${L.jobs.ws}/flow`)).status, 404, "alice's document research");
} });

Deno.test({ name: "S19 rw-research-run-steer: the owner reads are reachable by no other role and return no one's id", ...opts, fn: async () => {
  const fns = ["run_started_by(uuid,text)", "run_private_to_other(uuid,text)", "run_owned_by(uuid,text)"];
  const roles = await sql<{ r: string; f: string; ok: boolean }>(
    `SELECT r.rolname AS r, f AS f, has_function_privilege(r.rolname, 'public.' || f, 'EXECUTE') AS ok
       FROM pg_roles r, unnest($1::text[]) f
      WHERE r.rolname IN ('ob_workbench', 'ob_app_memory', 'anon', 'authenticated', 'service_role', 'authenticator')`, [fns]);
  const got = (r: string, f: string) => roles.find((x) => x.r === r && x.f === f)?.ok;
  for (const f of fns) {
    assertEquals([got("ob_workbench", f), got("ob_app_memory", f)], [true, true], `${f}: the two services that need it`);
    for (const r of ["anon", "authenticated", "service_role", "authenticator"]) if (got(r, f) !== undefined) assertEquals(got(r, f), false, `${r} may not execute ${f}`);
  }
  assertEquals((await sql(`SELECT count(*)::int AS n FROM pg_proc WHERE proname IN ('run_started_by','run_private_to_other','run_owned_by') AND NOT prosecdef`))[0].n, 0, "both SECURITY DEFINER");
  const rt = await sql<{ f: string; t: string }>(`SELECT proname AS f, prorettype::regtype::text AS t FROM pg_proc WHERE proname IN ('run_started_by','run_private_to_other','run_owned_by') ORDER BY 1`);
  assertEquals(rt, [{ f: "run_owned_by", t: "text" }, { f: "run_private_to_other", t: "boolean" }, { f: "run_started_by", t: "text" }], "a boolean and a three-valued word: never an owner or a job id");
  for (const r of ["ob_workbench", "ob_app_memory", "anon", "authenticated", "service_role"]) {
    if ((await sql(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [r])).length) {
      assertEquals((await sql(`SELECT has_table_privilege($1, 'public.research_handbacks', 'SELECT') AS ok`, [r]))[0].ok, false, `${r} cannot read research_handbacks`);
    }
  }
  // the functions' answers for a derived root, as three subjects
  const run = await plantStarted(sub("alice"), "document");
  const ans = async (who: string) => (await sql<{ s: string; p: boolean }>(`SELECT public.run_started_by($1::uuid, $2) AS s, public.run_private_to_other($1::uuid, $2) AS p`, [run, sub(who)]))[0];
  assertEquals(await ans("alice"), { s: "mine", p: false });
  assertEquals(await ans("bob"), { s: "other", p: true });
  assertEquals(await ans("prof"), { s: "other", p: true });
  assertEquals((await sql(`SELECT public.run_started_by($1::uuid, '') AS s, public.run_private_to_other($1::uuid, NULL) AS p`, [run]))[0], { s: "none", p: false }, "no subject: nothing");
  // run_owned_by: the owner of a private-inlet run (idea-research, no user-start hand-back) is its hand-back owner; nobody else, the default subject included
  const idr = await plantStarted(sub("alice"), "idea", "idea-research");
  const own = async (who: string) => (await sql<{ s: string }>(`SELECT public.run_owned_by($1::uuid, $2) AS s`, [idr, sub(who)]))[0].s;
  assertEquals([await own("alice"), await own("bob"), await own("prof")], ["mine", "other", "other"]);
  const plain = (await lab()).jobs.owui;
  assertEquals((await sql(`SELECT public.run_started_by($1::uuid, $2) AS s`, [plain, sub("bob")]))[0].s, "none", "a run with a prompt row and no hand-back: none");
} });

Deno.test({ name: "S20 rw-research-run-steer: the research service and the workbench give the same can-act answer for the same subject in every run state", ...opts, fn: async () => {
  await lab();
  const subjects = ["bob", "prof", "admin", "alice"] as const; // the owner last: a cancel changes the run
  const browsers = new Map<string, Browser>();
  for (const who of subjects) browsers.set(who, await new Browser().signIn(who));
  for (const status of ["queued", "running", "done", "cancelled"]) {
    const run = await plantStarted(sub("alice"), "chat", "user-start", status);
    for (const who of subjects) {
      const list = await browsers.get(who)!.req("GET", `${C}/sessions?state=recent&limit=200`);
      const card = (list.json.sessions as any[]).find((x) => x.id === run);
      assert(card, `${status}/${who}: the started run is a card`);
      const direct = await rs("POST", `/research/jobs/${run}/cancel`, K.ws, { "x-on-behalf-of": sub(who) }, {});
      assertEquals(direct.status !== 404, card.can_act, `${status}/${who}: the research service (cancel ${direct.status}) and the workbench card (can_act ${card.can_act}) agree`);
      assertEquals(card.can_act, who === "alice", `${status}/${who}: only the starter may act`);
    }
  }
} });


// ===================== TESTER ATTACKS (t-run-steer, attempt 1; not part of the item) =====================
const atkLog = (k: string, v: unknown) => console.log(`ATK ${k}: ${JSON.stringify(v)}`);

Deno.test({ name: "S21 ATK list count: a private run newest in the list does not shrink a non-owner's page (LIMIT before the drop)", ...opts, fn: async () => {
  await lab();
  const bo = await new Browser().signIn("bob");
  const shared = await plantStarted(sub("alice"), "chat");
  await sleep(20);
  const priv = await plantStarted(sub("alice"), "gmail", "user-start");
  const one = await bo.req("GET", `${C}/sessions?limit=1`);
  const two = await bo.req("GET", `${C}/sessions?limit=2`);
  atkLog("bob limit=1 ids", (one.json.sessions as any[]).map((s) => s.id));
  atkLog("bob limit=2 ids", (two.json.sessions as any[]).map((s) => s.id));
  atkLog("planted shared/private", [shared, priv]);
  assert(!one.text.includes(priv) && !two.text.includes(priv), "the private id itself is not listed");
  assertEquals((one.json.sessions as any[]).length, 1, "bob asked for one card while shared running sessions exist: an empty page says a private run is the newest");
} });

Deno.test({ name: "S22 ATK other lists naming a session id: GET /jobs (contract_jobs) and GET /timeline (contract_timeline) carry no private run's id", ...opts, fn: async () => {
  await lab();
  const runs: Record<string, string> = {
    document: await plantStarted(sub("alice"), "document"),
    gmail: await plantStarted(sub("alice"), "gmail", "user-start"),
    brainstorm: await plantStarted(sub("alice"), "brainstorm", "brainstorm-gap"),
    idea: await plantStarted(sub("alice"), "idea", "idea-research"),
  };
  const bo = await new Browser().signIn("bob");
  const found: string[] = [];
  const jobs = await bo.req("GET", `${C}/jobs?kinds=research&limit=200`);
  const tl = await bo.req("GET", `${C}/timeline?limit=500`);
  atkLog("jobs status / timeline status", [jobs.status, tl.status]);
  for (const [k, id] of Object.entries(runs)) {
    if (jobs.text.includes(id)) found.push(`jobs:${k}`);
    if (tl.text.includes(id)) found.push(`timeline:${k}`);
  }
  atkLog("private ids bob reads", found);
  const row = ((jobs.json.jobs as any[]) ?? []).find((j) => j.id === runs.gmail);
  atkLog("bob's /jobs row of alice's gmail run", row ?? null);
  const trow = ((tl.json.events as any[]) ?? []).filter((e) => e.ref === runs.brainstorm);
  atkLog("bob's /timeline rows of alice's brainstorm run", trow);
  assertEquals(found, [], "a non-owner reads a private run's id in another list");
} });

Deno.test({ name: "S23 ATK other per-id routes: coverage and research/runs answer the missing-id 404 for a private run", ...opts, fn: async () => {
  await lab();
  const runs: Record<string, string> = {
    document: await plantStarted(sub("alice"), "document"),
    gmail: await plantStarted(sub("alice"), "gmail", "user-start"),
    brainstorm: await plantStarted(sub("alice"), "brainstorm", "brainstorm-gap"),
  };
  const bo = await new Browser().signIn("bob");
  const miss = crypto.randomUUID();
  const mc = await bo.req("GET", `${C}/sessions/${miss}/coverage`);
  const mr = await bo.req("GET", `${C}/research/runs/${miss}`);
  atkLog("missing coverage / run", [mc.status, mc.json, mr.status, mr.json]);
  const diffs: string[] = [];
  for (const [k, id] of Object.entries(runs)) {
    const c = await bo.req("GET", `${C}/sessions/${id}/coverage`);
    const r = await bo.req("GET", `${C}/research/runs/${id}`);
    atkLog(`bob coverage/run ${k}`, [c.status, r.status, c.text.slice(0, 160)]);
    if (c.status !== mc.status || JSON.stringify(c.json) !== JSON.stringify(mc.json)) diffs.push(`coverage:${k}:${c.status}`);
    if (r.status !== mr.status || JSON.stringify(r.json) !== JSON.stringify(mr.json)) diffs.push(`run:${k}:${r.status}`);
  }
  assertEquals(diffs, [], "a per-id route tells a private run from a missing one");
} });

Deno.test({ name: "S24 ATK steering verbs on a private non-user-start run: the default subject, bob and the admin get the missing-id 404 (brainstorm-gap, idea-research)", ...opts, fn: async () => {
  await lab();
  const missing = await (await new Browser().signIn("bob")).req("POST", `${C}/sessions/${crypto.randomUUID()}/steer`, { step_id: "p2", text: "x", review: { state: "typed", ref: crypto.randomUUID() } });
  const bad: string[] = [];
  for (const [kind, purpose] of [["brainstorm", "brainstorm-gap"], ["idea", "idea-research"]] as const) {
    for (const who of ["prof", "bob", "admin"]) {
      const run = await plantStarted(sub("alice"), kind, purpose);
      const b = await new Browser().signIn(who);
      const card = (await b.req("GET", `${C}/sessions?limit=200`)).json.sessions?.find((x: any) => x.id === run);
      const s = await b.req("POST", `${C}/sessions/${run}/steer`, { step_id: "p2", text: `atk ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
      const c = await b.req("POST", `${C}/sessions/${run}/cancel`, {});
      const direct = await rs("POST", `/research/jobs/${run}/cancel`, K.ws, { "x-on-behalf-of": sub(who) }, {});
      const rows = await steerCount(run);
      const cancels = Number((await sql(`SELECT count(*)::int AS n FROM public.research_cancels WHERE job_id = $1`, [run]))[0].n);
      atkLog(`${kind}/${purpose} as ${who}`, { listed: !!card, steer: s.status, steerBody: s.text.slice(0, 300), cancel: c.status, direct: direct.status, steerRows: rows, cancelRows: cancels });
      if (s.status !== 404 || JSON.stringify(s.json) !== JSON.stringify(missing.json)) bad.push(`${kind}/${who}:steer ${s.status}`);
      if (c.status !== 404) bad.push(`${kind}/${who}:cancel ${c.status}`);
      if (direct.status !== 404) bad.push(`${kind}/${who}:research-service cancel ${direct.status}`);
    }
  }
  assertEquals(bad, [], "a non-owner acts on (or learns of) another person's private run");
} });

Deno.test({ name: "S25 ATK a branch of a private run: bob's session / flow / stream of the CHILD id are the missing-id 404", ...opts, fn: async () => {
  await lab();
  const run = await plantStarted(sub("alice"), "document");
  const a = await new Browser().signIn("alice"), bo = await new Browser().signIn("bob");
  const st = await a.req("POST", `${C}/sessions/${run}/steer`, { step_id: "p2", text: `branch ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
  assertEquals(st.status, 201, st.text);
  const child = String(st.json.steer.child_job_id);
  const missing = await bo.req("GET", `${C}/sessions/${crypto.randomUUID()}`);
  const out: unknown[] = [];
  for (const p of [`${C}/sessions/${child}`, `${C}/sessions/${child}/flow`, `${C}/sessions/${child}/stream`]) {
    const r = await bo.req("GET", p);
    out.push([p.split("/").slice(-1)[0], r.status]);
    assertEquals([r.status, r.json], [404, missing.json], `bob ${p}`);
  }
  const jobs = await bo.req("GET", `${C}/jobs?kinds=research&limit=200`);
  atkLog("child reads / child id in bob's /jobs", [out, jobs.text.includes(child)]);
} });

Deno.test({ name: "S26 ATK a root with a prompt row AND a user-start hand-back naming someone else: the prompt rule wins", ...opts, fn: async () => {
  const L = await lab();
  const j = L.jobs.owui; // alice's prompt-owned run
  await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, 'chat', $2, 'user-start', $3, 'queued')`, [sub("bob"), `chat-${rnd()}`, j]);
  const res: Record<string, unknown> = {};
  for (const who of ["bob", "alice", "prof"]) {
    const b = await new Browser().signIn(who);
    const card = (await b.req("GET", `${C}/sessions?state=recent&limit=200`)).json.sessions?.find((x: any) => x.id === j);
    const fn = (await sql<{ s: string }>(`SELECT public.run_started_by($1::uuid, $2) AS s`, [j, sub(who)]))[0].s;
    res[who] = { listed: !!card, can_act: card?.can_act, mine: card?.mine, started_by: fn };
  }
  atkLog("prompt row + foreign hand-back", res);
  await sql(`DELETE FROM public.research_handbacks WHERE job_id = $1 AND owner_sub = $2`, [j, sub("bob")]);
  assertEquals((res.bob as any).can_act, false, "bob's hand-back on alice's prompt-owned run gives bob nothing");
  assertEquals((res.alice as any).can_act, true, "the prompt owner still acts");
} });

Deno.test({ name: "S27 ATK purpose edge: personal kinds under a digest purpose stay shared", ...opts, fn: async () => {
  await lab();
  const bo = await new Browser().signIn("bob");
  const out: Record<string, number> = {};
  for (const [kind, purpose] of [["gmail", "digest-article"], ["gmail", "digest-gap"], ["google_activity", "digest-article"], ["brainstorm", "digest-gap"]] as const) {
    const id = await plantStarted(sub("alice"), kind, purpose);
    out[`${kind}/${purpose}`] = (await bo.req("GET", `${C}/sessions/${id}`)).status;
  }
  atkLog("digest purposes, bob's session status", out);
  for (const v of Object.values(out)) assertEquals(v, 200);
} });

Deno.test({ name: "S29 ATK (informational, F5) the research service's own job routes as bob through the workspace key", ...opts, fn: async () => {
  await lab();
  const priv = await plantStarted(sub("alice"), "gmail", "user-start");
  const list = await rs("GET", `/research/jobs?limit=200`, K.ws, { "x-on-behalf-of": sub("bob") });
  const one = await rs("GET", `/research/jobs/${priv}`, K.ws, { "x-on-behalf-of": sub("bob") });
  const miss = await rs("GET", `/research/jobs/${crypto.randomUUID()}`, K.ws, { "x-on-behalf-of": sub("bob") });
  atkLog("rs list has private id / one / missing", [list.status, list.text.includes(priv), one.status, one.text.slice(0, 160), miss.status]);
} });

const ATK_INIT_780 = "-- ============================================================\n-- Who started a research run (research-workbench-redesign rw-research-run-steer). SLOT 780 (compose mounts it as\n-- 780-init-run-owner.sql); it reads slot 420's research_handbacks and changes\n-- none of it, and needs slot 480's ob_workbench role and the research service's ob_app_memory role to grant to.\n--\n-- Why: a run started from the Start dialog is a DERIVED job with no research_prompts row (slot 420: its question is public),\n-- so \"whose run is this\" was answered by research_prompts alone - and a signed-in person other than the default subject\n-- could not steer or stop their own started run, while the default subject could steer anyone's. The owner of a started run\n-- is its user-start hand-back's owner_sub, a table no app role can read. These two functions are the ONE way both services\n-- (the research service's may-act check, the workbench's card and the run list) read it, so the rule cannot drift:\n--\n--   * run_started_by(p_job, p_sub) -> 'mine' | 'other' | 'none'\n--       the user-start hand-back of p_job's ROOT: 'mine' when p_sub started it, 'other' when someone else did, 'none' when\n--       the root has no user-start hand-back. It names no person and no id: the caller only learns whether it is theirs.\n--   * run_private_to_other(p_job, p_sub) -> boolean\n--       the root's research was formed from someone else's personal inlet: an IDEA, DOCUMENT, Gmail item, Google activity item or\n--       BRAINSTORM (a hand-back of that kind, owned by another person than p_sub). Digest research (purposes digest-article,\n--       digest-gap) is general knowledge and stays shared. Reads of a session / its flow answer \"not found\" for it (operator\n--       decision 2026-11-29, option A).\n--   * run_owned_by(p_job, p_sub) -> 'mine' | 'other' | 'none'\n--       who may ACT on the run: the user-start OR personal-inlet hand-back's owner (so an idea-research or brainstorm-gap run is\n--       acted on by its owner alone, not by the default subject). The steer, cancel and card read this one.\n--   All SECURITY DEFINER, search_path public, pg_temp; EXECUTE for ob_workbench and ob_app_memory only; no table right is granted.\n--\n--   psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -f init-run-owner.sql\n-- Refused (nothing changed) unless slot 420 is applied. Idempotent. One transaction. Live: psql -f BEFORE the new workbench and\n-- research images, a fresh DB backup first. Revert: revert-run-owner.sql (after the previous images are back).\n-- ============================================================\nBEGIN;\nSET LOCAL lock_timeout = '10s';\nSET LOCAL client_min_messages = warning;\nDO $$\nBEGIN\n    IF to_regclass('public.research_handbacks') IS NULL OR to_regclass('public.research_jobs') IS NULL THEN\n        RAISE EXCEPTION 'run owner: slot 420 (init-request-boundary.sql) must be applied first' USING ERRCODE = '55000';\n    END IF;\nEND $$;\n\nCREATE OR REPLACE FUNCTION public.run_started_by(p_job UUID, p_sub TEXT)\nRETURNS TEXT\nLANGUAGE sql STABLE\nSECURITY DEFINER\nSET search_path = public, pg_temp\nAS $$\n    SELECT CASE\n             WHEN p_job IS NULL OR p_sub IS NULL OR btrim(p_sub) = '' THEN 'none'\n             WHEN EXISTS (SELECT 1 FROM public.research_handbacks h\n                           WHERE h.purpose = 'user-start' AND h.owner_sub = p_sub\n                             AND h.job_id = (SELECT coalesce(j.root_job_id, j.id) FROM public.research_jobs j WHERE j.id = p_job)) THEN 'mine'\n             WHEN EXISTS (SELECT 1 FROM public.research_handbacks h\n                           WHERE h.purpose = 'user-start'\n                             AND h.job_id = (SELECT coalesce(j.root_job_id, j.id) FROM public.research_jobs j WHERE j.id = p_job)) THEN 'other'\n             ELSE 'none'\n           END\n$$;\n\nCREATE OR REPLACE FUNCTION public.run_private_to_other(p_job UUID, p_sub TEXT)\nRETURNS BOOLEAN\nLANGUAGE sql STABLE\nSECURITY DEFINER\nSET search_path = public, pg_temp\nAS $$\n    SELECT p_job IS NOT NULL AND coalesce(btrim(p_sub), '') <> ''\n       AND EXISTS (SELECT 1 FROM public.research_handbacks h\n                    WHERE h.inlet_kind IN ('idea', 'document', 'gmail', 'google_activity', 'brainstorm')\n                      AND h.purpose NOT IN ('digest-article', 'digest-gap') AND h.owner_sub <> p_sub\n                      AND h.job_id = (SELECT coalesce(j.root_job_id, j.id) FROM public.research_jobs j WHERE j.id = p_job))\n$$;\n\n-- who OWNS a root run for acting on it (steer, cancel): its user-start hand-back's owner, OR the owner of the personal-inlet\n-- hand-back it was formed from (idea, document, Gmail, Google activity, brainstorm - never a digest purpose). A derived run\n-- of a private purpose (idea-research, brainstorm-gap) has no user-start hand-back, and without this it fell to the ownerless\n-- default-subject rule: the default subject could act on another person's idea run. 'none' only when neither exists.\nCREATE OR REPLACE FUNCTION public.run_owned_by(p_job UUID, p_sub TEXT)\nRETURNS TEXT\nLANGUAGE sql STABLE\nSECURITY DEFINER\nSET search_path = public, pg_temp\nAS $$\n    WITH r AS (SELECT coalesce(j.root_job_id, j.id) AS root FROM public.research_jobs j WHERE j.id = p_job),\n         o AS (SELECT h.owner_sub FROM public.research_handbacks h JOIN r ON h.job_id = r.root\n                WHERE h.purpose = 'user-start'\n                   OR (h.inlet_kind IN ('idea', 'document', 'gmail', 'google_activity', 'brainstorm')\n                       AND h.purpose NOT IN ('digest-article', 'digest-gap')))\n    SELECT CASE\n             WHEN p_job IS NULL OR p_sub IS NULL OR btrim(p_sub) = '' THEN 'none'\n             WHEN EXISTS (SELECT 1 FROM o WHERE o.owner_sub = p_sub) THEN 'mine'\n             WHEN EXISTS (SELECT 1 FROM o) THEN 'other'\n             ELSE 'none'\n           END\n$$;\n\nDO $$\nDECLARE r RECORD; f TEXT;\nBEGIN\n    FOREACH f IN ARRAY ARRAY['run_started_by(uuid,text)', 'run_private_to_other(uuid,text)', 'run_owned_by(uuid,text)'] LOOP\n        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);\n        FOR r IN SELECT DISTINCT ro.rolname AS grantee\n                   FROM pg_proc pr, aclexplode(pr.proacl) a JOIN pg_roles ro ON ro.oid = a.grantee\n                  WHERE pr.oid = ('public.' || f)::regprocedure AND NOT ro.rolsuper AND ro.oid <> pr.proowner\n                    AND ro.rolname NOT IN ('ob_workbench', 'ob_app_memory') LOOP\n            EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM %I', f, r.grantee);\n        END LOOP;\n        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_workbench') THEN\n            EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO ob_workbench', f);\n        END IF;\n        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN\n            EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO ob_app_memory', f);\n        END IF;\n    END LOOP;\nEND $$;\nCOMMENT ON FUNCTION public.run_started_by(UUID, TEXT) IS 'rw-research-run-steer: whether p_sub started the root run of p_job from the Start dialog: mine | other | none (names no one). ob_workbench and ob_app_memory only.';\nCOMMENT ON FUNCTION public.run_owned_by(UUID, TEXT) IS 'rw-research-run-steer: who may act on the root run of p_job: its user-start hand-back owner or its personal-inlet hand-back owner (mine | other | none; names no one). ob_workbench and ob_app_memory only.';\nCOMMENT ON FUNCTION public.run_private_to_other(UUID, TEXT) IS 'rw-research-run-steer: the root run of p_job was formed from another person''s idea or document (a hand-back of that kind owned by someone else than p_sub). ob_workbench and ob_app_memory only.';\n\nSET LOCAL client_min_messages = notice;\nDO $$ BEGIN RAISE NOTICE 'run owner: run_started_by, run_owned_by and run_private_to_other are in place (ob_workbench and ob_app_memory execute them; no table right was granted)'; END $$;\nCOMMIT;\n";
Deno.test({ name: "S28 ATK 780 absent: every read and act fails closed (no 200, no act), then re-applied", ...opts, fn: async () => {
  await lab();
  const priv = await plantStarted(sub("alice"), "document");
  const chat = await plantStarted(sub("alice"), "chat");
  const bo = await new Browser().signIn("bob"), pr = await new Browser().signIn("prof"), a = await new Browser().signIn("alice");
  await sql(`DROP FUNCTION IF EXISTS public.run_started_by(UUID, TEXT); DROP FUNCTION IF EXISTS public.run_private_to_other(UUID, TEXT); DROP FUNCTION IF EXISTS public.run_owned_by(UUID, TEXT)`);
  try {
    const out: Record<string, unknown> = {};
    for (const [k, b, p, m] of [
      ["bob session priv", bo, `${C}/sessions/${priv}`, "GET"], ["bob flow priv", bo, `${C}/sessions/${priv}/flow`, "GET"],
      ["bob stream priv", bo, `${C}/sessions/${priv}/stream`, "GET"], ["bob list", bo, `${C}/sessions?limit=200`, "GET"],
      ["prof steer chat", pr, `${C}/sessions/${chat}/steer`, "POST"], ["prof cancel chat", pr, `${C}/sessions/${chat}/cancel`, "POST"],
      ["alice runs list", a, `${C}/research/runs`, "GET"],
    ] as const) {
      const r = await (b as Browser).req(m, p, m === "POST" ? (p.endsWith("steer") ? { step_id: "p2", text: "x", review: { state: "typed", ref: crypto.randomUUID() } } : {}) : undefined);
      out[k] = [r.status, r.text.slice(0, 120)];
      assert(r.status !== 200 && r.status !== 201, `${k}: ${r.status} with 780 absent`);
      if (k === "bob list") assert(!r.text.includes(priv), "the private id with 780 absent");
    }
    for (const who of ["prof", "bob", "admin"]) {
      const d = await rs("POST", `/research/jobs/${chat}/cancel`, K.ws, { "x-on-behalf-of": sub(who) }, {});
      out[`rs cancel ${who}`] = [d.status, d.text.slice(0, 120)];
      assert(d.status !== 200, `research service cancel as ${who} with 780 absent: ${d.status}`);
    }
    out.cancelRows = Number((await sql(`SELECT count(*)::int AS n FROM public.research_cancels WHERE job_id = $1`, [chat]))[0].n);
    atkLog("780 absent", out);
    assertEquals(out.cancelRows, 0);
  } finally {
    await sql(ATK_INIT_780);
  }
  assertEquals((await a.req("GET", `${C}/sessions/${priv}`)).status, 200, "re-applied: the owner reads again");
  assertEquals((await bo.req("GET", `${C}/sessions/${priv}`)).status, 404, "re-applied: bob 404 again");
} });


// ===================== TESTER ATTACKS (t2-run-steer, attempt 2; not part of the item) =====================
// Live shape: a Start-dialog run as boundary.ts writes it (origin manual, caller boundary, options public_links /
// queue_origin, request_kind derived), its hand-back through slot 420's own writer (handback_open), and a finished run's
// filed / persist links (result.curator.claims.filed, result.curator.persist.synthesis_id, metrics.credibility) to a
// shared research_synthesis source and claim.
async function plantLive(owner: string, kind: string, purpose: string, status = "done") {
  const terminal = status === "done" || status === "cancelled";
  const syn = (await sql<{ id: string }>(`INSERT INTO public.sources (title, content, content_type, research_key) VALUES ($1, 'a shared report', 'research_synthesis', $2) RETURNING id::text AS id`,
    [`Atk2 report ${rnd()}`, `atk2-${rnd()}`]))[0].id;
  const claim = (await sql<{ id: string }>(`INSERT INTO public.claims (text) VALUES ($1) RETURNING id::text AS id`, [`Atk2 filed claim ${rnd()}`]).catch(() => [{ id: "" }]))[0].id;
  const result = { claims: [], curator: { claims: { filed: claim ? [claim] : [] }, persist: { synthesis_id: syn } } };
  const id = (await sql<{ id: string }>(
    `INSERT INTO public.research_jobs (status, origin, caller, query, anchor, options, request_kind, boundary, progress, result, metrics, started_at, finished_at)
     VALUES ($1, 'manual', 'boundary', $2, $2, '{"public_links":[],"queue_origin":"manual"}'::jsonb, 'derived', $3::jsonb, '{"phase":"searching"}'::jsonb, $4::jsonb,
             '{"credibility":{"value":0.7,"claims":1,"below_floor":0,"judged_lines":1}}'::jsonb, now(), ${terminal ? "now()" : "NULL"}) RETURNING id::text AS id`,
    [status, `A public question formed by the boundary ${rnd()}?`, JSON.stringify({ version: "b1", lexicon: hex64(), verdict_id: hex64(), topic: "lab" }), JSON.stringify(result)]))[0].id;
  const inlet = kind === "chat" ? `chat-${rnd()}` : kind === "document" ? `documents/${owner}/${rnd()}.md#s1` : crypto.randomUUID();
  if (kind === "idea" || kind === "brainstorm") {
    // slot 580 binds an idea hand-back to a real idea of its owner
    await sql(`INSERT INTO public.ideas (id, title, owner_sub) VALUES ($1::uuid, $2, $3)`, [inlet, `Atk2 idea ${rnd()}`, owner]).catch(() => {});
  }
  try {
    await sql(`SELECT public.handback_open($1, $2, $3, 1, $4, $5::uuid, 'queued', '{}'::jsonb, NULL::jsonb, '{}'::jsonb)`, [owner, kind, inlet, purpose, id]);
  } catch (e) {
    atkLog(`handback_open refused ${kind}/${purpose}, planted directly`, String(e).slice(0, 160));
    await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, $2, $3, $4, $5, 'queued')`, [owner, kind, inlet, purpose, id]);
  }
  await plantEvents(id, 1);
  return { id, syn, claim };
}

Deno.test({ name: "S30 ATK2 GET /trail (contract_trail) leads: no private run's job_id", ...opts, fn: async () => {
  await lab();
  const priv: Record<string, string> = {
    document: (await plantLive(sub("alice"), "document", "user-start")).id,
    gmail: (await plantLive(sub("alice"), "gmail", "user-start")).id,
    brainstorm: (await plantLive(sub("alice"), "brainstorm", "brainstorm-gap")).id,
    idea: (await plantLive(sub("alice"), "idea", "idea-research")).id,
  };
  const shared = (await plantLive(sub("alice"), "chat", "user-start")).id;
  const found: Record<string, string[]> = {};
  for (const who of ["bob", "prof", "admin", "alice"]) {
    const b = await new Browser().signIn(who);
    const t = await b.req("GET", `${C}/trail?limit=500`);
    found[who] = [`status ${t.status}`, `shared:${t.text.includes(shared)}`, ...Object.entries(priv).filter(([, id]) => t.text.includes(id)).map(([k]) => k)];
  }
  atkLog("trail: private run ids read (positive control shared:true)", found);
  for (const who of ["bob", "prof", "admin"]) assertEquals(found[who].slice(2), [], `${who} reads a private run's id in /trail leads`);
} });

Deno.test({ name: "S31 ATK2 GET /reports/{id}/credibility: the report a private run persisted does not name the run", ...opts, fn: async () => {
  await lab();
  const out: Record<string, unknown> = {};
  const bad: string[] = [];
  const bo = await new Browser().signIn("bob");
  for (const [kind, purpose] of [["gmail", "user-start"], ["document", "user-start"], ["brainstorm", "brainstorm-gap"], ["chat", "user-start"]] as const) {
    const r = await plantLive(sub("alice"), kind, purpose);
    const c = await bo.req("GET", `${C}/reports/${r.syn}/credibility`);
    out[`${kind}/${purpose}`] = [c.status, c.json?.job_id === r.id ? "JOB_ID=RUN" : c.json?.job_id ?? null];
    if (kind !== "chat" && c.text.includes(r.id)) bad.push(`${kind}:${purpose}`);
  }
  atkLog("credibility as bob", out);
  assertEquals(bad, [], "bob reads a private run's id from the credibility of the report it persisted");
} });

Deno.test({ name: "S32 ATK2 rooms: bob cannot open a room on a private run (201 vs 404) nor read its card through the room", ...opts, fn: async () => {
  await lab();
  const bo = await new Browser().signIn("bob");
  const miss = await bo.req("POST", `/workbench/rooms`, { subject_kind: "session", subject_id: crypto.randomUUID() });
  const out: Record<string, unknown> = { missing: [miss.status, miss.text.slice(0, 120)] };
  const bad: string[] = [];
  for (const [kind, purpose] of [["gmail", "user-start"], ["document", "user-start"], ["brainstorm", "brainstorm-gap"], ["idea", "idea-research"]] as const) {
    const r = await plantLive(sub("alice"), kind, purpose, "running");
    const q = (await sql<{ q: string }>(`SELECT query AS q FROM public.research_jobs WHERE id = $1`, [r.id]))[0].q;
    const o = await bo.req("POST", `/workbench/rooms`, { subject_kind: "session", subject_id: r.id });
    let room: { status: number; text: string } = { status: 0, text: "" };
    if (o.json?.room?.id ?? o.json?.id) room = await bo.req("GET", `/workbench/rooms/${o.json?.room?.id ?? o.json?.id}`);
    out[`${kind}/${purpose}`] = { open: o.status, room: room.status, query: room.text.includes(q), id: room.text.includes(r.id), body: room.text.slice(0, 300) };
    if (o.status !== miss.status) bad.push(`${kind}:open ${o.status}`);
    if (room.text.includes(q)) bad.push(`${kind}:query in room`);
  }
  atkLog("rooms as bob", out);
  assertEquals(bad, [], "a room tells bob a private run exists or shows its card");
} });

Deno.test({ name: "S33 ATK2 count on every list: a private run newest does not shrink /jobs or /timeline pages", ...opts, fn: async () => {
  await lab();
  const bo = await new Browser().signIn("bob");
  await plantLive(sub("alice"), "chat", "user-start", "running");
  await sleep(20);
  const p1 = (await plantLive(sub("alice"), "gmail", "user-start", "running")).id;
  await sleep(20);
  const p2 = (await plantLive(sub("alice"), "brainstorm", "brainstorm-gap", "running")).id;
  const res: Record<string, unknown> = {};
  for (const n of [1, 2]) {
    const j = await bo.req("GET", `${C}/jobs?kinds=research&limit=${n}`);
    const t = await bo.req("GET", `${C}/timeline?limit=${n}`);
    const s = await bo.req("GET", `${C}/sessions?limit=${n}`);
    res[`limit=${n}`] = { jobs: (j.json.jobs ?? []).length, timeline: (t.json.events ?? []).length, sessions: (s.json.sessions ?? []).length,
      leak: [j.text, t.text, s.text].some((x) => x.includes(p1) || x.includes(p2)) };
  }
  atkLog("page sizes as bob with two private runs newest", res);
  for (const n of [1, 2]) {
    const r = res[`limit=${n}`] as { jobs: number; timeline: number; sessions: number; leak: boolean };
    assertEquals([r.jobs, r.sessions, r.leak], [n, n, false], `limit=${n}: a short page or an id`);
    assert(r.timeline === n, `timeline limit=${n}: ${r.timeline}`);
  }
} });

Deno.test({ name: "S34 ATK2 research runs verbs and per-id reads on a private run equal a missing id for bob", ...opts, fn: async () => {
  await lab();
  const bo = await new Browser().signIn("bob");
  const r = await plantLive(sub("alice"), "gmail", "user-start");
  const miss = crypto.randomUUID();
  const out: Record<string, unknown> = {};
  const bad: string[] = [];
  for (const [m, p, body] of [["POST", "archive", {}], ["POST", "unarchive", {}], ["POST", "document", {}], ["GET", "", undefined]] as const) {
    const a = await bo.req(m, `${C}/research/runs/${r.id}${p ? "/" + p : ""}`, body);
    const b = await bo.req(m, `${C}/research/runs/${miss}${p ? "/" + p : ""}`, body);
    out[p || "get"] = [a.status, b.status];
    if (a.status !== b.status || JSON.stringify(a.json) !== JSON.stringify(b.json)) bad.push(`${p || "get"}:${a.status}/${b.status}`);
  }
  for (const p of ["coverage", "flow", "stream", ""]) {
    const a = await bo.req("GET", `${C}/sessions/${r.id}${p ? "/" + p : ""}`);
    const b = await bo.req("GET", `${C}/sessions/${miss}${p ? "/" + p : ""}`);
    out[`sessions/${p}`] = [a.status, b.status];
    if (a.status !== b.status || JSON.stringify(a.json) !== JSON.stringify(b.json)) bad.push(`sessions/${p}:${a.status}/${b.status}`);
  }
  atkLog("per-id as bob (private, missing)", out);
  assertEquals(bad, []);
} });

Deno.test({ name: "S35 ATK2 (F5) the research service's own list and job read: who sees a private run", ...opts, fn: async () => {
  await lab();
  const r = await plantLive(sub("alice"), "gmail", "user-start", "running");
  const miss = crypto.randomUUID();
  const out: Record<string, unknown> = {};
  const leaked: string[] = [];
  for (const [kname, key] of [["ws", K.ws], ["owui", K.owui], ["shared", K.shared], ["ao", K.ao], ["nb", K.nb]] as const) {
    for (const who of ["bob", "prof", ""]) {
      const h: Record<string, string> = who ? { "x-on-behalf-of": sub(who) } : {};
      const l = await rs("GET", `/research/jobs?limit=50`, key, h);
      const one = await rs("GET", `/research/jobs/${r.id}`, key, h);
      const m = await rs("GET", `/research/jobs/${miss}`, key, h);
      out[`${kname}/${who || "none"}`] = { list: l.status, listed: l.text.includes(r.id), one: one.status, missing: m.status };
      if (l.text.includes(r.id)) leaked.push(`${kname}/${who || "none"}: list names the private run`);
      if (one.status !== m.status || one.text !== m.text) leaked.push(`${kname}/${who || "none"}: GET /research/jobs/{id} ${one.status} vs missing ${m.status}`);
      // review 1 R1: /stream and /events too, a private id against a random id, byte for byte (status, content-type, body)
      for (const suffix of ["stream", "events"]) {
        const pr = await fetch(`${RS}/research/jobs/${r.id}/${suffix}`, { headers: { "x-brain-key": key, ...h } });
        const mr = await fetch(`${RS}/research/jobs/${miss}/${suffix}`, { headers: { "x-brain-key": key, ...h } });
        const pt = await pr.text(), mt = await mr.text();
        if (pr.status !== mr.status || pr.headers.get("content-type") !== mr.headers.get("content-type") || pt !== mt) {
          leaked.push(`${kname}/${who || "none"}: /${suffix} ${pr.status} ${pr.headers.get("content-type")} ${JSON.stringify(pt.slice(0, 80))} vs missing ${mr.status} ${mr.headers.get("content-type")} ${JSON.stringify(mt.slice(0, 80))}`);
        }
      }
      const tr = await rs("GET", `/research/jobs/${r.id}/tree`, key, h);
      const tm = await rs("GET", `/research/jobs/${miss}/tree`, key, h);
      if (tr.status !== tm.status || tr.text !== tm.text) leaked.push(`${kname}/${who || "none"}: tree ${tr.status} vs missing ${tm.status}`);
    }
  }
  atkLog("research service routes", out);
  assertEquals(leaked, [], "F5: the research service's own list, job read and tree answer a private run as a missing id, whatever the key");
} });

Deno.test({ name: "S36 ATK2 every steering verb on live-shape private runs: non-owners 404 through both doors (steer, narrow, add-source, cancel); the owner acts", ...opts, fn: async () => {
  await lab();
  const out: Record<string, unknown> = {};
  const bad: string[] = [];
  const bo0 = await new Browser().signIn("bob");
  const missing = await bo0.req("POST", `${C}/sessions/${crypto.randomUUID()}/steer`, { step_id: "p2", text: "x", review: { state: "typed", ref: crypto.randomUUID() } });
  for (const [kind, purpose] of [["gmail", "user-start"], ["google_activity", "user-start"], ["brainstorm", "brainstorm-gap"], ["idea", "idea-research"], ["document", "user-start"]] as const) {
    const r = await plantLive(sub("alice"), kind, purpose, "running");
    for (const who of ["prof", "bob", "admin"]) {
      const b = await new Browser().signIn(who);
      const verbs = {
        steer: await b.req("POST", `${C}/sessions/${r.id}/steer`, { step_id: "p2", text: `atk2 ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } }),
        narrow: await b.req("POST", `${C}/sessions/${r.id}/steer`, { step_id: "p2", text: `atk2 narrow ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() }, contract: { max_sources: 1 } }),
        addsrc: await b.req("POST", `${C}/sessions/${r.id}/steer`, { step_id: "p2", text: `atk2 add ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() }, add_source: { url: "https://example.org/x", title: "x", content: "pasted text" } }),
        cancel: await b.req("POST", `${C}/sessions/${r.id}/cancel`, {}),
      };
      const dSteer = await rs("POST", `/research/jobs/${r.id}/steer`, K.ws, { "x-on-behalf-of": sub(who) }, { step_id: "p2", text: `atk2 direct ${rnd()}` });
      const dCancel = await rs("POST", `/research/jobs/${r.id}/cancel`, K.ws, { "x-on-behalf-of": sub(who) }, {});
      const row: Record<string, number> = { dSteer: dSteer.status, dCancel: dCancel.status };
      for (const [v, x] of Object.entries(verbs)) {
        row[v] = x.status;
        if (x.status !== 404 || (v !== "cancel" && JSON.stringify(x.json) !== JSON.stringify(missing.json))) bad.push(`${kind}/${who}:${v} ${x.status}`);
      }
      if (dSteer.status !== 404) bad.push(`${kind}/${who}:direct steer ${dSteer.status}`);
      if (dCancel.status !== 404) bad.push(`${kind}/${who}:direct cancel ${dCancel.status}`);
      out[`${kind}/${purpose}/${who}`] = row;
    }
    const rows = [await steerCount(r.id), Number((await sql(`SELECT count(*)::int AS n FROM public.research_cancels WHERE job_id = $1`, [r.id]))[0].n)];
    if (rows[0] || rows[1]) bad.push(`${kind}: rows written ${rows}`);
    // the owner acts
    const a = await new Browser().signIn("alice");
    const st = await a.req("POST", `${C}/sessions/${r.id}/steer`, { step_id: "p2", text: `own ${rnd()}`, review: { state: "typed", ref: crypto.randomUUID() } });
    const ca = await a.req("POST", `${C}/sessions/${r.id}/cancel`, {});
    out[`${kind}/${purpose}/alice`] = [st.status, ca.status];
    if (st.status !== 201 || ca.status !== 200) bad.push(`${kind}/alice own: ${st.status}/${ca.status} ${st.text.slice(0, 120)}`);
  }
  atkLog("steering verbs", out);
  assertEquals(bad, []);
} });

// ── rw-boundary-direct (plan 09 PD0e): a question typed into Open WebUI stays its user's ─────────────────────────
// Tests only: slots 420/580/780, origin.ts requestKindOf and OWN_QUERY are built; these pin them. B1 = anchor
// acceptance 2 and 4, B2 = acceptance 3. (The tool's 403 retry - acceptance 1 - is frontend/owui/tools/tests.)
const BD_READS = (id: string) => [`${C}/sessions/${id}`, `${C}/sessions/${id}/flow`, `${C}/timeline?limit=500`, `${C}/jobs?kinds=research&limit=200`, `${C}/sessions?limit=200`];

// A steer or gap branch of `root`, as the research service writes one (research_jobs_branch_shape_check: parent, root, step, anchor).
async function plantBranch(root: string, kind: "steer" | "gap", text: string, anchor: string): Promise<string> {
  const r = await sql<{ id: string }>(
    `INSERT INTO public.research_jobs (status, origin, caller, query, parent_job_id, root_job_id, branch_kind, rooted_step_id, anchor, progress, finished_at)
     SELECT 'done', origin, caller, $2, $1::uuid, $1::uuid, $3, 'p2', $4, '{"phase":"done"}', now() FROM public.research_jobs WHERE id = $1::uuid
     RETURNING id::text`, [root, text, kind, anchor]);
  return r[0].id;
}
const kindOf = async (id: string) => (await sql<{ k: string }>(`SELECT request_kind AS k FROM public.research_jobs WHERE id = $1::uuid`, [id]))[0].k;

Deno.test({ name: "B1 rw-boundary-direct: a typed question's job is direct (Open WebUI's key, the user's subject) or unclassified (the shared key); its prompt reads empty for a second user in every read", ...opts, fn: async () => {
  const L = await lab();
  // acceptance 2: with Open WebUI's own key the job is the signed-in user's: a prompt row with their subject, kind direct
  assertEquals(await kindOf(L.jobs.owui), "direct");
  const own = await sql<{ owner_sub: string; prompt: string }>(`SELECT owner_sub, prompt FROM public.research_prompts WHERE job_id = $1::uuid`, [L.jobs.owui]);
  assertEquals([own[0]?.owner_sub, own[0]?.prompt], [sub("alice"), L.prompts.owui]);
  // acceptance 4: a shared-key caller (not in RESEARCH_SERVICE_CALLERS, no on-behalf subject) files an 'unclassified' job
  assertEquals(await kindOf(L.jobs.manual), "unclassified");
  const bo = await new Browser().signIn("bob");
  for (const [name, id] of [["owui", L.jobs.owui], ["manual", L.jobs.manual]] as const) {
    for (const p of BD_READS(id)) {
      const r = await bo.req("GET", p);
      assert([200, 404].includes(r.status), `${name} ${p}: ${r.status}`);
      for (const m of [L.prompts.owui, L.prompts.manual]) assert(!r.text.includes(m), `${name}: bob reads a typed question at ${p}`);
    }
    const card = (await cardsOf(bo)).get(id);
    if (card) assertEquals(card.query, "", `${name}: the card's question is empty for bob`);
  }
  // the owner reads her own question (unchanged)
  const al = await new Browser().signIn("alice");
  assertEquals((await cardsOf(al)).get(L.jobs.owui)?.query, L.prompts.owui);
} });

Deno.test({ name: "B2 rw-boundary-direct: a steer and a gap branch of a direct root keep its kind; their anchor and text are empty for a second user in session, tree and timeline reads; the owner and the admin act-as view are unchanged", ...opts, fn: async () => {
  const L = await lab();
  const steerText = `BdSteerText${rnd()}`, gapText = `BdGapText${rnd()}`;
  // the branches' STORED anchor copy is deliberately NOT the root's question (a stale or foreign copy): the anchor a read
  // returns must come from OWN_QUERY on the parent, never from this column (trust.ts JOB_COLS)
  const storedAnchor = `BdStoredAnchor${rnd()}`;
  const steer = await plantBranch(L.jobs.owui, "steer", steerText, storedAnchor);
  const gap = await plantBranch(L.jobs.owui, "gap", gapText, storedAnchor);
  assertEquals([await kindOf(steer), await kindOf(gap)], ["direct", "direct"], "a branch of a direct root keeps its parent's kind");
  const mSteer = `BdUncSteer${rnd()}`;
  const uSteer = await plantBranch(L.jobs.manual, "steer", mSteer, storedAnchor);
  const bo = await new Browser().signIn("bob");
  for (const id of [L.jobs.owui, steer, gap, L.jobs.manual, uSteer]) {
    for (const p of [...BD_READS(id), `${C}/sessions/${id}/coverage`]) {
      const r = await bo.req("GET", p);
      assert([200, 404].includes(r.status), `${p}: ${r.status}`);
      for (const m of [L.prompts.owui, L.prompts.manual, steerText, gapText, mSteer, storedAnchor]) assert(!r.text.includes(m), `bob reads ${m.slice(0, 12)} at ${p}`);
    }
  }
  const bc = await bo.req("GET", `${C}/sessions/${steer}/coverage`);
  assertEquals(bc.status, 404, "a second user's coverage of a branch is the missing-id 404");
  // the owner: the tree carries her branches' text; coverage's anchor is the root's question (a branch's anchor is its parent's)
  const al = await new Browser().signIn("alice");
  const tree = (await cardsOf(al)).get(L.jobs.owui)?.tree as any[];
  assert(tree.some((b) => b.query === steerText), "alice reads her steer's text in her tree");
  const cov = await al.req("GET", `${C}/sessions/${steer}/coverage`);
  assertEquals([cov.status, cov.json.anchor], [200, L.prompts.owui], cov.text.slice(0, 200));
  assert(!cov.text.includes(storedAnchor), "the branch's stored anchor copy is never read");
  // the admin acting as alice reads exactly what alice reads
  const ad = await new Browser().signIn("admin");
  const go = await ad.req("POST", "/workbench/auth/impersonate", { sub: sub("alice"), reason: `rw-boundary-direct act-as ${rnd()}` });
  assertEquals(go.status, 200, go.text);
  try {
    const t2 = (await cardsOf(ad)).get(L.jobs.owui)?.tree as any[];
    assert(t2.some((b) => b.query === steerText), "act-as: the steer text is alice's view");
    const c2 = await ad.req("GET", `${C}/sessions/${steer}/coverage`);
    assertEquals([c2.status, c2.json.anchor], [200, L.prompts.owui]);
  } finally {
    await ad.req("POST", "/workbench/auth/impersonate/end", {});
  }
  // an unclassified root's branch: bob's coverage is the 404 (checked above); the admin who does not own it reads the question
  // through OWN_QUERY (decision D5: a service:shared-key prompt is an admin's), still never the stored copy
  const adm = await ad.req("GET", `${C}/sessions/${uSteer}/coverage`);
  atkLog("admin (not acting as) coverage of an unclassified root's steer", [adm.status, adm.json.anchor ?? null]);
  assert(!adm.text.includes(storedAnchor), "the admin's anchor is not the stored copy");
} });

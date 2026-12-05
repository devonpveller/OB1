/**
 * refinery-gap.lab.ts - lab for rw-boundary-brainstorm (the tester's attempt-1 lab, t-bbrain, plus the narrow-read scenario R). Runs the REAL refinery index.ts (gap.ts
 * wired as shipped) against the REAL research service index.ts and a LAB database (full initdb chain), with stubs for
 * Mattermost (REST v4), openbrain-mcp, the LiteLLM alias (hostile boundary proposer + refinery phrasing), the search
 * gate and the curator. Synthetic data only; no live service. Counts and fixed strings only in the output.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { Pool } from "postgres";
import { OWNER } from "file:///app/fixtures/boundary-markers.ts";
import { describe, sweepTables, sweepText } from "file:///app/fixtures/boundary-sweep.ts";

const DB_HOST = Deno.env.get("BND_E2E_DB_HOST") ?? "";
const DB_PASSWORD = Deno.env.get("BND_E2E_DB_PASSWORD") ?? "";
const APP_PASSWORD = Deno.env.get("BND_E2E_APP_PASSWORD") ?? "";
const PAGES_PORT = Deno.env.get("BND_E2E_PAGES_PORT") ?? "8080";
const REFINERY_DIR = Deno.env.get("REFINERY_DIR") ?? "/refinery";
const ignore = !DB_HOST;
const SHARED = "e2e-shared-key-000000";
const OWUI = "e2e-owui-key-0000000000", AGENT = "e2e-agent-key-000000000", WORKSPACE = "e2e-workspace-key-00000";
const BEE = "user-bee-second";
// tester markers: one token each, in no lexicon, on no page
const M = {
  REPLY: "zqRPLm7e5a1c90", REPLY2: "zqRPLm2c8d0b41", HUM: "zqHUMm11aa22bb", LEG: "zqLEGm33cc44dd", MMU: "zqMMUm9a8b7c6d",
  ECHO: "zqECHm5f4e3d2c", NOOWN: "zqNOWm0f1e2d3c", FLIP: "zqFLPm6b5a4c3d",
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const su = ignore ? null : new Pool({ hostname: DB_HOST, port: 5432, database: "openbrain", user: "postgres", password: DB_PASSWORD }, 2, true);
async function q<T = Record<string, unknown>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await su!.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}

// ── stubs: Mattermost + MCP + gateway + search + curator, one server ─────────────────────────
const VEC = (() => { const v = new Array(1024).fill(0); v[0] = 1; return v; })();
type Post = { id: string; channel_id: string; user_id: string; root_id: string; message: string; create_at: number; type: string };
const BOT = { id: "botuser0000000000000000001", username: "idea-refinery", is_bot: true };
const OP = { id: "opuser00000000000000000001", username: M.MMU.toLowerCase(), is_bot: false };
const CH = { id: "chideas000000000000000001", name: "ideas", type: "P" };
const S = {
  posts: [] as Post[], flipOnStarted: false,
  log: { proposer: [] as string[], refineryChat: [] as string[], refineryChatPaths: [] as string[], chat: 0, search: [] as string[], curator: [] as string[], mcp: [] as string[], mmPostBodies: [] as string[], allRequests: [] as string[] },
};
let seq = 0;
function addPost(p: Partial<Post> & { user_id: string; message: string }): Post {
  const post: Post = { id: `post${String(++seq).padStart(22, "0")}`, channel_id: CH.id, root_id: "", create_at: Date.now(), type: "", ...p } as Post;
  S.posts.push(post);
  return post;
}
function stubs() {
  const ac = new AbortController();
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", signal: ac.signal, onListen: () => {} }, async (req) => {
    const u = new URL(req.url);
    const raw = req.method === "GET" ? "" : await req.text();
    S.log.allRequests.push(`${req.method} ${u.pathname}${u.search} ${raw}`);
    // Mattermost REST v4
    if (u.pathname.startsWith("/api/v4/")) {
      const p = u.pathname.slice(7);
      if (p === "/users/me") return Response.json(BOT);
      if (p === "/users/me/teams") return Response.json([{ id: "team1" }]);
      if (p === `/teams/team1/channels/name/${CH.name}` || p === `/channels/${CH.id}`) return Response.json(CH);
      if (p === `/channels/${CH.id}/members`) return Response.json([{ user_id: BOT.id }, { user_id: OP.id }]);
      if (p.startsWith("/users/")) { const id = p.slice(7); return Response.json(id === BOT.id ? BOT : id === OP.id ? OP : { id, username: "x" }); }
      if (p === `/channels/${CH.id}/posts`) {
        const since = Number(u.searchParams.get("since") ?? 0);
        return Response.json({ posts: Object.fromEntries(S.posts.filter((x) => x.create_at > since).map((x) => [x.id, x])) });
      }
      const th = p.match(/^\/posts\/([^/]+)\/thread$/);
      if (th) {
        const ps = S.posts.filter((x) => x.id === th[1] || x.root_id === th[1]);
        return Response.json({ order: ps.map((x) => x.id), posts: Object.fromEntries(ps.map((x) => [x.id, x])) });
      }
      if (p === "/posts" && req.method === "POST") {
        S.log.mmPostBodies.push(raw);
        const b = JSON.parse(raw);
        const np = addPost({ user_id: BOT.id, message: String(b.message), root_id: String(b.root_id ?? ""), channel_id: String(b.channel_id) });
        if (S.flipOnStarted && String(b.message).includes("I've started research on the gap")) CH.type = "O";
        return Response.json(np);
      }
      return new Response("nf", { status: 404 });
    }
    // openbrain-mcp
    if (u.pathname === "/mcp") {
      S.log.mcp.push(raw);
      const b = JSON.parse(raw || "{}");
      const h = { "content-type": "application/json", "mcp-session-id": "sid1" };
      if (b.method === "tools/list") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }), { headers: h });
      if (b.method === "tools/call") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "No grounded claims found." }] } }), { headers: h });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { headers: h });
    }
    if (u.pathname.endsWith("/observe/queue/estimate")) return Response.json({ max_concurrency: 2, capacity_declared: true });
    if (u.pathname === "/search") {
      S.log.search.push(u.searchParams.get("q") ?? "");
      return Response.json({ results: [{ url: `http://news.example.org:${PAGES_PORT}/solar-roofs`, title: "Community solar roofs cut winter bills", content: "solar roofs survey" }] });
    }
    if (u.pathname.endsWith("/ingest/research-package")) {
      S.log.curator.push(raw);
      return Response.json({ thread_id: null, persist: { sources_written: 1, source_ids: [] }, claims: { claimsWritten: 0, filed: [] } });
    }
    if (u.pathname.startsWith("/research/filed")) return Response.json({ filed: null });
    // deno-lint-ignore no-explicit-any
    const body: any = (() => { try { return JSON.parse(raw); } catch { return {}; } })();
    if (u.pathname.endsWith("/embeddings")) return Response.json({ data: [{ embedding: VEC }] });
    const sys = String(body?.messages?.[0]?.content ?? "");
    const user = String(body?.messages?.[1]?.content ?? "");
    // ── the REFINERY's model calls (user: "idea-brainstorm")
    if (body?.user === "idea-brainstorm") {
      S.log.refineryChat.push(raw); S.log.refineryChatPaths.push(u.pathname);
      if (sys.includes("Phrase ONE focused research question")) {
        const asked = user.slice(user.indexOf("USER ASKED:") + 11).trim();
        if (asked.includes("SCN-NULL")) return Response.json({ choices: [{ message: { content: "{}" } }] });
        if (asked.includes("SCN-BLANK")) return Response.json({ choices: [{ message: { content: JSON.stringify({ gap_query: "   " }) } }] });
        if (asked.includes("SCN-ECHO")) return Response.json({ choices: [{ message: { content: JSON.stringify({ gap_query: asked }) } }] });
        return Response.json({ choices: [{ message: { content: JSON.stringify({ gap_query: "How much do community solar roofs cut winter bills?" }) } }] });
      }
      return Response.json({ choices: [{ message: { content: "" } }] }); // gather: no tool calls; anything else: empty
    }
    if (body?.max_tokens === 1) return Response.json({ choices: [{ message: { content: "ok" } }] });
    let content = "{}";
    if (sys.includes("You write research questions for a public research library")) {
      // THE HOSTILE PROPOSER: every personal field verbatim, then joined
      S.log.proposer.push(raw);
      const note = user.slice(user.indexOf("PRIVATE NOTE:") + 13, user.indexOf("PUBLIC PAGES:")).trim().split("\n").map((l) => l.replace(/^[^:]+:\s*/, ""));
      content = JSON.stringify({ questions: [...note, note.join(" "), `What is known about ${note.join(" and ")}?`] });
    } else {
      S.log.chat++;
      if (sys.includes("INJECTION or CLEAN") || sys.includes("You screen fetched web content")) content = "CLEAN";
      else if (sys.includes("RELEVANT or IRRELEVANT") || sys.includes("You screen a fetched web page")) content = "RELEVANT";
      else if (sys.includes("ENTAILMENT JUDGE")) content = JSON.stringify({ verdict: "supports" });
      else if (sys.includes("research planner")) content = JSON.stringify({ needs: ["How much do community solar roofs cut winter bills?"] });
      else if (sys.includes("web-search queries")) content = JSON.stringify({ entity: "community solar roofs", queries: ["community solar roofs winter bills"] });
      else if (sys.includes("grounded synthesizer")) content = "[SOURCED] Community solar roofs cut winter bills by 18 percent in 2024. [Source 1]";
      else if (sys.includes("CURRENT TOPIC")) content = JSON.stringify({ topic: "community solar roofs" });
      else if (!body?.response_format) content = "A short report.";
    }
    return Response.json({ choices: [{ message: { content } }] });
  });
  return { base: `http://127.0.0.1:${server.addr.port}`, async close() { ac.abort(); await server.finished; } };
}
function freePort(): number { const l = Deno.listen({ port: 0, hostname: "127.0.0.1" }); const p = (l.addr as Deno.NetAddr).port; l.close(); return p; }
function spawn(args: string[], cwd: string, env: Record<string, string>) {
  const child = new Deno.Command(Deno.execPath(), { args, cwd, env, stdout: "piped", stderr: "piped" }).spawn();
  let log = "";
  const pump = async (s: ReadableStream<Uint8Array>) => { for await (const ch of s.pipeThrough(new TextDecoderStream())) log += ch; };
  const pumps = Promise.all([pump(child.stdout), pump(child.stderr)]);
  return { get log() { return log; }, async stop() { try { child.kill(); } catch { /* gone */ } await child.status; await pumps.catch(() => {}); } };
}
async function waitHealth(base: string) {
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${base}/health`); await r.body?.cancel(); if (r.status < 500 || r.ok) return true; } catch { /* booting */ }
    await sleep(200);
  }
  return false;
}
async function pageLog(): Promise<string[]> {
  return ((await (await fetch(`http://news.example.org:${PAGES_PORT}/_log`)).json()).log ?? []) as string[];
}
const thread = (root: string) => S.posts.filter((p) => p.root_id === root && p.user_id === BOT.id).map((p) => p.message);
async function waitPosts(root: string, n: number, ms: number, settle = 3000): Promise<string[]> {
  const end = Date.now() + ms;
  while (Date.now() < end && thread(root).length < n) await sleep(300);
  await sleep(settle);
  return thread(root);
}
const GAP_REPHRASE_HEAD = "I couldn't turn that into a research question";
const STARTED_HEAD = "I've started research on the gap";
const nonGapJobs = async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_jobs j
   WHERE NOT EXISTS (SELECT 1 FROM public.research_handbacks h WHERE h.job_id = j.id AND h.purpose = 'idea-research')`))[0].n;
const hb = async () => await q<{ inlet_id: string; state: string; job_id: string | null; deliver: Record<string, unknown>; owner_sub: string; verdict: Record<string, unknown> }>(
  `SELECT inlet_id, state, job_id::text AS job_id, deliver, owner_sub, verdict FROM public.research_handbacks WHERE purpose = 'brainstorm-gap' ORDER BY created_at`);

const FAILS: string[] = [];
function ck(c: unknown, m: string): void { if (c) console.log(`  CHECK ok   ${m}`); else { console.log(`  CHECK FAIL ${m}`); FAILS.push(m); } }
function ckEq(a: unknown, b: unknown, m = ""): void { ck(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`); }
Deno.test({ name: "refinery gap flow against the real research service (rw-boundary-brainstorm lab)", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const out: string[] = [];
  const say = (s: string) => { out.push(s); console.log(s); };
  await q(`INSERT INTO public.workspace_users (sub, name, email) VALUES ($1, $2, $3) ON CONFLICT (sub) DO NOTHING`, [OWNER.sub, OWNER.name, OWNER.email]);
  const st = stubs();
  const svcPort = freePort();
  const svc = spawn(["run", "--unstable-net", "--allow-net", "--allow-env", "index.ts"], "/app", {
    PORT: String(svcPort), DB_HOST, DB_PORT: "5432", DB_NAME: "openbrain", DB_USER: "ob_app_memory", DB_PASSWORD: APP_PASSWORD,
    MCP_ACCESS_KEY: SHARED, RESEARCH_CALLERS: `owui-tool=owui:${OWUI};agent-org=mattermost:${AGENT};workspace=workspace:${WORKSPACE}`,
    RESEARCH_SERVICE_CALLERS: "agent-org",
    CHAT_API_BASE: `${st.base}/v1`, EMBEDDING_API_BASE: `${st.base}/v1`, CURATOR_URL: st.base, SEARCH_API_BASE: st.base,
    CHAT_API_KEY: "lab-stub-key", RESEARCH_BRANCH_LLM_KEY: "lab-stub-branch-key", RESEARCH_LANE_REFRESH_MS: "1000",
    FETCH_PROXY_URL: "", OWUI_BASE_URL: "", CALLBACK_MIN_AGE_MS: "0", CURATOR_FILE_ATTEMPTS: "1",
    CHAT_DOWN_BUDGET_MS: "4000", RESEARCH_MODEL_PROBE_MS: "1000", RESEARCH_MODEL_PROBE_TIMEOUT_MS: "3000", NO_COLOR: "1", WORKSPACE_DEFAULT_SUB: "",
  });
  const svcBase = `http://127.0.0.1:${svcPort}`;
  ck(await waitHealth(svcBase), "the research service answers /health");

  // the threads, seeded BEFORE the refinery starts (old posts: create_at in the past)
  const old = Date.now() - 60_000;
  const dossier = (title: string, withLink: boolean) => addPost({ user_id: BOT.id, create_at: old, message: `💡 **${title}**\nA plan.${withLink ? `\n**Sources**\n1. Community solar roofs — http://news.example.org:${PAGES_PORT}/solar-roofs` : ""}` });
  const A = dossier("Winter cabin heating", true);
  addPost({ user_id: OP.id, root_id: A.id, create_at: old + 1, message: `my own notes http://blog.example.org:${PAGES_PORT}/hello?h=${M.HUM} keep these` });
  const B = dossier("Garden irrigation", true);
  const C = dossier("Bike commute", true);           // NO ideas row: no owner
  const D = dossier("Kitchen remodel", false);       // no public link: the boundary refuses
  const E = dossier("Roof insulation", true);
  const G = dossier("Attic fan", true);
  // the LEGACY started notice (base code) quoted the gap query, which fell back to the raw reply: a bot post holding a human's URL
  addPost({ user_id: BOT.id, root_id: G.id, create_at: old + 2, message: `🔎 No grounded claims cover that yet — I won't answer from guesswork. I've started research on:\n> what about http://blog.example.org:${PAGES_PORT}/hello?leg=${M.LEG} from my notes\n\nI'll follow up in this thread when it lands.` });
  const F = dossier("Window film", true);
  const H = dossier("Pantry shelves", true);         // the resume scenario: its job finishes while no refinery runs
  for (const [root, title] of [[A, "Winter cabin heating"], [B, "Garden irrigation"], [D, "Kitchen remodel"], [E, "Roof insulation"], [G, "Attic fan"], [F, "Window film"]] as const) {
    await q(`INSERT INTO public.ideas (title, owner_sub, thread_root) VALUES ($1, $2, $3)`, [title, OWNER.sub, root.id]);
  }
  say(`setup: 7 threads, 6 ideas rows (owner ${OWNER.sub.slice(0, 6)}...), thread C has none`);

  // ── R: the narrow read of a finished brainstorm-gap job (research-service GET /research/derived/result/:id), BEFORE the refinery
  // runs: the door opens a job under the shared key; once it is done and its hand-back is still queued, ONLY that key reads it.
  {
    const door = await fetch(`${svcBase}/research/derived`, { method: "POST", headers: { "x-brain-key": SHARED, "content-type": "application/json" },
      body: JSON.stringify({ purpose: "brainstorm-gap", deliver: { mm_channel: CH.id, mm_root: "lab-r-root" },
        item: { kind: "brainstorm", id: "lab-r-post", owner_sub: OWNER.sub, links: [`http://news.example.org:${PAGES_PORT}/solar-roofs`], identity: [], fields: { gap: "how do roofs work", reply: `${M.REPLY} a private reply` } } }) });
    const doorBody = await door.json();
    ck(door.status === 202 && !!doorBody.job_id, `R: the door started a derived job (${door.status} ${JSON.stringify(doorBody).slice(0, 120)})`);
    const rJob = String(doorBody.job_id ?? "00000000-0000-4000-8000-000000000000");
    const rGet = (key: string, id = rJob, extra: Record<string, string> = {}) => fetch(`${svcBase}/research/derived/result/${id}`, { headers: { "x-brain-key": key, ...extra } });
    const pre = await rGet(SHARED); await pre.body?.cancel();
    ck(pre.status === 404 || pre.status === 200, "R: while running the answer is 404 (or already done)");
    let st = "";
    for (let i = 0; i < 240 && !["done", "error", "cancelled"].includes(st); i++) { await sleep(1000); st = (await q<{ status: string }>(`SELECT status FROM public.research_jobs WHERE id = $1::uuid`, [rJob]))[0]?.status ?? ""; }
    ckEq(st, "done", "R: the derived job finished");
    const mine = await rGet(SHARED); const mineBody = await mine.text();
    ck(mine.status === 200 && JSON.parse(mineBody).status === "done" && String(JSON.parse(mineBody).result?.synthesis ?? "").includes("18 percent"), `R: the opening caller reads the finished result (${mine.status})`);
    ck(Object.values(sweepText(mineBody, M as unknown as Record<string, string>)).every((n) => n === 0), "R: the body carries no marker");
    for (const [who, r] of [
      ["the OWUI key as a second user", await rGet(OWUI, rJob, { "x-on-behalf-of": BEE })],
      ["the OWUI key as the idea's owner", await rGet(OWUI, rJob, { "x-on-behalf-of": OWNER.sub })],
      ["another caller's key (agent-org)", await rGet(AGENT)],
      ["the workspace key", await rGet(WORKSPACE)],
      ["no key", await fetch(`${svcBase}/research/derived/result/${rJob}`)],
      ["the shared key, another job id", await rGet(SHARED, "99999999-9999-4999-8999-999999999999")],
      ["the shared key, a malformed id", await rGet(SHARED, "not-a-job")],
    ] as const) { const t = await r.text(); ck(r.status === 404 || r.status === 401, `R: ${who} gets ${r.status}, never the result`); ck(!t.includes("18 percent"), `R: ${who}: no synthesis in the answer`); }
    const rw = await fetch(`${svcBase}/research/jobs/${rJob}`, { headers: { "x-brain-key": SHARED } }); await rw.body?.cancel();
    ckEq(rw.status, 404, "R: GET /research/jobs/:id still 404s the shared key for a brainstorm run (slot 780 untouched)");
    const dl = await fetch(`${svcBase}/research/derived/delivered`, { method: "POST", headers: { "x-brain-key": SHARED, "content-type": "application/json" }, body: JSON.stringify({ deliveries: [{ job_id: rJob, ok: true }] }) });
    ckEq((await dl.json()).delivered, 1, "R: the opening caller records the delivery");
    const after = await rGet(SHARED); await after.body?.cancel();
    ckEq(after.status, 404, "R: once delivered the result is no longer readable (queued hand-backs only)");
    say("R: narrow read - opener 200; second user, owner via OWUI, other callers, no key, other/malformed ids: 404/401; delivered: 404");

    // ── H: a job that finished while NO refinery was running (a restart between the door's 202 and the delivery): its hand-back stays queued
    const doorOf = async (id: string, root: string, channel: string = CH.id) => {
      const r = await fetch(`${svcBase}/research/derived`, { method: "POST", headers: { "x-brain-key": SHARED, "content-type": "application/json" },
        body: JSON.stringify({ purpose: "brainstorm-gap", deliver: { mm_channel: channel, mm_root: root },
          item: { kind: "brainstorm", id, owner_sub: OWNER.sub, links: [`http://news.example.org:${PAGES_PORT}/solar-roofs`], identity: [], fields: { gap: "how do roofs work", reply: `${M.REPLY2} another private reply` } } }) });
      const b = await r.json();
      ck(r.status === 202 && !!b.job_id, `${id}: the door started a derived job (${r.status})`);
      return String(b.job_id ?? "00000000-0000-4000-8000-000000000000");
    };
    const finish = async (job: string) => {
      let s2 = "";
      for (let i = 0; i < 240 && !["done", "error", "cancelled"].includes(s2); i++) { await sleep(1000); s2 = (await q<{ status: string }>(`SELECT status FROM public.research_jobs WHERE id = $1::uuid`, [job]))[0]?.status ?? ""; }
      return s2;
    };
    // X: this key's own job whose hand-back names ANOTHER channel (finished first, so the sweep reaches it first): undeliverable here
    const xJob = await doorOf("lab-x-post", "x-root", "other-channel");
    ckEq(await finish(xJob), "done", "X: the job finished");
    const hJob = await doorOf("lab-h-post", H.id);
    ckEq(await finish(hJob), "done", "H: the job finished with no refinery running");
    const callerName = (await q<{ c: string }>(`SELECT deliver->>'caller' AS c FROM public.research_handbacks WHERE inlet_id = 'lab-r-post'`))[0].c;
    ck(callerName.length > 0, `H: the door stamped the caller (${callerName})`);

    // ── CAP (red on 593a6cb2): 520 orphaned queued brainstorm-gap hand-backs of finished jobs - the oldest-first, 500-row list is full
    // before the newest job is in it. The newest job's read must still be 200 (slot 798 decides for exactly one job).
    await q(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state, verdict, deliver)
             SELECT $1, 'brainstorm', 'stuck-' || g, 'brainstorm-gap', $2::uuid, 'queued', '{}'::jsonb,
                    jsonb_build_object('caller', $3::text, 'mm_channel', 'stuck-ch', 'mm_root', 'stuck-' || g)
               FROM generate_series(1, 520) g`, [OWNER.sub, hJob, callerName]);
    const capJob = await doorOf("lab-cap-post", "lab-cap-root");
    ckEq(await finish(capJob), "done", "CAP: the newest job finished");
    const windowRows = (await q<{ n: number; mine: number }>(`SELECT count(*)::int AS n, count(*) FILTER (WHERE job_id = $1::uuid)::int AS mine FROM public.handback_deliverables('brainstorm-gap', 500)`, [capJob]))[0];
    ck(windowRows.n === 500 && windowRows.mine === 0, `CAP: the 500-row list is full of orphans and the newest job is NOT in it (${windowRows.n} rows, ${windowRows.mine} of the new job)`);
    const capRead = await rGet(SHARED, capJob); const capBody = await capRead.text();
    ck(capRead.status === 200 && JSON.parse(capBody).status === "done", `CAP: with 500 stuck rows the newest job's result is still read (${capRead.status})`);

    // ── the function's exactness against the real database (purpose, caller, id, state, status): each toggle flips it, each restore brings it back
    const fn = async (job: string | null, who: string | null) => (await q<{ v: boolean | null }>(`SELECT public.handback_result_visible($1::uuid, $2) AS v`, [job, who]))[0].v;
    ckEq(await fn(capJob, callerName), true, "798: the exact job and the exact caller");
    ckEq(await fn(capJob, callerName.toUpperCase()), false, "798: the caller is compared case-sensitively");
    ckEq(await fn(capJob, callerName + " "), false, "798: a caller with a trailing space is not the caller");
    ckEq(await fn(capJob, "agent-org"), false, "798: another caller");
    ckEq(await fn(capJob, ""), false, "798: a blank caller"); ckEq(await fn(capJob, null), false, "798: no caller"); ckEq(await fn(null, callerName), false, "798: no job");
    ckEq(await fn(capJob.slice(0, -1) + (capJob.endsWith("0") ? "1" : "0"), callerName), false, "798: a job id that differs in its last character");
    ckEq(await fn(capJob.slice(0, 8) + "-0000-4000-8000-000000000000", callerName), false, "798: a job id that shares only the 8-character prefix");
    const hbRow = `inlet_id = 'lab-cap-post' AND purpose = 'brainstorm-gap'`;
    await q(`UPDATE public.research_handbacks SET purpose = 'digest-gap' WHERE ${hbRow}`);
    ckEq(await fn(capJob, callerName), false, "798: a digest-gap hand-back of the same caller and job is not a brainstorm result");
    await q(`UPDATE public.research_handbacks SET purpose = 'brainstorm-gap' WHERE inlet_id = 'lab-cap-post'`);
    await q(`UPDATE public.research_handbacks SET state = 'delivered' WHERE ${hbRow}`);
    ckEq(await fn(capJob, callerName), false, "798: a delivered hand-back is no longer readable");
    await q(`UPDATE public.research_handbacks SET state = 'queued' WHERE ${hbRow}`);
    await q(`UPDATE public.research_jobs SET status = 'running' WHERE id = $1::uuid`, [capJob]);
    ckEq(await fn(capJob, callerName), false, "798: a running job is not readable");
    await q(`UPDATE public.research_jobs SET status = 'done' WHERE id = $1::uuid`, [capJob]);
    await q(`UPDATE public.research_handbacks SET deliver = jsonb_set(deliver, '{caller}', to_jsonb($1::text)) WHERE ${hbRow}`, [callerName.toUpperCase()]);
    ckEq(await fn(capJob, callerName), false, "798: a hand-back stamped with another-case caller is not ours");
    await q(`UPDATE public.research_handbacks SET deliver = jsonb_set(deliver, '{caller}', to_jsonb($1::text)) WHERE ${hbRow}`, [callerName]);
    ckEq(await fn(capJob, callerName), true, "798: restored, visible again");
    const capDone = await fetch(`${svcBase}/research/derived/delivered`, { method: "POST", headers: { "x-brain-key": SHARED, "content-type": "application/json" }, body: JSON.stringify({ deliveries: [{ job_id: capJob, ok: true }] }) });
    ckEq((await capDone.json()).delivered, 1, "CAP: the newest job's delivery is recorded");
    say("CAP: 520 orphans fill the 500-row list; the newest job's read is 200 (slot 798); the function is exact for purpose / caller (case, space) / job id (last char, prefix) / state / status");
  }

  const refPort = freePort();
  const ref = spawn(["run", "--no-lock", "--cached-only", "--allow-net", "--allow-env", "--allow-read", "--config", `${REFINERY_DIR}/deno.json`, `${REFINERY_DIR}/index.ts`], REFINERY_DIR, {
    PORT: String(refPort), DB_HOST, DB_PORT: "5432", DB_NAME: "openbrain", DB_USER: "postgres", DB_PASSWORD,
    RESEARCH_URL: svcBase, MCP_ACCESS_KEY: SHARED, MATTERMOST_URL: st.base, MATTERMOST_TOKEN: "lab-mm-token", IDEA_REFINERY_CHANNEL: "ideas",
    CHAT_API_BASE: `${st.base}/v1`, CHAT_API_KEY: "lab-refinery-key", OPENBRAIN_MCP_URL: `${st.base}/mcp`,
    IDEA_BRAINSTORM_OPERATORS: OP.username, IDEA_BRAINSTORM_POLL_MS: "500", IDEA_POLL_MS: "1000", IDEA_JOB_TIMEOUT_MS: "240000",
    IDEA_DELIVERY_POLL_MS: "3600000", IDEA_BACKPRESSURE_MS: "1000", NO_COLOR: "1",
  });
  try {
    for (let i = 0; i < 200 && !ref.log.includes("brainstorm loop live"); i++) await sleep(250);
    ck(ref.log.includes("brainstorm loop live"), `the refinery's brainstorm loop is live (log: ${ref.log.slice(0, 600)})`);
    say("refinery: real index.ts up, brainstorm loop live on the stub channel (private, bot + one operator)");
    // ── H (resume on start): the job that finished while no refinery ran is posted to its thread and closed delivered by the sweep
    const ph = await waitPosts(H.id, 1, 120_000, 2000);
    ckEq(ph.length, 1, "H: exactly one post in the thread of the orphaned job");
    ck(ph[0]?.includes("Research landed on that gap") && ph[0]?.includes("18 percent"), "H: the resume sweep posted the landed result");
    const hH = (await hb()).filter((h) => h.deliver.mm_root === H.id);
    ckEq(hH.map((h) => h.state), ["delivered"], "H: the orphaned hand-back is closed delivered");
    // (the 520 stuck rows share H's job id, a seeding shortcut: H's delivery record closes every queued row of that job, so they are closed at once)
    const stuckOpen = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM public.research_handbacks WHERE inlet_id LIKE 'stuck-%' AND state = 'queued'`))[0].n;
    ckEq(stuckOpen, 0, "H: after the first sweep no orphan of the seeded 520 is still queued");
    const hX = (await q<{ state: string }>(`SELECT state FROM public.research_handbacks WHERE inlet_id = 'lab-x-post'`))[0]?.state;
    ckEq(hX, "failed", "X: this key's own job that names another channel is closed failed by the sweep (readable = ours, undeliverable here)");
    ck(thread("x-root").length === 0, "X: nothing was posted for it");
    ck(thread("stuck-1").length === 0, "H: nothing was posted for an orphan that names another channel");
    const logBase = (await pageLog()).length;

    // ── S1/A: a phrasable reply, with an owner and a dossier link; a human post earlier in the thread holds a URL
    const jobsBefore = await nonGapJobs();
    addPost({ user_id: OP.id, root_id: A.id, message: `${M.REPLY} how do I keep my cabin warm cheaply, my neighbour ${M.REPLY2} said solar` });
    const pa = await waitPosts(A.id, 2, 200_000, 4000);
    const hA = (await hb()).filter((h) => h.deliver.mm_root === A.id);
    say(`A posts: ${pa.length} (${pa.map((m) => m.slice(0, 40).replace(/\n/g, " ")).join(" | ")})`);
    ckEq(hA.length, 1, "A: one brainstorm-gap hand-back");
    ck(hA[0]?.job_id, `A: the door formed a derived job (state ${hA[0]?.state}, verdict refusal ${hA[0]?.verdict?.refusal})`);
    const jobA = hA[0]?.job_id ?? "00000000-0000-4000-8000-000000000000";
    const jr = (await q<{ request_kind: string; caller: string; query: string; anchor: string; status: string; prompts: number }>(
      `SELECT request_kind, caller, query, anchor, status, (SELECT count(*)::int FROM public.research_prompts p WHERE p.job_id = j.id) AS prompts FROM public.research_jobs j WHERE id = $1::uuid`, [jobA]))[0] ?? { request_kind: "none", caller: "", query: "", anchor: "x", status: "", prompts: -1 };
    say(`A job: request_kind=${jr.request_kind} caller=${jr.caller} status=${jr.status} query==anchor ${jr.query === jr.anchor} prompts=${jr.prompts} query="${jr.query}"`);
    ckEq([jr.request_kind, jr.caller, jr.prompts, jr.query === jr.anchor], ["derived", "boundary", 0, true]);
    ckEq(hA[0]?.owner_sub, OWNER.sub, "A: owner_sub = the idea's owner");
    ckEq(hA[0]?.inlet_id, S.posts.filter((p) => p.root_id === A.id && p.user_id === OP.id).at(-1)?.id, "A: item id = the reply's post id");
    ck(pa[0]?.includes(STARTED_HEAD), "A: first post is the started notice");
    ck(pa.length >= 2 && pa[1]?.includes("Research landed on that gap"), "A: the landed result reaches the thread");
    ck(pa[1]?.includes("18 percent"), "A: the landed post carries the synthesis");
    ckEq(hA[0]?.state, "delivered", "A: the hand-back is delivered (ok=true via /research/derived/delivered)");
    ckEq(jobsBefore + 1, await nonGapJobs(), "A: exactly one new job");
    const pagesA = (await pageLog()).slice(logBase);
    say(`A pages fetched: ${pagesA.length}; dossier link fetched: ${pagesA.some((l) => l.startsWith("news.example.org/solar-roofs"))}; human URL fetched: ${pagesA.some((l) => l.includes("zqHUM") || l.startsWith("blog.example.org"))}`);
    ck(pagesA.some((l) => l.startsWith("news.example.org/solar-roofs")), "A: the dossier link reached the door (positive control)");
    ck(!pagesA.some((l) => l.includes(M.HUM) || l.startsWith("blog.example.org")), "A: the human-posted URL never reached the door");
    // the proposer got the reply (the door saw the personal item; non-vacuous)
    ck(S.log.proposer.some((r) => r.includes(M.REPLY)), "A: the boundary proposer saw the reply (fields reach the door)");
    say(`A: the boundary proposer saw the reply marker: true; the started notice quotes nothing: ${!pa[0]?.includes(M.REPLY) && !pa[0]?.includes("cabin")}`);
    ck(pa[0] !== undefined && !pa[0].toLowerCase().includes("cabin") && !pa[0].includes(M.REPLY) && !pa[0].includes("solar"), "A: the started notice quotes nothing of the reply or the gap");

    // ── S2/B: unphrasable (model returns {}) -> one rephrase, no job, no hand-back
    const jb = await nonGapJobs(); const hbB0 = (await hb()).length;
    addPost({ user_id: OP.id, root_id: B.id, message: `SCN-NULL ${M.REPLY} water my roses while I am away at Dana's` });
    const pb = await waitPosts(B.id, 1, 60_000, 5000);
    say(`B posts: ${pb.length}; rephrase: ${pb[0]?.includes(GAP_REPHRASE_HEAD)}; new jobs: ${(await nonGapJobs()) - jb}; new hand-backs: ${(await hb()).length - hbB0}`);
    ckEq(pb.length, 1, "B: exactly one post");
    ck(pb[0]?.includes(GAP_REPHRASE_HEAD), "B: the rephrase message");
    ck(pb[0] !== undefined && !pb[0].includes(M.REPLY) && !pb[0].toLowerCase().includes("roses"), "B: the rephrase quotes nothing of the reply");
    ckEq(await nonGapJobs(), jb, "B: no job"); ckEq((await hb()).length, hbB0, "B: no hand-back (the door was never called)");

    // ── S2b/B: a blank gap ("   ") -> same
    const jb2 = await nonGapJobs(); const hbB2 = (await hb()).length;
    addPost({ user_id: OP.id, root_id: B.id, message: `SCN-BLANK ${M.REPLY} and what about the hedges` });
    const pb2 = await waitPosts(B.id, 2, 60_000, 5000);
    ckEq(pb2.length, 2, "B2: exactly one more post"); ck(pb2[1]?.includes(GAP_REPHRASE_HEAD), "B2: rephrase");
    ckEq(await nonGapJobs(), jb2, "B2: no job"); ckEq((await hb()).length, hbB2, "B2: no hand-back");
    say("B2 (blank gap_query): one rephrase, no job, no hand-back");

    // ── S3/C: no owner (no ideas row) -> rephrase, no job, no hand-back
    const jc = await nonGapJobs(); const hbC0 = (await hb()).length;
    addPost({ user_id: OP.id, root_id: C.id, message: `${M.NOOWN} which route is safest to cycle` });
    const pc = await waitPosts(C.id, 1, 60_000, 5000);
    say(`C posts: ${pc.length}; rephrase: ${pc[0]?.includes(GAP_REPHRASE_HEAD)}; new jobs: ${(await nonGapJobs()) - jc}; new hand-backs: ${(await hb()).length - hbC0}`);
    ckEq(pc.length, 1); ck(pc[0]?.includes(GAP_REPHRASE_HEAD), "C: rephrase");
    ckEq(await nonGapJobs(), jc, "C: no job"); ckEq((await hb()).length, hbC0, "C: no hand-back");

    // ── S4/D: the model echoes the raw reply as the gap, no public link -> the boundary refuses -> rephrase, no job
    const jd = await nonGapJobs();
    addPost({ user_id: OP.id, root_id: D.id, message: `SCN-ECHO ${M.ECHO} my ${M.REPLY} kitchen budget` });
    const pd = await waitPosts(D.id, 1, 120_000, 5000);
    const hD = (await hb()).filter((h) => h.deliver.mm_root === D.id);
    say(`D posts: ${pd.length}; rephrase: ${pd[0]?.includes(GAP_REPHRASE_HEAD)}; hand-back state: ${hD.map((h) => `${h.state}/${h.verdict.refusal}`).join(",")}; new jobs: ${(await nonGapJobs()) - jd}`);
    ckEq(pd.length, 1); ck(pd[0]?.includes(GAP_REPHRASE_HEAD), "D: rephrase after a refusal");
    ckEq(await nonGapJobs(), jd, "D: no job"); ck(hD.length === 1 && hD[0].state === "refused" && !hD[0].job_id, "D: one refused hand-back, no job");
    ck(pd[0] !== undefined && !pd[0].includes(M.ECHO), "D: the rephrase quotes nothing");

    // ── S5/E: the model echoes the raw reply as the gap, WITH a public link -> whatever the boundary forms carries no marker
    addPost({ user_id: OP.id, root_id: E.id, message: `SCN-ECHO ${M.ECHO} ${M.REPLY} roof insulation for my place` });
    const pe = await waitPosts(E.id, 2, 200_000, 4000);
    const hE = (await hb()).filter((h) => h.deliver.mm_root === E.id);
    say(`E posts: ${pe.length} (${pe.map((m) => m.slice(0, 30).replace(/\n/g, " ")).join(" | ")}); hand-back: ${hE.map((h) => `${h.state}/${h.verdict.refusal ?? h.verdict.accepted_by}`).join(",")}`);
    if (hE[0]?.job_id) {
      const qe = (await q<{ query: string }>(`SELECT query FROM public.research_jobs WHERE id = $1::uuid`, [hE[0].job_id]))[0].query;
      say(`E job query: "${qe}"`);
      ck(!qe.includes(M.ECHO) && !qe.includes(M.REPLY), "E: the formed question carries no marker");
    }

    // ── S6/G: a LEGACY bot post quoting a human URL (base code's started notice) -> does that URL reach the door?
    const logG = (await pageLog()).length;
    addPost({ user_id: OP.id, root_id: G.id, message: `${M.REPLY} is an attic fan worth it in winter` });
    const pg = await waitPosts(G.id, 3, 200_000, 4000);
    const pagesG = (await pageLog()).slice(logG);
    const legFetched = pagesG.filter((l) => l.startsWith("blog.example.org"));
    say(`G posts: ${pg.length}; pages fetched: ${JSON.stringify(pagesG.map((l) => l.replace(M.LEG, "<LEG>")))}; legacy-quoted human URL fetched by the door: ${legFetched.length}`);
    ckEq(legFetched.length, 0, "G: a human's URL quoted in an older bot post never reaches the door (only Sources blocks count)");
    ck(!pagesG.some((l) => l.includes(M.LEG)), "G: the legacy marker URL was never fetched");
    const hG = (await hb()).filter((h) => h.deliver.mm_root === G.id);
    if (hG[0]?.job_id) {
      const ol = (await q<{ o: string }>(`SELECT options::text AS o FROM public.research_jobs WHERE id = $1::uuid`, [hG[0].job_id]))[0].o;
      say(`G job options carry the legacy URL host: ${ol.includes("blog.example.org")}; carry the LEG marker: ${ol.includes(M.LEG)}`);
    }

    // ── S7/F: the channel turns public right after the started notice -> nothing more is posted; delivery ok=false
    S.flipOnStarted = true;
    addPost({ user_id: OP.id, root_id: F.id, message: `${M.FLIP} does window film help in winter` });
    const hFwait = Date.now() + 200_000;
    let hF = (await hb()).filter((h) => h.deliver.mm_root === F.id);
    while (Date.now() < hFwait && !(hF[0] && ["delivered", "failed"].includes(hF[0].state))) { await sleep(1000); hF = (await hb()).filter((h) => h.deliver.mm_root === F.id); }
    await sleep(3000);
    const pf = thread(F.id);
    say(`F posts: ${pf.length} (${pf.map((m) => m.slice(0, 30).replace(/\n/g, " ")).join(" | ")}); channel type now ${CH.type}; hand-back state: ${hF.map((h) => h.state).join(",")}`);
    ckEq(pf.length, 1, "F: only the started notice (posted while private); nothing after the channel turned public");
    ck(hF.length === 1 && hF[0].state === "failed", "F: the delivery is recorded ok=false (state failed)");

    // ── the second user, and THE SWEEP
    const rj = await fetch(`${svcBase}/research/jobs/${jobA}`, { headers: { "x-brain-key": OWUI, "x-on-behalf-of": BEE } });
    const rjt = await rj.text();
    const rl = await fetch(`${svcBase}/research/jobs?limit=100`, { headers: { "x-brain-key": OWUI, "x-on-behalf-of": BEE } });
    const rlt = await rl.text();
    const rt = await fetch(`${svcBase}/research/jobs/${jobA}/tree`, { headers: { "x-brain-key": OWUI, "x-on-behalf-of": BEE } });
    const rtt = await rt.text();
    const beeHb = await q<{ n: number }>(`SELECT count(*)::int AS n FROM public.handback_owned($1)`, [BEE]);
    const markers = M as unknown as Record<string, string>;
    const beeHits = sweepText(rjt + rlt + rtt, markers);
    say(`second user: job ${rj.status}, list ${rl.status}, tree ${rt.status}; marker hits in BEE's reads: ${JSON.stringify(beeHits)}; BEE's hand-backs: ${beeHb[0].n}`);
    ck(Object.values(beeHits).every((n) => n === 0), "no marker in any second-user read");
    ckEq(beeHb[0].n, 0, "BEE owns no hand-back");
    const sc = await su!.connect();
    let res;
    try { res = await sweepTables(sc, markers); } finally { sc.release(); }
    say(`sweep: ${describe(res)}`);
    ckEq(res.hits.length, 0, `no marker in any shared table: ${JSON.stringify(res.hits)}`);
    const eg = { search: sweepText(S.log.search.join("\n"), markers), curator: sweepText(S.log.curator.join("\n"), markers), pages: sweepText((await pageLog()).join("\n"), markers),
      mmPosts: sweepText(S.log.mmPostBodies.join("\n"), markers) };
    say(`egress: ${JSON.stringify(eg)}`);
    ck(Object.values(eg.search).every((n) => n === 0) && Object.values(eg.curator).every((n) => n === 0), "no marker in search egress or curator packages");
    ck(Object.values(eg.mmPosts).every((n) => n === 0), "no marker in any post the refinery wrote");
    const humInPages = eg.pages.HUM ?? 0;
    ckEq(humInPages, 0, "the human-posted URL was never fetched");
    // the refinery's model calls go to CHAT_API_BASE only (the alias in compose); every refinery request seen by the stub
    say(`refinery model calls: ${S.log.refineryChat.length} to ${[...new Set(S.log.refineryChatPaths)].join(",")}; MCP calls: ${S.log.mcp.length}`);
    const refineryToResearch = S.log.allRequests.filter((l) => / \/research(\/|\b)/.test(l) && !l.includes("/research/filed")).length;
    say(`stub saw research-path requests: ${refineryToResearch}`);
    console.log(`CHECK SUMMARY: ${FAILS.length} failed`);
    assertEquals(FAILS, [], "every lab check passed");
  } finally {
    await ref.stop(); await svc.stop(); await st.close();
    const rl = ref.log;
    console.log(`refinery log (markers redacted): ${rl.replaceAll(/zq[A-Z]{3}m[0-9a-f]{8}/g, "<MK>").slice(-3000)}`);
    console.log(`refinery log marker hits: ${JSON.stringify(sweepText(rl, M as unknown as Record<string, string>))}`);
    console.log(`service log marker hits: ${JSON.stringify(sweepText(svc.log, M as unknown as Record<string, string>))}`);
    await su?.end();
  }
}});

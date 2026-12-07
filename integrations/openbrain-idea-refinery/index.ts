/**
 * openbrain-idea-refinery — the Idea Refinery drain + delivery (IR.1 + IR.2).
 *
 * research-workbench P4a (D17 amended 2026-09-25 20:27): idea engagement is ON DEMAND. An idea
 * captured or changed queues its research at once - the database does it (trigger
 * trg_idea_revisions_engage -> research_idea_queue(), init-research-trees.sql) in the research
 * service's research-branch lane, coalescing so a change during a run queues exactly one follow-up
 * run. The nightly drain is gone; this service DELIVERS: a short delivery loop writes each finished
 * dossier into the idea's room in the research workspace (rw-p8a4-ideas, deliver.ts) and nowhere else -
 * rw-idea-privacy (operator 2026-11-02, ideas are completely user isolated) stopped the post to the
 * shared Mattermost channel; POST /run stays as the explicit `research now`.
 *
 *   POST /run[?wait=1]  -> `research now` for flagged ideas + one delivery pass; wait=1 returns the summary
 *   GET  /health        -> {ok, db}
 *
 * Each pass:
 *   1. research-now - ideas flagged metadata.research_now are queued through the same
 *      research_idea_queue() (coalescing: never a second queued run).
 *   2. deliver      - rw-boundary-ideas (slot 580): every queued idea hand-back whose job finished
 *      (idea_handback_deliverables: the derived job of a de-personalised question, or the owner's
 *      'personal' run) is delivered into the idea's room and closed (handback_delivered); a job from
 *      before 580 (no hand-back) the old way - the idea's current job (ideas.last_job_id) finished and
 *      not delivered. P25 durability: a flaky delivery is retried next pass.
 *
 * Design: documentation/implementation-guide/idea-refinery/DESIGN-idea-refinery.md
 *   §3 (research frame), §3.1 (dossier), §6/§6.2 (batch + throttle), §7 (delivery).
 *
 * Env: DB_*, RESEARCH_URL, MCP_ACCESS_KEY, MATTERMOST_URL, MATTERMOST_TOKEN (the brainstorm loop only),
 *      IDEA_REFINERY_CHANNEL, PORT, IDEA_* tunables.
 */
import { Pool } from "postgres";
import { deliverForIdea as deliverDossier, deliverHandbacks, type JobResult } from "./deliver.ts";
import { AGE_ONE_HORIZON, AGE_PER_OWNER, ownerSetting, settingBool, settingNumber } from "./settings.ts";
import { channelRefusal, type MmMember } from "./mm-privacy.ts";
import { type DoorAnswer, resumeGapDeliveries, runGapResearch, threadSourceLinks } from "./gap.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const num = (k: string, d: number) => {
  const n = parseInt(env(k, String(d)), 10);
  return Number.isFinite(n) ? n : d;
};

const DB_HOST = env("DB_HOST", "openbrain-db");
const DB_PORT = num("DB_PORT", 5432);
const DB_NAME = env("DB_NAME", "openbrain");
const DB_USER = env("DB_USER", "postgres");
const DB_PASSWORD = env("DB_PASSWORD");

const PORT = num("PORT", 8080);
const RESEARCH_URL = env("RESEARCH_URL", "http://openbrain-research:8000").replace(/\/+$/, "");
const MCP_ACCESS_KEY = env("MCP_ACCESS_KEY");

// Mattermost: the brainstorm loop only (dossiers go to the idea's room, rw-idea-privacy). Mattermost runs in the
// agent-org compose project, published on the host at :8065; an OB container reaches it via host.docker.internal.
const MM_URL = env("MATTERMOST_URL", "http://host.docker.internal:8065").replace(/\/+$/, "");
const MM_TOKEN = env("MATTERMOST_TOKEN", "");
const MM_CHANNEL = env("IDEA_REFINERY_CHANNEL", "#ideas").replace(/^#/, ""); // slug, no '#'
const MM_MAX_CHARS = num("IDEA_MM_MAX_CHARS", 12000);

// Throttle (§6.2). One in-flight job at a time by default: submit, wait for it to
// finish, deliver, submit the next — so we never stampede the shared research
// queue, and whatever doesn't fit the window rolls over to the next cycle.
const RUN_MAX = num("IDEA_RUN_MAX", 25);
const POLL_MS = num("IDEA_POLL_MS", 5000);
const JOB_TIMEOUT_MS = num("IDEA_JOB_TIMEOUT_MS", 2 * 60 * 60 * 1000);
const MAX_ATTEMPTS = num("IDEA_MAX_ATTEMPTS", 3);
const BACKPRESSURE_MS = num("IDEA_BACKPRESSURE_MS", 30000);
const BACKPRESSURE_RETRIES = num("IDEA_BACKPRESSURE_RETRIES", 3);

// IR.5 fizzle/resurface knobs (DT-5): dormancy horizon (days) + resurface cosine
// distance (<=; tighter than the research engine's 0.55 reuse cutoff).
// rw-settings-store: these are now the DEFAULTS - each idea owner's own refinery.dormancy_days /
// refinery.resurface_max_dist (the Settings panel, read through setting_get on every pass) wins when stored.
const DORMANCY_DAYS = num("IDEA_DORMANCY_DAYS", 14);
const RESURFACE_MAX_DIST = Number(env("IDEA_RESURFACE_MAX_DIST", "0.40"));

const pool = new Pool(
  { hostname: DB_HOST, port: DB_PORT, database: DB_NAME, user: DB_USER, password: DB_PASSWORD },
  4,
  true,
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type OwedIdea = {
  id: string;
  title: string;
  summary: string;
  current_revision: number;
  domain: string;
  thread_root: string | null;
  last_job_id: string | null;
  priority: boolean;
  owner_sub: string | null;
};


// The research frame (§3) moved to the database with on-demand engagement (P4a):
// research_idea_queue() in init-research-trees.sql builds the query, IR.3 continuation included.

const OWED_COLS =
  `i.id, i.title, i.summary, i.current_revision, i.domain, i.thread_root, i.last_job_id,
   (i.metadata->>'research_now' = 'true') AS priority, i.owner_sub`;

// Deliver (P25 durability): an idea whose current job finished and was neither delivered nor
// already counted as failed. A flaky post leaves it selectable for the next pass.
async function selectPending(limit: number): Promise<OwedIdea[]> {
  const c = await pool.connect();
  try {
    const r = await c.queryObject<OwedIdea>(
      `SELECT ${OWED_COLS}
         FROM ideas i
         JOIN research_jobs j ON j.id::text = i.last_job_id
        WHERE i.status IN ('new', 'queued', 'dirty')
          AND j.status IN ('done', 'error', 'cancelled')
          -- rw-boundary-ideas: a job queued through a hand-back (slot 580) is delivered through it (deliverHandbacks)
          AND j.request_kind NOT IN ('derived', 'personal')
          AND i.last_job_id IS DISTINCT FROM i.metadata->>'failed_job'
          AND COALESCE((i.metadata->>'research_attempts')::int, 0) < $2
        ORDER BY i.updated_at ASC
        LIMIT $1`,
      [limit, MAX_ATTEMPTS],
    );
    return r.rows;
  } finally {
    c.release();
  }
}

// On failure: count the attempt and remember the failed job so the delivery pass skips it. The
// next change to the idea (or `research now`) queues a fresh run; after MAX_ATTEMPTS it stops.
async function markFailed(idea: OwedIdea): Promise<void> {
  const c = await pool.connect();
  try {
    await c.queryArray(
      `UPDATE ideas
          SET status='new',
              metadata = (jsonb_set(COALESCE(metadata,'{}'::jsonb), '{research_attempts}',
                          to_jsonb(COALESCE((metadata->>'research_attempts')::int,0)+1))
                          || jsonb_build_object('failed_job', last_job_id)) - 'research_now'
        WHERE id=$1`,
      [idea.id],
    );
  } finally {
    c.release();
  }
}

// IR.5 fizzle — a researched idea with no engagement for DORMANCY_DAYS goes dormant,
// silently (no nag). Run BEFORE the research passes so ideas delivered THIS run aren't
// immediately aged. Editing an idea (update_idea -> 'dirty') revives it; resurfacing
// (nearDormant) cross-links it into a related new idea's dossier.
async function ageIdeas(): Promise<number> {
  const c = await pool.connect();
  try {
    // rw-settings-store: each owner's horizon (refinery.dormancy_days), else DORMANCY_DAYS
    try {
      return (await c.queryObject<{ id: string }>(AGE_PER_OWNER, [DORMANCY_DAYS])).rows.length;
    } catch (e) {
      if ((e as { fields?: { code?: string } }).fields?.code !== "42883") throw e; // setting_get not there (slot 400 not applied)
      return (await c.queryObject<{ id: string }>(AGE_ONE_HORIZON, [DORMANCY_DAYS])).rows.length;
    }
  } finally {
    c.release();
  }
}

// ── research service client ─────────────────────────────────────────────────────
// rw-boundary-brainstorm: a brainstorm's gap research goes through the request boundary (POST /research/derived), the
// refinery's only submit path: it sends the personal item, the boundary forms the public question. A refusal is an
// answer ({refused}), not an error; no job exists then. Nothing here posts a query to /research.
const DOOR_TIMEOUT_MS = num("IDEA_DOOR_TIMEOUT_MS", 420_000);
async function submitDerived(body: Record<string, unknown>): Promise<DoorAnswer> {
  for (let i = 0; ; i++) {
    const r = await fetch(`${RESEARCH_URL}/research/derived`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-brain-key": MCP_ACCESS_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(DOOR_TIMEOUT_MS), // longer than the boundary's worst case (the local model up to ~120 s, then up to 5 link fetches)
    });
    if (r.status === 429 && i < BACKPRESSURE_RETRIES) { await sleep(BACKPRESSURE_MS); continue; }
    // the door answers fixed codes; never echo our own request into a log
    if (!r.ok) throw new Error(`research derived submit ${r.status}: ${(await r.text().catch(() => "")).slice(0, 120)}`);
    const d = await r.json();
    if (d.job_id) return { jobId: String(d.job_id) };
    if (d.refused) return { refused: String(d.refused) };
    throw new Error("research derived submit: neither job_id nor refused in the response");
  }
}

async function recordDelivered(d: { job_id: string; ok: boolean }): Promise<void> {
  const r = await fetch(`${RESEARCH_URL}/research/derived/delivered`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-brain-key": MCP_ACCESS_KEY },
    body: JSON.stringify({ deliveries: [d] }),
  });
  if (!r.ok) throw new Error(`research derived delivered ${r.status}`);
}

async function jobResult(jobId: string): Promise<{ status: string; result?: JobResult; error?: string }> {
  const r = await fetch(`${RESEARCH_URL}/research/jobs/${jobId}`, { headers: { "x-brain-key": MCP_ACCESS_KEY } });
  if (!r.ok) return { status: "unknown" };
  const j = await r.json();
  return { status: j.status, result: j.result, error: j.error };
}

// rw-boundary-brainstorm: a brainstorm-gap job's result. GET /research/jobs/:id answers 404 to this key for it (slot 780:
// a brainstorm run is its owner's alone), so the refinery reads it through the one narrow read the service gives the
// caller that opened the hand-back (research-service GET /research/derived/result/:id). 404 = not finished yet (or not
// ours): keep polling until the deadline, as before.
const gapInFlight = new Set<string>();
async function derivedResult(jobId: string): Promise<{ status: string; result?: JobResult; error?: string }> {
  const r = await fetch(`${RESEARCH_URL}/research/derived/result/${jobId}`, { headers: { "x-brain-key": MCP_ACCESS_KEY } });
  if (!r.ok) { await r.body?.cancel(); return { status: "unknown" }; }
  const j = await r.json();
  return { status: j.status, result: j.result ?? undefined, error: j.error };
}

async function pollDerived(jobId: string): Promise<{ ok: boolean; result?: JobResult; error?: string }> {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const jr = await derivedResult(jobId);
      if (jr.status === "done") return { ok: true, result: jr.result ?? {} };
      if (jr.status === "error" || jr.status === "cancelled") return { ok: false, error: jr.error || jr.status };
    } catch { /* transient; poll again */ }
    await sleep(POLL_MS);
  }
  return { ok: false, error: "poll timeout" };
}

async function pollJob(jobId: string): Promise<{ ok: boolean; result?: JobResult; error?: string }> {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const jr = await jobResult(jobId);
      if (jr.status === "done") return { ok: true, result: jr.result ?? {} };
      if (jr.status === "error" || jr.status === "cancelled") return { ok: false, error: jr.error || jr.status };
    } catch { /* transient; poll again */ }
    await sleep(POLL_MS);
  }
  return { ok: false, error: "poll timeout" };
}

// ── Mattermost REST v4 (mirrors agent-bridge MattermostAdapter) ─────────────────
let _mmTeamId: string | null = null;
const mmHeaders = () => ({ Authorization: `Bearer ${MM_TOKEN}`, "content-type": "application/json" });

async function mmTeam(): Promise<string> {
  if (_mmTeamId) return _mmTeamId;
  const r = await fetch(`${MM_URL}/api/v4/users/me/teams`, { headers: mmHeaders() });
  if (!r.ok) throw new Error(`mm teams ${r.status}`);
  const teams = await r.json();
  if (!Array.isArray(teams) || !teams.length) {
    throw new Error("the idea-refinery bot is not on any Mattermost TEAM yet — add it to your team");
  }
  const id = String(teams[0].id);
  _mmTeamId = id;
  return id;
}

// rw-idea-privacy: the channel is LOOKED UP, never created (#ideas was created PUBLIC: every member of the bot's team
// could read every user's dossier), and it is used only while no second human can read it (mm-privacy.ts). Checked
// when the loop starts and again right before EVERY post (privatePost), since a channel's members and type can change
// while a gap's research runs. No owner -> Mattermost mapping exists, so the channel's one human cannot be checked
// against the idea's owner; it must be one of IDEA_BRAINSTORM_OPERATORS (the people a brainstorm answers).
class ChannelRefused extends Error {}

async function privateChannel(name: string): Promise<string> {
  const teamId = await mmTeam();
  const c = await mmGet(`/teams/${teamId}/channels/name/${name}`);
  await assertPrivate(String(c.id), String(c.type ?? ""), name);
  return String(c.id);
}

async function assertPrivate(channelId: string, type: string | null, name = MM_CHANNEL): Promise<void> {
  const t = type ?? String((await mmGet(`/channels/${channelId}`)).type ?? "");
  const members: MmMember[] = [];
  for (const m of await mmGet(`/channels/${channelId}/members?per_page=200`)) {
    const u = await mmGet(`/users/${m.user_id}`);
    members.push({ user_id: String(m.user_id), username: String(u.username ?? "").toLowerCase(), is_bot: !!u.is_bot });
  }
  const why = channelRefusal(t, members, OPERATORS);
  if (why) throw new ChannelRefused(`#${name} ${why}`);
}

// every brainstorm post: the channel is checked again first (a gap's research lands minutes after the check before it)
async function privatePost(channelId: string, message: string, rootId: string | null): Promise<{ id: string }> {
  await assertPrivate(channelId, null);
  return await mmPost(channelId, message, rootId);
}

async function mmPost(channelId: string, message: string, rootId: string | null): Promise<{ id: string }> {
  const body: Record<string, unknown> = { channel_id: channelId, message: message.slice(0, MM_MAX_CHARS) };
  if (rootId) body.root_id = rootId;
  const r = await fetch(`${MM_URL}/api/v4/posts`, { method: "POST", headers: mmHeaders(), body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`mm post ${r.status}: ${(await r.text().catch(() => "")).slice(0, 150)}`);
  return await r.json();
}

// ── delivery (§7): the idea's room, and nowhere else (rw-p8a4-ideas, rw-idea-privacy; deliver.ts) ─────────────
async function sqlRows<T>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}

async function deliverForIdea(idea: OwedIdea, result: JobResult): Promise<boolean> {
  const out = await deliverDossier({
    sql: sqlRows,
    // rw-settings-store: the idea owner's refinery.resurface_max_dist, else IDEA_RESURFACE_MAX_DIST
    resurfaceMaxDist: settingNumber(await ownerSetting(sqlRows, idea.owner_sub, "refinery.resurface_max_dist"), RESURFACE_MAX_DIST, 0.05, 1),
    log: (m) => console.log(m),
  }, idea, result);
  return out === "delivered";
}

// ── the pass: research-now + delivery (no nightly drain, P4a) ─────────────────────
type Summary = { research_now: number; delivered: number; failed: number; dormant: number };

/** `research now`: flagged ideas are queued through the database's own coalescing path. */
async function researchNow(): Promise<number> {
  const c = await pool.connect();
  try {
    const r = await c.queryObject<{ id: string }>(
      `WITH flagged AS (
         SELECT i.id, i.current_revision, i.summary FROM ideas i
          WHERE i.metadata->>'research_now' = 'true' AND i.status <> 'archived'
          ORDER BY i.updated_at LIMIT $1)
       SELECT f.id::text, public.idea_research_now(f.id)::text AS job
         FROM flagged f`,
      [RUN_MAX],
    );
    if (r.rows.length) {
      await c.queryArray(`UPDATE ideas SET metadata = metadata - 'research_now' WHERE id = ANY($1::uuid[])`, [r.rows.map((x) => x.id)]);
    }
    return r.rows.length;
  } finally {
    c.release();
  }
}

// rw-boundary-ideas (slot 580): the finished jobs of queued idea hand-backs, through the hand-back (deliver.ts)
async function deliverThroughHandbacks(): Promise<{ delivered: number; failed: number; missing: boolean }> {
  return await deliverHandbacks({
    sql: sqlRows,
    resurfaceMaxDist: RESURFACE_MAX_DIST,
    log: (m) => console.log(m),
    idea: async (id) => (await sqlRows<OwedIdea>(`SELECT ${OWED_COLS} FROM ideas i WHERE i.id = $1::uuid`, [id]))[0] ?? null,
    markFailed: (idea) => markFailed(idea as OwedIdea),
  }, RUN_MAX);
}

async function deliverPending(): Promise<{ delivered: number; failed: number }> {
  const hb = await deliverThroughHandbacks();
  let delivered = hb.delivered, failed = hb.failed;
  for (const idea of await selectPending(RUN_MAX)) {
    const jr = await jobResult(idea.last_job_id!);
    if (jr.status === "done") {
      try { if (await deliverForIdea(idea, jr.result ?? {})) delivered++; }
      catch (e) { console.error(`deliver failed for ${idea.id}: ${(e as Error).message}`); } // retried next pass
    } else if (jr.status === "error" || jr.status === "cancelled") {
      await markFailed(idea); failed++;
    }
  }
  return { delivered, failed };
}

/** rw-idea-schedule: queue the ideas of users on a daily/weekly schedule whose time has come. */
async function runScheduled(): Promise<number> {
  const c = await pool.connect();
  try {
    const r = await c.queryObject<{ n: number }>(`SELECT public.idea_schedule_drain(now()) AS n`);
    return Number(r.rows[0]?.n ?? 0);
  } catch (e) {
    console.error(`schedule drain: ${(e as Error).message}`);
    return 0;
  } finally {
    c.release();
  }
}

async function runPass(): Promise<Summary> {
  const dormant = await ageIdeas();          // IR.5: fizzle BEFORE delivery, so fresh work isn't aged
  const research_now = await researchNow();
  await runScheduled();                      // rw-idea-schedule: start each user's ideas at their chosen time
  const { delivered, failed } = await deliverPending();
  const s: Summary = { research_now, delivered, failed, dormant };
  if (research_now || delivered || failed || dormant) console.log(`pass: ${JSON.stringify(s)}`);
  return s;
}

// Single-flight: a second /run (or a delivery tick) while a pass is in progress is a no-op.
let passing = false;
async function handleRun(wait: boolean): Promise<Record<string, unknown>> {
  if (passing) return { already_running: true };
  passing = true;
  const p = runPass().finally(() => { passing = false; });
  if (wait) return await p as unknown as Record<string, unknown>;
  p.catch((e) => console.error(`pass error: ${(e as Error).message}`));
  return { started: true };
}

// The delivery loop: dossiers reach the idea's room shortly after their research finishes. This is
// delivery only - research is never waiting on it (the database queued it at capture/change).
const DELIVERY_POLL_MS = num("IDEA_DELIVERY_POLL_MS", 60000);
setInterval(() => { void handleRun(false).catch(() => {}); }, Math.max(5000, DELIVERY_POLL_MS));

// ── Grounded brainstorm (§7.2) — a LOCAL research consultant, nothing leaves the box ──
// An operator reply under a dossier in #ideas is honed by the LOCAL model (qwen via the
// llm-gateway) with the SAME Open Brain MCP tooling OWUI has (Option A) — but every reply is
// GROUNDED: force search_claims first (Gate A), draft from cited evidence only, then a validation
// pass strips any line not supported by the evidence it cites (Gate B); if nothing grounds the
// answer, that's a GAP → research (never answer from model memory). No cloud model, no cloud MCP.
const CHAT_API_BASE = env("CHAT_API_BASE", "http://llama-cpp:8080/v1").replace(/\/+$/, "");
// :nothink — a direct reply. The thinking variant emits ~700 reasoning tokens first, which risk
// eating max_tokens and leaving `content` empty → a silent non-reply. :nothink is fast + robust.
const CHAT_MODEL = env("CHAT_MODEL", "local-small");
const CHAT_API_KEY = env("CHAT_API_KEY", "not-needed");
const BRAINSTORM_ON = env("IDEA_BRAINSTORM", "1") !== "0" && !!MM_TOKEN;
const BRAINSTORM_POLL_MS = num("IDEA_BRAINSTORM_POLL_MS", 4000);
const BRAINSTORM_MAX_TOKENS = num("IDEA_BRAINSTORM_MAX_TOKENS", 1200);
// Mattermost usernames whose replies get a brainstorm. No shipped default (it named one
// operator). BLANK = NOBODY: a brainstorm reads private Open Brain thoughts back into the
// channel and can start internet research, so the list is an authorisation list and an
// empty one authorises no one (mayBrainstorm; the startup line at the bottom says so).
const OPERATORS = new Set(
  env("IDEA_BRAINSTORM_OPERATORS", "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
);
// The poll loop's authorisation guard. Membership ONLY - an empty set denies everyone.
// test-operators-guard.ts reads this function and the loop's call out of this file.
function mayBrainstorm(ops: Set<string>, uname: string): boolean {
  return ops.has(uname);
}

// MCP client to openbrain-mcp (OWUI parity: the same core tools OWUI reaches). search_claims is
// always forced (Gate A). TOOL_MODE: "read" = grounding/read set (default, no writes), "all" = every
// core tool, or a CSV of explicit tool names.
const MCP_URL = env("OPENBRAIN_MCP_URL", "http://openbrain-mcp:8000").replace(/\/+$/, "");
const TOOL_MODE = env("IDEA_BRAINSTORM_TOOLS", "read");
const READ_TOOLS = new Set(["search_claims", "search", "fetch", "search_thoughts", "list_thoughts", "find_idea", "get_thread_sources", "thought_stats"]);
const MAX_TOOL_ITERS = num("IDEA_BRAINSTORM_TOOL_ITERS", 2); // extra tool-gathering rounds after the forced seed
const EV_CAP = num("IDEA_BRAINSTORM_EV_CAP", 18);            // bound the evidence pool so validation stays reliable
const VAL_BATCH = num("IDEA_BRAINSTORM_VAL_BATCH", 6);       // validate lines in small batches (each vs only its cited evidence)
const CLAIM_SEARCH_LIMIT = num("IDEA_CLAIM_SEARCH_LIMIT", 8);

const GATHER_SYSTEM =
  "You are gathering GROUNDING for an Idea Refinery discussion. Use the Open Brain tools (search_claims is primary) " +
  "to collect claims/sources relevant to the user's latest message. Make focused tool calls; stop when you have enough. Do not answer yet.";
const GROUNDED_SYSTEM = [
  "You are the Idea Refinery's research consultant in a Mattermost thread, running on the user's LOCAL model.",
  "You hone a captured idea by GROUNDING every statement in the numbered EVIDENCE (researched claims/sources) — never your own memory.",
  "You are unbiased and fact-driven: you do NOT flatter the idea or continue the user's assumptions; you report what the evidence supports and name what it does not.",
  "Answer the user's SPECIFIC question focusedly in 3-8 NUMBERED lines (not a knowledge dump). One assertion per line, each ending with the evidence id(s) it rests on: `1. <assertion> [E2]`.",
  "Assert ONLY what a cited item states; invent nothing; cite the FEWEST ids that actually support the line.",
  "If the question is not answered by any evidence, write `GAP: <what needs research>` (no citation).",
].join("\n");
const VALIDATION_SYSTEM =
  "You are a strict fact-checker. For EACH line you are given the line and ONLY the evidence it cites. Decide if the line is SUPPORTED by " +
  "that evidence — using ONLY what the evidence states (no outside knowledge). Overstatement or an added detail the evidence does not state = " +
  'not supported. Reply ONLY as JSON: {"lines":[{"id":"1","supported":true|false},...]} covering every line id given.';
const GAP_QUERY_SYSTEM =
  'The user asked something our grounded claims do not yet cover. Phrase ONE focused research question that would fill the gap. Reply ONLY as JSON: {"gap_query":"..."}.';

let _botId = "";
const _userNames = new Map<string, string>();

// deno-lint-ignore no-explicit-any
async function mmGet(path: string): Promise<any> {
  const r = await fetch(`${MM_URL}/api/v4${path}`, { headers: mmHeaders() });
  if (!r.ok) throw new Error(`mm GET ${path} ${r.status}`);
  return await r.json();
}

async function botId(): Promise<string> {
  if (_botId) return _botId;
  const me = await mmGet("/users/me");
  _botId = String(me.id);
  return _botId;
}

async function userName(id: string): Promise<string> {
  const c = _userNames.get(id);
  if (c !== undefined) return c;
  try {
    const u = await mmGet(`/users/${id}`);
    const n = String(u.username ?? "").toLowerCase();
    _userNames.set(id, n);
    return n;
  } catch { return ""; }
}

// A chat completion (optionally tool-enabled). Returns the raw first choice.message.
// deno-lint-ignore no-explicit-any
async function chatRaw(messages: any[], opts: Record<string, unknown> = {}): Promise<any> {
  const r = await fetch(`${CHAT_API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${CHAT_API_KEY}` },
    body: JSON.stringify({ model: CHAT_MODEL, messages, max_tokens: BRAINSTORM_MAX_TOKENS, user: "idea-brainstorm", ...opts }),
  });
  if (!r.ok) throw new Error(`local chat ${r.status}: ${(await r.text().catch(() => "")).slice(0, 150)}`);
  const d = await r.json();
  return d.choices?.[0]?.message ?? {};
}
// A JSON-mode chat that returns a parsed object (validation + gap-query). Empty/parse-fail -> {}.
// deno-lint-ignore no-explicit-any
async function chatJson(messages: any[]): Promise<any> {
  const m = await chatRaw(messages, { temperature: 0, response_format: { type: "json_object" }, max_tokens: 600 });
  try { return JSON.parse(String(m.content ?? "").trim()); } catch { return {}; }
}

// ── MCP client to openbrain-mcp (streamable-HTTP JSON-RPC; ported from tools/…/promote.py) ──
let _mcpSid: string | null = null;
// deno-lint-ignore no-explicit-any
let _mcpTools: any[] | null = null;
// deno-lint-ignore no-explicit-any
async function mcpRpc(method: string, params: unknown, notif = false): Promise<any> {
  const payload: Record<string, unknown> = { jsonrpc: "2.0", method, params };
  if (!notif) payload.id = 1;
  const h: Record<string, string> = { "x-brain-key": MCP_ACCESS_KEY, "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (_mcpSid) h["mcp-session-id"] = _mcpSid;
  const r = await fetch(MCP_URL, { method: "POST", headers: h, body: JSON.stringify(payload) });
  const sid = r.headers.get("mcp-session-id");
  if (sid) _mcpSid = sid;
  if (notif) { await r.body?.cancel(); return null; }
  const ct = r.headers.get("content-type") ?? "";
  const raw = await r.text();
  if (ct.includes("text/event-stream")) {
    let obj = null;
    for (const line of raw.split(/\r?\n/)) if (line.startsWith("data:")) obj = JSON.parse(line.slice(5).trim());
    return obj;
  }
  return raw.trim() ? JSON.parse(raw) : null;
}
// Handshake once + fetch the OpenAI-format tool specs qwen may call (allowlist-filtered).
// deno-lint-ignore no-explicit-any
async function mcpTools(): Promise<any[]> {
  if (_mcpTools) return _mcpTools;
  await mcpRpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "idea-refinery", version: "1" } });
  try { await mcpRpc("notifications/initialized", {}, true); } catch { /* */ }
  const tl = await mcpRpc("tools/list", {});
  // deno-lint-ignore no-explicit-any
  const all = (tl?.result?.tools ?? []) as any[];
  // deno-lint-ignore no-explicit-any
  const allow = (t: any) => TOOL_MODE === "all" ? true
    : TOOL_MODE === "read" ? READ_TOOLS.has(t.name)
    : TOOL_MODE.split(",").map((s) => s.trim()).includes(t.name);
  _mcpTools = all.filter(allow).map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.inputSchema ?? { type: "object", properties: {} } },
  }));
  return _mcpTools;
}
async function mcpCall(name: string, args: unknown): Promise<string> {
  const resp = await mcpRpc("tools/call", { name, arguments: args });
  if (!resp) return "(no response)";
  if (resp.error) return `(tool error: ${JSON.stringify(resp.error).slice(0, 200)})`;
  const res = resp.result ?? resp;
  for (const c of (res.content ?? [])) if (c.type === "text") return String(c.text ?? "");
  return "(no text content)";
}

// ── evidence registry: search_claims text -> discrete items; other tools -> one item each ──
function toEvidence(tool: string, text: string, start: number): { id: string; text: string }[] {
  const items: { id: string; text: string }[] = [];
  const t = (text ?? "").trim();
  if (!t || /^No grounded claims found/i.test(t) || /^\(no /.test(t) || /^\(tool error/i.test(t)) return items;
  if (tool === "search_claims") {
    const blocks = t.split(/\n(?=--- Claim )/).map((b) => b.trim()).filter((b) => b.startsWith("--- Claim"));
    for (const b of blocks) items.push({ id: `E${start + items.length + 1}`, text: b });
    if (!blocks.length) items.push({ id: `E${start + 1}`, text: t.slice(0, 1200) });
  } else items.push({ id: `E${start + 1}`, text: `[${tool}] ${t.slice(0, 1200)}` });
  return items;
}
// deno-lint-ignore no-explicit-any
function addEv(ev: any[], tool: string, text: string) {
  for (const it of toEvidence(tool, text, ev.length)) { if (ev.length >= EV_CAP) break; if (!ev.some((x) => x.text === it.text)) ev.push(it); }
}
function citedIds(line: string): string[] { return [...new Set([...line.matchAll(/E(\d+)/g)].map((m) => `E${m[1]}`))]; }

// Gate B — validate lines in small batches, each against ONLY its cited evidence (retry once on parse fail).
// A line with no citation, or one the model does not confirm, is dropped. Fail-closed per batch.
async function validateLines(numbered: { id: string; text: string }[], evById: Map<string, string>): Promise<Set<string>> {
  const ok = new Set<string>();
  for (let i = 0; i < numbered.length; i += VAL_BATCH) {
    const batch = numbered.slice(i, i + VAL_BATCH);
    const payload = batch.map((l) => {
      const ids = citedIds(l.text);
      const ev = ids.map((id) => `  ${id}: ${evById.get(id) ?? "(missing)"}`).join("\n") || "  (no evidence cited)";
      return `LINE ${l.id}: ${l.text}\nCITED EVIDENCE:\n${ev}`;
    }).join("\n\n---\n\n");
    let verdict = new Map<string, boolean>();
    for (let attempt = 0; attempt < 2 && !verdict.size; attempt++) {
      const v = await chatJson([{ role: "system", content: VALIDATION_SYSTEM }, { role: "user", content: payload }]);
      // deno-lint-ignore no-explicit-any
      verdict = new Map((v.lines ?? []).map((x: any) => [String(x.id), x.supported !== false]));
    }
    for (const l of batch) if (citedIds(l.text).length && verdict.get(l.id) === true) ok.add(l.id);
  }
  return ok;
}

// A short human-readable label for an evidence item (the source it is grounded in).
function evLabel(text: string): string {
  const m = text.match(/Grounded in:\s*(.+)$/m);
  if (m) return m[1].replace(/\s*\(https?:[^)]*\)/g, "").slice(0, 100).trim();
  const t = text.match(/^\[(\w+)\]/);
  return t ? `${t[1]} result` : "claim";
}

// The grounded enforcement loop (§7.2.2). 0 bind+load -> 1 RETRIEVE (Gate A: force search_claims)
// -> 2 tool loop (OWUI parity) -> 3 draft from evidence -> 4 VALIDATE (Gate B: strip unsupported)
// -> 5 post the grounded synthesis, or collapse to a research GAP. Never answers from model memory.
// deno-lint-ignore no-explicit-any
async function brainstormReply(channelId: string, threadRoot: string, bid: string): Promise<void> {
  // 0 · bind + load — dossier root = context; operator posts = user, our posts = assistant.
  const th = await mmGet(`/posts/${threadRoot}/thread`);
  const order: string[] = th.order ?? [];
  const posts = th.posts ?? {};
  // deno-lint-ignore no-explicit-any
  const ordered = order.map((id) => posts[id]).filter(Boolean).sort((a: any, b: any) => (a.create_at ?? 0) - (b.create_at ?? 0));
  if (!ordered.length) return;
  const dossier = String(ordered[0].message ?? "").slice(0, 6000);
  // deno-lint-ignore no-explicit-any
  const turns: any[] = [];
  for (const p of ordered.slice(1)) {
    if (p.type) continue;
    const content = String(p.message ?? "").trim();
    if (content) turns.push({ role: p.user_id === bid ? "assistant" : "user", content, user_id: String(p.user_id ?? ""), post_id: String(p.id ?? "") });
  }
  const recent = turns.slice(-10);
  // deno-lint-ignore no-explicit-any
  const lastUser = [...recent].reverse().find((t: any) => t.role === "user");
  if (!lastUser) return;

  // 1 · RETRIEVE — Gate A: force search_claims before any prose.
  // deno-lint-ignore no-explicit-any
  const evidence: any[] = [];
  const tools = await mcpTools();
  const seed = await mcpCall("search_claims", { query: lastUser.content, limit: CLAIM_SEARCH_LIMIT, min_confidence: 0 });
  addEv(evidence, "search_claims", seed);

  // 2 · gather (OWUI parity) — qwen may call more tools for additional grounding.
  // deno-lint-ignore no-explicit-any
  const gather: any[] = [
    { role: "system", content: `${GATHER_SYSTEM}\n\nIDEA:\n${dossier}` },
    ...recent,
    { role: "system", content: `Initial claim search results:\n${seed.slice(0, 2500)}\nGather ADDITIONAL grounding via tools if useful, else stop.` },
  ];
  for (let i = 0; i < MAX_TOOL_ITERS; i++) {
    const m = await chatRaw(gather, { tools, tool_choice: "auto", temperature: 0.2, max_tokens: 400 });
    const calls = m.tool_calls ?? [];
    if (!calls.length) break;
    gather.push({ role: "assistant", content: m.content ?? "", tool_calls: calls });
    for (const tc of calls) {
      // deno-lint-ignore no-explicit-any
      let args: any = {};
      try { args = JSON.parse(tc.function?.arguments ?? "{}"); } catch { /* */ }
      const out = await mcpCall(tc.function?.name ?? "", args);
      addEv(evidence, tc.function?.name ?? "", out);
      gather.push({ role: "tool", tool_call_id: tc.id, content: out.slice(0, 3000) });
    }
  }

  // If nothing grounds it, don't draft — go straight to the gap.
  if (evidence.length) {
    // 3 · DRAFT — grounded numbered lines, cite by evidence id.
    const evText = evidence.map((e) => `${e.id}: ${e.text}`).join("\n\n");
    const dm = await chatRaw([
      { role: "system", content: `${GROUNDED_SYSTEM}\n\n--- IDEA DOSSIER (context) ---\n${dossier}\n--- END DOSSIER ---` },
      ...recent,
      { role: "user", content: `EVIDENCE (cite by id):\n${evText}\n\nUsing ONLY this evidence, answer my last message as grounded numbered lines; mark anything unsupported as a GAP line.` },
    ], { temperature: 0.2 });
    const draft = String(dm.content ?? "").trim();

    // 4 · VALIDATE — Gate B: strip any line not supported by the evidence it cites.
    const evById = new Map<string, string>(evidence.map((e) => [e.id, e.text]));
    const lines = draft.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const numbered = lines.filter((l) => /^\d+[.)]/.test(l)).map((l, i) => ({ id: String(i + 1), text: l.replace(/^\d+[.)]\s*/, "") }));
    const gapLines = lines.filter((l) => /^GAP:/i.test(l)).map((l) => l.replace(/^GAP:\s*/i, "").trim());
    const okIds = numbered.length ? await validateLines(numbered, evById) : new Set<string>();
    const survivors = numbered.filter((l) => okIds.has(l.id));

    // 5 · OUTCOME — post the grounded synthesis with visible provenance.
    if (survivors.length) {
      const used = new Set<string>();
      for (const s of survivors) for (const id of citedIds(s.text)) used.add(id);
      const key = [...used].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
        .map((id) => `${id} — ${evLabel(evById.get(id) ?? "")}`).join("\n");
      const body = survivors.map((s) => `• ${s.text}`).join("\n");
      const tail = gapLines.length ? `\n\n_Open (needs research): ${gapLines.join("; ")}_` : "";
      await privatePost(channelId, `${body}${tail}\n\n**Grounded in:**\n${key}\n\n_Every point above is checked against a researched claim. Reply to keep honing._`, threadRoot);
      return;
    }
  }

  // GAP — nothing grounded survived: open research on the specific gap (never answer from memory).
  // rw-boundary-brainstorm: the gap goes through the request boundary, detached (the door may ask the local model; the
  // research then runs for minutes). No question is built from the raw reply: a gap the model cannot phrase starts no job
  // and the thread gets one private rephrase message (gap.ts).
  const ownerSub = (await sqlRows<{ owner_sub: string | null }>(`SELECT owner_sub FROM ideas WHERE thread_root = $1 LIMIT 1`, [threadRoot]).catch(() => []))[0]?.owner_sub ?? null;
  const links = threadSourceLinks(ordered, bid, String(ordered[0].id));
  const username = await userName(String(lastUser.user_id));
  runGapResearch({
    phrase: async () => {
      const gq = await chatJson([{ role: "system", content: GAP_QUERY_SYSTEM }, { role: "user", content: `IDEA:
${dossier.slice(0, 1500)}

USER ASKED:
${lastUser.content}` }]);
      return typeof gq.gap_query === "string" ? gq.gap_query : null;
    },
    door: submitDerived,
    poll: pollDerived,
    onJob: (id, done) => { if (done) gapInFlight.delete(id); else gapInFlight.add(id); },
    post: (m) => privatePost(channelId, m, threadRoot),
    delivered: recordDelivered,
  }, { channelId, threadRoot, postId: String(lastUser.post_id), ownerSub, reply: lastUser.content, username, links })
    .catch((e) => console.error(`gap research failed (${threadRoot.slice(0, 8)}): ${(e as Error).message}`));
}

// rw-boundary-brainstorm: the resume sweep. A gap's delivery lives in a detached promise: a refinery restart, a door call that
// timed out while the service went on, or a failed delivery record leaves a queued brainstorm-gap hand-back whose job
// finished and whose thread was never told. Every GAP_RESUME_MS (and once at start) the finished ones of THIS channel are
// read through the narrow read, posted (through the channel check) and closed delivered / failed (gap.ts resumeGapDeliveries).
const GAP_RESUME_MS = num("IDEA_GAP_RESUME_MS", 60000);
let gapResumeChannel = "";
let gapResumeStarted = false;
let gapResumeBusy = false;
const gapUnreadable = new Set<string>();
async function gapResumeTick(): Promise<void> {
  if (gapResumeBusy || !gapResumeChannel) return;
  gapResumeBusy = true;
  try {
    const n = await resumeGapDeliveries({
      channelId: gapResumeChannel,
      list: () => sqlRows<{ job_id: string; deliver: Record<string, unknown> | null }>(`SELECT job_id::text AS job_id, deliver FROM public.handback_deliverables('brainstorm-gap', 100)`),
      inFlight: (id) => gapInFlight.has(id),
      read: async (id) => {
        if (gapUnreadable.has(id)) return null;
        const jr = await derivedResult(id);
        if (jr.status === "done") return { ok: true, result: jr.result ?? {} };
        if (jr.status === "error" || jr.status === "cancelled") return { ok: false, error: jr.error || jr.status };
        gapUnreadable.add(id); // not ours (another key's row): do not ask again until a restart
        return null;
      },
      post: (root, m) => privatePost(gapResumeChannel, m, root),
      delivered: recordDelivered,
    });
    if (n) console.log(`gap resume: closed ${n} undelivered brainstorm-gap hand-back(s)`);
  } catch (e) {
    console.error(`gap resume failed: ${(e as Error).message}`);
  } finally { gapResumeBusy = false; }
}
function startGapResume(channelId: string): void {
  gapResumeChannel = channelId;
  if (gapResumeStarted) return;
  gapResumeStarted = true;
  void gapResumeTick();
  setInterval(() => { void gapResumeTick(); }, Math.max(5000, GAP_RESUME_MS));
}

/** rw-settings-store: the owner of the idea whose dossier thread this is wants brainstorms (default: yes). */
async function brainstormWanted(threadRoot: string): Promise<boolean> {
  const owner = (await sqlRows<{ owner_sub: string | null }>(`SELECT owner_sub FROM ideas WHERE thread_root = $1 LIMIT 1`, [threadRoot]).catch(() => []))[0]?.owner_sub;
  const on = settingBool(await ownerSetting(sqlRows, owner, "refinery.brainstorm"), true);
  if (!on) console.log(`brainstorm: off for the owner of thread ${threadRoot.slice(0, 8)} (their refinery.brainstorm)`);
  return on;
}

// The brainstorm poll loop: watch #ideas for operator replies under a dossier + respond LOCALLY.
async function brainstormLoop(): Promise<void> {
  let bid: string;
  let channelId: string;
  try {
    bid = await botId();
    channelId = await privateChannel(MM_CHANNEL);
  } catch (e) {
    const refused = e instanceof ChannelRefused;
    console.error(`brainstorm: cannot start (${(e as Error).message}); retrying in ${refused ? "10 min" : "60s"}`);
    setTimeout(brainstormLoop, refused ? 600000 : 60000);
    return;
  }
  startGapResume(channelId);
  console.log(`brainstorm loop live on #${MM_CHANNEL} (LOCAL model ${CHAT_MODEL} @ ${CHAT_API_BASE})`);
  let since = Date.now();
  const seen = new Set<string>();
  while (true) {
    try {
      const d = await mmGet(`/channels/${channelId}/posts?since=${since}`);
      const arr = Object.values(d.posts ?? {}).sort((a: any, b: any) => (a.create_at ?? 0) - (b.create_at ?? 0));
      for (const p of arr as any[]) {
        since = Math.max(since, p.create_at ?? 0);
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        if (p.type) continue;                        // system posts
        if (p.user_id === bid) continue;             // our own (dossiers + brainstorm replies)
        const props = p.props ?? {};
        if (props.from_bridge || props.from_claude || props.from_webhook) continue;
        if (!p.root_id) continue;                    // only an operator REPLY under a dossier
        const uname = await userName(p.user_id);
        if (!mayBrainstorm(OPERATORS, uname)) continue;
        try {
          await assertPrivate(channelId, null);   // rw-idea-privacy: never answer where a second person reads
        } catch (e) {
          console.error(`brainstorm: stopped (${(e as Error).message})`);
          setTimeout(brainstormLoop, 600000);
          return;
        }
        // rw-settings-store: the idea's owner may turn brainstorms off for their ideas (refinery.brainstorm);
        // IDEA_BRAINSTORM stays the service's master switch (this loop does not run without it)
        if (!await brainstormWanted(String(p.root_id))) continue;
        try { await brainstormReply(channelId, p.root_id, bid); }
        catch (e) { console.error(`brainstorm reply failed (${String(p.root_id).slice(0, 8)}): ${(e as Error).message}`); }
      }
      if (seen.size > 2000) seen.clear(); // `since` already guards re-processing
    } catch (e) {
      console.error(`brainstorm poll error: ${(e as Error).message}`);
    }
    await sleep(BRAINSTORM_POLL_MS);
  }
}

// ── HTTP ────────────────────────────────────────────────────────────────────────
Deno.serve({ port: PORT }, async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname === "/health") {
    let db = false;
    try { const c = await pool.connect(); try { await c.queryArray("SELECT 1"); db = true; } finally { c.release(); } } catch { /* */ }
    return Response.json({ ok: db, db, service: "openbrain-idea-refinery" }, { status: db ? 200 : 503 });
  }
  if (req.method === "POST" && url.pathname === "/run") {
    try {
      return Response.json(await handleRun(url.searchParams.get("wait") === "1"));
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 500 });
    }
  }
  return new Response("not found", { status: 404 });
});

console.log(`openbrain-idea-refinery listening on :${PORT} (research=${RESEARCH_URL}, mm=${MM_URL})`);

// IR.4/IR.6 — the LOCAL brainstorm loop (fire-and-forget; retries its own startup).
if (BRAINSTORM_ON) {
  if (OPERATORS.size === 0) {
    console.log("brainstorm loop: IDEA_BRAINSTORM_OPERATORS is empty - brainstorms are DISABLED (replying to nobody) until it is set");
  }
  brainstormLoop();
}
else console.log("brainstorm loop OFF (no Mattermost token or IDEA_BRAINSTORM=0)");

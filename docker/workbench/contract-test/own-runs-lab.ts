// own-runs-lab.ts (rw-own-runs-complete): the whole workbench app (src/app.ts: identity seam, key gate, middleware, routes) in this
// process over a REAL database from the initdb chain, logged in as ob_workbench. Signed-in people (forward-auth tokens), an
// administrator, the administrator acting as a person, an on-behalf caller (openbrain-mcp with the user's token), a service key and
// no sign-in at all. Run by run-own-runs-lab.py in a disposable lab; never point it at a live stack.
//
//   deno run -A own-runs-lab.ts check [/app/src]      every case; one PASS / FAIL line each; exit 0 = all passed
//   deno run -A own-runs-lab.ts speed [/app/src]      the runs list at live size (seeds 2,600 jobs, 60,000 events), with EXPLAIN
//
// Markers: every string that is alice's carries ALICE; every one that is private to her (nobody but alice herself may get it) also
// starts with PRIV. bob's text carries BOB.
import { Pool } from "postgres";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const SRC = Deno.args[1] ?? "/app/src";
const MODE = Deno.args[0] ?? "check";
const HOST = Deno.env.get("LAB_DB_HOST")!;
const PW = Deno.env.get("LAB_DB_PASSWORD") ?? "labpw";

// ── the app's environment, set before it is imported ───────────────────────────────────────────────────────────
const ISS = "https://auth.lab.invalid/application/o/workbench/";
const AUD = "lab-client";
const SECRET = "lab-forward-auth-secret-0123456789abcdef0123456789";
const DOOR = "lab-door-key-0123456789abcdef";
const KEYS = { internal: "lab-internal-key-0123456789abcdef", mcp: "lab-mcp-key-0123456789abcdef01", ao: "lab-ao-key-0123456789abcdef012" };
const OIDC_ISS = "https://auth.lab.invalid/application/o/owui/";
const rsa = await generateKeyPair("RS256", { extractable: true });
const jwk = { ...(await exportJWK(rsa.publicKey)), kid: "lab", use: "sig", alg: "RS256" };
await Deno.mkdir("/tmp/vault/notes", { recursive: true });
await Deno.mkdir("/tmp/mounts/podcast-archive", { recursive: true });
for (const [k, v] of Object.entries({
  DB_HOST: HOST, DB_USER: "ob_workbench", DB_PASSWORD: PW, DB_NAME: Deno.env.get("LAB_DB_NAME") ?? "openbrain",
  WORKBENCH_KEY: KEYS.internal, WORKSPACE_DOOR_KEY: DOOR, WORKSPACE_SERVICE_KEYS: `mcp=${KEYS.mcp};ao=${KEYS.ao}`, // the list is split at ";" (identity/keys.ts)
  WORKSPACE_FORWARD_AUTH_ISSUER: ISS, WORKSPACE_FORWARD_AUTH_CLIENT_ID: AUD, WORKSPACE_FORWARD_AUTH_CLIENT_SECRET: SECRET,
  WORKSPACE_FORWARD_AUTH_ADMIN_GROUP: "research-admins", WORKSPACE_DEFAULT_SUB: "lab-default",
  MCP_OWUI_OIDC_ISSUER: OIDC_ISS, MCP_OWUI_OIDC_AUDIENCE: "owui-lab", MCP_OWUI_OIDC_JWKS: JSON.stringify({ keys: [jwk] }),
  WIKI_GIT_DIR: "/tmp/vault", CONTRACT_MOUNTS_ROOT: "/tmp/mounts", EMBEDDING_API_BASE: "http://unreachable.invalid/v1",
  CONTRACT_STREAM_POLL_MS: "100",
})) Deno.env.set(k, v);

// every line the app logs, to search for private text
const logged: string[] = [];
const realLog = console.log.bind(console);
for (const m of ["log", "warn", "error", "info", "debug"] as const) {
  console[m] = (...a: unknown[]) => void logged.push(a.map((x) => x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x)).join(" "));
}

const pool = new Pool({ hostname: HOST, port: 5432, database: Deno.env.get("LAB_DB_NAME") ?? "openbrain", user: "postgres", password: PW, tls: { enabled: false } }, 3, true);
// deno-lint-ignore no-explicit-any
async function sql<T = any>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
await sql(`ALTER ROLE ob_workbench LOGIN PASSWORD '${PW}'`);

const { app } = await import(`file://${SRC}/app.ts`);
const { ensureVaultRepo } = await import(`file://${SRC}/util/vault.ts`);
await ensureVaultRepo();

let failed = 0, passed = 0;
const check = (ok: boolean, what: string, detail = "") => {
  if (ok) passed++;
  else failed++;
  realLog(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok || !detail ? "" : `  -- ${detail.slice(0, 400)}`}`);
};

// ── callers ────────────────────────────────────────────────────────────────────────────────────────────────
const SUB = { alice: "sub-alice", bob: "sub-bob", admin: "sub-admin" } as const;
const mint = (who: keyof typeof SUB) =>
  new SignJWT({ name: who, groups: who === "admin" ? ["research-admins"] : [] }).setProtectedHeader({ alg: "HS256" }).setIssuer(ISS)
    .setAudience(AUD).setSubject(SUB[who]).setIssuedAt().setExpirationTime("2h").sign(new TextEncoder().encode(SECRET));
interface Res { status: number; text: string; all: string; cache: string; json: any }
type Caller = (method: string, path: string, body?: unknown) => Promise<Res>;
const caller = (headers: Record<string, string>): Caller => async (method, path, body) => {
  const h: Record<string, string> = { ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  if (!["GET", "HEAD"].includes(method)) h.origin = "http://wb.lab";
  const r = await app.fetch(new Request(`http://wb.lab${path.startsWith("/workbench") ? path : "/workbench/contract" + path}`, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, text, all: `${JSON.stringify([...r.headers])}\n${text}`, cache: r.headers.get("cache-control") ?? "", json };
};
const person = async (who: keyof typeof SUB) => caller({ "x-brain-key": DOOR, "x-authentik-jwt": await mint(who) });
const alice = await person("alice"), bob = await person("bob"), admin = await person("admin"), actingAdmin = await person("admin");
const anon = caller({ "x-brain-key": DOOR });
const service = caller({ "x-brain-key": KEYS.internal });
const userToken = await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "lab" }).setIssuer(OIDC_ISS).setAudience("owui-lab")
  .setSubject(SUB.alice).setIssuedAt().setExpirationTime("1h").sign(rsa.privateKey);
const onBehalf = caller({ "x-brain-key": KEYS.mcp, "x-ob-user-token": userToken });
for (const c of [alice, bob, admin]) await c("GET", "/workbench/auth/me");
// "admin" reads as themselves until actingStart(); the acting caller is the same person with the same token
const actingStart = async () => {
  const r = await actingAdmin("POST", "/workbench/auth/impersonate", { sub: SUB.alice, reason: "lab check of what acting as alice can read" });
  if (r.status !== 200) throw new Error(`impersonate: ${r.status} ${r.text}`);
};
const actingEnd = async () => {
  const r = await actingAdmin("POST", "/workbench/auth/impersonate/end");
  if (r.status !== 200) throw new Error(`impersonate end: ${r.status} ${r.text}`);
};

// ── planting ───────────────────────────────────────────────────────────────────────────────────────────────
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");
const mk = (tag: string) => `${tag}${rnd()}`;

async function team(sub: string, tag: string): Promise<string> {
  const t = `lab-team-${tag}-${rnd()}`;
  await sql(`INSERT INTO public.podcast_voice_links (id, owner_sub, route, voice) VALUES ($1, $2, 'local-tts', 'bm_george')`, [`v-${t}`, sub]);
  await sql(`INSERT INTO public.podcast_presenters (id, owner_sub, name, voice_link_id) VALUES ($1, $2, 'Alex', $4), ($3, $2, 'Blair', $4)`, [`p1-${t}`, sub, `p2-${t}`, `v-${t}`]);
  await sql(`INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ($1, $2, 'team')`, [t, sub]);
  await sql(`INSERT INTO public.podcast_team_members (team_id, position, presenter_id) VALUES ($1, 0, $2), ($1, 1, $3)`, [t, `p1-${t}`, `p2-${t}`]);
  return t;
}

/** an idea with its first revision: the trigger queues the private hand-back (slot 580) */
async function idea(sub: string, title: string, summary: string): Promise<{ id: string; hb: string }> {
  const id = crypto.randomUUID();
  await sql(`INSERT INTO public.ideas (id, title, summary, owner_sub) VALUES ($1, $2, $3, $4)`, [id, title, summary, sub]);
  await sql(`INSERT INTO public.idea_revisions (idea_id, revision, summary) VALUES ($1, 1, $2)`, [id, summary]);
  const hb = (await sql<{ id: string }>(`SELECT id::text AS id FROM public.research_handbacks WHERE inlet_kind = 'idea' AND inlet_id = $1`, [id]))[0]?.id;
  if (!hb) throw new Error("no hand-back for the idea");
  await sql(`UPDATE public.research_handbacks SET state = 'awaiting_owner' WHERE id = $1`, [hb]);
  return { id, hb };
}
async function derivedJob(question: string, result: unknown, status = "done"): Promise<string> {
  const job = crypto.randomUUID();
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, anchor, caller, request_kind, boundary, progress, result, started_at, finished_at)
             VALUES ($1, $2, 'owui', $3, $3, 'boundary', 'derived', $4::jsonb, '{"phase":"done"}', $5::jsonb, now(), now())`,
    [job, status, question, JSON.stringify({ version: "b1", lexicon: hex64(), verdict_id: hex64(), topic: "lab" }), JSON.stringify(result)]);
  return job;
}
const finish = (job: string, result: unknown) =>
  sql(`UPDATE public.research_jobs SET status = 'done', started_at = now(), finished_at = now(), progress = '{"phase":"done"}', result = $2::jsonb WHERE id = $1`, [job, JSON.stringify(result)]);
const runResult = (tag: string) => ({ synthesis: `report ${tag}`, prose: `prose ${tag}`, claims: [{ text: `claim ${tag}` }], cited_sources: [{ url: `https://example.org/${tag}`, title: `title ${tag}` }], gaps: [`gap ${tag}`] });

interface Episode { id: string; req: string }
async function episode(sub: string, teamId: string, source: { kind: string; id: string }, tag: string, shared = false): Promise<Episode> {
  const req = (await sql<{ id: string }>(`INSERT INTO public.podcast_render_requests (requester_sub, actor_sub, team_id, title, input, state) VALUES ($1, $1, $2, $3, $4::jsonb, 'failed') RETURNING id::text AS id`,
    [sub, teamId, `request ${tag}`, JSON.stringify({ source: { ...source, title: `request ${tag}`, text: `material ${tag}`, items: [{ type: source.kind, id: source.id, label: `label ${tag}`, marker: "private" }] } })]))[0].id;
  const id = crypto.randomUUID();
  const dir = `/tmp/mounts/podcast-archive/${id}`;
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(`${dir}/sidecar.json`, JSON.stringify({ audio: { file: "a.mp3" } }));
  await Deno.writeTextFile(`${dir}/a.mp3`, `audio ${tag}`);
  await Deno.writeTextFile(`${dir}/transcript.json`, JSON.stringify({ turns: [{ presenterId: "x", text: `spoken ${tag}` }] }));
  await sql(`INSERT INTO public.podcast_episodes (id, owner_sub, shared, title, team_id, audio_format, seconds, archive_dir, request_id) VALUES ($1, $2, $3, $4, $5, 'mp3', 3, $6, $7)`,
    [id, sub, shared, `episode ${tag}`, teamId, dir, req]);
  return { id, req };
}

/** the episode of a request that already exists (made through the route, or inserted) */
async function episodeFor(sub: string, teamId: string, req: string, tag: string, shared = false): Promise<Episode> {
  const id = crypto.randomUUID();
  const dir = `/tmp/mounts/podcast-archive/${id}`;
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(`${dir}/sidecar.json`, JSON.stringify({ audio: { file: "a.mp3" } }));
  await Deno.writeTextFile(`${dir}/a.mp3`, `audio ${tag}`);
  await Deno.writeTextFile(`${dir}/transcript.json`, JSON.stringify({ turns: [{ presenterId: "x", text: `spoken ${tag}` }] }));
  await sql(`INSERT INTO public.podcast_episodes (id, owner_sub, shared, title, team_id, audio_format, seconds, archive_dir, request_id) VALUES ($1, $2, $3, $4, $5, 'mp3', 3, $6, $7)`,
    [id, sub, shared, `episode ${tag}`, teamId, dir, req]);
  return { id, req };
}

// ── bob's world, then what bob reads, then alice's world, then what bob reads again ────────────────────────
const BOB = mk("BOB");
const bobTeam = await team(SUB.bob, "bob");
const bobJob = crypto.randomUUID();
await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller, created_at) VALUES ($1, 'queued', 'owui', $2, 'owui-tool', now() - interval '1 day')`, [bobJob, `question ${BOB}`]);
await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, $3)`, [bobJob, SUB.bob, `question ${BOB}`]);
await finish(bobJob, runResult(BOB));
const BOB_READS = ["/research/runs?view=all&limit=1000", "/research/runs?view=active", "/research/runs?view=archived", "/ideas?limit=200", "/podcasts?limit=200", "/podcasts/requests?limit=200", "/library/reports?limit=200"];
const bobBefore = new Map<string, string>();
for (const p of BOB_READS) {
  const r = await bob("GET", p);
  bobBefore.set(p, `${r.status} ${r.text}`);
}

const A = mk("ALICE");
const P = (s: string) => `PRIV${s}${A}`;
const aliceTeam = await team(SUB.alice, "alice");
// (a) a run formed from her idea: a derived job under the idea's hand-back (the public question)
const ideaA = await idea(SUB.alice, `idea title ${A}`, `idea words ${A}`);
const jobA = await derivedJob(`A public question for ${A}?`, {}, "queued");
await sql(`SELECT public.idea_handback_decide($1, $2::uuid, $3::uuid, '{}'::jsonb)`, [SUB.alice, ideaA.hb, jobA]);
await finish(jobA, runResult(`shared-${A}`));
// (b) her private idea run, by the owner's own "run privately", finished, its report filed private and delivered to the idea's room
const ideaB = await idea(SUB.alice, `second idea ${A}`, `second idea words ${A}`);
const privQ = `private question ${P("Q")}?`;
const jobB = (await sql<{ j: string }>(`SELECT public.idea_handback_run_private($1, $1, $2::uuid, $3)::text AS j`, [SUB.alice, ideaB.hb, privQ]))[0].j;
await finish(jobB, runResult(P("RESULT")));
// the revision the run was started from names it (the research service's stamp), and it is one of her private revisions, as the idea
// functions write them: only those are read back
await sql(`UPDATE public.idea_revisions SET research_job_id = $2, private_owner = $3 WHERE idea_id = $1`, [ideaB.id, jobB, SUB.alice]);
const reportB = (await sql<{ id: string }>(`INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, job_id, title, content, research_query)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::text AS id`, [`rk-${A}`, SUB.alice, ideaB.id, jobB, `report title ${P("TITLE")}`, `report text ${P("TEXT")}`, privQ]))[0].id;
await sql(`SELECT public.idea_deliver_dossier($1::uuid, $2, $3, '{}'::jsonb)`, [ideaB.id, jobB, `dossier ${P("DOSSIER")}`]);
// a claim of her private report, in the owner's store, and what the private run looked at (a lead and a judged source)
const claimB = (await sql<{ id: string }>(`SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL) f`, [`rk-${A}`, jobB, `claim text ${P("CLAIM")}`]))[0].id;
const leadUrl = `https://example.org/lead-${P("LEADURL")}`, seenUrl = `https://example.org/seen-${P("SRCURL")}`;
await sql(`INSERT INTO public.research_admission_trail (id, job_id, url, url_key, kind, reasons) VALUES ($1, $2, $3, $3, 'lead', '["r"]')`, [crypto.randomUUID(), jobB, leadUrl]);
await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, type, kind, trail, payload) VALUES ($1, $1, 'source', 'due_process', $2::jsonb, $3::jsonb)`,
  [jobB, JSON.stringify({ id: crypto.randomUUID(), kind: "judged", url: seenUrl }), JSON.stringify({ url: seenUrl })]);
// (c) a run from the Start dialog, from one of her documents
const jobC = await derivedJob(`A started question for ${A}?`, runResult(`started-${A}`));
await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, 'document', $2, 'user-start', $3, 'queued')`,
  [SUB.alice, `documents/${SUB.alice}/started-${A}.md#s1`, jobC]);
// a typed run of hers (acting-as reads it today)
const jobT = crypto.randomUUID();
await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller) VALUES ($1, 'queued', 'owui', $2, 'owui-tool')`, [jobT, `typed question ${A}`]);
await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, $2, $2, $3)`, [jobT, SUB.alice, `typed question ${A}`]);
await finish(jobT, runResult(`typed-${A}`));
// runs that are nobody's: a digest run, a service run, a run nobody owns
const jobDigest = await derivedJob(`A digest question ${A}?`, runResult(`digest-${A}`));
await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, 'gmail', $2, 'digest-article', $3, 'queued')`, [SUB.alice, `gm-${A}`, jobDigest]);
const jobService = crypto.randomUUID();
await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller, request_kind) VALUES ($1, 'queued', 'mattermost', 'service question', 'agent-org', 'service')`, [jobService]);
await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1, 'service:ao', 'service:ao', 'service question') ON CONFLICT DO NOTHING`, [jobService]);
const jobNobody = crypto.randomUUID();
await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller) VALUES ($1, 'queued', 'owui', 'nobody question', 'x')`, [jobNobody]);
// episodes already made: from her private report, from her private run (both hers alone), from her typed run, and a shared one
const epReport = await episode(SUB.alice, aliceTeam, { kind: "report", id: reportB }, P("EPREPORT"));
const epRun = await episode(SUB.alice, aliceTeam, { kind: "run", id: jobB }, P("EPRUN"));
const epTyped = await episode(SUB.alice, aliceTeam, { kind: "run", id: jobT }, `EPTYPED-${A}`);
const epShared = await episode(SUB.alice, aliceTeam, { kind: "run", id: jobB }, `EPSHARED-${A}`, true);

const OWN = { a: jobA, b: jobB, c: jobC };
const NOBODYS = { digest: jobDigest, service: jobService, nobody: jobNobody };
const ids = (r: Res): string[] => (r.json?.runs ?? []).map((x: any) => x.id);
const priv = (r: Res) => r.all.includes("PRIV");
const noStore = (r: Res) => /no-store/.test(r.cache) && /private/.test(r.cache);
const caches: string[] = [];
const must = (who: string, p: string, r: Res) => {
  if (!noStore(r) && !/^\/(claims|library)\b/.test(p)) caches.push(`${who} ${p} ${r.status} ${JSON.stringify(r.cache)}`);
  return r;
};

async function get(who: Caller, name: string, path: string) {
  return must(name, path, await who("GET", path));
}
async function post(who: Caller, name: string, path: string, body?: unknown) {
  return must(name, path, await who("POST", path, body));
}
const preview = (who: Caller, name: string, kind: string, id: string) => post(who, name, "/podcasts/inputs-preview", { from: { kind, id } });
const request = (who: Caller, name: string, kind: string, id: string, teamId: string) => post(who, name, "/podcasts/requests", { team_id: teamId, title: "an episode", from: { kind, id } });

if (MODE === "check") {
  realLog("== alice herself: her runs");
  const list = await get(alice, "alice", "/research/runs?view=all&limit=1000");
  for (const [k, id] of Object.entries(OWN)) {
    check(ids(list).includes(id), `(${k}) is in alice's list`);
    const d = await get(alice, "alice", `/research/runs/${id}`);
    check(d.status === 200 && d.json.run.id === id, `(${k}) detail answers alice`, `${d.status} ${d.text}`);
    const pv = await preview(alice, "alice", "run", id);
    check(pv.status === 200, `(${k}) podcast preview answers alice`, `${pv.status} ${pv.text}`);
    const rq = await request(alice, "alice", "run", id, aliceTeam);
    check(rq.status === 202, `(${k}) podcast request is taken from alice`, `${rq.status} ${rq.text}`);
  }
  check(ids(list).includes(jobT), "the typed run is in alice's list");
  for (const [k, id] of Object.entries(NOBODYS)) check(!ids(list).includes(id), `${k} run is not in alice's list`);
  check(ids(list).length === 4, "alice's list holds exactly her own four runs", `${ids(list).length}`);
  const counts = list.json.counts;
  check(counts.total === list.json.runs.length && counts.done === 4, "the counts are of the listed runs", JSON.stringify(counts));
  const q = (id: string) => list.json.runs.find((x: any) => x.id === id);
  check(q(jobA)?.question === `A public question for ${A}?`, "(a) shows the public question, never the idea's words", q(jobA)?.question);
  check(q(jobB)?.question === privQ, "(b) shows alice her own question");
  check(q(jobC)?.document === `documents/${SUB.alice}/started-${A}.md`, "(c) still names the document it was started from", q(jobC)?.document);

  realLog("== archive: can_archive says what the database does");
  for (const r of list.json.runs ?? []) {
    const c = await pool.connect();
    let did = false;
    try {
      await c.queryArray("BEGIN");
      did = (await c.queryObject<{ ok: boolean }>(`SELECT public.run_view_archive($1, $2::uuid) AS ok`, [SUB.alice, r.id])).rows[0].ok;
      await c.queryArray("ROLLBACK");
    } finally {
      c.release();
    }
    check(r.can_archive === did, `can_archive=${r.can_archive} agrees with run_view_archive=${did} for ${r.id === jobA ? "(a)" : r.id === jobB ? "(b)" : r.id === jobC ? "(c)" : "typed"}`);
  }
  check(q(jobA)?.can_archive === false && q(jobB)?.can_archive === true && q(jobC)?.can_archive === true && q(jobT)?.can_archive === true, "a run formed from an idea can't be archived; the others can");
  const no = await post(alice, "alice", `/research/runs/${jobA}/archive`);
  check(no.status === 409 && /can't be archived/.test(no.text) && !/already/.test(no.text), "asking anyway is refused with the true sentence", `${no.status} ${no.text}`);
  const un = await post(alice, "alice", `/research/runs/${jobA}/unarchive`);
  check(un.status === 409 && /not archived/.test(un.text), "unarchive of it says it is not archived", `${un.status} ${un.text}`);
  const yes = await post(alice, "alice", `/research/runs/${jobC}/archive`);
  const again = await post(alice, "alice", `/research/runs/${jobC}/archive`);
  check(yes.status === 200 && yes.json.archived === true && again.status === 409 && /already archived/.test(again.text), "a started run is archived once; twice says already archived", `${yes.status} ${again.status} ${again.text}`);
  await post(alice, "alice", `/research/runs/${jobC}/unarchive`);
  const docA = await post(alice, "alice", `/research/runs/${jobB}/document`);
  check(docA.status === 201, "alice opens her private run's report as a document", `${docA.status} ${docA.text}`);

  realLog("== alice herself: her private report, everywhere it is read");
  const mine = await get(alice, "alice", `/ideas/${ideaB.id}`);
  check(mine.json?.report?.content?.includes(P("TEXT")) && mine.json.report.title.includes(P("TITLE")) && mine.json.report_withheld === null, "the idea dossier gives alice her report as before", mine.text);
  check(mine.json?.sessions?.some((s: any) => s.id === jobB) && mine.json.refinery.members.sessions.includes(jobB), "and lists its run");
  const room = await post(alice, "alice", "/workbench/rooms", { subject_kind: "idea", subject_id: ideaB.id });
  const roomId = room.json?.room?.id;
  const sroom = await post(alice, "alice", "/workbench/rooms", { subject_kind: "session", subject_id: jobB });
  const mineRoom = await get(alice, "alice", `/workbench/rooms/${roomId}`);
  check(mineRoom.text.includes(P("DOSSIER")), "the idea's room gives alice the delivered report", mineRoom.text);
  for (const [name, path] of [["session", `/sessions/${jobB}`], ["flow", `/sessions/${jobB}/flow`], ["session coverage", `/sessions/${jobB}/coverage`], ["stream", `/sessions/${jobB}/stream`]]) {
    const r = await get(alice, "alice", path);
    check(r.status === 200, `alice reads the ${name} of her private run`, `${r.status} ${r.text}`);
  }
  const tl = await get(alice, "alice", "/timeline?limit=200");
  check(tl.text.includes(P("Q")), "alice's timeline carries her question");
  const jl = await get(alice, "alice", "/jobs?kinds=research&limit=200");
  check(jl.text.includes(jobB), "alice's jobs carry her private run");
  const eps = await get(alice, "alice", "/podcasts?limit=200");
  const reqs = await get(alice, "alice", "/podcasts/requests?limit=200");
  for (const [n, e] of [["report", epReport], ["private run", epRun]] as const) {
    check(eps.text.includes(e.id) && reqs.text.includes(e.req), `alice lists the ${n} episode and its request`);
    const s = await get(alice, "alice", `/podcasts/${e.id}/script`);
    check(s.status === 200 && s.text.includes("spoken PRIV"), `alice reads the ${n} episode's script`, `${s.status} ${s.text}`);
    check((await get(alice, "alice", `/podcasts/${e.id}/audio`)).status === 200, `alice hears the ${n} episode`);
    check((await get(alice, "alice", `/podcasts/${e.id}/share-preview`)).status === 200, `alice previews sharing the ${n} episode`);
  }

  realLog("== alice herself: episodes from her ideas, the run's room, a gap, the trail");
  const failedReq = async (ideaId: string, what: string) => {
    const r = await request(alice, "alice", "idea", ideaId, aliceTeam);
    check(r.status === 202, `alice asks for an episode from ${what}`, `${r.status} ${r.text}`);
    await sql(`UPDATE public.podcast_render_requests SET state = 'failed', title = $2 WHERE id = $1`, [r.json.id, `an episode of ${what} ${what === "her private idea" ? P("REQ") : A}`]);
    return String(r.json.id);
  };
  const reqPrivIdea = await failedReq(ideaB.id, "her private idea");
  const recorded = (await sql<{ i: string }>(`SELECT input::text AS i FROM public.podcast_render_requests WHERE id = $1`, [reqPrivIdea]))[0].i;
  check(recorded.includes(P("CLAIM")) && recorded.includes(claimB), "the idea's request records her private claim (nothing written by hand)", recorded);
  const epIdea = await episodeFor(SUB.alice, aliceTeam, reqPrivIdea, P("EPIDEA"));
  const epIdeaShared = await episodeFor(SUB.alice, aliceTeam, await failedReq(ideaB.id, "her private idea"), `EPIDEASHARED-${A}`, true);
  const epOpenIdea = await episodeFor(SUB.alice, aliceTeam, await failedReq(ideaA.id, "her other idea"), `EPOPEN-${A}`);
  // inputs that record nothing to decide by: a room transcript, and a part of a type the rule does not know
  const insertReq = async (input: unknown, tag: string) => (await sql<{ id: string }>(`INSERT INTO public.podcast_render_requests (requester_sub, actor_sub, team_id, title, input, state) VALUES ($1, $1, $2, $3, $4::jsonb, 'failed') RETURNING id::text AS id`,
    [SUB.alice, aliceTeam, `request ${tag}`, JSON.stringify(input)]))[0].id;
  const epScript = await episodeFor(SUB.alice, aliceTeam, await insertReq({ transcript: { title: "t", turns: [{ presenterId: "x", text: `said ${P("SAID")}` }] } }, P("EPSCRIPT")), P("EPSCRIPT"));
  const epUnknown = await episodeFor(SUB.alice, aliceTeam, await insertReq({ source: { kind: "quote", id: "q1", text: `quoted ${P("QUOTE")}`, items: [{ type: "quote", id: "q1", label: "q", marker: "private" }] } }, P("EPQUOTE")), P("EPQUOTE"));
  const epMixed = await episodeFor(SUB.alice, aliceTeam, await insertReq({ source: { kind: "run", id: jobT, text: `mixed ${P("MIXED")}`, items: [{ type: "run", id: jobT, label: "l", marker: "private" }, { type: "claim", id: claimB, label: "c", marker: "private" }] } }, P("EPMIXED")), P("EPMIXED"));
  await sql(`SELECT public.refinery_engage($1::uuid, $2, 'podcast_request', $3)`, [ideaB.id, SUB.alice, reqPrivIdea]);
  const roomS = String(sroom.json?.room?.id ?? "");
  check(roomS !== "", "alice opens a room on her private run", `${sroom.status} ${sroom.text}`);
  await sql(`INSERT INTO public.workspace_room_entries (room_id, actor_sub, kind, body) VALUES ($1, $2, 'user', $3), ($1, $2, 'assistant', $4)`, [roomS, SUB.alice, `asked ${P("CHATQ")}`, `answered ${P("CHATA")}`]);
  await sql(`INSERT INTO public.document_gaps (owner_sub, actor_sub, doc_path, text, text_norm, state, job_id) VALUES ($1, $1, $2, $3, $3, 'researching', $4)`,
    [SUB.alice, `documents/${SUB.alice}/gaps-${A}.md`, `a gap ${A}`, jobB]);
  // she sees every one of them as before
  const own = async (path: string) => (await get(alice, "alice", path)).text;
  check((await own("/trail?limit=200")).includes(P("LEADURL")) && (await own("/trail?limit=200")).includes(P("SRCURL")) && (await own("/trail?limit=200")).includes(jobB), "alice's trail holds what her private run looked at");
  check((await own(`/workbench/ideas/${ideaB.id}/research`)).includes(jobB), "her idea's research state names the private run");
  const myRooms = await own("/workbench/rooms");
  check(myRooms.includes(roomS) && myRooms.includes(jobB), "her rooms list the run's room");
  check((await own(`/workbench/rooms/${roomS}`)).includes(P("CHATA")), "and it holds its chat");
  check((await own(`/workbench/rooms/${roomId}`)).includes(jobB), "the delivered entry names its run");
  const myIdea = await own(`/ideas/${ideaB.id}`);
  check(JSON.parse(myIdea).revisions.some((r: any) => r.research_job_id === jobB), "her idea's revision names the run", myIdea);
  check(myIdea.includes(reqPrivIdea) && myIdea.includes(roomS), "her idea lists the podcast request and the run's room");
  check((await own("/gaps?limit=200")).includes(jobB), "her gap names its run");
  const myList = (await get(alice, "alice", "/ideas?limit=200")).json.ideas.find((x: any) => x.id === ideaB.id);
  check(!!myList?.last_session_at && !!myList?.dossier_at, "her ideas list dates the run and the report", JSON.stringify(myList));
  for (const [n, e] of [["private idea", epIdea], ["shared private idea", epIdeaShared], ["open idea", epOpenIdea], ["transcript", epScript]] as const) {
    check((await own(`/podcasts/${e.id}/share-preview`)).includes("share_digest") && (await get(alice, "alice", `/podcasts/${e.id}/script`)).status === 200, `alice reads and previews the ${n} episode`);
  }

  // whoever is not alice in her own name: nothing that is, quotes or was made from her private run or report
  const privIds = [jobB, reqPrivIdea, roomS, claimB, epIdea.id, epScript.id, epUnknown.id, epMixed.id, epReport.id, epRun.id];
  const notHers = async (who: Caller, name: string) => {
    // openbrain-mcp's key reaches the contract reads only: for everything else the door itself says no
    const door = (r: Res) => name === "on-behalf" && r.status === 403 && /reaches the contract reads only/.test(r.text);
    const paths = ["/trail?limit=200", `/workbench/ideas/${ideaB.id}/research`, "/workbench/rooms", `/workbench/rooms/${roomId}`, `/ideas/${ideaB.id}`, "/ideas?limit=200", "/gaps?limit=200",
      "/podcasts?limit=200", "/podcasts/requests?limit=200", "/timeline?limit=500", "/sessions?state=recent&limit=200", "/jobs?kinds=research,import&limit=200", "/research/runs?view=all&limit=1000"];
    for (const p of paths) {
      const r = await get(who, name, p);
      const found = [...(r.all.match(/PRIV[A-Z]+/g) ?? []), ...privIds.filter((i) => r.all.includes(i))];
      check((r.status === 200 || door(r)) && found.length === 0, `${name}: ${p.replace(/[0-9a-f-]{36}/g, "<id>")} answers, with no private text or id`, `${r.status} ${found.join(" ")}`);
    }
    const li = (await get(who, name, "/ideas?limit=200")).json?.ideas?.find((x: any) => x.id === ideaB.id);
    check(!!li && li.last_session_at === null && li.dossier_at === null, `${name}: the ideas list gives no date of the private run or report`, JSON.stringify(li));
    check((await get(who, name, `/ideas/${ideaB.id}`)).json?.report_withheld?.includes("private report") === true, `${name}: the idea says there is a private report`);
    const doors = [["script", "GET", "/script"], ["audio", "GET", "/audio"], ["share preview", "GET", "/share-preview"], ["share", "PATCH", ""], ["unshare", "PATCH", ""], ["pin", "POST", "/pins"], ["pins", "GET", "/pins"]] as const;
    for (const [n, e] of [["private idea", epIdea], ["transcript", epScript], ["unknown part", epUnknown], ["private claim beside a run", epMixed]] as const) {
      for (const [what, method, tail] of doors) {
        const body = what === "share" ? { shared: true, share_digest: "0".repeat(64) } : what === "unshare" ? { shared: false } : what === "pin" ? { position: 1, note: "n" } : undefined;
        const r = must(name, `/podcasts/x${tail}`, await who(method, `/podcasts/${e.id}${tail}`, body));
        check((r.status === 404 || door(r)) && !priv(r), `${name}: the ${n} episode's ${what} is the missing episode`, `${r.status} ${r.text}`);
      }
      const rt = await post(who, name, `/podcasts/requests/${e.req}/retry`);
      check((rt.status === 404 || door(rt)) && !priv(rt), `${name}: the ${n} request's retry is the missing request`, `${rt.status} ${rt.text}`);
    }
    const eps = (await get(who, name, "/podcasts?limit=200")).text;
    check(eps.includes(epOpenIdea.id) && eps.includes(epIdeaShared.id) && eps.includes(epShared.id) && eps.includes(epTyped.id), `${name}: episodes built on nothing private, and shared ones, are listed`, eps);
    check((await get(who, name, `/podcasts/${epOpenIdea.id}/script`)).status === 200 && (await get(who, name, `/podcasts/${epIdeaShared.id}/script`)).status === 200, `${name}: and read`);
    for (const [what, r] of [
      ["share preview", await get(who, name, `/podcasts/${epIdeaShared.id}/share-preview`)],
      ["unshare", must(name, "patch", await who("PATCH", `/podcasts/${epIdeaShared.id}`, { shared: false }))],
      ["share", must(name, "patch", await who("PATCH", `/podcasts/${epIdeaShared.id}`, { shared: true, share_digest: "0".repeat(64) }))],
    ] as const) check((r.status === 404 || door(r)) && !priv(r), `${name}: ${what} of a shared episode made from private content is refused`, `${r.status} ${r.text}`);
    check((await sql<{ s: boolean }>(`SELECT shared AS s FROM public.podcast_episodes WHERE id = $1`, [epIdeaShared.id]))[0].s === true, `${name}: and it stays shared`);
    check((await sql<{ s: boolean }>(`SELECT shared AS s FROM public.podcast_episodes WHERE id = $1`, [epIdea.id]))[0].s === false, `${name}: the private one stays private`);
    for (const [what, method, path, body] of [
      ["room read", "GET", `/workbench/rooms/${roomS}`, undefined],
      ["room chat", "POST", `/workbench/rooms/${roomS}/chat`, { text: "what did it find?" }],
      ["room scope", "PUT", `/workbench/rooms/${roomS}/scope`, { enabled: false }],
      ["room propose", "POST", `/workbench/rooms/${roomS}/propose`, { text: "x" }],
      ["room open", "POST", "/workbench/rooms", { subject_kind: "session", subject_id: jobB }],
      ["steer", "POST", `/sessions/${jobB}/steer`, { text: "narrow it" }],
      ["cancel", "POST", `/sessions/${jobB}/cancel`, {}],
      ["run archive", "POST", `/research/runs/${jobB}/archive`, undefined],
      ["run document", "POST", `/research/runs/${jobB}/document`, undefined],
    ] as const) {
      const r = await who(method, path.startsWith("/workbench") ? path : `/workbench/contract${path}`, body);
      check(r.status >= 400 && r.status < 500 && !priv(r) && !r.all.includes(jobB), `${name}: ${what} on the private run is refused`, `${r.status} ${r.text}`);
    }
    check((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.workspace_room_entries WHERE room_id = $1`, [roomS]))[0].n === 2, `${name}: nothing was added to that chat`);
    // "run privately" done for her: it is taken, and the new private run is not named back or listed
    const ideaN = await idea(SUB.alice, `idea for ${name} ${A}`, `words for ${name} ${A}`);
    const rp = await who("POST", `/workbench/ideas/${ideaN.id}/research/private`, { question: `a question for ${name} ${A}?` });
    const made = (await sql<{ j: string }>(`SELECT job_id::text AS j FROM public.research_handbacks WHERE inlet_kind = 'idea' AND inlet_id = $1`, [ideaN.id]))[0]?.j;
    check(name === "on-behalf" ? door(rp) && !made : rp.status === 202 && !!made && rp.json.job_id === null && !rp.all.includes(made), `${name}: run privately does not name the private run`, `${rp.status} ${rp.text}`);
    const st = await get(who, name, `/workbench/ideas/${ideaN.id}/research`);
    check(door(st) || (st.status === 200 && !st.all.includes(made)), `${name}: nor does the idea's research state`, `${st.status} ${st.text}`);
  };

  realLog("== an administrator acting as alice");
  await actingStart();
  await notHers(actingAdmin, "acting");
  const al = await get(actingAdmin, "acting", "/research/runs?view=all&limit=1000");
  // what an acting administrator gets of the private idea run, written down for the base and for this tree alike
  const fd = await get(actingAdmin, "acting", `/research/runs/${jobB}`);
  const fi = await get(actingAdmin, "acting", `/ideas/${ideaB.id}`);
  const fp = await preview(actingAdmin, "acting", "run", jobB);
  const fc = await post(actingAdmin, "acting", `/research/runs/${jobB}/document`);
  realLog(`  FACT acting-as, private idea run: listed=${ids(al).includes(jobB)} question_in_list=${al.text.includes(P("Q"))} detail=${fd.status} report_text_in_detail=${fd.text.includes(P("RESULT"))} ` +
    `idea_report_title=${fi.text.includes(P("TITLE"))} idea_report_text=${fi.text.includes(P("TEXT"))} podcast_preview=${fp.status} preview_has_private=${priv(fp)} open_as_document=${fc.status} document_has_private=${priv(fc)}`);
  check(al.status === 200 && ids(al).includes(jobA) && ids(al).includes(jobC) && ids(al).includes(jobT), "the runs that are not private are there", al.text);
  check(!ids(al).includes(jobB) && !priv(al) && al.json.counts.total === 3 && al.json.counts.done === 3, "the private run is not listed or counted", JSON.stringify(al.json?.counts));
  check((await get(actingAdmin, "acting", `/research/runs/${jobT}`)).status === 200, "a typed run keeps its answer");
  for (const [name, r] of [
    ["detail", await get(actingAdmin, "acting", `/research/runs/${jobB}`)],
    ["document", await post(actingAdmin, "acting", `/research/runs/${jobB}/document`)],
    ["archive", await post(actingAdmin, "acting", `/research/runs/${jobB}/archive`)],
    ["unarchive", await post(actingAdmin, "acting", `/research/runs/${jobB}/unarchive`)],
  ] as const) check(r.status === 404 && /no research run/.test(r.text) && !priv(r), `private run ${name}: the missing run`, `${r.status} ${r.text}`);
  for (const [name, r, words] of [
    ["run preview", await preview(actingAdmin, "acting", "run", jobB), "no such input"],
    ["run request", await request(actingAdmin, "acting", "run", jobB, aliceTeam), "no such input"],
    ["report preview", await preview(actingAdmin, "acting", "report", reportB), "no such input"],
    ["report request", await request(actingAdmin, "acting", "report", reportB, aliceTeam), "no such input"],
  ] as const) check(r.status === 404 && r.text.includes(words) && !priv(r), `private ${name}: a missing thing`, `${r.status} ${r.text}`);
  const ad = await get(actingAdmin, "acting", `/ideas/${ideaB.id}`);
  check(ad.status === 200 && ad.json.report === null && /private report/.test(ad.json.report_withheld ?? "") && /acting as another person/.test(ad.json.report_withheld ?? "") && !priv(ad),
    "the idea dossier says only that there is a private report", ad.text);
  check(!ad.json?.sessions?.some((s: any) => s.id === jobB) && !ad.json?.refinery?.members?.sessions?.includes(jobB), "and does not list its run");
  const adA = await get(actingAdmin, "acting", `/ideas/${ideaA.id}`);
  check(adA.json?.report_withheld === null && adA.json.sessions.some((s: any) => s.id === jobA), "an idea with a shared run and no private report is as before", adA.text);
  // a session room whose run is gone: with entries nothing says it was not a private run's, so it is refused; empty, it quotes nothing
  const goneRoom = async (entry: string | null) => {
    const [r] = await sql<{ id: string }>(`INSERT INTO public.workspace_rooms (owner_sub, subject_kind, subject_id) VALUES ($1, 'session', gen_random_uuid()) RETURNING id::text`, [SUB.alice]);
    if (entry) await sql(`INSERT INTO public.workspace_room_entries (room_id, actor_sub, kind, body) VALUES ($1, $2, 'user', $3)`, [r.id, SUB.alice, entry]);
    return r.id;
  };
  const goneFull = await goneRoom("a question about a run that is gone"), goneEmpty = await goneRoom(null);
  const goneList = (await get(actingAdmin, "acting", "/workbench/rooms")).text;
  check(!goneList.includes(goneFull) && goneList.includes(goneEmpty), "acting: a room with entries on a run that is gone is not listed, an empty one is", goneList.slice(0, 300));
  const goneRead = await get(actingAdmin, "acting", `/workbench/rooms/${goneFull}`);
  check(goneRead.status === 404, "acting: nor is it read", `${goneRead.status} ${goneRead.text}`);
  const goneOwn = (await get(alice, "alice", "/workbench/rooms")).text;
  check(goneOwn.includes(goneFull) && goneOwn.includes(goneEmpty), "alice herself has both", goneOwn.slice(0, 300));
  await sql(`DELETE FROM public.workspace_room_entries WHERE room_id = $1`, [goneFull]);
  await sql(`DELETE FROM public.workspace_rooms WHERE id = ANY($1::uuid[])`, [[goneFull, goneEmpty]]);
  const aroom = await get(actingAdmin, "acting", `/workbench/rooms/${roomId}`);
  check(aroom.status === 200 && !priv(aroom) && /can't be read while acting/.test(aroom.text), "the idea's room shows the one sentence where the report was", aroom.text);
  if (sroom.json?.room) {
    const r = await get(actingAdmin, "acting", `/workbench/rooms/${sroom.json.room.id}`);
    check(!priv(r), "a room about the private run carries nothing of it", r.text);
  }
  const no2 = await post(actingAdmin, "acting", "/workbench/rooms", { subject_kind: "session", subject_id: jobB });
  check(no2.status === 404 && !priv(no2), "no room is opened on the private run", `${no2.status} ${no2.text}`);
  for (const [name, path] of [["session", `/sessions/${jobB}`], ["flow", `/sessions/${jobB}/flow`], ["session coverage", `/sessions/${jobB}/coverage`], ["stream", `/sessions/${jobB}/stream`]]) {
    const r = await get(actingAdmin, "acting", path);
    check(r.status === 404 && !priv(r), `the private run's ${name} is the missing session`, `${r.status} ${r.text}`);
  }
  check((await get(actingAdmin, "acting", `/sessions/${jobT}`)).status === 200, "a typed run's session keeps its answer");
  for (const [name, path] of [["sessions", "/sessions?state=recent&limit=200"], ["jobs", "/jobs?kinds=research,import&limit=200"], ["timeline", "/timeline?limit=500"], ["ideas", "/ideas?limit=200"], ["library reports", "/library/reports?limit=200"], ["claims", "/claims?limit=200"]]) {
    const r = await get(actingAdmin, "acting", path);
    check(!priv(r) && !r.text.includes(jobB), `acting: ${name} carries nothing private`, r.all);
  }
  // the private run takes no place in the list either: a page as long as the whole list holds the whole list
  const whole = (await get(actingAdmin, "acting", "/sessions?state=recent&limit=200")).json.sessions.length;
  const cut = (await get(actingAdmin, "acting", `/sessions?state=recent&limit=${whole}`)).json.sessions.length;
  check(whole > 1 && cut === whole, "acting: the private run takes no place in a short sessions list", `${cut} of ${whole}`);
  const aeps = await get(actingAdmin, "acting", "/podcasts?limit=200");
  const areqs = await get(actingAdmin, "acting", "/podcasts/requests?limit=200");
  check(!priv(aeps) && !aeps.text.includes(epReport.id) && !aeps.text.includes(epRun.id) && aeps.text.includes(epTyped.id) && aeps.text.includes(epShared.id), "episodes made from a private report are not listed; others are", aeps.text);
  check(!priv(areqs) && !areqs.text.includes(epReport.req) && !areqs.text.includes(epRun.req) && areqs.text.includes(epTyped.req), "nor their requests", areqs.text);
  for (const [n, e] of [["report", epReport], ["private run", epRun]] as const) {
    for (const [name, r] of [
      ["script", await get(actingAdmin, "acting", `/podcasts/${e.id}/script`)],
      ["audio", await get(actingAdmin, "acting", `/podcasts/${e.id}/audio`)],
      ["share preview", await get(actingAdmin, "acting", `/podcasts/${e.id}/share-preview`)],
      ["share", must("acting", "patch", await actingAdmin("PATCH", `/podcasts/${e.id}`, { shared: true, share_digest: "0".repeat(64) }))],
      ["unshare", must("acting", "patch", await actingAdmin("PATCH", `/podcasts/${e.id}`, { shared: false }))],
    ] as const) check(r.status === 404 && !priv(r), `acting: the ${n} episode's ${name} is the missing episode`, `${r.status} ${r.text}`);
    const rt = await post(actingAdmin, "acting", `/podcasts/requests/${e.req}/retry`);
    check(rt.status === 404 && !priv(rt), `acting: the ${n} request's retry is the missing request`, `${rt.status} ${rt.text}`);
  }
  check((await get(actingAdmin, "acting", `/podcasts/${epTyped.id}/script`)).status === 200, "acting: another episode's script keeps its answer");
  check((await get(actingAdmin, "acting", `/podcasts/${epShared.id}/script`)).status === 200, "acting: a shared episode stays as it is to anyone");
  await actingEnd();

  realLog("== an on-behalf caller (openbrain-mcp with alice's token)");
  // it must really be let in, or a refusal below proves nothing
  const accepted = await onBehalf("GET", "/workbench/contract/ideas?limit=200");
  check(accepted.status === 200 && accepted.text.includes(ideaB.id), "on-behalf: the caller is accepted and reads alice's ideas", `${accepted.status} ${accepted.text}`);
  await notHers(onBehalf, "on-behalf");
  for (const [name, path] of [["idea", `/ideas/${ideaB.id}`], ["runs", "/research/runs?view=all&limit=1000"], ["sessions", "/sessions?state=recent&limit=200"], ["session", `/sessions/${jobB}`],
    ["jobs", "/jobs?kinds=research&limit=200"], ["timeline", "/timeline?limit=500"], ["podcasts", "/podcasts?limit=200"], ["requests", "/podcasts/requests?limit=200"], ["script", `/podcasts/${epRun.id}/script`], ["run", `/research/runs/${jobB}`]]) {
    const r = await get(onBehalf, "onbehalf", path);
    check(!priv(r), `on-behalf: ${name} carries nothing private`, `${r.status} ${r.text}`);
  }

  realLog("== bob, an administrator as themselves, a service, nobody signed in");
  const PATHS = [
    "/research/runs?view=all&limit=1000", "/research/runs?view=archived", ...[jobA, jobB, jobC].map((i) => `/research/runs/${i}`),
    `/ideas/${ideaB.id}`, `/ideas/${ideaA.id}`, "/ideas?limit=200", `/sessions/${jobB}`, `/sessions/${jobB}/flow`, `/sessions/${jobB}/coverage`, `/sessions/${jobB}/stream`,
    "/sessions?state=recent&limit=200", "/jobs?kinds=research,import&limit=200", "/timeline?limit=500", "/podcasts?limit=200", "/podcasts/requests?limit=200",
    `/podcasts/${epReport.id}/script`, `/podcasts/${epRun.id}/script`, `/podcasts/${epRun.id}/audio`, `/podcasts/${epRun.id}/share-preview`,
    `/workbench/rooms/${roomId}`, "/workbench/rooms", "/library/reports?limit=200", `/library/reports/${reportB}`, "/claims?limit=200",
  ];
  for (const [name, who] of [["bob", bob], ["admin", admin], ["service", service], ["anonymous", anon]] as const) {
    let leaked = "";
    for (const p of PATHS) {
      const r = await get(who, name, p);
      if (priv(r)) leaked += ` ${p}`;
      if ((name === "bob" || name === "service" || name === "anonymous") && (r.all.includes(`idea words ${A}`) || r.all.includes(`second idea ${A}`) || r.all.includes(`documents/${SUB.alice}`))) leaked += ` ${p}(idea/document)`;
    }
    for (const [id, k] of [[jobA, "a"], [jobB, "b"], [jobC, "c"]]) {
      for (const [n, r] of [["preview", await preview(who, name, "run", id)], ["request", await request(who, name, "run", id, bobTeam)], ["document", await post(who, name, `/research/runs/${id}/document`)], ["archive", await post(who, name, `/research/runs/${id}/archive`)]] as const) {
        if (r.status < 400 || priv(r)) leaked += ` ${n}:${k}:${r.status}`;
        if (name === "bob" && r.status !== 404) leaked += ` ${n}-not-404:${r.status}`;
      }
    }
    for (const [n, r] of [["preview", await preview(who, name, "report", reportB)], ["request", await request(who, name, "report", reportB, bobTeam)]] as const) {
      if (r.status < 400 || priv(r)) leaked += ` report-${n}:${r.status}`;
    }
    check(leaked === "", `${name}: nothing of alice's private rows, and no door opens`, leaked);
  }
  for (const id of [jobA, jobB, jobC]) {
    const miss = await bob("GET", `/research/runs/${crypto.randomUUID()}`);
    const r = await bob("GET", `/research/runs/${id}`);
    check(r.status === 404 && r.text === miss.text, "bob's answer for alice's run is byte for byte that of a missing run", `${r.status} ${r.text}`);
  }
  for (const p of BOB_READS) {
    const r = await bob("GET", p);
    // the one thing alice made for everyone: the episode she shared
    const text = p.startsWith("/podcasts?") ? JSON.stringify({ podcasts: r.json.podcasts.filter((x: any) => !x.title.startsWith("episode EPSHARED-") && !x.title.startsWith("episode EPIDEASHARED-")) }) : r.text;
    check(`${r.status} ${text}` === bobBefore.get(p), `bob: ${p} is byte for byte what it was before alice's rows were made`, `${bobBefore.get(p)} -> ${r.status} ${r.text}`);
  }

  // ── what a private run leaves behind on shared and own things (round 3): the DATA side ──────────────────────
  // Every place the product stores a pointer at a run gets one row of a private run, written by the product's own writers where
  // one can be called from here. Every read of those things is taken before and after, for four callers: to anyone who is not
  // the owner in their own name the answers must not move.
  realLog("== the data side: what one private run leaves behind, read by four callers before and after it arrives");
  {
    const kb = await import("file:///rs/kb.ts"), filed = await import("file:///kd/research-filed.ts");
    const T = mk("ALICE"), Q = (s: string) => `PRIV${s}${T}`;
    const D = await idea(SUB.alice, `data idea ${T}`, `data idea words ${T}`);
    const room = (await alice("POST", "/workbench/rooms", { subject_kind: "idea", subject_id: D.id })).json?.room?.id as string;
    const src = async (t: string, meta: unknown = {}) => {
      const id = crypto.randomUUID();
      await sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, $4, 'web_article', 'example.org', $5::jsonb)`,
        [id, `https://example.org/${t}-${T}`, `title ${t} ${T}`, `content ${t} ${T}`, JSON.stringify(meta)]);
      return id;
    };
    const stamp = { family: "general", claim_kind: "general_theory", signals: { primary: false }, score: 0.4, total: 0.4, reasons: ["lab"], model_version: "d15 weights v0 paper lab", admission: { path: "search", floor: null, total: 0.4, trail_id: null } };
    const sUser = await src("user"), sFound = await src("found"), sShare = await src("share"), sTomb = crypto.randomUUID();
    await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status) VALUES ($1, $2, 'folded'), ($1, $3, 'folded'), ($1, $4, 'folded')`, [D.id, sUser, sShare, sFound]);
    // her waiting question has a refused candidate (the decision to run privately deletes it)
    await sql(`UPDATE public.research_handbacks SET owner_view = '{"candidate":"refused candidate","failing":["name"],"code":"c1"}'::jsonb, verdict = '{"refusal":"private detail"}'::jsonb WHERE id = $1`, [D.hb]);
    const admUrl = `https://example.org/found-${Q("ADMURL")}`;
    const tombUrl = `https://example.org/tomb-${T}`;
    const tomb = (await sql<{ id: string }>(`INSERT INTO public.source_tombstones (source_id, url, url_key, title, reason_type, eraser_kind) VALUES ($1, $2, public.contract_url_key($2), 'erased title', 'user_removed', 'user') RETURNING id::text AS id`, [sTomb, tombUrl]))[0].id;
    // the sources as a SHARED run left them: the stamp, one corroboration and their history rows
    const jobShared = await derivedJob(`A shared question ${T}?`, runResult(`shared-${T}`));
    const client = { queryObject: async (text: string, args?: unknown[]) => ({ rows: await sql(text, args ?? []) }) };
    for (const s of [sUser, sFound]) await kb.stampSourceCredibility(client, s, stamp, null, jobShared);
    await kb.recordCorroboration(client, { from: sShare, to: sUser, strength: "weak", amount: 0.05, claim: `shared line ${T}`, kind: "general_theory", verdict: "supports", model: stamp.model_version }, jobShared);
    const docD = `documents/${SUB.alice}/data-${T}.md`;
    const gap = (await sql<{ id: string }>(`INSERT INTO public.document_gaps (owner_sub, actor_sub, doc_path, text, text_norm) VALUES ($1, $1, $2, $3, $3) RETURNING id::text AS id`, [SUB.alice, docD, `data gap ${T}`]))[0].id;
    const D2 = await idea(SUB.alice, `data idea two ${T}`, `data idea two words ${T}`);
    const gap2 = (await sql<{ id: string }>(`INSERT INTO public.document_gaps (owner_sub, actor_sub, doc_path, text, text_norm) VALUES ($1, $1, $2, $3, $3) RETURNING id::text AS id`, [SUB.alice, docD, `data gap two ${T}`]))[0].id;
    const held = crypto.randomUUID();
    await sql(`INSERT INTO public.held_sources (id, refinery_id, url, title, content, content_type) VALUES ($1, $2, $3, $4, 'held content', 'manual')`, [held, D2.id, `https://example.org/held-${T}`, `held ${T}`]);
    await alice("PUT", "/attention/state", { state: "on" });
    await alice("POST", "/attention/events", { events: [{ topic: `idea:${D.id}`, kind: "open", count: 3 }] });

    const reads: string[] = [
      "/trail?limit=500", "/timeline?limit=1000", `/tombstones/${tomb}`, "/cleanup/reopen-candidates?limit=200", "/cleanup/sources?limit=200", "/cleanup/suggestions",
      "/ideas?limit=200", `/ideas/${D.id}`, "/gaps?limit=500", `/gaps?path=${encodeURIComponent(docD)}`, "/gaps?state=researching", "/gaps?state=open", "/gaps?state=covered", `/gaps/${gap}`, `/gaps/${gap2}`,
      "/attention", ...["adjacent", "days", "drifting", "heatmap", "inlets", "interests", "library", "shifted", "tracked", "warming"].map((x) => `/attention/insights/${x}`),
      "/workbench/rooms", `/workbench/rooms/${room}`, `/workbench/ideas/${D.id}/research`,
    ];
    for (const s of [sUser, sFound, sTomb, held]) {
      reads.push(`/trail?source_id=${s}&limit=200`, `/timeline?source_id=${s}&limit=200`, `/sources/${s}/dependence`, `/sources/${s}/quality`, `/references/${s}`, `/workbench/sources/${s}`);
    }
    // the folded source did not exist before the run: its own pages are compared by its trail and timeline alone
    const urls = reads.filter((u) => !u.includes(held) || u.startsWith("/trail") || u.startsWith("/timeline"));

    // what may differ, and why (test plan, known limits): an item's own updated_at; the owner's "there is a private report"; a
    // tombstoned address met again keeps its kind and time on the trail with no session; the room shows the one sentence
    const WITHHELD = "There is a private report here. It can't be read while acting as another person.";
    // the folded held source is a shared source from then on, so the shared-sources figure of the library panel is left out; two
    // events of one instant have no order, so lists of events are compared as sets in time order
    // the research state's time is the run's to move, so it is kept where the research state is read
    const norm = (v: any, keepTime = false): any => {
      if (Array.isArray(v)) {
        const list = v.filter((x) => !(x && typeof x === "object" && ((x.kind === "reopen_attempt" && x.context?.session_id == null) || (x.kind === "trail" && x.summary === "reopen_attempt") || x.body === WITHHELD))).map((x) => norm(x, keepTime));
        return list.length && list[0]?.at !== undefined ? list.sort((a: any, b: any) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1) : list;
      }
      if (v && typeof v === "object") {
        if (v.shared && typeof v.shared.sources === "number") v = { ...v, shared: { ...v.shared, sources: null } };
        return Object.fromEntries(Object.entries(v).filter(([k]) => !(keepTime ? [] : ["updated_at"]).concat(["report_withheld", "generated_at", "computed_at", "now", "as_of", "draft_updated_at", "days_ago", "since", "oldest_at"]).includes(k)).map(([k, x]) => [k, norm(x, keepTime)]));
      }
      return v;
    };
    const snap = async (who: Caller) => {
      const m = new Map<string, { raw: string; n: string }>();
      for (const u of urls) {
        const r = await who("GET", u);
        m.set(u, { raw: `${r.status} ${r.text}`, n: `${r.status} ${r.json === null ? r.text : JSON.stringify(norm(r.json, u.endsWith("/research")))}` });
      }
      const st = await who("POST", "/source-states", { urls: [admUrl] });
      m.set("POST /source-states", { raw: `${st.status} ${st.text.replace(admUrl, "")}`, n: `${st.status} ${st.text}` });
      return m;
    };
    const acting = async <V>(f: () => Promise<V>): Promise<V> => {
      await actingStart();
      try {
        return await f();
      } finally {
        await actingEnd();
      }
    };
    const all = async () => ({ alice: await snap(alice), acting: await acting(() => snap(actingAdmin)), "on-behalf": await snap(onBehalf), bob: await snap(bob) });
    await snap(alice); // first-read effects are over
    const pre = await all();

    // ── the private run, by the owner's own door, and what the product writes for a run ──
    const job = (await sql<{ j: string }>(`SELECT public.idea_handback_run_private($1, $1, $2::uuid, $3)::text AS j`, [SUB.alice, D.hb, `data private question ${Q("QUESTION")}?`]))[0].j;
    const ses = crypto.randomUUID();
    await sql(`INSERT INTO public.sessions (id, origin_tool, query_text) VALUES ($1, 'owui', $2)`, [ses, `data session ${Q("SESSION")}`]);
    await finish(job, { ...runResult(Q("RESULT")), curator: { persist: { session_id: ses, source_ids: [sFound] } } });
    await filed.recordFiledEvent(client, { jobId: job, researchKey: `rk-${T}`, synthesisId: null, sourcesWritten: 1, threadId: null, sessionId: ses });
    const lead = crypto.randomUUID(), admitted = crypto.randomUUID();
    const row = { claim_kind: "general_theory", family: "general", score: 0.4, total: 0.4, floor: null, model_version: stamp.model_version, signals: {}, reasons: [], path: [] };
    await kb.recordAdmissionTrail(client, [
      { ...row, id: lead, url: `https://example.org/user-${T}`, kind: "lead", found_via: null, source_id: sUser },
      { ...row, id: admitted, url: admUrl, kind: "admitted", found_via: lead, source_id: sFound },
    ], job, ses);
    await kb.stampSourceCredibility(client, sFound, { ...stamp, admission: { path: "found_via", floor: null, total: 0.4, trail_id: admitted }, found_via: lead, found_via_kind: "lead" }, null, job);
    await kb.recordCorroboration(client, { from: sFound, to: sUser, strength: "weak", amount: 0.1, claim: `corroborated line ${Q("LINE")}`, kind: "general_theory", verdict: "supports", model: stamp.model_version }, job);
    await sql(`SELECT public.contract_record_query_hit($1, $2, $3)`, [tombUrl, ses, `attempt note ${Q("NOTE")}`]);
    await sql(`SELECT public.fold_held_source($1::uuid, '{}'::jsonb, $2::uuid)`, [held, job]);
    // a kind no writer has today, naming the run under a key no reader knows
    await sql(`INSERT INTO public.source_trail_events (source_id, kind, detail) VALUES ($1::uuid, 'lab_new_kind', $2::jsonb)`, [sUser, JSON.stringify({ research_job: job, note: Q("NEWKEY") })]);
    await sql(`INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, job_id, title, content, research_query) VALUES ($1, $2, $3, $4, $5, $6, 'q')`, [`rk-${T}`, SUB.alice, D.id, job, `report ${Q("TITLE")}`, `report ${Q("TEXT")}`]);
    await sql(`SELECT public.idea_deliver_dossier($1::uuid, $2, $3, '{}'::jsonb)`, [D.id, job, `dossier ${Q("DOSSIER")}`]);
    await sql(`SELECT f.id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL) f`, [`rk-${T}`, job, `claim ${Q("CLAIM")}`]);
    await sql(`UPDATE public.idea_revisions SET research_job_id = $2 WHERE idea_id = $1`, [D.id, job]);
    // one gap the run covered, and one a second private run of hers is still researching
    await sql(`UPDATE public.document_gaps SET state = 'covered', job_id = $2, covered_at = now(), updated_at = now() WHERE id = $1`, [gap, job]);
    const job2 = (await sql<{ j: string }>(`SELECT public.idea_handback_run_private($1, $1, $2::uuid, $3)::text AS j`, [SUB.alice, D2.hb, `second private question ${Q("QUESTION2")}?`]))[0].j;
    await sql(`UPDATE public.document_gaps SET state = 'researching', job_id = $2, updated_at = now() WHERE id = $1`, [gap2, job2]);
    await alice("POST", "/attention/events", { events: [{ topic: `run:${job}`, kind: "open", count: 2 }] });
    await alice("POST", "/workbench/rooms", { subject_kind: "session", subject_id: job });

    const post = await all();
    const pointers: Record<string, string> = { job, job2, session: ses, lead, admitted };
    // two equal failures would compare as "did not move": every compared read is answered
    const broken = [pre, post].flatMap((s) => Object.entries(s).flatMap(([w, m]) => [...m].filter(([u, v]) => v.n.startsWith("5") || (u === "POST /source-states" && !v.n.startsWith("200") && !(w === "on-behalf" && v.n.startsWith("403")))).map(([u, v]) => `${w} ${u} ${v.n.slice(0, 120)}`)));
    check(broken.length === 0, "no compared read fails", broken.slice(0, 4).join(" | "));
    for (const who of ["acting", "on-behalf", "bob"] as const) {
      const moved: string[] = [], named: string[] = [];
      for (const u of [...urls, "POST /source-states"]) {
        const b = pre[who].get(u)!, a = post[who].get(u)!;
        if (b.n !== a.n) {
          moved.push(u.replace(T, "T"));
          let at = 0;
          while (at < b.n.length && b.n[at] === a.n[at]) at++;
          realLog(`    moved ${who} ${u}\n      before ..${b.n.slice(Math.max(0, at - 200), at + 300)}\n      after  ..${a.n.slice(Math.max(0, at - 200), at + 300)}`);
        }
        const m = [...Object.entries(pointers).filter(([, v]) => a.raw.includes(v) && !u.includes(v)).map(([k]) => k), ...(a.raw.match(/PRIV[A-Z]+(?=ALICE)/g) ?? [])];
        // the one thing that is not the run's: a document she started it from is hers, and documents stay as they are
        if (m.length) named.push(`${u} ${[...new Set(m)].join(",")}`);
      }
      check(moved.length === 0, `${who}: no read moves when the private run arrives (${urls.length} reads)`, `${moved.length}: ${moved.join(" ")}`);
      check(named.length === 0, `${who}: no read names the private run, its session, its trail rows or its words`, named.slice(0, 6).join(" | "));
    }
    // the owner in their own name loses nothing: each thing planted is there for her
    const her = (u: string) => post.alice.get(u)!.raw;
    for (const [what, u, needle] of [
      ["the folded event", `/trail?source_id=${held}&limit=200`, '"folded"'],
      ["the found_via event", `/trail?source_id=${sFound}&limit=200`, lead],
      ["the event of the new kind", `/trail?source_id=${sUser}&limit=200`, "lab_new_kind"],
      ["the tombstone's attempt", `/tombstones/${tomb}`, ses],
      ["the reopen event's session", `/trail?source_id=${sTomb}&limit=200`, ses],
      ["the corroboration the run recorded", `/sources/${sUser}/quality`, sFound],
      ["the trail connections", `/sources/${sUser}/dependence`, "trail_event"],
      ["the found-through address", `/ideas/${D.id}`, admitted],
      ["the gap's run", `/gaps/${gap}`, job],
      ["the gap being researched", "/gaps?state=researching", gap2],
      ["the covered gap", "/gaps?state=covered", gap],
      ["the run topic's row", "/attention", '"rows":2'],
      ["the hand-back decided", `/workbench/ideas/${D.id}/research`, job],
      ["the dossier in the room", `/workbench/rooms/${room}`, "DOSSIER"],
    ] as const) {
      check(her(u).includes(needle), `alice herself: ${what} is in ${u.split("?")[0].replace(/[0-9a-f-]{36}/, "{id}")}`, her(u).slice(0, 300));
    }
    check(pre.alice.get(`/workbench/ideas/${D.id}/research`)!.raw.includes("refused candidate"), "alice herself: while it waits, the refused candidate is there");
    // counts are made from what the caller sees: the room's two counts for the acting caller, and the gap counts
    const c = async (who: Caller) => (await who("GET", `/ideas/${D.id}`)).json?.room;
    const mine = await c(alice), theirs = await acting(() => c(actingAdmin));
    check(mine?.dossiers === 1 && theirs?.dossiers === 0 && theirs?.entries === 0, "the idea's room counts: 1 report for her, none counted while acting", JSON.stringify([mine, theirs]));
    // a shared run's event that points at the private run's trail row: the event stays, the pointer is not told
    await sql(`INSERT INTO public.source_trail_events (source_id, kind, detail) VALUES ($1::uuid, 'found_via', $2::jsonb)`, [sShare, JSON.stringify({ found_via: lead, kind: "lead", job_id: jobShared })]);
    const b = (await bob("GET", `/trail?source_id=${sShare}&limit=200`)).json?.entries ?? [];
    const e = b.find((x: any) => x.kind === "found_via");
    check(!!e && e.context.job_id === jobShared && e.context.found_via === null, "bob: a shared run's event stays, its pointer at the private run's lead reads null", JSON.stringify(b).slice(0, 300));
    // the same pointer used as a KEY of a shared run's event: the entry goes, the event stays
    await sql(`INSERT INTO public.source_trail_events (source_id, kind, detail) VALUES ($1::uuid, 'lab_keyed', $2::jsonb)`, [sShare, JSON.stringify({ job_id: jobShared, seen: { [lead]: "keyed" }, other: "kept" })]);
    const k = ((await bob("GET", `/trail?source_id=${sShare}&limit=200`)).json?.entries ?? []).find((x: any) => x.kind === "lab_keyed");
    check(!!k && k.context.other === "kept" && !JSON.stringify(k).includes(lead), "bob: a hidden run's id used as a key is not told; the rest of the shared event is", JSON.stringify(k));
    // shared things stay readable
    check(post.bob.get(`/sources/${sUser}/quality`)!.raw.includes("shared line"), "bob: the shared run's corroboration is still read");
  }

  // ── attempt 4: a private run that has not finished, and what a filter can be made to say ────────────────────
  // A run stores its pages, and its tombstone hits, long before it files or writes its admission trail; and the filing stamps
  // the question, the key and the session on the shared pages a private report cites. One private run per state (still running,
  // failed, cancelled, finished) is made by the owner's door, and one failed run whose session does not name it (a session stored
  // before this change). Every read is taken before and after all of them, for four callers.
  realLog("== unfinished private runs, and filtered reads, before and after");
  {
    const kb = await import("file:///rs/kb.ts");
    const client = { queryObject: async (text: string, args?: unknown[]) => ({ rows: await sql(text, args ?? []) }) };
    const T = mk("ALICE"), Q = (s: string) => `PRIV${s}${T}`, emb = Array(1024).fill(0.01);
    const STATES = ["running", "error", "cancelled", "done", "untied"] as const;
    // the library as it was: each run will meet one old page (dedup) and one erased address
    const old: Record<string, string> = {}, tombs: Record<string, string> = {}, tombUrls: Record<string, string> = {};
    const ideas: Record<string, { id: string; hb: string }> = {};
    for (const s of STATES) {
      const url = `https://example.org/old-${s}-${T}`;
      old[s] = (await sql<{ id: string }>(`INSERT INTO public.sources (url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, 'web_article', 'example.org', $4::jsonb) RETURNING id::text AS id`,
        [url, `old ${s} ${T}`, `old content ${s} ${T}`, JSON.stringify(s === "done" ? { share: "cloud" } : s === "error" ? { share: { x: 1 } } : {})]))[0].id;
      tombUrls[s] = `https://example.org/erased-${s}-${T}`;
      tombs[s] = (await sql<{ id: string }>(`INSERT INTO public.source_tombstones (source_id, url, url_key, title, reason_type, eraser_kind) VALUES ($1, $2, public.contract_url_key($2), 'erased title', 'user_removed', 'user') RETURNING id::text AS id`, [crypto.randomUUID(), tombUrls[s]]))[0].id;
      ideas[s] = await idea(SUB.alice, `unfinished idea ${s} ${T}`, `unfinished words ${s} ${T}`);
    }
    const acting = async <V>(f: () => Promise<V>): Promise<V> => {
      await actingStart();
      try {
        return await f();
      } finally {
        await actingEnd();
      }
    };
    // what a filter may be asked with: the stamps a run writes, by the values these runs will write (made before them: a caller
    // can compute or note them), and the cloud door's own filter
    const jobs: Record<string, string> = {}, sessions: Record<string, string> = {};
    for (const s of STATES) {
      jobs[s] = (await sql<{ j: string }>(`SELECT public.idea_handback_run_private($1, $1, $2::uuid, $3)::text AS j`, [SUB.alice, ideas[s].hb, `unfinished question ${s} ${Q("QUESTION")}?`]))[0].j;
      sessions[s] = crypto.randomUUID();
    }
    const key = `rs-${T}key`, question = `unfinished question ${Q("QUESTION")}`;
    // the ids of the sessions the product makes are the database's: a filter by one is asked after the run, below
    const filters: Array<[string, Record<string, unknown>]> = [
      ["research_key", { research_key: key }], ["originating_query", { originating_query: question }],
      ["source (stage)", { source: "research-stage" }], ["source (persist)", { source: "deep-research-source" }],
      ["model", { model: "lab-model" }], ["found_via", { found_via: jobs.done }], ["folded_job", { folded_job: jobs.done }],
      ["refinery_id", { refinery_id: ideas.done.id }], ["credibility", { credibility: { admission: {} } }],
      ["share nested", { share: { x: 1 } }], ["share with a second key", { share: "cloud", research_key: key }],
    ];
    const word = T;
    const filtered = (f: Record<string, unknown>, id: string) => {
      const q = `metadata_filter=${encodeURIComponent(JSON.stringify(f))}`;
      return [`/search?q=${word}&kinds=source&limit=200&${q}`, `/references/${id}?${q}`, `/sources/${id}/quality?${q}`, `/sources/${id}/dependence?${q}`];
    };
    const urls: string[] = ["/trail?limit=500", "/timeline?limit=1000", "/cleanup/reopen-candidates?limit=200", "/cleanup/sources?limit=200", "/cleanup/suggestions", "/ideas?limit=200"];
    for (const s of STATES) urls.push(`/tombstones/${tombs[s]}`, `/sources/${old[s]}/dependence`, `/sources/${old[s]}/quality`, `/references/${old[s]}`, `/workbench/sources/${old[s]}`, `/trail?source_id=${old[s]}&limit=200`);
    for (const [, f] of filters) urls.push(...filtered(f, old.done));
    urls.push(...filtered({ share: "cloud" }, old.done));
    const TIMES = ["updated_at", "generated_at", "computed_at", "now", "as_of", "fetched_at", "days_ago", "since", "oldest_at"];
    // the differences the known limits name: a reopen event with no session, items' own times, and the rows of the pages the
    // runs newly stored (a new shared page is in the library for everyone)
    const fresh: string[] = [];
    const norm = (v: any): any => {
      if (Array.isArray(v)) {
        const list = v.filter((x) => !(x && typeof x === "object" && (fresh.some((f) => JSON.stringify(x).includes(f)) || (x.kind === "reopen_attempt" && x.context?.session_id == null) || (x.kind === "trail" && x.summary === "reopen_attempt")))).map(norm);
        return list.length && list[0]?.at !== undefined ? list.sort((a: any, b: any) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1) : list;
      }
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !TIMES.includes(k)).map(([k, x]) => [k, norm(x)]));
      return v;
    };
    const snap = async (who: Caller) => {
      const m = new Map<string, { raw: string; n: string }>();
      for (const u of urls) {
        const r = await who("GET", u);
        m.set(u, { raw: `${r.status} ${r.text}`, n: `${r.status} ${r.json === null ? r.text : JSON.stringify(norm(r.json))}` });
      }
      return m;
    };
    // a snapshot taken before the runs is compared as it was taken; the one after is read with the new pages' ids known
    const all = async () => ({ alice: await snap(alice), acting: await acting(() => snap(actingAdmin)), "on-behalf": await snap(onBehalf), bob: await snap(bob) });
    await snap(alice);
    const pre = await all();

    // ── the runs, as far as each got, by the research service's own statements ──
    const newUrl = (s: string) => `https://example.org/new-${s}-${Q("URL")}`;
    for (const s of STATES) {
      const job = jobs[s];
      await sql(`UPDATE public.research_jobs SET status = 'running', started_at = now() WHERE id = $1`, [job]);
      // the session: harness.ts gives createStagingSession the job; the untied one is what a session stored earlier looks like
      sessions[s] = await kb.createStagingSession(client, "research run (the question is private to its owner)", null, "owui", s === "untied" ? null : job);
      await kb.dropTombstoned(client, [{ url: tombUrls[s] }], sessions[s]);
      // the old page is met again (dedup) and a new one stored; both are linked to the session
      await kb.stageSource(client, sessions[s], { url: `https://example.org/old-${s}-${T}`, title: `old ${s} ${T}`, content: `old content ${s} ${T}` }, emb);
      await kb.stageSource(client, sessions[s], { url: newUrl(s), title: `new ${s}`, content: `new content ${s}` }, emb);
      // the stamps /research/persist writes on the pages a report cites (index.ts, provMeta)
      await sql(`UPDATE public.sources SET research_key = $2, research_query = $3, metadata = COALESCE(metadata, '{}'::jsonb) || $4::jsonb WHERE id = $1`,
        [old[s], key, question, JSON.stringify({ source: "deep-research-source", research_key: key, originating_query: question, model: "lab-model", session_id: sessions[s],
          found_via: jobs.done, folded_job: jobs.done, refinery_id: ideas.done.id, credibility: { admission: { path: "search" } } })]);
    }
    await sql(`UPDATE public.research_jobs SET status = 'error', finished_at = now(), error = 'lab' WHERE id = ANY($1::uuid[])`, [[jobs.error, jobs.untied]]);
    await sql(`UPDATE public.research_jobs SET status = 'cancelled', finished_at = now() WHERE id = $1`, [jobs.cancelled]);
    await finish(jobs.done, { ...runResult(Q("RESULT")), curator: { persist: { session_id: sessions.done, source_ids: [old.done] } } });

    fresh.push(...(await sql<{ id: string }>(`SELECT id::text AS id FROM public.sources WHERE url = ANY($1::text[])`, [STATES.map(newUrl)])).map((r) => r.id));
    check(fresh.length === STATES.length, "unfinished: each run stored its new page", String(fresh.length));
    const post = await all();
    const broken = [pre, post].flatMap((s) => Object.entries(s).flatMap(([w, m]) => [...m].filter(([, v]) => v.n.startsWith("5")).map(([u, v]) => `${w} ${u} ${v.n.slice(0, 120)}`)));
    check(broken.length === 0, "unfinished: no compared read fails", broken.slice(0, 4).join(" | "));
    for (const who of ["acting", "on-behalf", "bob"] as const) {
      const moved: string[] = [], named: string[] = [];
      for (const u of urls) {
        const b = pre[who].get(u)!, a = post[who].get(u)!;
        if (b.n !== a.n) {
          moved.push(u.replace(T, "T"));
          let at = 0;
          while (at < b.n.length && b.n[at] === a.n[at]) at++;
          realLog(`    moved ${who} ${u}\n      before ..${b.n.slice(Math.max(0, at - 200), at + 300)}\n      after  ..${a.n.slice(Math.max(0, at - 200), at + 300)}`);
        }
        const m = [...Object.entries({ ...Object.fromEntries(STATES.map((s) => [`${s} job`, jobs[s]])), ...Object.fromEntries(STATES.map((s) => [`${s} session`, sessions[s]])) })
          .filter(([, v]) => a.raw.includes(v) && !u.includes(v)).map(([k]) => k), ...(a.raw.match(/PRIV(QUESTION|RESULT)(?=ALICE)/g) ?? [])];
        if (m.length) named.push(`${u} ${[...new Set(m)].join(",")}`);
      }
      check(moved.length === 0, `unfinished ${who}: no read moves (${urls.length} reads)`, `${moved.length}: ${moved.slice(0, 12).join(" ")}`);
      check(named.length === 0, `unfinished ${who}: no read names a private run or its session`, named.slice(0, 8).join(" | "));
    }
    // a filter by a stamped key answers the same whether the value exists or not, for every caller, the owner too
    const callers: Array<[string, (u: string) => Promise<Res>]> = [
      ["alice", (u) => alice("GET", u)], ["acting", (u) => acting(() => actingAdmin("GET", u))], ["on-behalf", (u) => onBehalf("GET", u)], ["bob", (u) => bob("GET", u)]];
    const asked: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ...filters.map(([k, f]) => [k, f, JSON.parse(JSON.stringify(f).replace(/"[^"]*"(?=[,}])/g, '"no-such-value"'))] as [string, Record<string, unknown>, Record<string, unknown>]),
      ...STATES.map((s) => [`session_id (${s})`, { session_id: sessions[s] }, { session_id: crypto.randomUUID() }] as [string, Record<string, unknown>, Record<string, unknown>]),
    ];
    for (const [who, call] of callers) {
      const told: string[] = [];
      for (const [k, real, none] of asked) {
        const r = await call(filtered(real, old.done)[0]), n = await call(filtered(none, old.done)[0]);
        if (r.status !== 200 || r.json?.results?.length !== 0 || n.json?.results?.length !== 0) told.push(`${k} search ${r.status} ${r.json?.results?.length}/${n.json?.results?.length}`);
        for (let i = 1; i < 4; i++) {
          const x = await call(filtered(real, old.done)[i]), y = await call(filtered(none, old.done)[i]);
          if (x.status !== y.status || JSON.stringify(norm(x.json)) !== JSON.stringify(norm(y.json))) told.push(`${k} ${filtered(real, old.done)[i].split("?")[0]} ${x.status}/${y.status}`);
        }
      }
      check(told.length === 0, `${who}: a filter on a stamped key finds nothing and answers as for a value nobody stored (${asked.length} filters)`, told.slice(0, 6).join(" | "));
      const cloud = (await call(filtered({ share: "cloud" }, old.done)[0])).json?.results?.map((h: any) => h.id) ?? [];
      check(cloud.length === 1 && cloud[0] === old.done, `${who}: the cloud door's filter finds the share=cloud page and no other`, JSON.stringify(cloud));
    }
    // the owner in their own name: the attempt and the session of each run whose session names it, finished or not
    for (const s of ["running", "error", "cancelled", "done"] as const) {
      check(post.alice.get(`/tombstones/${tombs[s]}`)!.raw.includes(sessions[s]), `alice herself: the attempt of the ${s} run is on the tombstone`);
      check(post.alice.get(`/sources/${old[s]}/dependence`)!.raw.includes(sessions[s]), `alice herself: the session of the ${s} run is in the page's dependence`);
    }
    // a session stored before this change names no run: nobody can be told whose it is, so it is shown to nobody
    check(!post.alice.get(`/tombstones/${tombs.untied}`)!.raw.includes(sessions.untied), "a session tied to nothing is shown to no one, the owner too (a known limit)");
    for (const who of ["acting", "on-behalf", "bob"] as const) {
      check(STATES.every((s) => post[who].get(`/tombstones/${tombs[s]}`)!.raw.includes('"attempts":[]')), `unfinished ${who}: no tombstone lists an attempt of these runs`);
    }
    // a session tied to nothing, named by stored JSON: an event that is no visible run's own is not there at all, and one
    // that is keeps its place with the pointer null
    const shared = await derivedJob(`Another shared question ${T}?`, runResult(`shared-two-${T}`));
    await sql(`INSERT INTO public.source_trail_events (source_id, kind, detail) VALUES ($1::uuid, 'lab_unowned', $2::jsonb), ($1::uuid, 'lab_pointing', $3::jsonb)`,
      [old.done, JSON.stringify({ at_session: sessions.untied }), JSON.stringify({ job_id: shared, at_session: sessions.untied, other: "kept" })]);
    const entries = (await bob("GET", `/trail?source_id=${old.done}&limit=200`)).json?.entries ?? [];
    const pointing = entries.find((x: any) => x.kind === "lab_pointing");
    check(!entries.some((x: any) => x.kind === "lab_unowned"), "bob: an event that only names a session tied to nothing is not there");
    check(!!pointing && pointing.context.at_session === null && pointing.context.other === "kept", "bob: a shared run's event naming a session tied to nothing reads it null", JSON.stringify(pointing));
    // a session that is no run's (a manual one) stays shared as before, tied to nothing or not: only a RUN's session is withheld
    const plain = crypto.randomUUID();
    await sql(`INSERT INTO public.sessions (id, origin_tool, query_text) VALUES ($1, 'manual', 'a manual session')`, [plain]);
    await sql(`INSERT INTO public.source_tombstone_attempts (tombstone_id, path, outcome, session_id) VALUES ($1, 'intake', 'refused', $2)`, [tombs.running, plain]);
    await sql(`INSERT INTO public.source_trail_events (source_id, kind, detail) VALUES ($1::uuid, 'lab_plain', $2::jsonb), ($1::uuid, 'lab_plain_pointing', $3::jsonb)`,
      [old.done, JSON.stringify({ at_session: plain }), JSON.stringify({ job_id: shared, at_session: plain })]);
    check((await bob("GET", `/tombstones/${tombs.running}`)).text.includes(plain), "bob: the attempt of a manual session tied to nothing is listed, as before");
    const again = (await bob("GET", `/trail?source_id=${old.done}&limit=200`)).json?.entries ?? [];
    for (const kind of ["lab_plain", "lab_plain_pointing"]) {
      check(again.find((x: any) => x.kind === kind)?.context?.at_session === plain, `bob: ${kind} keeps the manual session it names`);
    }
  }

  // ── what a request records it is made of: every part is asked, and so is the thing it names (round 3, the tester's mutants) ──
  realLog("== made-from parts, while acting");
  {
    const gone = crypto.randomUUID();
    const mkReq = async (kind: string, id: string, items: unknown[]) =>
      (await sql<{ id: string }>(`INSERT INTO public.podcast_render_requests (requester_sub, actor_sub, team_id, title, input, state) VALUES ($1, $1, $2, 'made from parts', $3::jsonb, 'failed') RETURNING id::text AS id`,
        [SUB.alice, aliceTeam, JSON.stringify({ source: { kind, id, title: "t", text: "m", items } })]))[0].id;
    const idea1 = { type: "idea", id: ideaA.id };
    const shown = {
      "a claim of a shared run": await mkReq("idea", ideaA.id, [idea1, { type: "claim", id: `${jobA}#0` }]),
      "a shared run named and among the parts": await mkReq("run", jobA, [{ type: "run", id: jobA }]),
    };
    const hidden = {
      "a claim of a private run": await mkReq("idea", ideaA.id, [idea1, { type: "claim", id: `${jobB}#0` }]),
      "a source part that is gone": await mkReq("idea", ideaA.id, [idea1, { type: "source", id: gone }]),
      "a private run named over shared parts": await mkReq("run", jobB, [{ type: "run", id: jobA }]),
      "a named thing that is not among the parts": await mkReq("run", jobA, [idea1]),
    };
    const listed = async (who: Caller) => (await who("GET", "/podcasts/requests?limit=200")).text;
    const herList = await listed(alice);
    await actingStart();
    const theirs = await listed(actingAdmin);
    await actingEnd();
    for (const [what, id] of Object.entries(shown)) check(theirs.includes(id), `acting: a request made from ${what} is listed`);
    for (const [what, id] of Object.entries(hidden)) check(herList.includes(id) && !theirs.includes(id), `acting: a request made from ${what} is not listed; alice has it`);
  }

  realLog("== headers and logs");
  check(caches.length === 0, "every answer of these routes is private, no-store", caches.slice(0, 5).join(" | "));
  const anon401 = await anon("GET", "/research/runs");
  check(anon401.status === 401 && noStore(anon401), "the sign-in refusal is private, no-store too", `${anon401.status} ${anon401.cache}`);
  const lines = logged.filter((l) => l.includes("PRIV") || l.includes(A));
  check(lines.length === 0, "no text, title or question is in a log line", lines.slice(0, 3).join(" | "));
}

if (MODE === "speed") {
  // live size: 2,600 jobs, 60,000 events. A third are alice's by one arm or another, the rest other people's or nobody's.
  await sql(`INSERT INTO public.research_jobs (id, status, origin, query, caller, result, created_at, finished_at)
             SELECT gen_random_uuid(), 'done', 'owui', 'speed question ' || g, 'owui-tool', '{"synthesis":"s"}', now() - g * interval '1 minute', now() FROM generate_series(1, 1900) g`);
  await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt)
             SELECT j.id, CASE WHEN n % 3 = 0 THEN 'sub-alice' ELSE 'sub-bob' END, 'x', 'p' FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM public.research_jobs WHERE query LIKE 'speed question %') j WHERE n <= 1600`);
  for (let i = 0; i < 700; i++) {
    const job = await derivedJob(`speed derived ${i}?`, { synthesis: "s" });
    await sql(`INSERT INTO public.research_handbacks (owner_sub, inlet_kind, inlet_id, purpose, job_id, state) VALUES ($1, 'document', $2, 'user-start', $3, 'queued')`,
      [i % 3 === 0 ? SUB.alice : SUB.bob, `documents/x/speed-${i}.md#s1`, job]);
  }
  await sql(`INSERT INTO public.research_job_events (job_id, root_job_id, step_id, type, kind, payload)
             SELECT j.id, j.id, 'stage-' || g, 'stage', 'due_process', '{"phase":"x"}' FROM public.research_jobs j CROSS JOIN generate_series(1, 24) g LIMIT 60000`);
  await sql(`ANALYZE`);
  const n = (await sql(`SELECT (SELECT count(*) FROM public.research_jobs)::int AS jobs, (SELECT count(*) FROM public.research_job_events)::int AS events`))[0];
  realLog(`seed: ${n.jobs} jobs, ${n.events} events`);
  const runs = await import(`file://${SRC}/contracts/repo/research_runs.ts`);
  // Timed and explained as the workbench's own role, with the start-up options its pool sends (db/pool_params.ts: jit off, the
  // 10 s statement limit), and with the parameters the list binds (the base tree has one fewer)
  const { poolParams } = await import(`file://${SRC}/db/pool_params.ts`);
  const wb = new Pool({ ...poolParams({ hostname: HOST, port: 5432, database: Deno.env.get("LAB_DB_NAME") ?? "openbrain", user: "ob_workbench", password: PW }), tls: { enabled: false } }, 1, true);
  for (const who of [SUB.alice, "sub-carol"]) {
    const args: unknown[] = [who, "lab-default", null, 1000, who];
    if (runs.OWN_RUNS_SQL.includes("$6")) args.push(false);
    const c = await wb.connect();
    const times: number[] = [];
    try {
      for (let i = 0; i < 6; i++) {
        const t0 = performance.now();
        const r = await c.queryObject(runs.OWN_RUNS_SQL, args);
        if (i > 0) times.push(performance.now() - t0);
        if (i === 0) realLog(`${who}: ${r.rows.length} rows`);
      }
      const ex = await c.queryObject<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${runs.OWN_RUNS_SQL}`, args);
      realLog(`EXPLAIN ${who}\n${ex.rows.map((r) => r["QUERY PLAN"]).join("\n")}`);
    } finally {
      c.release();
    }
    times.sort((a, b) => a - b);
    realLog(`TIME ${who} median_ms=${times[2].toFixed(0)} min_ms=${times[0].toFixed(0)} max_ms=${times[4].toFixed(0)}`);
  }
  await wb.end();
}

realLog(`RESULT ${failed === 0 ? "PASS" : "FAIL"} passed=${passed} failed=${failed}`);
await pool.end();
Deno.exit(failed === 0 ? 0 : 1);

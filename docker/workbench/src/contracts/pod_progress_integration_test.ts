// deno test src/contracts/pod_progress_integration_test.ts - rwr-pod-progress-api over a REAL workbench and database, as TWO users
// (A owns the requests, B is the other account). SKIPPED unless PPG_TEST_BASE and CONTRACT_TEST_DB_HOST are set;
// contract-test/run-pod-progress-tests.ps1 runs it in its disposable lab (the real initdb chain incl. slot 809, fixtures.sql, the :wt
// workbench logged in as ob_workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub). Never point it at a live stack.
//
// G1..G12 name the acceptance statements (test-plans/rwr-pod-progress-api.md). The rows the render service would write (stage,
// fraction, times) are written here by SQL as the podcast door would; the service's own writes are proved in stage-report.test.ts and
// recipes/daily-digest/src/podcast/episode-from.e2e.test.ts.
// Environment: PPG_TEST_BASE, PPG_TEST_KEY, PPG_TEST_SUB_HEADER (default X-Test-Sub), PPG_TEST_MARKER_OUT (a file the run writes its
// planted markers to, so the runner can search the lab's logs for them), CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser).
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("PPG_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("PPG_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("PPG_TEST_SUB_HEADER") ?? "X-Test-Sub";
const MARKER_OUT = Deno.env.get("PPG_TEST_MARKER_OUT") ?? "";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });

// deno-lint-ignore no-explicit-any
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}

const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
const RUN = rnd();
const A = `lab-ppg-a-${RUN}`;
const B = `lab-ppg-b-${RUN}`;
// planted markers: A's private text. None may reach B, a shared table, a log, or search. `title` is A's own idea title: it may appear
// in A's OWN answer, in the kind line and nowhere else.
const M = { title: `PpgTitleSecret${rnd()}`, summary: `PpgSummarySecret${rnd()}`, error: `PpgErrorSecret${rnd()}`, rtitle: `PpgReqTitleSecret${rnd()}` };
const STAGE_MARKER = `ppg-raw-stage-${rnd()}`;

interface Res { status: number; json: any; text: string }
async function call(method: string, path: string, body: unknown, sub: string | null, prefix = "/workbench/contract"): Promise<Res> {
  const headers: Record<string, string> = { "x-brain-key": KEY };
  if (sub) headers[SUB_HEADER] = sub;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(`${BASE}${prefix}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const asA = (m: string, p: string, b?: unknown) => call(m, p, b, A);
const asB = (m: string, p: string, b?: unknown) => call(m, p, b, B);
const rowOf = (res: Res, id: string) => (res.json?.requests ?? []).find((x: any) => x.id === id);
const FIELDS = ["stage", "stage_step", "stage_of", "progress", "ready_in_min", "kind_line"];

const W: Record<string, string> = {};
let setupOnce: Promise<void> | undefined;
const setup = () => (setupOnce ??= doSetup());
async function doSetup() {
  if (MARKER_OUT) await Deno.writeTextFile(MARKER_OUT, [...Object.values(M), STAGE_MARKER].join("\n") + "\n");
  for (const [who, sub] of [["a", A], ["b", B]] as const) {
    await sql(`INSERT INTO public.podcast_voice_links (id, owner_sub, route, voice) VALUES ($1, $2, 'local-tts', 'bm_george')`, [`ppg-v-${who}-${RUN}`, sub]);
    await sql(`INSERT INTO public.podcast_presenters (id, owner_sub, name, voice_link_id) VALUES ($1, $2, $3, $4), ($5, $2, $6, $4)`,
      [`ppg-p1-${who}-${RUN}`, sub, `Alex ${who}`, `ppg-v-${who}-${RUN}`, `ppg-p2-${who}-${RUN}`, `Blair ${who}`]);
    await sql(`INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ($1, $2, $3)`, [`ppg-t-${who}-${RUN}`, sub, `team ${who} ${RUN}`]);
    await sql(`INSERT INTO public.podcast_team_members (team_id, position, presenter_id) VALUES ($1, 0, $2), ($1, 1, $3)`,
      [`ppg-t-${who}-${RUN}`, `ppg-p1-${who}-${RUN}`, `ppg-p2-${who}-${RUN}`]);
    W[`team${who}`] = `ppg-t-${who}-${RUN}`;
  }
  W.idea = crypto.randomUUID();
  await sql(`INSERT INTO public.ideas (id, title, summary, owner_sub) VALUES ($1, $2, $3, $4)`, [W.idea, `Idea ${M.title}`, `The idea text ${M.summary}`, A]);
  W.ideaB = crypto.randomUUID();
  await sql(`INSERT INTO public.ideas (id, title, summary, owner_sub) VALUES ($1, $2, $3, $4)`, [W.ideaB, `B's own idea ${RUN}`, `B's idea text ${RUN}`, B]);
}

async function makeRequest(who: "a" | "b", title: string, from?: unknown): Promise<string> {
  const as = who === "a" ? asA : asB;
  const body = from ? { team_id: W[`team${who}`], title, from } : { team_id: W[`team${who}`], title, transcript: { title, turns: [{ presenterId: `ppg-p1-${who}-${RUN}`, text: "hello" }] } };
  const r = await as("POST", "/podcasts/requests", body);
  assertEquals(r.status, 202, r.text);
  return r.json.id;
}
// what the podcast door writes while it renders (a service-side UPDATE of these columns, as ob_rest_podcast does)
const report = (id: string, state: string, stage: string | null, fraction: number | null, startedSecondsAgo = 5) =>
  sql(`UPDATE public.podcast_render_requests SET state = $2, stage = $3, stage_progress = $4, stage_started_at = now() - make_interval(secs => $5) WHERE id = $1::uuid`,
    [id, state, stage, fraction, startedSecondsAgo]);

t("G1: a queued request returns no stage (not stage 0) and no estimate; its kind line names A's own idea", async () => {
  await setup();
  W.q = await makeRequest("a", `Ep ${M.rtitle}`, { kind: "idea", id: W.idea });
  const r = rowOf(await asA("GET", "/podcasts/requests?limit=200"), W.q);
  assertEquals(r.state, "queued");
  for (const f of ["stage", "stage_step", "stage_of", "progress", "ready_in_min"]) assertEquals(r[f], null, f);
  assertEquals(r.kind_line, `New episode for 'Idea ${M.title}'`);
  const post = await asA("POST", "/podcasts/requests", { team_id: W.teama, title: "again", from: { kind: "idea", id: W.idea } });
  assertEquals(post.json.kind_line, `New episode for 'Idea ${M.title}'`, "the POST answer says the same");
  assertEquals(post.json.stage, null);
});

t("G2: a request being made returns stage 1-3 of 3 with the anchor's sentences and a progress that never goes backwards", async () => {
  await setup();
  const id = W.q;
  const seen: number[] = [];
  const steps: [string, number, string, number][] = [
    ["script", 0, "Writing the script - step 1 of 3", 1], ["script", 0.5, "Writing the script - step 1 of 3", 1],
    ["voices", 0, "Recording voices - step 2 of 3", 2], ["voices", 0.4, "Recording voices - step 2 of 3", 2], ["voices", 1, "Recording voices - step 2 of 3", 2],
    ["mixing", 0, "Mixing the audio - step 3 of 3", 3], ["mixing", 0.5, "Mixing the audio - step 3 of 3", 3],
  ];
  await report(id, "rendering", null, null);
  for (const [stage, p, label, step] of steps) {
    await report(id, "rendering", stage, p);
    const r = rowOf(await asA("GET", "/podcasts/requests?limit=200"), id);
    assertEquals([r.stage, r.stage_step, r.stage_of], [label, step, 3]);
    assert(r.progress >= 0 && r.progress <= 1);
    seen.push(r.progress);
  }
  for (let i = 1; i < seen.length; i++) assert(seen[i] >= seen[i - 1], `progress went backwards at ${i}: ${seen.join(", ")}`);
  assertEquals(seen[seen.length - 1], 0.833);
});

t("G3: the database keeps a rendering request from going backwards (an earlier stage or a smaller fraction is ignored)", async () => {
  await setup();
  const id = W.q;
  await report(id, "queued", null, null); // G2 left it in mixing: start over
  await report(id, "rendering", "voices", 0.6);
  await report(id, "rendering", "script", 0.1); // late report of an earlier stage
  let r = rowOf(await asA("GET", "/podcasts/requests?limit=200"), id);
  assertEquals([r.stage_step, r.progress], [2, 0.533]);
  await report(id, "rendering", "voices", 0.2); // smaller fraction of the same stage
  r = rowOf(await asA("GET", "/podcasts/requests?limit=200"), id);
  assertEquals(r.progress, 0.533);
  await report(id, "rendering", "voices", 0.9);
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id).progress, 0.633);
  // a request that starts over (state leaves rendering) is not held to the old position
  await report(id, "queued", null, null);
  await report(id, "rendering", "script", 0);
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id).stage_step, 1);
});

t("G4: 'ready in about N min' is absent with no basis, never 0; with the caller's own past renders it is a whole number of minutes, at least 1", async () => {
  await setup();
  const id = W.q;
  await report(id, "rendering", "script", 0, 10);
  const none = rowOf(await asA("GET", "/podcasts/requests?limit=200"), id);
  assertEquals(none.ready_in_min, null);
  // two past renders are not enough (MIN_SAMPLES = 3)
  for (let i = 0; i < 2; i++) await donePast(A, { script: 60000, voices: 240000, mixing: 30000 });
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id).ready_in_min, null, "two samples: no estimate");
  await donePast(A, { script: 60000, voices: 240000, mixing: 30000 });
  const r = rowOf(await asA("GET", "/podcasts/requests?limit=200"), id);
  assert(Number.isInteger(r.ready_in_min) && r.ready_in_min >= 1, `ready_in_min ${r.ready_in_min}`);
  assertEquals(r.ready_in_min, 6, "script started 10 s ago: 50 s + 4 min + 30 s = 5.33 -> 6");
  // a stage past what it usually takes: nothing to say (null), never 0
  await report(id, "rendering", "mixing", 0.5, 600);
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id).ready_in_min, null);
  for (const row of (await asA("GET", "/podcasts/requests?limit=200")).json.requests) assertNotEquals(row.ready_in_min, 0);
});

async function donePast(sub: string, d: Record<string, number>) {
  const team = sub === A ? W.teama : W.teamb;
  await sql(`INSERT INTO public.podcast_render_requests (requester_sub, actor_sub, team_id, title, input, state, stage_durations) VALUES ($1, $1, $2, 'past', '{"transcript":{"title":"p","turns":[]}}'::jsonb, 'done', $3::jsonb)`,
    [sub, team, JSON.stringify(d)]);
}

t("G5: another user's past renders are not B's basis: B has none, so B's estimate is absent although A's exists", async () => {
  await setup();
  const bId = await makeRequest("b", "B ep", { kind: "idea", id: W.ideaB });
  await report(bId, "rendering", "script", 0, 10);
  const r = rowOf(await asB("GET", "/podcasts/requests?limit=200"), bId);
  assertEquals(r.ready_in_min, null);
  assertEquals(r.stage_step, 1);
  assertEquals(r.kind_line, `New episode for 'B's own idea ${RUN}'`);
});

t("G6: a stage the app does not know reads as one generic line; the service's own text is never passed through", async () => {
  await setup();
  const id = await makeRequest("a", "unknown stage");
  await report(id, "rendering", STAGE_MARKER, 0.5);
  const res = await asA("GET", "/podcasts/requests?limit=200");
  const r = rowOf(res, id);
  assertEquals(r.stage, "Working on it");
  for (const f of ["stage_step", "stage_of", "progress", "ready_in_min"]) assertEquals(r[f], null, f);
  assert(!res.text.includes(STAGE_MARKER), "the raw stage text is nowhere in the answer");
  // a rendering request whose service has not reported yet has no stage at all
  const id2 = await makeRequest("a", "no report yet");
  await report(id2, "rendering", null, null);
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id2).stage, null);
});

t("G7: done and failed requests are not in progress: no stage, no kind line", async () => {
  await setup();
  const id = await makeRequest("a", "will fail", { kind: "idea", id: W.idea });
  await report(id, "rendering", "voices", 0.5);
  await sql(`UPDATE public.podcast_render_requests SET state = 'failed', error = $2 WHERE id = $1::uuid`, [id, `it broke ${M.error}`]);
  const r = rowOf(await asA("GET", "/podcasts/requests?limit=200"), id);
  assertEquals(r.state, "failed");
  for (const f of FIELDS) assertEquals(r[f], null, f);
  W.failed = id;
});

t("G8: the kind line names only what A can open now: when the idea is no longer A's, the line is neutral and the title is gone", async () => {
  await setup();
  const idea = crypto.randomUUID();
  await sql(`INSERT INTO public.ideas (id, title, summary, owner_sub) VALUES ($1, $2, 'x', $3)`, [idea, `Lost idea ${M.title}`, A]);
  const id = await makeRequest("a", "lost source", { kind: "idea", id: idea });
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id).kind_line, `New episode for 'Lost idea ${M.title}'`);
  await sql(`UPDATE public.ideas SET owner_sub = $2 WHERE id = $1::uuid`, [idea, B]); // the source stops being A's
  const res = await asA("GET", "/podcasts/requests?limit=200");
  assertEquals(rowOf(res, id).kind_line, "New episode");
  assert(!res.text.includes(`Lost idea ${M.title}`), "the title of what A cannot open is not in A's answer");
  // and B, to whom it now belongs, still does not see A's request
  assertEquals(rowOf(await asB("GET", "/podcasts/requests?limit=200"), id), undefined);
  await sql(`DELETE FROM public.ideas WHERE id = $1::uuid`, [idea]); // gone altogether: the same neutral line
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id).kind_line, "New episode");
});

t("G9: a request made from a transcript, and one in a radio shape, read as the neutral and the radio line", async () => {
  await setup();
  const id = await makeRequest("a", "from a room");
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id).kind_line, "New episode");
  await sql(`UPDATE public.podcast_render_requests SET input = jsonb_set(input, '{radio}', '{"name":"Cooling and thermals"}') WHERE id = $1::uuid`, [id]);
  assertEquals(rowOf(await asA("GET", "/podcasts/requests?limit=200"), id).kind_line, "Radio 'Cooling and thermals', this week's episode");
});

t("G10: two identities: B never sees A's request rows, stages, kind lines, counts or errors; a refusal for A's row reads as a missing one", async () => {
  await setup();
  const a = await asA("GET", "/podcasts/requests?limit=200");
  const b = await asB("GET", "/podcasts/requests?limit=200");
  assertEquals(b.status, 200);
  const aIds = new Set(a.json.requests.map((x: any) => x.id));
  assert(aIds.size >= 6);
  for (const row of b.json.requests) assert(!aIds.has(row.id), "B's list holds a row of A's");
  assertEquals(b.json.requests.length, (await sql(`SELECT count(*)::int AS n FROM public.podcast_render_requests WHERE requester_sub = $1`, [B]))[0].n, "B's list is exactly B's own rows (count)");
  for (const m of Object.values(M)) assert(!b.text.includes(m), `B's list carries A's marker ${m.slice(0, 8)}`);
  assert(!b.text.includes(STAGE_MARKER));
  for (const row of b.json.requests) assert(!/Lost idea|Idea Ppg/.test(String(row.kind_line)), "no kind line of A's");
  // a smaller limit changes nothing about whose rows
  assertEquals((await asB("GET", "/podcasts/requests?limit=1")).json.requests.every((x: any) => !aIds.has(x.id)), true);
  // retry A's failed request as B: exactly the answer for an id that is no row
  const theirs = await asB("POST", `/podcasts/requests/${W.failed}/retry`);
  const missing = await asB("POST", `/podcasts/requests/${crypto.randomUUID()}/retry`);
  assertEquals([theirs.status, theirs.text], [missing.status, missing.text]);
  assertEquals(theirs.status, 404);
  assert(!theirs.text.includes(M.error));
  // and it moved nothing
  assertEquals((await sql(`SELECT state FROM public.podcast_render_requests WHERE id = $1::uuid`, [W.failed]))[0].state, "failed");
  // A's own failed request does show A its error (the list is A's)
  assert(rowOf(a, W.failed).error.includes(M.error));
});

t("G11: retry starts the request over: its old stage, fraction and stage times are cleared, and the kind line is back", async () => {
  await setup();
  await sql(`UPDATE public.podcast_render_requests SET stage = 'voices', stage_progress = 0.7, stage_started_at = now(), stage_durations = '{"script": 100}' WHERE id = $1::uuid`, [W.failed]);
  const r = await asA("POST", `/podcasts/requests/${W.failed}/retry`);
  assertEquals(r.status, 200, r.text);
  assertEquals([r.json.state, r.json.stage, r.json.progress, r.json.ready_in_min], ["queued", null, null, null]);
  assertEquals(r.json.kind_line, `New episode for 'Idea ${M.title}'`);
  const row = (await sql(`SELECT stage, stage_progress, stage_started_at, stage_durations FROM public.podcast_render_requests WHERE id = $1::uuid`, [W.failed]))[0];
  assertEquals([row.stage, row.stage_progress, row.stage_started_at], [null, null, null]);
  assertEquals(row.stage_durations, {});
});

t("G12: nothing private from this item is on a shared surface: shared search, the shared library, a shared row; A's title is stored nowhere new", async () => {
  await setup();
  for (const [k, v] of Object.entries(M)) {
    for (const path of [`/search?q=${v}&limit=50`, `/podcasts?limit=200`, `/podcasts/requests?limit=200`]) {
      const r = await asB("GET", path);
      assert(r.status < 500, `${path}: ${r.status}`);
      const found = path.startsWith("/search") && r.json && Array.isArray(r.json.results) ? JSON.stringify(r.json.results) : r.text;
      assert(!found.includes(v), `B's ${path} carries A's ${k} marker`);
    }
  }
  // the kind line is computed on read and stored nowhere: the title is in A's idea and, from rwr-episode-from, in the request's own `input` (the
  // disclosure items, A's alone); no other column of a request row holds it (this item's stage columns included)
  const rows = await sql<{ n: string }>(`SELECT count(*)::text AS n FROM public.podcast_render_requests x WHERE (to_jsonb(x) - 'input')::text LIKE $1`, [`%${M.title}%`]);
  assertEquals(rows[0].n, "0", "the kind line's title is in no column of a request row but its input");
  for (const tbl of ["podcast_episodes", "sources", "source_chunks", "claims", "thoughts", "wiki_pages", "threads"]) {
    const r = await sql<{ n: string }>(`SELECT (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I x where x::text like %L', $1::text, $2::text), false, true, '')))[1]::text AS n`, [tbl, `%${M.title}%`]);
    assertEquals(r[0].n, "0", `the title marker is in shared table ${tbl}`);
  }
  // the stage columns hold names and numbers only
  const cols = await sql(`SELECT stage, stage_progress, stage_durations FROM public.podcast_render_requests WHERE requester_sub = $1`, [A]);
  for (const c of cols) assert(!JSON.stringify(c).includes(M.title) && !JSON.stringify(c).includes(M.summary));
});

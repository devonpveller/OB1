// deno test src/contracts/pod_failure_integration_test.ts - rwr-pod-failed over a REAL workbench and database, as TWO users (A owns the
// failed requests, B is the other account). SKIPPED unless PFL_TEST_BASE and CONTRACT_TEST_DB_HOST are set; run it in a disposable lab
// (the same lab as pod_progress_integration_test.ts: slot 809 applied, fixtures.sql, the :wt workbench). Never point it at a live stack.
// The rows the render service would write (state failed, error text, the stage it stopped at) are written here by SQL.
// Environment: PFL_TEST_BASE, PFL_TEST_KEY, PFL_TEST_SUB_HEADER (default X-Test-Sub), CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("PFL_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("PFL_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("PFL_TEST_SUB_HEADER") ?? "X-Test-Sub";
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
const A = `lab-pfl-a-${RUN}`;
const B = `lab-pfl-b-${RUN}`;
const MARK = `PflErrorSecret${rnd()}`;
const MARKER_OUT = Deno.env.get("PFL_TEST_MARKER_OUT") ?? "";

// deno-lint-ignore no-explicit-any
interface Res { status: number; json: any; text: string }
async function call(method: string, path: string, sub: string): Promise<Res> {
  const r = await fetch(`${BASE}/workbench/contract${path}`, { method, headers: { "x-brain-key": KEY, [SUB_HEADER]: sub } });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const W: Record<string, string> = {};
let once: Promise<void> | undefined;
const setup = () => (once ??= doSetup());
async function doSetup() {
  if (MARKER_OUT) await Deno.writeTextFile(MARKER_OUT, MARK + "\n");
  for (const [who, sub] of [["a", A], ["b", B]] as const) {
    await sql(`INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ($1, $2, $3)`, [`pfl-t-${who}-${RUN}`, sub, `team ${who} ${RUN}`]);
  }
  const mk = async (key: string, sub: string, state: string, error: string | null, stage: string | null) => {
    const id = crypto.randomUUID();
    await sql(
      `INSERT INTO public.podcast_render_requests (id, requester_sub, actor_sub, team_id, title, input, state, error, stage)
       VALUES ($1::uuid, $2, $2, $3, $4, '{"transcript":{"title":"t","turns":[]}}'::jsonb, $5, $6, $7)`,
      [id, sub, `pfl-t-${sub === A ? "a" : "b"}-${RUN}`, `title ${key}`, state, error, stage],
    );
    W[key] = id;
  };
  await mk("team", A, "failed", 'Error: presenter gone-presenter is not in team "Morning"', "voices");
  await mk("gone", A, "failed", "Error: team gone-team is not the requester's", "script");
  await mk("server", A, "failed", `Error: ${MARK}`, "mixing");
  await mk("done", A, "done", null, null);
}
const rowOf = (res: Res, id: string) => (res.json?.requests ?? []).find((x: { id: string }) => x.id === id);

t("F1: a failed request carries its class, fix, step and next line; no other state carries one", async () => {
  await setup();
  const a = await call("GET", "/podcasts/requests?limit=200", A);
  assertEquals(a.status, 200);
  const team = rowOf(a, W.team).failure;
  assertEquals([team.class, team.fixable, team.fix, team.step], ["team", true, "cast", 2]);
  assertEquals(rowOf(a, W.team).team_id, `pfl-t-a-${RUN}`); // the row's own team: the id the card's fix link marks
  const gone = rowOf(a, W.gone).failure;
  assertEquals([gone.class, gone.fixable, gone.fix, gone.step], ["team_gone", false, null, 1]);
  const server = rowOf(a, W.server).failure;
  assertEquals([server.class, server.fixable, server.fix, server.step], ["server", false, null, 3]);
  assert(String(server.next).length > 10);
  assertEquals(rowOf(a, W.done).failure, null);
});

t("F2: the stored error text is in no failure field and no marker rides along in the class", async () => {
  await setup();
  const a = await call("GET", "/podcasts/requests?limit=200", A);
  assert(!JSON.stringify(rowOf(a, W.server).failure).includes(MARK));
});

t("F3: two identities: B's list holds none of A's rows and no failure of A's; retrying A's failed row as B is the answer for a missing one", async () => {
  await setup();
  const b = await call("GET", "/podcasts/requests?limit=200", B);
  assertEquals(b.status, 200);
  assertEquals(b.json.requests.length, 0);
  assert(!b.text.includes(MARK) && !b.text.includes(W.team));
  const theirs = await call("POST", `/podcasts/requests/${W.server}/retry`, B);
  const missing = await call("POST", `/podcasts/requests/${crypto.randomUUID()}/retry`, B);
  assertEquals([theirs.status, theirs.json?.error], [missing.status, missing.json?.error]);
  // still failed for A: B's attempt moved nothing
  assertEquals(rowOf(await call("GET", "/podcasts/requests?limit=200", A), W.server).state, "failed");
});

t("F4: retry moves the row failed -> queued once and the failure is gone; a second retry is refused", async () => {
  await setup();
  const first = await call("POST", `/podcasts/requests/${W.team}/retry`, A);
  assertEquals(first.status, 200);
  assertEquals(first.json.state, "queued");
  assertEquals(first.json.failure, null);
  assertEquals((await call("POST", `/podcasts/requests/${W.team}/retry`, A)).status, 409);
});

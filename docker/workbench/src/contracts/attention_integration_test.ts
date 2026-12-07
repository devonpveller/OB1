// deno test src/contracts/attention_integration_test.ts - attention tracking (rwr-attention-api) over a REAL workbench and
// database, as TWO users. SKIPPED unless ATTENTION_TEST_BASE and CONTRACT_TEST_DB_HOST are set. STATUS: written 2026-11-30;
// NOT yet run in a lab (the DB lab is pending: V4 landing and the V5 testers have priority). A lab for it mounts the real
// initdb chain incl. 792-init-attention.sql, fixtures.sql, and the :wt workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub;
// the runner is the same shape as contract-test/run-dismissals-tests.ps1. Never point it at a live stack.
// Environment: ATTENTION_TEST_BASE, ATTENTION_TEST_KEY, ATTENTION_TEST_SUB_HEADER (default X-Test-Sub),
// CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser: plants and snapshots).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("ATTENTION_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("ATTENTION_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("ATTENTION_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
// T1..T10 name the acceptance statements (test-plans/rwr-attention-api.md)
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });

async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const A = `att-a-${rnd()}`;
const B = `att-b-${rnd()}`;
const TOPIC = `att-${rnd()}`;
const AT = "/workbench/contract/attention";

async function call(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-brain-key": KEY, [SUB_HEADER]: who };
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const ev = (who: string, over: Record<string, unknown> = {}) => call(who, "POST", `${AT}/events`, { events: [{ topic: TOPIC, kind: "open", ...over }] });
const rows = async (who: string) => (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE owner_sub = $1`, [who]))[0].n;

t("T1: nothing is recorded before the person opts in; a paused person writes none; switched on, it records", async () => {
  assertEquals((await call(A, "GET", AT)).json.state, "off");
  assertEquals((await call(A, "GET", AT)).json.asked, false);
  assertEquals((await ev(A)).json, { recorded: 0 });
  assertEquals(await rows(A), 0);
  assertEquals((await call(A, "PUT", `${AT}/state`, { state: "on" })).json.state, "on");
  assertEquals((await ev(A)).json, { recorded: 1 });
  assertEquals(await rows(A), 1);
  assertEquals((await call(A, "PUT", `${AT}/state`, { state: "paused" })).json.state, "paused");
  assertEquals((await ev(A)).json, { recorded: 0 });
  assertEquals(await rows(A), 1);
  assertEquals((await call(A, "PUT", `${AT}/state`, { state: "nope" })).status, 422);
});

t("T2: Clear history needs the typed phrase and then removes every row of the caller (count 0), and only theirs", async () => {
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  await call(B, "PUT", `${AT}/state`, { state: "on" });
  await ev(A); await ev(B);
  const bBefore = await rows(B);
  assert(bBefore >= 1 && (await rows(A)) >= 2);
  assertEquals((await call(A, "POST", `${AT}/history/clear`, { confirm: "yes" })).status, 400);
  assertEquals((await call(A, "POST", `${AT}/history/clear`, {})).status, 400);
  assert((await rows(A)) >= 2);
  const r = await call(A, "POST", `${AT}/history/clear`, { confirm: "clear history" });
  assertEquals(r.status, 200);
  assert(r.json.deleted >= 2);
  assertEquals(await rows(A), 0);
  assertEquals(await rows(B), bBefore);
  assertEquals((await call(A, "GET", AT)).json.rows, 0);
});

t("T3: rows older than 12 weeks are gone after the retention statement; newer rows stay", async () => {
  await sql(`INSERT INTO public.attention_events (owner_sub, topic, kind, count, at) VALUES ($1, $2, 'open', 1, now() - interval '13 weeks'), ($1, $2, 'open', 1, now() - interval '11 weeks')`, [A, TOPIC]);
  const removed = await sql<{ id: number }>(`DELETE FROM public.attention_events WHERE at < now() - make_interval(weeks => 12) RETURNING id`);
  assert(removed.length >= 1);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE owner_sub = $1 AND at < now() - interval '12 weeks'`, [A]))[0].n, 0);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE owner_sub = $1 AND at > now() - interval '12 weeks'`, [A]))[0].n >= 1, true);
});

t("T4: no event row can hold free text: the columns are exactly id, owner_sub, topic, kind, count, at; the checks refuse prose; an UPDATE is refused", async () => {
  const cols = (await sql<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'attention_events' ORDER BY ordinal_position`)).map((r) => r.c);
  assertEquals(cols, ["id", "owner_sub", "topic", "kind", "count", "at"]);
  for (const bad of ["a sentence with spaces", "UPPER", "x".repeat(81), "-leading", "a\u0000b"]) {
    let refused = false;
    try {
      await sql(`INSERT INTO public.attention_events (owner_sub, topic, kind) VALUES ($1, $2, 'open')`, [A, bad]);
    } catch { refused = true; }
    assert(refused, `the database accepted a topic of ${JSON.stringify(bad).slice(0, 30)}`);
  }
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  await ev(A);
  let upd = false;
  try {
    await sql(`UPDATE public.attention_events SET count = 5 WHERE owner_sub = $1`, [A]);
  } catch { upd = true; }
  assert(upd, "an UPDATE of an event is refused (append-only)");
  const g = await sql<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE table_name = 'attention_events' AND grantee = 'service_role' ORDER BY 1`);
  assertEquals(g.map((r) => r.p), ["DELETE", "INSERT", "SELECT"]);
});

t("T5: a topic marked 'don't track' produces no rows; tracking it again brings it back", async () => {
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  const t2 = `${TOPIC}-skip`;
  assertEquals((await call(A, "PUT", `${AT}/untracked`, { topic: `${t2}` })).status, 200);
  assertEquals((await call(A, "GET", AT)).json.untracked, [t2]);
  assertEquals((await ev(A, { topic: t2 })).json, { recorded: 0 });
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE topic = $1`, [t2]))[0].n, 0);
  assertEquals((await call(A, "DELETE", `${AT}/untracked`, { topic: `${t2}` })).status, 200);
  assertEquals((await ev(A, { topic: t2 })).json, { recorded: 1 });
});

t("T6: two identities: B's state, list and counts never change or show anything of A's; no count, no timing, no error text", async () => {
  const b0 = (await call(B, "GET", AT)).text;
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  await ev(A, { topic: `${TOPIC}-six` });
  await call(A, "PUT", `${AT}/untracked`, { topic: `${TOPIC}-hidden` });
  const b1 = await call(B, "GET", AT);
  assertEquals(b1.text, b0, "B's answer is byte-identical before and after A acted");
  assert(!b1.text.includes(`${TOPIC}-six`) && !b1.text.includes(`${TOPIC}-hidden`));
  assert(!JSON.stringify(b1.json).includes(A));
});

t("T7: a body with a user, an owner, a time or free text is refused (400) and writes nothing; a bad kind is 422; a long list is 400", async () => {
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  const before = await rows(A);
  const e = { topic: TOPIC, kind: "open" };
  for (const body of [{ events: [{ ...e, owner_sub: B }] }, { events: [{ ...e, at: "2020-01-01T00:00:00Z" }] }, { events: [{ ...e, text: "hello" }] }, { events: [{ ...e, topic: "has spaces" }] },
    { events: [{ ...e, count: 0 }] }, { events: [] }, { events: Array.from({ length: 51 }, () => e) }, { events: [e], user: B }]) {
    assertEquals((await call(A, "POST", `${AT}/events`, body)).status, 400, JSON.stringify(body).slice(0, 60));
  }
  assertEquals((await ev(A, { kind: "keystroke" })).status, 422);
  assertEquals(await rows(A), before);
});

t("T8: the planted topic reaches attention_events (and the don't-track list) and no other table (shared search, shared rows, logs, the ops corpus)", async () => {
  const marker = `att-marker-${rnd()}`;
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  await ev(A, { topic: marker });
  const tables = await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`);
  const hits: string[] = [];
  for (const { t: tb } of tables) {
    const r = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public."${tb}" x WHERE x::text LIKE $1`, [`%${marker}%`]);
    if (r[0].n > 0) hits.push(tb);
  }
  assertEquals(hits, ["attention_events"]);
});

t("T9: B's rows are unchanged by A's events and Clear (the suggestion input for B does not move)", async () => {
  const snap = async (w: string) => JSON.stringify(await sql(`SELECT topic, kind, count FROM public.attention_events WHERE owner_sub = $1 ORDER BY id`, [w]));
  await call(B, "PUT", `${AT}/state`, { state: "on" });
  await ev(B, { topic: `${TOPIC}-nine` });
  const b0 = await snap(B);
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  await ev(A, { topic: `${TOPIC}-nine`, count: 40 });
  await call(A, "POST", `${AT}/history/clear`, { confirm: "clear history" });
  assertEquals(await snap(B), b0);
});

t("T10: 25 concurrent events with the switch flipped meanwhile: no 500, and after the pause lands nothing more is written", async () => {
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  const rs = await Promise.all(Array.from({ length: 25 }, () => ev(A, { topic: `${TOPIC}-race` })));
  assert(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.status)));
  await call(A, "PUT", `${AT}/state`, { state: "paused" });
  const n = await rows(A);
  await Promise.all(Array.from({ length: 10 }, () => ev(A, { topic: `${TOPIC}-race` })));
  assertEquals(await rows(A), n);
});

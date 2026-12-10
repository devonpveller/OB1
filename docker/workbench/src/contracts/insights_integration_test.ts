// deno test src/contracts/insights_integration_test.ts - Library > Insights reads (rwr-ins-api-a) over a REAL workbench and database, as
// TWO users. SKIPPED unless ATTENTION_TEST_BASE and CONTRACT_TEST_DB_HOST are set. The lab is contract-test/run-insights-tests.ps1
// (the initdb chain incl. 792-init-attention.sql, fixtures.sql, the :wt workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub); never point
// it at a live stack. Environment: ATTENTION_TEST_BASE, ATTENTION_TEST_KEY, ATTENTION_TEST_SUB_HEADER (default X-Test-Sub),
// PROBE_SVC_KEY (optional: a service key, which must reach none of the routes), CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser: plants).
// N1..N12 name the acceptance statements (test-plans/rwr-ins-api-a.md). Event times are planted by SQL (the API cannot back-date).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { WEIGHTS } from "./logic/insights.ts";

const BASE = (Deno.env.get("ATTENTION_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("ATTENTION_TEST_KEY") ?? "";
const SVC = Deno.env.get("PROBE_SVC_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("ATTENTION_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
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
const A = `ins-a-${rnd()}`;
const B = `ins-b-${rnd()}`;
const C = `ins-c-${rnd()}`; // paused
const MK = `insmk${rnd()}`; // the planted marker: topics, titles
const IN = "/workbench/contract/attention/insights";
const AT = "/workbench/contract/attention";
const ROUTES = ["interests", "heatmap", "tracked", "drifting", "days", "library"];

async function call(who: string | null, method: string, path: string, body?: unknown, key = KEY) {
  const headers: Record<string, string> = { "x-brain-key": key };
  if (who) headers[SUB_HEADER] = who;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const get = (who: string, route: string, q = "") => call(who, "GET", `${IN}/${route}${q ? "?" + q : ""}`);
const dayOf = (ago: number) => new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 - ago * 86_400_000).toISOString().slice(0, 10);
async function plant(who: string, topic: string, kind: string, count: number, agoDays: number, hour = 0) {
  await sql(`INSERT INTO public.attention_events (owner_sub, topic, kind, count, at) VALUES ($1, $2, $3, $4, ($5::date + make_interval(hours => $6))::timestamp AT TIME ZONE 'UTC')`, [who, topic, kind, count, dayOf(agoDays), hour]);
}
const uuid = () => crypto.randomUUID();
const ideaA = uuid(), ideaB = uuid(), docA = uuid(), runX = uuid();
const topicIdeaA = `idea:${ideaA}`, topicIdeaB = `idea:${ideaB}`, topicDocA = `doc:${docA}`, topicRun = `run:${runX}`;
// the response walk (middleware/owner-scope.ts) masks another person's idea id wherever it rides, even inside a topic B planted themselves
const MASKED = "idea:(another user's refinery)";
const srcS = uuid(), srcS2 = uuid(), srcS3 = uuid(), srcH = uuid(), claimC0 = uuid(), claimC1 = uuid(), claimH = uuid();
const X = `${MK}-x`, Y = `${MK}-y`, Z = `${MK}-z`; // A's plain topics: X heavy early, Y heavy late, Z untracked

async function setup() {
  for (const s of [A, B, C]) await call(s, "PUT", `${AT}/state`, { state: "on" });
  await sql(`DELETE FROM public.attention_events WHERE owner_sub = ANY($1::text[])`, [[A, B, C]]);
  await sql(`INSERT INTO public.ideas (id, title, summary, owner_sub) VALUES ($1, $3, $3, $4), ($2, $3, $3, $5) ON CONFLICT DO NOTHING`, [ideaA, ideaB, `Title ${MK} idea`, A, B]);
  await sql(`INSERT INTO public.user_document_listings (id, path, title, owner_sub) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [docA, `documents/${MK}.md`, `Doc ${MK}`, A]);
}
let ready: Promise<void> | null = null;
const once = () => (ready ??= (async () => {
  await setup();
  // A: X: 20 opens + 120 minutes 30 days ago .. 25 days ago; Y: 5 opens + 2 cites in the last 5 days; Z: untracked with rows
  await plant(A, X, "open", 20, 30); await plant(A, X, "minutes", 120, 26);
  await plant(A, Y, "open", 5, 3); await plant(A, Y, "cite", 2, 2); await plant(A, Y, "minutes", 10, 2);
  await plant(A, Z, "open", 50, 4);
  await plant(A, topicIdeaA, "open", 8, 40); await plant(A, topicIdeaA, "cite", 1, 39); await plant(A, topicIdeaA, "open", 1, 1);
  await plant(A, topicDocA, "open", 6, 38); await plant(A, `doc:${uuid()}`, "open", 7, 38);
  await call(A, "PUT", `${AT}/untracked`, { topic: Z });
  // B plants an event that names A's idea and A's document and a run that is nobody's: ids B cannot open
  // B also acts on A's document LATER than A did (a cite today): A's own last action must stay A's (MI3, second case)
  await plant(B, topicIdeaA, "open", 9, 38); await plant(B, topicDocA, "open", 9, 38); await plant(B, topicDocA, "cite", 1, 0); await plant(B, topicRun, "open", 9, 38);
  await plant(B, topicIdeaB, "open", 3, 38); await plant(B, topicIdeaB, "open", 1, 0);
  await plant(B, `${MK}-b`, "open", 4, 2);
  // C: events, then paused
  await plant(C, `${MK}-c`, "open", 30, 2);
  await call(C, "PUT", `${AT}/state`, { state: "paused" });
})());
const rowsOf = (j: any) => j.interests as any[];

t("N1: every number traces to event rows: points and per-kind counts recomputed from the rows match", async () => {
  await once();
  const r = await get(A, "interests");
  assertEquals(r.status, 200);
  assertEquals([r.json.state, r.json.learning], ["on", true]);
  const ev = await sql<{ topic: string; kind: string; n: number }>(`SELECT topic, kind, sum(count)::int AS n FROM public.attention_events WHERE owner_sub = $1 GROUP BY 1, 2`, [A]);
  for (const row of rowsOf(r.json).filter((x) => x.tracked)) {
    const mine = ev.filter((e) => e.topic === row.topic);
    const by: Record<string, number> = {};
    for (const e of mine) by[e.kind] = e.n;
    assertEquals(row.by_kind, by, row.topic);
    const pts = Math.round(Object.entries(by).reduce((s, [k, n]) => s + (WEIGHTS[k] ?? 0) * n, 0) * 10) / 10;
    assertEquals(row.points, pts, row.topic);
  }
  assertEquals(rowsOf(r.json).find((x) => x.topic === Y).points, 5 + 0.1 * 10 + 3 * 2);
  assertEquals(rowsOf(r.json).find((x) => x.topic === X).points, 20 + 12);
  assertEquals(r.json.total, rowsOf(r.json).length);
});

t("N2: a date range re-ranks and returns each row's in-range points; the trend compares with the days before", async () => {
  await once();
  const all = await get(A, "interests");
  assertEquals(rowsOf(all.json).filter((x) => x.tracked)[0].topic, X, "over everything held X leads (32 points)");
  const late = await get(A, "interests", `from=${dayOf(6)}&to=${dayOf(0)}`);
  const lr = rowsOf(late.json);
  assertEquals(lr[0].topic, Y);
  assertEquals(lr[0].points, 12);
  assert(!lr.some((x) => x.topic === X), "X has nothing in the late range, so it is not ranked there");
  assertEquals(late.json.range, { from: dayOf(6), to: dayOf(0) });
  assertEquals(late.json.compared_with, { from: dayOf(13), to: dayOf(7) });
  const early = await get(A, "interests", `from=${dayOf(31)}&to=${dayOf(25)}`);
  assertEquals(rowsOf(early.json)[0].topic, X);
  assertEquals(rowsOf(early.json)[0].points, 32);
  // a range of one day over the planted minutes
  const one = await get(A, "interests", `from=${dayOf(26)}&to=${dayOf(26)}`);
  assertEquals(rowsOf(one.json).map((x) => [x.topic, x.points]), [[X, 12]]);
  assertEquals((await get(A, "interests", `from=${dayOf(1)}`)).status, 400);
  assertEquals((await get(A, "interests", `from=${dayOf(1)}&to=${dayOf(5)}`)).status, 400);
  assertEquals((await get(A, "interests", "from=2026-99-01&to=2026-99-02")).status, 400);
});

t("N3: the heatmap has the interests' topics in the interests' order, one cell per week, and the cells add up to the rows", async () => {
  await once();
  for (const q of ["", `from=${dayOf(6)}&to=${dayOf(0)}`]) {
    const i = await get(A, "interests", q);
    const h = await get(A, "heatmap", q + (q ? "&" : "") + "weeks=8");
    assertEquals(h.status, 200);
    assertEquals(h.json.rows.map((r: any) => [r.rank, r.topic]), rowsOf(i.json).map((r) => [r.rank, r.topic]), "same names, same order");
    assertEquals(h.json.weeks.length, 8);
    for (const row of h.json.rows) {
      assertEquals(row.cells.length, 8);
      if (!row.tracked) assert(row.cells.every((c: unknown) => c === null), "a don't-track topic is hatched (null)");
    }
  }
  const h = await get(A, "heatmap", "weeks=12&limit=50");
  const y = h.json.rows.find((r: any) => r.topic === Y);
  assertEquals(y.cells.reduce((s: number, c: number) => s + c, 0), 12);
  const x = h.json.rows.find((r: any) => r.topic === X);
  assertEquals(x.cells.reduce((s: number, c: number) => s + c, 0), 32);
  assertEquals(h.json.max, Math.max(...h.json.rows.flatMap((r: any) => r.cells.filter((c: any) => c !== null))));
  assertEquals((await get(A, "heatmap", "weeks=99")).json.weeks.length, 12, "weeks is capped, not refused");
  // a topic BOTH people have rows for (B planted events naming A's idea): each sees only their own cells
  const sumOf = (j: any, topic: string) => j.rows.find((r: any) => r.topic === topic).cells.reduce((n: number, c: number) => n + c, 0);
  assertEquals(sumOf(h.json, topicIdeaA), 8 + 3 + 1);
  const hb = await get(B, "heatmap", "weeks=12&limit=50");
  assertEquals(sumOf(hb.json, MASKED), 9);
  assertEquals(sumOf(hb.json, topicDocA), 9 + 3);
});

t("N4: paused or off returns the state and no ranked rows from before the pause, on every attention route; switching on shows them again", async () => {
  await once();
  for (const route of ["interests", "heatmap", "drifting", "days"]) {
    const r = await get(C, route);
    assertEquals(r.status, 200);
    assertEquals([r.json.state, r.json.learning], ["paused", false], route);
    for (const k of ["interests", "rows", "drifting", "days"]) if (k in r.json) assertEquals(r.json[k], [], `${route}.${k}`);
  }
  const tr = await get(C, "tracked");
  assertEquals([tr.json.state, tr.json.learning, tr.json.rows], ["paused", false, 1]);
  assert(!(await get(C, "interests")).text.includes(MK), "the paused person's topic is not named");
  await call(C, "PUT", `${AT}/state`, { state: "off" });
  assertEquals((await get(C, "interests")).json.state, "off");
  assertEquals(rowsOf((await get(C, "interests")).json), []);
  await call(C, "PUT", `${AT}/state`, { state: "on" });
  assertEquals(rowsOf((await get(C, "interests")).json)[0].topic, `${MK}-c`);
  await call(C, "PUT", `${AT}/state`, { state: "paused" });
  assertEquals(rowsOf((await get(C, "interests")).json), []);
  // never asked: off, nothing
  const fresh = `ins-new-${rnd()}`;
  const f = await get(fresh, "interests");
  assertEquals([f.json.state, f.json.learning, rowsOf(f.json)], ["off", false, []]);
  assertEquals((await get(fresh, "tracked")).json.asked, false);
});

t("N5: drifting compares the range with the days before and builds where-you-left-off from the caller's own last action", async () => {
  await once();
  const d = await get(A, "drifting");
  assertEquals(d.status, 200);
  const topics = d.json.drifting.map((r: any) => r.topic);
  assert(topics.includes(topicIdeaA) && topics.includes(topicDocA), "topics with attention before and little now");
  assert(!topics.includes(Y) && !topics.includes(Z), "a rising topic and a don't-track topic are not drifting");
  const row = d.json.drifting.find((r: any) => r.topic === topicIdeaA);
  assertEquals(row.last.action, "open");
  assertEquals(row.last.days_ago, 1);
  assertEquals(row.place, { kind: "idea", id: ideaA });
  assertEquals(row.trend.direction, "down");
  // an explicit range: the last 3 days against the 3 before
  const r2 = await get(A, "drifting", `from=${dayOf(2)}&to=${dayOf(0)}`);
  assertEquals(r2.json.compared_with, { from: dayOf(5), to: dayOf(3) });
  assert(!r2.json.drifting.some((x: any) => x.topic === X));
  // the doc topic resolves for its owner; a random doc id (nobody's) has no place and is not an error
  // A's last action on the document is A's own (open, 38 days ago), though B acted on it LATER (a cite today)
  const aDoc = d.json.drifting.find((r: any) => r.topic === topicDocA);
  assertEquals([aDoc.last.action, aDoc.last.days_ago], ["open", 38]);
  const docs = d.json.drifting.filter((r: any) => r.kind === "doc");
  assertEquals(docs.map((r: any) => r.place).sort((a: any, b: any) => (a === null ? 1 : b === null ? -1 : 0)), [{ kind: "doc", id: docA }, null]);
});

t("N6: where-you-left-off never names an id the caller cannot open: B planted events naming A's idea, A's document and nobody's run", async () => {
  await once();
  const d = await get(B, "drifting");
  assertEquals(d.status, 200);
  const rows = d.json.drifting as any[];
  const places = Object.fromEntries(rows.map((r) => [r.topic, r.place]));
  assertEquals(places[MASKED], null, "A's idea: no place, and the id itself is masked by the response walk");
  assert(!d.text.includes(ideaA), "A's idea id never appears in B's answer");
  assertEquals(places[topicDocA], null);
  assertEquals(places[topicRun], null);
  assertEquals(places[topicIdeaB], { kind: "idea", id: ideaB }, "B's own idea (3 then, 1 now) resolves for B");
  for (const [k, p] of Object.entries(places)) if (k !== topicIdeaB) assertEquals(p, null, k);
  // and the last action on that same topic is B's own (day 38), not A's (day 1)
  const masked = rows.find((r) => r.topic === MASKED);
  assertEquals([masked.last.action, masked.last.days_ago], ["open", 38]);
  assertEquals((await get(A, "drifting")).json.drifting.find((r: any) => r.topic === topicIdeaA).last.days_ago, 1);
  // no title or text of anything is ever returned: A's idea title and document title carry the marker
  for (const who of [A, B]) for (const route of ROUTES) assert(!(await get(who, route)).text.includes("Title " + MK) && !(await get(who, route)).text.includes("Doc " + MK), `${route} returns no title`);
});

t("N7: two identities: B sees nothing of A's data on any route (names, counts, totals, error bodies)", async () => {
  await once();
  for (const route of ROUTES) {
    const b = await get(B, route);
    assertEquals(b.status, 200, route);
    for (const s of [A, X, Y, Z, `${MK}-c`]) assert(!b.text.includes(s), `B's ${route} names ${s}`);
  }
  const bi = await get(B, "interests");
  assertEquals(bi.json.total, rowsOf(bi.json).length);
  assertEquals(rowsOf(bi.json).map((r) => r.topic).sort(), [`${MK}-b`, topicDocA, MASKED, topicIdeaB, topicRun].sort(), "only B's own topics are ranked");
  const bt = await get(B, "tracked");
  assertEquals(bt.json.rows, (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE owner_sub = $1`, [B]))[0].n);
  assertEquals(bt.json.untracked, []);
  assertEquals((await get(A, "tracked")).json.untracked, [Z]);
  for (const who of [A, B]) {
    const own = (await sql<{ n: number }>(`SELECT COALESCE(sum(count), 0)::int AS n FROM public.attention_events WHERE owner_sub = $1 AND at >= $2::date AND topic <> ALL($3::text[])`, [who, dayOf(83), who === A ? [Z] : []]))[0].n;
    const strip = (await get(who, "days")).json.days.reduce((n: number, d: any) => n + d.events, 0);
    assertEquals(strip, own, "the strip counts only the caller's own events");
  }
  // an error looks the same for both, and names nothing
  const ea = await get(A, "interests", "from=nope&to=nope");
  const eb = await get(B, "interests", "from=nope&to=nope");
  assertEquals([ea.status, ea.text], [eb.status, eb.text]);
  assert(!ea.text.includes(A) && !eb.text.includes(B));
});

t("N8: the days strip counts the caller's own tracked topics per day, inside the range only", async () => {
  await once();
  const r = await get(A, "days", `from=${dayOf(5)}&to=${dayOf(0)}`);
  assertEquals(r.status, 200);
  const byDay = Object.fromEntries(r.json.days.map((d: any) => [d.day, d]));
  assertEquals(byDay[dayOf(2)].points, 6 + 1, "2 cites (6) + 10 minutes (1) on Y");
  assertEquals(byDay[dayOf(2)].events, 12);
  assertEquals(byDay[dayOf(3)].points, 5);
  assert(!byDay[dayOf(4)], "Z is on the don't-track list: its 50 opens are not drawn");
  assertEquals(byDay[dayOf(1)].points, 1);
  assert(!(dayOf(6) in byDay) && !(dayOf(26) in byDay), "outside the range");
  assertEquals(r.json.range, { from: dayOf(5), to: dayOf(0) });
  const dflt = await get(A, "days");
  assertEquals(dflt.status, 200);
  assert(dflt.json.days.some((d: any) => d.day === dayOf(30)), "the default is the 12 weeks held");
  const bd = await get(B, "days");
  assert(!bd.json.days.some((d: any) => d.day === dayOf(26)), "A's day-26 minutes are not in B's strip");
  assertEquals(bd.json.days.reduce((n: number, d: any) => n + d.events, 0) > 0, true);
});

t("N9: tracked: the caller's own state, what is held and the don't-track list; no model, no text", async () => {
  await once();
  const r = await get(A, "tracked");
  assertEquals([r.json.state, r.json.learning, r.json.asked], ["on", true, true]);
  assertEquals(r.json.untracked, [Z]);
  assertEquals(r.json.rows, (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE owner_sub = $1`, [A]))[0].n);
  assert(typeof r.json.oldest_at === "string");
  assertEquals(Object.keys(r.json).sort(), ["asked", "learning", "oldest_at", "rows", "state", "untracked"]);
  const untrackedInList = rowsOf((await get(A, "interests")).json).find((x) => x.topic === Z);
  assertEquals([untrackedInList.tracked, untrackedInList.points], [false, 0]);
});

t("N10: the library in numbers: the caller's own counts, the same shared totals for both", async () => {
  await once();
  const a = await get(A, "library");
  const b = await get(B, "library");
  assertEquals(a.status, 200);
  const own = async (s: string) => ({
    documents: (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_document_listings WHERE owner_sub = $1`, [s]))[0].n,
    ideas: (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.ideas WHERE owner_sub = $1`, [s]))[0].n,
  });
  assertEquals([a.json.mine.documents, a.json.mine.ideas], Object.values(await own(A)));
  assertEquals([b.json.mine.documents, b.json.mine.ideas], Object.values(await own(B)));
  assert(a.json.mine.documents >= 1 && b.json.mine.documents === 0, "A's document is not in B's count");
  assertEquals(a.json.shared, b.json.shared);
  assertEquals(Object.keys(a.json).sort(), ["mine", "shared"]);
  // the answer does not depend on the attention switch
  assertEquals((await get(C, "library")).status, 200);
});

t("N11: a service key reaches none of the routes; with no user at all the answer is the same refusal", async () => {
  if (!SVC) return;
  for (const route of ROUTES) {
    const r = await call(null, "GET", `${IN}/${route}`, undefined, SVC);
    assert(r.status === 401 || r.status === 403, `${route}: ${r.status}`);
    assert(!r.text.includes(MK));
  }
});

t("N12: the planted marker lives only in the attention tables: no other table, and (the lab) no log, holds it", async () => {
  await once();
  for (const who of [A, B, C]) for (const route of ROUTES) await get(who, route, `from=${dayOf(6)}&to=${dayOf(0)}`);
  const tables = await sql<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT LIKE 'attention\\_%'`);
  const hit: string[] = [];
  for (const { table_name } of tables) {
    if ((table_name === "ideas") || (table_name === "user_document_listings")) continue; // the test's own plants (titles); not an insights path
    const n = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table_name} x WHERE x::text LIKE $1`, [`%${MK}%`]))[0].n;
    if (n > 0) hit.push(table_name);
  }
  assertEquals(hit, [], "no shared surface holds the marker");
});

const plantSource = (id: string) => sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, 'body', 'web_article', 'example.org', '{}')`, [id, `https://example.org/insfx/${id}`, `src ${id.slice(0, 8)}`]);

t("N13: far-future, reversed, huge and malformed ranges are clean 400s on every route that takes one, never a 500, the same for A and B", async () => {
  await once();
  const bad = ["from=9999-12-31&to=9999-12-31", "from=2026-12-09&to=9999-12-31", "from=2099-12-31&to=2100-01-01", "from=1999-12-31&to=2000-01-02", "from=0001-01-01&to=0001-01-02",
    "from=2026-12-09&to=2026-12-08", "from=2000-01-01&to=2099-12-31", "from=2026-12-09", "to=2026-12-09", "from=&to=2026-12-09", "from=26-1-1&to=26-1-2", "from=2026-12-09T00:00:00Z&to=2026-12-10",
    "from=2026-02-30&to=2026-03-01", "from=%27%20OR%201%3D1--&to=2026-12-01", "from=2026-12-01&to=2026-12-02&to=9999-12-31", "from=2026-12-01%00&to=2026-12-02"];
  for (const route of ["interests", "heatmap", "drifting", "days"]) {
    for (const q of bad) {
      const a = await get(A, route, q);
      const b = await get(B, route, q);
      assert(a.status === 400 || a.status === 200, `${route}?${q}: ${a.status} ${a.text.slice(0, 80)}`);
      assertEquals([b.status, b.text], [a.status, a.text], `${route}?${q}: A and B get the same answer`);
      assert(!/SQL|postgres|stack|displacement/i.test(a.text), a.text);
    }
  }
  for (const q of ["from=9999-12-31&to=9999-12-31", "from=2000-01-01&to=2099-12-31", "from=2026-12-09&to=2026-12-08"]) for (const route of ["interests", "heatmap", "drifting", "days"]) assertEquals((await get(A, route, q)).status, 400, `${route}?${q}`);
  for (const q of ["from=2099-12-31&to=2099-12-31", "from=2000-01-01&to=2000-01-01"]) for (const route of ["interests", "heatmap", "drifting", "days"]) assertEquals((await get(A, route, q)).status, 200, `${route}?${q}`);
  for (const q of ["limit=0", "limit=-3", "limit=abc", "limit=99999", "weeks=0", "weeks=abc", "weeks=-1"]) for (const route of ["interests", "heatmap", "drifting"]) assert([200, 400].includes((await get(A, route, q)).status), `${route}?${q}: never a 500`);
});

t("N14: what is new since: counts for source, claim and idea topics; an explicit 'not available' for doc, run and scope; nothing for what the caller cannot open", async () => {
  await once();
  // the shared library: S (active) with claim C0 (an old edge); then, AFTER A's last action: C1 grounded on S, S2 corroborates C0, S3 contradicts C0,
  // and a claim filed from a hidden (retracted) synthesis H that is also grounded on S
  for (const id of [srcS, srcS2, srcS3, srcH]) await plantSource(id);
  await sql(`UPDATE public.sources SET retraction_committed_at = now() WHERE id = $1`, [srcH]);
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag) VALUES ($1, $3, 'sourced'), ($2, $4, 'sourced')`, [claimC0, claimC1, `c0 insfx`, `c1 insfx`]);
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3)`, [claimH, `ch insfx`, srcH]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type, created_at) VALUES ($1, $2, 'states', now() - interval '30 days')`, [claimC0, srcS]);
  await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states'), ($3, $2, 'states'), ($4, $5, 'corroborates'), ($4, $6, 'contradicts')`, [claimC1, srcS, claimH, claimC0, srcS2, srcS3]);
  await sql(`INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by, added_at) VALUES ($1, $2, 'held', $5, now()), ($1, $3, 'held', $5, now()), ($1, $4, 'held', $5, now() - interval '30 days')`, [ideaA, uuid(), uuid(), uuid(), A]);
  for (const who of [A, B]) for (const tp of [`source:${srcS}`, `claim:${claimC0}`]) { await plant(who, tp, "open", 8, 40); await plant(who, tp, "open", 1, 1); }
  await plant(A, topicRun, "open", 2, 40);
  const d = await get(A, "drifting");
  const row = (t: string) => d.json.drifting.find((r: any) => r.topic === t);
  assertEquals(row(`source:${srcS}`).new_since, { available: true, reason: null, new_sources: 2, new_claims: 1, contested_claims: 1 }, "S: C1 is new (the hidden synthesis's claim is not), C0 gained a contradiction, S2 and S3 joined");
  assertEquals(row(`claim:${claimC0}`).new_since, { available: true, reason: null, new_sources: 1, new_claims: null, contested_claims: 1 });
  assertEquals(row(topicIdeaA).new_since, { available: true, reason: null, new_sources: 2, new_claims: null, contested_claims: null }, "two held sources added since, the old one is not counted");
  assertEquals(row(topicDocA).new_since, { available: false, reason: "no_library_mapping", new_sources: null, new_claims: null, contested_claims: null });
  assertEquals(row(topicRun).new_since.reason, "no_library_mapping");
  // B: the same shared source and claim (anyone may open them) but B's own last action; A's idea is not B's to open: nothing said about it
  const b = await get(B, "drifting");
  const brow = (t: string) => b.json.drifting.find((r: any) => r.topic === t);
  assertEquals(brow(`source:${srcS}`).new_since.available, true);
  const maskedRow = b.json.drifting.find((r: any) => r.topic === MASKED);
  assertEquals(maskedRow.new_since, { available: false, reason: "not_openable", new_sources: null, new_claims: null, contested_claims: null });
  assert(!b.text.includes(ideaA));
  // counts only: no text, no id beyond the topic
  assertEquals(Object.keys(row(`source:${srcS}`).new_since).sort(), ["available", "contested_claims", "new_claims", "new_sources", "reason"]);
  assert(!d.text.includes(`c1 insfx`) && !d.text.includes(`c0 insfx`));
});

t("N15: the library totals drop what the library drops: a claim from a hidden synthesis is not counted; a visible one is", async () => {
  await once();
  const before = (await get(A, "library")).json.shared.claims;
  const [vis, hid, hs] = [uuid(), uuid(), uuid()];
  await plantSource(hs);
  await sql(`UPDATE public.sources SET retraction_committed_at = now() WHERE id = $1`, [hs]);
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag) VALUES ($1, $2, 'sourced')`, [vis, `vis insfx`]);
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3)`, [hid, `hid insfx`, hs]);
  const after = (await get(A, "library")).json.shared;
  assertEquals(after.claims, before + 1, "the visible claim counts, the hidden synthesis's does not");
});

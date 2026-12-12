// deno test src/contracts/insights_test.ts - Library > Insights reads (rwr-ins-api-a), no database: the windows and arithmetic, the
// pause rule, the owner filter on every statement, where-you-left-off resolving only ids the caller may open, the contract
// document, and the static "no model, no network" check. The same cases over a real database as two users: insights_integration_test.ts.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createContractApp, openApiDocument } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import type { Db } from "./db.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { aggregate, driftingTopics, pointsOf, rankTopics, trendOf, type TopicKindCounts, weekStarts, windowsFor, WEIGHTS } from "./logic/insights.ts";
import { BadRequest } from "./logic/scope.ts";
import { days, drifting, heatmap, interests, newSince, resolvePlaces, tracked } from "./repo/insights.ts";
import { USER_ONLY } from "../middleware/identity.ts";
import type { Identity } from "../middleware/identity.ts";

const A: Identity = { sub: "user-a", actor: "user-a", name: "A", key: "user-a" };
const B: Identity = { sub: "user-b", actor: "user-b", name: "B", key: "user-b" };
const D = (n: number) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000001`;

type Rows = Record<string, unknown[]>;
function recorder(rows: Rows = {}) {
  const log: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ").trim();
      log.push({ sql: s, args });
      if (/FROM public\.attention_prefs/.test(s)) return Promise.resolve((rows.prefs ?? []) as T[]);
      if (/FROM public\.attention_untracked/.test(s)) return Promise.resolve((rows.untracked ?? []) as T[]);
      if (/count\(\*\)::int AS n, min\(at\)/.test(s)) return Promise.resolve((rows.state ?? [{ n: 0, oldest: null }]) as T[]);
      if (/GROUP BY topic, kind/.test(s)) return Promise.resolve((rows.counts ?? []) as T[]);
      if (/GROUP BY 1, 2, 3/.test(s)) return Promise.resolve((rows.buckets ?? []) as T[]);
      if (/DISTINCT ON \(topic\)/.test(s)) return Promise.resolve((rows.last ?? []) as T[]);
      if (/FROM public\.ideas/.test(s)) return Promise.resolve((rows.ideas ?? []) as T[]);
      if (/FROM public\.user_document_listings/.test(s)) return Promise.resolve((rows.docs ?? []) as T[]);
      if (/FROM public\.sources s WHERE s\.id = ANY/.test(s)) return Promise.resolve((rows.sources ?? []) as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log };
}
const on = { prefs: [{ state: "on" }] };
const attentionSql = (log: { sql: string; args: unknown[] }[]) => log.filter((l) => /public\.attention_(events|prefs|untracked)/.test(l.sql));
const cnt = (topic: string, kind: string, rank_n: number, trend_n = rank_n, prior_n = 0) =>
  ({ topic, kind, rank_n, trend_n, prior_n, last_at: "2026-12-01T10:00:00.000Z" });

Deno.test("I1: a range is both days, inclusive, and its prior window is the same span right before it; a half or bad range is refused", () => {
  const w = windowsFor("2026-12-03", "2026-12-09");
  assertEquals(w.range, { from: "2026-12-03", to: "2026-12-09" });
  assertEquals(w.compared_with, { from: "2026-11-26", to: "2026-12-02" });
  assertEquals(w.trend.to - w.trend.from, 7 * 86_400_000);
  assertEquals(w.prior.to, w.trend.from);
  const any = windowsFor(undefined, undefined, Date.parse("2026-12-09T12:00:00Z"));
  assertEquals(any.rank, null);
  assertEquals(any.compared_with, { from: "2026-10-15", to: "2026-11-11" }); // the 28 days before the last 28
  for (const [f, t] of [["2026-12-03", undefined], [undefined, "2026-12-03"], ["2026-12-09", "2026-12-03"], ["2026-13-01", "2026-13-02"], ["12/03", "12/09"], ["2026-02-30", "2026-03-01"], ["2024-01-01", "2026-12-09"]]) {
    let refused = false;
    try {
      windowsFor(f, t);
    } catch (e) {
      refused = e instanceof BadRequest;
    }
    assert(refused, `refused: ${f} ${t}`);
  }
});

Deno.test("I2: points are recomputable from the counts: the weights are fixed and every kind has one", () => {
  assertEquals(pointsOf({ open: 4, minutes: 55, cite: 2, search: 3, research: 1, discuss: 2, save: 1 }), 4 + 5.5 + 6 + 3 + 3 + 4 + 2);
  assertEquals(Object.keys(WEIGHTS).sort(), ["cite", "discuss", "minutes", "open", "research", "save", "search"]);
  assertEquals(pointsOf({ unknown_kind: 99 }), 0);
});

Deno.test("I3: the ranking is points then topic, and a different range re-ranks; the don't-track topics follow, with no points", () => {
  const rows: TopicKindCounts[] = [cnt("idea:a", "open", 2, 2, 9), cnt("idea:b", "open", 5, 5, 1), cnt("run:c", "cite", 1, 1, 0), cnt("doc:z", "open", 40)];
  const order = (r: TopicKindCounts[], untracked: string[] = []) => rankTopics(aggregate(r, new Set(untracked))).map((a) => `${a.topic}:${a.points}`);
  assertEquals(order(rows, ["doc:z"]), ["idea:b:5", "run:c:3", "idea:a:2", "doc:z:0"]);
  // the same people and rows, another window: idea:a now leads
  const other = rows.map((r) => ({ ...r, rank_n: r.topic === "idea:a" ? 30 : r.rank_n }));
  assertEquals(order(other, ["doc:z"])[0], "idea:a:30");
  // a don't-track topic with nothing in the range is not listed either
  assertEquals(order([cnt("doc:z", "open", 0, 0, 5), cnt("idea:q", "open", 2)], ["doc:z"]), ["idea:q:2"]);
  // a topic with nothing in the range is not ranked at all
  assertEquals(order([cnt("idea:q", "open", 0, 0, 3)]), []);
});

Deno.test("I3b: drifting = tracked topics with less now than in the span before; trend words", () => {
  const aggs = aggregate([cnt("idea:a", "open", 1, 1, 8), cnt("idea:b", "open", 6, 6, 2), cnt("idea:c", "open", 0, 0, 5), cnt("idea:d", "open", 0, 0, 4)], new Set(["idea:d"]));
  assertEquals(driftingTopics(aggs).map((a) => a.topic), ["idea:a", "idea:c"]);
  assertEquals(trendOf(0, 5).direction, "quiet");
  assertEquals(trendOf(3, 0).direction, "new");
  assertEquals(trendOf(10, 4).direction, "up");
  assertEquals(trendOf(2, 8).direction, "down");
  assertEquals(trendOf(5, 5).direction, "steady");
});

Deno.test("I4: weeks are Monday starts, oldest first, ending with the week that holds the end day", () => {
  assertEquals(weekStarts(Date.parse("2026-12-09T00:00:00Z"), 3).map((m) => new Date(m).toISOString().slice(0, 10)), ["2026-11-23", "2026-11-30", "2026-12-07"]);
});

Deno.test("I5: every statement over the attention tables is for the caller's own rows (owner_sub = $1, args[0] = the subject)", async () => {
  const { db, log } = recorder({ ...on, counts: [{ topic: "idea:x", kind: "open", rank_n: 3, trend_n: 3, prior_n: 9, last_at: new Date() }], last: [{ topic: "idea:x", kind: "open", at: new Date(), days_ago: 5 }] });
  await interests(db, A, { limit: 5 });
  await heatmap(db, A, { limit: 5, weeks: 4 });
  await drifting(db, A, { limit: 5 });
  await days(db, A, {});
  await tracked(db, A);
  const sql = attentionSql(log);
  assert(sql.length >= 10);
  for (const l of sql) {
    assert(/owner_sub = \$1/.test(l.sql), "owner filter: " + l.sql);
    assertEquals(l.args[0], "user-a", l.sql);
  }
  assert(!sql.some((l) => /^(INSERT|UPDATE|DELETE)/i.test(l.sql)), "reads only");
});

Deno.test("I6: paused or off, nothing ranked is read or offered: the state, learning false, empty lists, and the counts are never selected", async () => {
  for (const prefs of [[{ state: "paused" }], [{ state: "off" }], []]) {
    const { db, log } = recorder({ prefs, state: [{ n: 50, oldest: new Date() }], counts: [{ topic: "idea:x", kind: "open", rank_n: 3, trend_n: 3, prior_n: 9, last_at: new Date() }] });
    const i = await interests(db, A, { limit: 5 });
    const h = await heatmap(db, A, { limit: 5, weeks: 4 });
    const d = await drifting(db, A, { limit: 5 });
    const dy = await days(db, A, {});
    assertEquals([i.learning, h.learning, d.learning, dy.learning], [false, false, false, false]);
    assertEquals([i.interests.length, h.rows.length, d.drifting.length, dy.days.length], [0, 0, 0, 0]);
    assertEquals(i.state, prefs[0]?.state ?? "off");
    assertEquals(log.filter((l) => /GROUP BY/.test(l.sql)).length, 0, "no aggregate over the events was run");
  }
  const { db } = recorder({ prefs: [{ state: "paused" }], state: [{ n: 50, oldest: new Date("2026-10-01T00:00:00Z") }] });
  const t = await tracked(db, A);
  assertEquals([t.state, t.learning, t.rows], ["paused", false, 50]);
});

Deno.test("I7: a bad range is refused whatever the switch says", async () => {
  const { db } = recorder({ prefs: [{ state: "paused" }] });
  await assertRejects(() => interests(db, A, { from: "2026-12-09", to: "2026-12-01", limit: 5 }), BadRequest);
  await assertRejects(() => days(db, A, { from: "x", to: "y" }), BadRequest);
});

Deno.test("I8: where you left off names only what the caller may open: ideas and documents by owner_sub = the caller, a source only if active; ids that are not ids ask nothing", async () => {
  const mine = D(1), theirs = D(2), doc = D(3);
  const { db, log } = recorder({ ideas: [{ id: mine }], docs: [{ id: doc }], sources: [] });
  const m = await resolvePlaces(db, A, [`idea:${mine}`, `idea:${theirs}`, `doc:${doc}`, "idea:not-an-id", "scope:x", `claim:${D(9)}`, `source:${D(4)}`]);
  assertEquals(m.get(`idea:${mine}`), { kind: "idea", id: mine });
  assertEquals(m.get(`idea:${theirs}`), null);
  assertEquals(m.get(`doc:${doc}`), { kind: "doc", id: doc });
  assertEquals(m.get("idea:not-an-id"), null);
  assertEquals(m.get("scope:x"), null);
  assertEquals(m.get(`claim:${D(9)}`), null);
  assertEquals(m.get(`source:${D(4)}`), null);
  const ideas = log.find((l) => /FROM public\.ideas/.test(l.sql))!;
  assert(/owner_sub = \$2/.test(ideas.sql) && ideas.args[1] === "user-a", ideas.sql);
  const docs = log.find((l) => /FROM public\.user_document_listings/.test(l.sql))!;
  assert(/owner_sub = \$2/.test(docs.sql) && docs.args[1] === "user-a", docs.sql);
  assert(!(ideas.args[0] as string[]).includes("not-an-id"));
  const src = log.find((l) => /FROM public\.sources s/.test(l.sql))!;
  assert(/source_lifecycle_state\(.*\) = 'active'/.test(src.sql), src.sql);
});

Deno.test("I9: the drifting row carries a place only from the resolver, and a topic with no resolvable place has place null (not an error)", async () => {
  const id = D(1);
  const counts = [{ topic: `idea:${id}`, kind: "open", rank_n: 1, trend_n: 1, prior_n: 8, last_at: new Date() }, { topic: `idea:${D(2)}`, kind: "open", rank_n: 0, trend_n: 0, prior_n: 12, last_at: new Date() }];
  const { db } = recorder({ ...on, counts, ideas: [{ id }], last: [{ topic: `idea:${id}`, kind: "cite", at: new Date("2026-11-02T00:00:00Z"), days_ago: 37 }] });
  const r = await drifting(db, A, { limit: 10 });
  assertEquals(r.drifting.length, 2);
  const [first, second] = r.drifting as { topic: string; place: unknown; last: unknown }[];
  assertEquals(first.topic, `idea:${D(2)}`); // the bigger fall, but not the caller's to open
  assertEquals(first.place, null);
  assertEquals(first.last, null);
  assertEquals(second.place, { kind: "idea", id });
  assertEquals((second.last as { action: string }).action, "cite");
});

Deno.test("I10: the contract carries the six operations, none an MCP tool, all user-only, no body and no user field in any request", () => {
  const noDb: Db = { query: () => Promise.reject(new Error("no db")), tx: () => Promise.reject(new Error("no db")) };
  const app = createContractApp({ db: noDb, registry: new RegistryReader(noDb), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")), chunk: () => [], mountsRoot: "/m", streamPollMs: 1000, log: () => {} });
  // deno-lint-ignore no-explicit-any
  const doc = openApiDocument(app) as any;
  const P = "/workbench/contract/attention/insights";
  for (const p of ["interests", "heatmap", "tracked", "drifting", "days", "library"]) {
    const o = doc.paths[`${P}/${p}`]?.get;
    assert(o, p);
    assert(!o["x-mcp-tool"], "never on the shared MCP surface");
    assert(!o.requestBody, "a read has no body");
    for (const q of o.parameters ?? []) assert(["from", "to", "limit", "weeks"].includes(q.name), `no user or id parameter: ${q.name}`);
    assert(USER_ONLY.test(`${P}/${p}`), p);
  }
});

Deno.test("I11: no model, no network, no text store in the insights code (static)", async () => {
  for (const f of ["./repo/insights.ts", "./logic/insights.ts", "./routes/insights.ts", "./schemas/insights.ts"]) {
    const src = (await Deno.readTextFile(new URL(f, import.meta.url))).replace(/\/\/.*$/gm, "");
    assert(!/\b(fetch|embed|chat|litellm|completion|prompt|scorer|privateEmbed)\b/i.test(src), `${f} calls no model or network`);
    assert(!/public\.attention_(events|prefs|untracked)/.test(src), `${f} does not name an attention table`);
    assert(!/\b(INSERT|UPDATE|DELETE)\b/.test(src), `${f} writes nothing`);
  }
});

Deno.test("I12: a day outside 2000-01-01..2099-12-31 is a 400 before any SQL, on every route that takes a range (the far-future 500)", async () => {
  for (const [f, t] of [["9999-12-31", "9999-12-31"], ["2099-12-31", "2100-01-01"], ["1999-12-31", "2000-01-02"], ["0001-01-01", "0001-01-02"], ["2026-12-09", "9999-12-31"], ["2026-12-09", "2026-12-08"], ["", "2026-12-08"], ["2026-12-09", ""], ["2026-12-9", "2026-12-10"], ["2026-12-09T00:00:00Z", "2026-12-10"], ["2000-01-01", "2099-12-31"]]) {
    const { db, log } = recorder(on);
    for (const fn of [() => interests(db, A, { from: f, to: t, limit: 5 }), () => heatmap(db, A, { from: f, to: t, limit: 5, weeks: 4 }), () => drifting(db, A, { from: f, to: t, limit: 5 }), () => days(db, A, { from: f, to: t })]) {
      await assertRejects(fn, BadRequest, "", `${f} ${t}`);
    }
    assertEquals(log.filter((l) => /GROUP BY/.test(l.sql)).length, 0, "no aggregate ran");
  }
  // the edges that are fine
  assertEquals(windowsFor("2000-01-01", "2000-01-01").range, { from: "2000-01-01", to: "2000-01-01" });
  assertEquals(windowsFor("2099-12-31", "2099-12-31").range, { from: "2099-12-31", to: "2099-12-31" });
});

Deno.test("I13: new_since: source/claim/idea/doc/run map to the library; scope and unknown say no mapping; anything the caller cannot open, or that is not there, says the same not_openable", async () => {
  const id = D(1);
  const { db, log } = recorder();
  const since = "2026-11-02T00:00:00.000Z";
  const none = { new_sources: null, new_claims: null, contested_claims: null, merged_claims: null, updated_sources: null, updated_sources_reason: null };
  for (const t of ["scope:x", "weird"]) assertEquals(await newSince(db, A, t, null, since), { available: false, reason: "no_library_mapping", ...none }, t);
  for (const t of [`source:${id}`, `idea:${id}`, `doc:${id}`, `run:${id}`, `source:${D(7)}`, `doc:nope`, `claim:nope`]) assertEquals(await newSince(db, A, t, null, since), { available: false, reason: "not_openable", ...none }, t);
  assertEquals((await newSince(db, A, `idea:${id}`, { kind: "idea", id }, null)).reason, "no_last_action");
  assertEquals(log.length, 0, "no SQL ran for any of those");
  const idea = await newSince(db, A, `idea:${id}`, { kind: "idea", id }, since);
  assertEquals([idea.available, idea.new_sources, idea.new_claims, idea.updated_sources, idea.updated_sources_reason], [true, 0, null, null, "not_recorded"]);
  const q = log.find((l) => /refinery_user_sources/.test(l.sql))!;
  assert(/i\.owner_sub = \$2/.test(q.sql) && q.args[1] === "user-a", q.sql);
  assertEquals((await newSince(db, A, `claim:${id}`, null, since)).reason, "not_openable", "a claim the library does not show this caller");
  const doc = await newSince(db, A, `doc:${id}`, { kind: "doc", id }, since);
  assertEquals(doc.available, true);
  const dq = log.find((l) => /outbound_links/.test(l.sql))!;
  assert(/l\.owner_sub = \$2/.test(dq.sql) && dq.args[1] === "user-a", "the document's links are read for its owner only");
  const run = await newSince(db, A, `run:${id}`, { kind: "run", id }, since);
  assertEquals(run.available, true);
});

Deno.test("I14: every new-since count goes through the claims ledger's visibility rule for the caller: claimVisibleTo on the claims, claimIdVisibleTo on contradicting and grounding edges, active sources, hidden synthesis out", async () => {
  const src = await Deno.readTextFile(new URL("./repo/library.ts", import.meta.url));
  const fn = src.slice(src.indexOf("export async function newSinceScope"));
  assert(/claimVisibleTo\("c", "\$4"\)/.test(fn), "the scope's claims are visible to the caller");
  assert(/claimIdVisibleTo\("e\.parent_claim_id", "\$4"\)/.test(fn), "an edge from another claim counts only when that claim is visible to the caller");
  assert(/notHiddenSynthesis\("c"\)/.test(fn), "a hidden synthesis's claims are out");
  assert(/source_lifecycle_state/.test(fn.replace(/\$\{ACTIVE\("s"\)\}/g, "source_lifecycle_state")) || /ACTIVE\("s"\)/.test(fn), "grounding sources are active ones");
  const { db, log } = recorder();
  await newSince(db, B, `doc:${D(1)}`, { kind: "doc", id: D(1) }, "2026-11-02T00:00:00.000Z");
  const q = log.find((l) => /WITH sc AS/.test(l.sql));
  assert(q, "the scope count ran");
  assertEquals(q!.args[3], "user-b", "for the caller");
});

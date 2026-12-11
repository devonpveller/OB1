// deno test src/contracts/insights_b_test.ts - Library > Insights, second half (rwr-ins-api-b), no database: the pairing arithmetic, the pause
// gate, the owner filter on every statement, the visibility rule on every shared count, the contract document and the static "no model, no
// network, no MCP tool" checks. The same cases over a real database as two users: insights_b_integration_test.ts.
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { createContractApp, openApiDocument } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import type { Db } from "./db.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { BadRequest } from "./logic/scope.ts";
import { connectors, INLET_WEEKS, MIN_NEW, parseSpan, rankAdjacent, shiftTotal, SHIFT, type TopicEdges, WARM, warmingPairs } from "./logic/insights_b.ts";
import { adjacent, inletsVsInterests, shifted, warming } from "./repo/insights_b.ts";
import { USER_ONLY } from "../middleware/identity.ts";
import type { Identity } from "../middleware/identity.ts";

const A: Identity = { sub: "user-a", actor: "user-a", name: "A", key: "user-a" };
const D = (n: number) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000001`;

function recorder(rows: Record<string, unknown[]> = {}) {
  const log: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ").trim();
      log.push({ sql: s, args });
      if (/FROM public\.attention_prefs/.test(s)) return Promise.resolve((rows.prefs ?? []) as T[]);
      if (/FROM public\.attention_untracked/.test(s)) return Promise.resolve((rows.untracked ?? []) as T[]);
      if (/count\(\*\)::int AS n, min\(at\)/.test(s)) return Promise.resolve((rows.state ?? [{ n: 0, oldest: null }]) as T[]);
      if (/GROUP BY topic, kind/.test(s)) return Promise.resolve((rows.counts ?? []) as T[]);
      if (/FROM public\.user_document_listings WHERE id = ANY/.test(s)) return Promise.resolve((rows.docs ?? []) as T[]);
      if (/inlet_connections_of/.test(s)) return Promise.resolve((rows.conns ?? []) as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log };
}
const on = { prefs: [{ state: "on" }] };
const edge = (source_id: string, claim_id: string, cur = true) => ({ source_id, claim_id, cur });
// a topic whose footprint is the claims its edges name, plus any extra ones
const topic = (t: string, rank: number, edges: ReturnType<typeof edge>[], extra: string[] = []): TopicEdges =>
  ({ topic: t, kind: t.split(":")[0], rank, claims: new Set([...edges.map((e) => e.claim_id), ...extra]), edges });

Deno.test("B1: a window is a whole number of days or weeks inside the limit; anything else is a 400, a missing one the default", () => {
  assertEquals(parseSpan(undefined, "days", WARM), 7);
  assertEquals(parseSpan("", "days", SHIFT), 30);
  assertEquals(parseSpan(undefined, "weeks", INLET_WEEKS), 8);
  assertEquals(parseSpan("28", "days", WARM), 28);
  assertEquals(parseSpan("1", "days", WARM), 1);
  for (const bad of ["0", "29", "-1", "1.5", "7d", "abc", "1000", "0x10", " 7"]) {
    let refused = false;
    try {
      parseSpan(bad, "days", WARM);
    } catch (e) {
      refused = e instanceof BadRequest;
    }
    assert(refused, `days=${bad} is refused`);
  }
  assertEquals(parseSpan("90", "days", SHIFT), 90);
  assertThrows(() => parseSpan("91", "days", SHIFT), BadRequest);
});

Deno.test("B2: a source connects two topics only with a new edge onto a claim that is A's alone and one that is B's alone; a shared claim connects nothing", () => {
  // A's footprint {c1, c2}, B's {c1, c9}: c1 is the claim they share
  const a = topic("doc:1", 1, [edge("s1", "c1"), edge("s2", "c1"), edge("s3", "c2"), edge("s4", "c2", false), edge("s7", "c2")]);
  const b = topic("source:2", 2, [edge("s1", "c9"), edge("s2", "c1"), edge("s3", "c9"), edge("s4", "c9", false), edge("s5", "c9")]);
  assertEquals(connectors(a, b, true), ["s3"], "s1 reaches A only through the shared claim; s2 touches only it; s5 and s7 touch one side");
  assertEquals(connectors(a, b, false), ["s4"], "the window before counts its own edges");
  // two topics with the same footprint are one topic: no source connects them
  const x = topic("doc:1", 1, [edge("s1", "c1"), edge("s1", "c2")]);
  const y = topic("doc:3", 2, [edge("s1", "c1"), edge("s1", "c2")]);
  assertEquals(connectors(x, y, true), []);
  // a footprint claim with no new edge still counts as the topic's own
  const p = topic("doc:1", 1, [edge("s1", "c1")], ["c5"]);
  const q = topic("doc:3", 2, [edge("s1", "c5")]);
  assertEquals(connectors(p, q, true), [], "s1 reaches q's claim c5, which is also p's: shared");
});

Deno.test("B3: a pair is warming up with at least MIN_NEW new sources and more than in the window before; one topic at least is a top interest", () => {
  const mk = (n: number, base = 0) => Array.from({ length: n }, (_, i) => [edge(`s${base + i}`, "ca"), edge(`s${base + i}`, "cb")]);
  const both = (n: number, cur = true, base = 0) => ({
    a: mk(n, base).map(([x]) => ({ ...x, cur })), b: mk(n, base).map(([, y]) => ({ ...y, cur })),
  });
  const w = both(MIN_NEW);
  const pairs = warmingPairs([topic("doc:a", 1, w.a), topic("doc:b", 2, w.b)]);
  assertEquals(pairs.length, 1);
  assertEquals([pairs[0].new_sources, pairs[0].prior_sources, pairs[0].a.rank, pairs[0].b.rank], [MIN_NEW, 0, 1, 2]);
  assertEquals(pairs[0].source_ids.length, MIN_NEW, "every connecting source is returned by the pure part; the route lists the first ten");
  // one source is not enough
  const one = both(MIN_NEW - 1);
  assertEquals(warmingPairs([topic("doc:a", 1, one.a), topic("doc:b", 2, one.b)]).length, 0);
  // as many before as now: steady, not warming; more before: cooling
  const prior = both(3, false, 50);
  assertEquals(warmingPairs([topic("doc:a", 1, [...w.a, ...prior.a]), topic("doc:b", 2, [...w.b, ...prior.b])]).length, 0);
  const more = both(4);
  assertEquals(warmingPairs([topic("doc:a", 1, [...more.a, ...prior.a]), topic("doc:b", 2, [...more.b, ...prior.b])]).length, 1, "4 now against 3 before warms");
  // neither in the top interests: no pair; one in the top: a pair
  assertEquals(warmingPairs([topic("doc:a", 9, w.a), topic("doc:b", 10, w.b)], 8).length, 0);
  assertEquals(warmingPairs([topic("doc:a", 8, w.a), topic("doc:b", 10, w.b)], 8).length, 1);
  // most connecting sources first, then rank, then ids; the order does not depend on the input order
  const x = both(5, true, 100), y = both(2, true, 200), z = both(3, true, 300);
  const t1 = topic("doc:1", 1, [...x.a, ...y.a, ...z.a]), t2 = topic("doc:2", 2, [...x.b]), t3 = topic("doc:3", 3, [...y.b]), t4 = topic("doc:4", 4, [...z.b]);
  const order = (l: TopicEdges[]) => warmingPairs(l).map((p) => `${p.a.topic}+${p.b.topic}:${p.new_sources}`);
  assertEquals(order([t1, t2, t3, t4]), ["doc:1+doc:2:5", "doc:1+doc:4:3", "doc:1+doc:3:2"]);
  assertEquals(order([t4, t3, t2, t1].sort((p, q) => p.rank - q.rank)), order([t1, t2, t3, t4]));
});

Deno.test("B4: next-to suggestions are ordered by how many interests they sit next to, then shared claims, then id, whatever the input order", () => {
  const rows = [
    { interest: "doc:a", source_id: "s2", shared: 1 }, { interest: "doc:b", source_id: "s2", shared: 1 }, { interest: "doc:a", source_id: "s1", shared: 5 },
    { interest: "doc:a", source_id: "s3", shared: 2 }, { interest: "doc:b", source_id: "s3", shared: 2 }, { interest: "doc:a", source_id: "s2", shared: 0 },
  ];
  const out = rankAdjacent(rows, 10);
  assertEquals(out.map((o) => [o.source_id, o.interests.length, o.shared_claims]), [["s3", 2, 4], ["s2", 2, 2], ["s1", 1, 5]]);
  assertEquals(rankAdjacent([...rows].reverse(), 10), out);
  assertEquals(rankAdjacent(rows, 1).map((o) => o.source_id), ["s3"]);
});

Deno.test("B5: a topic shifted when any of the five counts is above zero", () => {
  assertEquals(shiftTotal({ overturned_claims: 0, updated_sources: 0, removed_sources: 0, flagged_by_you: 0, below_the_bar: 0 }), 0);
  assertEquals(shiftTotal({ overturned_claims: 3, updated_sources: 1, removed_sources: 2, flagged_by_you: 1, below_the_bar: 1 }), 8);
});

Deno.test("B6: paused or off: each of the four reads answers the state alone, runs only the switch statements, and names no library, flag, inlet, document or saved row", async () => {
  for (const prefs of [[], [{ state: "off" }], [{ state: "paused" }]]) {
    const { db, log } = recorder({ prefs, counts: [{ topic: "doc:" + D(1), kind: "open", rank_n: 9, trend_n: 9, prior_n: 0, last_at: "2026-12-01T10:00:00.000Z" }] });
    const [w, s, i, n] = [await warming(db, A, { days: 7, limit: 5 }), await shifted(db, A, { days: 30, limit: 5 }), await inletsVsInterests(db, A, { weeks: 8 }), await adjacent(db, A, { limit: 5 })];
    for (const r of [w, s, i, n] as Record<string, unknown>[]) assertEquals(r.learning, false);
    assertEquals([w.pairs, s.topics, i.inlets, i.interests, n.suggestions], [[], [], [], [], []]);
    assertEquals([i.without_inlet, s.total, s.since, n.considered], [0, 0, null, 0]);
    for (const l of log) assert(/attention_prefs|attention_untracked|min\(at\)/.test(l.sql), `only the switch is read: ${l.sql}`);
  }
});

Deno.test("B7: an out-of-range window is a 400 before any SQL; no read takes a user or an id from the caller", async () => {
  const { log } = recorder(on);
  for (const bad of ["0", "99", "x"]) {
    let refused = false;
    try {
      parseSpan(bad, "days", WARM);
    } catch (e) {
      refused = e instanceof BadRequest;
    }
    assert(refused);
  }
  assertEquals(log.length, 0);
  const src = await Deno.readTextFile(new URL("./routes/insights.ts", import.meta.url));
  const added = src.slice(src.indexOf("rwr-ins-api-b: four more reads"));
  assert(!/c\.req\.param|\{id\}|sub|owner/i.test(added.replace(/the caller's own seam subject/g, "")), "no path parameter, no user or owner argument in the four routes");
});

Deno.test("B8: every statement that names a per-person table filters by the caller's subject (owner_sub = $n), in the repo and library code of this item", async () => {
  const files = ["./repo/insights_b.ts", "./repo/library.ts", "./repo/attention.ts"];
  let seen = 0;
  for (const f of files) {
    let text = await Deno.readTextFile(new URL(f, import.meta.url));
    if (f.endsWith("library.ts")) text = text.slice(text.indexOf("rwr-ins-api-b (Library"));
    if (f.endsWith("attention.ts")) text = text.slice(text.indexOf("rwr-ins-api-b): two more"));
    for (const m of text.matchAll(/`([^`]*(?:public\.(?:attention_events|user_flags|cleanup_suggestions|saved_items|user_document_listings)|inlet_connections_of)[^`]*)`/g)) {
      seen++;
      assert(/owner_sub = \$\d|connectionsOf/.test(m[1]), `${f}: a per-person table without the owner filter: ${m[1].slice(0, 120)}`);
    }
  }
  assert(seen >= 6, `the scan saw ${seen} statements`);
});

Deno.test("B9: every shared count in this item goes through the claims ledger's visibility rule for the caller", async () => {
  const src = await Deno.readTextFile(new URL("./repo/library.ts", import.meta.url));
  const mine = src.slice(src.indexOf("rwr-ins-api-b (Library"));
  assert(/claimVisibleTo\("c", own\)/.test(mine) && /notHiddenSynthesis\("c"\)/.test(mine), "the scope's claims: visible to the caller, not a hidden synthesis's");
  const edgeRules = [...mine.matchAll(/claimIdVisibleTo\("e\.parent_claim_id", "\$(\d)"\)/g)];
  assertEquals(edgeRules.length, 4, "the three reads that cross edges check the parent claim of each edge (shiftedScope twice)");
  assert((mine.match(/ACTIVE\("s"\)/g) ?? []).length >= 6, "sources are active ones (but the removed count, which asks for the opposite)");
  const { db, log } = recorder();
  const { newConnectingEdges, shiftedScope, adjacentSources } = await import("./repo/library.ts");
  const none = { sourceIds: [D(1)], claimIds: [D(2)] };
  await newConnectingEdges(db, "user-a", none, "2026-12-01T00:00:00Z", "2026-12-08T00:00:00Z", "2026-11-24T00:00:00Z");
  await shiftedScope(db, "user-a", none, "2026-11-01T00:00:00Z");
  await adjacentSources(db, "user-a", none, [], 5);
  assertEquals(log.length, 4, "edges, footprint, shifted, adjacent");
  assertEquals([log[0].args[5], log[1].args[2], log[2].args[3], log[3].args[2]], ["user-a", "user-a", "user-a", "user-a"], "the caller's subject is bound in each");
});

Deno.test("B10: no model, no network and no MCP tool in the new code; the four paths sit under the user-only attention rule", async () => {
  for (const f of ["./logic/insights_b.ts", "./repo/insights_b.ts"]) {
    const t = (await Deno.readTextFile(new URL(f, import.meta.url))).replace(/\/\/.*$/gm, "");
    assert(!/\b(fetch|embed|chat|litellm|completion|prompt|Deno\.env)\b/i.test(t), `${f} calls no model and no network`);
  }
  const noDb = recorder().db;
  const app = createContractApp({ db: noDb, registry: new RegistryReader(noDb), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")), chunk: () => [], mountsRoot: "/m", streamPollMs: 1000, log: () => {} });
  // deno-lint-ignore no-explicit-any
  const doc = openApiDocument(app) as any;
  const P = "/workbench/contract/attention/insights/";
  for (const [route, op] of [["warming", "insightsWarming"], ["shifted", "insightsShifted"], ["inlets", "insightsInlets"], ["adjacent", "insightsAdjacent"]]) {
    const o = doc.paths[P + route]?.get;
    assert(o, `${route} is in the contract`);
    assertEquals(o.operationId, op);
    assert(o.responses["200"]?.content?.["application/json"]?.example !== undefined, `${route} carries a response example (Dredd)`);
    assert(USER_ONLY.test(P + route), `${route} is user-only`);
  }
});

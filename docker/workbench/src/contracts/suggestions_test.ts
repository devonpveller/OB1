// deno test src/contracts/suggestions_test.ts - the cleanup scan (rwr-cleanup-scan), no database: every statement it sends, the one door each
// network or model call goes through, the per-owner reads. The real rows are the lab's (suggestions_integration_test.ts).
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { Db } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { ActingAsAnother, actsAsSelf, getSuggestion, listSuggestions, runScan, type ScanDeps } from "./repo/suggestions.ts";
import { GATE_LOOKUP_REASON, GateRefusal, GateUnavailable } from "../fetch-gate/client.ts";
import { scanOnce } from "./repo/suggestions.ts";
import { jobConfig, nightOf, shouldRun } from "./scan_job.ts";
import { DEAD_LINK_FAILS, parseWindow } from "./logic/suggestions.ts";
import type { Identity } from "../middleware/identity.ts";

const A: Identity = { sub: "user-a", actor: "user-a", name: "A", key: "user-a", kind: "user" };
const S1 = "11111111-1111-4111-8111-111111111111", S2 = "22222222-2222-4222-8222-222222222222", S3 = "33333333-3333-4333-8333-333333333333";
const entry = (registry: string, key: string, definition = {}) => ({ registry, key, version: 1, label: key, definition, retired_at: null, superseded_by: null });
const DEPS_KINDS = ["claim_edge", "chunk", "citing_page", "document_link", "trail_event"].map((k) => entry("dependence_kinds", k, { blocks_erase: k !== "trail_event" }));
function reader(db: Db) {
  const r = new RegistryReader(db);
  // deno-lint-ignore no-explicit-any
  (r as any).all = () => Promise.resolve(DEPS_KINDS);
  return r;
}

interface Plant {
  shared?: unknown[]; priv?: unknown[]; counts?: Record<string, Record<string, number>>; slice?: string[]; urls?: Record<string, string>; open?: unknown[];
  unembedded?: unknown[]; neighbours?: unknown[]; pairs?: unknown[]; claimRows?: unknown[];
}
function fake(p: Plant = {}) {
  const log: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ").trim().replace(/^\/\*limit:[a-z]+\*\/ ?/, ""); // rw-db-query-timeout: the leading limit tag is not part of the statement judged here
      log.push({ sql: s, args });
      const r = (x: unknown[]) => Promise.resolve(x as T[]);
      if (/count\(\*\)::int AS n FROM public\.cleanup_suggestions x/.test(s)) return r([{ n: 0 }]);
      if (/^INSERT INTO public\.cleanup_suggestions/.test(s)) return r([{ inserted: true }]);
      if (/^UPDATE public\.cleanup_suggestions/.test(s)) return r([]);
      if (/md5\(s\.content\)/.test(s)) return r(p.shared ?? []);
      if (/FROM public\.library_private_items p WHERE p\.owner_sub/.test(s)) return r(p.priv ?? []);
      if (/FROM public\.source_dependence\(s\.id\) d/.test(s)) return r((args[0] as string[]).map((id) => ({ id, counts: p.counts?.[id] ?? {} })));
      if (/kind = 'dead_link' AND state IN/.test(s)) return r(p.open ?? []);
      if (/ORDER BY md5\(s\.id::text \|\| \$1\) LIMIT/.test(s) && /s\.url ~\* '\^https\?:\/\/' AND s\.content_type NOT IN/.test(s)) return r((p.slice ?? []).map((id) => ({ id })));
      if (/SELECT s\.id::text AS id, s\.url, s\.title FROM public\.sources s WHERE s\.id = ANY/.test(s)) return r((args[0] as string[]).filter((i) => p.urls?.[i]).map((id) => ({ id, url: p.urls![id], title: "T" })));
      if (/^WITH base AS \(/.test(s)) return r(p.pairs ?? []);
      if (/FROM public\.claims c WHERE c\.id = ANY\(\$1::uuid\[\]\)/.test(s)) return r(p.claimRows ?? []);
      if (/c\.embedding IS NULL AND/.test(s)) return r(p.unembedded ?? []);
      if (/FROM \(SELECT c2\.id, c2\.embedding FROM public\.claims c2 WHERE c2\.id <> \$1::uuid/.test(s)) return r(p.neighbours ?? []);
      return r([]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log };
}
const mk = (db: Db, over: Partial<ScanDeps> = {}): ScanDeps => ({ db, registry: reader(db), gateFetch: null, privateEmbed: null, scorer: null, now: () => Date.parse("2026-03-10T03:00:00Z"), ...over });

Deno.test("T1 every statement a scan sends is a SELECT or an INSERT / UPDATE of cleanup_suggestions, never a DELETE or any other write", async () => {
  const { db, log } = fake({
    shared: [{ id: S1, title: "One", url: "https://x.org/a", hash: "h", at: "2026-01-01T00:00:00Z" }, { id: S2, title: "Two", url: "https://www.x.org/a", hash: "g", at: "2026-01-02T00:00:00Z" }],
    slice: [S3], urls: { [S3]: "https://dead.example/p" },
  });
  const gate = () => Promise.reject(new GateRefusal("error", "error: the site answered with an HTTP error status", 404));
  const emb = () => Promise.resolve([1]);
  await runScan(mk(db, { gateFetch: gate, privateEmbed: emb, scorer: { score: () => Promise.resolve({ available: true, value: 0.1, floor: 0.5, version: "v", reason: "" }) } }), A, "user-a");
  assert(log.length > 5);
  for (const { sql } of log) {
    const write = !/^(SELECT|WITH)\b/.test(sql);
    if (write) assert(/^(INSERT INTO|UPDATE) public\.cleanup_suggestions\b/.test(sql), `a write that is not the suggestions table: ${sql.slice(0, 120)}`);
    assert(!/\bDELETE\b/i.test(sql), `a DELETE: ${sql.slice(0, 120)}`);
    assert(!/\b(TRUNCATE|DROP|ALTER|CREATE)\b/i.test(sql));
  }
  const writes = log.filter((l) => /^INSERT INTO/.test(l.sql));
  assert(writes.length >= 2, "the duplicate and the watching dead link were written");
  for (const w of writes) assertEquals(w.args[0], "user-a", "every row is written with the caller's subject as its owner");
  for (const l of log.filter((x) => /^UPDATE/.test(x.sql))) assert(/WHERE owner_sub = \$1/.test(l.sql) && l.args[0] === "user-a", "an update touches only the caller's rows");
});

Deno.test("T2 a second scan never duplicates: the insert is an upsert on the partial unique index", async () => {
  const { db, log } = fake({ shared: [{ id: S1, title: "One", url: "https://x.org/a", hash: null, at: "2026-01-01T00:00:00Z" }, { id: S2, title: "Two", url: "https://x.org/a/", hash: null, at: "2026-01-02T00:00:00Z" }] });
  await runScan(mk(db), A, null);
  const ins = log.find((l) => /^INSERT INTO public\.cleanup_suggestions/.test(l.sql))!;
  assert(/ON CONFLICT \(owner_sub, kind, key\) WHERE state IN \('open', 'watching'\) DO UPDATE/.test(ins.sql));
  assertEquals(ins.args[2], `dup:${S1}`);
});

Deno.test("T3 dead links go through the injected gate and nothing else: a direct fetch fails the test", async () => {
  const realFetch = globalThis.fetch;
  const direct: string[] = [];
  globalThis.fetch = ((u: unknown) => {
    direct.push(String(u));
    return Promise.reject(new Error("a direct fetch"));
  }) as typeof fetch;
  try {
    const { db } = fake({ slice: [S3], urls: { [S3]: "https://dead.example/p" } });
    const asked: string[] = [];
    const sum = await runScan(mk(db, { gateFetch: (u) => (asked.push(u), Promise.reject(new GateRefusal("error", "error: the page could not be fetched (network)", null))) }), A, null);
    assertEquals(asked, ["https://dead.example/p"]);
    assertEquals(direct, [], "nothing was fetched directly");
    assertEquals(sum.watching, 1, "one failed check is watching, not yet a suggestion");
    assertEquals(sum.created.dead_link, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("T3 a gate that is not there skips the check by name and the scan goes on; a refusal or a withheld page is not a dead link", async () => {
  const p = { slice: [S3], urls: { [S3]: "https://x.example/p" } };
  const a = fake(p);
  const none = await runScan(mk(a.db, { gateFetch: null }), A, null);
  assert(none.skipped.includes("gate_unavailable"));
  const b = fake(p);
  const down = await runScan(mk(b.db, { gateFetch: () => Promise.reject(new GateUnavailable("down")) }), A, null);
  assert(down.skipped.includes("gate_unavailable"));
  assertEquals(down.watching, 0);
  const c = fake(p);
  const refused = await runScan(mk(c.db, { gateFetch: () => Promise.reject(new GateRefusal("refused", "refused: the URL is not an allowed target (scheme, credentials, port, internal name or non-public address)", null)) }), A, null);
  assertEquals([refused.watching, refused.created.dead_link], [0, 0]);
  const d = fake(p);
  const withheld = await runScan(mk(d.db, { gateFetch: () => Promise.reject(new GateRefusal("withheld", "withheld: intake did not label this page clean", 200)) }), A, null);
  assertEquals([withheld.watching, withheld.created.dead_link], [0, 0]);
});

Deno.test("T3 (rw-link-lookup-repair) a gate that could not look the name up gives no dead-link verdict: not watching, not created, three times over", async () => {
  const day = 24 * 3600 * 1000, t = Date.parse("2026-03-10T03:00:00Z");
  const open = [{ key: `dead:${S3}`, state: "watching", evidence: { checks: [{ at: new Date(t - 2 * day).toISOString(), reason: "x" }, { at: new Date(t - day).toISOString(), reason: "x" }] } }];
  const { db } = fake({ open, urls: { [S3]: "https://x.example/p" } });
  const sum = await runScan(mk(db, { gateFetch: () => Promise.reject(new GateRefusal("error", GATE_LOOKUP_REASON, null)) }), A, null);
  assertEquals([sum.watching, sum.created.dead_link], [0, 0], "the lookup outage is not a third failed check");
  const other = fake({ slice: [S3], urls: { [S3]: "https://x.example/p" } });
  const still = await runScan(mk(other.db, { gateFetch: () => Promise.reject(new GateRefusal("error", "error: the page could not be fetched (network)", null)) }), A, null);
  assertEquals(still.watching, 1, "a real network failure still counts");
});

Deno.test("T3 the third failed check of the week opens the suggestion; the earlier two are the stored list", async () => {
  const day = 24 * 3600 * 1000, t = Date.parse("2026-03-10T03:00:00Z");
  const open = [{ key: `dead:${S3}`, state: "watching", evidence: { checks: [{ at: new Date(t - 2 * day).toISOString(), reason: "x" }, { at: new Date(t - day).toISOString(), reason: "x" }] } }];
  const { db, log } = fake({ open, urls: { [S3]: "https://dead.example/p" } });
  const sum = await runScan(mk(db, { gateFetch: () => Promise.reject(new GateRefusal("error", "error: the site answered with an HTTP error status", 500)) }), A, null);
  assertEquals(sum.created.dead_link, 1);
  const ins = log.find((l) => /^INSERT/.test(l.sql) && l.args[1] === "dead_link")!;
  assertEquals(ins.args[3], "open");
});

Deno.test("T4 a claim with no stored vector is embedded with the workbench's OWN embedder, in memory, and its vector is never written", async () => {
  const { db, log } = fake({ unembedded: [{ id: S1, text: "a claim" }] });
  const calls: string[] = [];
  await runScan(mk(db, { privateEmbed: (t) => (calls.push(t), Promise.resolve([0.5, 0.5])) }), A, null);
  assertEquals(calls, ["a claim"]);
  assert(log.every((l) => !/UPDATE public\.claims|INSERT INTO public\.claims/.test(l.sql)), "no claim is written");
  // with no embedder of its own the scan skips by name and never falls back to another key
  const b = fake({ unembedded: [{ id: S1, text: "a claim" }] });
  const sum = await runScan(mk(b.db, { privateEmbed: null }), A, null);
  assert(sum.skipped.includes("embedding_unavailable"));
  // ScanDeps carries no shared-key embedder at all
  // deno-lint-ignore no-explicit-any
  assertEquals("embed" in (mk(b.db) as any), false);
});

Deno.test("T5 the scorer is the only judge of 'below the bar': at or over the floor proposes nothing; unavailable skips by name", async () => {
  const p = { shared: [], slice: [S3], urls: {} as Record<string, string> };
  const srcSql = /left\(s\.content, 6000\)/;
  const mkDb = (value: number | null) => {
    const f = fake(p);
    const inner = f.db.query;
    f.db.query = (<T>(sql: string, args: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ");
      if (srcSql.test(s)) return Promise.resolve([{ id: S3, url: "https://x.example/p", title: "T", content: "c".repeat(100), content_type: "web_article" }] as T[]);
      if (/length\(s\.content\) >= 80\s*ORDER BY md5/.test(s) || (/ORDER BY md5\(s\.id::text \|\| \$1\) LIMIT/.test(s) && /length\(s\.content\) >= 80/.test(s))) return Promise.resolve([{ id: S3 }] as T[]);
      return inner(sql, args);
    }) as Db["query"];
    return { ...f, value };
  };
  const under = mkDb(0.2);
  const s1 = await runScan(mk(under.db, { scorer: { score: () => Promise.resolve({ available: true, value: 0.2, floor: 0.5, version: "v1", reason: "" }) } }), A, null);
  assertEquals(s1.created.below_the_bar, 1);
  const over = mkDb(0.9);
  const s2 = await runScan(mk(over.db, { scorer: { score: () => Promise.resolve({ available: true, value: 0.5, floor: 0.5, version: "v1", reason: "" }) } }), A, null);
  assertEquals(s2.created.below_the_bar, 0);
  const off = mkDb(null);
  const s3 = await runScan(mk(off.db, { scorer: { score: () => Promise.resolve({ available: false, value: null, floor: null, version: null, reason: "x" }) } }), A, null);
  assert(s3.skipped.includes("scorer_unavailable"));
  assertEquals(s3.created.below_the_bar, 0);
});

Deno.test("T6 the reads are the caller's own: owner_sub = $1 is bound to the caller, in the list, its total, its counts and the by-id read", async () => {
  const { db, log } = fake();
  await listSuggestions(db, A, "user-a", { limit: 10 });
  await getSuggestion(db, A, "user-a", S1);
  const reads = log.filter((l) => /cleanup_suggestions x/.test(l.sql));
  assertEquals(reads.length, 4);
  for (const l of reads) {
    assert(/x\.owner_sub = \$1/.test(l.sql), l.sql.slice(0, 160));
    assertEquals(l.args[0], "user-a");
    assert(/x\.state = 'open'/.test(l.sql));
    assert(/jsonb_array_elements\(x\.subjects\)/.test(l.sql), "a subject that is gone or hidden drops the row on read");
  }
  for (const l of reads.filter((x) => !/GROUP BY/.test(x.sql) || true)) assert(/cleanup_dismissals d WHERE d\.owner_sub = \$1 AND d\.kind = 'suggestion'/.test(l.sql) || /x\.id::text = \$3/.test(l.sql));
});

Deno.test("T7 one scan per person at a time, shared by the button and the nightly job", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const first = scanOnce("p", async () => {
    await gate;
    return 1;
  });
  assertEquals(await scanOnce("p", () => Promise.resolve(2)), null);
  assertEquals(await scanOnce("q", () => Promise.resolve(3)), 3);
  release();
  assertEquals(await first, 1);
  assertEquals(await scanOnce("p", () => Promise.resolve(4)), 4);
});

Deno.test("T8 the nightly job: inert unless 'on'; runs only inside the window and once per night; a wrapping window is one night", () => {
  assertEquals(jobConfig(() => undefined).enabled, false);
  assertEquals(jobConfig((k) => (k === "WORKBENCH_CLEANUP_SCAN" ? "ON" : undefined)).enabled, true);
  assertEquals(jobConfig((k) => (k === "WORKBENCH_CLEANUP_SCAN" ? "yes" : undefined)).enabled, false);
  const w = parseWindow("02-05");
  const at = (d: number, h: number) => new Date(2026, 2, d, h, 15);
  assertEquals(shouldRun(at(10, 12), w, null), false, "daytime");
  assertEquals(shouldRun(at(10, 3), w, null), true);
  assertEquals(shouldRun(at(10, 3), w, nightOf(at(10, 3), w)), false, "already ran tonight");
  assertEquals(shouldRun(at(11, 3), w, nightOf(at(10, 3), w)), true, "the next night");
  const wrap = parseWindow("22-04");
  assertEquals(nightOf(at(10, 23), wrap), nightOf(at(11, 1), wrap), "23:15 and 01:15 are one night");
  assertEquals(shouldRun(at(11, 1), wrap, nightOf(at(10, 23), wrap)), false);
});

import { createContractApp, openApiDocument } from "./app.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { USER_ONLY } from "../middleware/identity.ts";
import { ScanResult, Suggestion, SuggestionSubject } from "./schemas/suggestions.ts";

Deno.test("T9 the contract document: three routes, kind and state are registries, nothing on the MCP surface, no user field, user-only", () => {
  const noDb: Db = { query: () => Promise.reject(new Error("no db")), tx: () => Promise.reject(new Error("no db")) };
  const app = createContractApp({
    db: noDb, registry: new RegistryReader(noDb), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")),
    chunk: () => [], mountsRoot: "/m", streamPollMs: 1000, log: () => {},
  });
  // deno-lint-ignore no-explicit-any
  const doc = openApiDocument(app) as any;
  const P = "/workbench/contract/cleanup";
  const list = doc.paths[`${P}/suggestions`].get, one = doc.paths[`${P}/suggestions/{id}`].get, scan = doc.paths[`${P}/scan`].post;
  assert(list && one && scan);
  for (const o of [list, one, scan]) assert(!o["x-mcp-tool"], "a suggestion is never on the shared MCP surface");
  assertEquals(doc.components.schemas.Suggestion.properties.kind["x-registry"], "suggestion_kinds");
  assertEquals(doc.components.schemas.Suggestion.properties.state["x-registry"], "suggestion_states");
  assert(!scan.requestBody, "Scan again takes no body: there is no field to name another person in");
  for (const k of ["owner_sub", "user", "owner"]) assert(!(k in doc.components.schemas.Suggestion.properties), `the suggestion does not carry ${k}`);
  for (const p of [`${P}/suggestions`, `${P}/suggestions/${S1}`, `${P}/scan`]) assert(USER_ONLY.test(p), p);
  assertEquals(USER_ONLY.test(`${P}/sources`), false);
  const ex = doc.paths[`${P}/suggestions`].get.responses[200].content["application/json"].example.suggestions[0];
  assert(Suggestion.safeParse(ex).success && SuggestionSubject.safeParse(ex.subjects[0]).success);
  assert(ScanResult.safeParse(doc.paths[`${P}/scan`].post.responses[200].content["application/json"].example).success);
});

Deno.test("T10 migration files: slot 802 is mounted once, the revert undoes what the forward adds, ob_workbench alone holds the table", async () => {
  let compose: string, fwd: string, rev: string, chk: string;
  try {
    const d = new URL("../../../", import.meta.url);
    compose = await Deno.readTextFile(new URL("docker-compose.yml", d));
    fwd = await Deno.readTextFile(new URL("init-cleanup-suggestions.sql", d));
    rev = await Deno.readTextFile(new URL("revert-cleanup-suggestions.sql", d));
    chk = await Deno.readTextFile(new URL("check-cleanup-suggestions.sql", d));
  } catch {
    return; // inside the image the migrations are not in the build context
  }
  assert(compose.includes("./init-cleanup-suggestions.sql:/docker-entrypoint-initdb.d/802-init-cleanup-suggestions.sql:ro"));
  assertEquals((compose.match(/\/docker-entrypoint-initdb\.d\/802-/g) ?? []).length, 1);
  assert(/revert-cleanup-suggestions\.sql/.test(compose) && /fresh-volume/.test(compose) && /psql -f BEFORE the new workbench image/.test(compose));
  assert(/CREATE TABLE IF NOT EXISTS public\.cleanup_suggestions/.test(fwd) && /DROP TABLE IF EXISTS public\.cleanup_suggestions/.test(rev));
  assert(/CREATE UNIQUE INDEX IF NOT EXISTS uq_cleanup_suggestions_live[^;]*WHERE state IN \('open', 'watching'\)/.test(fwd), "one live suggestion per owner, kind and key");
  assert(/GRANT SELECT, INSERT, UPDATE ON public\.cleanup_suggestions TO ob_workbench/.test(fwd) && !/DELETE ON public\.cleanup_suggestions/.test(fwd));
  assert(/FORCE ROW LEVEL SECURITY/.test(fwd) && /TO ob_workbench/.test(fwd));
  for (const r of ["suggestion_kinds", "suggestion_states"]) assert(fwd.includes(`('${r}',`) && rev.includes(`'${r}'`));
  assertEquals([...fwd.matchAll(/\('suggestion_kinds', '([a-z_]+)'/g)].map((m) => m[1]).sort(),
    ["below_the_bar", "dead_link", "duplicate_source", "empty_topic", "near_duplicate_claim", "orphan_source"]);
  assertEquals([...fwd.matchAll(/\('suggestion_states', '([a-z_]+)'/g)].map((m) => m[1]).sort(), ["open", "resolved", "watching"]);
  assert(!/(ALTER|CREATE (OR REPLACE )?(TRIGGER|FUNCTION|VIEW)|UPDATE|INSERT INTO) .*public\.(sources|claims|tombstones|reference_records|cleanup_dismissals)/i.test(fwd), "no other table is touched");
  assert(/cleanup suggestions check: /.test(chk));
});

// rwr-cleanup-scan attempt 2, F1: the near-duplicate dependence counts only the edges the caller may see (the knowledge door's rule, knowledge.ts claimVisibleTo on the parent)
Deno.test("T11 the near-duplicate edge count is the caller's own view: an edge whose parent claim is another person's private claim is not counted", async () => {
  const C1 = "c1000000-0000-4000-8000-000000000001", C2 = "c2000000-0000-4000-8000-000000000002";
  const { db, log } = fake({
    pairs: [{ a_id: C1, b_id: C2, dist: 0.01, shared: 1 }],
    claimRows: [{ id: C1, text: "one", is_private: false, edges: 2 }, { id: C2, text: "two", is_private: false, edges: 2 }],
  });
  await runScan(mk(db), A, "user-a");
  const q = log.find((l) => /FROM public\.claims c WHERE c\.id = ANY\(\$1::uuid\[\]\)/.test(l.sql));
  assert(q, "the claim rows were read");
  assert(/FROM public\.claim_sources e/.test(q.sql) && /research_private_report_claims/.test(q.sql) && /e\.parent_claim_id/.test(q.sql), "the edge count filters the parent claim by visibility");
  assert(/source_lifecycle_state\(es\.retraction_committed_at, es\.unlinked_at\) = 'active'/.test(q.sql), "and counts no edge to a hidden source");
  assertEquals(q.args[1], "user-a", "the visibility is bound to the caller's claim owner");
});

// rwr-cleanup-scan attempt 2, F2: acting as another person never reads, scans, lists, serves or writes that person's private material
const IMP: Identity = { sub: "user-b", actor: "admin-1", name: "B", key: "user-b", kind: "user", admin: true, impersonating: { reason: "support", since: "2026-12-06T00:00:00Z" } } as Identity;
const ONBEHALF: Identity = { sub: "user-b", actor: "svc-mcp", name: "B", key: "user-b", kind: "on-behalf" } as Identity;
Deno.test("T12 acting as another person (impersonating admin, on-behalf caller): no scan, no write, an empty list, nothing by id, and no statement at all", async () => {
  assertEquals([actsAsSelf(A), actsAsSelf(IMP), actsAsSelf(ONBEHALF), actsAsSelf({ sub: "u", key: "u" })], [true, false, false, true]);
  for (const who of [IMP, ONBEHALF]) {
    const { db, log } = fake({ priv: [{ id: S1, title: "PRIVATE", url: "https://p.example/x", hash: "h", at: "2026-01-01T00:00:00Z" }] });
    let refused: unknown = null;
    try {
      await runScan(mk(db), who, null);
    } catch (e) {
      refused = e;
    }
    assert(refused instanceof ActingAsAnother, "the scan is refused");
    assertEquals(await listSuggestions(db, who, null, { limit: 10 }), { suggestions: [], total: 0, by_kind: {} });
    assertEquals(await getSuggestion(db, who, null, S1), null);
    assertEquals(log.length, 0, `no statement was sent while acting as another person: ${log.map((l) => l.sql.slice(0, 60)).join(" | ")}`);
  }
});

Deno.test("T13 a dismissed suggestion is not served by id either (the list leaves it out; the route summary says open suggestions)", async () => {
  const { db, log } = fake();
  await getSuggestion(db, A, "user-a", S1);
  assert(/cleanup_dismissals d WHERE d\.owner_sub = \$1 AND d\.kind = 'suggestion'/.test(log[0].sql), "the by-id read leaves out the caller's dismissed suggestion");
});

// rwr-cleanup-scan-r2: the near-duplicate distance is the configured one in BOTH neighbour searches and in the evidence; the dead-link evidence takes DEAD_LINK_FAILS
const NC1 = "c1000000-0000-4000-8000-000000000001", NC2 = "c2000000-0000-4000-8000-000000000002";
async function nearDupRun(limits?: { nearDupDistance?: number }) {
  const { db, log } = fake({
    pairs: [{ a_id: NC1, b_id: NC2, dist: 0.06, shared: 1 }],
    unembedded: [{ id: NC1, text: "no vector" }], neighbours: [{ a_id: NC1, b_id: NC2, dist: 0.06, shared: 1 }],
    claimRows: [{ id: NC1, text: "one", is_private: false, edges: 1 }, { id: NC2, text: "two", is_private: false, edges: 1 }],
  });
  await runScan(mk(db, { privateEmbed: () => Promise.resolve([0.5, 0.5]), limits }), A, "user-a");
  const stored = log.find((l) => /^WITH base AS \(/.test(l.sql))!;
  const mem = log.find((l) => /FROM \(SELECT c2\.id, c2\.embedding FROM public\.claims c2 WHERE c2\.id <> \$1::uuid/.test(l.sql))!;
  const ins = log.find((l) => /^INSERT/.test(l.sql) && l.args[1] === "near_duplicate_claim")!;
  return { stored: stored.args[2], mem: mem.args[3], threshold: (JSON.parse(ins.args[8] as string) as { threshold: number }).threshold };
}
Deno.test("T13 NEAR_DUP_DISTANCE: both neighbour searches bind the configured distance and the evidence prints it; unset is 0.08", async () => {
  assertEquals(await nearDupRun(), { stored: 0.08, mem: 0.08, threshold: 0.08 });
  assertEquals(await nearDupRun({}), { stored: 0.08, mem: 0.08, threshold: 0.08 });
  assertEquals(await nearDupRun({ nearDupDistance: 0.3 }), { stored: 0.3, mem: 0.3, threshold: 0.3 });
  assertEquals(await nearDupRun({ nearDupDistance: 0.02 }), { stored: 0.02, mem: 0.02, threshold: 0.02 });
});
Deno.test("T14 the dead-link evidence says needed = DEAD_LINK_FAILS (one place), and no bare 3 is left in the evidence code", async () => {
  const day = 24 * 3600 * 1000, t = Date.parse("2026-03-10T03:00:00Z");
  const open = [{ key: `dead:${S3}`, state: "watching", evidence: { checks: [{ at: new Date(t - 2 * day).toISOString(), reason: "x" }, { at: new Date(t - day).toISOString(), reason: "x" }] } }];
  const { db, log } = fake({ open, urls: { [S3]: "https://dead.example/p" } });
  await runScan(mk(db, { gateFetch: () => Promise.reject(new GateRefusal("error", "error: the site answered with an HTTP error status", 500)) }), A, null);
  const ins = log.find((l) => /^INSERT/.test(l.sql) && l.args[1] === "dead_link")!;
  assertEquals((JSON.parse(ins.args[8] as string) as { needed: number }).needed, DEAD_LINK_FAILS);
  const src = await Deno.readTextFile(new URL("./repo/suggestions.ts", import.meta.url));
  assert(/needed: DEAD_LINK_FAILS/.test(src) && !/needed: \d/.test(src), "the evidence takes the number from DEAD_LINK_FAILS");
});

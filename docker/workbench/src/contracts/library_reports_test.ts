// deno test -A src/contracts/library_reports_test.ts - rwr-lib-reports-api without a database: the id-list rule, the one 404 and the one
// 400 (refused before any query), rule D2 for whose private report a caller may see (the value the route binds), the user-only seam rule,
// and the statements' privacy clauses pinned by text (the DB lab, library_reports_integration_test.ts, proves the behaviour).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import { type Identity, USER_ONLY } from "../middleware/identity.ts";
import type { PrivateViewConfig } from "../identity/private_view.ts";
import { IDS_REFUSED, parseLinkedIds } from "./routes/library_reports.ts";
import { CARD_SQL, CITED_UUIDS, LINKED_SQL, REPORTS_SQL, VISIBLE_REPORTS_CTE } from "./repo/library_reports.ts";

const A = "lab-lr-alice-0001";
const ID = "d9000000-0000-4000-8000-000000000001";
const user = (o: Partial<Identity> = {}): Identity => ({ sub: A, actor: A, name: "a", key: A, kind: "user", admin: false, impersonating: null, ...o });
const ON: PrivateViewConfig = { signIn: true, defaultSub: "" };
const OFF: PrivateViewConfig = { signIn: false, defaultSub: A };

type Call = { sql: string; args: unknown[] };
function rig(who: Identity | undefined, cfg: PrivateViewConfig = ON, answer: (sql: string) => unknown[] = () => []) {
  const calls: Call[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      return Promise.resolve(answer(sql) as T[]);
    },
    tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db),
  };
  const app = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("no embedder")),
    chunk: () => [], mountsRoot: "/mounts", streamPollMs: 1000, log: () => {}, privateEmbed: null, privateView: cfg,
  });
  const outer = new Hono();
  outer.use("*", async (c, next) => { if (who) c.set("identity" as never, who as never); await next(); });
  outer.route("/", app);
  const get = async (p: string) => {
    const r = await outer.request(`/workbench/contract/library${p}`);
    const headers = JSON.stringify([...r.headers.entries()].filter(([k]) => k !== "content-length").sort());
    return { status: r.status, json: await r.json(), headers, cache: r.headers.get("cache-control") };
  };
  return { calls, get };
}

Deno.test("U1 the id list: 1 to 200 distinct uuids, lower-cased; anything else is null (the one 400)", () => {
  const u = (n: number) => `d9000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  assertEquals(parseLinkedIds(`${u(1)}, ${u(2).toUpperCase()}`), [u(1), u(2)]);
  assertEquals(parseLinkedIds(Array.from({ length: 200 }, (_, i) => u(i)).join(","))?.length, 200);
  for (const bad of [undefined, "", ",,", "x", `${u(1)},x`, `${u(1)},${u(1)}`, `${u(1)},${u(1).toUpperCase()}`,
    Array.from({ length: 201 }, (_, i) => u(i)).join(","), `${u(1)}'--`, `${u(1)}\u0000`]) {
    assertEquals(parseLinkedIds(bad), null, String(bad).slice(0, 60));
  }
});

Deno.test("U2 user-only: the three report paths are, the existing library reads keep their rule", () => {
  for (const p of ["/workbench/contract/library/reports", "/workbench/contract/library/reports/linked", `/workbench/contract/library/reports/${ID}`]) {
    assert(USER_ONLY.test(p), p);
  }
  for (const p of ["/workbench/contract/library/recent", "/workbench/contract/library/joined", "/workbench/contract/library/topics",
    "/workbench/contract/library/waiting-claims", "/workbench/contract/library/joined-days", "/workbench/contract/library/reportsx"]) {
    assert(!USER_ONLY.test(p), p);
  }
});

Deno.test("U3 a malformed report id and an id the database does not answer are the SAME 404; the malformed one asks nothing", async () => {
  const r = rig(user());
  const bad = await r.get(`/reports/not-a-report`);
  assertEquals(r.calls.length, 0);
  const none = await r.get(`/reports/${ID}`);
  assert(r.calls.length > 0);
  for (const x of [bad, none]) assertEquals([x.status, x.json, x.cache], [404, { error: "not found" }, "private, no-store"]);
  assertEquals(bad.headers, none.headers);
});

Deno.test("U4 a refused id list is ONE 400 sentence naming no id, before any query", async () => {
  const r = rig(user());
  for (const q of ["", "?ids=", "?ids=x", `?ids=${ID},${ID}`, `?ids=${Array.from({ length: 201 }, () => crypto.randomUUID()).join(",")}`]) {
    const x = await r.get(`/reports/linked${q}`);
    assertEquals([x.status, x.json, x.cache], [400, { error: IDS_REFUSED }, "private, no-store"], q.slice(0, 40));
  }
  assertEquals(r.calls.length, 0);
});

Deno.test("U5 rule D2: only the person signed in as themselves is bound as a private report's owner; everyone else binds null", async () => {
  const cases: [string, Identity | undefined, PrivateViewConfig, string | null][] = [
    ["alice signed in", user(), ON, A],
    ["an admin acting as alice", user({ actor: "lab-admin", admin: true, impersonating: { reason: "x", since: "now" } }), ON, null],
    ["an on-behalf caller for alice", user({ kind: "on-behalf", actor: "service:mcp" }), ON, null],
    ["a header identity naming alice", user({ kind: "header" }), OFF, null],
    ["the default identity while sign-in is on", user({ kind: "default" }), ON, null],
    ["the default identity, sign-in off", user({ kind: "default" }), OFF, A],
  ];
  for (const [name, who, cfg, owner] of cases) {
    for (const p of [`/reports`, `/reports/${ID}`, `/reports/linked?ids=${ID}`]) {
      const r = rig(who, cfg);
      await r.get(p);
      assert(r.calls.length > 0, `${name} ${p}`);
      assertEquals(r.calls[0].args[0], owner, `${name} ${p}: the bound owner`);
    }
  }
});

Deno.test("U6 the statements: the private arm is owner-filtered (exact match), shared = every active synthesis, totals count only what is seen", () => {
  const cte = VISIBLE_REPORTS_CTE;
  assert(cte.includes("WHERE $1::text IS NOT NULL AND p.owner_sub = $1::text"), "private reports: the D2 owner only, exact");
  assert(!cte.includes("hidden_reports"), "share every report (2026-12-15): no run rule hides a finished report");
  assert(cte.includes("y.content_type = 'research_synthesis'") && cte.includes("public.source_lifecycle_state(y.retraction_committed_at, y.unlinked_at) = 'active'"));
  for (const s of [REPORTS_SQL, CARD_SQL, LINKED_SQL]) {
    assert(s.includes(cte), "every statement reads the reports through the one CTE");
    assertEquals(s.split("FROM public.research_private_reports").length - 1, 1);
  }
  assert(REPORTS_SQL.includes("(SELECT count(*) FROM rep) AS total"));
  assert(LINKED_SQL.includes("count(*) OVER (PARTITION BY l.item) AS total"));
  assert(LINKED_SQL.includes("JOIN rep r ON r.private AND r.id = pc.report_id"), "a private link counts only through a report the caller sees");
});

Deno.test("U8 fix round 1 (D1, D2): cited ids are read once per report as lower-cased uuids; a source is found by its key; no text comparison", () => {
  assert(CITED_UUIDS("r").includes("lower(x)::uuid"));
  assert(CITED_UUIDS("r").includes("CASE WHEN x ~*"), "a non-uuid element is NULL before any cast");
  for (const s of [REPORTS_SQL, CARD_SQL, LINKED_SQL]) {
    assert(!/s\.id::text/.test(s), "no source id compared as text (it defeats sources_pkey)");
    assert(!s.includes("? s.id"), "no per-source jsonb probe of every report");
  }
  assert(REPORTS_SQL.includes("JOIN public.sources s ON s.id = ci.sid"));
  assert(LINKED_SQL.includes("CROSS JOIN LATERAL") && LINKED_SQL.includes("JOIN cites ct ON ct.sid = s.id"));
});

Deno.test("U7 the side card names a run only when it is the caller's own (ownRun); a shared report's question is then null", async () => {
  const card = { id: ID, private: false, title: "T", day: "2026-12-01", question: null, idea_id: null, sources: 1, claims: 0, total: 1, roots: ["d9000000-0000-4000-8000-0000000000f1"], own_idea: false };
  const r = rig(user(), ON, (sql) => (sql.includes("WHERE r.id = $2::uuid") ? [card] : []));
  const x = await r.get(`/reports/${ID}`);
  assertEquals(x.status, 200);
  assertEquals([x.json.run_id, x.json.question, x.json.started_from], [null, null, null]);
  assert(r.calls.some((c) => c.args[2] === "d9000000-0000-4000-8000-0000000000f1"), "the run was checked as the caller's (ownRun)");
});

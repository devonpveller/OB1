// deno test src/contracts/library_reports_volume_test.ts - rwr-lib-reports-api fix round 1 (D1-D3): the three reports reads at a LIVE-LIKE
// volume (contract-test/library-reports-seed.sql; run by run-library-reports-lab.ps1 -Volume). SKIPPED unless CONTRACT_TEST_DB_HOST and
// LRV_SEEDED=1 are set. The routes run in-process as the app role (ob_workbench); nothing is planted by this file.
//
// V1 times each read at the route: one cold call, then 5 warm calls (the median), and pins them well under the workbench's 8 s statement
//    timeout: cold < LRV_COLD_MS (default 4000), warm median < LRV_WARM_MS (default 1500). Reads: the node list at 100 and at 200, "Cited by"
//    for 5 and for 200 of the most-cited sources, a side card; as a person with no private report and as the owner of 25.
// V2 prints EXPLAIN (ANALYZE, BUFFERS) of the node list and of "Cited by" (200 ids) and asserts the plan shape the fix depends on: no
//    sequential scan of public.sources inside a node that ran more than once (the per-report scan of D1 / D2).
// The same file runs against the BASE tree (the -VolumeBaseRef mount, before fix round 1) to show the failure; it adapts to that tree's
// statement signature (functions of adminSees and four parameters) so the base and the fix are measured with the SAME test.
import { assert } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { Hono } from "hono";
import { type Db, poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { createContractApp } from "./app.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { chunkText } from "../util/chunk.ts";
import type { Identity } from "../middleware/identity.ts";
// deno-lint-ignore no-explicit-any
const repo: any = await import("./repo/library_reports.ts");

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !HOST || Deno.env.get("LRV_SEEDED") !== "1";
const COLD = Number(Deno.env.get("LRV_COLD_MS") ?? 4000);
const WARM = Number(Deno.env.get("LRV_WARM_MS") ?? 1500);
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: 5432, database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 4, true)
  : null;
const db: Db | null = pool ? poolDb(pool) : null;
const app = db
  ? createContractApp({
    db, registry: new RegistryReader(db, 0), scorer: unavailableScorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
    embed: () => Promise.resolve([]), streamPollMs: 20, log: () => {}, privateView: { signIn: true, defaultSub: "" },
  })
  : null;
const user = (sub: string): Identity => ({ sub, actor: sub, name: sub, key: sub, kind: "user", admin: false, impersonating: null });
let current = user("lab-vol-reader");
const front = app ? new Hono() : null;
if (front) {
  front.use("*", async (c, next) => { c.set("identity" as never, current as never); await next(); });
  front.route("/", app!);
}
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });
async function timed(path: string): Promise<{ ms: number; status: number }> {
  const t0 = performance.now();
  const r = await front!.request("/workbench/contract/library" + path);
  await r.arrayBuffer();
  return { ms: Math.round(performance.now() - t0), status: r.status };
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
let hot: string[] = [];
let synth = "";
async function ids() {
  if (hot.length) return;
  hot = (await db!.query<{ id: string }>(
    `SELECT x.sid AS id FROM (SELECT jsonb_array_elements_text(metadata -> 'source_ids') AS sid FROM public.sources
       WHERE content_type = 'research_synthesis' AND title LIKE 'vol report %') x
      GROUP BY x.sid ORDER BY count(*) DESC, x.sid LIMIT 200`,
  )).map((r) => r.id);
  synth = (await db!.query<{ id: string }>(`SELECT id::text AS id FROM public.sources WHERE title = 'vol report 1'`))[0].id;
}

t("V1 at live-like volume every reports read answers well inside the 8 s timeout (cold and warm), for a reader and for an owner of 25 private reports", async () => {
  await ids();
  assert(hot.length === 200, `200 cited sources to ask about (got ${hot.length})`);
  const reads = [`/reports?limit=100`, `/reports?limit=200`, `/reports/linked?ids=${hot.slice(0, 5).join(",")}`,
    `/reports/linked?ids=${hot.join(",")}`, `/reports/${synth}`];
  const bad: string[] = [];
  for (const who of ["lab-vol-reader", "lab-vol-owner"]) {
    current = user(who);
    for (const p of reads) {
      const cold = await timed(p);
      const warm: number[] = [];
      for (let i = 0; i < 5; i++) warm.push((await timed(p)).ms);
      const name = `${who} ${p.slice(0, 40)}${p.length > 40 ? "..." : ""}`;
      console.log(`[time] ${name}: status ${cold.status}, cold ${cold.ms} ms, warm median ${median(warm)} ms (${warm.join(", ")})`);
      if (cold.status !== 200) bad.push(`${name}: status ${cold.status}`);
      if (cold.ms >= COLD) bad.push(`${name}: cold ${cold.ms} ms >= ${COLD}`);
      if (median(warm) >= WARM) bad.push(`${name}: warm median ${median(warm)} ms >= ${WARM}`);
    }
  }
  assert(bad.length === 0, bad.join("; "));
});

// a plan node that scans public.sources sequentially and ran more than once (inside a per-row subplan / nested loop)
const perRowSourceScan = (plan: string) =>
  plan.split("\n").filter((l) => /Seq Scan on sources/.test(l) && /loops=(\d+)/.test(l) && Number(/loops=(\d+)/.exec(l)![1]) > 1);

t("V2 the plans: no sequential scan of public.sources that runs once per report (EXPLAIN ANALYZE, BUFFERS printed)", async () => {
  await ids();
  const fresh = typeof repo.REPORTS_SQL === "string";
  const nodesSql: string = fresh ? repo.REPORTS_SQL : repo.REPORTS_SQL(false);
  const linkedSql: string = fresh ? repo.LINKED_SQL : repo.LINKED_SQL(false);
  const nodesArgs = fresh ? [null, 100] : ["lab-vol-reader", "lab-vol-reader", null, 100];
  const linkedArgs = fresh ? [null, hot, 20] : ["lab-vol-reader", "lab-vol-reader", null, hot, 20];
  const bad: string[] = [];
  for (const [name, sql, args] of [["node list (limit 100)", nodesSql, nodesArgs], ["cited by (200 ids)", linkedSql, linkedArgs]] as const) {
    const rows = await db!.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, args as unknown[]);
    const plan = rows.map((r) => r["QUERY PLAN"]).join("\n");
    console.log(`[plan] ${name}\n${plan}\n[/plan]`);
    const hit = perRowSourceScan(plan);
    if (hit.length) bad.push(`${name}: ${hit.map((l) => l.trim()).join(" | ")}`);
  }
  assert(bad.length === 0, `a per-row sequential scan of sources: ${bad.join("; ")}`);
});

t("V99 close", async () => {
  await pool?.end();
});

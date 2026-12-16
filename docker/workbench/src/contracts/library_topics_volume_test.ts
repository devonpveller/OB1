// deno test src/contracts/library_topics_volume_test.ts - rw-discover-topics-speed: GET contract/library/topics at LIVE-LIKE size,
// timed at the route over real HTTP (Deno.serve on 127.0.0.1 inside the lab container), with EXPLAIN (ANALYZE, BUFFERS) as the app role.
//
// SKIPPED unless CONTRACT_TEST_DB_HOST and TOPICS_VOLUME=1 are set. Only contract-test/run-library-topics-volume-lab.ps1 runs it, against
// a disposable database it seeded with contract-test/library-topics-seed.sql (60k entity pages, 14k source pages, ...). Never point it
// at a live database: the staleness step hides one source and restores it.
//   TOPICS_VOLUME_MODE=base  the base tree (OB1 4e983b8d) is mounted: 3 timed reads at the route, EXPLAIN of the base statement; RED when
//                            its PLAN shows the live failure's shape (fix round 2: a host-independent red, tester attempt 2 - the timed
//                            "2 of 3 over 8 s" rule went green on an idle host): the UNION sort spills to disk (external merge) AND the
//                            lifecycle SubPlans run once per (leaf, topic) pair (a sources_pkey probe looping over PER_PAIR_LOOPS times)
//   TOPICS_VOLUME_MODE=fix   this tree: the first route call (on a cache the step before warmed), 5 warm, 20 in a row + 5 in parallel
//                            (pg_stat_statements counts the statement), the same answer as the base statement at volume, EXPLAIN of the
//                            new statement, staleness at volume
//   TOPICS_VOLUME_MODE=cold  the runner has just RESTARTED the lab postgres (empty shared_buffers); TOPICS_COLD_SCENARIO boot | running
//                            (below): one timed route call over HTTP (tester attempt 1: 3.6-4.1 s on a cold database)
// Every measured line starts with "VOL " so the runner's evidence file carries it.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { Hono } from "hono";
import { poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { createContractApp } from "./app.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { chunkText } from "../util/chunk.ts";
import { identitySeam, seamDeps } from "../middleware/identity.ts";
import { LEAF_ID, LEAF_RX, LIFECYCLE_OF } from "./repo/knowledge.ts";

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const MODE = Deno.env.get("TOPICS_VOLUME_MODE") ?? "fix";
const ignore = !HOST || Deno.env.get("TOPICS_VOLUME") !== "1";
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: 5432, database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 8, true)
  : null;
const db = pool ? poolDb(pool) : null;
const sql = <T = Record<string, unknown>>(text: string, args: unknown[] = []) => db!.query<T>(text, args);
const say = (m: string) => console.log(`VOL ${m}`);

// the base statement, as OB1 4e983b8d repo/library.ts topics() wrote it (the same helpers; this tree does not change them)
const BASE_SQL = `WITH links AS (
         SELECT s.slug AS leaf, l.target AS topic
           FROM public.wiki_pages s CROSS JOIN LATERAL jsonb_array_elements_text(s.links) AS l(target)
          WHERE s.page_class = 'source'
         UNION
         SELECT l.target AS leaf, e.slug AS topic
           FROM public.wiki_pages e CROSS JOIN LATERAL jsonb_array_elements_text(e.links) AS l(target)
          WHERE e.page_class IN ('entity', 'notebook') AND l.target ~ ${LEAF_RX}
       ), per AS (
         SELECT k.topic, ${LIFECYCLE_OF(LEAF_ID("k.leaf"))} AS lc
           FROM links k
          WHERE k.leaf ~ ${LEAF_RX}
       ), grouped AS (
         SELECT p.topic, count(*) FILTER (WHERE p.lc = 'active') AS sources, count(*) FILTER (WHERE p.lc IS DISTINCT FROM 'active') AS not_active
           FROM per p GROUP BY p.topic
          HAVING count(*) FILTER (WHERE p.lc = 'active') > 0
       )
       SELECT w.slug, w.title, w.page_class, g.sources, g.not_active, count(*) OVER () AS total
         FROM grouped g JOIN public.wiki_pages w ON w.slug = g.topic AND w.page_class IN ('entity', 'notebook')
        ORDER BY g.sources DESC, w.slug ASC
        LIMIT $1`;

function serve(maxAgeMs?: number, warm = false) {
  const app = createContractApp({
    db: db!, registry: new RegistryReader(db!, 0), scorer: unavailableScorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
    embed: () => Promise.resolve(Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))), streamPollMs: 20, log: (m: string) => say(`log: ${m}`),
    ...(maxAgeMs ? { topicsMaxAgeMs: maxAgeMs } : {}),
    ...(warm ? { topicsWarm: true } : {}),
  } as Parameters<typeof createContractApp>[0]);
  const front = new Hono();
  const env = (k: string) => ({ WORKSPACE_IDENTITY_HEADER: "X-Test-Sub" } as Record<string, string>)[k];
  front.use("*", identitySeam(seamDeps(null, env)));
  front.route("/", app);
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, front.fetch);
  const base = `http://127.0.0.1:${(srv.addr as Deno.NetAddr).port}/workbench/contract/library/topics`;
  return {
    srv,
    async get(q: string, as = "alice") {
      const t0 = performance.now();
      const r = await fetch(base + q, { headers: { "X-Test-Sub": as } });
      const body = await r.json() as Record<string, any>;
      return { status: r.status, json: body, ms: Math.round(performance.now() - t0) };
    },
  };
}
// EXPLAIN (ANALYZE, BUFFERS) as the connecting role (the app role), with a generous per-statement timeout so the base plan completes
async function explain(text: string, limit: number, local: string[] = []) {
  return await db!.tx(async (t) => {
    await t.query(`SET LOCAL statement_timeout = 180000`);
    for (const q of local) await t.query(q);
    const rows = await t.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${text}`, [limit]);
    return rows.map((r) => r["QUERY PLAN"]).join("\n");
  });
}
async function rowsOf(text: string, limit: number) {
  return await db!.tx(async (t) => {
    await t.query(`SET LOCAL statement_timeout = 180000`);
    return (await t.query<Record<string, unknown>>(text, [limit])).map((r) => ({
      slug: r.slug, title: r.title, page_class: r.page_class, sources: Number(r.sources), not_active: Number(r.not_active), total: Number(r.total),
    }));
  });
}
async function statementCalls(prefix: string) {
  const r = await sql<{ n: number | bigint }>(`SELECT coalesce(sum(calls), 0) AS n FROM pg_stat_statements WHERE query LIKE $1`, [`${prefix}%`]);
  return Number(r[0].n);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// the plan's shape: a sort or hash that went to disk, and the largest loop count of a sources_pkey probe (the lifecycle read). At the
// seed's size the pairs are ~126k and the distinct leaves ~17.5k, so a probe looping 50,000+ times is a per-PAIR probe.
const PER_PAIR_LOOPS = 50_000;
function planShape(plan: string) {
  const lines = plan.split(/\r?\n/);
  let probeLoops = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!/Index (Only )?Scan using sources_pkey/.test(lines[i])) continue;
    const m = /loops=(\d+)/.exec(lines[i]);
    if (m) probeLoops = Math.max(probeLoops, Number(m[1]));
  }
  return { spill: /external merge|Disk:|Disk Usage: [1-9]/i.test(plan), probeLoops, subplans: (plan.match(/SubPlan/g) ?? []).length };
}

Deno.test({ name: `topics at live-like volume (${MODE})`, ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const who = await sql<{ u: string; wm: string; v: string }>(`SELECT current_user AS u, current_setting('work_mem') AS wm, version() AS v`);
  say(`as ${who[0].u}; work_mem ${who[0].wm}; ${who[0].v.split(" on ")[0]}`);
  const counts = await sql<{ page_class: string; n: number | bigint }>(`SELECT page_class, count(*) AS n FROM public.wiki_pages GROUP BY 1 ORDER BY 1`);
  say(`wiki_pages: ${counts.map((c) => `${c.page_class} ${Number(c.n)}`).join(", ")}`);
  try {
    if (MODE === "base") {
      const s = serve();
      try {
        const runs: { status: number; ms: number }[] = [];
        for (let i = 1; i <= 3; i++) {
          const r = await s.get("?limit=120");
          runs.push({ status: r.status, ms: r.ms });
          say(`base route run ${i}: HTTP ${r.status} in ${r.ms} ms${r.status === 200 ? ` (${r.json.topics.length} topics of ${r.json.total})` : ` body ${JSON.stringify(r.json)}`}`);
        }
        const plan = await explain(BASE_SQL, 120);
        say(`EXPLAIN (ANALYZE, BUFFERS) base statement, LIMIT 120, as ${who[0].u}:\n${plan}`);
        const over = runs.filter((r) => r.status !== 200 || r.ms > 8000).length;
        say(`base: ${over} of 3 runs over 8 s or cut by the route's 8 s statement_timeout (reported; the red is the plan's shape, below)`);
        const shape = planShape(plan);
        say(`base plan: external merge ${shape.spill ? "PRESENT" : "absent"}; largest sources_pkey probe loops ${shape.probeLoops} (per pair when >= ${PER_PAIR_LOOPS}); SubPlans ${shape.subplans}`);
        assert(shape.spill && shape.probeLoops >= PER_PAIR_LOOPS, "the base plan does not show the live failure's shape (a spilling UNION sort and per-pair lifecycle probes)");
      } finally {
        await s.srv.shutdown();
      }
      return;
    }

    if (MODE === "cold") {
      // the runner has just restarted the lab postgres. TOPICS_COLD_SCENARIO:
      //   boot     the workbench starts now (as src/app.ts builds it: 5-minute list, kept warm) and the FIRST request comes at once: it
      //            joins the start-up refresh, which runs on the cold database. Bound: the anchor's 4 s.
      //   running  the workbench starts now and the first request comes 10 s later (a person opening Discover): the list is already warm.
      //            Bound: TOPICS_COLD_BOUND_MS (2.5 s, the coordinator's target). On a tree with no warm list this is the cold statement.
      const scenario = Deno.env.get("TOPICS_COLD_SCENARIO") ?? "boot";
      const bound = scenario === "boot" ? 4000 : Number(Deno.env.get("TOPICS_COLD_BOUND_MS") ?? 2500);
      const s = serve(300_000, true);
      try {
        if (scenario !== "boot") await sleep(10_000);
        const r = await s.get("?limit=120");
        say(`cold (${scenario}): first route call after a postgres restart${scenario === "boot" ? ", at workbench start" : ", 10 s after workbench start"}: HTTP ${r.status} in ${r.ms} ms, ${r.json.topics?.length} topics of ${r.json.total} (bound ${bound} ms)`);
        assertEquals(r.status, 200);
        assertEquals(r.json.topics.length, 120);
        assert(r.ms < bound, `cold (${scenario}) first call ${r.ms} ms, bound ${bound} ms`);
        if (scenario === "boot") {
          const lib = await import("./repo/library.ts") as Record<string, unknown>;
          if (typeof lib.TOPICS_SQL === "string") {
            const plan = await explain(lib.TOPICS_SQL, 300, (lib.TOPICS_LOCAL as string[]) ?? []);
            say(`EXPLAIN (ANALYZE, BUFFERS) of the refresh right after the cold first call (as the route runs it):
${plan}`);
          }
        }
      } finally {
        await s.srv.shutdown();
      }
      return;
    }

    const lib = await import("./repo/library.ts") as Record<string, unknown>;
    const TOPICS_SQL = lib.TOPICS_SQL as string;
    assert(typeof TOPICS_SQL === "string", "this tree exports TOPICS_SQL");
    const prefix = TOPICS_SQL.split("(")[0]; // the statement's first words, e.g. "WITH pg AS MATERIALIZED "

    // 1. the uncached new statement, three times at the SQL WITHOUT the per-call work_mem (the server's own), then three times through
    //    topics() (with it, as a refresh runs): the bound must not depend on the per-call setting
    for (let i = 1; i <= 3; i++) {
      const t0 = performance.now();
      await rowsOf(TOPICS_SQL, 300);
      say(`new statement, the server's own settings (no per-call setting), LIMIT 300, run ${i}: ${Math.round(performance.now() - t0)} ms`);
    }
    const topicsFn = lib.topics as (d: typeof db, n: number) => Promise<unknown>;
    for (let i = 1; i <= 3; i++) {
      const t0 = performance.now();
      await topicsFn(db, 300);
      say(`topics() (a refresh as the route runs it, ${(lib.TOPICS_LOCAL as string[]).join("; ")}), LIMIT 300, run ${i}: ${Math.round(performance.now() - t0)} ms`);
    }

    // 2. at the route over HTTP, the shared list as the workbench runs it (60 s bound)
    const s = serve(300_000, true); // as src/app.ts builds it: 5-minute list, kept warm from start
    try {
      const before = await statementCalls(prefix);
      const cold = await s.get("?limit=120");
      say(`route first call at workbench start (joins the start-up refresh; NOT a cold database: step 1 just ran the statement six times, see TOPICS_VOLUME_MODE=cold): HTTP ${cold.status} in ${cold.ms} ms, ${cold.json.topics?.length} topics of ${cold.json.total}`);
      assertEquals(cold.status, 200);
      assertEquals(cold.json.topics.length, 120);
      assert(cold.ms < 4000, `cold ${cold.ms} ms`);
      const warm: number[] = [];
      for (let i = 0; i < 5; i++) {
        const r = await s.get("?limit=120", i % 2 ? "bob" : "alice");
        assertEquals(r.status, 200);
        assertEquals(r.json, cold.json);
        warm.push(r.ms);
      }
      say(`route warm x5: ${warm.join(", ")} ms`);
      assert(warm.every((m) => m < 2000));
      const seq: number[] = [];
      for (let i = 0; i < 20; i++) seq.push((await s.get("?limit=120")).ms);
      const par = await Promise.all([1, 2, 3, 4, 5].map(() => s.get("?limit=120", "bob")));
      say(`route 20 in a row: max ${Math.max(...seq)} ms; 5 in parallel: ${par.map((p) => `${p.status}/${p.ms}ms`).join(", ")}`);
      assert(par.every((p) => p.status === 200 && p.ms < 2000));
      const after = await statementCalls(prefix);
      say(`pg_stat_statements: the topics statement ran ${after - before} time(s) for 1 cold + 5 warm + 20 in a row + 5 in parallel opens`);
      assertEquals(after - before, 1);

      // 3. the same answer as the base statement, row for row, at volume (LIMIT 300 and the route's LIMIT 120)
      const t0 = performance.now();
      const baseRows = await rowsOf(BASE_SQL, 300);
      const baseMs = Math.round(performance.now() - t0);
      say(`base statement without the route's timeout (for the comparison): ${baseMs} ms`);
      const t1 = performance.now();
      await topicsFn(db, 300);
      const newMs = Math.round(performance.now() - t1);
      say(`ratio on this host, same moment: base statement ${baseMs} ms / topics() ${newMs} ms = ${(baseMs / Math.max(1, newMs)).toFixed(1)}x (reported, not a check)`);
      const newRows = await rowsOf(TOPICS_SQL, 300);
      assertEquals(newRows, baseRows);
      const viaRoute = cold.json.topics as Record<string, unknown>[];
      assertEquals(viaRoute.map((x) => [x.slug, x.sources, x.not_active]), baseRows.slice(0, 120).map((x) => [x.slug, x.sources, x.not_active]));
      assertEquals(cold.json.total, baseRows[0].total);
      say(`same answer: base and new statement equal row for row at LIMIT 300 (total ${baseRows[0].total}); the route's 120 equal the base's first 120`);

      // 4. EXPLAIN (ANALYZE, BUFFERS) of the new statement as the app role
      const bare = await explain(TOPICS_SQL, 300);
      say(`EXPLAIN (ANALYZE, BUFFERS) new statement, LIMIT 300, as ${who[0].u}, the server's own settings (no per-call setting):\n${bare}`);
      say(`new plan, server settings: external merge ${/external merge/i.test(bare) ? "PRESENT" : "absent"}; Disk spill ${/Disk:|Disk Usage: [1-9]|temp written/i.test(bare) ? "PRESENT" : "absent"}; SubPlans ${(bare.match(/SubPlan/g) ?? []).length}`);
      const plan = await explain(TOPICS_SQL, 300, lib.TOPICS_LOCAL as string[]);
      say(`EXPLAIN (ANALYZE, BUFFERS) new statement, LIMIT 300, as ${who[0].u}, with ${(lib.TOPICS_LOCAL as string[]).join("; ")} (as topics() runs it):\n${plan}`);
      say(`new plan as the route runs it: external merge ${/external merge/i.test(plan) ? "PRESENT" : "absent"}; Disk spill ${/Disk:|Disk Usage: [1-9]|temp written/i.test(plan) ? "PRESENT" : "absent"}; SubPlans ${(plan.match(/SubPlan/g) ?? []).length}`);
      assert(!/external merge|Disk:|Disk Usage: [1-9]/i.test(plan), "the read as the route runs it does not spill to disk");
      const shape = planShape(plan);
      say(`new plan shape: largest sources_pkey probe loops ${shape.probeLoops} (once per distinct leaf; per pair would be >= ${PER_PAIR_LOOPS})`);
      assert(shape.probeLoops > 0 && shape.probeLoops < PER_PAIR_LOOPS, "the new read probes the lifecycle per pair");
    } finally {
      await s.srv.shutdown();
    }

    // 5. staleness at volume, bound 12 s (so a cold refresh of ~3 s ends well inside the first half): a hidden source moves to not_active within the bound and not before the rule says;
    //    reads during the background refresh are answered at once from the current list, never empty
    const STB = 12_000;
    const st = serve(STB);
    try {
      const primeAt = performance.now();
      const first = await st.get("?limit=120");
      const top = first.json.topics[0] as { slug: string; sources: number; not_active: number };
      const leaf = (await sql<{ id: string }>(
        `SELECT x.id FROM (
           SELECT substr(l.target, 16) AS id FROM public.wiki_pages e CROSS JOIN LATERAL jsonb_array_elements_text(e.links) l(target)
            WHERE e.slug = $1 AND l.target ~ ${LEAF_RX}
           UNION
           SELECT substr(p.slug, 16) FROM public.wiki_pages p WHERE p.page_class = 'source' AND p.slug ~ ${LEAF_RX} AND p.links @> jsonb_build_array($1::text)
         ) x JOIN public.sources s ON s.id::text = x.id
         WHERE s.retraction_committed_at IS NULL ORDER BY x.id LIMIT 1`, [top.slug]))[0]?.id;
      assert(leaf, "the top topic has an active leaf the topic page links");
      // the leaf may also be linked from other pages; only this topic's counts are read below
      await sql(`UPDATE public.sources SET retraction_committed_at = now() WHERE id = $1::uuid`, [leaf]);
      const changedAt = performance.now();
      try {
        const early = await st.get("?limit=300");
        const e = (early.json.topics as typeof top[]).find((x) => x.slug === top.slug)!;
        const earlyAt = Math.round(performance.now() - primeAt);
        say(`staleness: read ${earlyAt} ms after the refresh started (half the bound is ${STB / 2}): ${top.slug} sources ${e.sources} (was ${top.sources}) - the list is not refreshed before half the bound`);
        assert(earlyAt < STB / 2, "the early read ran before half the bound");
        assertEquals(e.sources, top.sources);
        await sleep(Math.max(0, STB / 2 - (performance.now() - primeAt)) + 50);
        const during = await Promise.all([1, 2, 3, 4, 5].map(() => st.get("?limit=120")));
        say(`staleness: 5 reads at half the bound (a background refresh starts): ${during.map((d) => `${d.status}/${d.ms}ms/${d.json.topics?.length}`).join(", ")}`);
        assert(during.every((d) => d.status === 200 && d.ms < 2000 && d.json.topics.length === 120));
        await sleep(Math.max(0, STB - (performance.now() - changedAt)) + 50);
        const late = await st.get("?limit=300");
        const l = (late.json.topics as typeof top[]).find((x) => x.slug === top.slug);
        say(`staleness: read ${Math.round(performance.now() - changedAt)} ms after the change (bound ${STB}): ${top.slug} sources ${l?.sources}, not_active ${l?.not_active}`);
        assert(l && l.sources === top.sources - 1 && l.not_active === top.not_active + 1, "caught up within the bound");
      } finally {
        await sql(`UPDATE public.sources SET retraction_committed_at = NULL WHERE id = $1::uuid`, [leaf]);
      }
    } finally {
      await st.srv.shutdown();
    }
  } finally {
    await pool!.end();
  }
} });

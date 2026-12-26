// leads-one-source-lab.ts (rw-leads-one-source): runs the REAL leads() of one or two source trees against a disposable database
// seeded by leads-one-source-seed.sql. Never a live database.
//
//   deno run --allow-env --allow-net --allow-read --config <tree>/deno.json leads-one-source-lab.ts time    <src dir> [limit_ms]
//   deno run ... leads-one-source-lab.ts explain <src dir> <out file> [case ...]
//   deno run ... leads-one-source-lab.ts compare <old src dir> <new src dir>
//
// env: DB_HOST, DB_PASSWORD (user postgres), DB_NAME (default openbrain).
//   time    : each case of the anchor (as CALLER, default user-a, who owns most runs) under the code's own 3 s limit (and jit off, as the pool starts); exit 1 when one fails or takes 1 s
//   explain : EXPLAIN (ANALYZE, BUFFERS) of the very statement leads() sends, per case (EXPLAIN_LIMIT_MS, default 180 s)
//   calls   : how many times the job rule's function is asked (no source id, 100 leads): at most 1,000 of the seed's 2,600 jobs x 2
//   compare : old against new for every source met x caller x limit x hidden view, the whole answer as JSON, order included
import { Client } from "postgres";

type Db = { query<T>(sql: string, args?: unknown[]): Promise<T[]>; tx<T>(fn: (db: Db) => Promise<T>): Promise<T> };

const client = new Client({
  hostname: Deno.env.get("DB_HOST")!, port: 5432, database: Deno.env.get("DB_NAME") ?? "openbrain", user: "postgres", password: Deno.env.get("DB_PASSWORD")!,
  tls: { enabled: false }, options: { jit: "off" },
});
await client.connect();
const run = async <T>(sql: string, args: unknown[] = []) => (await client.queryObject<T>(sql, args)).rows;

// `explain`: when set, the leads statement is run as EXPLAIN (ANALYZE, BUFFERS) and its plan pushed there
function database(explain?: string[], noLimit = false): Db {
  const inner: Db = {
    query: async <T>(sql: string, args: unknown[] = []) => {
      if (noLimit && sql.startsWith("SET LOCAL statement_timeout")) return [] as T[];
      if (explain && /^\s*WITH scope AS/.test(sql)) {
        const plan = async (how: string) => (await run<Record<string, string>>(`${how} ${sql}`, args)).map((r) => r["QUERY PLAN"]).join("\n");
        // EXPLAIN ANALYZE under EXPLAIN_LIMIT_MS; a statement that does not end in it is recorded with its plan alone
        await run(`SAVEPOINT p; SET LOCAL statement_timeout = ${Number(Deno.env.get("EXPLAIN_LIMIT_MS") ?? 180000)}`);
        try {
          explain.push(await plan("EXPLAIN (ANALYZE, BUFFERS)"));
        } catch (e) {
          await run("ROLLBACK TO p");
          explain.push(`NOT FINISHED: ${(e as Error).message}\n${await plan("EXPLAIN")}`);
        }
        return [] as T[];
      }
      return await run<T>(sql, args);
    },
    tx: (fn) => fn(inner),
  };
  return {
    query: inner.query,
    tx: async (fn) => {
      await run("BEGIN");
      try {
        const r = await fn(inner);
        await run("COMMIT");
        return r;
      } catch (e) {
        await run("ROLLBACK");
        throw e;
      }
    },
  };
}

const uid = async (t: string) => {
  const [r] = await run<{ u: string }>(
    `SELECT (substr(h,1,8)||'-'||substr(h,9,4)||'-4'||substr(h,14,3)||'-8'||substr(h,18,3)||'-'||substr(h,21,12)) AS u FROM (SELECT md5($1) AS h) x`, [t]);
  return r.u;
};
// deno-lint-ignore no-explicit-any
const load = async (dir: string) => (await import(`file://${dir}/contracts/repo/knowledge.ts`)) as any;
const who = (sub: string, admin = false) => ({ sub, key: sub, actor: sub, admin });

const CASES: [string, string | null][] = [
  ["no-lead", "source:3"], ["few", "source:2"], ["500", "source:1"], ["tombstoned", "source:4"], ["hidden", "source:5"], ["no-source-id", null],
];

const [mode, a, b, ...rest] = Deno.args;
let bad = 0;
if (mode === "time" || mode === "explain") {
  const kn = await load(a);
  const out: string[] = [];
  for (const [name, s] of CASES) {
    if (mode === "explain" && rest.length && !rest.includes(name)) continue;
    const id = s ? await uid(s) : null;
    for (const limit of [100, 500]) {
      const plans: string[] = [];
      const t0 = performance.now();
      let note: string;
      try {
        const rows = await kn.leads(database(mode === "explain" ? plans : undefined, mode === "explain"), id, limit, who(Deno.env.get("CALLER") ?? "user-a"));
        const ms = Math.round(performance.now() - t0);
        note = `${ms} ms, ${rows.length} rows`;
        if (mode === "time" && ms >= 1000) bad++;
      } catch (e) {
        note = `FAILED after ${Math.round(performance.now() - t0)} ms: ${(e as Error).message}`;
        bad++;
      }
      console.log(`${name.padEnd(13)} limit ${String(limit).padStart(3)}: ${note}`);
      // the whole read the screen makes (GET trail: the removal entries and the leads) - timed for one source and for all
      if (mode === "time") {
        const t1 = performance.now();
        try {
          const r = await kn.trail(database(), id, limit, null, who(Deno.env.get("CALLER") ?? "user-a"));
          const ms = Math.round(performance.now() - t1);
          console.log(`${name.padEnd(13)} limit ${String(limit).padStart(3)}: trail ${ms} ms, ${r.entries.length} entries, ${r.leads.length} leads`);
          if (ms >= 1000) bad++;
        } catch (e) {
          console.log(`${name.padEnd(13)} limit ${String(limit).padStart(3)}: trail FAILED after ${Math.round(performance.now() - t1)} ms: ${(e as Error).message}`);
          bad++;
        }
      }
      if (plans.length) out.push(`=== ${name}, limit ${limit}\n${plans.join("\n")}\n`);
    }
  }
  if (mode === "explain") await Deno.writeTextFile(b, out.join("\n"));
} else if (mode === "calls") {
  // how often the job rule's function is asked for the newest 100 leads with no source id: per row the answer takes, not per research job
  const kn = await load(a);
  await run("SET track_functions = 'all'");
  await run("BEGIN");
  const db: Db = { query: <T>(sql: string, args: unknown[] = []) => sql.startsWith("SET LOCAL") ? Promise.resolve([] as T[]) : run<T>(sql, args), tx: (fn) => fn(db) };
  const rows = await kn.leads(db, null, 100, who("user-a"));
  const [c] = await run<{ n: number }>("SELECT coalesce(sum(calls), 0)::int AS n FROM pg_stat_xact_user_functions WHERE funcname = 'research_job_report_owner'");
  await run("ROLLBACK");
  console.log(`no-source-id limit 100: ${rows.length} rows, research_job_report_owner asked ${c.n} times (limit 1000)`);
  if (!rows.length || c.n === 0 || c.n > 1000) bad++;
} else if (mode === "compare") {
  const [older, newer] = [await load(a), await load(b)];
  const special = await Promise.all(["source:1", "source:2", "source:3", "source:4", "source:5", "source:6", "source:7001", "source:194", "nothing"].map(uid));
  const met = await run<{ id: string }>(
    `SELECT DISTINCT source_id::text AS id FROM public.research_admission_trail WHERE source_id IS NOT NULL AND (found_via IS NOT NULL OR kind LIKE 'lead%')
      ORDER BY 1 LIMIT 12`);
  const ids: (string | null)[] = [null, ...new Set([...special, ...met.map((r) => r.id)])];
  const callers = [who("user-a"), who("user-b"), who("user-a", true), who("user-z"), who("")];
  let n = 0, rowsSeen = 0;
  const seen = { found_via: 0, urlHidden: 0, erased: 0, nonUuid: 0, eventId: 0, session: 0, admission: 0 };
  const byCaller = new Map<string, number>();
  for (const id of ids) {
    for (const w of callers) {
      // the hidden view only changes what is done with the rows, so it is compared at one limit
      for (const [limit, views] of [[0, [false]], [3, [false]], [100, [false]], [500, [false, true]]] as const) {
        for (const hidden of views) {
          const x = await older.leads(database(undefined, true), id, limit, w, null, hidden);
          const y = await newer.leads(database(undefined, true), id, limit, w, null, hidden);
          n++;
          rowsSeen += x.length;
          const k = `${w.sub || "(no subject)"}${w.admin ? " admin" : ""}`;
          byCaller.set(k, (byCaller.get(k) ?? 0) + x.length);
          // deno-lint-ignore no-explicit-any
          for (const r of x as any[]) {
            if (r.found_via) seen.found_via++;
            if (r.url === "") seen.urlHidden++;
            if (r.lifecycle === "erased") seen.erased++;
            if (!/^[0-9a-f-]{36}$/.test(r.id)) seen.nonUuid++;
            if (r.id.startsWith("event:")) seen.eventId++;
            seen[r.origin as "session" | "admission"]++;
          }
          const [jx, jy] = [JSON.stringify(x), JSON.stringify(y)];
          if (jx !== jy) {
            bad++;
            if (bad <= 5) {
              // deno-lint-ignore no-explicit-any
              const i = (x as any[]).findIndex((r, j) => JSON.stringify(r) !== JSON.stringify((y as any[])[j]));
              console.log(`DIFF source=${id} caller=${k} limit=${limit} hidden=${hidden}: ${x.length} against ${y.length} rows, first at ${i}\n  old ${JSON.stringify(x[i])}\n  new ${JSON.stringify(y[i])}`);
            }
          }
        }
      }
    }
  }
  console.log(`compared ${n} answers (${ids.length} source ids), ${rowsSeen} rows; differing answers: ${bad}`);
  console.log(`branches met in the old answers: ${JSON.stringify(seen)}; rows per caller: ${JSON.stringify(Object.fromEntries(byCaller))}`);
} else {
  console.log("mode: time | explain | compare | calls");
  bad = 1;
}
await client.end();
Deno.exit(bad ? 1 : 0);

// rw-report-never-empty: the second synthesis (after the gap-closing pass) stays empty and the first findings stand; a REUSED source is in the pool. What is
// filed about each cited source must be what it is without the page the pass brought (the pool is rebuilt with that page in FRONT of the reused sources).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type Deps, type QueryClient, runResearch } from "./harness.ts";
import { claimList } from "./claim-list.ts";
import { credibilityRows } from "./fixtures/credibility-seeds.ts";
import { EmptyAnswerError } from "./llm.ts";
import { fixtureResolver } from "./fixtures/scholarly-network.ts";

const TOPIC = "heat pump night noise";
const Q = "How do I reduce heat pump night noise in a small house?";
const REUSED = "https://www.nature.com/articles/heat-pump-night-noise";
const FIRST = ["https://www.energy.gov/heat-pump-night-noise", "https://www.reuters.com/heat-pump-night-noise-2026"];
const LATER = "https://blog.example.com/heat-pump-night-noise-later";
const host = (u: string) => new URL(u).hostname;

async function run(gapPassFinds: boolean) {
  const stamped: unknown[] = [];
  const client: QueryClient = {
    queryObject<T>(sql: string, args: unknown[] = []): Promise<{ rows: T[] }> {
      const rows = (r: unknown[]) => Promise.resolve({ rows: r as T[] });
      const cred = credibilityRows(sql);
      if (cred) return rows(cred);
      if (/INSERT INTO public\.sessions/i.test(sql)) return rows([{ id: "00000000-0000-4000-8000-0000000000a1" }]);
      if (/find_or_create_source/i.test(sql)) return rows([{ id: `src:${args[0]}`, was_duplicate: false }]);
      if (/claim_is_grounded/i.test(sql)) return rows([{ id: "c-1", text: `Night mode halves ${TOPIC} (reused).`, confidence: 0.9, contradicted: false, grounded: true,
        has_strong: true, researched_on: new Date().toISOString().slice(0, 10), volatility: "slow", revalidate_days: null, distance: "0.1" }]);
      if (/DISTINCT ON \(cs\.claim_id\)/i.test(sql)) return rows([{ claim_id: "c-1", id: "rs-1", url: REUSED, title: TOPIC, content: `${TOPIC} reused source text. `.repeat(20), domain: host(REUSED) }]);
      if (/credib|corrobor/i.test(sql) && args.length > 1 && !JSON.stringify(args).includes("[0,0,0")) stamped.push(args);
      return rows([]);
    },
  };
  let pass = 1, topic = 0;
  const deps: Deps = {
    embed: () => Promise.resolve(new Array(1024).fill(0)),
    chat: (sys, user) => {
      if (sys.includes("ENTAILMENT JUDGE")) return Promise.resolve(JSON.stringify({ verdict: "supports", rationale: "stub" }));
      if (sys.includes("research planner")) return Promise.resolve(JSON.stringify({ needs: [Q, "What do studies measure?"] }));
      if (sys.includes("web-search queries")) return Promise.resolve(JSON.stringify({ entity: TOPIC, queries: ["night noise fixes"] }));
      if (sys.includes("already covered by KNOWN CLAIMS")) return Promise.resolve(JSON.stringify({ gaps: [0, 1] }));
      if (sys.includes("GATHERED SOURCES")) return Promise.resolve(JSON.stringify({ open: [0, 1] }));
      if (sys.includes("research strategist")) return Promise.resolve(JSON.stringify({ queries: [] }));
      if (sys.includes("You screen a fetched web page")) return Promise.resolve("RELEVANT");
      if (sys.includes("You screen fetched web content")) return Promise.resolve("CLEAN");
      if (sys.includes("grounded synthesizer")) {
        if (++topic > 1) return Promise.reject(new EmptyAnswerError("reasoning_only", "length", 9));
        const block = user.slice(user.indexOf("SOURCES:"));
        const n = (u: string) => 1 + block.split(String.fromCharCode(10)).filter((x) => x.startsWith("[Source ")).findIndex((x) => x.includes("(" + host(u) + ")"));
        return Promise.resolve([`[SOURCED] Night mode halves ${TOPIC}. [Source ${n(REUSED)}]`, `[SOURCED] A pad lowers ${TOPIC}. [Source ${n(FIRST[0])}]`, `[GAP] What do studies measure?`].join("\n"));
      }
      if (sys.includes("research writer")) return Promise.resolve("# Report\n\nNight mode halves it [Source 1].");
      return Promise.resolve("{}");
    },
    searchWeb: () => Promise.resolve([...FIRST, ...(pass > 1 && gapPassFinds ? [LATER] : [])].map((url) => ({ url, title: `${TOPIC} at ${host(url)}`, snippet: TOPIC }))),
    fetchPage: (url) => Promise.resolve({ page: { url, title: `${TOPIC} - ${host(url)}`, content: `Owners say ${TOPIC} drops at ${host(url)}. `.repeat(20), domain: host(url), links: [] }, outcome: "ok" }),
    delegateToCurator: (pkg) => {
      const list = claimList(String(pkg.synthesis ?? "").trim()).claims;
      return Promise.resolve({ thread_id: null, persist: { synthesis_id: "s", source_ids: (pkg.sources as Array<{ url: string }>).map((s) => `src:${s.url}`) },
        claims: { claimsWritten: list.length, claimsDeduped: 0, claimIds: list.map((_, k) => `c${k}`), filed: list.map((_, k) => `c${k}`) }, claims_error: null });
    },
    scholarly: fixtureResolver(), admission: null,
  };
  const msgs: string[] = [];
  const res = await runResearch(deps, client, Q, { origin: "owui", jobId: "00000000-0000-4000-8000-0000000000b1" }, (p, m) => { if (/^First pass complete/.test(m)) pass = 2; msgs.push(`${p}: ${m}`); return Promise.resolve(); });
  return { res, stamped, msgs, topic };
}
Deno.test("R1: the first findings stand: what is filed about each cited source is what it was without the gap pass's pages", async () => {
  const a = await run(false), b = await run(true);
  const view = (x: Awaited<ReturnType<typeof run>>) => ({ cited: x.res.citedSources.map((s) => s.url), lines: x.res.lineCredibility, cred: x.res.metrics.credibility, stamped: x.stamped });
  assertEquals([a.res.gapPass?.added, b.res.gapPass?.added], [0, 1]); // the pass ran in both; only in the second it brought a page
  assertEquals(view(b), view(a));
});

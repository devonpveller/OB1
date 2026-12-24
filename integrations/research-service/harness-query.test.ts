/**
 * rwr-set-account-privacy: what the Privacy pane says about "Research this". Text a person selects in a document is queued as the research
 * QUESTION (the editor posts it to /workbench/documents/research), and the research engine searches the web with it. These tests pin the
 * engine's half: when the model cannot decompose the question, the first words of the question text are the web search; when it can, the model's
 * own queries are searched and the question text is the first need. No network (`deno test --deny-net harness-query.test.ts`).
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { runResearch, type Deps, type FetchResult, type QueryClient } from "./harness.ts";
import { credibilityRows } from "./fixtures/credibility-seeds.ts";

const SELECTED = "PRIVATE-SELECTION: my own sentence about the CPU upgrade budget";

const client: QueryClient = {
  queryObject<T>(sql: string): Promise<{ rows: T[] }> {
    const cred = credibilityRows(sql);
    if (cred) return Promise.resolve({ rows: cred as T[] }); // the run reads the credibility registries; answer with the migrations' seeds
    if (/INSERT INTO public\.sessions/i.test(sql)) return Promise.resolve({ rows: [{ id: "00000000-0000-0000-0000-0000000000s1" }] as T[] });
    return Promise.resolve({ rows: [] as T[] });
  },
};

function deps(chat: Deps["chat"]): { deps: Deps; searched: string[] } {
  const searched: string[] = [];
  const d: Deps = {
    embed: () => Promise.resolve(new Array(1024).fill(0)),
    chat,
    searchWeb: (q: string) => { searched.push(q); return Promise.resolve([]); },
    fetchPage: (url: string): Promise<FetchResult> => Promise.resolve({ page: { url, title: "t", content: "c", domain: "x" }, outcome: "ok" }),
    delegateToCurator: () => Promise.resolve({ thread_id: null, persist: {}, claims: {} }),
  };
  return { deps: d, searched };
}

Deno.test("the model cannot decompose the question: the first words of the selected text are searched on the web", async () => {
  const { deps: d, searched } = deps(() => Promise.resolve("{}"));
  await runResearch(d, client, SELECTED, { origin: "agent", dryRun: true });
  assert(searched.some((q) => q.includes("private selection my own sentence")), `searched ${JSON.stringify(searched)}`); // the text, trimmed to its first words
});

Deno.test("the model decomposes the question: its own queries are searched", async () => {
  const { deps: d, searched } = deps((sys) => {
    if (sys.includes("research planner")) return Promise.resolve(JSON.stringify({ needs: ["cpu upgrade cost"] }));
    if (sys.includes("web-search queries")) return Promise.resolve(JSON.stringify({ entity: "cpu", queries: ["cpu upgrade cost"] }));
    return Promise.resolve("{}");
  });
  await runResearch(d, client, SELECTED, { origin: "agent", dryRun: true });
  assert(searched.length > 0, "nothing was searched");
  assertEquals(searched.includes("cpu upgrade cost"), true);
});

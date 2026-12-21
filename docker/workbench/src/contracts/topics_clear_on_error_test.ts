// deno test --allow-read --allow-env src/contracts/topics_clear_on_error_test.ts - rw-topics-pool-bound, part 2: a write whose COMMIT reached the
// server but whose reply was lost (the client sees an error) has hidden the source just the same. The shared topics list must be cleared on
// that error path too, or a hidden source stays listed up to the bound and a retry (409) never reaches a clear.
//
// No database. A stand-in Db plays the part of the server: a topics statement answers from a `hidden` flag; once `armed`, a write
// (any tx, and any INSERT/UPDATE/DELETE) first applies its effect (hidden = true: "the commit landed") and THEN throws ("the reply was
// lost"). Per site family: the contract's lifecycle routes (suppress, sever, erase, lift), the cleanup routes (sever, erase, process-all,
// lift). The legacy routers (routes/sources.ts restore + purge) and the note-row delete (repositories/notes.ts) run over the workbench's own pool
// and are covered by the structural test (topics_writers_test.ts) and the clear helper's own tests (topics_cache_test.ts).
// A site that goes back to a clear that runs only on success is RED here: the stale list is still served.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import { identitySeam, seamDeps } from "../middleware/identity.ts";

const TOPIC = "content/tool/wiped";
const SRC = "5a111111-1111-4111-8111-111111111111";
const TOMB = "7b111111-1111-4111-8111-111111111111";

function rig() {
  const s = { hidden: false, armed: false, topicReads: 0, writes: 0 };
  const topicRows = () => (s.hidden ? [] : [{ slug: TOPIC, title: "Wiped", page_class: "entity", sources: 1, not_active: 0, total: 1 }]);
  const d: Db = {
    query: <T>(sql: string): Promise<T[]> => {
      if (/LIMIT \$1/.test(sql) && /wiki_pages/.test(sql)) { s.topicReads++; return Promise.resolve(topicRows() as T[]); }
      if (s.armed && /^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) { s.writes++; s.hidden = true; return Promise.reject(new Error("connection lost on the reply")); }
      return Promise.resolve([] as T[]);
    },
    tx: <T>(fn: (t: Db) => Promise<T>): Promise<T> => {
      if (s.armed) { s.writes++; s.hidden = true; return Promise.reject(new Error("connection lost on the COMMIT reply")); } // committed, then the error
      return fn(d); // the topics statement's own transaction
    },
  };
  const reg = { has: () => Promise.resolve(true), retiredAt: () => Promise.resolve(null) } as unknown as RegistryReader;
  const app = createContractApp({
    db: d, registry: reg, scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")), chunk: () => [],
    mountsRoot: "/nonexistent", streamPollMs: 10, log: () => {}, topicsMaxAgeMs: 300_000,
  });
  const env = (k: string) => ({ WORKSPACE_IDENTITY_HEADER: "X-Test-Sub" } as Record<string, string>)[k];
  const front = new Hono();
  front.use("*", identitySeam(seamDeps(null, env)));
  front.route("/", app);
  const topics = async () => {
    const r = await front.request("/workbench/contract/library/topics?limit=300", { headers: { "X-Test-Sub": "bob" } });
    return (await r.json() as { topics: { slug: string }[] }).topics.map((x) => x.slug);
  };
  const write = async (path: string, body: unknown, as: string | null = "alice") => {
    const r = await front.request("/workbench/contract" + path, { method: "POST", headers: { "content-type": "application/json", ...(as === null ? {} : { "X-Test-Sub": as }) }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  return { s, topics, write };
}

const CASES: { name: string; path: string; body: unknown; as?: string | null }[] = [
  // the unsigned branches (no identity header: the single-user default) are their own code path in lifecycle.ts
  { name: "lifecycle suppress, unsigned", path: `/sources/${SRC}/suppress`, body: { reason: "x" }, as: null },
  { name: "lifecycle sever, unsigned", path: `/sources/${SRC}/sever`, body: { all: true }, as: null },
  { name: "lifecycle erase, unsigned", path: `/sources/${SRC}/erase`, body: { reason_type: "deliberate", eraser: { kind: "user", user: "tester" } }, as: null },
  { name: "lifecycle suppress", path: `/sources/${SRC}/suppress`, body: { reason: "x" } },
  { name: "lifecycle sever", path: `/sources/${SRC}/sever`, body: { all: true } },
  { name: "lifecycle erase", path: `/sources/${SRC}/erase`, body: { reason_type: "deliberate", eraser: { kind: "user", user: "tester" } } },
  { name: "lifecycle lift", path: `/tombstones/${TOMB}/lift`, body: {} },
  { name: "cleanup sever", path: `/cleanup/sources/${SRC}/sever`, body: { all: true } },
  { name: "cleanup erase", path: `/cleanup/sources/${SRC}/erase`, body: { reason_type: "deliberate" } },
  { name: "cleanup process-all", path: `/cleanup/process-all`, body: { reason_type: "deliberate", source_ids: [SRC] } },
  { name: "cleanup lift", path: `/cleanup/tombstones/${TOMB}/lift`, body: {} },
];

for (const k of CASES) {
  Deno.test(`topics clear on error (${k.name}): a write that committed but whose reply was lost still clears the shared list`, async () => {
    const r = rig();
    assertEquals(await r.topics(), [TOPIC]); // the list is warm and holds the topic
    assertEquals(await r.topics(), [TOPIC]);
    assertEquals(r.s.topicReads, 1, "fixture: the second read came from the list");
    r.s.armed = true;
    const w = await r.write(k.path, k.body, k.as === undefined ? "alice" : k.as);
    assert(w.status >= 400, `the write failed on the lost reply (${w.status} ${w.text})`);
    assert(r.s.writes >= 1, `the write reached the database (${w.status} ${w.text})`);
    r.s.armed = false;
    assertEquals(await r.topics(), [], `${k.name}: the hidden source's topic is still served from the stale list`);
  });
}

Deno.test("topics clear on error: a request refused BEFORE it reaches the write does not clear (a bad body)", async () => {
  const r = rig();
  await r.topics();
  const w = await r.write(`/cleanup/sources/${SRC}/sever`, {}); // neither {kind, ref} nor {all: true}: refused 400, no write
  assertEquals(w.status, 400);
  await r.topics();
  assertEquals(r.s.topicReads, 1, "the list was kept: nothing cleared it");
});

// deno test -A src/outcome/ - what an import turned into and what it connected to (rwr-import-joinup): the pure rules, and the route's
// reader rule over a database seam that records every query (the real rows are the integration test's: outcome_integration_test.ts).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import {
  entityCounts, gapSpokenTo, isTopicType, MIN_GAP_TERMS, MIN_SHARED_TERMS, sumCounts, terms, textsConnect,
} from "./logic.ts";
import { batchOutcome, isUuid, jobOutcome, NO_SUCH_IMPORT } from "./repo.ts";
import { readsOwn } from "../contracts/routes/import_outcome.ts";
import { createContractApp, openApiDocument } from "../contracts/app.ts";
import type { Db } from "../contracts/db.ts";
import { RegistryReader } from "../contracts/registry.ts";
import { unavailableScorer } from "../contracts/logic/reopen.ts";
import { USER_ONLY } from "../middleware/identity.ts";

const JOB = "5e1d0c00-0000-4000-8000-0000000000b1";
const BATCH = "5e1d0c00-0000-4000-8000-0000000000a1";

Deno.test("terms: lower case, letters and digits, four or more characters, no stop word, distinct", () => {
  assertEquals([...terms("The Pump SEAL, the pump seal; a b cde 2024-report with")].sort(), ["2024", "pump", "report", "seal"]);
  assertEquals(terms("").size, 0);
  assertEquals(terms("x".repeat(30) + " tail", 10).size, 1); // only the first 10 characters are read
});

Deno.test("a gap is closed only when EVERY significant word of it is in the text (and it has at least two)", () => {
  const text = terms("The maintenance guide explains how the pump seal is replaced step by step");
  assert(gapSpokenTo("how the pump seal is replaced", text));
  assert(!gapSpokenTo("how the pump seal is lubricated", text), "one word missing: not closed");
  assert(!gapSpokenTo("seal", text), `a gap of fewer than ${MIN_GAP_TERMS} words is never matched`);
  assert(!gapSpokenTo("the and of", text), "a gap of stop words has no words");
});

Deno.test("two private texts connect only when they share enough words, and enough of the smaller", () => {
  const w = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}word${i}`).join(" ");
  const a = terms(w(10, "alpha"));
  assert(textsConnect(a, terms(w(10, "alpha"))), "the same words connect");
  assert(!textsConnect(a, terms(w(10, "beta"))), "no shared word: no connection");
  const few = terms(`${w(MIN_SHARED_TERMS - 1, "alpha")} ${w(40, "gamma")}`);
  assert(!textsConnect(a, few), "fewer than the least shared words");
  assert(!textsConnect(terms(w(100, "alpha")), terms(`${w(MIN_SHARED_TERMS, "alpha")} ${w(60, "delta")}`)), "enough words but under the share of the smaller text");
  assert(!textsConnect(new Set(), a), "an empty text connects to nothing");
});

Deno.test("entities: topics and names are counted apart, matches are summed, every count is a row count", () => {
  assert(isTopicType("Topic") && isTopicType("concept") && !isTopicType("person"));
  assertEquals(entityCounts([{ entity_type: "topic", n: 4, matched: 1 }, { entity_type: "person", n: 2, matched: 1 }, { entity_type: "tool", n: 3, matched: 0 }]), { topics: 4, names: 5, matched: 2 });
  assertEquals(entityCounts([]), { topics: 0, names: 0, matched: 0 });
});

Deno.test("a batch's totals are the items' own counts added up; a figure no item has stays null", () => {
  const none = { passages: null, claims: null, topics: null, names: null, matched: null, duplicates: 0 };
  assertEquals(sumCounts([none, none]), none);
  assertEquals(sumCounts([{ ...none, passages: 3, duplicates: 1 }, { ...none, passages: 4, claims: 2 }, none]), { passages: 7, claims: 2, topics: null, names: null, matched: null, duplicates: 1 });
  assertEquals(sumCounts([]), none);
});

// ── the reader rule over a recording seam ──
function seam(rows: (sql: string) => unknown[] = () => []) {
  const log: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => { log.push({ sql, args }); return Promise.resolve(rows(sql) as T[]); },
    tx: () => Promise.reject(new Error("no tx")),
  };
  return { db, log };
}
// deno-lint-ignore no-explicit-any
type Who = any;
const ident = (o: Record<string, unknown> = {}): Who => ({ sub: "ann", actor: "ann", name: "Ann", key: "ann", kind: "user", admin: false, impersonating: null, ...o });
function appFor(db: Db, who: Who) {
  const inner = createContractApp({ db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")), chunk: () => [], mountsRoot: "/mounts", streamPollMs: 1, log: () => {} });
  const root = new Hono();
  root.use("*", async (c, next) => { c.set("identity" as never, who as never); await next(); });
  root.route("/", inner);
  return root;
}
const get = async (db: Db, who: Who, path: string) => {
  const r = await appFor(db, who).request(path);
  return { status: r.status, text: await r.text() };
};

Deno.test("readsOwn: only the person themselves; not an admin acting as them, not a service, an anonymous or an on-behalf caller", () => {
  assert(readsOwn(ident()));
  assert(readsOwn(ident({ kind: "header" })) && readsOwn(ident({ kind: "default" })));
  assert(!readsOwn(ident({ impersonating: { reason: "x", since: "t" }, actor: "carol" })), "acting as");
  assert(!readsOwn(ident({ impersonating: { reason: "x", since: "t" } })), "impersonating, even with a matching actor");
  assert(!readsOwn(ident({ actor: "service:owui" })), "an actor that is not the subject");
  assert(!readsOwn(ident({ kind: "service" })) && !readsOwn(ident({ kind: "anonymous" })) && !readsOwn(ident({ kind: "on-behalf" })));
  assert(!readsOwn(ident({ sub: "", actor: "" })));
});

for (const [name, path] of [["job", `/workbench/intake/outcomes/jobs/${JOB}`], ["batch", `/workbench/intake/outcomes/batches/${BATCH}`]] as const) {
  Deno.test(`${name}: an admin acting as the person, a service and an on-behalf caller get the missing row's answer and no query is made`, async () => {
    const missing = await get(seam().db, ident(), path);
    assertEquals([missing.status, missing.text], [404, JSON.stringify({ error: NO_SUCH_IMPORT })]);
    for (const w of [ident({ impersonating: { reason: "x", since: "t" }, actor: "carol" }), ident({ kind: "service", sub: "service:x", actor: "service:x" }), ident({ kind: "on-behalf", actor: "service:owui" })]) {
      const s = seam(() => [{ id: JOB }]); // even a db that has the row must not be asked
      const r = await get(s.db, w, path);
      assertEquals([r.status, r.text], [missing.status, missing.text]);
      assertEquals(s.log.length, 0, "the database was not touched");
    }
  });
  Deno.test(`${name}: a person's own read is scoped by their subject in every query`, async () => {
    const s = seam();
    await get(s.db, ident({ sub: "bob", actor: "bob" }), path);
    assert(s.log.length >= 1);
    for (const q of s.log) assert(q.args.includes("bob"), `a query without the subject: ${q.sql.slice(0, 80)}`);
  });
}

Deno.test("ids that are not uuids are the missing row, and ask nothing", async () => {
  const s = seam();
  assertEquals(await jobOutcome(s.db, "ann", "not-a-uuid"), null);
  assertEquals(await batchOutcome(s.db, "ann", "../x"), null);
  assertEquals(await jobOutcome(s.db, "", JOB), null);
  assertEquals(s.log.length, 0);
  assert(isUuid(JOB) && !isUuid("5e1d0c00"));
});

Deno.test("the owner rule is in the SQL: a job and a batch are read with the subject's own owner_sub, never without", () => {
  const src = Deno.readTextFileSync(new URL("./repo.ts", import.meta.url));
  assert(src.includes("WHERE j.id = $1::uuid AND j.owner_sub = $2"), "the job read");
  assert(src.includes("FROM public.import_batches WHERE id = $1::uuid AND owner_sub = $2"), "the batch read");
  assert(src.includes("LEFT JOIN public.import_batches b ON b.id = j.batch_id AND b.owner_sub = j.owner_sub"), "a job's batch is the same owner's");
  assert(src.includes("WHERE id = $1::uuid AND owner_sub = $2`,\n      [r.landed_id, sub, MAX_TEXT_CHARS]"), "the private item is the subject's");
  assert(src.includes("JOIN public.ideas i ON i.id = h.refinery_id WHERE h.id = $1::uuid AND i.owner_sub = $2"), "a held source is its idea owner's");
});

Deno.test("no figure is read from a stored column: no count, total or cache column is selected from a batch, job or item", () => {
  const src = Deno.readTextFileSync(new URL("./repo.ts", import.meta.url));
  for (const bad of ["chunk_count", "passage_count", "claim_count", "entity_count", "duplicate AS", "j.duplicate", "metadata->>'chunks'", "outcome_cache"]) {
    assert(!src.includes(bad), `reads a stored figure: ${bad}`);
  }
  for (const need of ["count(*)::int AS n FROM public.source_chunks", "count(DISTINCT cs.claim_id)::int", "FROM public.source_entities se JOIN public.entities e", "FROM public.held_source_chunks"]) {
    assert(src.includes(need), `the count is not taken from rows: ${need}`);
  }
});

Deno.test("a shared item connects only to shared sources; a private item only to the person's own: the two queries never mix", () => {
  const src = Deno.readTextFileSync(new URL("./repo.ts", import.meta.url));
  const shared = src.slice(src.indexOf('if (it.kind === "shared") {'), src.indexOf("// private connects"));
  assert(!shared.includes("library_private_items") && !shared.includes("held_sources"), "the shared branch names no private table");
  assert(shared.includes('JOIN public.sources o ON o.id = b.source_id AND ${lifecycleActive("o")}'), "the shared branch connects to ACTIVE sources only (a withdrawn page is not offered)");
  const priv = src.slice(src.indexOf("// private connects"), src.indexOf("export async function jobOutcome"));
  assert(!priv.includes("public.sources") && !priv.includes("source_entities"), "the private branch names no shared table");
  assert(priv.includes("p.owner_sub = $1") && priv.includes("i.owner_sub = $1"), "the private branch is owner-scoped on both tables");
});

Deno.test("the contract documents both routes as user-only reads with no MCP tool", () => {
  const db = seam().db;
  const app = createContractApp({ db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")), chunk: () => [], mountsRoot: "/mounts", streamPollMs: 1, log: () => {} });
  const doc = openApiDocument(app) as unknown as { paths: Record<string, Record<string, Record<string, unknown>>> };
  for (const [p, id] of [["/workbench/intake/outcomes/jobs/{id}", "importJobOutcome"], ["/workbench/intake/outcomes/batches/{id}", "importBatchOutcome"]] as const) {
    const o = doc.paths[p]?.get;
    assert(o, `${p} is not documented`);
    assertEquals(o.operationId, id);
    assertEquals(o["x-mcp-tool"], undefined);
    assert(USER_ONLY.test(p.replace("{id}", JOB)), `${p} is not user-only`);
  }
});

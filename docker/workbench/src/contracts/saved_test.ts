// deno test src/contracts/saved_test.ts - Saved items (rwr-saved), no database: the repository's SQL is scoped to the seam's subject, the
// kinds are registries, one answer for another person's row and a missing one, a hidden item shows state and reason and none of its words,
// the contract document, USER_ONLY, and the migration files.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createContractApp, openApiDocument } from "./app.ts";
import { RegistryReader, UnregisteredValue } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import { favouritesByTopic, listSaved, markRead, MAX_SAVED, ownerFor, saveItem, savedOfItem, unsave } from "./repo/saved.ts";
import { Conflict, NotFound } from "./repo/lifecycle.ts";
import { groupByTopic, hidden } from "./logic/saved.ts";
import { SavedCreate, SavedItem, SavedPatch } from "./schemas/saved.ts";
import { USER_ONLY } from "../middleware/identity.ts";
import type { Identity } from "../middleware/identity.ts";

const A: Identity = { sub: "user-a", actor: "user-a", name: "A", key: "user-a" };
const B: Identity = { sub: "user-b", actor: "user-b", name: "B", key: "user-b" };
const ID = "5a0e0000-0000-4000-8000-000000000001";
const SRC = "11111111-1111-4111-8111-111111111111";

type Log = { sql: string; args: unknown[] }[];
function recorder(over: Record<string, unknown[]> = {}) {
  const log: Log = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ").trim();
      log.push({ sql: s, args });
      const pick = (k: string, d: unknown[]) => Promise.resolve((over[k] ?? d) as T[]);
      if (/^SELECT EXISTS \(SELECT 1 FROM public\.sources/.test(s) || /^SELECT EXISTS \(SELECT 1 FROM public\.claims/.test(s) || /^SELECT EXISTS \(SELECT 1 FROM public\.reference_records/.test(s)) return pick("visible", [{ ok: true }]);
      if (/^INSERT INTO public\.saved_items/.test(s)) return pick("insert", [{ id: ID }]);
      if (/^DELETE FROM public\.saved_items/.test(s)) return pick("del", []);
      if (/^UPDATE public\.saved_items/.test(s)) return pick("update", []);
      if (/count\(\*\)::int AS n FROM public\.saved_items WHERE owner_sub = \$1 AND kind = 'reading' AND read_at IS NULL/.test(s)) return pick("unread", [{ n: 0 }]);
      if (/count\(\*\)::int AS n FROM public\.saved_items/.test(s)) return pick("count", [{ n: 0 }]);
      if (/^SELECT id::text AS id FROM public\.saved_items WHERE owner_sub = \$1 AND item_kind = \$2/.test(s)) return pick("have", []);
      if (/^SELECT kind FROM public\.saved_items/.test(s)) return pick("kindOf", []);
      if (/FROM public\.saved_items/.test(s)) return pick("rows", []);
      if (/FROM public\.sources s WHERE s\.id = ANY/.test(s)) return pick("sources", []);
      if (/FROM public\.source_tombstones/.test(s)) return pick("tombs", []);
      if (/FROM public\.claims c LEFT JOIN/.test(s)) return pick("claims", []);
      if (/FROM public\.reference_records r/.test(s)) return pick("refs", []);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log };
}
const entry = (registry: string, key: string) => ({ registry, key, version: 1, label: key, definition: {}, retired_at: null, superseded_by: null });
const REG = [
  ...["reading", "favourite"].map((k) => entry("saved_kinds", k)),
  ...["source", "claim", "reference"].map((k) => entry("saved_item_kinds", k)),
];
function reader(db: Db) {
  const r = new RegistryReader(db);
  // deno-lint-ignore no-explicit-any
  (r as any).all = () => Promise.resolve(REG);
  return r;
}
const row = (over: Record<string, unknown> = {}) => ({ id: ID, item_kind: "source", item_id: SRC, kind: "reading", read_at: null, created_at: "2026-11-30T10:00:00Z", ...over });
const saved = (l: Log) => l.filter((x) => /public\.saved_items/.test(x.sql));

Deno.test("S1: a save writes only its own row, keyed to the seam's subject, and stores the reference only", async () => {
  const { db, log } = recorder({ rows: [row()] });
  const out = await saveItem(db, reader(db), A, { item_kind: "source", item_id: SRC, kind: "reading" });
  assertEquals(out.id, ID);
  const ins = log.filter((l) => /^INSERT INTO public\.saved_items/.test(l.sql));
  assertEquals(ins.length, 1);
  assertEquals(ins[0].args, ["user-a", "source", SRC, "reading"]);
  assert(/ON CONFLICT \(owner_sub, kind, item_kind, item_id\) DO NOTHING/.test(ins[0].sql), ins[0].sql);
  assert(!/title|text|snippet|url|content/i.test(ins[0].sql.replace(/item_kind|::text/g, "")), "no word of the item is written: " + ins[0].sql);
  assert(!("owner_sub" in out), "the row never names its owner");
});

Deno.test("S2: a kind or an item kind the registry does not know is refused before anything is read or written", async () => {
  const { db, log } = recorder();
  await assertRejects(() => saveItem(db, reader(db), A, { item_kind: "source", item_id: SRC, kind: "nope" }), UnregisteredValue);
  await assertRejects(() => saveItem(db, reader(db), A, { item_kind: "thought", item_id: SRC, kind: "reading" }), UnregisteredValue);
  assertEquals(log.length, 0);
});

Deno.test("S3: an item the caller may not see (another person's private claim) and a missing one are the same refusal, and nothing is written", async () => {
  const a = recorder({ visible: [{ ok: false }] });
  const e1 = await assertRejects(() => saveItem(a.db, reader(a.db), B, { item_kind: "claim", item_id: SRC, kind: "favourite" }), NotFound);
  const b = recorder({ visible: [] });
  const e2 = await assertRejects(() => saveItem(b.db, reader(b.db), B, { item_kind: "claim", item_id: SRC, kind: "favourite" }), NotFound);
  assertEquals((e1 as Error).message, (e2 as Error).message);
  for (const l of [a.log, b.log]) assertEquals(l.filter((x) => /^(INSERT|UPDATE|DELETE)/.test(x.sql)).length, 0);
  // the claim check is the private-report rule, bound to the caller
  const q = a.log.find((x) => /FROM public\.claims c WHERE c\.id = \$1/.test(x.sql))!;
  assert(/research_private_report_claims/.test(q.sql) && q.args[1] === "user-b", q.sql);
});

Deno.test("S3b: an impersonating admin or an on-behalf caller is not the owner: no private item is visible to them", () => {
  assertEquals(ownerFor(A), "user-a");
  assertEquals(ownerFor({ ...A, impersonating: { reason: "x", since: "t" } }), null);
  assertEquals(ownerFor({ ...A, actor: "admin-1" }), null);
});

Deno.test("S4: saving twice answers the same row (a repeat reads it back in a separate statement and inserts nothing)", async () => {
  const { db, log } = recorder({ have: [{ id: ID }], rows: [row()] });
  const out = await saveItem(db, reader(db), A, { item_kind: "source", item_id: SRC, kind: "reading" });
  assertEquals(out.id, ID);
  assertEquals(log.filter((l) => /^INSERT/.test(l.sql)).length, 0);
});

Deno.test("S4b: the list is bounded per person and says so; nothing is trimmed to make room", async () => {
  const { db, log } = recorder({ count: [{ n: MAX_SAVED }] });
  await assertRejects(() => saveItem(db, reader(db), A, { item_kind: "source", item_id: SRC, kind: "reading" }), Conflict);
  assertEquals(log.filter((l) => /^(DELETE|UPDATE)/.test(l.sql)).length, 0);
});

Deno.test("S5: every read and write over saved_items is scoped to owner_sub in SQL, bound to the caller", async () => {
  const { db, log } = recorder({ rows: [row()], have: [{ id: ID }], kindOf: [{ kind: "favourite" }] });
  await listSaved(db, B, { limit: 10 });
  await listSaved(db, B, { limit: 10, kind: "reading" });
  await favouritesByTopic(db, B, { limit: 10 });
  await savedOfItem(db, B, "source", SRC);
  await markRead(db, B, ID, true);
  await unsave(db, B, ID);
  const stmts = saved(log);
  assert(stmts.length >= 8);
  for (const l of stmts) {
    assert(/owner_sub = \$1/.test(l.sql), l.sql);
    assertEquals(l.args[0], "user-b", l.sql);
  }
});

Deno.test("S6: another person's saved id and a missing one are one answer, for read mark and delete", async () => {
  const { db } = recorder({ update: [], kindOf: [], del: [] });
  assertEquals(await markRead(db, B, ID, true), null);
  assertEquals(await unsave(db, B, ID), false);
  const mine = recorder({ update: [{ id: ID }], rows: [row({ read_at: "2026-11-30T11:00:00Z" })], del: [{ id: ID }] });
  const m = await markRead(mine.db, A, ID, true);
  assert(m && m !== "favourite" && m.read === true);
  assertEquals(await unsave(mine.db, A, ID), true);
  // a favourite has no read mark: said about the person's OWN row only
  const fav = recorder({ update: [], kindOf: [{ kind: "favourite" }] });
  assertEquals(await markRead(fav.db, A, ID, true), "favourite");
});

Deno.test("S7: the unread count and the totals are the caller's own, never a shared count", async () => {
  const { db, log } = recorder({ count: [{ n: 3 }], unread: [{ n: 2 }], rows: [] });
  const out = await listSaved(db, A, { limit: 5 });
  assertEquals([out.total, out.unread], [3, 2]);
  for (const l of log.filter((x) => /count\(\*\)/.test(x.sql))) assert(/owner_sub = \$1/.test(l.sql) && l.args[0] === "user-a", l.sql);
});

Deno.test("S8: a saved item that was later suppressed or erased shows its state and reason and NONE of its words, not removed", async () => {
  const sup = recorder({
    rows: [row({ id: ID, item_id: SRC })],
    sources: [{ id: SRC, title: "SECRET-TITLE", url: "https://example.org/secret", lifecycle: "suppressed", staged: false, reason: "wrong source", tags: ["secret-topic"] }],
  });
  const l = await listSaved(sup.db, A, { limit: 10 });
  assertEquals(l.items.length, 1);
  const v = l.items[0].view;
  assertEquals([v.state, v.reason, v.title, v.snippet, v.url, v.topics], ["suppressed", "wrong source", null, null, null, []]);
  assert(!JSON.stringify(l).includes("SECRET"), "no word of a hidden source is in the answer");
  const gone = recorder({ rows: [row()], sources: [], tombs: [{ source_id: SRC, reason_type: "takedown" }] });
  const g = (await listSaved(gone.db, A, { limit: 10 })).items[0].view;
  assertEquals([g.state, g.reason, g.title], ["erased", "takedown", null]);
  const nothing = recorder({ rows: [row()] });
  assertEquals((await listSaved(nothing.db, A, { limit: 10 })).items[0].view.state, "unavailable");
});

Deno.test("S8b: a retracted claim shows its state, a staged retraction reads as redaction, an active one shows its words", async () => {
  const CL = "33333333-3333-4333-8333-333333333333";
  const { db } = recorder({
    rows: [row({ id: ID, item_kind: "claim", item_id: CL }), row({ id: "5a0e0000-0000-4000-8000-000000000002", item_kind: "source", item_id: SRC })],
    claims: [{ id: CL, text: "a claim that was retracted", status: "retracted", thread: "T", private: false }],
    sources: [{ id: SRC, title: "t", url: null, lifecycle: "active", staged: true, reason: null, tags: [] }],
  });
  const items = (await listSaved(db, A, { limit: 10 })).items;
  assertEquals([items[0].view.state, items[0].view.title], ["retracted", null]);
  assertEquals([items[1].view.state, items[1].view.title], ["redaction", null]);
});

Deno.test("S9: a claim read is the private-report rule bound to the caller; a private claim is flagged private for its owner only", async () => {
  const CL = "33333333-3333-4333-8333-333333333333";
  const { db, log } = recorder({
    rows: [row({ item_kind: "claim", item_id: CL })],
    claims: [{ id: CL, text: "my private sentence", status: "active", thread: null, private: true }],
  });
  const it = (await listSaved(db, A, { limit: 10 })).items[0];
  assertEquals([it.view.private, it.view.title], [true, "my private sentence"]);
  const q = log.find((x) => /FROM public\.claims c LEFT JOIN/.test(x.sql))!;
  assert(/research_private_report_claims/.test(q.sql), q.sql);
  assertEquals(q.args[1], "user-a");
});

Deno.test("S10: favourites group by topic: under each topic, topic-less last, alphabetical", () => {
  const mk = (id: string, topics: string[]) => ({ id, view: { topics } });
  const g = groupByTopic([mk("1", ["b", "a"]), mk("2", []), mk("3", ["a"]), mk("4", ["C"])]);
  assertEquals(g.map((x) => x.topic), ["a", "b", "C", null]);
  assertEquals(g[0].items.map((x) => x.id), ["1", "3"]);
  assertEquals(g[3].items.map((x) => x.id), ["2"]);
  assertEquals(hidden("erased", "r").topics, []);
});

Deno.test("S11: bodies are strict: no user field, bounded ids, a patch only says read", () => {
  const ok = { item_kind: "source", item_id: SRC, kind: "reading" };
  assertEquals(SavedCreate.safeParse(ok).success, true);
  for (const bad of [{ ...ok, item_id: "not-an-id" }, { ...ok, owner_sub: "user-b" }, { ...ok, user: "b" }, { ...ok, title: "x" }]) {
    assertEquals(SavedCreate.safeParse(bad).success, false, JSON.stringify(bad));
  }
  assertEquals(SavedPatch.safeParse({ read: true }).success, true);
  assertEquals(SavedPatch.safeParse({ read: true, owner_sub: "b" }).success, false);
  assertEquals(SavedPatch.safeParse({ read: "yes" }).success, false);
  assert(SavedItem.safeParse({ id: ID, item_kind: "source", item_id: SRC, kind: "reading", read: false, read_at: null, created_at: "t",
    view: { state: "active", reason: null, title: "x", snippet: null, url: null, topics: [], private: false } }).success);
});

Deno.test("S12: the contract document carries the routes, kinds are registries, none is an MCP tool", () => {
  const noDb: Db = { query: () => Promise.reject(new Error("no db")), tx: () => Promise.reject(new Error("no db")) };
  const app = createContractApp({
    db: noDb, registry: new RegistryReader(noDb), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")),
    chunk: () => [], mountsRoot: "/m", streamPollMs: 1000, log: () => {},
  });
  // deno-lint-ignore no-explicit-any
  const doc = openApiDocument(app) as any;
  const p = (s: string) => doc.paths["/workbench/contract/saved" + s];
  assert(p("").get && p("").post && p("/favourites-by-topic").get && p("/of-item").get && p("/{id}").patch && p("/{id}").delete);
  for (const o of [p("").get, p("").post, p("/favourites-by-topic").get, p("/of-item").get, p("/{id}").patch, p("/{id}").delete]) {
    assert(!o["x-mcp-tool"], "a saved list is never on the shared MCP surface");
  }
  assertEquals(doc.components.schemas.SavedCreate.properties.kind["x-registry"], "saved_kinds");
  assertEquals(doc.components.schemas.SavedCreate.properties.item_kind["x-registry"], "saved_item_kinds");
  assertEquals(doc.components.schemas.SavedCreate.additionalProperties, false);
});

Deno.test("S13: the saved routes are user-only: a service key reaches none of them", () => {
  for (const p of [
    "/workbench/contract/saved", "/workbench/contract/saved/favourites-by-topic", "/workbench/contract/saved/of-item", `/workbench/contract/saved/${ID}`,
  ]) assert(USER_ONLY.test(p), p);
  assertEquals(USER_ONLY.test("/workbench/contract/savedx"), false);
  assertEquals(USER_ONLY.test("/workbench/contract/sources"), false);
});

Deno.test("S14: migration files: slot 791 is mounted once, the revert undoes what the forward adds, no shared table is touched", async () => {
  let compose: string, fwd: string, rev: string;
  try {
    const d = new URL("../../../", import.meta.url);
    compose = await Deno.readTextFile(new URL("docker-compose.yml", d));
    fwd = await Deno.readTextFile(new URL("init-saved-items.sql", d));
    rev = await Deno.readTextFile(new URL("revert-saved-items.sql", d));
  } catch {
    return; // inside the image the migrations are not in the build context
  }
  assert(compose.includes("./init-saved-items.sql:/docker-entrypoint-initdb.d/791-init-saved-items.sql:ro"));
  assertEquals((compose.match(/\/docker-entrypoint-initdb\.d\/791-/g) ?? []).length, 1);
  assert(/revert: .*revert-saved-items\.sql/.test(compose) && /fresh-volume/.test(compose) && /live: .*psql -f/.test(compose));
  assert(/CREATE TABLE IF NOT EXISTS public\.saved_items/.test(fwd) && /DROP TABLE IF EXISTS public\.saved_items/.test(rev));
  assert(/UNIQUE \(owner_sub, kind, item_kind, item_id\)/.test(fwd), "one row per person, kind and item");
  assert(!/\b(title|text|snippet|content|url)\s+(TEXT|JSONB)/i.test(fwd), "the table copies no word of the item");
  assertEquals([...fwd.matchAll(/\('saved_kinds', '([a-z_]+)'/g)].map((m) => m[1]).sort(), ["favourite", "reading"]);
  assertEquals([...fwd.matchAll(/\('saved_item_kinds', '([a-z_]+)'/g)].map((m) => m[1]).sort(), ["claim", "reference", "source"]);
  assert(rev.includes("'saved_kinds'") && rev.includes("'saved_item_kinds'"));
  assert(!/(ALTER|CREATE (OR REPLACE )?TRIGGER|UPDATE) .*public\.(sources|claims|tombstones|reference_records)/i.test(fwd), "no shared table is touched");
  assert(/REVOKE ALL ON public\.saved_items FROM service_role/.test(fwd) && !/GRANT[^;]*(TRUNCATE|ALL)[^;]*saved_items TO/.test(fwd));
});

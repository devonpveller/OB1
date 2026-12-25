// deno test src/contracts/attention_test.ts - attention tracking (rwr-attention-api), no database: the repository's SQL is
// scoped to the seam's subject and writes nothing unless the person switched tracking on, the schemas hold no free text,
// the routes, the user-only rule, the retention statement, the static "no model reads it" check, and the migration files.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createContractApp, openApiDocument } from "./app.ts";
import { RegistryReader, UnregisteredValue } from "./registry.ts";
import type { Db } from "./db.ts";
import {
  clearHistory, getAttention, markUntracked, purgeOlderThan, recordEvents, RETENTION_WEEKS, setAttentionState, unmarkUntracked,
} from "./repo/attention.ts";
import { AttentionEvents, AttentionClear, AttentionStateSet, AttentionTopicSet, NOTICE } from "./schemas/attention.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { findAttentionReaders } from "./attention_scan.ts";
import { USER_ONLY, userTokenRoute } from "../middleware/identity.ts";
import type { Identity } from "../middleware/identity.ts";

const A: Identity = { sub: "user-a", actor: "user-a", name: "A", key: "user-a" };
const B: Identity = { sub: "user-b", actor: "user-b", name: "B", key: "user-b" };

function recorder(rows: Record<string, unknown[]> = {}) {
  const log: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      const s = sql.replace(/\s+/g, " ").trim().replace(/^\/\*limit:[a-z]+\*\/ ?/, ""); // rw-db-query-timeout: the leading limit tag is not part of the statement judged here
      log.push({ sql: s, args });
      if (/^INSERT INTO public\.attention_events/.test(s)) return Promise.resolve((rows.events ?? [{ id: 1 }]) as T[]);
      if (/^DELETE FROM public\.attention_events/.test(s)) return Promise.resolve((rows.deleted ?? []) as T[]);
      if (/FROM public\.attention_prefs/.test(s)) return Promise.resolve((rows.prefs ?? []) as T[]);
      if (/FROM public\.attention_untracked/.test(s)) return Promise.resolve((rows.untracked ?? []) as T[]);
      if (/count\(\*\)/.test(s)) return Promise.resolve([{ n: 0 }] as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: (fn) => fn(db),
  };
  return { db, log };
}
const entry = (registry: string, key: string) => ({ registry, key, version: 1, label: key, definition: {}, retired_at: null, superseded_by: null });
const REG = [
  ...["open", "minutes", "cite", "search", "research", "discuss", "save"].map((k) => entry("attention_kinds", k)),
  ...["off", "on", "paused"].map((k) => entry("attention_states", k)),
];
function reader(db: Db) {
  const r = new RegistryReader(db);
  // deno-lint-ignore no-explicit-any
  (r as any).all = () => Promise.resolve(REG);
  return r;
}
const writes = (log: { sql: string; args: unknown[] }[]) => log.filter((l) => /^(INSERT INTO|UPDATE public|DELETE FROM)/i.test(l.sql));

Deno.test("A1: an event is one INSERT that itself checks the switch is on and the topic is not untracked, scoped to the seam's subject", async () => {
  const { db, log } = recorder();
  const r = await recordEvents(db, reader(db), A, [{ topic: "rust", kind: "open", count: 1 }]);
  assertEquals(r.recorded, 1);
  const w = writes(log);
  assertEquals(w.length, 1);
  assertEquals(w[0].args[0], "user-a");
  assert(/FROM public\.attention_prefs p WHERE p\.owner_sub = \$1 AND p\.state = 'on'/.test(w[0].sql), "off, paused and never-asked write nothing: " + w[0].sql);
  assert(/NOT EXISTS \(SELECT 1 FROM public\.attention_untracked u WHERE u\.owner_sub = \$1 AND u\.topic = e\.topic\)/.test(w[0].sql), "an untracked topic writes nothing: " + w[0].sql);
  assert(!/UPDATE|DO UPDATE/i.test(w[0].sql), "append-only");
});

Deno.test("A1b: with tracking off, paused or an untracked topic the statement inserts nothing and recorded is 0", async () => {
  const { db } = recorder({ events: [] });
  assertEquals((await recordEvents(db, reader(db), A, [{ topic: "rust", kind: "open", count: 1 }])).recorded, 0);
});

Deno.test("A2: a kind the registry does not know is refused before anything is written", async () => {
  const { db, log } = recorder();
  await assertRejects(() => recordEvents(db, reader(db), A, [{ topic: "rust", kind: "keystroke", count: 1 }]), UnregisteredValue);
  assertEquals(writes(log).length, 0);
});

Deno.test("A3: every read and write names owner_sub in SQL; a second person's rows are never selected, counted or deleted", async () => {
  const { db, log } = recorder();
  await getAttention(db, B);
  await setAttentionState(db, reader(db), B, "on");
  await markUntracked(db, B, "rust");
  await unmarkUntracked(db, B, "rust");
  await clearHistory(db, B);
  await recordEvents(db, reader(db), B, [{ topic: "rust", kind: "open", count: 1 }]);
  assert(log.length >= 6);
  for (const l of log) {
    assert(/owner_sub|\$1/.test(l.sql), l.sql);
    assertEquals(l.args[0], "user-b", l.sql);
  }
  for (const l of log.filter((x) => /^(SELECT|DELETE)/.test(x.sql))) assert(/owner_sub = \$1/.test(l.sql), l.sql);
});

Deno.test("A4: Clear history deletes only the caller's events and reports how many; the typed phrase is the schema's", async () => {
  const { db, log } = recorder({ deleted: [{ id: 1 }, { id: 2 }, { id: 3 }] });
  assertEquals(await clearHistory(db, A), 3);
  assertEquals(log[0].sql, "DELETE FROM public.attention_events WHERE owner_sub = $1 RETURNING id");
  assertEquals(AttentionClear.safeParse({ confirm: "clear history" }).success, true);
  for (const bad of [{}, { confirm: "" }, { confirm: "yes" }, { confirm: "Clear history" }, { confirm: "clear history", user: "b" }]) {
    assertEquals(AttentionClear.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

Deno.test("A5: retention deletes events older than 12 weeks, of every person, and nothing newer", async () => {
  assertEquals(RETENTION_WEEKS, 12);
  const { db, log } = recorder({ deleted: [{ id: 9 }] });
  assertEquals(await purgeOlderThan(db), 1);
  assertEquals(log[0].sql, "DELETE FROM public.attention_events WHERE at < now() - make_interval(weeks => $1) RETURNING id");
  assertEquals(log[0].args, [12]);
});

Deno.test("A6: the state starts off and unasked; reading it never names the owner", async () => {
  const { db } = recorder();
  const s = await getAttention(db, A);
  assertEquals(s.state, "off");
  assertEquals(s.asked, false);
  assertEquals(s.rows, 0);
  assertEquals(s.untracked, []);
  assert(!("owner_sub" in s));
  const on = recorder({ prefs: [{ state: "paused" }], untracked: [{ topic: "rust" }] });
  const p = await getAttention(on.db, A);
  assertEquals([p.state, p.asked, p.untracked], ["paused", true, ["rust"]]);
});

Deno.test("A7: switching on is an upsert of the caller's own row; the state is a registry key", async () => {
  const { db, log } = recorder({ prefs: [{ state: "on" }] });
  await setAttentionState(db, reader(db), A, "on");
  const w = writes(log);
  assertEquals(w.length, 1);
  assert(/ON CONFLICT \(owner_sub\) DO UPDATE SET state = EXCLUDED\.state, updated_at = now\(\)/.test(w[0].sql), w[0].sql);
  assertEquals(w[0].args, ["user-a", "on"]);
  await assertRejects(() => setAttentionState(db, reader(db), A, "sometimes"), UnregisteredValue);
});

Deno.test("A8: a body holds no free text: topic is a slug, count a small integer, no user field, strict", () => {
  const ok = { events: [{ topic: "machine-learning", kind: "minutes", count: 5 }] };
  assertEquals(AttentionEvents.safeParse(ok).success, true);
  const ev = ok.events[0];
  for (
    const bad of [
      { events: [] },
      { events: Array.from({ length: 51 }, () => ev) },
      { events: [{ ...ev, topic: "has space" }] },
      { events: [{ ...ev, topic: "A big sentence the person typed" }] },
      { events: [{ ...ev, topic: "x".repeat(81) }] },
      { events: [{ ...ev, topic: "" }] },
      { events: [{ ...ev, topic: "a\u0000b" }] },
      { events: [{ ...ev, count: 0 }] },
      { events: [{ ...ev, count: 1441 }] },
      { events: [{ ...ev, count: 1.5 }] },
      { events: [{ ...ev, text: "anything" }] },
      { events: [{ ...ev, at: "2020-01-01T00:00:00Z" }] },
      { events: [{ ...ev, owner_sub: "user-b" }] },
      { ...ok, user: "b" },
    ]
  ) assertEquals(AttentionEvents.safeParse(bad).success, false, JSON.stringify(bad).slice(0, 90));
  assertEquals(AttentionStateSet.safeParse({ state: "on" }).success, true);
  assertEquals(AttentionStateSet.safeParse({ state: "on", user: "b" }).success, false);
  assert(NOTICE.counted.includes("opens") && NOTICE.counted.includes("minutes") && NOTICE.counted.includes("saves"));
  assert(/never kept/i.test(NOTICE.never_kept) && /no model/i.test(NOTICE.private));
});

Deno.test("A9: the contract document carries the routes, kinds and states are registries, none is an MCP tool, the request has no `at`", () => {
  const noDb: Db = { query: () => Promise.reject(new Error("no db")), tx: () => Promise.reject(new Error("no db")) };
  const app = createContractApp({
    db: noDb, registry: new RegistryReader(noDb), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")),
    chunk: () => [], mountsRoot: "/m", streamPollMs: 1000, log: () => {},
  });
  // deno-lint-ignore no-explicit-any
  const doc = openApiDocument(app) as any;
  const P = "/workbench/contract/attention";
  const ops = [doc.paths[P].get, doc.paths[`${P}/state`].put, doc.paths[`${P}/events`].post, doc.paths[`${P}/untracked`].put,
    doc.paths[`${P}/untracked`].delete, doc.paths[`${P}/history/clear`].post];
  for (const o of ops) assert(o && !o["x-mcp-tool"], "attention is never on the shared MCP surface");
  assertEquals(doc.components.schemas.AttentionEvent.properties.kind["x-registry"], "attention_kinds");
  assertEquals(doc.components.schemas.AttentionStateSet.properties.state["x-registry"], "attention_states");
  assertEquals(Object.keys(doc.components.schemas.AttentionEvent.properties).sort(), ["count", "kind", "topic"]);
  assertEquals(doc.components.schemas.AttentionEvents.additionalProperties, false);
});

Deno.test("A10: the attention routes are user-only: a service key reaches none of them", () => {
  for (const p of ["/workbench/contract/attention", "/workbench/contract/attention/state", "/workbench/contract/attention/events",
    "/workbench/contract/attention/untracked", "/workbench/contract/attention/history/clear"]) assert(USER_ONLY.test(p), p);
  assertEquals(USER_ONLY.test("/workbench/contract/attentions"), false);
});

Deno.test("A11: no model-call code reads the attention tables (static check over ALL of OB1 where the tree is present, else src)", async () => {
  // R5: the whole OB1 tree (docker/, integrations/, recipes/, ...), not only workbench/src. Inside the image build the tree is
  // not in the context, so only src is walked there; the lab and the worktree run walk everything.
  const ob1 = new URL("../../../../", import.meta.url);
  let whole = false;
  try {
    whole = (await Deno.stat(new URL("docker/docker-compose.yml", ob1))).isFile;
  } catch { /* image build: no OB1 tree */ }
  const hits = whole ? await findAttentionReaders(ob1) : (await findAttentionReaders(new URL("../", import.meta.url))).map((h) => "docker/workbench/src/" + h);
  assertEquals(hits, ["docker/workbench/src/contracts/repo/attention.ts"], "only the attention repository names the tables");
  const repo = await Deno.readTextFile(new URL("./repo/attention.ts", import.meta.url));
  assert(!/\b(fetch|embed|chat|litellm|completion|prompt)\b/i.test(repo.replace(/\/\/.*$/gm, "")), "the repository calls no model and no network");
});

Deno.test("A11b: the scan finds a planted reader in ANOTHER OB1 service, and skips tests and labs (R5)", async () => {
  const dir = await Deno.makeTempDir();
  try {
    for (const [p, body] of [
      ["docker/workbench/src/contracts/repo/attention.ts", "SELECT 1 FROM public.attention_events"],
      ["docker/other-service/src/reader.ts", "await rest('/attention_events?select=topic')"],
      ["integrations/x/read.py", "cur.execute('select * from attention_prefs')"],
      ["docker/other-service/src/reader_test.ts", "attention_events"],
      ["docker/workbench/contract-test/attention-mutants/M1.ts", "attention_events"],
      ["docker/workbench-app/test/a.test.tsx", "attention_events"],
    ] as const) {
      await Deno.mkdir(dir + "/" + p.slice(0, p.lastIndexOf("/")), { recursive: true });
      await Deno.writeTextFile(dir + "/" + p, body);
    }
    const hits = await findAttentionReaders(new URL("file:///" + dir.replaceAll("\\", "/") + "/"));
    assertEquals(hits, ["docker/other-service/src/reader.ts", "docker/workbench/src/contracts/repo/attention.ts", "integrations/x/read.py"]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("A12: migration files: slot 792 is mounted once, the revert undoes what the forward adds, no free-text column", async () => {
  let compose: string, fwd: string, rev: string, chk: string;
  try {
    const d = new URL("../../../", import.meta.url);
    compose = await Deno.readTextFile(new URL("docker-compose.yml", d));
    fwd = await Deno.readTextFile(new URL("init-attention.sql", d));
    rev = await Deno.readTextFile(new URL("revert-attention.sql", d));
    chk = await Deno.readTextFile(new URL("check-attention.sql", d));
  } catch {
    return; // inside the image the migrations are not in the build context
  }
  assert(compose.includes("./init-attention.sql:/docker-entrypoint-initdb.d/792-init-attention.sql:ro"));
  assertEquals((compose.match(/\/docker-entrypoint-initdb\.d\/792-/g) ?? []).length, 1);
  assert(/revert: .*revert-attention\.sql/.test(compose) && /fresh-volume/.test(compose) && /live: .*psql -f/.test(compose) && /check-attention\.sql/.test(compose));
  for (const t of ["attention_prefs", "attention_untracked", "attention_events"]) {
    assert(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${t}`).test(fwd), t);
    assert(new RegExp(`DROP TABLE IF EXISTS public\\.${t}`).test(rev), t);
  }
  const ev = fwd.match(/CREATE TABLE IF NOT EXISTS public\.attention_events \(([\s\S]*?)\n\);/)![1];
  const cols = [...ev.matchAll(/^\s{4}([a-z_]+)\s+(BIGINT|TEXT|INTEGER|TIMESTAMPTZ)\b/gm)].map((m) => `${m[1]}:${m[2]}`);
  assertEquals(cols, ["id:BIGINT", "owner_sub:TEXT", "topic:TEXT", "kind:TEXT", "count:INTEGER", "at:TIMESTAMPTZ"]);
  for (const c of ["topic", "kind"]) assert(new RegExp(`CHECK \\(${c} ~ '\\^`).test(ev), `${c} has a shape CHECK`);
  assert(/GRANT SELECT, INSERT, DELETE ON public\.attention_events/.test(fwd) && !/GRANT[^;]*UPDATE ON public\.attention_events/.test(fwd), "no UPDATE right");
  assert(/attention_events_no_update BEFORE UPDATE/.test(fwd));
  assert(fwd.includes("('attention_kinds',") && fwd.includes("('attention_states',") && rev.includes("'attention_kinds'") && rev.includes("'attention_states'"));
  assertEquals([...fwd.matchAll(/\('attention_kinds', '([a-z_]+)'/g)].map((m) => m[1]).sort(), ["cite", "discuss", "minutes", "open", "research", "save", "search"]);
  assert(!/(ALTER|CREATE (OR REPLACE )?TRIGGER|UPDATE) .*public\.(sources|claims|tombstones|reference_records)/i.test(fwd), "no shared table is touched");
  assert(/ok/.test(chk) && !/\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER)\b/.test(chk.replace(/^--.*$/gm, "").replace(/'[^']*'/g, "")), "the check is read-only");
});

Deno.test("A13 (R2): the don't-track topic travels in a strict body, never the path; the old path routes are gone", () => {
  const noDb: Db = { query: () => Promise.reject(new Error("no db")), tx: () => Promise.reject(new Error("no db")) };
  const app = createContractApp({
    db: noDb, registry: new RegistryReader(noDb), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")),
    chunk: () => [], mountsRoot: "/m", streamPollMs: 1000, log: () => {},
  });
  // deno-lint-ignore no-explicit-any
  const doc = openApiDocument(app) as any;
  const P = "/workbench/contract/attention";
  assertEquals(Object.keys(doc.paths).filter((k) => k.startsWith(`${P}/untracked`)), [`${P}/untracked`], "no path parameter route is left");
  for (const m of ["put", "delete"]) {
    const o = doc.paths[`${P}/untracked`][m];
    assert(o, m);
    assert(!(o.parameters ?? []).some((p: { in: string }) => p.in === "path"), "no path parameter");
    assertEquals(o.requestBody.content["application/json"].schema.$ref, "#/components/schemas/AttentionTopicSet");
  }
  assertEquals(doc.components.schemas.AttentionTopicSet.additionalProperties, false);
  assertEquals(Object.keys(doc.components.schemas.AttentionTopicSet.properties), ["topic"]);
  assertEquals(AttentionTopicSet.safeParse({ topic: "gossip" }).success, true);
  for (const bad of [{}, { topic: "Has Space" }, { topic: "x".repeat(81) }, { topic: "gossip", owner_sub: "b" }, { topic: "gossip", user: "b" }, { topic: 5 }]) {
    assertEquals(AttentionTopicSet.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

Deno.test("A14 (R2): the notice says the don't-track list holds the topic references the person chose", () => {
  assert(/don't-track list/.test(NOTICE.untracked) && /topic references you chose/.test(NOTICE.untracked));
});

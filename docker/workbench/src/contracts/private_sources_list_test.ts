// deno test --allow-read --allow-env src/contracts/private_sources_list_test.ts - rw-private-sources-list (slot 801): GET /private/sources/list, with no database
// (a stand-in that behaves like private_sources_list_of: owner filter, kind filter, (created_at, id) DESC keyset, limit clamp inside).
// Acceptance cases covered here (the real-database two-identity lab is private_sources_list_integration_test.ts):
//   1  120 sources of both kinds with ties on created_at: paging through next sees each exactly once, newest first, for many limits;
//      kind filters; limit clamped; a cursor that does not parse gives the first page
//   2  privacy: B / an admin / an impersonating admin / the mcp lane / a service / anonymous get the SAME empty page an owner with none
//      gets (byte for byte but sign_in_required), with no count, no total and NO database call; an extra sub/owner/user is ignored
//   3  every answer (empty, error, bad parameter) carries Cache-Control: no-store, private and no ETag / Last-Modified
//   4  not an MCP tool; the response keys carry no count
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import type { Identity } from "../middleware/identity.ts";
import type { PrivateViewConfig } from "../identity/private_view.ts";

const A = "lab-owner-aaaa-0001";
const B = "lab-bee-0002";
const C = "lab-cee-0003";
type Src = { id: string; owner: string; us: bigint; kind: "email" | "podcast" | "other"; title: string };
const BASE = 1_760_000_000_000_000n;
const uuid = (n: number) => `f5000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// A: 120 sources, alternating email / podcast (every 10th "other"); created_at in groups of 3 that are TIED, plus a few inside one millisecond
const A_ROWS: Src[] = Array.from({ length: 120 }, (_, i) => ({
  id: uuid(i + 1), owner: A, us: BASE + BigInt(Math.floor(i / 3)) * 1_000_000n + (i % 7 === 0 ? BigInt(i % 3) * 100n : 0n),
  kind: i % 10 === 9 ? "other" : i % 2 === 0 ? "email" : "podcast", title: `MARK-A source ${i + 1}`,
}));
const C_ROWS: Src[] = [{ id: uuid(900), owner: C, us: BASE + 5n, kind: "email", title: "MARK-C only source" }];
const txt = (us: bigint) => {
  const ms = new Date(Number(us / 1000n)).toISOString().replace("T", " ").replace("Z", "");
  return `${ms.slice(0, 19)}.${String(us % 1_000_000n).padStart(6, "0")}+00`;
};
const iso = (us: bigint) => new Date(Number(us / 1000n)).toISOString();
const parse = (s: string): bigint => {
  const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d)/.exec(s)!;
  return BigInt(Date.parse(`${m[1]}T${m[2]}Z`)) * 1000n + BigInt((m[3] ?? "").padEnd(6, "0"));
};

function rig(cfg: PrivateViewConfig, who: Identity | undefined, store: Src[] = [...A_ROWS, ...C_ROWS], boom = false) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (boom) return Promise.reject(new Error("boom MARK-A secret body"));
      if (!sql.includes("private_sources_list_of")) return Promise.resolve([] as T[]);
      const [sub, kind, beforeAt, beforeId, limit] = args as [string, string, string | null, string | null, number];
      let rows = store.filter((r) => r.owner === sub && (kind === "all" || kind === r.kind));
      rows.sort((x, y) => (x.us === y.us ? (x.id < y.id ? 1 : -1) : x.us < y.us ? 1 : -1));
      if (beforeAt !== null) {
        const at = parse(String(beforeAt));
        rows = rows.filter((r) => r.us < at || (r.us === at && r.id < String(beforeId ?? "ffffffff-ffff-ffff-ffff-ffffffffffff")));
      }
      const n = Math.min(200, Math.max(1, Number(limit) || 50));
      return Promise.resolve(rows.slice(0, n).map((r) => ({
        id: r.id, title: r.title, kind: r.kind, created_at: iso(r.us), cursor_at: txt(r.us), snippet: `body of ${r.title}`,
      })) as unknown as T[]);
    },
    tx: () => Promise.reject(new Error("no tx here")),
  };
  const app = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("never")),
    chunk: () => [], mountsRoot: "/mounts", streamPollMs: 1000, log: () => {}, privateEmbed: null, privateView: cfg,
  });
  const outer = new Hono();
  outer.use("*", async (c, next) => { if (who) c.set("identity" as never, who as never); await next(); });
  outer.route("/", app);
  const get = async (p: string) => {
    const r = await outer.request(p);
    return { status: r.status, headers: r.headers, text: await r.text() };
  };
  return { get, calls };
}

const id = (o: Partial<Identity>): Identity => ({ sub: A, actor: A, name: "a", key: A, kind: "user", admin: false, impersonating: null, ...o });
const ON: PrivateViewConfig = { signIn: true, defaultSub: "" };
const OFF: PrivateViewConfig = { signIn: false, defaultSub: A };
const LIST = "/workbench/contract/private/sources/list";

async function walk(r: ReturnType<typeof rig>, extra: string, limit: number) {
  const seen: { id: string; kind: string; created_at: string }[] = [];
  let before = "";
  for (let p = 0; p < 400; p++) {
    const res = await r.get(`${LIST}?limit=${limit}${extra}${before ? `&before=${encodeURIComponent(before)}` : ""}`);
    assertEquals(res.status, 200, res.text);
    const body = JSON.parse(res.text);
    assertEquals(body.private, true);
    for (const row of body.sources) {
      assert(!("cursor_at" in row), "the full-precision stamp stays internal");
      seen.push(row);
    }
    if (body.next === null) break;
    assert(/^[A-Za-z0-9_-]+$/.test(body.next), "opaque token");
    before = body.next;
  }
  return seen;
}

Deno.test("case 1: A pages all 120 sources exactly once, newest first, for several limits (tied created_at included)", async () => {
  const r = rig(ON, id({}));
  for (const limit of [1, 7, 50, 119, 120, 121, 200]) {
    const seen = await walk(r, "", limit);
    assertEquals(seen.length, 120, `limit=${limit}: saw ${seen.length}`);
    assertEquals(new Set(seen.map((s) => s.id)).size, 120, `limit=${limit}: each exactly once`);
    for (let i = 1; i < seen.length; i++) assert(seen[i - 1].created_at >= seen[i].created_at, `limit=${limit}: newest first at ${i}`);
  }
  // a tie group really exists in the fixture, and the walk with limit 1..4 crossed it
  assert(new Set(A_ROWS.map((s) => s.us)).size < A_ROWS.length);
});

Deno.test("case 1: kind=email and kind=podcast filter; kind=all includes other; an unknown kind is all", async () => {
  const r = rig(ON, id({}));
  const email = await walk(r, "&kind=email", 13);
  const pod = await walk(r, "&kind=podcast", 13);
  const all = await walk(r, "&kind=all", 13);
  assertEquals(email.length, A_ROWS.filter((s) => s.kind === "email").length);
  assertEquals(pod.length, A_ROWS.filter((s) => s.kind === "podcast").length);
  assert(email.every((s) => s.kind === "email") && pod.every((s) => s.kind === "podcast"));
  assertEquals(all.length, 120);
  assertEquals((await walk(r, "&kind=bogus", 50)).length, 120);
  assertEquals((await walk(r, "&kind=other", 50)).length, 120, "other is not a filter word: all");
});

Deno.test("case 1: limit is clamped (default 50, max 200, min 1); a cursor that does not parse gives the first page", async () => {
  const r = rig(ON, id({}));
  const n = async (q: string) => JSON.parse((await r.get(`${LIST}${q}`)).text).sources.length;
  assertEquals(await n(""), 50);
  assertEquals(await n("?limit=9999"), 120);
  assertEquals(r.calls[r.calls.length - 1].args[4], 200, "the database is asked for at most 200");
  assertEquals(await n("?limit=0"), 50);
  assertEquals((await r.get(`${LIST}?limit=-5`)).status, 400);
  assertEquals((await r.get(`${LIST}?limit=abc`)).status, 400, "a limit that is not 1-4 digits is the schema's 400 (never a query)");
  for (const bad of ["x", "!!!", "' OR 1=1 --", "2026-01-01T00:00:00Z,f5000000-0000-4000-8000-000000000001", "A".repeat(200)]) {
    const first = JSON.parse((await r.get(`${LIST}?limit=3&before=${encodeURIComponent(bad)}`)).text);
    assertEquals(first.sources.length, 3);
    assertEquals(first.sources[0].id, JSON.parse((await r.get(`${LIST}?limit=3`)).text).sources[0].id, "the first page");
  }
});

Deno.test("case 1: a row carries id, title, kind, created_at and a snippet; no other key", async () => {
  const body = JSON.parse((await rig(ON, id({})).get(`${LIST}?limit=1`)).text);
  assertEquals(Object.keys(body).sort(), ["next", "private", "sources"]);
  assertEquals(Object.keys(body.sources[0]).sort(), ["created_at", "id", "kind", "snippet", "title"]);
});

Deno.test("case 1: the default identity with sign-in off is the owner", async () => {
  const r = rig(OFF, id({ kind: "default" }));
  assertEquals((await walk(r, "", 50)).length, 120);
});

const NONOWNER: [string, PrivateViewConfig, Identity | undefined][] = [
  ["an admin impersonating A", ON, id({ actor: "lab-admin-0003", admin: true, impersonating: { reason: "x", since: "now" } })],
  ["openbrain-mcp on behalf of A", ON, id({ kind: "on-behalf", actor: "service:mcp" })],
  ["a service key", ON, id({ sub: "service:internal", actor: "service:internal", kind: "service" })],
  ["anonymous", ON, id({ sub: "anonymous:", actor: "anonymous:", kind: "anonymous" })],
  ["no seam (sign-in on)", ON, undefined],
  ["the default identity while sign-in is on", ON, id({ kind: "default" })],
  ["a header identity naming A (sign-in off)", OFF, id({ kind: "header" })],
  ["no seam (sign-in off)", OFF, undefined],
];

Deno.test("case 2: B (signed in, owns none) and an admin who is not the owner get the empty page an owner with none gets, byte for byte", async () => {
  const ownerWithNone = await rig(ON, id({ sub: B, actor: B, key: B })).get(LIST);
  assertEquals(ownerWithNone.text, JSON.stringify({ private: true, sources: [], next: null }));
  for (const [name, who] of [["B", id({ sub: B, actor: B, key: B })], ["a non-owner admin", id({ sub: "lab-admin-0003", actor: "lab-admin-0003", admin: true })]] as const) {
    const r = rig(ON, who);
    const res = await r.get(`${LIST}?sub=${A}&owner_sub=${A}&owner=${A}&user=${A}&kind=email&limit=200`);
    assertEquals([res.status, res.text], [200, ownerWithNone.text], name);
    assert(r.calls.every((c) => c.args[0] === B || c.args[0] === "lab-admin-0003"), `${name}: queries name the caller only, never A`);
    assert(!res.text.includes("MARK-A"));
  }
});

Deno.test("case 2: every non-owner lane gets the empty page (sign_in_required only where the existing routes give it), with NO database call", async () => {
  const empty = JSON.stringify({ private: true, sources: [], next: null });
  for (const [name, cfg, who] of NONOWNER) {
    const r = rig(cfg, who);
    const res = await r.get(`${LIST}?sub=${A}&owner_sub=${A}&owner=${A}&user=${A}&before=${encodeURIComponent("x")}`);
    assertEquals(res.status, 200, name);
    const body = JSON.parse(res.text);
    const { sign_in_required: sir, ...rest } = body;
    assertEquals(JSON.stringify(rest), empty, `${name}: the same empty page`);
    assertEquals(sir === true, cfg.signIn && who?.kind !== "user", `${name}: sign_in_required as on the other routes`);
    assertEquals(r.calls.length, 0, `${name}: no database call`);
    assert(!res.text.includes("MARK-A") && !/total|count|has_more|more/.test(Object.keys(body).join(",")), `${name}: no marker, no count`);
  }
});

Deno.test("case 2: C sees only C's one source; an extra sub/owner/user parameter is ignored", async () => {
  const r = rig(ON, id({ sub: C, actor: C, key: C }));
  const res = JSON.parse((await r.get(`${LIST}?sub=${A}&owner=${A}&user=${A}&owner_sub=${A}`)).text);
  assertEquals(res.sources.map((s: { id: string }) => s.id), [uuid(900)]);
  assertEquals(res.next, null);
  assert(!JSON.stringify(res).includes("MARK-A"));
  assert(r.calls.every((c) => c.args[0] === C));
});

Deno.test("case 3: every answer is no-store, private with no ETag / Last-Modified (empty, error and bad-parameter answers included)", async () => {
  const probes: [string, ReturnType<typeof rig>][] = [
    ["owner page", rig(ON, id({}))], ["non-owner", rig(ON, id({ sub: B, actor: B, key: B }))], ["service", rig(ON, id({ sub: "service:x", actor: "service:x", kind: "service" }))],
    ["no seam", rig(ON, undefined)], ["database error", rig(ON, id({}), undefined, true)],
  ];
  for (const [name, r] of probes) {
    for (const q of ["", "?limit=3", "?limit=notanumber", "?kind=email&before=zzz", "?limit=99999999"]) {
      const res = await r.get(`${LIST}${q}`);
      assertEquals(res.headers.get("cache-control"), "no-store, private", `${name} ${q} (status ${res.status})`);
      assertEquals(res.headers.get("etag"), null, `${name} ${q}: no ETag`);
      assertEquals(res.headers.get("last-modified"), null, `${name} ${q}: no Last-Modified`);
    }
  }
  const err = await rig(ON, id({}), undefined, true).get(LIST);
  assert(!err.text.includes("MARK-A") && !err.text.includes("secret body"), "an error never repeats the body text");
});

Deno.test("case 4: not an MCP tool, and no response key is a count or a total", async () => {
  const tools = await Deno.readTextFile(new URL("./generated/mcp-tools.json", import.meta.url));
  assert(!/privateSourcesList|sources\/list/.test(tools));
  const spec = JSON.parse(await Deno.readTextFile(new URL("./generated/openapi.json", import.meta.url)));
  const op = spec.paths["/workbench/contract/private/sources/list"].get;
  assertEquals(op.operationId, "privateSourcesList");
  assert(!("x-mcp-tool" in op), "no x-mcp-tool");
  assertEquals(Object.keys(spec.paths["/workbench/contract/private/sources/list"]), ["get"], "GET only");
});

// case 4 (no leak sideways): the list is reachable only through its own route. A tripwire over src/: the database function and the repo
// function are named in exactly the repo and the route of the private view, and nowhere a shared read, search, wiki, digest, room or MCP
// tool could call them.
Deno.test("case 4: only repo/private.ts and routes/private.ts name the list function (no shared read, search, wiki, digest, room or MCP tool reaches it)", async () => {
  const root = new URL("../", import.meta.url);
  const hits: string[] = [];
  async function walk(dir: URL) {
    for await (const e of Deno.readDir(dir)) {
      const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) { if (e.name !== "generated" && e.name !== "node_modules") await walk(u); continue; }
      if (!e.name.endsWith(".ts") || e.name.endsWith("_test.ts")) continue;
      const text = await Deno.readTextFile(u);
      if (/private_sources_list_of|sourcesList\b|privateSourcesList/.test(text)) hits.push(u.pathname.slice(root.pathname.length));
    }
  }
  await walk(root);
  assertEquals(hits.sort(), ["contracts/repo/private.ts", "contracts/routes/private.ts"]);
});

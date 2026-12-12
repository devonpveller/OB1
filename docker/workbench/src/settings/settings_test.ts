// rw-settings-store: the Settings routes over a fake database - what each route reads and writes, for whom,
// and what it refuses. The database's own guard (setting_problem, the trigger) is proven over a real
// database in settings_integration_test.ts.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import type { Db } from "../contracts/db.ts";
import type { RegistryReader } from "../contracts/registry.ts";
import { parseWrite, settingsRouter } from "./routes.ts";
import { identityConfig, type Identity } from "../middleware/identity.ts";
import { settingsAdmin } from "../contracts/routes/system.ts";

const KEYS: Record<string, Record<string, unknown>> = {
  "refinery.dormancy_days": { key: "refinery.dormancy_days", tier: "user", type: "integer", editable: true, store: "settings", tag: "on_server", default_value: 14, validation: { min: 1, max: 365 } },
  "digest.send_time": { key: "digest.send_time", tier: "user", type: "time", editable: false, store: "settings", default_value: "05:00", validation: {} },
  "ui.kept_query.runs": { key: "ui.kept_query.runs", tier: "user", type: "kept_query", editable: true, store: "settings", tag: "only_you", default_value: null, validation: { max_slots: 4 } },
  "ui.start_screen": { key: "ui.start_screen", tier: "user", type: "enum", editable: true, store: "settings", tag: "only_you", default_value: null, validation: { enum: ["home", "podcasts"] } },
  "ui.podcasts_tab": { key: "ui.podcasts_tab", tier: "user", type: "enum", editable: true, store: "settings", tag: "only_you", default_value: null, validation: { enum: ["all", "radios", "episodes", "progress", "failed", "pinned"] } },
  "research.max_fetch": { key: "research.max_fetch", tier: "admin", type: "integer", editable: false, store: "settings", default_value: 24, validation: {} },
  "test.shared_flag": { key: "test.shared_flag", tier: "admin", type: "boolean", editable: true, store: "settings", default_value: false, validation: {} },
};

function fakeDb() {
  const seen: { sql: string; args: unknown[] }[] = [];
  const rows = new Map<string, unknown>(); // owner|key -> value
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      seen.push({ sql, args });
      if (/FROM public\.settings_keys WHERE key = \$1/.test(sql)) return Promise.resolve(KEYS[String(args[0])] ? [KEYS[String(args[0])]] : []);
      if (/FROM public\.settings_keys WHERE tier = 'user'/.test(sql)) return Promise.resolve(Object.values(KEYS).filter((k) => k.tier === "user"));
      if (/FROM public\.settings_keys WHERE tier = 'admin'/.test(sql)) return Promise.resolve(Object.values(KEYS).filter((k) => k.tier === "admin"));
      if (/setting_problem/.test(sql)) {
        const v = JSON.parse(String(args[args.length - 1]));
        return Promise.resolve([{ p: typeof v === "number" && v > 365 ? "must be at most 365" : null }]);
      }
      if (/user_setting_clear/.test(sql)) {
        rows.delete(`${args[0]}|${args[1]}`);
        return Promise.resolve([{}]);
      }
      if (/FROM public\.user_setting_tombstones/.test(sql)) return Promise.resolve([]);
      if (/user_setting_set/.test(sql)) {
        rows.set(`${args[0]}|${args[1]}`, JSON.parse(String(args[2])));
        return Promise.resolve([{}]);
      }
      if (/FROM public\.user_settings WHERE owner_sub = \$1 AND key = \$2/.test(sql)) {
        const v = rows.get(`${args[0]}|${args[1]}`);
        return Promise.resolve(v === undefined ? [] : [{ value: v, version: 1, updated_at: "t", updated_by: args[0] }]);
      }
      if (/FROM public\.user_settings WHERE owner_sub = \$1/.test(sql)) {
        return Promise.resolve([...rows].filter(([k]) => k.startsWith(`${args[0]}|`)).map(([k, v]) => ({ key: k.split("|")[1], value: v, version: 1, updated_at: "t", updated_by: null })));
      }
      if (/admin_setting_write/.test(sql)) {
        rows.set(`admin|${args[1]}`, JSON.parse(String(args[2])));
        return Promise.resolve([]);
      }
      if (/FROM public\.contract_settings WHERE key = \$1/.test(sql)) {
        const v = rows.get(`admin|${args[0]}`);
        return Promise.resolve(v === undefined ? [] : [{ value: v, version: 1, updated_at: "t", updated_by: null }]);
      }
      return Promise.resolve([]);
    },
    tx: (fn: (d: Db) => Promise<unknown>) => fn(db),
  } as never;
  return { db, seen, rows };
}

// the router with a fixed identity per request (the seam's job in the app): header X-Who = sub, X-Kind, X-Admin
function app(db: Db) {
  const a = new Hono();
  a.use("*", async (c, next) => {
    const sub = c.req.header("x-who") ?? "operator";
    // x-actor: the admin acting as `sub` (actor differs from sub), with the seam's impersonating record
    const actor = c.req.header("x-actor") ?? sub;
    const who: Identity = { sub, actor, name: sub, key: sub, kind: (c.req.header("x-kind") ?? "default") as Identity["kind"], admin: c.req.header("x-admin") === "1",
      impersonating: actor !== sub ? { reason: "test", since: "t" } : null };
    c.set("identity" as never, who as never);
    await next();
  });
  a.route("/s", settingsRouter({ db, reg: {} as RegistryReader, mountsRoot: "/mounts" }));
  return a;
}
const put = (a: Hono, path: string, body: unknown, h: Record<string, string> = {}) =>
  a.request(path, { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json", ...h } });

Deno.test("parseWrite: a value is required; version is optional and whole", () => {
  assertEquals(typeof parseWrite(null), "string");
  assertEquals(typeof parseWrite({}), "string");
  assertEquals(typeof parseWrite({ value: null }), "string");
  assertEquals(typeof parseWrite({ value: 3, version: 1.5 }), "string");
  // rw-body-size-stall: a version over the database's INT is a 400 message, never a 500
  assertEquals(typeof parseWrite({ value: 3, version: 2147483648 }), "string");
  assertEquals(typeof parseWrite({ value: 3, version: Number.MAX_SAFE_INTEGER }), "string");
  assertEquals(parseWrite({ value: 3, version: 2147483647 }), { value: 3, version: 2147483647 });
  assertEquals(parseWrite({ value: 3 }), { value: 3, version: null });
  // round 2 (review D1): a NUL in a string or a key is a 400 with a reason, never a 500 from jsonb
  assert(String(parseWrite({ value: "a\u0000b" })).includes("NUL"));
  assert(String(parseWrite({ value: { "k\u0000": 1 } })).includes("NUL"));
  assertEquals(parseWrite({ value: "a\\u0000b" }), { value: "a\\u0000b", version: null }); // the six characters, not a NUL
  assertEquals(parseWrite({ value: false, version: 0 }), { value: false, version: 0 });
});

Deno.test("S-U1: two users' values for the same key are each their own; neither route names another owner", async () => {
  const { db, seen } = fakeDb();
  const a = app(db);
  assertEquals((await put(a, "/s/refinery.dormancy_days", { value: 3 }, { "x-who": "alice" })).status, 200);
  assertEquals((await put(a, "/s/refinery.dormancy_days", { value: 30 }, { "x-who": "bob" })).status, 200);
  const al = await (await a.request("/s", { headers: { "x-who": "alice" } })).json();
  const bo = await (await a.request("/s", { headers: { "x-who": "bob" } })).json();
  assertEquals(al.settings.find((s: { key: string }) => s.key === "refinery.dormancy_days").value, 3);
  assertEquals(bo.settings.find((s: { key: string }) => s.key === "refinery.dormancy_days").value, 30);
  // every user-tier statement was scoped to the request's own subject
  for (const q of seen.filter((x) => /user_setting|user_settings/.test(x.sql))) assert(q.args[0] === "alice" || q.args[0] === "bob", q.sql);
  // a body naming another owner is ignored: the owner is the seam's subject
  await put(a, "/s/refinery.dormancy_days", { value: 7, owner_sub: "bob" }, { "x-who": "alice" });
  const bo2 = await (await a.request("/s", { headers: { "x-who": "bob" } })).json();
  assertEquals(bo2.settings.find((s: { key: string }) => s.key === "refinery.dormancy_days").value, 30);
});

Deno.test("S-U2: a non-admin's PUT of an admin key is refused (both doors) and nothing is written", async () => {
  const { db, seen } = fakeDb();
  const a = app(db);
  const h = { "x-who": "bob", "x-kind": "header" }; // a header user that is not the default subject: not an admin
  assertEquals((await put(a, "/s/admin/test.shared_flag", { value: true }, h)).status, 403);
  assertEquals((await a.request("/s/admin", { headers: h })).status, 403);
  assertEquals((await a.request("/s/admin/test.shared_flag", { method: "DELETE", headers: h })).status, 403);
  // rwr-settings-shell: through the USER door an admin key is a key that does not exist (404, the same words), so a
  // non-admin cannot learn which admin keys exist; the admin is still told where to go (403)
  const real = await put(a, "/s/test.shared_flag", { value: true }, h);
  const none = await put(a, "/s/test.no_such_key", { value: true }, h);
  assertEquals(real.status, 404);
  assertEquals((await real.json()).error, "test.shared_flag is not a setting");
  assertEquals(none.status, 404);
  assertEquals((await none.json()).error, "test.no_such_key is not a setting");
  assertEquals((await a.request("/s/test.shared_flag", { method: "DELETE", headers: h })).status, 404);
  assertEquals((await put(a, "/s/test.shared_flag", { value: true }, { "x-who": "root", "x-kind": "user", "x-admin": "1" })).status, 403);
  assertEquals(seen.some((x) => /contract_settings|admin_setting_|user_setting_set/.test(x.sql) && /INSERT|DELETE|admin_setting_write|admin_setting_clear|user_setting_set/.test(x.sql)), false);
  // the GET says so: no Admin section for this user
  assertEquals((await (await a.request("/s", { headers: h })).json()).admin, false);
});

Deno.test("S-U3: the admin writes an editable admin key; a read-only key is refused for everyone", async () => {
  const { db, rows } = fakeDb();
  const a = app(db);
  const adm = { "x-who": "root", "x-kind": "user", "x-admin": "1" };
  assertEquals((await put(a, "/s/admin/test.shared_flag", { value: true }, adm)).status, 200);
  assertEquals(rows.get("admin|test.shared_flag"), true);
  assertEquals((await put(a, "/s/admin/research.max_fetch", { value: 99 }, adm)).status, 409);
  assertEquals((await put(a, "/s/digest.send_time", { value: "06:00" }, adm)).status, 409);
  assertEquals((await put(a, "/s/admin/refinery.dormancy_days", { value: 5 }, adm)).status, 400); // a user key is not written as shared
  assertEquals((await (await a.request("/s", { headers: adm })).json()).admin, true);
});

Deno.test("S-U4: a value failing the registry's validation is refused (400) and not written; an unknown key is 404", async () => {
  const { db, rows } = fakeDb();
  const a = app(db);
  const r = await put(a, "/s/refinery.dormancy_days", { value: 400 }, { "x-who": "alice" });
  assertEquals(r.status, 400);
  assert(String((await r.json()).error).includes("at most 365"));
  assertEquals(rows.size, 0);
  assertEquals((await put(a, "/s/nope.nothing", { value: 1 })).status, 404);
  assertEquals((await put(a, "/s/BAD KEY", { value: 1 })).status, 400);
});

Deno.test("S-U5: DELETE puts my value back to the default (the service's env value / code default)", async () => {
  const { db } = fakeDb();
  const a = app(db);
  await put(a, "/s/refinery.dormancy_days", { value: 3 }, { "x-who": "alice" });
  const d = await (await a.request("/s/refinery.dormancy_days", { method: "DELETE", headers: { "x-who": "alice" } })).json();
  assertEquals([d.value, d.is_default, d.default], [null, true, 14]);
});

Deno.test("settingsAdmin: with sign-in off the default subject is the admin (single-user mode); a header user, a service are not", () => {
  const cfg = identityConfig(() => undefined); // nothing configured: sign-in off, default subject "operator"
  const id = (o: Partial<Identity>): Identity => ({ sub: "operator", actor: "operator", name: "", key: "", kind: "default", admin: false, impersonating: null, ...o });
  assertEquals(settingsAdmin(id({}), cfg), true);
  assertEquals(settingsAdmin(id({ sub: "bob", kind: "header" }), cfg), false);
  assertEquals(settingsAdmin(id({ sub: "service:digest", kind: "service" }), cfg), false);
});

Deno.test("settingsAdmin (400-A4): in header mode a header equal to WORKSPACE_DEFAULT_SUB is a header user, not the admin; no header is still the default subject", async () => {
  const env: Record<string, string> = { WORKSPACE_IDENTITY_HEADER: "X-Test-Sub", WORKSPACE_DEFAULT_SUB: "owner-sub" };
  const cfg = identityConfig((k: string) => env[k]);
  const { resolveIdentity } = await import("../middleware/identity.ts");
  const named = await resolveIdentity((n) => (n.toLowerCase() === "x-test-sub" ? "owner-sub" : undefined), cfg);
  assertEquals([named.kind, named.sub], ["header", "owner-sub"]);
  assertEquals(settingsAdmin(named, cfg), false);
  const other = await resolveIdentity((n) => (n.toLowerCase() === "x-test-sub" ? "bob" : undefined), cfg);
  assertEquals(settingsAdmin(other, cfg), false);
  const none = await resolveIdentity(() => undefined, cfg);
  assertEquals([none.kind, none.sub], ["default", "owner-sub"]);
  assertEquals(settingsAdmin(none, cfg), true);
});

// rwr-ui-state-keys: the four UI state keys ride the same routes. A stale version (the database's 40001) is a 409
// that changes nothing; a user's PUT is always the seam's subject's, whatever the body names.
Deno.test("UI-1: a PUT of a ui key passes the seam's subject and the caller's version; a stale one (40001) is a 409; the body cannot name an owner", async () => {
  const calls: unknown[][] = [];
  const key = { key: "ui.locked_document", tier: "user", type: "string", editable: true, store: "settings", default_value: null, validation: { max_len: 400 } };
  const db = {
    query: (sql: string, args: unknown[] = []) => {
      if (/FROM public\.settings_keys WHERE key = \$1/.test(sql)) return Promise.resolve([key]);
      if (/setting_problem/.test(sql)) return Promise.resolve([{ p: null }]);
      if (/user_setting_set/.test(sql)) {
        calls.push(args);
        if (args[4] === 1) return Promise.reject({ fields: { code: "40001", message: "the setting changed since it was read (version 2, not 1)" } });
        return Promise.resolve([{}]);
      }
      return Promise.resolve([]);
    },
    tx: (fn: (d: Db) => Promise<unknown>) => fn(db),
  } as never as Db;
  const a = app(db);
  const ok = await put(a, "/s/ui.locked_document", { value: "documents/x/a.md", version: 0, owner_sub: "bob" }, { "x-who": "alice" });
  assertEquals(ok.status, 200);
  assertEquals(calls[0][0], "alice", "the owner is the seam's subject, not the body's");
  assertEquals(calls[0][4], 0, "the caller's version reaches the versioned write");
  const stale = await put(a, "/s/ui.locked_document", { value: "documents/x/b.md", version: 1 }, { "x-who": "alice" });
  assertEquals(stale.status, 409);
  assert(String((await stale.json()).error).includes("changed since it was read"));
});

// rwr-ui-state-keys round 2 (F3): DELETE carries the version; a stale one (the database's 40001) is a 409; junk is a 400.
Deno.test("UI-2: DELETE ?version=N reaches user_setting_clear with the seam's subject and N; stale (40001) -> 409; a non-number -> 400; none -> unversioned", async () => {
  const calls: unknown[][] = [];
  const key = { key: "ui.locked_document", tier: "user", type: "string", editable: true, store: "settings", default_value: null, validation: {} };
  const db = {
    query: (sql: string, args: unknown[] = []) => {
      if (/FROM public\.settings_keys WHERE key = \$1/.test(sql)) return Promise.resolve([key]);
      if (/user_setting_clear/.test(sql)) {
        calls.push(args);
        if (args[2] === 1) return Promise.reject({ fields: { code: "40001", message: "the setting changed since it was read (version 2, not 1)" } });
        return Promise.resolve([{}]);
      }
      return Promise.resolve([]);
    },
    tx: (fn: (d: Db) => Promise<unknown>) => fn(db),
  } as never as Db;
  const a = app(db);
  const del = (q: string) => a.request(`/s/ui.locked_document${q}`, { method: "DELETE", headers: { "x-who": "alice" } });
  assertEquals((await del("?version=2")).status, 200);
  assertEquals(calls[0], ["alice", "ui.locked_document", 2]);
  assertEquals((await del("?version=1")).status, 409);
  assertEquals((await del("?version=abc")).status, 400);
  assertEquals((await del("?version=-1")).status, 400);
  assertEquals((await del("")).status, 200);
  assertEquals(calls.at(-1), ["alice", "ui.locked_document", null]);
  assertEquals(calls.length, 3, "a refused (400) delete never reached the database");
});

// rwr-r3-memory, fix round 1 (Case 11): while an admin ACTS AS a person (the seam: actor != sub, impersonating set) the person's kept search
// queries (type kept_query) are neither read nor written: the list answers them as never stored, a write or a delete is refused "not kept"
// with a fixed message (never the text), and nothing reaches the store. The labs sign in by header and cannot impersonate, so this is proven
// here over the routes with the seam's identity injected (the same identity shape identityOf returns), not over forward-auth.
const KEPT = "ui.kept_query.runs";
const keptValue = { slots: { general: { q: "ALPHA-PRIVATE-QUERY", recent: ["ALPHA-PRIVATE-QUERY"] } } };
const keptRow = (j: { settings: { key: string }[] }) => j.settings.find((s) => s.key === KEPT) as unknown as { value: unknown; is_default: boolean; version: number; updated_at: unknown };

Deno.test("KA1: a person reads their own kept queries; an admin acting as them is told there are none", async () => {
  const { db } = fakeDb();
  const a = app(db);
  assertEquals((await put(a, `/s/${KEPT}`, { value: keptValue }, { "x-who": "alice" })).status, 200);
  const own = keptRow(await (await a.request("/s", { headers: { "x-who": "alice" } })).json());
  assertEquals(own.value, keptValue);
  const acting = await a.request("/s", { headers: { "x-who": "alice", "x-actor": "admin-1", "x-admin": "1" } });
  const text = await acting.text();
  assert(!text.includes("ALPHA-PRIVATE-QUERY"), "the acting admin's list holds none of alice's query text");
  const row = keptRow(JSON.parse(text));
  assertEquals([row.value, row.is_default, row.version, row.updated_at], [null, true, 0, null]);
  // the person's other settings are unchanged for the acting admin (only the kept queries are withheld)
  assertEquals((JSON.parse(text).settings as { key: string }[]).map((s) => s.key).includes("refinery.dormancy_days"), true);
});

Deno.test("KA2: under act-as a write or a delete of a kept-query key is refused 'not kept', stores nothing and says nothing of the text", async () => {
  const { db, seen, rows } = fakeDb();
  const a = app(db);
  assertEquals((await put(a, `/s/${KEPT}`, { value: keptValue }, { "x-who": "alice" })).status, 200);
  const before = seen.length;
  const w = await put(a, `/s/${KEPT}`, { value: { slots: { general: { q: "ADMIN-TYPED-THIS", recent: [] } } } }, { "x-who": "alice", "x-actor": "admin-1", "x-admin": "1" });
  assertEquals(w.status, 403);
  const wt = await w.text();
  assert(!wt.includes("ADMIN-TYPED-THIS") && !wt.includes("ALPHA-PRIVATE-QUERY"), wt);
  const d = await a.request(`/s/${KEPT}?version=1`, { method: "DELETE", headers: { "x-who": "alice", "x-actor": "admin-1", "x-admin": "1" } });
  assertEquals(d.status, 403);
  assert(!(await d.text()).includes("ALPHA-PRIVATE-QUERY"));
  // nothing reached the store: no statement after the refusals names user_setting_set / _clear, and alice's row is as she left it
  assertEquals(seen.slice(before).filter((x) => /user_setting_set|user_setting_clear|setting_problem/.test(x.sql)).length, 0);
  assertEquals(rows.get(`alice|${KEPT}`), keptValue);
  // an ordinary setting is still written under act-as exactly as before (the withholding is for kept queries only)
  assertEquals((await put(a, "/s/refinery.dormancy_days", { value: 5 }, { "x-who": "alice", "x-actor": "admin-1", "x-admin": "1" })).status, 200);
});

Deno.test("KA3: a person who is not acted as writes and deletes their kept queries as before", async () => {
  const { db, rows } = fakeDb();
  const a = app(db);
  assertEquals((await put(a, `/s/${KEPT}`, { value: keptValue }, { "x-who": "alice" })).status, 200);
  assertEquals((await a.request(`/s/${KEPT}`, { method: "DELETE", headers: { "x-who": "alice" } })).status, 200);
  assertEquals(rows.has(`alice|${KEPT}`), false);
});

// rwr-pod-listen (slot 814): ui.podcasts_tab is an ordinary per-user setting. Under act-as it behaves EXACTLY like ui.start_screen (only the kept_query
// type is withheld): it is read and written for the person acted as, and for nobody else.
Deno.test("PT1: ui.podcasts_tab is each person's own, and under act-as it behaves like ui.start_screen (read and written for the subject, nobody else)", async () => {
  const { db, rows } = fakeDb();
  const a = app(db);
  const acting = { "x-who": "alice", "x-actor": "admin-1", "x-admin": "1" };
  for (const [key, mine, other] of [["ui.podcasts_tab", "failed", "pinned"], ["ui.start_screen", "podcasts", "home"]] as const) {
    assertEquals((await put(a, `/s/${key}`, { value: mine }, { "x-who": "alice" })).status, 200, key);
    assertEquals((await put(a, `/s/${key}`, { value: other }, { "x-who": "bob" })).status, 200, key);
    assertEquals(rows.get(`alice|${key}`), mine, key);
    assertEquals(rows.get(`bob|${key}`), other, key); // bob's write never lands on alice
    const read = async (h: Record<string, string>) => (await (await a.request("/s", { headers: h })).json()).settings.find((x: { key: string }) => x.key === key);
    assertEquals((await read({ "x-who": "alice" })).value, mine, key);
    assertEquals((await read({ "x-who": "bob" })).value, other, key);
    assertEquals((await read(acting)).value, mine, key + " under act-as: the person's own value, as for start_screen");
    assertEquals((await put(a, `/s/${key}`, { value: other }, acting)).status, 200, key + " under act-as: written as an ordinary setting");
    assertEquals(rows.get(`alice|${key}`), other, key);
    rows.set(`alice|${key}`, mine);
  }
});


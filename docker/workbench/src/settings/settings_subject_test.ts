// deno test --allow-read --allow-env src/settings/settings_subject_test.ts - rwr-settings-subject: the page sends the subject it is for
// (x-ob-expect-subject, the whoami subject_sub, percent-encoded); a request whose session person is someone else is refused 412
// subject_changed BEFORE any read or write, with a body that names nobody. No header = exactly as before. The real key gate and the
// real identity seam run in front of the real settings router (over a fake database that records every statement), mounted the way
// app.ts mounts them, so the order (key gate, seam, then this check) is the production order.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import type { Db } from "../contracts/db.ts";
import type { RegistryReader } from "../contracts/registry.ts";
import { requireKey } from "../middleware/auth.ts";
import { identitySeam, seamDeps } from "../middleware/identity.ts";
import { EXPECT_SUBJECT_HEADER, expectedSubject, settingsRouter, SUBJECT_CHANGED } from "./routes.ts";

const KEYS: Record<string, Record<string, unknown>> = {
  "ui.theme": { key: "ui.theme", tier: "user", type: "enum", editable: true, store: "settings", tag: "only_you", default_value: "system", validation: { enum: ["light", "dark", "system"] } },
  "test.shared_flag": { key: "test.shared_flag", tier: "admin", type: "boolean", editable: true, store: "settings", default_value: false, validation: {} },
};

// a fake database: every statement is recorded; rows are owner|key -> { value, version }
function fakeDb() {
  const seen: { sql: string; args: unknown[] }[] = [];
  const rows = new Map<string, { value: unknown; version: number }>();
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      seen.push({ sql, args });
      if (/FROM public\.settings_keys WHERE key = \$1/.test(sql)) return Promise.resolve(KEYS[String(args[0])] ? [KEYS[String(args[0])]] : []);
      if (/FROM public\.settings_keys WHERE tier = 'user'/.test(sql)) return Promise.resolve(Object.values(KEYS).filter((k) => k.tier === "user"));
      if (/FROM public\.settings_keys WHERE tier = 'admin'/.test(sql)) return Promise.resolve(Object.values(KEYS).filter((k) => k.tier === "admin"));
      if (/setting_problem/.test(sql)) return Promise.resolve([{ p: null }]);
      if (/user_setting_clear/.test(sql)) { rows.delete(`${args[0]}|${args[1]}`); return Promise.resolve([{}]); }
      if (/FROM public\.user_setting_tombstones/.test(sql)) return Promise.resolve([]);
      if (/user_setting_set/.test(sql)) {
        const id = `${args[0]}|${args[1]}`;
        rows.set(id, { value: JSON.parse(String(args[2])), version: (rows.get(id)?.version ?? 0) + 1 });
        return Promise.resolve([{}]);
      }
      if (/FROM public\.user_settings WHERE owner_sub = \$1 AND key = \$2/.test(sql)) {
        const v = rows.get(`${args[0]}|${args[1]}`);
        return Promise.resolve(v === undefined ? [] : [{ value: v.value, version: v.version, updated_at: "t", updated_by: args[0] }]);
      }
      if (/FROM public\.user_settings WHERE owner_sub = \$1/.test(sql)) {
        return Promise.resolve([...rows].filter(([k]) => k.startsWith(`${args[0]}|`)).map(([k, v]) => ({ key: k.split("|")[1], value: v.value, version: v.version, updated_at: "t", updated_by: null })));
      }
      return Promise.resolve([]);
    },
    tx: (fn: (d: Db) => Promise<unknown>) => fn(db),
  } as never;
  return { db, seen, rows };
}

// the production order: requireKey, then the identity seam, then the router. Header mode (the lab's): the session's person is X-Test-Sub.
const KEY = "internal-key-0123456789";
const OWUI = "owui-service-key-0123456789abcdef";
const ENV: Record<string, string> = { WORKBENCH_KEY: KEY, WORKSPACE_IDENTITY_HEADER: "X-Test-Sub", WORKSPACE_SERVICE_KEYS: `owui=${OWUI}` };
function app(db: Db) {
  const seam = seamDeps(null, (k) => ENV[k]);
  const a = new Hono();
  a.use("/workbench/*", requireKey(seam.ring));
  a.use("/workbench/*", identitySeam(seam));
  a.route("/workbench/settings", settingsRouter({ db, reg: {} as RegistryReader, mountsRoot: "/mounts" }));
  return a;
}
const S = "http://h/workbench/settings";
const ALICE = "u-alice-7f3a", BOB = "u-bob-91c2";
type H = Record<string, string>;
const as = (sub: string, extra: H = {}): H => ({ host: "h", "x-brain-key": KEY, "X-Test-Sub": sub, ...extra });
const expect = (sub: string): H => ({ [EXPECT_SUBJECT_HEADER]: encodeURIComponent(sub) });
async function call(a: Hono, method: string, url: string, h: H, body?: unknown) {
  const r = await a.request(url, { method, headers: { ...h, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })(), cache: r.headers.get("cache-control") };
}
// what a refusal must look like: 412, the fixed body exactly, no-store, and neither person's id anywhere in it
function refusedClean(r: { status: number; text: string; json: unknown; cache: string | null }, what: string) {
  assertEquals(r.status, 412, `${what}: ${r.text}`);
  assertEquals(r.json, SUBJECT_CHANGED, what);
  assertEquals((r.json as { code: string }).code, "subject_changed");
  assert(!r.text.includes(ALICE) && !r.text.includes(BOB) && !r.text.includes("alice") && !r.text.includes("bob"), `${what}: the body names nobody: ${r.text}`);
  assertEquals(r.cache, "no-store", what);
}

Deno.test("SS1 (red first): a GET expecting alice under bob's session is refused 412 subject_changed, reads NOTHING, and carries no row", async () => {
  const { db, seen, rows } = fakeDb();
  rows.set(`${BOB}|ui.theme`, { value: "dark", version: 3 });
  const a = app(db);
  const r = await call(a, "GET", S, as(BOB, expect(ALICE)));
  refusedClean(r, "GET");
  assert(!("settings" in (r.json as object)), "no settings in the refusal");
  assertEquals(seen.length, 0, `not one statement ran: ${seen.map((s) => s.sql).join(" | ")}`);
});

Deno.test("SS2 (red first): a PUT and a DELETE expecting alice under bob's session are refused before any statement; bob's row is untouched", async () => {
  const { db, seen, rows } = fakeDb();
  rows.set(`${BOB}|ui.theme`, { value: "dark", version: 3 });
  const a = app(db);
  refusedClean(await call(a, "PUT", `${S}/ui.theme`, as(BOB, expect(ALICE)), { value: "light", version: 3 }), "PUT");
  refusedClean(await call(a, "DELETE", `${S}/ui.theme?version=3`, as(BOB, expect(ALICE))), "DELETE");
  // the admin tier of the same router too (one check for the whole router)
  refusedClean(await call(a, "PUT", `${S}/admin/test.shared_flag`, as(BOB, expect(ALICE)), { value: true }), "PUT admin");
  refusedClean(await call(a, "GET", `${S}/admin`, as(BOB, expect(ALICE))), "GET admin");
  assertEquals(seen.length, 0, `not one statement ran (no key lookup, no write): ${seen.map((s) => s.sql).join(" | ")}`);
  assertEquals(rows.get(`${BOB}|ui.theme`), { value: "dark", version: 3 }, "bob's row is as it was");
  assertEquals(rows.has(`${ALICE}|ui.theme`), false, "nothing written for alice either");
});

Deno.test("SS3: the header naming the session's own person changes nothing: the same status and body as without it", async () => {
  for (const [method, path, body] of [["GET", "", undefined], ["PUT", "/ui.theme", { value: "light" }], ["DELETE", "/ui.theme", undefined], ["PUT", "/nope.key", { value: 1 }], ["PUT", "/ui.theme", { value: "light", version: 99 }]] as const) {
    const plain = fakeDb(), withH = fakeDb();
    const r0 = await call(app(plain.db), method, S + path, as(ALICE), body);
    const r1 = await call(app(withH.db), method, S + path, as(ALICE, expect(ALICE)), body);
    assertEquals([r1.status, r1.text], [r0.status, r0.text], `${method} ${path}`);
    assertEquals(withH.seen.map((s) => s.sql), plain.seen.map((s) => s.sql), `${method} ${path}: the same statements`);
  }
});

Deno.test("SS4: ordering - the key gate and the seam come first: no key, a wrong key or a service key with the header answer exactly what they answer without it", async () => {
  const { db, seen } = fakeDb();
  const a = app(db);
  const cases: [string, H][] = [
    ["no key", { host: "h", "X-Test-Sub": ALICE }],
    ["a wrong key", { host: "h", "x-brain-key": "wrong", "X-Test-Sub": ALICE }],
    ["a service key (Open WebUI's)", { host: "h", "x-brain-key": OWUI }],
    ["a service key naming a person", { host: "h", "x-brain-key": OWUI, "X-Test-Sub": ALICE }],
  ];
  for (const [what, h] of cases) {
    const r0 = await call(a, "GET", S, h);
    for (const e of [ALICE, BOB]) {
      const r1 = await call(a, "GET", S, { ...h, ...expect(e) });
      assertEquals([r1.status, r1.text], [r0.status, r0.text], `${what}, expecting ${e === ALICE ? "alice" : "bob"}: the header changes nothing`);
      assert(r1.status === 401 || r1.status === 403, `${what}: refused by the gate or the seam (${r1.status})`);
    }
    const p0 = await call(a, "PUT", `${S}/ui.theme`, h, { value: "light" });
    const p1 = await call(a, "PUT", `${S}/ui.theme`, { ...h, ...expect(ALICE) }, { value: "light" });
    assertEquals([p1.status, p1.text], [p0.status, p0.text], `${what} PUT`);
  }
  assertEquals(seen.length, 0, "nothing reached the store");
  // and the header is never an identity: under bob's session, expecting bob, the request is bob's (bob's own empty row), never alice's
  const { db: db2, rows: rows2 } = fakeDb();
  rows2.set(`${ALICE}|ui.theme`, { value: "dark", version: 1 });
  const b = await call(app(db2), "GET", S, as(BOB, expect(BOB)));
  assertEquals(b.status, 200);
  assertEquals(b.json.settings.find((s: { key: string }) => s.key === "ui.theme").value, null, "bob reads bob's own (nothing), not alice's");
});

Deno.test("SS5: an unusable header (empty, not percent-decodable, a control character, over-long) is a 400 that reads nothing; a subject with odd characters round-trips", async () => {
  const { db, seen } = fakeDb();
  const a = app(db);
  for (const bad of ["", "%E0%A4%A", "%ZZ", "a%0Ab", "%00", "x".repeat(1025)]) {
    const r = await call(a, "GET", S, as(ALICE, { [EXPECT_SUBJECT_HEADER]: bad }));
    assertEquals(r.status, 400, `${JSON.stringify(bad.slice(0, 20))}: ${r.text}`);
    assert(!r.text.includes(ALICE), "the 400 names nobody");
  }
  assertEquals(seen.length, 0);
  const odd = "ak:user@example.org/1+2%";
  const r = await call(a, "GET", S, as(odd, expect(odd)));
  assertEquals(r.status, 200, r.text);
  assertEquals(expectedSubject(encodeURIComponent("ak:ümlaut"), "ak:ümlaut"), "same", "a non-ASCII subject id round-trips through the encoding");
  assertEquals(expectedSubject(encodeURIComponent(ALICE) + ", " + encodeURIComponent(BOB), ALICE), "other", "two header values joined never match");
});

Deno.test("SS6: the refusal is never logged and nothing in the logs names either person", async () => {
  const { db } = fakeDb();
  const a = app(db);
  const said: string[] = [];
  const keep = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of ["log", "error", "warn", "info"] as const) console[k] = (...x: unknown[]) => { said.push(x.map(String).join(" ")); };
  try {
    await call(a, "GET", S, as(BOB, expect(ALICE)));
    await call(a, "PUT", `${S}/ui.theme`, as(BOB, expect(ALICE)), { value: "light" });
    await call(a, "DELETE", `${S}/ui.theme`, as(BOB, expect(ALICE)));
  } finally { Object.assign(console, keep); }
  assertEquals(said.filter((l) => l.includes(ALICE) || l.includes(BOB)), [], said.join("\n"));
});

Deno.test("SS7: act-as - the page's subject is the person acted as (whoami's subject_sub); the actor's id is refused like any other", async () => {
  // the router alone, with an impersonating identity set the way the seam sets it
  const { db, seen } = fakeDb();
  const a = new Hono();
  a.use("*", async (c, next) => {
    c.set("identity" as never, { sub: ALICE, actor: "u-admin-1", name: ALICE, key: ALICE, kind: "user", admin: true, impersonating: { reason: "t", since: "t" } } as never);
    await next();
  });
  a.route("/s", settingsRouter({ db, reg: {} as RegistryReader, mountsRoot: "/mounts" }));
  const ok = await a.request("/s", { headers: expect(ALICE) });
  assertEquals(ok.status, 200);
  const n = seen.length;
  const no = await a.request("/s", { headers: expect("u-admin-1") });
  assertEquals(no.status, 412);
  assertEquals(await no.json(), SUBJECT_CHANGED);
  assertEquals(seen.length, n, "the actor's id reads nothing");
});

// deno test src/settings/settings_subject_integration_test.ts - rwr-settings-subject over a REAL workbench and database: a settings request
// whose page expects one person (x-ob-expect-subject, the whoami subject_sub, percent-encoded) while the session carries another is refused
// 412 subject_changed, names nobody, and changes nothing in the database; the session's own person, no header, and every refusal that comes
// first (the key gate, a service key) behave exactly as before.
//
// SKIPPED unless DOCS_TEST_BASE is set. contract-test/run-settings-subject-tests.ps1 runs it on a DISPOSABLE internal network (the real initdb
// chain + fixtures.sql); two people act through the lab's identity header (WORKSPACE_IDENTITY_HEADER=X-Test-Sub), Open WebUI's service key is
// DOCS_TEST_SERVICE_KEY. Never point it at a live stack.
// Environment: DOCS_TEST_BASE, DOCS_TEST_KEY, DOCS_TEST_SERVICE_KEY, CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("DOCS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DOCS_TEST_KEY") ?? "";
const SVC = Deno.env.get("DOCS_TEST_SERVICE_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 2, true)
  : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });

const rnd = () => crypto.randomUUID().slice(0, 8);
const ALICE = `subj-alice-${rnd()}`;
const BOB = `subj-bob-${rnd()}`;
const S = "/workbench/settings";
const K = "ui.theme";
const EXPECT = "x-ob-expect-subject";

async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const r = await fetch(`${BASE}${path}`, {
    method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, cache: r.headers.get("cache-control") };
}
const as = (sub: string, extra: Record<string, string> = {}) => ({ "x-brain-key": KEY, "X-Test-Sub": sub, ...extra });
const expecting = (sub: string) => ({ [EXPECT]: encodeURIComponent(sub) });
// both people's rows for the key, live and tombstoned, straight from the tables
const state = async () => ({
  rows: await sql(`SELECT owner_sub, value, version, updated_by FROM public.user_settings WHERE key = $1 AND owner_sub IN ($2, $3) ORDER BY owner_sub`, [K, ALICE, BOB]),
  tombs: await sql(`SELECT owner_sub, version FROM public.user_setting_tombstones WHERE key = $1 AND owner_sub IN ($2, $3) ORDER BY owner_sub`, [K, ALICE, BOB]),
});
function refusal(r: { status: number; json: any; text: string; cache: string | null }, what: string) {
  assertEquals(r.status, 412, `${what}: ${r.text}`);
  assertEquals(r.json?.code, "subject_changed", what);
  assertEquals(Object.keys(r.json ?? {}).sort(), ["code", "error"], `${what}: the body is the fixed refusal only`);
  assert(!r.text.includes(ALICE) && !r.text.includes(BOB), `${what}: the body names nobody: ${r.text}`);
  assert(!("settings" in (r.json ?? {})) && !("value" in (r.json ?? {})), `${what}: no row data`);
  assertEquals(r.cache, "no-store", what);
}

t("X0: set-up - alice and bob each store a theme through the routes (no header: as before)", async () => {
  assertEquals((await call("PUT", `${S}/${K}`, as(ALICE), { value: "dark" })).status, 200);
  assertEquals((await call("PUT", `${S}/${K}`, as(BOB), { value: "light" })).status, 200);
  const s = await state();
  assertEquals(s.rows.map((r) => [r.owner_sub, r.value]), [[ALICE, "dark"], [BOB, "light"]]);
});

t("X1 (red first): a GET expecting alice under bob's session is refused 412 subject_changed with no row data and names nobody", async () => {
  refusal(await call("GET", S, as(BOB, expecting(ALICE))), "GET");
});

t("X2 (red first): a PUT expecting alice under bob's session writes NOTHING: bob's row keeps its value and version, alice's is untouched", async () => {
  const before = await state();
  const v = before.rows.find((r) => r.owner_sub === BOB)!.version;
  refusal(await call("PUT", `${S}/${K}`, as(BOB, expecting(ALICE)), { value: "system", version: v }), "PUT");
  refusal(await call("PUT", `${S}/${K}`, as(BOB, expecting(ALICE)), { value: "system" }), "PUT unversioned");
  assertEquals(await state(), before, "neither row moved");
});

t("X3 (red first): a DELETE expecting alice under bob's session deletes NOTHING: bob's row stays, no tombstone is made", async () => {
  const before = await state();
  const v = before.rows.find((r) => r.owner_sub === BOB)!.version;
  refusal(await call("DELETE", `${S}/${K}?version=${v}`, as(BOB, expecting(ALICE))), "DELETE");
  refusal(await call("DELETE", `${S}/${K}`, as(BOB, expecting(ALICE))), "DELETE unversioned");
  assertEquals(await state(), before, "neither row moved and no tombstone appeared");
});

t("X4: the session's own person in the header behaves exactly as no header (GET, PUT, DELETE, a stale version's 409)", async () => {
  const g0 = await call("GET", S, as(ALICE)), g1 = await call("GET", S, as(ALICE, expecting(ALICE)));
  assertEquals([g1.status, g1.json], [g0.status, g0.json]);
  assertEquals(g1.json.settings.find((s: { key: string }) => s.key === K).value, "dark");
  const v = (await state()).rows.find((r) => r.owner_sub === ALICE)!.version;
  const stale = await call("PUT", `${S}/${K}`, as(ALICE, expecting(ALICE)), { value: "light", version: v + 7 });
  assertEquals(stale.status, 409, stale.text);
  const ok = await call("PUT", `${S}/${K}`, as(ALICE, expecting(ALICE)), { value: "light", version: v });
  assertEquals([ok.status, ok.json?.value, ok.json?.version], [200, "light", v + 1], ok.text);
  const del = await call("DELETE", `${S}/${K}?version=${v + 1}`, as(ALICE, expecting(ALICE)));
  assertEquals([del.status, del.json?.is_default], [200, true], del.text);
  const s = await state();
  assertEquals(s.rows.map((r) => r.owner_sub), [BOB], "alice's row is gone (her own delete), bob's stays");
});

t("X5: ordering - a wrong key, or Open WebUI's service key, answers with or without the header exactly as before (the gate and the seam come first)", async () => {
  for (const [what, h] of [["a wrong key", { "x-brain-key": "wrong-key", "X-Test-Sub": BOB }], ["the service key", { "x-brain-key": SVC }]] as const) {
    if (what === "the service key" && !SVC) continue;
    const r0 = await call("GET", S, { ...h });
    const r1 = await call("GET", S, { ...h, ...expecting(ALICE) });
    assertEquals([r1.status, r1.text], [r0.status, r0.text], what);
    assert(r1.status === 401 || r1.status === 403, `${what}: ${r1.status}`);
    const p1 = await call("PUT", `${S}/${K}`, { ...h, ...expecting(ALICE) }, { value: "dark" });
    assert(p1.status === 401 || p1.status === 403, `${what} PUT: ${p1.status}`);
  }
  assert(SVC !== "", "the lab passes Open WebUI's service key (DOCS_TEST_SERVICE_KEY)");
});

t("X6: the workbench log never names either person for a refusal (checked by the runner on the container log; here: the refusals happened)", async () => {
  refusal(await call("GET", S, as(ALICE, expecting(BOB))), "GET the other way round");
  await pool?.end();
});

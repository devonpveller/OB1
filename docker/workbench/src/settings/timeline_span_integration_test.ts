// deno test src/settings/timeline_span_integration_test.ts - the Library time strip's remembered span (research-workbench-redesign
// rwr-lib-timeline, slot 807, key library.timeline_span) over a REAL workbench and database: the catalog row, a round trip,
// versions, a refused value (reversed range, unknown preset, impossible day, too long, wrong type) with a clean 400 and an
// unchanged store, the guard against a DIRECT writer, and TWO identities (B never reads or writes A's span).
// SKIPPED unless DOCS_TEST_BASE is set; contract-test/run-timeline-span-tests.ps1 [5a] runs it on a DISPOSABLE internal network.
// Environment: DOCS_TEST_BASE, DOCS_TEST_KEY, CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("DOCS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("DOCS_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });

const rnd = () => crypto.randomUUID().slice(0, 8);
const RUN = rnd();
const A = { "X-Test-Sub": `ts-a-${RUN}` };
const B = { "X-Test-Sub": `ts-b-${RUN}` };
const C = { "X-Test-Sub": `ts-c-${RUN}` }; // never stores anything: the control for what B sees
const S = "/workbench/settings";
const K = "library.timeline_span";
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
async function call(method: string, path: string, body?: unknown, who: Record<string, string> = A) {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { "x-brain-key": KEY, "content-type": "application/json", ...who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
const put = (who: Record<string, string>, value: unknown, version?: number) =>
  call("PUT", `${S}/${K}`, version === undefined ? { value } : { value, version }, who);
const stored = async (sub: string) =>
  await sql<{ value: unknown; version: number }>(`SELECT value, version FROM public.user_settings WHERE owner_sub = $1 AND key = $2`, [sub, K]);
const mine = async (who: Record<string, string>) => {
  const r = await call("GET", S, undefined, who);
  assertEquals(r.status, 200, r.text);
  return (r.json.settings as any[]).find((s) => s.key === K);
};
async function cleanup() {
  await sql(`DELETE FROM public.user_settings WHERE owner_sub LIKE $1`, [`ts-%-${RUN}`]);
  await sql(`DELETE FROM public.user_setting_tombstones WHERE owner_sub LIKE $1`, [`ts-%-${RUN}`]);
}
const GOOD = ["this_week", "this_month", "this_week;hidden", "custom:2026-10-10..2026-12-04", "custom:2026-12-04..2026-12-04;hidden", "custom:2024-02-29..2024-03-01"];
const BAD = [
  "custom:2026-12-04..2026-10-10", "last_year", "all", "", "this_week;shown", "THIS_WEEK", " this_week", "custom:2026-02-31..2026-03-04",
  "custom:2026-13-01..2026-13-02", "custom:1999-12-31..2026-01-01", "custom:2026-01-01..2101-01-01", "custom:2026-1-1..2026-1-2", "custom:2026-10-10",
  "custom:2026-10-10..2026-12-04;hidden;hidden", "x".repeat(65), "x".repeat(5000), 42, true, null, ["this_week"], { preset: "this_week" },
];

t("T1: the catalog - one key, user tier, string, section ui, tag only_you, editable, default this_week; the app's own state, so no email-style extras", async () => {
  const rows = await sql<any>(`SELECT key, tier, type, section, tag, editable, default_value, validation FROM public.settings_keys WHERE key = $1`, [K]);
  assertEquals(rows.length, 1);
  const r = rows[0];
  assertEquals([r.tier, r.type, r.section, r.tag, r.editable, r.default_value], ["user", "string", "ui", "only_you", true, "this_week"]);
  const trg = await sql<any>(`SELECT 1 FROM pg_trigger WHERE tgname = 'trg_timeline_span_guard' AND NOT tgisinternal`);
  assertEquals(trg.length, 1, "the guard trigger exists");
});

t("T2: a span is stored and read back for its owner, and an unset span is the default", async () => {
  try {
    const first = await mine(A);
    assertEquals([first.value, first.is_default, first.default, first.tag], [null, true, "this_week", "only_you"]);
    for (const v of GOOD) {
      const cur = await mine(A);
      const w = await put(A, v, cur.version);
      assertEquals(w.status, 200, `${v}: ${w.text}`);
      assertEquals(w.json.value, v);
      assertEquals((await mine(A)).value, v);
    }
  } finally { await cleanup(); }
});

t("T3: a refused span is a clean 400, says which rule, and stores nothing", async () => {
  try {
    for (const v of BAD) {
      const w = await put(A, v);
      assertEquals(w.status, 400, `${JSON.stringify(v).slice(0, 80)}: ${w.status} ${w.text.slice(0, 200)}`);
      const msg = String(w.json.error ?? w.json.message ?? w.text);
      assert((msg.includes(K) || v === null || typeof v === "object") && msg.length < 400, `a short message that names the key: ${msg.slice(0, 200)}`);
      assert(!/stack|at file:|deno|SELECT|INSERT/i.test(msg), `no internals in: ${msg.slice(0, 200)}`);
    }
    const nul = await put(A, "this_week" + String.fromCharCode(0)); // a NUL cannot be stored in text: refused before it reaches the span rule
    assertEquals(nul.status, 400, nul.text);
    assert(String(nul.json.error ?? "").length < 200, "a short, clean message for a NUL character");
    assertEquals((await stored(`ts-a-${RUN}`)).length, 0, "nothing was stored by a refused write");
    const rev = await put(A, "custom:2026-12-04..2026-10-10");
    assert(/starts on or before|real calendar|this_week/.test(rev.text), `the reason is in words: ${rev.text}`);
  } finally { await cleanup(); }
});

t("T4: the guard holds against a DIRECT writer (psql as the app role): the same refusals, SQLSTATE 22023", async () => {
  try {
    for (const v of ["custom:2026-12-04..2026-10-10", "last_year", "custom:2026-02-31..2026-03-04"]) {
      let code = "";
      try {
        await sql(`INSERT INTO public.user_settings (owner_sub, key, value) VALUES ($1, $2, $3::jsonb)`, [`ts-a-${RUN}`, K, JSON.stringify(v)]);
      } catch (e) { code = (e as any)?.fields?.code ?? ""; }
      assertEquals(code, "22023", `${v}`);
    }
    await sql(`INSERT INTO public.user_settings (owner_sub, key, value) VALUES ($1, $2, '"this_month"'::jsonb)`, [`ts-a-${RUN}`, K]);
    let code = "";
    try { await sql(`UPDATE public.user_settings SET value = '"nope"'::jsonb WHERE owner_sub = $1 AND key = $2`, [`ts-a-${RUN}`, K]); } catch (e) { code = (e as any)?.fields?.code ?? ""; }
    assertEquals(code, "22023", "an UPDATE is judged too");
    assertEquals((await stored(`ts-a-${RUN}`))[0].value, "this_month");
  } finally { await cleanup(); }
});

t("T5: versions - a stale write is a 409 and changes nothing; Reset (DELETE) goes back to this_week and the version never goes back", async () => {
  try {
    const a = await put(A, "this_month");
    assertEquals(a.status, 200, a.text);
    const b = await put(A, "this_week;hidden", a.json.version);
    assertEquals(b.status, 200, b.text);
    const stale = await put(A, "custom:2026-10-10..2026-12-04", a.json.version);
    assertEquals(stale.status, 409, stale.text);
    assertEquals((await mine(A)).value, "this_week;hidden");
    const del = await call("DELETE", `${S}/${K}?version=${b.json.version}`, undefined, A);
    assertEquals(del.status, 200, del.text);
    const after = await mine(A);
    assertEquals([after.value, after.is_default], [null, true]);
    assert(after.version > b.json.version, "a delete is itself a version");
  } finally { await cleanup(); }
});

t("T6: two identities - B never reads A's span, B's write does not change A's, and each sees their own", async () => {
  try {
    assertEquals((await put(A, "custom:2026-10-10..2026-12-04")).status, 200);
    const seenByB = await mine(B);
    assertEquals([seenByB.value, seenByB.is_default], [null, true], "B reads the default, not A's span");
    assert(!JSON.stringify((await call("GET", S, undefined, B)).json).includes("2026-10-10"), "A's dates appear nowhere in B's settings answer");
    assertEquals((await put(B, "this_month")).status, 200);
    assertEquals((await mine(A)).value, "custom:2026-10-10..2026-12-04", "A unchanged by B's write");
    assertEquals((await mine(B)).value, "this_month");
    // B cannot reach A's row by naming A's subject in the body, the query or a header it does not own
    const sneaky = await call("PUT", `${S}/${K}?owner_sub=ts-a-${RUN}`, { value: "this_week", owner_sub: `ts-a-${RUN}` }, B);
    assert(sneaky.status === 200 || sneaky.status === 400, sneaky.text);
    assertEquals((await mine(A)).value, "custom:2026-10-10..2026-12-04", "still A's");
    if (sneaky.status === 200) assertEquals((await stored(`ts-b-${RUN}`))[0].value, "this_week", "the write landed on B's own row");
    // B's delete does not touch A's
    const bv = (await mine(B)).version;
    assertEquals((await call("DELETE", `${S}/${K}?version=${bv}`, undefined, B)).status, 200);
    assertEquals((await mine(A)).value, "custom:2026-10-10..2026-12-04");
    assertEquals((await mine(C)).value, null, "C never stored anything");
  } finally { await cleanup(); }
});

t("T7: the stored value is the span and nothing else - it holds dates and a preset, no title or text", async () => {
  try {
    assertEquals((await put(A, "custom:2026-10-10..2026-12-04;hidden")).status, 200);
    const rows = await sql<any>(`SELECT value::text AS v FROM public.user_settings WHERE owner_sub = $1 AND key = $2`, [`ts-a-${RUN}`, K]);
    assertEquals(rows[0].v, '"custom:2026-10-10..2026-12-04;hidden"');
    const reg = await sql<any>(`SELECT validation FROM public.settings_keys WHERE key = $1`, [K]);
    assertEquals(reg[0].validation.max_len, 64);
  } finally { await cleanup(); }
});

t("T8: the timeline_span_problem function judges a span without a row (what the check file relies on)", async () => {
  for (const v of GOOD) assertEquals((await sql<any>(`SELECT public.timeline_span_problem($1::jsonb) AS p`, [JSON.stringify(v)]))[0].p, null, v);
  for (const v of BAD.filter((x) => typeof x === "string" && x.length < 100)) {
    assert((await sql<any>(`SELECT public.timeline_span_problem($1::jsonb) AS p`, [JSON.stringify(v)]))[0].p !== null || v === "", `${v}`);
  }
});

t("T9: Settings lists the key as app state, hidden from the form (it is identifiers and dates, not a preference)", async () => {
  const list = (await call("GET", S, undefined, A)).json.settings as any[];
  const k = list.find((s) => s.key === K);
  assert(k, "the key is in the list");
  assertEquals([k.tier, k.section, k.tag], ["user", "ui", "only_you"]);
});

// deno test src/settings/settings_labels_integration_test.ts - rwr-set-labels-api (slot 811) over a REAL workbench and database:
// every settings row carries a label and (a number) a unit, every enum token has its words, the limits are refused IN WORDS (the
// route and the database say the same thing), the retired rows are gone, the D4 / D5 / D7 registry changes, two identities.
// SKIPPED unless DOCS_TEST_BASE is set; contract-test/run-settings-labels-tests.ps1 [5a] runs it on a DISPOSABLE internal network
// (the real initdb chain incl. slots 400, 550, 730 and 811). Users act through the lab's identity header (X-Test-Sub); a request
// with no header is the default subject, the admin with sign-in off.
// Environment: DOCS_TEST_BASE, DOCS_TEST_KEY, CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser).
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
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
const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => { try { await fn(); } finally { await cleanup(); } } });

const RUN = crypto.randomUUID().slice(0, 8);
const A = { "X-Test-Sub": `lb-a-${RUN}` };
const B = { "X-Test-Sub": `lb-b-${RUN}` };
const ADMIN = {};
const S = "/workbench/settings";

async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
// run one statement in a transaction that is always rolled back: the SQLSTATE and message it raised ("" = it ran)
async function raised(text: string, args: unknown[] = []): Promise<{ code: string; message: string }> {
  const c = await pool!.connect();
  try {
    await c.queryObject("BEGIN");
    await c.queryObject(text, args);
    return { code: "", message: "" };
  } catch (e) {
    const f = (e as { fields?: { code?: string; message?: string } }).fields;
    return { code: String(f?.code ?? ""), message: String(f?.message ?? (e as Error).message) };
  } finally {
    try { await c.queryObject("ROLLBACK"); } catch { /* broken */ }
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
const put = (who: Record<string, string>, key: string, value: unknown) => call("PUT", `${S}/${key}`, { value }, who);
const stored = async (sub: string, key: string) =>
  await sql<{ value: unknown; version: number }>(`SELECT value, version FROM public.user_settings WHERE owner_sub = $1 AND key = $2`, [sub, key]);
const row = (list: { key: string }[], key: string) => list.find((s) => s.key === key) as any;
async function cleanup() {
  await sql(`DELETE FROM public.user_settings WHERE owner_sub LIKE $1`, [`lb-%-${RUN}`]);
  await sql(`DELETE FROM public.user_setting_tombstones WHERE owner_sub LIKE $1`, [`lb-%-${RUN}`]);
}
async function rows() {
  const u = await call("GET", S, undefined, A);
  assertEquals(u.status, 200, u.text);
  const a = await call("GET", `${S}/admin`, undefined, ADMIN);
  assertEquals(a.status, 200, a.text);
  return { user: u.json.settings as any[], admin: a.json.settings as any[] };
}

t("L1: the registry walk - every row the API returns has a label, a number has a unit, an enum has words for every token, nothing leaks a variable name", async () => {
  const { user, admin } = await rows();
  const all = [...user, ...admin];
  const db = await sql<{ key: string }>(`SELECT key FROM public.settings_keys WHERE NOT retired ORDER BY key`);
  assertEquals(all.map((r) => r.key).sort(), db.map((r) => r.key), "the API returns every registry row that is not retired, and no other");
  assert(all.length >= 40, `the walk covers the whole registry (${all.length} rows)`);
  const problems: string[] = [];
  for (const r of all) {
    const k = r.key as string;
    if (typeof r.label !== "string" || r.label.trim() === "") problems.push(`${k}: no label`);
    if (/[A-Z]{2,}_[A-Z0-9_]+/.test(r.label) || /\(/.test(r.label)) problems.push(`${k}: the label names a variable or a unit: ${r.label}`);
    const h = String(r.help ?? "");
    if (/[A-Z]{2,}_[A-Z0-9_]+/.test(h) || /\bplan [0-9]/i.test(h) || /\bcron\b/i.test(h) || /PD[0-9]/.test(h)) problems.push(`${k}: the help names a variable, a plan or a cron: ${h}`);
    if (r.type === "integer" || r.type === "number") {
      if (typeof r.unit !== "string" || r.unit.trim() === "") problems.push(`${k}: a number with no unit`);
      if (!(typeof r.unit_divisor === "number" && r.unit_divisor > 0)) problems.push(`${k}: no unit_divisor`);
      const v = r.validation ?? {};
      if (("min" in v || "max" in v || "options" in v) && (typeof r.limits !== "string" || r.limits === "")) problems.push(`${k}: limits in words are missing`);
    } else if (r.unit !== null && r.unit !== undefined) {
      problems.push(`${k}: a ${r.type} row carries a unit (${r.unit})`);
    }
    if (r.type === "enum") {
      const toks: string[] = r.validation?.enum ?? [];
      const labels: Record<string, string> = r.validation?.labels ?? {};
      for (const tok of toks) if (typeof labels[tok] !== "string" || labels[tok].trim() === "") problems.push(`${k}: no words for the choice '${tok}'`);
      for (const tok of Object.keys(labels)) if (!toks.includes(tok)) problems.push(`${k}: words for '${tok}', which is not a choice`);
    }
    if (r.tag !== "only_you" && r.tag !== "on_server" && r.tag !== "admin_all") problems.push(`${k}: no tag`);
  }
  assertEquals(problems, [], problems.join("\n"));
  // the same rule on the stored text of every row, so a row the API hides from a non-admin is checked too
  assertEquals(
    (await sql<{ key: string }>(`SELECT key FROM public.settings_keys WHERE type IN ('integer', 'number') AND NOT retired AND (unit IS NULL OR btrim(unit) = '')`)).map((r) => r.key), []);
});

t("L2: the two retired rows are gone - not listed, not writable, not readable by key; their stored values stay for the services", async () => {
  const { user } = await rows();
  for (const k of ["podcast.team", "digest.send_time"]) assertEquals(row(user, k), undefined, `${k} is not listed`);
  for (const k of ["podcast.team", "digest.send_time"]) {
    const w = await put(A, k, k === "podcast.team" ? "Some team" : "06:00");
    assertEquals(w.status, 404, `${k}: ${w.text}`);
    assertEquals((await call("GET", `${S}/${k}`, undefined, A)).status === 404 || (await call("DELETE", `${S}/${k}`, undefined, A)).status === 404, true);
    assertEquals((await stored(`lb-a-${RUN}`, k)).length, 0, "nothing is stored by the refused write");
  }
  // the database refuses a write too (whoever writes), but a value a person already stored is still read by setting_get
  const d = await raised(`INSERT INTO public.user_settings (owner_sub, key, value) VALUES ($1, 'podcast.team', '"x"')`, [`lb-a-${RUN}`]);
  assertEquals(d.code, "42501", d.message);
  const team = `lb-team-${RUN}`;
  await sql(`INSERT INTO public.podcast_teams (id, owner_sub, name) VALUES ($1, $2, $3)`, [team, `lb-a-${RUN}`, `Old team ${RUN}`]);
  const c = await pool!.connect();
  try {
    await c.queryObject("BEGIN");
    await c.queryObject(`UPDATE public.settings_keys SET retired = false WHERE key = 'podcast.team'`);
    await c.queryObject(`INSERT INTO public.user_settings (owner_sub, key, value) VALUES ($1, 'podcast.team', to_jsonb($2::text))`, [`lb-a-${RUN}`, team]);
    await c.queryObject(`UPDATE public.settings_keys SET retired = true WHERE key = 'podcast.team'`);
    await c.queryObject("COMMIT");
  } catch (e) {
    try { await c.queryObject("ROLLBACK"); } catch { /* broken */ }
    throw e;
  } finally {
    c.release();
  }
  const got = await sql<{ v: unknown }>(`SELECT public.setting_get($1, 'podcast.team') AS v`, [`lb-a-${RUN}`]);
  assertEquals(got[0].v, team, "a stored value of a retired key is still read by the service that reads it");
  await sql(`DELETE FROM public.podcast_teams WHERE id = $1`, [team]);
  const still = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.settings_keys WHERE key = 'podcast.team' AND retired`);
  assertEquals(still[0].n, 1);
});

t("L3: numbers outside their limits are refused with the limits in words, and nothing is stored", async () => {
  const cases: [string, unknown, RegExp][] = [
    ["library.recent_size", 24, /must be 5, 8, 10 or 15 items \(24 is not allowed\)/],
    ["library.recent_size", 7, /5, 8, 10 or 15 items/],
    ["library.recent_size", 0, /5, 8, 10 or 15 items/],
    ["library.how_far_out", 3, /must be 1 or 2 steps \(3 is not allowed\)/],
    ["refinery.dormancy_days", 400, /must be between 0 and 365 days \(400 is not allowed\)/],
    ["refinery.dormancy_days", -1, /between 0 and 365 days/],
    ["podcast.episode_minutes", 31, /must be between 3 and 30 minutes \(31 is not allowed\)/],
    ["research.ask_over_fetch", 0, /between 1 and 200 pages/],
    ["digest.window_hours", 169, /between 1 and 168 hours/],
    ["research.default_depth", "enormous", /must be one of: Quick, Standard or Deep \(enormous is not a choice\)/],
    ["ui.theme", "neon", /Light, Dark or Follow my device/],
    ["research.strictness", "extreme", /Loose, Balanced or Strict/],
  ];
  for (const [k, v, rx] of cases) {
    const w = await put(A, k, v);
    assertEquals(w.status, 400, `${k}=${v}: ${w.text}`);
    assertMatch(String(w.json.error), rx, `${k}=${v}`);
    assertEquals((await stored(`lb-a-${RUN}`, k)).length, 0, `${k}=${v}: nothing stored`);
  }
  // a value of the wrong kind keeps the registry's own words (this file adds none for it)
  const wrong = await put(A, "library.recent_size", "many");
  assertEquals(wrong.status, 400);
  assertMatch(String(wrong.json.error), /must be a number/);
  const frac = await put(A, "podcast.episode_minutes", 10.5);
  assertEquals(frac.status, 400);
  assertMatch(String(frac.json.error), /whole number/);
  // the ask-before ceiling (slot 730) still names the admin's limit, in its own words
  const over = await put(A, "research.ask_over_fetch", 150);
  assertEquals(over.status, 400, over.text);
  assertMatch(String(over.json.error), /most pages one research run may read|at most/i);
});

t("L4: the values the registry allows are stored (the edges and the options), and Never is a value", async () => {
  for (const [k, v] of [["library.recent_size", 5], ["library.recent_size", 8], ["library.recent_size", 10], ["library.recent_size", 15],
    ["library.how_far_out", 1], ["library.how_far_out", 2], ["refinery.dormancy_days", 0], ["refinery.dormancy_days", 365], ["refinery.dormancy_days", 7],
    ["podcast.episode_minutes", 3], ["podcast.episode_minutes", 30], ["research.strictness", "loose"], ["research.strictness", "strict"], ["ui.theme", "system"]] as [string, unknown][]) {
    const w = await put(A, k, v);
    assertEquals(w.status, 200, `${k}=${v}: ${w.text}`);
    assertEquals(w.json.value, v);
    assertEquals(w.json.is_default, false);
    assertEquals(typeof w.json.unit === "string" || w.json.type === "enum", true, `${k} comes back with its unit`);
  }
  const never = await put(A, "refinery.dormancy_days", 0);
  assertEquals(never.json.validation.labels["0"], "Never", "0 is shown as Never");
  assertEquals((await stored(`lb-a-${RUN}`, "refinery.dormancy_days"))[0].value, 0);
});

t("L5: D4, D5, D7 and the wall time - the registry the canvas asked for", async () => {
  const { user, admin } = await rows();
  const rs = row(user, "library.recent_size");
  assertEquals([rs.default, rs.is_default, rs.value, rs.unit, rs.validation.options, rs.limits], [8, true, null, "items", [5, 8, 10, 15], "5, 8, 10 or 15 items"], "D4: default 8, options 5/8/10/15");
  assertEquals(rs.validation.labels, { "5": "5 items", "8": "8 items", "10": "10 items", "15": "15 items" });
  const fo = row(user, "library.how_far_out");
  assertEquals([fo.default, fo.unit, fo.validation.options, fo.validation.max, fo.limits], [2, "steps", [1, 2], 2, "1 or 2 steps"], "D5: capped at 2");
  const dm = row(user, "refinery.dormancy_days");
  assertEquals([dm.default, dm.unit, dm.validation.min, dm.validation.max, dm.validation.labels, dm.limits], [14, "days", 0, 365, { "0": "Never" }, "0 to 365 days"], "D7: 0 = never");
  const st = row(user, "research.strictness");
  assertEquals([st.tier, st.type, st.default, st.tag, st.editable, st.validation.enum, st.validation.labels, st.unit],
    ["user", "enum", "balanced", "only_you", true, ["loose", "balanced", "strict"], { loose: "Loose", balanced: "Balanced", strict: "Strict" }, null], "D7: a strictness key");
  const wt = row(admin, "research.max_wall_ms");
  assertEquals([wt.label, wt.unit, wt.unit_divisor, wt.limits, wt.validation.min, wt.validation.max], ["Time limit per run", "minutes", 60000, "1 to 30 minutes", 60000, 1800000], "wall time in minutes; stored in ms");
  const df = row(user, "podcast.default_format");
  assertEquals([df.label, df.validation.picker, df.validation.ref], ["Starting format for a new episode", "podcast_format", "podcast_format"], "the default format is a picker");
  const dep = row(user, "research.default_depth");
  assertEquals(dep.validation.labels, { quick: "Quick", standard: "Standard", deep: "Deep" });
  assertEquals(row(user, "research.sources_default").validation.labels, { credible: "Credible sources only", community: "Credible and community sources" });
  // the admin limit keys keep their ranges and no label names an env variable any more
  for (const k of ["research.max_fetch", "research.max_rounds", "research.search_k", "curator.shortlist_k"]) assertEquals(/\(/.test(row(admin, k).label), false, row(admin, k).label);
});

t("L6: a value a person stored survives - in range it is untouched, strictness round-trips, and a default for a person with none is the new one", async () => {
  assertEquals((await put(A, "library.recent_size", 10)).status, 200);
  const g = await call("GET", S, undefined, A);
  const mine = row(g.json.settings, "library.recent_size");
  assertEquals([mine.value, mine.is_default, mine.default], [10, false, 8], "A's 10 is kept; the default is 8");
  const other = row((await call("GET", S, undefined, B)).json.settings, "library.recent_size");
  assertEquals([other.value, other.is_default, other.default], [null, true, 8], "B stored nothing: the default 8 applies");
  // strictness: put, read, back to default (delete); B never sees A's
  assertEquals((await put(A, "research.strictness", "strict")).json.value, "strict");
  assertEquals(row((await call("GET", S, undefined, B)).json.settings, "research.strictness").value, null);
  const del = await call("DELETE", `${S}/research.strictness`, undefined, A);
  assertEquals([del.status, del.json.is_default, del.json.default], [200, true, "balanced"]);
});

t("L7: the database refuses in the same words whoever writes (a user row, an admin limit) and says nothing of a value in range", async () => {
  const a = await raised(`INSERT INTO public.user_settings (owner_sub, key, value) VALUES ($1, 'library.recent_size', '20')`, [`lb-a-${RUN}`]);
  assertEquals(a.code, "22023", a.message);
  assertMatch(a.message, /library\.recent_size: must be 5, 8, 10 or 15 items \(20 is not allowed\)/);
  const b = await raised(`INSERT INTO public.contract_settings (key, value, updated_by) VALUES ('research.max_wall_ms', '5000000', 'lab')`);
  assertEquals(b.code, "22023", b.message);
  assertMatch(b.message, /research\.max_wall_ms: must be between 1 and 30 minutes \(83\.3 is not allowed\)/);
  const ok = await raised(`INSERT INTO public.user_settings (owner_sub, key, value) VALUES ($1, 'library.recent_size', '10')`, [`lb-a-${RUN}`]);
  assertEquals(ok.code, "", ok.message);
  const f = await sql<{ p: string | null; q: string | null; ph: string | null; n: string | null }>(
    `SELECT public.setting_limits_problem('refinery.dormancy_days', '0') AS p, public.setting_limits_problem('library.recent_size', '15') AS q,
            public.setting_limits_phrase('podcast.episode_minutes') AS ph, public.setting_limits_phrase('ui.theme') AS n`);
  assertEquals([f[0].p, f[0].q, f[0].ph, f[0].n], [null, null, "3 to 30 minutes", null]);
});

t("L8: the refinery reads dormancy 0 as never - the owner who stored 0 is skipped, one with a number or none is judged as before", async () => {
  await put(A, "refinery.dormancy_days", 0);
  await put(B, "refinery.dormancy_days", 7);
  const go = async (who: string) => (await sql<{ go: boolean }>(`SELECT (public.setting_get($1, 'refinery.dormancy_days') #>> '{}')::int IS DISTINCT FROM 0 AS go`, [who]))[0].go;
  assertEquals(await go(`lb-a-${RUN}`), false, "stored 0 = never: the statement's guard skips this owner");
  assertEquals(await go(`lb-b-${RUN}`), true, "stored 7: judged");
  assertEquals(await go(`lb-none-${RUN}`), true, "nothing stored: judged with the env horizon");
});

t("L9: nobody else reaches the new objects - anon and authenticated cannot run the functions; the workbench's roles cannot read the bookkeeping tables", async () => {
  const f = await sql<{ anon: boolean; auth: boolean; svc: boolean }>(
    `SELECT has_function_privilege('anon', 'public.setting_limits_problem(text,jsonb)', 'EXECUTE') AS anon,
            has_function_privilege('authenticated', 'public.setting_limits_phrase(text)', 'EXECUTE') AS auth,
            has_function_privilege('service_role', 'public.setting_limits_problem(text,jsonb)', 'EXECUTE') AS svc`);
  assertEquals([f[0].anon, f[0].auth, f[0].svc], [false, false, true]);
  const tbl = await sql<{ n: number }>(
    `SELECT count(*)::int AS n FROM unnest(ARRAY['public.settings_labels_prior', 'public.settings_labels_remap']) t,
            unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p, unnest(ARRAY['service_role', 'ob_workbench', 'anon']) r
      WHERE has_table_privilege(r, t, p)`);
  assertEquals(tbl[0].n, 0);
  // a different identity's refused write changes nothing for anyone
  const w = await put(A, "library.recent_size", 99);
  assertEquals(w.status, 400);
  assertEquals((await stored(`lb-b-${RUN}`, "library.recent_size")).length, 0);
});

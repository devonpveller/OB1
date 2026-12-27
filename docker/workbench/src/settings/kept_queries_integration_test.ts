// deno test src/settings/kept_queries_integration_test.ts - the kept-query keys (research-workbench-redesign rwr-r3-memory, slot 808) over a
// REAL workbench and database: the eight keys and their tag, a value stored and read back for every box, the caps (4 slots, 5 recent, 80
// characters, 4096 in all), every malformed or private-shaped value refused (400, nothing stored, and the message never repeats the text),
// versions that never go back, the database guard whoever writes, and two identities (B never sees A's queries: values, versions, counts,
// totals, error messages, nested fields). SKIPPED unless DOCS_TEST_BASE is set; contract-test/run-kept-queries-tests.ps1 [5a] runs it on a
// DISPOSABLE internal network (the real initdb chain incl. slots 400, 490, 550, 700 and 808). Users act through the lab's identity header
// (X-Test-Sub). KQ_MARKER (set by the runner) is a planted query text the runner then searches the logs and the whole database for.
// Environment: DOCS_TEST_BASE, DOCS_TEST_KEY, CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser), KQ_MARKER.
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
const A = { "X-Test-Sub": `kq-a-${rnd()}` };
const B = { "X-Test-Sub": `kq-b-${rnd()}` };
const C = { "X-Test-Sub": `kq-c-${rnd()}` }; // never stores anything: the control for what B sees
const S = "/workbench/settings";
const BOXES = ["ctrl_k", "library", "documents", "podcasts", "imports", "shifting", "runs", "find"];
const KEYS = BOXES.map((b) => `ui.kept_query.${b}`);
const MARKER = Deno.env.get("KQ_MARKER") ?? "kqmarker-unset";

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
const put = (who: Record<string, string>, key: string, value: unknown, version?: number) =>
  call("PUT", `${S}/${key}`, version === undefined ? { value } : { value, version }, who);
const row = (list: { key: string }[], key: string) => list.find((s) => s.key === key) as any;
const slot = (q: string, recent: string[] = []) => ({ q, recent });
const val = (slots: Record<string, unknown>) => ({ slots });
const DOC = "documents/kq/one.md";

t("K1: the catalog - eight keys, user tier, section ui, type kept_query, tag only_you, the caps; none without a tag", async () => {
  const rows = await sql<{ key: string; tier: string; type: string; section: string; tag: string; editable: boolean; validation: any; default_value: unknown }>(
    `SELECT key, tier, type, section, tag, editable, validation, default_value FROM public.settings_keys WHERE key = ANY($1) ORDER BY key`, [KEYS]);
  assertEquals(rows.map((r) => r.key), [...KEYS].sort());
  for (const r of rows) {
    assertEquals([r.tier, r.section, r.type, r.tag, r.editable, r.default_value], ["user", "ui", "kept_query", "only_you", true, null], r.key);
    const caps = { max_slots: 4, max_recent: 5, max_len: 80, max_slot_len: 200 };
    // rwr-search-scope: Ctrl K alone lists the scope words its slots may carry (s)
    assertEquals(r.validation, r.key === "ui.kept_query.ctrl_k" ? { ...caps, scopes: ["document", "library", "library+mine"] } : r.key === "ui.kept_query.find" ? { ...caps, ordered: true } : caps, r.key);
  }
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.settings_keys WHERE tag IS NULL`))[0].n, 0, "slot 550's rule: no key without a tag");
  // the registry holds no result column: nothing but text queries are kept
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.settings_keys WHERE type = 'kept_query' AND key !~ '^ui[.]kept_query[.]'`))[0].n, 0);
});

t("K2: every box stores a general slot and a document slot and reads them back; the settings list carries them for their owner only", async () => {
  for (const k of KEYS) {
    const v = val({ general: slot("x299 vrm thermals", ["10980xe power draw", "cooler clearance"]), [DOC]: slot("", ["only here"]) });
    const w = await put(A, k, v);
    assertEquals(w.status, 200, `${k}: ${w.text}`);
    assertEquals(w.json.tag, "only_you");
    assertEquals(w.json.type, "kept_query");
    assertEquals(row((await call("GET", S, undefined, A)).json.settings, k).value, v);
  }
  // a cleared slot (empty q) keeps its chips; an empty list of slots is allowed (nothing kept)
  assertEquals((await put(A, KEYS[0], val({ general: slot("", ["a", "b", "c", "d", "e"]) }))).status, 200);
  assertEquals((await put(A, KEYS[0], val({}))).status, 200);
  // four slots exactly
  const four = val({ general: slot("g"), "documents/a.md": slot("a"), "documents/b.md": slot("b"), "documents/c.md": slot("c") });
  assertEquals((await put(A, KEYS[1], four)).status, 200);
});

t("K3: the size cap - a fifth slot, a sixth recent query, an 81 character query and an over-long slot id are each a 400 and nothing is stored", async () => {
  const k = KEYS[0];
  const base = await put(A, k, val({ general: slot("keep me") }));
  assertEquals(base.status, 200);
  const v0 = base.json.version;
  const five = val({ general: slot("g"), "documents/a.md": slot(""), "documents/b.md": slot(""), "documents/c.md": slot(""), "documents/d.md": slot("") });
  const cases: [string, unknown][] = [
    ["a fifth slot", five],
    ["a sixth recent query", val({ general: slot("", ["1", "2", "3", "4", "5", "6"]) })],
    ["an 81 character query", val({ general: slot("x".repeat(81)) })],
    ["an 81 character recent query", val({ general: slot("", ["y".repeat(81)]) })],
    ["a slot id over 200 characters", val({ ["documents/" + "z".repeat(200)]: slot("q") })],
  ];
  for (const [what, v] of cases) {
    const r = await put(A, k, v, v0);
    assertEquals(r.status, 400, `${what}: ${r.text}`);
    assert(r.json.error.startsWith(`${k}: `), `${what}: ${r.text}`);
  }
  const got = row((await call("GET", S, undefined, A)).json.settings, k);
  assertEquals(got.version, v0, "no refusal moved a version");
  assertEquals(got.value, val({ general: slot("keep me") }), "no refusal changed the value");
  // 80 characters is fine
  assertEquals((await put(A, k, val({ general: slot("x".repeat(80), ["y".repeat(80)]) }))).status, 200);
  // the caps together keep the biggest allowed value under slot 400's 4096 characters: four 200-character slot ids, each with an 80 character
  // query and five 80 character recent queries is stored whole (the 4096 rule cannot be reached by a value the other caps allow)
  const dense = (c: string) => c.repeat(80);
  const big: Record<string, unknown> = {};
  for (const [i, c] of ["a", "b", "c", "d"].entries()) big[i === 0 ? "general" : "documents/" + c.repeat(190)] = slot(dense(c), ["1", "2", "3", "4", "5"].map((n) => n + dense(c).slice(1)));
  const w = await put(A, k, val(big));
  assertEquals(w.status, 200, w.text);
  assert(JSON.stringify(val(big)).length < 4096, "the largest allowed value is under the 4096 cap");
});

t("K4: every malformed, invisible or credential-shaped value is a 400, and the refusal never repeats the text it judged", async () => {
  const k = KEYS[2];
  const bad: [string, unknown][] = [
    ["a string", "x299"], ["a list", [slot("a")]], ["a number", 5], ["no slots", {}], ["slots as a list", { slots: [] }], ["an extra top field", { slots: {}, results: [] }],
    ["a slot that is not general or a document", val({ other: slot("a") })], ["a slot with a dot segment", val({ "documents/../x": slot("a") })],
    ["a slot with a backslash", val({ "documents/a\\b": slot("a") })], ["a slot that is a credential", val({ "documents/sk-live-abcdef": slot("a") })],
    ["a slot that is not an object", val({ general: "x" })], ["an extra field in a slot (results)", val({ general: { q: "a", recent: [], results: ["r"] } })],
    ["an extra field in a slot (count)", val({ general: { q: "a", recent: [], count: 3 } })], ["a missing q", val({ general: { recent: [] } })],
    ["a missing recent", val({ general: { q: "a" } })], ["q as a number", val({ general: { q: 4, recent: [] } })], ["recent as a string", val({ general: { q: "a", recent: "b" } })],
    ["a recent that is not text", val({ general: { q: "a", recent: [3] } })], ["an empty recent query", val({ general: slot("a", ["  "]) })],
    ["a repeated recent query", val({ general: slot("a", ["Same", "same "]) })],
    ["a control character", val({ general: slot("bell\u0007") })], ["a newline", val({ general: slot("two\nlines") })], ["a zero-width space", val({ general: slot("zero​width") })],
    ["a bidi override", val({ general: slot("‮evil") })], ["a next-line (C1) character", val({ general: slot("c1\u0085") })],
    ["a credential shape (sk-)", val({ general: slot("sk-live-abc123") })], ["a credential shape (ghp_)", val({ general: slot("see ghp_abcdef") })],
    ["a bearer token", val({ general: slot("Bearer abcdef") })], ["a jwt", val({ general: slot("", ["eyJhbGciOi"]) })],
  ];
  const before = row((await call("GET", S, undefined, A)).json.settings, k);
  for (const [what, v] of bad) {
    const r = await put(A, k, v);
    assertEquals(r.status, 400, `${what}: ${r.text}`);
    assert(r.json.error.startsWith(`${k}: `), `${what}: ${r.text}`);
    for (const piece of ["x299", "bell", "two", "sk-live", "ghp_", "Bearer", "eyJ", "evil", "zero", "Same"]) {
      assert(!r.json.error.includes(piece), `${what}: the refusal repeats the text (${piece}): ${r.text}`);
    }
  }
  const nul = await call("PUT", `${S}/${k}`, { value: null }, A);
  assertEquals(nul.status, 400);
  assertEquals(row((await call("GET", S, undefined, A)).json.settings, k).version, before.version, "nothing was stored by any refusal");
  // a query that merely contains a word like "key" or "ghp" without the credential shape is kept
  assertEquals((await put(A, k, val({ general: slot("monkey key ghp tokens") }))).status, 200);
});

t("K5: the database refuses the same whoever writes: a bad value inserted directly is refused, and the new type needs the registry row", async () => {
  const owner = `kq-db-${rnd()}`;
  const direct = async (key: string, value: unknown) => {
    const c = await pool!.connect();
    try {
      await c.queryObject("BEGIN");
      await c.queryObject(`INSERT INTO public.user_settings (owner_sub, key, value, version, updated_by) VALUES ($1, $2, $3::jsonb, 1, 'test')`, [owner, key, JSON.stringify(value)]);
      return "";
    } catch (e) {
      return String((e as { fields?: { code?: string } }).fields?.code ?? (e as Error).message);
    } finally {
      try { await c.queryObject("ROLLBACK"); } catch { /* broken */ }
      c.release();
    }
  };
  assert((await direct(KEYS[0], val({ general: { q: "a", recent: [], results: [1] } }))) !== "", "a direct insert with a result field is refused by the database");
  assert((await direct(KEYS[0], val({ general: slot("x".repeat(81)) }))) !== "", "a direct insert of an 81 character query is refused");
  assert((await direct("ui.kept_query.nothing", val({}))) !== "", "a key that is not in the registry is refused");
  assertEquals(await direct(KEYS[0], val({ general: slot("fine") })), "", "a good value goes through the guard");
  // setting_problem says the same thing the route said
  const why = await sql<{ p: string | null }>(`SELECT public.setting_problem('x', $1, '{"slots":{"general":{"q":"sk-abc","recent":[]}}}'::jsonb) AS p`, [KEYS[0]]);
  assert(why[0].p !== null && !why[0].p.includes("sk-abc"));
});

t("K6: versions never go back and a stale write is a 409; clearing the box (an empty q) is an ordinary write, deleting the key is a versioned delete", async () => {
  const k = KEYS[3];
  const w1 = await put(A, k, val({ general: slot("first", ["old"]) }));
  const v1 = w1.json.version;
  assertEquals((await put(A, k, val({ general: slot("second") }), v1 + 5)).status, 409);
  // the x: the box is cleared, the chip it just held is kept
  const x = await put(A, k, val({ general: slot("", ["first", "old"]) }), v1);
  assertEquals(x.status, 200, x.text);
  assertEquals(row((await call("GET", S, undefined, A)).json.settings, k).value, val({ general: slot("", ["first", "old"]) }));
  const del = await call("DELETE", `${S}/${k}?version=${x.json.version}`, undefined, A);
  assertEquals(del.status, 200, del.text);
  assertEquals([del.json.is_default, del.json.value, del.json.version], [true, null, x.json.version + 1], "a delete is itself a version");
  assertEquals((await put(A, k, val({ general: slot("late") }), v1)).status, 409, "the old version can never match again");
  assertEquals((await put(A, k, val({ general: slot("late") }), x.json.version + 1)).status, 200);
});

t("K7: two identities - B never sees A's kept queries: values, versions, counts, totals, nested fields, error messages", async () => {
  for (const [i, k] of KEYS.entries()) {
    assertEquals((await put(A, k, val({ general: slot(`${MARKER}-a-${i}`, [`${MARKER}-recent-${i}`]), [DOC]: slot(`${MARKER}-doc-${i}`) }))).status, 200);
  }
  // A also DELETES one (a tombstone keeps its version number): B must not see that number either
  const gone = await call("DELETE", `${S}/${KEYS[6]}`, undefined, A);
  assertEquals(gone.status, 200, gone.text);
  assert(gone.json.version >= 2, "A's delete is a version of A's");
  const a = await call("GET", S, undefined, A);
  const b = await call("GET", S, undefined, B);
  const c = await call("GET", S, undefined, C);
  assertEquals(b.json.settings, c.json.settings, "B's list equals the never-stored user's list");
  assertEquals(b.json.settings.length, a.json.settings.length, "the same total");
  for (const k of KEYS) {
    const s = row(b.json.settings, k);
    assert(s.is_default && s.value === null && s.updated_at === null && s.version === 0, `${k} shows A's data to B`);
    assertEquals(row(a.json.settings, k).is_default, k === KEYS[6], k);
  }
  assertEquals(row(a.json.settings, KEYS[6]).version, gone.json.version, "A sees the tombstone's version of A's own key");
  assert(!b.text.includes(MARKER) && !b.text.includes("kq-a-"), "nothing of A is in B's read");
  // B reads the one key: the same as a missing row; a refusal for A's version looks like one for a row that never existed
  const one = await call("GET", `${S}/${KEYS[0]}`, undefined, B);
  assert(!one.text.includes(MARKER), one.text);
  const stale = await put(B, KEYS[0], val({ general: slot("b") }), row(a.json.settings, KEYS[0]).version);
  assertEquals(stale.status, 409);
  assert(/version 0, not /.test(stale.json.error) && !stale.text.includes(MARKER), stale.text);
  const badB = await put(B, KEYS[1], val({ general: slot("x".repeat(81)) }));
  const badC = await put(C, KEYS[1], val({ general: slot("x".repeat(81)) }));
  assertEquals(badB.text, badC.text);
  // B writes and deletes the same keys: A's rows stay as they were
  const wb = await put(B, KEYS[0], val({ general: slot("from B") }));
  assertEquals(wb.status, 200);
  // the answer to B's write is B's own row: B's value, B's first version - never A's row
  assertEquals([wb.json.value, wb.json.version], [val({ general: slot("from B") }), 1]);
  const wc = await put(C, KEYS[5], val({ general: slot("from C") }));
  assertEquals([wc.json.value, wc.json.version], [val({ general: slot("from C") }), 1]);
  const dc = await call("DELETE", `${S}/${KEYS[6]}`, undefined, C); // A deleted this key (a tombstone of A's); C never stored it: a delete of nothing, C's own answer
  const one6 = await call("GET", `${S}/${KEYS[6]}`, undefined, B);
  assert(one6.status === 200 || one6.status === 404, one6.text);
  if (one6.status === 200) assertEquals([one6.json.value, one6.json.version], [null, 0], "B's single read of the key A deleted: nothing, version 0");
  assertEquals([dc.status, dc.json.value, dc.json.is_default, dc.json.version], [200, null, true, 0]);
  await call("DELETE", `${S}/${KEYS[1]}`, undefined, B);
  const a2 = await call("GET", S, undefined, A);
  assertEquals(row(a2.json.settings, KEYS[0]).value.slots.general.q, `${MARKER}-a-0`);
  assertEquals(row(a2.json.settings, KEYS[1]).value.slots[DOC].q, `${MARKER}-doc-1`);
  // a user-tier key cannot be written for another subject: the owner is the seam's, never a field of the request
  const forged = await call("PUT", `${S}/${KEYS[2]}?owner_sub=${encodeURIComponent(A["X-Test-Sub"])}`, { value: val({ general: slot("forged") }), owner_sub: A["X-Test-Sub"] }, B);
  assert(forged.status === 200 || forged.status === 400, forged.text);
  assertEquals(row((await call("GET", S, undefined, A)).json.settings, KEYS[2]).value.slots.general.q, `${MARKER}-a-2`, "B could not write A's row");
});

t("K8: the queries are in user_settings and nowhere else in the database (planted marker): not the admin audit log, not a shared table", async () => {
  const found = await sql<{ t: string; n: number }>(
    `SELECT 'user_settings' AS t, count(*)::int AS n FROM public.user_settings WHERE value::text LIKE '%' || $1 || '%'
     UNION ALL SELECT 'settings_admin_audit', count(*)::int FROM public.settings_admin_audit WHERE coalesce(old_value::text, '') || coalesce(new_value::text, '') LIKE '%' || $1 || '%'
     UNION ALL SELECT 'contract_settings', count(*)::int FROM public.contract_settings WHERE value::text LIKE '%' || $1 || '%'
     UNION ALL SELECT 'thoughts', count(*)::int FROM public.thoughts WHERE content LIKE '%' || $1 || '%'`, [MARKER]);
  const by = Object.fromEntries(found.map((r) => [r.t, r.n]));
  assert(by.user_settings >= 7, `the marker is stored for its owner (seven keys: A deleted the seventh in K7): ${JSON.stringify(by)}`);
  assertEquals([by.settings_admin_audit, by.contract_settings, by.thoughts], [0, 0, 0], JSON.stringify(by));
});

t("K9: the scope word s (rwr-search-scope) - Ctrl K's slots accept one of the three scope words and nothing else; the other boxes refuse it; a value from before still reads", async () => {
  const k = KEYS[0];
  // own identities: K9 must not disturb the rows K7 planted for A (K8's marker scan and the runner's dump count read them)
  const A = { "X-Test-Sub": `kq-sd-${rnd()}` }, B = { "X-Test-Sub": `kq-se-${rnd()}` };
  const WORDS = ["document", "library", "library+mine"];
  // each word, in the general slot and in a document slot, stored and read back whole
  for (const w of WORDS) {
    const v = val({ general: { q: "x299", recent: ["x299"], s: w }, [DOC]: { q: "", recent: [], s: w } });
    const r = await put(A, k, v);
    assertEquals(r.status, 200, `${w}: ${r.text}`);
    assertEquals(row((await call("GET", S, undefined, A)).json.settings, k).value, v, w);
  }
  const base = await put(A, k, val({ general: { q: "keep", recent: ["keep"], s: "library" } }));
  const v0 = base.json.version;
  const bad: [string, unknown][] = [
    ["an unknown word", "everything"], ["a word in the wrong case", "Library"], ["a word with a space", "library "], ["an empty word", ""],
    ["the words joined", "library,document"], ["a number", 3], ["null", null], ["a list", ["library"]], ["a boolean", true], ["an object", { kind: "library" }],
  ];
  for (const [what, s] of bad) {
    const r = await put(A, k, val({ general: { q: "x", recent: [], s } }), v0);
    assertEquals(r.status, 400, `${what}: ${r.text}`);
    assert(r.json.error.startsWith(`${k}: `), `${what}: ${r.text}`);
    assert(!r.json.error.includes("everything") && !r.json.error.includes("Library"), `${what}: the refusal repeats the word: ${r.text}`);
  }
  // an extra key beside q, recent and s (a result, a count, a second scope) is refused
  for (const extra of [{ results: ["r"] }, { count: 3 }, { scope: "library" }, { S: "library" }]) {
    const r = await put(A, k, val({ general: { q: "x", recent: [], s: "library", ...extra } }), v0);
    assertEquals(r.status, 400, JSON.stringify(extra) + r.text);
  }
  // s is not a top-level field either
  assertEquals((await put(A, k, { slots: {}, s: "library" }, v0)).status, 400);
  // a stale version is a 409, and no refusal moved the row
  assertEquals((await put(A, k, val({ general: { q: "late", recent: [], s: "library" } }), v0 + 7)).status, 409);
  const got = row((await call("GET", S, undefined, A)).json.settings, k);
  assertEquals([got.version, got.value], [v0, val({ general: { q: "keep", recent: ["keep"], s: "library" } })], "nothing a refusal did changed the row");
  // the other six boxes refuse s: only Ctrl K's key lists scopes
  for (const other of KEYS.slice(1)) {
    const r = await put(A, other, val({ general: { q: "x", recent: [], s: "library" } }));
    assertEquals(r.status, 400, `${other}: ${r.text}`);
  }
  // a value from before the change (no s) is still accepted and read back, and a slot can drop its s again
  const old = val({ general: slot("old", ["older"]), [DOC]: slot("") });
  assertEquals((await put(A, k, old, v0)).status, 200);
  assertEquals(row((await call("GET", S, undefined, A)).json.settings, k).value, old);
  // two identities: B never sees A's scope, and B's own default (no row) is unchanged
  assertEquals((await put(A, k, val({ general: { q: "", recent: [], s: "library+mine" } }))).status, 200);
  const b = await call("GET", S, undefined, B);
  const bk = row(b.json.settings, k);
  assert(bk.is_default && bk.value === null && bk.version === 0 && !b.text.includes(A["X-Test-Sub"]), "B sees nothing of A's scope (the registry row lists the scope words; the value is B's default)");
  assertEquals((await put(B, k, val({ general: { q: "", recent: [], s: "library" } }))).json.value, val({ general: { q: "", recent: [], s: "library" } }));
  assertEquals(row((await call("GET", S, undefined, A)).json.settings, k).value, val({ general: { q: "", recent: [], s: "library+mine" } }), "B's write left A's row alone");
  // the database refuses the same whoever writes
  const owner = `kq-s-${rnd()}`;
  const direct = async (key: string, value: unknown) => {
    const c = await pool!.connect();
    try {
      await c.queryObject("BEGIN");
      await c.queryObject(`INSERT INTO public.user_settings (owner_sub, key, value, version, updated_by) VALUES ($1, $2, $3::jsonb, 1, 'test')`, [owner, key, JSON.stringify(value)]);
      return "";
    } catch (e) {
      return String((e as { fields?: { code?: string } }).fields?.code ?? (e as Error).message);
    } finally {
      try { await c.queryObject("ROLLBACK"); } catch { /* broken */ }
      c.release();
    }
  };
  assert((await direct(k, val({ general: { q: "", recent: [], s: "everything" } }))) !== "", "a direct insert of an unknown scope word is refused");
  assert((await direct(KEYS[1], val({ general: { q: "", recent: [], s: "library" } }))) !== "", "a direct insert of s into another box is refused");
  assertEquals(await direct(k, val({ general: { q: "", recent: [], s: "document" } })), "", "a good scope goes through the guard");
});

t("rwr-doc-find-tool: the find box stores the order of use; no other box takes it, and a bad one is refused", async () => {
  const k = "ui.kept_query.find";
  const u = (n: unknown) => val({ [DOC]: { q: "x299", recent: ["x299"], u: n }, general: slot("no order") });
  const set = async (key: string, v: unknown) => (await put(A, key, v)).status;
  await call("DELETE", `${S}/${k}`, undefined, A);
  assertEquals(await set(k, u(7)), 200);
  assertEquals(row((await call("GET", S, undefined, A)).json.settings, k).value, u(7), "stored as sent, the slot without an order too");
  for (const bad of [-1, 1.5, "7", null, 1e20]) assertEquals(await set(k, u(bad)), 400, JSON.stringify(bad));
  assertEquals(await set("ui.kept_query.library", u(7)), 400);
});

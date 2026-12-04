// deno test src/contracts/saved_integration_test.ts - Saved items (rwr-saved) over a REAL workbench and database, as TWO users.
// SKIPPED unless SAVED_TEST_BASE and CONTRACT_TEST_DB_HOST are set; contract-test/run-saved-tests.ps1 runs it in its disposable lab
// (the real initdb chain incl. 791-init-saved-items.sql, fixtures.sql, the :wt workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub).
// Never point it at a live stack.
// Environment: SAVED_TEST_BASE, SAVED_TEST_KEY, SAVED_TEST_SUB_HEADER (default X-Test-Sub),
// CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser: plants and snapshots).
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("SAVED_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("SAVED_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("SAVED_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
// V1..V11 name the acceptance statements (test-plans/rwr-saved.md)
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });

// deno-lint-ignore no-explicit-any
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const A = `sv-a-${rnd()}`;
const B = `sv-b-${rnd()}`;
const R = rnd();
const SAVED = "/workbench/contract/saved";
const SRC = "11111111-1111-4111-8111-111111111111"; // fixtures.sql: the active source
const SUPPRESSED = "22222222-2222-4222-8222-222222222222"; // fixtures.sql: the suppressed source
const CLAIM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"; // fixtures.sql: a shared claim
const REF = "f2000000-0000-4000-8000-000000000001"; // fixtures.sql: a reference record
const MISSING = "00000000-0000-4000-8000-00000000dead";

async function call(who: string, method: string, path: string, body?: unknown, raw?: string) {
  const headers: Record<string, string> = { "x-brain-key": KEY, [SUB_HEADER]: who };
  if (body !== undefined || raw !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await r.text();
  // deno-lint-ignore no-explicit-any
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const save = (who: string, item_kind: string, item_id: string, kind = "reading", over: Record<string, unknown> = {}) =>
  call(who, "POST", SAVED, { item_kind, item_id, kind, ...over });
const list = (who: string, q = "") => call(who, "GET", SAVED + q);

// a PRIVATE-report claim planted for A (the planted marker), and a private (inlet) source of A's
const MARK = `SAVED-MARKER-${R}`;
let privClaim = "";
let privSource = "";
let planted = false;
async function plant() {
  if (planted) return;
  const th = (await sql<{ id: string }>(`INSERT INTO public.threads (name, description, status) VALUES ($1, 'saved lab thread', 'active') RETURNING id`, [`Saved lab thread ${R}`]))[0].id;
  const rep = (await sql<{ id: string }>(
    `INSERT INTO public.research_private_reports (research_key, owner_sub, title, content) VALUES ($1, $2, 'a private report', 'the private report body') RETURNING id`,
    [`rk-saved-${R}`, A],
  ))[0].id;
  privClaim = (await sql<{ id: string }>(
    `SELECT f.id FROM public.find_or_create_claim($1, $2::uuid, NULL) f`, [`The ${MARK} private-report sentence reproduced across twelve trials.`, th],
  ))[0].id;
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, privClaim]);
  // A's own private source (slot 440's store; read only through its owner-only function)
  // inlet_private_sources is LIKE public.sources with no defaults: copy a shared row (as cast_integration_test.ts does), never a bare column list
  privSource = crypto.randomUUID();
  await sql(
    `INSERT INTO public.inlet_private_sources
     SELECT (jsonb_populate_record(NULL::public.inlet_private_sources, to_jsonb(s) || jsonb_build_object(
               'id', $1::uuid, 'url', $2::text, 'title', $3::text, 'content', $4::text, 'content_hash', md5($1::text),
               'content_type', 'email_body', 'inlet_owner_sub', $5::text))).*
       FROM public.sources s WHERE s.id = $6::uuid`,
    [privSource, `https://mail.example.org/${R}`, `Private mail title ${MARK}`, `private mail body ${MARK}`, A, SRC],
  );
  // the plant must exist: V9 can never run on nothing again
  const there = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.inlet_private_sources WHERE id = $1`, [privSource]);
  assertEquals(there[0].n, 1, "the private source was not planted");
  assert(privClaim !== "" && privSource !== "", "the plant is empty");
  planted = true;
}

// the shared knowledge a saved item must not touch: every row of these tables, hashed
const SHARED = ["sources", "source_chunks", "claims", "claim_sources", "reference_records", "source_trail_events", "source_tombstones", "wiki_pages", "user_flags"];
async function snapshot() {
  const out: Record<string, string> = {};
  for (const tb of SHARED) {
    const ex = await sql<{ r: string | null }>(`SELECT to_regclass('public.${tb}')::text AS r`);
    if (!ex[0].r) continue;
    const r = await sql<{ n: number; h: string }>(`SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '' ORDER BY x::text)), '') AS h FROM public.${tb} x`);
    out[tb] = `${r[0].n}:${r[0].h}`;
  }
  return out;
}

t("V1: a person saves a source, a claim and a reference; the list is theirs, with the unread count; the row is a reference only", async () => {
  const s = await save(A, "source", SRC);
  assertEquals(s.status, 201, s.text);
  assertEquals(Object.keys(s.json).sort(), ["created_at", "id", "item_id", "item_kind", "kind", "read", "read_at", "view"]);
  assertEquals([s.json.read, s.json.view.state, s.json.view.title], [false, "active", "Active fixture source"]);
  assertEquals((await save(A, "claim", CLAIM, "favourite")).status, 201);
  assertEquals((await save(A, "reference", REF)).status, 201);
  const l = await list(A);
  assertEquals(l.status, 200);
  assertEquals([l.json.total, l.json.unread, l.json.items.length], [3, 2, 3]);
  const rows = await sql(`SELECT * FROM public.saved_items WHERE owner_sub = $1`, [A]);
  assertEquals(rows.length, 3);
  assertEquals(Object.keys(rows[0]).sort(), ["created_at", "id", "item_id", "item_kind", "kind", "owner_sub", "read_at"]);
});

t("V2: another person sees none of it: lists, unread, totals, favourites-by-topic, of-item, and never a hint in an error", async () => {
  for (const q of ["", "?kind=reading", "?kind=favourite"]) {
    const b = await list(B, q);
    assertEquals(b.status, 200);
    assertEquals(b.json, { items: [], total: 0, unread: 0 });
  }
  assertEquals((await call(B, "GET", `${SAVED}/favourites-by-topic`)).json, { groups: [], total: 0 });
  assertEquals((await call(B, "GET", `${SAVED}/of-item?item_kind=source&item_id=${SRC}`)).json, { saved: [] });
  const mine = (await list(A)).json.items[0].id as string;
  const bad = [
    await call(B, "PATCH", `${SAVED}/${mine}`, { read: true }), await call(B, "DELETE", `${SAVED}/${mine}`),
  ];
  const gone = [
    await call(B, "PATCH", `${SAVED}/${MISSING}`, { read: true }), await call(B, "DELETE", `${SAVED}/${MISSING}`),
  ];
  for (let i = 0; i < 2; i++) {
    assertEquals(bad[i].status, 404);
    assertEquals([bad[i].status, bad[i].json], [gone[i].status, gone[i].json]);
  }
  const junk = await call(B, "DELETE", `${SAVED}/not-an-id`);
  assertEquals([junk.status, junk.json], [gone[1].status, gone[1].json]);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE id = $1`, [mine]))[0].n, 1);
  assertEquals((await list(A)).json.total, 3);
});

t("V3: B saving the very same shared thing gets their own row; counts and ids never cross", async () => {
  const b = await save(B, "source", SRC);
  assertEquals(b.status, 201);
  const a = (await list(A, "?kind=reading")).json.items.find((x: { item_id: string }) => x.item_id === SRC);
  assertNotEquals(b.json.id, a.id);
  assertEquals((await list(B)).json.total, 1);
  assertEquals((await list(A)).json.total, 3);
  assertEquals((await call(B, "DELETE", `${SAVED}/${b.json.id}`)).status, 200);
  assertEquals((await list(A)).json.total, 3);
});

t("V4: saving the same thing the same way twice is one row and one id", async () => {
  const one = await save(A, "source", SRC), two = await save(A, "source", SRC);
  assertEquals([one.status, two.status], [201, 201], one.text + two.text);
  assertEquals(one.json.id, two.json.id);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub = $1 AND item_id = $2`, [A, SRC]))[0].n, 1);
  // the same item as a favourite as well is a second row (a different kind)
  const fav = await save(A, "source", SRC, "favourite");
  assertEquals(fav.status, 201);
  assertNotEquals(fav.json.id, one.json.id);
  assertEquals((await call(A, "GET", `${SAVED}/of-item?item_kind=source&item_id=${SRC}`)).json.saved.length, 2);
  assertEquals((await call(A, "DELETE", `${SAVED}/${fav.json.id}`)).status, 200);
});

t("V5: mark read and unread: the unread count moves for the owner only; a favourite has no read mark", async () => {
  const id = (await save(A, "source", SRC)).json.id as string;
  const unread0 = (await list(A)).json.unread as number;
  const r = await call(A, "PATCH", `${SAVED}/${id}`, { read: true });
  assertEquals([r.status, r.json.read], [200, true]);
  assert(typeof r.json.read_at === "string");
  assertEquals((await list(A)).json.unread, unread0 - 1);
  assertEquals((await list(B)).json.unread, 0);
  const u = await call(A, "PATCH", `${SAVED}/${id}`, { read: false });
  assertEquals([u.status, u.json.read, u.json.read_at], [200, false, null]);
  const fav = (await list(A, "?kind=favourite")).json.items[0].id as string;
  assertEquals((await call(A, "PATCH", `${SAVED}/${fav}`, { read: true })).status, 400);
  assertEquals((await call(A, "PATCH", `${SAVED}/${id}`, { read: true, owner_sub: B })).status, 400);
  assertEquals((await call(A, "PATCH", `${SAVED}/${id}`, { read: "yes" })).status, 400);
});

t("V6: saved items never drop off: after 40 other saves and takings-away, and after any 'recently viewed' churn, every saved item is still listed", async () => {
  const before = (await list(A)).json.items.map((x: { id: string }) => x.id).sort();
  const extra: string[] = [];
  for (let i = 0; i < 40; i++) {
    const s = await save(A, i % 2 ? "claim" : "source", i % 2 ? CLAIM : SRC, i % 2 ? "reading" : "favourite");
    if (s.status === 201) extra.push(s.json.id);
    await call(A, "GET", "/workbench/contract/sources/" + SRC + "/reader"); // opening items does not touch the list
  }
  for (const id of extra) if (!before.includes(id)) await call(A, "DELETE", `${SAVED}/${id}`);
  const after = (await list(A)).json.items.map((x: { id: string }) => x.id);
  for (const id of before) assert(after.includes(id), `saved item ${id} dropped off`);
  assertEquals(after.length, before.length);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub = $1`, [A]))[0].n, before.length);
});

t("V7: a saved source that is later suppressed shows its state and reason, not its title; it is not removed", async () => {
  assertEquals((await save(A, "source", SUPPRESSED)).status, 201);
  const l = await list(A);
  const it = l.json.items.find((x: { item_id: string }) => x.item_id === SUPPRESSED);
  assert(it, "the suppressed source is still listed");
  assertEquals(it.view.state, "suppressed");
  assert(typeof it.view.reason === "string" && it.view.reason.length > 0);
  assertEquals([it.view.title, it.view.snippet, it.view.url, it.view.topics], [null, null, null, []]);
  assert(!JSON.stringify(it).includes("Suppressed fixture source"), "no word of a hidden source");
  // an active one becomes hidden under the list, live
  const own = (await sql<{ id: string }>(`INSERT INTO public.sources (url, title, content, content_type) VALUES ($1, $2, 'text', 'web_article') RETURNING id`, [`https://example.org/sv-${R}`, `Later hidden ${R}`]))[0].id;
  assertEquals((await save(A, "source", own)).json.view.title, `Later hidden ${R}`);
  await sql(`UPDATE public.sources SET retraction_committed_at = now(), suppression_reason = $2 WHERE id = $1`, [own, "wrong source (lab)"]);
  const h = (await list(A)).json.items.find((x: { item_id: string }) => x.item_id === own);
  assertEquals([h.view.state, h.view.reason, h.view.title], ["suppressed", "wrong source (lab)", null]);
});

t("V8: a claim from A's PRIVATE report: A can save and see it; B cannot save it, and it is the same 404 as a missing claim; nothing of it is in saved_items", async () => {
  await plant();
  const a = await save(A, "claim", privClaim, "favourite");
  assertEquals(a.status, 201, a.text);
  assertEquals([a.json.view.private, a.json.view.title?.includes(MARK)], [true, true]);
  const b = await save(B, "claim", privClaim, "favourite");
  const gone = await save(B, "claim", MISSING, "favourite");
  assertEquals(b.status, 404);
  assertEquals([b.status, b.json], [gone.status, gone.json]);
  assertEquals((await list(B)).json, { items: [], total: 0, unread: 0 });
  assertEquals((await call(B, "GET", `${SAVED}/favourites-by-topic`)).json, { groups: [], total: 0 });
  for (const r of [await list(B), await call(B, "GET", `${SAVED}/favourites-by-topic`), b]) assert(!r.text.includes(MARK) && !r.text.includes(privClaim), r.text);
  // the stored row is a reference: the marker is in the claim's own tables and NOT in saved_items
  const hits: string[] = [];
  for (const { t: tb } of await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)) {
    const n = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public."${tb}" x WHERE x::text LIKE $1`, [`%${MARK}%`]))[0].n;
    if (n > 0) hits.push(tb);
  }
  assert(!hits.includes("saved_items"), `the marker reached saved_items (${hits.join(", ")})`);
  const row = (await sql<{ r: string }>(`SELECT x::text AS r FROM public.saved_items x WHERE owner_sub = $1 AND item_id = $2`, [A, privClaim]))[0].r;
  assert(!row.includes(MARK));
  // the same claim shown in A's by-topic favourites for A only
  const g = await call(A, "GET", `${SAVED}/favourites-by-topic`);
  assert(g.text.includes(MARK));
  assert(!(await call(B, "GET", `${SAVED}/of-item?item_kind=claim&item_id=${privClaim}`)).text.includes(privClaim));
});

t("V9: A's own PRIVATE source: A can save it (a reference only); B gets the same 404 as a missing source", async () => {
  await plant();
  const a = await save(A, "source", privSource);
  assertEquals(a.status, 201, a.text);
  assertEquals([a.json.view.private, a.json.view.title?.includes(MARK)], [true, true]);
  const b = await save(B, "source", privSource);
  const gone = await save(B, "source", MISSING);
  assertEquals([b.status, b.json], [gone.status, gone.json]);
  assertEquals(b.status, 404);
  assert(!(await list(B)).text.includes(MARK));
  const row = (await sql<{ r: string }>(`SELECT x::text AS r FROM public.saved_items x WHERE owner_sub = $1 AND item_id = $2`, [A, privSource]))[0].r;
  assert(!row.includes(MARK) && !row.includes("mail.example.org"));
  const tbl = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items x WHERE x::text LIKE $1`, [`%${MARK}%`]))[0].n;
  assertEquals(tbl, 0);
});

t("V10: a kind the registry does not know is 422, an unknown or user-shaped field is 400, a bad id is 400, a missing item is 404; none writes a row", async () => {
  const before = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items`))[0].n;
  assertEquals((await save(A, "source", SRC, "nope")).status, 422);
  assertEquals((await save(A, "thought", SRC)).status, 422);
  assertEquals((await save(A, "source", SRC, "reading", { owner_sub: B })).status, 400);
  assertEquals((await save(A, "source", SRC, "reading", { user: B })).status, 400);
  assertEquals((await save(A, "source", SRC, "reading", { title: "x" })).status, 400);
  assertEquals((await save(A, "source", "not-an-id")).status, 400);
  assertEquals((await save(A, "source", MISSING)).status, 404);
  assertEquals((await call(A, "POST", SAVED, undefined, "{not json")).status, 400);
  assertEquals((await list(A, "?kind=nope")).status, 422);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items`))[0].n, before);
});

t("V11: saving changes nothing about any shared table", async () => {
  const before = await snapshot();
  await save(A, "source", SRC, "favourite");
  await save(A, "reference", REF, "favourite");
  await call(A, "PATCH", `${SAVED}/${(await list(A, "?kind=reading")).json.items[0].id}`, { read: true });
  const after = await snapshot();
  assertEquals(after, before);
  assertNotEquals(Object.keys(after).length, 0);
});

t("V12: favourites by topic: a claim sits under its thread, an item without a topic in the null group; a person sees only their own", async () => {
  const g = await call(A, "GET", `${SAVED}/favourites-by-topic`);
  assertEquals(g.status, 200);
  assert(Array.isArray(g.json.groups) && g.json.groups.length >= 1);
  const flat = g.json.groups.flatMap((x: { items: unknown[] }) => x.items);
  assert(flat.length >= 1);
  assertEquals(g.json.total, (await list(A, "?kind=favourite")).json.total);
  assert(g.json.groups.every((x: { topic: string | null }, i: number, all: { topic: string | null }[]) => x.topic !== null || i === all.length - 1), "the no-topic group is last");
  assertEquals((await call(B, "GET", `${SAVED}/favourites-by-topic`)).json.total, 0);
});

t("V13: the table holds exactly the grants the app needs: select, insert, delete, and update of read_at only", async () => {
  const g = await sql<{ p: string }>(`SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE table_name = 'saved_items' AND grantee = 'service_role' ORDER BY 1`);
  assertEquals(g.map((r) => r.p), ["DELETE", "INSERT", "SELECT"]);
  const c = await sql<{ c: string }>(`SELECT column_name AS c FROM information_schema.column_privileges WHERE table_name = 'saved_items' AND grantee = 'service_role' AND privilege_type = 'UPDATE' ORDER BY 1`);
  assertEquals(c.map((r) => r.c), ["read_at"]);
});

t("V14: the same save at the same moment, 25 requests x 6 rounds: every answer is a 201 with the one id, and the table holds one row", async () => {
  const bad: string[] = [];
  for (let round = 0; round < 6; round++) {
    const own = (await sql<{ id: string }>(`INSERT INTO public.sources (url, title, content, content_type) VALUES ($1, $2, 'text', 'web_article') RETURNING id`, [`https://example.org/svr-${R}-${round}`, `Race ${R} ${round}`]))[0].id;
    const rs = await Promise.all(Array.from({ length: 25 }, () => save(A, "source", own)));
    const st = rs.map((r) => r.status);
    const ids = new Set(rs.map((r) => r.json?.id).filter(Boolean));
    if (st.some((x) => x !== 201) || ids.size !== 1) bad.push(`round ${round}: statuses ${JSON.stringify(st)}, ${ids.size} id(s), first refusal ${rs.find((r) => r.status !== 201)?.text?.slice(0, 160)}`);
    const n = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub = $1 AND item_id = $2`, [A, own]))[0].n;
    if (n !== 1) bad.push(`round ${round}: ${n} rows`);
  }
  assertEquals(bad, []);
});

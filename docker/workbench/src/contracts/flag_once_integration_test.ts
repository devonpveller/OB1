// deno test src/contracts/flag_once_integration_test.ts - rw-flag-once (slot 823) over a REAL workbench and database.
// SKIPPED unless FLAGS_TEST_BASE and CONTRACT_TEST_DB_HOST are set; contract-test/run-flags-tests.ps1 runs it in its disposable lab
// (initdb chain incl. 823-init-flag-once.sql). Never point it at a live stack. Same environment as flags_integration_test.ts.
// F9  the race: many flags at the same moment by one person on one item leave ONE open row (red on the base: many)
// F10 a second flag answers with the one that exists (200, already_flagged), and nothing of the first changes
// F11 a withdrawn flag does not count: the item can be flagged again, the history stays
// F12 back to open while another open flag exists: a plain 409, nothing changed
// F13 two people, one item: neither learns of the other's flag (answer, status, shape); the same 404 before any lookup of flags
// F14 the list: item_ids with a limit, next pages; without them the old answer
// F15 the database holds the rule (the index, unique, partial, valid) and a direct second open row is refused by it
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("FLAGS_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("FLAGS_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("FLAGS_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 4, true)
  : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try {
    return (await c.queryObject<T>(text, args)).rows;
  } finally {
    c.release();
  }
}
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const SRC = "11111111-1111-4111-8111-111111111111";
const CLAIM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const REF = "f2000000-0000-4000-8000-000000000001";
const FL = "/workbench/contract/flags";

async function call(who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-brain-key": KEY };
  if (who !== "admin") headers[SUB_HEADER] = who;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const flag = (who: string, over: Record<string, unknown> = {}) =>
  call(who, "POST", FL, { item_kind: "source", item_id: SRC, reason: "low_quality", note: "n", from: { kind: "source", ref: SRC }, ...over });
const openCount = async (who: string, kind: string, id: string) =>
  (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_flags WHERE owner_sub = $1 AND item_kind = $2 AND item_id = $3 AND state = 'open'`, [who, kind, id]))[0].n;

t("F9: 12 flags sent at the same moment by one person for one item leave ONE open row", async () => {
  const P = `once-race-${rnd()}`;
  const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => flag(P, { item_kind: "claim", item_id: CLAIM, note: `race ${i}` })));
  const bad = rs.filter((r) => ![200, 201].includes(r.status));
  assertEquals(bad.length, 0, bad.map((r) => `${r.status} ${r.text}`).join("; "));
  assertEquals(rs.filter((r) => r.status === 201).length, 1, "exactly one answered as new");
  assertEquals(new Set(rs.map((r) => r.json.id)).size, 1, "every answer names the same flag");
  assertEquals(rs.filter((r) => r.json.already_flagged === true).length, 11);
  assertEquals(rs.find((r) => r.status === 201)!.json.already_flagged, false);
  assertEquals(await openCount(P, "claim", CLAIM), 1);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_flags WHERE owner_sub = $1`, [P]))[0].n, 1, "no second row of any state");
  // the same moment, two kinds: each its own rule
  const mix = await Promise.all([
    flag(P, { item_kind: "claim", item_id: CLAIM }), flag(P, { item_kind: "source" }), flag(P, { item_kind: "source" }),
    flag(P, { item_kind: "reference", item_id: REF }), flag(P, { item_kind: "reference", item_id: REF }),
  ]);
  assertEquals(mix.map((r) => r.status).sort(), [200, 200, 200, 201, 201]);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_flags WHERE owner_sub = $1 AND state = 'open'`, [P]))[0].n, 3);
});

t("F10: a second flag answers with the flag that exists (200, already_flagged); the first reason, note and place stay", async () => {
  const P = `once-same-${rnd()}`;
  const doc = `documents/${P}/first.md`;
  const first = await flag(P, { reason: "wrong_claim", note: "FIRST-NOTE", from: { kind: "document", ref: doc } });
  assertEquals(first.status, 201, first.text);
  assertEquals(first.json.already_flagged, false);
  const before = (await sql(`SELECT * FROM public.user_flags WHERE id = $1`, [first.json.id]))[0];
  const second = await flag(P, { reason: "duplicate", note: "SECOND-NOTE", from: { kind: "source", ref: SRC } });
  assertEquals(second.status, 200, second.text);
  assertEquals(second.json.already_flagged, true);
  assertEquals(second.json.id, first.json.id);
  assertEquals([second.json.reason, second.json.note, second.json.from], ["wrong_claim", "FIRST-NOTE", { kind: "document", ref: doc }]);
  assert(!second.text.includes("SECOND-NOTE"));
  assertEquals((await sql(`SELECT * FROM public.user_flags WHERE id = $1`, [first.json.id]))[0], before, "the row is byte for byte the same (updated_at too)");
  // a request the checks refuse is refused whether or not the flag exists
  assertEquals((await flag(P, { reason: "spam" })).status, 422);
  assertEquals((await flag(P, { item_id: crypto.randomUUID() })).status, 404);
  // the old answer keys are all still there for a caller that does not read the new one
  for (const k of ["id", "item_kind", "item_id", "reason", "note", "from", "state", "created_at", "updated_at", "flagged_by"]) assert(k in second.json, k);
});

t("F11: a withdrawn flag does not count: the item can be flagged again; the history stays", async () => {
  const P = `once-again-${rnd()}`;
  const a = await flag(P, { note: "one" });
  assertEquals((await call(P, "PATCH", `${FL}/${a.json.id}`, { state: "withdrawn" })).status, 200);
  const b = await flag(P, { note: "two" });
  assertEquals(b.status, 201, b.text);
  assertNotEquals(b.json.id, a.json.id);
  assertEquals(b.json.already_flagged, false);
  const rows = await sql<{ id: string; state: string; note: string }>(`SELECT id, state, note FROM public.user_flags WHERE owner_sub = $1 ORDER BY created_at`, [P]);
  assertEquals(rows.map((r) => [r.state, r.note]), [["withdrawn", "one"], ["open", "two"]]);
  const c = await flag(P, { note: "three" });
  assertEquals([c.status, c.json.id], [200, b.json.id]);
});

t("F12: back to open while another open flag exists is a plain 409 and changes nothing; with none, it reopens", async () => {
  const P = `once-reopen-${rnd()}`;
  const a = await flag(P, { note: "old" });
  assertEquals((await call(P, "PATCH", `${FL}/${a.json.id}`, { state: "withdrawn" })).status, 200);
  const b = await flag(P, { note: "new" });
  assertEquals(b.status, 201);
  const before = (await sql(`SELECT * FROM public.user_flags WHERE id = $1`, [a.json.id]))[0];
  const r = await call(P, "PATCH", `${FL}/${a.json.id}`, { state: "open", note: "changed too" });
  assertEquals(r.status, 409, r.text);
  assert(typeof r.json.error === "string" && !/duplicate key|uq_user_flags|violates|constraint|23505/i.test(r.text), r.text);
  assertEquals((await sql(`SELECT * FROM public.user_flags WHERE id = $1`, [a.json.id]))[0], before, "nothing changed, the note neither");
  assertEquals(await openCount(P, "source", SRC), 1);
  // taking the other back first lets it reopen
  assertEquals((await call(P, "PATCH", `${FL}/${b.json.id}`, { state: "withdrawn" })).status, 200);
  assertEquals((await call(P, "PATCH", `${FL}/${a.json.id}`, { state: "open" })).status, 200);
  // an edit of an open flag's reason or note is not a second open flag
  assertEquals((await call(P, "PATCH", `${FL}/${a.json.id}`, { reason: "duplicate" })).status, 200);
  assertEquals((await call(P, "PATCH", `${FL}/${a.json.id}`, { state: "open" })).status, 200, "open to open");
  // another person's flag is the missing-flag answer, as before
  const other = await call(`once-other-${rnd()}`, "PATCH", `${FL}/${a.json.id}`, { state: "open" });
  assertEquals(other.status, 404);
});

t("F13: two people, one item: both flag it; neither learns of the other's flag", async () => {
  const A = `once-a-${rnd()}`, B = `once-b-${rnd()}`;
  const mark = `F13-${rnd()}`;
  const a = await flag(A, { note: mark, reason: "wrong_claim" });
  assertEquals(a.status, 201);
  const b = await flag(B, { note: "mine" });
  assertEquals(b.status, 201, "B's first flag is new although A's exists");
  assertEquals(b.json.already_flagged, false);
  assertNotEquals(b.json.id, a.json.id);
  assert(!b.text.includes(mark) && !b.text.includes(a.json.id) && !b.text.includes(A));
  assertEquals(b.json.flagged_by, null);
  // B's repeat is B's own
  const b2 = await flag(B, { note: "again" });
  assertEquals([b2.status, b2.json.id, b2.json.note], [200, b.json.id, "mine"]);
  assert(!b2.text.includes(mark));
  // A item B may not name answers the same whether or not A has a flag on it: here a missing item, with and without A's flag
  const ghost = crypto.randomUUID();
  const x = await flag(B, { item_kind: "reference", item_id: ghost });
  assertEquals(x.status, 404);
  // the answer for B naming a document that is A's: the same 404 as a missing one (the check comes before the flags)
  const foreign = await flag(B, { item_kind: "claim", item_id: CLAIM, from: { kind: "document", ref: `documents/${A}/x.md` } });
  const missing = await flag(B, { item_kind: "claim", item_id: CLAIM, from: { kind: "document", ref: `documents/${A}-nobody/x.md` } });
  assertEquals([foreign.status, foreign.text], [missing.status, missing.text]);
  // timing: B's duplicate answer and B's new answer both come from B's own rows; A's flag changes neither (loose bound, not a proof)
  const time = async (f: () => Promise<unknown>, n = 8) => {
    const ts: number[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      await f();
      ts.push(performance.now() - t0);
    }
    return ts.sort((p, q) => p - q)[Math.floor(n / 2)];
  };
  const C = `once-c-${rnd()}`, D = `once-d-${rnd()}`;
  await flag(C, { item_kind: "reference", item_id: REF }); // C has a flag on REF, D has none
  const withOther = await time(() => flag(D, { item_kind: "reference", item_id: REF }));
  await sql(`DELETE FROM public.user_flags WHERE owner_sub = $1`, [C]);
  const E = `once-e-${rnd()}`;
  const without = await time(() => flag(E, { item_kind: "reference", item_id: REF }));
  assert(Math.abs(withOther - without) < Math.max(40, without * 3), `median ${withOther.toFixed(1)} ms with another person's flag, ${without.toFixed(1)} ms without`);
});

t("F14: the list: item_ids with a limit, a next page; without them the old answer", async () => {
  const P = `once-list-${rnd()}`;
  const R = (n: number) => `f2000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const mine = [SRC];
  assertEquals((await flag(P)).status, 201);
  for (const [kind, id] of [["claim", CLAIM], ["reference", REF]] as const) assertEquals((await flag(P, { item_kind: kind, item_id: id })).status, 201);
  const other = `once-list-o-${rnd()}`;
  assertEquals((await flag(other)).status, 201);
  // the old answer: exactly flags and total
  const plain = await call(P, "GET", `${FL}?limit=500`);
  assertEquals(Object.keys(plain.json).sort(), ["flags", "total"]);
  assertEquals(plain.json.total, 3);
  // item_ids: only the asked items, only the caller's own
  const q = await call(P, "GET", `${FL}?item_kind=source&item_ids=${[...mine, crypto.randomUUID(), R(9)].join(",")}`);
  assertEquals(q.status, 200, q.text);
  assertEquals(q.json.flags.map((f: any) => f.item_id), [SRC]);
  assertEquals(q.json.next, null);
  assertEquals((await call(`once-list-x-${rnd()}`, "GET", `${FL}?item_kind=source&item_ids=${SRC}`)).json.flags, [], "another person's flag does not show");
  // item_ids needs the kind; the stated limit is 100; a bad id or marker is the caller's error
  assertEquals((await call(P, "GET", `${FL}?item_ids=${SRC}`)).status, 400);
  const many = Array.from({ length: 101 }, (_, i) => R(i + 100)).join(",");
  assertEquals((await call(P, "GET", `${FL}?item_kind=source&item_ids=${many}`)).status, 400);
  assertEquals((await call(P, "GET", `${FL}?item_kind=source&item_ids=${many.split(",").slice(0, 100).join(",")}`)).status, 200);
  assertEquals((await call(P, "GET", `${FL}?item_kind=source&item_ids=nope`)).status, 400);
  assertEquals((await call(P, "GET", `${FL}?after=!!!`)).status, 400);
  // pages: limit 1 walks all three, newest first, no repeat, ends with next null; the total is the whole
  const seen: string[] = [];
  let after = "";
  let pages = 0;
  for (let i = 0; i < 6; i++) {
    pages++;
    const r = await call(P, "GET", `${FL}?limit=1&after=${encodeURIComponent(after)}`);
    assertEquals(r.status, 200, r.text);
    assertEquals(r.json.total, 3);
    seen.push(...r.json.flags.map((f: any) => f.id));
    if (r.json.next === null) break;
    assert(typeof r.json.next === "string");
    after = r.json.next;
  }
  assertEquals(seen, plain.json.flags.map((f: any) => f.id), "the pages add up to the plain list, in its order");
  assertEquals(pages, 3, "three flags, limit 1: three pages, the last one with next null (no empty fourth page)");
  // many ids at once: each of 40 planted flags is found, 25 per page
  const ids = Array.from({ length: 40 }, (_, i) => crypto.randomUUID());
  await sql(
    `INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, from_kind, from_ref)
     SELECT $1, $1, 'source', x, 'other', 'source', $3 FROM unnest($2::uuid[]) x`,
    [P, ids, SRC],
  );
  const found: string[] = [];
  let a2 = "";
  for (let i = 0; i < 4; i++) {
    const r = await call(P, "GET", `${FL}?item_kind=source&item_ids=${ids.join(",")}&limit=25&after=${encodeURIComponent(a2)}`);
    assertEquals(r.status, 200, r.text);
    found.push(...r.json.flags.map((f: any) => f.item_id));
    if (r.json.next === null) break;
    a2 = r.json.next;
  }
  assertEquals(found.sort(), [...ids].sort());
});

t("F15: the database holds the rule: the index exists, is unique, partial and valid; a direct second open row is refused by it", async () => {
  const ix = await sql<{ def: string; ok: boolean }>(
    `SELECT pg_get_indexdef(c.oid) AS def, (i.indisunique AND i.indisvalid) AS ok FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'uq_user_flags_one_open'`);
  assertEquals(ix.length, 1);
  assert(ix[0].ok);
  assert(/\(owner_sub, item_kind, item_id\) WHERE \(state = 'open'::text\)/.test(ix[0].def), ix[0].def);
  const P = `once-db-${rnd()}`;
  const ins = (state: string) =>
    sql(`INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, from_kind, from_ref, state) VALUES ($1, $1, 'source', $2::uuid, 'other', 'source', $2::text, $3)`, [P, SRC, state]);
  await ins("open");
  let refused = "";
  try {
    await ins("open");
  } catch (e) {
    refused = (e as { fields?: { code?: string } }).fields?.code ?? String(e);
  }
  assertEquals(refused, "23505");
  await ins("withdrawn");
  await ins("withdrawn");
  // another owner, another kind, another item: not the same key
  await sql(`INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, from_kind, from_ref) VALUES ($1, $1, 'source', $2::uuid, 'other', 'source', $2::text)`, [`${P}-2`, SRC]);
  await sql(`INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, from_kind, from_ref) VALUES ($1, $1, 'claim', $2, 'other', 'source', $3)`, [P, SRC, SRC]);
});

Deno.test({ name: "close the pool (flag once)", ignore, sanitizeOps: false, sanitizeResources: false, fn: async () => { await pool?.end(); } });

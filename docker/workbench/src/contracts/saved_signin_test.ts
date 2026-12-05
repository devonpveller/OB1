// rwr-saved: the sign-in probes P0-P8 (written by the tester wt-t-saved, committed as a delivered test). V1-V14 run the
// header-identity workbench; these run a SIGN-IN workbench (forward-auth, lab HS256 signer) logged in as ob_workbench, and
// add what V1-V14 cannot: a spoofed identity header, an admin acting as a person (audited, D2), the service key and the
// internal key refused, a claim that turns private after it was saved, and the per-person bound.
// Env (set by contract-test/run-saved-tests.ps1 step 5d; unset = every case is ignored):
// PB_WB, PB_DOOR, PB_SVC, PB_INTERNAL, PB_FA_ISSUER, PB_FA_CLIENT, PB_FA_SECRET, CONTRACT_TEST_DB_HOST/_USER/_PASSWORD.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const env = (k: string) => Deno.env.get(k) ?? "";
const WB = env("PB_WB").replace(/\/+$/, "");
const off = !WB || !env("CONTRACT_TEST_DB_HOST");
const pool = !off
  ? new Pool({ hostname: env("CONTRACT_TEST_DB_HOST"), port: 5432, database: "openbrain", user: env("CONTRACT_TEST_DB_USER") || "postgres", password: env("CONTRACT_TEST_DB_PASSWORD") }, 2, true)
  : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore: off, fn, sanitizeOps: false, sanitizeResources: false });
// deno-lint-ignore no-explicit-any
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
const R = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const A = `pa-${R}`, B = `pb-${R}`, C = `pc-${R}`;
const MARK = `PROBEMARK${R}`;
const S = "/workbench/contract/saved";
const SRC = "11111111-1111-4111-8111-111111111111", SUPP = "22222222-2222-4222-8222-222222222222";
const CLAIM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", REF = "f2000000-0000-4000-8000-000000000001";
const MISSING = "00000000-0000-4000-8000-00000000beef";

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encJ = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
async function token(sub: string, groups: string[] = []): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const data = `${encJ({ alg: "HS256", typ: "JWT" })}.${encJ({ iss: env("PB_FA_ISSUER"), aud: env("PB_FA_CLIENT"), sub, iat: now, exp: now + 3600, name: sub, preferred_username: sub, groups })}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env("PB_FA_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}
// deno-lint-ignore no-explicit-any
type Res = { status: number; text: string; json: Record<string, any> };
let H: Record<string, Record<string, string>> = {};
async function call(who: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res> {
  const headers: Record<string, string> = { ...H[who], ...extra };
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(WB + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, json };
}
const save = (who: string, item_kind: string, item_id: string, kind = "reading") => call(who, "POST", S, { item_kind, item_id, kind });
const same = (x: Res, y: Res, m: string) => assertEquals([x.status, x.text], [y.status, y.text], m);
const noA = (r: Res, ids: string[], m: string) => {
  assert(!r.text.includes(MARK), `${m}: marker leaked: ${r.text.slice(0, 300)}`);
  assert(!r.text.includes(A), `${m}: A's subject leaked`);
  for (const id of ids) assert(!r.text.includes(id), `${m}: A's id ${id} leaked: ${r.text.slice(0, 300)}`);
  assert(!/owner_sub/.test(r.text), `${m}: owner_sub field present`);
};

let privClaim = "", privSrc = "", heldSrc = "", heldRef = "";
const aIds: string[] = []; // A's saved row ids

t("P0 setup: A, B, C (admin) signed in; plants in the live shape (private-report claim, inlet private source, held source + reference)", async () => {
  const door = env("PB_DOOR");
  H = {
    A: { "x-brain-key": door, "x-authentik-jwt": await token(A) },
    B: { "x-brain-key": door, "x-authentik-jwt": await token(B) },
    C: { "x-brain-key": door, "x-authentik-jwt": await token(C, ["research-admins"]) },
    SVC: { "x-brain-key": env("PB_SVC") },
    INT: { "x-brain-key": env("PB_INTERNAL") },
  };
  for (const u of ["A", "B", "C"]) {
    const me = await call(u, "GET", "/workbench/auth/me");
    assertEquals([me.status, me.json.signed_in], [200, true], `${u}: ${me.text.slice(0, 200)}`);
  }
  assertEquals((await call("C", "GET", "/workbench/auth/me")).json.admin, true);
  const th = (await sql<{ id: string }>(`INSERT INTO public.threads (name, description, status) VALUES ($1, 'probe', 'active') RETURNING id`, [`Probe thread ${MARK}`]))[0].id;
  const rep = (await sql<{ id: string }>(`INSERT INTO public.research_private_reports (research_key, owner_sub, title, content) VALUES ($1, $2, 'p', 'p') RETURNING id`, [`rk-probe-${R}`, A]))[0].id;
  privClaim = (await sql<{ id: string }>(`SELECT f.id FROM public.find_or_create_claim($1, $2::uuid, NULL) f`, [`Probe ${MARK} private-report sentence.`, th]))[0].id;
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, privClaim]);
  privSrc = crypto.randomUUID();
  // live shape: inlet_private_sources is LIKE public.sources (no defaults) - copy a whole shared row and override (as cast_integration_test.ts)
  await sql(`INSERT INTO public.inlet_private_sources
             SELECT (jsonb_populate_record(NULL::public.inlet_private_sources, to_jsonb(s) || jsonb_build_object(
                       'id', $1::uuid, 'url', $2::text, 'title', $3::text, 'content', $4::text, 'content_hash', md5($4::text), 'inlet_owner_sub', $5::text))).*
               FROM public.sources s WHERE s.id = $6::uuid`,
    [privSrc, `https://mail.example.org/${MARK}`, `Private ${MARK}`, `body ${MARK}`, A, SRC]);
  const idea = crypto.randomUUID();
  await sql(`INSERT INTO public.ideas (id, title, owner_sub) VALUES ($1, $2, $3)`, [idea, `Idea ${MARK}`, A]);
  heldSrc = crypto.randomUUID();
  await sql(`INSERT INTO public.held_sources (id, refinery_id, url, title, content, content_type) VALUES ($1, $2, $3, $4, 'held text', 'manual')`,
    [heldSrc, idea, `https://held.example.org/${MARK}`, `Held ${MARK}`]);
  heldRef = (await sql<{ id: string }>(
    `INSERT INTO public.reference_records (source_id, scope, selectors, provenance, pinned_revision, chunk_idx, created_by)
     VALUES ($1, 'span', $2::jsonb, 'user', 1, 0, $3) RETURNING id::text AS id`,
    [heldSrc, JSON.stringify({ quote: { exact: `held quote ${MARK}`, prefix: "", suffix: "" }, position: { start: 0, end: 10 } }), A],
  ))[0].id;
});

t("P1 A saves shared + private items; A sees the private ones (title + private flag)", async () => {
  for (const [k, id, kind] of [["source", SRC, "reading"], ["claim", CLAIM, "favourite"], ["reference", REF, "reading"], ["claim", privClaim, "favourite"], ["source", privSrc, "reading"], ["source", SUPP, "favourite"]]) {
    const r = await save("A", k, id, kind);
    assertEquals(r.status, 201, `${k} ${id}: ${r.text.slice(0, 200)}`);
    aIds.push(r.json.id);
  }
  const l = await call("A", "GET", S);
  assertEquals([l.json.total, l.json.unread], [6, 3]);
  const pc = l.json.items.find((x: { item_id: string }) => x.item_id === privClaim);
  const ps = l.json.items.find((x: { item_id: string }) => x.item_id === privSrc);
  assertEquals([pc.view.private, ps.view.private], [true, true]);
  assert(pc.view.title.includes(MARK) && ps.view.title.includes(MARK));
  const sp = l.json.items.find((x: { item_id: string }) => x.item_id === SUPP);
  assertEquals([sp.view.state, sp.view.title], ["suppressed", null]);
  assert(typeof sp.view.reason === "string" && sp.view.reason.length > 0, "suppressed shows a reason");
  // no copy of any word in the stored rows
  const rows = await sql<{ r: string }>(`SELECT x::text AS r FROM public.saved_items x WHERE owner_sub = $1`, [A]);
  assertEquals(rows.length, 6);
  for (const x of rows) assert(!x.r.includes(MARK) && !x.r.includes("mail.example.org"), x.r);
});

t("P2 B (another user): every list, count, group, of-item and error is B's alone; refusals equal the missing answer", async () => {
  for (const q of ["", "?kind=reading", "?kind=favourite", "?limit=500"]) {
    const r = await call("B", "GET", S + q);
    assertEquals([r.status, r.json], [200, { items: [], total: 0, unread: 0 }], q);
  }
  const g = await call("B", "GET", `${S}/favourites-by-topic`);
  assertEquals(g.json, { groups: [], total: 0 });
  for (const [k, id] of [["source", SRC], ["claim", CLAIM], ["reference", REF], ["claim", privClaim], ["source", privSrc]]) {
    const r = await call("B", "GET", `${S}/of-item?item_kind=${k}&item_id=${id}`);
    assertEquals([r.status, r.json], [200, { saved: [] }]);
  }
  // B's save of A's private claim / private source / A's held source / reference to A's held source == missing
  const missS = await save("B", "source", MISSING), missC = await save("B", "claim", MISSING), missR = await save("B", "reference", MISSING);
  for (const [r, m, what] of [[await save("B", "claim", privClaim, "favourite"), await save("B", "claim", MISSING, "favourite"), "private-report claim"],
    [await save("B", "source", privSrc), missS, "private source"], [await save("B", "source", heldSrc), missS, "held source"],
    [await save("B", "reference", heldRef), missR, "reference to a held source"]] as [Res, Res, string][]) {
    same(r, m, what);
    assertEquals(r.status, 404, what);
    noA(r, [privClaim, privSrc, heldSrc, heldRef], what);
  }
  void missC;
  // B's PATCH / DELETE of each of A's ids == a missing id == a non-uuid
  for (const id of aIds) {
    same(await call("B", "PATCH", `${S}/${id}`, { read: true }), await call("B", "PATCH", `${S}/${MISSING}`, { read: true }), "patch");
    same(await call("B", "PATCH", `${S}/${id}`, { read: true }), await call("B", "PATCH", `${S}/zz-not-an-id`, { read: true }), "patch vs junk");
    same(await call("B", "DELETE", `${S}/${id}`), await call("B", "DELETE", `${S}/${MISSING}`), "delete");
  }
  assertEquals((await sql<{ n: number; r: number }>(`SELECT count(*)::int AS n, count(read_at)::int AS r FROM public.saved_items WHERE owner_sub = $1`, [A]))[0], { n: 6, r: 0 });
  // B saves a shared source: B's own id, B's count 1, A's still 6
  const b = await save("B", "source", SRC);
  assertEquals(b.status, 201);
  assert(!aIds.includes(b.json.id));
  assertEquals((await call("B", "GET", S)).json.total, 1);
  assertEquals((await call("A", "GET", S)).json.total, 6);
  noA(await call("B", "GET", S), [...aIds, privClaim, privSrc], "B list after own save");
  noA(await call("B", "GET", `${S}/favourites-by-topic`), [...aIds, privClaim], "B groups");
});

t("P3 a spoofed X-Test-Sub / X-Authentik-* header under sign-in does not make B into A", async () => {
  const r = await call("B", "GET", S, undefined, { "X-Test-Sub": A, "X-authentik-uid": A, "X-authentik-username": A });
  assert(r.status === 200 || r.status === 400 || r.status === 401 || r.status === 403, `status ${r.status}`);
  noA(r, [...aIds, privClaim, privSrc], "spoof");
});

t("P4 C, an admin NOT acting as anyone: sees only C's own (nothing of A's), cannot save A's private things", async () => {
  assertEquals((await call("C", "GET", S)).json, { items: [], total: 0, unread: 0 });
  assertEquals((await call("C", "GET", `${S}/favourites-by-topic`)).json, { groups: [], total: 0 });
  same(await save("C", "claim", privClaim, "favourite"), await save("C", "claim", MISSING, "favourite"), "admin private claim");
  same(await save("C", "source", privSrc), await save("C", "source", MISSING), "admin private source");
  same(await call("C", "DELETE", `${S}/${aIds[0]}`), await call("C", "DELETE", `${S}/${MISSING}`), "admin delete");
  noA(await call("C", "GET", `${S}/of-item?item_kind=claim&item_id=${privClaim}`), [...aIds], "admin of-item");
});

t("P5 C acting as A: every saved request is audited first; A's private items show no words (D2); C-as-A cannot newly save A's private claim", async () => {
  const go = await call("C", "POST", "/workbench/auth/impersonate", { sub: A, reason: "tester probe of saved-items isolation" });
  assertEquals(go.status, 200, go.text.slice(0, 200));
  try {
    const n0 = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE actor_sub = $1 AND subject_sub = $2 AND action = 'request' AND route LIKE '/workbench/contract/saved%'`, [C, A]))[0].n;
    const l = await call("C", "GET", S);
    const g = await call("C", "GET", `${S}/favourites-by-topic`);
    const o = await call("C", "GET", `${S}/of-item?item_kind=claim&item_id=${privClaim}`);
    const sv = await save("C", "claim", privClaim, "reading");
    const miss = await save("C", "claim", MISSING, "reading");
    const n1 = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE actor_sub = $1 AND subject_sub = $2 AND action = 'request' AND route LIKE '/workbench/contract/saved%'`, [C, A]))[0].n;
    assertEquals(n1 - n0, 5, "each of the 5 act-as saved requests was audited");
    assertEquals([l.status, l.json.total], [200, 6], "act-as reads A's list (audited)");
    for (const r of [l, g, o, sv]) assert(!r.text.includes(MARK), `act-as saw a private word: ${r.text.slice(0, 300)}`);
    for (const id of [privClaim, privSrc]) {
      const it = l.json.items.find((x: { item_id: string }) => x.item_id === id);
      assertEquals([it.view.state, it.view.title, it.view.private], ["unavailable", null, false], "private item under act-as");
    }
    same(sv, miss, "act-as save of A's private claim == missing");
  } finally {
    assertEquals((await call("C", "POST", "/workbench/auth/impersonate/end", {})).status, 200);
  }
  // after the act-as ends, C is C again
  assertEquals((await call("C", "GET", S)).json.total, 0);
});

t("P6 the service identity and the internal key: every saved route is 403, the body names nobody", async () => {
  for (const who of ["SVC", "INT"]) {
    for (const [m, p, b] of [["GET", S], ["GET", `${S}/favourites-by-topic`], ["GET", `${S}/of-item?item_kind=source&item_id=${SRC}`],
      ["POST", S, { item_kind: "source", item_id: SRC, kind: "reading" }], ["PATCH", `${S}/${aIds[0]}`, { read: true }], ["DELETE", `${S}/${aIds[0]}`]] as [string, string, unknown?][]) {
      const r = await call(who, m, p, b, who === "INT" ? { "X-Test-Sub": A } : {});
      assertEquals(r.status, 403, `${who} ${m} ${p}: ${r.status} ${r.text.slice(0, 200)}`);
      noA(r, [...aIds], `${who} ${m} ${p}`);
    }
  }
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub = $1`, [A]))[0].n, 6);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub LIKE 'service:%'`))[0].n, 0);
});

t("P7 a claim B saved while shared that later becomes A's private-report claim: B sees no words, no topic, no private flag", async () => {
  const th = (await sql<{ id: string }>(`INSERT INTO public.threads (name, description, status) VALUES ($1, 'probe2', 'active') RETURNING id`, [`Later private thread ${MARK}`]))[0].id;
  const cl = (await sql<{ id: string }>(`SELECT f.id FROM public.find_or_create_claim($1, $2::uuid, NULL) f`, [`Shared then private ${MARK} sentence.`, th]))[0].id;
  const b = await save("B", "claim", cl, "favourite");
  assertEquals(b.status, 201);
  assert(b.json.view.title.includes(MARK), "shared at save time");
  const rep = (await sql<{ id: string }>(`INSERT INTO public.research_private_reports (research_key, owner_sub, title, content) VALUES ($1, $2, 'p2', 'p2') RETURNING id`, [`rk-probe2-${R}`, A]))[0].id;
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, cl]);
  const l = await call("B", "GET", S);
  const g = await call("B", "GET", `${S}/favourites-by-topic`);
  for (const r of [l, g]) assert(!r.text.includes(MARK), `B still sees the now-private claim: ${r.text.slice(0, 300)}`);
  const it = l.json.items.find((x: { item_id: string }) => x.item_id === cl);
  assert(it, "B's row stays listed (never drops off)");
  assertEquals([it.view.title, it.view.topics, it.view.private], [null, [], false]);
});

t("P8 the per-person bound: B at 5000 gets a 409 that says nothing of A; A can still save; counts never cross", async () => {
  const have = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.saved_items WHERE owner_sub = $1`, [B]))[0].n;
  await sql(`INSERT INTO public.saved_items (owner_sub, item_kind, item_id, kind) SELECT $1, 'source', gen_random_uuid(), 'reading' FROM generate_series(1, $2::int)`, [B, 5000 - have]);
  const r = await save("B", "claim", CLAIM, "reading");
  assertEquals(r.status, 409, r.text.slice(0, 200));
  noA(r, [...aIds], "409 body");
  const a = await save("A", "source", SRC, "favourite");
  assertEquals(a.status, 201);
  const lb = await call("B", "GET", S + "?limit=500");
  assertEquals([lb.json.total, lb.json.items.length], [5000, 500]);
  noA(lb, [...aIds, privClaim, privSrc], "B big list");
  assertEquals((await call("A", "GET", S)).json.total, 7);
  await call("A", "DELETE", `${S}/${a.json.id}`);
});

// V6 integration (rw-hidden-source-reads D1 x rwr-saved, contracts/repo/saved.ts): the claims of a hidden synthesis are an admin's.
// A claim saved while its synthesis was active, whose synthesis is now SUPPRESSED (retraction_committed_at set), reads 'unavailable' - no
// words, topic or private flag - to its non-admin saver and to an admin ACTING AS that saver, and its text to an admin acting as themselves;
// a claim of an ACTIVE synthesis reads as before. Saving the id of a hidden synthesis's claim answers a non-admin (and an impersonating
// admin) exactly as a missing id, byte for byte (integration review F2); an admin acting as themselves still saves it.
t("P9 V6 D1: a saved claim of a now-suppressed synthesis reads 'unavailable' to the non-admin saver and to an admin acting as them, its text to an admin; saving such a claim equals a missing id for a non-admin; an active synthesis's claim is unchanged", async () => {
  const rc = async (id: string) => (await sql<{ rc: boolean }>(`SELECT retraction_committed_at IS NOT NULL AS rc FROM public.sources WHERE id = $1`, [id]))[0]?.rc;
  assertEquals([await rc(SUPP), await rc(SRC)], [true, false], "precondition: the fixture SUPP is suppressed, SRC is active");
  const KH = crypto.randomUUID(), KV = crypto.randomUUID(), KN = crypto.randomUUID();
  const KHT = `P9 claim whose synthesis gets suppressed ${MARK}`, KVT = `P9 claim of an active synthesis ${MARK}`, KNT = `P9 claim filed from a suppressed synthesis ${MARK}`;
  await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $7), ($3, $4, 'sourced', $7), ($5, $6, 'sourced', $8)`, [KH, KHT, KV, KVT, KN, KNT, SRC, SUPP]);
  const listOf = (who: string) => call(who, "GET", `${S}?limit=500`);
  const viewOf = (r: Res, id: string) => r.json.items.find((x: { item_id: string }) => x.item_id === id)?.view;
  const UNAVAILABLE = { state: "unavailable", reason: null, title: null, snippet: null, url: null, topics: [], private: false };
  try {
    // saved while the synthesis was active: both read the text
    for (const who of ["A", "C"]) for (const k of [KH, KV]) assertEquals((await save(who, "claim", k)).status, 201, `${who} saves ${k} while its synthesis is active`);
    assertEquals(viewOf(await listOf("A"), KH)?.title, KHT, "before: A reads the claim");
    await sql(`UPDATE public.claims SET synthesis_id = $2 WHERE id = $1`, [KH, SUPP]); // its synthesis is now a suppressed source
    // reader 1: the non-admin saver
    const a = await listOf("A");
    assertEquals(viewOf(a, KH), UNAVAILABLE, `A (not an admin): ${JSON.stringify(viewOf(a, KH))}`);
    assert(!a.text.includes(KHT), `A's list quotes the hidden synthesis's claim: ${a.text.slice(0, 300)}`);
    assert(!(await call("A", "GET", `${S}/favourites-by-topic`)).text.includes(KHT), "A's favourites-by-topic quotes it");
    assertEquals([viewOf(a, KV)?.state, viewOf(a, KV)?.title], ["active", KVT], "A: the active synthesis's claim is unchanged (the control)");
    // reader 2: an admin acting as themselves
    const c = await listOf("C");
    assertEquals([viewOf(c, KH)?.state, viewOf(c, KH)?.title], ["active", KHT], "C (an admin, as themselves): reads the hidden synthesis's claim");
    assertEquals([viewOf(c, KV)?.state, viewOf(c, KV)?.title], ["active", KVT], "C: the active synthesis's claim is unchanged");
    // the save check: a non-admin saving a hidden synthesis's claim gets exactly the missing-id answer
    same(await save("A", "claim", KN), await save("A", "claim", MISSING), "A (not an admin) saving a hidden synthesis's claim == a missing id");
    // reader 3 (and its save): an admin ACTING AS A is not an admin for this read
    const go = await call("C", "POST", "/workbench/auth/impersonate", { sub: A, reason: "tester probe of the D1 saved-claims guard" });
    assertEquals(go.status, 200, go.text.slice(0, 200));
    try {
      const ca = await listOf("C");
      assertEquals(viewOf(ca, KH), UNAVAILABLE, `C acting as A: ${JSON.stringify(viewOf(ca, KH))}`);
      assert(!ca.text.includes(KHT), "C acting as A reads the hidden synthesis's claim");
      assertEquals([viewOf(ca, KV)?.state, viewOf(ca, KV)?.title], ["active", KVT], "C acting as A: the active synthesis's claim is unchanged");
      same(await save("C", "claim", KN), await save("C", "claim", MISSING), "C acting as A saving a hidden synthesis's claim == a missing id");
    } finally {
      assertEquals((await call("C", "POST", "/workbench/auth/impersonate/end", {})).status, 200);
    }
    // an admin acting as themselves still saves it
    const cs = await save("C", "claim", KN);
    assertEquals([cs.status, cs.json.view?.title], [201, KNT], "C (an admin, as themselves) saves a hidden synthesis's claim and reads it");
  } finally {
    await sql(`DELETE FROM public.saved_items WHERE item_id = ANY($1::uuid[])`, [[KH, KV, KN]]);
    await sql(`DELETE FROM public.claims WHERE id = ANY($1::uuid[])`, [[KH, KV, KN]]);
  }
});

// deno test src/contracts/private_sources_list_integration_test.ts - rw-private-sources-list (slot 801): the owner's paged list of moved sources, over a REAL
// workbench (forward-auth, sign-in on) and the REAL database (440 + 480 + 801 applied). SKIPPED unless PSL_FA and CONTRACT_TEST_DB_HOST are set;
// contract-test/run-private-sources-list-tests.ps1 runs it on a DISPOSABLE internal network (and the database mutants against it). Never point it at a live stack.
// Identities: A owns 120 moved sources (email, podcast and other; groups of three share one created_at, a few sit microseconds apart inside one
// millisecond); B is signed in and owns none; C owns one; D is a signed-in user nobody has seen (the "owner with none" the others are compared to);
// ADM is an admin who owns nothing (and ADM impersonating A); a service key, the mcp service key and anonymous are the non-user lanes.
// Cases: L1-L4 the owner (every source exactly once, newest first, against the database's own order; kinds; clamp; a bad cursor); P1-P5 privacy (the same
// empty page byte for byte, no database call for a non-owner, the non-user lanes, C sees only C's); C1 no-store everywhere; S1 no leak sideways.
// Environment: PSL_FA, PSL_KEY (the internal key: a service once sign-in is on), PSL_MCP_KEY, PSL_DOOR, PSL_FA_ISSUER / _CLIENT / _SECRET,
// CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const env = (k: string) => Deno.env.get(k) ?? "";
const FA = env("PSL_FA").replace(/\/+$/, "");
const KEY = env("PSL_KEY"), MCP = env("PSL_MCP_KEY"), DOOR = env("PSL_DOOR");
const off = !FA || !env("CONTRACT_TEST_DB_HOST");
const pool = !off ? new Pool({ hostname: env("CONTRACT_TEST_DB_HOST"), port: 5432, database: "openbrain", user: env("CONTRACT_TEST_DB_USER") || "postgres", password: env("CONTRACT_TEST_DB_PASSWORD") }, 3, true) : null;
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore: off, fn, sanitizeOps: false, sanitizeResources: false });
// deno-lint-ignore no-explicit-any
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const A = `psl-a-${rnd()}`, B = `psl-b-${rnd()}`, C = `psl-c-${rnd()}`, D = `psl-d-${rnd()}`, ADM = `psl-adm-${rnd()}`;
const MK_A = `slmka${rnd()}`, MK_C = `slmkc${rnd()}`;
// subjects that differ from A only by a suffix (A is a strict prefix of AX) or by letter case (AU): the owner filter is exact, case-sensitive equality
const AX = `${A}x`, AU = A.toUpperCase();
const MK_AX = `slmkx${rnd()}`, MK_AU = `slmku${rnd()}`;
const LIST = "/workbench/contract/private/sources/list";

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encJ = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
async function token(sub: string, groups: string[] = []): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const data = `${encJ({ alg: "HS256", typ: "JWT" })}.${encJ({ iss: env("PSL_FA_ISSUER"), aud: env("PSL_FA_CLIENT"), sub, iat: now, exp: now + 3600, name: sub, preferred_username: sub, groups })}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env("PSL_FA_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}
// deno-lint-ignore no-explicit-any
interface Res { status: number; text: string; cache: string; etag: string | null; lastModified: string | null; json: Record<string, any> }
async function req(h: Record<string, string>, path: string, method = "GET", body?: unknown): Promise<Res> {
  const r = await fetch(FA + path, { method, headers: { "content-type": "application/json", ...h }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, cache: r.headers.get("cache-control") ?? "", etag: r.headers.get("etag"), lastModified: r.headers.get("last-modified"), json };
}
let as: Record<string, Record<string, string>> = {};
const idsOf = (rows: { id: string }[]) => rows.map((r) => r.id);

async function plant(sub: string, n: number, mark: string) {
  const c = await pool!.connect();
  try {
    await c.queryArray("BEGIN");
    await c.queryArray("SET LOCAL session_replication_role = replica");
    const tmpl = crypto.randomUUID();
    await c.queryArray(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1::uuid, 'https://tmpl.invalid/' || $1::uuid::text, 't', 'c', 'text/html', 'tmpl.invalid', '{}'::jsonb)`, [tmpl]);
    await c.queryArray(
      `INSERT INTO public.inlet_private_sources
       SELECT (jsonb_populate_record(NULL::public.inlet_private_sources, to_jsonb(s) || jsonb_build_object(
          'id', gen_random_uuid(),
          'url', CASE WHEN g % 10 = 9 THEN 'https://example.invalid/' || $2::text || g WHEN g % 2 = 0 THEN 'https://mail.google.com/mail/u/0/#inbox/' || $2::text || g ELSE 'https://pod.invalid/' || $2::text || g END,
          'content_type', CASE WHEN g % 10 = 9 THEN 'text/html' WHEN g % 2 = 0 THEN 'text/html' ELSE 'podcast_transcript' END,
          'title', $2::text || ' source ' || g, 'content', 'body of ' || $2::text || ' source ' || g || '   with   spaces' || E'\\n' || 'and a second line',
          'content_hash', md5($2::text || g), 'metadata', '{}'::jsonb,
          'created_at', timestamptz '2026-06-01 12:00:00+00' + (((g - 1) / 3) * interval '1 second') + (CASE WHEN g % 7 = 0 THEN (g % 3) * interval '100 microseconds' ELSE interval '0' END),
          'inlet_owner_sub', $1::text))).*
         FROM public.sources s, generate_series(1, $3::int) g WHERE s.id = $4::uuid`, [sub, mark, n, tmpl]);
    await c.queryArray(`DELETE FROM public.sources WHERE id = $1::uuid`, [tmpl]);
    await c.queryArray("COMMIT");
  } catch (e) { await c.queryArray("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}
const truth = async (sub: string, where = "") => (await sql<{ id: string }>(`SELECT id::text FROM public.inlet_private_sources WHERE inlet_owner_sub = $1 ${where} ORDER BY created_at DESC, id DESC`, [sub])).map((r) => r.id);
const KIND_SQL = `public.owner_private_source_kind(url, content_type, metadata)`;

async function walk(h: Record<string, string>, extra: string, limit: number) {
  // deno-lint-ignore no-explicit-any
  const seen: any[] = [];
  let before = "", pages = 0;
  for (; pages < 400; pages++) {
    const r = await req(h, `${LIST}?limit=${limit}${extra}${before ? `&before=${encodeURIComponent(before)}` : ""}`);
    assertEquals(r.status, 200, r.text);
    assertEquals(r.cache, "no-store, private");
    seen.push(...r.json.sources);
    if (r.json.next === null) { pages++; break; }
    assert(/^[A-Za-z0-9_-]+$/.test(r.json.next), "opaque cursor");
    before = r.json.next;
  }
  return { seen, pages };
}
async function ensureAs() {
  if (as.A) return;
  as = {
    A: { "x-brain-key": DOOR, "x-authentik-jwt": await token(A) },
    B: { "x-brain-key": DOOR, "x-authentik-jwt": await token(B) },
    C: { "x-brain-key": DOOR, "x-authentik-jwt": await token(C) },
    D: { "x-brain-key": DOOR, "x-authentik-jwt": await token(D) },
    ADM: { "x-brain-key": DOOR, "x-authentik-jwt": await token(ADM, ["research-admins"]) },
  };
  // a first request makes the person known to the workbench (an impersonation target must exist)
  for (const u of Object.keys(as)) await req(as[u], "/workbench/auth/me");
}

t("setup: five identities signed in; A has 120 moved sources, B none, C one", async () => {
  await ensureAs();
  for (const u of Object.keys(as)) assertEquals((await req(as[u], "/workbench/auth/me")).json.signed_in, true, `${u} signed in`);
  assertEquals((await req(as.ADM, "/workbench/auth/me")).json.admin, true);
  await plant(A, 120, MK_A);
  await plant(C, 1, MK_C);
  await plant(AX, 1, MK_AX);
  await plant(AU, 1, MK_AU);
  assert(AU !== A && AU.toLowerCase() === A.toLowerCase() && AX !== A && AX.startsWith(A), "the variant subjects differ from A");
  assertEquals((await truth(A)).length, 120);
  assertEquals((await truth(B)).length, 0);
  const ties = (await sql<{ n: number }>(`SELECT (count(*) - count(DISTINCT created_at))::int AS n FROM public.inlet_private_sources WHERE inlet_owner_sub = $1`, [A]))[0].n;
  assert(ties >= 40, `the plant has tied created_at values (${ties} rows share one)`);
});

t("L1 A pages the list with the returned cursor: every one of the 120 exactly once, newest first, in the database's own order, for several limits", async () => {
  const want = await truth(A);
  for (const limit of [1, 7, 50, 119, 120, 121, 200]) {
    const { seen, pages } = await walk(as.A, "", limit);
    assertEquals(idsOf(seen), want, `limit=${limit}: the walk is exactly the database order (none skipped or repeated at a page boundary, tied rows included)`);
    assertEquals(new Set(idsOf(seen)).size, 120);
    if (limit === 50) assertEquals(pages, 3, "120 at 50 a page: three pages, the last has a null cursor");
  }
  const first = await req(as.A, LIST);
  assertEquals(first.json.sources.length, 50, "the default page is 50");
  assertEquals(Object.keys(first.json).sort(), ["next", "private", "sources"]);
  assertEquals(Object.keys(first.json.sources[0]).sort(), ["created_at", "id", "kind", "snippet", "title"]);
  assert(!/total|count|has_more/.test(first.text.replace(/"snippet":"[^"]*"/g, "")), "no count, no total");
});

t("L2 kind=email and kind=podcast filter correctly; all includes other; an unknown kind is all", async () => {
  const email = await truth(A, `AND ${KIND_SQL} = 'email'`), pod = await truth(A, `AND ${KIND_SQL} = 'podcast'`), other = await truth(A, `AND ${KIND_SQL} = 'other'`);
  assert(email.length > 0 && pod.length > 0 && other.length > 0 && email.length + pod.length + other.length === 120, `kinds ${email.length}/${pod.length}/${other.length}`);
  const e = await walk(as.A, "&kind=email", 13), p = await walk(as.A, "&kind=podcast", 13);
  assertEquals(idsOf(e.seen), email);
  assertEquals(idsOf(p.seen), pod);
  assert(e.seen.every((s: { kind: string }) => s.kind === "email") && p.seen.every((s: { kind: string }) => s.kind === "podcast"));
  assertEquals((await walk(as.A, "&kind=all", 200)).seen.length, 120);
  assertEquals((await walk(as.A, "&kind=bogus", 200)).seen.length, 120);
});

t("L3 limit is clamped; a cursor that does not parse gives the first page; the snippet is a short plain beginning of the body", async () => {
  assertEquals((await req(as.A, `${LIST}?limit=9999`)).json.sources.length, 120, "9999 is clamped to 200 (all 120 come back)");
  assertEquals((await req(as.A, `${LIST}?limit=0`)).json.sources.length, 50);
  assertEquals((await req(as.A, `${LIST}?limit=abc`)).status, 400);
  assertEquals((await req(as.A, `${LIST}?limit=-3`)).status, 400);
  const first = idsOf((await req(as.A, `${LIST}?limit=3`)).json.sources);
  for (const bad of ["x", "!!!", "' OR 1=1 --", "A".repeat(200), encJ({ at: "now" })]) {
    assertEquals(idsOf((await req(as.A, `${LIST}?limit=3&before=${encodeURIComponent(bad)}`)).json.sources), first, `a cursor that does not parse: ${bad.slice(0, 20)}`);
  }
  const r = await req(as.A, `${LIST}?limit=5`);
  for (const s of r.json.sources) {
    assert(s.snippet.length > 0 && s.snippet.length <= 160 && !/\s{2,}|\n/.test(s.snippet) && s.snippet.startsWith("body of "), `snippet: ${s.snippet}`);
  }
});

const EMPTY = JSON.stringify({ private: true, sources: [], next: null });
t("P1 B (signed in, owns none) gets the very page D (an owner with none) gets, byte for byte; an extra sub / owner / user is ignored", async () => {
  const d = await req(as.D, LIST);
  assertEquals([d.status, d.text], [200, EMPTY]);
  for (const q of ["", "?kind=email", "?limit=200", `?sub=${A}&owner=${A}&owner_sub=${A}&user=${A}`, `?kind=podcast&limit=1&before=${encodeURIComponent("zzz")}`]) {
    const b = await req(as.B, `${LIST}${q}`), dd = await req(as.D, `${LIST}${q}`);
    assertEquals([b.status, b.text], [dd.status, dd.text], `B vs D ${q}`);
    assertEquals(b.text, EMPTY, `B ${q}`);
    assert(!b.text.includes(MK_A) && !b.text.includes(A));
  }
});

t("P2 an admin who is not the owner, and the admin impersonating A, get the same empty page (the impersonation audited)", async () => {
  assertEquals((await req(as.ADM, LIST)).text, EMPTY, "a non-owner admin");
  const go = await req(as.ADM, "/workbench/auth/impersonate", "POST", { sub: A, reason: "lab check of the private sources list" });
  assertEquals(go.status, 200, go.text);
  try {
    const before = Number((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE actor_sub = $1 AND subject_sub = $2 AND action = 'request'`, [ADM, A]))[0].n);
    for (const q of ["", "?kind=email", "?limit=200", `?sub=${A}`]) {
      const r = await req(as.ADM, `${LIST}${q}`);
      assertEquals([r.status, r.text], [200, EMPTY], `the admin acting as A ${q}: the empty page, not A's list`);
    }
    const after = Number((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.admin_audit WHERE actor_sub = $1 AND subject_sub = $2 AND action = 'request'`, [ADM, A]))[0].n);
    assert(after > before, `the requests as A are audited (${after - before})`);
  } finally {
    assertEquals((await req(as.ADM, "/workbench/auth/impersonate/end", "POST", {})).status, 200);
  }
});

t("P3 the non-user lanes: a service key, the mcp service key, anonymous and a bad token get the seam's generic refusal - never A's rows, the same answer as on the sibling private route", async () => {
  const lanes: [string, Record<string, string>][] = [
    ["service key", { "x-brain-key": KEY }], ["mcp service key", { "x-brain-key": MCP }], ["anonymous (door key, no token)", { "x-brain-key": DOOR }],
    ["bad token", { "x-brain-key": DOOR, "x-authentik-jwt": (await token(A)).slice(0, -3) + "AAA" }],
    ["mcp key with a user token it cannot verify", { "x-brain-key": MCP, "x-ob-user-token": "aaa.bbb.ccc" }],
  ];
  for (const [name, h] of lanes) {
    const r = await req(h, `${LIST}?sub=${A}`), sib = await req(h, `/workbench/contract/private/jobs?sub=${A}`);
    assert([401, 403].includes(r.status), `${name}: ${r.status} ${r.text}`);
    assertEquals([r.status, r.text], [sib.status, sib.text], `${name}: exactly what the sibling private route answers`);
    assert(!r.text.includes(MK_A) && !/"sources"/.test(r.text), `${name}: no rows`);
    assertEquals(r.cache, "no-store, private", `${name}: the refusal is no-store too`);
  }
});

// P4a / P4b make the requests; the RUNNER counts the database's own statement log around each (log_statement = all): a call of private_sources_list_of
// is a statement naming it. P4a: none for the lanes below (no call at all). P4b: one per request for a person asking for themselves (the log works).
t("P4a the service key, the mcp key, anonymous, a bad token and an admin acting as A: the requests that must cause NO database call", async () => {
  await ensureAs();
  for (let i = 0; i < 4; i++) {
    for (const h of [{ "x-brain-key": KEY } as Record<string, string>, { "x-brain-key": MCP }, { "x-brain-key": DOOR }, { "x-brain-key": DOOR, "x-authentik-jwt": (await token(A)).slice(0, -3) + "AAA" }]) {
      const r = await req(h, `${LIST}?kind=email&limit=${i + 1}`);
      assert([401, 403].includes(r.status), `${r.status}`);
    }
  }
  assertEquals((await req(as.ADM, "/workbench/auth/impersonate", "POST", { sub: A, reason: "lab check: no database call while acting as A" })).status, 200);
  try { for (let i = 0; i < 4; i++) assertEquals((await req(as.ADM, `${LIST}?limit=${i + 1}`)).text, EMPTY); } finally { await req(as.ADM, "/workbench/auth/impersonate/end", "POST", {}); }
});

t("P4b A, B, D and the admin each ask for themselves twice: eight requests, eight calls of the function (what the runner's log count must see)", async () => {
  await ensureAs();
  for (const h of [as.A, as.B, as.D, as.ADM]) for (let i = 0; i < 2; i++) assertEquals((await req(h, `${LIST}?limit=2`)).status, 200);
});

t("L5 the owner filter is exact: A's list holds neither A+'x' nor the upper-cased A's source (a prefix or case-insensitive match would); each variant subject sees only its own", async () => {
  await ensureAs();
  const want = await truth(A);
  assertEquals(want.length, 120);
  const { seen } = await walk(as.A, "", 50);
  assertEquals(idsOf(seen), want, "A's walk is exactly A's 120");
  assert(!seen.some((s: { title: string }) => s.title.includes(MK_AX) || s.title.includes(MK_AU)), "neither variant's title is in A's list");
  const own = async (sub: string, mark: string) => {
    const h = { "x-brain-key": DOOR, "x-authentik-jwt": await token(sub) };
    await req(h, "/workbench/auth/me");
    const r = await req(h, `${LIST}?limit=200`);
    assertEquals(r.status, 200, r.text);
    assertEquals(r.json.sources.length, 1, `${sub}: its own one source only`);
    assert(r.json.sources[0].title.startsWith(mark), `${sub}: its own title`);
    assert(!r.text.includes(MK_A), `${sub}: nothing of A's`);
  };
  await own(AX, MK_AX);
  await own(AU, MK_AU);
});

t("P5 C sees only C's one source; A and C never see each other's", async () => {
  const c = await req(as.C, LIST);
  assertEquals(c.json.sources.length, 1);
  assert(c.json.sources[0].title.startsWith(MK_C) && c.json.next === null);
  assert(!c.text.includes(MK_A));
  assert(!(await walk(as.A, "", 200)).seen.some((s: { title: string }) => s.title.includes(MK_C)));
});

t("C1 every answer - empty, error and refusal included - is no-store, private, with no ETag or Last-Modified", async () => {
  const lanes: [string, Record<string, string>][] = [["A", as.A], ["B", as.B], ["ADM", as.ADM], ["service", { "x-brain-key": KEY }], ["mcp", { "x-brain-key": MCP }], ["anonymous", { "x-brain-key": DOOR }]];
  for (const [n, h] of lanes) {
    for (const q of ["", "?kind=email", "?limit=1", "?limit=abc", "?limit=99999", `?before=${encodeURIComponent("zzz")}`, `?sub=${A}`]) {
      const r = await req(h, `${LIST}${q}`);
      assertEquals(r.cache, "no-store, private", `${n} ${q} (${r.status})`);
      assertEquals([r.etag, r.lastModified], [null, null], `${n} ${q}: no validator`);
    }
  }
  assertEquals((await req(as.A, LIST, "POST", {})).status === 404 || (await req(as.A, LIST, "POST", {})).status === 405, true, "GET only");
});

t("S1 no leak sideways: A's titles and ids are in no shared read, search, wiki, digest or room, as A, B or an admin; and B / the admin are told nothing of A's ids", async () => {
  const ids = await truth(A);
  const shared = [
    `/workbench/contract/search?q=${MK_A}`, `/workbench/contract/search?q=body+of`, `/workbench/contract/claims?q=${MK_A}&limit=200`, `/workbench/contract/claims?limit=200`,
    `/workbench/search?q=${MK_A}`, `/workbench/search?q=source`, `/workbench/contract/library/recent`, `/workbench/contract/sources?limit=200`, `/workbench/contract/sources?q=${MK_A}`,
    `/workbench/graph`, `/workbench/contract/sessions`, `/workbench/contract/podcasts/episodes`, `/workbench/contract/digest`, `/workbench/contract/rooms`,
    `/workbench/auth/me`, `/workbench/contract/mcp-tools`,
  ];
  for (const who of ["A", "B", "ADM"]) {
    for (const p of shared) {
      const r = await req(as[who], p);
      // a search answer echoes its own query (the words the caller typed): that is the caller's text, not a leak
      const body = r.text.replace(/"(query|q)"\s*:\s*"[^"]*"/g, '""');
      assert(!body.includes(MK_A) && !ids.some((id) => body.includes(id)), `${who} ${p}: nothing of A's moved sources (status ${r.status})`);
    }
  }
  for (const id of ids.slice(0, 8)) {
    for (const who of ["B", "ADM"]) {
      for (const p of [`/workbench/sources/${id}`, `/workbench/contract/sources/${id}/reader`, `/workbench/contract/reference/${id}`, `/workbench/contract/chunk-context/${id}`, `/workbench/contract/trail?source_id=${id}`, `/workbench/contract/timeline?source_id=${id}`]) {
        const r = await req(as[who], p);
        assert(!r.text.includes(MK_A) && !r.text.includes(`body of ${MK_A}`), `${who} ${p}: no text of A's`);
      }
    }
  }
  // every list B or the admin can read of the private views is the empty answer
  for (const p of ["/workbench/contract/private/sources?q=body&mode=text", "/workbench/contract/private/claims", "/workbench/contract/private/jobs"]) {
    for (const who of ["B", "ADM"]) assert(!(await req(as[who], p)).text.includes(MK_A), `${who} ${p}`);
  }
});

// ── tester attempt 1: F2 (a forged cursor) and F1 (no-store on the refusals no handler sees) ─────────────────────────────────────────────────────
t("L4 a cursor whose stamp has the shape but is not an instant gives the first page on the list, claims and jobs routes (never a 400 or a 500)", async () => {
  await ensureAs();
  const bad = ["2026-13-45 99:99:99+00", "2026-07-01 08:00:00+99", "2026-02-30 00:00:00+00", "2026-07-01 24:00:00+00", "0000-01-01 00:00:00+00", "infinity", "epoch", "2026-07-01 12:00:00.1234567+00"];
  for (const route of ["sources/list", "claims", "jobs"]) {
    const first = await req(as.A, `/workbench/contract/private/${route}?limit=3`);
    assertEquals(first.status, 200, `${route}: ${first.text}`);
    for (const at of bad) {
      const r = await req(as.A, `/workbench/contract/private/${route}?limit=3&before=${encodeURIComponent(b64u(new TextEncoder().encode(`${at}|f5000000-0000-4000-8000-000000000001`)))}`);
      assertEquals([r.status, r.cache, r.text], [200, "no-store, private", first.text], `${route} ${at}: the first page`);
    }
  }
});

t("C2 the refusals no route handler sees are no-store too: no key, a wrong key, a Host that is not host[:port], a non-canonical path, a service key on a bad path", async () => {
  const u = new URL(FA);
  async function raw(target: string, headers: Record<string, string>, host: string | null = u.host) {
    const conn = await Deno.connect({ hostname: u.hostname, port: Number(u.port || 80) });
    const h = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
    await conn.write(new TextEncoder().encode(`GET ${target} HTTP/1.1\r\n${host === null ? "" : `Host: ${host}\r\n`}${h}Connection: close\r\n\r\n`));
    const parts: number[] = [];
    const buf = new Uint8Array(65536);
    for (;;) { const n = await conn.read(buf); if (n === null) break; parts.push(...buf.slice(0, n)); }
    conn.close();
    const head = new TextDecoder().decode(new Uint8Array(parts)).split("\r\n\r\n")[0].split("\r\n");
    return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(head[0])![1]), cache: head.map((l) => l.split(": ")).find((p) => p[0].toLowerCase() === "cache-control")?.[1] ?? null, etag: head.some((l) => /^etag:/i.test(l)) };
  }
  const cases: [string, string, Record<string, string>, string | null][] = [
    ["no key", LIST, {}, undefined as unknown as string],
    ["a wrong key", LIST, { "x-brain-key": "wrong" }, undefined as unknown as string],
    ["no key plus a token", LIST, { "x-authentik-jwt": "a.b.c" }, undefined as unknown as string],
    ["a bad Host", LIST, { "x-brain-key": DOOR }, "h@x"],
    ["a non-canonical path (encoded dots)", "/workbench/contract/private/sources/%2e%2e/list", { "x-brain-key": DOOR }, undefined as unknown as string],
    ["a non-canonical path (a semicolon)", `${LIST};x`, { "x-brain-key": DOOR }, undefined as unknown as string],
    ["the same with the mcp key", LIST, { "x-brain-key": MCP }, undefined as unknown as string],
  ];
  for (const [name, target, h, host] of cases) {
    const r = await raw(target, h, host === undefined ? u.host : host);
    assert(r.status >= 400, `${name}: refused (${r.status})`);
    assertEquals([r.cache, r.etag], ["no-store, private", false], `${name} (${r.status})`);
  }
});

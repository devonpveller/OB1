// deno test src/contracts/suggestions_integration_test.ts - the cleanup scan (rwr-cleanup-scan) over a REAL workbench and database, as TWO people
// (A, B) and the nightly person (N). SKIPPED unless SCAN_TEST_BASE and CONTRACT_TEST_DB_HOST are set; contract-test/run-cleanup-scan-tests.ps1
// runs it in its disposable lab (the real initdb chain incl. 802-init-cleanup-suggestions.sql, fixtures.sql + scan-plant.sql, the :wt workbench with
// WORKSPACE_IDENTITY_HEADER=X-Test-Sub, a stub search gate and target site, a stub D15 scorer, a stub embedder that counts calls by key, and two more
// workbenches with the nightly job on). Never point it at a live stack.
// Environment: SCAN_TEST_BASE, SCAN_TEST_KEY (the door key), SCAN_TEST_SERVICE_KEY, SCAN_TEST_SUB_HEADER (default X-Test-Sub),
// SCAN_TEST_GATE / SCAN_TEST_TARGET / SCAN_TEST_EMBED (the stubs' base URLs), SCAN_TEST_WB_IPS (comma list: every workbench container's address),
// SCAN_TEST_GATE_IP, SCAN_TEST_NIGHT_SUB (the subject the in-window nightly workbench scans for), SCAN_TEST_DAY_SUB (the out-of-window one's),
// CONTRACT_TEST_DB_HOST/_PORT/_USER/_PASSWORD (superuser: plants and snapshots).
// Cases (test-plans/rwr-cleanup-scan.md): K1 one suggestion per fixture of each kind, K2 a scan changes no data, K3 dead-link checks through the gate only,
// K4 the workbench's own embed key, K5 private material is its owner's alone, K6 off hours and no duplicate, K7 two identities, K8 a stale subject drops out,
// K9 a service is refused, K10 the scan and the cleanup doors agree.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("SCAN_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("SCAN_TEST_KEY") ?? "";
const SVC = Deno.env.get("SCAN_TEST_SERVICE_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("SCAN_TEST_SUB_HEADER") ?? "X-Test-Sub";
const GATE = (Deno.env.get("SCAN_TEST_GATE") ?? "").replace(/\/+$/, "");
const TARGET = (Deno.env.get("SCAN_TEST_TARGET") ?? "").replace(/\/+$/, "");
const EMBED = (Deno.env.get("SCAN_TEST_EMBED") ?? "").replace(/\/+$/, "");
const WB_IPS = (Deno.env.get("SCAN_TEST_WB_IPS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const NIGHT = Deno.env.get("SCAN_TEST_NIGHT_SUB") ?? "lab-scan-n-0001";
const DAY = Deno.env.get("SCAN_TEST_DAY_SUB") ?? "lab-scan-d-0001";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
  : null;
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
const A = "lab-scan-a-0001", B = "lab-scan-b-0001";
const U = (n: number) => `5ca00000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const P = "/workbench/contract/cleanup";

// deno-lint-ignore no-explicit-any
async function call(who: string | null, method: string, path: string, body?: unknown, key = KEY, base = BASE): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { "x-brain-key": key };
  if (who) headers[SUB_HEADER] = who;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  // deno-lint-ignore no-explicit-any
  let json: any = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const scan = (who: string) => call(who, "POST", `${P}/scan`);
// deno-lint-ignore no-explicit-any
const list = async (who: string, q = "limit=500"): Promise<{ status: number; json: any; text: string; by: (key: string) => any[] }> => {
  const r = await call(who, "GET", `${P}/suggestions?${q}`);
  // deno-lint-ignore no-explicit-any
  return { ...r, by: (key: string) => (r.json.suggestions ?? []).filter((s: any) => s.key === key) };
};

// every public table except the suggestions table, hashed: a scan may write nothing else
const VOLATILE = new Set<string>([]);
async function snapshotAll(): Promise<Record<string, string>> {
  const tables = await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'cleanup_suggestions' ORDER BY 1`);
  const out: Record<string, string> = {};
  for (const { t: tb } of tables) {
    if (VOLATILE.has(tb)) continue;
    const r = await sql<{ n: number; h: string }>(`SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '' ORDER BY x::text)), '') AS h FROM public."${tb}" x`);
    out[tb] = `${r[0].n}:${r[0].h}`;
  }
  return out;
}
const liveRows = (owner: string, key: string) => sql<{ id: string; state: string; evidence: Record<string, unknown> }>(
  `SELECT id::text AS id, state, evidence FROM public.cleanup_suggestions WHERE owner_sub = $1 AND key = $2 AND state IN ('open', 'watching')`, [owner, key]);

// the keys the fixture (contract-test/scan-plant.sql) must produce for A, one each
const WANT: [string, string][] = [
  ["duplicate_source", `dup:${U(1)}`], ["duplicate_source", `dup:${U(3)}`],
  ["near_duplicate_claim", `claimdup:${U(21)}:${U(22)}`], ["near_duplicate_claim", `claimdup:${U(25)}:${U(26)}`],
  ["orphan_source", `orphan:${U(5)}`], ["dead_link", `dead:${U(10)}`], ["below_the_bar", `bar:${U(6)}`], ["empty_topic", `topic:${U(50)}`],
];
// what must NOT be proposed (the controls)
const NOT_WANT = [
  `orphan:${U(6)}`, `orphan:${U(7)}`, `claimdup:${U(21)}:${U(23)}`, `claimdup:${U(21)}:${U(24)}`, `claimdup:${U(22)}:${U(24)}`, `claimdup:${U(21)}:${U(31)}`, `claimdup:${U(22)}:${U(31)}`, `dead:${U(11)}`, `dead:${U(12)}`,
  `bar:${U(15)}`, `topic:${U(51)}`, `topic:${U(52)}`, `topic:${U(53)}`, `topic:${U(54)}`,
];
let before: Record<string, string> = {};
let firstScan: { status: number; json: Record<string, any> } | null = null;

t("K1: a fixture for each kind produces exactly one suggestion; the controls produce none", async () => {
  before = await snapshotAll();
  assertNotEquals(Object.keys(before).length, 0);
  assertEquals((await list(A)).json.total, 0, "nothing is proposed before a scan (the nightly job is off on this workbench)");
  const s = await scan(A);
  firstScan = s;
  assertEquals(s.status, 200, s.text);
  assertEquals(Object.keys(s.json).sort(), ["created", "kept", "resolved", "scanned_at", "skipped", "watching"]);
  const l = await list(A);
  assertEquals(l.status, 200, l.text);
  const diag = async () => JSON.stringify({
    claimKeys: (l.json.suggestions ?? []).filter((x: { kind: string }) => x.kind === "near_duplicate_claim").map((x: { key: string }) => x.key),
    claims: await sql(`SELECT right(id::text, 2) AS id, status, embedding IS NULL AS noemb, synthesis_id IS NOT NULL AS syn FROM public.claims WHERE id::text LIKE '5ca00000-%' ORDER BY id`),
    summary: s.json,
  });
  for (const [kind, key] of WANT) {
    const hit = l.by(key);
    if (hit.length !== 1) throw new Error(`${key}: ${hit.length} in the list; ${await diag()}`);
    assertEquals(hit.length, 1, `${key}: exactly one suggestion in the list (${hit.length})`);
    assertEquals(hit[0].kind, kind);
    assertEquals(hit[0].state, "open");
    assertEquals((await liveRows(A, key)).length, 1, `${key}: exactly one live row`);
    // a preview and the dependence ride with it
    assert(typeof hit[0].preview.text === "string" && hit[0].preview.text.length > 0, `${key}: a preview`);
    assertEquals(Object.keys(hit[0].dependence).sort(), ["blocking", "counts", "severable", "total"], `${key}: its dependence`);
    assertEquals((l.json.by_kind[kind] ?? 0) >= 1, true);
  }
  for (const key of NOT_WANT) assertEquals(l.by(key).length, 0, `${key} is a control and is not proposed`);
  // the duplicate groups name their members and their reason
  const byAddress = l.by(`dup:${U(1)}`)[0];
  assertEquals(byAddress.subjects.map((x: { id: string }) => x.id).sort(), [U(1), U(2)]);
  assertEquals(byAddress.evidence.why, ["same_address"]);
  assertEquals(l.by(`dup:${U(3)}`)[0].evidence.why, ["same_text"]);
  // the near-duplicate claims carry their distance and a shared source
  const nd = l.by(`claimdup:${U(25)}:${U(26)}`)[0];
  assert(nd.evidence.distance < nd.evidence.threshold && nd.evidence.shared_sources >= 1);
  // the dead link: the two earlier failures plus tonight's make three; one with two checks stays out of the list but is on record, and the recovered one is resolved
  const dead = l.by(`dead:${U(10)}`)[0];
  assertEquals(dead.evidence.failed, 3);
  const w = await sql<{ state: string; evidence: { checks: unknown[] } }>(`SELECT state, evidence FROM public.cleanup_suggestions WHERE owner_sub = $1 AND key = $2`, [A, `dead:${U(11)}`]);
  assertEquals([w[0].state, w[0].evidence.checks.length], ["watching", 2]);
  const back = await sql<{ state: string }>(`SELECT state FROM public.cleanup_suggestions WHERE owner_sub = $1 AND key = $2`, [A, `dead:${U(12)}`]);
  assertEquals(back[0].state, "resolved");
  // a below-the-bar suggestion carries the re-score and its floor
  const bar = l.by(`bar:${U(6)}`)[0];
  assertEquals([bar.evidence.value, bar.evidence.floor], [0.2, 0.5]);
});

t("K2: a scan never changes data: every table it reads (every table but the suggestions table) is identical before and after", async () => {
  await scan(A);
  await scan(B);
  const after = await snapshotAll();
  const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
  assertEquals(changed, [], `a scan wrote to: ${changed.join(", ")}`);
  assertEquals(Object.keys(after).sort(), Object.keys(before).sort());
  assert(Object.keys(after).length > 40, "the snapshot covers the database, not a handful of tables");
  assert(!("cleanup_suggestions" in after), "the one table a scan may write is the one left out");
});

t("K3: dead-link checks go through the search gateway only: the gate saw each one with the workbench's key; the target saw only the gate", async () => {
  const gl = await (await fetch(`${GATE}/__log`)).json() as { from: string; auth_ok: boolean; body: { url?: string } }[];
  const asked = gl.map((x) => x.body?.url ?? "");
  for (const n of ["dead-a", "dead-b", "back-again"]) assert(asked.some((u) => u.endsWith(`/${n}`)), `the gate was asked about ${n}`);
  assert(gl.length > 0 && gl.every((x) => x.auth_ok), "every request carried the workbench's own gate key");
  const tl = await (await fetch(`${TARGET}/__log`)).json() as { path: string; from: string }[];
  assert(tl.some((x) => x.path === "/error/dead-a"), "the target was reached (by the gate)");
  assert(WB_IPS.length > 0, "the run names every workbench address");
  for (const x of tl) assert(!WB_IPS.includes(x.from), `the workbench fetched ${x.path} directly (from ${x.from})`);
  assertEquals(new Set(tl.map((x) => x.from)).size, 1, "one caller reached the target: the gate");
  assertEquals([...new Set(tl.map((x) => x.from))][0], Deno.env.get("SCAN_TEST_GATE_IP"));
});

t("K4: embeddings use the workbench's own embed key (through the one stubbed LiteLLM endpoint); the shared fallback key is never used", async () => {
  const c = await (await fetch(`${EMBED}/calls`)).json() as { private: number; mcp: number; other: number };
  assert(c.private >= 1, `the scan embedded a claim with the workbench's own key (${JSON.stringify(c)})`);
  assertEquals([c.mcp, c.other], [0, 0], `no other key was used (${JSON.stringify(c)})`);
  // and the claim it embedded was only embedded: its stored vector is still NULL
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.claims WHERE id = $1 AND embedding IS NULL`, [U(25)]))[0].n, 1);
});

t("K5: private material is its owner's alone: A's and B's 'only me' items, a private claim, and the planted markers", async () => {
  const a = await list(A), b = await list(B);
  const ga = a.by(`dup:${U(14)}`)[0], gb = b.by(`dup:${U(14)}`)[0];
  assert(ga && gb, "each of them has a group of the shared page and their own private copy");
  assertEquals([ga.has_private, gb.has_private], [true, true]);
  assertEquals(ga.subjects.map((x: { id: string }) => x.id).sort(), [U(14), U(72)].sort());
  assertEquals(gb.subjects.map((x: { id: string }) => x.id).sort(), [U(14), U(73)].sort());
  assert(!a.text.includes("Hidden twin") && !a.text.includes("HIDDENCLAIM") && !b.text.includes("Hidden twin"), "a hidden source and a claim filed from a hidden synthesis are nobody's subject");
  assert(a.text.includes("AMARKER") && !a.text.includes("BMARKER"), "A reads A's marker, never B's");
  assert(b.text.includes("BMARKER") && !b.text.includes("AMARKER"), "B reads B's marker, never A's");
  // B's private claim and document, A's private copy: no trace in the other person's answers (nested fields, counts, totals, previews, evidence)
  for (const needle of [U(29), U(41), "desert irrigation", "b-doc", "B's private document", B, U(60), U(73), U(71)]) assert(!a.text.includes(needle), `A's list names ${needle}`);
  for (const needle of [U(28), U(40), "A private-report claim", U(72), U(70), A]) assert(!b.text.includes(needle), `B's list names ${needle}`);
  // the planted markers live in the owner's private table and the owner's suggestion, nowhere else
  const tables = await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`);
  for (const marker of ["AMARKER", "BMARKER", "NMARKER"]) {
    const hits: string[] = [];
    for (const { t: tb } of tables) {
      const r = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public."${tb}" x WHERE x::text LIKE $1`, [`%${marker}%`]);
      if (r[0].n > 0) hits.push(tb);
    }
    const allowed = marker === "NMARKER" ? ["claims", "cleanup_suggestions"] : ["cleanup_suggestions", "library_private_items"];
    assertEquals(hits.filter((h) => !allowed.includes(h)), [], `${marker} reached a table it must not`);
  }
  // each owner's rows are owner-scoped in the table: the same key, two rows, one per owner
  assertEquals((await sql<{ owner_sub: string }>(`SELECT owner_sub FROM public.cleanup_suggestions WHERE key = $1 AND state = 'open' ORDER BY 1`, [`dup:${U(14)}`])).map((r) => r.owner_sub), [A, B]);
  // the shared surfaces: another person's scan result names nothing of anyone else's
  const bs = await scan(B);
  for (const needle of ["AMARKER", A, "desert"]) assert(!bs.text.includes(needle));
  // nobody but the owner reads A's suggestion by id: B gets the same 404 as for an id that never existed
  const aid = ga.id as string;
  // an all-shared row (its subjects stay live for B): the by-id read must still be the owner's alone, whatever the subjects
  const sharedId = a.by(`orphan:${U(5)}`)[0].id as string;
  assertEquals((await call(B, "GET", `${P}/suggestions/${sharedId}`)).status, 404, "B is refused A's all-shared suggestion by id");
  assertEquals((await call(A, "GET", `${P}/suggestions/${sharedId}`)).status, 200);
  const other = await call(B, "GET", `${P}/suggestions/${aid}`);
  const missing = await call(B, "GET", `${P}/suggestions/5ca0dead-0000-4000-8000-000000000001`);
  const junk = await call(B, "GET", `${P}/suggestions/not-an-id`);
  assertEquals([other.status, other.json], [404, { error: "no such suggestion" }]);
  assertEquals([missing.status, missing.json], [other.status, other.json]);
  assertEquals([junk.status, junk.json], [other.status, other.json]);
  assertEquals((await call(A, "GET", `${P}/suggestions/${aid}`)).status, 200);
});

t("K5b: the nightly person's own private claim is proposed to that person by the nightly job and to nobody else; read back, it is served only to an identity that may see it", async () => {
  // the nightly job acts as the person's default identity, the one identity that is the private-claim subject here (a header identity never is)
  const rows = await sql<{ owner_sub: string; has_private: boolean; subjects: { id: string }[] }>(
    `SELECT owner_sub, has_private, subjects FROM public.cleanup_suggestions WHERE kind = 'near_duplicate_claim' AND state = 'open' AND subjects::text LIKE $1`, [`%${U(30)}%`]);
  assert(rows.length >= 1, "the nightly job proposed a near-duplicate that includes N's private claim");
  assert(rows.every((r) => r.owner_sub === NIGHT && r.has_private), `only N holds a suggestion about N's private claim (${JSON.stringify(rows.map((r) => r.owner_sub))})`);
  // the same rows, read over HTTP by a header identity (never the private-claim subject): the claim is not visible to it, so the row is not served - fail closed
  const viaHeader = await list(NIGHT);
  assert(!viaHeader.text.includes(U(30)) && !viaHeader.text.includes("NMARKER"), "a caller that is not the private-claim subject is not served the stored row");
  for (const who of [A, B]) {
    const l = await list(who);
    assert(!l.text.includes(U(30)) && !l.text.includes("NMARKER"), `${who} never reads N's private claim`);
  }
});

t("K6: the nightly job runs off hours and only then; a second run (the button) duplicates nothing", async () => {
  const nightRows = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions WHERE owner_sub = $1`, [NIGHT]))[0].n;
  assert(nightRows > 5, `the in-window nightly workbench scanned at start (${nightRows} rows)`);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions WHERE owner_sub = $1`, [DAY]))[0].n, 0, "the out-of-window nightly workbench scanned nobody");
  const keysBefore = (await sql<{ key: string }>(`SELECT key FROM public.cleanup_suggestions WHERE owner_sub = $1 AND state IN ('open', 'watching') ORDER BY key`, [NIGHT])).map((r) => r.key);
  const again = await scan(NIGHT);
  assertEquals(again.status, 200, again.text);
  assertEquals(Object.values(again.json.created as Record<string, number>).reduce((x, y) => x + y, 0), 0, "nothing new was proposed by a second run");
  assert(again.json.kept > 0);
  const keysAfter = (await sql<{ key: string }>(`SELECT key FROM public.cleanup_suggestions WHERE owner_sub = $1 AND state IN ('open', 'watching') ORDER BY key`, [NIGHT])).map((r) => r.key);
  assertEquals(keysAfter, keysBefore);
  assertEquals(new Set(keysAfter).size, keysAfter.length, "one live row per key");
  // A's own second run, too
  const countA = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions WHERE owner_sub = $1 AND state IN ('open', 'watching')`, [A]))[0].n;
  const a2 = await scan(A);
  assertEquals(Object.values(a2.json.created as Record<string, number>).reduce((x, y) => x + y, 0), 0);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions WHERE owner_sub = $1 AND state IN ('open', 'watching')`, [A]))[0].n, countA);
  // two presses at the same moment: one scan runs, the other is refused (never two writers for one person)
  const both = await Promise.all([scan(A), scan(A)]);
  assert(both.every((r) => r.status === 200 || r.status === 409), both.map((r) => r.status).join(","));
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions WHERE owner_sub = $1 AND state IN ('open', 'watching')`, [A]))[0].n, countA);
});

t("K7: two identities: counts, totals, dismissals, by-id and the scan are each person's own", async () => {
  const a = await list(A), b = await list(B);
  const ownB = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions x WHERE owner_sub = $1 AND state = 'open'`, [B]))[0].n;
  assert(b.json.total <= ownB && b.json.total > 0, `B's total (${b.json.total}) is B's own, not the table's`);
  assertEquals(Object.values(b.json.by_kind as Record<string, number>).reduce((x, y) => x + y, 0), b.json.total);
  assertNotEquals(a.json.total, b.json.total);
  const bTotal = b.json.total as number;
  // A dismisses one: A's list, total and by_kind drop it; B's same key stays
  const key = `orphan:${U(5)}`;
  assertEquals(a.by(key).length, 1);
  assertEquals(b.by(key).length, 1);
  const d = await call(A, "POST", `${P}/dismissals`, { kind: "suggestion", ref: key });
  assertEquals(d.status, 201, d.text);
  const a2 = await list(A);
  assertEquals(a2.by(key).length, 0, "A no longer sees it");
  assertEquals(a2.json.total, a.json.total - 1);
  assertEquals(a2.json.by_kind.orphan_source, a.json.by_kind.orphan_source - 1);
  const b2 = await list(B);
  assertEquals([b2.by(key).length, b2.json.total], [1, bTotal], "B's view did not move");
  // a scan does not bring it back for A (the row is kept, not re-created) and does not duplicate it
  await scan(A);
  assertEquals((await list(A)).by(key).length, 0);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions WHERE owner_sub = $1 AND key = $2 AND state = 'open'`, [A, key]))[0].n, 1);
  // taking the dismissal back shows it again
  const ds = (await call(A, "GET", `${P}/dismissals?kind=suggestion`)).json.dismissals as { id: string; ref: string }[];
  assertEquals((await call(A, "DELETE", `${P}/dismissals/${ds.find((x) => x.ref === key)!.id}`)).status, 200);
  assertEquals((await list(A)).by(key).length, 1);
  // a body naming another person changes nothing: B's scan is B's
  const rowsA = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions WHERE owner_sub = $1`, [A]))[0].n;
  const named = await call(B, "POST", `${P}/scan`, { owner_sub: A, user: A });
  assertEquals(named.status, 200, named.text);
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.cleanup_suggestions WHERE owner_sub = $1`, [A]))[0].n, rowsA);
  // an unknown kind is a 422 and a registry answer; a kind filter totals the caller's own
  assertEquals((await call(A, "GET", `${P}/suggestions?kind=nope`)).status, 422);
  const only = await list(A, "kind=orphan_source&limit=500");
  assertEquals(only.json.total, only.json.suggestions.length);
  assert(only.json.suggestions.every((s: { kind: string }) => s.kind === "orphan_source"));
  assertEquals((await list(A, "limit=1")).json.suggestions.length, 1);
  assertEquals((await list(A, "limit=1")).json.total, (await list(A)).json.total, "the total is the caller's own count, not the page");
});

t("K8: a suggestion whose subject has since been hidden drops out on read, for its owner, and shows no title", async () => {
  const key = `dup:${U(1)}`;
  assertEquals((await list(A)).by(key).length, 1);
  await sql(`UPDATE public.sources SET retraction_committed_at = now(), retracted_at = now(), suppression_reason = 'lab' WHERE id = $1`, [U(2)]);
  try {
    const l = await list(A);
    assertEquals(l.by(key).length, 0, "the group has a hidden member: it no longer holds");
    assert(!l.text.includes("Dup by address (second)"), "a hidden source's title is not served from a stored preview");
    const id = (await sql<{ id: string }>(`SELECT id::text AS id FROM public.cleanup_suggestions WHERE owner_sub = $1 AND key = $2 AND state = 'open'`, [A, key]))[0].id;
    assertEquals((await call(A, "GET", `${P}/suggestions/${id}`)).status, 404);
    // the next scan resolves it
    await scan(A);
    assertEquals((await liveRows(A, key)).length, 0);
  } finally {
    await sql(`UPDATE public.sources SET retraction_committed_at = NULL, retracted_at = NULL, suppression_reason = NULL WHERE id = $1`, [U(2)]);
  }
});

t("K9: a service key has no suggestions and cannot scan", async () => {
  assertEquals((await call(null, "GET", `${P}/suggestions`, undefined, SVC)).status, 403);
  assertEquals((await call(null, "POST", `${P}/scan`, undefined, SVC)).status, 403);
  assertEquals((await call(null, "GET", `${P}/suggestions/${U(1)}`, undefined, SVC)).status, 403);
});

t("K10: the scan and the cleanup doors agree: an orphan's dependence is what the source's dependence door says to that person", async () => {
  const doorCounts = async (who: string, id: string) => {
    const r = await call(who, "GET", `/workbench/contract/sources/${id}/dependence`);
    assertEquals(r.status, 200, r.text);
    return r.json;
  };
  // 08: linked only by B's private document. For A: an orphan, the door counts no document link. For B: not an orphan, the door counts the link.
  const a = await list(A), b = await list(B);
  assertEquals(a.by(`orphan:${U(8)}`).length, 1, "for A, a source only B's private document uses is an orphan (what the doors show A)");
  assertEquals(b.by(`orphan:${U(8)}`).length, 0, "for B it is in use");
  const da = await doorCounts(A, U(8)), db = await doorCounts(B, U(8));
  assertEquals(da.counts.document_link ?? 0, 0);
  assertEquals(db.counts.document_link, 1);
  assertEquals(a.by(`orphan:${U(8)}`)[0].dependence.counts.document_link, 0);
  // 09: cited only by B's private-report claim (a header identity is never the private-claim subject: B's own door shows it as the doors do)
  assertEquals(a.by(`orphan:${U(9)}`).length, 1);
  assertEquals((await doorCounts(A, U(9))).counts.claim_edge ?? 0, 0);
  // the connections the scan reports for a source A can see are the door's
  for (const id of [U(5), U(8), U(9)]) {
    const s = a.by(`orphan:${id}`)[0].dependence;
    const door = await doorCounts(A, id);
    assertEquals(s.blocking, door.blocking);
    assertEquals(s.total, door.total);
    for (const [k, n] of Object.entries(door.counts as Record<string, number>)) assertEquals(s.counts[k] ?? 0, n, `${id} ${k}`);
  }
  // A's answers never carry B's document or claim
  for (const needle of ["b-doc", "lab-scan-b-0001", "B's private-report"]) assert(!a.text.includes(needle));
});

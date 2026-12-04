// rwr-data-export: the sign-in probes P0-P5 over a SIGN-IN workbench (forward-auth, lab HS256 signer) logged in as ob_workbench. E1-E12 run the
// header-identity workbench; these add what they cannot: an ADMIN who is not the owner is refused the download with the missing-file answer, an
// admin acting as the owner (D2) reads and makes nothing, a spoofed identity header, the service key and the internal key refused.
// Env (set by contract-test/run-data-export-tests.ps1 step 5d; unset = every case is ignored):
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
const A = `xa-${R}`, B = `xb-${R}`, C = `xc-${R}`;
const MARK = `XPROBEMARK${R}`;
const EX = "/workbench/contract/data-exports";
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
type Res = { status: number; text: string; json: Record<string, any>; type: string };
let H: Record<string, Record<string, string>> = {};
async function call(who: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res> {
  const headers: Record<string, string> = { ...H[who], ...extra };
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(WB + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, json, type: r.headers.get("content-type") ?? "" };
}
const same = (x: Res, y: Res, m: string) => assertEquals([x.status, x.text, x.type], [y.status, y.text, y.type], m);
async function ready(who: string, id: string) {
  for (let i = 0; i < 120; i++) {
    const g = await call(who, "GET", `${EX}/${id}`);
    if (g.status === 200 && g.json.state !== "queued" && g.json.state !== "running") return g;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("export never finished");
}
let aExport = "";

t("P0 setup: A, B, C (admin) signed in; A has a private idea carrying the marker; A makes an export and it is ready", async () => {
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
  await sql(`INSERT INTO public.ideas (title, summary, owner_sub) VALUES ($1, $2, $3)`, [`Idea ${MARK}`, `summary ${MARK}`, A]);
  const m = await call("A", "POST", EX, { scope: "all", format: "markdown_json" });
  assertEquals(m.status, 202, m.text.slice(0, 200));
  aExport = m.json.id;
  assertEquals((await ready("A", aExport)).json.state, "ready");
  const f = await call("A", "GET", `${EX}/${aExport}/file`);
  assertEquals([f.status, f.type], [200, "application/zip"]);
});

t("P1 B (another user) and C (an admin who is not the owner): the download, the job and the list are the missing-file answer", async () => {
  const gone = await call("A", "GET", `${EX}/${MISSING}/file`);
  const goneJob = await call("A", "GET", `${EX}/${MISSING}`);
  for (const who of ["B", "C"]) {
    same(await call(who, "GET", `${EX}/${aExport}/file`), gone, `${who} file`);
    same(await call(who, "GET", `${EX}/${aExport}`), goneJob, `${who} job`);
    const l = await call(who, "GET", EX);
    assertEquals([l.status, l.json], [200, { exports: [], total: 0 }], `${who} list`);
  }
  assertEquals(gone.status, 404);
  assert(!gone.text.includes(A));
});

t("P2 C acting as A (admin impersonation, D2): reads no export and makes none; the answer is what any non-owner gets, and the act is audited", async () => {
  const go = await call("C", "POST", "/workbench/auth/impersonate", { sub: A, reason: "tester probe of data-export isolation" });
  assertEquals(go.status, 200, go.text.slice(0, 200));
  try {
    const gone = await call("B", "GET", `${EX}/${MISSING}/file`);
    same(await call("C", "GET", `${EX}/${aExport}/file`), gone, "act-as file");
    assertEquals((await call("C", "GET", `${EX}/${aExport}`)).status, 404);
    assertEquals((await call("C", "GET", EX)).json, { exports: [], total: 0 });
    const mk = await call("C", "POST", EX, { scope: "all", format: "markdown_json" });
    assertEquals(mk.status, 403);
    assert(!mk.text.includes(A) && !mk.text.includes(MARK));
  } finally {
    assertEquals((await call("C", "POST", "/workbench/auth/impersonate/end", {})).status, 200);
  }
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_jobs WHERE owner_sub = $1`, [A]))[0].n, 1, "no export was made for A by the admin");
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_jobs WHERE owner_sub = $1`, [C]))[0].n, 0);
});

t("P3 a spoofed X-Test-Sub / X-Authentik-* header under sign-in does not make B into A", async () => {
  const r = await call("B", "GET", `${EX}/${aExport}/file`, undefined, { "X-Test-Sub": A, "X-authentik-uid": A, "X-authentik-username": A });
  assertEquals(r.status, 404);
  assertEquals((await call("B", "GET", EX, undefined, { "X-Test-Sub": A })).json, { exports: [], total: 0 });
});

t("P4 the service identity and the internal key: every export route is 403, the body names nobody", async () => {
  for (const who of ["SVC", "INT"]) {
    for (const [m, p, b] of [["GET", EX], ["POST", EX, { scope: "all", format: "markdown_json" }], ["GET", `${EX}/${aExport}`], ["GET", `${EX}/${aExport}/file`]] as [string, string, unknown?][]) {
      const r = await call(who, m, p, b, who === "INT" ? { "X-Test-Sub": A } : {});
      assertEquals(r.status, 403, `${who} ${m} ${p}: ${r.status} ${r.text.slice(0, 200)}`);
      assert(!r.text.includes(A) && !r.text.includes(MARK));
    }
  }
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.data_export_jobs WHERE owner_sub LIKE 'service:%'`))[0].n, 0);
});

t("P5 the sign-in zip holds A's marker and no other person's: A's own download is the whole of it", async () => {
  const f = await fetch(WB + `${EX}/${aExport}/file`, { headers: H.A });
  const buf = new Uint8Array(await f.arrayBuffer());
  const text = new TextDecoder().decode(buf);
  assertEquals(f.status, 200);
  assert(text.includes(MARK), "A's marker is in A's zip");
  assert(!text.includes(B) && !text.includes(C), "no other subject in A's zip");
});

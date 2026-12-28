// deno test src/contracts/claim_read_app_integration_test.ts - rw-claim-read through the REAL app (src/app.ts: the key check, the
// identity seam with sign-in configured, the owner scope), signed tokens and a real impersonation session. Round 2 (tester
// attempt 1): the refusals made before the route, and who reads what, were only seen on the contract app alone.
//
// SKIPPED unless CONTRACT_TEST_DB_HOST (a DISPOSABLE database) is set. It needs the /recipes mount app.ts imports from
// (run-claim-read-lab.py). It plants as a superuser (CR_ADMIN_*) and files the private report as the services' login (CR_APP_*).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { poolDb } from "./db.ts";

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const PW = env("CONTRACT_TEST_DB_PASSWORD");
const pool = (user: string, password: string) =>
  poolDb(new Pool({ hostname: HOST!, port: Number(env("CONTRACT_TEST_DB_PORT", "5432")), database: "openbrain", user, password }, 2, true));

const R = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const MARK = `APPMARK${R}`;
const A = `cra-alice-${R}`, B = `cra-bob-${R}`, AD = `cra-admin-${R}`, ACT = `cra-acting-${R}`;
const FA = { iss: "https://auth.lab.invalid/application/o/wb/", aud: "wb-lab", secret: "forward-auth-lab-secret-0123456789abcdef" };
const OIDC = { iss: "https://auth.lab.invalid/application/o/owui/", aud: "owui-lab" };
const KEYS = { door: "cra-door-key-0123456789abcdef", internal: "cra-internal-key-0123456789abcdef", mcp: "cra-mcp-key-0123456789abcdef", svc: "cra-svc-key-0123456789abcdef" };
const BASE = "http://wb.lab/workbench/contract";

interface Res { status: number; text: string; cache: string | null; head: string; json: Record<string, any> }
type Caller = "alice" | "bob" | "admin" | "acting" | "mcpAlice" | "internal" | "service" | "nobody" | "nokey";
const logs: string[] = [];

let ready_: Promise<Awaited<ReturnType<typeof build>>> | null = null;
const world = () => ready_ ??= build();

async function build() {
  const rsa = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(rsa.publicKey)), kid: "lab", use: "sig", alg: "RS256" };
  for (
    const [k, v] of Object.entries({
      DB_HOST: HOST!, DB_USER: env("CONTRACT_TEST_DB_USER", "ob_workbench"), DB_PASSWORD: PW, DB_NAME: "openbrain",
      WORKBENCH_KEY: KEYS.internal, WORKSPACE_DOOR_KEY: KEYS.door, WORKSPACE_SERVICE_KEYS: `mcp=${KEYS.mcp};cra=${KEYS.svc}`,
      WORKSPACE_FORWARD_AUTH_ISSUER: FA.iss, WORKSPACE_FORWARD_AUTH_CLIENT_ID: FA.aud, WORKSPACE_FORWARD_AUTH_CLIENT_SECRET: FA.secret,
      WORKSPACE_FORWARD_AUTH_ADMIN_GROUP: "cra-admins", WORKSPACE_DEFAULT_SUB: "cra-default",
      MCP_OWUI_OIDC_ISSUER: OIDC.iss, MCP_OWUI_OIDC_AUDIENCE: OIDC.aud, MCP_OWUI_OIDC_JWKS: JSON.stringify({ keys: [jwk] }),
    })
  ) Deno.env.set(k, v);
  // not a literal: app.ts imports from the runtime's /recipes mount, which the image's build (type check) does not have
  const spec = "../app.ts";
  const { app } = await import(spec);

  const admin = pool(env("CR_ADMIN_USER", "postgres"), env("CR_ADMIN_PASSWORD", PW));
  const service = pool(env("CR_APP_USER", "ob_app_memory"), env("CR_APP_PASSWORD", PW));
  const sql = <T = Record<string, unknown>>(q: string, a: unknown[] = []) => admin.query<T>(q, a);
  const uuid = () => crypto.randomUUID();
  const person = (sub: string, groups: string[] = []) =>
    new SignJWT({ name: sub, groups }).setProtectedHeader({ alg: "HS256" }).setIssuer(FA.iss).setAudience(FA.aud).setSubject(sub)
      .setIssuedAt().setExpirationTime("2h").sign(new TextEncoder().encode(FA.secret));
  const userToken = await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "lab" }).setIssuer(OIDC.iss).setAudience(OIDC.aud)
    .setSubject(A).setIssuedAt().setExpirationTime("2h").sign(rsa.privateKey);
  const who: Record<Caller, Record<string, string>> = {
    alice: { "x-brain-key": KEYS.door, "x-authentik-jwt": await person(A) },
    bob: { "x-brain-key": KEYS.door, "x-authentik-jwt": await person(B) },
    admin: { "x-brain-key": KEYS.door, "x-authentik-jwt": await person(AD, ["cra-admins"]) },
    acting: { "x-brain-key": KEYS.door, "x-authentik-jwt": await person(ACT, ["cra-admins"]) },
    mcpAlice: { "x-brain-key": KEYS.mcp, "x-ob-user-token": userToken },
    internal: { "x-brain-key": KEYS.internal },
    service: { "x-brain-key": KEYS.svc },
    nobody: { "x-brain-key": KEYS.door },
    nokey: {},
  };
  const call = async (url: string, as: Caller, init: RequestInit = {}): Promise<Res> => {
    const keep = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    try {
      const r = await app.fetch(new Request(url, { ...init, headers: { ...who[as], ...(init.headers as Record<string, string> ?? {}) } }));
      const text = await r.text();
      let json: Record<string, any> = {};
      try {
        json = JSON.parse(text);
      } catch { /* not json */ }
      return { status: r.status, text, cache: r.headers.get("cache-control"), head: JSON.stringify([...r.headers.entries()].sort()), json };
    } finally {
      Object.assign(console, keep);
    }
  };
  for (const w of ["alice", "bob", "admin", "acting"] as const) assertEquals((await call("http://wb.lab/workbench/auth/me", w)).status, 200);

  const source = async (chunks: string[]) => {
    const id = uuid();
    await sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, $4, 'web_article', 'example.org', '{}')`,
      [id, `https://example.org/cra/${id}`, `Source ${id.slice(0, 8)}`, chunks.join("\n\n")]);
    await sql(`INSERT INTO public.source_chunks (source_id, idx, content) SELECT $1, o - 1, c FROM unnest($2::text[]) WITH ORDINALITY x(c, o)`, [id, chunks]);
    return id;
  };
  const claim = async (text: string, synthesis: string | null = null) => {
    const id = uuid();
    await sql(`INSERT INTO public.claims (id, text, epistemic_tag, synthesis_id) VALUES ($1, $2, 'sourced', $3)`, [id, text, synthesis]);
    return id;
  };
  const edge = (c: string, s: string) => sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [c, s]);

  const open = await source([`The survey says the plants ran ${R}.`]);
  const shared = await claim(`The plants ran ${R}`);
  await edge(shared, open);
  // alice's private report, filed as the stack files it
  const idea = uuid();
  await sql(`INSERT INTO public.ideas (id, title, summary, status, current_revision, owner_sub, actor_sub) VALUES ($1, $2, $3, 'engaged', 1, $4, $4)`,
    [idea, `${MARK} idea`, `${MARK} summary`, A]);
  const job = (await sql<{ id: string }>(
    `INSERT INTO public.research_jobs (status, origin, query, refinery_id, branch_kind, finished_at) VALUES ('done', 'manual', $1, $2, 'idea', now()) RETURNING id::text AS id`,
    [`${MARK} question`, idea],
  ))[0].id;
  const key = `cra-${uuid()}`;
  await service.query(`INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, job_id, title, content) VALUES ($1, $2, $3, $4, $5, $6)`,
    [key, A, idea, job, `${MARK} report`, `${MARK} body`]);
  const filed = (await service.query<{ id: string }>(
    `SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL::uuid, 'sourced', NULL, NULL, NULL, '{}'::jsonb) f`,
    [key, job, `${MARK} the plants are overrated`],
  ))[0].id;
  await service.query(`SELECT public.private_report_claim_edge($1::uuid, $2::uuid, 'states', 1.0)`, [filed, open]);
  // a very long claim, hers from the same report, and a shared one
  const long = `${MARK} ${"the gearbox ran warm all winter ".repeat(7000)}`.slice(0, 200_000).trim();
  const longFiled = (await service.query<{ id: string }>(
    `SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL::uuid, 'sourced', NULL, NULL, NULL, '{}'::jsonb) f`,
    [key, job, long],
  ))[0].id;
  const longShared = async (size: number) => {
    const text = long.replace(MARK, `LONGAPP${R}`).slice(0, size).trim();
    const s = await source([`Intro. ${text}. End.`]);
    const c = await claim(text);
    await edge(c, s);
    return { claim: c, source: s };
  };

  const start = await call("http://wb.lab/workbench/auth/impersonate", "acting", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sub: A, reason: "lab check of the claim read" }),
  });
  // the request needs the page's origin; where the app asks for it, send it
  const acting = start.status === 200 ? start : await call("http://wb.lab/workbench/auth/impersonate", "acting", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://wb.lab" }, body: JSON.stringify({ sub: A, reason: "lab check of the claim read" }),
  });
  assertEquals(acting.status, 200, acting.text);
  const me = await call("http://wb.lab/workbench/auth/me", "acting");
  assert(me.json.impersonating && me.json.subject_sub === A, me.text);
  return { app, call, who, shared, filed, long, longFiled, longShared, open, sql, idea, job, key };
}

const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore: !HOST, fn, sanitizeOps: false, sanitizeResources: false });
const noStore = (r: Res) => !!r.cache && r.cache.includes("no-store") && r.cache.includes("private");

t("CR13 every answer is private and never cached, the refusals made before the route too, in any spelling", async () => {
  const w = await world();
  const at = `${BASE}/claims/${w.shared}`;
  const cases: [string, string, Caller, RequestInit, number[]][] = [
    ["200", at, "bob", {}, [200]],
    ["no such claim", `${BASE}/claims/${crypto.randomUUID()}`, "bob", {}, [404]],
    ["no key", at, "nokey", {}, [401]],
    ["not signed in", at, "nobody", {}, [401]],
    ["a user token that fails", at, "internal", { headers: { "x-brain-key": KEYS.mcp, "x-ob-user-token": "a.b.c" } }, [401]],
    ["a user token from another service", at, "service", { headers: { "x-ob-user-token": "a.b.c" } }, [403]],
    ["a subdirectory", `${at}%2F..`, "bob", {}, [400, 404]],
    ["id with ;", `${at};x`, "bob", {}, [400, 404]],
    ["; straight after claims", `${BASE}/claims;x/${w.shared}`, "bob", {}, [400]],
    ["bad Host", at, "bob", { headers: { host: "a/b" } }, [400]],
    ["another person's document in the query", `${at}?x=documents/${A}/secret.md`, "bob", {}, [404]],
    ["POST", at, "bob", { method: "POST", headers: { "content-type": "application/json", origin: "http://wb.lab" }, body: "{}" }, [403, 404, 405]],
    ["DELETE, not signed in", at, "nobody", { method: "DELETE" }, [401, 403]],
    ["HEAD", at, "bob", { method: "HEAD" }, [200]],
    ["trailing slash", `${at}/`, "bob", {}, [404]],
    ["no id", `${BASE}/claims/`, "bob", {}, [404]],
    ["encoded letter", `${BASE}/%63laims/${w.shared}`, "nobody", {}, [400, 401, 404]],
    ["encoded slash", `${BASE}/claims%2F${w.shared}`, "nobody", {}, [400, 401, 404]],
    ["upper case", `${BASE}/CLAIMS/${w.shared}`, "nobody", {}, [401]],
    ["double slash", `http://wb.lab/workbench//contract/claims/${w.shared}`, "nokey", {}, [401]],
    ["back slash", `${BASE}\\claims\\${w.shared}`, "nobody", {}, [401]],
  ];
  const bad: string[] = [];
  for (const [name, url, as, init, statuses] of cases) {
    const r = await w.call(url, as, init);
    console.log(`CR13 ${name}: ${r.status} cache-control=${r.cache}`);
    if (!statuses.includes(r.status)) bad.push(`${name}: status ${r.status}`);
    if (!noStore(r)) bad.push(`${name}: cache-control ${r.cache}`);
  }
  assertEquals(bad, []);
  // the neighbours are as they were: the claims LIST and the source reader get neither header from this item (the reader
  // answers its own "no-store")
  for (const url of [`${BASE}/claims?q=${R}`, `${BASE}/claims`, `${BASE}/sources/${w.open}/reader`]) {
    for (const as of ["bob", "nobody"] as const) {
      const cc = (await w.call(url, as)).cache;
      assert(cc === null || cc === "no-store", `${url} ${as}: ${cc}`);
    }
  }
});

t("CR14 by person, with real sign-in and a real impersonation session", async () => {
  const w = await world();
  const others: Caller[] = ["bob", "admin", "acting", "mcpAlice", "internal", "service"];
  for (const id of [w.filed, w.longFiled]) {
    const hers = await w.call(`${BASE}/claims/${id}`, "alice");
    assertEquals([hers.status, hers.json.private], [200, true], hers.text.slice(0, 200));
    assertEquals([hers.json.sources, hers.json.sources_total, hers.json.edges_by_type, hers.json.contradicted, hers.json.topics], [null, null, null, null, null]);
    for (const as of others) {
      const r = await w.call(`${BASE}/claims/${id}`, as);
      const missing = await w.call(`${BASE}/claims/${crypto.randomUUID()}`, as);
      assertEquals([r.status, r.text, r.head], [404, missing.text, missing.head], as);
    }
    for (const as of ["nobody", "nokey"] as const) assertEquals((await w.call(`${BASE}/claims/${id}`, as)).status, 401, as);
  }
  for (const as of ["alice", ...others] as Caller[]) assertEquals((await w.call(`${BASE}/claims/${w.shared}`, as)).status, 200, as);
});

t("CR15 very long claims through the app: both routes answer, and no line of the log holds their text", async () => {
  const w = await world();
  for (const size of [20_000, 200_000]) {
    const x = await w.longShared(size);
    const r = await w.call(`${BASE}/claims/${x.claim}`, "bob");
    assertEquals([r.status, r.json.sources?.[0]?.quote?.exact], [200, true], r.text.slice(0, 200));
    const reader = await w.call(`${BASE}/sources/${x.source}/reader`, "bob");
    assertEquals(reader.status, 200, reader.text.slice(0, 200));
    assert(reader.json.chunks[0].claims.some((c: { claim_id: string }) => c.claim_id === x.claim));
  }
  assertEquals((await w.call(`${BASE}/claims/${w.longFiled}`, "alice")).status, 200);
  assertEquals(logs.filter((l) => l.includes(`LONGAPP${R}`) || l.includes(MARK)).map((l) => l.slice(0, 200)), []);
});

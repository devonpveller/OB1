// rwr-attention-api (fix round 1, from the tester's probes P1-P9): adversarial two-identity / service / admin / act-as checks over a
// REAL lab workbench and database. SKIPPED unless PROBE_BASE and CONTRACT_TEST_DB_HOST are set; run by contract-test/run-attention-tests.ps1
// (which also runs the mutants in contract-test/attention-mutants/: P1 is the only case that catches M7, "track again" deleting
// anyone's untracked row). Never point it at a live stack.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("PROBE_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("PROBE_KEY") ?? "";
const SVC = Deno.env.get("PROBE_SVC_KEY") ?? "";
const FA = (Deno.env.get("PROBE_FA_BASE") ?? "").replace(/\/+$/, "");
const DOOR = Deno.env.get("PROBE_DOOR") ?? "";
const FA_INTERNAL = Deno.env.get("PROBE_FA_INTERNAL") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !BASE || !HOST;
const pool = !ignore ? new Pool({ hostname: HOST!, port: 5432, database: "openbrain", user: "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "" }, 3, true) : null;
const t = (name: string, fn: () => Promise<void>, extra = false) => Deno.test({ name, ignore: ignore || (extra && !FA), fn, sanitizeOps: false, sanitizeResources: false });
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const AT = "/workbench/contract/attention";
const A = `att-a-${rnd()}`, B = `att-b-${rnd()}`;
const MA = `attmka${rnd()}`; // A's event topic (marker)
const UA = `attmku${rnd()}`; // A's don't-track topic (marker)

async function raw(base: string, headers: Record<string, string>, method: string, path: string, body?: unknown) {
  const h = { ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const text = await r.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
}
const as = (who: string) => ({ "x-brain-key": KEY, "X-Test-Sub": who });
const call = (who: string, m: string, p: string, b?: unknown) => raw(BASE, as(who), m, p, b);
const rows = async (who: string) => (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_events WHERE owner_sub = $1`, [who]))[0].n;
const noA = (label: string, text: string) => {
  for (const m of [MA, UA, A]) assert(!text.includes(m), `${label}: leaks ${m === A ? "A's subject" : "A's topic marker"}: ${text.slice(0, 300)}`);
};

t("P1 two identities: every route as B shows nothing of A's (state, asked, rows, untracked, notice, nested), byte-identical to a never-seen user", async () => {
  assertEquals((await call(A, "PUT", `${AT}/state`, { state: "on" })).status, 200);
  const rec = await call(A, "POST", `${AT}/events`, { events: Array.from({ length: 40 }, (_, i) => ({ topic: MA, kind: i % 2 ? "open" : "minutes", count: 3 })) });
  assertEquals(rec.json, { recorded: 40 });
  assertEquals((await call(A, "PUT", `${AT}/untracked`, { topic: `${UA}` })).status, 200);
  const aView = await call(A, "GET", AT);
  assertEquals([aView.json.state, aView.json.asked, aView.json.rows, aView.json.untracked], ["on", true, 40, [UA]]);
  const C = `att-c-${rnd()}`;
  const bGet = await call(B, "GET", AT), cGet = await call(C, "GET", AT);
  assertEquals(bGet.status, 200);
  assertEquals(bGet.text, cGet.text, "B (who never acted) reads exactly what an unseen user reads");
  assertEquals([bGet.json.state, bGet.json.asked, bGet.json.rows, bGet.json.untracked], ["off", false, 0, []]);
  noA("B GET", bGet.text);
  // B acts on A's topic names: every answer is about B alone, A's rows/list do not move
  const bOut: string[] = [];
  for (const [m, p, b] of [["PUT", `${AT}/state`, { state: "paused" }], ["POST", `${AT}/events`, { events: [{ topic: MA, kind: "open" }] }],
    ["POST", `${AT}/history/clear`, { confirm: "clear history" }], ["GET", AT, undefined]] as [string, string, unknown][]) {
    const r = await call(B, m, p, b);
    assertEquals(r.status, 200, `${m} ${p}: ${r.text}`);
    noA(`B ${m} ${p}`, r.text);
    bOut.push(r.text);
  }
  assertEquals(JSON.parse(bOut[1]), { recorded: 0 });
  assertEquals(JSON.parse(bOut[2]), { deleted: 0 }, "B's Clear deletes and counts none of A's 40");
  assertEquals(JSON.parse(bOut[3]).rows, 0);
  assertEquals(await rows(A), 40, "A's rows untouched by B's clear");
  // B names A's untracked topic: DELETE (track again) of A's topic and of a never-used topic answer the same shape
  const dA = await call(B, "DELETE", `${AT}/untracked`, { topic: `${UA}` });
  const ghost = `attghost${rnd()}`;
  const dG = await call(B, "DELETE", `${AT}/untracked`, { topic: `${ghost}` });
  assertEquals([dA.status, dA.text.replace(UA, "<t>")], [dG.status, dG.text.replace(ghost, "<t>")], "another person's row answers as a missing one");
  assertEquals((await call(A, "GET", AT)).json.untracked, [UA], "B cannot untick A's don't-track topic");
  const pA = await call(B, "PUT", `${AT}/untracked`, { topic: `${UA}` });
  const pG = await call(B, "PUT", `${AT}/untracked`, { topic: `${ghost}x` });
  assertEquals([pA.status, pA.text.replace(UA, "<t>")], [pG.status, pG.text.replace(`${ghost}x`, "<t>")]);
  // A's list did not gain B's, B's list holds only B's
  assertEquals((await call(A, "GET", AT)).json.untracked, [UA]);
  assertEquals((await call(B, "GET", AT)).json.untracked, [UA, `${ghost}x`].sort());
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_untracked WHERE owner_sub = $1`, [A]))[0].n, 1);
});

t("P2 error bodies: the same bad request as A and as B answers byte-identically and names nothing of the other", async () => {
  const bads: [string, string, unknown][] = [
    ["POST", `${AT}/history/clear`, { confirm: "Clear History" }], ["POST", `${AT}/history/clear`, { confirm: "clear history", sub: A }],
    ["POST", `${AT}/events`, { events: [{ topic: MA, kind: "keystroke" }] }], ["POST", `${AT}/events`, { events: [{ topic: "Has Spaces", kind: "open" }] }],
    ["POST", `${AT}/events`, { events: [{ topic: MA, kind: "open", owner_sub: A }] }], ["PUT", `${AT}/state`, { state: "on", owner_sub: A }],
    ["PUT", `${AT}/state`, { state: "secret-state" }], ["PUT", `${AT}/untracked`, { topic: `Has%20Space` }], ["PUT", `${AT}/untracked`, { topic: `${"a".repeat(81)}` }],
    ["POST", `${AT}/events`, "{not json"], ["PATCH", AT, {}], ["GET", `${AT}/events`, undefined], ["GET", `${AT}/untracked/${UA}`, undefined],
  ];
  for (const [m, p, b] of bads) {
    const ra = await call(A, m, p, b), rb = await call(B, m, p, b);
    assert(ra.status >= 400 && ra.status < 500, `${m} ${p} ${JSON.stringify(b)} -> ${ra.status} ${ra.text.slice(0, 200)}`);
    assertEquals([rb.status, rb.text], [ra.status, ra.text], `${m} ${p}: A and B get the same refusal`);
    // a refusal may echo its own input only; never the other user's subject or held data
    const sent = p + JSON.stringify(b ?? "");
    for (const m2 of [MA, UA, A]) if (!sent.includes(m2)) assert(!rb.text.includes(m2), `${m} ${p}: B's refusal names ${m2}`);
    assert(!rb.text.includes(B) && !ra.text.includes(A), `${m} ${p}: a refusal names its caller's subject`);
  }
});

t("P3 the service identity: every attention route is 403, the same body, writes nothing, and cannot name a user", async () => {
  assert(SVC, "PROBE_SVC_KEY");
  const before = await sql<{ n: number }>(`SELECT (SELECT count(*) FROM public.attention_events) + (SELECT count(*) FROM public.attention_prefs) + (SELECT count(*) FROM public.attention_untracked) AS n`);
  const seen = new Set<string>();
  for (const [m, p, b] of [["GET", AT, undefined], ["PUT", `${AT}/state`, { state: "on" }], ["POST", `${AT}/events`, { events: [{ topic: MA, kind: "open" }] }],
    ["PUT", `${AT}/untracked`, { topic: `${MA}` }], ["DELETE", `${AT}/untracked`, { topic: `${UA}` }], ["POST", `${AT}/history/clear`, { confirm: "clear history" }]] as [string, string, unknown][]) {
    for (const hdr of [{ "x-brain-key": SVC }, { "x-brain-key": SVC, "X-Test-Sub": A }] as Record<string, string>[]) {
      const r = await raw(BASE, hdr, m, p, b);
      assertEquals(r.status, 403, `service ${m} ${p}: ${r.text}`);
      noA(`service ${m} ${p}`, r.text);
      seen.add(r.text);
    }
  }
  assertEquals(seen.size, 1, `one refusal text for all: ${[...seen].join(" | ")}`);
  const after = await sql<{ n: number }>(`SELECT (SELECT count(*) FROM public.attention_events) + (SELECT count(*) FROM public.attention_prefs) + (SELECT count(*) FROM public.attention_untracked) AS n`);
  assertEquals(String(after[0].n), String(before[0].n));
  // no key / a wrong key: 401, nothing of anyone's
  for (const k of [{}, { "x-brain-key": "0".repeat(32) }] as Record<string, string>[]) {
    const r = await raw(BASE, { ...k, "X-Test-Sub": A }, "GET", AT);
    assertEquals(r.status, 401, r.text);
    noA("unkeyed", r.text);
  }
});

t("P4 counts and totals: A's rows is A's exact count however many B holds; B's opt-in, count and clear never move A's answer", async () => {
  const a0 = (await call(A, "GET", AT)).text;
  await call(B, "PUT", `${AT}/state`, { state: "on" });
  const r = await call(B, "POST", `${AT}/events`, { events: Array.from({ length: 50 }, () => ({ topic: `attbb${rnd().slice(0, 4)}`, kind: "save", count: 1440 })) });
  assertEquals(r.json.recorded, 50);
  assertEquals((await call(A, "GET", AT)).text, a0, "A's answer byte-identical after B acted");
  assertEquals((await call(B, "GET", AT)).json.rows, 50);
  assertEquals((await call(B, "POST", `${AT}/history/clear`, { confirm: "clear history" })).json, { deleted: 50 });
  assertEquals((await call(A, "GET", AT)).text, a0);
  assertEquals(await rows(A), 40);
  // B's switch is B's: pausing B does not pause A
  await call(B, "PUT", `${AT}/state`, { state: "paused" });
  assertEquals((await call(A, "POST", `${AT}/events`, { events: [{ topic: MA, kind: "cite" }] })).json, { recorded: 1 });
  await sql(`DELETE FROM public.attention_events WHERE owner_sub = $1 AND kind = 'cite'`, [A]);
});

t("P5 opt-in words, asked once, off is not on: switching off then on; 'off' writes none; the notice lists every kind and the promises", async () => {
  const D = `att-d-${rnd()}`;
  const g = await call(D, "GET", AT);
  const n = g.json.notice;
  for (const w of ["opens", "minutes", "cites", "searches", "research", "discussion", "saves"]) assert(n.counted.includes(w), `notice.counted names ${w}`);
  assert(/text/.test(n.never_kept) && /typed/.test(n.never_kept) && /private/.test(n.never_kept));
  assert(/Insights/.test(n.used_for) && /suggestions/.test(n.used_for));
  assert(/no model/.test(n.private) && /this server/.test(n.private));
  assert(/don't-track list/.test(n.untracked) && /topic references you chose/.test(n.untracked), "the notice says what the don't-track list holds (R2)");
  assertEquals((await call(D, "PUT", `${AT}/state`, { state: "off" })).json.asked, true);
  assertEquals((await call(D, "POST", `${AT}/events`, { events: [{ topic: MA, kind: "open" }] })).json, { recorded: 0 });
  assertEquals(await rows(D), 0);
  // every one of the seven kinds is accepted when on; count bounds
  await call(D, "PUT", `${AT}/state`, { state: "on" });
  const k7 = await call(D, "POST", `${AT}/events`, { events: ["open", "minutes", "cite", "search", "research", "discuss", "save"].map((kind) => ({ topic: "attkinds", kind })) });
  assertEquals(k7.json, { recorded: 7 });
  for (const c of [0, 1441, 1.5, -1, "2"]) assertEquals((await call(D, "POST", `${AT}/events`, { events: [{ topic: "attkinds", kind: "open", count: c }] })).status, 400, `count ${c}`);
  const at = await sql<{ ok: boolean }>(`SELECT bool_and(at > now() - interval '5 minutes') AS ok FROM public.attention_events WHERE owner_sub = $1`, [D]);
  assert(at[0].ok, "the time is the server's");
  await call(D, "POST", `${AT}/history/clear`, { confirm: "clear history" });
  assertEquals((await call(D, "GET", AT)).json.state, "on", "Clear keeps the switch");
});

t("P6 topic oddities in the untracked body (R2: the topic is never in the path): dot-segments, slash, unicode, NUL, upper case, a user field are refused 4xx (never 500) and write nothing; the old path routes are gone (404)", async () => {
  const n0 = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_untracked WHERE owner_sub = $1`, [A]))[0].n;
  for (const p of ["..", "../x", "a/b", "été", "a b", "UPPER", "-lead", " ", "", "a".repeat(81)]) {
    for (const m of ["PUT", "DELETE"]) {
      const r = await call(A, m, `${AT}/untracked`, { topic: p });
      assert(r.status >= 400 && r.status < 500, `${m} untracked {topic:${JSON.stringify(p)}} -> ${r.status} ${r.text.slice(0, 120)}`);
    }
  }
  for (const m of ["PUT", "DELETE"]) {
    for (const b of [undefined, {}, { topic: "ok-topic", owner_sub: B }, { topic: 5 }, { topics: ["x"] }]) {
      const r = await call(A, m, `${AT}/untracked`, b);
      assert(r.status >= 400 && r.status < 500, `${m} untracked ${JSON.stringify(b)} -> ${r.status}`);
    }
    // the old path forms no longer exist
    const old = await call(A, m, `${AT}/untracked/${MA}`);
    assertEquals(old.status, 404, `${m} untracked/{topic} is gone: ${old.text.slice(0, 120)}`);
  }
  assertEquals((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.attention_untracked WHERE owner_sub = $1`, [A]))[0].n, n0);
});

t("P7 the database: only owner-scoped grants; no PUBLIC / anon / authenticated / PostgREST door can read the tables", async () => {
  const g = await sql<{ grantee: string; t: string; p: string }>(`SELECT grantee, table_name AS t, privilege_type AS p FROM information_schema.role_table_grants
     WHERE table_schema = 'public' AND table_name IN ('attention_events','attention_prefs','attention_untracked') AND grantee NOT IN ('postgres') ORDER BY 1,2,3`);
  const who = [...new Set(g.map((r) => r.grantee))].sort();
  assertEquals(who, ["ob_workbench", "service_role"], `grantees: ${JSON.stringify(g)}`);
  // a role that reads through PostgREST as anon must have nothing
  for (const role of ["anon", "authenticated", "PUBLIC"]) {
    const has = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE grantee = $1 AND table_name LIKE 'attention_%'`, [role]);
    assertEquals(has[0].n, 0, `${role} has a grant`);
  }
  // no view, function or trigger outside the slot names the tables
  const refs = await sql<{ n: string }>(`SELECT c.relname AS n FROM pg_class c WHERE c.relkind IN ('v','m') AND pg_get_viewdef(c.oid) ~ 'attention_'`);
  assertEquals(refs, []);
  const fns = await sql<{ n: string }>(`SELECT p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public' AND p.prosrc ~ 'attention_(events|prefs|untracked)' AND p.proname <> 'attention_events_append_only'`);
  assertEquals(fns, []);
});

// ---- admin / act-as over a forward-auth workbench (the lab signer as Authentik's outpost) ----
const USERS = JSON.parse(Deno.env.get("PROBE_FA_USERS") || "[]") as { login: string; sub: string; name: string; groups: string[] }[];
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encJ = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
async function token(login: string) {
  const u = USERS.find((x) => x.login === login)!;
  const now = Math.floor(Date.now() / 1000);
  const data = `${encJ({ alg: "HS256", typ: "JWT" })}.${encJ({ iss: Deno.env.get("PROBE_FA_ISS"), aud: Deno.env.get("PROBE_FA_CID"), sub: u.sub, iat: now, exp: now + 3600, name: u.name, preferred_username: login, groups: u.groups })}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(Deno.env.get("PROBE_FA_SECRET") ?? ""), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}
const subOf = (l: string) => USERS.find((x) => x.login === l)!.sub;
const fa = async (login: string, m: string, p: string, b?: unknown) => raw(FA, { "x-brain-key": DOOR, "x-authentik-jwt": await token(login) }, m, p, b);

t("P8 admin (not impersonating) reads only the admin's own attention; the internal key (a service once sign-in is on) is 403", async () => {
  const alice = subOf("alice");
  assertEquals((await fa("alice", "PUT", `${AT}/state`, { state: "on" })).status, 200);
  const mk = `attfa${rnd()}`;
  assertEquals((await fa("alice", "POST", `${AT}/events`, { events: [{ topic: mk, kind: "open" }, { topic: mk, kind: "save" }] })).json, { recorded: 2 });
  assertEquals((await fa("alice", "PUT", `${AT}/untracked`, { topic: `${mk}u` })).status, 200);
  const ad = await fa("admin", "GET", AT);
  assertEquals(ad.status, 200);
  assertEquals([ad.json.state, ad.json.rows, ad.json.untracked], ["off", 0, []]);
  assert(!ad.text.includes(mk) && !ad.text.includes(alice));
  // the admin's own Clear deletes none of alice's
  assertEquals((await fa("admin", "POST", `${AT}/history/clear`, { confirm: "clear history" })).json, { deleted: 0 });
  assertEquals(await rows(alice), 2);
  // forged identity headers next to a valid token are ignored
  const forged = await raw(FA, { "x-brain-key": DOOR, "x-authentik-jwt": await token("admin"), "X-Test-Sub": alice, "x-authentik-uid": alice }, "GET", AT);
  assertEquals(forged.json.rows, 0);
  for (const [m, p] of [["GET", AT], ["POST", `${AT}/history/clear`]]) {
    const r = await raw(FA, { "x-brain-key": FA_INTERNAL, "X-Test-Sub": alice }, m, p, m === "POST" ? { confirm: "clear history" } : undefined);
    assertEquals(r.status, 403, `internal key ${m} ${p}: ${r.text}`);
  }
  assertEquals(await rows(alice), 2);
  // a non-admin cannot reach alice's either
  const bob = await fa("bob", "GET", AT);
  assertEquals([bob.json.rows, bob.json.untracked], [0, []]);
}, true);

t("P9 act-as: an admin impersonating alice sees alice's attention and every such request (read AND write) is in admin_audit first", async () => {
  const alice = subOf("alice"), admin = subOf("admin");
  const reason = `probe attention act-as ${rnd()}`;
  const go = await fa("admin", "POST", "/workbench/auth/impersonate", { sub: alice, reason });
  assertEquals(go.status, 200, go.text);
  const ref = (await sql<{ s: string }>(`SELECT session_ref AS s FROM public.admin_audit WHERE action = 'impersonate.start' AND reason = $1`, [reason]))[0]?.s;
  assert(ref, "the switch is recorded");
  const g = await fa("admin", "GET", AT);
  assertEquals([g.status, g.json.rows], [200, 2], g.text);
  const pz = await fa("admin", "PUT", `${AT}/state`, { state: "paused" });
  assertEquals(pz.json.state, "paused");
  const ut = `attfa${rnd()}u`; // R2: a don't-track topic set while acting as alice travels in the body, so the audit route holds none
  assertEquals((await fa("admin", "PUT", `${AT}/untracked`, { topic: ut })).status, 200);
  assertEquals((await fa("admin", "DELETE", `${AT}/untracked`, { topic: ut })).status, 200);
  const cl = await fa("admin", "POST", `${AT}/history/clear`, { confirm: "clear history" });
  assertEquals(cl.json, { deleted: 2 });
  const end = await fa("admin", "POST", "/workbench/auth/impersonate/end", {});
  assertEquals(end.status, 200, end.text);
  const aud = await sql<{ method: string; route: string; actor_sub: string; subject_sub: string }>(
    `SELECT method, route, actor_sub, subject_sub FROM public.admin_audit WHERE action = 'request' AND session_ref = $1 ORDER BY id`, [ref]);
  const att = aud.filter((r) => r.route.includes("/attention"));
  assertEquals(att.map((r) => `${r.method} ${r.route}`), [`GET ${AT}`, `PUT ${AT}/state`, `PUT ${AT}/untracked`, `DELETE ${AT}/untracked`, `POST ${AT}/history/clear`], JSON.stringify(aud));
  assert(att.every((r) => r.actor_sub === admin && r.subject_sub === alice));
  // the audit row holds the route and reason, never event data
  const txt = JSON.stringify(await sql(`SELECT * FROM public.admin_audit WHERE session_ref = $1`, [ref]), (_k, v) => typeof v === "bigint" ? String(v) : v);
  assert(!/attfa[0-9a-f]{10}/.test(txt), "no event topic and no don't-track topic in the audit log (R2)");
  assert(!txt.includes(ut), "the don't-track topic is in no audit row");
  assertEquals((await fa("alice", "GET", AT)).json.state, "paused", "the act-as write landed on alice's own row");
}, true);

// rwr-ins-api-b fix round 1: the tester's adversarial cases (wt-tst-ins-api-b, test1), adopted into the suite as W14-W21 so three guards the
// W1-W13 cases did not protect stay protected: the hidden-synthesis rule in scopeClaims (MB21), the owner filter on the adjacent document-link
// query (MB22) and the place gate on source topics (MB23, MB24). W14 (third identity against A's whole battery), W15 (hidden synthesis, list
// totals), W16 (topics the caller cannot open read as ids that do not exist), W17 (tracking toggled while reads are in flight), W18 (admin act-as
// over forward-auth), W19 (no identity in the query or a doubled header), W20 (reads write nothing in ANY table), W21 (marker and subjects).
// SKIPPED unless ATTENTION_TEST_BASE and CONTRACT_TEST_DB_HOST are set (W18 also needs PROBE_FA_BASE); lab: contract-test/run-insights-b-tests.ps1.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("ATTENTION_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("ATTENTION_TEST_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const FA = (Deno.env.get("PROBE_FA_BASE") ?? "").replace(/\/+$/, "");
const DOOR = Deno.env.get("PROBE_DOOR") ?? "";
const ignore = !BASE || !HOST;
const pool = !ignore ? new Pool({ hostname: HOST!, port: 5432, database: "openbrain", user: "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "" }, 4, true) : null;
const t = (name: string, fn: () => Promise<void>, fa = false) => Deno.test({ name, ignore: ignore || (fa && !FA), fn, sanitizeOps: false, sanitizeResources: false });
async function sql<T = Record<string, any>>(text: string, args: unknown[] = []): Promise<T[]> {
  const c = await pool!.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const uuid = () => crypto.randomUUID();
const S = () => `insb-g-${rnd()}`; // the runner's subject scan pattern covers insb-[a-g]-<10 hex>
const XA = S(), XT = S(), XT2 = S(), XU1 = S(), XU2 = S(), XV = S();
const MK = `insbmk${rnd()}`;
const IN = "/workbench/contract/attention/insights";
const AT = "/workbench/contract/attention";
const ROUTES = ["warming", "shifted", "inlets", "adjacent"];
const Q: Record<string, string> = { warming: "limit=20", shifted: "limit=20", inlets: "", adjacent: "limit=20" };
const SEEN: string[] = [];

async function raw(base: string, headers: Record<string, string>, method: string, path: string, body?: unknown) {
  const h = { ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (path.includes("/insights/")) SEEN.push(text);
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
}
const call = (who: string, m: string, p: string, b?: unknown) => raw(BASE, { "x-brain-key": KEY, "X-Test-Sub": who }, m, p, b);
const get = (who: string, route: string, q = Q[route]) => call(who, "GET", `${IN}/${route}${q ? "?" + q : ""}`);
const all = async (who: string) => Object.fromEntries(await Promise.all(ROUTES.map(async (r) => [r, (await get(who, r)).json])));
const strip = (j: Record<string, any>) => { const { since: _s, ...rest } = j; return rest; };
const norm = (j: unknown) => JSON.stringify(j).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>").replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "<t>");
async function plant(who: string, topic: string, n: number, agoDays: number) {
  await sql(`INSERT INTO public.attention_events (owner_sub, topic, kind, count, at) VALUES ($1, $2, 'open', $3, now() - ($4 || ' days')::interval)`, [who, topic, n, String(agoDays)]);
}

// ---- fixture ----
const xA = uuid(), xB = uuid(), xJ1 = uuid(), xJ2 = uuid(), xJ3 = uuid(), xJP = uuid(), xJX = uuid(), xH = uuid(), xHS = uuid();
const xY1 = uuid(), xY2 = uuid(), xZ1 = uuid(), xZ2 = uuid(), xZ3 = uuid(), xZ4 = uuid(), xK3 = uuid(), xK4 = uuid();
const xca = uuid(), xcb = uuid(), xpa = uuid(), xpb = uuid(), xhsc = uuid(), xcy1 = uuid(), xcy2 = uuid();
const xdA = uuid();
const PRIVATE_IDS = [xJP, xpa, xpb, xdA, xhsc, xHS];
const src = (id: string) => sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, 'body', 'web_article', 'example.org', '{}')`, [id, `https://example.org/insbx/${id}`, `src ${MK} ${id.slice(0, 8)}`]);
const claim = (id: string, syn: string | null = null) => sql(`INSERT INTO public.claims (id, text, epistemic_tag, created_at, synthesis_id) VALUES ($1, $2, 'sourced', now() - interval '60 days', $3)`, [id, `claim ${MK}`, syn]);
const edge = (c: string, s: string, type: string, ago: string) => sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type, created_at) VALUES ($1, $2, $3, now() - $4::interval)`, [c, s, type, ago]);
const SAME = async (who: string) => { await plant(who, `source:${xA}`, 15, 3); await plant(who, `source:${xB}`, 9, 3); await plant(who, `source:${xY1}`, 6, 3); await plant(who, `source:${xY2}`, 5, 3); };
let ready: Promise<void> | null = null;
const once = () => (ready ??= (async () => {
  for (const s of [xA, xB, xJ1, xJ2, xJ3, xJP, xJX, xH, xHS, xY1, xY2, xZ1, xZ2, xZ3, xZ4, xK3, xK4]) await src(s);
  await sql(`UPDATE public.sources SET retracted_at = now() - interval '60 days', retraction_committed_at = now() - interval '60 days' WHERE id = $1`, [xHS]); // a hidden synthesis
  await sql(`UPDATE public.sources SET retracted_at = now() - interval '3 days', retraction_committed_at = now() - interval '3 days' WHERE id = $1`, [xH]); // hidden 3 days ago
  for (const c of [xca, xcb, xpa, xpb, xcy1, xcy2]) await claim(c);
  await claim(xhsc, xHS);
  const rep = uuid();
  await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES ($1, $2, $3, $4, $5)`, [rep, `insbx-${rep}`, XA, `XA private ${MK}`, `XA private ${MK}`]);
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2), ($1, $3)`, [rep, xpa, xpb]);
  for (const [c, s] of [[xca, xA], [xpa, xA], [xcb, xB], [xpb, xB], [xcy1, xY1], [xhsc, xY1], [xcy2, xY2], [xca, xH], [xcb, xH]]) await edge(c, s, "states", "60 days");
  for (const s of [xJ1, xJ2, xJ3]) { await edge(xca, s, "states", "20 hours"); await edge(xcb, s, "states", "20 hours"); }
  await edge(xpa, xJP, "states", "20 hours"); await edge(xpb, xJP, "states", "20 hours");
  await edge(xca, xJX, "states", "30 days");
  for (const s of [xZ1, xZ2]) { await edge(xhsc, s, "states", "20 hours"); await edge(xcy2, s, "states", "20 hours"); }
  for (const s of [xZ3, xZ4]) { await edge(xcy1, s, "states", "20 hours"); await edge(xcy2, s, "states", "20 hours"); }
  await edge(xhsc, xK3, "contradicts", "3 days"); await edge(xcy1, xK4, "contradicts", "3 days");
  // XA's document links xJX (a source next to xA's footprint): another person's document must not hide it from T
  await sql(`INSERT INTO public.user_document_listings (id, path, title, owner_sub, updated_at, outbound_links) VALUES ($1, $2, $3, $4, now() - interval '1 day', $5::jsonb)`,
    [xdA, `documents/${MK}-${xdA}.md`, `Doc ${MK}`, XA, JSON.stringify([{ kind: "source", id: xJX }, { kind: "claim", id: xpa }])]);
  await sql(`INSERT INTO public.inlet_connections (id, kind, owner_sub) VALUES ($1, 'gmail', $2)`, [`insbx-gm-${rnd()}`, XA]);
  for (const u of [XA, XT, XT2, XU1, XU2, XV]) assertEquals((await call(u, "PUT", `${AT}/state`, { state: "on" })).status, 200);
  await plant(XA, `source:${xA}`, 20, 3); await plant(XA, `source:${xB}`, 10, 3); await plant(XA, `source:${xY1}`, 8, 3); await plant(XA, `source:${xY2}`, 7, 3); await plant(XA, `doc:${xdA}`, 2, 3);
  for (const u of [XT, XT2, XU1, XU2, XV]) await SAME(u);
  // XU1: topics it cannot open (XA's private claim, a hidden synthesis's claim, XA's document, a hidden source, someone's run); XU2: ids that do not exist
  for (const tp of [`claim:${xpa}`, `claim:${xhsc}`, `doc:${xdA}`, `source:${xH}`, `run:${xdA}`]) await plant(XU1, tp, 3, 2);
  for (const tp of [`claim:${uuid()}`, `claim:${uuid()}`, `doc:${uuid()}`, `source:${uuid()}`, `run:${uuid()}`]) await plant(XU2, tp, 3, 2);
})());

const sortIds = (a: string[]) => a.slice().sort();
const pairOf = (j: any, a: string, b: string) => (j.pairs as any[]).find((p) => p.a.topic === `source:${a}` && p.b.topic === `source:${b}`);

t("W14 (X1): a third identity's four answers equal its twin's and never move while A does everything A can (5000 events, saves, flags, a proposal, a document, an inlet, untrack, off/on)", async () => {
  await once();
  const t0 = await all(XT), t20 = await all(XT2);
  for (const r of ROUTES) assertEquals(norm(strip(t0[r])), norm(strip(t20[r])), `twin equal before: ${r}`);
  // expected values for the third identity (traced to the fixture)
  assertEquals(t0.warming.pairs.length, 2, JSON.stringify(t0.warming));
  const ab = pairOf(t0.warming, xA, xB), yy = pairOf(t0.warming, xY1, xY2);
  assertEquals([ab.new_sources, ab.prior_sources, ab.opened_by_you, ab.saved_by_you, sortIds(ab.source_ids)], [3, 0, 0, 0, sortIds([xJ1, xJ2, xJ3])], "no xJP: it rests on XA's private claims");
  assertEquals([yy.new_sources, sortIds(yy.source_ids)], [2, sortIds([xZ3, xZ4])], "xZ1/xZ2 join through a hidden synthesis's claim: not a join");
  const sh = (topic: string) => (t0.shifted.topics as any[]).find((x) => x.topic === `source:${topic}`);
  assertEquals([t0.shifted.total, t0.shifted.topics.length, t0.shifted.unmapped], [3, 3, 0]);
  assertEquals([sh(xA).removed_sources, sh(xA).total, sh(xB).removed_sources, sh(xB).total, sh(xY1).overturned_claims, sh(xY1).total], [1, 1, 1, 1, 1, 1], "xH hidden 3 days ago is behind xA and xB; xcy1 contradicted by xK4; xhsc (hidden synthesis) not counted");
  assertEquals(sh(xY2), undefined);
  const adj = Object.fromEntries((t0.adjacent.suggestions as any[]).map((s) => [s.place.id, (s.interests as string[]).slice().sort()]));
  assertEquals(sortIds(Object.keys(adj)), sortIds([xJ1, xJ2, xJ3, xJX, xZ1, xZ2, xZ3, xZ4]), "XA's document linking xJX does not hide it from T; no xJP; no hidden xH");
  assertEquals(adj[xZ1], [`source:${xY2}`], "xZ1 is next to Y2 only (its Y1 side is a hidden synthesis's claim)");
  assertEquals(t0.adjacent.considered, 4);
  assertEquals([t0.inlets.inlets, t0.inlets.without_inlet, (t0.inlets.interests as any[]).length], [[], 0, 4]);
  for (const r of ROUTES) for (const id of PRIVATE_IDS) assert(!JSON.stringify(t0[r]).includes(id), `${r}: no private/hidden id ${id.slice(0, 8)} nested anywhere`);
  // XA's battery
  await sql(`INSERT INTO public.attention_events (owner_sub, topic, kind, count, at) SELECT $1, $2, 'open', 1, now() - interval '1 day' FROM generate_series(1, 5000)`, [XA, `source:${xJ1}`]);
  await plant(XA, `source:${xZ1}`, 1440, 1); await plant(XA, `source:${xJX}`, 50, 1);
  await sql(`INSERT INTO public.saved_items (owner_sub, item_kind, item_id, kind) VALUES ($1, 'source', $2::uuid, 'favourite'), ($1, 'source', $3::uuid, 'reading') ON CONFLICT DO NOTHING`, [XA, xJ2, xZ3]);
  await sql(`INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, note, from_kind, from_ref, state, created_at) VALUES ($1::text, $1::text, 'claim', $2::uuid, 'wrong_claim', $4::text, 'source', $3::text, 'open', now()), ($1::text, $1::text, 'source', $3::uuid, 'wrong_claim', $4::text, 'source', $3::text, 'open', now())`, [XA, xcb, xA, `note ${MK}`]);
  await sql(`INSERT INTO public.cleanup_suggestions (owner_sub, kind, key, state, subjects, preview) VALUES ($1, 'below_the_bar', $2, 'open', $3::jsonb, $4::jsonb)`, [XA, `insbx-${rnd()}`, JSON.stringify([{ kind: "source", id: xB }]), JSON.stringify({ title: MK })]);
  await sql(`INSERT INTO public.user_document_listings (id, path, title, owner_sub, updated_at, outbound_links) VALUES ($1, $2, $3, $4, now(), $5::jsonb)`, [uuid(), `documents/${MK}-2.md`, `Doc ${MK}`, XA, JSON.stringify([{ kind: "source", id: xZ4 }, { kind: "claim", id: xcb }])]);
  await sql(`INSERT INTO public.inlet_connections (id, kind, owner_sub) VALUES ($1, 'vault', $2)`, [`insbx-vt-${rnd()}`, XA]);
  assertEquals((await call(XA, "PUT", `${AT}/untracked`, { topic: `source:${xY1}` })).status, 200);
  await call(XA, "PUT", `${AT}/state`, { state: "off" }); await call(XA, "PUT", `${AT}/state`, { state: "on" });
  const t1 = await all(XT), t21 = await all(XT2);
  for (const r of ROUTES) {
    assertEquals(strip(t1[r]), strip(t0[r]), `T's ${r} does not move when XA acts`);
    assertEquals(norm(strip(t21[r])), norm(strip(t1[r])), `twin equal after: ${r}`);
  }
  // and XA's own answer does see XA's private join (the control: the fixture is live)
  const xa = await get(XA, "warming");
  assertEquals(sortIds(pairOf(xa.json, xA, xB).source_ids), sortIds([xJ1, xJ2, xJ3, xJP]));
});

t("W15 (X2/X3): XA's own view: list totals equal list lengths; no hidden synthesis claim counts; the hidden source is a removal, not a join", async () => {
  await once();
  const a = await all(XA);
  assertEquals(a.shifted.total, a.shifted.topics.length, "total = listed topics (limit 20)");
  const y1 = (a.shifted.topics as any[]).find((x) => x.topic === `source:${xY1}`);
  assertEquals(y1, undefined, "XA untracked source:xY1 in X1: it is no longer an interest anywhere");
  for (const r of ROUTES) assert(!JSON.stringify(a[r]).includes(`source:${xY1}`), `${r}: an untracked topic is nowhere in the caller's own answer`);
  for (const r of ROUTES) for (const id of [xhsc, xHS]) assert(!JSON.stringify(a[r]).includes(id), `${r}: no hidden synthesis id`);
  const warmIds = (a.warming.pairs as any[]).flatMap((p) => p.source_ids as string[]);
  assert(!warmIds.includes(xH), "a hidden source never joins");
});

t("W16 (X4): topics the caller cannot open (another's private claim and document, a hidden synthesis's claim, a hidden source, another's id as a run) read exactly as ids that do not exist, on all four routes", async () => {
  await once();
  for (const r of ROUTES) {
    const [u1, u2] = await Promise.all([get(XU1, r), get(XU2, r)]);
    assertEquals([u1.status, u2.status], [200, 200], r);
    assertEquals(norm(strip(u1.json)), norm(strip(u2.json)), `${r}: foreign == missing`);
    // the inlets route lists the caller's OWN top interests by topic string (what the caller planted); the other three must not name them
    if (r !== "inlets") for (const id of PRIVATE_IDS.concat([xH])) assert(!u1.text.includes(id), `${r}: ${id.slice(0, 8)} not echoed`);
  }
  const s1 = (await get(XU1, "shifted")).json, s2 = (await get(XU2, "shifted")).json;
  assertEquals([s1.unmapped, s2.unmapped], [s2.unmapped, s1.unmapped]);
  assert(s1.unmapped >= 4, `unmapped ${s1.unmapped}`);
  const t0 = await all(XT), u = await all(XU1);
  assertEquals(norm(strip(u.warming)), norm(strip(t0.warming)), "the foreign topics add no pair");
  assertEquals(norm(u.adjacent.suggestions), norm(t0.adjacent.suggestions), "nor a suggestion");
});

t("W17 (X5): tracking toggled while reads are in flight: every answer is either the full ON answer or the empty paused/off answer; untrack removes the topic; re-track restores", async () => {
  await once();
  const base = await all(XV);
  const bad: string[] = [];
  for (let round = 0; round < 6; round++) {
    const reads = ROUTES.flatMap((r) => [get(XV, r), get(XV, r)]);
    const flip = call(XV, "PUT", `${AT}/state`, { state: round % 3 === 2 ? "off" : round % 2 ? "on" : "paused" });
    const got = await Promise.all(reads);
    await flip;
    got.forEach((g, i) => {
      const r = ROUTES[Math.floor(i / 2)];
      if (g.status !== 200) { bad.push(`${r} ${g.status}`); return; }
      if (g.json.learning === false) {
        if (!["paused", "off"].includes(g.json.state)) bad.push(`${r} learning false with state ${g.json.state}`);
        if (/source:|doc:|claim:|vault|gmail/.test(g.text)) bad.push(`${r} paused/off answer carries a topic or inlet`);
      } else if (g.json.state !== "on" || JSON.stringify(strip(g.json)) !== JSON.stringify(strip(base[r]))) bad.push(`${r} on-answer differs or state ${g.json.state}`);
    });
  }
  assertEquals(bad, []);
  await call(XV, "PUT", `${AT}/state`, { state: "paused" });
  for (const r of ROUTES) { const g = await get(XV, r); assertEquals([g.json.state, g.json.learning], ["paused", false]); assert(!/source:/.test(g.text)); }
  await call(XV, "PUT", `${AT}/state`, { state: "on" });
  const back = await all(XV);
  for (const r of ROUTES) assertEquals(strip(back[r]), strip(base[r]), `on again: ${r}`);
  // untrack xB: gone from every route (even as a pair partner or an adjacent's interest)
  assertEquals((await call(XV, "PUT", `${AT}/untracked`, { topic: `source:${xB}` })).status, 200);
  const u = await all(XV);
  for (const r of ROUTES) assert(!JSON.stringify(u[r]).includes(`source:${xB}`), `${r}: untracked topic absent`);
  assertEquals((await call(XV, "DELETE", `${AT}/untracked`, { topic: `source:${xB}` })).status, 200);
  const again = await all(XV);
  for (const r of ROUTES) assertEquals(strip(again[r]), strip(base[r]), `re-tracked: ${r}`);
});

// ---- admin / act-as over the forward-auth workbench ----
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
const fa = async (login: string, m: string, p: string, b?: unknown, extra: Record<string, string> = {}) => raw(FA, { "x-brain-key": DOOR, "x-authentik-jwt": await token(login), ...extra }, m, p, b);
const faAll = async (login: string, extra: Record<string, string> = {}) => Object.fromEntries(await Promise.all(ROUTES.map(async (r) => [r, await fa(login, "GET", `${IN}/${r}?${Q[r]}`, undefined, extra)])));

t("W18 (X6): admin act-as: the admin's own answer holds none of alice's; acting as alice gives alice's answer exactly, each read audited as actor admin / subject alice; bob and a forged header get their own", async () => {
  await once();
  const alice = subOf("alice"), admin = subOf("admin"), bob = subOf("bob");
  assertEquals((await fa("alice", "PUT", `${AT}/state`, { state: "on" })).status, 200);
  assertEquals((await fa("alice", "POST", `${AT}/history/clear`, { confirm: "clear history" })).status, 200); // a fresh slate (earlier suites and runs used alice)
  await SAME(alice);
  const own = await faAll("alice");
  const t0 = await all(XT);
  for (const r of ROUTES) {
    assertEquals(own[r].status, 200, `${r}: ${own[r].text.slice(0, 200)}`);
    assertEquals(norm(strip(own[r].json)), norm(strip(t0[r])), `alice (same events as T) answers as T: ${r}`);
  }
  const ad = await faAll("admin");
  for (const r of ROUTES) {
    assertEquals([ad[r].status, ad[r].json.learning], [200, false], r);
    assert(!/source:/.test(ad[r].text) && !ad[r].text.includes(alice), `${r}: admin's own answer holds nothing of alice's`);
  }
  const reason = `tester insights act-as ${rnd()}`;
  const go = await fa("admin", "POST", "/workbench/auth/impersonate", { sub: alice, reason });
  assertEquals(go.status, 200, go.text);
  try {
    const as = await faAll("admin");
    for (const r of ROUTES) assertEquals(norm(strip(as[r].json)), norm(strip(own[r].json)), `act-as alice: ${r}`);
    // a forged identity header beside the admin token changes nothing
    const forged = await faAll("admin", { "X-Test-Sub": bob, "x-authentik-uid": bob });
    for (const r of ROUTES) assertEquals(norm(strip(forged[r].json)), norm(strip(own[r].json)), `forged header ignored while acting: ${r}`);
  } finally {
    assertEquals((await fa("admin", "POST", "/workbench/auth/impersonate/end", {})).status, 200);
  }
  const ref = (await sql<{ s: string }>(`SELECT session_ref AS s FROM public.admin_audit WHERE action = 'impersonate.start' AND reason = $1`, [reason]))[0]?.s;
  const aud = await sql<{ route: string; actor_sub: string; subject_sub: string }>(`SELECT route, actor_sub, subject_sub FROM public.admin_audit WHERE action = 'request' AND session_ref = $1 AND route LIKE '%/insights/%'`, [ref]);
  assertEquals(aud.length, 8, JSON.stringify(aud));
  assert(aud.every((x) => x.actor_sub === admin && x.subject_sub === alice));
  const audTxt = JSON.stringify(await sql(`SELECT * FROM public.admin_audit WHERE session_ref = $1`, [ref]), (_k, v) => typeof v === "bigint" ? String(v) : v);
  assert(!audTxt.includes(xA) && !audTxt.includes(MK), "no topic id or marker in the audit rows");
  const after = await faAll("admin");
  for (const r of ROUTES) assertEquals(after[r].json.learning, false, `impersonation ended: ${r}`);
  const b = await faAll("bob", { "X-Test-Sub": alice });
  for (const r of ROUTES) assert(!/source:/.test(b[r].text) && !b[r].text.includes(alice), `bob with a forged alice header: ${r}`);
}, true);

t("W19 (X7): no identity rides in the query or a doubled header; bad parameters echo nothing", async () => {
  await once();
  const t0 = await all(XT);
  for (const r of ROUTES) {
    const g = await get(XT, r, `${Q[r] ? Q[r] + "&" : ""}sub=${XA}&owner_sub=${XA}&user=${XA}&as=${XA}`);
    assert(g.status === 200 || g.status === 400, `${r} ${g.status}`);
    if (g.status === 200) assertEquals(strip(g.json), strip(t0[r]), `${r}: query identity ignored`);
    assert(!g.text.includes(XA) && !g.text.includes(xJP));
    const d = await raw(BASE, { "x-brain-key": KEY, "X-Test-Sub": `${XT}, ${XA}` }, "GET", `${IN}/${r}`);
    assert(d.status < 500 && !d.text.includes(xJP) && !d.text.includes(XA), `${r}: doubled header ${d.status}`);
    for (const q of ["limit=-5", "limit=999999", `days=${xJP}`, `weeks=${xJP}`, "days=1e1", "days=%00"]) {
      const e = await get(XT, r, q);
      assert(e.status < 500, `${r} ${q}: ${e.status}`);
      assert(!e.text.includes(xJP) && !e.text.includes(XT), `${r} ${q}: no echo`);
    }
  }
});

t("W20 (X8): reads write nothing in ANY public table (all base tables counted; tables a background writer touches between two idle snapshots are named and set aside)", async () => {
  await once();
  const snap = async () => {
    const tabs = await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`);
    const out: Record<string, number> = {};
    for (const { t: tn } of tabs) out[tn] = Number((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public."${tn}"`))[0].n);
    return out;
  };
  const a = await snap();
  await new Promise((r) => setTimeout(r, 1500));
  const b = await snap();
  const churn = Object.keys(b).filter((k) => a[k] !== b[k]);
  for (const who of [XT, XA, XU1, XV]) await all(who);
  const c = await snap();
  const moved = Object.keys(c).filter((k) => !churn.includes(k) && c[k] !== b[k]);
  console.log(`tables: ${Object.keys(c).length}; background churn set aside: [${churn.join(", ")}]`);
  assertEquals(moved, [], "no table changed across 16 reads");
});

t("W21 (X9): no response of this file holds the marker, a subject, or any forward-auth subject", async () => {
  await once();
  const subs = [XA, XT, XT2, XU1, XU2, XV, ...USERS.map((u) => u.sub)];
  for (const body of SEEN) {
    assert(!body.includes(MK), "marker");
    for (const s of subs) assert(!body.includes(s), "subject");
  }
  assert(SEEN.length > 100, `${SEEN.length} insights responses scanned`);
});

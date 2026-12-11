// deno test src/contracts/insights_b_integration_test.ts - Library > Insights, second half (rwr-ins-api-b): edges warming up, what shifted,
// inlets vs interests, next to your interests, over a REAL workbench and database, as TWO identities (A, B) and the controls (C paused, D never
// asked, E no inlet, F = B with ids that do not exist). SKIPPED unless ATTENTION_TEST_BASE and CONTRACT_TEST_DB_HOST are set. The lab is
// contract-test/run-insights-b-tests.ps1 (the initdb chain, fixtures.sql, the :wt workbench with WORKSPACE_IDENTITY_HEADER=X-Test-Sub).
// W1..W12 name the cases of test-plans/rwr-ins-api-b.md. Library rows and event times are planted by SQL (the API cannot back-date).
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";

const BASE = (Deno.env.get("ATTENTION_TEST_BASE") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("ATTENTION_TEST_KEY") ?? "";
const SVC = Deno.env.get("PROBE_SVC_KEY") ?? "";
const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const SUB_HEADER = Deno.env.get("ATTENTION_TEST_SUB_HEADER") ?? "X-Test-Sub";
const ignore = !BASE || !HOST;
const pool = !ignore
  ? new Pool({
    hostname: HOST!, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 3, true)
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
const uuid = () => crypto.randomUUID();
const A = `insb-a-${rnd()}`, B = `insb-b-${rnd()}`, C = `insb-c-${rnd()}`, D = `insb-d-${rnd()}`, E = `insb-e-${rnd()}`, F = `insb-f-${rnd()}`, G = `insb-g-${rnd()}`, J1 = `insb-g-${rnd()}`, J2 = `insb-g-${rnd()}`;
const MK = `insbmk${rnd()}`; // the planted marker: claim texts, source titles, flag notes, document titles, cleanup previews
const IN = "/workbench/contract/attention/insights";
const AT = "/workbench/contract/attention";
const ROUTES = ["warming", "shifted", "inlets", "adjacent"];
const SEEN: string[] = []; // every response body, for the marker case

async function call(who: string | null, method: string, path: string, body?: unknown, key = KEY) {
  const headers: Record<string, string> = { "x-brain-key": key };
  if (who) headers[SUB_HEADER] = who;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  SEEN.push(text);
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: r.status, json, text };
}
const get = (who: string, route: string, q = "") => call(who, "GET", `${IN}/${route}${q ? "?" + q : ""}`);
const dayOf = (ago: number) => new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 - ago * 86_400_000).toISOString().slice(0, 10);
async function plant(who: string, topic: string, kind: string, count: number, agoDays: number) {
  await sql(`INSERT INTO public.attention_events (owner_sub, topic, kind, count, at) VALUES ($1, $2, $3, $4, ($5::date)::timestamp AT TIME ZONE 'UTC')`, [who, topic, kind, count, dayOf(agoDays)]);
}

// ---- the library fixture (shared rows, planted once) ----
const sA = uuid(), sB = uuid(), sDoc = uuid(), K = uuid(), K2 = uuid(), R = uuid(), H = uuid();
const N1 = uuid(), N2 = uuid(), N3 = uuid(), N5 = uuid(), N6 = uuid(), M1 = uuid(), P1 = uuid();
const cA1 = uuid(), cA2 = uuid(), cB1 = uuid(), cShared = uuid(), cDoc = uuid(), pA1 = uuid(), pB1 = uuid();
const docA = uuid(), dA1 = uuid(), dA2 = uuid(), dA3 = uuid(), dA4 = uuid(), dAold = uuid(), dB1 = uuid(), dC1 = uuid(), dE1 = uuid(), dF1 = uuid();
const ghostDoc = uuid(), ghostClaim = uuid();
const plantSource = (id: string) => sql(`INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ($1, $2, $3, 'body', 'web_article', 'example.org', '{}')`, [id, `https://example.org/insb/${id}`, `src ${MK} ${id.slice(0, 8)}`]);
const claim = (id: string, text: string, ago = "60 days") => sql(`INSERT INTO public.claims (id, text, epistemic_tag, created_at) VALUES ($1, $2, 'sourced', now() - $3::interval)`, [id, `${text} ${MK}`, ago]);
const edge = (c: string, s: string, type: string, ago: string) => sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type, created_at) VALUES ($1, $2, $3, now() - $4::interval)`, [c, s, type, ago]);
const doc = (id: string, owner: string, ago: string, links = "[]") => sql(`INSERT INTO public.user_document_listings (id, path, title, owner_sub, updated_at, outbound_links) VALUES ($1, $2, $3, $4, now() - $5::interval, $6::jsonb)`, [id, `documents/${MK}-${id}.md`, `Doc ${MK}`, owner, ago, links]);

let ready: Promise<void> | null = null;
const once = () => (ready ??= (async () => {
  for (const s of [A, B, C, F, E]) await call(s, "PUT", `${AT}/state`, { state: "on" });
  await sql(`DELETE FROM public.attention_events WHERE owner_sub = ANY($1::text[])`, [[A, B, C, D, E, F, G]]);
  for (const s of [sA, sB, sDoc, K, K2, R, H, N1, N2, N3, N5, N6, M1, P1]) await plantSource(s);
  await sql(`UPDATE public.sources SET retracted_at = now() - interval '60 days', retraction_committed_at = now() - interval '60 days' WHERE id = $1`, [H]); // hidden long ago (outside every window)
  await sql(`UPDATE public.sources SET retracted_at = now() - interval '5 days', retraction_committed_at = now() - interval '5 days' WHERE id = $1`, [R]); // removed 5 days ago
  for (const [id, text] of [[cA1, "cA1"], [cA2, "cA2"], [cB1, "cB1"], [cShared, "shared"], [cDoc, "cDoc"], [pA1, "pA1 private"], [pB1, "pB1 private"]]) await claim(id, text);
  // A's private report: pA1 and pB1 are private-only claims of A's
  const rep = uuid();
  await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES ($1, $2, $3, $4, $5)`, [rep, `insb-${rep}`, A, `A private ${MK}`, `A private text ${MK}`]);
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2), ($1, $3)`, [rep, pA1, pB1]);
  // the anchors' footprints (old edges): A's topic source:sA = {cA1, cShared, pA1, cA2}; source:sB = {cB1, cShared, pB1}; the document links cDoc and sDoc
  for (const [c, s] of [[cA1, sA], [cShared, sA], [pA1, sA], [cA2, sA], [cB1, sB], [cShared, sB], [pB1, sB], [cDoc, sDoc]]) await edge(c, s, "states", "60 days");
  // new sources joining BOTH footprints in the last day (20 hours ago): N1 N2 N3 (public claims), N5 (A's two private claims), H (hidden: out), K (a contradiction: not a join)
  for (const s of [N1, N2, N3, H]) { await edge(cA1, s, "states", "20 hours"); await edge(cB1, s, "states", "20 hours"); }
  await edge(pA1, N5, "states", "20 hours"); await edge(pB1, N5, "states", "20 hours");
  await edge(cShared, M1, "corroborates", "20 hours"); // only the claim the two topics share: connects nothing
  await edge(cA1, N6, "states", "30 days"); await edge(cB1, N6, "states", "20 hours"); // only one side is new
  await edge(cA1, P1, "states", "10 days"); await edge(cB1, P1, "states", "10 days"); // the window before (days = 7)
  await edge(cB1, R, "states", "60 days");
  // what shifted: K contradicts cA1 3 days ago; K2 contradicts cDoc; A's private claim pA1 contradicts cA2 (an edge from a claim only A may see); sA has a version 2
  await edge(cA1, K, "contradicts", "3 days"); await edge(cDoc, K2, "contradicts", "3 days");
  await sql(`INSERT INTO public.claim_sources (claim_id, parent_claim_id, edge_type, created_at) VALUES ($1, $2, 'contradicts', now() - interval '3 days')`, [cA2, pA1]);
  await sql(`INSERT INTO public.source_revisions (source_id, revision, content, title, edited_at) VALUES ($1, 2, 'v2', 'v2', now() - interval '2 days')`, [sA]);
  // per-person rows: flags (A on cA1 open, on cA2 withdrawn, on sA 40 days ago; B on cB1), a below-the-bar proposal for A on sA, saved items
  const flag = (who: string, kind: string, item: string, state: string, ago: string) => sql(`INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, note, from_kind, from_ref, state, created_at) VALUES ($1, $1, $2, $3, 'wrong_claim', $5, 'source', $4, $6, now() - $7::interval)`, [who, kind, item, sA, `note ${MK}`, state, ago]);
  await flag(A, "claim", cA1, "open", "1 hour"); await flag(A, "claim", cA2, "withdrawn", "1 hour"); await flag(A, "source", sA, "open", "40 days"); await flag(B, "claim", cB1, "open", "1 hour"); await flag(F, "claim", cB1, "open", "1 hour");
  await sql(`INSERT INTO public.cleanup_suggestions (owner_sub, kind, key, state, subjects, preview) VALUES ($1, 'below_the_bar', $2, 'open', $3::jsonb, $4::jsonb)`, [A, `insb-${rnd()}`, JSON.stringify([{ kind: "source", id: sA }]), JSON.stringify({ title: MK })]);
  await sql(`INSERT INTO public.saved_items (owner_sub, item_kind, item_id, kind) VALUES ($1, 'source', $2, 'reading'), ($3, 'source', $4, 'reading')`, [A, N3, B, M1]);
  // documents (A's five items in 8 weeks: docA dA1 dA2 dA3 dA4; one older), (B's one), C's, E's
  await doc(docA, A, "1 day", JSON.stringify([{ kind: "claim", id: cDoc }, { kind: "source", id: sDoc }]));
  await doc(dA1, A, "10 days"); await doc(dA2, A, "20 days"); await doc(dA3, A, "30 days"); await doc(dA4, A, "5 days"); await doc(dAold, A, "100 days");
  await doc(dB1, B, "3 days"); await doc(dC1, C, "3 days"); await doc(dE1, E, "3 days"); await doc(dF1, F, "3 days");
  await sql(`INSERT INTO public.inlet_connections (id, kind, owner_sub) VALUES ($1, 'gmail', $2), ($3, 'vault', $2), ($4, 'vault', $5), ($6, 'vault', $7), ($8, 'vault', $9)`,
    [`insb-gm-${rnd()}`, A, `insb-vt-${rnd()}`, `insb-vtb-${rnd()}`, B, `insb-vtc-${rnd()}`, C, `insb-vtf-${rnd()}`, F]);
  // ---- A's events ----
  await plant(A, `source:${sA}`, "open", 20, 3); await plant(A, `source:${sB}`, "open", 10, 3); await plant(A, `doc:${docA}`, "open", 5, 5);
  await plant(A, `source:${N1}`, "open", 2, 2); await plant(A, `source:${N2}`, "open", 1, 2);
  await plant(A, `doc:${dA1}`, "open", 1, 9); await plant(A, `doc:${dA2}`, "open", 1, 15);
  await call(A, "PUT", `${AT}/untracked`, { topic: `source:${N2}` }); await call(A, "PUT", `${AT}/untracked`, { topic: `doc:${dA2}` });
  // ---- B's events (B opens A's document, A's fourth document, and plants ids B cannot open) ----
  await plant(B, `source:${sA}`, "open", 15, 3); await plant(B, `source:${sB}`, "open", 8, 3);
  await plant(B, `source:${N1}`, "open", 1, 2); await plant(B, `source:${N6}`, "open", 1, 2);
  await plant(B, `doc:${docA}`, "open", 4, 3); await plant(B, `claim:${pA1}`, "open", 3, 3); await plant(B, `doc:${dA4}`, "open", 1, 3);
  // ---- F: B's twin with ids that do not exist ----
  await sql(`INSERT INTO public.saved_items (owner_sub, item_kind, item_id, kind) VALUES ($1, 'source', $2, 'reading')`, [F, M1]);
  await plant(F, `source:${sA}`, "open", 15, 3); await plant(F, `source:${sB}`, "open", 8, 3);
  await plant(F, `source:${N1}`, "open", 1, 2); await plant(F, `source:${N6}`, "open", 1, 2);
  await plant(F, `doc:${ghostDoc}`, "open", 4, 3); await plant(F, `claim:${ghostClaim}`, "open", 3, 3); await plant(F, `doc:${uuid()}`, "open", 1, 3);
  // ---- C: events, a document and a vault, then paused; E: an interest in a document and no inlet at all; G: events, then off ----
  await plant(C, `source:${sA}`, "open", 30, 2); await plant(C, `doc:${dC1}`, "open", 4, 2);
  await call(C, "PUT", `${AT}/state`, { state: "paused" });
  await plant(E, `doc:${dE1}`, "open", 7, 2);
  await call(G, "PUT", `${AT}/state`, { state: "on" }); await plant(G, `source:${sA}`, "open", 9, 2); await plant(G, `source:${sB}`, "open", 9, 2);
  await call(G, "PUT", `${AT}/state`, { state: "off" });
  // ---- J1 / J2: the rules of a pair. J1: cooling (2 now, 3 before), too few (1), J2: only one of two outside the top eight is not enough ----
  const anchor = async (n: string) => { const sid = uuid(), cid = uuid(); await plantSource(sid); await claim(cid, n); await edge(cid, sid, "states", "60 days"); return { sid, cid }; };
  const joiner = async (cs: string[], ago: string) => { const sid = uuid(); await plantSource(sid); for (const c of cs) await edge(c, sid, "states", ago); };
  const [aC, aD, aE, aF, aI, aG, aH] = [await anchor("C"), await anchor("D"), await anchor("E"), await anchor("F"), await anchor("I"), await anchor("G"), await anchor("H")];
  for (let i = 0; i < 2; i++) await joiner([aC.cid, aD.cid], "20 hours");
  for (let i = 0; i < 3; i++) await joiner([aC.cid, aD.cid], "10 days");
  await joiner([aE.cid, aF.cid], "20 hours");
  for (let i = 0; i < 3; i++) await joiner([aG.cid, aH.cid], "20 hours");
  for (let i = 0; i < 2; i++) await joiner([aI.cid, aG.cid], "20 hours");
  for (const u of [J1, J2]) await call(u, "PUT", `${AT}/state`, { state: "on" });
  for (const [n, x] of [[40, aC], [30, aD], [20, aE], [10, aF]] as const) await plant(J1, `source:${x.sid}`, "open", n, 3);
  for (let i = 0; i < 7; i++) await plant(J2, `scope:insb-d${i}`, "open", 100, 3);
  for (const [n, x] of [[50, aI], [40, aG], [30, aH]] as const) await plant(J2, `source:${x.sid}`, "open", n, 3);
  J_TOPICS.i = aI.sid; J_TOPICS.g = aG.sid; J_TOPICS.h = aH.sid;
})());
const J_TOPICS: Record<string, string> = {};

const idsOf = (p: any) => (p.source_ids as string[]).slice().sort();
const norm = (j: unknown) => JSON.stringify(j).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>").replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "<t>");

t("W1: edges warming up (A): the pair, the count of sources that joined both footprints, the prior count, and the caller's own opened and saved; every figure traces to rows", async () => {
  await once();
  const r = await get(A, "warming");
  assertEquals(r.status, 200);
  assertEquals([r.json.state, r.json.learning, r.json.days], ["on", true, 7]);
  assertEquals(r.json.pairs.length, 1, "one pair: sA with sB");
  const p = r.json.pairs[0];
  assertEquals([p.a.topic, p.a.rank, p.b.topic, p.b.rank], [`source:${sA}`, 1, `source:${sB}`, 2]);
  assertEquals(idsOf(p), [N1, N2, N3, N5].sort(), "N1 N2 N3 and A's own private-claim join N5; not M1 (the shared claim), N6 (one side old), H (hidden), K (a contradiction)");
  assertEquals([p.new_sources, p.prior_sources], [4, 1]);
  assertEquals([p.opened_by_you, p.saved_by_you], [1, 1], "A opened N1 (N2 is on A's don't-track list) and saved N3");
  // traces to rows: each listed source has a states/corroborates edge to a claim of each footprint inside the window
  for (const s of p.source_ids) {
    const rows = await sql<{ n: number }>(`SELECT count(DISTINCT cs.claim_id)::int AS n FROM public.claim_sources cs WHERE cs.source_id = $1 AND cs.edge_type IN ('states','corroborates') AND cs.created_at > now() - interval '7 days'`, [s]);
    assert(rows[0].n >= 2, `${s} has edges onto two claims in the window`);
  }
  const back = await sql<{ n: number }>(`SELECT count(DISTINCT source_id)::int AS n FROM public.claim_sources WHERE edge_type = 'states' AND created_at > now() - interval '14 days' AND created_at <= now() - interval '7 days'`);
  assertEquals(back[0].n >= 1, true);
});

t("W2: edges warming up (B): another person's private claim never raises a count; opened and saved are B's own; A's events changing leaves B's answer as it was", async () => {
  await once();
  const r = await get(B, "warming");
  assertEquals(r.json.pairs.length, 1, "list total");
  const p = r.json.pairs[0];
  assertEquals(idsOf(p), [N1, N2, N3].sort(), "no N5: it rests on A's private claims, which B cannot see");
  assertEquals([p.new_sources, p.prior_sources, p.opened_by_you, p.saved_by_you], [3, 1, 1, 0], "B opened N1 and saved nothing here (B saved M1, which is no join)");
  assert(!JSON.stringify(r.json).includes(N5), "A's private join is nowhere in B's answer, nested fields included");
  // A acts more: opens, saves, a new interest. B's answers (all four) do not move.
  const same = (j: Record<string, any>) => { const { since: _s, ...rest } = j; return rest; }; // `since` is the request's own clock
  const before = await Promise.all(ROUTES.map((x) => get(B, x, x === "shifted" ? "limit=20" : "")));
  try {
    await plant(A, `source:${N3}`, "open", 40, 1); await plant(A, `source:${sB}`, "open", 99, 1);
    await sql(`INSERT INTO public.saved_items (owner_sub, item_kind, item_id, kind) VALUES ($1, 'source', $2, 'favourite') ON CONFLICT DO NOTHING`, [A, M1]);
    const after = await Promise.all(ROUTES.map((x) => get(B, x, x === "shifted" ? "limit=20" : "")));
    for (let i = 0; i < ROUTES.length; i++) assertEquals(same(after[i].json), same(before[i].json), `B's ${ROUTES[i]} does not change when A's events change`);
  } finally {
    await sql(`DELETE FROM public.attention_events WHERE owner_sub = $1 AND (topic = $2 OR (topic = $3 AND count = 99))`, [A, `source:${N3}`, `source:${sB}`]);
    await sql(`DELETE FROM public.saved_items WHERE owner_sub = $1 AND kind = 'favourite'`, [A]);
  }
});

t("W3: the window re-judges the pair; a bad window is a 400; the limit bounds the list", async () => {
  await once();
  const one = await get(A, "warming", "days=1");
  assertEquals([one.status, one.json.days], [200, 1]);
  assertEquals([one.json.pairs[0].new_sources, one.json.pairs[0].prior_sources, one.json.pairs[0].opened_by_you], [4, 0, 0], "the opens were two days ago, before a one-day window");
  const wide = await get(A, "warming", "days=14");
  assertEquals([wide.json.pairs[0].new_sources, wide.json.pairs[0].prior_sources], [5, 0], "P1 (ten days old) joins the wider window");
  assertEquals(idsOf(wide.json.pairs[0]).includes(P1), true);
  for (const bad of ["days=0", "days=29", "days=x", "days=-1", "days=1.5", "days=7;"]) assertEquals((await get(A, "warming", bad)).status, 400, bad);
  assertEquals((await get(A, "warming", "limit=1")).json.pairs.length, 1);
  assertEquals((await get(A, "warming", "limit=zz")).status, 400);
});

t("W4: what shifted (A): counts per top interest from contradictions, versions, removals, A's own flags and proposals; traced to rows; B's differ where A's private rows were", async () => {
  await once();
  const r = await get(A, "shifted", "limit=20");
  assertEquals([r.status, r.json.days, r.json.shift_states], [200, 30, { available: false, reason: "not_built" }]);
  const row = (j: any, topic: string) => (j.topics as any[]).find((x) => x.topic === topic);
  const a1 = row(r.json, `source:${sA}`), a2 = row(r.json, `source:${sB}`), a3 = row(r.json, `doc:${docA}`);
  assertEquals([a1.overturned_claims, a1.updated_sources, a1.removed_sources, a1.flagged_by_you, a1.below_the_bar, a1.total], [2, 1, 0, 1, 1, 5], "cA1 by K and cA2 by A's private claim; v2 of sA; A's flag on cA1 (the withdrawn and the 40-day-old ones are out); the proposal");
  assertEquals([a2.overturned_claims, a2.updated_sources, a2.removed_sources, a2.flagged_by_you, a2.below_the_bar, a2.total], [0, 1, 1, 0, 1, 3], "sA is behind cShared, so its new version and A's proposal on it count here too; R was removed 5 days ago; H 60 days ago is out of the window; B's flag on cB1 is not A's");
  assertEquals([a3.overturned_claims, a3.total], [1, 1], "the document's cDoc, by K2");
  assertEquals(r.json.total, (r.json.topics as any[]).length, "total = the topics that shifted");
  // spot-check against rows
  const oc = await sql<{ n: number }>(`SELECT count(DISTINCT claim_id)::int AS n FROM public.claim_sources WHERE edge_type = 'contradicts' AND created_at > now() - interval '30 days' AND claim_id = ANY($1::uuid[])`, [[cA1, cA2, cShared, pA1]]);
  assertEquals(oc[0].n, a1.overturned_claims, "overturned recomputed from the rows");
  const rm = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.sources WHERE id = ANY($1::uuid[]) AND retraction_committed_at > now() - interval '30 days'`, [[R, H]]);
  assertEquals(rm[0].n, a2.removed_sources);
  // the limit, the window
  assertEquals(((await get(A, "shifted", "limit=1")).json.topics as any[]).length, 1);
  const d1 = await get(A, "shifted", "days=1&limit=20");
  const d1a = row(d1.json, `source:${sA}`);
  assertEquals([d1a.overturned_claims, d1a.updated_sources, d1a.flagged_by_you, d1a.below_the_bar], [0, 0, 1, 1], "one day: only what happened in the last day");
  const d1b = row(d1.json, `source:${sB}`);
  assertEquals([d1b.overturned_claims, d1b.updated_sources, d1b.removed_sources, d1b.flagged_by_you, d1b.below_the_bar, d1b.total], [0, 0, 0, 0, 1, 1], "for sB only A's proposal on sA (behind the claim they share) is a day old");
  for (const bad of ["days=0", "days=91", "days=q"]) assertEquals((await get(A, "shifted", bad)).status, 400, bad);
  // B: cA2's contradiction comes from a claim only A may see; A's flags and proposal are A's
  const b = await get(B, "shifted", "limit=20");
  const b1 = row(b.json, `source:${sA}`), b2 = row(b.json, `source:${sB}`);
  assertEquals([b1.overturned_claims, b1.updated_sources, b1.flagged_by_you, b1.below_the_bar, b1.total], [1, 1, 0, 0, 2]);
  assertEquals([b2.updated_sources, b2.removed_sources, b2.flagged_by_you, b2.total], [1, 1, 1, 3], "B's own flag on cB1");
  assertEquals(b.json.unmapped, 3, "A's document, A's fourth document and A's private claim, which B planted as topics, have no footprint for B");
  assertEquals(row(b.json, `doc:${docA}`), undefined);
  assert(!JSON.stringify(b.json).includes(A), "A is nowhere in B's answer");
});

t("W5: a refusal for another person's row is a missing row: B's planted foreign ids and F's ids that do not exist give the same answers, on all four reads", async () => {
  await once();
  for (const route of ROUTES) {
    const b = await get(B, route, route === "shifted" ? "limit=20" : "");
    const f = await get(F, route, route === "shifted" ? "limit=20" : "");
    assertEquals([b.status, f.status], [200, 200], route);
    assertEquals(norm(b.json), norm(f.json), `${route}: another person's row reads as one that is not there`);
  }
});

t("W6: inlets vs interests: N of M from the caller's own items and own events; another person's opens and documents never in; the mailbox is not countable", async () => {
  await once();
  const r = await get(A, "inlets");
  assertEquals([r.status, r.json.state, r.json.learning, r.json.weeks], [200, "on", true, 8]);
  const vault = (r.json.inlets as any[]).find((x) => x.kind === "vault"), mail = (r.json.inlets as any[]).find((x) => x.kind === "gmail");
  assertEquals([vault.items, vault.opened, vault.rarely_opened, vault.reason], [5, 2, false, null], "five documents in 8 weeks (not the 100-day-old one); A opened docA and dA1; dA2 is untracked; dA4 only B opened");
  assertEquals([mail.items, mail.opened, mail.rarely_opened, mail.reason], [null, null, null, "not_countable"]);
  assertEquals(r.json.inlets.length, 2, "A's own two connections, nobody else's");
  const docI = (r.json.interests as any[]).find((x) => x.topic === `doc:${docA}`), srcI = (r.json.interests as any[]).find((x) => x.topic === `source:${sA}`);
  assertEquals([docI.fed_by, srcI.fed_by, srcI.reason], [["vault"], null, "no_inlet_link"]);
  assertEquals(r.json.without_inlet, 0);
  // the recount from rows
  const items = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.user_document_listings WHERE owner_sub = $1 AND updated_at >= now() - interval '8 weeks'`, [A]);
  assertEquals(items[0].n, vault.items);
  // B: one document, never opened; B opening A's documents adds nothing to B's reading or to A's
  const b = await get(B, "inlets");
  const bv = (b.json.inlets as any[])[0];
  assertEquals([b.json.inlets.length, bv.kind, bv.items, bv.opened, bv.rarely_opened], [1, "vault", 1, 0, true], "B's one document, not opened: 0 of 1");
  // a person with no vault: a document interest no inlet feeds
  const e = await get(E, "inlets");
  assertEquals([e.json.inlets, e.json.without_inlet, (e.json.interests as any[])[0].fed_by], [[], 1, []]);
  // weeks
  const w1 = (await get(A, "inlets", "weeks=1")).json.inlets.find((x: any) => x.kind === "vault");
  assertEquals([w1.items, w1.opened], [2, 1], "one week: docA and dA4 changed; A opened docA");
  for (const bad of ["weeks=0", "weeks=13", "weeks=x"]) assertEquals((await get(A, "inlets", bad)).status, 400, bad);
});

t("W7: next to your interests: sources beside the top interests that the caller has not touched, judged on the caller's own events, documents and saved items; B sees none of A's private claims", async () => {
  await once();
  const a = await get(A, "adjacent");
  assertEquals([a.status, a.json.learning], [200, true]);
  const ids = (j: any) => (j.suggestions as any[]).map((s) => s.place.id);
  assertEquals(ids(a.json).slice().sort(), [P1, N6, M1, N5].sort(), "not the ones A opened (N1 N2), saved (N3), nor the interests themselves, nor a hidden one");
  assertEquals((a.json.suggestions as any[]).slice(0, 2).map((s) => s.place.id).sort(), [P1, N6].sort(), "next to the most interests first");
  const [top0, top1] = a.json.suggestions;
  assert(top0.interests.length >= top1.interests.length && top1.interests.length >= a.json.suggestions[3].interests.length, "ordered by interests");
  for (const s of a.json.suggestions) assertEquals([s.topic, s.place.kind], [`source:${s.place.id}`, "source"]);
  const b = await get(B, "adjacent");
  assertEquals(ids(b.json).slice().sort(), [N2, N3, P1].sort(), "B touched N1 and N6, saved M1; and cannot see A's private claims, so N5 is not B's");
  assert(!JSON.stringify(b.json).includes(N5));
  assertEquals((await get(A, "adjacent", "limit=2")).json.suggestions.length, 2);
  assertEquals((await get(A, "adjacent", "limit=zz")).status, 400);
});

t("W8: the tracking gate: paused, never asked and switched off answer the state alone, on every route, with no per-topic or per-inlet data", async () => {
  await once();
  for (const [who, state] of [[C, "paused"], [D, "off"], [G, "off"]] as const) {
    for (const route of ROUTES) {
      const r = await get(who, route, route === "shifted" ? "limit=20" : "");
      assertEquals([r.status, r.json.state, r.json.learning], [200, state, false], `${route} ${state}`);
      const rest = { ...r.json } as Record<string, unknown>;
      for (const k of ["state", "learning", "days", "weeks", "since", "unmapped", "total", "considered", "without_inlet", "shift_states"]) delete rest[k];
      for (const v of Object.values(rest)) assertEquals(v, [], `${route} ${state}: a list is empty`);
      assert(!/source:|doc:|claim:|vault|gmail/.test(r.text), `${route} ${state}: no topic and no inlet in the body`);
    }
  }
  // C holds a vault connection and a document: still nothing
  const inl = await get(C, "inlets");
  assertEquals([inl.json.inlets, inl.json.interests, inl.json.without_inlet], [[], [], 0]);
  // bad windows are still refused whatever the switch says
  assertEquals((await get(C, "warming", "days=0")).status, 400);
  // A switches off after the fact: the same
  await call(A, "PUT", `${AT}/state`, { state: "off" });
  for (const route of ROUTES) assertEquals((await get(A, route)).json.learning, false, `A off: ${route}`);
  await call(A, "PUT", `${AT}/state`, { state: "on" });
  assertEquals((await get(A, "warming")).json.pairs.length, 1, "on again: the rows are back");
});

t("W9: a service key reaches none of the four reads; no key or no identity is refused; none is an MCP tool", async () => {
  await once();
  for (const route of ROUTES) {
    const s = await call(null, "GET", `${IN}/${route}`, undefined, SVC || "x");
    assert(s.status === 403 || s.status === 401, `${route} service key: ${s.status}`);
    const n = await call(A, "GET", `${IN}/${route}`, undefined, "wrong-key");
    assert(n.status === 401 || n.status === 403, `${route} wrong key: ${n.status}`);
    for (const m of ["POST", "PUT", "DELETE"]) assert((await call(A, m, `${IN}/${route}`, {})).status >= 400, `${route} ${m}`);
  }
  const doc = await (await fetch(BASE + "/workbench/contract/openapi.json", { headers: { "x-brain-key": KEY } })).text().catch(() => "");
  if (doc) assert(!/x-mcp-tool[^}]*insights(Warming|Shifted|Inlets|Adjacent)/.test(doc));
});

t("W10: no free text: no response holds a title, claim text, note, document name or preview of anything (checked with the planted marker), for anyone", async () => {
  await once();
  for (const who of [A, B, C, E, F]) for (const route of ROUTES) await get(who, route, route === "shifted" ? "limit=20" : "");
  for (const body of SEEN) {
    assert(!body.includes(MK), "the marker never rides in a response");
    assert(!/insb-[a-g]-[0-9a-f]{10}/.test(body), "no subject rides in a response");
  }
  assert(SEEN.length > 60, `${SEEN.length} responses scanned`);
});

t("W11: error answers: a malformed or unknown request says nothing about anyone's rows", async () => {
  await once();
  for (const route of ROUTES) {
    const r = await get(B, route, `days=${A}&weeks=${A}&limit=${sA}`);
    assertEquals(r.status, 400, route);
    assert(!r.text.includes(A) && !r.text.includes(sA) && !r.text.includes(MK), "the refusal does not echo a row or a subject");
  }
  assertNotEquals((await get(B, "warming", "days=0")).status, 200);
});

t("W13: the rules of a pair: fewer than two new sources is not warming, a pair cooling (2 now, 3 before) is not, and a pair with neither topic in the top eight is not; one in the top eight is", async () => {
  await once();
  const j1 = await get(J1, "warming");
  assertEquals([j1.status, j1.json.pairs], [200, []], "(C, D): 2 now against 3 before; (E, F): 1 now");
  const j2 = await get(J2, "warming");
  assertEquals(j2.json.pairs.length, 1, "(G, H) have three joins but are ranks 9 and 10; (I, G) has two and I is rank 8");
  assertEquals([j2.json.pairs[0].a.topic, j2.json.pairs[0].b.topic, j2.json.pairs[0].new_sources], [`source:${J_TOPICS.i}`, `source:${J_TOPICS.g}`, 2]);
  assertEquals([j2.json.pairs[0].a.rank, j2.json.pairs[0].b.rank], [8, 9]);
});

t("W12: the library sits unchanged: nothing these reads did wrote a row anywhere (counts before and after)", async () => {
  await once();
  const count = async () => (await sql<{ n: number }>(`SELECT (SELECT count(*) FROM public.claim_sources) + (SELECT count(*) FROM public.claims) + (SELECT count(*) FROM public.sources) + (SELECT count(*) FROM public.user_flags) + (SELECT count(*) FROM public.cleanup_suggestions) + (SELECT count(*) FROM public.saved_items) + (SELECT count(*) FROM public.attention_events) AS n`))[0].n;
  const before = await count();
  for (const who of [A, B]) for (const route of ROUTES) await get(who, route);
  assertEquals(Number(await count()), Number(before));
});

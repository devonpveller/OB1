// deno test src/outcome/outcome_integration_test.ts - what an import turned into and what it connected to (rwr-import-joinup) over a REAL workbench
// and database, as two people (the identity header) and, for the administrator acting as a person, a SIGN-IN workbench (forward-auth, a lab HS256
// signer). A's batches are made through the real batch routes and scored by the lab's stub research service (a file whose text holds "fs-high"
// clears the floor, any other scores 0.2 and is kept as Only me); the pipeline's other rows (entities, claims) are planted as the pipeline writes them.
//
// SKIPPED unless OJ_BASE is set: contract-test/run-import-outcome-tests.ps1 sets it on its DISPOSABLE internal network. Never point it at a live
// stack: it writes batches, jobs, sources, entities and claims.
// Environment: OJ_BASE (header-mode workbench), OJ_KEY, OJ_SVC, OJ_WB (sign-in workbench), OJ_DOOR, OJ_FA_ISSUER / _CLIENT / _SECRET,
// CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser), DOCS_TEST_SUB_HEADER (default X-Test-Sub).
//   OJ1  every figure equals the rows (counted here by other queries); change a row and the next read follows (nothing cached)
//   OJ2  an item kept as Only me connects only to A's own private items: no shared page, no other person's item (planted marker)
//   OJ3  a shared item connects only to active shared sources: no private item of A's or anyone's
//   OJ4  two identities: B and a stranger get the missing row's answer for A's job and batch, byte for byte; an administrator acting as A, the
//        service key and a malformed id get no more; A reads both
//   OJ5  an add into a document: held passages counted, the gaps of THAT document that the text speaks to (A's, open, only), never B's
//   OJ6  nothing private reaches a shared surface (search, shared rows, the ops corpus), checked with a planted marker; a read writes nothing
//   OJ7  (rwr-joinup-batch-speed) a 100-line Only-me batch of an owner with 200+ private items of 20,000 characters: the batch read answers within
//        BATCH_MS and reads at most BATCH_CHARS characters (counted on a counting seam over the real database), its lines equal their own reads
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { batchOutcome } from "./repo.ts";
import type { Db } from "../contracts/db.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const BASE = env("OJ_BASE").replace(/\/+$/, "");
const WB = env("OJ_WB").replace(/\/+$/, "");
const KEY = env("OJ_KEY");
const SUB = env("DOCS_TEST_SUB_HEADER") || "X-Test-Sub";
const off = !BASE || !env("CONTRACT_TEST_DB_HOST");
const opts = { sanitizeOps: false, sanitizeResources: false, ignore: off };
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const R = rnd();
const A = `oja-${R}`, B = `ojb-${R}`, EVE = `oje-${R}`;
const SA = `ojsa-${R}`, SB = `ojsb-${R}`, SC = `ojsc-${R}`; // the sign-in workbench: uploader, another user, administrator
const MISSING = "00000000-0000-4000-8000-00000000beef";

// deno-lint-ignore no-explicit-any
type J = Record<string, any>;
const poolOf = () => new Pool({ hostname: env("CONTRACT_TEST_DB_HOST"), port: 5432, database: "openbrain", user: env("CONTRACT_TEST_DB_USER") || "postgres", password: env("CONTRACT_TEST_DB_PASSWORD") }, 1, true);
async function sql<T = J>(text: string, args: unknown[] = []): Promise<T[]> {
  const pool = poolOf();
  const c = await pool.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); await pool.end(); }
}
// the planting of shared rows the pipeline owns: the inlet stamp trigger (slot 470) is off for the statements, as the other labs do
async function plant(fn: (q: (t: string, a?: unknown[]) => Promise<J[]>) => Promise<void>) {
  const pool = poolOf();
  const c = await pool.connect();
  try {
    await c.queryObject(`ALTER TABLE public.sources DISABLE TRIGGER USER`);
    await fn(async (t, a = []) => (await c.queryObject<J>(t, a)).rows);
  } finally {
    await c.queryObject(`ALTER TABLE public.sources ENABLE TRIGGER USER`).catch(() => {});
    // the lab fixtures set slot 470's stamp to ENABLE ALWAYS: put it back exactly, so the test leaves the schema as it found it
    await c.queryObject(`ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources`).catch(() => {});
    c.release();
    await pool.end();
  }
}
type Res = { status: number; text: string; json: J; type: string };
let H: Record<string, Record<string, string>> = {};
async function call(who: string, method: string, path: string, o: { body?: unknown; form?: FormData; base?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...H[who] };
  let body: BodyInit | undefined;
  if (o.form) body = o.form;
  else if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
  const r = await fetch((o.base ?? BASE) + path, { method, headers, body, signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  let json: J = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, json, type: r.headers.get("content-type") ?? "" };
}
const same = (x: Res, y: Res, m: string) => assertEquals([x.status, x.text, x.type], [y.status, y.text, y.type], m);
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encJ = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
async function token(sub: string, name: string, groups: string[] = []): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const data = `${encJ({ alg: "HS256", typ: "JWT" })}.${encJ({ iss: env("OJ_FA_ISSUER"), aud: env("OJ_FA_CLIENT"), sub, iat: now, exp: now + 3600, name, preferred_username: sub, email: `${sub}@lab.invalid`, groups })}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env("OJ_FA_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}
const filesForm = (who: string, files: [string, string][]) => {
  const fd = new FormData();
  fd.append("who_sees", who);
  for (const [n, c] of files) fd.append("files", new File([c], n));
  return fd;
};
const pdf = (body: string) => `%PDF-1.4\n${body}\n`;
async function settle(who: string, id: string, base?: string): Promise<J> {
  for (let i = 0; i < 180; i++) {
    const r = await call(who, "GET", `/workbench/intake/batches/${id}`, { base });
    assertEquals(r.status, 200, r.text);
    if (r.json.totals.queued + r.json.totals.running === 0) return r.json;
    await new Promise((ok) => setTimeout(ok, 500));
  }
  throw new Error("batch did not settle");
}
async function addFiles(who: string, whoSees: string, files: [string, string][], base?: string): Promise<J> {
  const r = await call(who, "POST", "/workbench/intake/batch/files", { form: filesForm(whoSees, files), base });
  assertEquals(r.status, 202, r.text);
  return await settle(who, r.json.id, base);
}
const jobOut = (who: string, id: string, base?: string) => call(who, "GET", `/workbench/intake/outcomes/jobs/${id}`, { base });
const batchOut = (who: string, id: string, base?: string) => call(who, "GET", `/workbench/intake/outcomes/batches/${id}`, { base });
const WORDS = (p: string, n = 14) => Array.from({ length: n }, (_, i) => `${p}term${i}`).join(" ");
const state: { sharedSource?: string; sharedJob?: string; sharedBatch?: string; markers: string[] } = { markers: [] };

Deno.test({ name: "OJ0 setup: A, B and a stranger by header, A, B and the administrator C signed in; the service key answers", ...opts, fn: async () => {
  const door = env("OJ_DOOR");
  H = {
    A: { "x-brain-key": KEY, [SUB]: A }, B: { "x-brain-key": KEY, [SUB]: B }, EVE: { "x-brain-key": KEY, [SUB]: EVE },
    NONE: { "x-brain-key": KEY }, SVC: { "x-brain-key": env("OJ_SVC") },
  };
  if (WB) {
    H.SA = { "x-brain-key": door, "x-authentik-jwt": await token(SA, `Ann ${R}`) };
    H.SB = { "x-brain-key": door, "x-authentik-jwt": await token(SB, `Bob ${R}`) };
    H.SC = { "x-brain-key": door, "x-authentik-jwt": await token(SC, `AdminCarol${R}`, ["research-admins"]) };
  }
  assertEquals((await call("A", "GET", "/workbench/intake/batches")).status, 200);
  if (WB) assertEquals((await call("SA", "GET", "/workbench/intake/batches", { base: WB })).status, 200);
}});

Deno.test({ name: "OJ1: every number equals the rows (counted by other queries); change a row and the next read follows, nothing is cached", ...opts, fn: async () => {
  const done = await addFiles("A", "everyone", [[`oj1-${R}.pdf`, pdf("fs-high shared pump manual")]]);
  const it = done.items[0];
  assertEquals([it.decision?.outcome, it.landed?.kind], ["shared", "shared"], JSON.stringify(it));
  const S = it.landed.id as string;
  state.sharedSource = S; state.sharedJob = it.job.id; state.sharedBatch = done.id;
  const tag = rnd();
  const T1 = `oj-topic-a-${tag}`, T2 = `oj-topic-b-${tag}`, P1 = `oj-person-${tag}`, L1 = `oj-tool-${tag}`;
  const S2 = crypto.randomUUID(), S3 = crypto.randomUUID(), S4 = crypto.randomUUID(), S5 = crypto.randomUUID(), S6 = crypto.randomUUID();
  const claims: Record<string, string> = { active1: crypto.randomUUID(), active2: crypto.randomUUID(), retracted: crypto.randomUUID(), inferred: crypto.randomUUID(), privOnly: crypto.randomUUID() };
  await plant(async (q) => {
    const ent: Record<string, number> = {};
    for (const [t, n] of [["topic", T1], ["topic", T2], ["person", P1], ["tool", L1]]) {
      ent[n] = (await q(`INSERT INTO public.entities (entity_type, canonical_name, normalized_name) VALUES ($1, $2, $2) RETURNING id::int AS id`, [t, n]))[0].id;
      await q(`INSERT INTO public.source_entities (source_id, entity_id, mention_role) VALUES ($1::uuid, $2, 'mentioned')`, [S, ent[n]]);
    }
    // S2 shares T1 and P1 with S (matched, and connected: two shared entities); S3 shares only T1 (not connected); S4 shares both but is withdrawn
    for (const [sid, names, withdrawn] of [[S2, [T1, P1], false], [S3, [T1], false], [S4, [T1, P1], true]] as [string, string[], boolean][]) {
      await q(`INSERT INTO public.sources (id, title, content, url, domain${withdrawn ? ", retraction_committed_at" : ""}) VALUES ($1, $2, 'planted', $3, 'lab.example'${withdrawn ? ", now()" : ""})`, [sid, `oj-source-${sid.slice(0, 8)}`, `https://lab.example/${sid}`]);
      for (const n of names) await q(`INSERT INTO public.source_entities (source_id, entity_id) VALUES ($1::uuid, $2)`, [sid, ent[n]]);
    }
    const mk = async (id: string, text: string, status: string, edge: string) => {
      await q(`INSERT INTO public.claims (id, text, status) VALUES ($1::uuid, $2, $3)`, [id, text, status]);
      await q(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1::uuid, $2::uuid, $3)`, [id, S, edge]);
    };
    await mk(claims.active1, `OJCLAIM1 ${tag}`, "active", "states");
    await mk(claims.active2, `OJCLAIM2 ${tag}`, "active", "states");
    await mk(claims.retracted, `OJCLAIM3 ${tag}`, "retracted", "states");
    await mk(claims.inferred, `OJCLAIM4 ${tag}`, "active", "inferred_from");
    await mk(claims.privOnly, `OJCLAIM5 ${tag} PRIVATEOFB`, "active", "states");
    // D1 guard: an active claim FILED FROM a withdrawn synthesis (S4) that states this source is hidden with it: it is in no figure
    const hid = crypto.randomUUID(); claims.hidden = hid;
    await q(`INSERT INTO public.claims (id, text, status, synthesis_id) VALUES ($1::uuid, $2, 'active', $3::uuid)`, [hid, `OJCLAIM6 ${tag} HIDDENSYN`, S4]);
    await q(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1::uuid, $2::uuid, 'states')`, [hid, S]);
    // other copies of S's address: S6 is active (counted), S5 is withdrawn at the same address (not counted)
    const addr = `https://lab.example/oj1-copy-${tag}`;
    await q(`UPDATE public.sources SET url = $2 WHERE id = $1::uuid`, [S, addr]);
    for (const [sid, withdrawn] of [[S5, true], [S6, false]] as [string, boolean][]) {
      await q(`INSERT INTO public.sources (id, title, content, url, domain${withdrawn ? ", retraction_committed_at" : ""}) VALUES ($1, $2, 'planted copy', $3, 'lab.example'${withdrawn ? ", now()" : ""})`, [sid, `oj-copy-${sid.slice(0, 8)}`, addr]);
    }
    const rep = (await q(`INSERT INTO public.research_private_reports (research_key, owner_sub, content) VALUES ($1, $2, 'private report of B') RETURNING id::text AS id`, [`oj-${tag}`, B]))[0].id;
    await q(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1::uuid, $2::uuid)`, [rep, claims.privOnly]);
  });
  const count = async (t: string, c: string, v: string) => Number((await sql(`SELECT count(*)::int AS n FROM public.${t} WHERE ${c} = $1::uuid`, [v]))[0].n);
  const r1 = await jobOut("A", state.sharedJob!);
  assertEquals(r1.status, 200, r1.text);
  const nChunks = await count("source_chunks", "source_id", S);
  assert(nChunks > 0, "the pipeline wrote passages");
  assertEquals(
    [r1.json.passages, r1.json.claims, r1.json.topics, r1.json.names, r1.json.matched, r1.json.duplicates],
    [nChunks, 2, 2, 2, 2, 1], `rows: ${nChunks} passages; two active 'states' claims (not the retracted, not the inferred, not B's private-only one, not the one filed from a withdrawn synthesis); one other copy of the address (S6 active; S5 withdrawn is not counted)`);
  assertEquals([r1.json.landed.kind, r1.json.landed.id, r1.json.who_sees, r1.json.batch], ["shared", S, "everyone", { id: done.id, position: 1 }]);
  assertEquals([r1.json.quality.outcome, r1.json.quality.reason_code, typeof r1.json.quality.score, typeof r1.json.quality.floor], ["shared", "cleared", "number", "number"]);
  assertEquals(r1.json.connections.sources.map((s: J) => s.id), [S2], "S2 shares two topics or names; S3 shares one; S4 is withdrawn");
  assertEquals(r1.json.connections.sources[0].kind, "shared");
  assertEquals([r1.json.links, r1.json.connections.topics], [1, [{ name: T1, links: 2 }]], "one page goes with it; T1 is on S2 and S3 (not on the withdrawn S4), T2 on none, and a person is no topic");
  assert(!r1.text.includes("PRIVATEOFB") && !r1.text.includes(claims.privOnly), "B's private-only claim is in no figure and no text");
  // the batch read adds the same figures up, never a stored total
  const b1 = await batchOut("A", done.id);
  assertEquals(b1.status, 200, b1.text);
  assertEquals([b1.json.totals.passages, b1.json.totals.claims, b1.json.totals.topics, b1.json.totals.names, b1.json.totals.matched, b1.json.totals.links, b1.json.totals.shared, b1.json.totals.kept_private, b1.json.totals.lines],
    [nChunks, 2, 2, 2, 2, 1, 1, 0, 1]);
  assertEquals(b1.json.items[0].result, r1.json);
  // change the pipeline's rows: the next read follows (no cache, no stale figure)
  await sql(`DELETE FROM public.source_chunks WHERE source_id = $1::uuid AND idx = (SELECT max(idx) FROM public.source_chunks WHERE source_id = $1::uuid)`, [S]);
  await sql(`DELETE FROM public.source_entities WHERE source_id = $1::uuid AND entity_id = (SELECT id FROM public.entities WHERE canonical_name = $2)`, [S, T2]);
  await sql(`UPDATE public.claims SET status = 'retracted' WHERE id = $1::uuid`, [claims.active1]);
  await sql(`DELETE FROM public.source_entities WHERE source_id = $1::uuid AND entity_id = (SELECT id FROM public.entities WHERE canonical_name = $2)`, [S2, P1]);
  const r2 = await jobOut("A", state.sharedJob!);
  assertEquals([r2.json.passages, r2.json.claims, r2.json.topics, r2.json.names, r2.json.matched], [nChunks - 1, 1, 1, 2, 1], r2.text.slice(0, 400));
  assertEquals([r2.json.links, r2.json.connections.topics], [0, [{ name: T1, links: 2 }]]);
  assertEquals(r2.json.connections.sources, [], "S2 now shares one entity only: no longer connected");
  const b2 = await batchOut("A", done.id);
  assertEquals([b2.json.totals.passages, b2.json.totals.claims, b2.json.totals.topics], [nChunks - 1, 1, 1]);
  // the source withdrawn after the fact: no figure for a page that is no longer there
  await sql(`UPDATE public.sources SET retraction_committed_at = now() WHERE id = $1::uuid`, [S]);
  const r3 = await jobOut("A", state.sharedJob!);
  assertEquals([r3.json.landed.kind, r3.json.passages, r3.json.claims, r3.json.topics, r3.json.landed.id, r3.json.landed.title, r3.json.connections.sources, r3.json.links, r3.json.connections.topics], ["withdrawn", null, null, null, null, null, [], null, []]);
  await sql(`UPDATE public.sources SET retraction_committed_at = NULL WHERE id = $1::uuid`, [S]);
}});

Deno.test({ name: "OJ2: an item kept as Only me connects only to A's own private items: no shared page, nothing of B's (planted marker)", ...opts, fn: async () => {
  const tag = rnd();
  const mark = `OJPRIV${tag}`;           // A's own text
  const markB = `OJBPRIV${tag}`;         // B's private text
  const markS = `OJSHARED${tag}`;        // a shared page's text
  state.markers.push(mark, markB, markS);
  const words = WORDS(`oj2${tag}`);
  const done = await addFiles("A", "only_me", [[`oj2a-${tag}.pdf`, pdf("one")], [`oj2b-${tag}.pdf`, pdf("two")], [`oj2c-${tag}.pdf`, pdf("three")]]);
  const [a1, a2, a3] = done.items;
  for (const x of done.items) assertEquals(x.landed.kind, "own_private");
  const batchB = await addFiles("B", "only_me", [[`oj2b-${tag}.pdf`, pdf("bob")]]);
  const bItem = batchB.items[0].landed.id as string;
  // texts: a1 and a2 share the words (so connect); a3 is the exact text of a1 (a copy); B's item and a shared page carry the same words
  await sql(`UPDATE public.library_private_items SET content = $2, content_hash = md5($2) WHERE id = $1::uuid`, [a1.landed.id, `${mark} ${words}`]);
  await sql(`UPDATE public.library_private_items SET content = $2, content_hash = md5($2) WHERE id = $1::uuid`, [a2.landed.id, `${words} second item of A`]);
  await sql(`UPDATE public.library_private_items SET content = $2, content_hash = md5($2) WHERE id = $1::uuid`, [a3.landed.id, `${mark} ${words}`]);
  await sql(`UPDATE public.library_private_items SET content = $2, content_hash = md5($2), title = $3 WHERE id = $1::uuid`, [bItem, `${markB} ${words}`, `title ${markB}`]);
  // B also holds an item with EXACTLY a1's text (the same hash): it is B's, so it is not one of A's other copies and not a connection of A's
  const bCopy = (await addFiles("B", "only_me", [[`oj2bcopy-${tag}.pdf`, pdf("bob copy")]])).items[0].landed.id as string;
  await sql(`UPDATE public.library_private_items SET content = $2, content_hash = md5($2), title = $3 WHERE id = $1::uuid`, [bCopy, `${mark} ${words}`, `copy ${markB}`]);
  const sharedId = crypto.randomUUID();
  await plant(async (q) => { await q(`INSERT INTO public.sources (id, title, content, url, domain) VALUES ($1::uuid, $2, $3, $4, 'lab.example')`, [sharedId, `shared ${markS}`, `${markS} ${words}`, `https://lab.example/${sharedId}`]); });
  const r = await jobOut("A", a1.job.id);
  assertEquals(r.status, 200, r.text);
  const ids = r.json.connections.sources.map((s: J) => s.id).sort();
  assertEquals(ids, [a2.landed.id, a3.landed.id].sort(), "A's own other items, and only those");
  for (const s of r.json.connections.sources) assertEquals(s.kind, "own_private");
  assert(!r.text.includes(markB) && !r.text.includes(markS) && !r.text.includes(bItem) && !r.text.includes(bCopy) && !r.text.includes(sharedId), "no shared page and nothing of B's in the connections, titles or anywhere");
  assertEquals([r.json.landed.kind, r.json.passages, r.json.claims, r.json.topics, r.json.names, r.json.matched, r.json.who_sees, r.json.quality], ["own_private", null, null, null, null, null, "only_me", null]);
  assertEquals(r.json.duplicates, 1, "a3 holds exactly a1's text: one other copy of it in A's own items");
  // B reading their own item sees B's connections: not A's, not the shared page
  const rb = await jobOut("B", batchB.items[0].job.id);
  assertEquals(rb.json.connections.sources.map((x: J) => x.id), [bCopy], "B's item connects to B's own copy and to none of A's items, nor to the shared page");
  assertEquals(rb.json.duplicates, 0, "B's own copy has other words (the hash differs): no duplicate");
  assert(!rb.text.includes(mark) && !rb.text.includes(markS) && !rb.text.includes(a1.landed.id));
  // the batch read: the three items' own figures; no figure for Only me items, which the pipeline writes no such rows for
  const b = await batchOut("A", done.id);
  assertEquals([b.json.totals.passages, b.json.totals.claims, b.json.totals.kept_private, b.json.totals.shared, b.json.totals.lines], [null, null, 3, 0, 3]);
  // a low-scoring file added for Everyone is kept as Only me with the bar's result, and connects to A's own private items alone
  const low = await addFiles("A", "everyone", [[`oj2low-${tag}.pdf`, pdf("low")]]);
  const lowR = await jobOut("A", low.items[0].job.id);
  assertEquals([lowR.json.landed.kind, lowR.json.quality.outcome, lowR.json.quality.reason_code], ["own_private", "kept_private", "kept_private"]);
  assert(lowR.json.quality.score < lowR.json.quality.floor);
  for (const s of lowR.json.connections.sources) assertEquals(s.kind, "own_private");
}});

Deno.test({ name: "OJ3: a shared item connects only to active shared sources: no private item of A's or anyone's", ...opts, fn: async () => {
  const S = state.sharedSource!;
  const tag = rnd();
  const mk = `OJPRIVSH${tag}`;
  state.markers.push(mk);
  const words = WORDS(`oj3${tag}`);
  // A's own private item carries the shared page's text; two shared pages share two entities with it
  const done = await addFiles("A", "only_me", [[`oj3-${tag}.pdf`, pdf("x")]]);
  await sql(`UPDATE public.library_private_items SET content = $2, content_hash = md5($2), title = $3 WHERE id = $1::uuid`, [done.items[0].landed.id, `${words} ${mk}`, `A private ${mk}`]);
  await sql(`UPDATE public.sources SET content = $2 WHERE id = $1::uuid`, [S, words]);
  const S5 = crypto.randomUUID(), S6 = crypto.randomUUID();
  await plant(async (q) => {
    const e1 = (await q(`INSERT INTO public.entities (entity_type, canonical_name, normalized_name) VALUES ('topic', $1, $1) RETURNING id::int AS id`, [`oj3-a-${tag}`]))[0].id;
    const e2 = (await q(`INSERT INTO public.entities (entity_type, canonical_name, normalized_name) VALUES ('tool', $1, $1) RETURNING id::int AS id`, [`oj3-b-${tag}`]))[0].id;
    for (const sid of [S, S5, S6]) {
      if (sid !== S) await q(`INSERT INTO public.sources (id, title, content, url, domain) VALUES ($1::uuid, $2, 'planted', $3, 'lab.example')`, [sid, `oj3 shared ${sid.slice(0, 6)}`, `https://lab.example/${sid}`]);
      for (const e of [e1, e2]) await q(`INSERT INTO public.source_entities (source_id, entity_id) VALUES ($1::uuid, $2)`, [sid, e]);
    }
  });
  const r = await jobOut("A", state.sharedJob!);
  assertEquals(r.status, 200, r.text);
  const conn = r.json.connections.sources;
  assertEquals(conn.map((s: J) => s.id).sort(), [S5, S6].sort());
  for (const s of conn) assertEquals(s.kind, "shared");
  assert(!r.text.includes(mk) && !r.text.includes(done.items[0].landed.id), "the shared item's connections name no private item of A's");
}});

Deno.test({ name: "OJ4: B, a stranger, an administrator acting as A, the service key and a malformed id get the missing row's answer; A reads both", ...opts, fn: async () => {
  const job = state.sharedJob!, batch = state.sharedBatch!;
  for (const [what, path] of [["jobs", `jobs/${job}`], ["batches", `batches/${batch}`]] as const) {
    const miss = await call("A", "GET", `/workbench/intake/outcomes/${what}/${MISSING}`);
    assertEquals([miss.status, miss.json.error], [404, "no such import"]);
    const ok = await call("A", "GET", `/workbench/intake/outcomes/${path}`);
    assertEquals(ok.status, 200, ok.text);
    for (const who of ["B", "EVE", "NONE"]) same(await call(who, "GET", `/workbench/intake/outcomes/${path}`), miss, `${who} on ${what}`);
    same(await call("A", "GET", `/workbench/intake/outcomes/${what}/not-a-uuid`), miss, "a malformed id");
    const svc = await call("SVC", "GET", `/workbench/intake/outcomes/${path}`);
    assertEquals(svc.status, 403, svc.text);
    assert(!svc.text.includes(state.sharedSource!));
  }
  // a job id read as a batch id and the reverse: nothing
  same(await call("A", "GET", `/workbench/intake/outcomes/batches/${job}`), await call("A", "GET", `/workbench/intake/outcomes/batches/${MISSING}`), "a job id as a batch id");
  same(await call("A", "GET", `/workbench/intake/outcomes/jobs/${batch}`), await call("A", "GET", `/workbench/intake/outcomes/jobs/${MISSING}`), "a batch id as a job id");
  // the administrator acting as the person (sign-in workbench)
  if (!WB) return;
  const made = await addFiles("SA", "only_me", [[`oj4-${R}.pdf`, pdf("sign-in")]], WB);
  const sjob = made.items[0].job.id as string;
  await sql(`UPDATE public.library_private_items SET content = $2, title = $3, content_hash = md5($2) WHERE id = $1::uuid`, [made.items[0].landed.id, `OJSIGNIN${R} text`, `OJSIGNIN${R} title`]);
  const own = await jobOut("SA", sjob, WB);
  assertEquals(own.status, 200, own.text);
  assertEquals((await batchOut("SA", made.id, WB)).status, 200);
  const miss = await jobOut("SA", MISSING, WB);
  same(await jobOut("SB", sjob, WB), miss, "B signed in");
  same(await batchOut("SB", made.id, WB), await batchOut("SA", MISSING, WB), "B signed in, batch");
  same(await jobOut("SC", sjob, WB), miss, "the administrator, not acting");
  const imp = await call("SC", "POST", "/workbench/auth/impersonate", { base: WB, body: { sub: SA, reason: "lab: acting as the uploader must not read their import's outcome" } });
  assertEquals(imp.status, 200, imp.text);
  try {
    const asA = await jobOut("SC", sjob, WB);
    same(asA, miss, "the administrator acting as A: job");
    same(await batchOut("SC", made.id, WB), await batchOut("SA", MISSING, WB), "the administrator acting as A: batch");
    assert(!asA.text.includes(`OJSIGNIN${R}`));
  } finally {
    await call("SC", "POST", "/workbench/auth/impersonate/end", { base: WB });
  }
  assertEquals((await jobOut("SA", sjob, WB)).status, 200, "A reads it again after");
}});

Deno.test({ name: "OJ5: an add into a document: held passages counted from rows, the gaps of THAT document the text speaks to (A's open ones), never B's", ...opts, fn: async () => {
  const tag = rnd();
  const docOf = async (who: string, title: string) => {
    const made = await call(who, "POST", "/workbench/documents", { body: { title } });
    assertEquals(made.status, 201, made.text);
    const path: string = made.json.path;
    assert((await call(who, "POST", "/workbench/documents/property", { body: { path, key: "idea", value: `idea of ${title}` } })).status < 300);
    assert((await call(who, "POST", "/workbench/documents/refinery/start", { body: { path } })).status < 300);
    const st = await call(who, "GET", `/workbench/documents/state?path=${encodeURIComponent(path)}`);
    return { path, refinery: st.json.refinery?.id as string };
  };
  const a = await docOf("A", `Ann pump ${tag}`), a2 = await docOf("A", `Ann other ${tag}`), b = await docOf("B", `Bob pump ${tag}`);
  const gap = async (who: string, path: string, text: string) => {
    const r = await call(who, "POST", "/workbench/contract/gaps", { body: { path, text } });
    assertEquals(r.status, 201, r.text);
    return r.json.id as string;
  };
  const gHit = await gap("A", a.path, `how the oj5${tag} pump seal is replaced`);
  const gMiss = await gap("A", a.path, `turbine blade coating oj5${tag} thickness`);
  const gDismissed = await gap("A", a.path, `pump seal replaced oj5${tag} again`);
  await call("A", "PATCH", `/workbench/contract/gaps/${gDismissed}`, { body: { state: "dismissed" } });
  const gOtherDoc = await gap("A", a2.path, `how the oj5${tag} pump seal is replaced`);
  const gB = await gap("B", b.path, `how the oj5${tag} pump seal is replaced`);
  // a gap of B's carrying A's document's path (no route can make one: planted): it is B's, so it is not A's to read
  const gBonA = crypto.randomUUID();
  await sql(`INSERT INTO public.document_gaps (id, owner_sub, actor_sub, doc_path, text, text_norm) VALUES ($1::uuid, $2, $2, $3, $4, $5)`,
    [gBonA, B, a.path, `how the oj5${tag} pump seal is replaced by B`, `how the oj5${tag} pump seal is replaced by b`]);
  const heldOf = async (who: string, refinery: string) => {
    const add = await call(who, "POST", "/workbench/intake/add", { body: { url: `https://lab.example.org/oj5-${tag}`, refinery_id: refinery } });
    assertEquals(add.status, 202, add.text);
    for (let i = 0; i < 60; i++) {
      const j = await call(who, "GET", `/workbench/intake/jobs/add/${add.json.job_id}`);
      if (j.json.job?.status === "held") return { job: add.json.job_id as string, held: j.json.job.detail.held_source_id as string };
      await new Promise((ok) => setTimeout(ok, 500));
    }
    throw new Error("the add was not held");
  };
  const ha = await heldOf("A", a.refinery);
  await sql(`UPDATE public.held_sources SET content = $2 WHERE id = $1::uuid`, [ha.held, `The maintenance guide explains how the oj5${tag} pump seal is replaced, step by step.`]);
  const nHeld = Number((await sql(`SELECT count(*)::int AS n FROM public.held_source_chunks WHERE held_source_id = $1::uuid`, [ha.held]))[0].n);
  const r = await jobOut("A", ha.job);
  assertEquals(r.status, 200, r.text);
  assertEquals([r.json.landed.kind, r.json.landed.id, r.json.passages, r.json.claims, r.json.topics, r.json.who_sees, r.json.batch], ["held", ha.held, nHeld, null, null, null, null]);
  assertEquals(r.json.connections.gaps.map((g: J) => g.id), [gHit], "only A's open gap of THIS document that the text speaks to");
  assert(![gMiss, gDismissed, gOtherDoc, gB, gBonA].some((id) => r.text.includes(id)), "not a gap of another document, a dismissed gap, a gap the text does not speak to, or B's (nor one of B's that names A's document)");
  same(await jobOut("B", ha.job), await jobOut("A", MISSING), "B on A's add");
  // one person's held source is never another's: B's own add of the same address sees B's gap, never A's, and counts no copy of A's
  const hb = await heldOf("B", b.refinery);
  await sql(`UPDATE public.held_sources SET content = $2 WHERE id = $1::uuid`, [hb.held, `how the oj5${tag} pump seal is replaced`]);
  const rb = await jobOut("B", hb.job);
  assertEquals(rb.json.connections.gaps.map((g: J) => g.id), [gB]);
  assertEquals(rb.json.duplicates, 0, "B's copy of the address: A's held copy is not B's to count");
  assertEquals((await jobOut("A", ha.job)).json.duplicates, 0, "A's: B's held copy is not counted either");
}});

Deno.test({ name: "OJ6: nothing private reaches a shared surface (search, shared rows, the ops corpus); a read writes nothing", ...opts, fn: async () => {
  assert(state.markers.length >= 3);
  const tables: [string, string][] = [["sources", "content"], ["sources", "title"], ["source_chunks", "content"], ["thoughts", "content"], ["claims", "text"], ["wiki_pages", "body"], ["wiki_pages", "title"],
    ["entities", "canonical_name"], ["held_sources", "content"], ["research_private_reports", "content"]];
  const privOnly = state.markers.filter((m) => !m.startsWith("OJSHARED"));
  for (const m of privOnly) {
    for (const [t, c] of tables) {
      if (!(await sql(`SELECT to_regclass('public.${t}') IS NOT NULL AS ok`))[0].ok) continue;
      assertEquals(Number((await sql(`SELECT count(*)::int AS n FROM public.${t} WHERE ${c}::text ILIKE $1`, [`%${m}%`]))[0].n), 0, `${t}.${c} names ${m}`);
    }
    for (const who of ["A", "B", "EVE"]) {
      for (const p of [`/workbench/contract/search?q=${m}`, `/workbench/contract/library/recent?days=7&limit=100`, `/workbench/search?q=${m}`, `/workbench/sources`]) {
        const r = await call(who, "GET", p);
        // a search answer may echo the caller's own query back: that is the input, not a result
        let body = r.text;
        try { const j = JSON.parse(r.text); for (const k of ["query", "q", "search"]) delete j[k]; body = JSON.stringify(j); } catch { /* not json */ }
        assert(!body.includes(m), `${who} ${p} returned ${m}`);
      }
    }
  }
  // a read writes nothing: the rows the outcome reads from do not move
  const sig = async () => JSON.stringify((await sql(`SELECT (SELECT count(*)::int FROM public.import_jobs) AS j, (SELECT max(updated_at)::text FROM public.import_jobs) AS ju, (SELECT count(*)::int FROM public.import_batch_items) AS i,
    (SELECT count(*)::int FROM public.library_private_items) AS p, (SELECT count(*)::int FROM public.sources) AS s, (SELECT count(*)::int FROM public.claims) AS c, (SELECT count(*)::int FROM public.document_gaps) AS g,
    (SELECT max(updated_at)::text FROM public.document_gaps) AS gu, (SELECT count(*)::int FROM public.admin_audit) AS au`))[0]);
  const before = await sig();
  assertEquals((await jobOut("A", state.sharedJob!)).status, 200);
  assertEquals((await batchOut("A", state.sharedBatch!)).status, 200);
  assertEquals(await sig(), before, "reading an outcome writes no row");
  assertNotEquals(before, "");
}});

// the stated bounds (rwr-joinup-batch-speed): the batch read of 100 Only-me lines against 200 other private items of 20,000 characters.
// It was ~20,000 word counts, ~13 s of CPU and ~400 MB read; now the person's other texts are read once: (201 + 100 own) x 20,000 = ~6 MB.
// rwr-joinup-gate-r2: the wall bound is the SECOND gate (it flaked at 4 s of 5 s on a busy host: the green read is 3-4 s with its setup, the old per-line read 12 s).
// The first gate counts the candidate read on the DATABASE side, over the real served route (pg_stat_statements), which a busy host cannot move.
const BATCH_MS = 8_000;           // well under the 30 s a caller waits; the per-line mutant (12 s on an idle host) still fails it
const BATCH_CALLS = 1;            // the candidate read runs once for the whole batch (calls delta over the served route)
const BATCH_ROWS = 201;           // ... and brings back at most MAX_PRIVATE_CANDIDATES + 1 rows
// the lab database loads pg_stat_statements (run-import-outcome-tests.ps1 preloads it, creates it in the lab-only schema lab_pgss, and passes OJ_PGSS=1): then the count gate is required; without it the wall bound alone gates and says so
const PGSS_REQUIRED = Deno.env.get("OJ_PGSS") === "1";
const CAND_WHERE = `query LIKE '%library_private_items%' AND query LIKE '%held_sources%' AND query LIKE '%UNION ALL%' AND query LIKE '%ORDER BY created_at DESC, id LIMIT%' AND query NOT LIKE '%pg_stat_statements%'`;
async function candidateStats(): Promise<{ calls: number; rows: number } | null> {
  try {
    const r = (await sql<{ calls: number; rows: number }>(`SELECT coalesce(sum(calls), 0)::int AS calls, coalesce(sum(rows), 0)::int AS rows FROM lab_pgss.pg_stat_statements WHERE ${CAND_WHERE}`))[0];
    return { calls: Number(r.calls), rows: Number(r.rows) };
  } catch (e) {
    if (PGSS_REQUIRED) throw new Error(`pg_stat_statements is required by the lab (OJ_PGSS=1) and was not readable: ${e}`);
    console.log("OJ7: pg_stat_statements is not loaded in this database: the wall bound alone gates the served route");
    return null;
  }
}
const BATCH_CHARS = 8_000_000;    // 301 texts of 20,000 characters (6.02 M) and the small rows around them
Deno.test({ name: "OJ7: a 100-line Only-me batch of an owner with 200+ big private items: the Details read is quick and reads a bounded amount", ...opts, fn: async () => {
  const tag = rnd();
  // the route takes at most 20 files to a batch: add 20 for real (the pipeline writes every row), then clone those rows to 100 lines in SQL (the rows are copied whole, with new ids)
  const done0 = await addFiles("A", "only_me", Array.from({ length: 20 }, (_, i) => [`oj7-${tag}-${i}.pdf`, pdf(`seven ${i} ${tag}`)] as [string, string]));
  assertEquals(done0.items.length, 20);
  for (const x of done0.items) assertEquals(x.landed?.kind, "own_private", `line ${x.position}: ${JSON.stringify(x.decision)}`);
  const mk = { json: { id: done0.id as string } };
  await sql(`DO $$
    DECLARE n int; pos int; rj public.import_jobs%ROWTYPE; ri public.import_batch_items%ROWTYPE; rp public.library_private_items%ROWTYPE; nj uuid; np uuid;
    BEGIN
      FOR n IN 1..80 LOOP
        SELECT * INTO ri FROM public.import_batch_items WHERE batch_id = '${mk.json.id}'::uuid AND position = ((n - 1) % 20) + 1;
        SELECT * INTO rj FROM public.import_jobs WHERE id = ri.job_id;
        SELECT * INTO rp FROM public.library_private_items WHERE id = ri.landed_id;
        nj := gen_random_uuid(); np := gen_random_uuid();
        rj.id := nj; INSERT INTO public.import_jobs SELECT rj.*;
        rp.id := np; rp.content_hash := md5(np::text); INSERT INTO public.library_private_items SELECT rp.*;
        ri.id := gen_random_uuid(); ri.position := 20 + n; ri.job_id := nj; ri.landed_id := np; INSERT INTO public.import_batch_items SELECT ri.*;
      END LOOP;
    END $$`);
  const lines = await sql<{ position: number; job_id: string }>(`SELECT position, job_id::text AS job_id FROM public.import_batch_items WHERE batch_id = $1::uuid ORDER BY position`, [mk.json.id]);
  assertEquals(lines.length, 100);
  const done = { items: lines.map((l) => ({ position: l.position, job: { id: l.job_id } })) } as J;
  // every line's text and 200 more private items of the owner: 20,000 characters each, words nobody else carries (a line connects to nothing, so every candidate is looked at)
  const text = `(SELECT string_agg('oj7w${tag}' || $2::text || 'x' || k, ' ') FROM generate_series(1, 2300) k)`;
  await sql(`UPDATE public.library_private_items p SET content = left(replace(${text.replace("$2::text", "p.id::text")}, '-', ''), 20000), content_hash = md5(p.id::text) WHERE p.batch_id = $1::uuid`, [mk.json.id]);
  await sql(`INSERT INTO public.library_private_items (owner_sub, batch_id, title, content, content_type, content_hash)
             SELECT owner_sub, batch_id, 'oj7 other ' || g, left(replace((SELECT string_agg('oj7o${tag}' || g::text || 'x' || k, ' ') FROM generate_series(1, 2300) k), '-', ''), 20000), content_type, md5('oj7other' || g::text || $2::text)
               FROM generate_series(1, 200) g, (SELECT owner_sub, batch_id, content_type FROM public.library_private_items WHERE batch_id = $1::uuid LIMIT 1) one`, [mk.json.id, tag]);
  const total = Number((await sql(`SELECT count(*)::int AS n FROM public.library_private_items WHERE owner_sub = $1`, [A]))[0].n);
  assert(total >= 300, `A holds ${total} private items`);
  // 1. over the real route, as the app asks: quick
  const before = await candidateStats();
  const t0 = performance.now();
  const r = await batchOut("A", mk.json.id);
  const ms = performance.now() - t0;
  const after = await candidateStats();
  assertEquals(r.status, 200, r.text.slice(0, 300));
  assertEquals(r.json.items.length, 100);
  // the served route's own count: the candidate read ran once for the 100 lines (a per-line re-read in the served workbench is 100 calls and ~20,000 rows)
  if (before && after) {
    assertEquals(after.calls - before.calls, BATCH_CALLS, `the served route read the owner's other texts ${after.calls - before.calls} times for the batch (want ${BATCH_CALLS})`);
    assert(after.rows - before.rows <= BATCH_ROWS, `the served route took ${after.rows - before.rows} candidate rows out of the database (bound ${BATCH_ROWS})`);
  }
  assert(ms < BATCH_MS, `the batch read took ${Math.round(ms)} ms (bound ${BATCH_MS})`);
  // 2. over a counting seam on the real database: how much text one batch read takes out of it
  const pool = poolOf();
  const c = await pool.connect();
  const stats = { chars: 0, candidateReads: 0 };
  const db: Db = {
    query: async <T>(q: string, a: unknown[] = []) => {
      const rows = (await c.queryObject<J>(q, a)).rows;
      if (q.includes("UNION ALL") && q.includes("ORDER BY created_at DESC")) stats.candidateReads++;
      for (const row of rows) for (const v of Object.values(row)) if (typeof v === "string") stats.chars += v.length;
      return rows as T[];
    },
    tx: () => Promise.reject(new Error("no tx")),
  };
  try {
    const direct = await batchOutcome(db, A, mk.json.id);
    assertEquals(direct!.items.length, 100);
    assertEquals(stats.candidateReads, 1, "the owner's other texts are read once for the whole batch");
    assert(stats.chars <= BATCH_CHARS, `the batch read took ${stats.chars} characters out of the database (bound ${BATCH_CHARS})`);
  } finally { c.release(); await pool.end(); }
  // 3. nothing changed in what a line says: the batch's line is the line's own read (first, middle, last), and no figure is lost
  for (const i of [0, 49, 99]) {
    const one = await jobOut("A", done.items[i].job.id);
    assertEquals(one.status, 200, one.text);
    assertEquals(r.json.items[i].result, one.json, `line ${i + 1}`);
  }
  assertEquals(r.json.totals.kept_private, 100);
  assertEquals(r.json.totals.lines, 100);
  // 4. another person's batch read of A's batch is still the missing row's answer (the read did not loosen)
  same(await batchOut("B", mk.json.id), await batchOut("B", MISSING), "B reads A's big batch as a missing one");
}});

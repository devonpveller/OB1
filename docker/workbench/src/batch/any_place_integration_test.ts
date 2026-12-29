// deno test src/batch/any_place_integration_test.ts - an import into the library, a document or an idea, for one person or for everyone
// (rw-imports-any-place), over a REAL workbench with REAL sign-in (forward-auth, a lab signer) and a real database.
//
// SKIPPED unless AP_WB is set: contract-test/run-any-place-tests.ps1 sets it on its DISPOSABLE internal network. Never point it at a live
// stack: it writes documents, ideas, batches, jobs and sources.
// Environment: AP_WB (the sign-in workbench), AP_RS and AP_RS_KEY (the research service and a reading caller's key), AP_DOOR, AP_FA_ISSUER / _CLIENT / _SECRET, CONTRACT_TEST_DB_HOST/_USER/_PASSWORD (superuser).
//   AP1  the six combinations for one link, many links, one file, many files and one file over 25 MB: where each lands, and that Everyone that
//        does not pass is kept in the same place for its owner alone
//   AP2  a document with nothing prepared: the import prepares it, once, also when many imports and a start by hand arrive together (a race)
//   AP3  a document that is archived, removed, another person's or missing is ONE answer; a resting idea of a live document is reopened
//   AP4  a check that cannot be made, and an address removed from the library, keep and share nothing; a failed import prepares nothing
//   AP5  PRIVACY: combination by reader, over every list read of the contract and every by-id read, and the counts
//   AP6  what a client sends today gets the same rows; Retry keeps both choices; a page that is already there is skipped
//   AP7  a shared source under two people's ideas is shown in both, and names neither person's idea to the other
//   AP8  little text: the finished job says how much could be read, from the row it landed in
//   AP9  a kept source carries the person's own choice, the latest one
//   AP10 PRIVACY after research: the REAL research service runs over kept sources, by hand and by itself; its owner's report has them, and
//        nobody else reads a word of them, in the workbench, in the research service or in a shared table
//   AP11 a shared item whose document went away while it was shared: the job says where the item is; Retry only adds it; a withdrawn one is said so
//   AP12 a shared page that was retracted is not added to anything without a new check
//   AP13 the look at a paste: what is there already, for the shared library and the person's own; another person's copy is answered like none
// Every run plants its own people, addresses and texts, so the file passes again and again on one database (the lab's mutants are run that way).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { sweepStaleJobs } from "../intake/repo.ts";
import type { Db } from "../contracts/db.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const WB = env("AP_WB").replace(/\/+$/, "");
const off = !WB || !env("CONTRACT_TEST_DB_HOST");
const opts = { sanitizeOps: false, sanitizeResources: false, ignore: off };
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const R = rnd();
const ANN = `apann-${R}`, BOB = `apbob-${R}`, CAROL = `apcarol-${R}`;
const MISSING = "00000000-0000-4000-8000-00000000beef";
const TARGET = "http://stub-target:8080";

// deno-lint-ignore no-explicit-any
type J = Record<string, any>;
let pool: Pool | null = null;
async function sql<T = J>(text: string, args: unknown[] = []): Promise<T[]> {
  pool ??= new Pool({ hostname: env("CONTRACT_TEST_DB_HOST"), port: 5432, database: "openbrain", user: env("CONTRACT_TEST_DB_USER") || "postgres", password: env("CONTRACT_TEST_DB_PASSWORD") }, 2, true);
  const c = await pool.connect();
  try { return (await c.queryObject<T>(text, args)).rows; } finally { c.release(); }
}
const one = async (text: string, args: unknown[] = []) => Number((await sql<{ n: number }>(text, args))[0].n);

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encJ = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
async function token(sub: string, name: string, groups: string[] = []): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const data = `${encJ({ alg: "HS256", typ: "JWT" })}.${encJ({ iss: env("AP_FA_ISSUER"), aud: env("AP_FA_CLIENT"), sub, iat: now, exp: now + 7200, name, preferred_username: sub, email: `${sub}@lab.invalid`, groups })}`;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env("AP_FA_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${data}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data))))}`;
}
type Who = "ANN" | "BOB" | "CAROL";
const H: Partial<Record<Who, Record<string, string>>> = {};
type Res = { status: number; text: string; json: J };
async function call(who: Who, method: string, path: string, body?: unknown): Promise<Res> {
  const headers: Record<string, string> = { ...H[who] };
  let b: BodyInit | undefined;
  if (body instanceof FormData) b = body;
  else if (body instanceof Uint8Array) { headers["content-type"] = "application/octet-stream"; b = body as BodyInit; }
  else if (body !== undefined) { headers["content-type"] = "application/json"; b = JSON.stringify(body); }
  const r = await fetch(WB + path, { method, headers, body: b, signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let json: J = {};
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, json };
}
const enc = encodeURIComponent;
async function until<T>(f: () => Promise<T | null>, what: string, secs = 90): Promise<T> {
  for (let i = 0; i < secs * 4; i++) {
    const v = await f();
    if (v !== null) return v;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  throw new Error(`${what} did not settle`);
}
const DONE = ["done", "held", "failed", "cancelled"];
const jobOf = (who: Who, id: string) => until(async () => {
  const r = await call(who, "GET", `/workbench/intake/jobs/add/${id}`);
  assertEquals(r.status, 200, r.text);
  return DONE.includes(r.json.job.status) ? r.json.job as J : null;
}, `job ${id}`);
const batchDone = (who: Who, id: string) => until(async () => {
  const r = await call(who, "GET", `/workbench/intake/batches/${id}`);
  assertEquals(r.status, 200, r.text);
  return r.json.totals.queued + r.json.totals.running === 0 ? r.json : null;
}, `batch ${id}`);

async function document(who: Who, title: string): Promise<string> {
  const made = await call(who, "POST", "/workbench/documents", { title });
  assertEquals(made.status, 201, made.text);
  return made.json.path as string;
}
async function idea(owner: string, title: string): Promise<string> {
  return (await sql<{ id: string }>(`INSERT INTO public.ideas (title, summary, status, owner_sub, actor_sub) VALUES ($1, '', 'new', $2, $2) RETURNING id::text AS id`, [title, owner]))[0].id;
}
const refineryOf = async (path: string): Promise<string | null> =>
  (await sql<{ id: string | null }>(`SELECT refinery_id::text AS id FROM public.user_document_listings WHERE path = $1`, [path]))[0]?.id ?? null;
const sourcesOf = async (who: Who, ideaId: string): Promise<J[]> => {
  const r = await call(who, "GET", `/workbench/contract/ideas/${ideaId}`);
  assertEquals(r.status, 200, r.text);
  return r.json.refinery.user_sources as J[];
};

type Sees = "only_me" | "everyone";
type To = { refinery_id?: string; path?: string };
const page = (x: string, pass: boolean) => `${TARGET}/page/${x}${pass ? "?score=high" : ""}`;
const pdf = (x: string, pass: boolean) => `%PDF-1.4\n${pass ? "fs-high " : ""}${x}\n`;
const links = async (who: Who, sees: Sees, text: string, to: To = {}): Promise<J> => {
  const r = await call(who, "POST", "/workbench/intake/batch", { who_sees: sees, text, ...to });
  assertEquals(r.status, 202, r.text);
  return await batchDone(who, r.json.id);
};
const files = async (who: Who, sees: Sees, list: [string, string][], to: To = {}): Promise<J> => {
  const fd = new FormData();
  fd.append("who_sees", sees);
  for (const [k, v] of Object.entries(to)) fd.append(k, v as string);
  for (const [n, c] of list) fd.append("files", new File([c], n));
  const r = await call(who, "POST", "/workbench/intake/batch/files", fd);
  assertEquals(r.status, 202, r.text);
  return await batchDone(who, r.json.id);
};
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
async function bigFile(who: Who, name: string, head: string, finish: J): Promise<J> {
  const bytes = new Uint8Array(26 * 1024 * 1024).fill(32);
  bytes.set(new TextEncoder().encode(head));
  const U = "/workbench/contract/uploads";
  const st = await call(who, "POST", U, { filename: name, size: bytes.length, sha256: hex(await crypto.subtle.digest("SHA-256", bytes)) });
  assertEquals(st.status, 201, st.text);
  for (let at = 0; at < bytes.length; at += 8 * 1024 * 1024) {
    const p = await call(who, "PUT", `${U}/${st.json.id}/pieces?offset=${at}`, bytes.slice(at, at + 8 * 1024 * 1024));
    assertEquals(p.status, 200, p.text);
  }
  const f = await call(who, "POST", `${U}/${st.json.id}/finish`, finish);
  assertEquals(f.status, 202, f.text);
  return await jobOf(who, f.json.job_id);
}

Deno.test({ name: "AP0 setup: Ann, Bob and the administrator Carol are signed in", ...opts, fn: async () => {
  const door = env("AP_DOOR");
  H.ANN = { "x-brain-key": door, "x-authentik-jwt": await token(ANN, `Ann ${R}`) };
  H.BOB = { "x-brain-key": door, "x-authentik-jwt": await token(BOB, `Bob ${R}`) };
  H.CAROL = { "x-brain-key": door, "x-authentik-jwt": await token(CAROL, `Carol ${R}`, ["research-admins"]) };
  for (const w of ["ANN", "BOB", "CAROL"] as const) assertEquals((await call(w, "GET", "/workbench/intake/batches")).status, 200, w);
}});

// where a finished job must have landed, checked in the tables and in what the owner reads
type Place = "library" | "idea" | "document";
const choiceOf = async (id: string) => (await sql<{ n: string }>(`SELECT coalesce(metadata ->> 'who_sees', 'never asked') AS n FROM public.held_sources WHERE id = $1::uuid`, [id]))[0].n;
async function landed(job: J, sees: Sees, pass: boolean, place: Place, to: To, m: string) {
  const d = job.detail;
  const shared = sees === "everyone" && pass;
  if (place === "library") {
    assertEquals([job.status, d.refinery_id, d.doc_path, d.who_sees], ["done", null, null, sees], m);
    if (shared) assert(d.source_id, m);
    else assertEquals(await one(`SELECT count(*)::int AS n FROM public.library_private_items p JOIN public.import_batch_items i ON i.landed_id = p.id WHERE i.job_id = $1::uuid AND p.owner_sub = $2`, [job.id, ANN]), 1, m);
    assertEquals(d.held_source_id, null, m);
  } else {
    assertEquals(job.status, shared ? "done" : "held", `${m} ${JSON.stringify(d)}`);
    const at = to.refinery_id ?? await refineryOf(to.path!);
    assert(at, `${m}: the document has its own idea now`);
    assertEquals([d.refinery_id, d.doc_path], [to.refinery_id ?? null, to.path ?? null], m);
    const sid = shared ? d.source_id : d.held_source_id;
    const src = (await sourcesOf("ANN", at!)).find((s) => s.source_id === sid);
    assert(src, `${m}: it is a source there`);
    assertEquals([src!.state, src!.refinery_id], [shared ? "active" : "held", at], m);
    if (!shared) assertEquals(await choiceOf(sid), sees, `${m}: the row itself says what the person chose`);
    assertEquals(await one(`SELECT count(*)::int AS n FROM public.library_private_items p JOIN public.import_batch_items i ON i.landed_id = p.id WHERE i.job_id = $1::uuid`, [job.id]), 0, m);
  }
  if (!shared) assertEquals([d.source_id, await one(`SELECT count(*)::int AS n FROM public.sources WHERE url = $1 OR title = $2`, [d.url ?? "-", d.filename ? String(d.filename).replace(/\.pdf$/, "") : "-"])], [null, 0], `${m}: nothing is shared`);
  // said to its owner: the decision, with its numbers
  if (sees === "only_me") assertEquals(d.decision, null, m);
  else assertEquals([d.decision?.outcome, typeof d.decision?.score, typeof d.decision?.floor], [shared ? "shared" : "kept_private", "number", "number"], m);
}

for (const place of ["library", "idea", "document"] as const) {
  Deno.test({ name: `AP1 ${place}: Only me and Everyone (passed, and not), for one link, many links, one file and many files`, ...opts, fn: async () => {
    const to: To = place === "library" ? {} : place === "idea" ? { refinery_id: await idea(ANN, `AP1 idea ${R}`) } : { path: await document("ANN", `AP1 document ${R}`) };
    if (to.path) assertEquals(await refineryOf(to.path), null, "nothing is prepared for sources before the first import");
    for (const [sees, pass] of [["only_me", false], ["everyone", true], ["everyone", false]] as [Sees, boolean][]) {
      const t = () => `ap1${place}${sees}${pass}${rnd()}`;
      const m = `${place} ${sees} ${pass ? "passes" : "does not pass"}`;
      const check = async (b: J, n: number, how: string) => {
        assertEquals([b.totals.jobs, b.totals.landed, b.items.length], [n, n, n], `${m} ${how}: ${JSON.stringify(b)}`);
        for (const it of b.items) await landed(await jobOf("ANN", it.job.id), sees, pass, place, to, `${m} ${how}`);
        // the batch, its outcome and each item's own outcome say the same
        for (const [k, it] of b.items.entries()) {
          const o = (await call("ANN", "GET", `/workbench/intake/outcomes/jobs/${it.job.id}`)).json;
          assertEquals([o.batch, o.who_sees, o.landed.id, o.quality !== null], [{ id: b.id, position: b.items[k].position }, sees, it.landed.id, sees === "everyone"], `${m} ${how}: ${JSON.stringify(o)}`);
        }
        const out = (await call("ANN", "GET", `/workbench/intake/outcomes/batches/${b.id}`)).json;
        const shared = sees === "everyone" && pass;
        assertEquals([out.totals.shared, out.totals.kept_private], shared ? [n, 0] : [0, n], `${m} ${how}: ${JSON.stringify(out.totals)}`);
        assertEquals(b.items.map((i: J) => i.landed?.kind), Array(n).fill(shared ? "shared" : place === "library" ? "own_private" : "held"), `${m} ${how}`);
        // only a library item can be judged again
        for (const it of b.items) if (it.decision) assertEquals(it.decision.can_rescore, !shared && place === "library" && b.kind === "files", `${m} ${how}`);
      };
      await check(await links("ANN", sees, page(t(), pass), to), 1, "one link");
      await check(await links("ANN", sees, [page(t(), pass), page(t(), pass), page(t(), pass)].join("\n"), to), 3, "many links");
      await check(await files("ANN", sees, [[`${t()}.pdf`, pdf("x", pass)]], to), 1, "one file");
      await check(await files("ANN", sees, [[`${t()}.pdf`, pdf("x", pass)], [`${t()}.pdf`, pdf("y", pass)]], to), 2, "many files");
    }
    // one file over 25 MB, in pieces
    for (const [sees, pass] of [["only_me", false], ["everyone", true], ["everyone", false]] as [Sees, boolean][]) {
      const job = await bigFile("ANN", `ap1big${place}${sees}${pass}${rnd()}.pdf`, pdf("big", pass), { who_sees: sees, ...to });
      await landed(job, sees, pass, place, to, `${place} ${sees} ${pass} big file`);
    }
    // the file's bytes are not kept once it landed, and count against nobody
    assertEquals((await call("ANN", "GET", "/workbench/contract/uploads")).json.unfinished_bytes, 0);
  }});
}

Deno.test({ name: "AP2: a document made a moment ago takes an import at once; imports and a start that arrive together prepare it once", ...opts, fn: async () => {
  const path = await document("ANN", `AP2 fresh ${R}`);
  const add = await call("ANN", "POST", "/workbench/intake/add", { url: `https://lab.example.org/ap2-${R}`, path });
  assertEquals(add.status, 202, add.text);
  const job = await jobOf("ANN", add.json.job_id);
  assertEquals([job.status, job.detail.error], ["held", null]);
  assert((await sourcesOf("ANN", (await refineryOf(path))!)).some((s) => s.source_id === job.detail.held_source_id));
  // the race, five times: eight imports by both routes and one start by hand, at once
  for (let round = 0; round < 5; round++) {
    const p = await document("ANN", `AP2 race ${round} ${R}`);
    await call("ANN", "POST", "/workbench/documents/property", { path: p, key: "idea", value: "raced" });
    const ideas = await one(`SELECT count(*)::int AS n FROM public.ideas WHERE owner_sub = $1`, [ANN]);
    const outs = await Promise.all([
      ...Array.from({ length: 4 }, (_, i) => call("ANN", "POST", "/workbench/intake/add", { url: `https://lab.example.org/ap2-${R}-${round}-${i}`, path: p })),
      ...Array.from({ length: 4 }, (_, i) => call("ANN", "POST", "/workbench/intake/batch", { who_sees: "everyone", text: page(`ap2r${round}x${i}${R}`, i % 2 === 0), path: p })),
      call("ANN", "POST", "/workbench/documents/refinery/start", { path: p }),
    ]);
    assertEquals(outs.map((o) => o.status), [202, 202, 202, 202, 202, 202, 202, 202, 200], outs.map((o) => o.text).join("\n"));
    const ids = [...outs.slice(0, 4).map((o) => o.json.job_id), ...outs.slice(4, 8).map((o) => o.json.items[0].job.id)];
    for (const id of ids) { const j = await jobOf("ANN", id); assert(["done", "held"].includes(j.status), JSON.stringify(j)); }
    assertEquals(await one(`SELECT count(*)::int AS n FROM public.ideas WHERE owner_sub = $1`, [ANN]), ideas + 1, "one idea, not two");
    assertEquals((await sourcesOf("ANN", (await refineryOf(p))!)).length, 8, "all eight are sources of it");
  }
  // and made certain: the document's row is held until an import and a start have both found it with nothing prepared
  const p = await document("ANN", `AP2 held ${R}`);
  await call("ANN", "POST", "/workbench/documents/property", { path: p, key: "idea", value: "held" });
  const ideas = await one(`SELECT count(*)::int AS n FROM public.ideas WHERE owner_sub = $1`, [ANN]);
  pool ??= new Pool({ hostname: env("CONTRACT_TEST_DB_HOST"), port: 5432, database: "openbrain", user: env("CONTRACT_TEST_DB_USER") || "postgres", password: env("CONTRACT_TEST_DB_PASSWORD") }, 2, true);
  const c = await pool.connect();
  try {
    await c.queryObject("BEGIN");
    await c.queryObject(`SELECT 1 FROM public.user_document_listings WHERE path = $1 FOR UPDATE`, [p]);
    const both = [call("ANN", "POST", "/workbench/intake/add", { url: `https://lab.example.org/ap2held-${R}`, path: p }), call("ANN", "POST", "/workbench/documents/refinery/start", { path: p })] as const;
    await until(async () => (await one(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = 'openbrain'`)) >= 2 || null, "both wait for the row", 30);
    await c.queryObject("COMMIT");
    const [add2, start] = await Promise.all(both);
    assertEquals([add2.status, start.status, (await jobOf("ANN", add2.json.job_id)).status], [202, 200, "held"], start.text);
  } finally { c.release(); }
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.ideas WHERE owner_sub = $1`, [ANN]), ideas + 1, "one idea, not two");
}});

Deno.test({ name: "AP3: archived, removed, another person's and missing documents are one answer; a resting idea of a live document is reopened", ...opts, fn: async () => {
  const archived = await document("ANN", `AP3 archived ${R}`), removed = await document("ANN", `AP3 removed ${R}`), bobs = await document("BOB", `AP3 bob ${R}`);
  const to = (await call("ANN", "POST", "/workbench/documents/archive", { path: archived })).json.archived;
  await call("ANN", "POST", "/workbench/documents/trash", { path: removed });
  const now = (await sql<{ path: string }>(`SELECT path FROM public.user_document_listings WHERE owner_sub = $1 AND (path LIKE '%/.archive/%' OR path LIKE '%/.trash/%')`, [ANN])).map((r) => r.path);
  assertEquals(now.length, 2, JSON.stringify([to, now]));
  const before = await one(`SELECT count(*)::int AS n FROM public.import_jobs WHERE owner_sub = $1`, [ANN]);
  const answers: string[] = [];
  for (const path of [...now, archived, removed, bobs, `documents/nobody/ap3-${R}.md`, "../x.md", "not a document"]) {
    const url = `https://lab.example.org/ap3-${R}`;
    const a = await call("ANN", "POST", "/workbench/intake/add", { url, path });
    const b = await call("ANN", "POST", "/workbench/intake/batch", { who_sees: "everyone", text: url, path });
    const fd = new FormData();
    fd.append("who_sees", "only_me"); fd.append("path", path); fd.append("files", new File([pdf("x", true)], "x.pdf"));
    const c = await call("ANN", "POST", "/workbench/intake/batch/files", fd);
    for (const r of [a, b, c]) answers.push(`${r.status} ${r.text}`);
  }
  assertEquals([...new Set(answers)], ['404 {"error":"no such document"}'], "one answer");
  // an idea: archived, another person's and missing
  const mine = await idea(ANN, `AP3 idea ${R}`), bobIdea = await idea(BOB, `AP3 bob idea ${R}`);
  await sql(`INSERT INTO public.refinery_state (refinery_id, archived_at) VALUES ($1::uuid, now())`, [mine]);
  const i = await Promise.all([mine, bobIdea, MISSING].map((refinery_id) => call("ANN", "POST", "/workbench/intake/batch", { who_sees: "everyone", text: "https://lab.example.org/x", refinery_id })));
  assertEquals(new Set(i.map((r) => `${r.status} ${r.text}`)).size, 1, i.map((r) => r.text).join("\n"));
  assertEquals(i[0].status, 404);
  assertEquals((await call("ANN", "POST", "/workbench/intake/batch", { who_sees: "only_me", text: "https://lab.example.org/x", refinery_id: mine, path: archived })).status, 400, "both");
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.import_jobs WHERE owner_sub = $1`, [ANN]), before, "nothing was made");
  // a live document whose idea rests
  const rest = await document("ANN", `AP3 resting ${R}`);
  await call("ANN", "POST", "/workbench/documents/property", { path: rest, key: "idea", value: "rests" });
  await call("ANN", "POST", "/workbench/documents/refinery/start", { path: rest });
  await call("ANN", "POST", "/workbench/documents/refinery/archive", { path: rest });
  const id = await refineryOf(rest);
  const b = await links("ANN", "everyone", page(`ap3rest${R}`, true), { path: rest });
  assertEquals(b.items[0].job.status, "done", JSON.stringify(b));
  assertEquals([await refineryOf(rest), await one(`SELECT count(*)::int AS n FROM public.refinery_state WHERE refinery_id = $1::uuid AND archived_at IS NULL`, [id])], [id, 1], "the same idea, open again");
}});

Deno.test({ name: "AP4: no score, or a removed address: nothing is kept or shared and nothing is prepared; a target that went meanwhile shares nothing", ...opts, fn: async () => {
  const path = await document("ANN", `AP4 ${R}`), i = await idea(ANN, `AP4 idea ${R}`);
  for (const to of [{ path }, { refinery_id: i }, {}] as To[]) {
    const name = `ap4err${rnd()}`;
    const b = await files("ANN", "everyone", [[`${name}.pdf`, "%PDF-1.4\nfs-error\n"]], to);
    assertEquals([b.items[0].job.status, b.items[0].landed, b.items[0].decision], ["failed", null, null], JSON.stringify(b));
    for (const t of ["sources", "held_sources", "library_private_items"]) assertEquals(await one(`SELECT count(*)::int AS n FROM public.${t} WHERE title LIKE $1`, [`%${name}%`]), 0, t);
    const e = await links("ANN", "only_me", `${TARGET}/error/${rnd()}`, {}); // a site that answers with an error
    assertEquals(e.items[0].job.error, "error: the site answered with an HTTP error status");
  }
  assertEquals(await refineryOf(path), null, "a failed import prepares nothing");
  // an address that was removed from the library: refused for both choices, in every place
  const url = page(`ap4gone${R}`, false);
  await sql(`INSERT INTO public.source_tombstones (source_id, url, url_key, title, reason_type, eraser_kind, original_context) VALUES (gen_random_uuid(), $1, public.contract_url_key($1), 'gone', 'deliberate', 'user', '{}'::jsonb)`, [url]);
  for (const to of [{ path }, { refinery_id: i }, {}] as To[]) {
    const b = await links("ANN", "everyone", url, to);
    assertEquals([b.items[0].job.status, b.items[0].landed], ["failed", null], JSON.stringify(b));
  }
  assertEquals(await one(`SELECT (SELECT count(*) FROM public.held_sources WHERE url = $1) + (SELECT count(*) FROM public.sources WHERE url = $1) + (SELECT count(*) FROM public.library_private_items WHERE url = $1) AS n`, [url]), 0);
  // the document is archived while the import waits for its score
  const gone = await document("ANN", `AP4 gone ${R}`);
  const name = `ap4went${rnd()}`;
  const fd = new FormData();
  fd.append("who_sees", "everyone"); fd.append("path", gone); fd.append("files", new File(["%PDF-1.4\nfs-high ovslowscore\n"], `${name}.pdf`));
  const st = await call("ANN", "POST", "/workbench/intake/batch/files", fd);
  assertEquals(st.status, 202, st.text);
  assertEquals((await call("ANN", "POST", "/workbench/documents/archive", { path: gone })).status, 200);
  const g = await batchDone("ANN", st.json.id);
  assertEquals([g.items[0].job.status, g.items[0].job.error], ["failed", "the document or idea it was to land in is no longer there, so nothing was added"]);
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.sources WHERE title = $1`, [name]), 0, "and nothing was shared");
}});

// every read of the contract that takes no id, as the generated document lists them, and the routes beside it
async function listReads(): Promise<string[]> {
  const doc = JSON.parse(await Deno.readTextFile(new URL("../contracts/generated/openapi.json", import.meta.url))) as { paths: Record<string, J> };
  const own = Object.keys(doc.paths).filter((p) => doc.paths[p].get && !p.includes("{"));
  return [...own, "/workbench/intake/jobs?limit=200", "/workbench/sources", "/workbench/jobs", "/workbench/nav", "/workbench/documents/folders", "/workbench/notebooks", "/workbench/graph"];
}
const NO_CLOCK = (t: string) => t.replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d[.\d]*(Z|[+-]\d\d:?\d\d)?/g, "<at>");

Deno.test({ name: "AP5: PRIVACY - combination by reader: what is kept for one person is in nobody else's read, by list, by search, by id or by count", ...opts, fn: async () => {
  const lists = await listReads();
  assert(lists.length > 40, `the contract lists its reads (${lists.length})`);
  const combos: { place: Place; sees: Sees; pass: boolean; mark: string; to: To; job: J; batch: string; at: string | null; sid: string }[] = [];
  // the readers' lists before anything is kept
  const base = new Map<string, string>();
  for (const w of ["BOB", "CAROL"] as const) for (const p of lists) base.set(w + p, NO_CLOCK((await call(w, "GET", p)).text));
  const make = async (place: Place, sees: Sees, pass: boolean) => {
    const mark = `apx${rnd()}`;
    const to: To = place === "library" ? {} : place === "idea" ? { refinery_id: await idea(ANN, `${mark} idea`) } : { path: await document("ANN", `${mark} doc`) };
    const b = await links("ANN", sees, page(mark, pass), to);
    const job = await jobOf("ANN", b.items[0].job.id);
    const at = place === "library" ? null : to.refinery_id ?? await refineryOf(to.path!);
    combos.push({ place, sees, pass, mark, to, job, batch: b.id, at, sid: b.items[0].landed.id });
  };
  for (const place of ["library", "idea", "document"] as const) { await make(place, "only_me", false); await make(place, "everyone", false); }
  // everything so far is kept for Ann alone: the other two read exactly what they read before (their lists and every count in them)
  const moved: string[] = [];
  for (const w of ["BOB", "CAROL"] as const) for (const p of lists) if (base.get(w + p) !== NO_CLOCK((await call(w, "GET", p)).text)) moved.push(`${w} ${p}`);
  assertEquals(moved, [], "no list or count of another person's moved");
  for (const place of ["library", "idea", "document"] as const) await make(place, "everyone", true);

  const byId = (c: typeof combos[0], id = { job: c.job.id, batch: c.batch, sid: c.sid, at: c.at ?? MISSING, path: c.to.path ?? "documents/x/none.md" }) => [
    `/workbench/intake/jobs/add/${id.job}`, `/workbench/intake/batches/${id.batch}`, `/workbench/intake/outcomes/jobs/${id.job}`, `/workbench/intake/outcomes/batches/${id.batch}`,
    `/workbench/contract/ideas/${id.at}`, `/workbench/documents/file?path=${enc(id.path)}`, `/workbench/documents/state?path=${enc(id.path)}`,
    `/workbench/contract/references/${id.sid}`, `/workbench/contract/sources/${id.sid}/reader`, `/workbench/contract/sources/${id.sid}/quality`, `/workbench/contract/sources/${id.sid}/dependence`,
    `/workbench/documents/user-sources/${id.sid}/locate`, `/workbench/documents/citations?source_id=${id.sid}`,
  ];
  const searches = (m: string) => [`/workbench/contract/search?q=${m}`, `/workbench/search?q=${m}`, `/workbench/contract/timeline?q=${m}`, `/workbench/contract/own-thoughts/search?q=${m}`];
  const clean = (r: Res) => { try { const j = JSON.parse(r.text); for (const k of ["query", "q", "search"]) delete j[k]; return JSON.stringify(j); } catch { return r.text; } };
  const table: string[] = [];
  const readers: [string, Who][] = [["the owner", "ANN"], ["another person", "BOB"], ["an administrator", "CAROL"]];
  const look = async (c: typeof combos[0], who: Who) => {
    const seen: string[] = [];
    for (const p of [...lists, ...searches(c.mark)]) { const t = clean(await call(who, "GET", p)); if ([c.mark, c.job.id, c.batch, ...(c.at ? [c.at] : [])].some((x) => t.includes(x))) seen.push(p.split("?")[0]); }
    for (const p of byId(c)) { const r = await call(who, "GET", p); if (r.status === 200 && r.text.includes(c.mark)) seen.push(p.replace(/[0-9a-f-]{36}/, "{id}").split("?")[0]); }
    return [...new Set(seen)];
  };
  const name = (c: typeof combos[0]) => `${c.sees === "only_me" ? "Only me" : c.pass ? "Everyone, passed" : "Everyone, kept private"}, ${c.place}`;
  for (const c of combos) {
    const shared = c.sees === "everyone" && c.pass;
    for (const [label, who] of readers) {
      const seen = await look(c, who);
      table.push(`${name(c)} | ${label} | ${seen.length ? seen.join(" ") : "nothing"}`);
      if (who === "ANN") assert(seen.includes("/workbench/intake/jobs") && seen.includes("/workbench/intake/batches/{id}"), `${name(c)}: ${label} reads it: ${seen}`);
      else if (!shared) assertEquals(seen, [], `${name(c)}: ${label}`);
      else {
        // the shared source is everyone's; that Ann added it, and where it hangs, is hers
        assert(seen.includes("/workbench/contract/references/{id}"), `${name(c)}: ${label} reads the shared source: ${seen}`);
        for (const p of ["/workbench/intake/jobs", "/workbench/intake/jobs/add/{id}", "/workbench/intake/batches", "/workbench/intake/batches/{id}", "/workbench/intake/outcomes/jobs/{id}", "/workbench/intake/outcomes/batches/{id}", "/workbench/contract/ideas", "/workbench/contract/ideas/{id}", "/workbench/contract/documents", "/workbench/documents/file", "/workbench/documents/state"]) {
          assert(!seen.includes(p), `${name(c)}: ${label} must not read ${p}`);
        }
      }
      // by id, what is not theirs answers as a missing one
      if (who !== "ANN") {
        const none = byId(c, { job: MISSING, batch: MISSING, sid: MISSING, at: MISSING, path: "documents/x/none.md" });
        const there = byId(c);
        for (let k = 0; k < there.length; k++) {
          if (shared && there[k].includes(c.sid)) continue;
          const [x, y] = [await call(who, "GET", there[k]), await call(who, "GET", none[k])];
          assertEquals([x.status, x.text.replaceAll(c.sid, "<id>").replaceAll(c.at ?? "-", "<id>")], [y.status, y.text.replaceAll(MISSING, "<id>")], `${name(c)}: ${label} ${there[k]}`);
        }
      }
    }
  }
  // the administrator acting as Ann: the seam's rule of each read, the same for the new places as for the ones that exist today
  const imp = await call("CAROL", "POST", "/workbench/auth/impersonate", { sub: ANN, reason: "lab: what an administrator acting as the owner reads" });
  assertEquals(imp.status, 200, imp.text);
  try {
    const acting = new Map<string, string[]>();
    for (const c of combos) { const seen = await look(c, "CAROL"); acting.set(name(c), seen); table.push(`${name(c)} | the administrator acting as the owner | ${seen.join(" ") || "nothing"}`); }
    for (const c of combos) for (const p of acting.get(name(c))!) assert(!p.includes("/outcomes/"), `${name(c)}: an outcome stays the owner's alone`);
    // a kept item reads the same way whichever choice kept it
    for (const place of ["library", "idea", "document"]) assertEquals(acting.get(`Everyone, kept private, ${place}`), acting.get(`Only me, ${place}`), place);
  } finally {
    await call("CAROL", "POST", "/workbench/auth/impersonate/end", {});
  }
  for (const l of table) console.log(`AP5TABLE ${l}`);
  // and in the database: no shared table names a kept item
  for (const c of combos.filter((x) => !(x.sees === "everyone" && x.pass))) {
    for (const [t, col] of [["sources", "content"], ["sources", "title"], ["sources", "url"], ["source_chunks", "content"], ["thoughts", "content"], ["claims", "text"], ["notifications", "entity"]]) {
      assertEquals(await one(`SELECT count(*)::int AS n FROM public.${t} WHERE ${col}::text LIKE $1`, [`%${c.mark}%`]).catch(() => 0), 0, `${name(c)}: ${t}.${col}`);
    }
  }
}});

Deno.test({ name: "AP6: today's requests make today's rows; Retry keeps both choices; only a page already there is skipped", ...opts, fn: async () => {
  const i = await idea(ANN, `AP6 ${R}`), other = await idea(ANN, `AP6 other ${R}`);
  const add = await call("ANN", "POST", "/workbench/intake/add", { url: `https://lab.example.org/ap6-${R}`, refinery_id: i });
  assertEquals([add.status, Object.keys(add.json).sort()], [202, ["job_id", "kind", "origin", "status"]]);
  const j = await jobOf("ANN", add.json.job_id);
  assertEquals([j.status, j.detail.batch_id, j.detail.who_sees, j.detail.refinery_id, j.detail.decision], ["held", null, null, i, null]);
  const lib = await links("ANN", "only_me", page(`ap6lib${R}`, false));
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.import_jobs WHERE batch_id = $1::uuid`, [lib.id]), 1, "a library job carries its batch, as before");
  // retry: a job of each kind that failed runs again with who sees it and where it lands as they were
  const path = await document("ANN", `AP6 retry ${R}`);
  for (const [sees, status] of [["only_me", "held"], ["everyone", "done"]] as [Sees, string][]) {
    const b = await links("ANN", sees, page(`ap6retry${sees}${R}`, true), { path });
    const id = b.items[0].job.id;
    await sql(`UPDATE public.import_jobs SET status = 'failed', error = 'the page could not be fetched', source_id = NULL, held_source_id = NULL WHERE id = $1::uuid`, [id]);
    await sql(`UPDATE public.import_batch_items SET landed_kind = NULL, landed_id = NULL WHERE job_id = $1::uuid`, [id]);
    assertEquals((await call("ANN", "POST", `/workbench/intake/jobs/add/${id}/retry`)).status, 202);
    const again = await jobOf("ANN", id);
    assertEquals([again.status, again.detail.who_sees, again.detail.doc_path, again.detail.attempts], [status, sees, path, 2], JSON.stringify(again));
  }
  // skipping: there already = skipped, in another place = added there too
  const url = page(`ap6skip${R}`, true);
  await links("ANN", "everyone", url, { refinery_id: i });
  const again = await links("ANN", "only_me", url, { refinery_id: i });
  assertEquals([again.items[0].outcome, again.items[0].reason, again.items[0].existing.kind], ["skipped", "already a source there", "shared"]);
  const elsewhere = await links("ANN", "everyone", url, { refinery_id: other });
  assertEquals([elsewhere.items[0].outcome, elsewhere.items[0].landed?.kind], ["job", "shared"], JSON.stringify(elsewhere));
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.sources WHERE url = $1`, [url]), 1, "one shared source");
  assertEquals((await links("ANN", "everyone", url)).items[0].reason, "already in the shared library", "the library's rule is unchanged");
}});

Deno.test({ name: "AP7: a shared source under two people's ideas is a source of both, and neither reads the other's idea", ...opts, fn: async () => {
  const a = await idea(ANN, `AP7 ann ${R}`), b = await idea(BOB, `AP7 bob ${R}`);
  const url = page(`ap7${R}`, true);
  const sa = (await links("ANN", "everyone", url, { refinery_id: a })).items[0].landed.id;
  const sb = (await links("BOB", "everyone", url, { refinery_id: b })).items[0].landed.id;
  assertEquals(sa, sb);
  for (const [who, mine, theirs] of [["ANN", a, b], ["BOB", b, a]] as [Who, string, string][]) {
    const r = await call(who, "GET", `/workbench/contract/ideas/${mine}`);
    assertEquals(r.json.refinery.user_sources.map((s: J) => [s.source_id, s.refinery_id, s.status, s.state]), [[sa, mine, "active", "active"]], r.text.slice(0, 400));
    assert(!r.text.includes(theirs));
    assert(JSON.stringify(r.json.refinery.context_graph).includes(sa), "and it is in the idea's map");
  }
  // a row that names ANOTHER person's held source as a member of Bob's idea (no route writes one) shows Bob nothing of it
  const held = (await links("ANN", "only_me", page(`ap7held${R}`, false), { refinery_id: a })).items[0].landed.id;
  await sql(`INSERT INTO public.refinery_members (refinery_id, member_kind, member_ref) VALUES ($1::uuid, 'user_source', $2)`, [b, held]);
  const r = await call("BOB", "GET", `/workbench/contract/ideas/${b}`);
  assertEquals([r.json.refinery.user_sources.map((x: J) => x.source_id), r.text.includes(`ap7held${R}`), r.text.includes(held)], [[sa], false, false]);
}});

Deno.test({ name: "AP8: little text could be read: the job says how many characters, from the row it landed in", ...opts, fn: async () => {
  const i = await idea(ANN, `AP8 ${R}`);
  const got: unknown[] = [];
  for (const [sees, pass, to] of [["only_me", false, {}], ["only_me", false, { refinery_id: i }], ["everyone", true, { refinery_id: i }]] as [Sees, boolean, To][]) {
    const b = await links("ANN", sees, page(`ap8${rnd()}`, pass), to);
    const id = b.items[0].job.id;
    const n = (await jobOf("ANN", id)).detail.little_text_chars;
    assert(n > 0 && n < 200, String(n));
    const row = (await sql<{ t: string; id: string }>(`SELECT CASE WHEN j.held_source_id IS NOT NULL THEN 'held_sources' WHEN j.source_id IS NOT NULL THEN 'sources' ELSE 'library_private_items' END AS t,
      COALESCE(j.held_source_id, j.source_id, i.landed_id)::text AS id FROM public.import_jobs j JOIN public.import_batch_items i ON i.job_id = j.id WHERE j.id = $1::uuid`, [id]))[0];
    got.push(row.t);
    await sql(`ALTER TABLE public.sources DISABLE TRIGGER USER`);
    try {
      // the text itself; a scan of 300 pages, whose stored text is only the extractor's page marks; the same with words on the last page; a long PDF
      const pages = (n: number, last = "") => Array.from({ length: n }, (_, k) => `<!-- page ${k + 1} -->\n${k === n - 1 ? last : ""}`).join("\n\n");
      for (const [name, text, want] of [["499", "x".repeat(499) + "  ", 499], ["500", "x".repeat(500) + "  ", null], ["white space", "x" + " \n".repeat(400) + "y", 3],
        ["300 empty pages", pages(300), 0], ["300 pages, 40 characters", pages(300, "z".repeat(40)), 40], ["300 pages, 499", pages(300, "z".repeat(499)), 499], ["300 pages, 500", pages(300, "z".repeat(500)), null],
        ["a real page", pages(1, "word ".repeat(700)), null], ["a long page that is no PDF", "a <!-- page 1 -->" + "\n".repeat(3000), null]] as [string, string, number | null][]) {
        await sql(`UPDATE public.${row.t} SET content = $2 WHERE id = $1::uuid`, [row.id, text]);
        assertEquals((await jobOf("ANN", id)).detail.little_text_chars, want, `${row.t} ${name}`);
      }
    } finally {
      await sql(`ALTER TABLE public.sources ENABLE TRIGGER USER`);
      await sql(`ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources`);
    }
  }
  assertEquals(got, ["library_private_items", "held_sources", "sources"]);
}});

Deno.test({ name: "AP9: a held source carries the person's own choice, the latest one; a text the person was not asked about never says Everyone", ...opts, fn: async () => {
  const [a, b, c] = [await idea(ANN, `AP9 a ${R}`), await idea(ANN, `AP9 b ${R}`), await idea(ANN, `AP9 c ${R}`)];
  const url = page(`ap9${R}`, false);
  const byHand = (at: string, content: string, more: J = {}) => call("ANN", "POST", `/workbench/contract/ideas/${at}/user-sources`, { title: "AP9", content, url, ...more });
  const id = (await links("ANN", "everyone", url, { refinery_id: a })).items[0].landed.id;
  assertEquals(await choiceOf(id), "everyone");
  const again = await call("ANN", "POST", "/workbench/intake/add", { url, refinery_id: a }); // the single add is Only me
  assertEquals((await jobOf("ANN", again.json.job_id)).detail.held_source_id, id);
  assertEquals(await choiceOf(id), "only_me", "the later choice counts");
  assertEquals((await links("ANN", "everyone", url, { refinery_id: b })).items[0].landed.id, id, "one copy, a source of both ideas");
  assertEquals(await choiceOf(id), "everyone");
  const hand = await byHand(a, `another text by hand ${R}`);
  const rev = hand.json.source.revision;
  assertEquals([hand.status, hand.json.source.source_id], [200, id], hand.text);
  assertEquals(await choiceOf(id), "never asked", "Everyone was said of the text before");
  await links("ANN", "only_me", url, { refinery_id: c });
  assertEquals(await choiceOf(id), "only_me");
  assert((await byHand(a, `a third text ${R}`)).json.source.revision > rev, "the text changed again");
  assertEquals(await choiceOf(id), "only_me", "Only me stays");
  // the very same text again (a file): no new revision, and still the later choice
  const file: [string, string][] = [[`ap9 file ${R}.pdf`, pdf("ap9", false)]];
  const f = (await files("ANN", "everyone", file, { refinery_id: a })).items[0].landed.id;
  for (const [at, sees] of [[b, "only_me"], [c, "everyone"]] as [string, Sees][]) {
    assertEquals((await files("ANN", sees, file, { refinery_id: at })).items[0].landed.id, f, "one copy");
    assertEquals([await choiceOf(f), await one(`SELECT revision AS n FROM public.held_sources WHERE id = $1::uuid`, [f])], [sees, 1]);
  }
  // a caller cannot write the choice past the import: no field of the by-hand add is taken for it
  await call("ANN", "POST", `/workbench/contract/ideas/${a}/user-sources`, { title: `AP9 x ${R}`, content: "x", who_sees: "everyone", metadata: { who_sees: "everyone" } });
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.held_sources WHERE title = $1 AND metadata ->> 'who_sees' = 'everyone'`, [`AP9 x ${R}`]), 0);
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.held_sources WHERE url = $1`, [url]), 1);
}});

const IN_LIB = {
  noTarget: "it is in the shared library, but the document or idea it was also to land in is no longer there",
  notAttached: "it is in the shared library, but adding it to your document or idea did not finish",
  unknown: "it is in the shared library; whether it was also added to your document or idea is not known",
  withdrawn: "it was shared, and has been removed from the shared library since",
};
const fetches = async (part: string) => ((await (await fetch(`${TARGET}/__log`)).json()) as { path: string }[]).filter((x) => x.path.includes(part)).length;
const retract = (id: string) => sql(`UPDATE public.sources SET retraction_committed_at = now(), unlinked_at = now() WHERE id = $1::uuid`, [id]);

for (const kind of ["link", "file"] as const) {
  Deno.test({ name: `AP11 ${kind}: shared while its document went away; the job knows it, Retry only adds it, and what it says stays true`, ...opts, fn: async () => {
    // shared for real, with the document archived in the middle of the landing
    const half = async () => {
      const m = `ap11${rnd()}`, u = page(m, true), path = await document("ANN", `AP11 ${kind} ${rnd()}`);
      await links("ANN", "only_me", page(`ap11p${rnd()}`, false), { path }); // prepared before, so the archiving waits for nothing
      const slow = `ap11_slow_${rnd()}`;
      await sql(`CREATE FUNCTION public.${slow}() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_sleep(3); RETURN NEW; END'`);
      await sql(`CREATE TRIGGER ${slow} BEFORE INSERT ON public.sources FOR EACH ROW EXECUTE FUNCTION public.${slow}()`);
      let id = "", at = "";
      try {
        const fd = new FormData();
        fd.append("who_sees", "everyone"); fd.append("path", path); fd.append("files", new File([pdf(m, true)], `${m}.pdf`));
        const st = kind === "link" ? await call("ANN", "POST", "/workbench/intake/batch", { who_sees: "everyone", text: u, path }) : await call("ANN", "POST", "/workbench/intake/batch/files", fd);
        assertEquals(st.status, 202, st.text);
        id = st.json.items[0].job.id;
        await until(async () => (await one(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event = 'PgSleep'`)) > 0 ? true : null, "the slow landing", 30);
        const a = await call("ANN", "POST", "/workbench/documents/archive", { path });
        assertEquals(a.status, 200, a.text);
        at = a.json.archived;
        await jobOf("ANN", id);
      } finally {
        await sql(`DROP TRIGGER ${slow} ON public.sources`);
        await sql(`DROP FUNCTION public.${slow}()`);
      }
      const j = await jobOf("ANN", id);
      const rows = await sql<{ id: string }>(`SELECT id::text AS id FROM public.sources WHERE url = $1 OR title = $2`, [u, m]);
      assertEquals([j.status, j.detail.error, rows.length, j.detail.landed_shared, j.detail.decision.outcome, j.detail.actions], ["failed", IN_LIB.noTarget, 1, true, "shared", ["retry"]], JSON.stringify(j));
      return { m, u, path, at, id, sid: rows[0].id };
    };
    const retry = async (id: string) => {
      const r = await call("ANN", "POST", `/workbench/intake/jobs/add/${id}/retry`);
      assertEquals(r.status, 202, r.text);
      return await jobOf("ANN", id);
    };
    const shared = (m: string, u: string) => one(`SELECT count(*)::int AS n FROM public.sources WHERE url = $1 OR title = $2`, [u, m]);

    // the document is still away: it is in the shared library, and the job says so; nothing was read again (a file's bytes are taken away first)
    const a = await half();
    await sql(`DELETE FROM public.import_job_payloads WHERE job_id = $1::uuid`, [a.id]);
    const n = await fetches(a.m);
    let j = await retry(a.id);
    assertEquals([j.status, j.detail.error, await shared(a.m, a.u), await fetches(a.m)], ["failed", IN_LIB.noTarget, 1, n]);
    // it is withdrawn there afterwards: the same job, read again, does not say any more that it is in the library
    await retract(a.sid);
    j = await jobOf("ANN", a.id);
    assertEquals([j.status, j.detail.error], ["failed", IN_LIB.withdrawn]);

    // the document is back: Retry adds it, and only that
    const b = await half();
    await sql(`DELETE FROM public.import_job_payloads WHERE job_id = $1::uuid`, [b.id]);
    const back = await call("ANN", "POST", "/workbench/documents/restore", { path: b.at });
    assertEquals(back.status, 200, back.text);
    assertEquals(await fetches(b.m), kind === "link" ? 1 : 0);
    j = await retry(b.id);
    assertEquals([j.status, j.detail.error, j.detail.source_id, await shared(b.m, b.u), await fetches(b.m)], ["done", null, b.sid, 1, kind === "link" ? 1 : 0], JSON.stringify(j));
    assert((await sourcesOf("ANN", (await refineryOf(b.path))!)).some((s) => s.source_id === b.sid && s.state === "active"), "it is a source there now");

    // the document is back, and the source was withdrawn meanwhile: added to nothing
    const c = await half();
    await retract(c.sid);
    assertEquals((await call("ANN", "POST", "/workbench/documents/restore", { path: c.at })).status, 200);
    j = await retry(c.id);
    assertEquals([j.status, j.detail.error, await fetches(c.m)], ["failed", IN_LIB.withdrawn, kind === "link" ? 1 : 0]);
    assert(!(await sourcesOf("ANN", (await refineryOf(c.path))!)).some((s) => s.source_id === c.sid), "not a source there");
    assertEquals(await one(`SELECT count(*)::int AS n FROM public.refinery_members WHERE member_ref = $1`, [c.sid]), 0);

    // a job that is being added again cannot be cancelled (its item is shared), and one that the workbench's restart stopped there says what is known
    await sql(`UPDATE public.import_jobs SET status = 'queued', error = NULL WHERE id = $1::uuid`, [a.id]);
    await sql(`UPDATE public.sources SET retraction_committed_at = NULL, unlinked_at = NULL WHERE id = $1::uuid`, [a.sid]);
    assertEquals((await call("ANN", "GET", `/workbench/intake/jobs/add/${a.id}`)).json.job.detail.actions, []);
    const x = await call("ANN", "POST", `/workbench/intake/jobs/add/${a.id}/cancel`);
    assertEquals([x.status, (await sql(`SELECT status FROM public.import_jobs WHERE id = $1::uuid`, [a.id]))[0].status], [409, "queued"], x.text);
    await sweepStaleJobs({ query: sql } as unknown as Db);
    j = await jobOf("ANN", a.id);
    assertEquals([j.status, j.detail.error], ["failed", IN_LIB.unknown]);
  }});
}

Deno.test({ name: "AP12: a shared page that was retracted is not added to a document or an idea; the address is read and judged again", ...opts, fn: async () => {
  for (const to of [{ refinery_id: await idea(ANN, `AP12 ${R}`) }, { path: await document("ANN", `AP12 ${R}`) }] as To[]) {
    const at = async () => to.refinery_id ?? (await refineryOf(to.path!))!;
    // the page as it reads now differs from the retracted one, and the address is written another way: a new source, judged on its own
    const m = `ap12${rnd()}`, u = `${TARGET}/live/${m}?score=high`;
    const old = (await links("ANN", "everyone", u)).items[0].landed.id;
    // while it is active the very same import adds it as it is, with no fetch: so the case below is about the retraction alone
    const other = await idea(ANN, `AP12 other ${rnd()}`);
    const as = await links("ANN", "everyone", `${u}#again`, { refinery_id: other });
    assertEquals([as.items[0].landed.id, await fetches(m)], [old, 1], JSON.stringify(as));
    await retract(old);
    const b = await links("ANN", "everyone", `${u}#now`, to);
    assertEquals([b.items[0].job.status, b.items[0].landed?.kind, b.items[0].decision?.outcome, await fetches(m)], ["done", "shared", "shared", 2], JSON.stringify(b));
    assert(b.items[0].landed.id !== old, "not the retracted one");
    const have = (await sourcesOf("ANN", await at())).map((s) => s.source_id);
    assertEquals([have.includes(b.items[0].landed.id), have.includes(old)], [true, false]);
    // the same page word for word: the library folds it into the row that was retracted, so nothing is added and the job says that it was removed
    const w = page(`ap12same${rnd()}`, true);
    const gone = (await links("ANN", "everyone", w)).items[0].landed.id;
    await retract(gone);
    const c = await links("ANN", "everyone", w, to);
    assertEquals([c.items[0].job.status, c.items[0].job.error], ["failed", IN_LIB.withdrawn], JSON.stringify(c));
    assert(!(await sourcesOf("ANN", await at())).some((s) => s.source_id === gone));
  }
}});

Deno.test({ name: "AP13: the look at a paste tells what is there already, never of another person's private copy, and writes nothing", ...opts, fn: async () => {
  const mine = await idea(ANN, `AP13 ${R}`), bobs = await idea(BOB, `AP13 bob ${R}`), empty = await idea(ANN, `AP13 empty ${R}`);
  const u = (x: string, pass = false) => page(`ap13${x}${R}`, pass);
  const shared = u("shared", true), own = u("own"), held = u("held"), bobOwn = u("bobown"), bobHeld = u("bobheld"), nobody = u("nobody");
  await links("BOB", "everyone", shared);
  await links("ANN", "only_me", own); await links("ANN", "only_me", held, { refinery_id: mine });
  await links("BOB", "only_me", bobOwn); await links("BOB", "only_me", bobHeld, { refinery_id: bobs });
  const list = [shared, own, held, bobOwn, bobHeld, nobody, "not a link", `${nobody}#top`];
  const rows = () => sql(`SELECT (SELECT count(*) FROM public.import_batches)::int AS b, (SELECT count(*) FROM public.import_batch_items)::int AS i, (SELECT count(*) FROM public.import_jobs)::int AS j`);
  const before = await rows(), asked = await fetches("ap13");
  const look = async (sees: Sees, more: J = {}, who: Who = "ANN", text = list.join("\n")) => {
    const r = await call(who, "POST", "/workbench/intake/batch/check", { who_sees: sees, text, ...more });
    assertEquals(r.status, 200, r.text);
    return r.json.lines as J[];
  };
  const short = (l: J[]) => l.map((x) => `${x.position} ${x.outcome} ${x.known} ${x.repeats}`);
  const NEW = ["4 job null null", "5 job null null", "6 job null null", "7 left_out null null", "8 skipped null 6"];
  for (const sees of ["only_me", "everyone"] as Sees[]) {
    assertEquals(short(await look(sees)), ["1 skipped shared null", "2 skipped own null", "3 skipped held null", ...NEW], sees);
    assertEquals(short(await look(sees, { skip_known: false })), [sees === "everyone" ? "1 skipped shared null" : "1 job shared null", "2 job own null", "3 job held null", ...NEW], sees);
    assertEquals(short(await look(sees, { refinery_id: mine })), ["1 job null null", "2 job null null", "3 skipped held null", ...NEW], "in an idea: what is a source of it");
    assertEquals(short(await look(sees, { refinery_id: empty })).slice(0, 6), [1, 2, 3, 4, 5, 6].map((n) => `${n} job null null`));
  }
  // another person's copy, in their library or in their idea, and no copy at all: one answer, letter by letter; and the same for the administrator
  for (const who of ["ANN", "CAROL"] as const) for (const more of [{}, { skip_known: false }, { ...(who === "ANN" ? { refinery_id: mine } : {}) }] as J[]) {
    const [a, b, c] = await Promise.all([bobOwn, bobHeld, nobody].map(async (t) => JSON.stringify(await look("everyone", more, who, t))));
    assertEquals([a, b], [c, c], who);
  }
  // another person's place is a missing one
  const no = await Promise.all([bobs, MISSING].map((refinery_id) => call("ANN", "POST", "/workbench/intake/batch/check", { who_sees: "only_me", text: list[0], refinery_id })));
  assertEquals([no[0].status, no[0].text], [no[1].status, no[1].text]);
  assertEquals(no[0].status, 404);
  assertEquals([await rows(), await fetches("ap13")], [before, asked], "nothing was written or fetched");
  // and in time: the middle of 60 looks each, taken in turn. Both ask the same one statement; the numbers are printed, and the bound is loose because the lab is shared
  const took: Record<string, number[]> = { theirs: [], none: [] };
  for (let k = 0; k < 60; k++) for (const [name, t] of [["theirs", bobOwn], ["none", nobody]]) { const s = performance.now(); await look("only_me", {}, "ANN", t); took[name].push(performance.now() - s); }
  const mid = (x: number[]) => x.sort((p, q) => p - q)[30];
  console.log(`AP13TIME another person's ${mid(took.theirs).toFixed(2)} ms, nobody's ${mid(took.none).toFixed(2)} ms`);
  assert(Math.abs(mid(took.theirs) - mid(took.none)) < 25, "no difference to see");
  // the import does what the look said, with the switch on and off
  const said = await look("only_me", { skip_known: false }, "ANN", [shared, own, held].join("\n"));
  const r = await call("ANN", "POST", "/workbench/intake/batch", { who_sees: "only_me", text: [shared, own, held].join("\n"), skip_known: false });
  assertEquals(r.json.items.map((i: J) => i.outcome), said.map((x) => x.outcome));
  await batchDone("ANN", r.json.id);
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.library_private_items WHERE owner_sub = $1 AND url = $2`, [ANN, own]), 2, "a second copy, because it was asked for");
  const on = await links("ANN", "only_me", list.join("\n"));
  assertEquals([on.totals.jobs, on.totals.skipped, on.totals.left_out], [3, 4, 1]);
  const job = await jobOf("ANN", on.items[3].job.id);
  assertEquals(job.detail.batch_totals, { lines: 8, skipped: 4, left_out: 1 }, "the job's row knows how many were sent with it");
}});

// the tables that may hold a kept source's words after a run: its owner's rows, each read through its owner's rule (AP5, and the reads below)
const OWNERS_TABLES = ["held_source_chunks", "held_source_revisions", "held_sources", "import_batch_items", "import_batches", "import_jobs", "research_jobs", "research_private_reports"];
Deno.test({ name: "AP10: PRIVACY after research - a run by hand or by itself reads and cites what is kept for one person; nobody else gets a word of it", ...opts, fn: async () => {
  const RS = env("AP_RS").replace(/\/+$/, "");
  assert(RS, "the lab runs the real research service");
  const agency = "http://agency.lab.gov:8080"; // a public body's page clears the research check on its own: the one a run used to move
  const doc = await document("ANN", `AP10 doc ${R}`), own = await idea(ANN, `AP10 idea ${R}`);
  const kept: { mark: string; id: string; what: string }[] = [];
  for (const [at, to] of [["document", { path: doc }], ["idea", { refinery_id: own }]] as [string, To][]) {
    for (const sees of ["only_me", "everyone"] as Sees[]) {
      const mark = `apr${rnd()}`;
      const b = await links("ANN", sees, `${agency}/page/${mark}`, to);
      assertEquals([b.items[0].landed.kind, b.items[0].job.status], ["held", "held"], JSON.stringify(b));
      kept.push({ mark, id: b.items[0].landed.id, what: `${sees === "only_me" ? "Only me" : "Everyone, kept private"}, link, ${at}` });
      const f = `apr${rnd()}`;
      kept.push({ mark: f, id: (await files("ANN", sees, [[`${f}.pdf`, pdf(f, false)]], to)).items[0].landed.id, what: `${sees === "only_me" ? "Only me" : "Everyone, kept private"}, file, ${at}` });
    }
    // and one whose address was removed from the library after it was kept
    const gone = `apr${rnd()}`, url = `${agency}/page/${gone}`;
    kept.push({ mark: gone, id: (await links("ANN", "only_me", url, to)).items[0].landed.id, what: `Only me, link removed from the library, ${at}` });
    await sql(`INSERT INTO public.source_tombstones (source_id, url, url_key, title, reason_type, eraser_kind, original_context) VALUES (gen_random_uuid(), $1, public.contract_url_key($1), 'gone', 'debunked', 'user', '{}'::jsonb)`, [url]);
  }
  const docIdea = await refineryOf(doc);
  assert(docIdea);
  const Q = "Research on the mechanism of vestibular motion sickness: what do studies show?";
  const seed = { url: `https://www.example.org/ap10-${R}`, title: "A public survey", content: `Survey ${R}. ` + "A public survey measured motion sickness in forty travellers and reported it in detail. ".repeat(8) };
  const start = async (refinery: string, byHand: boolean, seeds: unknown[]) => {
    const id = crypto.randomUUID();
    await sql(`INSERT INTO public.research_jobs (id, status, origin, caller, query, branch_kind, refinery_id, inlet_ref, options, request_kind)
      VALUES ($1::uuid, 'queued', $2, $3, $4, $5, $6::uuid, jsonb_build_object('kind', $7::text, 'id', $6::text), $8::jsonb, $9)`,
      [id, byHand ? "workspace" : "mattermost", byHand ? "workspace" : "idea-engagement", Q, byHand ? "root" : "idea", refinery, byHand ? "refinery" : "idea",
        JSON.stringify({ sources_only: true, seed_sources: seeds }), byHand ? "direct" : "personal"]);
    if (byHand) await sql(`INSERT INTO public.research_prompts (job_id, owner_sub, actor_sub, prompt) VALUES ($1::uuid, $2, $2, $3) ON CONFLICT (job_id) DO NOTHING`, [id, ANN, Q]);
    return id;
  };
  // An administrator's trail lists what was removed from the library, by its address: this test planted those two rows, and they are there before any
  // run. Each is one entry, and a run adds none (counted below).
  const TRAIL = "/workbench/contract/trail";
  const count = (t: string, k: { mark: string; id: string }) => t.split(k.mark).length + t.split(k.id).length - 2;
  const removed = new Map<string, number>();
  { const t = (await call("CAROL", "GET", TRAIL)).text; for (const k of kept) if (count(t, k)) removed.set(k.mark, count(t, k)); }
  assertEquals([...removed.keys()].sort(), kept.filter((k) => k.what.includes("removed from the library")).map((k) => k.mark).sort());
  // by hand from the document, by itself from the idea; and one with no other source than the kept ones. One after another: the two that bring the
  // same public page would else both look for it and both add it (find_or_create_source looks, then inserts; so it was before this item)
  const runs: string[] = [], jobs: { id: string; status: string; error: string | null; result: J }[] = [];
  for (const [refinery, byHand, seeds] of [[docIdea, true, [seed]], [own, false, [seed]], [own, false, []]] as [string, boolean, unknown[]][]) {
    const id = await start(refinery, byHand, seeds);
    runs.push(id);
    jobs.push(await until(async () => {
      const [x] = await sql<{ id: string; status: string; error: string | null; result: J }>(`SELECT id::text AS id, status, error, result FROM public.research_jobs WHERE id = $1::uuid`, [id]);
      return ["done", "error"].includes(x.status) ? x : null;
    }, "the run", 180));
  }
  assertEquals(jobs.map((j) => [j.status, j.error]), jobs.map(() => ["done", null]));
  const marks = kept.map((k) => k.mark);
  const has = (t: string) => kept.filter((k) => t.includes(k.mark) || t.includes(k.id)).map((k) => k.what);
  // who else reads them: every read of the workbench, the source by its id, and the research service itself
  const lists = await listReads();
  const leaks: string[] = [];
  for (const who of ["BOB", "CAROL"] as const) {
    const paths = [...lists, ...kept.flatMap((k) => [`/workbench/contract/sources/${k.id}/reader`, `/workbench/contract/references/${k.id}`, `/workbench/contract/sources/${k.id}/quality`]),
      ...marks.flatMap((m) => [`/workbench/contract/search?q=${m}`, `/workbench/contract/timeline?q=${m}`]), ...runs.flatMap((id) => [`/workbench/contract/research/runs/${id}`, `/workbench/contract/sessions/${id}`, `/workbench/contract/sessions/${id}/flow`])];
    for (const p of paths) {
      const r = await call(who, "GET", p);
      if (r.status !== 200) continue;
      const t = p.includes("?q=") ? JSON.stringify({ ...r.json, query: 0, q: 0, search: 0 }) : r.text;
      const seen = who === "CAROL" && p === TRAIL ? kept.filter((k) => count(t, k) !== (removed.get(k.mark) ?? 0)).map((k) => k.what) : has(t);
      for (const w of seen) leaks.push(`${who} reads "${w}" at ${p.replace(/[0-9a-f-]{36}|apr[0-9a-f]{10}/g, "{x}")}`);
    }
    for (const p of [...runs.flatMap((id) => ["", "/tree", "/events", "/stream"].map((x) => `/research/jobs/${id}${x}`)), "/research/jobs?limit=100"]) {
      const r = await fetch(RS + p, { headers: { "x-brain-key": env("AP_RS_KEY"), "x-on-behalf-of": who === "BOB" ? BOB : CAROL }, signal: AbortSignal.timeout(30_000) });
      for (const w of has(await r.text())) leaks.push(`${who} reads "${w}" at the research service, ${p.replace(/[0-9a-f-]{36}/, "{x}")}`);
    }
  }
  for (const l of [...new Set(leaks)]) console.log(`AP10LEAK ${l}`);
  // the database: every table, every column
  const tables = (await sql<{ t: string }>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)).map((x) => x.t);
  assert(tables.length > 80, String(tables.length));
  const holding: string[] = [];
  for (const t of tables) if (await one(`SELECT count(*)::int AS n FROM public."${t}" x WHERE x::text ~ $1`, [`(${marks.join("|")})`])) holding.push(t);
  const found = holding.filter((t) => t !== "source_tombstones"); // the removed address is the test's own row
  console.log(`AP10TABLES ${found.join(" ")}`);
  assertEquals([...new Set(leaks)], [], "nobody else reads a word");
  assertEquals(found.filter((t) => !OWNERS_TABLES.includes(t)), [], "no shared table holds a word");
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.held_sources h JOIN public.refinery_user_sources u ON u.source_id = h.id AND u.status = 'held' WHERE h.id = ANY($1::uuid[])`, [kept.map((k) => k.id)]), kept.length, "every one is kept where it was");
  assertEquals(await one(`SELECT count(*)::int AS n FROM public.sources WHERE url = $1`, [seed.url]), 1, "the public source of the same runs is shared, as before");
  // the owner: the run read them, says what it did with each, and the report shows them
  for (const j of jobs) {
    const mine = kept.filter((k) => k.what.endsWith(j.id === runs[0] ? "document" : "idea"));
    assertEquals(mine.filter((k) => !j.result.prose.includes(k.mark)).map((k) => k.what), [], "the report has each of them");
    assertEquals(j.result.fold.held.map((h: J) => h.id).sort(), mine.map((k) => k.id).sort());
    for (const h of j.result.fold.held) assert(h.outcome === "held_kept" && h.reason.endsWith("it stays private to its owner"), JSON.stringify(h));
  }
  assertEquals(jobs.flatMap((j) => j.result.fold.held).filter((h: J) => h.total >= h.floor && h.supports > 0).length > 0, true, "one at least clears the research check: the case a run used to move");
  for (const [id, at] of [[docIdea, "document"], [own, "idea"]] as [string, string][]) {
    const r = await call("ANN", "GET", `/workbench/contract/ideas/${id}`);
    assertEquals(kept.filter((k) => k.what.endsWith(at) && !r.json.report.prose.includes(k.mark)).map((k) => k.what), [], `the ${at}'s report, as its owner reads it`);
  }
  await pool?.end();
}});

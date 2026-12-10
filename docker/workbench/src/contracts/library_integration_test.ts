// deno test src/contracts/library_integration_test.ts - the two shared-library reads behind Home's library cards
// (rwr-home round 4) over a REAL database: contract/library/waiting-claims and contract/library/recent.
//
// SKIPPED unless CONTRACT_TEST_DB_HOST is set. contract-test/run-contract-tests.ps1 runs it beside integration_test.ts
// in its disposable lab (the real initdb chain, fixtures.sql). Never point it at a live database: it plants and removes
// rows (every row it plants carries this run's marker and is deleted at the end).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { Hono } from "hono";
import { poolDb } from "./db.ts";
import { RegistryReader } from "./registry.ts";
import { createContractApp } from "./app.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import { chunkText } from "../util/chunk.ts";
import { identitySeam, seamDeps } from "../middleware/identity.ts";
import { LibraryTopics, RecentSources, WaitingClaims } from "./schemas/library.ts";

const HOST = Deno.env.get("CONTRACT_TEST_DB_HOST");
const ignore = !HOST;
const pool = HOST
  ? new Pool({
    hostname: HOST, port: Number(Deno.env.get("CONTRACT_TEST_DB_PORT") ?? 5432), database: "openbrain",
    user: Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres", password: Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "",
  }, 4, true)
  : null;
const db = pool ? poolDb(pool) : null;
const app = db
  ? createContractApp({
    db, registry: new RegistryReader(db, 0), scorer: unavailableScorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
    embed: () => Promise.resolve(Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))), streamPollMs: 20, log: () => {},
  })
  : null;
const front = app ? new Hono() : null;
if (front) {
  const env = (k: string) => ({ WORKSPACE_IDENTITY_HEADER: "X-Test-Sub" } as Record<string, string>)[k];
  front.use("*", identitySeam(seamDeps(null, env)));
  front.route("/", app!);
}
const t = (name: string, fn: () => Promise<void>) => Deno.test({ name, ignore, fn, sanitizeOps: false, sanitizeResources: false });
const sql = <T = Record<string, unknown>>(text: string, args: unknown[] = []) => db!.query<T>(text, args);
const MARK = `lib-${crypto.randomUUID().slice(0, 8)}`;
async function get(path: string, as = "user-a") {
  const r = await front!.request("/workbench/contract/library" + path, { headers: { "X-Test-Sub": as } });
  return { status: r.status, json: await r.json() as Record<string, any> };
}

async function source(title: string, opts: { suppressed?: boolean; ageDays?: number } = {}) {
  const id = crypto.randomUUID();
  await sql(
    `INSERT INTO public.sources (id, url, title, content, created_at, retraction_committed_at)
     VALUES ($1, $2, $3, 'body', now() - make_interval(days => $4::int), CASE WHEN $5::boolean THEN now() ELSE NULL END)`,
    [id, `https://example.org/${MARK}/${id}`, `${MARK} ${title}`, opts.ageDays ?? 0, !!opts.suppressed],
  );
  return id;
}
async function claim(text: string, edges: [string, string][]) {
  const id = crypto.randomUUID();
  await sql(`INSERT INTO public.claims (id, text) VALUES ($1, $2)`, [id, `${MARK} ${text}`]);
  for (const [src, kind] of edges) await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, $3)`, [id, src, kind]);
  return id;
}
async function baseline() {
  const w = await get("/waiting-claims?limit=50");
  return w.json.total as number;
}
async function cleanup() {
  await sql(`DELETE FROM public.claims WHERE text LIKE $1`, [`${MARK}%`]);
  await sql(`DELETE FROM public.sources WHERE title LIKE $1`, [`${MARK}%`]);
}

t("waiting-claims: exactly the active, uncontradicted claims with one active source; the same for every user", async () => {
  try {
    const before = await baseline();
    const a = await source("A");
    const b = await source("B");
    const gone = await source("gone", { suppressed: true });
    const one = await claim("one source", [[a, "states"]]);
    await claim("two sources", [[a, "states"], [b, "corroborates"]]);
    await claim("one active plus one suppressed", [[a, "states"], [gone, "states"]]); // still one ACTIVE source: waits
    await claim("only a suppressed source", [[gone, "states"]]); // no active source: not "waiting"
    await claim("contradicted", [[a, "states"], [b, "contradicts"]]);
    const retracted = await claim("retracted", [[a, "states"]]);
    await sql(`UPDATE public.claims SET status = 'retracted' WHERE id = $1`, [retracted]);
    const r = await get("/waiting-claims?limit=50");
    assertEquals(r.status, 200);
    assert(WaitingClaims.safeParse(r.json).success);
    // one source (new), one active plus one suppressed (new): two new waiting claims; the others do not count
    assertEquals(r.json.total, before + 2);
    const mine = (r.json.claims as { id: string; text: string }[]).filter((c) => c.text.startsWith(MARK));
    assertEquals(mine.map((c) => c.text.slice(MARK.length + 1)).sort(), ["one active plus one suppressed", "one source"]);
    assert(mine.some((c) => c.id === one));
    // another user reads the same rows
    const o = await get("/waiting-claims?limit=50", "user-b");
    assertEquals(o.json, r.json);
  } finally {
    await cleanup();
  }
});

t("waiting-claims: a live-like volume - the total is exact past the page, the page is the limit, newest first", async () => {
  try {
    const before = await baseline();
    const s = await source("volume");
    await sql(
      `INSERT INTO public.claims (id, text, created_at)
       SELECT gen_random_uuid(), $1 || ' v' || g, now() - make_interval(secs => g) FROM generate_series(1, 3000) g`,
      [MARK],
    );
    await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) SELECT id, $1, 'states' FROM public.claims WHERE text LIKE $2`, [s, `${MARK} v%`]);
    const r = await get("/waiting-claims?limit=5");
    assertEquals(r.json.claims.length, 5);
    assertEquals(r.json.total, before + 3000);
    const times = (r.json.claims as { created_at: string }[]).map((c) => Date.parse(c.created_at));
    assertEquals([...times].sort((x, y) => y - x), times);
    const big = await get("/waiting-claims?limit=500"); // the cap is 50
    assertEquals(big.json.claims.length, 50);
    assertEquals(big.json.total, before + 3000);
  } finally {
    await cleanup();
  }
});

t("recent: the active sources first added in the window with their titles, the exact totals, never a suppressed or old one", async () => {
  try {
    const base = await get("/recent?days=7&limit=50");
    const base60 = await get("/recent?days=60&limit=1");
    assert(RecentSources.safeParse(base.json).success);
    const s1 = await source("new one");
    await source("new two");
    await source("suppressed", { suppressed: true });
    await source("old", { ageDays: 30 });
    await claim("fresh claim", [[s1, "states"]]);
    const r = await get("/recent?days=7&limit=50");
    assertEquals(r.status, 200);
    assertEquals(r.json.days, 7);
    assertEquals(r.json.sources_total, base.json.sources_total + 2);
    assertEquals(r.json.claims_total, base.json.claims_total + 1);
    const titles = (r.json.sources as { title: string }[]).map((x) => x.title).filter((x) => x.startsWith(MARK)).sort();
    assertEquals(titles, [`${MARK} new one`, `${MARK} new two`]);
    // a wider window includes the old one; the page is capped but the total is not
    const w = await get("/recent?days=60&limit=1");
    assertEquals(w.json.sources.length, 1);
    assertEquals(w.json.sources_total, base60.json.sources_total + 3);
    // the same for another user
    const o = await get("/recent?days=7&limit=50", "user-b");
    assertEquals(o.json, r.json);
  } finally {
    await cleanup();
  }
});

t("a claim linked to a PRIVATE idea report is in neither read, for anyone; a shared single-source claim is (the control)", async () => {
  try {
    const w0 = await get("/waiting-claims?limit=50");
    const r0 = await get("/recent?days=7&limit=50");
    const src = await source("private-src");
    // user B's private idea report and a claim drawn from it, backed by ONE active source (slot 390: the claim stays in public.claims)
    const rep = crypto.randomUUID();
    // rw-private-report-claims (slot 570): a private report's claim is filed private (its link guard refuses linking a
    // shared claim); before 570, the 390 shape - a shared claim linked back
    const has570 = (await sql<{ ok: boolean }>(`SELECT to_regprocedure('public.private_report_claim_file(text,uuid,text,uuid,text,text,integer,vector,jsonb)') IS NOT NULL AS ok`))[0].ok;
    if (has570) {
      const job = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query) VALUES ('done', 'manual', $1) RETURNING id::text AS id`, [`${MARK} private job`]))[0].id;
      await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, job_id, title, content) VALUES ($1, $2, 'user-b', $3, $4, 'private report body')`, [rep, `${MARK}-key`, job, `${MARK} private report`]);
      const f = (await sql<{ id: string }>(`SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL) f`, [`${MARK}-key`, job, `${MARK} PRIVATE-B idea claim`]))[0].id;
      await sql(`SELECT public.private_report_claim_edge($1::uuid, $2::uuid, 'states', 1.0)`, [f, src]);
    } else {
      const priv = await claim("PRIVATE-B idea claim", [[src, "states"]]);
      await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES ($1, $2, 'user-b', $3, 'private report body')`, [rep, `${MARK}-key`, `${MARK} private report`]);
      await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, priv]);
    }
    for (const who of ["user-a", "user-b", "user-c"]) {
      const w = await get("/waiting-claims?limit=50", who);
      assertEquals(w.json.total, w0.json.total, `${who}: the waiting total must not move for a private claim`);
      assert(!JSON.stringify(w.json).includes("PRIVATE-B"), `${who}: no private claim text`);
      const r = await get("/recent?days=7&limit=50", who);
      assertEquals(r.json.claims_total, r0.json.claims_total, `${who}: claims_total must not count a private claim`);
    }
    // control: the same claim shape WITHOUT a private-report link moves both numbers
    await claim("shared control claim", [[src, "states"]]);
    const w1 = await get("/waiting-claims?limit=50");
    const r1 = await get("/recent?days=7&limit=50");
    assertEquals(w1.json.total, w0.json.total + 1);
    assertEquals(r1.json.claims_total, r0.json.claims_total + 1);
    assert(JSON.stringify(w1.json).includes("shared control claim"));
  } finally {
    await sql(`DELETE FROM public.research_private_reports WHERE research_key LIKE $1`, [`${MARK}%`]);
    await cleanup();
  }
});

t("recent: no user's private material is in the answer (a held source and a private report are not rows of sources)", async () => {
  try {
    const r = await get("/recent?days=90&limit=50");
    const claimsText = JSON.stringify(r.json);
    assert(!/held_sources|research_private/.test(claimsText));
    const rows = await sql<{ n: number | bigint }>(
      `SELECT count(*) AS n FROM public.sources s WHERE EXISTS (SELECT 1 FROM public.research_private_reports p WHERE p.id = s.id)`,
    );
    assertEquals(Number(rows[0].n), 0); // a private report never lives in sources, so this read cannot show one
  } finally {
    await cleanup();
  }
});

// ---- rwr-lib-discover: contract/library/topics ----
async function leafPage(sourceId: string, links: string[] = []) {
  const slug = `content/source/${sourceId}`;
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'source', $2, 'b', $3::jsonb)`, [slug, `${MARK} leaf`, JSON.stringify(links)]);
  return slug;
}
async function topicPage(name: string, cls: "entity" | "notebook", links: string[]) {
  const slug = cls === "entity" ? `content/tool/${MARK}-${name}` : `content/notebooks/${MARK}-${name}/${MARK}-${name}`;
  await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, $2, $3, 'b', $4::jsonb)`, [slug, cls, `${MARK} ${name}`, JSON.stringify(links)]);
  return slug;
}
async function cleanupPages() {
  await sql(`DELETE FROM public.wiki_pages WHERE title LIKE $1`, [`${MARK}%`]);
  await cleanup();
}
const mineTopics = (j: Record<string, any>) => (j.topics as { slug: string; title: string; sources: number; not_active: number; page_class: string }[]).filter((x) => x.title.startsWith(MARK));

t("topics: the topic pages with the most active sources first; either link direction counts; a hidden source is a count, not material; a topic with no source is absent", async () => {
  try {
    const base = await get("/topics?limit=300");
    assert(LibraryTopics.safeParse(base.json).success);
    const a1 = await source("a1"), a2 = await source("a2"), a3 = await source("a3"), gone = await source("gone", { suppressed: true });
    const l1 = await leafPage(a1), l2 = await leafPage(a2), l3 = await leafPage(a3), lg = await leafPage(gone);
    const big = await topicPage("big", "entity", [l1, l2, lg]); // the topic page links its sources
    await topicPage("hub", "notebook", [l3]);
    await topicPage("empty", "entity", []); // no source: not a topic of the map
    const reverse = await topicPage("reverse", "entity", []);
    await sql(`UPDATE public.wiki_pages SET links = $2::jsonb WHERE slug = $1`, [l3, JSON.stringify([reverse])]); // the SOURCE page links the topic
    await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'thought', $2, 'b', $3::jsonb)`, [`content/thought/${MARK}`, `${MARK} thought`, JSON.stringify([l1])]);
    const r = await get("/topics?limit=300");
    assertEquals(r.status, 200);
    assert(LibraryTopics.safeParse(r.json).success);
    assertEquals(r.json.total, base.json.total + 3); // big, hub, reverse
    const mine = mineTopics(r.json);
    const by = Object.fromEntries(mine.map((x) => [x.title.slice(MARK.length + 1), x]));
    assertEquals(by.big.sources, 2);
    assertEquals(by.big.not_active, 1);
    assertEquals(by.big.slug, big);
    assertEquals(by.hub.sources, 1);
    assertEquals(by.hub.page_class, "notebook");
    assertEquals(by.reverse.sources, 1);
    assertEquals(by.empty, undefined);
    // the order: most sources first, then slug
    const order = (r.json.topics as { sources: number; slug: string }[]);
    for (let i = 1; i < order.length; i++) assert(order[i - 1].sources > order[i].sources || (order[i - 1].sources === order[i].sources && order[i - 1].slug < order[i].slug));
    // no title of the hidden source anywhere in the answer; the same answer for another user
    assert(!JSON.stringify(r.json).includes(`${MARK} gone`));
    const o = await get("/topics?limit=300", "user-b");
    assertEquals(o.json, r.json);
  } finally {
    await cleanupPages();
  }
});

t("topics: a topic whose sources are all hidden, cut loose or erased is not returned (fix round 2, F2); one active source keeps it", async () => {
  const tombs: string[] = [];
  try {
    const base = await get("/topics?limit=300");
    const hid = await source("hid", { suppressed: true });
    const cut = await source("cut", { suppressed: true }); // cut loose = a committed retraction AND unlinked_at (public.source_lifecycle_state)
    await sql(`UPDATE public.sources SET unlinked_at = now() WHERE id = $1`, [cut]);
    const erasedId = crypto.randomUUID(); // no sources row, only its tombstone: the erased state
    tombs.push(erasedId);
    await sql(
      `INSERT INTO public.source_tombstones (source_id, url, url_key, title, reason_type, eraser_kind)
       VALUES ($1, $2, public.contract_url_key($2), $3, 'deliberate', 'user')`,
      [erasedId, `https://example.org/${MARK}/${erasedId}`, `${MARK} erased`],
    );
    const live = await source("live");
    const lh = await leafPage(hid), lc = await leafPage(cut), le = await leafPage(erasedId), ll = await leafPage(live);
    await topicPage("onlyhidden", "entity", [lh]);
    await topicPage("onlycut", "entity", [lc]);
    await topicPage("onlyerased", "entity", [le]);
    await topicPage("mixed", "entity", [lh, le, ll]); // one active source: stays, the others as a count
    const r = await get("/topics?limit=300");
    assertEquals(r.status, 200);
    assert(LibraryTopics.safeParse(r.json).success);
    const by = Object.fromEntries(mineTopics(r.json).map((x) => [x.title.slice(MARK.length + 1), x]));
    // the topics returned although they have no active source (empty = none; a failure names each one that came back)
    assertEquals(["onlyhidden", "onlycut", "onlyerased"].filter((k) => by[k] !== undefined), []);
    assertEquals(by.mixed.sources, 1);
    assertEquals(by.mixed.not_active, 2);
    assertEquals(r.json.total, base.json.total + 1); // the total does not count the topics left out
  } finally {
    for (const id of tombs) await sql(`DELETE FROM public.source_tombstones WHERE source_id = $1`, [id]);
    await cleanupPages();
  }
});

t("topics: a live-like volume - the total is exact past the page, the page is the limit (cap 300), and it answers in seconds", async () => {
  try {
    const base = await get("/topics?limit=1");
    const s = await source("vol");
    await sql(
      `INSERT INTO public.wiki_pages (slug, page_class, title, body, links)
       SELECT 'content/tool/' || $1 || '-v' || g, 'entity', $1 || ' v' || g, 'b', jsonb_build_array($2::text) FROM generate_series(1, 5000) g`,
      [MARK, `content/source/${s}`],
    );
    await leafPage(s);
    const t0 = performance.now();
    const r = await get("/topics?limit=5");
    const took = performance.now() - t0;
    assertEquals(r.json.topics.length, 5);
    assertEquals(r.json.total, base.json.total + 5000);
    const big = await get("/topics?limit=9999");
    assertEquals(big.json.topics.length, 300);
    assert(took < 8000, `took ${took} ms`);
  } finally {
    await cleanupPages();
  }
});

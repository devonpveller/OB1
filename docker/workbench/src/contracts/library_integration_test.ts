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
import { Joined, JoinedDays, LibraryTopics, RecentSources, WaitingClaims } from "./schemas/library.ts";
import { LEAF_ID, LEAF_RX, LIFECYCLE_OF } from "./repo/knowledge.ts";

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
    // fix round 1: the 5,000 rows were just bulk-inserted; until autovacuum has analysed them the planner works from stale statistics and the server's own
    // statement timeout can cancel the read (seen from the second mutant run on: 'canceling statement due to statement timeout'). Analyse them here.
    await sql(`ANALYZE public.wiki_pages`).catch(() => { /* not the table owner: the planner statistics stay as autovacuum leaves them */ });
    const t0 = performance.now();
    const r = await get("/topics?limit=5");
    const took = performance.now() - t0;
    assertEquals(r.json.topics.length, 5);
    assertEquals(r.json.total, base.json.total + 5000);
    const big = await get("/topics?limit=9999");
    assertEquals(big.json.topics.length, 300);
    // the point is "seconds, not minutes" (an N-squared walk over 5,000 topics would take minutes): 30 s measures the query, not a loaded host
    // (8 s went red whenever other builds ran beside the lab; fix round 1, rwr-lib-discover-fid)
    assert(took < 30000, `took ${took} ms`);
  } finally {
    await cleanupPages();
  }
});

// ---- rwr-lib-discover-fid: contract/library/joined-days and contract/library/joined (when things joined the shared library) ----
async function sourceAt(title: string, at: string, opts: { suppressed?: boolean } = {}) {
  const id = await source(title, opts);
  await sql(`UPDATE public.sources SET created_at = $2::timestamptz WHERE id = $1`, [id, at]);
  return id;
}
async function claimAt(text: string, at: string, edges: [string, string][] = []) {
  const id = await claim(text, edges);
  await sql(`UPDATE public.claims SET created_at = $2::timestamptz WHERE id = $1`, [id, at]);
  return id;
}
// a claim filed private by `owner`'s idea report (the same shapes as the private-claim case above)
async function privateClaim(text: string, owner: string, src: string) {
  const rep = crypto.randomUUID();
  const has570 = (await sql<{ ok: boolean }>(`SELECT to_regprocedure('public.private_report_claim_file(text,uuid,text,uuid,text,text,integer,vector,jsonb)') IS NOT NULL AS ok`))[0].ok;
  if (has570) {
    const job = (await sql<{ id: string }>(`INSERT INTO public.research_jobs (status, origin, query) VALUES ('done', 'manual', $1) RETURNING id::text AS id`, [`${MARK} job ${text}`]))[0].id;
    await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, job_id, title, content) VALUES ($1, $2, $3, $4, $5, 'private report body')`, [rep, `${MARK}-key-${text}`, owner, job, `${MARK} private report`]);
    const f = (await sql<{ id: string }>(`SELECT f.id::text AS id FROM public.private_report_claim_file($1, $2::uuid, $3, NULL) f`, [`${MARK}-key-${text}`, job, `${MARK} ${text}`]))[0].id;
    await sql(`SELECT public.private_report_claim_edge($1::uuid, $2::uuid, 'states', 1.0)`, [f, src]);
    return f;
  }
  const priv = await claim(text, [[src, "states"]]);
  await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES ($1, $2, $3, $4, 'private report body')`, [rep, `${MARK}-key-${text}`, owner, `${MARK} private report`]);
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, priv]);
  return priv;
}
async function cleanupJoined() {
  await sql(`DELETE FROM public.research_private_reports WHERE research_key LIKE $1`, [`${MARK}%`]);
  await sql(`DELETE FROM public.inlet_private_sources WHERE title LIKE $1`, [`${MARK}%`]).catch(() => {});
  await cleanup();
}
const dayRow = (j: Record<string, any>, day: string) => (j.days as { day: string; sources: number; claims: number }[]).find((d) => d.day === day);
// a far-away window nobody else uses, so the rows of this run are the only ones in it
const W = { a: "2031-03-01T10:00:00Z", a2: "2031-03-01T23:59:59Z", b: "2031-03-02T00:00:00Z", c: "2031-03-04T12:00:00Z", out: "2031-03-20T12:00:00Z" };

t("joined-days: active shared sources and claims per UTC day (the day edges are UTC); a hidden source, a private claim and an out-of-range row are not counted; the same for every user", async () => {
  try {
    const s1 = await sourceAt("j1", W.a), s2 = await sourceAt("j2", W.a2), s3 = await sourceAt("j3", W.b);
    await sourceAt("jhid", W.a, { suppressed: true });
    await sourceAt("jout", W.out);
    await claimAt("jc1", W.c, [[s1, "states"]]);
    await claimAt("jc2", W.c, [[s2, "states"]]);
    const retracted = await claimAt("jretracted", W.c, [[s1, "states"]]);
    await sql(`UPDATE public.claims SET status = 'retracted' WHERE id = $1`, [retracted]);
    const pc = await privateClaim("PRIVATE-B joined claim", "user-b", s3);
    await sql(`UPDATE public.claims SET created_at = $2::timestamptz WHERE id = $1`, [pc, W.c]);
    const r = await get("/joined-days?from=2031-03-01&to=2031-03-10");
    assertEquals(r.status, 200);
    assert(JoinedDays.safeParse(r.json).success);
    assertEquals(dayRow(r.json, "2031-03-01"), { day: "2031-03-01", sources: 2, claims: 0 }); // 10:00 and 23:59:59 UTC
    assertEquals(dayRow(r.json, "2031-03-02"), { day: "2031-03-02", sources: 1, claims: 0 }); // 00:00:00 UTC is the next day
    assertEquals(dayRow(r.json, "2031-03-04"), { day: "2031-03-04", sources: 0, claims: 2 }); // the retracted and the private-report claims are not
    assertEquals(dayRow(r.json, "2031-03-20"), undefined);
    assertEquals((r.json.days as { day: string }[]).map((d) => d.day), ["2031-03-01", "2031-03-02", "2031-03-04"]);
    assertEquals([r.json.sources_total, r.json.claims_total], [3, 2]);
    assert(!JSON.stringify(r.json).includes("PRIVATE-B"));
    // the owner of the private report and a stranger read the same answer: nothing is private-aware
    for (const who of ["user-b", "user-c"]) assertEquals((await get("/joined-days?from=2031-03-01&to=2031-03-10", who)).json, r.json);
  } finally {
    await cleanupJoined();
  }
});

t("joined-days: a bad range is a 400 with a fixed sentence (malformed, not a day, reversed, over 400 days, missing)", async () => {
  for (const q of ["from=2031-03-01", "to=2031-03-01", "from=yesterday&to=today", "from=2031-02-30&to=2031-03-01", "from=2031-03-05&to=2031-03-01", "from=2030-01-01&to=2031-03-01", "from=2031-03-01&to=2031-03-01%27%3B--"]) {
    const r = await get("/joined-days?" + q);
    assertEquals(r.status, 400, q);
    assert(!/postgres|syntax|relation|sql/i.test(JSON.stringify(r.json)), q);
  }
  assertEquals((await get("/joined-days?from=2031-03-01&to=2031-03-01")).status, 200); // one day
  assertEquals((await get("/joined-days?from=2030-01-26&to=2031-03-01")).status, 200); // 400 days exactly
});

t("joined: the join moment of an active shared source or claim; EVERY other id is absent and the answer is the one a missing id gets (private, held, hidden, erased, retracted, malformed, unknown)", async () => {
  const tombs: string[] = [];
  try {
    const live = await sourceAt("jlive", W.a), hid = await sourceAt("jhidden", W.a, { suppressed: true });
    const cl = await claimAt("jclaim", W.c, [[live, "states"]]);
    const retracted = await claimAt("jretr", W.c, [[live, "states"]]);
    await sql(`UPDATE public.claims SET status = 'retracted' WHERE id = $1`, [retracted]);
    const pc = await privateClaim("PRIVATE-B joined id claim", "user-b", live);
    // another person's private SOURCE (the inlet table), a held source and an erased one: none is in public.sources
    const privSrc = crypto.randomUUID();
    await sql(`INSERT INTO public.inlet_private_sources (id, url, title, content, created_at) VALUES ($1, $2, $3, 'secret body', now())`, [privSrc, `https://mail.example.org/${MARK}/${privSrc}`, `${MARK} PRIVATE-B inbox`]).catch(() => {});
    const erased = crypto.randomUUID();
    tombs.push(erased);
    await sql(`INSERT INTO public.source_tombstones (source_id, url, url_key, title, reason_type, eraser_kind) VALUES ($1, $2, public.contract_url_key($2), $3, 'deliberate', 'user')`, [erased, `https://example.org/${MARK}/${erased}`, `${MARK} erased`]);
    const unknown = crypto.randomUUID();
    const hostile = [hid, pc, privSrc, erased, retracted, unknown, "not-an-id", "'; DROP TABLE public.sources;--", "", "   ", live.toUpperCase().slice(0, 30)];
    const good = await get(`/joined?ids=${[live, cl].join(",")}`, "user-a");
    assertEquals(good.status, 200);
    assert(Joined.safeParse(good.json).success);
    assertEquals(good.json.items, [live, cl].sort().map((id) => ({ id, kind: id === live ? "source" : "claim", joined_at: id === live ? new Date(W.a).toISOString() : new Date(W.c).toISOString() })));
    // the answer for the live ids with the hostile ones mixed in is byte-identical to the answer for the live ids alone
    const mixed = await get(`/joined?ids=${[...hostile.slice(0, 6), live, ...hostile.slice(6), cl].map(encodeURIComponent).join(",")}`, "user-a");
    assertEquals(mixed.status, 200);
    assertEquals(mixed.json, good.json);
    // hostile ids alone: an empty answer identical to what a list of only unknown ids gets, for the stranger and for the owner of the private things alike
    for (const who of ["user-a", "user-b", "user-c"]) {
      const h = await get(`/joined?ids=${hostile.map(encodeURIComponent).join(",")}`, who);
      const m = await get(`/joined?ids=${unknown},${crypto.randomUUID()}`, who);
      assertEquals(h.status, 200, who);
      assertEquals(h.json, { items: [] }, who);
      assertEquals(h.json, m.json, who);
    }
    assertEquals((await get("/joined?ids=")).json, { items: [] });
    assertEquals((await get("/joined")).json, { items: [] });
    // 200 ids is the limit; 201 is a 400 with a fixed sentence (a count, not an id, so it says nothing about any id)
    const many = (n: number) => Array.from({ length: n }, () => crypto.randomUUID()).join(",");
    assertEquals((await get(`/joined?ids=${many(200)}`)).status, 200);
    const over = await get(`/joined?ids=${many(201)}`);
    assertEquals(over.status, 400);
    assert(!JSON.stringify(over.json).includes(live));
    // a duplicate id is answered once
    assertEquals((await get(`/joined?ids=${live},${live},${live.toUpperCase()}`)).json.items.length, 1);
  } finally {
    for (const id of tombs) await sql(`DELETE FROM public.source_tombstones WHERE source_id = $1`, [id]);
    await cleanupJoined();
  }
});

// ---- rwr-lib-discover-fid fix round 1: the privacy filter of the joined reads, seen by the database (the tester's X1 and X6) ----
// Under slot 570 a private-report claim is filed in inlet_private_claims and is in no shared read at all, so the 570-shaped case above cannot tell
// a read that kept claimNotPrivate from one that dropped it. THE PRE-570 SHAPE it exists for is a PRIVATE-ONLY claim that IS in public.claims: the
// marker row (research_private_report_claims) with the claim's synthesis_id NULL. The app role can build one by inserting the marker FIRST and the
// claim row second (the link guard of init-private-report-claims.sql only refuses a marker for a claim that ALREADY exists).
async function privateOnlyInClaims(text: string, at: string, owner: string, edgeTo?: string) {
  const rep = crypto.randomUUID(), id = crypto.randomUUID();
  await sql(`INSERT INTO public.research_private_reports (id, research_key, owner_sub, title, content) VALUES ($1, $2, $3, $4, 'private body')`, [rep, `${MARK}-key-${rep}`, owner, `${MARK} private report`]);
  await sql(`INSERT INTO public.research_private_report_claims (report_id, claim_id) VALUES ($1, $2)`, [rep, id]);
  await sql(`INSERT INTO public.claims (id, text, created_at) VALUES ($1, $2, $3::timestamptz)`, [id, `${MARK} ${text}`, at]);
  if (edgeTo) await sql(`INSERT INTO public.claim_sources (claim_id, source_id, edge_type) VALUES ($1, $2, 'states')`, [id, edgeTo]);
  const chk = await sql<{ n: number | bigint }>(
    `SELECT count(*) AS n FROM public.claims c WHERE c.id = $1 AND c.synthesis_id IS NULL AND EXISTS (SELECT 1 FROM public.research_private_report_claims pc WHERE pc.claim_id = c.id)`, [id]);
  assertEquals(Number(chk[0].n), 1, "fixture: the private-only claim is in public.claims with its marker");
  return id;
}
async function cleanupPrivateOnly() {
  await sql(`DELETE FROM public.research_private_report_claims WHERE report_id IN (SELECT id FROM public.research_private_reports WHERE research_key LIKE $1)`, [`${MARK}%`]);
  await cleanupJoined();
}
const CALLERS = ["user-a", "user-b", "user-c", "admin"];
async function rawGet(path: string, as: string) {
  const r = await front!.request("/workbench/contract/library" + path, { headers: { "X-Test-Sub": as } });
  return { status: r.status, body: await r.text() };
}

t("joined (X1): a PRIVATE-ONLY claim that is in public.claims is counted by nobody and dated for nobody, its owner included; its upper-case id is absent; a MIXED claim is shared", async () => {
  try {
    const D = "2033-05-05";
    const s = await sourceAt("x1 src", `${D}T08:00:00Z`);
    const shared = await claimAt("x1 shared", `${D}T09:00:00Z`, [[s, "states"]]);
    const priv = await privateOnlyInClaims("PRIVATE-B x1 only", `${D}T10:00:00Z`, "user-b", s);
    const syn = await sourceAt("x1 synthesis", `${D}T07:00:00Z`);
    const mixed = await privateOnlyInClaims("x1 mixed", `${D}T11:00:00Z`, "user-b", s); // marked AND filed by a shared synthesis: shared knowledge (the 570 rule)
    await sql(`UPDATE public.claims SET synthesis_id = $2 WHERE id = $1`, [mixed, syn]);
    for (const who of CALLERS) {
      const d = await rawGet(`/joined-days?from=${D}&to=${D}`, who);
      assertEquals(d.status, 200, who);
      assertEquals(JSON.parse(d.body).days, [{ day: D, sources: 2, claims: 2 }], `joined-days for ${who}: the shared and the mixed claim only`);
      assertEquals((await rawGet(`/joined?ids=${priv}`, who)).body, `{"items":[]}`, `joined: the private-only claim is absent for ${who}`);
      assertEquals((await rawGet(`/joined?ids=${priv.toUpperCase()}`, who)).body, `{"items":[]}`, `joined: its upper-case form is absent for ${who}`);
      const both = JSON.parse((await rawGet(`/joined?ids=${shared},${priv},${mixed}`, who)).body);
      assertEquals((both.items as { id: string }[]).map((x) => x.id).sort(), [shared, mixed].sort(), who);
      assert(!d.body.includes("PRIVATE-B"), who);
    }
  } finally {
    await cleanupPrivateOnly();
  }
});

t("joined-days (X6): one shared claim plus the private-only claims of two people on one day: the same bytes for every caller, schema-valid, claims = 1", async () => {
  try {
    const D = "2037-03-03";
    const s = await sourceAt("x6 src", `${D}T01:00:00Z`);
    await claimAt("x6 shared", `${D}T02:00:00Z`, [[s, "states"]]);
    await privateOnlyInClaims("PRIVATE-A x6", `${D}T03:00:00Z`, "user-a", s);
    await privateOnlyInClaims("PRIVATE-B x6", `${D}T04:00:00Z`, "user-b", s);
    const bodies = new Set<string>();
    for (const who of CALLERS) {
      const r = await rawGet(`/joined-days?from=${D}&to=${D}`, who);
      assert(JoinedDays.safeParse(JSON.parse(r.body)).success, who);
      bodies.add(r.body);
    }
    assertEquals(bodies.size, 1);
    assertEquals(JSON.parse([...bodies][0]).days, [{ day: D, sources: 1, claims: 1 }]);
  } finally {
    await cleanupPrivateOnly();
  }
});

// ---- rw-discover-topics-speed: the rewritten topics statement and the shared, age-bounded topics list ----
// The base statement exactly as OB1 4e983b8d repo/library.ts topics() wrote it (the same helpers, unchanged), for the row-for-row comparison.
const BASE_TOPICS_SQL = `WITH links AS (
         SELECT s.slug AS leaf, l.target AS topic
           FROM public.wiki_pages s CROSS JOIN LATERAL jsonb_array_elements_text(s.links) AS l(target)
          WHERE s.page_class = 'source'
         UNION
         SELECT l.target AS leaf, e.slug AS topic
           FROM public.wiki_pages e CROSS JOIN LATERAL jsonb_array_elements_text(e.links) AS l(target)
          WHERE e.page_class IN ('entity', 'notebook') AND l.target ~ ${LEAF_RX}
       ), per AS (
         SELECT k.topic, ${LIFECYCLE_OF(LEAF_ID("k.leaf"))} AS lc
           FROM links k
          WHERE k.leaf ~ ${LEAF_RX}
       ), grouped AS (
         SELECT p.topic, count(*) FILTER (WHERE p.lc = 'active') AS sources, count(*) FILTER (WHERE p.lc IS DISTINCT FROM 'active') AS not_active
           FROM per p GROUP BY p.topic
          HAVING count(*) FILTER (WHERE p.lc = 'active') > 0
       )
       SELECT w.slug, w.title, w.page_class, g.sources, g.not_active, count(*) OVER () AS total
         FROM grouped g JOIN public.wiki_pages w ON w.slug = g.topic AND w.page_class IN ('entity', 'notebook')
        ORDER BY g.sources DESC, w.slug ASC
        LIMIT $1`;
// a workbench app whose topics route answers from the shared list, at most `maxAgeMs` old (as src/app.ts builds it); a NEW list per call
function cachedGet(maxAgeMs: number) {
  const a = createContractApp({
    db: db!, registry: new RegistryReader(db!, 0), scorer: unavailableScorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
    embed: () => Promise.resolve(Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))), streamPollMs: 20, log: () => {},
    topicsMaxAgeMs: maxAgeMs,
  } as Parameters<typeof createContractApp>[0]);
  const f = new Hono();
  const env = (k: string) => ({ WORKSPACE_IDENTITY_HEADER: "X-Test-Sub" } as Record<string, string>)[k];
  f.use("*", identitySeam(seamDeps(null, env)));
  f.route("/", a);
  return async (path: string, as: string | null = "user-a") => {
    const r = await f.request("/workbench/contract/library" + path, { headers: as === null ? {} : { "X-Test-Sub": as } });
    return { status: r.status, body: await r.text() };
  };
}
async function plainGet(path: string, as: string | null = "user-a") {
  const r = await front!.request("/workbench/contract/library" + path, { headers: as === null ? {} : { "X-Test-Sub": as } });
  return { status: r.status, body: await r.text() };
}
const statementRows = async (text: string, limit: number) =>
  (await sql<Record<string, unknown>>(text, [limit])).map((r) => [r.slug, r.title, r.page_class, Number(r.sources), Number(r.not_active), Number(r.total)]);
const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

t("topics (rw-discover-topics-speed): the rewritten statement equals the base statement row for row (both directions, duplicates, every lifecycle, a non-uuid leaf, a thought, a notebook)", async () => {
  const tombs: string[] = [];
  try {
    const lib = await import("./repo/library.ts") as Record<string, unknown>;
    assert(typeof lib.TOPICS_SQL === "string", "this tree exports TOPICS_SQL");
    const a1 = await source("eq a1"), a2 = await source("eq a2"), a3 = await source("eq a3"), hid = await source("eq hid", { suppressed: true });
    const cut = await source("eq cut", { suppressed: true });
    await sql(`UPDATE public.sources SET unlinked_at = now() WHERE id = $1`, [cut]);
    const erased = crypto.randomUUID();
    tombs.push(erased);
    await sql(`INSERT INTO public.source_tombstones (source_id, url, url_key, title, reason_type, eraser_kind) VALUES ($1, $2, public.contract_url_key($2), $3, 'deliberate', 'user')`, [erased, `https://example.org/${MARK}/${erased}`, `${MARK} erased`]);
    const norow = crypto.randomUUID(); // a leaf with no sources row and no tombstone
    const l1 = await leafPage(a1), l2 = await leafPage(a2), lh = await leafPage(hid), lc = await leafPage(cut), le = await leafPage(erased), ln = await leafPage(norow);
    const upper = `content/source/${a3.toUpperCase()}`; // LEAF_RX takes upper-case hex; the lifecycle reads the same source
    await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'source', $2, 'b', '[]'::jsonb)`, [upper, `${MARK} leaf`]);
    const both = await topicPage("eqboth", "entity", [l1, l2, lh, lc, le, ln, upper, "content/source/not-a-uuid", "content/source/" + a1 + "/x"]);
    await sql(`UPDATE public.wiki_pages SET links = $2::jsonb WHERE slug = $1`, [l1, JSON.stringify([both])]); // the same pair from both sides: counted once
    const nb = await topicPage("eqnb", "notebook", [l2, ln]);
    await sql(`UPDATE public.wiki_pages SET links = $2::jsonb WHERE slug = $1`, [l2, JSON.stringify([both, nb, `content/thought/${MARK}-t`, "content/tool/nowhere", l1])]);
    await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'thought', $2, 'b', $3::jsonb)`, [`content/thought/${MARK}-t`, `${MARK} thought`, JSON.stringify([l1, l2])]);
    await topicPage("eqonlynorow", "entity", [ln]);
    for (const n of [300, 120, 5, 1]) assertEquals(await statementRows(lib.TOPICS_SQL as string, n), await statementRows(BASE_TOPICS_SQL, n), `LIMIT ${n}`);
    const by = Object.fromEntries(mineTopics((await get("/topics?limit=300")).json).map((x) => [x.title.slice(MARK.length + 1), x]));
    assertEquals([by.eqboth?.sources, by.eqboth?.not_active], [3, 4]); // a1, a2, A3 active; hidden, cut, erased, no row
    assertEquals([by.eqnb?.sources, by.eqnb?.not_active], [1, 1]);
    assertEquals(by.eqonlynorow, undefined);
  } finally {
    for (const id of tombs) await sql(`DELETE FROM public.source_tombstones WHERE source_id = $1`, [id]);
    await cleanupPages();
  }
});

t("topics (rw-discover-topics-speed): alice's private claim, held source, private inlet source and private report change nothing for bob or alice; one shared list; hostile callers get today's answer", async () => {
  try {
    const shared = await source("priv shared");
    const ls = await leafPage(shared);
    await topicPage("privcontrol", "entity", [ls]);
    // bob's answer, and alice's, BEFORE any private item exists (what "never created" looks like)
    const b0 = await plainGet("/topics?limit=300", "bob");
    const a0 = await plainGet("/topics?limit=300", "alice");
    assertEquals(b0.status, 200);
    assertEquals(a0.body, b0.body);
    // alice's private items: a private-report claim on the shared source, a held source, a private inlet source
    await privateClaim("PRIVATE-ALICE topics claim", "alice", shared);
    const idea = (await sql<{ id: string }>(`INSERT INTO public.ideas (owner_sub, title) VALUES ('alice', $1) RETURNING id::text AS id`, [`${MARK} idea`]))[0].id;
    const held = crypto.randomUUID();
    await sql(`INSERT INTO public.held_sources (id, refinery_id, url, title, content, added_by) VALUES ($1, $2, $3, $4, 'held body', 'alice')`, [held, idea, `https://held.example.org/${MARK}`, `${MARK} PRIVATE-ALICE held`]);
    // a private inlet source: only the inlet move (init-inlet-owner.sql) files one; the app role may not. Either it is planted or the
    // insert is refused with 42501 - asserted, not swallowed. Refused, its id still gets a leaf page below (what a careless writer could file).
    const inlet = crypto.randomUUID();
    const inletRefused = await sql(`INSERT INTO public.inlet_private_sources (id, url, title, content, created_at) VALUES ($1, $2, $3, 'secret body', now())`, [inlet, `https://mail.example.org/${MARK}/${inlet}`, `${MARK} PRIVATE-ALICE inbox`])
      .then(() => false, (e) => { assertEquals((e as { fields?: { code?: string } }).fields?.code, "42501", `the app role's insert into inlet_private_sources failed for another reason: ${(e as Error).message}`); return true; });
    console.log(`  (private inlet source: ${inletRefused ? "the app role is refused (42501); only its id is used below" : "planted as the app role"})`);
    const report = (await sql<{ id: string }>(`SELECT id::text AS id FROM public.research_private_reports WHERE research_key LIKE $1 LIMIT 1`, [`${MARK}%`]))[0]?.id;
    // and the leaf pages a careless writer might file for them, each under a topic of its own (a guard may withhold the page: then it is simply not there)
    for (const [name, id] of [["privheld", held], ["privinlet", inlet], ["privreport", report]] as [string, string | undefined][]) {
      if (!id) continue;
      const slug = `content/source/${id}`;
      await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'source', $2, 'b', '[]'::jsonb)`, [slug, `${MARK} leaf`]).catch(() => {});
      await sql(`INSERT INTO public.wiki_pages (slug, page_class, title, body, links) VALUES ($1, 'entity', $2, 'b', $3::jsonb)`, [`content/tool/${MARK}-${name}`, `${MARK} ${name}`, JSON.stringify([slug])]).catch(() => {});
    }
    // the plain read and a fresh shared list: bob's answer is byte-identical to his answer before; alice's is the same as bob's
    const cached = cachedGet(60_000);
    for (const g of [plainGet, cached]) {
      const b1 = await g("/topics?limit=300", "bob");
      const a1 = await g("/topics?limit=300", "alice");
      assertEquals(b1.status, 200);
      assertEquals(b1.body, b0.body);
      assertEquals(a1.body, b1.body);
      assert(!/PRIVATE-ALICE|privheld|privinlet|privreport/.test(b1.body), "no private title or topic in the answer");
    }
    // one list for every caller: alice's small page never shapes bob's big one (a list keyed or shaped by the first caller is the mutant)
    const fresh = cachedGet(60_000);
    const aSmall = await fresh("/topics?limit=1", "alice");
    const bBig = await fresh("/topics?limit=300", "bob");
    assertEquals(JSON.parse(aSmall.body).topics.length, Math.min(1, JSON.parse(b0.body).topics.length));
    assertEquals(bBig.body, b0.body);
    // hostile callers: no identity, someone else's id in the query, a huge / zero / negative / non-numeric limit - the shared list answers
    // exactly what the plain read answers today (status and body)
    for (const q of ["/topics", "/topics?limit=99999", "/topics?limit=0", "/topics?limit=-5", "/topics?limit=abc", "/topics?limit=1e3", "/topics?owner_sub=alice&sub=alice&as=alice", "/topics?limit=%27%3B--"]) {
      for (const who of [null, "bob", "alice"]) {
        const p = await plainGet(q, who), c = await cached(q, who);
        assertEquals([c.status, c.body], [p.status, p.body], `${q} as ${who}`);
      }
    }
  } finally {
    await sql(`DELETE FROM public.held_sources WHERE title LIKE $1`, [`${MARK}%`]).catch(() => {});
    await sql(`DELETE FROM public.ideas WHERE title LIKE $1`, [`${MARK}%`]).catch(() => {});
    await sql(`DELETE FROM public.wiki_pages WHERE title LIKE $1`, [`${MARK}%`]);
    await cleanupJoined();
  }
});

t("topics (rw-discover-topics-speed): the shared list catches a hidden source within its bound and not before the refresh rule says; reads meanwhile are answered from the current list", async () => {
  try {
    const BOUND = 4000;
    const s1 = await source("stale one"), s2 = await source("stale two");
    const l1 = await leafPage(s1), l2 = await leafPage(s2);
    const topic = await topicPage("staletopic", "entity", [l1, l2]);
    const g = cachedGet(BOUND);
    const pick = (body: string) => (JSON.parse(body).topics as { slug: string; sources: number; not_active: number }[]).find((x) => x.slug === topic);
    const primed = performance.now();
    const first = await g("/topics?limit=300");
    assertEquals([pick(first.body)?.sources, pick(first.body)?.not_active], [2, 0]);
    await sql(`UPDATE public.sources SET retraction_committed_at = now() WHERE id = $1`, [s1]); // hide one source
    const changed = performance.now();
    // before half the bound: the list is not refreshed, the old counts are served (the rule, not a race)
    const early = await g("/topics?limit=300");
    assert(performance.now() - primed < BOUND / 2, "the early read ran before half the bound");
    assertEquals([pick(early.body)?.sources, pick(early.body)?.not_active], [2, 0]);
    // at half the bound: a background refresh starts; these reads are answered at once from the current list, never empty
    await sleepMs(Math.max(0, BOUND / 2 - (performance.now() - primed)) + 50);
    const during = await Promise.all([1, 2, 3].map(() => g("/topics?limit=300")));
    for (const d of during) {
      assertEquals(d.status, 200);
      assert(JSON.parse(d.body).topics.length > 0);
      assert(pick(d.body) !== undefined);
    }
    // within the bound of the change the hidden source is a count in not_active
    await sleepMs(Math.max(0, BOUND - (performance.now() - changed)) + 50);
    const late = await g("/topics?limit=300");
    assertEquals([pick(late.body)?.sources, pick(late.body)?.not_active], [1, 1]);
    // and the plain read agrees
    assertEquals(pick((await plainGet("/topics?limit=300")).body), pick(late.body));
  } finally {
    await cleanupPages();
  }
});

// ---- rw-discover-topics-speed fix round 2 (operator decision 2026-12-16: clear on hide / erase) - tester attempt 2's T2, through the
// workbench's own write routes: a topic whose only source is hidden, and one whose only source is erased, drop out of the SHARED list on
// the very next read (the list's bound is 60 s here, so its age cannot be what drops them); plus the race: a refresh running while the
// erase commits never puts the pre-erase list back.
async function writeRoute(method: string, path: string, body: unknown, as: string | null = null) {
  // as = null: no identity header (the unsigned branch); as = "alice": X-Test-Sub, a SIGNED-IN caller (rw-discover-follow-r2)
  const r = await front!.request("/workbench/contract" + path, { method, headers: { "content-type": "application/json", ...(as === null ? {} : { "X-Test-Sub": as }) }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) as Record<string, any> };
}
t("topics (clear on change): hiding a topic's only source and erasing another topic's only source through the workbench drop both topics from the shared list on the next read, for every caller", async () => {
  const tombs: string[] = [];
  try {
    const sh = await source("clr hide"), se = await source("clr erase"), keep = await source("clr keep");
    const th = await topicPage("clrhide", "entity", [await leafPage(sh)]);
    const te = await topicPage("clrerase", "entity", [await leafPage(se)]);
    const tk = await topicPage("clrkeep", "entity", [await leafPage(keep)]);
    const g = cachedGet(60_000);
    const has = (body: string, slug: string) => (JSON.parse(body).topics as { slug: string }[]).some((x) => x.slug === slug);
    const warm = await g("/topics?limit=300", "alice");
    assert(has(warm.body, th) && has(warm.body, te) && has(warm.body, tk), "fixture: the three topics are listed");
    // hide: the contract's suppress door (D5 stage 1)
    const h = await writeRoute("POST", `/sources/${sh}/suppress`, { reason: "clear-on-change test" });
    assertEquals(h.status, 200, JSON.stringify(h.json));
    const afterHide = await g("/topics?limit=300", "bob");
    assertEquals([has(afterHide.body, th), has(afterHide.body, tk)], [false, true], "the hidden-only topic is still in the shared list after the hide");
    // erase: suppress, sever every connection (its leaf page cites it: one blocking connection) so it is unlinked, then the erase door
    // (D5 stage 4) - tombstone written, sources row gone
    assertEquals((await writeRoute("POST", `/sources/${se}/suppress`, { reason: "clear-on-change test" })).status, 200);
    const sv = await writeRoute("POST", `/sources/${se}/sever`, { all: true });
    assertEquals([sv.status, sv.json.lifecycle], [200, "unlinked"], JSON.stringify(sv.json));
    tombs.push(se);
    const e = await writeRoute("POST", `/sources/${se}/erase`, { reason_type: "deliberate", note: "clear-on-change test", eraser: { kind: "user", user: "tester" } });
    assertEquals(e.status, 200, JSON.stringify(e.json));
    for (const who of ["alice", "bob", null]) {
      const a = await g("/topics?limit=300", who);
      assertEquals([has(a.body, th), has(a.body, te), has(a.body, tk)], [false, false, true], `as ${who}: a cleared topic is still listed`);
      assertEquals(a.body, (await plainGet("/topics?limit=300", who)).body, `as ${who}: the shared list differs from the plain read`);
    }
  } finally {
    for (const id of tombs) await sql(`DELETE FROM public.source_tombstones WHERE source_id = $1`, [id]).catch(() => {});
    await cleanupPages();
  }
});

// ---- rw-discover-follow-r2: the three call sites the first clear-on-change test did not reach. Each one is a way a hidden source could stay
// listed in the shared topics list until its bound: (1) the contract's suppress door as a SIGNED-IN caller (its own branch, inside a
// transaction, lifecycle.ts), (2) the legacy purge door DELETE /workbench/sources/:id (routes/sources.ts), (3) the legacy restore door
// POST /workbench/sources/:id/restore (a restore brings a topic back; a list that kept the hide would hide it for up to the bound).
// The legacy router runs over the workbench's own pool, which reads DB_* at import: they are set from CONTRACT_TEST_* first (as
// integration_test.ts does). The router is driven in-process at "/<id>", the way integration_test.ts drives it.
const legacy = HOST
  ? await (async () => {
    Deno.env.set("DB_HOST", HOST);
    Deno.env.set("DB_PORT", Deno.env.get("CONTRACT_TEST_DB_PORT") ?? "5432");
    Deno.env.set("DB_USER", Deno.env.get("CONTRACT_TEST_DB_USER") ?? "postgres");
    Deno.env.set("DB_PASSWORD", Deno.env.get("CONTRACT_TEST_DB_PASSWORD") ?? "");
    Deno.env.set("DB_POOL_SIZE", "2");
    Deno.env.set("WIKI_GIT_DIR", "/tmp/rwdfr2-legacy-vault"); // the Changes log is best-effort
    return await import("../routes/sources.ts");
  })()
  : null;
async function legacyCall(method: string, path: string, body: unknown) {
  const r = await legacy!.sources.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) as Record<string, any> };
}
const listed = (body: string, slug: string) => (JSON.parse(body).topics as { slug: string }[]).some((x) => x.slug === slug);

t("topics (clear on change, signed in): a SIGNED-IN caller's hide through the contract's suppress door drops the topic from the shared list on the next read, for every caller", async () => {
  let sh = "";
  try {
    sh = await source("sig hide");
    const keep = await source("sig keep");
    const th = await topicPage("sighide", "entity", [await leafPage(sh)]);
    const tk = await topicPage("sigkeep", "entity", [await leafPage(keep)]);
    const g = cachedGet(60_000);
    const warm = await g("/topics?limit=300", "bob");
    assert(listed(warm.body, th) && listed(warm.body, tk), "fixture: both topics are listed");
    const h = await writeRoute("POST", `/sources/${sh}/suppress`, { reason: "signed-in clear-on-change test" }, "alice");
    assertEquals(h.status, 200, JSON.stringify(h.json));
    // the signed-in branch ran: the trail names the hider by a private action ref, never by the subject (the unsigned branch would name "operator")
    const ev = await sql<{ actor: string | null }>(`SELECT actor FROM public.source_trail_events WHERE source_id = $1 AND kind = 'suppressed'`, [sh]);
    assertEquals(ev.length, 1);
    assert(/^cleanup-action:/.test(String(ev[0].actor)), `the signed-in branch ran (actor ${ev[0].actor})`);
    for (const who of ["alice", "bob", null]) {
      const a = await g("/topics?limit=300", who);
      assertEquals([listed(a.body, th), listed(a.body, tk)], [false, true], `as ${who}: the hidden-only topic is still in the shared list after a signed-in hide`);
      assertEquals(a.body, (await plainGet("/topics?limit=300", who)).body, `as ${who}: the shared list differs from the plain read`);
    }
  } finally {
    if (sh) await sql(`DELETE FROM public.cleanup_actions WHERE source_id = $1`, [sh]).catch(() => {});
    await cleanupPages();
  }
});

t("topics (clear on change, legacy purge): DELETE /workbench/sources/:id (the legacy purge = a D5 suppress) drops the topic from the shared list on the next read", async () => {
  try {
    const sp = await source("legacy purge"), keep = await source("legacy keep");
    const tp = await topicPage("legacypurge", "entity", [await leafPage(sp)]);
    const tk = await topicPage("legacykeep", "entity", [await leafPage(keep)]);
    const g = cachedGet(60_000);
    const warm = await g("/topics?limit=300", "bob");
    assert(listed(warm.body, tp) && listed(warm.body, tk), "fixture: both topics are listed");
    const r = await legacyCall("DELETE", `/${sp}`, { confirm: true, reason_type: "deliberate", note: "clear-on-change test" });
    assertEquals([r.status, r.json.purged], [200, true], JSON.stringify(r.json));
    for (const who of ["alice", "bob", null]) {
      const a = await g("/topics?limit=300", who);
      assertEquals([listed(a.body, tp), listed(a.body, tk)], [false, true], `as ${who}: the purged-only topic is still in the shared list after the legacy purge`);
      assertEquals(a.body, (await plainGet("/topics?limit=300", who)).body, `as ${who}: the shared list differs from the plain read`);
    }
  } finally {
    await cleanupPages();
  }
});

t("topics (clear on change, restore): POST /workbench/sources/:id/restore of a hidden source brings its topic back into the shared list on the next read", async () => {
  try {
    const sr = await source("restore me");
    const tr = await topicPage("restoreme", "entity", [await leafPage(sr)]);
    const g = cachedGet(60_000);
    assert(listed((await g("/topics?limit=300", "bob")).body, tr), "fixture: the topic is listed");
    const h = await writeRoute("POST", `/sources/${sr}/suppress`, { reason: "restore test" });
    assertEquals(h.status, 200, JSON.stringify(h.json));
    assert(!listed((await g("/topics?limit=300", "bob")).body, tr), "fixture: the hide dropped the topic (warms the list WITHOUT it)");
    const r = await legacyCall("POST", `/${sr}/restore`, {});
    assertEquals(r.status, 200, JSON.stringify(r.json));
    assert(r.json.transition !== null && r.json.transition !== undefined, `the restore was a transition: ${JSON.stringify(r.json)}`);
    for (const who of ["alice", "bob", null]) {
      const a = await g("/topics?limit=300", who);
      assert(listed(a.body, tr), `as ${who}: the restored source's topic is still missing from the shared list`);
      assertEquals(a.body, (await plainGet("/topics?limit=300", who)).body, `as ${who}: the shared list differs from the plain read`);
    }
  } finally {
    await cleanupPages();
  }
});

t("topics (clear on change, the race): a refresh of the shared list that read the rows BEFORE a hide and answers AFTER it never puts that list back; the next read drops the topic", async () => {
  try {
    const sr = await source("race hide");
    const tr = await topicPage("racehide", "entity", [await leafPage(sr)]);
    // the shared list's database: the statement runs at once (its snapshot is taken now), but its answer is held at a gate
    let gate: Promise<void> | null = null;
    let open = () => {};
    const slowDb = {
      query: <T>(q: string, args?: unknown[]) => db!.query<T>(q, args),
      tx: async <T>(fn: (t: typeof db) => Promise<T>) => {
        const r = await db!.tx(fn as never) as T;
        if (gate) await gate;
        return r;
      },
    };
    const app = createContractApp({
      db: slowDb as never, registry: new RegistryReader(db!, 0), scorer: unavailableScorer, chunk: chunkText, mountsRoot: "/tmp/contract-mounts",
      embed: () => Promise.resolve(Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))), streamPollMs: 20, log: () => {}, topicsMaxAgeMs: 60_000,
    } as Parameters<typeof createContractApp>[0]);
    const g = async () => (await app.request("/workbench/contract/library/topics?limit=300")).text();
    const has = (body: string) => (JSON.parse(body).topics as { slug: string }[]).some((x) => x.slug === tr);
    assert(has(await g()), "fixture: listed");
    const { topicsChanged } = await import("./logic/topics_cache.ts");
    gate = new Promise<void>((r) => { open = r; });
    topicsChanged(); // (an earlier change) the list is empty: the next read starts a refresh
    const during = g(); // that refresh reads the rows now - the source is still active - and waits at the gate
    await sleepMs(200);
    const h = await writeRoute("POST", `/sources/${sr}/suppress`, { reason: "race test" }); // the hide commits WHILE that refresh is out
    assertEquals(h.status, 200, JSON.stringify(h.json));
    // fix round 3 (tester attempt 3, X13): a read that arrives AFTER the hide but while the pre-hide refresh is still out must not join it
    const afterWhileOut = g();
    await sleepMs(100);
    gate = null;
    open(); // the pre-hide answer arrives after the hide
    assert(has(await during), "fixture: the refresh that started before the hide read the pre-hide rows");
    assert(!has(await afterWhileOut), "a read made after the hide joined the pre-hide refresh and got its list");
    const after = await g();
    assert(!has(after), "the pre-hide list was put back after the hide");
    assertEquals(after, (await plainGet("/topics?limit=300")).body);
  } finally {
    await cleanupPages();
  }
});

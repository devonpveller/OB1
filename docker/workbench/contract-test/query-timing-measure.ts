// rw-db-query-timeout, step 1-2: time the statements the workbench sends through the shared pool, against a lab database seeded at the size of the live one
// (invented rows; seed in contract-test/query-timing-seed*.sql), as the workbench's own role (ob_workbench: RLS applies).
//   docker run ... deno run --allow-all /ct/query-timing-measure.ts            (env DB_HOST, DB_USER=ob_workbench, DB_PASSWORD; /app/src = this tree's src)
//   MODE=alone   every case once, one after another        MODE=load   every case together with three others (rotating groups of four)
// The per-STATEMENT time is read from the database's own log (log_min_duration_statement = 0, %m timestamps): this script prints, per case, the wall
// time of the whole call and its start/end instants, and the runner joins them with the log. A case that throws is printed with its error: a case that
// did not run is never counted as a fast statement.
import { pool } from "/app/src/db/pool.ts";
import { poolDb } from "/app/src/contracts/db.ts";
import { RegistryReader } from "/app/src/contracts/registry.ts";
import { ownerKey } from "/app/src/middleware/identity.ts";
import type { Identity } from "/app/src/middleware/identity.ts";

const db = poolDb(pool);
const reg = new RegistryReader(db);
const sub = "lab-admin";
const who: Identity = { sub, actor: sub, name: "Lab admin", key: await ownerKey(sub), kind: "user", admin: true, impersonating: null };
const viewer = { sub, key: who.key, admin: true, impersonating: null };
const q1 = async <T>(sql: string, a: unknown[] = []) => (await db.query<T>(sql, a));
const ids = async (sql: string) => (await q1<{ id: string }>(sql)).map((r) => r.id);

const sourceIds = await ids("SELECT id::text FROM public.sources ORDER BY id LIMIT 60");
const claimIds = await ids("SELECT id::text FROM public.claims ORDER BY id LIMIT 80");
const suppressed = await ids("SELECT id::text FROM public.sources WHERE retraction_committed_at IS NOT NULL LIMIT 500");
const scope = { sourceIds, claimIds };
const reportId = (await ids("SELECT id::text FROM public.sources WHERE content_type = 'research_synthesis' LIMIT 1"))[0];
const since = new Date(Date.now() - 30 * 86400_000).toISOString();

type Case = { name: string; run: () => Promise<unknown> };
const cases: Case[] = [];
const add = (name: string, run: () => Promise<unknown>) => cases.push({ name, run });
const L = await import("/app/src/contracts/repo/library.ts");
const C = await import("/app/src/contracts/repo/cleanup.ts");
const D = await import("/app/src/contracts/repo/derived_unlinked.ts");
const LC = await import("/app/src/contracts/repo/lifecycle.ts");
const S = await import("/app/src/contracts/repo/suggestions.ts");
const K = await import("/app/src/contracts/repo/knowledge.ts");
const LR = await import("/app/src/contracts/repo/library_reports.ts");
const RR = await import("/app/src/contracts/repo/research_runs.ts");
const TR = await import("/app/src/contracts/repo/trust.ts");
const A = await import("/app/src/contracts/repo/attention.ts");
const IR = await import("/app/src/intake/repo.ts");
const SR = await import("/app/src/repositories/sources.ts");
const HUB = await import("/app/src/documents/hub.ts");
const OC = await import("/app/src/outcome/repo.ts");
const BR = await import("/app/src/batch/repo.ts");

add("runScan (clean-up scan, one person)", () => S.runScan({ db, registry: reg, gateFetch: null, privateEmbed: null, scorer: null }, viewer as never, null));
add("cleanup.listSources(200)", () => C.listSources(db, reg, 200, who));
add("cleanup.candidates(50)", () => C.candidates(db, reg, who, 50));
add("derivedUnlinked(500 suppressed ids)", () => D.derivedUnlinked(db, viewer as never, null, suppressed));
add("lifecycle.dependence(one suppressed source)", () => LC.dependence(db, reg, suppressed[0], null, viewer as never));
add("library.waitingClaims(50)", () => L.waitingClaims(db, 50));
add("library.libraryTotals", () => L.libraryTotals(db));
add("library.joinedDays(1 year)", () => L.joinedDays(db, "2026-01-01", "2026-12-31"));
add("library.joinedOf(60 ids)", () => L.joinedOf(db, sourceIds));
add("library.newSinceScope", () => L.newSinceScope(db, sub, scope, since));
add("library.newConnectingEdges", () => L.newConnectingEdges(db, sub, scope, since, new Date().toISOString(), new Date(Date.now() - 60 * 86400_000).toISOString()));
add("library.shiftedScope", () => L.shiftedScope(db, sub, scope, since));
add("library.adjacentSources", () => L.adjacentSources(db, sub, scope, [], 10));
add("library_reports.reportNodes(100)", () => LR.reportNodes(db, who, null, 100));
add("library_reports.reportCard", () => LR.reportCard(db, who, null, reportId));
add("library_reports.linkedReports(60)", () => LR.linkedReports(db, who, null, sourceIds));
add("research_runs.listRuns(all,50)", () => RR.listRuns(db, who, "all", 50));
add("trust.reportCredibility", () => TR.reportCredibility(db, reportId, viewer as never));
add("knowledge.claims(200)", () => K.claims(db, { thread_id: null, source_id: null, synthesis_id: null, status: null, q: null, limit: 200, evidenceOnly: false, filter: null, owner: sub, seeHidden: true }));
add("knowledge.claims(q=database)", () => K.claims(db, { thread_id: null, source_id: null, synthesis_id: null, status: null, q: "database", limit: 50, evidenceOnly: false, filter: null, owner: sub, seeHidden: true }));
add("knowledge.search(database, all kinds)", () => K.search(db, { q: "database", kinds: [], refinery_id: null, limit: 20, evidenceOnly: false, filter: null, owner: sub, seeHidden: true } as never));
add("knowledge.search(rare term, all kinds)", () => K.search(db, { q: "zxqvjk", kinds: [], refinery_id: null, limit: 20, evidenceOnly: false, filter: null, owner: sub, seeHidden: true } as never));
add("knowledge.timeline(100)", () => K.timeline(db, null, null, null, 100, null, { sub, key: who.key } as never));
add("knowledge.trail(100)", () => K.trail(db, null, 100, null, { sub, key: who.key } as never));
add("knowledge.verdictsOf(200 ids)", async () => K.verdictsOf(db, (await ids("SELECT id::text FROM public.claims LIMIT 200")).map((id) => ({ id }))));
add("knowledge.leads(50) [knowledge.ts:687 WITH scope]", () => K.leads(db, null, 50, { sub, key: who.key } as never, null, true));
add("knowledge.leads(one source)", async () => K.leads(db, (await ids("SELECT source_id::text AS id FROM public.research_admission_trail WHERE kind = 'lead' LIMIT 1"))[0], 50, { sub, key: who.key } as never, null, true));
add("library.topics(200) [TOPICS_SQL]", () => L.topics(db, 200));
add("knowledge.sourceStates", () => K.sourceStates(db, sourceIds, sourceIds.map((_, i) => `https://example.org/p/${i + 1}`), viewer as never, null, true));
add("sources.searchSources(database)", () => SR.searchSources("database"));
add("sources.searchSources(rare term)", () => SR.searchSources("zxqvjk"));
add("intake.chunkRows(50)", () => IR.chunkRows(db, { sub, key: who.key } as never, null, 50));
add("hub.hubContext", () => HUB.hubContext(db, "documents/lab/a.md", sourceIds.slice(0, 10).map((id) => ({ target: `content/source/${id}` })) as never, sub, true));
add("outcome.copies (url key + text)", () => (OC as unknown as { copies?: (...a: unknown[]) => Promise<number> }).copies?.(db, sub, { kind: "url", url: "https://example.org/p/5" }) ?? Promise.resolve("copies is not exported"));
add("batch.existingCopies(100 keys)", () => BR.existingCopies(db, sub, Array.from({ length: 100 }, (_, i) => `https://example.org/p/${i + 1}`)));
add("batch.matchesOtherOwner", () => BR.matchesOtherOwner(db, sub, "some text to look for"));
add("attention.insightCounts / insightBuckets", async () => {
  const now = Date.now(), d = 86400_000;
  await A.insightCounts(db, who, { rank: null, trend: { from: now - 14 * d, to: now }, prior: { from: now - 28 * d, to: now - 14 * d } });
  await A.insightBuckets(db, who, "week", now - 84 * d, now, null);
});
add("attention.purgeOlderThan (retention delete)", () => A.purgeOlderThan(db, 12));
add("documents.reconcile read (user_document_listings, whole table)", () => q1("SELECT path, updated_at, owner_sub FROM public.user_document_listings"));
// statements run as SQL with the shape the code sends (the functions that own them need a vault, an embedder or a running service)
add("rooms CONTEXT_SQL (two vector orderings)", async () => {
  const { CONTEXT_SQL } = await import("/app/src/rooms/context.ts");
  const v = "[" + Array.from({ length: 1024 }, () => (Math.random() - 0.5).toFixed(4)).join(",") + "]";
  return q1(CONTEXT_SQL, [v, true, [], null, 8]);
});

const PV = await import("/app/src/contracts/repo/private.ts");
const owner = "lab-user-0";
const vec = Array.from({ length: 1024 }, () => Math.random() - 0.5);
add("private.jobs(50) [owner_private_jobs]", () => PV.jobs(db, owner, null, 50));
add("private.sourcesList(50)", () => PV.sourcesList(db, owner, "all", null, 50));
add("private.hasSources", () => PV.hasSources(db, owner));
add("private.claims(50)", () => PV.claims(db, owner, { limit: 50 }));
add("private.claims(q=database)", () => PV.claims(db, owner, { q: "database", limit: 50 }));
add("private.textHits(database)", () => PV.textHits(db, owner, "database", "all", 20));
add("private.knnHits", () => PV.knnHits(db, owner, vec, "all", 20));

const mode = Deno.env.get("MODE") ?? "alone";
const only = Deno.env.get("ONLY");
const list = only ? cases.filter((c) => c.name.includes(only)) : cases;
async function one(c: Case) {
  const t0 = Date.now(), p0 = performance.now();
  let err = "";
  try { await c.run(); } catch (e) { err = String(e).slice(0, 160); }
  console.log(JSON.stringify({ case: c.name, mode, start: new Date(t0).toISOString(), end: new Date().toISOString(), ms: Math.round(performance.now() - p0), err }));
}
if (mode === "alone") {
  for (const c of list) { await one(c); await new Promise((r) => setTimeout(r, 1500)); }
} else {
  // groups of four run together: every case is measured beside three others
  for (let i = 0; i < list.length; i += 4) {
    const grp = [0, 1, 2, 3].map((k) => list[(i + k) % list.length]);
    await Promise.all(grp.map(one));
    await new Promise((r) => setTimeout(r, 1500));
  }
}
Deno.exit(0);

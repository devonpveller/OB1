// deno test -A src/contracts/trail_score_shared_test.ts - no database (rw-trail-score-shared).
// 1. suppress() snapshots the mean over claimNotPrivate edges only (the SQL it sends).
// 2. A pre-fix row (version v1) reads null through /trail for the owner, B, the impersonating admin, mcp and a service alike.
// 3. The v2 value passes through untouched; the tombstone's confidence is masked only for a v1 label.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import type { Identity } from "../middleware/identity.ts";
import { suppress } from "./repo/lifecycle.ts";
import { HISTORIC_BAR_NOTE, historicBarSql, maskHistoricConfidence, maskHistoricContext, sourceStateDetail, SCORE_VERSION, tombstoneById, trailEventDetailSql } from "./repo/sources.ts";
import { trail } from "./repo/knowledge.ts";

const A = "lab-owner-aaaa-0001";
const SRC = "d2000000-0000-4000-8000-000000000001";
const id = (o: Partial<Identity>): Identity => ({ sub: A, actor: A, name: "a", key: A, kind: "user", admin: false, impersonating: null, ...o });
const WHOS: [string, Identity][] = [
  ["owner", id({})],
  ["B", id({ sub: "b", actor: "b", key: "b" })],
  ["admin impersonating A", id({ actor: "adm", admin: true, impersonating: { reason: "x", since: "now" } })],
  ["admin", id({ admin: true })], // V7 integration: the one reader who sees a hidden source's context, so the one that proves maskHistoricContext still runs
  ["mcp", id({ kind: "on-behalf", actor: "service:mcp" })],
  ["service", id({ sub: "service:internal", actor: "service:internal", kind: "service" })],
];

Deno.test("suppress: the score snapshot sends the claimNotPrivate filter and the v2 label", async () => {
  const sqls: string[] = [];
  const db: Db = {
    query: <T>(sql: string) => {
      sqls.push(sql);
      if (/FOR UPDATE/i.test(sql) && /public\.sources/.test(sql)) return Promise.resolve([{ id: SRC, lifecycle: "active" }] as T[]);
      if (/jsonb_build_object\(\s*'title'/.test(sql)) return Promise.resolve([{ ctx: {} }] as T[]);
      return Promise.resolve([{ n: 0, lifecycle: "suppressed" }] as T[]);
    },
    tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db),
  };
  try { await suppress(db, SRC, "r", "t"); } catch { /* the stub is thin; the snapshot SQL is what matters */ }
  const snap = sqls.find((s) => s.includes("score_at_removal"))!;
  assert(snap, "the snapshot query ran");
  assert(/research_private_report_claims/.test(snap) && /NOT EXISTS|NOT\s+EXISTS/.test(snap), "the mean is over claimNotPrivate edges");
  assert(snap.includes(SCORE_VERSION) && SCORE_VERSION === "claim-confidence-mean-v2");
});

Deno.test("masks: a v1 context and tombstone confidence read null; a v2 one is untouched", () => {
  const v1: Record<string, any> = { title: "t", score_at_removal: { value: 0.43, version: "claim-confidence-mean-v1" } };
  const v2 = { title: "t", score_at_removal: { value: 0.6, version: SCORE_VERSION } };
  assertEquals(maskHistoricContext(v1), { title: "t", score_at_removal: { value: null, version: "claim-confidence-mean-v1" } });
  assertEquals(maskHistoricContext(v2), v2);
  assertEquals(maskHistoricContext(null), null);
  assertEquals(maskHistoricConfidence(0.4, "claim-confidence-mean-v1"), null);
  assertEquals(maskHistoricConfidence(0.4, SCORE_VERSION), 0.4);
  assertEquals(maskHistoricConfidence(0.4, "v1"), null, "any label but v2 reads null (allow-list)");
  assertEquals(maskHistoricConfidence(0.4, null), null, "no label reads null");
  assertEquals(maskHistoricContext<Record<string, any>>({ score_at_removal: { value: 0.4 } }), { score_at_removal: { value: null } }, "a value with no label reads null");
  const s = { lifecycle: "suppressed", suppression_context: v1, suppression_reason: "x", metadata: {} } as never;
  assertEquals((sourceStateDetail(s) as { context: any }).context.score_at_removal.value, null);
});

Deno.test("trail: a pre-fix suppressed row shows a null score to the owner, B, the admin, mcp and a service", async () => {
  for (const [label, who] of WHOS) {
    const db: Db = {
      query: <T>(sql: string) => {
        if (/FROM public\.source_trail_events te WHERE te\.kind NOT IN/.test(sql)) {
          return Promise.resolve([{ kind: "suppressed", source_id: SRC, tombstone_id: null, state: "suppressed", reason: "x", at: "2026-12-01T00:00:00Z", lifecycle: "suppressed",
            context: { title: "t", score_at_removal: { value: 0.4333, version: "claim-confidence-mean-v1" } } }] as T[]);
        }
        return Promise.resolve([] as T[]);
      },
      tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db),
    };
    const app = createContractApp({
      db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("no embedder")),
      chunk: () => [], mountsRoot: "/mounts", streamPollMs: 1000, log: () => {}, privateEmbed: null, privateView: { signIn: true, defaultSub: "" },
    });
    const outer = new Hono();
    outer.use("*", async (c, next) => { c.set("identity" as never, who as never); await next(); });
    outer.route("/", app);
    const r = await outer.request(`/workbench/contract/trail?source_id=${SRC}`);
    assertEquals(r.status, 200);
    const text = await r.text();
    assert(!text.includes("0.4333"), `${label}: the historic value is not in the body`);
    // V7 integration: since rw-hidden-source-reads (V6) a non-admin reads a hidden source's trail context reduced, so the figure is absent altogether;
    // either way it is never the historic value (checked above). The mask's own output is pinned for an admin in the next test.
    const sc = JSON.parse(text).entries[0].context.score_at_removal;
    assert(sc === undefined || (sc.value === null), `${label}: the score is absent or null`);
    if (label === "admin") assertEquals(sc, { value: null, version: "claim-confidence-mean-v1" }, "the admin reads the masked figure: the mask is applied");
  }
});

Deno.test("tombstone reads: the attempts of a pre-fix bar are masked in the SQL every tombstone answer uses (note, outcome), and a candidate list leaves such a tombstone out", async () => {
  let sql = "";
  const db: Db = { query: <T>(q: string) => { sql = q; return Promise.resolve([] as T[]); }, tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db) };
  await tombstoneById(db, "66666666-6666-4666-8666-666666666666");
  assert(sql.includes(historicBarSql("t")), "the attempts select carries the historic-bar condition");
  assert(sql.includes(`THEN '${HISTORIC_BAR_NOTE}'`) && /THEN 'refused' ELSE a\.outcome/.test(sql), "note and outcome are replaced for such a tombstone");
  assert(/a\.path <> 'query'/.test(sql), "a user's own query-path note is left alone");
  assert(!/at removal/.test(HISTORIC_BAR_NOTE) && !/\d/.test(HISTORIC_BAR_NOTE), "the fixed text names no number");
  const cl = Deno.readTextFileSync(new URL("./repo/cleanup.ts", import.meta.url));
  assert(cl.includes('NOT ${historicBarSql("t")}'), "the reopen-candidates read excludes such a tombstone");
});

// attempt 3 (Case 6): the pre-fix reopen_attempt trail event {path, outcome} carries the old bar's yes/no; /trail must mask it.
Deno.test("trail reads: a pre-fix bar tombstone's reopen_attempt events are masked in the SQL both /trail reads use", async () => {
  const sqls: string[] = [];
  const db: Db = { query: <T>(q: string) => { sqls.push(q); return Promise.resolve([] as T[]); }, tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db) };
  await trail(db, null, 10, null);
  await trail(db, SRC, 10, null);
  const trailSql = sqls.filter((q) => q.includes("source_trail_events"));
  assertEquals(trailSql.length, 2, "the global and the per-source read share one select");
  for (const q of trailSql) assert(q.includes(trailEventDetailSql("te")), "the event detail goes through the historic-bar mask");
  const m = trailEventDetailSql("te");
  assert(m.includes(historicBarSql("hb")) && /THEN jsonb_set\(te\.detail, '\{outcome\}', '"refused"'/.test(m), "a pre-fix bar's outcome reads refused");
  assert(/<> 'query'/.test(m), "a query-path event is left alone");
});

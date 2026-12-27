// deno test --allow-read src/contracts/private_claim_d2_dossier_test.ts - no database (rw-private-claim-d2-dossier).
// The two reads left after rw-private-claim-d2 - /sources/{id}/dependence (contract_dependence) and the idea dossier
// /ideas/{id} (contract_idea) - bind the claim owner as private-view rule D2 (privateEligible ? who.sub : null), exactly as
// the five reads of private_claim_d2_test.ts do. A recording stand-in database captures the bound arguments; the contract
// app is mounted without the seam and a stand-in middleware sets the identity the seam would have set.
import { actsForAnother } from "../documents/ownership.ts";
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import type { Identity } from "../middleware/identity.ts";
import type { PrivateViewConfig } from "../identity/private_view.ts";

const A = "lab-owner-aaaa-0001";
const B = "lab-bee-0002";
const SRC = "d2000000-0000-4000-8000-000000000001";
const IDEA = "d2000000-0000-4000-8000-0000000000e1";
const PRIV = "d2000000-0000-4000-8000-0000000000c1";   // a private-only row of public.claims (the legacy shape)
const STORE = "d2000000-0000-4000-8000-0000000000c2";  // a private-store claim: in inlet_private_claims, NO public.claims row (the live shape)
const GHOST = "d2000000-0000-4000-8000-0000000000c3";  // a ref with no row anywhere (a withheld or deleted claim whose marker remains)
const SHARED = "d2000000-0000-4000-8000-0000000000c4"; // a shared claim, a public.claims row visible to everyone

type Call = { sql: string; args: unknown[] };
const IDEA_ROW = /FROM public\.ideas i WHERE i\.id = \$1/;
function rig(cfg: PrivateViewConfig, who: Identity | undefined) {
  const calls: Call[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (/AS lifecycle FROM public\.sources/.test(sql)) return Promise.resolve([{ lifecycle: "active" }] as T[]);
      if (IDEA_ROW.test(sql)) {
        return Promise.resolve([{
          id: IDEA, title: "t", status: "open", summary: "", current_revision: 1, created_at: "", updated_at: "",
          thread_root: null, last_job_id: null, dossier_source_id: null,
        }] as T[]);
      }
      return Promise.resolve([] as T[]);
    },
    tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db),
  };
  const app = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("no embedder")),
    chunk: () => [], mountsRoot: "/mounts", streamPollMs: 1000, log: () => {}, privateEmbed: null, privateView: cfg,
  });
  const outer = new Hono();
  outer.use("*", async (c, next) => { if (who) c.set("identity" as never, who as never); await next(); });
  outer.route("/", app);
  return {
    dependence: async () => {
      await outer.request(`/workbench/contract/sources/${SRC}/dependence`);
      const hit = calls.filter((c) => /FROM public\.source_dependence\(\$1\)/.test(c.sql) && /research_private_report_claims/.test(c.sql));
      assertEquals(hit.length, 1, "the dependence read ran");
      return hit[0];
    },
    idea: async () => {
      await outer.request(`/workbench/contract/ideas/${IDEA}`);
      return calls;
    },
  };
}

const id = (o: Partial<Identity>): Identity => ({ sub: A, actor: A, name: "a", key: A, kind: "user", admin: false, impersonating: null, ...o });
const ON: PrivateViewConfig = { signIn: true, defaultSub: "" };
const OFF: PrivateViewConfig = { signIn: false, defaultSub: A };
const IMP = id({ actor: "lab-admin-0003", admin: true, impersonating: { reason: "x", since: "now" } });
const REFUSED: [string, PrivateViewConfig, Identity | undefined][] = [
  ["admin impersonating A", ON, IMP],
  ["mcp acting for A", ON, id({ kind: "on-behalf", actor: "service:mcp" })],
  ["owui acting for A", ON, id({ kind: "on-behalf", actor: "service:owui" })],
  ["a service", ON, id({ sub: "service:internal", actor: "service:internal", kind: "service" })],
  ["anonymous", ON, id({ sub: "anonymous:", actor: "anonymous:", kind: "anonymous" })],
  ["the default identity while sign-in is on", ON, id({ kind: "default" })],
  ["a header identity naming A (sign-in off)", OFF, id({ kind: "header" })],
  ["on-behalf of A (sign-in off)", OFF, id({ kind: "on-behalf", actor: "service:mcp" })],
];

// dependence: $3 = the viewer's subject (NULL = the internal unmasked view), $5 = the claim owner (the D2 subject)
Deno.test("dependence: the owner signed in, or the default identity with sign-in off, binds their own subject as the claim owner", async () => {
  for (const [label, cfg, who] of [["signed in", ON, id({})], ["default identity", OFF, id({ kind: "default" })]] as const) {
    const c = await rig(cfg, who).dependence();
    assertEquals(c.args[2], A, `${label}: $3`);
    assertEquals(c.args[4], A, `${label}: $5`);
  }
});

Deno.test("dependence: another signed-in person binds their own subject, never the owner's", async () => {
  const c = await rig(ON, id({ sub: B, actor: B, key: B })).dependence();
  assertEquals(c.args[2], B);
  assertEquals(c.args[4], B);
});

Deno.test("dependence: every refused caller binds a NULL claim owner and keeps the viewer's subject in $3 (never the internal view)", async () => {
  for (const [label, cfg, who] of REFUSED) {
    const c = await rig(cfg, who).dependence();
    assertEquals(c.args[4], null, `${label}: $5 (claim owner) is null`);
    // the NULL trap: $3 NULL is the internal unmasked view, so a refused caller must keep its identity in $3
    assertEquals(c.args[2], who!.sub, `${label}: $3 stays the viewer's subject, not null and not the D2 subject`);
  }
  for (const cfg of [ON, OFF]) {
    const c = await rig(cfg, undefined).dependence();
    assertEquals(c.args[4], null, "no seam: $5 is null");
  }
});

Deno.test("dependence NULL trap: the claim visibility test reads $5, never $3 (the D2 subject in $3 would fail open)", async () => {
  const l = (await Deno.readTextFile(new URL("./repo/lifecycle.ts", import.meta.url))).replace(/\r\n/g, "\n");
  // rw-cleanup-doors-scope: OWNED_DEPENDENCE became FOREIGN_CONNECTION (a foreign claim edge is dropped, no longer masked)
  const f = (await Deno.readTextFile(new URL("./repo/derived_unlinked.ts", import.meta.url))).replace(/\r\n/g, "\n");
  const i = f.indexOf("export const FOREIGN_CONNECTION");
  const body = f.slice(i, f.indexOf("// R2 (operator decision", i));
  assertStringIncludes(body, "claimIdVisibleTo(`(${d}.detail ->> 'claim_id')::uuid`, claimOwner)");
  assert(!/claimIdVisibleTo\([^)]*"\$3"\)/.test(body), "no claim visibility test binds $3");
  assertStringIncludes(l, `FOREIGN_CONNECTION("d", "$3", "$4", "$5", adminSees)`);
  const j = l.slice(l.indexOf("export async function dependence("));
  const fn = j.slice(0, j.indexOf("\n}\n"));
  assert(fn.includes("who.sub, who.key, claimOwner]"), "$3 is the viewer's subject; the claim owner is its own $5");
  assert(fn.includes("claimOwner: string | null = null"), "fails closed by default");
  // sever / erase call dependence(t, reg, id) with no viewer: the internal view, unchanged
  assertEquals((l.match(/await dependence\(t, reg, id\);/g) ?? []).length, 2);
});

// the idea dossier
Deno.test("dossier: the owner signed in binds their own subject on the private-store read, the mixed-claim link and the context graph", async () => {
  const calls = await rig(ON, id({})).idea();
  const own = calls.filter((c) => /private_report_claims_of_idea/.test(c.sql));
  assertEquals(own.length, 1);
  assertEquals(own[0].args[1], A);
  const produced = calls.filter((c) => /LIMIT 200/.test(c.sql) && /research_private_report_claims pc/.test(c.sql));
  assertEquals(produced[0].args[3], A);
  const graph = calls.filter((c) => /LIMIT 500/.test(c.sql) && /FROM public\.claim_sources cs/.test(c.sql));
  assertEquals(graph[0].args[1], A);
  assertEquals(calls.find((c) => IDEA_ROW.test(c.sql))!.args[1], A, "the idea row is the viewer's");
  const report = calls.find((c) => /FROM public\.research_private_reports p/.test(c.sql))!;
  assertEquals([report.args[1], report.args[2]], [A, A], "the report's claim count binds the D2 subject beside the owner");
});

Deno.test("dossier: every refused caller reads no private-store claim and binds a NULL claim owner, the idea row stays the viewer's", async () => {
  for (const [label, cfg, who] of REFUSED) {
    const calls = await rig(cfg, who).idea();
    assert(calls.some((c) => IDEA_ROW.test(c.sql)), `${label}: the idea read ran`);
    assertEquals(calls.filter((c) => /private_report_claims_of_idea/.test(c.sql)).length, 0, `${label}: the private-store read is not made`);
    const produced = calls.filter((c) => /LIMIT 200/.test(c.sql) && /research_private_report_claims pc/.test(c.sql));
    assertEquals(produced[0].args[3], null, `${label}: the mixed-claim link binds null`);
    const graph = calls.filter((c) => /LIMIT 500/.test(c.sql) && /FROM public\.claim_sources cs/.test(c.sql));
    assertEquals(graph[0].args[1], null, `${label}: the context graph's claim owner is null`);
    assertEquals(calls.find((c) => IDEA_ROW.test(c.sql))!.args[1], who!.sub, `${label}: the idea row is the viewer's own`);
    const report = calls.find((c) => /FROM public\.research_private_reports p/.test(c.sql))!;
    // rw-own-runs-complete (operator 2026-12-17): a caller acting for someone else reads no report row at all, only whether there is one
    if (actsForAnother(who!)) {
      assert(/^SELECT 1 FROM public\.research_private_reports p/.test(report.sql), `${label}: only whether there is a report`);
      assertEquals(report.args, [IDEA, who!.sub], `${label}: asked for the viewer's own idea`);
      assertEquals(calls.filter((c) => /FROM public\.research_private_reports p/.test(c.sql)).length, 1, `${label}: no other report read`);
    } else {
      assertEquals([report.args[1], report.args[2]], [who!.sub, null], `${label}: the report row is the viewer's, its claim count counts shared claims only`);
    }
  }
});

Deno.test("dossier: the route passes the D2 subject; idea() keeps the viewer's subject for the idea row", async () => {
  const r = (await Deno.readTextFile(new URL("./routes/refinery.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(r.includes("await identityOf(c), claimOwner(c));"), "the route passes claimOwner(c)");
  const d = (await Deno.readTextFile(new URL("./repo/ideas.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(d.includes("[sessionIds, dossierId, ideaId, claimOwner, seeHidden]"), "producedOf binds the claim owner (then seeHidden: V6 integration with rw-hidden-source-reads)");
  assert(d.includes("[ids, claimOwner, seeHidden]"), "contextGraph binds the claim owner (then seeHidden: V6 integration with rw-hidden-source-reads)");
  assert(d.includes("[id, owner, claimOwner],"), "the report's claim count binds the claim owner");
  assert(d.includes("ownPrivateReportClaims(db, ideaId, claimOwner)"), "the private-store read takes the claim owner");
  assert(!/ownPrivateReportClaims\(db, ideaId, owner\)/.test(d), "no private-store read binds the raw owner");
  assert(d.includes("WHERE i.id = $1 AND i.owner_sub = $2`, [id, owner]"), "the idea row is the viewer's");
});

// Case 4 (tester attempt 1) and R1 (review 1): the picked-up links and the hidden set name claims by id. A refused caller keeps a
// claim ref only when it is a public.claims row visible with no owner; the three private shapes are all dropped.
const KEPT = /c\.id::text = ANY\(\$1::text\[\]\)/;
const ALL = [PRIV, STORE, GHOST, SHARED];
async function ideaAnswer(who: Identity, claimOwner: string | null) {
  const calls: Call[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (IDEA_ROW.test(sql)) return Promise.resolve([{ id: IDEA, title: "t", status: "open", summary: "", current_revision: 1, created_at: "", updated_at: "", thread_root: null, last_job_id: null, dossier_source_id: null }] as T[]);
      if (/FROM public\.refinery_picked_links/.test(sql)) {
        return Promise.resolve([...ALL.map((id) => ({ kind: "claim", id, pin: null, reference_id: null })), { kind: "page", id: "p1", pin: null, reference_id: null }] as T[]);
      }
      if (/FROM public\.refinery_hidden/.test(sql) && /node_kind, node_ref/.test(sql)) {
        return Promise.resolve([...ALL.map((id) => ({ node_kind: "claim", node_ref: id, hidden_at: "" })), { node_kind: "page", node_ref: "p1", hidden_at: "" }] as T[]);
      }
      // the real SQL returns only the refs that are public.claims rows visible with no owner: the shared one
      if (KEPT.test(sql)) return Promise.resolve([{ id: SHARED }] as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db),
  };
  const { idea } = await import("./repo/ideas.ts");
  const r = await idea(db, IDEA, { sub: who.sub, key: who.key }, claimOwner);
  return { json: JSON.stringify(r), calls };
}
const count = (json: string, id: string) => (json.match(new RegExp(id, "g")) ?? []).length;

for (const [shape, id] of [["a private-only public.claims row", PRIV], ["a private-store claim with no public.claims row", STORE], ["a ref with no row at all", GHOST]] as const) {
  Deno.test(`dossier: a refused caller's links and hidden set drop ${shape}`, async () => {
    const r = await ideaAnswer(IMP, null);
    assertEquals(count(r.json, id), 0, "the id is nowhere in the answer");
  });
}

Deno.test("dossier: a refused caller keeps the shared claim and the page entries", async () => {
  const r = await ideaAnswer(IMP, null);
  assertEquals(count(r.json, SHARED), 2, "one link and one hidden entry");
  assert(r.json.includes('"p1"'));
  const k = r.calls.filter((c) => KEPT.test(c.sql));
  assertEquals(k.length, 1);
  assertEquals(k[0].args.length, 1, "the read binds no owner at all (NULL view)");
});

Deno.test("dossier: the owner keeps every claim ref of their own, with no filtering read", async () => {
  const r = await ideaAnswer(id({}), A);
  for (const c of ALL) assertEquals(count(r.json, c), 2, `${c}: one link and one hidden entry`);
  assertEquals(r.calls.filter((c) => KEPT.test(c.sql)).length, 0);
});

Deno.test("dossier: the route never binds the raw subject into the claim-ref read", async () => {
  for (const [label, cfg, who] of REFUSED) {
    const calls = await rig(cfg, who).idea();
    assertEquals(calls.filter((c) => KEPT.test(c.sql) && c.args.length !== 1).length, 0, `${label}`);
  }
});

Deno.test("dossier: idea()'s claimOwner has no default; the report count's shared-only predicate is pinned", async () => {
  const d = (await Deno.readTextFile(new URL("./repo/ideas.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(d.includes("viewerIn: IdeaViewer, claimOwner: string | null)"), "claimOwner is required");
  assert(!/claimOwnerIn/.test(d), "no fallback to the raw subject");
  assert(d.includes("AND ($3::text IS NOT NULL OR EXISTS (SELECT 1 FROM public.claims cc WHERE cc.id = pc.claim_id AND cc.synthesis_id IS NOT NULL))) AS claims"),
    "a refused caller's report count is the shared claims only");
  assert(d.includes("if (claimOwner !== null) return null;"), "the owner keeps their refs");
  assert(d.includes("${claimVisibleTo(\"c\", null)}"), "a refused caller keeps only claims visible with no owner");
  const s = (await Deno.readTextFile(new URL("../documents/seed.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assertEquals((s.match(/readIdea\(db, ideaId, who, who\.sub\)/g) ?? []).length, 2, "the seed names its claim owner");
});

// T6 (tester attempt 1): the guard that keeps the write gates on the internal view
Deno.test("dependence: a NULL viewer (the write gates) runs the INTERNAL query, which carries no ownership predicate at all", async () => {
  const l = (await Deno.readTextFile(new URL("./repo/lifecycle.ts", import.meta.url))).replace(/\r\n/g, "\n");
  const internal = l.slice(l.indexOf("const INTERNAL_DEPENDENCE"), l.indexOf("const scopedDependence"));
  assert(!internal.includes("FOREIGN_") && !internal.includes("hidden_sessions"), "the internal view drops nothing");
  const fn = l.slice(l.indexOf("export async function dependence("));
  assert(/const rows = who\s+\? await db\.query<DependenceRow>\(scopedDependence\(adminSeesOwnerless\(who\)\)/.test(fn), "a viewer runs the scoped query");
  assert(/: await db\.query<DependenceRow>\(INTERNAL_DEPENDENCE, \[id, mf\]\)/.test(fn), "no viewer = the internal query");
});

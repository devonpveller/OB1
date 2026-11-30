// deno test --allow-read src/contracts/private_claim_d2_dossier_test.ts - no database (rw-private-claim-d2-dossier).
// The two reads left after rw-private-claim-d2 - /sources/{id}/dependence (contract_dependence) and the idea dossier
// /ideas/{id} (contract_idea) - bind the claim owner as private-view rule D2 (privateEligible ? who.sub : null), exactly as
// the five reads of private_claim_d2_test.ts do. A recording stand-in database captures the bound arguments; the contract
// app is mounted without the seam and a stand-in middleware sets the identity the seam would have set.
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
const PRIV = "d2000000-0000-4000-8000-0000000000c1";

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
      // Case 4 (tester attempt 1): a picked-up [[claim:<id>]] link and a hidden claim node, both naming A's private-only claim
      if (/FROM public\.refinery_picked_links/.test(sql)) return Promise.resolve([{ kind: "claim", id: PRIV, pin: null, reference_id: null }, { kind: "page", id: "p1", pin: null, reference_id: null }] as T[]);
      if (/FROM public\.refinery_hidden/.test(sql) && /node_kind, node_ref/.test(sql)) return Promise.resolve([{ node_kind: "claim", node_ref: PRIV, hidden_at: "" }, { node_kind: "page", node_ref: "p1", hidden_at: "" }] as T[]);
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
      const hit = calls.filter((c) => /FROM public\.source_dependence\(\$1\)/.test(c.sql) && /private-claim:/.test(c.sql));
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
  const i = l.indexOf("const OWNED_DEPENDENCE");
  const body = l.slice(i, l.indexOf("export async function dependence(", i));
  assertStringIncludes(body, `claimIdVisibleTo("(d.detail ->> 'claim_id')::uuid", "$5")`);
  assert(!/claimIdVisibleTo\([^)]*"\$3"\)/.test(body), "no claim visibility test binds $3");
  const j = l.slice(l.indexOf("export async function dependence("));
  const fn = j.slice(0, j.indexOf("\n}\n"));
  assert(fn.includes("who?.sub ?? null, who?.key ?? null, claimOwner]"), "$3 is the viewer's subject; the claim owner is its own $5");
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
    assertEquals([report.args[1], report.args[2]], [who!.sub, null], `${label}: the report row is the viewer's, its claim count counts shared claims only`);
  }
});

Deno.test("dossier: the route passes the D2 subject; idea() keeps the viewer's subject for the idea row", async () => {
  const r = (await Deno.readTextFile(new URL("./routes/refinery.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(r.includes("await identityOf(c), claimOwner(c));"), "the route passes claimOwner(c)");
  const d = (await Deno.readTextFile(new URL("./repo/ideas.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(d.includes("[sessionIds, dossierId, ideaId, claimOwner]"), "producedOf binds the claim owner");
  assert(d.includes("[ids, claimOwner]"), "contextGraph binds the claim owner");
  assert(d.includes("[id, owner, claimOwner],"), "the report's claim count binds the claim owner");
  assert(d.includes("ownPrivateReportClaims(db, ideaId, claimOwner)"), "the private-store read takes the claim owner");
  assert(!/ownPrivateReportClaims\(db, ideaId, owner\)/.test(d), "no private-store read binds the raw owner");
  assert(d.includes("WHERE i.id = $1 AND i.owner_sub = $2`, [id, owner]"), "the idea row is the viewer's");
});

// Case 4 (tester attempt 1): the picked-up links and the hidden set name a claim by id
const WITHHELD = /c\.id::text = ANY\(\$1::text\[\]\)/;
async function ideaAnswer(who: Identity, claimOwner: string | null) {
  const calls: Call[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (IDEA_ROW.test(sql)) return Promise.resolve([{ id: IDEA, title: "t", status: "open", summary: "", current_revision: 1, created_at: "", updated_at: "", thread_root: null, last_job_id: null, dossier_source_id: null }] as T[]);
      if (/FROM public\.refinery_picked_links/.test(sql)) return Promise.resolve([{ kind: "claim", id: PRIV, pin: null, reference_id: null }, { kind: "page", id: "p1", pin: null, reference_id: null }] as T[]);
      if (/FROM public\.refinery_hidden/.test(sql) && /node_kind, node_ref/.test(sql)) return Promise.resolve([{ node_kind: "claim", node_ref: PRIV, hidden_at: "" }, { node_kind: "page", node_ref: "p1", hidden_at: "" }] as T[]);
      // the real SQL withholds a private-only claim from a NULL claim owner and shows it to the owner
      if (WITHHELD.test(sql)) return Promise.resolve((args[1] === null ? [{ id: PRIV }] : []) as T[]);
      return Promise.resolve([] as T[]);
    },
    tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db),
  };
  const { idea } = await import("./repo/ideas.ts");
  const r = await idea(db, IDEA, { sub: who.sub, key: who.key }, claimOwner);
  return { json: JSON.stringify(r), calls };
}

Deno.test("dossier: a refused caller's answer names no withheld claim in context_graph.links or hidden; page entries stay", async () => {
  const r = await ideaAnswer(IMP, null);
  assert(!r.json.includes(PRIV), "no private claim id anywhere in the answer");
  assert(r.json.includes('"p1"'), "page-kind entries stay");
  assertEquals(r.calls.filter((c) => WITHHELD.test(c.sql)).length, 1);
});

Deno.test("dossier: the owner still sees the claim in links and hidden", async () => {
  const r = await ideaAnswer(id({}), A);
  assertEquals((r.json.match(new RegExp(PRIV, "g")) ?? []).length, 2, "one link and one hidden entry");
});

Deno.test("dossier: the route binds the D2 subject in the withheld-claims read for every refused caller", async () => {
  for (const [label, cfg, who] of REFUSED) {
    const calls = await rig(cfg, who).idea();
    // the rig's picked links / hidden are empty, so no claim ref is read: the read is skipped, never bound to the raw subject
    assertEquals(calls.filter((c) => WITHHELD.test(c.sql) && c.args[1] !== null).length, 0, `${label}: never the raw subject`);
  }
});

// T6 (tester attempt 1): the guard that keeps sever / erase on the internal view
Deno.test("dependence: the privc guard `$3::text IS NOT NULL AND` stays, so a NULL viewer (sever / erase) is the internal view", async () => {
  const l = (await Deno.readTextFile(new URL("./repo/lifecycle.ts", import.meta.url))).replace(/\r\n/g, "\n");
  const i = l.indexOf("const OWNED_DEPENDENCE");
  const body = l.slice(i, l.indexOf("export async function dependence(", i));
  assert(/\$3::text IS NOT NULL AND d\.kind = 'claim_edge'\s+AND NOT \$\{claimIdVisibleTo/.test(body), "privc is false for a NULL $3");
  assert(/\$3::text IS NOT NULL AND \(\s+\(d\.kind = 'document_link'/.test(body), "others is false for a NULL $3");
});

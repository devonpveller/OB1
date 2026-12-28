// deno test --allow-read src/contracts/private_claim_d2_test.ts - no database (rw-private-claim-d2).
// The shared reads of public.claims (/claims, /search, /timeline, /neighbours, /sources/{id}/quality) show a person's
// private-only claims to that person alone, and "that person" is private-view rule D2 (identity/private_view.ts:37-41),
// privateEligible ? who.sub : null - NOT the raw identity subject. A recording stand-in database captures the bound
// owner parameter of each read's claim-visibility clause (claimVisibleTo(alias, "$n")); the contract app is mounted
// without the seam and a stand-in middleware sets the identity the seam would have set (the private_test.ts rig).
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
const SESSION = "f5200000-0000-4000-8000-000000000001";

// the bound claim owner of each read: which recorded statement, and which argument slot holds it
const READS: { name: string; path: string; match: RegExp; slot: number }[] = [
  { name: "claims", path: "/workbench/contract/claims", match: /FROM public\.claims c/i, slot: 7 },
  { name: "search", path: "/workbench/contract/search?q=contract&kinds=claim", match: /c\.text ILIKE/, slot: 3 },
  { name: "timeline", path: "/workbench/contract/timeline", match: /'claim_created'/, slot: 6 },
  { name: "neighbours", path: "/workbench/contract/neighbours?id=some-page", match: /WITH RECURSIVE nbr/, slot: 4 },
];

function rig(cfg: PrivateViewConfig, who: Identity | undefined) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => { calls.push({ sql, args }); return Promise.resolve([] as T[]); },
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
    owners: async (r: typeof READS[number]) => {
      calls.length = 0;
      await outer.request(r.path);
      const hit = calls.filter((c) => r.match.test(c.sql));
      assert(hit.length >= 1, `${r.name}: the read ran (${calls.length} statements)`);
      return hit.map((c) => c.args[r.slot]);
    },
  };
}

const id = (o: Partial<Identity>): Identity => ({ sub: A, actor: A, name: "a", key: A, kind: "user", admin: false, impersonating: null, ...o });
const ON: PrivateViewConfig = { signIn: true, defaultSub: "" };
const OFF: PrivateViewConfig = { signIn: false, defaultSub: A };

Deno.test("the owner signed in as themselves, or the default identity with sign-in off, binds their own subject", async () => {
  for (const [label, cfg, who] of [["signed in", ON, id({})], ["default identity", OFF, id({ kind: "default" })]] as const) {
    for (const r of READS) assertEquals(await rig(cfg, who).owners(r), [A], `${label}: ${r.name}`);
  }
});

Deno.test("another signed-in person binds their own subject, never the owner's", async () => {
  const b = id({ sub: B, actor: B, key: B });
  for (const r of READS) assertEquals(await rig(ON, b).owners(r), [B], r.name);
});

Deno.test("an admin impersonating the owner, openbrain-mcp / Open WebUI acting for the owner, a service, anonymous, no seam: bind null", async () => {
  const cases: [string, PrivateViewConfig, Identity | undefined][] = [
    ["admin impersonating A", ON, id({ actor: "lab-admin-0003", admin: true, impersonating: { reason: "x", since: "now" } })],
    ["mcp acting for A", ON, id({ kind: "on-behalf", actor: "service:mcp" })],
    ["owui acting for A", ON, id({ kind: "on-behalf", actor: "service:owui" })],
    ["a service", ON, id({ sub: "service:internal", actor: "service:internal", kind: "service" })],
    ["anonymous", ON, id({ sub: "anonymous:", actor: "anonymous:", kind: "anonymous" })],
    ["the default identity while sign-in is on", ON, id({ kind: "default" })],
    ["no seam (sign-in on)", ON, undefined],
    ["no seam (sign-in off)", OFF, undefined],
    ["a header identity naming A (sign-in off)", OFF, id({ kind: "header" })],
    ["on-behalf of A (sign-in off)", OFF, id({ kind: "on-behalf", actor: "service:mcp" })],
  ];
  for (const [label, cfg, who] of cases) {
    for (const r of READS) assertEquals(await rig(cfg, who).owners(r), [null], `${label}: ${r.name}`);
  }
});

Deno.test("timeline: the session subject is untouched, only the claim clause moves to the D2 subject", async () => {
  // an impersonating admin still sees the sessions of the person they act as (pre-existing, audited); claims are null
  const who = id({ actor: "lab-admin-0003", admin: true, impersonating: { reason: "x", since: "now" } });
  const calls: { sql: string; args: unknown[] }[] = [];
  const db: Db = { query: <T>(sql: string, args: unknown[] = []) => { calls.push({ sql, args }); return Promise.resolve([] as T[]); }, tx: () => Promise.reject(new Error("no tx")) };
  const { timeline } = await import("./repo/knowledge.ts");
  await timeline(db, null, null, null, 10, null, { sub: who.sub, key: who.key, actor: who.actor }, null);
  assertEquals(calls[0].args[4], A, "$5 is still the session subject");
  assertEquals(calls[0].args[6], null, "$7 (claim owner) is null");
  assertStringIncludes(calls[0].sql, "pr.owner_sub = $7::text");
});

Deno.test("quality: the claim owner is its own argument; no read of it binds the raw subject", async () => {
  const s = (await Deno.readTextFile(new URL("./repo/sources.ts", import.meta.url))).replace(/\r\n/g, "\n");
  const i = s.indexOf("export async function quality(");
  const body = s.slice(i, s.indexOf("\nexport ", i + 10) === -1 ? undefined : s.indexOf("\nexport ", i + 10));
  assert(body.includes("claimOwner: string | null = null"), "fails closed by default");
  assertEquals((body.match(/\[id, mf, claimOwner, seeHidden(?=[,\]])/g) ?? []).length, 2, "both claim reads bind claimOwner");
  assert(!/\[id, mf, who\.sub\]/.test(body), "no claim read binds who.sub");
  const a = (await Deno.readTextFile(new URL("./routes/appendix.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(a.includes("await identityOf(c), claimOwner(c), seesHiddenSources(await identityOf(c)));"), "the route passes the D2 subject");
  assert(!/owner: \(await identityOf\(c\)\)\.sub/.test(a), "claims() no longer binds the raw subject");
});

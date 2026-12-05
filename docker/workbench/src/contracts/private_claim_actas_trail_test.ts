// deno test -A src/contracts/private_claim_actas_trail_test.ts - no database (rw-claim-actas-trail).
// Two older paths by which a private claim from a person's private report reached someone else (rw-private-claim-d2-dossier
// round 3, F-R3-1 and F2):
//   1. create document (documents/seed.ts) copies the owner's private claims into a document; an admin acting as the owner
//      would read them back. The seed is REFUSED (403, audited) for an acted-as identity; the owner's own seed is unchanged.
//   2. /trail after a sever: the 'severed' entry's context lists the claim ids whose edge went. Only the D2 subject (the owner,
//      signed in as themselves) sees a private-only claim's id; every other caller gets the list without it.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import type { Identity } from "../middleware/identity.ts";
import type { PrivateViewConfig } from "../identity/private_view.ts";
import { DocError } from "../documents/repo.ts";
import { isActedAs, refuseSeedWhileActingAs, seedFromIdea } from "../documents/seed.ts";

const A = "lab-owner-aaaa-0001";
const B = "lab-bee-0002";
const SRC = "d2000000-0000-4000-8000-000000000001";
const IDEA = "d2000000-0000-4000-8000-0000000000e1";
const PRIV = "d2000000-0000-4000-8000-0000000000c1"; // private-only, owned by A
const SHARED = "d2000000-0000-4000-8000-0000000000c4"; // shared: visible to everyone
const MIXED = "D2000000-0000-4000-8000-0000000000C5"; // upper-case id: the letter-case check
const GHOST = "d2000000-0000-4000-8000-0000000000c9"; // no public.claims row anywhere

const id = (o: Partial<Identity>): Identity => ({ sub: A, actor: A, name: "a", key: A, kind: "user", admin: false, impersonating: null, ...o });
const ON: PrivateViewConfig = { signIn: true, defaultSub: "" };
const OFF: PrivateViewConfig = { signIn: false, defaultSub: A };
const IMP = id({ actor: "lab-admin-0003", admin: true, impersonating: { reason: "x", since: "now" } });
const REFUSED: [string, PrivateViewConfig, Identity | undefined][] = [
  ["admin impersonating A", ON, IMP],
  ["mcp acting for A", ON, id({ kind: "on-behalf", actor: "service:mcp" })],
  ["a service", ON, id({ sub: "service:internal", actor: "service:internal", kind: "service" })],
  ["another signed-in person", ON, id({ sub: B, actor: B, key: B })],
  ["the default identity while sign-in is on", ON, id({ kind: "default" })],
  ["a header identity naming A (sign-in off)", OFF, id({ kind: "header" })],
  ["no seam", ON, undefined],
];

// ── 2. /trail ──────────────────────────────────────────────────────────────────────────────────────
type Call = { sql: string; args: unknown[] };
const KEEP = /SELECT c\.id::text AS id FROM public\.claims c WHERE c\.id::text = ANY\(\$1::text\[\]\)/;
// id -> the private owner (null = shared); GHOST has no row
const ROWS = new Map<string, string | null>([[PRIV.toLowerCase(), A], [SHARED.toLowerCase(), null], [MIXED.toLowerCase(), null]]);
function trailRig(cfg: PrivateViewConfig, who: Identity | undefined) {
  const calls: Call[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (/FROM public\.source_trail_events te WHERE te\.kind NOT IN/.test(sql)) {
        return Promise.resolve([{
          kind: "severed", source_id: SRC, tombstone_id: null, state: "current", reason: null, at: "2026-12-01T00:00:00Z", lifecycle: "suppressed",
          context: { kind: "claim_edge", ref: "7", claims: [PRIV, SHARED, MIXED, GHOST], pages: [] },
        }] as T[]);
      }
      if (KEEP.test(sql)) {
        // the stand-in for claimVisibleTo: a public.claims row is returned when it is shared, or private to the bound owner
        const owner = args[1] as string | null;
        return Promise.resolve((args[0] as string[]).filter((x) => ROWS.has(x.toLowerCase()) && (ROWS.get(x.toLowerCase()) === null || ROWS.get(x.toLowerCase()) === owner))
          .map((x) => ({ id: x })) as T[]);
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
    calls,
    get: async () => {
      const r = await outer.request(`/workbench/contract/trail?source_id=${SRC}`);
      assertEquals(r.status, 200);
      const text = await r.text();
      return { text, json: JSON.parse(text) as { entries: { context: { claims: string[] } }[] } };
    },
  };
}

Deno.test("trail: the owner signed in, or the default identity with sign-in off, sees their private claim id in a severed entry", async () => {
  for (const [label, cfg, who] of [["signed in", ON, id({})], ["default identity", OFF, id({ kind: "default" })]] as const) {
    const r = await trailRig(cfg, who).get();
    assertEquals(r.json.entries[0].context.claims, [PRIV, SHARED, MIXED], `${label}: own, shared and mixed ids; the ghost id (no row) is dropped, fail closed`);
  }
});

Deno.test("trail: every other caller - B, the impersonating admin, mcp, a service, the default identity - gets no private claim id anywhere in the body", async () => {
  for (const [label, cfg, who] of REFUSED) {
    const rig = trailRig(cfg, who);
    const r = await rig.get();
    assertEquals(r.json.entries[0].context.claims, [SHARED, MIXED], `${label}: shared and mixed claims only`);
    assert(!r.text.toLowerCase().includes(PRIV.toLowerCase()), `${label}: the private claim id is absent from the body, in any letter case`);
    assert(!r.text.toLowerCase().includes(GHOST.toLowerCase()), `${label}: an id with no row is absent too`);
    // B signed in as themselves is a D2 subject too (their OWN private claims only); every other refused caller binds NULL
    assertEquals(rig.calls.find((c) => KEEP.test(c.sql))!.args[1], who?.kind === "user" && who.sub === B ? B : null, `${label}: the keep read's owner`);
  }
});

Deno.test("trail: counts and nested fields - the same entries for the owner and B; only the claim id list differs, no count or placeholder", async () => {
  const a = (await trailRig(ON, id({})).get()).json as Record<string, unknown>;
  const b = (await trailRig(ON, id({ sub: B, actor: B, key: B })).get()).json as Record<string, unknown>;
  assertEquals((a.entries as unknown[]).length, (b.entries as unknown[]).length);
  const strip = (j: Record<string, unknown>) => JSON.stringify(j, (k, v) => (k === "claims" ? undefined : v));
  assertEquals(strip(a), strip(b));
});

Deno.test("trail: the guards are wired - entries pass through withKeptClaims, the repo fails closed by default, the route passes the D2 subject", async () => {
  const k = (await Deno.readTextFile(new URL("./repo/knowledge.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(k.includes("context: withKeptClaims(r.context, kept)"), "entries are filtered");
  assert(k.includes("claimOwner: string | null = null"), "fails closed by default");
  const a = (await Deno.readTextFile(new URL("./routes/appendix.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(/kn\.trail\([^;]*await identityOf\(c\), claimOwner\(c\), seesHiddenSources\(await identityOf\(c\)\)\)\)/s.test(a), "the trail route passes the D2 subject (then seeHidden: V6 integration with rw-hidden-source-reads)");
});

// ── 1. the seed ────────────────────────────────────────────────────────────────────────────────────
function seedRig() {
  const calls: Call[] = [];
  const db: Db = {
    query: <T>(sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      return Promise.resolve([] as T[]);
    },
    tx: async <T>(fn: (t: Db) => Promise<T>) => await fn(db),
  };
  return { db, calls };
}
const audits = (calls: Call[]) => calls.filter((c) => /INSERT INTO public\.admin_audit/.test(c.sql));

Deno.test("seed: acted-as identities are told apart from the owner", () => {
  assert(isActedAs(IMP));
  assert(isActedAs(id({ kind: "on-behalf", actor: "service:mcp" })));
  assert(!isActedAs(id({})), "the owner signed in");
  assert(!isActedAs(id({ kind: "default" })), "the default identity");
  assert(!isActedAs(id({ kind: "header" })), "a header identity acts as itself");
});

Deno.test("seed: an admin impersonating A is refused 403 with an admin_audit row, before the idea is read or anything is written", async () => {
  const { db, calls } = seedRig();
  const e = await assertRejects(() => seedFromIdea(db, new RegistryReader(db), IDEA, IMP), DocError);
  assertEquals((e as DocError).status, 403);
  assert(!calls.some((c) => /public\.ideas|pg_advisory|user_document_listings/.test(c.sql)), "no idea read, no lock, no document");
  const au = audits(calls);
  assertEquals(au.length, 1);
  assertEquals(au[0].args.slice(0, 2), ["lab-admin-0003", A], "actor then subject");
  assert(String(au[0].args[3]).startsWith("refused:"), "the audited reason says it was refused");
  assertEquals(au[0].args[5], "/workbench/documents/seed");
});

Deno.test("seed: the refusal stands even when the audit write fails", async () => {
  const db: Db = { query: () => Promise.reject(new Error("db down")), tx: (f) => f(db) };
  const e = await assertRejects(() => refuseSeedWhileActingAs(db, IMP), DocError);
  assertEquals((e as DocError).status, 403);
});

Deno.test("seed: an on-behalf caller is refused the same way", async () => {
  const { db } = seedRig();
  await assertRejects(() => refuseSeedWhileActingAs(db, id({ kind: "on-behalf", actor: "service:mcp" })), DocError);
});

Deno.test("seed: the owner's own seed is unchanged - no audit row, the idea is read as the owner with the owner's own subject as the claim owner", async () => {
  const { db, calls } = seedRig();
  const e = await assertRejects(() => seedFromIdea(db, new RegistryReader(db), IDEA, id({})), DocError); // the stand-in has no idea row
  assertEquals((e as DocError).status, 404);
  assertEquals(audits(calls).length, 0, "nothing audited for the owner");
  const row = calls.find((c) => /FROM public\.ideas i WHERE i\.id = \$1/.test(c.sql))!;
  assertEquals(row.args, [IDEA, A]);
  const s = (await Deno.readTextFile(new URL("../documents/seed.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assertEquals((s.match(/readIdea\(db, ideaId, who, who\.sub\)/g) ?? []).length, 2, "both reads still bind the owner's own subject");
});

Deno.test("seed: the guard runs first in seedFromIdea", async () => {
  const s = (await Deno.readTextFile(new URL("../documents/seed.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(s.includes("opts: { folder?: string } = {}) {\n  await refuseSeedWhileActingAs(db, who);\n"));
});

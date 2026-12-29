// deno test --allow-read --allow-write --allow-env src/contracts/pod_about_route_test.ts - rwr-pod-about-api, the preview route and the options on the
// request behind the REAL identity seam, over an in-memory stand-in for the few tables the resolvers read (the SQL's own predicates run in the lab:
// pod_about_api_integration_test.ts). Two identities; one 404 for every "not yours, missing or malformed" thing; fixed 400 sentences; no-store on every answer.
// Case ids (R1..) are the ones test-plans/rwr-pod-about-api.md names.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import { identitySeam, seamDeps } from "../middleware/identity.ts";
import { SENTENCES } from "./logic/pod_about.ts";
import { resolveParts } from "./repo/episode_inputs.ts";
import type { Identity } from "../middleware/identity.ts";

const A = "paa-unit-a", B = "paa-unit-b";
const IDEA = "11111111-1111-4111-8111-111111111111";
const REPORT = "22222222-2222-4222-8222-222222222222";
const C1 = "c1111111-1111-4111-8111-111111111111", C2 = "c2222222-2222-4222-8222-222222222222";
const MARK = "PaaUnitSecret";
const NO_STORE = "private, no-store";
// the route says "private, no-store"; a refusal that comes before the route (the owner-scope net, requireKey) says "no-store, private": both mean the same
const noStore = (h: string | null) => !!h && /no-store/.test(h) && /private/.test(h);

// the statements the resolvers and the preview run, answered by their tag text with the same ownership predicates as the SQL
const SRC1 = "5a111111-1111-4111-8111-111111111111", SRC2 = "5a222222-2222-4222-8222-222222222222";
function fakeDb(withSources = false): Db {
  const d: Db = {
    query: <T>(sql: string, args: unknown[] = []): Promise<T[]> => {
      const a = args as string[];
      let rows: unknown[] = [];
      if (/FROM public\.ideas WHERE id/.test(sql)) rows = a[0] === IDEA && a[1] === A ? [{ id: IDEA, title: "An idea", summary: `Summary ${MARK}` }] : [];
      else if (/private_report_claims_of_idea/.test(sql)) rows = a[0] === IDEA && a[1] === A ? [{ id: C1, text: `claim one ${MARK}`, confidence: 1 }, { id: C2, text: `claim two ${MARK}`, confidence: 1 }] : [];
      else if (/FROM public\.research_private_reports WHERE id/.test(sql)) rows = a[0] === REPORT && a[1] === A ? [{ id: REPORT, idea_id: IDEA, title: "A report", content: `Report ${MARK}` }] : [];
      else if (/FROM public\.refinery_user_sources rus|refinery_user_sources/.test(sql)) rows = withSources && a[0] === IDEA ? [{ id: SRC1, title: "Source one", excerpt: `text SrcExcerptSecret one`, n: "2" }, { id: SRC2, title: "Source two", excerpt: `text SrcExcerptSecret two`, n: "2" }] : [];
      else if (/SAVEPOINT|episode_cloud_state/.test(sql)) rows = [];
      return Promise.resolve(rows as T[]);
    },
    tx: <T>(fn: (t: Db) => Promise<T>): Promise<T> => fn(d),
  };
  return d;
}

function served(withSources = false) {
  const db = fakeDb(withSources);
  const logs: string[] = [];
  const app = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")),
    chunk: () => [], mountsRoot: "/nonexistent", streamPollMs: 10, log: (m) => logs.push(m),
  });
  const env = (k: string) => ({ WORKSPACE_IDENTITY_HEADER: "X-Test-Sub" } as Record<string, string>)[k];
  const front = new Hono();
  front.use("*", identitySeam(seamDeps(null, env)));
  front.route("/", app);
  const call = async (as: string, body: unknown) => {
    const res = await front.request("/workbench/contract/podcasts/inputs-preview", {
      method: "POST", headers: { "X-Test-Sub": as, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  return { call, logs };
}
const FIXED = new Set<string>(Object.values(SENTENCES));

Deno.test("R1: A's preview lists the idea and both claims, included, with counts; no-store; the body has labels and a number, never the idea's text", async () => {
  const s = served();
  const r = await s.call(A, { from: { kind: "idea", id: IDEA } });
  assertEquals(r.status, 200, r.text);
  assertEquals(r.headers.get("cache-control"), NO_STORE);
  assertEquals(r.json.counts, { idea: 1, claim: 2 });
  assertEquals(r.json.items.map((i: { included: boolean }) => i.included), [true, true, true]);
  assert(!r.text.includes("Summary " + MARK), "no body text in the preview");
  const some = await s.call(A, { from: { kind: "idea", id: IDEA }, options: { scope: "chosen", chosen: [{ type: "claim", id: C2 }] } });
  assertEquals(some.json.counts, { idea: 1, claim: 1 });
  assertEquals(some.json.items.map((i: { id: string; included: boolean }) => [i.id === C1 ? "c1" : i.id === C2 ? "c2" : "idea", i.included]), [["idea", true], ["c1", false], ["c2", true]]);
});

Deno.test("R2: B's preview of A's thing, of a missing thing and of a made-up id is ONE 404, byte for byte, no-store, naming nothing", async () => {
  const s = served();
  const bodies = new Set<string>();
  for (const from of [{ kind: "idea", id: IDEA }, { kind: "report", id: REPORT }, { kind: "idea", id: "99999999-9999-4999-8999-999999999999" }, { kind: "run", id: IDEA },
    { kind: "document", id: "documents/x/y.md" }, { kind: "topic", id: "content/none" }, { kind: "idea", id: "not-a-uuid" }]) {
    const r = await s.call(B, { from });
    assertEquals(r.status, 404, JSON.stringify(from));
    assertEquals(r.headers.get("cache-control"), NO_STORE, JSON.stringify(from));
    bodies.add(r.text);
    assert(!r.text.includes(MARK) && !r.text.includes(IDEA));
  }
  assertEquals(bodies.size, 1, "the same body for every refusal");
});

Deno.test("R3: another person's claim id on one's own idea is the same 404 as a made-up one, and nothing partial is echoed", async () => {
  const s = served();
  const mine = { kind: "idea", id: IDEA };
  const other = await s.call(A, { from: mine, options: { scope: "chosen", chosen: [{ type: "claim", id: "someone-elses-claim" }] } });
  const mixed = await s.call(A, { from: mine, options: { scope: "chosen", chosen: [{ type: "claim", id: C1 }, { type: "claim", id: "c9999999-9999-4999-8999-999999999999" }] } });
  assertEquals(other.status, 404);
  assertEquals(other.text, mixed.text);
  assert(!mixed.text.includes(MARK) && !mixed.text.includes(C1));
  for (const r of [other, mixed]) assertEquals(r.headers.get("cache-control"), NO_STORE);
});

Deno.test("R4: every malformed option is a 400 with a fixed sentence that names nothing sent, no-store - including a key the schema does not know and an extra key on a chosen item", async () => {
  const s = served();
  const H = "HostileMarker7731";
  const from = { kind: "idea", id: IDEA };
  const bad: unknown[] = [
    { [H]: true }, { scope: H }, { scope: "whole" }, { scope: "chosen", chosen: [{ type: "claim", id: "a", [H]: 1 }] }, { scope: "chosen", chosen: [{ type: "quote", id: H }] },
    { scope: "chosen", chosen: [{ type: "claim", id: H }, { type: "claim", id: H }] }, { chosen: [{ type: "claim", id: H }] }, { focus: `${H}\nx` }, { focus: H + "x".repeat(300) },
    { length_minutes: 2 }, { length_minutes: 61 }, { length_minutes: 7.5 }, { passage: H },
  ];
  for (const options of bad) {
    const r = await s.call(A, { from, options });
    assertEquals(r.status, 400, JSON.stringify(options).slice(0, 80) + " " + r.text.slice(0, 120));
    assert(FIXED.has(r.json?.error), `fixed sentence (${r.json?.error})`);
    assert(!r.text.includes(H), "names nothing the caller sent");
    assertEquals(r.headers.get("cache-control"), NO_STORE);
  }
  const a = await s.call(A, { from: { kind: "discussion", id: IDEA } });
  assertEquals(a.status, 409);
  assertEquals(a.headers.get("cache-control"), NO_STORE);
  assertEquals(a.text, (await s.call(A, { from: { kind: "discussion", id: "other" } })).text, "one answer whatever the id");
});

Deno.test("R5: an unexpected error answers 'internal' with no text of it, and is answered without any text of it (the server's log, not the caller, gets the database's words)", async () => {
  const db = fakeDb();
  const boom: Db = { query: () => Promise.reject(new Error(`database said ${MARK}`)), tx: (fn) => fn(boom) };
  const app = createContractApp({ db: boom, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")), chunk: () => [], mountsRoot: "/nonexistent", streamPollMs: 10, log: () => {} });
  const env = (k: string) => ({ WORKSPACE_IDENTITY_HEADER: "X-Test-Sub" } as Record<string, string>)[k];
  const front = new Hono();
  front.use("*", identitySeam(seamDeps(null, env)));
  front.route("/", app);
  const res = await front.request("/workbench/contract/podcasts/inputs-preview", { method: "POST", headers: { "X-Test-Sub": A, "content-type": "application/json" }, body: JSON.stringify({ from: { kind: "idea", id: IDEA } }) });
  const text = await res.text();
  assertEquals(res.status, 500);
  assert(!text.includes(MARK) && !text.includes("database said"));
  assertEquals(res.headers.get("cache-control"), NO_STORE);
});

Deno.test("R6: A's preview lists the idea's sources as tickable; ticking one includes it; a source id that is not this idea's (or not a source) is the same 404 as a made-up one; B sees none", async () => {
  const s = served(true);
  const r = await s.call(A, { from: { kind: "idea", id: IDEA } });
  assertEquals(r.status, 200, r.text);
  assertEquals(r.json.candidates, { idea: 1, claim: 2, source: 2 });
  assertEquals(r.json.counts, { idea: 1, claim: 2 }, "under the default scope a source is listed and not included");
  assertEquals(r.json.items.filter((i: { type: string; included: boolean }) => i.type === "source").map((i: { included: boolean }) => i.included), [false, false]);
  assert(!r.text.includes("SrcExcerptSecret"), "labels only: no source text in the preview");
  const some = await s.call(A, { from: { kind: "idea", id: IDEA }, options: { scope: "chosen", chosen: [{ type: "source", id: SRC2 }] } });
  assertEquals(some.json.counts, { idea: 1, source: 1 });
  assertEquals(some.json.items.filter((i: { included: boolean }) => i.included).map((i: { id: string }) => i.id), [IDEA, SRC2]);
  const other = await s.call(A, { from: { kind: "idea", id: IDEA }, options: { scope: "chosen", chosen: [{ type: "source", id: "5a999999-9999-4999-8999-999999999999" }] } });
  const asClaim = await s.call(A, { from: { kind: "idea", id: IDEA }, options: { scope: "chosen", chosen: [{ type: "claim", id: SRC1 }] } });
  assertEquals(other.status, 404);
  assertEquals(other.text, asClaim.text);
  const b = await s.call(B, { from: { kind: "idea", id: IDEA }, options: { scope: "chosen", chosen: [{ type: "source", id: SRC1 }] } });
  assertEquals(b.status, 404);
  assertEquals(b.text, other.text);
});

Deno.test("R7: a private report is refused ENTIRELY to an administrator acting as its owner (impersonating, or actor not the subject with no record): the same null as a missing report; the owner still gets it", async () => {
  const db = fakeDb();
  const who = (extra: Partial<Identity>): Identity => ({ sub: A, actor: A, name: A, key: A, kind: "user", admin: false, impersonating: null, ...extra });
  const from = { kind: "report", id: REPORT };
  const own = await resolveParts({ db }, who({ kind: "header" }), from);
  assert(own && own.head[0].type === "report" && own.pre[0].includes(MARK), "the owner gets the report");
  const imp = who({ admin: true, actor: "paa-admin", impersonating: { reason: "x", since: "2026-12-01T00:00:00Z" } });
  const norec = who({ actor: "paa-admin" });
  const missing = await resolveParts({ db }, who({}), { kind: "report", id: "99999999-9999-4999-8999-999999999999" });
  assertEquals(missing, null);
  assertEquals(await resolveParts({ db }, imp, from), null, "impersonating: refused like a missing report");
  assertEquals(await resolveParts({ db }, norec, from), null, "actor is not the subject, no record: refused too");
});

Deno.test("R8 (D1): a document or a report over the text limit is cut by compose, so the preview says so: text_clipped is true, the text is the limit, and a highlight is searched in the cut text only", async () => {
  const { compose, TEXT_MAX } = await import("./logic/pod_about.ts");
  const doc = "word ".repeat(14_000) + "TAILMARK";
  const db = fakeDb();
  const parts = await resolveParts({ db, readOwnDocument: () => Promise.resolve({ path: "documents/x/y.md", content: doc }) }, { sub: A, actor: A, name: A, key: A, kind: "header", admin: false, impersonating: null } as Identity, { kind: "document", id: "documents/x/y.md" });
  assert(parts);
  const m = compose(parts, "document", {}).m!;
  assertEquals(m.text.length, TEXT_MAX);
  assert(m.cut, "the cut is shown");
  assert(!m.text.includes("TAILMARK"));
  let refused = "";
  try { compose(parts, "document", { scope: "highlight", passage: "TAILMARK" }); } catch (e) { refused = (e as Error).message; }
  assertEquals(refused, SENTENCES.notFoundPassage, "text beyond the limit cannot be highlighted: it is not in the material");
});

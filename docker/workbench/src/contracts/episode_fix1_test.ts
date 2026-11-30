// rwr-episode-from, fix round 1: what the first test attempt found, and the mutants only the lab used to guard.
//   D1  the script is never given more than the owner is shown (a list over the 200-item cap)
//   D2  an episode with no render request (the daily digest's) has no share path
//   X1-X4, M9b  owner filters, the digest comparison, the episode item and the recorded items, over a fake Db.
// No database: the two-identity cases over a real one stay in episode_from_integration_test.ts (the lab).
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { CLAIMS_LISTED_MAX, disclosureHash, disclosureText, type DisclosureItem, item, itemsOf, ITEMS_MAX } from "./logic/episode_inputs.ts";
import { RESOLVERS } from "./repo/episode_inputs.ts";
import { createRequest, disclosureItems, NOT_SHAREABLE, setShared, sharePreview } from "./repo/podcasts.ts";
import type { Db } from "./db.ts";

const A = "user-a";
const B = "user-b";
const WHO = { sub: A, actor: A, name: "A", key: "k" };
const IDEA = "11111111-1111-4111-8111-111111111111";
const N = 250;
const claims = Array.from({ length: N }, (_, i) => ({ id: `c${i}`, text: `claim ${i} MARK-${i}-end`, confidence: 0.5 }));
const mark = (i: number) => `MARK-${i}-end`;

// a Db that applies the owner filter ONLY if the statement carries it (so a removed filter shows)
function ownerDb(owner: string) {
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      if (/FROM public\.ideas/.test(sql)) {
        const ok = !/owner_sub = \$2/.test(sql) || args[1] === owner;
        return Promise.resolve((ok ? [{ id: IDEA, title: "My idea", summary: "summary" }] : []) as never);
      }
      if (/private_report_claims_of_idea/.test(sql)) return Promise.resolve(claims as never);
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(db),
  };
  return db;
}

Deno.test("D1 idea: with 250 private claims every claim the script is given is in the list, and the list is within the cap", async () => {
  const m = await RESOLVERS.idea({ db: ownerDb(A) }, WHO, IDEA);
  assert(m);
  const listed = m.items.filter((i) => i.type === "claim");
  const inText = claims.filter((_, i) => m.text.includes(mark(i)));
  assert(inText.length > 0, "(control) some claims reach the script");
  for (const c of inText) assert(listed.some((l) => l.id === c.id), `claim ${c.id} is in the script but not listed`);
  assert(m.items.length <= ITEMS_MAX);
  assertEquals(listed.length, CLAIMS_LISTED_MAX);
});

Deno.test("D1 run: with 250 claims in the result every claim in the script is listed", async () => {
  const RUN = "22222222-2222-4222-8222-222222222222";
  const db: Db = {
    query: (sql: string) => {
      if (/FROM public\.research_jobs/.test(sql)) return Promise.resolve([{ id: RUN, question: "q", result: { claims: claims.map((c) => ({ text: c.text })) } }] as never);
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(db),
  };
  const m = await RESOLVERS.run({ db }, WHO, RUN);
  assert(m);
  const listed = m.items.filter((i) => i.type === "claim");
  for (let i = 0; i < N; i++) if (m.text.includes(mark(i))) assert(listed.some((l) => l.label.includes(mark(i))), `claim ${i} in the script, not listed`);
  assert(m.items.length <= ITEMS_MAX);
  assert(m.text.includes(mark(0)) && !m.text.includes(mark(N - 1)), "(control) the cut is real: the last claim is in neither");
});

Deno.test("D1 report: the claims it lists stay within the cap and none is in the script unlisted", async () => {
  const REP = "33333333-3333-4333-8333-333333333333";
  const db: Db = {
    query: (sql: string) => {
      if (/FROM public\.research_private_reports/.test(sql)) return Promise.resolve([{ id: REP, idea_id: IDEA, title: "R", content: "report body" }] as never);
      if (/private_report_claims_of_idea/.test(sql)) return Promise.resolve(claims as never);
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(db),
  };
  const m = await RESOLVERS.report({ db }, WHO, REP);
  assert(m);
  assert(m.items.length <= ITEMS_MAX);
  for (let i = 0; i < N; i++) if (m.text.includes(mark(i))) assert(m.items.some((l) => l.label.includes(mark(i))));
});

Deno.test("D1 itemsOf never cuts what the resolver recorded (a cut would hide items from the owner)", () => {
  const many = Array.from({ length: 300 }, (_, i) => item("claim", `c${i}`, `claim ${i}`));
  assertEquals(itemsOf({ source: { items: many } }).length, 300);
});

// ---- the share step over a fake Db ----
interface Ep { id: string; owner: string; shared: boolean; title: string; request_id: string | null }
function shareDb(eps: Ep[], reqs: { id: string; requester: string; input: unknown }[]) {
  const updates: unknown[][] = [];
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      if (/FROM public\.podcast_episodes/.test(sql)) {
        const scoped = /owner_sub = \$2/.test(sql);
        const r = eps.filter((e) => e.id === args[0] && (!scoped || e.owner === args[1]));
        return Promise.resolve(r.map((e) => ({ id: e.id, title: e.title, shared: e.shared, request_id: e.request_id })) as never);
      }
      if (/FROM public\.podcast_render_requests/.test(sql)) {
        const scoped = /requester_sub = \$2/.test(sql);
        return Promise.resolve(reqs.filter((r) => r.id === args[0] && (!scoped || r.requester === args[1])).map((r) => ({ input: r.input })) as never);
      }
      if (/UPDATE public\.podcast_episodes/.test(sql)) {
        updates.push(args);
        const e = eps.find((x) => x.id === args[0]);
        if (e) e.shared = /shared = true/.test(sql);
        return Promise.resolve([] as never);
      }
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(db),
  };
  return { db, updates };
}
const E1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const R1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ideaInput = (n: number) => ({
  source: { kind: "idea", id: IDEA, title: "T", text: "x", items: [item("idea", IDEA, "My idea"), ...Array.from({ length: n }, (_, i) => item("claim", `c${i}`, `claim ${i}`))] },
});

Deno.test("D1 preview: the list shown is every item recorded on the request, with no silent cut", async () => {
  const { db } = shareDb([{ id: E1, owner: A, shared: false, title: "Ep", request_id: R1 }], [{ id: R1, requester: A, input: ideaInput(250) }]);
  const pv = await sharePreview(db, A, E1);
  assertEquals(pv.would_share.length, 1 + 1 + 250, "episode + idea + 250 claims");
  assertEquals(pv.share_digest, await disclosureHash(pv.would_share));
});

Deno.test("D2 a digest episode (no request): preview and share are refused, nothing is written; unshare still works", async () => {
  const { db, updates } = shareDb([{ id: E1, owner: A, shared: false, title: "Daily", request_id: null }], []);
  await assertRejects(() => sharePreview(db, A, E1), Error, NOT_SHAREABLE);
  await assertRejects(() => setShared(db, A, E1, true, "0".repeat(64)), Error, NOT_SHAREABLE);
  assertEquals(updates.length, 0);
  assertEquals((await setShared(db, A, E1, false, undefined)).shared, false);
});

Deno.test("M9b the digest is compared by behaviour: none, wrong and stale digests share nothing; the right one shares", async () => {
  const eps: Ep[] = [{ id: E1, owner: A, shared: false, title: "Ep", request_id: R1 }];
  const { db, updates } = shareDb(eps, [{ id: R1, requester: A, input: ideaInput(2) }]);
  for (const d of [undefined, "", "0".repeat(64), await disclosureHash([item("episode", E1, "Ep")])]) {
    await assertRejects(() => setShared(db, A, E1, true, d), Error, "review what would be shared first");
  }
  assertEquals(updates.length, 0);
  assertEquals(eps[0].shared, false);
  const pv = await sharePreview(db, A, E1);
  assertEquals((await setShared(db, A, E1, true, pv.share_digest)).shared, true);
  assertEquals(updates.length, 1);
});

Deno.test("X2 a non-owner can neither preview, share nor unshare: one NotFound as for a missing episode, nothing written", async () => {
  const eps: Ep[] = [{ id: E1, owner: A, shared: true, title: "Ep", request_id: R1 }];
  const { db, updates } = shareDb(eps, [{ id: R1, requester: A, input: ideaInput(1) }]);
  const missing = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const msgs = new Set<string>();
  for (const f of [() => sharePreview(db, B, E1), () => sharePreview(db, B, missing), () => setShared(db, B, E1, false, undefined), () => setShared(db, B, E1, true, "x"), () => setShared(db, B, missing, false, undefined)]) {
    try {
      await f();
      throw new Error("allowed");
    } catch (e) {
      assertEquals((e as Error).constructor.name, "NotFound");
      msgs.add((e as Error).message);
    }
  }
  assertEquals(msgs.size, 1);
  assertEquals(updates.length, 0);
  assertEquals(eps[0].shared, true);
});

Deno.test("X3 the episode itself is in the list for a personal kind; a topic lists only its page (unreachable from cloud, no episode item); X4 the request's items are in it", async () => {
  const { db } = shareDb([], [{ id: R1, requester: A, input: ideaInput(2) }]);
  const e = { id: E1, title: "Ep", shared: false, request_id: R1 };
  assertEquals((await disclosureItems(db, A, e)).map((i: DisclosureItem) => i.type), ["episode", "idea", "claim", "claim"]);
  const t = shareDb([], [{ id: R1, requester: A, input: { source: { kind: "topic", id: "x", title: "t", text: "x", items: [{ type: "topic", id: "x", label: "t", marker: "unreachable" }] } } }]);
  assertEquals((await disclosureItems(t.db, A, e)).map((i: DisclosureItem) => [i.type, i.marker]), [["topic", "unreachable"]]);
  assert(disclosureText("podcast", []).includes("[nothing private]"));
});

Deno.test("X1 the idea resolver reads only the caller's own idea: another user's reads as missing", async () => {
  assertEquals(await RESOLVERS.idea({ db: ownerDb(A) }, { sub: B, actor: B, name: "B", key: "k" }, IDEA), null);
  assert(await RESOLVERS.idea({ db: ownerDb(A) }, WHO, IDEA));
});

Deno.test("X4 createRequest records the resolver's items on the request row", async () => {
  const inserted: unknown[][] = [];
  const base = ownerDb(A);
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      if (/FROM public\.podcast_teams/.test(sql)) return Promise.resolve([{ id: "t1" }] as never);
      if (/INSERT INTO public\.podcast_render_requests/.test(sql)) {
        inserted.push(args);
        return Promise.resolve([{ id: "r1" }] as never);
      }
      return base.query(sql, args);
    },
    tx: (fn) => fn(db),
  };
  await createRequest(db, WHO, { team_id: "t1", title: "T", from: { kind: "idea", id: IDEA } });
  const input = JSON.parse(String(inserted[0][4]));
  assertEquals(input.source.items[0].type, "idea");
  assertEquals(input.source.items.length, 1 + CLAIMS_LISTED_MAX);
});

Deno.test("Dredd needs an example on the PARAMETER: every path parameter of the API description carries one (not only inside its schema)", async () => {
  const doc = JSON.parse(await Deno.readTextFile(new URL("./generated/openapi.json", import.meta.url)));
  const bad: string[] = [];
  for (const [path, ops] of Object.entries(doc.paths as Record<string, Record<string, { parameters?: { in: string; name: string; example?: unknown; default?: unknown }[] }>>)) {
    for (const [method, op] of Object.entries(ops)) {
      for (const p of op.parameters ?? []) if (p.in === "path" && p.example === undefined && p.default === undefined) bad.push(`${method} ${path} {${p.name}}`);
    }
  }
  assertEquals(bad, []);
});

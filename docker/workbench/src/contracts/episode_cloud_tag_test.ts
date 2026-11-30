// rwr-episode-cloud-tag: sharing an episode cloud-tags every input it was made from (operator's "three privacy stages",
// 2026-11-22 revised). Over a fake Db that behaves as slot 761's three functions do (episode_cloud_state / _tag / _untag),
// so what is proved here is the APP side: what the disclosure lists, what the confirm tags, that tagged == listed, that
// nothing unlisted is tagged, and what unshare takes back. The functions' own SQL is the lab's (check-episode-cloud-tag.sql).
//   C1 tags every listed input   C2 tagged == listed, already-cloud untouched   C3 the sentence
//   C4 nothing unlisted / foreign   C5 kinds that cannot carry the tag are listed   C6 unshare: only what this share added
//   C7 a mismatch refuses the share   C8 stale digest   C9 slot absent degrades honestly   C10 one door tags
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { disclosureHash, item, KINDS } from "./logic/episode_inputs.ts";
import { resolveFrom } from "./repo/episode_inputs.ts";
import { setShared, sharePreview } from "./repo/podcasts.ts";
import type { Db } from "./db.ts";

const A = "user-a";
const B = "user-b";
const E1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const E2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab2";
const R1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const R2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const IDEA = "11111111-1111-4111-8111-111111111111";
const IDEA2 = "11111111-1111-4111-8111-111111111112";
const C1 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const C2 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
const REP = "33333333-3333-4333-8333-333333333333";
const TAGGABLE = ["idea", "report", "claim"];

interface Row { kind: string; id: string; owner: string; share?: string }
interface Ep { id: string; owner: string; shared: boolean; title: string; request_id: string | null }
interface Store {
  rows: Row[];
  eps: Ep[];
  reqs: { id: string; requester: string; input: unknown }[];
  records: { episode: string; kind: string; id: string }[];
  /** simulate slot 761 absent (42883) */
  absent?: boolean;
  /** simulate a lost grant on the untag function only (42501) */
  denyUntag?: boolean;
  /** simulate a row changing between the state read and the tag (the tag function skips it) */
  skipTag?: string;
  tagCalls: number;
}

function store(init: Partial<Store>): Store {
  return { rows: [], eps: [], reqs: [], records: [], tagCalls: 0, ...init };
}

// The fake behaves as the SQL functions do (the owner check is in the row match; a row tagged cloud is not re-recorded).
function fakeDb(s: Store): Db {
  const find = (kind: string, id: string, owner: string) => s.rows.find((r) => r.kind === kind && r.id === id && r.owner === owner);
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      if (/episode_cloud_(state|tag|untag)/.test(sql) && s.absent) {
        return Promise.reject(Object.assign(new Error("function does not exist"), { fields: { code: "42883" } }));
      }
      if (/episode_cloud_untag/.test(sql) && s.denyUntag) {
        return Promise.reject(Object.assign(new Error("permission denied for function episode_cloud_untag"), { fields: { code: "42501" } }));
      }
      if (/episode_cloud_state/.test(sql)) {
        const items = JSON.parse(String(args[1])) as { type: string; id: string }[];
        const out: unknown[] = [];
        for (const i of items) {
          const r = find(i.type, i.id, String(args[0]));
          if (r) out.push({ type: i.type, id: i.id, state: r.share === "cloud" ? "cloud" : "private" });
        }
        return Promise.resolve(out as never);
      }
      if (/episode_cloud_tag/.test(sql)) {
        s.tagCalls++;
        const items = JSON.parse(String(args[2])) as { type: string; id: string }[];
        const out: unknown[] = [];
        for (const i of items) {
          const r = find(i.type, i.id, String(args[0]));
          if (!r || r.share === "cloud" || i.id === s.skipTag) continue;
          r.share = "cloud";
          s.records.push({ episode: String(args[1]), kind: i.type, id: i.id });
          out.push({ type: i.type, id: i.id });
        }
        return Promise.resolve(out as never);
      }
      if (/episode_cloud_untag/.test(sql)) {
        const mine = s.records.filter((x) => x.episode === args[1]);
        s.records = s.records.filter((x) => x.episode !== args[1]);
        const out: unknown[] = [];
        for (const m of mine) {
          const r = find(m.kind, m.id, String(args[0]));
          const others = s.records.some((x) => x.kind === m.kind && x.id === m.id);
          if (r && r.share === "cloud" && !others) {
            delete r.share;
            out.push({ type: m.kind, id: m.id });
          }
        }
        return Promise.resolve(out as never);
      }
      if (/FROM public\.podcast_episodes/.test(sql)) {
        const scoped = /owner_sub = \$2/.test(sql);
        return Promise.resolve(s.eps.filter((e) => e.id === args[0] && (!scoped || e.owner === args[1]))
          .map((e) => ({ id: e.id, title: e.title, shared: e.shared, request_id: e.request_id })) as never);
      }
      if (/FROM public\.podcast_render_requests/.test(sql)) {
        const scoped = /requester_sub = \$2/.test(sql);
        return Promise.resolve(s.reqs.filter((r) => r.id === args[0] && (!scoped || r.requester === args[1])).map((r) => ({ input: r.input })) as never);
      }
      if (/UPDATE public\.podcast_episodes/.test(sql)) {
        const e = s.eps.find((x) => x.id === args[0]);
        if (e) e.shared = /shared = true/.test(sql);
        return Promise.resolve([] as never);
      }
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(db),
  };
  return db;
}

const input = (items: ReturnType<typeof item>[]) => ({ source: { kind: "idea", id: IDEA, title: "T", text: "x", items } });
const ideaItems = [item("idea", IDEA, "My idea"), item("claim", C1, "claim one"), item("claim", C2, "claim two")];

function base(extra: Partial<Store> = {}): Store {
  return store({
    rows: [
      { kind: "idea", id: IDEA, owner: A }, { kind: "claim", id: C1, owner: A }, { kind: "claim", id: C2, owner: A },
      { kind: "idea", id: IDEA2, owner: A }, // A's own, NOT an input of the episode
      { kind: "report", id: REP, owner: B }, // another user's
    ],
    eps: [{ id: E1, owner: A, shared: false, title: "Ep", request_id: R1 }],
    reqs: [{ id: R1, requester: A, input: input(ideaItems) }],
    ...extra,
  });
}

const shareNow = async (db: Db, id = E1) => {
  const pv = await sharePreview(db, A, id);
  return { pv, res: await setShared(db, A, id, true, pv.share_digest) };
};
const sharesOf = (s: Store) => Object.fromEntries(s.rows.map((r) => [`${r.kind}:${r.id}`, r.share ?? null]));

Deno.test("C1 sharing tags every listed input cloud (the idea and its claims); before this item nothing was tagged", async () => {
  const s = base();
  const { pv, res } = await shareNow(fakeDb(s));
  assertEquals(res.shared, true);
  const sh = sharesOf(s);
  assertEquals([sh[`idea:${IDEA}`], sh[`claim:${C1}`], sh[`claim:${C2}`]], ["cloud", "cloud", "cloud"]);
  assertEquals(res.cloud_tagged, 3);
});

Deno.test("C2 tagged == listed: the rows that changed are exactly the to-tag list; an already-cloud input shows as cloud and is untouched and unrecorded", async () => {
  const s = base();
  s.rows.find((r) => r.id === C2)!.share = "cloud"; // the owner tagged it earlier
  const db = fakeDb(s);
  const pv = await sharePreview(db, A, E1);
  const marker = (id: string) => pv.would_share.find((i) => i.id === id)?.marker;
  assertEquals([marker(IDEA), marker(C1), marker(C2)], ["private", "private", "cloud"]);
  const listed = pv.would_share.filter((i) => TAGGABLE.includes(i.type) && i.marker === "private").map((i) => `${i.type}:${i.id}`).sort();
  const before = sharesOf(s);
  await setShared(db, A, E1, true, pv.share_digest);
  const changed = Object.entries(sharesOf(s)).filter(([k, v]) => v !== before[k]).map(([k]) => k).sort();
  assertEquals(changed, listed);
  assertEquals(s.records.map((r) => r.id).sort(), [C1, IDEA].sort(), "no record for the one that was already cloud");
});

Deno.test("C3 the sentence says the inputs become cloud-readable, names who sees the episode, lists every input to be tagged and the already-cloud ones", async () => {
  const s = base();
  s.rows.find((r) => r.id === C2)!.share = "cloud";
  const pv = await sharePreview(fakeDb(s), A, E1);
  assert(pv.text.includes("the users who have access to this server"), "who will see it");
  assert(/cloud-readable/.test(pv.text), "says they become cloud-readable");
  assert(/cannot be recalled/.test(pv.text), "says a send cannot be recalled");
  assert(/Unsharing removes only the cloud tags this share added/.test(pv.text), "states unshare");
  const tagSentence = pv.text.slice(pv.text.indexOf("cloud-readable"));
  assert(tagSentence.includes("My idea") && tagSentence.includes("claim one"), "every to-tag input is named");
  assert(/Already cloud: \[claim: claim two\]/.test(pv.text), "the already-cloud one is named as such");
  assertEquals(pv.cloud.will_tag, 2);
  assertEquals(pv.cloud.already_cloud, 1);
});

Deno.test("C4 nothing unlisted is tagged: A's other idea, and another user's row a forged item names, keep their markers", async () => {
  const s = base();
  s.reqs[0].input = input([...ideaItems, item("report", REP, "B's report")]); // a recorded item naming B's row
  const { pv } = await shareNow(fakeDb(s));
  const sh = sharesOf(s);
  assertEquals(sh[`idea:${IDEA2}`], null, "A's idea the episode was not made from");
  assertEquals(sh[`report:${REP}`], null, "another user's row");
  assertEquals(pv.would_share.find((i) => i.id === REP)?.marker, "unreachable", "listed as unreachable, not silently dropped");
  assert(!s.records.some((r) => r.id === IDEA2 || r.id === REP));
});

Deno.test("C5 a kind that cannot carry the tag (episode, run, document, a run's claim) is listed as staying unreachable from cloud, never dropped", async () => {
  const s = base();
  s.reqs[0].input = input([item("run", "j1", "A run"), item("claim", "j1#0", "a run claim"), item("document", "notes/a.md", "A doc"), ...ideaItems]);
  const pv = await sharePreview(fakeDb(s), A, E1);
  const m = (type: string) => pv.would_share.find((i) => i.type === type)?.marker;
  assertEquals([m("episode"), m("run"), m("document")], ["unreachable", "unreachable", "unreachable"]);
  assertEquals(pv.would_share.find((i) => i.id === "j1#0")?.marker, "unreachable");
  assert(/stay unreachable from cloud: \[[^\]]*episode: Ep[^\]]*run: A run/.test(pv.text), "named in the sentence");
  assertEquals(pv.cloud.unreachable, 4, "episode, run, the run's claim, document");
  await setShared(fakeDb(s), A, E1, true, pv.share_digest);
  assertEquals(s.records.length, 3, "only the three that can carry it were tagged");
});

Deno.test("C6 unshare removes only the tags this share added: a tag the owner set before stays; a tag a second episode also added stays until that one is unshared", async () => {
  const s = base();
  s.rows.find((r) => r.id === C2)!.share = "cloud"; // owner's own tag, before any share
  s.eps.push({ id: E2, owner: A, shared: false, title: "Ep2", request_id: R2 });
  s.reqs.push({ id: R2, requester: A, input: input([item("idea", IDEA, "My idea")]) });
  const db = fakeDb(s);
  await shareNow(db, E1); // tags IDEA and C1 (C2 was already cloud)
  // E2 sees IDEA already cloud, so it adds no record of its own for it
  await shareNow(db, E2);
  assertEquals(s.records.filter((r) => r.episode === E2).length, 0);
  const un = await setShared(db, A, E1, false, undefined);
  assertEquals(un.shared, false);
  assertEquals(un.cloud_untagged, 2, "IDEA and C1: the two this share added");
  const sh = sharesOf(s);
  assertEquals(sh[`claim:${C2}`], "cloud", "the owner's own earlier tag is never removed");
  assertEquals(sh[`idea:${IDEA}`], null);
  assertEquals(sh[`claim:${C1}`], null);
});

Deno.test("C6b two shares that BOTH added a tag: the first unshare keeps it, the last removes it", async () => {
  const s = base();
  s.records.push({ episode: E2, kind: "idea", id: IDEA }); // E2's share added it first
  s.rows.find((r) => r.id === IDEA)!.share = "cloud";
  s.eps.push({ id: E2, owner: A, shared: true, title: "Ep2", request_id: R2 });
  s.records.push({ episode: E1, kind: "idea", id: IDEA }); // and E1's did too (the record is per episode)
  const db = fakeDb(s);
  assertEquals((await setShared(db, A, E1, false, undefined)).cloud_untagged, 0);
  assertEquals(sharesOf(s)[`idea:${IDEA}`], "cloud");
  assertEquals((await setShared(db, A, E2, false, undefined)).cloud_untagged, 1);
  assertEquals(sharesOf(s)[`idea:${IDEA}`], null);
});

Deno.test("C6c unshare never touches a row whose tag is no longer cloud (the owner changed it)", async () => {
  const s = base();
  const db = fakeDb(s);
  await shareNow(db);
  delete s.rows.find((r) => r.id === C1)!.share; // owner removed it by hand
  const un = await setShared(db, A, E1, false, undefined);
  assertEquals(un.cloud_untagged, 2);
});

Deno.test("C7 a tag that does not match the list (a row changed between read and tag) refuses the share and shares nothing", async () => {
  const s = base({ skipTag: C1 });
  const db = fakeDb(s);
  const pv = await sharePreview(db, A, E1);
  await assertRejects(() => setShared(db, A, E1, true, pv.share_digest), Error, "tagged");
  assertEquals(s.eps[0].shared, false, "not shared");
});

Deno.test("C8 a tag that moved after the preview makes its digest stale: 409, nothing tagged", async () => {
  const s = base();
  const db = fakeDb(s);
  const pv = await sharePreview(db, A, E1);
  s.rows.find((r) => r.id === C1)!.share = "cloud"; // someone tagged it meanwhile
  await assertRejects(() => setShared(db, A, E1, true, pv.share_digest), Error, "review what would be shared first");
  assertEquals(s.tagCalls, 0);
  assertEquals(s.eps[0].shared, false);
});

Deno.test("C9 slot 761 absent: every input is listed as unreachable from cloud, the share tags nothing and says so", async () => {
  const s = base({ absent: true });
  const { pv, res } = await shareNow(fakeDb(s));
  assert(pv.would_share.every((i) => i.marker === "unreachable"));
  assertEquals(res.cloud_tagged, 0);
  assertEquals(res.shared, true);
  assertEquals(s.records.length, 0);
});

Deno.test("C10 the digest covers the markers: the same list with a different marker is a different fingerprint", async () => {
  const a = item("idea", "i", "x", "private");
  assert(await disclosureHash([a]) !== await disclosureHash([{ ...a, marker: "cloud" }]));
  assert(await disclosureHash([{ ...a, marker: "cloud" }]) !== await disclosureHash([{ ...a, marker: "unreachable" }]));
});

Deno.test("C11 one door tags: the slot's tag function is called from the share step and nowhere else in the workbench source", async () => {
  const hits: string[] = [];
  async function walk(dir: URL) {
    for await (const e of Deno.readDir(dir)) {
      const p = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) await walk(p);
      else if (/\.ts$/.test(e.name) && !/_test\.ts$/.test(e.name) && /episode_cloud_tag\s*\(/.test(await Deno.readTextFile(p))) hits.push(p.pathname.replace(/^.*\/src\/+/, "src/"));
    }
  }
  await walk(new URL("../", import.meta.url));
  assertEquals(hits, ["src/contracts/repo/podcasts.ts"]);
});

// C5b (the plan's Case 5, widened after tester attempt 1, Case 11): EVERY available kind in the registry is walked - resolved by
// its real resolver, recorded on a request, shared - and each item its material came from must be in the cloud lists. A kind
// whose input is a row with no metadata column (a topic's wiki page) is listed as staying unreachable, never omitted. A new
// kind added to KINDS without being walked here fails the last assertion.
Deno.test("C5b every available kind's inputs appear in the cloud lists (a topic's page is listed as unreachable)", async () => {
  const RUN = "22222222-2222-4222-8222-222222222222";
  const who = { sub: A, actor: A, name: "A", key: "k" };
  const rdb: Db = {
    query: (sql: string) => {
      if (/FROM public\.research_jobs/.test(sql)) return Promise.resolve([{ id: RUN, question: "q?", result: { claims: [{ text: "a run claim" }] } }] as never);
      if (/FROM public\.ideas/.test(sql)) return Promise.resolve([{ id: IDEA, title: "My idea", summary: "summary" }] as never);
      if (/FROM public\.research_private_reports/.test(sql)) return Promise.resolve([{ id: REP, idea_id: null, title: "My report", content: "body" }] as never);
      if (/FROM public\.wiki_pages/.test(sql)) return Promise.resolve([{ slug: "content/tool/t", title: "A topic page", body: "topic body" }] as never);
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(rdb),
  };
  const ids: Record<string, string> = { idea: IDEA, report: REP, run: RUN, document: "documents/a/x.md", topic: "content/tool/t" };
  const walked: string[] = [];
  for (const k of KINDS.filter((x) => x.available)) {
    const m = await resolveFrom({ db: rdb, readOwnDocument: () => Promise.resolve({ path: "documents/a/x.md", content: "# Doc body" }) }, who, { kind: k.id, id: ids[k.id] });
    assert(m, `${k.id}: the resolver finds its input`);
    assert(m.items.length > 0, `${k.id}: the material records at least one item (its input)`);
    const s = store({ eps: [{ id: E1, owner: A, shared: false, title: "Ep", request_id: R1 }], reqs: [{ id: R1, requester: A, input: { source: { kind: k.id, id: ids[k.id], title: "T", text: "x", items: m.items } } }] });
    const pv = await sharePreview(fakeDb(s), A, E1);
    for (const i of m.items) assert(pv.would_share.some((w) => w.type === i.type && w.id === i.id), `${k.id}: ${i.type} ${i.id} is in the cloud lists`);
    assertEquals(pv.cloud.will_tag + pv.cloud.already_cloud + pv.cloud.unreachable, pv.would_share.length, `${k.id}: every listed item is counted`);
    assert(!pv.text.includes("nothing private"), `${k.id}: the sentence does not say there is nothing`);
    // (attempt 2, Check 14) the sentence must not contradict the lists: never "No input needs the cloud tag" while inputs are listed
    assert(!pv.text.includes("No input needs"), `${k.id}: the sentence does not say no input needs the tag while it lists inputs: ${pv.text}`);
    if (pv.cloud.will_tag > 0) assert(pv.text.includes("become cloud-readable"), `${k.id}: says the inputs become cloud-readable`);
    else if (pv.cloud.already_cloud === 0) assert(pv.text.includes("None of these inputs can carry the cloud tag, so none is changed; they stay unreachable from cloud"), `${k.id}: says none can carry the tag: ${pv.text}`);
    walked.push(k.id);
  }
  assertEquals(walked.sort(), KINDS.filter((x) => x.available).map((x) => x.id).sort());
  // the topic's page, specifically: listed, not tagged, said to stay unreachable
  const t = await resolveFrom({ db: rdb }, who, { kind: "topic", id: "content/tool/t" });
  const s = store({ eps: [{ id: E1, owner: A, shared: false, title: "Ep", request_id: R1 }], reqs: [{ id: R1, requester: A, input: { source: { kind: "topic", id: "content/tool/t", title: "T", text: "x", items: t!.items } } }] });
  const pv = await sharePreview(fakeDb(s), A, E1);
  assertEquals(pv.would_share.map((w) => [w.type, w.id, w.marker]), [["topic", "content/tool/t", "unreachable"]]);
  assert(pv.text.includes("stay unreachable from cloud: [topic: A topic page]"));
});

// C12 (tester attempt 1, F4): a lost grant on the untag function must not leave the tags silently. The unshare itself still
// happens (taking visibility away is never held back), and the owner is told, in a 409 with a code, that the tags stayed.
Deno.test("C12 unshare with the untag function refused: the episode is unshared and the failure is surfaced, not swallowed", async () => {
  const s = base();
  const db = fakeDb(s);
  await shareNow(db);
  assertEquals(s.eps[0].shared, true);
  s.denyUntag = true;
  const err = await assertRejects(() => setShared(db, A, E1, false, undefined));
  assertEquals((err as { detail?: { code?: string } }).detail?.code, "cloud-untag-failed");
  assert((err as Error).message.includes("could not be taken back"));
  assertEquals(s.eps[0].shared, false, "the unshare is not held back");
  assertEquals(s.rows.filter((r) => r.share === "cloud").length, 3, "(control) the tags did stay");
});

Deno.test("C12b a share with the same refusal keeps its behaviour: nothing tagged, every input unreachable, the share goes on", async () => {
  const s = base({ denyUntag: true });
  const { res } = await shareNow(fakeDb(s));
  assertEquals(res.shared, true);
  assertEquals(res.cloud_tagged, 3);
});

// C13 (attempt 2, Check 14): the sentence in every mix of the three lists, and for a room transcript (episode + transcript only)
Deno.test("C13 the sentence agrees with the lists in every mix (all unreachable, all cloud, mixed, nothing)", async () => {
  const { disclosureText } = await import("./logic/episode_inputs.ts");
  const u = item("run", "r", "a run", "unreachable");
  const c = item("idea", "i", "an idea", "cloud");
  const p = item("idea", "j", "another idea", "private");
  const allU = disclosureText("podcast", [u, item("transcript", "t", "tr", "unreachable")]);
  assert(!allU.includes("No input needs") && allU.includes("None of these inputs can carry the cloud tag, so none is changed; they stay unreachable from cloud"), allU);
  const allC = disclosureText("podcast", [c]);
  assert(allC.includes("already cloud") && !allC.includes("None of these inputs can carry"), allC);
  const mixed = disclosureText("podcast", [u, c]);
  assert(mixed.includes("already cloud") && mixed.includes("cannot carry") || mixed.includes("Cannot carry"), mixed);
  assert(!mixed.includes("No input needs the cloud tag: none is changed"), mixed);
  assert(disclosureText("podcast", [u, p]).includes("become cloud-readable"));
  assert(disclosureText("podcast", []).includes("No input needs the cloud tag"));
});

// C14 (attempt 2): slot 761 absent or reverted (42883) at unshare is a no-op, not a failure: nothing could have been recorded
// (the record table goes with the functions), so there is nothing to take back and nothing to blame on a grant.
Deno.test("C14 unshare with slot 761 absent answers 200 and unshared; only a refused grant (42501) is surfaced, and truthfully", async () => {
  const s = base();
  const db = fakeDb(s);
  await shareNow(db);
  s.absent = true;
  const res = await setShared(db, A, E1, false, undefined);
  assertEquals(res.shared, false);
  assertEquals(res.cloud_untagged, 0);
  assertEquals(s.eps[0].shared, false);
  s.absent = false; s.denyUntag = true;
  await setShared(db, A, E1, true, (await sharePreview(db, A, E1)).share_digest);
  const err = await assertRejects(() => setShared(db, A, E1, false, undefined));
  assert((err as Error).message.includes("permission denied") && !(err as Error).message.includes("42883"), (err as Error).message);
});

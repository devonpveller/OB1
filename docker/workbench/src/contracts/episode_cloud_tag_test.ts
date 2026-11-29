// rwr-episode-cloud-tag: sharing an episode cloud-tags every input it was made from (operator's "three privacy stages",
// 2026-11-22 revised). Over a fake Db that behaves as slot 761's three functions do (episode_cloud_state / _tag / _untag),
// so what is proved here is the APP side: what the disclosure lists, what the confirm tags, that tagged == listed, that
// nothing unlisted is tagged, and what unshare takes back. The functions' own SQL is the lab's (check-episode-cloud-tag.sql).
//   C1 tags every listed input   C2 tagged == listed, already-cloud untouched   C3 the sentence
//   C4 nothing unlisted / foreign   C5 kinds that cannot carry the tag are listed   C6 unshare: only what this share added
//   C7 a mismatch refuses the share   C8 stale digest   C9 slot absent degrades honestly   C10 one door tags
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { fileURLToPath as fromFileUrl } from "node:url";
import { disclosureHash, item } from "./logic/episode_inputs.ts";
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
  async function walk(dir: string) {
    for await (const e of Deno.readDir(dir)) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory) await walk(p);
      else if (/\.ts$/.test(e.name) && !/_test\.ts$/.test(e.name) && /episode_cloud_tag\s*\(/.test(await Deno.readTextFile(p))) hits.push(p.replaceAll("\\", "/").replace(/^.*\/src\/+/, "src/"));
    }
  }
  await walk(fromFileUrl(new URL("..", import.meta.url)));
  assertEquals(hits, ["src/contracts/repo/podcasts.ts"]);
});

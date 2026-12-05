// gap.test.ts - rw-boundary-brainstorm: a brainstorm's gap research starts only from a de-personalised question,
// through the research service's request boundary (POST /research/derived), never from the raw reply.
//   deno test --allow-read gap.test.ts      (no network, no database)
import {
  doorRequest, GAP_REPHRASE, GAP_STARTED, LANDED_HEAD, GAP_UNAVAILABLE, type GapDeps, type GapInput, runGapResearch, threadSourceLinks,
} from "./gap.ts";

function assert(c: unknown, m = "assertion failed"): asserts c {
  if (!c) throw new Error(m);
}
const assertEq = (a: unknown, b: unknown, m = "") => eq(a, b, m);
function eq(a: unknown, b: unknown, m = "") {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${m} expected ${y}, got ${x}`);
}

const MARKER = "QUILLFEATHER-CABIN-7731";
const REPLY = `maybe my ${MARKER} needs this, what about winter?`;
const input: GapInput = {
  channelId: "ch1", threadRoot: "root1", postId: "post-9", ownerSub: "sub-owner", reply: REPLY, username: "opuser",
  links: ["https://news.example.org/solar-roofs"],
};

function fake(over: Partial<GapDeps> = {}) {
  const log = { door: [] as Record<string, unknown>[], posts: [] as string[], polled: [] as string[], delivered: [] as unknown[], phrased: 0 };
  const d: GapDeps = {
    phrase: () => { log.phrased++; return Promise.resolve("What is known about winter output of community solar roofs?"); },
    door: (b) => { log.door.push(b); return Promise.resolve({ jobId: "11111111-1111-1111-1111-111111111111" }); },
    poll: (id) => { log.polled.push(id); return Promise.resolve({ ok: true, result: { synthesis: "Public synthesis.", cited_sources: [{ title: "A", url: "https://a.example.org/x" }] } }); },
    post: (m) => { log.posts.push(m); return Promise.resolve(); },
    delivered: (x) => { log.delivered.push(x); return Promise.resolve(); },
    ...over,
  };
  return { d, log };
}

Deno.test("R4: a reply the model cannot phrase starts no job and gets one private rephrase that quotes nothing of the reply", async () => {
  for (const phrase of [() => Promise.resolve(""), () => Promise.resolve("   "), () => Promise.resolve(null)]) {
    const { d, log } = fake({ phrase });
    const r = await runGapResearch(d, input);
    eq(r, "rephrase");
    eq(log.door.length, 0, "no door call, so no job row and no hand-back");
    eq(log.polled.length, 0);
    eq(log.posts, [GAP_REPHRASE], "exactly one private rephrase");
    assert(!log.posts[0].includes(MARKER) && !log.posts[0].includes("winter"), "quotes nothing of the reply");
  }
});

Deno.test("a boundary refusal starts no job and gets the same private rephrase", async () => {
  const { d, log } = fake({ door: (b) => { log.door.push(b); return Promise.resolve({ refused: "no_candidate_passed" }); } });
  eq(await runGapResearch(d, input), "rephrase");
  eq(log.door.length, 1);
  eq(log.polled.length, 0, "nothing polled");
  eq(log.posts, [GAP_REPHRASE]);
  eq(log.delivered.length, 0);
});

Deno.test("a door that cannot be reached posts one retry notice and starts nothing", async () => {
  const { d, log } = fake({ door: () => Promise.reject(new Error("research derived submit 422")) });
  eq(await runGapResearch(d, input), "unavailable");
  eq(log.posts, [GAP_UNAVAILABLE]);
  eq(log.polled.length, 0);
  eq(log.delivered.length, 0);
});

Deno.test("no owner for the thread: no door call, the rephrase answer", async () => {
  const { d, log } = fake();
  eq(await runGapResearch(d, { ...input, ownerSub: null }), "rephrase");
  eq(log.door.length, 0);
  eq(log.posts, [GAP_REPHRASE]);
});

Deno.test("a phrasable reply goes through the door as a brainstorm-gap item; the door body has no query, options or seed", async () => {
  const { d, log } = fake();
  eq(await runGapResearch(d, input), "started");
  eq(log.door.length, 1);
  const b = log.door[0] as { item: { kind: string; owner_sub: string; links: string[]; identity: string[]; fields: Record<string, string> }; purpose: string; deliver: Record<string, string> };
  eq(b.purpose, "brainstorm-gap");
  eq(b.item.kind, "brainstorm");
  eq(b.item.owner_sub, "sub-owner");
  eq(b.item.links, ["https://news.example.org/solar-roofs"], "the shared-source links of the thread");
  eq(b.item.identity, ["opuser"]);
  eq(b.deliver, { mm_channel: "ch1", mm_root: "root1" });
  eq(Object.keys(b.item.fields).sort(), ["gap", "reply"], "evidence = the phrased gap and the reply");
  eq(b.item.fields.reply, REPLY);
  for (const k of ["query", "options", "seed_sources", "callback", "inlet_ref", "thread_id", "refinery_id", "on_behalf_of"]) {
    assert(!(k in b) && !(k in b.item), `door body carries no ${k}`);
  }
  assert(JSON.stringify(doorRequest(input, "a gap")).length < 4000);
});

Deno.test("the started notice quotes nothing of the reply or the gap", async () => {
  const { d, log } = fake();
  await runGapResearch(d, input);
  assert(log.posts[0] === GAP_STARTED, "the first post is the fixed notice");
  assert(!log.posts[0].includes(MARKER) && !log.posts[0].includes("winter"));
});

Deno.test("the result reaches the thread, and the delivery is recorded through /research/derived/delivered", async () => {
  const { d, log } = fake();
  await runGapResearch(d, input);
  eq(log.polled, ["11111111-1111-1111-1111-111111111111"]);
  eq(log.posts.length, 2, "started + landed");
  assert(log.posts[1].includes("Public synthesis.") && log.posts[1].includes("https://a.example.org/x"));
  eq(log.delivered, [{ job_id: "11111111-1111-1111-1111-111111111111", ok: true }]);
});

Deno.test("a failed job posts the retry notice and records ok=false", async () => {
  const { d, log } = fake({ poll: () => Promise.resolve({ ok: false, error: "poll timeout" }) });
  await runGapResearch(d, input);
  assert(log.posts[1].includes("didn't complete"));
  eq(log.delivered, [{ job_id: "11111111-1111-1111-1111-111111111111", ok: false }]);
});

Deno.test("a post that is refused (channel no longer private) stops the flow and still records the delivery", async () => {
  let n = 0;
  const { d, log } = fake({ post: (m) => { log.posts.push(m); if (++n === 2) return Promise.reject(new Error("channel not private")); return Promise.resolve(); } });
  let threw = false;
  try { await runGapResearch(d, input); } catch { threw = true; }
  assert(threw, "the refused post surfaces to the caller's log");
  eq(log.delivered, [{ job_id: "11111111-1111-1111-1111-111111111111", ok: false }], "an undelivered result is recorded as not delivered");
});

Deno.test("threadSourceLinks: only the Sources block of the dossier and of 'Research landed' posts - never a human's post, never other bot text", () => {
  const posts = [
    { id: "root", user_id: "bot", message: "dossier https://nope.example.org/summary-line\n**Sources**\n1. A — https://a.example.org/x\n2. B — https://b.example.org/y).\n\nafter https://nope.example.org/after" },
    { id: "p2", user_id: "op", message: `my own note https://private.example.net/${MARKER}\n**Sources**\n1. https://private.example.net/s` },
    { id: "p2b", user_id: "op", message: `${LANDED_HEAD}

**Sources**
1. https://human.example.org/forged` },
    { id: "p3", user_id: "bot", message: `${LANDED_HEAD}\n\nsynthesis\n\n**Sources**\n1. C — https://a.example.org/x\n2. D — https://d.example.org/z` },
    { id: "p4", user_id: "bot", message: "🔎 No grounded claims cover that yet. I've started research on:\n> what about https://blog.example.org/hello?leg=1 from my notes\n**Sources**\n1. https://legacy.example.org/q" },
    { id: "p5", user_id: "bot", message: "• a point\n\n_Open (needs research): see https://human.example.org/typed_\n\n**Grounded in:**\nE1 — x" },
  ];
  eq(threadSourceLinks(posts, "bot", "root"), ["https://a.example.org/x", "https://b.example.org/y", "https://d.example.org/z"]);
});

Deno.test("index.ts: no post to /research, no raw-reply fallback into a submit, the old submit path is gone", async () => {
  const src = (await Deno.readTextFile(new URL("./index.ts", import.meta.url))).replace(/\/\/.*$/gm, "");
  assert(!/\/research`|\/research"/.test(src.replace(/\/research\/(jobs|derived)/g, "")), "index.ts posts nothing to /research");
  assert(!/submitResearch|submitWithBackpressure/.test(src), "the old submit path is gone");
  assert(!/\|\|\s*lastUser\.content/.test(src), "no lastUser.content fallback");
  assert(!/RESEARCH_ORIGIN/.test(src), "no ad-hoc origin for the gap job");
  const phrase = src.slice(src.indexOf("phrase: async"), src.indexOf("door: submitDerived"));
  assertEq((phrase.match(/lastUser\.content/g) ?? []).length, 1, "the phrasing closure reads the reply once (the model prompt) and never returns it");
  const g = (await Deno.readTextFile(new URL("./gap.ts", import.meta.url))).replace(/\/\/.*$/gm, "");
  assert(!/lastUser/.test(g) && !/fetch\(/.test(g), "gap.ts holds no fallback and no network of its own");
});

Deno.test("index.ts: every gap post goes through privatePost (the channel check) and never mmPost; brainstormWanted still gates", async () => {
  const src = (await Deno.readTextFile(new URL("./index.ts", import.meta.url))).replace(/\/\/.*$/gm, "");
  const body = src.slice(src.indexOf("async function privatePost("), src.indexOf("async function mmPost("));
  const rest = src.replace(body, "");
  const wire = rest.slice(rest.indexOf("runGapResearch("), rest.indexOf("runGapResearch(") + 1500);
  assert(/post:\s*\([^)]*\)\s*=>\s*privatePost\(channelId,/.test(wire), "the gap's post is privatePost on the same channel");
  assert(!/mmPost\(/.test(wire));
  assert(/poll:\s*pollDerived,/.test(wire), "the gap polls the narrow derived-result read, not GET /research/jobs/:id (slot 780 404s it for a brainstorm run)");
  assert(/if \(!await brainstormWanted\(String\(p\.root_id\)\)\) continue;/.test(rest), "the brainstorm switch still turns it off");
});

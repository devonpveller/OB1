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

// ── attempt 3: the resume sweep, the door-timeout notice, the Sources heading ─────────────────────────────────────────────
import { resumeGapDeliveries, type ResumeDeps } from "./gap.ts";

function resumeFake(rows: Array<{ job_id: string; deliver: Record<string, unknown> | null }>, over: Partial<ResumeDeps> = {}) {
  const log = { posts: [] as Array<[string, string]>, delivered: [] as Array<{ job_id: string; ok: boolean }>, reads: [] as string[] };
  const d: ResumeDeps = {
    channelId: "ch1",
    list: () => Promise.resolve(rows),
    inFlight: () => false,
    read: (id) => { log.reads.push(id); return Promise.resolve({ ok: true, result: { synthesis: "Resumed synthesis.", cited_sources: [] } }); },
    post: (root, m) => { log.posts.push([root, m]); return Promise.resolve(); },
    delivered: (x) => { log.delivered.push(x); return Promise.resolve(); },
    ...over,
  };
  return { d, log };
}
const J1 = "11111111-1111-4111-8111-111111111111", J2 = "22222222-2222-4222-8222-222222222222", J3 = "33333333-3333-4333-8333-333333333333";

Deno.test("resume: an undelivered finished job of OUR channel is posted to its thread and closed delivered", async () => {
  const { d, log } = resumeFake([{ job_id: J1, deliver: { mm_channel: "ch1", mm_root: "rootA", caller: "shared-key" } }]);
  eq(await resumeGapDeliveries(d), 1);
  eq(log.posts.length, 1);
  eq(log.posts[0][0], "rootA");
  assert(log.posts[0][1].startsWith(LANDED_HEAD) && log.posts[0][1].includes("Resumed synthesis."));
  eq(log.delivered, [{ job_id: J1, ok: true }]);
});

Deno.test("resume: a job the live flow is delivering, an unreadable (not ours) job: never posted or closed; ours but for another channel / no thread: closed failed, nothing posted", async () => {
  const a = resumeFake([{ job_id: J3, deliver: { mm_channel: "ch1", mm_root: "rootC" } }], { inFlight: (id) => id === J3 });
  eq(await resumeGapDeliveries(a.d), 0, "a job the live flow is delivering is left to it, even though it is readable");
  eq(a.log.posts, []); eq(a.log.delivered, []); eq(a.log.reads, []);
  const rows = [
    { job_id: J1, deliver: { mm_channel: "other-channel", mm_root: "rootA" } },
    { job_id: J2, deliver: { mm_channel: "ch1" } },
  ];
  const b = resumeFake(rows);
  eq(await resumeGapDeliveries(b.d), 2);
  eq(b.log.posts, [], "nothing is posted to a channel that is not ours or to no thread");
  eq(b.log.delivered, [{ job_id: J1, ok: false }, { job_id: J2, ok: false }]);
  const c = resumeFake(rows, { read: () => Promise.resolve(null) });
  eq(await resumeGapDeliveries(c.d), 0, "a 404 (another key's row / not finished) is left alone");
  eq(c.log.posts, []); eq(c.log.delivered, []);
});

Deno.test("resume: a failed job posts the retry notice and closes ok=false; a refused post closes ok=false and the sweep goes on", async () => {
  const rows = [{ job_id: J1, deliver: { mm_channel: "ch1", mm_root: "rootA" } }, { job_id: J2, deliver: { mm_channel: "ch1", mm_root: "rootB" } }];
  const { d, log } = resumeFake(rows, {
    read: (id) => Promise.resolve(id === J1 ? { ok: false, error: "boom" } : { ok: true, result: { synthesis: "x" } }),
    post: (root, m) => { log.posts.push([root, m]); return root === "rootB" ? Promise.reject(new Error("channel not private")) : Promise.resolve(); },
  });
  eq(await resumeGapDeliveries(d), 2);
  assert(log.posts[0][1].includes("didn't complete (boom)"));
  eq(log.delivered, [{ job_id: J1, ok: false }, { job_id: J2, ok: false }]);
});

Deno.test("resume: a delivery record that fails is not counted and does not stop the sweep", async () => {
  const rows = [{ job_id: J1, deliver: { mm_channel: "ch1", mm_root: "rootA" } }, { job_id: J2, deliver: { mm_channel: "ch1", mm_root: "rootB" } }];
  let n = 0;
  const { d, log } = resumeFake(rows, { delivered: (x) => { log.delivered.push(x); return ++n === 1 ? Promise.reject(new Error("500")) : Promise.resolve(); } });
  eq(await resumeGapDeliveries(d), 1);
  eq(log.delivered.length, 2);
});

Deno.test("the live flow marks its job in flight until it has recorded the delivery", async () => {
  const marks: Array<[string, boolean]> = [];
  const { d } = fake({ onJob: (id, done) => { marks.push([id, done]); } });
  await runGapResearch(d, input);
  eq(marks, [["11111111-1111-1111-1111-111111111111", false], ["11111111-1111-1111-1111-111111111111", true]]);
});

Deno.test("a door that cannot be reached does not claim that nothing started (the job may be running anyway)", () => {
  assert(!/couldn't start/i.test(GAP_UNAVAILABLE), "no 'couldn't start'");
  assert(/couldn't confirm/.test(GAP_UNAVAILABLE) && /result will be posted/.test(GAP_UNAVAILABLE));
});

Deno.test("threadSourceLinks: the Sources heading is a line of its own and the LAST one - the words inside the idea's text or the synthesis open no block", () => {
  const root = "💡 **Idea**\n\nsummary mentions **Sources** here and\n**Sources**\n1. https://evil.example.org/in-summary\n\n**The landscape**\n\nsynthesis\n\n**Sources**\n1. A — https://a.example.org/x\n\n_The value call is yours._";
  eq(threadSourceLinks([{ id: "root", user_id: "bot", message: root }], "bot", "root"), ["https://a.example.org/x"]);
  const landed = `${LANDED_HEAD}\n\nsynthesis line\n**Sources**\n1. https://evil.example.org/in-synthesis\n\n**Sources**\n1. C — https://c.example.org/z`;
  eq(threadSourceLinks([{ id: "p", user_id: "bot", message: landed }], "bot", "root"), ["https://c.example.org/z"]);
  eq(threadSourceLinks([{ id: "root", user_id: "bot", message: "a **Sources** b https://x.example.org/inline" }], "bot", "root"), [], "inline words open nothing");
});

Deno.test("index.ts: the door timeout outlasts the boundary's worst case; the sweep runs through privatePost on our channel, from the brainstorm loop", async () => {
  const src = (await Deno.readTextFile(new URL("./index.ts", import.meta.url))).replace(/\/\/.*$/gm, "");
  const m = src.match(/IDEA_DOOR_TIMEOUT_MS", ([0-9_]+)\)/);
  assert(m && Number(m[1].replaceAll("_", "")) >= 300_000, "door timeout default >= 300 s (the model alone may take 120 s, then the link fetches)");
  assert(/AbortSignal\.timeout\(DOOR_TIMEOUT_MS\)/.test(src), "the door call uses it");
  assert(/post:\s*\(root, m\) => privatePost\(gapResumeChannel, m, root\)/.test(src), "the sweep posts through privatePost");
  assert(/handback_deliverables\('brainstorm-gap', 100\)/.test(src), "the sweep lists brainstorm-gap only");
  assert(/startGapResume\(channelId\);\s*console\.log\(`brainstorm loop live/.test(src), "the sweep starts with the brainstorm loop, on its private channel");
  assert(/onJob: \(id, done\)/.test(src), "the live flow marks its jobs");
});

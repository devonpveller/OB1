// gap.test.ts - rw-boundary-brainstorm: a brainstorm's gap research starts only from a de-personalised question,
// through the research service's request boundary (POST /research/derived), never from the raw reply.
//   deno test --allow-read gap.test.ts      (no network, no database)
import {
  doorRequest, GAP_LINKS_UNCHECKED, GAP_REPHRASE, GAP_STARTED, LANDED_HEAD, GAP_UNAVAILABLE, type GapDeps, type GapInput, runGapResearch, threadSourceLinks,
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

Deno.test("rw-link-lookup-repair: a refusal because a link's address could not be looked up is not a rephrase: one retry notice, nothing started", async () => {
  const { d, log } = fake({ door: (b) => { log.door.push(b); return Promise.resolve({ refused: "link_lookup_failed" }); } });
  eq(await runGapResearch(d, input), "unavailable");
  eq(log.posts, [GAP_LINKS_UNCHECKED]);
  assert(!GAP_LINKS_UNCHECKED.includes("rephrase") && !/public|private/.test(GAP_LINKS_UNCHECKED), "no verdict on the link, no request to reword");
  eq(log.polled.length + log.delivered.length, 0);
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
import { type DerivedAnswer, fetchDerivedResult, gapReader, resumeGapDeliveries, type ResumeDeps } from "./gap.ts";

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

// ── rw-brainstorm-gap-caller (brainstorm review v7 F2): only a 404 means "not ours"; any other failure is retried ──
const asResponse = (status: number, body: unknown = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function fakeFetch(answers: Array<number | { body: unknown } | Error>, log: string[] = []): typeof fetch {
  let i = 0;
  return ((url: string | URL | Request, init?: RequestInit) => {
    log.push(`${url} key=${(init?.headers as Record<string, string>)?.["x-brain-key"]}`);
    const a = answers[Math.min(i++, answers.length - 1)];
    if (a instanceof Error) return Promise.reject(a);
    if (typeof a === "number") return Promise.resolve(asResponse(a, { error: "x" }));
    return Promise.resolve(asResponse(200, a.body));
  }) as typeof fetch;
}
const DONE = { body: { status: "done", result: { synthesis: "Finished synthesis.", cited_sources: [] } } };

Deno.test("F2: fetchDerivedResult keeps the HTTP status of a non-ok answer and reads a 200", async () => {
  const log: string[] = [];
  eq(await fetchDerivedResult(fakeFetch([404], log), "http://r:1", "k1", J1), { ok: false, http: 404 });
  eq(await fetchDerivedResult(fakeFetch([500]), "http://r:1", "k1", J1), { ok: false, http: 500 });
  eq(await fetchDerivedResult(fakeFetch([503]), "http://r:1", "k1", J1), { ok: false, http: 503 });
  eq(log, [`http://r:1/research/derived/result/${J1} key=k1`], "the narrow read, with the caller's key");
  const ok = await fetchDerivedResult(fakeFetch([DONE]), "http://r:1", "k1", J1);
  eq([ok.ok, ok.http, ok.status, ok.result?.synthesis], [true, 200, "done", "Finished synthesis."]);
});

Deno.test("F2: a 404 is 'not ours' - cached, and not asked again", async () => {
  const log: string[] = [], notOurs = new Set<string>();
  const read = gapReader((id) => fetchDerivedResult(fakeFetch([404], log), "http://r:1", "k", id), notOurs);
  eq(await read(J1), null);
  eq(notOurs.has(J1), true, "a 404 is remembered");
  eq(await read(J1), null);
  eq(log.length, 1, "the second tick does not ask the service again");
});

Deno.test("F2: a 500 / 503 / 502 / 429 / network error is NOT cached: it throws, and the next tick reads the finished job", async () => {
  for (const bad of [500, 503, 502, 429, 401, 403, new Error("connection refused")]) {
    const notOurs = new Set<string>();
    const f = fakeFetch([bad, DONE]);
    const read = gapReader((id) => fetchDerivedResult(f, "http://r:1", "k", id), notOurs);
    let threw = false;
    try { await read(J1); } catch { threw = true; }
    eq(threw, true, `${bad} throws so the row is retried`);
    eq(notOurs.size, 0, `${bad} is not remembered as 'not ours'`);
    eq(await read(J1), { ok: true, result: { synthesis: "Finished synthesis.", cited_sources: [] } }, `${bad}: the next read gets the finished job`);
  }
});

Deno.test("F2: a 2xx that is not finished is not read this tick and is not cached; error / cancelled are outcomes", async () => {
  const notOurs = new Set<string>();
  const read = gapReader((id) => fetchDerivedResult(fakeFetch([{ body: { status: "running" } }]), "http://r:1", "k", id), notOurs);
  eq(await read(J1), null); eq(notOurs.size, 0);
  const err = gapReader((id) => fetchDerivedResult(fakeFetch([{ body: { status: "error", error: "boom" } }]), "http://r:1", "k", id), notOurs);
  eq(await err(J1), { ok: false, error: "boom" });
  const can = gapReader((id) => fetchDerivedResult(fakeFetch([{ body: { status: "cancelled" } }]), "http://r:1", "k", id), notOurs);
  eq(await can(J1), { ok: false, error: "cancelled" });
});

Deno.test("F2 (sweep): one 500 on the read of our finished job - the job is delivered on the NEXT tick, no restart; a 404 row stays 'not ours'", async () => {
  const notOurs = new Set<string>();
  const rows = [{ job_id: J1, deliver: { mm_channel: "ch1", mm_root: "rootA", caller: "shared-key" } }, { job_id: J2, deliver: { mm_channel: "ch1", mm_root: "rootB", caller: "other" } }];
  const calls: string[] = [];
  let ourAnswers: Array<number | { body: unknown }> = [500, DONE];
  const fetchResult = (id: string): Promise<DerivedAnswer> => {
    calls.push(id);
    if (id === J2) return fetchDerivedResult(fakeFetch([404]), "http://r:1", "k", id);
    return fetchDerivedResult(fakeFetch([ourAnswers.shift()!]), "http://r:1", "k", id);
  };
  const { d, log } = resumeFake(rows, { read: gapReader(fetchResult, notOurs) });
  eq(await resumeGapDeliveries(d), 0, "tick 1: our job hit a 500 (kept open); the other key's row was a 404");
  eq(log.posts, []); eq(log.delivered, []);
  eq([...notOurs], [J2], "only the 404 row is blacklisted");
  eq(await resumeGapDeliveries(d), 1, "tick 2: the same refinery process delivers it");
  eq(log.posts.length, 1); eq(log.posts[0][0], "rootA");
  eq(log.delivered, [{ job_id: J1, ok: true }]);
  eq(calls.filter((x) => x === J2).length, 1, "the 404 row was asked once, not again");
});

Deno.test("F2 (sweep): a row whose read keeps failing does not stop the rows after it", async () => {
  const rows = [{ job_id: J1, deliver: { mm_channel: "ch1", mm_root: "rootA" } }, { job_id: J2, deliver: { mm_channel: "ch1", mm_root: "rootB" } }];
  const { d, log } = resumeFake(rows, { read: (id) => id === J1 ? Promise.reject(new Error("research derived result 500")) : Promise.resolve({ ok: true, result: { synthesis: "x" } }) });
  eq(await resumeGapDeliveries(d), 1);
  eq(log.delivered, [{ job_id: J2, ok: true }]);
});

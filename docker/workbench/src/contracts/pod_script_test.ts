// deno test --allow-read --allow-write --allow-env src/contracts/pod_script_test.ts
// rwr-pod-script-api, no database: the timed script of an episode and its "Drawn from" lists, with the privacy rule.
//   - the line times (derived from the archive's render.json, one entry per spoken turn) and what an episode without them says;
//   - the segments and the chapter strip that matches them;
//   - THE PRIVACY RULE: every drawn-from reference is resolved for the VIEWER (the caller's own identity), never for the owner;
//     what the viewer cannot read is ONE generic line, with no title, id, kind, count or position that leaks the rest.
//   - the route, behind the REAL identity seam, over an in-memory stand-in for the two tables (the SQL itself runs in the lab).
// Case ids (U1..) are the ones test-plans/rwr-pod-script-api.md names.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { Hono } from "hono";
import { createContractApp } from "./app.ts";
import { RegistryReader } from "./registry.ts";
import { unavailableScorer } from "./logic/reopen.ts";
import type { Db } from "./db.ts";
import type { Identity } from "../middleware/identity.ts";
import { identitySeam, seamDeps } from "../middleware/identity.ts";
import { GENERIC_LINE, PAUSE_SECONDS, timesOf, UNTIMED_NOTE } from "./logic/pod_script.ts";
import { podScript, type PodScriptDeps } from "./repo/pod_script.ts";
import type { FromRef } from "./logic/episode_inputs.ts";
import type { Material, ResolveDeps } from "./repo/episode_inputs.ts";

const slash = (p: string) => p.replace(/\\/g, "/");
const A = "script-owner-a";
const B = "script-viewer-b";
const who = (sub: string, kind: Identity["kind"] = "user"): Identity => ({ sub, actor: sub, name: sub, key: sub, kind });

// ids
const EP_IDEA = "e7000000-0000-4000-8000-0000000000c1"; // A's, shared, made from A's idea
const EP_IDEA_PRIVATE = "e7000000-0000-4000-8000-0000000000c2"; // A's, NOT shared, made from A's idea
const EP_TOPIC = "e7000000-0000-4000-8000-0000000000c3"; // A's, shared, made from a topic (shared knowledge)
const EP_MIXED = "e7000000-0000-4000-8000-0000000000c4"; // A's, shared, one segment per source
const EP_FEW = "e7000000-0000-4000-8000-0000000000c5"; // A's, shared, like EP_IDEA but one hidden thing fewer
const EP_UNTIMED = "e7000000-0000-4000-8000-0000000000c6"; // A's, shared, no render.json
const EP_NOSCRIPT = "e7000000-0000-4000-8000-0000000000c7"; // A's, shared, no transcript.json at all
const EP_ESC = "e7000000-0000-4000-8000-0000000000c8"; // A's, shared, its stored path leaves the archive
const EP_BADTIMES = "e7000000-0000-4000-8000-0000000000c9"; // A's, shared, render.json with a turn count that disagrees
const EP_TRANSCRIPT = "e7000000-0000-4000-8000-0000000000ca"; // A's, shared, a room transcript (no source)
const EP_NONE = "e7000000-0000-4000-8000-0000000000ff"; // no row
const IDEA = "11111111-1111-4111-8111-1111111111a1";
const TOPIC = "content/tool/pod-script-topic";
const RQ = (n: number) => `e8000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, "0")}`;

// A's private material: every one of these strings must stay out of every answer B gets
const SECRET = {
  idea: "SecretIdeaTitle-Zq81", claim1: "SecretClaimOne-Zq82", claim2: "SecretClaimTwo-Zq83", claim3: "SecretClaimThree-Zq84",
  stored: "StoredLabelFromTheRequestRow-Zq85", claimId: "claim-id-zq86",
};
const TOPIC_TITLE = "A shared topic page";

const itemRow = (type: string, id: string, label: string) => ({ type, id, label, marker: "private" });
const IDEA_ITEMS = [
  itemRow("idea", IDEA, SECRET.stored), itemRow("claim", SECRET.claimId, SECRET.stored),
  itemRow("claim", "claim-id-2", SECRET.stored), itemRow("claim", "claim-id-3", SECRET.stored),
];

interface Ep { id: string; owner_sub: string; shared: boolean; title: string; seconds: number | null; archive_dir: string; request_id: string | null; origin: string }
interface Rq { id: string; requester_sub: string; input: unknown }

// the two tables and the two statements repo/pod_script.ts runs, with the same predicates as the SQL
function fakeDb(eps: Ep[], rqs: Rq[]): Db & { statements: string[] } {
  const d = {
    statements: [] as string[],
    query: <T>(sql: string, args: unknown[] = []): Promise<T[]> => {
      d.statements.push(sql);
      if (/FROM public\.podcast_episodes e/.test(sql)) {
        const [id, sub, shared] = args as [string, string, boolean];
        return Promise.resolve(eps.filter((e) => e.id === id && e.origin === "render" && (e.owner_sub === sub || (shared && e.shared))) as T[]);
      }
      if (/FROM public\.podcast_render_requests/.test(sql)) {
        const [id, sub] = args as [string, string];
        return Promise.resolve(rqs.filter((r) => r.id === id && r.requester_sub === sub).map((r) => ({ input: r.input })) as T[]);
      }
      return Promise.reject(new Error(`unexpected statement: ${sql.slice(0, 80)}`));
    },
    tx: <T>(fn: (t: Db) => Promise<T>): Promise<T> => fn(d as Db),
  };
  return d;
}

interface Lab { base: string; root: string; arc: string }
async function put(dir: string, name: string, v: unknown) {
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(`${dir}/${name}`, typeof v === "string" ? v : JSON.stringify(v));
}
const turn = (n: number) => ({ presenterId: n % 2 ? "p-b" : "p-a", text: `Line ${n} of the script.` });
const transcript = (n: number, extra: Record<string, unknown> = {}) => ({ title: "The episode", turns: Array.from({ length: n }, (_, i) => turn(i)), ...extra });
const renderOf = (secs: number[]) => ({
  team: { id: "t", name: "team", presenters: [] },
  turns: secs.map((s, i) => ({ index: i, presenterId: i % 2 ? "p-b" : "p-a", presenter: i % 2 ? "Blair" : "Alex", seconds: s })),
  stats: {},
});
async function makeLab(): Promise<Lab> {
  const base = slash(await Deno.realPath(await Deno.makeTempDir({ prefix: "wb-podscript-" })));
  const root = `${base}/mounts`;
  const arc = `${root}/podcast-archive/renders`;
  const standard = async (name: string, secs = [2, 3, 4, 5], extra: Record<string, unknown> = {}) => {
    await put(`${arc}/${name}`, "transcript.json", transcript(secs.length, extra));
    await put(`${arc}/${name}`, "render.json", renderOf(secs));
  };
  for (const n of ["idea", "idea-private", "topic", "mixed", "few", "transcript"]) await standard(n);
  await standard("mixed", [2, 3, 4, 5, 6, 7], {
    segments: [
      { title: "Part one", start_turn: 0, drawn_from: [{ type: "topic", id: TOPIC }] },
      { title: "Part two", start_turn: 2, drawn_from: [{ type: "idea", id: IDEA }, { type: "claim", id: SECRET.claimId }] },
      { title: "Part three", start_turn: 4, drawn_from: [{ type: "claim", id: "claim-id-2" }, { type: "topic", id: TOPIC }] },
    ],
  });
  await put(`${arc}/untimed`, "transcript.json", transcript(4));
  await put(`${arc}/noscript`, "sidecar.json", {});
  await standard("badtimes", [2, 3]); // two timings for... four lines below
  await put(`${arc}/badtimes`, "transcript.json", transcript(4));
  return { base, root, arc };
}

const epRows = (lab: Lab): Ep[] => {
  const e = (id: string, dir: string, shared: boolean, request: string | null, title = "The episode"): Ep => ({
    id, owner_sub: A, shared, title, seconds: 14, archive_dir: `${lab.arc}/${dir}`, request_id: request, origin: "render",
  });
  return [
    e(EP_IDEA, "idea", true, RQ(1)), e(EP_IDEA_PRIVATE, "idea-private", false, RQ(1)), e(EP_TOPIC, "topic", true, RQ(2)),
    e(EP_MIXED, "mixed", true, RQ(3)), e(EP_FEW, "few", true, RQ(4)), e(EP_UNTIMED, "untimed", true, RQ(1)),
    e(EP_NOSCRIPT, "noscript", true, RQ(1)), e(EP_BADTIMES, "badtimes", true, RQ(1)),
    e(EP_TRANSCRIPT, "transcript", true, RQ(5)),
    { ...e(EP_ESC, "idea", true, RQ(1)), archive_dir: `${lab.root}/podcast-archive/../../outside` },
  ];
};
const source = (kind: string, id: string, items: unknown[]) => ({ source: { kind, id, title: "t", text: "x", items } });
const rqRows = (): Rq[] => [
  { id: RQ(1), requester_sub: A, input: source("idea", IDEA, IDEA_ITEMS) },
  { id: RQ(2), requester_sub: A, input: source("topic", TOPIC, [itemRow("topic", TOPIC, SECRET.stored)]) },
  { id: RQ(3), requester_sub: A, input: source("idea", IDEA, [...IDEA_ITEMS, itemRow("topic", TOPIC, SECRET.stored)]) },
  { id: RQ(4), requester_sub: A, input: source("idea", IDEA, IDEA_ITEMS.slice(0, 3)) },
  { id: RQ(5), requester_sub: A, input: { transcript: transcript(2) } },
];

// A's material as the OWNER-CHECKED resolvers would hand it back: only A reads the idea and its claims; anyone reads the topic.
// Every call is recorded: the tester's mutant "resolves as the owner" shows up as a call whose who.sub is A for a viewer's read.
function resolver() {
  const calls: { sub: string; from: FromRef }[] = [];
  const resolve = (_d: ResolveDeps, w: Identity, from: FromRef): Promise<Material | null> => {
    calls.push({ sub: w.sub, from });
    if (from.kind === "topic" && from.id === TOPIC) {
      return Promise.resolve({ title: TOPIC_TITLE, text: "t", items: [itemRow("topic", TOPIC, TOPIC_TITLE) as never] });
    }
    if (from.kind === "idea" && from.id === IDEA && w.sub === A) {
      return Promise.resolve({
        title: SECRET.idea, text: "t",
        items: [itemRow("idea", IDEA, SECRET.idea), itemRow("claim", SECRET.claimId, SECRET.claim1), itemRow("claim", "claim-id-2", SECRET.claim2),
          itemRow("claim", "claim-id-3", SECRET.claim3)] as never,
      });
    }
    return Promise.resolve(null);
  };
  return { resolve, calls };
}
function deps(lab: Lab, r = resolver(), over: Partial<PodScriptDeps> = {}): { d: PodScriptDeps; calls: typeof r.calls } {
  return { d: { db: fakeDb(epRows(lab), rqRows()), mountsRoot: lab.root, resolve: r.resolve, log: () => {}, ...over }, calls: r.calls };
}
const withLab = async (fn: (lab: Lab) => Promise<void>) => {
  const lab = await makeLab();
  try {
    await fn(lab);
  } finally {
    await Deno.remove(lab.base, { recursive: true });
  }
};
const text = (v: unknown) => JSON.stringify(v);
// deno-lint-ignore no-explicit-any
type Script = any;

// -- U1: the times -----------------------------------------------------------------------------------------------
Deno.test("U1: a line starts where the voiced turns before it end, plus the renderer's pause; times never go backwards; chapters match the segments", async () => {
  await withLab(async (lab) => {
    const { d } = deps(lab);
    const s: Script = await podScript(d, who(A), EP_IDEA);
    assert(s);
    assertEquals(s.line_seeking, true);
    assertEquals(s.note, null);
    assertEquals(s.lines.length, 4);
    const starts = s.lines.map((l: Script) => l.start);
    assertEquals(starts[0], 0);
    assertEquals(starts[1], 2 + PAUSE_SECONDS);
    assertEquals(starts[2], 2 + 3 + 2 * PAUSE_SECONDS);
    for (let i = 1; i < starts.length; i++) assert(starts[i] > starts[i - 1], `line ${i} starts after line ${i - 1}`);
    for (const l of s.lines) assert(l.end > l.start);
    assertEquals(s.lines[3].end, 2 + 3 + 4 + 5 + 3 * PAUSE_SECONDS); // the audio's own length: turns + 3 pauses
    assertEquals(s.lines.map((l: Script) => l.speaker), ["Alex", "Blair", "Alex", "Blair"]);
    assertEquals(s.lines.map((l: Script) => l.text), [0, 1, 2, 3].map((n) => `Line ${n} of the script.`));
    // one segment (no producer stores more yet): the whole episode; the chapter strip is the same cut
    assertEquals(s.segments.length, 1);
    assertEquals([s.segments[0].start, s.segments[0].end, s.segments[0].first_line, s.segments[0].last_line], [0, s.lines[3].end, 0, 3]);
    assertEquals(s.chapters, [{ index: 0, title: "The episode", start: 0, end: s.lines[3].end }]);
  });
});

Deno.test("U1b: timesOf - the pure rule: exact sums, and anything that cannot be trusted is no times at all", () => {
  const r = (secs: unknown[]) => ({ turns: secs.map((s) => ({ seconds: s })) });
  assertEquals(timesOf(2, r([1, 2])), [{ start: 0, end: 1 }, { start: 1 + PAUSE_SECONDS, end: 3 + PAUSE_SECONDS }]);
  for (const bad of [null, undefined, {}, { turns: "x" }, r([1]), r([1, 2, 3]), r([1, -1]), r([1, NaN]), r([1, Infinity]), r([1, "2"]), r([1, null]), r([0, 0])]) {
    assertEquals(timesOf(2, bad), null, text(bad));
  }
  assertEquals(timesOf(0, r([])), null);
});

// -- U2: the untimed transcript ----------------------------------------------------------------------------------
Deno.test("U2: an episode with no timed script returns the transcript, untimed, and says line-seeking is unavailable (not an error)", async () => {
  await withLab(async (lab) => {
    const { d } = deps(lab);
    for (const id of [EP_UNTIMED, EP_BADTIMES]) {
      const s: Script = await podScript(d, who(A), id);
      assert(s, id);
      assertEquals(s.line_seeking, false, id);
      assertEquals(s.note, UNTIMED_NOTE, id);
      assertEquals(s.lines.length, 4, id);
      for (const l of s.lines) assertEquals([l.start, l.end], [null, null], id);
      assertEquals(s.lines[0].text, "Line 0 of the script.");
      assertEquals(s.segments.length, 1);
      assertEquals([s.segments[0].start, s.segments[0].end], [null, null]);
      assertEquals(s.chapters[0].start, null);
      assert(["Host A", "Host B"].includes(s.lines[0].speaker) || s.lines[0].speaker === "Host A", `${id}: a speaker label`);
    }
    // an episode with no stored script at all: an empty, untimed answer - still not an error
    const none: Script = await podScript(d, who(A), EP_NOSCRIPT);
    assert(none);
    assertEquals([none.line_seeking, none.lines.length], [false, 0]);
    assert(none.note);
  });
});

// -- U3: segments and chapters -------------------------------------------------------------------------------------
Deno.test("U3: stored segments cut the lines; the chapter strip is the same cut with the same times; a broken cut falls back to one segment", async () => {
  await withLab(async (lab) => {
    const { d } = deps(lab);
    const s: Script = await podScript(d, who(A), EP_MIXED);
    assertEquals(s.segments.map((x: Script) => [x.title, x.first_line, x.last_line]), [["Part one", 0, 1], ["Part two", 2, 3], ["Part three", 4, 5]]);
    assertEquals(s.lines.map((l: Script) => l.segment), [0, 0, 1, 1, 2, 2]);
    for (const [i, seg] of s.segments.entries()) {
      assertEquals(seg.start, s.lines[seg.first_line].start);
      assertEquals(seg.end, s.lines[seg.last_line].end);
      assertEquals(s.chapters[i], { index: i, title: seg.title, start: seg.start, end: seg.end });
    }
    // contiguous and in order
    assertEquals(s.segments[1].first_line, s.segments[0].last_line + 1);
    // a cut that is not increasing, starts late, or runs past the lines is not trusted: one segment for the whole episode
    for (const broken of [[{ title: "a", start_turn: 1 }], [{ title: "a", start_turn: 0 }, { title: "b", start_turn: 0 }], [{ title: "a", start_turn: 0 }, { title: "b", start_turn: 99 }], "x", [{ start_turn: 0 }]]) {
      await put(`${lab.arc}/broken`, "transcript.json", transcript(4, { segments: broken }));
      await put(`${lab.arc}/broken`, "render.json", renderOf([2, 3, 4, 5]));
      const dd = deps(lab);
      const eps = epRows(lab);
      eps.push({ ...eps[0], id: "e7000000-0000-4000-8000-0000000000d1", archive_dir: `${lab.arc}/broken` });
      const s2: Script = await podScript({ ...dd.d, db: fakeDb(eps, rqRows()) }, who(A), "e7000000-0000-4000-8000-0000000000d1");
      assertEquals(s2.segments.length, 1, text(broken));
      assertEquals(s2.lines.length, 4);
      assertEquals([s2.segments[0].first_line, s2.segments[0].last_line], [0, 3], text(broken));
      assert(s2.lines.every((l: Script) => l.segment === 0), `every line is in a segment: ${text(broken)}`);
    }
  });
});

// -- U4: the owner sees every link ---------------------------------------------------------------------------------
Deno.test("U4: the owner sees every drawn-from link, named from a read AS THE OWNER (never from the label the request stored)", async () => {
  await withLab(async (lab) => {
    const { d, calls } = deps(lab);
    const s: Script = await podScript(d, who(A), EP_IDEA);
    const df = s.segments[0].drawn_from;
    assertEquals(df.map((x: Script) => [x.readable, x.type, x.id, x.label]), [
      [true, "idea", IDEA, SECRET.idea], [true, "claim", SECRET.claimId, SECRET.claim1],
      [true, "claim", "claim-id-2", SECRET.claim2], [true, "claim", "claim-id-3", SECRET.claim3],
    ]);
    assert(!text(s).includes(SECRET.stored), "the stored label is never used");
    assert(!df.some((x: Script) => x.label === GENERIC_LINE));
    assert(calls.every((c) => c.sub === A));
    // the same episode as a shared one the owner also opens: nothing less
    const mixed: Script = await podScript(d, who(A), EP_MIXED);
    assertEquals(mixed.segments[0].drawn_from.map((x: Script) => [x.type, x.label]), [["topic", TOPIC_TITLE]]);
    assertEquals(mixed.segments[1].drawn_from.map((x: Script) => x.type), ["idea", "claim"]);
    assertEquals(mixed.segments[2].drawn_from.map((x: Script) => [x.type, x.label]), [["claim", SECRET.claim2], ["topic", TOPIC_TITLE]]); // the owner: both, in the stored order
  });
});

// -- U5: THE PRIVACY RULE ------------------------------------------------------------------------------------------
Deno.test("U5: a viewer of a shared episode: references are resolved for the VIEWER; what B cannot read is one generic line and nothing else", async () => {
  await withLab(async (lab) => {
    const { d, calls } = deps(lab);
    const s: Script = await podScript(d, who(B), EP_IDEA);
    assert(s, "B may read a shared episode's script");
    const df = s.segments[0].drawn_from;
    assertEquals(df, [{ readable: false, type: null, id: null, label: GENERIC_LINE }]);
    const all = text(s);
    for (const [k, v] of Object.entries(SECRET)) assert(!all.includes(v), `B's answer carries A's ${k}`);
    assert(!all.includes(IDEA) && !all.includes('"claim"') && !all.includes('"idea"'), "no id or kind of a hidden thing");
    // THE MUTANT "resolves references as the owner": every resolution was made as B, none as A
    assert(calls.length > 0);
    for (const c of calls) assertEquals(c.sub, B, "a reference was resolved for someone other than the viewer");
    // B can still read the lines (it is what the audio says)
    assertEquals(s.lines.length, 4);
  });
});

Deno.test("U5b: a viewer of a topic episode sees the topic by name (B can read it); a mixed episode shows the readable ones first and ONE generic line", async () => {
  await withLab(async (lab) => {
    const { d } = deps(lab);
    const t: Script = await podScript(d, who(B), EP_TOPIC);
    assertEquals(t.segments[0].drawn_from, [{ readable: true, type: "topic", id: TOPIC, label: TOPIC_TITLE }]);
    const m: Script = await podScript(d, who(B), EP_MIXED);
    assertEquals(m.segments[0].drawn_from, [{ readable: true, type: "topic", id: TOPIC, label: TOPIC_TITLE }]); // part one: only the topic
    assertEquals(m.segments[1].drawn_from, [{ readable: false, type: null, id: null, label: GENERIC_LINE }]); // part two: an idea and a claim, both A's
    // part three: a claim of A's (hidden) and the topic (readable): the readable one first, then the one generic line
    assertEquals(m.segments[2].drawn_from, [{ readable: true, type: "topic", id: TOPIC, label: TOPIC_TITLE }, { readable: false, type: null, id: null, label: GENERIC_LINE }]);
    const all = text(m);
    for (const v of Object.values(SECRET)) assert(!all.includes(v));
  });
});

Deno.test("U5c: B's answer for an episode with four hidden things is the same as for one with three (no count, no order, no shape difference)", async () => {
  await withLab(async (lab) => {
    const { d } = deps(lab);
    const four: Script = await podScript(d, who(B), EP_IDEA);
    const three: Script = await podScript(d, who(B), EP_FEW);
    assertEquals(four.segments[0].drawn_from, three.segments[0].drawn_from);
    assertEquals(text({ ...four, episode_id: 0 }), text({ ...three, episode_id: 0 }));
    // and a hidden thing's position does not show: the generic line is last, whatever came first
    const mixed: Script = await podScript(d, who(B), EP_MIXED);
    for (const seg of mixed.segments) {
      const g = seg.drawn_from.map((x: Script, i: number) => (x.readable ? -1 : i)).filter((i: number) => i >= 0);
      assert(g.length <= 1);
      if (g.length) assertEquals(g[0], seg.drawn_from.length - 1);
    }
  });
});

Deno.test("U5d: a resolver that fails is a thing B cannot read (the generic line), not an error that names it", async () => {
  await withLab(async (lab) => {
    const bad = { resolve: () => Promise.reject(new Error(`boom ${SECRET.idea}`)), calls: [] as { sub: string; from: FromRef }[] };
    const { d } = deps(lab, bad);
    const s: Script = await podScript(d, who(B), EP_IDEA);
    assertEquals(s.segments[0].drawn_from, [{ readable: false, type: null, id: null, label: GENERIC_LINE }]);
    assert(!text(s).includes(SECRET.idea));
    const own: Script = await podScript(d, who(A), EP_IDEA);
    assertEquals(own.segments[0].drawn_from, [{ readable: false, type: null, id: null, label: GENERIC_LINE }]); // never a crash
  });
});

Deno.test("U5e: a room-transcript episode has no drawn-from (nothing to name, nothing to hide)", async () => {
  await withLab(async (lab) => {
    const { d, calls } = deps(lab);
    const s: Script = await podScript(d, who(B), EP_TRANSCRIPT);
    assertEquals(s.segments[0].drawn_from, []);
    assertEquals(calls.length, 0);
  });
});

// -- U6: who may read the script ---------------------------------------------------------------------------------
Deno.test("U6: another user's unshared episode, no such row, a path outside the archive and a service key are all the same null", async () => {
  await withLab(async (lab) => {
    const { d } = deps(lab);
    assertEquals(await podScript(d, who(B), EP_IDEA_PRIVATE), null);
    assertEquals(await podScript(d, who(B), EP_NONE), null);
    assertEquals(await podScript(d, who(A), EP_ESC), null);
    assertEquals(await podScript(d, who(B), EP_ESC), null);
    assertEquals(await podScript(d, who(B, "service"), EP_IDEA), null); // shared, but a service key is not a listener
    assertEquals(await podScript(d, who(B, "anonymous"), EP_IDEA), null);
    assert(await podScript(d, who(A), EP_IDEA_PRIVATE), "the owner reads their own unshared episode");
    assert(await podScript(d, who(B), EP_IDEA), "any signed-in user reads a shared one");
  });
});

// -- U7: the route behind the real identity seam -------------------------------------------------------------------
function served(lab: Lab) {
  const db = fakeDb(epRows(lab), rqRows());
  const r = resolver();
  const app = createContractApp({
    db, registry: new RegistryReader(db), scorer: unavailableScorer, embed: () => Promise.reject(new Error("x")),
    chunk: () => [], mountsRoot: lab.root, streamPollMs: 10, log: () => {},
  });
  const env = (k: string) => ({ WORKSPACE_IDENTITY_HEADER: "X-Test-Sub", WORKSPACE_SERVICE_KEYS: "svc=script-test-service-key-0123" } as Record<string, string>)[k];
  const front = new Hono();
  front.use("*", identitySeam(seamDeps(null, env)));
  front.route("/", app);
  const call = async (path: string, opts: { as?: string; service?: boolean } = {}) => {
    const res = await front.request(`/workbench/contract${path}`, {
      method: "GET",
      headers: { ...(opts.as ? { "X-Test-Sub": opts.as } : {}), ...(opts.service ? { "x-brain-key": "script-test-service-key-0123" } : {}) },
    });
    const body = await res.text();
    return { status: res.status, headers: res.headers, text: body, json: (() => { try { return JSON.parse(body); } catch { return null; } })() };
  };
  return { call, db, r };
}

Deno.test("U7: GET /podcasts/{id}/script - the owner gets 200; B gets 404 for A's unshared episode with the SAME body (and headers) as a missing one; never cached", async () => {
  await withLab(async (lab) => {
    const { call } = served(lab);
    const own = await call(`/podcasts/${EP_TRANSCRIPT}/script`, { as: A });
    assertEquals(own.status, 200, own.text);
    assertEquals(own.json.lines.length, 4);
    assertEquals(own.json.episode_id, EP_TRANSCRIPT);
    const cc = (own.headers.get("cache-control") ?? "").toLowerCase();
    assertEquals(cc, "private, no-store");
    const missing = await call(`/podcasts/${EP_NONE}/script`, { as: B });
    const foreign = await call(`/podcasts/${EP_IDEA_PRIVATE}/script`, { as: B });
    const junk = await call(`/podcasts/not-a-uuid/script`, { as: B });
    const escaped = await call(`/podcasts/${EP_ESC}/script`, { as: B });
    for (const r of [missing, foreign, junk, escaped]) assertEquals(r.status, 404);
    assertEquals(foreign.text, missing.text);
    assertEquals(junk.text, missing.text);
    assertEquals(escaped.text, missing.text);
    assertEquals(foreign.headers.get("content-type"), missing.headers.get("content-type"));
    assertEquals(foreign.headers.get("cache-control"), missing.headers.get("cache-control"));
    // a service key and no identity
    assertEquals((await call(`/podcasts/${EP_TRANSCRIPT}/script`, { service: true })).status, 404);
  });
});

Deno.test("U8: the statements are parameterised and the request is read as the EPISODE'S owner (never the viewer, never by an id the caller names)", async () => {
  await withLab(async (lab) => {
    const { d } = deps(lab);
    const db = d.db as ReturnType<typeof fakeDb>;
    await podScript(d, who(B), EP_IDEA);
    assert(db.statements.length >= 2);
    for (const sql of db.statements) assert(!/EP_|e7000000|A\b.*script-owner/.test(sql) && !sql.includes(A) && !sql.includes(B), "no value is spliced into SQL");
    assertNotEquals(db.statements.find((s) => /podcast_render_requests/.test(s)), undefined);
  });
});

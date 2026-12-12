// rwr-pod-progress-api, the parts that need no real database: the stage sentences, the estimate and its absence, the kind
// line, and withProgress over a fake Db (what it asks, what it names, what it never passes through).
// The two-identity cases over a real database and the slot 809 trigger are pod_progress_integration_test.ts (the lab).
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  GENERIC_STAGE, kindLine, type Medians, MIN_SAMPLES, NO_STAGE, readyInMin, STAGES, stageView,
} from "./logic/pod_progress.ts";
import { withProgress } from "./repo/podcasts.ts";
import type { Db } from "./db.ts";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const MIN = 60000;
const FULL: Medians = { script: { n: 5, median_ms: 2 * MIN }, voices: { n: 5, median_ms: 6 * MIN }, mixing: { n: 5, median_ms: 1 * MIN } };

Deno.test("the three stages read as the anchor's sentences, with their step", () => {
  assertEquals(STAGES.map((s) => s.label), ["Writing the script - step 1 of 3", "Recording voices - step 2 of 3", "Mixing the audio - step 3 of 3"]);
  const at = (stage: string, p: number) => stageView({ state: "rendering", stage, stage_progress: p, stage_started_at: new Date(NOW) }, FULL, NOW);
  assertEquals(at("script", 0).stage, "Writing the script - step 1 of 3");
  assertEquals(at("voices", 0.5).stage_step, 2);
  assertEquals(at("mixing", 0).stage_of, 3);
  assertEquals(at("script", 0).progress, 0);
  assertEquals(at("voices", 0.5).progress, 0.5);
  assertEquals(at("mixing", 1).progress, 1);
});

Deno.test("progress never goes backwards across a render's stages and fractions (monotone in stage, then fraction)", () => {
  let last = -1;
  for (const s of ["script", "voices", "mixing"]) {
    for (const p of [0, 0.25, 0.5, 0.999, 1]) {
      const v = stageView({ state: "rendering", stage: s, stage_progress: p, stage_started_at: new Date(NOW) }, {}, NOW).progress!;
      assert(v >= last, `${s} ${p}: ${v} >= ${last}`);
      last = v;
    }
  }
});

Deno.test("a queued request has no stage (not stage 0); a done or failed one is not in progress", () => {
  for (const state of ["queued", "done", "failed", undefined]) {
    assertEquals(stageView({ state, stage: "voices", stage_progress: 0.4, stage_started_at: new Date(NOW) }, FULL, NOW), NO_STAGE, String(state));
  }
  // rendering but the service has said nothing yet (an old service, or the first instant): no stage either
  assertEquals(stageView({ state: "rendering", stage: null }, FULL, NOW), NO_STAGE);
});

Deno.test("a stage the app does not know reads as one generic line; the service's own text is never passed through", () => {
  for (const raw of ["transcribing-planted-marker-7f3", "SCRIPT", "script ", "", "<b>x</b>", "Writing the script - step 1 of 3"]) {
    const v = stageView({ state: "rendering", stage: raw, stage_progress: 0.5, stage_started_at: new Date(NOW) }, FULL, NOW);
    if (raw === "") assertEquals(v.stage, GENERIC_STAGE);
    else assertEquals(v, { ...NO_STAGE, stage: GENERIC_STAGE }, JSON.stringify(raw));
    assert(!JSON.stringify(v).includes("planted-marker"));
  }
});

Deno.test("a fraction outside 0..1 or not a number is held inside the stage", () => {
  const p = (x: unknown) => stageView({ state: "rendering", stage: "voices", stage_progress: x, stage_started_at: new Date(NOW) }, {}, NOW).progress;
  assertEquals(p(5), 0.667);
  assertEquals(p(-3), 0.333);
  assertEquals(p("x"), 0.333);
  assertEquals(p(null), 0.333);
  assertEquals(p("0.5"), 0.5);
});

Deno.test("'ready in about N min': whole minutes from the caller's own medians, at least 1; absent with no basis, never 0", () => {
  // script started 30 s ago: 1.5 min left of script + 6 + 1 = 8.5 -> 9
  assertEquals(readyInMin("script", NOW - 30000, FULL, NOW), 9);
  // voices started 4 min ago: 2 left + 1 = 3
  assertEquals(readyInMin("voices", NOW - 4 * MIN, FULL, NOW), 3);
  // mixing, almost through its median: a few seconds left reads 1, not 0
  assertEquals(readyInMin("mixing", NOW - 55000, FULL, NOW), 1);
  // past its median: nothing to say (not 0, not negative)
  assertEquals(readyInMin("voices", NOW - 9 * MIN, FULL, NOW), null);
  assertEquals(readyInMin("mixing", NOW - 3 * MIN, FULL, NOW), null);
  // no medians, too few samples, an unusable median, a stage with none, no start time, an unknown stage
  assertEquals(readyInMin("script", NOW, {}, NOW), null);
  assertEquals(readyInMin("script", NOW, { ...FULL, voices: { n: MIN_SAMPLES - 1, median_ms: 6 * MIN } }, NOW), null);
  assertEquals(readyInMin("script", NOW, { ...FULL, mixing: { n: 9, median_ms: 0 } }, NOW), null);
  const { mixing: _m, ...noMix } = FULL;
  assertEquals(readyInMin("voices", NOW, noMix, NOW), null);
  assertEquals(readyInMin("script", null, FULL, NOW), null);
  assertEquals(readyInMin("zzz", NOW, FULL, NOW), null);
  // a stage already behind it needs no median: mixing alone does not need script's
  assertEquals(readyInMin("mixing", NOW, { mixing: { n: 3, median_ms: 90000 } }, NOW), 2);
});

Deno.test("stageView carries the estimate only for a known stage, and none without medians", () => {
  const row = { state: "rendering", stage: "voices", stage_progress: 0.1, stage_started_at: new Date(NOW - MIN).toISOString() };
  assertEquals(stageView(row, FULL, NOW).ready_in_min, 6);
  assertEquals(stageView(row, {}, NOW).ready_in_min, null);
  assertEquals(stageView({ ...row, stage_started_at: "not a date" }, FULL, NOW).ready_in_min, null);
});

Deno.test("the kind line: the caller's own thing by its title, a radio by its name, neutral otherwise", () => {
  assertEquals(kindLine({ source: {} }, "Upgrading the workstation CPU"), "New episode for 'Upgrading the workstation CPU'");
  assertEquals(kindLine({ source: {} }, "Admission queues for llama.cpp servers"), "New episode for 'Admission queues for llama.cpp servers'");
  assertEquals(kindLine({ radio: { name: "Cooling and thermals" } }, null), "Radio 'Cooling and thermals', this week's episode");
  // cannot be opened now (another user's, gone): neutral, whatever the row recorded
  assertEquals(kindLine({ source: { title: "A TITLE THE ROW RECORDED" } }, null), "New episode");
  assertEquals(kindLine({ source: {} }, "   "), "New episode");
  assertEquals(kindLine({ transcript: { title: "t", turns: [] } }, null), "New episode");
  assertEquals(kindLine(null, null), "New episode");
  assert(kindLine({ source: {} }, "x".repeat(500)).length < 160, "a long title is cut to one short line");
});

// withProgress over a fake Db
const UUID_A = "e8000000-0000-4000-8000-0000000000a1";
const UUID_B = "e8000000-0000-4000-8000-0000000000a2";
function fakeDb(extra: Record<string, unknown>[], medians: { key: string; n: number; median_ms: number }[], opts: { failExtra?: boolean } = {}) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (/percentile_cont/.test(sql)) return Promise.resolve(medians as never);
      if (/AS radio_name/.test(sql)) return opts.failExtra ? Promise.reject(new Error('column "stage" does not exist')) : Promise.resolve(extra as never);
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(db),
  };
  return { db, calls };
}
const WHO = { sub: "user-a", actor: "user-a", name: "A", key: "user-a" };

Deno.test("withProgress: a row not in progress is untouched but for six nulls, and no extra query runs", async () => {
  const { db, calls } = fakeDb([], []);
  const out = await withProgress(db, "user-a", [{ id: UUID_A, state: "done" }, { id: UUID_B, state: "failed" }], WHO);
  assertEquals(calls.length, 0);
  assertEquals(out[0], { id: UUID_A, state: "done", ...NO_STAGE, kind_line: null });
});

Deno.test("withProgress: reads only the caller's rows (sub is a parameter of both queries) and names the thing the resolver found", async () => {
  const { db, calls } = fakeDb(
    [{ id: UUID_A, state: "rendering", stage: "voices", stage_progress: 0.5, stage_started_at: new Date(NOW - 2 * MIN), src_kind: "document", src_id: "docs/a.md", radio_name: null, has_source: true }],
    [{ key: "script", n: 4, median_ms: 2 * MIN }, { key: "voices", n: 4, median_ms: 6 * MIN }, { key: "mixing", n: 4, median_ms: MIN }],
  );
  const out = await withProgress(db, "user-a", [{ id: UUID_A, state: "rendering" }], WHO,
    { readOwnDocument: (path) => Promise.resolve({ path, content: "# My CPU plan\nbody" }) }, NOW);
  assertEquals(out[0].kind_line, "New episode for 'My CPU plan'");
  assertEquals(out[0].stage, "Recording voices - step 2 of 3");
  assertEquals(out[0].progress, 0.5);
  assertEquals(out[0].ready_in_min, 5);
  for (const c of calls) assert(c.args.includes("user-a"), `a query not bound to the caller: ${c.sql.slice(0, 60)}`);
  assert(calls.every((c) => /requester_sub = \$1/.test(c.sql)), "every query filters on requester_sub = $1");
});

Deno.test("withProgress: a source the caller cannot open now reads as the neutral line, never the recorded title", async () => {
  const { db } = fakeDb([{ id: UUID_A, state: "queued", stage: null, src_kind: "document", src_id: "docs/other-users.md", radio_name: null, has_source: true }], []);
  const out = await withProgress(db, "user-a", [{ id: UUID_A, state: "queued", title: "SECRET TITLE" }], WHO, { readOwnDocument: () => Promise.resolve(null) }, NOW);
  assertEquals(out[0].kind_line, "New episode");
  assert(!String(out[0].kind_line).includes("SECRET"));
  assertEquals(out[0].stage, null);
});

Deno.test("withProgress: a database without the stage columns gives plain rows, not an error", async () => {
  const { db } = fakeDb([], [], { failExtra: true });
  const out = await withProgress(db, "user-a", [{ id: UUID_A, state: "rendering" }], WHO, undefined, NOW);
  assertEquals(out[0], { id: UUID_A, state: "rendering", ...NO_STAGE, kind_line: null });
});

Deno.test("requests(): the list is the caller's rows only (requester_sub is bound to the caller's sub) and every row carries the six fields", async () => {
  const { requests } = await import("./repo/podcasts.ts");
  const seen: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      seen.push({ sql, args });
      if (/FROM public\.podcast_render_requests r WHERE/.test(sql)) return Promise.resolve([{ id: UUID_A, state: "done" }] as never);
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(db),
  };
  const out = await requests(db, "user-a", 50, WHO);
  assertEquals(seen[0].args, ["user-a", 50]);
  assert(/WHERE r\.requester_sub = \$1/.test(seen[0].sql), "the list filters on the caller");
  for (const f of ["stage", "stage_step", "stage_of", "progress", "ready_in_min", "kind_line"]) assert(f in out.requests[0], f);
});

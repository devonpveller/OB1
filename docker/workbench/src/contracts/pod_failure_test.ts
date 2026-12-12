// rwr-pod-failed: the failure class of a failed render request, and what the list says about it (fake Db; no real database).
// The class is read from the stored error text by whole-line shapes the renderer writes; the text itself is never returned.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { FAILURE_NEXT, failureView } from "./logic/pod_failure.ts";
import { withProgress } from "./repo/podcasts.ts";
import type { Db } from "./db.ts";

const MARK = "planted-marker-9c1";

Deno.test("a team the request cannot use is user-fixable, with the Cast and voices fix", () => {
  const v = failureView({ state: "failed", error: 'Error: presenter p9 is not in team "Night"', stage: null });
  assertEquals(v, { class: "team", fixable: true, fix: "cast", step: null, next: FAILURE_NEXT.team });
  assertEquals(failureView({ state: "failed", error: 'Error: the script has GUEST but team "Night" has 1 presenter(s)', stage: null })?.class, "team");
  assertEquals(failureView({ state: "failed", error: 'Error: presenter p9 is not in team "Night"', stage: null })?.class, "team");
});

Deno.test("a request whose team is not the requester's is NOT fixable (a retry keeps the team): no fix, its own class and next line", () => {
  const v = failureView({ state: "failed", error: "Error: team pod-fx-team is not the requester's", stage: "voices" });
  assertEquals(v, { class: "team_gone", fixable: false, fix: null, step: 2, next: FAILURE_NEXT.team_gone });
  assert(/Retry would fail the same way/.test(v!.next));
});

Deno.test("too many sections is user-fixable, with the fewer-sections fix", () => {
  const v = failureView({ state: "failed", error: "Error: too many sections (61 of at most 40)", stage: "script" });
  assertEquals(v, { class: "sections", fixable: true, fix: "fewer-sections", step: 1, next: FAILURE_NEXT.sections });
});

Deno.test("everything else is a server failure: not fixable, no fix, and a line saying what happens next", () => {
  for (const error of [null, "", "Error: speech via the gateway failed (route local-tts, voice bm_george): 502", "kind input could not be rendered", `Error: ${MARK}`]) {
    const v = failureView({ state: "failed", error, stage: null });
    assertEquals(v?.class, "server", String(error));
    assertEquals(v?.fixable, false);
    assertEquals(v?.fix, null);
    assert((v?.next ?? "").length > 10);
  }
});

Deno.test("a lookalike is not a class: the shape must match the whole stored line", () => {
  for (const error of [
    "Error: PostgREST GET x: 500 team abc is not the requester's",
    "Error: team a b is not the requester's",
    "Error: too many sections and then " + MARK,
    "xError: team t is not the requester's",
  ]) assertEquals(failureView({ state: "failed", error, stage: null })?.class, "server", error);
});

Deno.test("only a failed request has a failure; the step is the stage it stopped at, 1-3, or null for an unknown one", () => {
  for (const state of ["queued", "rendering", "done", undefined]) assertEquals(failureView({ state, error: "Error: x", stage: "voices" }), null, String(state));
  const at = (stage: unknown) => failureView({ state: "failed", error: "Error: x", stage })?.step;
  assertEquals([at("script"), at("voices"), at("mixing")], [1, 2, 3]);
  assertEquals([at(null), at("weird-" + MARK), at(7)], [null, null, null]);
});

Deno.test("no text of the stored error is in the view (the planted marker never rides along)", () => {
  const v = failureView({ state: "failed", error: `Error: team ${MARK} is not the requester's`, stage: "voices" });
  assert(!JSON.stringify(v).includes(MARK));
  const w = failureView({ state: "failed", error: `Error: ${MARK}`, stage: `${MARK}` });
  assert(!JSON.stringify(w).includes(MARK));
});

const UUID_F = "e8000000-0000-4000-8000-0000000000f1";
function fakeDb(stages: Record<string, unknown>[], opts: { fail?: boolean } = {}) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db: Db = {
    query: (sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (/AS stage_only/.test(sql)) return opts.fail ? Promise.reject(new Error('column "stage" does not exist')) : Promise.resolve(stages as never);
      return Promise.resolve([] as never);
    },
    tx: (fn) => fn(db),
  };
  return { db, calls };
}
const WHO = { sub: "user-a", actor: "user-a", name: "A", key: "user-a" };

Deno.test("withProgress: a failed row carries its failure (class and step); the stage read is the caller's own rows only", async () => {
  const { db, calls } = fakeDb([{ id: UUID_F, stage_only: "voices" }]);
  const out = await withProgress(db, "user-a", [{ id: UUID_F, state: "failed", error: 'Error: presenter p is not in team "T"' }], WHO);
  assertEquals((out[0].failure as { class: string; step: number }).class, "team");
  assertEquals((out[0].failure as { step: number }).step, 2);
  assertEquals(calls.length, 1);
  assert(/requester_sub = \$1/.test(calls[0].sql));
  assertEquals(calls[0].args[0], "user-a");
});

Deno.test("withProgress: without the stage columns a failed row still has its class, with no step", async () => {
  const { db } = fakeDb([], { fail: true });
  const out = await withProgress(db, "user-a", [{ id: UUID_F, state: "failed", error: "Error: boom" }], WHO);
  assertEquals(out[0].failure, { class: "server", fixable: false, fix: null, step: null, next: FAILURE_NEXT.server });
});

Deno.test("withProgress: a row that is not failed has failure null and no failure query runs", async () => {
  const { db, calls } = fakeDb([]);
  const out = await withProgress(db, "user-a", [{ id: UUID_F, state: "done" }], WHO);
  assertEquals(out[0].failure, null);
  assertEquals(calls.length, 0);
});

// The three producer lines the renderer really writes (recipes/daily-digest/src/podcast/render-service.ts and presenters.ts), pinned to
// the class: the source is read (when this checkout has it), the template is filled in the way the code fills it, String(new Error(..))
// is what render-service stores, and failureView must call it a `team` failure. If the renderer's wording changes, this goes red.
Deno.test("the three real producer lines are team failures: the first is team_gone, the other two team (pinned to the renderer's source)", async () => {
  const dir = new URL("../../../../recipes/daily-digest/src/podcast/", import.meta.url);
  let render = "", pres = "";
  try {
    render = await Deno.readTextFile(new URL("render-service.ts", dir));
    pres = await Deno.readTextFile(new URL("presenters.ts", dir));
  } catch { return; } // the source tree is not in this image: the app drift test and the repo run hold it
  assert(render.includes("throw new Error(`team ${row.team_id} is not the requester's`)"));
  assert(pres.includes("throw new Error(`presenter ${id} is not in team \"${team.name}\"`)"));
  assert(pres.includes("throw new Error(`the script has ${m[1].toUpperCase()} but team \"${team.name}\" has ${team.presenters.length} presenter(s)`)"));
  const made = [
    String(new Error(`team ${"pod-fx-team"} is not the requester's`)),
    String(new Error(`presenter ${"ppg-p1-a-12ab"} is not in team "${"Morning team"}"`)),
    String(new Error(`the script has ${"guest".toUpperCase()} but team "${"Morning team"}" has ${1} presenter(s)`)),
  ];
  made.forEach((line, i) => assertEquals(failureView({ state: "failed", error: line.slice(0, 500), stage: "script" })?.class, i === 0 ? "team_gone" : "team", line));
  // and render-service stores String(e).slice(0, 500) for a non-personal input
  assert(render.includes("String(e).slice(0, 500)"));
});

// EVERY shape: the real line is its class; a lookalike never is. A lookalike = a prefix, a suffix, the line on a second line, a multi-line
// error whose FIRST line is the real producer line (the rest is whatever followed it), an 81-character id, a newline in a name.
const SHAPES: { name: string; cls: string; line: string }[] = [
  { name: "team_gone", cls: "team_gone", line: "Error: team pod-fx-team is not the requester's" },
  { name: "presenter", cls: "team", line: 'Error: presenter ppg-p1-a-12ab is not in team "Morning team"' },
  { name: "script", cls: "team", line: 'Error: the script has GUEST but team "Morning team" has 1 presenter(s)' },
  { name: "sections", cls: "sections", line: "Error: too many sections (61 of at most 40)" },
  { name: "sections (bare)", cls: "sections", line: "Error: too many sections" },
];
for (const sh of SHAPES) {
  Deno.test(`shape ${sh.name}: the real line is ${sh.cls}; a prefix, a suffix, a second-line occurrence and a multi-line error starting with it are server`, () => {
    const cls = (error: string) => failureView({ state: "failed", error, stage: null })?.class;
    assertEquals(cls(sh.line), sh.cls);
    for (const [why, error] of [
      ["a prefix", `upstream said ${sh.line}`],
      ["a prefix on the same line", `x${sh.line}`],
      ["a suffix", `${sh.line} and then ${MARK}`],
      ["a suffix word", `${sh.line}x`],
      ["a second-line occurrence", `something else
${sh.line}`],
      ["a multi-line error whose FIRST line is the real line", `${sh.line}
at /srv/app.py:12 ${MARK}`],
      ["the real line then a blank line then text", `${sh.line}

more`],
      ["a trailing newline", `${sh.line}
`],
      ["a CRLF tail", `${sh.line}
more`],
      ["a leading space", ` ${sh.line}`],
      ["a lowercase Error", sh.line.replace("Error:", "error:")],
    ] as const) assertEquals(cls(error), "server", `${sh.name}: ${why}`);
  });
}

Deno.test("shape bounds: an 81-character id, an id with a space or a quote, a 201-character name and a name with a newline are not teams", () => {
  const cls = (error: string) => failureView({ state: "failed", error, stage: null })?.class;
  const ok = "x".repeat(80), long = "x".repeat(81);
  assertEquals(cls(`Error: team ${ok} is not the requester's`), "team_gone");
  assertEquals(cls(`Error: team ${long} is not the requester's`), "server");
  assertEquals(cls(`Error: presenter ${ok} is not in team "N"`), "team");
  assertEquals(cls(`Error: presenter ${long} is not in team "N"`), "server");
  assertEquals(cls('Error: presenter a b is not in team "N"'), "server");
  assertEquals(cls(`Error: presenter p is not in team "${"n".repeat(200)}"`), "team");
  assertEquals(cls(`Error: presenter p is not in team "${"n".repeat(201)}"`), "server");
  assertEquals(cls('Error: presenter p is not in team "a\nb"'), "server");
  assertEquals(cls('Error: the script has guest but team "N" has 1 presenter(s)'), "server");
  assertEquals(cls('Error: the script has GUEST but team "N" has 1234 presenter(s)'), "server");
  assertEquals(cls("Error: too many sections (1 of at most 1x)"), "server");
});

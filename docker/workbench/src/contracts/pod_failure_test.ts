// rwr-pod-failed: the failure class of a failed render request, and what the list says about it (fake Db; no real database).
// The class is read from the stored error text by whole-line shapes the renderer writes; the text itself is never returned.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { FAILURE_NEXT, failureView } from "./logic/pod_failure.ts";
import { withProgress } from "./repo/podcasts.ts";
import type { Db } from "./db.ts";

const MARK = "planted-marker-9c1";

Deno.test("a team the request cannot use is user-fixable, with the Cast and voices fix", () => {
  const v = failureView({ state: "failed", error: "Error: team pod-fx-team is not the requester's", stage: null });
  assertEquals(v, { class: "team", fixable: true, fix: "cast", step: null, next: FAILURE_NEXT.team });
  assertEquals(failureView({ state: "failed", error: 'Error: the script has GUEST but team "Night" has 1 presenter(s)', stage: null })?.class, "team");
  assertEquals(failureView({ state: "failed", error: 'Error: presenter p9 is not in team "Night"', stage: null })?.class, "team");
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
  const out = await withProgress(db, "user-a", [{ id: UUID_F, state: "failed", error: "Error: team t is not the requester's" }], WHO);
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

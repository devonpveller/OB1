// rw-app-gate-under-load: how the image gate judges a finished run (scripts/gate-judge.mjs). One unhandled error is tolerated, and only when every file
// has reported all its results and none failed; anything else keeps vitest's own exit code.
import { describe, it, expect } from "vitest";
import { judge, incompleteFiles, TOLERATED_MESSAGE, type GateTask } from "../scripts/gate-judge.mjs";

// The task shapes below are what vitest 3.2.4 really leaves in state.getFiles() (read from real runs: scratchpad of the item, and test/gate-wrapper.test.ts runs the real thing):
// a skipped or todo test has mode "skip"/"todo" and NO result; a skipped suite has result "skip" and children with mode "skip" and no result; ctx.skip() gives mode "skip" and result "skip".
const test = (state: string | null, mode = "run"): GateTask => ({ mode, ...(state ? { result: { state } } : {}), tasks: undefined });
const suite = (state: string | null, mode: string, tasks: GateTask[]): GateTask => ({ mode, ...(state ? { result: { state } } : {}), tasks });
const pass = (): GateTask => suite("pass", "run", [
  test("pass"), test(null, "skip"), test(null, "todo"),
  suite("skip", "skip", [test(null, "skip")]), // describe.skip / describe.skipIf and its child
  test("skip", "skip"), // ctx.skip()
  suite("pass", "run", [test("pass")]),
]);
const timeout = { name: "Error", message: TOLERATED_MESSAGE };
const run = (o: Partial<Parameters<typeof judge>[0]>) => judge({ files: [pass(), pass()], errors: [], failedTests: 0, vitestExitCode: 1, ...o });

describe("the gate's tolerance for vitest's worker-to-main timeout", () => {
  it("this error and every file complete and passing: exit 0, and a line says so", () => {
    const v = run({ errors: [timeout, timeout] });
    expect(v.code).toBe(0);
    expect(v.note).toMatch(/2 unhandled .*onTaskUpdate.* ignored/);
    expect(v.note).toMatch(/all 2 files reported/);
  });
  it("the same error but a file never reported (no result, or a test inside it with none): exit 1", () => {
    expect(run({ errors: [timeout], files: [pass(), { mode: "run" }] }).code).toBe(1); // queued, never reported: mode run and no result
    expect(run({ errors: [timeout], files: [pass(), suite("pass", "run", [test(null)])] }).code).toBe(1); // a test that should have run has no verdict
    expect(run({ errors: [timeout], files: [pass(), suite("run", "run", [])] }).code).toBe(1);
    expect(run({ errors: [timeout], files: [] }).code).toBe(1);
  });
  it("the same error but a test failed: exit 1", () => {
    expect(run({ errors: [timeout], failedTests: 1 }).code).toBe(1);
    expect(run({ errors: [timeout], files: [pass(), suite("fail", "run", [])] }).code).toBe(1);
  });
  it("a file that never started is not in vitest's state at all (a real bail run lists only the file that ran): fewer files than the config selects is not complete", () => {
    expect(run({ errors: [timeout], expectedFiles: 2 }).code).toBe(0);
    expect(run({ errors: [timeout], expectedFiles: 3 }).code).toBe(1);
  });
  it("another unhandled error: exit 1, alone or beside the tolerated one", () => {
    expect(run({ errors: [{ name: "Error", message: "boom" }] }).code).toBe(1);
    expect(run({ errors: [timeout, { name: "TypeError", message: "x is not a function" }] }).code).toBe(1);
    expect(run({ errors: [{ name: "Error", message: '[vitest-worker]: Timeout calling "onCollected"' }] }).code).toBe(1);
    expect(run({ errors: [{ name: "Error", message: TOLERATED_MESSAGE + " with more" }] }).code).toBe(1);
    expect(run({ errors: [{ name: "TypeError", message: TOLERATED_MESSAGE }] }).code).toBe(1);
  });
  it("no unhandled error: vitest's own code stands (0 stays 0, 1 stays 1)", () => {
    expect(run({ vitestExitCode: 0 }).code).toBe(0);
    expect(run({ vitestExitCode: 1 }).code).toBe(1);
    expect(run({ vitestExitCode: 0, errors: [timeout] }).code).toBe(0);
  });
  it("what is never meant to run is complete without a result; what is meant to run and has none is not", () => {
    expect(incompleteFiles([pass()])).toBe(0);
    expect(incompleteFiles([suite("pass", "run", [test(null, "skip")])])).toBe(0);
    expect(incompleteFiles([suite("pass", "run", [test(null, "todo")])])).toBe(0);
    expect(incompleteFiles([suite("pass", "run", [test(null, "run")])])).toBe(1);
    expect(incompleteFiles([suite(null, "run", [])])).toBe(1);
  });
  it("the children of a skipped suite are still checked", () => {
    expect(incompleteFiles([suite("pass", "run", [suite("skip", "skip", [test("fail", "skip")])])])).toBe(1);
    expect(incompleteFiles([suite("pass", "run", [suite(null, "skip", [test(null, "run")])])])).toBe(1);
  });
  it("a failed suite, an empty suite, a failing beforeAll and a file with no suite are incomplete (result fail), whatever their children say", () => {
    expect(incompleteFiles([suite("fail", "run", [suite("fail", "run", [test("skip", "skip")])])])).toBe(1); // failing beforeAll: the child is skipped, the suite failed
    expect(incompleteFiles([suite("pass", "run", [suite("fail", "run", [])])])).toBe(1); // "No test found in suite"
    expect(incompleteFiles([suite("fail", "run", [])])).toBe(1); // "No test suite found in file"
  });
});

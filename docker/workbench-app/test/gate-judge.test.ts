// rw-app-gate-under-load: how the image gate judges a finished run (scripts/gate-judge.mjs). One unhandled error is tolerated, and only when every file
// has reported all its results and none failed; anything else keeps vitest's own exit code.
import { describe, it, expect } from "vitest";
import { judge, TOLERATED_MESSAGE, type GateTask } from "../scripts/gate-judge.mjs";

const pass = (): GateTask => ({ result: { state: "pass" }, tasks: [{ result: { state: "pass" } }, { result: { state: "skip" } }] });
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
    expect(run({ errors: [timeout], files: [pass(), {}] }).code).toBe(1);
    expect(run({ errors: [timeout], files: [pass(), { result: { state: "pass" }, tasks: [{}] }] }).code).toBe(1);
    expect(run({ errors: [timeout], files: [pass(), { result: { state: "run" }, tasks: [] }] }).code).toBe(1);
    expect(run({ errors: [timeout], files: [] }).code).toBe(1);
  });
  it("the same error but a test failed: exit 1", () => {
    expect(run({ errors: [timeout], failedTests: 1 }).code).toBe(1);
    expect(run({ errors: [timeout], files: [pass(), { result: { state: "fail" }, tasks: [] }] }).code).toBe(1);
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
});

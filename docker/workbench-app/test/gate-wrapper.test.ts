// rw-app-gate-under-load: the gate's test step (scripts/run-gate-tests.mjs) run for real, on a small real vitest project (test/gate-fixtures) that has a passing, a skipped,
// a todo, a skipIf, a skipped-suite and a ctx.skip() test. The tolerance for vitest's worker-to-main timeout must engage on exactly that shape, and only there.
// (Attempt 5 failed because the first version was only ever tried on hand-made task shapes: a real skipped test has mode "skip" and NO result.)
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const wrapper = resolve(__dirname, "../scripts/run-gate-tests.mjs");
const project = resolve(__dirname, "gate-fixtures");
const run = (filters: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, [wrapper, ...filters], { cwd: project, encoding: "utf8", timeout: 120000, env: { ...process.env, CI: "1", FOCUS_DELAY: "", GUL_DELAY: "", ...env } });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  return { code: r.status, out: out.replace(/\x1b\[[0-9;]*m/g, "") };
};

describe("the gate's test step on a real vitest project", () => {
  it("passing, skipped, todo, skipIf, skipped suite, ctx.skip(): exit 0, nothing said, no incomplete file", () => {
    const r = run(["good"], { GATE_SUMMARY: "1" });
    expect(r.out).toMatch(/Tests\s+2 passed \| 3 skipped \| 1 todo|Tests .*skipped/);
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/gate: \d+ unhandled/);
    expect(r.out).toMatch(/gate: 1 files, \d+ tests seen, 0 incomplete files/);
  });
  it("the same, and vitest's worker timeout error happens: exit 0 and the line says it was ignored", () => {
    const r = run(["good", "tolerated"]);
    expect(r.out).toMatch(/Errors\s+1 error/);
    expect(r.out).toMatch(/gate: 1 unhandled "\[vitest-worker\]: Timeout calling "onTaskUpdate"" error\(s\) ignored/);
    expect(r.code).toBe(0);
  });
  it("the same error but a test failed: exit 1", () => {
    const r = run(["good", "tolerated", "fail"]);
    expect(r.out).toMatch(/1 failed/);
    expect(r.out).not.toMatch(/gate: \d+ unhandled/);
    expect(r.code).toBe(1);
  });
  it("the same error but a file never reported (its worker went away): exit 1", () => {
    const r = run(["good", "tolerated", "dies"]);
    expect(r.out).not.toMatch(/gate: \d+ unhandled/);
    expect(r.code).toBe(1);
  });
  it("another unhandled error, alone or beside the tolerated one: exit 1", () => {
    for (const filters of [["good", "other-error"], ["good", "tolerated", "other-error"]]) {
      const r = run(filters);
      expect(r.out).not.toMatch(/gate: \d+ unhandled/);
      expect(r.code).toBe(1);
    }
  });
});

// rw-app-gate-under-load: a commit that waitFor has seen is not the end of what the screen does (its passive effects run after it). test/setup-load-tolerance.ts makes every successful
// wait let React's scheduler run, and test/setup-late-effects.ts (LATE_EFFECTS=<ms>) makes the effects late for certain. Here both run for real on a small React project
// (test/effect-fixtures): the class is red without the wrapper, green with it; and the wrapper hides nothing: an effect that never runs, a wait with its own timeout, and a late
// focus move that must not happen all still fail.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const vitest = resolve(__dirname, "../node_modules/vitest/vitest.mjs");
const project = resolve(__dirname, "effect-fixtures");
const run = (file: string, env: Record<string, string>) => {
  const r = spawnSync(process.execPath, [vitest, "run", file, "--config", "vite.config.mjs"], { cwd: project, encoding: "utf8", timeout: 120000, env: { ...process.env, CI: "1", FOCUS_DELAY: "", GUL_DELAY: "", LATE_EFFECTS: "", NO_EFFECT_FLUSH: "", WAITFOR_MS: "20000", ...env } });
  return { code: r.status, out: ((r.stdout ?? "") + (r.stderr ?? "")).replace(/\x1b\[[0-9;]*m/g, "") };
};

describe("the wait that lets the effects run (setup-load-tolerance.ts) under late effects (setup-late-effects.ts)", () => {
  it("without the wrapper and with the effects late, the read right after the wait is too early: red (this is the class)", () => {
    const r = run("late.case.tsx", { LATE_EFFECTS: "100", NO_EFFECT_FLUSH: "1" });
    expect(r.out).toMatch(/expected 'early' to be 'late'/);
    expect(r.code).toBe(1);
  });
  it("with the wrapper, the same test is green, with the effects late and without", () => {
    expect(run("late.case.tsx", { LATE_EFFECTS: "100" }).code).toBe(0);
    expect(run("late.case.tsx", {}).code).toBe(0);
  });
  it("an effect that never runs still fails with the wrapper", () => {
    const r = run("never.case.tsx", { LATE_EFFECTS: "100" });
    expect(r.out).toMatch(/expected 'early' to be 'late'/);
    expect(r.code).toBe(1);
  });
  it("a wait with its own { timeout } still gives up at it with its own message", () => {
    expect(run("own-timeout.case.tsx", {}).code).toBe(0);
  });
  it("a test's fake timers stop neither the late effects mode nor the wait", () => {
    expect(run("timers.case.tsx", { LATE_EFFECTS: "8" }).code).toBe(0);
    expect(run("timers.case.tsx", {}).code).toBe(0);
  });
  it("a chain of effects has settled after the wait, with the effects late and without", () => {
    expect(run("chain.case.tsx", { LATE_EFFECTS: "20" }).code).toBe(0);
    expect(run("chain.case.tsx", {}).code).toBe(0);
  });
  it("a runaway effect never hangs the run: the wait returns and fails, naming it", () => {
    for (const env of [{}, { LATE_EFFECTS: "8" }] as Record<string, string>[]) {
      const r = run("runaway.case.tsx", env);
      expect(r.code, "the run ended by itself (null = killed after 120 s: it hung)").toBe(1);
      expect(r.out).toMatch(/runaway effect/);
    }
  });
  it("a late focus move that must not happen: hidden without the wrapper (the check ran before the move), caught with it", () => {
    expect(run("badfocus.case.tsx", { LATE_EFFECTS: "100", NO_EFFECT_FLUSH: "1" }).code).toBe(0);
    const r = run("badfocus.case.tsx", { LATE_EFFECTS: "100" });
    expect(r.out).toMatch(/AssertionError/);
    expect(r.code).toBe(1);
  });
});

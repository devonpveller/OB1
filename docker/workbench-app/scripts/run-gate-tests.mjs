// rw-app-gate-under-load: the image gate's test step. It runs the same suite as `npx vitest run` (same config, same reporter, same exit code) and applies
// scripts/gate-judge.mjs to the result: see there for the one tolerated error and why. Extra arguments are file filters, as for `vitest run`.
import { startVitest } from "vitest/node";
import { judge, summary } from "./gate-judge.mjs";

const ctx = await startVitest("test", process.argv.slice(2), { run: true, watch: false });
if (!ctx) process.exit(1);
const expectedFiles = (await ctx.globTestSpecifications(process.argv.slice(2))).length;
const verdict = judge({
  files: ctx.state.getFiles(),
  errors: ctx.state.getUnhandledErrors(),
  failedTests: ctx.state.getCountOfFailedTests(),
  vitestExitCode: process.exitCode ?? 0,
  expectedFiles,
});
if (verdict.note) console.log("\n" + verdict.note + "\n");
if (process.env.GATE_SUMMARY) console.log(summary(ctx.state.getFiles()) + " of " + expectedFiles + " the config selects");
process.exit(verdict.code);

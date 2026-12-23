// judge-table-runner.mjs <path to a mutant-verdict.mjs> - runs the shared table of cases (mutant-judge-cases.json) against that judge and prints the
// number of rows it gets wrong (used by test_judge_mutants.py, which feeds it mechanically mutated copies of the judge).
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const m = await import(pathToFileURL(resolve(process.argv[2])).href);
const cases = JSON.parse(readFileSync(join(here, "mutant-judge-cases.json"), "utf8"));
let wrong = 0;
for (const c of cases.judge) if (m.judge(c.exit, c.timed_out, c.report, c.baseline_ran, c.allow, c.baseline_incomplete ?? 0) !== c.expect) wrong++;
for (const c of cases.baseline) if ((m.baselineProblem(c.exit, c.timed_out, c.report) === null ? "ok" : "refuse") !== c.expect) wrong++;
console.log(wrong);

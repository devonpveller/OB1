// Runs the mutants of r4-home-chat-mutants.json (rwr-r4-home-chat): each edits one file of src/, runs the named tests and must go RED.
//   node e2e/run-r4-home-chat-mutants.mjs [id ...]      from OB1/docker/workbench-app. Exit 1 if any mutant stays green.
// Every file is put back after each mutant and again on exit; each vitest run has a hard time limit (a hang is a failure of the run, never a pass).
// rw-mutant-runner-align: judged by scripts/mutant-verdict.mjs from vitest's json report, after a baseline run of the unmutated tree (the baseline must be green and
// every mutant run must run as many tests as it did): a crash, a suite that did not load, a time-out or a different test count is an error, never a kill.
import { readFileSync, writeFileSync } from "node:fs";
import { judge, baselineProblem, vitestJson, refuseIfNoneSelected, redBaselineNote } from "../scripts/mutant-verdict.mjs";

const cfg = JSON.parse(readFileSync(process.env.MUTANTS || "e2e/r4-home-chat-mutants.json", "utf8"));
const only = process.argv.slice(2);
const originals = new Map();
const restore = () => { for (const [f, t] of originals) writeFileSync(f, t); };
process.on("exit", restore);
process.on("SIGINT", () => { restore(); process.exit(130); });
const tests = cfg.tests.split(/\s+/).filter(Boolean);
const run = () => vitestJson(tests, process.cwd(), 600000, ["--testTimeout", "25000"]);
const chosen = cfg.mutants.filter((m) => !only.length || only.includes(m.id));
refuseIfNoneSelected(chosen.length, "run-r4-home-chat-mutants.mjs");
const base = run();
const problem = baselineProblem(base.exit, base.timedOut, base.report);
if (problem) { console.log(`REFUSED: ${problem}; stop`); console.log(base.text.slice(-2000)); redBaselineNote(process.cwd()); process.exit(2); }
const baselineRan = base.report.ran, baselineInc = base.report.incomplete;
console.log(`baseline: green, ${baselineRan} test(s) ran`);
let alive = 0;
for (const m of chosen) {
  const edits = [{ file: m.file, find: m.find, replace: m.replace }, ...(m.also || [])];
  let bad = false;
  for (const e of edits) {
    if (!originals.has(e.file)) originals.set(e.file, readFileSync(e.file, "utf8"));
    const parts = readFileSync(e.file, "utf8").split(e.find);
    if (parts.length !== 2) { console.log(`ERROR ${m.id}: the find text occurs ${parts.length - 1} times in ${e.file} (must be 1)`); bad = true; break; }
    writeFileSync(e.file, parts[0] + e.replace + parts[1]);
  }
  if (bad) { restore(); alive++; continue; }
  const r = run();
  restore();
  const verdict = judge(r.exit, r.timedOut, r.report, baselineRan, "", baselineInc);
  if (verdict === "error") { console.log(`ERROR ${m.id}: the run broke, hit its time limit, a suite did not load, or its test count differs from the baseline (exit ${r.exit}${r.timedOut ? ", timed out" : ""}); not a kill`); alive++; continue; }
  const red = verdict === "killed";
  console.log(`${red ? "RED  " : "GREEN"} ${m.id}: ${m.why}${red ? " -> " + r.report.failed.slice(0, 2).map((x) => String(x).slice(0, 110)).join(" | ") : " (SURVIVED)"}`);
  if (!red) alive++;
}
restore();
console.log(alive ? `${alive} mutant(s) survived or failed to run` : "all mutants killed");
process.exit(alive ? 1 : 0);

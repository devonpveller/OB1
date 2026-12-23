// mutant-verdict.mjs - the kill rule the node mutant runners share (rw-mutant-runner-align, round 4).
//
// A mutant is judged from the test tool's STRUCTURED result (vitest's json report, deno's junit report, each written to a FILE), never from
// printed text: a suite that did not load prints 'FAIL <file>' with no test run, output can be cut, a test's name can contain 'FAILED'.
//   killed    the run failed, at least one test RAN and failed (named), no suite or test is missing or unfinished, and as many tests ran
//             as on the unmutated tree (the baseline)
//   survived  exit 0, every test ran and passed, as many as on the baseline
//   error     anything else (no readable report, a suite that did not load, a crash, a time-out, fewer or more tests than the baseline,
//             an uncaught module error, a test that never finished, an inconsistent report). Never a kill; the run fails.
// allow = 'hang' | 'uncaught' is accepted only when the RUNNER names the mutant as one that is expected to die that way.
// report = null (no readable report) or { ran, failed: [names], incomplete }.
// The same table of cases (contract-test/mutant-judge-cases.json) is run against the python judge (mutant_verdict.py) and the
// PowerShell judge (mutant-verdict.ps1). Self test: node scripts/mutant-verdict.test.mjs
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function judge(exitCode, timedOut, report, baselineRan = null, allow = "", baselineIncomplete = 0) {
  if (baselineRan !== null && baselineRan !== undefined && baselineRan <= 0) return "error";
  if (timedOut) return allow === "hang" ? "killed" : "error";
  if (!report) return "error";
  const { ran, failed } = report;
  const incomplete = report.incomplete - (baselineIncomplete || 0);  // tests the unmutated tree already skipped are not unfinished
  if (incomplete < 0) return "error";
  const hasBase = baselineRan !== null && baselineRan !== undefined;
  if (exitCode === 0) {
    if (failed.length || incomplete || ran === 0) return "error";
    if (hasBase && ran !== baselineRan) return "error";
    return "survived";
  }
  if (allow === "hang" && incomplete > 0) return "killed";
  if (incomplete > 0) return "error";
  if (hasBase && ran !== baselineRan) return allow === "uncaught" && ran < baselineRan ? "killed" : "error";
  if (allow === "uncaught") return "killed";  // exit non-zero, nothing unfinished, as many tests ran as on the baseline: the run itself died of an uncaught error
  return failed.length ? "killed" : "error";
}

// null when the unmutated tree is green (exit 0, tests ran, none failed, none unfinished); else the reason to refuse to go on
export function baselineProblem(exitCode, timedOut, report) {
  if (timedOut) return "the unmutated tree timed out";
  if (!report) return "the unmutated tree produced no readable test report";
  if (exitCode !== 0) return `the unmutated tree is not green (exit ${exitCode}, ${report.failed.length} failed, ${report.incomplete} skipped or unfinished)`;
  if (report.failed.length) return "the unmutated tree reported failed tests";
  if (report.ran === 0) return "no test ran on the unmutated tree";
  return null;
}

// vitest --reporter=json --outputFile=<path>: a failed test ran and failed; passed ran; a suite that failed with no test did not load
// (incomplete); pending / skipped / todo tests are neither. Missing or unparseable -> null.
export function parseVitestJson(path) {
  let data;
  try { data = JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
  if (!data || !Array.isArray(data.testResults)) return null;
  let ran = 0, incomplete = 0; const failed = [];
  for (const s of data.testResults) {
    const tests = s.assertionResults ?? [];
    if (s.status === "failed" && tests.length === 0) incomplete++;
    for (const t of tests) {
      if (t.status === "failed") { ran++; failed.push(t.fullName || t.title || ""); }
      else if (t.status === "passed") ran++;
    }
  }
  return { ran, failed, incomplete };
}

// deno test --reporter=junit --junit-path=<path>: <testcase> with <failure>/<error> ran and failed; with <skipped/> never finished.
export function parseJunit(path) {
  let xml;
  try { xml = readFileSync(path, "utf8"); } catch { return null; }
  if (!/<testsuites[\s>]/.test(xml)) return null;
  let ran = 0, incomplete = 0; const failed = [];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = /\bname="([^"]*)"/.exec(m[1])?.[1] ?? "";
    const body = m[3] ?? "";
    if (/<(failure|error)\b/.test(body)) { ran++; failed.push(name); }
    else if (/<skipped\b/.test(body)) incomplete++;
    else ran++;
  }
  return { ran, failed, incomplete };
}

// run a command that writes a report file; kill it on timeout. -> { exit, timedOut, report, text }  (text is for people only)
export function runWithReport(cmd, args, { cwd, parse, reportPath, timeoutMs = 600000 }) {
  try { rmSync(reportPath, { force: true }); } catch { /* none */ }
  // no shell: a time-out then kills the tool itself (through a cmd.exe shell on Windows the grandchild would be left running)
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: timeoutMs });
  const text = ((r.stdout ?? "") + (r.stderr ?? "")).replace(/\u001b\[[0-9;]*m/g, "");
  if (r.error && r.error.code === "ETIMEDOUT") return { exit: 124, timedOut: true, report: parse(reportPath), text };
  if (r.error) return { exit: 127, timedOut: false, report: null, text: String(r.error) };
  return { exit: r.status ?? 1, timedOut: false, report: existsSync(reportPath) ? parse(reportPath) : null, text };
}

// vitest run <files> with a json report in a temp file
export function vitestJson(files, cwd, timeoutMs = 600000) {
  const d = mkdtempSync(join(tmpdir(), "mutant-vitest-")); const reportPath = join(d, "report.json");
  const bin = join(cwd, "node_modules", "vitest", "vitest.mjs");
  try { return runWithReport(process.execPath, [bin, "run", ...files, "--reporter=json", `--outputFile=${reportPath}`], { cwd, parse: parseVitestJson, reportPath, timeoutMs }); }
  finally { rmSync(d, { recursive: true, force: true }); }
}

// deno test <args> with a junit report in a temp file
export function denoJunit(args, cwd, timeoutMs = 600000) {
  const d = mkdtempSync(join(tmpdir(), "mutant-junit-")); const reportPath = join(d, "junit.xml");
  try { return runWithReport("deno", ["test", "--reporter=junit", `--junit-path=${reportPath}`, ...args], { cwd, parse: parseJunit, reportPath, timeoutMs }); }
  finally { rmSync(d, { recursive: true, force: true }); }
}

// run the tool a mutant row names ({ tool: 'vitest' | 'deno', args }) -> same shape as above
export function runTool(tool, args, cwd, timeoutMs) {
  return tool === "deno" ? denoJunit(args, cwd, timeoutMs) : vitestJson(args, cwd, timeoutMs);
}

// round 5: an empty mutant list, or a filter that keeps none, judges nothing and must never read as a pass. Call it right after choosing the mutants,
// BEFORE the baseline run. Exits 2 when nothing is selected.
export function refuseIfNoneSelected(count, runner) {
  if (count > 0) return;
  console.log(`REFUSED: no mutant was selected in ${runner} (an empty list, or a filter that keeps none): nothing would be judged, and that is not a pass`);
  process.exit(2);
}
// a hard kill (taskkill /F, power loss) while a source file is mutated in place leaves it mutated; the marker names the file for the next run
const markerPath = (runner) => join(tmpdir(), "mutant-in-progress-" + runner.replace(/[^A-Za-z0-9_.-]/g, "_") + ".txt");
export function markMutation(runner, path) { try { writeFileSync(markerPath(runner), path); } catch { /* none */ } }
export function clearMutation(runner) { try { rmSync(markerPath(runner), { force: true }); } catch { /* none */ } }
export function restoreHint(runner) {
  let path = "";
  try { path = readFileSync(markerPath(runner), "utf8").trim(); } catch { /* none */ }
  if (path) return `A previous run of ${runner} was killed hard while it had changed ${path}: that file is still mutated, which is why the unmutated tree is red. Restore it with:  git checkout -- ${path}   (then run again; the marker ${markerPath(runner)} goes away on a green baseline)`;
  return "If an earlier run of this runner was killed hard it may have left a source file mutated: look at `git status --short` and restore it with `git checkout -- <file>`.";
}

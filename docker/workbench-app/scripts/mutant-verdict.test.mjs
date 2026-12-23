// node mutant-verdict.test.mjs - hermetic (no vitest, no install): the node judge against the SHARED table of cases
// (docker/workbench/contract-test/mutant-judge-cases.json, also run by test_mutant_verdict.py and mutant-verdict.test.ps1), the two
// report parsers on real report shapes, and the runners that use them.
import { judge, baselineProblem, parseVitestJson, parseJunit, vitestJson } from "./mutant-verdict.mjs";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
let bad = 0;
const expect = (ok, m) => { console.log((ok ? "  PASS  " : "  FAIL  ") + m); if (!ok) bad++; };
const here = dirname(fileURLToPath(import.meta.url));
const cases = JSON.parse(readFileSync(join(here, "..", "..", "workbench", "contract-test", "mutant-judge-cases.json"), "utf8"));
for (const c of cases.judge) {
  const got = judge(c.exit, c.timed_out, c.report, c.baseline_ran, c.allow, c.baseline_incomplete);
  expect(got === c.expect, `judge: ${c.name} -> ${c.expect}${got === c.expect ? "" : ` (got ${got})`}`);
}
for (const c of cases.baseline) {
  const got = baselineProblem(c.exit, c.timed_out, c.report) === null ? "ok" : "refuse";
  expect(got === c.expect, `baseline: ${c.name} -> ${c.expect}${got === c.expect ? "" : ` (got ${got})`}`);
}
const d = mkdtempSync(join(tmpdir(), "mv-test-"));
try {
  const JUNIT = '<?xml version="1.0"?><testsuites name="deno test" tests="4"><testsuite name="./a_test.ts">'
    + '<testcase name="good one" classname="./a_test.ts"></testcase>'
    + '<testcase name="bad one" classname="./a_test.ts"><failure message="x">Error: assert</failure></testcase>'
    + '<testcase name="passes but says ... FAILED" classname="./a_test.ts"></testcase>'
    + '<testcase name="hang" classname="./a_test.ts"><skipped/></testcase></testsuite></testsuites>';
  writeFileSync(join(d, "j.xml"), JUNIT);
  expect(JSON.stringify(parseJunit(join(d, "j.xml"))) === JSON.stringify({ ran: 3, failed: ["bad one"], incomplete: 1 }), "junit: a failure is named, a passing test whose NAME says FAILED is not one, a skipped (never finished) test is incomplete");
  writeFileSync(join(d, "esc.xml"), `<?xml version="1.0"?><testsuites><testsuite name="a"><testcase name="ok"></testcase><testcase name="M16"><failure message="x">\u001b[31mAssertionError\u001b[0m</failure></testcase></testsuite></testsuites>`);
  expect(JSON.stringify(parseJunit(join(d, "esc.xml"))) === JSON.stringify({ ran: 2, failed: ["M16"], incomplete: 0 }), "junit: a failure message with deno's colour codes (an ESC character) still parses");
  writeFileSync(join(d, "e.xml"), "");
  expect(parseJunit(join(d, "e.xml")) === null && parseJunit(join(d, "none.xml")) === null, "junit: an empty or missing report is null, not an empty run");
  const VITEST = JSON.stringify({ numTotalTests: 3, testResults: [
    { name: "a.test.tsx", status: "failed", assertionResults: [{ fullName: "case ok", status: "passed" }, { fullName: "case bad", status: "failed" }, { fullName: "later", status: "pending" }] },
    { name: "b.test.tsx", status: "failed", message: "Transform failed: Unexpected token", assertionResults: [] }] });
  writeFileSync(join(d, "v.json"), VITEST);
  expect(JSON.stringify(parseVitestJson(join(d, "v.json"))) === JSON.stringify({ ran: 2, failed: ["case bad"], incomplete: 1 }), "vitest json: a failed test is named, a pending test did not run, a suite that failed with no test did not load (the syntax-error case: 'FAIL <file>' is not a test)");
  writeFileSync(join(d, "bad.json"), "{not json"); writeFileSync(join(d, "empty.json"), "{}");
  expect(parseVitestJson(join(d, "bad.json")) === null && parseVitestJson(join(d, "empty.json")) === null && parseVitestJson(join(d, "none.json")) === null, "vitest json: unreadable, shapeless or missing report is null");
} finally { rmSync(d, { recursive: true, force: true }); }
// a REAL vitest run (only where `npm ci` was done): a green suite, a suite with a failing test, and a suite that does not load (syntax error). The
// 'FAIL <file>' line that vitest prints for the unloadable suite is what used to be counted as a named failing test.
const appDir = join(here, "..");
if (existsSync(join(appDir, "node_modules", "vitest", "vitest.mjs"))) {
  const sd = join(appDir, "test", `mv-scratch-${process.pid}`);
  mkdirSync(sd, { recursive: true });
  try {
    writeFileSync(join(sd, "ok.test.ts"), `import { test, expect } from "vitest";
test("good one", () => expect(1).toBe(1));
test("passes but says ... FAILED", () => expect(1).toBe(1));
`);
    const rel = (f) => `test/mv-scratch-${process.pid}/${f}`;
    const green = vitestJson([rel("ok.test.ts")], appDir, 120000);
    expect(baselineProblem(green.exit, green.timedOut, green.report) === null && green.report.ran === 2, "real vitest run: a green suite is a green baseline with 2 tests (a name with FAILED is no failure)");
    writeFileSync(join(sd, "bad.test.ts"), `import { test, expect } from "vitest";
test("bad one", () => expect(1).toBe(2));
`);
    const red = vitestJson([rel("ok.test.ts"), rel("bad.test.ts")], appDir, 120000);
    expect(judge(red.exit, red.timedOut, red.report, 3) === "killed" && red.report.failed.length === 1, "real vitest run: a test that ran and failed is KILLED, named");
    writeFileSync(join(sd, "bad.test.ts"), `import { test } from "vitest";
const x = ;;; +*
test("never loads", () => {});
`);
    const syn = vitestJson([rel("ok.test.ts"), rel("bad.test.ts")], appDir, 120000);
    expect(syn.report.incomplete === 1 && syn.report.failed.length === 0 && judge(syn.exit, syn.timedOut, syn.report, 3) === "error", "real vitest run: a suite that does not load (syntax error; the default reporter prints 'FAIL <file>' for it) has no test that ran: MUTANT ERROR, never a kill (defect 1)");
  } finally { rmSync(sd, { recursive: true, force: true }); }
} else { console.log("  SKIP  real vitest run (no node_modules in docker/workbench-app: run npm ci)"); }
for (const f of ["about-mutants.mjs", "podcasts-mutants.mjs", "attention-mutants.mjs"]) {
  const s = readFileSync(join(here, f), "utf8");
  expect(s.includes('from "./mutant-verdict.mjs"') && s.includes("baselineProblem(") && s.includes("judge(r.exit") && !s.includes("namedFailure") && !s.includes("--bail"), `${f} runs the unmutated tree first and judges from the structured report`);
}
if (bad) { console.log(`${bad} check(s) FAILED`); process.exit(1); }
console.log("all checks passed");

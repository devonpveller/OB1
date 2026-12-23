#!/usr/bin/env python3
"""rw-mutant-runner-align round 4: the python judge (mutant_verdict.py) against the SHARED table of cases (mutant-judge-cases.json, also run
by mutant-verdict.test.mjs and mutant-verdict.test.ps1), the two report parsers on real report shapes, and the runners that use them.
  python -I test_mutant_verdict.py    (no deno run, no docker)"""
import importlib.util, json, os, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(here, "mutant_verdict.py"))
mv = importlib.util.module_from_spec(spec); spec.loader.exec_module(mv)
bad = 0

def expect(ok, msg):
    global bad
    print(("  PASS  " if ok else "  FAIL  ") + msg)
    if not ok:
        bad += 1

cases = json.load(open(os.path.join(here, "mutant-judge-cases.json"), encoding="utf-8"))
for c in cases["judge"]:
    got = mv.judge(c["exit"], c["timed_out"], c["report"], c["baseline_ran"], c["allow"], c.get("baseline_incomplete", 0))
    expect(got == c["expect"], f"judge: {c['name']} -> {c['expect']}" + ("" if got == c["expect"] else f" (got {got})"))
for c in cases["baseline"]:
    prob = mv.baseline_problem(c["exit"], c["timed_out"], c["report"])
    got = "ok" if prob is None else "refuse"
    expect(got == c["expect"], f"baseline: {c['name']} -> {c['expect']}" + ("" if got == c["expect"] else f" (got {got}: {prob})"))

def tmp(text, suffix):
    fd, p = tempfile.mkstemp(suffix=suffix); os.close(fd)
    open(p, "w", encoding="utf-8").write(text)
    return p

# real shapes: deno junit (a failure with a name that says FAILED, a test that never finished) and vitest json (a suite that did not load)
JUNIT = ('<?xml version="1.0"?><testsuites name="deno test" tests="4"><testsuite name="./a_test.ts">'
         '<testcase name="good one" classname="./a_test.ts"></testcase>'
         '<testcase name="bad one" classname="./a_test.ts"><failure message="x">Error: assert</failure></testcase>'
         '<testcase name="passes but says ... FAILED" classname="./a_test.ts"></testcase>'
         '<testcase name="hang" classname="./a_test.ts"><skipped/></testcase></testsuite></testsuites>')
r = mv.parse_junit(tmp(JUNIT, ".xml"))
expect(r == {"ran": 3, "failed": ["bad one"], "incomplete": 1}, f"junit: a failure is named, a passing test whose NAME says FAILED is not a failure, a skipped (never finished) test is incomplete: {r}")
JUNIT_ESC = ("<?xml version=" + chr(34) + "1.0" + chr(34) + "?><testsuites><testsuite name=" + chr(34) + "a" + chr(34) + "><testcase name=" + chr(34) + "ok" + chr(34) + "></testcase>"
             "<testcase name=" + chr(34) + "M16" + chr(34) + "><failure message=" + chr(34) + "x" + chr(34) + ">" + chr(27) + "[31mAssertionError" + chr(27) + "[0m: boom</failure></testcase></testsuite></testsuites>")
r = mv.parse_junit(tmp(JUNIT_ESC, ".xml"))
expect(r == {"ran": 2, "failed": ["M16"], "incomplete": 0}, f"junit: a failure message that carries deno's colour codes (a real ESC character) still parses: {r}")
expect(mv.parse_junit(tmp("", ".xml")) is None and mv.parse_junit(os.path.join(here, "no-such-report.xml")) is None, "junit: an empty or missing report is None, not an empty run")
VITEST = json.dumps({"numTotalTests": 3, "testResults": [
    {"name": "a.test.tsx", "status": "failed", "assertionResults": [{"fullName": "case ok", "status": "passed"}, {"fullName": "case bad", "status": "failed"}, {"fullName": "later", "status": "pending"}]},
    {"name": "b.test.tsx", "status": "failed", "message": "Transform failed: Unexpected token", "assertionResults": []}]})
r = mv.parse_vitest_json(tmp(VITEST, ".json"))
expect(r == {"ran": 2, "failed": ["case bad"], "incomplete": 1}, f"vitest json: a failed test is named, a pending test is not run, a suite that failed with no test did not load: {r}")
expect(mv.parse_vitest_json(tmp("{not json", ".json")) is None and mv.parse_vitest_json(tmp("{}", ".json")) is None, "vitest json: unreadable or shapeless report is None")
# the whole chain on a real deno run is covered by the runners' own smoke runs; here the helpers refuse a missing tool
code, to, rep, text = mv.run_with_report(["no-such-tool-xyz"], here, mv.parse_junit, os.path.join(here, "none.xml"), 5)
expect(code == 127 and rep is None and not to, "a missing tool is exit 127 with no report (an error), not a traceback")
for runner in ("run-outcome-mutants.py", "run-pod-script-mutants.py", "run-pod-pins-mutants.py", "run-pod-about-api-mutants.py"):
    src = open(os.path.join(here, runner), encoding="utf-8").read()
    expect("mutant_verdict.judge(" in src and "mutant_verdict.baseline_problem(" in src and "mutant_verdict.deno_junit(" in src, f"{runner} runs the unmutated tree first and judges from the junit report")
if bad:
    print(f"{bad} check(s) FAILED"); sys.exit(1)
print("all checks passed")

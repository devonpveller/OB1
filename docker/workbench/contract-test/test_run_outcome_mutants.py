#!/usr/bin/env python3
"""rw-mutant-runner-align: run-outcome-mutants.py judges a mutant like mutant-verdict.ps1 does.
killed = non-zero exit AND at least one test reported "... FAILED"; survived = exit 0; error = non-zero with no failing test
(the run broke: a parse error, a missing import, a crash) - never a kill, the run fails and the raw output is kept.

  python test_run_outcome_mutants.py [path to a run-outcome-mutants.py to judge instead]   (needs deno; no docker, no database)

Hermetic: a scratch workbench (src/outcome/ok_test.ts plus one target file) and its own outcome-mutants.json; the runner under test
is copied into <scratch>/contract-test, so it mutates only the scratch. Pass the BASE copy of the runner to see this go red."""
import json, os, re, shutil, subprocess, sys, tempfile

here = os.path.dirname(os.path.abspath(__file__))
runner_src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, "run-outcome-mutants.py")
bad = 0

def expect(ok, msg):
    global bad
    print(("  PASS  " if ok else "  FAIL  ") + msg)
    if not ok:
        bad += 1

TARGET = 'export const answer = () => 42;\n'
TEST = ('import { answer } from "../target.ts";\n'
        'Deno.test("answer is 42", () => { if (answer() !== 42) throw new Error("not 42"); });\n')
MUTANTS = [
    {"name": "m-killed", "file": "src/target.ts", "from": "42;", "to": "41;"},
    {"name": "m-survived", "file": "src/target.ts", "from": "answer = () =>", "to": "answer = (): number =>"},
    {"name": "m-crash", "file": "src/target.ts", "from": "42;", "to": "42 +* ;"},
]

def run(args, mutants, path_without_deno=False, extra_tests=None):
    root = tempfile.mkdtemp(prefix="rwma-")
    try:
        ct = os.path.join(root, "contract-test")
        os.makedirs(ct)
        os.makedirs(os.path.join(root, "src", "outcome"))
        shutil.copy(runner_src, os.path.join(ct, "run-outcome-mutants.py"))
        shutil.copy(os.path.join(here, "mutant_verdict.py"), ct)
        json.dump(mutants, open(os.path.join(ct, "outcome-mutants.json"), "w", encoding="utf-8"))
        open(os.path.join(root, "src", "target.ts"), "w", encoding="utf-8", newline="").write(TARGET)
        open(os.path.join(root, "src", "outcome", "ok_test.ts"), "w", encoding="utf-8", newline="").write(TEST)
        for name, text in (extra_tests or {}).items():
            open(os.path.join(root, "src", "outcome", name), "w", encoding="utf-8", newline="").write(text)
        env = dict(os.environ)
        if path_without_deno:  # the interpreter is called by full path, so an empty PATH hides only deno
            env["PATH"] = os.path.join(root, "empty-path")
        r = subprocess.run([sys.executable, os.path.join(ct, "run-outcome-mutants.py")] + args, capture_output=True, text=True, timeout=300, env=env)
        restored = open(os.path.join(root, "src", "target.ts"), encoding="utf-8", newline="").read() == TARGET
        return r.returncode, r.stdout + r.stderr, restored
    finally:
        shutil.rmtree(root, ignore_errors=True)

rc, out, restored = run(["m-killed"], MUTANTS)
expect(rc == 0 and "m-killed: KILLED" in out, "a mutant that fails a named test is KILLED and the run passes")
expect(restored, "the mutated file is restored")
rc, out, _ = run(["m-survived"], MUTANTS)
expect(rc != 0 and "m-survived: SURVIVED" in out, "a mutant no test catches SURVIVED and fails the run")
rc, out, restored = run(["m-crash"], MUTANTS)
expect(rc != 0 and "m-crash: KILLED" not in out, "a mutant whose run crashes with no failing test is NOT counted killed, and the run fails")
expect("MUTANT ERROR" in out and "m-crash" in out, "it is reported as MUTANT ERROR, named")
expect(re.search(r"raw output kept: \S+", out) is not None, "the raw output is kept (its path is printed)")
expect(restored, "the file is restored after a crash run")
rc, out, _ = run(["no-such-mutant"], MUTANTS)
expect(rc != 0 and "no mutant" in out.lower(), "a name that matches no mutant fails loudly instead of 'all killed'")
rc, out, _ = run(["m-killed", "no-such-mutant"], MUTANTS)
expect(rc == 1 and "no mutant named: no-such-mutant" in out and "KILLED" not in out, "a known name beside an unknown one exits 1, names the unknown one and runs nothing (the guard, not the 'nothing judged' check)")
rc, out, restored = run(["m-killed"], MUTANTS, path_without_deno=True)
expect(rc != 0 and "REFUSED" in out and "no readable test report" in out and "Traceback" not in out and "all killed" not in out, "a missing tool (no deno on PATH) is a labelled REFUSED (the baseline cannot run), not a traceback and not 'all killed'")
expect(restored, "the file is restored when the tool is missing")
rc, out, _ = run([], MUTANTS)
expect(rc != 0 and "m-killed: KILLED" in out and "MUTANT ERROR" in out and "SURVIVED" in out, "a full run reports all three kinds and fails")
# round 4: judged from deno's junit report; the unmutated tree runs first
MUTANTS_X = MUTANTS + [
    {"name": "m-hang", "file": "src/target.ts", "from": "export const answer", "to": "await new Promise(() => {}); export const answer"},
    {"name": "m-surv-named", "file": "src/target.ts", "from": "answer = () =>", "to": "answer = (): number =>"},
]
rc, out, restored = run(["m-killed"], MUTANTS_X, extra_tests={"red_test.ts": 'Deno.test("always red", () => { throw new Error("red"); });' + chr(10)})
expect(rc == 2 and "REFUSED" in out and "not green" in out and "KILLED" not in out and "all killed" not in out, "a RED baseline is refused (exit 2): no mutant is judged, so nothing can read 'killed' because a test was red already")
rc, out, restored = run(["m-surv"], [{"name": "m-surv", "file": "src/target.ts", "from": "answer = () =>", "to": "answer = (): number =>"}], extra_tests={"red_test.ts": 'Deno.test("always red", () => { throw new Error("red"); });' + chr(10)})
expect(rc != 0 and "m-surv: KILLED" not in out and "all killed" not in out, "with a red test beside it, a mutant no test catches is NOT 'killed' (the red test used to make every mutant look killed)")
rc, out, restored = run(["m-hang"], MUTANTS_X)
expect(rc != 0 and "m-hang: KILLED" not in out and "MUTANT ERROR" in out, "a mutant that makes a test hang (deno ends 'Promise resolution is still pending') is a MUTANT ERROR, not a kill")
expect(restored, "the file is restored after the hang")
rc, out, restored = run(["m-surv-named"], MUTANTS_X, extra_tests={"name_test.ts": 'Deno.test("passes although its name says ... FAILED", () => {});' + chr(10)})
expect(rc != 0 and "m-surv-named: SURVIVED" in out and "KILLED" not in out, "a test with 'FAILED' in its NAME that passes is not a failure (text is not read)")
rc, out, restored = run(["m-killed"], MUTANTS_X, extra_tests={"empty_test.ts": ""})
expect(rc == 0 and "m-killed: KILLED" in out, "the baseline test count is read from the report (an empty extra test file changes nothing)")
# round 5: a hard kill leaves the source mutated and a marker behind; the next run refuses (red baseline) and says which file and how to restore it
import tempfile as _tf
_marker = os.path.join(_tf.gettempdir(), "mutant-in-progress-run-outcome-mutants.py.txt")
open(_marker, "w", encoding="utf-8").write("C:/repo/docker/workbench/src/outcome/x.ts")
rc, out, restored = run(["m-killed"], MUTANTS_X, extra_tests={"red_test.ts": 'Deno.test("always red", () => { throw new Error("red"); });' + chr(10)})
rc2, out2, _ = run(["m-killed"], MUTANTS_X, extra_tests={"red_test.ts": ""})
expect(rc == 2 and "killed hard" in out and "git checkout -- C:/repo/docker/workbench/src/outcome/x.ts" in out, "after a hard kill, the refusal names the file the dead run left mutated and the command to restore it")
expect(rc2 == 0 and not os.path.exists(_marker), "a green baseline clears the stale marker, and the run goes on")
if os.path.exists(_marker):
    os.remove(_marker)
# an empty mutant list is refused before anything runs
rc, out, _ = run([], [])
expect(rc == 2 and "no mutant was selected" in out and "all killed" not in out, "an EMPTY mutant list is refused (exit 2), never 'all killed'")
if bad:
    print(f"{bad} check(s) FAILED"); sys.exit(1)
print("all checks passed")

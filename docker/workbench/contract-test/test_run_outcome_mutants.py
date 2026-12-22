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

def run(args, mutants, path_without_deno=False):
    root = tempfile.mkdtemp(prefix="rwma-")
    try:
        ct = os.path.join(root, "contract-test")
        os.makedirs(ct)
        os.makedirs(os.path.join(root, "src", "outcome"))
        shutil.copy(runner_src, os.path.join(ct, "run-outcome-mutants.py"))
        json.dump(mutants, open(os.path.join(ct, "outcome-mutants.json"), "w", encoding="utf-8"))
        open(os.path.join(root, "src", "target.ts"), "w", encoding="utf-8", newline="").write(TARGET)
        open(os.path.join(root, "src", "outcome", "ok_test.ts"), "w", encoding="utf-8", newline="").write(TEST)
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
expect(rc != 0 and "MUTANT ERROR" in out and "m-killed" in out and "Traceback" not in out and "problem(s)" in out, "a missing tool (no deno on PATH) is a labelled MUTANT ERROR with the summary, not a traceback")
expect(restored, "the file is restored when the tool is missing")
rc, out, _ = run([], MUTANTS)
expect(rc != 0 and "m-killed: KILLED" in out and "MUTANT ERROR" in out and "SURVIVED" in out, "a full run reports all three kinds and fails")
if bad:
    print(f"{bad} check(s) FAILED"); sys.exit(1)
print("all checks passed")

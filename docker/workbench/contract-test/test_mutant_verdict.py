#!/usr/bin/env python3
"""rw-mutant-runner-align: the shared python kill rule (mutant_verdict.judge) and the three pod runners that use it.
  python -I test_mutant_verdict.py    (no deno, no docker)"""
import importlib.util, os, re, sys
here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(here, "mutant_verdict.py"))
mv = importlib.util.module_from_spec(spec); spec.loader.exec_module(mv)
bad = 0

def expect(ok, msg):
    global bad
    print(("  PASS  " if ok else "  FAIL  ") + msg)
    if not ok:
        bad += 1

expect(mv.judge(1, True, ["U5"]) == "killed", "non-zero exit with a named failing test is killed")
expect(mv.judge(1, True, []) == "error", "non-zero exit with NO failing test (a crash) is an error, never a kill")
expect(mv.judge(1, False, ["U5"]) == "error", "a type error (does not compile) is an error even if tests are named")
expect(mv.judge(0, True, []) == "survived", "exit 0, nothing failed: survived")
expect(mv.judge(0, True, ["U5"]) == "survived", "exit 0 is never a kill")
expect(mv.judge(124, True, []) == "error", "a timeout (124) with nothing named is an error")
for r in ("run-pod-script-mutants.py", "run-pod-pins-mutants.py", "run-pod-about-api-mutants.py"):
    src = open(os.path.join(here, r), encoding="utf-8").read()
    expect("mutant_verdict.judge(code, compiled, failed) == \"killed\"" in src and "if code != 0 and compiled" not in src, f"{r} judges a kill with mutant_verdict.judge")
if bad:
    print(f"{bad} check(s) FAILED"); sys.exit(1)
print("all checks passed")

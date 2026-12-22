#!/usr/bin/env python3
"""rwr-import-joinup: apply each mutant in e2e/joinup-mutants.json, run vitest on test/imports-joinup.test.tsx, require a FAILED run, restore the file.
Usage (from workbench-app): python scripts/run-joinup-mutants.py [name ...]"""
import json, os, subprocess, sys, shutil

def judge(rc, named):
    """rw-mutant-runner-align: killed = the run failed AND a named failing test; a failed run with none is an error; exit 0 survived."""
    return "survived" if rc == 0 else ("killed" if named else "error")

def self_test():
    cases = [(1, ["x"], "killed"), (1, [], "error"), (0, [], "survived"), (0, ["x"], "survived"), (124, [], "error")]
    badc = [c for c in cases if judge(c[0], c[1]) != c[2]]
    for c in cases: print("  PASS " if c not in badc else "  FAIL ", f"judge(rc={c[0]}, named={c[1]}) -> {c[2]}")
    print("all checks passed" if not badc else f"{len(badc)} check(s) FAILED"); sys.exit(1 if badc else 0)
if "--self-test" in sys.argv: self_test()
app = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
muts = json.load(open(os.path.join(app, "e2e", "joinup-mutants.json"), encoding="utf-8"))
want = set(sys.argv[1:]); bad = 0
npx = shutil.which("npx") or "npx"
for m in muts:
    if want and m["name"] not in want: continue
    p = os.path.join(app, m["file"])
    orig = open(p, encoding="utf-8", newline="").read(); norm = orig.replace("\r\n", "\n")
    if m["from"] not in norm:
        print(f"{m['name']}: DOES NOT APPLY"); bad += 1; continue
    open(p, "w", encoding="utf-8", newline="").write(norm.replace(m["from"], m["to"], 1))
    try:
        r = subprocess.run([npx, "vitest", "run", "test/imports-joinup.test.tsx"], cwd=app, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
        fails = [l.strip() for l in (r.stdout + r.stderr).splitlines() if "FAIL" in l or "\u00d7" in l][:2]
        verdict = judge(r.returncode, fails)  # rw-mutant-runner-align: a named failing test, not a crash alone
        killed = verdict == "killed"
        if verdict == "error":
            print(f"{m['name']}: MUTANT ERROR (exit {r.returncode}, no failing test): not a kill"); bad += 1; continue
    finally:
        open(p, "w", encoding="utf-8", newline="").write(orig)
    print(f"{m['name']}: {'KILLED' if killed else 'SURVIVED'}  {fails[0][:110] if killed and fails else ''}")
    if not killed: bad += 1
print("all killed" if not bad else f"{bad} problem(s)")
sys.exit(1 if bad else 0)

#!/usr/bin/env python3
"""rwr-import-joinup: apply each mutant in e2e/joinup-mutants.json, run vitest on test/imports-joinup.test.tsx, require a FAILED run, restore the file.
Usage (from workbench-app): python scripts/run-joinup-mutants.py [name ...]
rw-imports-any-place: the same for another list: --list=e2e/any-place-mutants.json --test=test/imports-any-place.test.tsx [--test=...]"""
import importlib.util, json, os, shutil, sys
app = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# rw-mutant-runner-align: judged from vitest's JSON REPORT (a file), by the shared judge (docker/workbench/contract-test/mutant_verdict.py).
# A mutant that breaks the transform makes vitest print 'FAIL <file>' for a suite that never loaded: that is no test and no kill.
_ct = os.path.normpath(os.path.join(app, "..", "workbench", "contract-test"))
_spec = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(_ct, "mutant_verdict.py"))
mutant_verdict = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(mutant_verdict)

def self_test():
    """the shared table of cases (mutant-judge-cases.json) against this judge"""
    cases = json.load(open(os.path.join(_ct, "mutant-judge-cases.json"), encoding="utf-8"))
    badc = [c["name"] for c in cases["judge"] if mutant_verdict.judge(c["exit"], c["timed_out"], c["report"], c["baseline_ran"], c["allow"], c.get("baseline_incomplete", 0)) != c["expect"]]
    badc += [c["name"] for c in cases["baseline"] if ("ok" if mutant_verdict.baseline_problem(c["exit"], c["timed_out"], c["report"]) is None else "refuse") != c["expect"]]
    for n in badc: print("  FAIL ", n)
    print("all checks passed" if not badc else f"{len(badc)} check(s) FAILED"); sys.exit(1 if badc else 0)
if "--self-test" in sys.argv: self_test()
def _opt(name): return [a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith(f"--{name}=")]
muts = mutant_verdict.read_mutant_list(os.path.join(app, *(_opt("list") or ["e2e/joinup-mutants.json"])[0].split("/")), "run-joinup-mutants.py", change_keys=("from",))  # read AND checked (exit 2)
want = set(a for a in sys.argv[1:] if not a.startswith("--")); bad = 0
selected = [m for m in muts if not want or m["name"] in want]
_none = mutant_verdict.refuse_if_none_selected(len(selected), "run-joinup-mutants.py")
if _none: sys.exit(_none)
VITEST = [os.path.join(app, "node_modules", "vitest", "vitest.mjs")]
NODE = [shutil.which("node") or "node"]
FILES = _opt("test") or ["test/imports-joinup.test.tsx"]
code0, to0, rep0, text0 = mutant_verdict.vitest_json(NODE + VITEST, FILES, app)
problem = mutant_verdict.baseline_problem(code0, to0, rep0)
if problem:
    print(f"REFUSED: {problem}; no mutant can be judged"); print(chr(10).join(text0.splitlines()[-15:])); mutant_verdict.red_baseline_note(app); sys.exit(2)
baseline = rep0["ran"]; baseline_inc = rep0["incomplete"]
print(f"baseline: green, {baseline} test(s) ran")
for m in selected:
    p = os.path.join(app, m["file"])
    orig = open(p, encoding="utf-8", newline="").read(); norm = orig.replace(chr(13) + chr(10), chr(10))
    if m["from"] not in norm:
        print(f"{m['name']}: DOES NOT APPLY"); bad += 1; continue
    open(p, "w", encoding="utf-8", newline="").write(norm.replace(m["from"], m["to"], 1))
    try:
        code, timed_out, report, text = mutant_verdict.vitest_json(NODE + VITEST, FILES, app)
    finally:
        open(p, "w", encoding="utf-8", newline="").write(orig)
    verdict = mutant_verdict.judge(code, timed_out, report, baseline, "", baseline_inc)
    if verdict == "error":
        print(f"{m['name']}: MUTANT ERROR (exit {code}, {'no report' if report is None else report}): not a kill"); bad += 1; continue
    killed = verdict == "killed"
    print(f"{m['name']}: {'KILLED' if killed else 'SURVIVED'}  {report['failed'][0][:110] if killed else ''}")
    if not killed: bad += 1
print("all killed" if not bad else f"{bad} problem(s)")
sys.exit(1 if bad else 0)

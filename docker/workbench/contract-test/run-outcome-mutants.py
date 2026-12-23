#!/usr/bin/env python3
"""rwr-import-joinup: apply each mutant in outcome-mutants.json to one source file, run `deno test -A --no-check src/outcome/`,
and judge the run; restore the file. Usage: python run-outcome-mutants.py [name ...]  (from anywhere).

The verdict is judged from deno's JUNIT REPORT (a file), not from printed text (rw-mutant-runner-align): mutant_verdict.py,
the same table of cases as the node and PowerShell judges.
  baseline      the UNMUTATED tree runs first; if it is not green, or no test ran, the run is refused (exit 2)
  KILLED        the run failed AND at least one test ran and failed (named), AND as many tests ran as on the baseline
  SURVIVED      exit 0, every test ran and passed, as many as on the baseline: the mutant is not caught
  MUTANT ERROR  anything else (no readable report, a suite that did not load, a crash, a timeout, fewer tests than the baseline, a test
                that never finished): it proves nothing about the mutant, so it is never a kill. The text output is kept in a temp file
                (path printed, last 30 lines) and the run fails.
A name on the command line that matches no mutant fails the run (it used to end 'all killed' having judged nothing)."""
import importlib.util, json, os, subprocess, sys, tempfile
ct = os.path.dirname(os.path.abspath(__file__))
wb = os.path.dirname(ct)
_spec = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(ct, "mutant_verdict.py"))
mutant_verdict = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(mutant_verdict)
DENO_ARGS = ["-A", "--no-check", "src/outcome/"]
# mutants the runner NAMES as ones that are expected to die by hanging / by an uncaught module error (none today)
EXPECT_HANG = set()
EXPECT_UNCAUGHT = set()

def main():
    muts = json.load(open(os.path.join(ct, "outcome-mutants.json"), encoding="utf-8"))
    want = set(sys.argv[1:])
    unknown = sorted(want - {m["name"] for m in muts})
    if unknown:
        print(f"no mutant named: {', '.join(unknown)}"); return 1
    selected = [m for m in muts if (not want or m["name"] in want) and not (m.get("lab") and not want)]  # lab-flagged rows need the real database
    rc_none = mutant_verdict.refuse_if_none_selected(len(selected), "run-outcome-mutants.py")
    if rc_none:
        return rc_none
    code0, to0, rep0, text0 = mutant_verdict.deno_junit(DENO_ARGS, wb)
    problem = mutant_verdict.baseline_problem(code0, to0, rep0)
    if problem:
        print(f"REFUSED: {problem}; no mutant can be judged"); print(chr(10).join(text0.splitlines()[-15:])); print(mutant_verdict.restore_hint("run-outcome-mutants.py")); return 2
    mutant_verdict.clear_mutation("run-outcome-mutants.py")
    baseline = rep0["ran"]; baseline_inc = rep0["incomplete"]
    print(f"baseline: green, {baseline} test(s) ran")
    bad = judged = 0
    for m in selected:
        p = os.path.join(wb, m["file"])
        orig = open(p, encoding="utf-8", newline="").read()
        norm = orig.replace("\r\n", "\n")
        if m["from"] not in norm:
            print(f"{m['name']}: DOES NOT APPLY"); bad += 1; continue
        mutant_verdict.mark_mutation("run-outcome-mutants.py", os.path.abspath(p))
        open(p, "w", encoding="utf-8", newline="").write(norm.replace(m["from"], m["to"], 1))
        try:
            code, timed_out, report, out = mutant_verdict.deno_junit(DENO_ARGS, wb)
        finally:
            open(p, "w", encoding="utf-8", newline="").write(orig)
            mutant_verdict.clear_mutation("run-outcome-mutants.py")
        judged += 1
        allow = "hang" if m["name"] in EXPECT_HANG else ("uncaught" if m["name"] in EXPECT_UNCAUGHT else "")
        kind = mutant_verdict.judge(code, timed_out, report, baseline, allow, baseline_inc)
        failed = report["failed"] if report else []
        if kind == "killed":
            print(f"{m['name']}: KILLED ({len(failed)} test(s) went red)")
            continue
        bad += 1
        if kind == "survived":
            print(f"{m['name']}: SURVIVED")
            continue
        fd, raw = tempfile.mkstemp(prefix=f"outcome-mutant-{m['name']}-", suffix=".log")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(out)
        print(f"{m['name']}: MUTANT ERROR (exit {code}, report {'read: ' + str(report) if report else 'missing'}): the run broke, this is not a kill")
        print(f"  raw output kept: {raw}; the last 30 lines:")
        for ln in out.splitlines()[-30:]:
            print(f"    | {ln}")
    if not judged and not bad:
        print("no mutant was judged"); return 1
    print("all killed" if not bad else f"{bad} problem(s)")
    return 1 if bad else 0

if __name__ == "__main__":
    sys.exit(main())

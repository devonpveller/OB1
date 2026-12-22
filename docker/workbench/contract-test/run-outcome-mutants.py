#!/usr/bin/env python3
"""rwr-import-joinup: apply each mutant in outcome-mutants.json to one source file, run `deno test -A --no-check src/outcome/`,
and judge the run; restore the file. Usage: python run-outcome-mutants.py [name ...]  (from anywhere).

The verdict is mutant-verdict.ps1's (rw-mutant-runner-align), so no runner counts a crash as a kill:
  KILLED        exit non-zero AND at least one test reported "... FAILED" (the tests named are printed)
  SURVIVED      exit 0 and no failing test: the mutant is not caught
  MUTANT ERROR  anything else (non-zero with no failing test: a parse error, a missing import, a crash, a timeout; or exit 0
                with a FAILED line): it proves nothing about the mutant, so it is never a kill. The raw output is kept in a
                temp file (path printed, last 30 lines shown) and the run fails.
A name on the command line that matches no mutant fails the run (it used to end 'all killed' having judged nothing)."""
import json, os, re, subprocess, sys, tempfile
ct = os.path.dirname(os.path.abspath(__file__))
wb = os.path.dirname(ct)

def verdict(rc, out):
    """(kind, failed test names, output without colour codes) - kind is killed / survived / error."""
    clean = re.sub(r"\x1b\[[0-9;]*m", "", out or "")
    failed = [re.sub(r" \.\.\. FAILED.*$", "", ln).strip() for ln in clean.splitlines() if re.search(r"\.\.\. FAILED", ln)]
    if rc != 0 and failed:
        return "killed", failed, clean
    if rc == 0 and not failed:
        return "survived", failed, clean
    return "error", failed, clean

def main():
    muts = json.load(open(os.path.join(ct, "outcome-mutants.json"), encoding="utf-8"))
    want = set(sys.argv[1:])
    unknown = sorted(want - {m["name"] for m in muts})
    if unknown:
        print(f"no mutant named: {', '.join(unknown)}"); return 1
    bad = judged = 0
    for m in muts:
        if want and m["name"] not in want:
            continue
        if m.get("lab") and not want:
            continue  # needs the real database: contract-test/run-import-outcome-tests.ps1 -Mutant <name>
        p = os.path.join(wb, m["file"])
        orig = open(p, encoding="utf-8", newline="").read()
        norm = orig.replace("\r\n", "\n")
        if m["from"] not in norm:
            print(f"{m['name']}: DOES NOT APPLY"); bad += 1; continue
        open(p, "w", encoding="utf-8", newline="").write(norm.replace(m["from"], m["to"], 1))
        try:
            try:
                r = subprocess.run(["deno", "test", "-A", "--no-check", "src/outcome/"], cwd=wb, capture_output=True, text=True, timeout=600)
                rc, out = r.returncode, r.stdout + r.stderr
            except subprocess.TimeoutExpired as e:
                rc, out = 124, f"timed out after 600 s\n{e.stdout or ''}{e.stderr or ''}"
            except OSError as e:  # deno missing or not runnable: a labelled error, not a traceback that loses the summary
                rc, out = 127, f"could not run deno: {e}"
        finally:
            open(p, "w", encoding="utf-8", newline="").write(orig)
        judged += 1
        kind, failed, clean = verdict(rc, out)
        if kind == "killed":
            print(f"{m['name']}: KILLED ({len(failed)} test(s) went red)")
            continue
        bad += 1
        if kind == "survived":
            print(f"{m['name']}: SURVIVED")
            continue
        fd, raw = tempfile.mkstemp(prefix=f"outcome-mutant-{m['name']}-", suffix=".log")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(clean)
        print(f"{m['name']}: MUTANT ERROR (exit {rc}, {len(failed)} failing test(s)): the run broke, this is not a kill")
        print(f"  raw output kept: {raw}; the last 30 lines:")
        for ln in clean.splitlines()[-30:]:
            print(f"    | {ln}")
    if not judged and not bad:
        print("no mutant was judged"); return 1
    print("all killed" if not bad else f"{bad} problem(s)")
    return 1 if bad else 0

if __name__ == "__main__":
    sys.exit(main())

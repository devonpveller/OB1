#!/usr/bin/env python3
"""rwr-import-joinup: apply each mutant in outcome-mutants.json to one source file, run `deno test -A --no-check src/outcome/`,
and require a FAILED result; restore the file. Usage: python run-outcome-mutants.py [name ...]  (from anywhere)."""
import json, os, subprocess, sys
ct = os.path.dirname(os.path.abspath(__file__))
wb = os.path.dirname(ct)
muts = json.load(open(os.path.join(ct, "outcome-mutants.json"), encoding="utf-8"))
want = set(sys.argv[1:])
bad = 0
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
        r = subprocess.run(["deno", "test", "-A", "--no-check", "src/outcome/"], cwd=wb, capture_output=True, text=True, timeout=600)
        out = r.stdout + r.stderr
        killed = r.returncode != 0
    finally:
        open(p, "w", encoding="utf-8", newline="").write(orig)
    print(f"{m['name']}: {'KILLED' if killed else 'SURVIVED'}")
    if not killed:
        bad += 1
print("all killed" if not bad else f"{bad} problem(s)")
sys.exit(1 if bad else 0)

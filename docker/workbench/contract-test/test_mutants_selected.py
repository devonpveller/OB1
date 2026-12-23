#!/usr/bin/env python3
"""rw-mutant-runner-align round 5: an EMPTY mutant list, or a filter that keeps none, must never end 'ALL PASS' / 'all killed' with exit 0.
Every converted runner refuses (exit 2, 'REFUSED: no mutant was selected ...') right after it has chosen its mutants and BEFORE it runs the
baseline, so each case below is fast (no deno / vitest run). One case per runner:
  python -I test_mutants_selected.py        (needs powershell, python, node; no deno run, no docker)"""
import json, os, shutil, subprocess, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
app_scripts = os.path.normpath(os.path.join(here, "..", "..", "workbench-app", "scripts"))
refinery = os.path.normpath(os.path.join(here, "..", "..", "..", "integrations", "openbrain-idea-refinery"))
bad = 0

def expect(ok, msg):
    global bad
    print(("  PASS  " if ok else "  FAIL  ") + msg)
    if not ok:
        bad += 1

def run(cmd, cwd=None):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=120, encoding="utf-8", errors="replace")
    return r.returncode, (r.stdout or "") + (r.stderr or "")

def refused(name, cmd, cwd=None):
    rc, out = run(cmd, cwd)
    ok = rc == 2 and "no mutant was selected" in out and "ALL PASS" not in out and "all killed" not in out.lower()
    expect(ok, f"{name}: an empty list / a filter that keeps none is REFUSED (exit 2), not a pass" + ("" if ok else f" (exit {rc}: {out[-200:]!r})"))

PS = ["powershell", "-NoProfile", "-File"]
for ps1 in ("run-chat-subjects-mutants.ps1", "run-pod-progress-mutants.ps1"):
    refused(ps1, PS + [os.path.join(here, ps1), "-Only", "NO-SUCH-MUTANT"])
for ps1 in ("run-cleanup-scan-mutants.ps1", "run-import-batch-mutants.ps1"):
    refused(ps1, PS + [os.path.join(here, ps1), "-Only", "NO-SUCH-MUTANT"])
refused("run-private-sources-list-mutants.ps1", PS + [os.path.join(here, "run-private-sources-list-mutants.ps1"), "-Only", "NO-SUCH-MUTANT"])
refused("data-export-mutants.ps1", PS + [os.path.join(here, "data-export-mutants.ps1"), "-Only", "NO-SUCH-MUTANT"])
for py in ("run-pod-script-mutants.py", "run-pod-pins-mutants.py", "run-pod-about-api-mutants.py"):
    refused(py, [sys.executable, "-I", os.path.join(here, py), "--only", "NO-SUCH-MUTANT"])
refused("run-joinup-mutants.py", [sys.executable, os.path.join(app_scripts, "run-joinup-mutants.py"), "NO-SUCH-MUTANT"], os.path.dirname(app_scripts))
for mjs in ("about-mutants.mjs", "podcasts-mutants.mjs", "attention-mutants.mjs"):
    refused(mjs, ["node", os.path.join(app_scripts, mjs), "NO-SUCH-MUTANT"], os.path.dirname(app_scripts))

# runners whose list is a file: a scratch copy of the runner next to an EMPTY list
tmp = tempfile.mkdtemp(prefix="rwms-")
try:
    ct = os.path.join(tmp, "docker", "workbench", "contract-test")
    os.makedirs(ct)
    for f in ("mutant-verdict.ps1", "mutant_verdict.py", "mutant-judge-cases.json"):
        shutil.copy(os.path.join(here, f), ct)
    # topics-cache: an empty list
    shutil.copy(os.path.join(here, "run-topics-cache-unit-mutants.ps1"), ct)
    open(os.path.join(ct, "topics-cache-unit-mutants.json"), "w", encoding="utf-8").write("[]")
    refused("run-topics-cache-unit-mutants.ps1 (empty list)", PS + [os.path.join(ct, "run-topics-cache-unit-mutants.ps1")])
    # personal-reports: an empty unit list
    shutil.copy(os.path.join(here, "run-personal-reports-mutants.ps1"), ct)
    open(os.path.join(ct, "personal-reports-mutants.json"), "w", encoding="utf-8").write(json.dumps({"unit": [], "sql": []}))
    refused("run-personal-reports-mutants.ps1 (empty list)", PS + [os.path.join(ct, "run-personal-reports-mutants.ps1")])
    # run-outcome-mutants.py: an empty list
    shutil.copy(os.path.join(here, "run-outcome-mutants.py"), ct)
    open(os.path.join(ct, "outcome-mutants.json"), "w", encoding="utf-8").write("[]")
    refused("run-outcome-mutants.py (empty list)", [sys.executable, "-I", os.path.join(ct, "run-outcome-mutants.py")])
    # idea-refinery: an empty list (the runner finds the python judge at ../../docker/workbench/contract-test)
    rd = os.path.join(tmp, "integrations", "openbrain-idea-refinery")
    os.makedirs(rd)
    shutil.copy(os.path.join(refinery, "run-mutants.py"), rd)
    open(os.path.join(rd, "mutants.gap.json"), "w", encoding="utf-8").write("[]")
    refused("openbrain-idea-refinery/run-mutants.py (empty list)", [sys.executable, "-I", os.path.join(rd, "run-mutants.py")])
finally:
    shutil.rmtree(tmp, ignore_errors=True)

# the helper itself, and the hard-kill hint
spec = __import__("importlib.util").util.spec_from_file_location("mutant_verdict", os.path.join(here, "mutant_verdict.py"))
mv = __import__("importlib.util").util.module_from_spec(spec); spec.loader.exec_module(mv)
expect(mv.refuse_if_none_selected(0, "x") == 2 and mv.refuse_if_none_selected(1, "x") is None, "helper: 0 selected -> 2, 1 selected -> None")
mv.mark_mutation("test-runner-xyz", "C:/repo/src/a.ts")
hint = mv.restore_hint("test-runner-xyz")
mv.clear_mutation("test-runner-xyz")
expect("git checkout -- C:/repo/src/a.ts" in hint and "killed hard" in hint and "git checkout" in mv.restore_hint("test-runner-xyz"), "hard-kill hint: names the file the killed run left mutated and the command to restore it; without a marker it still says what to do")
if bad:
    print(f"{bad} check(s) FAILED"); sys.exit(1)
print("all checks passed")

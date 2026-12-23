#!/usr/bin/env python3
"""rw-mutant-runner-align rounds 5 and 6: a mutant list that is EMPTY, MISSING, UNREADABLE or `{}`, or a filter that keeps none, must never end
'ALL PASS' / 'ALL KILLED' / 'all killed' with exit 0. Every converted runner refuses (exit 2, 'REFUSED ...') right after it has read and checked its
list and BEFORE it runs the baseline, so each case below is fast (no deno / vitest run). In Windows PowerShell 5.1 @($null).Count is 1: an unreadable
list used to count as one selected mutant. The list is now read AND checked by one shared function per language (Read-MutantList in PowerShell,
mutant_verdict.read_mutant_list in python).
  python -I test_mutants_selected.py        (needs powershell, python, node, git; no deno run, no docker)"""
import contextlib, importlib.util, io, json, os, shutil, subprocess, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
app_scripts = os.path.normpath(os.path.join(here, "..", "..", "workbench-app", "scripts"))
refinery = os.path.normpath(os.path.join(here, "..", "..", "..", "integrations", "openbrain-idea-refinery"))
bad = 0
PS = ["powershell", "-NoProfile", "-File"]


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
    ok = rc == 2 and "REFUSED" in out and "ALL PASS" not in out and "ALL KILLED" not in out and "all killed" not in out.lower()
    expect(ok, f"{name}: REFUSED (exit 2), nothing judged" + ("" if ok else f" (exit {rc}: {out[-200:]!r})"))


# 1. a filter that keeps none (the runners that take a filter), against the real folders
for ps1 in ("run-chat-subjects-mutants.ps1", "run-pod-progress-mutants.ps1", "run-cleanup-scan-mutants.ps1", "run-import-batch-mutants.ps1",
            "run-private-sources-list-mutants.ps1", "data-export-mutants.ps1"):
    refused(f"{ps1} (filter keeps none)", PS + [os.path.join(here, ps1), "-Only", "NO-SUCH-MUTANT"])
for py in ("run-pod-script-mutants.py", "run-pod-pins-mutants.py", "run-pod-about-api-mutants.py"):
    refused(f"{py} (filter keeps none)", [sys.executable, "-I", os.path.join(here, py), "--only", "NO-SUCH-MUTANT"])
refused("run-joinup-mutants.py (filter keeps none)", [sys.executable, os.path.join(app_scripts, "run-joinup-mutants.py"), "NO-SUCH-MUTANT"], os.path.dirname(app_scripts))
for mjs in ("about-mutants.mjs", "podcasts-mutants.mjs", "attention-mutants.mjs"):
    refused(f"{mjs} (filter keeps none)", ["node", os.path.join(app_scripts, mjs), "NO-SUCH-MUTANT"], os.path.dirname(app_scripts))

# 2. a list FILE that is missing, garbage, `{}`, empty, or has an entry without a name or a change: a scratch copy of the runner beside it
COMMON = {"missing": None, "garbage": "{{ not json at all", "empty-object": "{}", "empty-list": "[]",
          "entry-without-name": '[{"edits": [1], "from": "a"}]', "entry-without-change": '[{"name": "x", "id": "x"}]'}
UNIT = {"missing": None, "garbage": "{{ not json at all", "empty-object": "{}", "empty-unit": '{"unit": []}',
        "entry-without-id": '{"unit": [{"find": "a"}]}', "entry-without-change": '{"unit": [{"id": "U1"}]}'}
TSV = {"missing": None, "garbage": "{{ not json at all", "empty-object": "{}"}


def with_list(label, cmd, listfile, content):
    if content is None:
        if os.path.exists(listfile):
            os.remove(listfile)
    else:
        with open(listfile, "w", encoding="utf-8") as f:
            f.write(content)
    refused(label, cmd)


tmp = tempfile.mkdtemp(prefix="rwms-")
try:
    ct = os.path.join(tmp, "docker", "workbench", "contract-test")
    os.makedirs(ct)
    for f in ("mutant-verdict.ps1", "mutant_verdict.py", "mutant-judge-cases.json"):
        shutil.copy(os.path.join(here, f), ct)
    for script, lst, bads in (("run-topics-cache-unit-mutants.ps1", "topics-cache-unit-mutants.json", COMMON),
                              ("run-chat-subjects-mutants.ps1", "chat-subjects-mutants.json", COMMON),
                              ("run-pod-progress-mutants.ps1", "pod-progress-mutants.json", COMMON),
                              ("run-private-sources-list-mutants.ps1", "private-sources-list-mutants.json", COMMON),
                              ("run-personal-reports-mutants.ps1", "personal-reports-mutants.json", UNIT),
                              ("run-cleanup-scan-mutants.ps1", "cleanup-scan-mutants.txt", TSV),
                              ("run-import-batch-mutants.ps1", "import-batch-mutants.txt", TSV)):
        shutil.copy(os.path.join(here, script), ct)
        for label, content in bads.items():
            with_list(f"{script} ({label} list)", PS + [os.path.join(ct, script)], os.path.join(ct, lst), content)
    shutil.copy(os.path.join(here, "run-outcome-mutants.py"), ct)
    for label, content in COMMON.items():
        with_list(f"run-outcome-mutants.py ({label} list)", [sys.executable, "-I", os.path.join(ct, "run-outcome-mutants.py")], os.path.join(ct, "outcome-mutants.json"), content)
    ad = os.path.join(tmp, "docker", "workbench-app")
    os.makedirs(os.path.join(ad, "scripts"))
    os.makedirs(os.path.join(ad, "e2e"))
    shutil.copy(os.path.join(app_scripts, "run-joinup-mutants.py"), os.path.join(ad, "scripts"))
    for label, content in COMMON.items():
        with_list(f"run-joinup-mutants.py ({label} list)", [sys.executable, os.path.join(ad, "scripts", "run-joinup-mutants.py")], os.path.join(ad, "e2e", "joinup-mutants.json"), content)
    rd = os.path.join(tmp, "integrations", "openbrain-idea-refinery")
    os.makedirs(rd)
    shutil.copy(os.path.join(refinery, "run-mutants.py"), rd)
    for label, content in COMMON.items():
        c = content.replace('"name"', '"id"') if content else content
        with_list(f"openbrain-idea-refinery/run-mutants.py ({label} list)", [sys.executable, "-I", os.path.join(rd, "run-mutants.py")], os.path.join(rd, "mutants.gap.json"), c)
finally:
    shutil.rmtree(tmp, ignore_errors=True)

# 3. the helpers
spec = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(here, "mutant_verdict.py"))
mv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mv)
expect(mv.refuse_if_none_selected(0, "x") == 2 and mv.refuse_if_none_selected(1, "x") is None, "helper: 0 selected -> 2, 1 selected -> None")
# the red-baseline note: one neutral sentence plus `git status --short` of the tree being tested (a real scratch repository with one changed file)
g = tempfile.mkdtemp(prefix="rwms-git-")
try:
    subprocess.run(["git", "init", "-q", g], check=True)
    with open(os.path.join(g, "a.ts"), "w") as f:
        f.write("x\n")
    subprocess.run(["git", "-C", g, "add", "a.ts"], check=True)
    subprocess.run(["git", "-C", g, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "x"], check=True)
    with open(os.path.join(g, "a.ts"), "w") as f:
        f.write("planted change\n")
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        mv.red_baseline_note(g)
    note = buf.getvalue()
    expect("If a run was stopped hard, a planted change may still be in one of these files." in note and "M a.ts" in note and "git checkout" not in note,
           "red-baseline note: one neutral sentence and `git status --short` of the tree being tested; it names no file of its own and no restore command")
finally:
    shutil.rmtree(g, ignore_errors=True)
if bad:
    print(f"{bad} check(s) FAILED")
    sys.exit(1)
print("all checks passed")

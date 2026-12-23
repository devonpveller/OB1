"""mutant_verdict.py - the kill rule the python mutant runners share (rw-mutant-runner-align, round 4).

A mutant is judged from the test tool's STRUCTURED result (deno's junit report or vitest's json report, each written to a FILE), never
from printed text. Printed text can look like a failing test when no test ran (a suite that did not load prints 'FAIL <file>'), or hide
a real failure (output cut to its last lines), or contain 'FAILED' in a test's name.

  KILLED    the run failed, at least one test RAN and failed (named), no test is missing or unfinished, and the number of tests that
            ran equals the unmutated tree's (the baseline)
  SURVIVED  exit 0, every test ran and passed, the number equals the baseline's
  ERROR     anything else: no readable report, a suite that did not load, a crash, a time-out, fewer or more tests than the baseline,
            an uncaught module error, a test that never finished, an inconsistent report. It is never a kill; the run fails.
Two outcomes are accepted only when the RUNNER names the mutant: allow='hang' (a time-out or a test that never finishes) and
allow='uncaught' (the run dies with an uncaught error in a test module, so fewer tests ran).

report = None (no readable report) or {"ran": n, "failed": [names], "incomplete": n}; ran counts tests that ran to a pass or a failure.
The same table of cases (mutant-judge-cases.json) is run against the node judge (workbench-app/scripts/mutant-verdict.mjs) and the
PowerShell judge (mutant-verdict.ps1). Self test: python -I test_mutant_verdict.py

Load it from a runner that may run under `python -I` (which keeps the script's folder off sys.path):
    import importlib.util, os
    _s = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(<contract-test folder>, "mutant_verdict.py"))
    mutant_verdict = importlib.util.module_from_spec(_s); _s.loader.exec_module(mutant_verdict)
"""
import os
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET


def judge(exit_code, timed_out, report, baseline_ran=None, allow="", baseline_incomplete=0):
    """-> 'killed' | 'survived' | 'error'. baseline_incomplete = tests the UNMUTATED tree already skipped (ignored lab-only cases): they are not unfinished tests."""
    if baseline_ran is not None and baseline_ran <= 0:
        return "error"
    if timed_out:
        return "killed" if allow == "hang" else "error"
    if report is None:
        return "error"
    ran, failed, inc = report["ran"], report["failed"], report["incomplete"] - (baseline_incomplete or 0)
    if inc < 0:
        return "error"
    if exit_code == 0:
        if failed or inc or ran == 0:
            return "error"
        if baseline_ran is not None and ran != baseline_ran:
            return "error"
        return "survived"
    if allow == "hang" and inc > 0:
        return "killed"
    if inc > 0:
        return "error"
    if baseline_ran is not None and ran != baseline_ran:
        return "killed" if (allow == "uncaught" and ran < baseline_ran) else "error"
    if allow == "uncaught":
        return "killed"  # exit non-zero, nothing unfinished, as many tests ran as on the baseline: the run itself died of an uncaught error
    return "killed" if failed else "error"


def baseline_problem(exit_code, timed_out, report):
    """None when the unmutated tree is green (exit 0, tests ran, none failed; tests it ignores on purpose are fine); else the reason to refuse to go on."""
    if timed_out:
        return "the unmutated tree timed out"
    if report is None:
        return "the unmutated tree produced no readable test report"
    if exit_code != 0:
        return f"the unmutated tree is not green (exit {exit_code}, {len(report['failed'])} failed, {report['incomplete']} skipped or unfinished)"
    if report["failed"]:
        return "the unmutated tree reported failed tests"
    if report["ran"] == 0:
        return "no test ran on the unmutated tree"
    return None


def parse_junit(path):
    """deno test --reporter=junit --junit-path=<path>. A <testcase> with <failure> (or <error>) ran and failed; with <skipped/> it never
    finished; otherwise it ran and passed. Missing, empty or unparseable file -> None."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read()
        # deno puts the colour codes of a failure message into the report: ESC (0x1B) and the other control characters are not legal in XML
        root = ET.fromstring(re.sub("[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text))
    except (OSError, ET.ParseError):
        return None
    ran, failed, inc = 0, [], 0
    for tc in root.iter("testcase"):
        if tc.find("failure") is not None or tc.find("error") is not None:
            ran += 1
            failed.append(tc.get("name", ""))
        elif tc.find("skipped") is not None:
            inc += 1
        else:
            ran += 1
    return {"ran": ran, "failed": failed, "incomplete": inc}


def parse_vitest_json(path):
    """vitest run --reporter=json --outputFile=<path>. A test whose status is failed ran and failed; passed ran; a suite that failed with no
    test results did not load (incomplete); pending / skipped / todo tests are neither. Missing or unparseable file -> None."""
    import json
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        suites = data["testResults"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    ran, failed, inc = 0, [], 0
    for s in suites:
        tests = s.get("assertionResults") or []
        if s.get("status") == "failed" and not tests:
            inc += 1
        for t in tests:
            st = t.get("status")
            if st == "failed":
                ran += 1
                failed.append(t.get("fullName") or t.get("title") or "")
            elif st == "passed":
                ran += 1
    return {"ran": ran, "failed": failed, "incomplete": inc}


def run_with_report(cmd, cwd, parse, report_path, timeout=600, env=None):
    """Run cmd (a list) in cwd, kill it on timeout, parse the report file it wrote. -> (exit, timed_out, report, text). The text is for people only."""
    try:
        os.remove(report_path)
    except OSError:
        pass
    try:
        r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, env=env)
        code, out, timed_out = r.returncode, (r.stdout or "") + (r.stderr or ""), False
    except subprocess.TimeoutExpired as e:
        code, out, timed_out = 124, f"timed out after {timeout} s\n{e.stdout or ''}{e.stderr or ''}", True
    except OSError as e:
        return 127, False, None, f"could not run {cmd[0]}: {e}"
    return code, timed_out, parse(report_path), re.sub(r"\x1b\[[0-9;]*m", "", out if isinstance(out, str) else out.decode("utf-8", "replace"))


def deno_junit(deno_args, cwd, timeout=600):
    """deno test <deno_args> with a junit report in a temp file -> (exit, timed_out, report, text)."""
    d = tempfile.mkdtemp(prefix="mutant-junit-")
    p = os.path.join(d, "junit.xml")
    try:
        return run_with_report(["deno", "test", "--reporter=junit", f"--junit-path={p}"] + list(deno_args), cwd, parse_junit, p, timeout)
    finally:
        shutil.rmtree(d, ignore_errors=True)


def vitest_json(vitest_cmd, args, cwd, timeout=600):
    """<vitest_cmd> run <args> --reporter=json --outputFile=<temp file> -> (exit, timed_out, report, text)."""
    d = tempfile.mkdtemp(prefix="mutant-vitest-")
    p = os.path.join(d, "report.json")
    try:
        return run_with_report(list(vitest_cmd) + ["run"] + list(args) + ["--reporter=json", f"--outputFile={p}"], cwd, parse_vitest_json, p, timeout)
    finally:
        shutil.rmtree(d, ignore_errors=True)


def refuse_if_none_selected(count, runner):
    """round 5: an empty mutant list, or a filter that keeps none, judges nothing and must never read as a pass. Returns an exit code
    (2) to return when nothing is selected, else None. Call it right after choosing the mutants, BEFORE the baseline run."""
    if count > 0:
        return None
    print(f"REFUSED: no mutant was selected in {runner} (an empty list, or a filter that keeps none): nothing would be judged, and that is not a pass")
    return 2


def red_baseline_note(tree_dir):
    """round 6: printed when the unmutated tree is red. A run that was stopped hard (taskkill /F, power loss) can leave a planted change in a source
    file; we do not guess which: one neutral sentence plus `git status --short` of the tree that was being tested. It cannot be false."""
    print("If a run was stopped hard, a planted change may still be in one of these files.")
    try:
        r = subprocess.run(["git", "-C", tree_dir, "status", "--short", "--", "."], capture_output=True, text=True, timeout=60, encoding="utf-8", errors="replace")
        out = (r.stdout or "").strip()
        print(out if out else f"(git status --short shows no change in {tree_dir})" if r.returncode == 0 else f"(git status --short could not be read in {tree_dir})")
    except (OSError, subprocess.SubprocessError):
        print(f"(git status --short could not be run in {tree_dir})")


def read_mutant_list(path, runner, key=None, name_key="name", change_keys=("from",)):
    """round 6: read AND check a mutant list in one place. A missing file, unreadable JSON, `{}` (no list), an empty list, and an entry without a
    name or without a change are all REFUSED (exit 2): they used to end 'all killed' / exit 0 having judged nothing. -> the list of entries."""
    import json
    def refuse(why):
        print(f"REFUSED: {runner} - the mutant list {path} {why}")
        raise SystemExit(2)
    if not os.path.isfile(path):
        refuse("does not exist")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        refuse(f"cannot be read as JSON ({e})")
    items = data.get(key) if (key and isinstance(data, dict)) else data
    if not isinstance(items, list):
        refuse(f"has no list{' under ' + repr(key) if key else ''} (it is {type(items).__name__})")
    if not items:
        refuse("is empty")
    for n, m in enumerate(items, 1):
        if not isinstance(m, dict) or not str(m.get(name_key) or "").strip():
            refuse(f"entry {n} has no '{name_key}'")
        if not any(m.get(k) not in (None, "", [], {}) for k in change_keys):
            refuse(f"entry {n} ({m.get(name_key)}) has no change ({' / '.join(change_keys)})")
    return items

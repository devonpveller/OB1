#!/usr/bin/env python3
"""rw-mutant-runner-align round 5: MUTATION TEST OF THE JUDGES, generated mechanically, not by hand.

The shared table of cases (mutant-judge-cases.json) is what pins the three judges (python mutant_verdict.py, node mutant-verdict.mjs, PowerShell
mutant-verdict.ps1). A condition that no row distinguishes from its absence is a hole (test 3 found one: dropping `incomplete > 0` in the
non-zero branch turned nothing red). This script breaks each judge function in every mechanical way below and runs the table against each broken
copy; a mutant the table does not turn red SURVIVES, and the test fails unless the survivor is listed in EQUIVALENT with the reason it cannot matter.

Operators, applied to every line of judge() and baseline_problem() (Get-MutantJudgement / Get-BaselineProblem, baselineProblem):
  drop    each `if` / `elif` / `elseif` condition replaced by false
  negate  each `if` condition negated
  shift   each comparison shifted (== <-> !=, < <-> <=, > <-> >=, and the PowerShell -eq -ne -lt -le -gt -ge)
  swap    each `and` / `or` (`&&` `||`, `-and` `-or`) swapped
  const   each integer literal 0 -> 1
  verdict each string literal 'killed' / 'survived' / 'error' replaced by each of the other two

  python -I test_judge_mutants.py [python|node|powershell ...]     (about 3 minutes for all three: one process at a time)
"""
import json, os, re, subprocess, sys, tempfile, importlib.util

here = os.path.dirname(os.path.abspath(__file__))
node_judge = os.path.normpath(os.path.join(here, "..", "..", "workbench-app", "scripts", "mutant-verdict.mjs"))
cases = json.load(open(os.path.join(here, "mutant-judge-cases.json"), encoding="utf-8"))

# survivors that cannot matter: language, 1-based line within the function, operator, the changed text -> why. Empty is the goal.
EQUIVALENT = {
    # inside `if baseline_ran is not None and ran != baseline_ran:` the two counts differ by construction, so `ran < baseline_ran` and
    # `ran <= baseline_ran` cannot differ (the same comparison in the node and PowerShell judges)
    "python|judge|23|shift|< -> <=": "ran != baseline_ran already holds on this line",
    "node|judge|16|shift|< -> <=": "ran !== baselineRan already holds on this line",
    "powershell|Get-MutantJudgement|15|shift|-lt -> -le": "$ran -ne $BaselineRan already holds on this line",
    "powershell|Get-BaselineProblem|3|drop|$null -eq $Report  ->  $false": "a missing report reads as ran 0 / exit != 0 in PowerShell, which the next two conditions refuse (only the message differs)",
}

CMP_C = re.compile(r"(?<![=!<>])(===|!==|==|!=|<=|>=|<|>)(?![=>])")
CMP_C_MAP = {"==": "!=", "===": "!==", "!=": "==", "!==": "===", "<=": "<", ">=": ">", "<": "<=", ">": ">="}
CMP_PS = re.compile(r"(?<![A-Za-z-])-(eq|ne|le|lt|ge|gt)(?![A-Za-z])")
CMP_PS_MAP = {"eq": "ne", "ne": "eq", "le": "lt", "lt": "le", "ge": "gt", "gt": "ge"}
VERDICT = re.compile(r"""(['"])(killed|survived|error)\1""")


def balanced(s, start):
    """index just after the ')' matching the '(' at s[start]"""
    depth = 0
    for i in range(start, len(s)):
        if s[i] == "(":
            depth += 1
        elif s[i] == ")":
            depth -= 1
            if depth == 0:
                return i + 1
    return -1


def conds(line, lang):
    """-> list of (start, end) spans of if / elif / elseif conditions in the line"""
    out = []
    if lang == "python":
        m = re.match(r"^(\s*)(if|elif) (.*?):(\s*$|\s+(?:return|killed).*$)", line)
        if m:
            out.append((m.start(3), m.end(3)))
    else:
        for m in re.finditer(r"\b(?:if|elseif) \(", line):
            op = m.end() - 1
            end = balanced(line, op)
            if end > 0:
                out.append((op + 1, end - 1))
    return out


def mutants_of(lines, lang):
    """yield (line_number_1based, operator, description, new_lines)"""
    in_doc = False
    for n, line in enumerate(lines):
        s = line.strip()
        if lang == "python":
            if s.startswith('"""'):
                if not (s.count('"""') >= 2):
                    in_doc = not in_doc
                continue
            if in_doc:
                continue
            if s.startswith("#") or s.startswith("def "):
                continue
        else:
            if s.startswith("//") or s.startswith("#") or s.startswith("function ") or s.startswith("export function "):
                continue
        code = line
        if lang == "python" and "  #" in code:
            code = code.split("  #")[0]
        elif lang != "python" and (" // " in code or "  # " in code):
            code = re.split(r"\s+(?://|#)\s", code)[0]
        masked = re.sub(r"""(['"])(?:(?!\1).)*\1""", lambda m: m.group(1) + "_" * (len(m.group(0)) - 2) + m.group(1), code)  # operators inside string text are not code
        # drop / negate
        for a, b in conds(code, lang):
            c = code[a:b]
            fl = {"python": "False", "node": "false", "powershell": "$false"}[lang]
            neg = {"python": f"not ({c})", "node": f"!({c})", "powershell": f"-not ({c})"}[lang]
            yield n, "drop", f"{c.strip()}  ->  {fl}", lines[:n] + [code[:a] + fl + code[b:] + line[len(code):]] + lines[n + 1:]
            yield n, "negate", f"{c.strip()}  ->  negated", lines[:n] + [code[:a] + neg + code[b:] + line[len(code):]] + lines[n + 1:]
        # shift
        rx, mp = (CMP_PS, CMP_PS_MAP) if lang == "powershell" else (CMP_C, CMP_C_MAP)
        for m in rx.finditer(masked):
            tok = m.group(1)
            new = ("-" + mp[tok]) if lang == "powershell" else mp[tok]
            old = ("-" + tok) if lang == "powershell" else tok
            yield n, "shift", f"{old} -> {new}", lines[:n] + [code[:m.start()] + new + code[m.end():] + line[len(code):]] + lines[n + 1:]
        # swap and / or
        pairs = {"python": [(" and ", " or "), (" or ", " and ")], "node": [(" && ", " || "), (" || ", " && ")], "powershell": [(" -and ", " -or "), (" -or ", " -and ")]}[lang]
        for old, new in pairs:
            for m in re.finditer(re.escape(old), masked):
                yield n, "swap", f"{old.strip()} -> {new.strip()}", lines[:n] + [code[:m.start()] + new + code[m.end():] + line[len(code):]] + lines[n + 1:]
        # const 0 -> 1
        for m in re.finditer(r"(?<![\w.\[$])0(?![\w.\]])", masked):
            yield n, "const", "0 -> 1", lines[:n] + [code[:m.start()] + "1" + code[m.end():] + line[len(code):]] + lines[n + 1:]
        # verdict strings
        for m in VERDICT.finditer(code):
            for other in ("killed", "survived", "error"):
                if other != m.group(2):
                    yield n, "verdict", f"{m.group(2)} -> {other}", lines[:n] + [code[:m.start()] + m.group(1) + other + m.group(1) + code[m.end():] + line[len(code):]] + lines[n + 1:]


def function_span(text_lines, lang, name):
    """[start, end) line indexes of a function body incl. its header"""
    if lang == "python":
        start = next(i for i, l in enumerate(text_lines) if l.startswith(f"def {name}("))
        end = start + 1
        while end < len(text_lines) and (text_lines[end].startswith((" ", "\t")) or not text_lines[end].strip()):
            end += 1
        while text_lines[end - 1].strip() == "":
            end -= 1
        return start, end
    pat = f"export function {name}(" if lang == "node" else f"function {name}("
    start = next(i for i, l in enumerate(text_lines) if l.startswith(pat))
    depth = 0
    for i in range(start, len(text_lines)):
        depth += text_lines[i].count("{") - text_lines[i].count("}")
        if i > start - 1 and depth == 0 and "{" in "".join(text_lines[start:i + 1]):
            return start, i + 1
    raise SystemExit(f"no end of {name}")


LANG = {
    "python": (os.path.join(here, "mutant_verdict.py"), ["judge", "baseline_problem"]),
    "node": (node_judge, ["judge", "baselineProblem"]),
    "powershell": (os.path.join(here, "mutant-verdict.ps1"), ["Get-MutantJudgement", "Get-BaselineProblem"]),
}


def wrong_rows(lang, path):
    """how many table rows the judge in `path` gets wrong"""
    if lang == "python":
        import types
        mod = types.ModuleType("mv_mut")
        try:  # compiled from the text itself: a cached .pyc of an earlier mutant (same name, same size, same second) must never be loaded
            exec(compile(open(path, encoding="utf-8").read(), path, "exec"), mod.__dict__)
        except Exception:
            return 999
        wrong = 0
        for c in cases["judge"]:
            try:
                got = mod.judge(c["exit"], c["timed_out"], c["report"], c["baseline_ran"], c["allow"], c.get("baseline_incomplete", 0))
            except Exception:
                got = "exception"
            wrong += got != c["expect"]
        for c in cases["baseline"]:
            try:
                got = "ok" if mod.baseline_problem(c["exit"], c["timed_out"], c["report"]) is None else "refuse"
            except Exception:
                got = "exception"
            wrong += got != c["expect"]
        return wrong
    if lang == "node":
        r = subprocess.run(["node", os.path.join(here, "judge-table-runner.mjs"), path], capture_output=True, text=True, timeout=120)
    else:
        r = subprocess.run(["powershell", "-NoProfile", "-File", os.path.join(here, "judge-table-runner.ps1"), "-Impl", path], capture_output=True, text=True, timeout=180)
    try:
        return int((r.stdout or "").strip().splitlines()[-1])
    except (ValueError, IndexError):
        return 999  # the mutated copy does not even run: it is caught


def main():
    langs = [a for a in sys.argv[1:] if a in LANG] or list(LANG)
    total_survivors = 0
    for lang in langs:
        path, names = LANG[lang]
        text = open(path, encoding="utf-8", newline="").read().replace("\r\n", "\n").split("\n")
        spans = [function_span(text, lang, nm) for nm in names]
        base = wrong_rows(lang, path)
        print(f"== {lang}: the judge as written gets {base} row(s) wrong (must be 0)")
        if base:
            total_survivors += 1
            continue
        tmp = tempfile.mkdtemp(prefix="judge-mut-")
        n_mut = n_surv = 0
        for (s, e), nm in zip(spans, names):
            body = text[s:e]
            for ln, op, desc, new_body in mutants_of(body, lang):
                n_mut += 1
                mutated = "\n".join(text[:s] + new_body + text[e:])
                ext = {"python": ".py", "node": ".mjs", "powershell": ".ps1"}[lang]
                mp = os.path.join(tmp, "m" + ext)
                open(mp, "w", encoding="utf-8", newline="").write(mutated)
                w = wrong_rows(lang, mp)
                if w == 0:
                    key = (lang, nm, ln + 1, op, desc)
                    if "|".join(map(str, key)) in EQUIVALENT:
                        continue
                    n_surv += 1
                    print(f"  SURVIVED  {lang} {nm} line {ln + 1} [{op}] {desc}")
        print(f"== {lang}: {n_mut} mutants, {n_surv} survived")
        total_survivors += n_surv
    if total_survivors:
        print(f"{total_survivors} judge mutant(s) survived: the shared table of cases needs a row that tells each from the original")
        sys.exit(1)
    print("all judge mutants killed by the shared table")


if __name__ == "__main__":
    main()

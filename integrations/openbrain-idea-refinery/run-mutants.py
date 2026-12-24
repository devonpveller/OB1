# python -I run-mutants.py : applies each mutant of mutants.gap.json to a scratch copy of its directory ("dir", relative to
# integrations/openbrain-idea-refinery; default here) laid out as <tmp>/integrations/<dir name>/ with slot 798's files and the
# compose file in <tmp>/docker/ (the research-service test reads them), and runs that directory's tests ("test", default every
# test), expects red. "file" is relative to the copied directory (../../docker/x.sql reaches a docker file).
import importlib.util, json, os, shutil, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
docker = os.path.normpath(os.path.join(here, "..", "..", "docker"))
# rw-mutant-runner-align: the verdict is the shared judge (docker/workbench/contract-test/mutant_verdict.py), read from deno's junit report
_ct = os.path.join(docker, "workbench", "contract-test")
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
bad = 0
muts = mutant_verdict.read_mutant_list(os.path.join(here, "mutants.gap.json"), "run-mutants.py", name_key="id", change_keys=("from",))  # read AND checked (exit 2)
_none = mutant_verdict.refuse_if_none_selected(len(muts), "run-mutants.py")
if _none: sys.exit(_none)
for m in muts:
    src = os.path.normpath(os.path.join(here, m.get("dir", ".")))
    root = tempfile.mkdtemp()
    d = os.path.join(root, "integrations", os.path.basename(src)); os.makedirs(d)
    os.makedirs(os.path.join(root, "docker"))
    for f in os.listdir(src):
        if (f.endswith(".ts") or f in ("deno.json", "deno.jsonc")) and os.path.isfile(os.path.join(src, f)): shutil.copy(os.path.join(src, f), d)
    if os.path.isdir(os.path.join(src, "fixtures")): shutil.copytree(os.path.join(src, "fixtures"), os.path.join(d, "fixtures"))
    for f in ("init-handback-result.sql", "revert-handback-result.sql", "docker-compose.yml"): shutil.copy(os.path.join(docker, f), os.path.join(root, "docker", f))
    p = os.path.normpath(os.path.join(d, m["file"])); s = open(p, encoding="utf-8", newline="").read().replace("\r\n", "\n")
    if m["from"] not in s: print(m["id"], "NOT APPLIED"); bad += 1; shutil.rmtree(root, ignore_errors=True); continue
    deno_args = ["--allow-read", "--no-check", m.get("test", ".")]
    # the UNMUTATED copy runs first: red, or no test ran, and nothing can be judged (a red test made every mutant look killed)
    c0, t0, r0, o0 = mutant_verdict.deno_junit(deno_args, d)
    problem = mutant_verdict.baseline_problem(c0, t0, r0)
    if problem:
        print(m["id"], f"REFUSED: {problem}; no mutant of this test can be judged"); bad += 1; shutil.rmtree(root, ignore_errors=True); continue
    open(p, "w", encoding="utf-8", newline="").write(s.replace(m["from"], m["to"], 1))
    code, timed_out, report, out = mutant_verdict.deno_junit(deno_args, d)
    verdict = mutant_verdict.judge(code, timed_out, report, r0["ran"], "", r0["incomplete"])
    if verdict == "error":
        print(m["id"], f"MUTANT ERROR (exit {code}, {'report missing' if report is None else report}): not a kill"); bad += 1; shutil.rmtree(root, ignore_errors=True); continue
    killed = verdict == "killed"
    print(m["id"], "KILLED" if killed else "SURVIVED", "-", m["killed_by"]); bad += 0 if killed else 1
    shutil.rmtree(root, ignore_errors=True)
sys.exit(1 if bad else 0)

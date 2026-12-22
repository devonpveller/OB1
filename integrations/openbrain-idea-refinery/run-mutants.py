# python -I run-mutants.py : applies each mutant of mutants.gap.json to a scratch copy of its directory ("dir", relative to
# integrations/openbrain-idea-refinery; default here) laid out as <tmp>/integrations/<dir name>/ with slot 798's files and the
# compose file in <tmp>/docker/ (the research-service test reads them), and runs that directory's tests ("test", default every
# test), expects red. "file" is relative to the copied directory (../../docker/x.sql reaches a docker file).
import json, os, re, shutil, subprocess, sys, tempfile

def judge(rc, named):
    """rw-mutant-runner-align: killed = the run failed AND a named failing test; a failed run with none is an error; exit 0 survived."""
    return "survived" if rc == 0 else ("killed" if named else "error")

def self_test():
    cases = [(1, ["x"], "killed"), (1, [], "error"), (0, [], "survived"), (0, ["x"], "survived"), (124, [], "error")]
    badc = [c for c in cases if judge(c[0], c[1]) != c[2]]
    for c in cases: print("  PASS " if c not in badc else "  FAIL ", f"judge(rc={c[0]}, named={c[1]}) -> {c[2]}")
    print("all checks passed" if not badc else f"{len(badc)} check(s) FAILED"); sys.exit(1 if badc else 0)
if "--self-test" in sys.argv: self_test()
here = os.path.dirname(os.path.abspath(__file__))
docker = os.path.normpath(os.path.join(here, "..", "..", "docker"))
bad = 0
for m in json.load(open(os.path.join(here, "mutants.gap.json"), encoding="utf-8")):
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
    open(p, "w", encoding="utf-8", newline="").write(s.replace(m["from"], m["to"], 1))
    r = subprocess.run(["deno", "test", "--allow-read", "--no-check", m.get("test", ".")], cwd=d, capture_output=True, text=True)
    out = re.sub(r"\x1b\[[0-9;]*m", "", r.stdout + r.stderr)
    named = [l for l in out.splitlines() if "... FAILED" in l]
    verdict = judge(r.returncode, named)  # rw-mutant-runner-align: a named failing test, not a crash alone
    killed = verdict == "killed"
    if verdict == "error":
        print(m["id"], f"MUTANT ERROR (exit {r.returncode}, no failing test): not a kill"); bad += 1; shutil.rmtree(root, ignore_errors=True); continue
    print(m["id"], "KILLED" if killed else "SURVIVED", "-", m["killed_by"]); bad += 0 if killed else 1
    shutil.rmtree(root, ignore_errors=True)
sys.exit(1 if bad else 0)

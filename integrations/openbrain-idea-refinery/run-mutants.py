# python -I run-mutants.py : applies each mutant of mutants.gap.json to a scratch copy, runs the refinery tests, expects red
import json, os, shutil, subprocess, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
bad = 0
for m in json.load(open(os.path.join(here, "mutants.gap.json"), encoding="utf-8")):
    d = tempfile.mkdtemp()
    for f in os.listdir(here):
        if f.endswith(".ts") or f == "deno.json": shutil.copy(os.path.join(here, f), d)
    p = os.path.join(d, m["file"]); s = open(p, encoding="utf-8", newline="").read()
    if m["from"] not in s: print(m["id"], "NOT APPLIED"); bad += 1; continue
    open(p, "w", encoding="utf-8", newline="").write(s.replace(m["from"], m["to"], 1))
    r = subprocess.run(["deno", "test", "--allow-read", "--no-check", "."], cwd=d, capture_output=True, text=True)
    killed = r.returncode != 0
    print(m["id"], "KILLED" if killed else "SURVIVED", "-", m["killed_by"]); bad += 0 if killed else 1
    shutil.rmtree(d, ignore_errors=True)
sys.exit(1 if bad else 0)

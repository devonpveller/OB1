# python -I run-mutants.py : applies each mutant of mutants.gap.json to a scratch copy of its directory ("dir", relative to
# integrations/openbrain-idea-refinery; default here) and runs that directory's tests ("test", default every test), expects red
import json, os, shutil, subprocess, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
bad = 0
for m in json.load(open(os.path.join(here, "mutants.gap.json"), encoding="utf-8")):
    src = os.path.normpath(os.path.join(here, m.get("dir", ".")))
    d = tempfile.mkdtemp()
    for f in os.listdir(src):
        if (f.endswith(".ts") or f in ("deno.json", "deno.jsonc")) and os.path.isfile(os.path.join(src, f)): shutil.copy(os.path.join(src, f), d)
    if os.path.isdir(os.path.join(src, "fixtures")): shutil.copytree(os.path.join(src, "fixtures"), os.path.join(d, "fixtures"))
    p = os.path.join(d, m["file"]); s = open(p, encoding="utf-8", newline="").read().replace("\r\n", "\n")
    if m["from"] not in s: print(m["id"], "NOT APPLIED"); bad += 1; shutil.rmtree(d, ignore_errors=True); continue
    open(p, "w", encoding="utf-8", newline="").write(s.replace(m["from"], m["to"], 1))
    r = subprocess.run(["deno", "test", "--allow-read", "--no-check", m.get("test", ".")], cwd=d, capture_output=True, text=True)
    killed = r.returncode != 0
    print(m["id"], "KILLED" if killed else "SURVIVED", "-", m["killed_by"]); bad += 0 if killed else 1
    shutil.rmtree(d, ignore_errors=True)
sys.exit(1 if bad else 0)

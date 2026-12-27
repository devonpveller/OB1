#!/usr/bin/env python3
# run-leads-one-source-lab.py (rw-leads-one-source): the disposable lab for leads() (repo/knowledge.ts). Never touches the live stack.
#
#   python run-leads-one-source-lab.py --subnet <x.y.z.0/24> --owner <wt-id> --evidence <empty dir> [--base <ob1 ref>] [--only red,compare,time,mutants]
#
# One database container from the real initdb chain on an --internal network (2 CPUs, no published port), seeded twice by
# leads-one-source-seed.sql: database "small" (same branches; old against new, row for row) and "openbrain" (live size; times and
# plans). leads-one-source-lab.ts runs in a stock deno container on that network, with a deno cache filled here by the host's deno
# (needs deno on PATH). Steps: compare; time and plans with NO table statistics (old = red, new), the same after ANALYZE; mutants
# (leads-one-source-mutants.json: each must make compare or time fail; "time-z" = timed as the caller with no runs). Exit 0 = every check passed.
import argparse, json, os, re, shutil, subprocess, sys, tempfile, time

CT = os.path.dirname(os.path.abspath(__file__))
WB = os.path.dirname(CT)
DOCKER_DIR = os.path.dirname(WB)
OB1 = os.path.dirname(DOCKER_DIR)
ap = argparse.ArgumentParser()
ap.add_argument("--subnet", required=True)
ap.add_argument("--owner", required=True)
ap.add_argument("--evidence", required=True)
ap.add_argument("--base", default="4f5488ab")  # the base of this item: version 16 integrated + the last rw-db-query-timeout repair
ap.add_argument("--pg-image", default="pgvector/pgvector:pg16")
ap.add_argument("--deno-image", default="denoland/deno:2.3.3")
ap.add_argument("--only", default="compare,time,mutants")
ap.add_argument("--mutant", default="", help="only these mutants (comma list)")
ap.add_argument("--keep", action="store_true", help="leave the database, the network and the temp folder (a developer's loop)")
a = ap.parse_args()
if not re.match(r"^\d+\.\d+\.\d+\.0/24$", a.subnet) or a.subnet.startswith(("192.168.", "10.250.97.", "10.251.88.")):
    sys.exit("REFUSED: subnet")
steps = a.only.split(",")
os.makedirs(a.evidence, exist_ok=True)
if os.listdir(a.evidence):
    sys.exit("REFUSED: --evidence is not empty")

tag = "leads1-%d" % os.getpid()
net, db = tag + "-net", tag + "-db"
label = "ai-stack.harness.owner=" + a.owner
tmp = tempfile.mkdtemp(prefix=tag + "-")
failed = []


def sh(args, check=True, env=None, timeout=900):
    r = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=timeout)
    if check and r.returncode:
        raise RuntimeError("%s\n%s%s" % (" ".join(args[:6]), r.stdout[-3000:], r.stderr[-3000:]))
    return r


def save(name, text):
    with open(os.path.join(a.evidence, name), "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def check(ok, what):
    print(("  PASS  " if ok else "  FAIL  ") + what, flush=True)
    if not ok:
        failed.append(what)


def psql(base, *args):
    return sh(["docker", "exec", db, "psql", "-U", "postgres", "-d", base, "-X", "-v", "ON_ERROR_STOP=1", *args]).stdout


def lab(base, new_wb, mode_args, extra_env=(), name="x", caller="user-a"):
    args = ["docker", "run", "--rm", "--name", tag + "-" + name, "--label", label, "--network", net, "--cpus", "2", "--memory", "1g",
            "-v", new_wb + ":/app:ro", "-v", os.path.join(tmp, "base", "docker", "workbench") + ":/base:ro",
            "-v", CT + ":/ct:ro", "-v", os.path.join(OB1, "recipes") + ":/recipes:ro", "-v", os.path.join(tmp, "deno") + ":/deno-dir",
            "-v", a.evidence + ":/ev", "-e", "DB_HOST=" + db, "-e", "DB_PASSWORD=labpw", "-e", "DB_NAME=" + base, "-e", "CALLER=" + caller]
    for e in extra_env:
        args += ["-e", e]
    args += [a.deno_image, "run", "--cached-only", "--no-lock", "--no-check", "--allow-env", "--allow-net", "--allow-read", "--allow-write",
             "--config", "/app/deno.json", "/ct/leads-one-source-lab.ts", *mode_args]
    r = sh(args, check=False, timeout=1800)
    return r.returncode, r.stdout + (("\n[exit %d]\n%s" % (r.returncode, r.stderr[-4000:])) if r.returncode else "")


try:
    print("== leads-one-source lab  owner=%s  net=%s  base=%s  evidence=%s" % (a.owner, net, a.base, a.evidence))
    # the base tree (old leads) and a deno cache for both trees' imports
    os.makedirs(os.path.join(tmp, "base"))
    sh(["git", "-C", OB1, "archive", "--format=tar", "-o", os.path.join(tmp, "base.tar"), a.base, "docker/workbench"])
    shutil.unpack_archive(os.path.join(tmp, "base.tar"), os.path.join(tmp, "base"))
    env = dict(os.environ, DENO_DIR=os.path.join(tmp, "deno"))
    sh([shutil.which("deno"), "cache", "--no-lock", "--config", os.path.join(WB, "deno.json"), os.path.join(CT, "leads-one-source-lab.ts"),
        os.path.join(WB, "src", "contracts", "repo", "knowledge.ts")], env=env)
    # the initdb chain, as docker-compose.yml mounts it
    initdb = os.path.join(tmp, "initdb")
    os.makedirs(initdb)
    with open(os.path.join(DOCKER_DIR, "docker-compose.yml"), encoding="utf-8") as f:
        chain = re.findall(r"(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)", f.read())
    for src, dst in chain:
        shutil.copy(os.path.join(DOCKER_DIR, src), os.path.join(initdb, dst))
    sh(["docker", "network", "create", "--driver", "bridge", "--internal", "--subnet", a.subnet, "--label", label, net])
    sh(["docker", "run", "-d", "--name", db, "--label", label, "--network", net, "--cpus", "2", "--memory", "2g", "--shm-size", "256m",
        "-e", "POSTGRES_PASSWORD=labpw", "-e", "POSTGRES_DB=openbrain", "-v", initdb + ":/docker-entrypoint-initdb.d:ro", a.pg_image])
    for _ in range(180):
        r = sh(["docker", "logs", db], check=False)
        if "PostgreSQL init process complete" in r.stdout + r.stderr and sh(["docker", "exec", db, "pg_isready", "-h", "127.0.0.1"], check=False).returncode == 0:
            break
        time.sleep(2)
    else:
        raise RuntimeError("the database did not start")
    log = sh(["docker", "logs", db])
    check("ERROR:" not in log.stdout + log.stderr, "the initdb chain ran without an ERROR (%d migrations)" % len(chain))
    psql("postgres", "-c", "CREATE DATABASE small TEMPLATE openbrain")
    sh(["docker", "cp", os.path.join(CT, "leads-one-source-seed.sql"), db + ":/tmp/seed.sql"])
    out = psql("small", "-v", "ntrail=2100", "-v", "njobs=400", "-v", "nsources=800", "-f", "/tmp/seed.sql")
    out += psql("openbrain", "-f", "/tmp/seed.sql")
    save("seed.log", out)
    print(out.strip()[-700:])

    if "compare" in steps:
        rc, out = lab("small", WB, ["compare", "/base/src", "/app/src"], name="compare")
        save("compare.log", out)
        print(out.strip()[-1500:])
        check(rc == 0, "old and new give the same answers, order included (small seed)")

    if "time" in steps:
        for stats in ("no-statistics", "analyzed"):
            if stats == "analyzed":
                psql("openbrain", "-c", "ANALYZE")
            n = psql("openbrain", "-At", "-c", "SELECT count(*) FROM pg_statistic s JOIN pg_class c ON c.oid = s.starelid WHERE c.relname = 'research_job_events'").strip()
            check((n == "0") == (stats == "no-statistics"), "%s: research_job_events has %s statistics rows" % (stats, n))
            for who, src, red in (("old", "/base/src", True), ("new", "/app/src", False)):
                rc, out = lab("openbrain", WB, ["time", src], name="time")
                save("time-%s-%s.log" % (who, stats), out)
                print("-- %s, %s\n%s" % (who, stats, out.strip()))
                if red:
                    check(rc != 0 and "statement timeout" in out, "RED (%s): the old statement runs into its limit" % stats)
                else:
                    check(rc == 0, "%s: every case of the new statement under 1 s" % stats)
                if not red:
                    # callers who see less of the runs (another user; someone with none of their own)
                    for c in ("user-b", "user-z"):
                        rc, out = lab("openbrain", WB, ["time", src], name="time", caller=c)
                        save("time-%s-%s-%s.log" % (who, c, stats), out)
                        print("-- %s as %s, %s\n%s" % (who, c, stats, out.strip()))
                        check(rc == 0, "%s: every case under 1 s as %s too" % (stats, c))
                if not red:
                    rc, out = lab("openbrain", WB, ["calls", src], name="calls")
                    save("calls-%s.log" % stats, out)
                    print(out.strip())
                    check(rc == 0, "%s: the job rule is asked for the rows the answer takes, not for every job" % stats)
                extra = ["no-lead", "500", "no-source-id"] if red else []
                rc, out = lab("openbrain", WB, ["explain", src, "/ev/explain-%s-%s.txt" % (who, stats), *extra], name="explain")
                save("explain-%s-%s.log" % (who, stats), out)

    if "mutants" in steps:
        with open(os.path.join(CT, "leads-one-source-mutants.json"), encoding="utf-8") as f:
            mutants = json.load(f)
        if a.mutant:
            mutants = [m for m in mutants if m["name"] in a.mutant.split(",")]
        if any(m["kill"] == "calls" for m in mutants):
            rc, out = lab("openbrain", WB, ["calls", "/app/src"], name="calls")
            save("calls-mutants-base.log", out)
            check(rc == 0, "calls: the real code passes (%s)" % out.strip())
        for m in mutants:
            tree = os.path.join(tmp, "m-" + m["name"])
            shutil.copytree(os.path.join(WB, "src"), os.path.join(tree, "src"), ignore=shutil.ignore_patterns("node_modules"))
            shutil.copy(os.path.join(WB, "deno.json"), tree)
            path = os.path.join(tree, "src", "contracts", "repo", "knowledge.ts")
            with open(path, encoding="utf-8", newline="") as f:
                text = f.read().replace("\r\n", "\n")
            for e in m["edits"]:
                if text.count(e["find"]) != 1:
                    raise RuntimeError("%s: the find text occurs %d times" % (m["name"], text.count(e["find"])))
                text = text.replace(e["find"], e["replace"])
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
            if m["kill"] == "compare":
                rc, out = lab("small", tree, ["compare", "/base/src", "/app/src"], name="mutant")
            elif m["kill"] == "calls":
                rc, out = lab("openbrain", tree, ["calls", "/app/src"], name="mutant")
            else:
                rc, out = lab("openbrain", tree, ["time", "/app/src"], name="mutant", caller="user-z" if m["kill"] == "time-z" else "user-a")
            save("mutant-%s.log" % m["name"], out)
            judged = ("differing answers" in out or "DIFF" in out or "cannot cast" in out or "invalid input syntax" in out) if m["kill"] == "compare" else (" asked " in out if m["kill"] == "calls" else " ms" in out)
            check(rc != 0 and judged, "mutant %s killed: %s" % (m["name"], m["what"]))
finally:
    if a.keep:
        print("KEPT: db=%s net=%s tmp=%s" % (db, net, tmp))
    else:
        sh(["docker", "rm", "-f", "-v", db], check=False)
        sh(["docker", "network", "rm", net], check=False)
        shutil.rmtree(tmp, ignore_errors=True)
print("RESULT: %s" % ("PASS" if not failed else "FAIL (%d)" % len(failed)))
sys.exit(1 if failed else 0)

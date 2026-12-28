#!/usr/bin/env python3
# run-own-runs-lab.py (rw-own-runs-complete): the disposable lab for "which runs are mine, and private reports staying their
# owner's". Never touches the live stack.
#
#   python run-own-runs-lab.py --subnet <x.y.z.0/24> --owner <wt-id> --evidence <empty dir> --image <built workbench image>
#                              [--base <ob1 ref>] [--only red,check,speed,mutants] [--mutant name,name]
#
# One database container from the real initdb chain on an --internal network, and the lab (own-runs-lab.ts) in the built
# workbench image with the source tree under test mounted over /app/src. Steps: red (the base tree: must FAIL), check (this tree:
# must PASS), speed (the runs list at live size, base then this tree: at most 20 percent slower), mutants (own-runs-mutants.json:
# each must make check FAIL). 3 CPUs in all. Exit 0 = every step as expected.
import argparse, json, os, re, shutil, subprocess, sys, tempfile, time

CT = os.path.dirname(os.path.abspath(__file__))
WB = os.path.dirname(CT)
DOCKER_DIR = os.path.dirname(WB)
OB1 = os.path.dirname(DOCKER_DIR)
ap = argparse.ArgumentParser()
ap.add_argument("--subnet", required=True)
ap.add_argument("--owner", required=True)
ap.add_argument("--evidence", required=True)
ap.add_argument("--image", required=True)
ap.add_argument("--base", default="09295d28")
ap.add_argument("--pg-image", default="pgvector/pgvector:pg16")
ap.add_argument("--only", default="red,check,speed,mutants")
ap.add_argument("--mutant", default="")
a = ap.parse_args()
if not re.match(r"^\d+\.\d+\.\d+\.0/24$", a.subnet) or a.subnet.startswith(("192.168.", "10.250.97.", "10.251.88.")):
    sys.exit("REFUSED: subnet")
steps = a.only.split(",")
os.makedirs(a.evidence, exist_ok=True)
if os.listdir(a.evidence):
    sys.exit("REFUSED: --evidence is not empty")

tag = "ownruns-%d" % os.getpid()
net, db = tag + "-net", tag + "-db"
label = "ai-stack.harness.owner=" + a.owner
tmp = tempfile.mkdtemp(prefix=tag + "-")
failed = []


def sh(args, check=True, timeout=900):
    r = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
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


databases = 0


def lab(src, mode):
    """one run of the lab on a database of its own, made from the initdb chain's result"""
    global databases
    databases += 1
    name = "lab%d" % databases
    psql("postgres", "-c", "CREATE DATABASE %s TEMPLATE openbrain" % name)
    args = ["docker", "run", "--rm", "--name", tag + "-lab", "--label", label, "--network", net, "--cpus", "1.5", "--memory", "1500m",
            "-v", src + ":/app/src:ro", "-v", CT + ":/ct:ro", "-v", os.path.join(OB1, "recipes") + ":/recipes:ro",
            "-v", os.path.join(OB1, "integrations", "research-service") + ":/rs:ro",
            "-v", os.path.join(OB1, "integrations", "kubernetes-deployment") + ":/kd:ro",
            "-e", "LAB_DB_HOST=" + db, "-e", "LAB_DB_PASSWORD=labpw", "-e", "LAB_DB_NAME=" + name,
            "--entrypoint", "deno", a.image, "run", "--cached-only", "--no-check", "-A",
            "--config", "/app/deno.json", "/ct/own-runs-lab.ts", mode, "/app/src"]
    r = sh(args, check=False, timeout=1200)
    psql("postgres", "-c", "DROP DATABASE %s WITH (FORCE)" % name)
    return r.returncode, r.stdout + (("\n[exit %d]\n%s" % (r.returncode, r.stderr[-6000:])) if r.returncode else "")


try:
    print("== own-runs lab  owner=%s  net=%s  base=%s  evidence=%s" % (a.owner, net, a.base, a.evidence))
    base_dir = os.path.join(tmp, "base")
    os.makedirs(base_dir)
    sh(["git", "-C", OB1, "archive", "--format=tar", "-o", os.path.join(tmp, "base.tar"), a.base, "docker/workbench/src"])
    shutil.unpack_archive(os.path.join(tmp, "base.tar"), base_dir)
    base_src = os.path.join(base_dir, "docker", "workbench", "src")
    initdb = os.path.join(tmp, "initdb")
    os.makedirs(initdb)
    with open(os.path.join(DOCKER_DIR, "docker-compose.yml"), encoding="utf-8") as f:
        chain = re.findall(r"(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)", f.read())
    for src, dst in chain:
        shutil.copy(os.path.join(DOCKER_DIR, src), os.path.join(initdb, dst))
    sh(["docker", "network", "create", "--driver", "bridge", "--internal", "--subnet", a.subnet, "--label", label, net])
    sh(["docker", "run", "-d", "--name", db, "--label", label, "--network", net, "--cpus", "1.5", "--memory", "2g", "--shm-size", "256m",
        "-e", "POSTGRES_PASSWORD=labpw", "-e", "POSTGRES_DB=openbrain", "-v", initdb + ":/docker-entrypoint-initdb.d:ro", a.pg_image])
    for _ in range(180):
        r = sh(["docker", "logs", db], check=False)
        if "PostgreSQL init process complete" in r.stdout + r.stderr and sh(["docker", "exec", db, "pg_isready", "-h", "127.0.0.1"], check=False).returncode == 0:
            break
        time.sleep(2)
    else:
        raise RuntimeError("the database did not start")
    log = sh(["docker", "logs", db])
    check("ERROR:" not in log.stdout + log.stderr, "the initdb chain ran without an ERROR (%d files)" % len(chain))

    # the production role shape: ob_app_memory exists (a member of service_role) and the slots that skip their grants while it
    # is absent run again, in chain order (as ob-workbench-role.ps1 and run-owner-slot.ps1 do for the other labs)
    psql("openbrain", "-c", "CREATE ROLE ob_app_memory LOGIN PASSWORD 'labpw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role")
    again = [dst for src, dst in chain if re.search(r"ob_app_memory'\)|rolname = 'ob_app_memory'", open(os.path.join(DOCKER_DIR, src), encoding="utf-8").read())]
    # an older slot run again puts its own text of a function back over a newer one: save every function first and restore
    # those the re-run changed, so the lab ends on the chain's current schema
    psql("openbrain", "-c", "CREATE TABLE lab_fn_saved AS SELECT p.oid::regprocedure::text AS fn, pg_get_functiondef(p.oid) AS def "
                            "FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.probin IS NULL")
    for dst in sorted(again):
        psql("openbrain", "-q", "-f", "/docker-entrypoint-initdb.d/" + dst)
    changed = ("lab_fn_saved s JOIN pg_proc p ON p.oid::regprocedure::text = s.fn AND p.pronamespace = 'public'::regnamespace "
               "WHERE pg_get_functiondef(p.oid) <> s.def")
    psql("openbrain", "-c", "DO $x$ DECLARE r RECORD; BEGIN FOR r IN SELECT s.def FROM " + changed + " LOOP EXECUTE r.def; END LOOP; END $x$")
    check(psql("openbrain", "-At", "-c", "SELECT count(*) FROM " + changed).strip() == "0"
          and psql("openbrain", "-At", "-c", "SELECT pg_get_functiondef('public.research_job_report_owner(uuid)'::regprocedure) LIKE '%rw-personal-reports-private%'").strip() == "t",
          "after the slots run again every function has the chain's last text (research_job_report_owner: slot 796)")
    psql("openbrain", "-c", "DROP TABLE lab_fn_saved")
    print("  slots run again with ob_app_memory there: " + ", ".join(sorted(again)))

    if "red" in steps:
        rc, out = lab(base_src, "check")
        save("red-base.log", out)
        print(out.strip())
        check(rc != 0 and "RESULT FAIL" in out, "RED: the base tree fails the cases")
    if "check" in steps:
        rc, out = lab(os.path.join(WB, "src"), "check")
        save("check.log", out)
        print(out.strip())
        check(rc == 0 and "RESULT PASS" in out, "this tree passes every case")
    if "speed" in steps:
        medians = {}
        for who, src in (("base", base_src), ("new", os.path.join(WB, "src"))):
            rc, out = lab(src, "speed")
            save("speed-%s.log" % who, out)
            medians[who] = dict(re.findall(r"TIME (\S+) median_ms=(\d+)", out))
            print(who, medians[who], "" if rc == 0 else out[-2000:])
        for c, m in medians.get("new", {}).items():
            b = int(medians["base"].get(c, 0))
            check(b > 0 and int(m) <= b * 1.2, "speed for %s: %s ms against %s ms on the base (limit +20 percent)" % (c, m, b))
    if "mutants" in steps:
        with open(os.path.join(CT, "own-runs-mutants.json"), encoding="utf-8") as f:
            mutants = json.load(f)
        if a.mutant:
            mutants = [m for m in mutants if m["name"] in a.mutant.split(",")]
        for m in mutants:
            tree = os.path.join(tmp, "m-" + m["name"])
            shutil.copytree(os.path.join(WB, "src"), tree, ignore=shutil.ignore_patterns("node_modules"))
            path = os.path.join(tree, *m["file"].split("/"))
            with open(path, encoding="utf-8", newline="") as f:
                text = f.read().replace("\r\n", "\n")
            if text.count(m["find"]) != 1:
                check(False, "mutant %s: the find text occurs %d times" % (m["name"], text.count(m["find"])))
                continue
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(text.replace(m["find"], m["replace"]))
            rc, out = lab(tree, "check")
            save("mutant-%s.log" % m["name"], out)
            fails = [l for l in out.splitlines() if l.startswith("  FAIL")]
            print("  %s: %d FAIL lines; first: %s" % (m["name"], len(fails), fails[0][:200] if fails else "-"))
            check(rc != 0 and "RESULT FAIL" in out and fails, "mutant %s killed: %s" % (m["name"], m["what"]))
finally:
    sh(["docker", "rm", "-f", tag + "-lab"], check=False)
    sh(["docker", "rm", "-f", "-v", db], check=False)
    sh(["docker", "network", "rm", net], check=False)
    shutil.rmtree(tmp, ignore_errors=True)
print("RESULT: %s" % ("PASS" if not failed else "FAIL (%d)" % len(failed)))
sys.exit(1 if failed else 0)

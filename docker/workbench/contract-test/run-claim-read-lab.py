#!/usr/bin/env python3
# run-claim-read-lab.py (rw-claim-read): the disposable lab of GET contract/claims/{id}. Never touches the live stack.
#
#   python run-claim-read-lab.py --subnet <x.y.z.0/24> --owner <wt-id> --evidence <empty dir> --image <workbench TEST image>
#                                [--base <ob1 ref>] [--only red,check,mutants] [--mutant CR-M1,CR-M2]
#
# One database container from the real initdb chain on an --internal network, and the integration test
# (src/contracts/claim_read_integration_test.ts) in the built test image with a source tree mounted over /app/src, each run on a
# database of its own. Steps: red (the base tree with this item's test and schema: must FAIL), check (this tree: every case
# passes), mutants (claim-read-mutants.json: each must make the check FAIL). 3 CPUs in all. Exit 0 = every step as expected.
import argparse, json, os, re, shutil, subprocess, sys, tempfile, time

CT = os.path.dirname(os.path.abspath(__file__))
WB = os.path.dirname(CT)
DOCKER_DIR = os.path.dirname(WB)
OB1 = os.path.dirname(DOCKER_DIR)
TEST = "contracts/claim_read_integration_test.ts"
TESTS = (TEST, "contracts/claim_read_app_integration_test.ts", "contracts/claim_read_test.ts")
ap = argparse.ArgumentParser()
ap.add_argument("--subnet", required=True)
ap.add_argument("--owner", required=True)
ap.add_argument("--evidence", required=True)
ap.add_argument("--image", required=True)
ap.add_argument("--base", default="09295d28")
ap.add_argument("--pg-image", default="pgvector/pgvector:pg16")
ap.add_argument("--only", default="red,check,mutants")
ap.add_argument("--old", default="261d7e50", help="the code of the previous attempt: step 'old' runs this tree's tests over it")
ap.add_argument("--mutant", default="")
a = ap.parse_args()
if not re.match(r"^\d+\.\d+\.\d+\.0/24$", a.subnet) or a.subnet.startswith(("192.168.", "172.", "10.250.97.", "10.251.88.")):
    sys.exit("REFUSED: subnet")
os.makedirs(a.evidence, exist_ok=True)
if os.listdir(a.evidence):
    sys.exit("REFUSED: --evidence is not empty")

tag = "claimread-%d" % os.getpid()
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


def run(src):
    """one run of the integration test on a database of its own; (exit, output, passed, failed case names)"""
    global databases
    databases += 1
    name = "lab%d" % databases
    psql("postgres", "-c", "CREATE DATABASE %s TEMPLATE openbrain" % name)
    psql("postgres", "-c", "GRANT CONNECT ON DATABASE %s TO ob_workbench" % name)
    # the test names the database "openbrain": the copy takes that name for the run
    psql("postgres", "-c", "ALTER DATABASE openbrain RENAME TO openbrain_template")
    psql("postgres", "-c", "ALTER DATABASE %s RENAME TO openbrain" % name)
    try:
        r = sh(["docker", "run", "--rm", "--name", tag + "-lab", "--label", label, "--network", net, "--cpus", "1.5", "--memory", "1500m",
                "-v", src + ":/app/src:ro", "-v", os.path.join(OB1, "recipes") + ":/recipes:ro",
                "-e", "CONTRACT_TEST_DB_HOST=" + db, "-e", "CONTRACT_TEST_DB_USER=ob_workbench", "-e", "CONTRACT_TEST_DB_PASSWORD=labpw",
                "-e", "CR_ADMIN_USER=postgres", "-e", "CR_ADMIN_PASSWORD=labpw", "-e", "CR_APP_USER=ob_app_memory", "-e", "CR_APP_PASSWORD=labpw",
                "--entrypoint", "deno", a.image, "test", "--cached-only", "--no-check", "--allow-net", "--allow-env", "--allow-read", "--allow-write", "--allow-run",
                *["src/" + t for t in TESTS]], check=False, timeout=1200)
    finally:
        psql("postgres", "-c", "DROP DATABASE openbrain WITH (FORCE)")
        psql("postgres", "-c", "ALTER DATABASE openbrain_template RENAME TO openbrain")
    out = re.sub(r"\x1b\[[0-9;]*m", "", r.stdout + ("\n" + r.stderr if r.returncode else ""))
    total = re.search(r"(?:ok|FAILED) \| (\d+) passed(?: \(\d+ steps?\))? \| (\d+) failed", out)
    cases = sorted(set(re.findall(r"^(CR\d+)[^\n]*\.\.\. FAILED", out, re.M)), key=lambda c: int(c[2:]))
    return r.returncode, out, (int(total.group(1)), int(total.group(2))) if total else None, cases


try:
    print("== claim-read lab  owner=%s  net=%s  base=%s  image=%s" % (a.owner, net, a.base, a.image))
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

    # the production role shape (as run-own-runs-lab.py): ob_app_memory exists and the slots that skip their grants while it is
    # absent run again, in chain order; a function an older slot puts back is restored; the workbench logs in as ob_workbench
    psql("openbrain", "-c", "CREATE ROLE ob_app_memory LOGIN PASSWORD 'labpw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role")
    again = [dst for src, dst in chain if re.search(r"ob_app_memory'\)|rolname = 'ob_app_memory'", open(os.path.join(DOCKER_DIR, src), encoding="utf-8").read())]
    psql("openbrain", "-c", "CREATE TABLE lab_fn_saved AS SELECT p.oid::regprocedure::text AS fn, pg_get_functiondef(p.oid) AS def "
                            "FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.probin IS NULL")
    for dst in sorted(again):
        psql("openbrain", "-q", "-f", "/docker-entrypoint-initdb.d/" + dst)
    changed = ("lab_fn_saved s JOIN pg_proc p ON p.oid::regprocedure::text = s.fn AND p.pronamespace = 'public'::regnamespace "
               "WHERE pg_get_functiondef(p.oid) <> s.def")
    psql("openbrain", "-c", "DO $x$ DECLARE r RECORD; BEGIN FOR r IN SELECT s.def FROM " + changed + " LOOP EXECUTE r.def; END LOOP; END $x$")
    check(psql("openbrain", "-At", "-c", "SELECT count(*) FROM " + changed).strip() == "0", "after the slots run again every function has the chain's last text")
    psql("openbrain", "-c", "DROP TABLE lab_fn_saved")
    psql("openbrain", "-c", "ALTER ROLE ob_workbench PASSWORD 'labpw'")
    check(psql("openbrain", "-At", "-c", "SELECT pg_has_role('ob_workbench', 'ob_app_memory', 'MEMBER')").strip() == "t", "ob_workbench is a member of ob_app_memory")

    steps = a.only.split(",")
    if "red" in steps:
        base_dir = os.path.join(tmp, "base")
        os.makedirs(base_dir)
        sh(["git", "-C", OB1, "archive", "--format=tar", "-o", os.path.join(tmp, "base.tar"), a.base, "docker/workbench/src"])
        shutil.unpack_archive(os.path.join(tmp, "base.tar"), base_dir)
        base_src = os.path.join(base_dir, "docker", "workbench", "src")
        for f in TESTS + ("contracts/schemas/claim_read.ts",):
            shutil.copy(os.path.join(WB, "src", *f.split("/")), os.path.join(base_src, *f.split("/")))
        rc, out, total, cases = run(base_src)
        save("red-base.log", out)
        print("  red on base: exit %d, passed/failed %s, failing %s" % (rc, total, " ".join(cases)))
        check(rc != 0 and bool(cases), "RED: the base tree fails the cases")
    if "old" in steps:
        old_dir = os.path.join(tmp, "old")
        os.makedirs(old_dir)
        sh(["git", "-C", OB1, "archive", "--format=tar", "-o", os.path.join(tmp, "old.tar"), a.old, "docker/workbench/src"])
        shutil.unpack_archive(os.path.join(tmp, "old.tar"), old_dir)
        old_src = os.path.join(old_dir, "docker", "workbench", "src")
        for f in TESTS:
            shutil.copy(os.path.join(WB, "src", *f.split("/")), os.path.join(old_src, *f.split("/")))
        rc, out, total, cases = run(old_src)
        save("red-old.log", out)
        print("  red on %s: exit %d, passed/failed %s, failing %s" % (a.old, rc, total, " ".join(cases)))
        check(rc != 0 and bool(cases), "RED: the previous attempt's code fails the new cases")
    if "check" in steps:
        rc, out, total, cases = run(os.path.join(WB, "src"))
        save("check.log", out)
        print(out[-6000:] if rc else "\n".join(l for l in out.splitlines() if re.match(r"CR\d|ok \||CR\d+ ", l)))
        print("  this tree: exit %d, passed/failed %s" % (rc, total))
        check(rc == 0 and total is not None and total[0] >= 34 and total[1] == 0, "this tree passes every case")
    if "mutants" in steps:
        with open(os.path.join(CT, "claim-read-mutants.json"), encoding="utf-8") as f:
            mutants = json.load(f)
        if a.mutant:
            mutants = [m for m in mutants if m["name"].split()[0] in a.mutant.split(",")]
        for m in mutants:
            mid = m["name"].split()[0]
            tree = os.path.join(tmp, "m-" + mid)
            shutil.copytree(os.path.join(WB, "src"), tree)
            applied = True
            for e in m["edits"]:
                path = os.path.join(tree, *e["file"].split("/"))
                with open(path, encoding="utf-8", newline="") as f:
                    text = f.read().replace("\r\n", "\n")
                if text.count(e["find"]) != 1:
                    check(False, "mutant %s: the find text occurs %d times" % (mid, text.count(e["find"])))
                    applied = False
                    break
                with open(path, "w", encoding="utf-8", newline="\n") as f:
                    f.write(text.replace(e["find"], e["replace"]))
            if not applied:
                continue
            rc, out, total, cases = run(tree)
            save("mutant-%s.log" % mid, out)
            check(rc != 0 and bool(cases), "mutant killed - %s  [red: %s]" % (m["name"], " ".join(cases) or "none"))
finally:
    sh(["docker", "rm", "-f", tag + "-lab"], check=False)
    sh(["docker", "rm", "-f", "-v", db], check=False)
    sh(["docker", "network", "rm", net], check=False)
    shutil.rmtree(tmp, ignore_errors=True)
print("RESULT: %s" % ("PASS" if not failed else "FAIL (%d)" % len(failed)))
sys.exit(1 if failed else 0)

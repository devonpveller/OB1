#!/usr/bin/env python3
"""rw-db-query-timeout: the mutants. Each one changes ONE thing in the shipped code, runs the unit tests of the item and must turn at least one red.

    python contract-test/run-query-timeout-mutants.py [--deno deno] [--only M3] [--tests src/db/query_timeout_test.ts]

A file is changed in place, the test run happens, the file is put back byte for byte in a finally block, and the script checks the sha of every
touched file at the end. Nothing else is touched. Exit 0 = every mutant was killed (the real tree is green, each mutant is red).
The anchor's three are M1-M3; the rest are this item's own guards.
"""
import argparse, hashlib, os, subprocess, sys

HANG_SECONDS = 60  # the green run takes about 6 s
WB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POOL = "src/db/resilient_pool.ts"
MUTANTS = [
    # id, file, (old, new), what it breaks, the guard that must notice
    ("M1", POOL, ("          }, limit + this.#grace);\n        });\n        deadline.catch(() => {});", "          }, 2_000_000_000);\n        });\n        deadline.catch(() => {});"),
     "the bound is removed: the deadline never fires", "T1 T2 T6 T8"),
    ("M2", POOL, ("        const deadline = new Promise<never>((_, reject) => {\n          timer = setTimeout(() => {", "        const deadline = new Promise<never>((_, reject) => {\n          if (!/^\\s*(\\/\\*.*?\\*\\/\\s*)?SELECT/is.test(text)) return;\n          timer = setTimeout(() => {"),
     "the bound applies only to reads (a statement that is not a SELECT is never cut)", "T2 T6"),
    ("M3", POOL, ("            reject(new DbTimeoutError(limit, tagOf(text)));", "            reject(new DbTimeoutError(limit, tagOf(text)));\n            void orig(...a).catch(() => {}); // the write is sent again"),
     "a timeout sends the statement again", "T2"),
    ("M4", POOL, ("        const limit = limitOf(text, this.#limits, this.#queryMs);", "        const limit = this.#queryMs;"),
     "limit tags are ignored: every long statement gets the default", "T3 T4"),
    ("M5", POOL, ("    if (st.serverMs === want || NO_SET.test(text)) return;", "    return;"),
     "the server limit is never set: a long statement is cancelled by the server's default", "T4"),
    ("M6", POOL, ("          if (ENDS_TX.test(text) && st.serverMs !== dfltServer) st.serverMs = undefined;\n          return r;", "          return r;"),
     "a rollback does not make the session limit unknown (the SET made inside the transaction is lost)", "T4"),
    ("M7", POOL, ("          if (isConnectionBroken(e)) st.broken = true;\n", ""),
     "a failed statement (a cut one included) is not marked broken: the generation is not retired", "T1"),
    ("M8", POOL, ("const NO_SET = /^\\s*(\\/\\*.*?\\*\\/\\s*)?(SET|RESET|COMMIT|ROLLBACK|ABORT|END|SAVEPOINT|RELEASE)\\b/is;", "const NO_SET = /^\\s*(\\/\\*.*?\\*\\/\\s*)?(SET|RESET)\\b/is;"),
     "a SET is sent in front of COMMIT / ROLLBACK", "T4"),
    ("M10", "src/db/limits.ts", ("export const CLIENT_GRACE_MS = 1_500;", "export const CLIENT_GRACE_MS = 0;"),
     "the client gives up at the same moment as the server cancels (no certain outcome)", "T9"),
    ("M11", "src/db/errors.ts", ("the connection was closed and the statement may or may not have been applied", "the connection was closed and the statement was not applied"),
     "the error says the write was not applied", "T2"),
    ("M12", "src/db/pool.ts", ("      options: { statement_timeout: String(QUERY_TIMEOUT_MS) },\n", ""),
     "a new connection does not start with the server limit", "T11"),
    ("M13", "src/textcheck/start.ts", ("if (e instanceof DbTimeoutError) throw e; ", ""),
     "twice() sends a write again after a timeout", "T12"),
    ("M14", POOL, ("        } finally {\n          clearTimeout(timer);\n        }\n      };\n    }", "        } finally {\n        }\n      };\n    }"),
     "the deadline timer is not cleared after an answer", "T7"),
    ("M15", "src/db/limits.ts", ("  scan: SCAN_QUERY_TIMEOUT_MS,\n", ""),
     "a limit that statements are tagged with does not exist", "T10"),
    ("M19", "src/db/pool_params.ts", (', jit: "off" }', ' }'),
     "jit is left on: a compile that cannot be interrupted overruns the server limit", "T11"),
    ("M16", "src/util/upload_store_worker.ts", ("    queryTimeoutMs: UPLOAD_QUERY_TIMEOUT_MS, // rw-db-query-timeout: a payload insert may take far longer than the general 10 s\n", ""),
     "the upload pool loses its own limit: a payload insert slower than 10 s is cut", "T13"),
    ("M17", "src/db/startup_step.ts", ("((e: unknown) => isOutage(e) || isCancelled(e))", "((e: unknown) => isOutage(e))"),
     "a start-up step the database cancelled is skipped at once instead of tried again", "S6"),
    ("M18", "src/db/startup_step.ts", ("export const isOutage = isConnectionBroken;", "export const isOutage = (e: unknown) => !(e instanceof PostgresError);"),
     "a second, different definition of outage in the start-up steps", "S6"),
]


def sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def run(deno, tests):
    # a mutant that makes a test wait for ever (the bound removed) is a mutant that is KILLED by the clock: the run is cut at HANG_SECONDS and counted red
    try:
        p = subprocess.run([deno, "test", "--no-check", "--allow-env", "--allow-read", "--allow-net", "--allow-write", *tests],
                           cwd=WB, capture_output=True, text=True, timeout=HANG_SECONDS)
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b"").decode("utf-8", "replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
        return 124, out + "\nT-hang ... FAILED (the run did not finish in %d s)" % HANG_SECONDS
    return p.returncode, (p.stdout + p.stderr)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--deno", default="deno")
    ap.add_argument("--only", default="")
    ap.add_argument("--tests", nargs="*", default=["src/db/query_timeout_test.ts", "src/db/startup_step_test.ts"])
    a = ap.parse_args()
    files = sorted({m[1] for m in MUTANTS})
    before = {f: sha(os.path.join(WB, f)) for f in files}
    code, out = run(a.deno, a.tests)
    print(f"real tree: {'green' if code == 0 else 'RED'}")
    bad = 0 if code == 0 else 1
    try:
        for mid, f, (old, new), what, guard in MUTANTS:
            if (a.only and a.only != mid):
                continue
            path = os.path.join(WB, f)
            with open(path, "rb") as fh:
                raw = fh.read()
            text = raw.decode("utf-8")
            if text.count(old) != 1:
                print(f"{mid}: the code to change was found {text.count(old)} times (expected 1): the mutant is stale")
                bad += 1
                continue
            try:
                with open(path, "wb") as fh:
                    fh.write(text.replace(old, new).encode("utf-8"))
                code, out = run(a.deno, a.tests)
            finally:
                with open(path, "wb") as fh:
                    fh.write(raw)
            failed = [l.split(" ... ")[0].strip() for l in out.splitlines() if "FAILED" in l and " ... " in l]
            killed = code != 0
            print(f"{mid}: {'killed' if killed else 'SURVIVED'}  {what}  [expected {guard}] red: {', '.join(x[:3] for x in failed) or '-'}")
            if not killed:
                bad += 1
    finally:
        for f in files:
            if sha(os.path.join(WB, f)) != before[f]:
                print(f"WARNING: {f} differs from before the run")
                bad += 1
    print("ALL KILLED" if bad == 0 else f"PROBLEMS: {bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

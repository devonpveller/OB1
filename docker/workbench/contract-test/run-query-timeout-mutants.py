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
    ("M1", POOL, ("          }, bound);\n        });\n        deadline.catch", "          }, 2_000_000_000);\n        });\n        deadline.catch"),
     "the bound is removed: the deadline never fires", "T1 T2 T6 T8"),
    ("M2", POOL, ("        const deadline = new Promise<never>((_, reject) => {\n          timer = setTimeout", "        const deadline = new Promise<never>((_, reject) => {\n          if (!/^\\s*(\\/\\*.*?\\*\\/\\s*)?SELECT/is.test(text)) return;\n          timer = setTimeout"),
     "the bound applies only to reads (a statement that is not a SELECT is never cut)", "T2 T6"),
    ("M3", POOL, ("            reject(new DbTimeoutError(bound, tagOf(text)));", "            reject(new DbTimeoutError(bound, tagOf(text)));\n            void orig(...a).catch(() => {}); // the write is sent again"),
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
    ("M12", "src/db/pool_params.ts", ("options: { statement_timeout: String(statementTimeoutMs), jit: \"off\" },", "options: { jit: \"off\" },"),
     "a new connection does not start with the server limit", "T11"),
    ("M13", "src/textcheck/start.ts", ("if (e instanceof DbTimeoutError) throw e; ", ""),
     "twice() sends a write again after a timeout", "T12"),
    ("M14", POOL, ("        } finally {\n          clearTimeout(timer);\n        }\n      };\n    }", "        } finally {\n        }\n      };\n    }"),
     "the deadline timer is not cleared after an answer (T16 counts the timers, so the verdict is the same on Deno 2.8 and 2.3.3)", "T16"),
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
    ("M20", POOL, ("        const a = encodeByteArgs(a0);", "        const a = a0;"),
     "a byte argument reaches the driver as a Uint8Array again (the driver's own 10 s encoding of a 32 MiB export blocks the thread)", "B5"),
    ("M26", "src/db/bytes_arg.ts", ("lo = \"0123456789abcdef\".charCodeAt(i & 15)", "lo = \"0123456789ABCDEF\".charCodeAt(i & 15)"),
     "the hex text differs from the driver's (upper case)", "B1"),
    ("M27", "src/db/bytes_arg.ts", ("for (let i = 0; i < b.length; i++) o16[i] = HEX[b[i]];", "const src = new Uint8Array(b.buffer); for (let i = 0; i < b.length; i++) o16[i] = HEX[src[i]];"),
     "a view with a byteOffset is encoded from the start of its buffer", "B1"),
    ("M21", POOL, ("            origEnd().catch(() => {}); // not awaited: a Terminate written to a dead peer can stall\n", ""),
     "the cut connection is not closed at the deadline (only when the caller releases it)", "T15"),
    ("M22", "src/contracts/repo/derived_unlinked.ts", ("(await db.query<{ id: string }>(`/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE(", "(await db.query<{ id: string }>(`WITH ${HIDDEN_RUN_SETS_CTE("),
     "the tag of the hidden-reports read (test 1, D2) is removed", "L1"),
    ("M23", "src/repositories/sources.ts", ("`/*limit:scan*/ SELECT id, title, url, content_type FROM public.sources", "`SELECT id, title, url, content_type FROM public.sources"),
     "the tag of the sources search is removed", "L2"),
    ("M24", "src/repositories/notes.ts", ("`/*limit:scan*/ SELECT t.raw, w.slug", "`SELECT t.raw, w.slug"),
     "the tag of the note-save link lookup (test 1, D1) is removed", "L2"),
    ("M28", "src/contracts/repo/ideas.ts", ("`/*limit:scan*/ SELECT COALESCE(l.source_id, a.found_via)::text AS from_id", "`SELECT COALESCE(l.source_id, a.found_via)::text AS from_id"),
     "the tag of the found-via read of an idea (test 3 round 6: 7.5 s at 3,000 jobs and 1,500 revisions) is removed", "L2"),
    ("M29", "src/util/structured-note-check.ts", ("      if (isOutcomeUnknown(e)) {", "      if (false as boolean) {"),
     "a row write the database did not answer undoes the note file again (review 1, B1)", "O2"),
    ("M30", "src/documents/seed.ts", ("  if (isOutcomeUnknown(e)) {", "  if (false as boolean) {"),
     "a seed whose transaction was not answered deletes its document again (review 1, B2)", "O3"),
    ("M31", "src/batch/runner.ts", ("isOutcomeUnknown(e) ? OUTCOME_UNKNOWN_TEXT : FAIL.failed", "FAIL.failed"),
     "an unknown outcome says 'could not be added to the Library' again (follow-up 1)", "runner"),
    ("M32", "src/batch/runner.ts", ("status NOT IN ('cancelled', 'done')`, [id", "status <> 'cancelled'`, [id"),
     "the batch runner's failed-state update can turn a done job into failed again", "runner"),
    ("M33", "src/data_export/jobs.ts", (" AND owner_sub = $2 AND state <> 'ready'`", "`"),
     "an export that became ready can be set failed again (the sweep then never deletes its file)", "O5"),
    ("M34", "src/repositories/import.ts", ("status NOT IN ('cancelled', 'done', 'held')", "status <> 'cancelled'"),
     "the import pipeline's failJob can turn a done job into failed again", "O5"),
    ("M35", "src/textcheck/start.ts", ("if (e instanceof DbTimeoutError) throw e;", "if (e instanceof Error) throw e;"),
     "a lost connection is not sent again: the first research start after a database restart ends in StartNotNoted (test 5, D1)", "O4"),
    ("M36", "src/routes/sources.ts", ("\"the source could not be re-fetched\", \"sources\", c.req.method)", "\"the source could not be re-fetched\", \"sources\")"),
     "the re-fetch route stops handing its method to publicError: an unknown outcome is answered 'could not be re-fetched' again (test 5, D2)", "O6"),
    ("M37", "src/routes/sources.ts", ("\"the upload could not be extracted or saved\", \"sources\", c.req.method)", "\"the upload could not be extracted or saved\", \"sources\")"),
     "the replace-from-upload route: an unknown outcome is answered 500 again instead of 503 (the tester's X13)", "O6"),
    ("M38", "src/routes/notes.ts", ("\"the note could not be moved\", \"notes\", c.req.method)", "\"the note could not be moved\", \"notes\")"),
     "a notes route's catch stops handing its method", "O6"),
    ("M39", "src/util/public-error.ts", ("if (method !== undefined && !READ_METHODS.has(method.toUpperCase()) && isOutcomeUnknown(e)) throw e;", "if (false as boolean) throw e;"),
     "the central line: publicError never rethrows an unknown outcome", "O6"),
    ("M40", "src/util/public-error.ts", ("method !== undefined && !READ_METHODS.has(method.toUpperCase()) && isOutcomeUnknown(e)", "method !== undefined && isOutcomeUnknown(e)"),
     "a GET that hits an unknown outcome is rethrown (and would say 'may or may not have been saved')", "O6"),
    ("M41", "src/middleware/errors.ts", ("isOutcomeUnknown(err) && !READ_METHODS.has(c.req.method.toUpperCase())", "isOutcomeUnknown(err)"),
     "the handler words a GET's unknown outcome as 'may or may not have been saved'", "O6"),
    ("M42", "src/middleware/errors.ts", ("isOutcomeUnknown(err) && !READ_METHODS", "false as boolean && !READ_METHODS"),
     "the handler answers 500 'internal' for a write whose outcome is unknown", "O6"),
    ("M43", "src/db/limits.ts", ("export const WRITE_ANSWER_MS = 25_000;", "export const WRITE_ANSWER_MS = 0;"),
     "the write wait constant is removed: a COMMIT and an autocommit write are cut at 11.5 s again (v16 landing B1)", "W1"),
    ("M44", "src/db/limits.ts", ("(!inTx && (WRITES.test(sql) || WRITING_CALL.test(sql)))", "false"),
     "the longer wait applies to COMMIT only: an autocommit write is cut at 11.5 s", "W1"),
    ("M45", "src/db/resilient_pool.ts", ("const bound = mayBeCommitting(text, st.inTx) ? Math.max(limit + this.#grace, this.#writeMs) : limit + this.#grace;", "const bound = Math.max(limit + this.#grace, this.#writeMs);"),
     "the longer wait applies to reads too", "W1"),
    ("M46", "src/db/resilient_pool.ts", ("const limit = limitOf(text, this.#limits, this.#queryMs);", "const limit = Math.max(limitOf(text, this.#limits, this.#queryMs), mayBeCommitting(textOf(a[0]), st.inTx) ? this.#writeMs : 0);"),
     "the SERVER limit is raised to the write wait by mistake: a slow or lock-waiting write is no longer cancelled at 10 s", "W4"),
    ("M47", "src/db/resilient_pool.ts", ("          if (BEGINS_TX.test(text)) st.inTx = true;\n", ""),
     "the pool does not see BEGIN: a statement inside a transaction waits the long time too", "W2"),
    ("M48", "src/db/resilient_pool.ts", ("          if (leavesTx(text)) st.inTx = false;\n          if (ENDS_TX.test(text) && st.serverMs", "          if (ENDS_TX.test(text) && st.serverMs"),
     "a COMMIT that FAILS (an answered error) does not end the transaction for the pool", "W2b"),
    ("M49", "src/db/limits.ts", ("(WRITES.test(sql) || WRITING_CALL.test(sql))", "WRITES.test(sql)"),
     "a SELECT of a writing function (the Settings save) is cut at 11.5 s again", "W5"),
    ("M50", "src/db/resilient_pool.ts", ("          if (leavesTx(text)) st.inTx = false;\n          // a rollback undoes a session SET", "          // a rollback undoes a session SET"),
     "a COMMIT that succeeds does not end the transaction for the pool (the next autocommit write keeps the short bound)", "W2"),
    ("M51", "src/db/resilient_pool.ts", ("const leavesTx = (text: string) => ENDS_TX.test(text) && !ROLLS_BACK_TO.test(text);", "const leavesTx = (text: string) => ENDS_TX.test(text);"),
     "ROLLBACK TO a savepoint is taken for the end of the transaction (writes inside it then wait 25 s)", "W2c"),
    ("M52", "src/db/limits.ts", ("\"settings_limits_apply\", \"settings_limits_reset\", ", ""),
     "a writing function that src/ calls in a SELECT is missing from WRITING_FUNCTIONS (the Settings limits save)", "WF1"),
    ("M53", "src/db/limits.ts", ("const WRITING_CALL = new RegExp(String.raw`(?<![A-Za-z0-9_$])(?:`", "const WRITING_CALL = new RegExp(LEAD + String.raw`SELECT[ ]+(?:public[.])?\"?(?:`"),
     "a writing function is only found directly after SELECT: the four notebook link / unlink routes are cut at 11.5 s (test 7)", "WF2"),
    ("M54", "src/db/limits.ts", ("\"set_thread_source_status\",", ""),
     "set_thread_source_status is missing from WRITING_FUNCTIONS (the unlink routes, test 7)", "WF1,W5"),
    ("M55", "src/db/limits.ts", ("|--[^\\n]*(?:\\n|$))*`", ")*`"),
     "a -- comment before the first word hides a write or a COMMIT", "W5"),
    ("M56", "src/db/limits.ts", ("|TRUNCATE|COPY|CALL|DO|REFRESH|NOTIFY|CREATE|ALTER|DROP", ""),
     "TRUNCATE, CALL, DO, COPY and the like are cut at 11.5 s", "W5"),
    ("M57", "src/db/limits.ts", (")\"?\\s*\\(`, \"i\");", ")\\s*\\(`, \"i\");"),
     "a quoted function name (public.\"f\"(...)) is not found", "WF2"),
    ("M25", "src/db/startup_step.ts", ("        if (++cancelled > maxCancelled) {", "        if (++cancelled > maxCancelled + 1000000) {"),
     "a cancelled start-up step is tried for ever, never given up", "S6"),
]


def sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def run(deno, tests):
    # a mutant that makes a test wait for ever (the bound removed) is a mutant that is KILLED by the clock: the run is cut at HANG_SECONDS and counted red
    try:
        p = subprocess.run([deno, "test", "--no-check", "--allow-env", "--allow-read", "--allow-net", "--allow-write", "--allow-run", *tests],
                           cwd=WB, capture_output=True, text=True, timeout=HANG_SECONDS)
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b"").decode("utf-8", "replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
        return 124, out + "\nT-hang ... FAILED (the run did not finish in %d s)" % HANG_SECONDS
    return p.returncode, (p.stdout + p.stderr)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--deno", default="deno")
    ap.add_argument("--only", default="")
    ap.add_argument("--tests", nargs="*", default=["src/db/query_timeout_test.ts", "src/db/startup_step_test.ts", "src/db/limit_tags_test.ts", "src/db/bytes_arg_test.ts", "src/db/outcome_test.ts", "src/batch/batch_test.ts", "src/db/writing_functions_test.ts"])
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

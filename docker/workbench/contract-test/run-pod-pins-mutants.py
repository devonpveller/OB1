#!/usr/bin/env python3
"""run-pod-pins-mutants.py - rwr-pod-pins-api: each named mutant of the item's code must be KILLED.

Three layers, one list:
  * unit  (default): one mutant at a time is applied to the real source, src/contracts/pod_pins_test.ts runs, and the file is restored byte
    for byte (also on Ctrl+C). A mutant whose text is no longer in the source is an ERROR (the runner is stale), never a pass.
  * lab, repository (--emit DIR): writes every mutant that targets a file the repo-level lab cases (R1-R7, in pod_pins_integration_test.ts)
    exercise as DIR/<id>.ts plus DIR/manifest.json; run-pod-pins-tests.ps1 -Mutants mounts each over the file in the test image (no image is
    rebuilt) and runs R1-R7 against the lab database as ob_workbench.
  * lab, database (--emit DIR): the SQL mutants S1-S6 as DIR/<id>.sql; the runner applies each to the lab database, and the check file and
    case D1 must both turn RED; re-applying the real init then heals it and the check is PASS again.

    python run-pod-pins-mutants.py [--only M1,M5] [--out <file>]
    python run-pod-pins-mutants.py --emit <dir>

Exit 0 = every mutant killed.
"""
import argparse
import json
import os
import subprocess
import sys
import importlib.util  # rw-mutant-runner-align: the shared kill rule (loaded by path: this runner may run under python -I)
_spec = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(os.path.dirname(os.path.abspath(__file__)), "mutant_verdict.py"))
mutant_verdict = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(mutant_verdict)

HERE = os.path.dirname(os.path.abspath(__file__))
WB = os.path.dirname(HERE)
C = os.path.join(WB, "src", "contracts")
DOCKER = os.path.dirname(WB)
REPO = os.path.join(C, "repo", "pod_pins.ts")
LOGIC = os.path.join(C, "logic", "pod_pins.ts")
ROUTE = os.path.join(C, "routes", "pod_pins.ts")
CAT = os.path.join(WB, "src", "data_export", "catalog.ts")
IDENT = os.path.join(WB, "src", "middleware", "identity.ts")
INIT = os.path.join(DOCKER, "init-podcast-pins.sql")
IN_IMAGE = {REPO: "/app/src/contracts/repo/pod_pins.ts", CAT: "/app/src/data_export/catalog.ts"}

# (id, file, old, new, what it is, the case that must kill it, in the lab's repository layer too)
MUTANTS = [
    ("M1", REPO, "SELECT $1, e.id, $3::int, $4 FROM public.podcast_episodes e", "SELECT e.owner_sub, e.id, $3::int, $4 FROM public.podcast_episodes e",
     "THE NAMED MUTANT: a pin is written as the EPISODE'S OWNER, not the pinner (B's pin on A's shared episode becomes A's)", "U9 / R2", True),
    ("M2", REPO, "WHERE p.owner_sub = $1 AND p.episode_id = $2::uuid ORDER BY p.position_ms", "WHERE p.episode_id = $2::uuid ORDER BY p.position_ms",
     "THE NAMED MUTANT: the per-episode list drops the owner filter (B sees A's pins on a shared episode)", "U9 / R1", True),
    ("M3", REPO, "WHERE p.owner_sub = $1 ORDER BY p.created_at DESC", "WHERE true ORDER BY p.created_at DESC",
     "the Pinned tab's list drops the owner filter", "U9 / R1", True),
    ("M4", REPO, "ON ${OPENABLE} WHERE p.owner_sub = $1`, [me]", "ON ${OPENABLE} WHERE true`, [me]",
     "the Pinned tab's TOTAL counts everyone's pins", "U9 / R1", True),
    ("M5", REPO, "WHERE p.id = $2::uuid AND p.owner_sub = $1 AND ${OPENABLE}\n       RETURNING", "WHERE p.id = $2::uuid AND ${OPENABLE}\n       RETURNING",
     "edit drops the owner filter (B rewrites A's note)", "U9 / R1", True),
    ("M6", REPO, "WHERE p.id = $2::uuid AND p.owner_sub = $1 AND ${OPENABLE} RETURNING", "WHERE p.id = $2::uuid AND ${OPENABLE} RETURNING",
     "delete drops the owner filter (B removes A's pin)", "U9 / R1", True),
    ("M7", REPO, "WHERE p.owner_sub = $1 AND p.episode_id = $2::uuid`, [me, episodeId]);\n  if ((have", "WHERE p.owner_sub <> $1 AND p.episode_id = $2::uuid`, [me, episodeId]);\n  if ((have",
     "the per-episode bound counts other people's pins", "U9", False),
    ("M8", REPO, "AND (e.owner_sub = $1 OR e.shared)`;\n\nexport type CreateResult", "AND (true)`;\n\nexport type CreateResult",
     "the openable-episode rule is gone from every read and write: an episode unshared later still returns the pins", "U9 / R3, R4", True),
    ("M9", REPO, "AND (e.owner_sub = $1 OR e.shared)\n       RETURNING id, owner_sub", "AND true\n       RETURNING id, owner_sub",
     "a pin can be written on another person's UNSHARED episode (the insert's own guard; the separate door check before it stays - so only the unit layer, which pins the statement text, kills it)", "U9", False),
    ("M10", REPO, "who.impersonating || who.actor !== who.sub", "who.actor !== who.sub",
     "an admin acting as a person reads and writes that person's pins", "U11 / R5", True),
    ("M11", REPO, 'who.kind === "service" || ', "", "a service identity may pin", "U11 / R5", True),
    ("M12", REPO, "if (checkPosition(position,", "if (false && checkPosition(position,", "a position past the end is accepted", "U6 / R7", True),
    ("M13", LOGIC, "return ms > limitMs ? PAST_END_MESSAGE : null;", "return ms > limitMs + 5000 ? PAST_END_MESSAGE : null;", "the end is not the end", "U1, U6", False),
    ("M14", LOGIC, 'export const PRIVATE_NO_STORE = "private, no-store";', 'export const PRIVATE_NO_STORE = "public, max-age=60";',
     "a pin may be cached by a shared cache", "U2, U4", False),
    ("M15", ROUTE, "      if (!UUID_RE.test(id)) return missing(c);\n      const r = await pins.createPin",
     "      if (!UUID_RE.test(id)) return c.json({ error: \"bad id\" }, 400);\n      const r = await pins.createPin",
     "a malformed id is a different answer from a missing one", "U4", False),
    ("M16", ROUTE, "const r = await pins.editNote(deps.db, who, id, cleanNote(b.note));\n      if (!r) return missing(c);",
     "const r = await pins.editNote(deps.db, who, id, cleanNote(b.note));\n      if (!r) return c.json({ error: \"no such pin\" }, 404, NO_STORE);",
     "a refusal for another person's pin has its own body", "U4", False),
    ("M17", IDENT, "|podcast-pins|podcasts\\/[^/]+\\/pins)", ")", "a service key reaches the pin routes", "U8", False),
    ("M18", CAT, "FROM public.podcast_pins p WHERE p.owner_sub = $1 ORDER BY p.created_at, p.id", "FROM public.podcast_pins p WHERE true OR p.owner_sub = $1 ORDER BY p.created_at, p.id",
     "the data export carries everyone's pins", "U10 / R6", True),
    ("M19", REPO, ">= PINS_PER_EPISODE_MAX", "> PINS_PER_EPISODE_MAX", "the bound is one too many", "U12", False),
    ("M20", REPO, "msOf(position), note]", "Math.floor(position), note]", "a position is cut to whole seconds, not kept in milliseconds", "U2", False),
    ("M21", LOGIC, 'replace(/\\u0000/g, "")', 'replace(/\\u0001/g, "")', "a NUL in a note reaches the database", "U1", False),
    ("M22", REPO, "FROM public.podcast_pins p JOIN public.podcast_episodes e ON ${OPENABLE}\n      WHERE p.owner_sub = $1 AND p.episode_id = $2::uuid ORDER BY",
     "FROM public.podcast_pins p JOIN public.podcast_episodes e ON e.id = p.episode_id\n      WHERE p.owner_sub = $1 AND p.episode_id = $2::uuid ORDER BY",
     "the per-episode list ignores whether the episode can still be opened in its own join (the door check before it stays - a redundant second guard, killed by the unit layer only)", "U9", False),
]

# the SQL mutants: (id, old, new, what)
SQL_MUTANTS = [
    ("S1", "END $$;\nCOMMENT ON TABLE", "END $$;\nGRANT SELECT ON public.podcast_pins TO service_role;\nCOMMENT ON TABLE",
     "THE NAMED MUTANT: service_role may read the pins (PostgREST would serve every note)"),
    ("S2", "END $$;\nCOMMENT ON TABLE", "END $$;\nGRANT SELECT (note) ON public.podcast_pins TO ob_app_memory;\nCOMMENT ON TABLE",
     "a COLUMN grant on the note to ob_app_memory"),
    ("S3", "END $$;\nCOMMENT ON TABLE", "END $$;\nGRANT SELECT ON public.podcast_pins TO PUBLIC;\nCOMMENT ON TABLE", "PUBLIC may read the pins"),
    ("S4", "ALTER TABLE public.podcast_pins FORCE ROW LEVEL SECURITY;", "ALTER TABLE public.podcast_pins NO FORCE ROW LEVEL SECURITY;", "RLS is not forced"),
    ("S5", "FOR ALL TO ob_workbench USING (true) WITH CHECK (true);", "FOR ALL TO PUBLIC USING (true) WITH CHECK (true);", "the policy admits every role"),
    ("S6", "END $$;\nCOMMENT ON TABLE", "END $$;\nGRANT SELECT, INSERT, UPDATE, DELETE ON public.podcast_pins TO anon;\nCOMMENT ON TABLE",
     "anon may read and write (when the role exists in the lab chain)"),
]


def read(p):
    with open(p, "rb") as f:
        return f.read()


def run_unit():
    """-> (exit, timed_out, junit report, text): judged from deno's junit report, never from printed text"""
    return mutant_verdict.deno_junit(["-A", "src/contracts/pod_pins_test.ts"], WB, 900)


def emit(d):
    os.makedirs(d, exist_ok=True)
    man = []
    for mid, path, old, new, what, killer, lab in MUTANTS:
        if not lab:
            continue
        norm = read(path).decode("utf-8").replace("\r\n", "\n")
        if old not in norm:
            print(f"{mid} ERROR  the mutant's text is not in {os.path.basename(path)}")
            return 2
        with open(os.path.join(d, f"{mid}.ts"), "w", encoding="utf-8", newline="\n") as f:
            f.write(norm.replace(old, new, 1))
        man.append({"id": mid, "kind": "repo", "file": f"{mid}.ts", "target": IN_IMAGE[path], "what": what})
    sql = read(INIT).decode("utf-8").replace("\r\n", "\n")
    for mid, old, new, what in SQL_MUTANTS:
        if old not in sql:
            print(f"{mid} ERROR  the mutant's text is not in init-podcast-pins.sql")
            return 2
        with open(os.path.join(d, f"{mid}.sql"), "w", encoding="utf-8", newline="\n") as f:
            f.write(sql.replace(old, new, 1))
        man.append({"id": mid, "kind": "sql", "file": f"{mid}.sql", "target": "", "what": what})
    with open(os.path.join(d, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(man, f, indent=1)
    print(f"emitted {len(man)} lab mutants to {d}")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--out", default="")
    ap.add_argument("--emit", default="")
    a = ap.parse_args()
    if a.emit:
        return emit(a.emit)
    only = {x for x in a.only.split(",") if x}
    lines = []
    bad = 0
    rc_none = mutant_verdict.refuse_if_none_selected(len([x for x in MUTANTS if not only or x[0] in only]), os.path.basename(__file__))
    if rc_none:
        return rc_none
    code, timed_out, report, out = run_unit()
    problem = mutant_verdict.baseline_problem(code, timed_out, report)
    lines.append(f"baseline: {'GREEN' if problem is None else 'RED'}")
    if problem:
        print(f"REFUSED: {problem}; fix the tests first")
        print(out[-2000:])
        print(mutant_verdict.restore_hint(os.path.basename(__file__)))
        return 2
    mutant_verdict.clear_mutation(os.path.basename(__file__))
    baseline_ran = report["ran"]; baseline_inc = report["incomplete"]
    for mid, path, old, new, what, killer, lab in MUTANTS:
        if only and mid not in only:
            continue
        orig = read(path)
        text = orig.decode("utf-8")
        nl = "\r\n" if "\r\n" in text else "\n"
        norm = text.replace("\r\n", "\n")
        if old not in norm:
            lines.append(f"{mid} ERROR  the mutant's text is not in {os.path.basename(path)}: {what}")
            bad += 1
            continue
        mutated = norm.replace(old, new, 1).replace("\n", nl)
        mutant_verdict.mark_mutation(os.path.basename(__file__), os.path.abspath(path))
        try:
            with open(path, "wb") as f:
                f.write(mutated.encode("utf-8"))
            code, timed_out, report, out = run_unit()
        finally:
            with open(path, "wb") as f:
                f.write(orig)
            mutant_verdict.clear_mutation(os.path.basename(__file__))
        kind = mutant_verdict.judge(code, timed_out, report, baseline_ran, "", baseline_inc)
        failed = sorted({n.split(":")[0].split()[0] for n in report["failed"] if n.split(":")[0].split()}) if report else []
        if kind == "killed":  # rw-mutant-runner-align: a test ran and failed, as many tests ran as on the baseline
            lines.append(f"{mid} KILLED  by {', '.join(failed) or 'a case'}  - {what}")
        elif kind == "error":
            lines.append(f"{mid} ERROR   the run broke, a test did not load or did not finish, or the test count differs from the baseline (exit {code}; not a kill): {what}")
            bad += 1
        else:
            lines.append(f"{mid} SURVIVED  {what}  (expected killer: {killer})")
            bad += 1
    summary = f"{len([x for x in lines if ' KILLED ' in x])} killed, {bad} not killed (unit layer; {len([m for m in MUTANTS if m[6]])} of them also run in the lab's repository layer, and {len(SQL_MUTANTS)} SQL mutants in the lab's database layer)"
    lines.append(summary)
    text = "\n".join(lines)
    print(text)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

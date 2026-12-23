#!/usr/bin/env python3
"""run-pod-script-mutants.py - rwr-pod-script-api: each named mutant of the item's code must be KILLED by the unit file
(src/contracts/pod_script_test.ts). One mutant at a time is applied to the real source, the unit file runs, and the file is
restored byte for byte (also on Ctrl+C). A mutant whose text is no longer in the source is an ERROR (the runner is stale), never a pass.

    python run-pod-script-mutants.py [--only M1,M5] [--out <file>]

Exit 0 = every mutant killed. The lab-level mutants (a SQL predicate) are run by run-pod-script-tests.ps1 against a mutated image, not here.
"""
import argparse
import os
import subprocess
import sys
import importlib.util  # rw-mutant-runner-align: the shared kill rule (loaded by path: this runner may run under python -I)
_spec = importlib.util.spec_from_file_location("mutant_verdict", os.path.join(os.path.dirname(os.path.abspath(__file__)), "mutant_verdict.py"))
mutant_verdict = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(mutant_verdict)

HERE = os.path.dirname(os.path.abspath(__file__))
WB = os.path.dirname(HERE)
C = os.path.join(WB, "src", "contracts")
REPO = os.path.join(C, "repo", "pod_script.ts")
LOGIC = os.path.join(C, "logic", "pod_script.ts")
AUDIO = os.path.join(C, "logic", "audio.ts")
ROUTE = os.path.join(C, "routes", "podcasts.ts")

# (id, file, old, new, what it is, the case that must kill it)
MUTANTS = [
    ("M1", REPO, "await visibleTo(d, who, input, universe)",
     "await visibleTo(d, { ...who, sub: ep.owner_sub, key: ep.owner_sub, actor: ep.owner_sub }, input, universe)",
     "THE NAMED MUTANT: references are resolved as the OWNER, not the viewer", "U5, U5b, U5c, U5d"),
    ("M2", REPO, "    if (!m) continue;\n", "    if (!m) continue;\n    for (const r of universe) out.set(keyOf(r), r.id);\n",
     "the viewer can read one thing, so every recorded thing is named (by id)", "U5b"),
    ("M3", LOGIC, "    if (name === undefined) hidden = true;",
     "    if (name === undefined) { hidden = true; out.push({ readable: false, type: null, id: null, label: GENERIC_LINE }); }",
     "one generic line PER hidden thing (the count leaks)", "U5, U5c"),
    ("M4", LOGIC, "{ readable: false, type: null, id: null, label: GENERIC_LINE });\n  return out;",
     "{ readable: false, type: refs[0]?.type ?? null, id: null, label: GENERIC_LINE });\n  return out;",
     "the generic line carries the kind of the first thing", "U5, U5b"),
    ("M5", LOGIC, "{ readable: false, type: null, id: null, label: GENERIC_LINE });\n  return out;",
     "{ readable: false, type: null, id: null, label: `${GENERIC_LINE} (${refs.length - out.length})` });\n  return out;",
     "the generic line says how many are hidden", "U5, U5c"),
    ("M6", AUDIO, 'return kind !== "service" && kind !== "anonymous";', "return true;",
     "a service key or an anonymous caller may read a shared script", "U6, U7"),
    ("M7", LOGIC, "  const times = timesOf(turns.length, i.render);\n", "  const times = timesOf(turns.length, i.render);\n  if (!times) throw new Error(\"untimed\");\n",
     "an episode with no timed script is an error", "U2"),
    ("M8", LOGIC, "    at = at + s + PAUSE_SECONDS;", "    at = at + s;", "the renderer's pause between turns is ignored", "U1, U1b"),
    ("M9", LOGIC, "    line_seeking: times !== null,", "    line_seeking: true,", "line-seeking is always claimed", "U2"),
    ("M10", LOGIC, "    chapters: segs.map((s) => ({ index: s.index, title: s.title, start: s.start, end: s.end })),",
     "    chapters: segs.map((s) => ({ index: s.index, title: s.title, start: s.start, end: s.start })),", "a chapter ends where it starts", "U1, U3"),
    ("M11", ROUTE, 'c.header("cache-control", AUDIO_CACHE_CONTROL);', 'c.header("cache-control", "public, max-age=60");',
     "the script may be cached by a shared cache", "U7"),
    ("M12", REPO, "    m = null; // the error may carry the very thing that could not be read: it is neither logged nor answered",
     "    throw new Error(`read failed ${from.id}`);", "a failed read is an error that names the thing", "U5d"),
    ("M13", LOGIC, "  if (hidden) out.push(", "  if (hidden && out.length === 0) out.push(",
     "the generic line is dropped when something readable stands beside the hidden things", "U5b"),
    ("M14", LOGIC, "  if (cut[0].start_turn !== 0) return whole();\n", "", "a stored cut that does not start at line 0 is trusted", "U3"),
    ("M15", REPO, "kindEntry(r.type)?.available && !asked.has(keyOf(r))", "false && !asked.has(keyOf(r))",
     "only the primary thing is read: another recorded thing the viewer CAN read is never named", "U4, U5b"),
    ("M16", LOGIC, "    if (!named) hidden = true;", "", "(placeholder, never run)", ""),
    ("M17", LOGIC, "  if (!Array.isArray(turns) || lines < 1 || turns.length !== lines) return null;",
     "  if (!Array.isArray(turns) || lines < 1) return null;", "a render record with a different turn count is trusted for times", "U2 (EP_BADTIMES), U1b"),
    ("M18", LOGIC, "typeof s !== \"number\" || !Number.isFinite(s) || s <= 0", "typeof s !== \"number\" || Number.isNaN(s)",
     "negative, zero and infinite turn lengths are trusted", "U1b"),
    ("M19", REPO, "const ep = await episodeOf(d.db, who.sub, id, mayHearShared(who.kind));", "const ep = await episodeOf(d.db, who.sub, id, true);",
     "a service or anonymous caller is treated as a listener of shared episodes (the identity half of the door)", "U6"),
    ("M20", REPO, "WHERE r.id = $1::uuid AND r.requester_sub = $2`, [requestId, ownerSub]", "WHERE r.id = $1::uuid`, [requestId]",
     "(SQL shape: the request is found by its id alone, not as the episode owner's)", "U8 (a statement with no owner parameter)"),
]
MUTANTS = [m for m in MUTANTS if m[0] != "M16"]


def read(p):
    with open(p, "rb") as f:
        return f.read()


def run_unit():
    """-> (exit, timed_out, junit report, text): judged from deno's junit report, never from printed text"""
    return mutant_verdict.deno_junit(["-A", "src/contracts/pod_script_test.ts"], WB, 600)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--out", default="")
    a = ap.parse_args()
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
    for mid, path, old, new, what, killer in MUTANTS:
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
        failed = report["failed"] if report else []
        if kind == "killed":  # rw-mutant-runner-align: a test ran and failed, as many tests ran as on the baseline
            who = sorted({n.split(":")[0].split()[0] for n in failed if n.split(":")[0].split()})
            lines.append(f"{mid} KILLED  by {', '.join(who) or 'a case'}  - {what}")
        elif kind == "error":
            lines.append(f"{mid} ERROR   the run broke, a test did not load or did not finish, or the test count differs from the baseline (exit {code}; not a kill): {what}")
            bad += 1
        else:
            lines.append(f"{mid} SURVIVED  {what}  (expected killer: {killer})")
            bad += 1
    summary = f"{len([x for x in lines if ' KILLED ' in x])} killed, {bad} not killed"
    lines.append(summary)
    text = "\n".join(lines)
    print(text)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

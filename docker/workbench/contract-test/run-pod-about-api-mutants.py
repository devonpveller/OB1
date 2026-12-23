#!/usr/bin/env python3
"""run-pod-about-api-mutants.py - rwr-pod-about-api: each named mutant of the item's code must be KILLED, one condition at a time.

Two layers, one list:
  * unit (default): one mutant at a time is applied to the real source, src/contracts/pod_about_test.ts runs, and the file is restored byte for
    byte (also on Ctrl+C). A mutant whose text is no longer in the source is an ERROR (the runner is stale), never a pass. A mutant the unit
    layer cannot see (a guard that needs the database) is marked lab-only and is judged by the lab layer.
  * lab (--emit DIR): writes every mutant that targets a file the lab cases (G1-G12, pod_about_api_integration_test.ts) exercise as DIR/<id>.ts plus
    DIR/manifest.json; run-pod-about-api-tests.ps1 -Mutants mounts each over the file in a second workbench container ("server": the cases run over
    HTTP) or in the test image ("process": the act-as case G7 runs the repository in process) and the cases must go red.

    python run-pod-about-api-mutants.py [--only M1,M5] [--out <file>]
    python run-pod-about-api-mutants.py --emit <dir>

Exit 0 = every mutant killed.
"""
BS = chr(92)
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
LOGIC = os.path.join(C, "logic", "pod_about.ts")
EI = os.path.join(C, "repo", "episode_inputs.ts")
PODS = os.path.join(C, "repo", "podcasts.ts")
ROUTE = os.path.join(C, "routes", "podcasts.ts")
MW = os.path.join(WB, "src", "middleware", "private_no_store.ts")
ES = os.path.join(C, "repo", "episode_sources.ts")
IN_IMAGE = {LOGIC: "/app/src/contracts/logic/pod_about.ts", EI: "/app/src/contracts/repo/episode_inputs.ts", PODS: "/app/src/contracts/repo/podcasts.ts",
            ROUTE: "/app/src/contracts/routes/podcasts.ts"}
IN_IMAGE[MW] = "/app/src/middleware/private_no_store.ts"
IN_IMAGE[ES] = "/app/src/contracts/repo/episode_sources.ts"

# (id, file, old, new, what, the case that must kill it, where in the lab: "server" | "process" | "" = unit only)
MUTANTS = [
    ("M1", LOGIC, "typeof o.scope !== \"string\" || !scopesOf(kind).includes(o.scope)", "typeof o.scope !== \"string\"",
     "a scope the kind does not offer is accepted", "U6 / G5", "server"),
    ("M2", LOGIC, "!(CHOSEN_TYPES as readonly string[]).includes(x.type)\n", "false\n",
     "a chosen item of a type that cannot be ticked (a source) is accepted", "U6 / G5", "server"),
    ("M3", LOGIC, "o.chosen.length > CHOSEN_MAX", "o.chosen.length > CHOSEN_MAX + 1000", "the chosen list is not bounded", "U6, U7 / G5", "server"),
    ("M4", LOGIC, "      if (seen.has(k)) throw new BadRequest(SENTENCES.chosen);\n", "", "a chosen id may be named twice", "U6 / G5", "server"),
    ("M5", LOGIC, "if (list.length && scope !== \"chosen\") throw new BadRequest(SENTENCES.chosenScope);", "", "chosen items are accepted with a scope that does not use them", "U6 / G5", "server"),
    ("M6", LOGIC, "typeof o.focus !== \"string\" || o.focus.length > FOCUS_MAX || CONTROL.test(o.focus)", "typeof o.focus !== \"string\" || o.focus.length > FOCUS_MAX",
     "a focus may carry a newline or any control character", "U6 / G5", "server"),
    ("M7", LOGIC, "typeof o.focus !== \"string\" || o.focus.length > FOCUS_MAX || CONTROL.test(o.focus)", "typeof o.focus !== \"string\" || CONTROL.test(o.focus)",
     "a focus has no length bound", "U6 / G5", "server"),
    ("M8", LOGIC, "!Number.isInteger(n) || n < LENGTH_MIN || n > LENGTH_MAX", "!Number.isInteger(n) || n > LENGTH_MAX", "a length below the minimum is accepted", "U6 / G5", "server"),
    ("M9", LOGIC, "      if (hit) got.set(keyOf(hit), hit); else unknown.push(cKey(c));", "      if (hit) got.set(keyOf(hit), hit);", "a chosen id that is not one of the owner's candidates is dropped silently instead of refused", "U5 / G4", "server"),
    ("M10", LOGIC, "  if (unknown.length) return { m: null, unknown };\n", "", "an unknown chosen id does not withhold the answer: the rest is returned", "U5 / G4", "server"),
    ("M11", LOGIC, "picked = all.filter((c) => got.has(keyOf(c)));", "picked = all;", "scope chosen holds every claim and source", "U3 / G3", "server"),
    ("M12", LOGIC, "  } else if (scope === \"this\") {\n    picked = [];", "  } else if (scope === \"this\") {\n    picked = all;", "scope this holds every claim", "U3 / G3", "server"),
    ("M13", LOGIC, "const inText = scope === \"chosen\" || p.claimsInText || c.item.type === \"source\";", "const inText = p.claimsInText || c.item.type === \"source\";", "a report's chosen claims are listed but not in the script text", "U4 / G3", "server"),
    ("M14", LOGIC, "      if (found === null) throw new BadRequest(SENTENCES.notFoundPassage);\n      pre = [found];", "      pre = [found ?? String()];", "a highlight that is not in the document is accepted (its text is empty)", "U8 / G5", "server"),
    ("M15", EI, "const claims = actingAsAnother(who) ? [] : stable(", "const claims = false ? [] : stable(",
     "the idea's private claims are listed under act-as", "U10 / G7", "process"),
    ("M17", EI, "  if (!actingAsAnother(who)) try {", "  try {", "a run's owner-only result is read under act-as", "U10 / G16", "process"),
    ("M18", PODS, "      if (e instanceof UnknownChosen) throw new NotFound(NO_INPUT);", "      if (false) throw new NotFound(NO_INPUT);",
     "an unknown chosen id in a request is an internal error, not a missing thing", "G4", "server"),
    ("M19", PODS, "m = await resolveFrom({ db, ...deps }, who as Identity, from, opts);", "m = await resolveFrom({ db, ...deps }, who as Identity, from);",
     "the request ignores the options: it holds the whole thing", "G2, G3", "server"),
    ("M20", PODS, "included: n < parts.head.length || m.included.has(key(i))", "included: true", "the preview says every item is included", "G2, G3", "server"),
    ("M21", PODS, "...(opts.focus ? { focus: opts.focus } : {})", "...({})", "the focus is not recorded on the request", "G6", "server"),
    ("M22", PODS, "  if (b.options !== undefined && b.from === undefined) throw new BadRequest(\"options go with from\"); ", "", "options are accepted on a transcript request", "G5", "server"),
    ("M23", ROUTE, "      c.header(\"cache-control\", \"private, no-store\"); // the list is the owner's: no shared cache keeps it, on any answer\n", "",
     "the preview's answer may be kept by a shared cache", "U10 / G1, G11", "server"),
    ("M24", ROUTE, "    } catch (e) {\n      c.header(\"cache-control\", \"private, no-store\");\n      return fail(c, e);", "    } catch (e) {\n      return fail(c, e);",
     "a refusal of the preview may be kept by a shared cache (the route sets the header again in its catch; Hono keeps the first one, so only the source scan U10 can see it)", "U10", ""),
    ("M25", PODS, "if (parts.claimsTotal > parts.candidates.length) candidates.claim = parts.claimsTotal;", "", "the count of what there is to choose from hides the cut", "G9", "server"),
    ("M27", MW, "(?:private|podcasts\/inputs-preview)", "(?:private)", "an early refusal of the preview (owner-scope net, requireKey) may be kept by a shared cache", "U10 / G4", "server"),
    ("M28", LOGIC, "const all = [...p.candidates, ...p.sources];", "const all = [...p.candidates];", "a source cannot be chosen (every source id reads as missing)", "U13", ""),
    ("M29", LOGIC, "if (text.length + add.length > TEXT_MAX) { full = true; leftOut++; continue; }", "if (text.length + add.length > TEXT_MAX * 10) { full = true; leftOut++; continue; }", "an item that does not fit whole is kept past the text limit (the preview shows more than the request holds)", "U15 / G14", "server"),
    ("M30", LOGIC, "while (k > 0 && words[i].w !== want[k]) k = fail[k - 1];", "while (false && words[i].w !== want[k]) k = fail[k - 1];", "the passage search loses a partial match (no backing up)", "U16", ""),
    ("M31", LOGIC, "%su2028-%su202E%su2060-%su206F" % (BS, BS, BS, BS), "%su2028%su2029" % (BS, BS), "a focus may carry bidi overrides, isolates and word joiners", "U17", ""),
    ("M32", ES, "WHERE rus.refinery_id = $1::uuid AND ${ACTIVE}", "WHERE rus.refinery_id = $1::uuid", "a hidden or cut-loose source of the idea is listed and can be chosen", "G13", "server"),
    ("M33", ES, "FROM public.sources s WHERE s.url = ANY($1::text[]) AND ${ACTIVE}", "FROM public.sources s WHERE s.url = ANY($1::text[])", "a hidden source a run cited is listed and can be chosen", "G13", "server"),
    ("M34", EI, "const actingAsAnother = (who: Identity): boolean => !!who.impersonating || who.actor !== who.sub;", "const actingAsAnother = (who: Identity): boolean => !!who.impersonating;", "act-as is only an impersonation record: an acting identity without one is the owner", "G16", "process"),
    ("M35", ES, "rus.refinery_id = $1::uuid", "rus.refinery_id IS NOT NULL", "the idea lists every user-added source of every idea", "G13", "server"),
    ("M36", EI, "  if (actingAsAnother(who)) return null;\n", "", "a private report is read for an administrator acting as its owner", "R7 / G7, G16b", "process"),
    ("M37", EI, "pre: [doc.content], candidates: [], claimsTotal: 0, claimsInText: false, post: [], document:", "pre: [clip(doc.content)], candidates: [], claimsTotal: 0, claimsInText: false, post: [], document:", "a document is cut before compose, so the preview does not say it was cut", "R8 / G14", "server"),
    ("M38", LOGIC, "function headingOf(line: string): { level: number; title: string } | null {\n  let level = 0;", "function headingOf(line: string): { level: number; title: string } | null {\n  const mm = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line); if (mm) return { level: mm[1].length, title: mm[2] };\n  let level = 0;", "the heading is read with the old backtracking regular expression again (cubic on a long line of mixed white space)", "U18 / G17", "server"),
    ("M39", ES, "left(s.content, ${SOURCE_EXCERPT_MAX}) AS excerpt, count(*) OVER ()::text AS n\n       FROM public.refinery_user_sources rus", "s.content AS excerpt, count(*) OVER ()::text AS n\n       FROM public.refinery_user_sources rus", "a ticked source gives its whole text, not its first 3000 characters", "G13b", "server"),
    ("M40", ES, "sources: rows.slice(0, SOURCES_LISTED_MAX).map(", "sources: rows.map(", "a thing lists one source more than the limit (the cut is not applied)", "G13b", "server"),
    ("M41", LOGIC, "export const CHOSEN_MAX = 249;", "export const CHOSEN_MAX = 200;", "the chosen list is shorter than the most a thing can list: ticking everything is a 400", "U7 / G13b", ""),
]


def read(p):
    with open(p, "rb") as f:
        return f.read()


def run_unit():
    """-> (exit, timed_out, junit report, text): judged from deno's junit report, never from printed text"""
    return mutant_verdict.deno_junit(["-A", "src/contracts/pod_about_test.ts", "src/contracts/pod_about_route_test.ts"], WB, 900)


def emit(d):
    os.makedirs(d, exist_ok=True)
    man = []
    for mid, path, old, new, what, killer, where in MUTANTS:
        if not where:
            continue
        norm = read(path).decode("utf-8").replace("\r\n", "\n")
        if old not in norm:
            print(f"{mid} ERROR  the mutant's text is not in {os.path.basename(path)}")
            return 2
        with open(os.path.join(d, f"{mid}.ts"), "w", encoding="utf-8", newline="\n") as f:
            f.write(norm.replace(old, new, 1))
        man.append({"id": mid, "where": where, "file": f"{mid}.ts", "target": IN_IMAGE[path], "what": what})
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
    for mid, path, old, new, what, killer, where in MUTANTS:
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
            lines.append(f"{mid} KILLED (unit)  by {', '.join(failed) or 'a case'}  - {what}")
        elif kind == "error":
            lines.append(f"{mid} ERROR   the run broke, a test did not load or did not finish, or the test count differs from the baseline (exit {code}; not a kill): {what}")
            bad += 1
        elif where:
            lines.append(f"{mid} unit-green, judged by the lab ({where}; expected killer: {killer})  - {what}")
        else:
            lines.append(f"{mid} SURVIVED  {what}  (expected killer: {killer})")
            bad += 1
    summary = f"{len([x for x in lines if 'KILLED (unit)' in x])} killed by the unit layer, {len([x for x in lines if 'judged by the lab' in x])} judged by the lab, {bad} not killed ({len(MUTANTS)} mutants)"
    lines.append(summary)
    text = "\n".join(lines)
    print(text)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

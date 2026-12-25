#!/usr/bin/env python3
"""rw-db-query-timeout: join the measure script's per-case windows with the database's own statement log.

    python query-timing-report.py --alone alone.jsonl --load load.jsonl --dblog db.log --src <workbench/src> [--csv out.csv]

The log lines are "<%m timestamp> [pid] LOG:  duration: N ms  execute|statement ...: <sql>" followed by indented continuation lines. A statement is
matched to its source location by the first 60 characters of its SQL (after the leading /*limit:..*/ tag), looked up in the source tree. A statement
below the logging threshold (log_min_duration_statement, 50 ms) does not appear: it is reported as "< 50 ms". Output: one row per distinct statement
(max over the runs of the same mode): tag, file:line, alone ms, with three others ms, the limit rule (>= 5 x the slower figure; > 2 s alone = named).
"""
import argparse, json, os, re, sys, datetime as dt

HEAD = re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+) \w+ \[(\d+)\] LOG:  duration: ([\d.]+) ms  (?:statement|execute [^:]*|bind [^:]*|parse [^:]*): ?(.*)$")
START = re.compile(r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+ ")


def parse_log(path):
    out, cur = [], None
    for line in open(path, encoding="utf-8", errors="replace"):
        line = line.rstrip("\n")
        m = HEAD.match(line)
        if m:
            if cur: out.append(cur)
            ts = dt.datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S.%f")
            cur = {"ts": ts, "pid": m.group(2), "ms": float(m.group(3)), "sql": m.group(4)}
        elif START.match(line):
            if cur: out.append(cur)
            cur = None
        elif cur is not None and not line.startswith("DETAIL"):
            cur["sql"] += "\n" + line.strip()
    if cur: out.append(cur)
    return out


def norm(sql):
    s = re.sub(r"/\*limit:[a-z]+\*/\s*", "", sql)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def tag_of(sql):
    m = re.match(r"\s*/\*limit:([a-z]+)\*/", sql)
    return m.group(1) if m else ""


def source_index(src):
    """first 60 normalised characters of every tagged statement -> file:line"""
    idx = {}
    for root, _, files in os.walk(src):
        for f in files:
            if not f.endswith(".ts") or f.endswith("_test.ts"): continue
            p = os.path.join(root, f)
            lines = open(p, encoding="utf-8").read().split("\n")
            for i, l in enumerate(lines, 1):
                if "/*limit:" in l and "db/limits.ts" not in p and "resilient_pool" not in p:
                    rest = l.split("*/", 1)[1] if "*/" in l else ""
                    txt = rest
                    j = i
                    while len(re.sub(r"\s+", " ", txt).strip()) < 60 and j < len(lines):
                        txt += " " + lines[j]; j += 1
                    key = re.sub(r"\s+", " ", txt).strip()[:28]
                    idx.setdefault(key, []).append(f"{os.path.relpath(p, src).replace(os.sep, '/')}:{i}")
    return idx


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--alone"); ap.add_argument("--load"); ap.add_argument("--dblog"); ap.add_argument("--src"); ap.add_argument("--csv")
    a = ap.parse_args()
    log = parse_log(a.dblog)
    idx = source_index(a.src)
    rows = {}
    for mode, path in (("alone", a.alone), ("load", a.load)):
        if not path or not os.path.exists(path): continue
        for l in open(path, encoding="utf-8"):
            l = l.strip()
            if not l.startswith("{"): continue
            c = json.loads(l)
            t0 = dt.datetime.strptime(c["start"], "%Y-%m-%dT%H:%M:%S.%fZ"); t1 = dt.datetime.strptime(c["end"], "%Y-%m-%dT%H:%M:%S.%fZ")
            for e in log:
                # the log stamps the END of a statement; the window is the case's wall time (+- 1 s)
                if t0 - dt.timedelta(seconds=0.3) <= e["ts"] <= t1 + dt.timedelta(seconds=0.3) and e["ms"] >= 1:
                    s = norm(e["sql"])
                    if s.startswith(("SET ", "BEGIN", "COMMIT", "ROLLBACK", "SHOW")): continue
                    k = s[:100]
                    r = rows.setdefault(k, {"sql": s[:110], "tag": tag_of(e["sql"]), "alone": 0.0, "load": 0.0, "cases": set(), "loc": "|".join(idx.get(s[:28], []))})
                    r[mode] = max(r[mode], e["ms"]); r["cases"].add(c["case"])
    out = []
    for k, r in rows.items():
        slow = max(r["alone"], r["load"])
        if slow < float(os.environ.get("REPORT_FLOOR_MS", "100")) and not r["tag"]: continue
        need = 5 * slow
        out.append((slow, r, need))
    out.sort(key=lambda x: -x[0])
    print("tag\tlocation\talone ms\tload(+3) ms\t5x slower\tcase\tstatement")
    for slow, r, need in out:
        print(f"{r['tag'] or '-'}\t{r['loc'] or '(untagged)'}\t{r['alone']:.0f}\t{r['load']:.0f}\t{need:.0f}\t{'; '.join(sorted(r['cases']))[:60]}\t{r['sql']}")
    if a.csv:
        with open(a.csv, "w", encoding="utf-8") as f:
            for slow, r, need in out:
                f.write(f"{r['tag']},{r['loc']},{r['alone']:.0f},{r['load']:.0f},{need:.0f}\n")


if __name__ == "__main__":
    sys.exit(main())

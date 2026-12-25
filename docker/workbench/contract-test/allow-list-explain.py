#!/usr/bin/env python3
# rw-db-query-timeout round 6: EXPLAIN (ANALYZE, BUFFERS) of every allow-list statement, at the lab's seed sizes, as the role the workbench connects as (ob_workbench).
#   python3 allow-list-explain.py <allow-resolved.jsonl> <out-dir>     writes <out-dir>/explain.sql (psql script) and <out-dir>/explain-params.json
# The SQL comes from allow-list-sql.ts (the code's own strings, each ${...} evaluated by the product's helpers). Every statement is PREPAREd with explicit parameter types and
# run with plan_cache_mode = force_custom_plan (the driver's unnamed statements are planned for their values), jit = off (the pool's start-up option), TWICE: the second
# run is the one recorded (warm cache; the first shows the cold cost). All parameter values are invented, generic, and chosen to find rows in the seed.
import hashlib
import json
import sys


def uid(prefix, k):
    h = hashlib.md5((prefix + str(k)).encode()).hexdigest()
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}"


def q(s):
    return "'" + str(s).replace("'", "''") + "'"


def arr(items):
    return q("{" + ",".join('"' + str(i).replace('"', '\\"') + '"' for i in items) + "}")


U = "lab-user-1"
KEY = "lab-key-1"
SRCS = [uid("s", k) for k in range(1, 21)]
LEAD_SRCS = "033c0286-7cc5-a8b0-1b06-83692e033139,06af2a92-2ac6-9457-1707-a2e35a8f8b6d,18bbcb6a-0c4c-f10d-6d32-61dec664c3b2,3ef9e38e-8e7b-2efa-d522-334071919911,425db905-039f-7a65-59ce-1115efa7d397,49716e8d-73c4-ecb9-fa5e-dbf7facebcbd,5dd27eb9-d186-0c4f-d563-1cf1fa9b268d,6d9df5ee-5003-4df4-4108-f226449237b5,7c4d464f-8886-e725-28c5-a58f55a37b11,9202ce32-6c04-9023-abdd-74c0200b9535,a402b38c-b338-3850-3ac2-443734863d7a,a860868d-23f3-a683-23a2-e3f6563d7f31,b29df33b-907c-20bd-2be0-ff0b149efffc,b9e17e54-890c-fa4b-9e5b-3e7be39c2b45,bb544300-bf0a-eea5-6c97-a98bb9d3c86d,cb9c9820-a92e-67b4-58a3-d43654a4ef36,dc716072-1a16-c8a0-ae69-d8c621402683,e280cc50-fa7c-9a6f-b6b2-e3d93da13d97,ec993c31-e628-6e57-a8bb-c98a3e8a584e,efcf6108-ad2a-c947-6249-1d2d7510d4db".split(",")  # source ids of lead rows that admitted rows were found through
SRC1 = SRCS[0]
IDEA1 = uid("idea", 1)
J1 = uid("j", 1)
B1 = uid("b", 1)
EVROOT = "6caeba44-4797-a281-a011-0e0c80ad5814"  # a root_job_id present in research_job_events
SYNTH = "6ca83fb3-f716-a14a-1ff7-b596c9ac8f19"  # a synthesis_id present in claims
CLAIMS = ["a9f7e979-65d6-cf79-9a52-9102a973b8b9", "9ab62b5e-f34a-9854-38bf-df7ee0102229", "0a3d7213-4fb3-d6c0-24db-4c510bc1605b"]
PATH1 = "documents/lab-user-1/doc-1.md"
PATHS = [f"documents/lab-user-1/doc-{k}.md" for k in (1, 51, 101)]
TOPICS = [f"topic-{k}" for k in range(1, 31)]
TOPICS_OPEN = [f"topic-{k}" for k in range(600, 700)]  # events of lab-user-1 that are not in attention_untracked (topic-1..500)
SRC_TOPICS = [f"source:{uid('s', k)}" for k in range(1, 3000)]
URLS = [f"https://example.org/p/{k}" for k in range(1, 11)]
SLUG1 = "content/source/" + SRC1

T = lambda v: ("text", q(v))
P = {
    0: [T(U), ("int", "100")],
    1: [("uuid", q(B1))],
    2: [T(U)], 3: [T(U)], 6: [T(U)],
    4: [T(U), ("text[]", arr(TOPICS))],
    5: [T(U), ("text[]", arr(TOPICS_OPEN)), ("timestamptz", q("2026-01-01"))],
    7: [T("pres-1"), T(U)], 8: [T("pres-1"), T(U)],
    9: [],
    10: [("uuid[]", arr(SRCS))],
    11: [("uuid", q(IDEA1))],
    12: [T(U)],
    13: [("int", "50"), T(U)],
    14: [("text[]", arr(LEAD_SRCS)), T(U), T(KEY)],
    15: [T("https://example.org/held/5"), T(U)],
    16: [T(SRC1)],
    17: [("int", "50"), T(U)],
    18: [("uuid", q(EVROOT))],
    19: [T(U)], 20: [T(U), ("timestamptz", q("2026-01-01"))], 21: [T(U)],
    22: [("text[]", arr(SRCS)), T(U)],
    23: [T("database"), ("int", "20"), ("boolean", "false")],
    24: [("text[]", arr(SRCS)), ("text[]", arr(URLS))],
    25: [("int", "3650"), ("int", "50")], 26: [("int", "3650")],
    27: [("uuid[]", arr(SRCS)), ("uuid[]", arr(CLAIMS)), T("x"), T("x"), T("x"), T(U)],
    28: [("int", "50")],
    29: [("uuid", q(SRC1)), ("jsonb", "NULL")],
    30: [T("user_document"), T(PATH1), ("boolean", "false")],
    31: [("uuid[]", arr(SRCS[:5])), ("int[]", "'{1,1,1,1,1}'"), ("int[]", "'{0,0,0,0,0}'"), ("jsonb", "NULL"), T(U)],
    32: [("uuid[]", arr([uid("rr", k) for k in range(1, 6)])), T(U)],
    33: [("uuid", q(J1))],
    34: [("text", "NULL"), ("int", "50"), T(U), T(KEY), T(U)],
    35: [("int", "50")],
    36: [("int", "50"), T(U)],
    37: [("text[]", arr(["https://example.org/p/65", "https://example.org/p/130", "https://example.org/gone/1", "https://example.org/p/7"]))],
    38: [T(U), ("int", "50")],
    39: [("int", "50"), T(U)],
    40: [("text", "NULL"), ("timestamptz", "NULL"), ("int", "50"), T(U), T(U)],
    41: [("uuid", q(SYNTH))],
    42: [("uuid", q(J1)), T(U), T(KEY), T(U)],
    43: [T(U)], 44: [T(U)], 45: [T(U), T(U)], 46: [T(U)], 47: [T(U)],
    48: [T("doc"), ("text", "NULL"), ("int", "50"), T(U)],
    49: [("text[]", arr(PATHS)), T(U), ("text[]", arr(PATHS))],
    50: [("text[]", arr(["documents/lab-user-1/"])), T(U)],
    51: [("uuid", q(SRC1))],
    52: [("uuid", q(SRC1)), T("lab-user-0")],
    53: [],
    54: [T("user_document"), T(PATH1)],
    55: [T(PATH1), ("text[]", arr(SRCS))],
    56: [T("import"), T(U), ("boolean", "false"), ("text", "NULL"), ("int", "50"), ("text", "NULL")],
    57: [T(U), ("boolean", "false"), ("text", "NULL"), ("text", "NULL"), ("int", "50")],
    58: [T(U), ("int", "300"), ("int", "50")],
    59: [T(U), ("boolean", "false"), ("int", "50")],
    60: [],
    61: [T("user_document"), T(PATH1), T(U), ("boolean", "false")],
    62: [T(SLUG1), ("int", "2"), ("int", "50"), ("boolean", "false")],
    63: [("bigint", "5")],
    64: [T(""), ("int", "50"), T("source"), T("%source%")],
    65: [T("database"), ("int", "20"), T("source"), T("%source%")],
    66: [("uuid", q(J1))],
    67: [T(U)],
}

rows = [json.loads(l) for l in open(sys.argv[1], encoding="utf-8") if l.startswith("{")]
out = ["\\set ON_ERROR_STOP off", "\\pset pager off", "SET plan_cache_mode = force_custom_plan;", "SET jit = off;", "SET statement_timeout = 0;", ""]
meta = {}
for r in rows:
    n = r["n"]
    types = ", ".join(t for t, _ in P[n])
    vals = ", ".join(v for _, v in P[n])
    nm = f"e{n}"
    sql = r["sql"].replace(";", "")
    out.append(f"\\echo ==== ENTRY {n} {r['file']}:{r['line']}")
    out.append(f"PREPARE {nm}({types}) AS {sql};" if types else f"PREPARE {nm} AS {sql};")
    ex = f"EXPLAIN (ANALYZE, BUFFERS) EXECUTE {nm}({vals});" if types else f"EXPLAIN (ANALYZE, BUFFERS) EXECUTE {nm};"
    out.append("\\echo -- cold")
    out.append(ex)
    out.append("\\echo -- warm")
    out.append(ex)
    out.append(f"DEALLOCATE {nm};")
    out.append("")
    meta[n] = {"file": r["file"], "line": r["line"], "params": P[n]}
open(sys.argv[2] + "/explain.sql", "w", encoding="utf-8", newline="\n").write("\n".join(out))
json.dump(meta, open(sys.argv[2] + "/explain-params.json", "w"), indent=1)
print(len(rows), "entries")

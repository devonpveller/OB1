#!/usr/bin/env python3
# rw-db-query-timeout round 6: EXPLAIN (ANALYZE, BUFFERS) of every allow-list statement, at the lab's seed sizes, as the role the workbench connects as (ob_workbench).
#   python3 allow-list-explain.py <allow-resolved.jsonl> <out-dir>     writes <out-dir>/explain.sql (psql script) and <out-dir>/explain-params.json
# P is keyed by "file:line" of the statement (as allow-list-sql.ts prints it), NOT by position: the allow-list changes, the keys do not. A statement with no entry stops the script.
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
    "batch/repo.ts:181": [T(U), ("int", "100")],
    "batch/repo.ts:249": [("uuid", q(B1))],
    "contracts/repo/attention.ts:27": [T(U)], "contracts/repo/attention.ts:99": [T(U)], "contracts/repo/attention.ts:172": [T(U)],
    "contracts/repo/attention.ts:147": [T(U), ("text[]", arr(TOPICS))],
    "contracts/repo/attention.ts:160": [T(U), ("text[]", arr(TOPICS_OPEN)), ("timestamptz", q("2026-01-01"))],
    "contracts/repo/cast.ts:212": [T("pres-1"), T(U)], "contracts/repo/cast.ts:716": [T("pres-1"), T(U)],
    "contracts/repo/cleanup.ts:82": [],
    "contracts/repo/dependence_set.ts:19": [("uuid[]", arr(SRCS))],
    "contracts/repo/episode_sources.ts:39": [("uuid", q(IDEA1))],
    "contracts/repo/gaps.ts:335": [T(U)],
    "contracts/repo/ideas.ts:49": [("int", "50"), T(U)],
    "contracts/repo/ideas.ts:206": [("text[]", arr(LEAD_SRCS)), T(U), T(KEY)],
    "contracts/repo/ideas.ts:504": [T("https://example.org/held/5"), T(U)],
    "contracts/repo/ideas.ts:585": [T(SRC1)],
    "contracts/repo/ideas.ts:611": [("int", "50"), T(U)],
    "contracts/repo/insights.ts:126": [("uuid", q(EVROOT))],
    "contracts/repo/insights.ts:199": [T(U)], "contracts/repo/insights_b.ts:112": [T(U), ("timestamptz", q("2026-01-01"))], "contracts/repo/insights_b.ts:132": [T(U)],
    "contracts/repo/knowledge.ts:373": [("text[]", arr(SRCS)), T(U)],
    "contracts/repo/knowledge.ts:468": [T("database"), ("int", "20"), ("boolean", "false")],
    "contracts/repo/knowledge.ts:754": [("text[]", arr(SRCS)), ("text[]", arr(URLS))],
    "contracts/repo/library.ts:43": [("int", "3650"), ("int", "50")], "contracts/repo/library.ts:52": [("int", "3650")],
    "contracts/repo/library.ts:141": [("uuid[]", arr(SRCS)), ("uuid[]", arr(CLAIMS)), T("x"), T("x"), T("x"), T(U)],
    "contracts/repo/library.ts:248": [("int", "50")],
    "contracts/repo/lifecycle.ts:64": [("uuid", q(SRC1)), ("jsonb", "NULL")],
    "contracts/repo/references.ts:377": [T("user_document"), T(PATH1), ("boolean", "false")],
    "contracts/repo/references.ts:659": [("uuid[]", arr(SRCS[:5])), ("int[]", "'{1,1,1,1,1}'"), ("int[]", "'{0,0,0,0,0}'"), ("jsonb", "NULL"), T(U)],
    "contracts/repo/references.ts:675": [("uuid[]", arr([uid("rr", k) for k in range(1, 6)])), T(U)],
    "contracts/repo/research_runs.ts:132": [("uuid", q(J1))],
    "contracts/repo/sessions.ts:158": [("text", "NULL"), ("int", "50"), T(U), T(KEY), T(U)],
    "contracts/repo/sessions.ts:176": [("int", "50")],
    "contracts/repo/sessions.ts:188": [("int", "50"), T(U)],
    "contracts/repo/sources.ts:70": [("text[]", arr(["https://example.org/p/65", "https://example.org/p/130", "https://example.org/gone/1", "https://example.org/p/7"]))],
    "contracts/repo/suggestions.ts:219": [T(U), ("int", "50")],
    "contracts/repo/suggestions.ts:292": [("int", "50"), T(U)],
    "contracts/repo/system.ts:33": [("text", "NULL"), ("timestamptz", "NULL"), ("int", "50"), T(U), T(U)],
    "contracts/repo/trust.ts:234": [("uuid", q(SYNTH))],
    "contracts/repo/trust.ts:249": [("uuid", q(J1)), T(U), T(KEY), T(U)],
    "data_export/catalog.ts:150": [T(U)], "data_export/catalog.ts:164": [T(U)], "data_export/catalog.ts:210": [T(U), T(U)], "data_export/catalog.ts:226": [T(U)], "data_export/documents.ts:27": [T(U)],
    "documents/candidates.ts:53": [T("doc"), ("text", "NULL"), ("int", "50"), T(U)],
    "documents/ownership.ts:241": [("text[]", arr(PATHS)), T(U), ("text[]", arr(PATHS))],
    "documents/ownership.ts:255": [("text[]", arr(["documents/lab-user-1/"])), T(U)],
    "documents/refinery.ts:192": [("uuid", q(SRC1))],
    "documents/refinery.ts:362": [("uuid", q(SRC1)), T("lab-user-0")],
    "documents/repo.ts:299": [],
    "export/repo.ts:79": [T("user_document"), T(PATH1)],
    "export/repo.ts:129": [T(PATH1), ("text[]", arr(SRCS))],
    "intake/repo.ts:113": [T("import"), T(U), ("boolean", "false"), ("text", "NULL"), ("int", "50"), ("text", "NULL")],
    "intake/repo.ts:155": [T(U), ("boolean", "false"), ("text", "NULL"), ("text", "NULL"), ("int", "50")],
    "outcome/repo.ts:162": [T(U), ("int", "300"), ("int", "50")],
    "repositories/import.ts:69": [T(U), ("boolean", "false"), ("int", "50")],
    "repositories/sources.ts:165": [],
    "routes/documents.ts:39": [T("user_document"), T(PATH1), T(U), ("boolean", "false")],
    "routes/graph.ts:96": [T(SLUG1), ("int", "2"), ("int", "50"), ("boolean", "false")],
    "routes/grounding.ts:38": [("bigint", "5")],
    "routes/search.ts:104": [T(""), ("int", "50"), T("source"), T("%source%")],
    "routes/search.ts:109": [T("database"), ("int", "20"), T("source"), T("%source%")],
    "sessions/repo.ts:90": [("uuid", q(J1))],
    "uploads/sessions.ts:197": [T(U)],
}

rows = [json.loads(l) for l in open(sys.argv[1], encoding="utf-8") if l.startswith("{")]
out = ["\\set ON_ERROR_STOP off", "\\pset pager off", "SET plan_cache_mode = force_custom_plan;", "SET jit = off;", "SET statement_timeout = 0;", ""]
meta = {}
for r in rows:
    n = r["n"]
    key = f"{r['file']}:{r['line']}"
    types = ", ".join(t for t, _ in P[key])
    vals = ", ".join(v for _, v in P[key])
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
    meta[key] = {"file": r["file"], "line": r["line"], "params": P[key]}
open(sys.argv[2] + "/explain.sql", "w", encoding="utf-8", newline="\n").write("\n".join(out))
json.dump(meta, open(sys.argv[2] + "/explain-params.json", "w"), indent=1)
print(len(rows), "entries")

#!/usr/bin/env bash
# rw-wiki-compile-portions lab: the wiki service with a throwaway Postgres + PostgREST and a fake model, killed for real.
# Disposable and isolated: containers, volume and an --internal network named $P-*; synthetic rows only.
#   LAB_PREFIX  must start "wt-" (default wt-wcp-lab)      LAB_SUBNET  a free /24 (default 10.250.103.0/24)
#   LAB_IMG     the wiki-service image to run (default openbrain-wiki:wt-wiki-compile-portions)
#   LAB_SRC     an OB1 tree whose docker/wiki-service and recipes are mounted over the image's (default: this tree)
#               - another commit's tree gives the RED runs
#   LAB_N       entities (default 2600)
# usage: catch-up-lab.sh up [nomark] | ws | mode '<json>' | verify | status | recompile | waitidle [s] | waitdone [s]
#        | psql "<sql>" | killchild [SIG] | log [n] | node <args> | down
#   LAB_VIEWER  for case G7: a wiki-viewer image, or a folder with its files, node_modules and lib/shared
#        | all            red on the tree LAB_BASE (when set), then every green case; ends "LAB: n passed, m failed"
#        | selftest       the helper that searches the logs: SELFTEST: ... has 0
#        | red | green [g1 ... g7]     only these (g7 needs g6 before it)
set -uo pipefail
export MSYS_NO_PATHCONV=1
P="${LAB_PREFIX:-wt-wcp-lab}"; SUBNET="${LAB_SUBNET:-10.250.103.0/24}"; IMG="${LAB_IMG:-openbrain-wiki:wt-wiki-compile-portions}"; N="${LAB_N:-2600}"
case "$P" in wt-*) ;; *) echo "LAB_PREFIX must start with wt-" >&2; exit 2 ;; esac
case "$SUBNET" in 192.168.*|10.250.97.*|10.251.88.*) echo "subnet $SUBNET is not free" >&2; exit 2 ;; esac
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && (pwd -W 2>/dev/null || pwd))"
OB1="$(cd "$HERE/../../.." && (pwd -W 2>/dev/null || pwd))"
SRC="${LAB_SRC:-$OB1}"; NET="$P-net"; FX="$OB1/docker/wiki-viewer/test/fixtures/db"
CAP="--cpus 1 --memory 1g"
say() { printf '[lab] %s\n' "$*"; }
# Every search in the output of a command goes through this. `docker logs ... | grep -q` ends at the first match; docker then
# fails on the closed pipe, and with pipefail the answer is "no" although the line is there (selftest shows it).
has() { local t; t="$(cat)"; grep -q "$@" <<<"$t"; }
node_() { docker run --rm -i $CAP --network "$NET" -v "$HERE:/lab:ro" -v "$P-vault:/wiki" --entrypoint node "$IMG" "$@"; }
psql_() { docker exec -i "$P-db" psql -U postgres -d openbrain -v ON_ERROR_STOP=1 -qtA "$@"; }
c_down() { docker rm -f -v "$P-viewer" "$P-ws" "$P-llm" "$P-rest" "$P-postgrest" "$P-db" >/dev/null 2>&1; docker volume rm "$P-vault" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1; say "removed $P-*"; }
c_up() {
  c_down >/dev/null
  docker network create --internal --subnet "$SUBNET" "$NET" >/dev/null || return 1
  docker volume create "$P-vault" >/dev/null
  docker run -d $CAP --name "$P-db" --network "$NET" --network-alias openbrain-db -e POSTGRES_PASSWORD=fixture -e POSTGRES_DB=openbrain \
    -v "$FX/00-roles.sql:/docker-entrypoint-initdb.d/00-roles.sql:ro" -v "$OB1/docker/init-wiki-pages.sql:/docker-entrypoint-initdb.d/10-wiki-pages.sql:ro" \
    -v "$FX/20-brain.sql:/docker-entrypoint-initdb.d/20-brain.sql:ro" postgres:16-alpine >/dev/null
  local i=0; until docker logs "$P-db" 2>&1 | has "init process complete" && docker exec "$P-db" pg_isready -h 127.0.0.1 -U postgres -q 2>/dev/null; do i=$((i+1)); [ $i -gt 90 ] && { say "db did not start"; return 1; }; sleep 1; done
  psql_ -v n="$N" < "$HERE/catch-up-lab.sql" >/dev/null || return 1
  docker run -d $CAP --name "$P-postgrest" --network "$NET" --network-alias openbrain-postgrest -e PGRST_DB_URI=postgres://postgres:fixture@openbrain-db:5432/openbrain \
    -e PGRST_DB_SCHEMAS=public -e PGRST_JWT_SECRET=lab-only-lab-only-lab-only-lab-only -e PGRST_DB_POOL=6 -e PGRST_SERVER_PORT=3000 ${LAB_MAX_ROWS:+-e PGRST_DB_MAX_ROWS=$LAB_MAX_ROWS} postgrest/postgrest:v12.2.3 >/dev/null
  docker run -d $CAP --name "$P-rest" --network "$NET" --network-alias openbrain-rest -v "$OB1/docker/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null
  docker run -d $CAP --name "$P-llm" --network "$NET" --network-alias llm-stub -v "$HERE:/lab:ro" --entrypoint node "$IMG" /lab/catch-up-lab.mjs llm >/dev/null
  i=0; until node_ /lab/catch-up-lab.mjs get "http://openbrain-rest/rest/v1/entities?select=id&limit=1" 2>/dev/null | has '"id"'; do i=$((i+1)); [ $i -gt 30 ] && { say "rest did not start"; return 1; }; sleep 1; done
  node_ /lab/catch-up-lab.mjs seed "$N" "${1:-}"
}
# the service: watch every minute, no worker, no workbench; WS_ENV adds or overrides (-e X=y ...)
c_ws() {
  docker rm -f -v "$P-ws" >/dev/null 2>&1
  local TOK; TOK="$(node_ /lab/catch-up-lab.mjs token)"
  docker run -d --cpus 2 --memory 2g --name "$P-ws" --network "$NET" -v "$P-vault:/wiki" -v "$SRC/recipes:/recipes:ro" \
    -v "$SRC/docker/wiki-service/wiki-service.mjs:/app/wiki-service.mjs:ro" -v "$SRC/docker/wiki-service/lib:/app/lib:ro" \
    -e OPEN_BRAIN_URL=http://openbrain-rest -e OPEN_BRAIN_SERVICE_KEY="$TOK" -e OPEN_BRAIN_REST_TOKEN="$TOK" -e MCP_ACCESS_KEY=lab-key -e LLM_API_KEY=stub -e LLM_BASE_URL=http://llm-stub:8080/v1 -e LLM_MODEL=stub-model \
    -e LLM_RETRY_BACKOFF_MS=50 -e WIKI_GIT_DIR=/wiki -e WIKI_OUT_DIR=/wiki/content -e DRAIN_BEFORE_COMPILE=false -e WORKER_URL=http://127.0.0.1:9 -e WORKBENCH_URL=http://127.0.0.1:9 \
    -e WIKI_WATCH_INTERVAL_MIN=1 -e WIKI_RETRY_BASE_MIN=0.2 -e WIKI_RETRY_MAX_MIN=1 -e WIKI_BACKFILL_SUPERVISOR_MIN=0 -e WIKI_BACKFILL_CONTINUE_MIN=0 -e WIKI_COMPILE_TIMEOUT_MIN=1 -e WIKI_PORTION_MIN=0.5 -e WIKI_STUCK_MIN=0.4 -e WIKI_FAILED_WAIT_MIN=0.2 -e WIKI_FAILED_WAIT_MAX_MIN=1 -e WIKI_SETTLE_S=2 -e TZ=UTC \
    ${WS_ENV:-} "$IMG" >/dev/null
}
c_mode() { node_ /lab/catch-up-lab.mjs get http://llm-stub:8080/mode POST "$1"; }
c_verify() { node_ /lab/catch-up-lab.mjs verify; }
c_status() { node_ /lab/catch-up-lab.mjs get "http://$P-ws:8000/status"; }
c_recompile() { node_ /lab/catch-up-lab.mjs get "http://$P-ws:8000/recompile" POST; }
c_psql() { psql_ -c "$1"; }
c_node() { node_ "$@"; }
c_log() { docker logs "$P-ws" 2>&1 | tail -"${1:-40}" | cut -c1-400; }
c_killchild() { docker exec "$P-ws" sh -c 'p=$(pgrep -f generate-wiki.mjs | head -1); [ -n "$p" ] && kill -'"${1:-KILL}"' $p && echo "killed child $p"'; }
state_() { docker run --rm -v "$P-vault:/wiki:ro" --entrypoint cat "$IMG" /wiki/.wikistate.json 2>/dev/null; }
c_waitidle() { local i=0; until c_status 2>/dev/null | has '"running":false'; do i=$((i+3)); [ $i -gt "${1:-300}" ] && { say "still running"; return 1; }; sleep 3; done; }
c_waitdone() { local i=0; until c_status 2>/dev/null | has '"pages_waiting":0' && state_ | has '"unfinished": false'; do i=$((i+4)); [ $i -gt "${1:-900}" ] && { say "not done after ${1:-900} s"; return 1; }; sleep 4; done; }
# the pages on the record are taken up by the change watch when their time comes
c_waitrecord() { local i=0; until c_verify | has '"on_record":0'; do i=$((i+5)); [ $i -gt "${1:-600}" ] && { say "pages still on the record"; return 1; }; sleep 5; done; }
waiting_() { c_status 2>/dev/null | grep -oE '"pages_waiting":[0-9]+' | head -1; }
# rows whose request failed wait out their back-off (6 minutes and more); then the change watch writes them, though nothing is to be compiled
c_waitrows() { local i=0; until ! docker exec "$P-ws" grep -q '"content/' /wiki/content/.unsynced-rows.json 2>/dev/null; do i=$((i+5)); [ $i -gt "${1:-900}" ] && { say "rows still on the retry record"; return 1; }; sleep 5; done; }

pass=0; fail=0
ok() { if eval "$2"; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; fi; }
f() { echo "$V" | sed -E "s/.*\"$1\":\"?([^,\"}]*).*/\1/"; }
V=""; v() { V="$(c_verify)"; echo "     $V"; }

red() { # the base: LAB_BASE = an OB1 tree of the commit before this item
  local keep="$SRC"; SRC="${LAB_BASE:?LAB_BASE = an OB1 tree of the base commit}"
  echo "== RED 1: $N changed entities, the time limit ends the run: the next run starts over and nothing counts"
  c_up >/dev/null || return 1; c_mode '{"delayMs":60}' >/dev/null; WS_ENV="-e WIKI_WATCH_ENABLED=false" c_ws; sleep 5; c_waitidle 200; local m1; v; m1="$(f model_calls)"
  ok "R1 the run was killed and the mark did not move" '[ "$(f mark)" = "2026-12-23T08:00:00.000Z" ]'
  ok "R2 no source page was written though pages citing them were due" '[ "$(f source_pages)" = 0 ]'
  c_log 5; ok "R3 the reported reason is the start of stderr or nothing about the limit" 'c_log 400 | has "compile FAILED" && ! c_log 400 | has -i "time limit"'
  c_recompile >/dev/null; sleep 5; c_waitidle 200; v; ok "R4 the second run repeats the first one ($m1 calls before; repeated: $(f repeated_calls))" '[ "$(f repeated_calls)" -gt 50 ]'
  echo "== RED 2: with a limit that is long enough, a FULL compile of 1000 passes the mark over the other $((N-1000))"
  c_up >/dev/null || return 1; WS_ENV="-e WIKI_WATCH_ENABLED=false -e WIKI_COMPILE_TIMEOUT_MIN=30" c_ws; sleep 5; c_waitidle 900; c_recompile >/dev/null; sleep 5; c_waitidle 300; v
  ok "R5 pages are left out for good: the mark moved past them" '[ "$(f mark)" != "2026-12-23T08:00:00.000Z" ] && [ "$(f not_current)" -gt 1000 ]'
  SRC="$keep"
}
g1() {
  echo "== G1: the same $N changes, the same 1-minute limit"
  c_up >/dev/null || return 1; c_mode '{"delayMs":60}' >/dev/null; c_ws; sleep 40; v
  ok "G1a oldest change first" '[ "$(f oldest_change_first)" = true ]'
  ok "G1b progress is saved while it runs, and source pages come with the portions" '[ "$(f mark)" != "2026-12-23T08:00:00.000Z" ] && [ "$(f source_pages)" -gt 0 ]'
  c_status | cut -c1-500; c_waitdone 1200; v
  ok "G1c every page is current, no page was written twice" '[ "$(f not_current)" = 0 ] && [ "$(f repeated_calls)" = 0 ] && [ "$(f model_calls)" = "$N" ]'
  ok "G1d every cited source has its page" '[ "$(f source_pages)" = $((N/50)) ]'
  c_recompile >/dev/null; sleep 6; c_waitidle 120; v; ok "G1e another compile writes nothing again" '[ "$(f model_calls)" = "$N" ]'

}
g2() {
  echo "== G2: real kills at several points, changes meanwhile"
  c_up >/dev/null || return 1; c_mode '{"delayMs":30}' >/dev/null; c_ws; sleep 12
  psql_ -c "SELECT lab_change(10000+i) FROM generate_series(3, 60, 3) i; UPDATE entities SET updated_at='2026-12-24T01:00:00Z' WHERE id BETWEEN 11500 AND 11999; DELETE FROM thought_entities WHERE entity_id IN (12100,12101); DELETE FROM source_entities WHERE entity_id IN (12100); DELETE FROM entities WHERE id IN (12100,12101)" >/dev/null
  local k; for k in 9 17 6; do sleep $k; echo "     service killed; $(waiting_)"; docker kill -s KILL "$P-ws" >/dev/null; docker start "$P-ws" >/dev/null; done
  sleep 14; c_killchild KILL; psql_ -c "SELECT lab_change(10000+i) FROM generate_series(1000, 1010) i, lab_change(12599)" >/dev/null
  sleep 20; echo "     database stopped for 20 s"; docker stop -t 2 "$P-db" >/dev/null; sleep 20; docker start "$P-db" >/dev/null
  sleep 25; c_killchild TERM
  c_waitdone 1500; c_waitrecord; v; echo "     rows on the retry record: $(docker exec "$P-ws" grep -c '"content/' /wiki/content/.unsynced-rows.json 2>/dev/null)"; c_waitrows 900; v
  ok "G2a every entity's page shows its last change" '[ "$(f not_current)" = 0 ]'
  ok "G2b pages written twice ($(f repeated_calls)): at most one a stop, and what one second holds for each of the three kills of the service" '[ "$(f repeated_calls)" -le 78 ]'
  ok "G2c the log names the signal" 'docker logs "$P-ws" 2>&1 | has "killed by signal SIGKILL"'

}
g3() {
  echo "== G3: a page that hangs: the limit is named, the others are not held up"
  LAB_KEEP=$N; N=60; c_up >/dev/null || return 1; c_mode '{"hang":"Lab 5"}' >/dev/null; c_ws
  c_waitdone 1200; v; docker logs "$P-ws" 2>&1 | grep -E "compile FAILED" | head -2 | cut -c1-330
  ok "G3a only the hanging page is not current" '[ "$(f not_current)" = 1 ] && [ "$(f last_not_current)" = 5 ]'
  ok "G3b the log names the time limit, what it was, and the elapsed time" 'docker logs "$P-ws" 2>&1 | has -E "killed by the time limit: nothing had moved for 0\.4 min \(after 0\.[0-9] min, signal SIGTERM\)"'
  ok "G3c so does the notice" 'node_ -e "console.log(require(\"fs\").readFileSync(\"/wiki/content/.compile-notifications.jsonl\",\"utf8\"))" | has "part of a compile stopped: time limit.*killed by the time limit"'
  c_mode '{"hang":""}' >/dev/null; c_waitrecord; v; ok "G3d the cause is gone, nothing else changed: the watch has it written" '[ "$(f not_current)" = 0 ]'

}
g4() {
  echo "== G4: the model is down for a while"
  c_up >/dev/null || return 1; c_mode '{"fail":true}' >/dev/null; c_ws; sleep 45; c_mode '{"fail":false}' >/dev/null; c_waitdone 600; c_waitrecord; v
  ok "G4 every page is current afterwards" '[ "$(f not_current)" = 0 ]'

}
g5() {
  echo "== G5: no progress mark: every entity, in portions; a source hidden meanwhile is withdrawn before the next portion"
  N=400; c_up nomark >/dev/null || return 1; psql_ -c "UPDATE sources SET retraction_committed_at=now(), updated_at=now() WHERE title LIKE 'LABSOURCE50 %'" >/dev/null
  c_mode '{"delayMs":250}' >/dev/null; WS_ENV="-e WIKI_PORTION_MIN=0.2" c_ws; sleep 45
  psql_ -c "UPDATE sources SET retraction_committed_at=now(), updated_at=now() WHERE title LIKE 'LABSOURCE100 %'" >/dev/null; sleep 30
  local h i; h="$(psql_ -c "SELECT count(*) FROM wiki_pages WHERE body LIKE '%LABSOURCE100 %' OR body LIKE '%LABSOURCE50 %' OR slug LIKE '%000000000100' OR slug LIKE '%000000000050'")"
  ok "G5a no page shows a hidden source, 30 s later and with the catch-up still running ($(waiting_))" '[ "$h" = 0 ]'
  c_waitdone 900; v; docker logs "$P-ws" 2>&1 | grep -m1 "no progress mark"
  ok "G5b every entity's page was written" '[ "$(f not_current)" = 0 ]'
  h="$(psql_ -c "SELECT count(*) FROM wiki_pages WHERE body LIKE '%LABSOURCE100 %' OR body LIKE '%LABSOURCE50 %'")"; ok "G5c and none names a hidden source" '[ "$h" = 0 ]'

}
g6() {
  echo "== G6: an old row, a missing row and three withheld ones on the record"
  N=20; c_up >/dev/null || return 1; c_ws; c_waitdone 200
  psql_ -c "UPDATE wiki_pages SET body='old text', updated_at='2026-12-01' WHERE slug='content/person/person-lab-3'; DELETE FROM wiki_pages WHERE slug='content/person/person-lab-4'" >/dev/null
  docker exec "$P-ws" node --input-type=module -e "const m=await import('/recipes/_shared/wiki-pages.mjs');const fs=await import('fs');const s=[11,12,13].map(i=>'content/person/person-lab-'+i);m.recordWithheldPages(s);const d=new Date(Date.now()-3600e3);for(const i of [3,4])fs.utimesSync('/wiki/content/person/person-lab-'+i+'.md',d,d);fs.writeFileSync('/wiki/content/.unsynced-rows.json',JSON.stringify({rows:Object.fromEntries(s.map(x=>[x,{error:'aborted',tag:'t',at:'2026-12-20T00:00:00.000Z',attempts:2,nextAt:0}]))}))" 2>/dev/null
  psql_ -c "DELETE FROM wiki_pages WHERE slug IN ('content/person/person-lab-11','content/person/person-lab-12','content/person/person-lab-13')" >/dev/null
  c_recompile >/dev/null; sleep 5; c_waitidle 100; c_recompile >/dev/null; sleep 5; c_waitidle 100
  docker logs "$P-ws" 2>&1 | grep -E "retried|recorded to be written" | cut -c1-260
  ok "G6a the withheld rows were counted and left the record" 'docker logs "$P-ws" 2>&1 | has "3 withheld on purpose" && ! docker exec "$P-ws" grep -q person-lab-1 /wiki/content/.unsynced-rows.json'
  ok "G6b the old and the missing row were written again" '[ "$(psql_ -c "SELECT count(*) FROM wiki_pages WHERE slug IN ('"'content/person/person-lab-3','content/person/person-lab-4'"') AND body LIKE '"'%version=2.%'"'")" = 2 ]'

}
g7() { # after g6
  [ -n "${LAB_VIEWER:-}" ] || { echo "skip G7: LAB_VIEWER (a wiki-viewer image, or a folder with its files, node_modules and lib/shared) is not set"; return 0; }
  echo "== G7: the viewer's health tells a small drift that heals by itself from a fault"
  local img=node:22-slim mnt=(-v "$LAB_VIEWER:/viewer:ro"); [ -d "$LAB_VIEWER" ] || { img="$LAB_VIEWER"; mnt=(); }
  local TOK; TOK="$(node_ /lab/catch-up-lab.mjs token)"
  docker run -d --cpus 2 --memory 2g --name "$P-viewer" --network "$NET" "${mnt[@]}" -w /viewer -v "$P-vault:/wiki:ro" -e OPEN_BRAIN_URL=http://openbrain-rest -e OPEN_BRAIN_REST_TOKEN="$TOK" -e OPEN_BRAIN_SERVICE_KEY="$TOK" \
    -e WIKI_NAV_MIN_ROWS=0 -e WORKBENCH_KEY=lab-key -e WIKI_DB_PROBE_MS=1000 -e WIKI_RECONCILE_INTERVAL_MS=5000 "$img" node serve.mjs >/dev/null
  i=0; until health_ 2>/dev/null | has "^200"; do i=$((i+1)); [ $i -gt 40 ] && break; sleep 2; done
  h="$(health_)"; echo "     $h"; ok "G7a no drift: 200" '[[ "$h" == "200 0 0 "* ]]'
  psql_ -c "UPDATE wiki_pages SET updated_at='2026-12-01' WHERE slug='content/person/person-lab-7'" >/dev/null; docker exec "$P-ws" touch /wiki/content/person/person-lab-7.md; sleep 8
  h="$(health_)"; echo "     $h"; ok "G7b one row older than its file, written a moment ago: 200, listed as healing" '[[ "$h" == "200 1 1 "* ]]'
  docker exec "$P-ws" node -e "const d=new Date(Date.now()-121*60e3);require('fs').utimesSync('/wiki/content/person/person-lab-7.md',d,d)"; sleep 8
  h="$(health_)"; echo "     $h"; ok "G7c the same after 121 minutes: 503 with the reason" '[[ "$h" == "503 1 0 "*"does not heal by itself"* ]]'
}
green() { local g; for g in ${*:-g1 g2 g3 g4 g5 g6 g7}; do "$g"; done; }
health_() { node_ --input-type=module -e "const r=await fetch('http://$P-viewer:8080/__health');const j=await r.json();console.log(r.status,j.reconcile.drift,j.reconcile.healing.length,j.reasons.join(' | '))"; }
c_selftest() { # a line, and 150 KB behind it: how often does each form of the question miss the line?
  local i old=0 new=0; docker rm -f "$P-ws" >/dev/null 2>&1
  docker run -d --network none --name "$P-ws" --entrypoint node "$IMG" -e 'console.log("killed by signal SIGKILL"); for (let i = 0; i < 1500; i++) console.log(String(i).padEnd(100, "x"))' >/dev/null || return 1
  docker wait "$P-ws" >/dev/null
  for i in $(seq 1 30); do docker logs "$P-ws" 2>&1 | grep -q "killed by signal SIGKILL" || old=$((old+1)); docker logs "$P-ws" 2>&1 | has "killed by signal SIGKILL" || new=$((new+1)); done
  docker logs "$P-ws" 2>&1 | has "not in the log" && new=$((new+100))
  docker rm -f "$P-ws" >/dev/null; echo "SELFTEST: wrong answers in 30: grep -q $old, has $new"; [ "$new" = 0 ]
}
c_all() { [ -n "${LAB_BASE:-}" ] && red; green; [ -n "${LAB_LEAVE:-}" ] || c_down; echo "LAB: $pass passed, $fail failed"; [ "$fail" = 0 ]; }
c_green() { green "$@"; c_down; echo "LAB: $pass passed, $fail failed"; [ "$fail" = 0 ]; }
c_red() { red; c_down; echo "LAB: $pass passed, $fail failed"; }
c="${1:-}"; shift || true
case "$c" in up|ws|mode|verify|status|recompile|waitidle|waitdone|psql|killchild|log|node|down|all|red|green|selftest) "c_$c" "$@" ;; *) sed -n '2,19p' "$0"; exit 2 ;; esac

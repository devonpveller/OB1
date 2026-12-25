#!/usr/bin/env bash
# rw-wiki-compile-portions: the lab with the REAL schema (real/lib.mjs). Disposable, isolated (--internal), synthetic rows only.
#   LAB_PREFIX  must start "wt-" (default wt-wcp-real)     LAB_SUBNET  a free /24 (default 10.250.105.0/24)
#   LAB_IMG     the wiki-service image (default openbrain-wiki:wt-wiki-compile-portions)
#   LAB_SRC     an OB1 tree whose service and recipes run (default: this one); another commit's tree gives a RED run
#   LAB_BASE    the base tree (bda710e2), for the case 'switch' (the old service, the interim run, the way back)
#   LAB_K       databases, so that many runs can go side by side (default 3)
#   LAB_OUT     a folder for the logs of bad sequences (optional)
# usage: real-lab.sh up | directed <k> [case ...] | fuzz <k> <first seed> <count> | sql <k> "<sql>" | down
#        | mutants [id ...]   (after up) the wiring of the service: each mutant's case must go red
#        | all [sequences]   up, every directed case, the random sequences on all databases side by side (default 150), down
set -uo pipefail
export MSYS_NO_PATHCONV=1
P="${LAB_PREFIX:-wt-wcp-real}"; SUBNET="${LAB_SUBNET:-10.250.105.0/24}"; IMG="${LAB_IMG:-openbrain-wiki:wt-wiki-compile-portions}"; K="${LAB_K:-3}"
case "$P" in wt-*) ;; *) echo "LAB_PREFIX must start with wt-" >&2; exit 2 ;; esac
case "$SUBNET" in 192.168.*|10.250.97.*|10.251.88.*) echo "subnet $SUBNET is not free" >&2; exit 2 ;; esac
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && (pwd -W 2>/dev/null || pwd))"
OB1="$(cd "$HERE/../../.." && (pwd -W 2>/dev/null || pwd))"; SRC="${LAB_SRC:-$OB1}"; NET="$P-net"
say() { printf '[real-lab] %s\n' "$*"; }
has() { local t; t="$(cat)"; grep -q "$@" <<<"$t"; } # not `| grep -q`: see catch-up-lab.sh
c_down() { local x; x="$(docker ps -aq --filter "name=^$P-")"; [ -n "$x" ] && docker rm -f -v $x >/dev/null 2>&1; docker volume rm "$P-init" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1; say "removed $P-*"; }
c_up() {
  c_down >/dev/null; docker network create --internal --subnet "$SUBNET" "$NET" >/dev/null || return 1
  docker volume create "$P-init" >/dev/null
  # the init files in the order of docker-compose.yml, whatever they are at this commit
  grep -oE '\.{1,2}/[A-Za-z0-9_./-]+\.sql:/docker-entrypoint-initdb\.d/[0-9]{3}-[a-z0-9.-]+\.sql' "$OB1/docker/docker-compose.yml" | sort -u | sed -E 's#^([^:]+):/docker-entrypoint-initdb\.d/(.+)$#cp "/src/docker/\1" "/stage/\2" || exit 1#' \
    | docker run --rm -i -v "$OB1:/src:ro" -v "$P-init:/stage" --entrypoint sh "$IMG" || return 1
  docker run -d --cpus 2 --memory 2g --name "$P-db" --network "$NET" --network-alias db -e POSTGRES_PASSWORD=fixture -e POSTGRES_DB=openbrain -v "$P-init:/docker-entrypoint-initdb.d:ro" \
    pgvector/pgvector:pg16 -c fsync=off -c max_connections=200 >/dev/null
  local i=0 k; until docker logs "$P-db" 2>&1 | has "init process complete" && docker exec "$P-db" pg_isready -h 127.0.0.1 -q; do
    i=$((i+1)); if [ $i -gt 300 ] || ! docker ps -q --filter "name=^$P-db" | has .; then docker logs --tail 20 "$P-db"; return 1; fi; sleep 1; done
  docker exec -i "$P-db" psql -U postgres -d openbrain -v ON_ERROR_STOP=1 -q < "$HERE/real/setup.sql" || return 1
  for k in $(seq 1 "$K"); do
    docker exec "$P-db" psql -U postgres -qc "CREATE DATABASE f$k TEMPLATE openbrain" || return 1
    docker run -d --cpus 0.7 --memory 300m --name "$P-rest$k" --network "$NET" --network-alias "rest$k" -e PGRST_DB_URI="postgres://ob_rest_authenticator:labpw@db:5432/f$k" -e PGRST_DB_SCHEMAS=public \
      -e PGRST_JWT_SECRET=lab-only-lab-only-lab-only-lab-only -e PGRST_JWT_AUD=openbrain-rest -e PGRST_DB_POOL=8 postgrest/postgrest:v12.2.3 >/dev/null
    docker run -d --cpus 0.5 --memory 300m --name "$P-adm$k" --network "$NET" --network-alias "adm$k" -e PGRST_DB_URI="postgres://postgres:fixture@db:5432/f$k" -e PGRST_DB_SCHEMAS=public \
      -e PGRST_DB_ANON_ROLE=postgres -e PGRST_DB_POOL=8 postgrest/postgrest:v12.2.3 >/dev/null
  done
  say "up: $K database(s) with $(docker exec "$P-db" sh -c 'ls /docker-entrypoint-initdb.d | wc -l') init files"
}
run_() { # <name> <k> <script> args
  local n="$1" k="$2"; shift 2; docker rm -f "$P-$n" >/dev/null 2>&1
  docker run --rm --init --name "$P-$n" --cpus 1 --memory 1g --network "$NET" -e K="$k" --tmpfs /wiki -v "$HERE/real:/t:ro" ${LAB_OUT:+-v "$LAB_OUT:/out"} \
    -v "$SRC/recipes:/recipes:ro" -v "$SRC/docker/wiki-service/wiki-service.mjs:/app/wiki-service.mjs:ro" -v "$SRC/docker/wiki-service/lib:/app/lib:ro" ${LAB_BASE:+-v "$LAB_BASE/docker/wiki-service:/appb:ro"} --entrypoint node "$IMG" "$@"
}
c_directed() { local k="${1:-1}"; shift || true; run_ "d$k" "$k" /t/directed.mjs "$@"; }
c_fuzz() { run_ "f$1" "$1" /t/fuzz.mjs "$2" "$3"; }
c_sql() { docker exec -i "$P-db" psql -U postgres -d "f$1" -c "$2"; }
c_mutants() {
  local id t w what killed=0 n=0 keep="$SRC"; t="$(mktemp -d)"
  for id in ${*:-W1 W2 W3 W4 W5 W6 W7 W8 W9 W10 W11 W12 W13 W14 W15 W16 W17 W18 W19}; do
    n=$((n+1)); mkdir -p "$t/$id"; w="$(cd "$t/$id" && (pwd -W 2>/dev/null || pwd))"; what="$(node "$HERE/catch-up-mutants.mjs" make "$id" "$w")"; SRC="$w"
    if c_directed 1 "${what%% *}" > "$t/$id.log" 2>&1; then echo "SURVIVED $id ${what#* }"
    elif grep -q "^FAIL" "$t/$id.log"; then killed=$((killed+1)); echo "killed   $id ${what#* } <- $(grep -m1 "^FAIL" "$t/$id.log" | cut -c1-110)"
    else echo "NO VERDICT $id"; tail -3 "$t/$id.log"; fi
  done
  SRC="$keep"; rm -rf "$t"; echo "REAL MUTANTS: $killed of $n killed"; [ "$killed" = "$n" ]
}
c_all() {
  local n="${1:-150}" k rc=0 t; t="$(mktemp -d)"; c_up || return 1
  c_directed 1 || rc=1
  for k in $(seq 1 "$K"); do c_fuzz "$k" $((k * 1000)) $((n / K)) > "$t/$k" 2>&1 & done; wait
  for k in $(seq 1 "$K"); do grep -E "BAD|DUP|^FUZZ" "$t/$k" | cut -c1-600; grep -q "^FUZZ: $((n / K)) of" "$t/$k" || rc=1; done
  rm -rf "$t"; c_down; [ $rc = 0 ] && echo "REAL LAB: green" || echo "REAL LAB: RED"; return $rc
}
c="${1:-}"; shift || true
case "$c" in up|directed|fuzz|sql|mutants|down|all) "c_$c" "$@" ;; *) sed -n '2,13p' "$0"; exit 2 ;; esac

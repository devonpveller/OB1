#!/usr/bin/env bash
# rw-db-query-timeout, step 1-2: time the workbench's statements on a lab database seeded at live size (invented rows). Run from Git Bash.
#   run-query-timing.sh <out-dir> <denodir>        needs: container rwdqt-db (the seeded lab database, 1 CPU) on network rwdqt-net
# The measuring container is the stock denoland/deno:2.3.3 on the same internal network, 1 CPU, 2 GB, running src/ of THIS tree as ob_workbench.
# Refuses to start while another agent's timing lab is running (a container named wt-t4-*, or a workbench image tagged wt-t4-*).
set -u
export MSYS_NO_PATHCONV=1
OUT="${1:?out dir}"; DD="${2:?deno dir}"
HERE="$(cd "$(dirname "$0")" && pwd -W)"; WB="$(dirname "$HERE")"; REC="$(dirname "$(dirname "$WB")")/recipes"
L=ai-stack.harness.owner=wt-rw-db-query-timeout
mkdir -p "$OUT"
if docker ps --format '{{.Names}} {{.Image}}' | grep -q "wt-t4"; then echo "REFUSED: a wt-t4 timing lab is running"; docker ps --format '{{.Names}} {{.Image}}' | grep "wt-t4"; exit 2; fi
S=$(date +%s%N); docker version --format '{{.Server.Version}}' >/dev/null; E=$(date +%s%N); [ $(( (E - S) / 1000000 )) -lt 3000 ] || { echo "REFUSED: docker version took over 3 s"; exit 2; }
psqlx() { docker exec -i rwdqt-db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 "$@"; }
psqlx -c "ALTER ROLE ob_workbench WITH LOGIN PASSWORD 'labpw'" -c "ALTER SYSTEM SET log_min_duration_statement = 50" -c "ALTER SYSTEM SET log_line_prefix = '%m [%p] '" -c "SELECT pg_reload_conf()" >/dev/null
reseed() { psqlx -c "SET session_replication_role = replica; DELETE FROM public.attention_events; INSERT INTO public.attention_events (owner_sub, topic, kind, count, at) SELECT 'lab-user-'||(k % 5), 'topic-'||(k % 900), (array['view','open','search'])[1 + k % 3], 1, now() - (k % 140) * interval '1 day' FROM generate_series(0, 299999) k; ANALYZE public.attention_events" >/dev/null; }
run() { # $1 mode
  reseed
  docker run --rm --name rwdqt-measure-$1 --label $L --network rwdqt-net --cpus 1 --memory 2g -v "$WB:/app:ro" -v "$REC:/recipes:ro" -v "$DD:/dd" -e DENO_DIR=/dd \
    -e DB_HOST=openbrain-db -e DB_USER=ob_workbench -e DB_PASSWORD=labpw -e DB_POOL_SIZE=8 -e MODE=$1 -w /app denoland/deno:2.3.3 \
    deno run --allow-all contract-test/query-timing-measure.ts > "$OUT/$1.jsonl" 2> "$OUT/$1.err"
}
docker logs rwdqt-db > /dev/null 2>&1
run alone
run load
docker logs rwdqt-db > "$OUT/db.log" 2>&1
echo "end mark: done $(date -u +%FT%TZ)" | tee "$OUT/END"

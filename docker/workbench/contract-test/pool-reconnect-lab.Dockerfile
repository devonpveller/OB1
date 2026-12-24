# rw-wb-db-pool-reconnect lab image: the workbench's DEPENDENCY cache only (Deno 2.3.3, the lockfile, csl/gate files), no test gate and no
# pandoc/typst. The runner (run-pool-reconnect-lab.ps1) mounts the source tree to test over /app/src, so the same image runs the BASE tree (red)
# and the FIXED tree (green). Build context = OB1/docker/workbench:
#   docker build -f contract-test/pool-reconnect-lab.Dockerfile -t openbrain-workbench:wt-<short> .
FROM denoland/deno:2.3.3
WORKDIR /app
COPY deno.json deno.lock ./
COPY gate ./gate
COPY csl ./csl
COPY src ./src
RUN deno cache src/main.ts || true

# git is pinned to the 2.47 line (rw-wiki-git-pin, V6): git 2.54.1 runs
# `git maintenance run --auto --detach` after each commit, which corrupted
# history (broken parent links) in throwaway repos; 2.47.x showed none over
# 1700+ commits. STOPGAP only - the lasting fix is the root-cause item
# rw-wiki-git-maint-cause (maintenance.auto/gc.auto off, works on current git).
# Alpine 3.21 is the last release whose main repo carries 2.47.x (3.20 has
# 2.45, 3.22 has 2.49), so the base is pinned to it as well; drop both pins
# when the root-cause fix lands.
FROM node:22-alpine3.21

# git: D16 local commit-per-compile of the wiki volume.
# openssh-client: optional private-remote push (deploy key over SSH).
# tzdata: so TZ=America/New_York resolves (Alpine has no zone data by
# default) - the service's log times and commit dates read as local time.
RUN apk add --no-cache git=2.47.3-r0 openssh-client tzdata
# Image gate: fail the build unless git is exactly the 2.47 line.
RUN v="$(git --version)" && echo "$v" && case "$v" in "git version 2.47."*) ;; *) echo "git pin violated: $v" >&2; exit 1;; esac

WORKDIR /app
COPY wiki-service.mjs ./
COPY lib ./lib
# Build gate: the planner/sweep consistency invariant (lib/entity-links.mjs)
# is unit-tested at image build — a regression cannot ship silently.
RUN node --test ./lib/entity-links.test.mjs ./lib/drain-supervisor.test.mjs ./lib/outage-notify.test.mjs ./lib/vault-gitignore.test.mjs ./lib/staged-sweep.test.mjs

# generate-wiki.mjs is bind-mounted read-only at /recipes (compose).
# The wiki volume mounts at /wiki (content + .git live there).
EXPOSE 8000

# Provenance label (SERVICE-LIFECYCLE row 11; research-workbench P1c): the deploy
# door (scripts/stack/ob1-deploy.ps1) builds with --build-arg OB1_SHA=<the
# parent's OB1 gitlink>. Last, so a new commit does not invalidate the layers above.
ARG OB1_SHA=
LABEL org.opencontainers.image.revision="$OB1_SHA"

CMD ["node", "wiki-service.mjs"]

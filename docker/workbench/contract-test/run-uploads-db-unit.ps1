# run-uploads-db-unit.ps1 - rwr-upload-sessions fix round 1: the session logic (src/uploads/sessions_db_test.ts) over a throwaway
# Postgres with the REAL slot-610 tables, in containers with NO network at all (--network none): the database listens on a unix
# socket in a labelled volume that only the test container shares. No plane lease, no ai-stack_* network, no :local image, no live
# data. It is a unit-level check, not the lab (run-uploads-tests.ps1 is the lab).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-uploads-db-unit.ps1 [-Id <owner>] [-Mutant <name>]
#
# Stand-ins the slot needs (init-grants.sql / slot 480 / import_jobs are not applied): the ob_workbench, service_role and anon
# roles, default privileges as init-grants.sql leaves them (service_role and anon get every new table: the REVOKE loop of 610
# must take them away), and a two-column public.import_jobs. -Mutant 'no-revoke' removes slot 610's per-role REVOKE from the copy
# it applies, to show the case that guards it goes red. Exit 0 = every case passed.
param(
  [string]$Id = 'wt-rwr-upload-sessions',
  [string]$Mutant = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$DenoImage = 'denoland/deno:2.3.3'
)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'mutant-verdict.ps1')  # rw-mutant-runner-align: Get-MutantVerdict
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
$label = "ai-stack.harness.owner=$Id"
$wb = Split-Path -Parent $PSScriptRoot
$docker = Split-Path -Parent $wb
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$pg = "rwupl-pg-$rand"; $sock = "rwupl-sock-$rand"; $cache = "rwupl-denocache"
$rc = 1
function Psql($sql) { $sql | docker exec -i $pg psql -U postgres -d openbrain -q -v ON_ERROR_STOP=1 2>&1 }
try {
  docker volume create --label $label $sock | Out-Null
  docker volume create --label $label $cache | Out-Null
  docker run -d --name $pg --network none --label $label -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=openbrain -v "${sock}:/var/run/postgresql" --tmpfs /var/lib/postgresql/data $PgImage -c listen_addresses= -c max_connections=60 | Out-Null
  $up = $false
  for ($i = 0; $i -lt 60 -and -not $up; $i++) { Start-Sleep -Seconds 1; docker exec $pg psql -U postgres -d openbrain -c 'select 1' 2>$null | Out-Null; $up = ($LASTEXITCODE -eq 0) }
  if (-not $up) { throw 'the throwaway database did not start' }
  Psql "CREATE ROLE ob_workbench LOGIN; CREATE ROLE service_role NOLOGIN; CREATE ROLE anon NOLOGIN; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role, anon; CREATE TABLE public.import_jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text NOT NULL DEFAULT 'queued'); GRANT SELECT, INSERT, UPDATE ON public.import_jobs TO ob_workbench;" | Out-Null
  $sql = Get-Content -Raw (Join-Path $docker 'init-upload-sessions.sql')
  if ($Mutant -eq 'no-revoke') { $sql = [regex]::Replace($sql, "EXECUTE format\('REVOKE ALL[^\r\n]*", 'NULL;'); Write-Host 'MUTANT: slot 610 applied without its per-role REVOKE' }
  $out = Psql $sql
  if ($LASTEXITCODE -ne 0) { Write-Host $out; throw 'slot 610 did not apply' }
  # warm the dependency cache first (the ONLY step with a network: Docker's default bridge, to fetch jsr / npm packages; the database never sees it)
  docker run --rm --label $label -v "${wb}:/src:ro" -v "${cache}:/deno-cache" --tmpfs /app:exec,size=2g -e DENO_DIR=/deno-cache $DenoImage sh -c 'cp -r /src/. /app/ && cd /app && deno cache --frozen src/uploads/sessions_db_test.ts' 2>&1 | Out-Null
  $unitOut = docker run --rm --network none --label $label -v "${wb}:/src:ro" -v "${cache}:/deno-cache" -v "${sock}:/pgsock" --tmpfs /app:exec,size=2g --tmpfs /tmp:exec,size=1g `
    -e DENO_DIR=/deno-cache -e UPLOADS_DB_SOCKET=/pgsock -e TMPDIR=/tmp $DenoImage `
    sh -c 'cp -r /src/. /app/ && cd /app && deno test -A --frozen --cached-only src/uploads/sessions_db_test.ts > /tmp/out.txt 2>&1; rc=$?; tail -40 /tmp/out.txt; exit $rc'
  $rc = $LASTEXITCODE
  $unitText = ($unitOut | Out-String)
  Write-Host $unitText
  # rw-mutant-runner-align: with -Mutant the run must go red on a NAMED failing test; a crash (exit non-zero, no failing test) is a MUTANT ERROR (exit 3), not a kill
  if ($Mutant) {
    $vd = Get-MutantVerdict $rc $unitText
    if ($vd.Kind -eq 'error') { Write-Host "MUTANT ERROR $Mutant : the run broke with no failing test (exit $rc); this is not a kill"; $rc = 3 }
    elseif ($vd.Kind -eq 'killed') { Write-Host "MUTANT $Mutant KILLED by: $($vd.Failed -join ' | ')" }
    else { Write-Host "MUTANT $Mutant SURVIVED (the run is green)" }
  }
} finally {
  docker rm -f $pg 2>$null | Out-Null
  docker volume rm $sock 2>$null | Out-Null
}
exit $rc

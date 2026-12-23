# run-uploads-db-unit.ps1 - rwr-upload-sessions fix round 1: the session logic (src/uploads/sessions_db_test.ts) over a throwaway
# Postgres with the REAL slot-610 tables, in containers with NO network at all (--network none): the database listens on a unix
# socket in a labelled volume that only the test container shares. No plane lease, no ai-stack_* network, no :local image, no live
# data. It is a unit-level check, not the lab (run-uploads-tests.ps1 is the lab).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-uploads-db-unit.ps1 [-Id <owner>] [-Mutant <name>]
#
# Stand-ins the slot needs (init-grants.sql / slot 480 / import_jobs are not applied): the ob_workbench, service_role and anon
# roles, default privileges as init-grants.sql leaves them (service_role and anon get every new table: the REVOKE loop of 610
# must take them away), and a stand-in public.import_jobs (id, status, mode: every column the tests and sessions.ts read, and the ob_workbench grant). -Mutant 'no-revoke' removes slot 610's per-role REVOKE from the copy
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
# One cycle: a throwaway database with slot 610 (mutated or not), then the deno test with a JUNIT report written to a mounted folder.
# rw-mutant-runner-align round 4: the verdict is read from that report, never from the container's printed output (it used to be cut to its last 40
# lines, so a real kill with several failing tests read as an error); the whole output is kept for people. -> @{ rc; report; text }
function Invoke-UploadsCycle([bool]$Mutate) {
  $script:pg = "rwupl-pg-$((-join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })))"
  $script:sock = "rwupl-sock-$rand-$($script:pg.Substring($script:pg.Length - 3))"
  $outd = Join-Path $env:TEMP "rwupl-junit-$rand-$($script:pg.Substring($script:pg.Length - 3))"
  New-Item -ItemType Directory -Force $outd | Out-Null
  $res = @{ rc = 1; report = $null; text = '' }
  try {
    docker volume create --label $label $script:sock | Out-Null
    docker volume create --label $label $cache | Out-Null
    docker run -d --name $script:pg --cpus 2 --memory 2g --network none --label $label -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=openbrain -v "${script:sock}:/var/run/postgresql" --tmpfs /var/lib/postgresql/data $PgImage -c listen_addresses= -c max_connections=60 | Out-Null
    $up = $false
    for ($i = 0; $i -lt 60 -and -not $up; $i++) { Start-Sleep -Seconds 1; docker exec $script:pg psql -U postgres -d openbrain -c 'select 1' 2>$null | Out-Null; $up = ($LASTEXITCODE -eq 0) }
    if (-not $up) { throw 'the throwaway database did not start' }
    Psql "CREATE ROLE ob_workbench LOGIN; CREATE ROLE service_role NOLOGIN; CREATE ROLE anon NOLOGIN; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role, anon; CREATE TABLE public.import_jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text NOT NULL DEFAULT 'queued', mode text); GRANT SELECT, INSERT, UPDATE ON public.import_jobs TO ob_workbench;" | Out-Null
    $sql = Get-Content -Raw (Join-Path $docker 'init-upload-sessions.sql')
    if ($Mutate -and $Mutant -eq 'no-revoke') { $sql = [regex]::Replace($sql, "EXECUTE format\('REVOKE ALL[^\r\n]*", 'NULL;'); Write-Host 'MUTANT: slot 610 applied without its per-role REVOKE' }
    $o = Psql $sql
    if ($LASTEXITCODE -ne 0) { Write-Host $o; throw 'slot 610 did not apply' }
    # warm the dependency cache first (the ONLY step with a network: Docker's default bridge, to fetch jsr / npm packages; the database never sees it)
    docker run --rm --label $label -v "${wb}:/src:ro" -v "${cache}:/deno-cache" --tmpfs /app:exec,size=2g -e DENO_DIR=/deno-cache $DenoImage sh -c 'cp -r /src/. /app/ && cd /app && deno cache --frozen src/uploads/sessions_db_test.ts' 2>&1 | Out-Null
    $unitOut = docker run --rm --cpus 2 --memory 2g --network none --label $label -v "${wb}:/src:ro" -v "${cache}:/deno-cache" -v "$($script:sock):/pgsock" -v "${outd}:/out" --tmpfs /app:exec,size=2g --tmpfs /tmp:exec,size=1g `
      -e DENO_DIR=/deno-cache -e UPLOADS_DB_SOCKET=/pgsock -e TMPDIR=/tmp $DenoImage `
      sh -c 'cp -r /src/. /app/ && cd /app && deno test -A --frozen --cached-only --reporter=junit --junit-path=/out/junit.xml src/uploads/sessions_db_test.ts 2>&1; exit $?'
    $res.rc = $LASTEXITCODE
    $res.text = ($unitOut | Out-String)
    $res.report = ConvertFrom-JunitReport (Join-Path $outd 'junit.xml')
  } finally {
    docker rm -f $script:pg 2>$null | Out-Null
    docker volume rm $script:sock 2>$null | Out-Null
    Remove-Item -Recurse -Force $outd -ErrorAction SilentlyContinue
  }
  return $res
}
$code = 1
if (-not $Mutant) {
  $g = Invoke-UploadsCycle $false
  Write-Host $g.text
  $bp = Get-BaselineProblem $g.rc $false $g.report
  if ($bp) { Write-Host "NOT GREEN: $bp" } else { Write-Host "green: $($g.report.ran) tests ran" }
  $code = if ($bp) { 1 } else { 0 }
} else {
  # -Mutant: the UNMUTATED tree runs first (same cycle, unmutated slot 610); only a green baseline lets the mutant be judged
  $g = Invoke-UploadsCycle $false
  $bp = Get-BaselineProblem $g.rc $false $g.report
  if ($bp) { Write-Host $g.text; Write-Host "REFUSED: $bp; the mutant cannot be judged"; exit 2 }
  Write-Host "baseline: green, $($g.report.ran) tests ran"
  $m = Invoke-UploadsCycle $true
  Write-Host $m.text
  $kind = Get-MutantJudgement $m.rc $false $m.report $g.report.ran "" $g.report.incomplete
  if ($kind -eq 'killed') { Write-Host "MUTANT $Mutant KILLED by: $(@($m.report.failed) -join ' | ')"; $code = 1 }
  elseif ($kind -eq 'survived') { Write-Host "MUTANT $Mutant SURVIVED (the run is green)"; $code = 0 }
  else { Write-Host "MUTANT ERROR $Mutant : the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline (exit $($m.rc)); this is not a kill"; $code = 3 }
}
exit $code

# run-personal-reports-lab.ps1 - rw-personal-reports-private (slot 796): the research service's disposable lab.
#
#   powershell -NoProfile -File OB1\integrations\research-service\run-personal-reports-lab.ps1 [-Id <owner id>] [-Evidence <dir>]
#
# What it does, and ONLY this:
#   1. stages the REAL initdb chain from OB1/docker/docker-compose.yml (796 included)
#   2. creates ONE internal bridge network on a documentation range (198.51.100.0/24, else 203.0.113.0/24; --internal);
#      every container and the network are labelled ai-stack.harness.owner=<Id>
#   3. builds the research service's test stage as openbrain-research-test:wt-<id> (NEVER :local) - the build RUNS the
#      offline suite
#   4. one database (ob_app_memory created as production has it; 420 / 460 / 580 / 780 re-run for their grants), then
#      personal-reports.e2e.test.ts phase "ruled": the REAL index.ts runs a personal and a direct request through stubs
#      (the gateway, search and the curator are stubs inside the test container: no LiteLLM, no network) - the rule, the
#      second user's reads, the owner's read, the direct run side by side, the curator's hand-off
#   5. reverts 796 on the same database, then phase "unruled": the service fails closed (the personal report still
#      reaches nobody but its owner); then 796 again and its check script says OK
#   6. tears down exactly what it created; nothing labelled <Id> is left; no :local image changed
# Synthetic data only. It never touches the live stack: no compose, no ai-stack_* / open-brain_* network, no host port,
# no live database, no LiteLLM. Exit code 0 = every check passed.
param(
  [string]$Id = 'wt-rw-personal-reports',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Evidence = '',
  [switch]$KeepImage
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
$label = "ai-stack.harness.owner=$Id"
$rs = $PSScriptRoot
$ob1 = Split-Path -Parent (Split-Path -Parent $rs)
$dockerDir = Join-Path $ob1 'docker'
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$net = "rwprs-net-$rand"
$db = "rwprs-db-$rand"
$short = ($Id -replace '^wt-', '')
$testTag = "openbrain-research-test:wt-$short"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "rwprs-evidence-$rand" }
New-Item -ItemType Directory -Force $Evidence | Out-Null
$stage = Join-Path $env:TEMP "rwprs-initdb-$rand"

$script:fail = 0
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Dk { $o = (& docker @args 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $Evidence $name), $text, (New-Object System.Text.UTF8Encoding $false)) }
function Summary([string]$text) { return ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed(?: \| (\d+) ignored)?').Match(($text -replace '\x1b\[[0-9;]*m', '')) }
function Get-Chain([string]$dir) {
  $compose = (@(Get-Content (Join-Path $dir 'docker-compose.yml')) | ForEach-Object { $_ -replace '(^|\s)#.*$', '' }) -join "`n"
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  return , @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
}
if ($testTag -match ':local$') { throw 'refusing a :local tag' }

Write-Host "== rw-personal-reports-private research-service lab  owner=$Id  net=$net  evidence=$Evidence"
$null = Dk version --format '{{.Server.Version}}'
if ($script:rc -ne 0) { Write-Host 'docker is not reachable'; exit 2 }
function LocalSnapshot { (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim() -split "`r?`n" | Sort-Object }
$localBefore = LocalSnapshot
$made = @{ net = $false; containers = @(); images = @() }
function PsqlFile([string]$path, [string]$tag) {
  $null = Dk cp $path "${db}:/tmp/prs.sql"
  $o = Dk exec $db psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -q -f /tmp/prs.sql
  $rc = $script:rc
  $msg = (($o -split "`n") | Where-Object { $_ -match 'NOTICE|WARNING|ERROR' } | ForEach-Object { $_ -replace '^.*?(NOTICE|WARNING|ERROR):\s*', '$1 ' }) -join ' | '
  Write-Host "    [$tag] exit ${rc}: $msg"
  return @{ rc = $rc; msg = $msg }
}
function E2E([string]$phase, [string[]]$extra = @()) {
  $o = Dk run --rm --label $label --network $net @extra `
    -e "PRP_E2E_DB_HOST=$db" -e "PRP_E2E_DB_PASSWORD=$pw" -e "PRP_E2E_APP_PASSWORD=$appPw" -e "PRP_E2E_PHASE=$phase" -e NO_COLOR=1 `
    $testTag deno test --unstable-net --allow-net --allow-env --allow-read --allow-run personal-reports.e2e.test.ts
  $o = $o -replace [regex]::Escape($pw), '***' -replace [regex]::Escape($appPw), '***'
  Save "personal-reports-e2e-$phase.log" $o
  foreach ($l in ($o -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED|ignored)|^(ruled|unruled):|error:|AssertionError' }) { Write-Host "    $l" }
  return @{ rc = $script:rc; sum = (Summary $o); out = $o }
}

try {
  Write-Host '[1] the initdb chain'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = Get-Chain $dockerDir
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check (@($chain | Where-Object { $_[1] -eq '796-init-personal-reports-private.sql' }).Count -eq 1) "staged $($chain.Count) migrations, 796 among them"

  Write-Host '[2] disposable internal network (a documentation range)'
  $sub = ''
  foreach ($s in @('198.51.100.0/24', '203.0.113.0/24')) {
    $null = Dk network create --driver bridge --internal --subnet $s --label $label $net
    if ($script:rc -eq 0) { $sub = $s; break }
  }
  Check ($sub -ne '') "network $net created (internal, --subnet $sub)"
  if ($sub -eq '') { throw 'network' }
  $made.net = $true

  Write-Host "[3] build $testTag (the build runs the offline suite)"
  $o = Dk build --no-cache --progress=plain --target test --label $label -t $testTag $rs
  Save 'research-test-build.log' $o
  Check ($script:rc -eq 0) "image $testTag built"
  if ($script:rc -eq 0) { $made.images += $testTag } else { throw 'build' }
  $sum = Summary $o
  Check ($sum.Success -and $sum.Groups[1].Value -eq 'ok' -and [int]$sum.Groups[3].Value -eq 0) "the build ran the offline suite: $($sum.Value)"

  Write-Host '[4] the database, the grants, phase "ruled"'
  $o = Dk run -d --name $db --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  if ($script:rc -ne 0) { Fail "postgres did not start: $o"; throw 'db' }
  $made.containers += $db
  for ($i = 0; $i -lt 150; $i++) { $logs = Dk logs $db; if ($logs -match 'PostgreSQL init process complete') { break }; if ((Dk inspect -f '{{.State.Running}}' $db) -ne 'true') { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  Save 'initdb.log' (($logs -split "`n") | Where-Object { $_ -match 'ERROR|personal reports|init process' } | Out-String)
  Check ($logs -match 'PostgreSQL init process complete') 'the initdb chain ran to completion'
  Check (@(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' }).Count -eq 0) 'initdb logged no ERROR'
  Check ($logs -match 'personal reports: nothing to move') 'on a fresh volume slot 796 has nothing to move'
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN CREATE ROLE ob_app_memory LOGIN NOSUPERUSER NOBYPASSRLS IN ROLE service_role; END IF; END `$`$; ALTER ROLE ob_app_memory LOGIN PASSWORD '$appPw'"
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  foreach ($f in @('init-request-boundary.sql', 'init-boundary-digest.sql', 'init-boundary-ideas.sql')) {
    $r = PsqlFile (Join-Path $dockerDir $f) "$f again"
    Check ($r.rc -eq 0) "$f re-run after ob_app_memory exists (its grants)"
  }
  . (Join-Path $dockerDir 'workbench\contract-test\run-owner-slot.ps1'); Use-RunOwnerSlot $db $dockerDir
  # 420's re-run re-creates research_job_report_owner with 420's text: 796 is re-run after it (its compose note says so)
  $r796 = PsqlFile (Join-Path $dockerDir 'init-personal-reports-private.sql') '796 again after the 420 re-run'
  $null = Dk cp (Join-Path $dockerDir 'check-personal-reports-private.sql') "${db}:/tmp/prscheck.sql"
  $ck0 = ((Dk exec $db psql -U postgres -d openbrain -X -A -t -q -f /tmp/prscheck.sql) | Out-String).Trim()
  Check ($r796.rc -eq 0 -and $ck0 -match 'slot 796 rule in place=true' -and $ck0 -match 'check: OK') '796 re-run after 420''s re-run: the rule is in place again, check OK'
  $e1 = E2E 'ruled'
  Check ($e1.rc -eq 0 -and $e1.sum.Success -and $e1.sum.Groups[3].Value -eq '0' -and [int]$e1.sum.Groups[2].Value -ge 1 -and $e1.out -match 'ruled: P1-P4 green') "phase ruled: $($e1.sum.Value)"

  Write-Host '[5] revert 796 on the same database, phase "unruled", then 796 again'
  $rv = PsqlFile (Join-Path $dockerDir 'revert-personal-reports-private.sql') 'revert 796'
  Check ($rv.rc -eq 0 -and $rv.msg -match 'the rule is back') 'the revert puts slot 420''s rule back'
  $e2 = E2E 'unruled'
  Check ($e2.rc -eq 0 -and $e2.sum.Success -and $e2.sum.Groups[3].Value -eq '0' -and [int]$e2.sum.Groups[2].Value -ge 1 -and $e2.out -match 'unruled: fail-closed green') "phase unruled (fail closed): $($e2.sum.Value)"
  # mutant V1: the research service's fail-closed arm removed (viewer.ts mounted over the image's copy) - the unruled phase must FAIL
  $vsrc = ([System.IO.File]::ReadAllText((Join-Path $rs 'viewer.ts'))) -replace "`r`n", "`n"
  $vfind = "                     (EXISTS (SELECT 1 FROM public.research_job_report_owner(`$1::uuid) ro WHERE ro.owner_sub IS DISTINCT FROM `$2)`n                      OR (NOT EXISTS"
  $vrepl = "                     (EXISTS (SELECT 1 FROM public.research_job_report_owner(`$1::uuid) ro WHERE ro.owner_sub IS DISTINCT FROM `$2)`n                      OR false AND (NOT EXISTS"
  if (([regex]::Matches($vsrc, [regex]::Escape($vfind))).Count -eq 1) {
    $vm = Join-Path $env:TEMP "rwprs-viewer-mutant-$rand.ts"
    [System.IO.File]::WriteAllText($vm, $vsrc.Replace($vfind, $vrepl))
    $e3 = E2E 'unruled' @('-v', "${vm}:/app/viewer.ts:ro")
    Check ($e3.sum.Success -and [int]$e3.sum.Groups[3].Value -ge 1) "mutant V1 (the viewer's fail-closed arm removed) killed by the unruled phase: $($e3.sum.Value)"
    Remove-Item -Force $vm -ErrorAction SilentlyContinue
  } else { Fail 'mutant V1 not applied (the viewer text was not found exactly once)' }
  $i2 = PsqlFile (Join-Path $dockerDir 'init-personal-reports-private.sql') '796 again'
  Check ($i2.rc -eq 0) '796 applies again'
  $null = Dk cp (Join-Path $dockerDir 'check-personal-reports-private.sql') "${db}:/tmp/prscheck.sql"
  $ck = ((Dk exec $db psql -U postgres -d openbrain -X -A -t -q -f /tmp/prscheck.sql) | Out-String).Trim()
  Save 'check-final.log' $ck
  Check ($ck -match 'check: OK') 'the check script says OK'
}
catch {
  Fail "the run stopped: $($_.Exception.Message)"
}
finally {
  Write-Host '[6] teardown'
  foreach ($c in $made.containers) { $null = Dk rm -f -v $c }
  if ($made.net) { $null = Dk network rm $net }
  if (-not $KeepImage) { foreach ($i in $made.images) { $null = Dk rmi -f $i } }
  Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
  $left = @((Dk ps -a --filter "label=$label" --format '{{.Names}}') -split "`n" | Where-Object { $_ })
  Check ($left.Count -eq 0) "no container labelled $label is left ($($left.Count))"
  $leftNet = @((Dk network ls --filter "label=$label" --format '{{.Name}}') -split "`n" | Where-Object { $_ })
  Check ($leftNet.Count -eq 0) "no network labelled $label is left ($($leftNet.Count))"
  Check (-not (Compare-Object $localBefore (LocalSnapshot))) 'no :local image changed'
  Write-Host "== $(if ($script:fail) { "FAILED ($script:fail)" } else { 'ALL PASSED' })  evidence: $Evidence"
}
exit $script:fail

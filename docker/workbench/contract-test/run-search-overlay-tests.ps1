# run-search-overlay-tests.ps1 - rwr-search (the Ctrl+K overlay): the overlay's three reads (the shared search, the own-thoughts search, the
# document listing) for TWO identities over a REAL database built from the real initdb chain, on a disposable INTERNAL network.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-search-overlay-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner id>] [-Image <test image>]
#
# What it does, and ONLY this:
#   1. stages the REAL initdb chain from docker-compose.yml (every mounted init*.sql: 440, 470, 480, 530, 570 and the rest) and, when the chain
#      has no 480, slot 480 from -PrivateViewRef; one internal network (labelled ai-stack.harness.owner=<Id>), one throwaway pgvector database,
#      then the production shape: ob_app_memory (non-superuser, service_role member), 480 run again, ob_workbench's lab password
#   2. src/contracts/search_overlay_integration_test.ts (mounted over the image's copy) in the prebuilt TEST image: planted A's thought, document and
#      PRIVATE-REPORT claim, B's own, and a shared claim; the real routes over the real seam, the workbench connecting as ob_workbench - must PASS:
#      B searching A's very words gets exactly the answer for no words from each of the three reads, shared stays shared
#   3. three MUTANTS, each of which must make the same test FAIL on its own assertion (and is undone after):
#        M1 claimIdVisibleTo lets every caller see a private-only claim (repo/private_claims.ts, mounted over the image's)
#        M2 the own-thoughts function without its owner filter (the database function, replaced then restored from init-own-thoughts-search.sql)
#        M3 the document listing without its owner filter (repo/ideas.ts, mounted over the image's)
#   4. the test passes again with nothing mutated
# It builds NO image (-Image must exist: the contract lab's test image, any `--target test` workbench image of a V5-or-later tree - this tree's src is mounted over it - or `docker build --target test -t <tag> OB1\docker\workbench`) and runs no :local image.
# Teardown removes exactly what it created and checks nothing labelled <Id> is left. Never the live stack: no compose, no ai-stack_* / open-brain_*
# network, no host port. Only counts and pass/fail are printed, never a marker.
param(
  [string]$Id = 'wt-rwr-search',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Image = 'openbrain-workbench:wt-rwr-search-test',
  [string]$PrivateViewRef = 'origin/work/rw-owner-private-view',
  [string]$Subnet = ''
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
if ($Image -match ':local$') { throw 'refusing a :local image' }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$sn = Split-HarnessSubnet $Subnet
$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$net = "rwsov-net-$rand"; $db = "rwsov-db-$rand"
$stage = Join-Path $env:TEMP "rwsov-initdb-$rand"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$wbPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$script:fail = 0
. (Join-Path $PSScriptRoot 'lab-docker.ps1')  # rw-lab-engine-retry
function Dk { $a = [string[]]@($args | ForEach-Object { $_ }); Invoke-LabEngineRetry $a { $o = (& docker @a 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o } }
function Check([bool]$ok, [string]$m) { if ($ok) { Write-Host "  PASS  $m" } else { Write-Host "  FAIL  $m"; $script:fail++ } }
function Psql([string]$sql) { return (Dk exec $db psql -U postgres -d openbrain -X -q -A -t -v ON_ERROR_STOP=1 -c $sql) }
function PsqlFile([string]$local) {
  $null = Dk cp $local "${db}:/tmp/x.sql"
  return (Dk exec $db psql -U postgres -d openbrain -X -q -A -t -v ON_ERROR_STOP=1 -f /tmp/x.sql)
}
function Snapshot { # every public function's definition + ACL except 530's own, one hash; and the count of functions
  return (Psql "SELECT md5(coalesce(string_agg(p.oid::regprocedure::text || pg_get_functiondef(p.oid) || coalesce(p.proacl::text,''), ',' ORDER BY p.oid::regprocedure::text),'')) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.proname <> 'owner_private_thoughts_search'").Trim()
}
function FnState { return (Psql "SELECT coalesce(md5(pg_get_functiondef(to_regprocedure('public.owner_private_thoughts_search(text,text,integer)')) || coalesce((SELECT proacl::text FROM pg_proc WHERE oid = to_regprocedure('public.owner_private_thoughts_search(text,text,integer)')),'') || coalesce(obj_description(to_regprocedure('public.owner_private_thoughts_search(text,text,integer)'), 'pg_proc'),'')), 'absent')").Trim() }
function RunTest([string[]]$mounts = @()) {
  $args2 = @('run','--rm','--label',$label,'--network',$net,'-e',"OWN_DB_HOST=$db",'-e',"OWN_SU_PW=$pw",'-e',"OWN_WB_PW=$wbPw",'-e',"OWN_APP_PW=$appPw",
    '-v',"$(Join-Path $wb 'src'):/app/src:ro")  # THIS tree's whole src over the image's: the code under test is this tree's, whichever tree built the image (deno and its cache come from the image)
  foreach ($m in $mounts) { $args2 += @('-v', $m) }
  $args2 += @($Image,'deno','test','--allow-all','src/contracts/search_overlay_integration_test.ts')
  return (Dk @args2)
}
$localBefore = (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim()
try {
  Write-Host '[1] the initdb chain, derived from docker-compose.yml (+ slot 480 when the chain lacks it)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check ($chain.Count -ge 30) "staged $($chain.Count) migrations"
  Check (@($chain | Where-Object { $_[1] -eq '530-init-own-thoughts-search.sql' }).Count -eq 1) 'the chain mounts 530-init-own-thoughts-search.sql'
  $has480 = @($chain | Where-Object { $_[1] -eq '480-init-owner-private-view.sql' }).Count -eq 1
  $f480 = Join-Path $stage '480-init-owner-private-view.sql'
  if (-not $has480) {
    $t = (& git -C $ob1 show "${PrivateViewRef}:docker/init-owner-private-view.sql" 2>$null) -join "`n"
    if (-not $t) { Write-Host "REFUSED: slot 480 is not in the compose chain and not in $PrivateViewRef"; exit 2 }
    [System.IO.File]::WriteAllText($f480, $t, (New-Object System.Text.UTF8Encoding $false))
  }
  $chk480 = Join-Path $env:TEMP "rwsov-check480-$rand.sql"
  $t = (& git -C $ob1 show "${PrivateViewRef}:docker/check-owner-private-view.sql" 2>$null) -join "`n"
  if ($t) { [System.IO.File]::WriteAllText($chk480, $t, (New-Object System.Text.UTF8Encoding $false)) }
  Check (Test-Path $f480) '480 is in the staged chain (the live order: 440, 470, 480, then 530)'
  $null = Dk image inspect $Image
  Check ($script:rc -eq 0) "the prebuilt test image $Image exists"
  $null = Dk image inspect $PgImage
  if ($script:rc -ne 0 -or $script:fail) { throw 'preconditions' }

  Write-Host '[2] disposable internal network, the database on the real chain, the production role shape'
  $null = Dk network create --internal --subnet $sn.run --label $label $net
  Check ($script:rc -eq 0) "internal network $net ($($sn.run))"
  $null = Dk run -d --name $db --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  Check ($script:rc -eq 0) 'throwaway database started'
  $done = $false
  for ($i = 0; $i -lt 150 -and -not $done; $i++) {
    Start-Sleep -Seconds 2
    $logs = Dk logs $db
    if ($logs -match 'PostgreSQL init process complete') { $done = $true }
    if ((Dk inspect -f '{{.State.Running}}' $db) -ne 'true') { break }
  }
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check $done 'the initdb chain ran to completion (bounded wait)'
  Check ($errs.Count -eq 0) "the initdb chain logged no ERROR ($($errs.Count))"
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $null = Psql "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role member) - the production shape'
  $null = PsqlFile $f480
  $null = Psql "ALTER ROLE ob_workbench PASSWORD '$wbPw'"
  $mem = (Psql "SELECT pg_has_role('ob_workbench', 'ob_app_memory', 'MEMBER')").Trim()
  Check ($mem -eq 't') '480 run again after ob_app_memory exists: ob_workbench is its member (the live order)'
  Check ((FnState) -ne 'absent') 'owner_private_thoughts_search exists after the chain (530 ran after 480)'
  $fnGood = FnState

  Write-Host '[3] the behavioural test over the planted data'
  $out = RunTest
  $clean = ($out -replace '\x1b\[[0-9;]*m', '')
  Write-Host ($clean -split "`n" | Where-Object { $_ -match '\.\.\. |passed|failed|error' } | Out-String)
  Check ($script:rc -eq 0 -and $clean -match '1 passed \| 0 failed') 'integration test: 1 passed, 0 failed (not skipped)'
  Check ($clean -notmatch 'ignored') 'the test was not skipped'
  Check ($clean -notmatch 'SOVL-') "no planted marker is in the run's output"

  Write-Host '[4] mutant M1: a private-only claim visible to every caller (repo/private_claims.ts)'
  $m1 = Join-Path $stage 'mutant-private_claims.ts'
  $src = [System.IO.File]::ReadAllText((Join-Path $wb 'src\contracts\repo\private_claims.ts'))
  $mut = $src.Replace('`(NOT ${PRIVATE_ONLY(idExpr)}', '`(TRUE')
  Check ($mut -ne $src) 'the M1 mutation applied'
  [System.IO.File]::WriteAllText($m1, $mut, (New-Object System.Text.UTF8Encoding $false))
  $out = RunTest @("${m1}:/app/src/contracts/repo/private_claims.ts:ro")
  $clean = ($out -replace '\x1b\[[0-9;]*m', '')
  Check ($script:rc -ne 0 -and $clean -match '1 failed' -and $clean -match 'private-report words|private claim|expected|Values are not equal') 'M1 makes the integration test FAIL (B got A''s private-report claim, or the empty-answer equality broke)'
  Check ($clean -notmatch 'SOVL-A-PRIVCLAIM') 'and still no marker in the output'

  Write-Host '[5] mutant M2: the own-thoughts function without its owner filter'
  $fnGood = FnState
  Check ($fnGood -ne 'absent') 'owner_private_thoughts_search exists (530)'
  $null = Psql "CREATE OR REPLACE FUNCTION public.owner_private_thoughts_search(p_sub TEXT, p_q TEXT, p_limit INT DEFAULT 25) RETURNS TABLE (thought_id BIGINT, title TEXT, snippet_src TEXT, created_at TIMESTAMPTZ, source TEXT) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS `$`$ SELECT th.id, left(th.content, 120), substr(th.content, 1, 600), th.created_at, th.metadata->>'source' FROM public.thoughts th WHERE strpos(lower(th.content), lower(btrim(p_q))) > 0 LIMIT 50 `$`$"
  $out = RunTest
  $clean = ($out -replace '\x1b\[[0-9;]*m', '')
  Check ($script:rc -ne 0 -and $clean -match '1 failed' -and $clean -match 'answers as for nothing|Values are not equal|expected') 'M2 makes the integration test FAIL on the thoughts isolation assertion'
  $null = PsqlFile (Join-Path $dockerDir 'init-own-thoughts-source.sql')
  Check ((FnState) -eq $fnGood) 'init-own-thoughts-source.sql (slot 818) restores the function exactly (the mutant is gone)'

  Write-Host '[6] mutant M3: the document listing without its owner filter (repo/ideas.ts)'
  $m3 = Join-Path $stage 'mutant-ideas.ts'
  $src = [System.IO.File]::ReadAllText((Join-Path $wb 'src\contracts\repo\ideas.ts'))
  $mut = $src.Replace('FROM public.user_document_listings d WHERE d.owner_sub = $2 ORDER BY', 'FROM public.user_document_listings d WHERE $2::text IS NOT NULL ORDER BY')
  Check ($mut -ne $src) 'the M3 mutation applied'
  [System.IO.File]::WriteAllText($m3, $mut, (New-Object System.Text.UTF8Encoding $false))
  $out = RunTest @("${m3}:/app/src/contracts/repo/ideas.ts:ro")
  $clean = ($out -replace '\x1b\[[0-9;]*m', '')
  Check ($script:rc -ne 0 -and $clean -match '1 failed' -and $clean -match 'listing has none of A|neither count|B''s count|expected') 'M3 makes the integration test FAIL (B listed A''s document)'

  Write-Host '[7] nothing mutated: the test passes again'
  $out = RunTest
  $clean = ($out -replace '\x1b\[[0-9;]*m', '')
  Write-Host ($clean -split "`n" | Where-Object { $_ -match '\.\.\. |passed|failed|error|Assertion' } | Out-String)
  Check ($script:rc -eq 0 -and $clean -match '1 passed \| 0 failed') 'the test passes again after every restore'
} finally {
  $null = Dk rm -f -v $db; $null = Dk network rm $net
  Remove-Item -Recurse -Force $stage, $chk480 -ErrorAction SilentlyContinue
  $left = (Dk ps -a -q --filter "label=$label" | Out-String).Trim()
  $nets = (Dk network ls -q --filter "label=$label" | Out-String).Trim()
  Check (-not $left -and -not $nets) 'nothing labelled for this run is left (containers, networks)'
  $lb = (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim()
  if ($lb -ne $localBefore) { Write-Host '  NOTE  a :local image tag moved during the run (another agent; this runner builds nothing)' }
}
if ($script:fail) { Write-Host "FAILED: $script:fail"; exit 1 }
Write-Host 'ALL PASS'
exit 0

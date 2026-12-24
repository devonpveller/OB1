# run-personal-reports-lab.ps1 - rw-personal-reports-private (slot 796) in a DISPOSABLE lab.
#
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-personal-reports-lab.ps1 -Id wt-rw-personal-reports -Subnet 10.247.96.0/24 [-Evidence <empty dir>] [-Prebuilt]
#
# What it does, and ONLY this (every docker call through the shim below: the run's --internal network on the pinned
# /25, :wt-<id> tags, the ai-stack.harness.owner label, no published port, no :local image, no compose):
#   [1] stages the REAL initdb chain from OB1/docker/docker-compose.yml (796 included) and starts it; on the fresh chain
#       796 has nothing to move and the check script says OK
#   [2] builds the workbench (its build test gate) and its test stage as :wt-<id> tags (or -Prebuilt: those tags exist)
#   [3] starts PostgREST + the openbrain-rest Caddy (the authenticated door), a stub embedder and TWO workbenches: identity
#       header (users A and B, the lane, a service key) and Authentik forward-auth (A, B and the admin C, signed in by a
#       lab signer) - four identities besides the owner: another user, a non-owner admin, the lane, a service
#   [4] reverts the chain's 796 (the rule back to slot 420's text: it knows only the idea shapes) and plants
#       (src/inlet/personal_reports_integration_test.ts, phase plant) B's personal run filed SHARED the pre-796 way, an
#       ownerless one, a mixed one, the direct and derived controls; the check script counts what the move would take;
#       every table 796 touches is hashed, and the rule's text
#   [5] RED: before 796 the [leak] and [db] cases FAIL, the [control] / [owner] / [regress] cases pass
#   [6] 796 twice (the second has nothing to move), revert twice (the second has nothing to restore): byte-identical to
#       [4]'s hashes and the rule's text; 796 again; the check script says OK
#   [7] GREEN: every case passes (a new personal filing the persist door's and the curator's way included)
#   [M] -Mutants: the SQL mutants, each killed by a named case
#   [8] the revert with a post-796 filing keeps it private (counted); a shape 570's P2 passes cover (another shared claim
#       with a moved claim's text) is REFUSED, nothing changed (byte-identical), and moves once it is gone
# Exit 0 = every check passed. Counts, route names and pass/fail only - never a report's or a claim's text. Never the live stack.
param(
  [string]$Id = 'wt-rw-personal-reports',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [switch]$KeepImages,
  # -Mutants: after GREEN, each SQL mutant of personal-reports-mutants.json is applied as the init on the planted lab and the
  # migrated phase runs; the case it names must FAIL (or the mutant init refuse). Then the good init again.
  [switch]$Mutants,
  # -MountTest: run THIS tree's src/inlet/personal_reports_integration_test.ts (mounted read-only over the image's copy) - a
  # developer's iteration aid with -Prebuilt; a tester's run builds the image and leaves it off
  [switch]$MountTest,
  # -Prebuilt: use openbrain-workbench:wt-<id> and its -test tag already built under this run's tags
  [switch]$Prebuilt
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
if ($Evidence -and (Test-Path $Evidence) -and @(Get-ChildItem -Force $Evidence).Count) { Write-Host "REFUSED: -Evidence $Evidence is not empty"; exit 2 }

$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot
. (Join-Path $ct 'mutant-verdict.ps1')  # rw-mutant-runner-align: Get-InitRefusalVerdict
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$short = ($Id -replace '^wt-', '')
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwprp-$rand"
$net = "$P-net"
$db = "$P-db"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$wbPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$door = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$svcKey = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$faSecret = -join ((48..57 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
$rr = -join ((97..122) | Get-Random -Count 10 | ForEach-Object { [char]$_ })
$subA = "prp-ay-$rr"; $subB = "prp-bee-$rr"; $subC = "prp-admin-$rr"
$faIssuer = 'https://authentik.lab.invalid/application/o/prp/'; $faClient = "prp-client-$rr"
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
New-Item -ItemType Directory -Force $Evidence | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$script:fail = 0
$script:made = @{ net = $false; containers = @(); images = @(); dirs = @() }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $Evidence $name), $text, (New-Object System.Text.UTF8Encoding $false)) }

# -- the lab docker shim (run-workspace-tests.ps1's rules) --------------------------------------------------------
function Test-LabDockerArgs([string[]]$a) {
  $all = ($a -join ' ')
  if ($a.Count -and $a[0] -eq 'compose') { return 'docker compose is never used by the lab' }
  if ($all -match '192\.168\.') { return 'a 192.168.x address' }
  if ($all -match '(^|[\s=:/])(ai-stack_|open-brain_)') { return 'an ai-stack_* / open-brain_* name' }
  for ($i = 0; $i -lt $a.Count; $i++) {
    $x = $a[$i]
    if ($x -match '^(-p|-P|--publish|--publish-all)$' -or $x -match '^--publish(-all)?=' -or $x -match '^-p\d') { return "a published port ($x)" }
    if ($x -match '^--net(work)?$') { $v = $a[$i + 1]; if ($v -ne $net -and $v -ne 'none') { return "network '$v' is not this run's" } }
    if ($x -match '^--net(work)?=(.+)$') { if ($Matches[2] -ne $net -and $Matches[2] -ne 'none') { return "network '$($Matches[2])' is not this run's" } }
    if ($x -match '(^|[/=])[^ ]*:local$' -and $a[0] -notin @('images', 'image')) { return "a :local image ($x)" }
  }
  if ($all -match 'macvlan|ipvlan') { return 'a macvlan / ipvlan driver' }
  if ($a.Count -ge 2 -and $a[0] -eq 'network' -and $a[1] -eq 'create') {
    if ($a -notcontains '--internal') { return 'a network that is not --internal' }
    if (($a -join ' ') -notmatch [regex]::Escape("--subnet $($subnets.run)")) { return 'a network not on the pinned subnet' }
  }
  if ($a.Count -and $a[0] -eq 'build') {
    for ($i = 0; $i -lt $a.Count; $i++) {
      if ($a[$i] -eq '-t' -and $a[$i + 1] -notmatch ":wt-$([regex]::Escape($short))(-[a-z0-9]+)?$") { return "a build tag that is not :wt-$short ($($a[$i + 1]))" }
    }
  }
  return ''
}
# rw-lab-engine-retry: the process call and the engine retry are shared (lab-docker.ps1)
. (Join-Path $PSScriptRoot 'lab-docker.ps1')
function Lab-Docker([int]$TimeoutSec, [string[]]$a) {
  $why = Test-LabDockerArgs $a
  if ($why) { Write-Host "  SHIM REFUSED: $why"; $script:rc = 2; $script:fail++; return "REFUSED: $why" }
  return (Invoke-LabDockerProc $TimeoutSec $a)
}
# rw-lab-build-timeout: image builds run under the shared bound (Get-LabBuildTimeoutSec), not a literal one
. (Join-Path $PSScriptRoot 'lab-throughput.ps1')
function Dk { Lab-Docker 300 ([string[]]@($args | ForEach-Object { $_ })) }
function DkLong { Lab-Docker (Get-LabBuildTimeoutSec) ([string[]]@($args | ForEach-Object { $_ })) }
function Run-Detached([string]$name, [string[]]$extra) {
  $o = Dk run -d --name $name --label $label --network $net @extra
  if ($script:rc -ne 0) { Fail "$name did not start: $o"; return $false }
  $script:made.containers += $name
  return $true
}
function Q([string]$q) { return ((Dk exec $db psql -U postgres -d openbrain -X -A -t -q -c $q) | Out-String).Trim() }
function Psql-File([string]$path, [string]$tag) {
  $null = Dk cp $path "${db}:/tmp/prp.sql"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/prp.sql
  $rc = $script:rc
  $msg = (($o -split "`n") | Where-Object { $_ -match 'NOTICE|WARNING|ERROR' } | ForEach-Object { $_ -replace '^.*?(NOTICE|WARNING|ERROR):\s*', '$1 ' }) -join ' | '
  Write-Host "    [$tag] exit ${rc}: $msg"
  $script:log += "[$tag] exit ${rc}: $msg"
  return @{ rc = $rc; msg = $msg }
}
function Check-Script {
  $null = Dk cp (Join-Path $dockerDir 'check-personal-reports-private.sql') "${db}:/tmp/prpcheck.sql"
  return ((Dk exec $db psql -U postgres -d openbrain -X -A -t -q -f /tmp/prpcheck.sql) | Out-String).Trim()
}
# every table slot 796 touches, hashed (the revert's byte-identical bar); the rule's text and ACL too
$hashQ = @"
SELECT string_agg(t || '=' || h, ' ' ORDER BY t) FROM (
  SELECT 'claims' AS t, md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) AS h FROM public.claims x
  UNION ALL SELECT 'claim_sources', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.claim_sources x
  UNION ALL SELECT 'links', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.report_id, x.claim_id), '')) FROM public.research_private_report_claims x
  UNION ALL SELECT 'jobs', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.research_jobs x
  UNION ALL SELECT 'events', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.research_job_events x
  UNION ALL SELECT 'wiki_pages', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.slug), '')) FROM public.wiki_pages x
  UNION ALL SELECT 'corroborations', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.source_corroborations x
  UNION ALL SELECT 'private_claims', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.inlet_private_claims x
  UNION ALL SELECT 'private_edges', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.claim_id, x.edge_ref, x.batch), '')) FROM public.inlet_private_claim_sources x
  UNION ALL SELECT 'sources', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.sources x
  UNION ALL SELECT 'private_reports', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.research_private_reports x
  UNION ALL SELECT 'threads', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.threads x
  UNION ALL SELECT 'thread_sources', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.thread_id, x.source_id), '')) FROM public.thread_sources x
  UNION ALL SELECT 'entities', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.entities x
  UNION ALL SELECT 'source_chunks', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.source_id, x.idx), '')) FROM public.source_chunks x
  UNION ALL SELECT 'rule', md5(p.prosrc || '|' || coalesce(p.proacl::text, '') || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ','), '') || '|' || coalesce(obj_description(p.oid, 'pg_proc'), ''))
              FROM pg_proc p WHERE p.oid = 'public.research_job_report_owner(uuid)'::regprocedure
) s
"@
$hashQ = ($hashQ -split "`r?`n") -join ' '
function Invoke-Test([string]$phase) {
  $a = @('run', '--rm', '--label', $label, '--network', $net,
    '-e', "PRP_PHASE=$phase", '-e', "PRP_WB=http://$P-wb:8000", '-e', "PRP_WB_FA=http://$P-wbfa:8000",
    '-e', "PRP_KEY=$key", '-e', "PRP_DOOR=$door", '-e', "PRP_SVC_KEY=$svcKey",
    '-e', "PRP_FA_ISSUER=$faIssuer", '-e', "PRP_FA_CLIENT=$faClient", '-e', "PRP_FA_SECRET=$faSecret",
    '-e', "PRP_A=$subA", '-e', "PRP_B=$subB", '-e', "PRP_C=$subC",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    '-e', "PRP_APP_PASSWORD=$appPw")
  if ($MountTest) { $a += @('-v', "$(Join-Path $wb 'src\inlet\personal_reports_integration_test.ts'):/app/src/inlet/personal_reports_integration_test.ts:ro") }
  $a += @($wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read', 'src/inlet/personal_reports_integration_test.ts')
  $o = Lab-Docker 900 $a
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save "test-$phase.log" ((($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED|ignored)|^(ok|FAILED) \||error:|AssertionError|Values are not equal|carries a|=>|plant did not land' } | Select-Object -First 400) -join "`n")
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED)' }) { Write-Host "    $l" }
  return @{ out = $clean; m = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($clean) }
}
function Case-Results([string]$out) {
  $r = @{}
  foreach ($l in ($out -split "`n")) { $mm = [regex]::Match($l, '^(\[[^\]]+\] .+?) \.\.\. (ok|FAILED)'); if ($mm.Success) { $r[$mm.Groups[1].Value.Trim()] = $mm.Groups[2].Value } }
  return $r
}
$init = Join-Path $dockerDir 'init-personal-reports-private.sql'
$revert = Join-Path $dockerDir 'revert-personal-reports-private.sql'

$script:log = @()
try {
  Write-Host "== rw-personal-reports-private lab  owner=$Id  net=$net  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  # ---------------------------------------------------------------- [1] the chain
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check (@($chain | Where-Object { $_[1] -eq '796-init-personal-reports-private.sql' }).Count -eq 1) "the chain mounts 796-init-personal-reports-private.sql ($($chain.Count) migrations)"
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true
  # ---------------------------------------------------------------- [2] images
  Write-Host '[2] images'
  if ($Prebuilt) {
    foreach ($t in @($wbTag, $wbTestTag)) {
      $null = Dk image inspect $t
      Check ($script:rc -eq 0) "prebuilt image $t is present"
      if ($script:rc -ne 0) { throw "prebuilt $t" }
      $script:made.images += $t
    }
  } else {
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" -t $wbTag $wb; Save 'build-workbench.log' ($o -split "`n" | Select-Object -Last 60 | Out-String)
    Check ($script:rc -eq 0) "$wbTag built (its test gate passed)"
    if ($script:rc -ne 0) { throw 'build workbench' }
    $script:made.images += $wbTag
    $o = DkLong build --label $label --build-arg "OB1_SHA=$sha" --target test -t $wbTestTag $wb; Save 'build-workbench-test.log' ($o -split "`n" | Select-Object -Last 40 | Out-String)
    Check ($script:rc -eq 0) "$wbTestTag (the test stage) built"
    if ($script:rc -ne 0) { throw 'build test' }
    $script:made.images += $wbTestTag
  }
  # ---------------------------------------------------------------- [3] the lab
  Write-Host '[3] the lab'
  if (-not (Run-Detached $db @('--network-alias', 'openbrain-db', '-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${stage}:/docker-entrypoint-initdb.d:ro", $PgImage))) { throw 'db' }
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  Check ($logs -match 'personal reports: nothing to move') 'on a fresh volume slot 796 has nothing to move'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  . (Join-Path $PSScriptRoot 'ob-workbench-role.ps1'); $wbDb = Use-ObWorkbenchRole $appPw
  if ($wbDb.role -eq 'ob_workbench') { $wbPw = $wbDb.pw }
  Check ($wbDb.role -eq 'ob_workbench') 'ob_workbench is the chain''s slot 480 role (a member of ob_app_memory)'
  if ($wbDb.role -ne 'ob_workbench') { throw 'ob_workbench' }
  $o = Dk exec -e "PGPASSWORD=$appPw" $db psql -h 127.0.0.1 -U ob_app_memory -d openbrain -X -A -t -q -c "SELECT count(*) FROM public.research_job_report_owner(gen_random_uuid())"
  Check ($script:rc -eq 0 -and "$o".Trim() -eq '0') "the ob_app_memory login executes the rule (no 796 re-run) ($("$o".Trim()))"
  $c00 = Check-Script; Save 'check-fresh.log' $c00
  Check ($c00 -match 'slot 796 rule in place=true' -and $c00 -match 'check: OK') 'the check script on the fresh chain: the rule is in place, OK'
  $ctMount = "${ct}:/ct:ro"
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '--entrypoint', 'deno', $wbTag, 'run', '--allow-net', '/ct/stub-embed.ts')
  . (Join-Path $PSScriptRoot 'rest-door-lab.ps1')
  $restDoor = Start-LabRestDoor -Db $db -Pw $pw
  Check ($restDoor.Door -eq 'auth' -and $restDoor.Tokens.Count -ge 1) "the REST door is the authenticated one (slot 450); lab tokens minted for $($restDoor.Tokens.Count) caller(s)"
  if ($restDoor.Door -ne 'auth') { throw 'rest door' }
  $common = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key", '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbDb.role)", '-e', "DB_PASSWORD=$($wbDb.pw)",
      '-e', 'OPEN_BRAIN_URL=http://openbrain-rest', '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid',
      '-e', 'WIKI_GIT_DIR=/wiki', '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://unreachable.invalid',
      '-e', "WORKSPACE_SERVICE_KEYS=prp-test=$svcKey", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
  $null = Run-Detached "$P-wb" (@('--network-alias', "$P-wb") + $common + @('-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', $wbTag))
  $null = Run-Detached "$P-wbfa" (@('--network-alias', "$P-wbfa") + $common + @('-e', "WORKSPACE_DOOR_KEY=$door",
      '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$faIssuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret",
      '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=lab-admins', $wbTag))
  foreach ($h in @("$P-wb", "$P-wbfa")) {
    $up = $false
    for ($i = 0; $i -lt 60; $i++) {
      $null = Dk run --rm --label $label --network $net --entrypoint deno $wbTag eval "const r = await fetch('http://${h}:8000/health').catch(() => null); Deno.exit(r && r.status < 500 ? 0 : 1)"
      if ($script:rc -eq 0) { $up = $true; break }
      Start-Sleep -Seconds 2
    }
    Check $up "the workbench $h is up"
    if (-not $up) { Save "$h.log" ((Dk logs $h) | Out-String) }
  }
  # ---------------------------------------------------------------- [4] back to the pre-796 rule, plant, hash
  Write-Host '[4] revert the chain''s 796 (the rule as slot 420 left it), plant, hash'
  $rv0 = Psql-File $revert 'revert the chain''s 796'
  Check ($rv0.rc -eq 0 -and $rv0.msg -match 'the rule is back') "the revert puts slot 420's rule back (exit $($rv0.rc))"
  $c0 = Check-Script; Save 'check-before-plant.log' $c0
  Check ($c0 -match 'slot 796 rule in place=false' -and $c0 -match 'check: FAIL') 'after the revert the check script reports the rule missing and FAILS'
  $pt = Invoke-Test 'plant'
  Check ($pt.m.Success -and $pt.m.Groups[1].Value -eq 'ok' -and [int]$pt.m.Groups[2].Value -eq 1) "planted B's personal run filed shared and the controls ($($pt.m.Value))"
  $pl = Q "SELECT (SELECT count(*) FROM public.lab_prp_plant) || '/' || (SELECT count(*) FROM public.research_jobs WHERE request_kind = 'personal') || '/' || (SELECT count(*) FROM public.sources WHERE content_type = 'research_synthesis')"
  Check ($pl -eq '1/6/5') "the plant is in the database (plant record / personal jobs / syntheses = $pl, want 1/6/5)"
  if ($pl -ne '1/6/5') { throw 'the plant did not land' }
  $cp = Check-Script; Save 'check-planted.log' $cp
  Write-Host ($cp -replace "`n", ' | ')
  Check ($cp -match 'personal reports in sources that the move takes=2' -and $cp -match 'their claims in the shared claims table=3' -and $cp -match 'personal jobs the report rule does not cover=6' -and $cp -match 'check: FAIL') 'the check script before 796: 2 personal reports to move with 3 claims, 6 personal jobs the rule misses (the mixed report is not counted), FAIL'
  $h0 = Q $hashQ; Save 'hash-planted.txt' $h0
  # ---------------------------------------------------------------- [5] RED
  Write-Host '[5] RED: before 796'
  $red = Invoke-Test 'red'
  $redCases = Case-Results $red.out
  Check ($red.out -notmatch 'plant did not land') 'RED: every case ran against the landed plant'
  $leakRed = @($redCases.Keys | Where-Object { $_ -match '\[leak\]' -and $redCases[$_] -eq 'FAILED' })
  $dbAll = @($redCases.Keys | Where-Object { $_ -match '\[db\]' })
  $dbRed = @($dbAll | Where-Object { $redCases[$_] -eq 'FAILED' })
  $ctlRed = @($redCases.Keys | Where-Object { $_ -match '\[(control|owner|regress)\]' -and $redCases[$_] -eq 'FAILED' })
  Save 'red-cases.txt' (($redCases.Keys | Sort-Object | ForEach-Object { "$($redCases[$_])  $_" }) -join "`n")
  Check ($leakRed.Count -ge 8) "RED: $($leakRed.Count) [leak] read path(s) fail before 796 (B's personal report or claims reach A, the lane, a service, A signed in or the admin)"
  Check ($dbRed.Count -eq $dbAll.Count -and $dbRed.Count -ge 6) "RED: every [db] case fails before 796 ($($dbRed.Count) of $($dbAll.Count))"
  Check ($ctlRed.Count -eq 0 -and @($redCases.Keys | Where-Object { $_ -match '\[(control|owner|regress)\]' }).Count -ge 3) "RED: the controls, the owner's read and the direct / derived regression pass before 796 ($($ctlRed.Count) failed)"
  # ---------------------------------------------------------------- [6] init x2, revert x2, init
  Write-Host '[6] 796 x2, revert x2 (byte-identical), 796'
  $i1 = Psql-File $init '796'
  Check ($i1.rc -eq 0 -and $i1.msg -match '2 personal report\(s\) moved private \(1 to their owner, 1 withheld: no single owner\)' -and $i1.msg -match '1 left shared') "796 moves B's report and the ownerless one (withheld), leaves the mixed one shared (counts only)"
  Check ($i1.msg -match '2 claim\(s\) moved to their owner''s store \(2 edge\(s\) kept for the owner\), 1 withheld' -and $i1.msg -match '1 job result\(s\) stripped' -and $i1.msg -match '1 thread\(s\) re-described, 2 report page\(s\) and 1 claim page\(s\) withheld, 1 corroboration line\(s\) made neutral') "796: B's 2 claims to B's store, the ownerless claim withheld, A's job result stripped, B's thread re-described, the leaf + link page + claim page withheld, the line neutral"
  $i2 = Psql-File $init '796 again'
  Check ($i2.rc -eq 0 -and $i2.msg -match 'nothing to move') '796 a second time: nothing to move'
  $c1 = Check-Script; Save 'check-after-796.log' $c1
  Check ($c1 -match 'check: OK' -and $c1 -match 'personal reports in sources that the move takes=0' -and $c1 -match 'of them moved by the slot=2') 'after 796 the check script says OK (nothing left to move)'
  $v1 = Psql-File $revert 'revert'
  Check ($v1.rc -eq 0 -and $v1.msg -match '1 batch\(es\) restored: 2 report\(s\) back in sources' -and $v1.msg -match '3 claim\(s\) restored' -and $v1.msg -match 'the rule is back') 'the revert restores the 2 reports, the 3 claims and the rule'
  $v2 = Psql-File $revert 'revert again'
  Check ($v2.rc -eq 0 -and $v2.msg -match 'nothing to restore') 'a second revert has nothing to restore'
  $h1 = Q $hashQ; Save 'hash-reverted.txt' $h1
  Check ($h1 -eq $h0) 'after the revert every touched table and the rule are byte-identical to the planted state'
  if ($h1 -ne $h0) { Save 'hash-diff.txt' ("planted:  $h0`nreverted: $h1") }
  $i3 = Psql-File $init '796 once more'
  Check ($i3.rc -eq 0 -and $i3.msg -match '2 personal report\(s\) moved private') '796 after the revert moves the same reports again'
  $c2 = Check-Script; Save 'check-green.log' $c2
  Check ($c2 -match 'check: OK') 'the check script says OK'
  # ---------------------------------------------------------------- [7] GREEN
  Write-Host '[7] GREEN: after 796'
  $green = Invoke-Test 'migrated'
  Check ($green.m.Success -and $green.m.Groups[1].Value -eq 'ok' -and [int]$green.m.Groups[3].Value -eq 0) "GREEN: every case passes after 796 ($($green.m.Value))"
  $greenCases = Case-Results $green.out
  Save 'green-cases.txt' (($greenCases.Keys | Sort-Object | ForEach-Object { "$($greenCases[$_])  $_" }) -join "`n")
  $c3 = Check-Script; Save 'check-after-green.log' $c3
  Check ($c3 -match 'check: OK' -and $c3 -match 'personal private reports \(no idea\)=3') 'after the green run (a new personal filing) the check script still says OK'
  if ($Mutants) {
    Write-Host '[M] the SQL mutants'
    $spec = Get-Content -Raw (Join-Path $ct 'personal-reports-mutants.json') | ConvertFrom-Json
    $good = ([System.IO.File]::ReadAllText($init)) -replace "`r`n", "`n"
    $mlines = @()
    foreach ($m in $spec.sql) {
      $n = ([regex]::Matches($good, [regex]::Escape($m.find))).Count
      if ($n -ne 1) { Fail "mutant $($m.id) not applied (found $n times)"; $mlines += "$($m.id) NOT APPLIED"; continue }
      $mf = Join-Path $env:TEMP "$P-mutant-$($m.id).sql"
      [System.IO.File]::WriteAllText($mf, $good.Replace($m.find, $m.replace))
      $null = Psql-File $revert "revert before mutant $($m.id)"
      $mi = Psql-File $mf "mutant $($m.id) init"
      # rw-mutant-runner-align: an init that exits non-zero kills the mutant only with the migration's OWN refusal ('refused, nothing changed'); a SQL
      # syntax error or a psql / docker failure also exits non-zero and proves nothing
      $iv = Get-InitRefusalVerdict $mi.rc $mi.msg 'refused, nothing changed'
      if ($iv -eq 'killed') {
        $killed = $true; $how = "its init refused (exit $($mi.rc)): $($mi.msg)"
      } elseif ($iv -eq 'error') {
        $killed = $false; $how = "MUTANT ERROR: its init exited $($mi.rc) without the migration's own refusal (not a kill): $($mi.msg)"
        $null = Psql-File $revert "revert after the errored mutant $($m.id)"
      } else {
        $mt = Invoke-Test 'migrated'
        $mc = Case-Results $mt.out
        $hit = @($mc.Keys | Where-Object { $_.Contains($m.kills) -and $mc[$_] -eq 'FAILED' })
        $killed = $hit.Count -ge 1; $how = "case FAILED: $($hit -join ' ; ')"
        $null = Psql-File $revert "revert mutant $($m.id)"
      }
      Remove-Item -Force $mf -ErrorAction SilentlyContinue
      Check $killed "mutant $($m.id) killed ($how)"
      $mlines += "$($m.id) $(if ($killed) { 'KILLED' } else { 'SURVIVED' }) - $how"
    }
    Save 'sql-mutants.txt' ($mlines -join "`n")
    $ig = Psql-File $init '796 again after the mutants'
    Check ($ig.rc -eq 0) 'the good 796 applies again after the mutants'
  }
  # ---------------------------------------------------------------- [8] revert with a new filing; the refusal
  Write-Host '[8] the revert keeps a post-796 filing private; a P2 shape is refused, nothing changed'
  $v3 = Psql-File $revert 'revert with a post-796 filing'
  Check ($v3.rc -eq 0 -and $v3.msg -match '[1-9][0-9]* personal report\(s\) filed private after the slot kept private') 'the revert keeps the new personal report private (counted), never publishes it'
  $kept = Q "SELECT (SELECT count(*) FROM public.sources WHERE research_key LIKE 'rk-prp-new-%') || '/' || (SELECT least(count(*), 1) FROM public.research_private_reports WHERE research_key LIKE 'rk-prp-new-%')"
  Check ($kept -eq '0/1') "the new personal report is still private after the revert (sources / private = $kept)"
  $null = Q "INSERT INTO public.claims (text, thread_id, epistemic_tag, status, content_hash) SELECT c.text, NULL, 'sourced', 'active', c.content_hash FROM public.claims c WHERE c.id = (SELECT (v ->> 'b2')::uuid FROM public.lab_prp_plant WHERE k = 'plant')"
  $hr = Q $hashQ
  $i4 = Psql-File $init '796 with another shared claim carrying B''s sentence'
  Check ($i4.rc -ne 0 -and $i4.msg -match 'refused, nothing changed' -and $i4.msg -match 'other shared claims 1') "796 refuses a shape 570's P2 passes cover (another shared claim with a moved claim's text), exit $($i4.rc)"
  $hr2 = Q $hashQ
  Check ($hr2 -eq $hr) 'the refused run changed nothing (every touched table and the rule byte-identical)'
  $null = Q "DELETE FROM public.claims c WHERE c.thread_id IS NULL AND c.content_hash = (SELECT content_hash FROM public.claims WHERE id = (SELECT (v ->> 'b2')::uuid FROM public.lab_prp_plant WHERE k = 'plant')) AND c.id <> (SELECT (v ->> 'b2')::uuid FROM public.lab_prp_plant WHERE k = 'plant')"
  $i5 = Psql-File $init '796 once the duplicate is gone'
  Check ($i5.rc -eq 0 -and $i5.msg -match '2 personal report\(s\) moved private') '796 moves once the other shared claim is gone'
  $c4 = Check-Script; Save 'check-final.log' $c4
  Check ($c4 -match 'check: OK') 'the final check script says OK'
} catch {
  Fail "aborted: $($_.Exception.Message)"
} finally {
  Save 'psql.log' ($script:log -join "`n")
  foreach ($c in $script:made.containers) { $null = Dk rm -f $c }
  if ($script:made.net) { $null = Dk network rm $net }
  if (-not $KeepImages) { foreach ($i in $script:made.images) { $null = Dk rmi $i } }
  if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
  foreach ($d in @($script:made.dirs)) { if ($d) { try { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue } catch { } } }
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  Check (-not $left) "nothing labelled $label is left running ($left)"
}
Write-Host ''
if ($script:fail -eq 0) { Write-Host "ALL PASSED  (evidence: $Evidence)"; exit 0 } else { Write-Host "$($script:fail) FAILED  (evidence: $Evidence)"; exit 1 }

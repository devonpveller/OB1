# run-private-sources-list-tests.ps1 - the disposable DB lab for rw-private-sources-list (slot 801), cut from run-attention-tests.ps1. Steps: the initdb chain from
# docker-compose.yml (801 mounted once, after 480), the 801 check, one forward-auth workbench over the real database, the item's integration test
# (src/contracts/private_sources_list_integration_test.ts: two identities and the non-user lanes) RED on the base route and GREEN on the item, the database
# mutants (one changed init-private-sources-list.sql function each, applied with psql; each must turn the test red), the migration round trip (forward
# twice, revert twice, forward again; 440 and 480 byte-unchanged against -BaseRef), and a restore-size rehearsal (-Rows moved sources for one owner:
# the migration and the first and a deep page timed).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-private-sources-list-tests.ps1 -Id wt-<id> -Subnet <x.y.z.0/24> [-Out <dir>] [-Rows 60000] [-NoMutants]
#
# Needs the images openbrain-workbench:wt-<short> (full gate passed) and openbrain-workbench:wt-<short>-test, built from this tree by the caller
# (docker build [--target test] OB1/docker/workbench). -Subnet is a /24 (harness-subnet.ps1 rules; run `docker network ls` first). Every container
# and the network are labelled ai-stack.harness.owner=<Id> and removed on the way out; a docker shim refuses published ports, other networks, :local
# images, 192.168.x and ai-stack_/open-brain_ names. Never touches the live stack. Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rw-private-sources-list',
  [string]$Subnet = '',
  [string]$Ct = $PSScriptRoot,
  [string]$BaseRef = 'origin/work/v6-int',
  [int]$Rows = 60000,
  [string]$Out = (Join-Path $env:TEMP 'psl-lab-out'),
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [switch]$NoMutants,
  [switch]$HostMounts
)
$ErrorActionPreference = 'Continue'
. (Join-Path $Ct 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
$label = "ai-stack.harness.owner=$Id"
$wb = Split-Path -Parent $Ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$short = ($Id -replace '^wt-', '')
function Rand([int]$n) { -join ((48..57 + 97..102) | Get-Random -Count $n | ForEach-Object { [char]$_ }) }
$P = "rwpsl-$(Rand 6)"
$net = "$P-net"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
$pw = Rand 24; $appPw = Rand 24; $key = Rand 32; $wsKey = Rand 32; $mcpKey = Rand 32; $door = Rand 32; $faSecret = (Rand 32) + (Rand 32)
$issuer = 'https://authentik.lab.invalid/application/o/psl-lab/'; $faClient = 'psl-proxy-lab'
New-Item -ItemType Directory -Force $Out | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"; $vault = Join-Path $env:TEMP "$P-vault"; $vault2 = Join-Path $env:TEMP "$P-vault2"
foreach ($v in @($vault, $vault2)) { New-Item -ItemType Directory -Force $v | Out-Null }
$script:fail = 0
$script:made = @{ net = $false; containers = @(); dirs = @($stage, $vault, $vault2) }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) {
  $t = $text
  foreach ($s in @($key, $wsKey, $mcpKey, $door, $faSecret, $pw, $appPw)) { $t = $t -replace [regex]::Escape($s), '<secret>' }
  [System.IO.File]::WriteAllText((Join-Path $Out $name), $t, (New-Object System.Text.UTF8Encoding $false))
}
function Test-LabDockerArgs([string[]]$a) {
  $all = ($a -join ' ')
  if ($a.Count -and $a[0] -eq 'compose') { return 'compose' }
  if ($all -match '192\.168\.') { return '192.168' }
  if ($all -match '(^|[\s=:/])(ai-stack_|open-brain_)') { return 'ai-stack_/open-brain_ name' }
  for ($i = 0; $i -lt $a.Count; $i++) {
    $x = $a[$i]
    if ($x -match '^(-p|-P|--publish|--publish-all)$' -or $x -match '^--publish(-all)?=' -or $x -match '^-p\d') { return "published port" }
    if ($x -match '^--net(work)?$') { $v = $a[$i + 1]; if ($v -ne $net -and $v -ne 'none') { return "network $v" } }
    if ($x -match '(^|[/=])[^ ]*:local$' -and $a[0] -notin @('images', 'image')) { return ":local image" }
  }
  if ($a.Count -ge 2 -and $a[0] -eq 'network' -and $a[1] -eq 'create') {
    if ($a -notcontains '--internal') { return 'not internal' }
    if ($all -notmatch [regex]::Escape("--subnet $($subnets.run)")) { return 'not the pinned subnet' }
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
function Dk { Lab-Docker 300 ([string[]]@($args | ForEach-Object { $_ })) }
function Run-Detached([string]$name, [string[]]$extra) {
  $o = Dk run -d --name $name --label $label --network $net @extra
  if ($script:rc -ne 0) { Fail "$name did not start: $o"; return $false }
  $script:made.containers += $name; return $true
}
function Wait-Http([string]$url, [int]$tries = 60) {
  for ($i = 0; $i -lt $tries; $i++) {
    $null = Dk run --rm --label $label --network $net --entrypoint deno $wbTestTag eval "try { const r = await fetch('$url'); Deno.exit(r.status < 500 ? 0 : 1) } catch { Deno.exit(1) }"
    if ($script:rc -eq 0) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}
function Sum([string]$clean) { ([regex]'(ok|FAILED) \| (\d+) passed(?: \(\d+ steps?\))? \| (\d+) failed(?: \| (\d+) ignored)?').Match($clean) }
function Run-Tests([string]$name, [string]$wbHost, [string[]]$files, [string]$tag, [string[]]$mounts = @(), [string]$filter = '') {
  $o = Lab-Docker 1200 (@('run', '--rm', '--label', $label, '--network', $net, '-e', "PSL_FA=http://${wbHost}:8000", '-e', "PSL_KEY=$key", '-e', "PSL_MCP_KEY=$mcpKey", '-e', "PSL_DOOR=$door",
    '-e', "PSL_FA_ISSUER=$issuer", '-e', "PSL_FA_CLIENT=$faClient", '-e', "PSL_FA_SECRET=$faSecret",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw", '-v', "$(Join-Path $wb 'src\contracts\private_sources_list_integration_test.ts'):/app/src/contracts/private_sources_list_integration_test.ts:ro") + $mounts +
    @($wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read') + $(if ($filter) { @('--filter', $filter) } else { @() }) + $files)
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save "$tag.log" $clean
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED|ignored)' }) { Write-Host "    $l" }
  return $clean
}
try {
  Write-Host "== rw-private-sources-list lab  owner=$Id  net=$net  ($($subnets.run))"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host "  OB1 $sha"
  Write-Host '[1] the initdb chain, from docker-compose.yml; 440 and 480 byte-unchanged'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  $psl = @($chain | Where-Object { $_[0] -match 'init-private-sources-list\.sql' })
  Check ($psl.Count -eq 1 -and $psl[0][1] -eq '801-init-private-sources-list.sql') "the chain mounts init-private-sources-list.sql exactly once, as 801-init-private-sources-list.sql ($($chain.Count) migrations)"
  $slots = @($chain | ForEach-Object { [int]($_[1].Substring(0, 3)) })
  # V7 landing fix 7: the point of the check is that no slot this item did not know about sits after 801 and changes what 801 depends on. Slots assigned AFTER
  # 801 are named here (802 = rwr-cleanup-scan, which only adds its own table and registries; 804 = rw-jobs-owner-scope, which changes only the RLS flags, policies and grants of import_jobs and import_job_payloads; 805 = rw-brainstorm-gap-caller, which only replaces one SECURITY DEFINER function; 806 = rw-import-admin-override, which only adds request columns on import_batch_items; V8 landing R1: 807 = rwr-lib-timeline, one settings key and a user_settings guard trigger; 808 = rwr-r3-memory, the kept-query settings keys and their setting_problem branch; 809 = rwr-pod-progress-api, stage columns and a trigger on podcast_render_requests; 810 = rwr-pod-pins-api, which only adds its own podcast_pins table; 811 = rwr-set-labels-api, settings_keys columns, the limits function and triggers; 813 = rwr-docs-fid, 814 = rwr-pod-listen and 815 = rwr-suggest-key, one per-user settings key each (ui.documents_sort, ui.podcasts_tab, library.show_suggestions); none of them touches 440, 480 or 801's function); 819 = rwr-doc-details-export, which only adds three version columns and a shape constraint to export_runs (slot 310) and touches none of 440, 480 or 801's function; 820 = rwr-search-label-r2, which only replaces owner_private_thoughts_search's body (slot 530's function, after 818) with a blank-label rule that sees invisible characters, same signature, grants and result type, and touches none of 440, 480 or 801's function; 821 = rwr-label-drift-gate, which only replaces owner_private_thoughts_search's body again (820's, adding three invisible ranges to the blank-label class), same signature, grants and result type, and touches none of 440, 480 or 801's function; a slot between 801 and 990 that is not named still fails.
  $knownLater = @{ 802 = 'init-cleanup-suggestions.sql'; 804 = 'init-jobs-owner-scope.sql'; 805 = 'init-handback-caller.sql'; 806 = 'init-import-override.sql'; 807 = 'init-timeline-span.sql'; 808 = 'init-kept-queries.sql'; 809 = 'init-pod-progress.sql'; 810 = 'init-podcast-pins.sql'; 811 = 'init-settings-labels.sql'; 813 = 'init-documents-sort.sql'; 814 = 'init-podcasts-tab.sql'; 815 = 'init-show-suggestions.sql'; 818 = 'init-own-thoughts-source.sql'; 819 = 'init-export-version.sql'; 820 = 'init-own-thoughts-label.sql'; 821 = 'init-own-thoughts-label-2.sql'; 822 = 'init-idea-topics.sql'; 823 = 'init-flag-once.sql' }
  $unknownLater = @($chain | Where-Object { $n = [int]($_[1].Substring(0, 3)); $n -gt 801 -and $n -lt 990 -and -not ($knownLater.ContainsKey($n) -and $_[0] -match [regex]::Escape($knownLater[$n])) })
  Check (@($slots | Where-Object { $_ -eq 801 }).Count -eq 1 -and (@($chain | Where-Object { $_[1] -like '480-*' }).Count -ge 1) -and $unknownLater.Count -eq 0) "slot 801 is unique, 480 (ob_workbench) is in the chain before it, and no slot other than the named later ones ($($knownLater.Keys -join ', ')) sits between 801 and the final 990$(if ($unknownLater.Count) { '; unnamed: ' + (($unknownLater | ForEach-Object { $_[1] }) -join ', ') })"
  Save 'chain.txt' (($chain | ForEach-Object { $_[1] }) -join "`n")
  $moved = @(& git -C $ob1 diff --name-only $BaseRef -- docker/init-inlet-owner.sql docker/init-owner-private-view.sql docker/revert-inlet-owner.sql docker/revert-owner-private-view.sql docker/check-owner-private-view.sql)
  Check ($moved.Count -eq 0) "440 and 480 (init, revert, check) are byte-unchanged against $BaseRef (changed files: $($moved -join ', '))"

  Write-Host '[2] the internal network'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true

  Write-Host '[3] prebuilt images'
  foreach ($t in @($wbTag, $wbTestTag)) { $null = Dk image inspect $t; Check ($script:rc -eq 0) "image $t present"; if ($script:rc -ne 0) { throw "image $t" } }
  $rev = (Dk image inspect $wbTag --format '{{index .Config.Labels "org.opencontainers.image.revision"}}').Trim()
  $gate = (Dk run --rm --network none --entrypoint sh $wbTag -c 'ls /app/.test-gate-*').Trim() + "`n" + (Dk run --rm --network none --entrypoint sh $wbTestTag -c 'ls /app/src/contracts | grep -c private_sources_list').Trim()
  Save 'image.txt' "revision label: $rev`ngate + item-test count: $gate"
  Check ($gate -match 'test-gate-passed' -and $gate -match '(?m)^2$') "the runtime image passed its full gate and the test image carries the item's unit and integration tests ($($gate -replace "`n", ' '))"

  Write-Host '[4] the lab'
  $script:db = "$P-db"; $db = $script:db
  if (-not (Run-Detached $db @('--network-alias', 'openbrain-db', '-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${stage}:/docker-entrypoint-initdb.d:ro", $PgImage))) { throw 'db' }
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $Ct 'ob-workbench-role.ps1'); $wbDb = Use-ObWorkbenchRole $appPw
  Check ($wbDb.role -eq 'ob_workbench') "the lab workbench logs in as $($wbDb.role) (the live shape)"
  $null = Dk cp (Join-Path $Ct 'fixtures.sql') "${db}:/tmp/fixtures.sql"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) 'fixtures applied'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "SELECT 1" -c "SELECT pg_reload_conf()"
  $null = Dk cp (Join-Path $dockerDir 'check-private-sources-list.sql') "${db}:/tmp/check-psl.sql"
  $chk = Dk exec $db psql -U postgres -d openbrain -X -A -t -v ON_ERROR_STOP=1 -f /tmp/check-psl.sql
  Save 'check-fresh.txt' $chk
  Check ($chk -match 'check: 480 applied' -and $chk -match 'check: OK' -and $chk -notmatch 'FAIL') "check-private-sources-list.sql on the fresh chain: 480 applied, ob_workbench alone executes the function, OK ($(($chk -split "`n" | Where-Object { $_ }) -join ' / '))"
  $null = Dk cp (Join-Path $dockerDir 'check-owner-private-view.sql') "${db}:/tmp/check-480.sql"
  $c480 = Dk exec $db psql -U postgres -d openbrain -X -A -t -f /tmp/check-480.sql
  Save 'check-480-after-801.txt' $c480
  Check ($c480 -match 'check: OK' -and $c480 -notmatch 'FAIL|MISSING|stray|drift') "480's own catalog check is still OK with 801 in the chain ($(($c480 -split "`n" | Where-Object { $_ }) -join ' / '))"

  $ctMount = "${Ct}:/ct:ro"
  $null = Run-Detached "$P-embed" @('--network-alias', 'stub-embed', '-v', $ctMount, '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '/ct/stub-embed.ts')
  $null = Run-Detached "$P-research" @('--network-alias', 'stub-research', '-v', $ctMount, '-e', "DB_HOST=$db", '-e', "DB_PASSWORD=$pw",
      '-e', "STUB_CALLERS=workspace=workspace:$wsKey", '--entrypoint', 'deno', $wbTestTag, 'run', '--allow-net', '--allow-env', '--allow-read', '--config', '/app/deno.json', '/ct/stub-research.ts')
  $null = Run-Detached "$P-postgrest" @('--network-alias', 'openbrain-postgrest', '-e', "PGRST_DB_URI=postgres://postgres:$pw@openbrain-db:5432/openbrain",
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=service_role', '-e', 'PGRST_DB_POOL=4', '-e', 'PGRST_SERVER_PORT=3000', $PgrstImage)
  $null = Run-Detached "$P-rest" @('--network-alias', 'openbrain-rest', '-v', "$(Join-Path $dockerDir 'Caddyfile'):/etc/caddy/Caddyfile:ro", $CaddyImage)
  $common = @('-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key", '-e', "DB_HOST=$db", '-e', "DB_USER=$($wbDb.role)", '-e', "DB_PASSWORD=$($wbDb.pw)", '-e', 'OPEN_BRAIN_URL=http://openbrain-rest',
      '-e', 'EMBEDDING_API_BASE=http://stub-embed:8080/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki',
      '-e', 'WIKI_ASSETS_DIR=/wiki/assets', '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://stub-research:8000',
      '-e', "RESEARCH_WORKSPACE_KEY=$wsKey", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro")
  $faArgs = @('-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', "WORKSPACE_DOOR_KEY=$door", '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$issuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient",
      '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret", '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=research-admins', '-e', 'WORKSPACE_FORWARD_AUTH_SIGN_OUT_URL=http://lab.invalid/sign_out',
      '-e', "WORKSPACE_SERVICE_KEYS=mcp=$mcpKey")
  # the host files changed after the images were built (attempt 2: the cursor check, private_no_store.ts and its mount in app.ts, identity.ts) are mounted over the image's copies
  $idMount = @('src/middleware/identity.ts', 'src/middleware/private_no_store.ts', 'src/app.ts') | ForEach-Object { '-v'; "$(Join-Path $wb ($_ -replace '/', '\\')):/app/$($_):ro" }
  if (-not $HostMounts) { $idMount = @() }
  $idMountRoute = @('-v', "$(Join-Path $wb 'src\contracts\routes\private.ts'):/app/src/contracts/routes/private.ts:ro")
  if (-not $HostMounts) { $idMountRoute = @() }
  $null = Run-Detached "$P-wbfa" ($common + $faArgs + @('-v', "${vault}:/wiki") + $idMount + $idMountRoute + @($wbTag))
  Check (Wait-Http "http://$P-wbfa:8000/health" 90) "$P-wbfa (forward-auth, admin group, the internal key and an mcp service key) is up"
  $itest = @('src/contracts/private_sources_list_integration_test.ts')
  $want = 15

  Write-Host '[5a] the item''s integration test, GREEN: two identities and the non-user lanes over the real database'
  $c = Run-Tests 'green' "$P-wbfa" $itest 'integration-green'
  $s = Sum $c
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[3].Value -eq 0 -and [int]$s.Groups[2].Value -eq $want) "private_sources_list_integration_test.ts ($($s.Value))"

  Write-Host '[5a2] no database call for a non-eligible lane (the database statement log around the requests)'
  $nLog = { ([regex]::Matches((Dk logs $db), 'private_sources_list_of\(')).Count }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "ALTER SYSTEM SET log_statement = 'all'" -c "SELECT pg_reload_conf()"
  Start-Sleep -Seconds 2
  $l0 = & $nLog
  $c = Run-Tests 'p4a' "$P-wbfa" $itest 'integration-p4a' @() 'P4a'
  $s = Sum $c
  $l1 = & $nLog
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[2].Value -eq 1 -and $l1 -eq $l0) "P4a: the service key, the mcp key, anonymous, a bad token and an admin acting as A (20 requests) caused no statement naming private_sources_list_of (log count $l0 -> $l1)"
  $c = Run-Tests 'p4b' "$P-wbfa" $itest 'integration-p4b' @() 'P4b'
  $s = Sum $c
  $l2 = & $nLog
  Save 'p4-dblog-tail.txt' ((((Dk logs $db) -split "`n") | Where-Object { $_ -match 'execute|statement:|private_sources' } | Select-Object -Last 40) -join "`n")
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "ALTER SYSTEM RESET log_statement" -c "SELECT pg_reload_conf()"
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and ($l2 - $l1) -eq 8) "P4b: eight own-subject requests are eight statements naming the function (the log count works: $l1 -> $l2)"

  Write-Host '[5b] RED on the base route (the base workbench routes/private.ts mounted over the item image: no list route)'
  $baseRoute = Join-Path $stage 'base-private-route.ts'
  $bt = (& git -C $ob1 show "${BaseRef}:docker/workbench/src/contracts/routes/private.ts") -join "`n"
  [System.IO.File]::WriteAllText($baseRoute, $bt + "`n", (New-Object System.Text.UTF8Encoding $false))
  $null = Run-Detached "$P-wbbase" ($common + $faArgs + @('-v', "${baseRoute}:/app/src/contracts/routes/private.ts:ro", '-v', "${vault2}:/wiki") + $idMount + @($wbTag))
  Check (Wait-Http "http://$P-wbbase:8000/health" 90) "$P-wbbase (the base route file) is up"
  $c = Run-Tests 'red' "$P-wbbase" $itest 'integration-red-on-base'
  $s = Sum $c
  Check ($s.Success -and $s.Groups[1].Value -eq 'FAILED' -and [int]$s.Groups[3].Value -ge 6) "RED on the base route: $($s.Value) (the list route does not exist there)"
  $null = Dk rm -f -v "$P-wbbase"; $script:made.containers = @($script:made.containers | Where-Object { $_ -ne "$P-wbbase" })

  Write-Host '[5c] logs carry no source title'
  $wl = Dk logs "$P-wbfa"
  Save 'workbench-logs.log' $wl
  $mk = @(([regex]'slmk[ac][0-9a-f]{10}').Matches($wl) | ForEach-Object { $_.Value } | Select-Object -Unique)
  $subs = @(([regex]'psl-[abcde]-[0-9a-f]{10}|psl-adm-[0-9a-f]{10}').Matches($wl) | ForEach-Object { $_.Value } | Select-Object -Unique)
  Check ($mk.Count -eq 0 -and $subs.Count -eq 0) "no planted title or subject in the workbench log (titles: $($mk.Count), subjects: $($subs.Count); $(($wl -split "`n").Count) lines)"
  $dbl = Dk logs $db
  Check (@(([regex]'slmk[ac][0-9a-f]{10}').Matches($dbl)).Count -eq 0) 'no planted title in the database log'

  if (-not $NoMutants) {
    Write-Host '[5d] database mutants: one changed function each (psql), each must turn the integration test red; the real file is put back after'
    $initPath = Join-Path $dockerDir 'init-private-sources-list.sql'
    $initText = [System.IO.File]::ReadAllText($initPath).Replace("`r`n", "`n")
    $dm = @(
      @('D1', 'no owner filter (every owner''s sources)', 'AND s.inlet_owner_sub = p_sub', 'AND true'),
      @('D2', 'the cursor skips tied rows (created_at alone)', "(s.created_at, s.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))", 's.created_at < p_before'),
      @('D3', 'the cursor ignored', "AND (p_before IS NULL OR (s.created_at, s.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))", ''),
      @('D4', 'the kind filter ignored', "AND coalesce(p_kind, 'all') IN ('all', public.owner_private_source_kind(s.url, s.content_type, s.metadata))", ''),
      @('D5', 'oldest first', 'ORDER BY s.created_at DESC, s.id DESC', 'ORDER BY s.created_at ASC, s.id ASC'),
      @('D6', 'the subject rule dropped (a blank or service subject reaches rows) AND the owner filter dropped for it', 'public.owner_private_subject_ok(p_sub) AND s.inlet_owner_sub = p_sub', 'true'),
      @('D7', 'the owner matched by prefix (LIKE p_sub || percent)', 'AND s.inlet_owner_sub = p_sub', "AND s.inlet_owner_sub LIKE p_sub || '%'"),
      @('D8', 'the owner matched case-insensitively (lower() = lower())', 'AND s.inlet_owner_sub = p_sub', 'AND lower(s.inlet_owner_sub) = lower(p_sub)')
    )
    $dkilled = 0; $dsurv = @()
    foreach ($m in $dm) {
      $n = ([regex]::Matches($initText, [regex]::Escape($m[2]))).Count
      if ($n -ne 1) { Fail "database mutant $($m[0]): '$($m[2])' occurs $n times in the init file"; continue }
      $mfile = Join-Path $stage "mut-$($m[0]).sql"
      [System.IO.File]::WriteAllText($mfile, $initText.Replace($m[2], $m[3]), (New-Object System.Text.UTF8Encoding $false))
      $null = Dk cp $mfile "${db}:/tmp/mut.sql"
      $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/mut.sql
      if ($script:rc -ne 0) { Fail "database mutant $($m[0]) did not apply: $o"; continue }
      $c = Run-Tests 'mutant' "$P-wbfa" $itest "mutant-$($m[0])"
      $s = Sum $c
      $failed = @(($c -split "`n") | Where-Object { $_ -match '\.\.\. FAILED' } | ForEach-Object { ($_ -split ' \.\.\. ')[0].Trim() })
      if ($s.Success -and $s.Groups[1].Value -eq 'FAILED' -and [int]$s.Groups[3].Value -ge 1) { $dkilled++; Pass "database mutant $($m[0]) ($($m[1])) KILLED by $($failed.Count) case(s): $(($failed | Select-Object -First 3) -join ' | ')" }
      else { $dsurv += $m[0]; Fail "database mutant $($m[0]) ($($m[1])) SURVIVED: $($s.Value)" }
    }
    # the grant mutants: the check must fail
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "GRANT EXECUTE ON FUNCTION public.private_sources_list_of(text,text,timestamptz,uuid,integer) TO PUBLIC" -c "GRANT EXECUTE ON FUNCTION public.private_sources_list_of(text,text,timestamptz,uuid,integer) TO ob_app_memory"
    $g = Dk exec $db psql -U postgres -d openbrain -X -A -t -f /tmp/check-psl.sql
    Save 'check-mutant-grant.txt' $g
    Check ($g -match 'stray grant: .* executable by PUBLIC' -and $g -match 'stray grant: .* executable by ob_app_memory' -and $g -match 'check: FAIL') 'the grant mutant (PUBLIC and ob_app_memory may execute it) is caught by the check: it names each and FAILS'
    $null = Dk cp $initPath "${db}:/tmp/init-psl.sql"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-psl.sql
    $g2 = Dk exec $db psql -U postgres -d openbrain -X -A -t -f /tmp/check-psl.sql
    Check ($g2 -match 'check: OK') 'the real init file put back: the check is OK again (the re-run took the stray grants away)'
    $c = Run-Tests 'green' "$P-wbfa" $itest 'integration-green-after-mutants'
    $s = Sum $c
    Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[3].Value -eq 0) "the integration test is GREEN again after the mutants ($($s.Value))"
    Save 'mutants-summary.txt' "database mutants killed $dkilled of $($dm.Count); survived: $($dsurv -join ', ')"
  }

  Write-Host '[5e] the migration: forward twice, revert twice, forward again; the dump differs only by the one function'
  $dump = 'pg_dump -U postgres -d openbrain --schema-only --no-owner --no-privileges -n public'
  $dumpF = { param($x) (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
  $null = Dk cp (Join-Path $dockerDir 'init-private-sources-list.sql') "${db}:/tmp/init-psl.sql"
  $null = Dk cp (Join-Path $dockerDir 'revert-private-sources-list.sql') "${db}:/tmp/revert-psl.sql"
  $d1 = & $dumpF (Get-Dump $db $dump)
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-psl.sql
  Check ($script:rc -eq 0) 'init-private-sources-list.sql re-run on a migrated database: no error'
  $d1b = & $dumpF (Get-Dump $db $dump)
  Check ($d1 -eq $d1b) 'forward twice changes nothing (schema dump identical)'
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-psl.sql
  Check ($script:rc -eq 0) 'revert-private-sources-list.sql applied'
  $d0 = & $dumpF (Get-Dump $db $dump)
  $gone = (Dk exec $db psql -U postgres -d openbrain -tAc "select to_regprocedure('public.private_sources_list_of(text,text,timestamptz,uuid,integer)') is null").Trim()
  $lost = @(Compare-Object ($d0 -split "`n") ($d1 -split "`n") | Where-Object { $_.SideIndicator -eq '<=' })
  $added = @(Compare-Object ($d0 -split "`n") ($d1 -split "`n") | Where-Object { $_.SideIndicator -eq '=>' } | ForEach-Object { $_.InputObject })
  Save 'revert-diff.txt' (($added -join "`n") + "`n--- lines only in the reverted dump: $($lost.Count)")
  Check ($gone -eq 't' -and $d0 -notmatch 'private_sources_list_of' -and $lost.Count -eq 0 -and $added.Count -gt 0 -and @($added | Where-Object { $_ -match 'CREATE (TABLE|INDEX|TYPE|VIEW)|ALTER TABLE|GRANT ' }).Count -eq 0 -and (($added -join "`n") -match 'FUNCTION public\.private_sources_list_of')) "the revert restores the prior state: the function is gone, the dump differs from the forward's only by that function (it adds $($added.Count) lines, none lost, no table, index or type among them)"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-psl.sql
  Check ($script:rc -eq 0) 'revert twice: no error'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-psl.sql
  $d2 = & $dumpF (Get-Dump $db $dump)
  if ($d2 -ne $d1) { Save 'schema-diff.log' ((Compare-Object ($d1 -split "`n") ($d2 -split "`n") | Out-String)) }
  Check ($d2 -eq $d1) 'forward after the revert restores the schema exactly (dump identical)'
  $chk = Dk exec $db psql -U postgres -d openbrain -X -A -t -f /tmp/check-psl.sql
  Check ($chk -match 'check: OK') 'the check is OK after the round trip'
  $o = Dk exec $db psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -c "BEGIN" -c "ALTER ROLE ob_workbench RENAME TO ob_workbench_x" -f /tmp/init-psl.sql
  Save 'forward-without-480.txt' $o
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regrole('ob_workbench_x') IS NOT NULL THEN ALTER ROLE ob_workbench_x RENAME TO ob_workbench; END IF; END `$`$"
  $roleBack = (Dk exec $db psql -U postgres -d openbrain -tAc "select to_regrole('ob_workbench') is not null").Trim()
  Check ($o -match 'slot 480' -and $roleBack -eq 't') "without ob_workbench the forward refuses (`"$((($o -split "`n") | Where-Object { $_ -match 'ERROR' } | Select-Object -First 1))`"); role restored: $roleBack"
  $c = Run-Tests 'green' "$P-wbfa" $itest 'integration-green-after-roundtrip'
  $s = Sum $c
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[3].Value -eq 0) "the integration test is GREEN after the round trip ($($s.Value))"

  Write-Host "[5f] restore-size rehearsal: $Rows moved sources for one owner; the migration (revert then forward) and a first and a deep page, timed"
  $e = "psl-e-$(Rand 8)"
  $plantSql = @"
BEGIN; SET LOCAL session_replication_role = replica;
INSERT INTO public.sources (id, url, title, content, content_type, domain, metadata) VALUES ('99999999-9999-4999-8999-999999999999', 'https://tmpl.invalid/rehearsal', 't', 'c', 'text/html', 'tmpl.invalid', '{}'::jsonb);
INSERT INTO public.inlet_private_sources
SELECT (jsonb_populate_record(NULL::public.inlet_private_sources, to_jsonb(s) || jsonb_build_object('id', gen_random_uuid(),
  'url', 'https://mail.google.com/mail/u/0/#inbox/rehearsal' || g, 'title', 'rehearsal source ' || g, 'content', repeat('rehearsal body text ' || g || ' ', 60),
  'content_hash', md5('rehearsal' || g), 'metadata', '{}'::jsonb, 'created_at', timestamptz '2025-01-01 00:00:00+00' + (g / 3) * interval '1 minute', 'inlet_owner_sub', '$e'))).*
  FROM public.sources s, generate_series(1, $Rows) g WHERE s.id = '99999999-9999-4999-8999-999999999999';
DELETE FROM public.sources WHERE id = '99999999-9999-4999-8999-999999999999';
COMMIT;
"@
  $plantFile = Join-Path $stage 'rehearsal.sql'
  [System.IO.File]::WriteAllText($plantFile, $plantSql, (New-Object System.Text.UTF8Encoding $false))
  $null = Dk cp $plantFile "${db}:/tmp/rehearsal.sql"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/rehearsal.sql
  Check ($script:rc -eq 0) "planted $Rows moved sources for one owner"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "ANALYZE public.inlet_private_sources"
  $tRev = Measure-Command { $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-psl.sql }
  $tFwd = Measure-Command { $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-psl.sql }
  Check ($script:rc -eq 0 -and $tFwd.TotalSeconds -lt 30) ("the revert took $([int]$tRev.TotalMilliseconds) ms and the forward $([int]$tFwd.TotalMilliseconds) ms with $Rows rows present (docker exec included): the migration touches no row")
  $p1 = Dk exec $db psql -U postgres -d openbrain -X -A -t -c "EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT source_id FROM public.private_sources_list_of('$e', 'all', NULL, NULL, 50)"
  $cur = (Dk exec $db psql -U postgres -d openbrain -X -A -t -F '|' -c "SELECT created_at::text, id::text FROM public.inlet_private_sources WHERE inlet_owner_sub = '$e' ORDER BY created_at DESC, id DESC OFFSET $([int]($Rows * 0.9)) LIMIT 1").Trim() -split '\|'
  $p2 = Dk exec $db psql -U postgres -d openbrain -X -A -t -c "EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT source_id FROM public.private_sources_list_of('$e', 'all', '$($cur[0])'::timestamptz, '$($cur[1])'::uuid, 50)"
  Save 'rehearsal-explain.txt' ("first page:`n$p1`n`ndeep page (after row $([int]($Rows * 0.9))):`n$p2")
  $t1 = [double](([regex]'Execution Time: ([0-9.]+) ms').Match($p1).Groups[1].Value); $t2 = [double](([regex]'Execution Time: ([0-9.]+) ms').Match($p2).Groups[1].Value)
  Check ($t1 -gt 0 -and $t1 -lt 3000 -and $t2 -gt 0 -and $t2 -lt 3000) "with $Rows rows for one owner the first page takes $t1 ms and a deep page $t2 ms (limit 50; no index, a top-N sort of the owner's rows)"
  $c = Run-Tests 'green' "$P-wbfa" $itest 'integration-green-with-rows'
  $s = Sum $c
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[3].Value -eq 0) "the integration test is GREEN with the $Rows extra rows in the table ($($s.Value))"
} catch {
  Fail "the run stopped: $_"
} finally {
  Write-Host '[6] teardown'
  foreach ($c in $script:made.containers) { $null = Dk rm -f -v $c }
  if ($script:made.net) { $null = Dk network rm $net }
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  Check (-not $left) "no container labelled $Id is left ($left)"
  $leftNet = (Dk network ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check (-not $leftNet) "no network labelled $Id is left ($leftNet)"
  foreach ($d in $script:made.dirs) { if (Test-Path $d) { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue } }
}
Write-Host "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASSED' })"
exit $(if ($script:fail) { 1 } else { 0 })

# run-insights-b-tests.ps1 - the disposable DB lab for rwr-ins-api-b (Library > Insights, second half: edges warming up, what shifted,
# inlets vs interests, next to your interests; reads only, no migration, no model call).
# Cut from run-attention-tests.ps1: the same initdb chain (incl. slot 792) and fixtures, a workbench as the identity-header lab, then
#   [5a] insights_b_integration_test.ts (W1-W12, two identities and controls), [5b] the attention suites (T1-T10, P1-P9) and rwr-ins-api-a's insights suite (N1-N16) still green,
#   [5c] logs and tables carry no planted marker, [5d] Dredd over the four new operations, [5e] the mutants
#   (insights-b-mutants/MB*.<target>.ts: one changed source file mounted over a lab workbench, no build; MB0 is the red baseline = the four
#   routes absent; each must turn W1-W21 red; <target> = attention | insightsb | routes | library | logicb).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-insights-b-tests.ps1 -Id wt-<id> -Subnet <x.y.z.0/24> [-Out <dir>] [-NoMutants] [-MutantsOnly]
#
# Needs the images openbrain-workbench:wt-<short> (full gate passed) and openbrain-workbench:wt-<short>-test, built from this tree by the caller.
# -Subnet is a /24 (harness-subnet.ps1 rules; run `docker network ls` first). Every container and the network are labelled
# ai-stack.harness.owner=<Id> and removed on the way out; a docker shim refuses published ports, other networks, :local images, 192.168.x
# and ai-stack_/open-brain_ names. Never touches the live stack. Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rwr-ins-api-b',
  [string]$Subnet = '',
  [string]$Ct = $PSScriptRoot,
  [string]$MutDir = (Join-Path $PSScriptRoot 'insights-b-mutants'),
  [string]$Out = (Join-Path $env:TEMP 'insights-b-lab-out'),
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$PgrstImage = 'postgrest/postgrest:v12.2.3',
  [string]$CaddyImage = 'caddy:2-alpine',
  [switch]$NoMutants,
  [switch]$MutantsOnly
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
$P = "rwinsb-$(Rand 6)"
$net = "$P-net"
$wbTag = "openbrain-workbench:wt-$short"; $wbTestTag = "openbrain-workbench:wt-$short-test"
$pw = Rand 24; $appPw = Rand 24; $key = Rand 32; $wsKey = Rand 32; $svcKey = Rand 32; $door = Rand 32; $faSecret = (Rand 32) + (Rand 32)
$issuer = 'https://authentik.lab.invalid/application/o/attention-lab/'; $faClient = 'attention-proxy-lab'
$users = @(@{ login = 'alice'; sub = (Rand 32); name = 'Alice Lab'; groups = @('lab-users') }, @{ login = 'bob'; sub = (Rand 32); name = 'Bob Lab'; groups = @('lab-users') },
  @{ login = 'admin'; sub = (Rand 32); name = 'Admin Lab'; groups = @('lab-users', 'research-admins') })
$usersJson = (ConvertTo-Json -Compress -Depth 4 @($users | ForEach-Object { [pscustomobject]$_ }))
New-Item -ItemType Directory -Force $Out | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"; $vault = Join-Path $env:TEMP "$P-vault"; $vault2 = Join-Path $env:TEMP "$P-vault2"; $vault3 = Join-Path $env:TEMP "$P-vault3"
foreach ($v in @($vault, $vault2, $vault3)) { New-Item -ItemType Directory -Force $v | Out-Null }
$script:fail = 0
$script:made = @{ net = $false; containers = @(); dirs = @($stage, $vault, $vault2, $vault3) }
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) {
  $t = $text
  foreach ($s in @($key, $wsKey, $svcKey, $door, $faSecret, $pw, $appPw)) { $t = $t -replace [regex]::Escape($s), '<secret>' }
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
function Lab-Docker([int]$TimeoutSec, [string[]]$a) {
  $why = Test-LabDockerArgs $a
  if ($why) { Write-Host "  SHIM REFUSED: $why"; $script:rc = 2; $script:fail++; return "REFUSED: $why" }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'docker'
  $psi.Arguments = ($a | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false
  $p = [System.Diagnostics.Process]::Start($psi)
  $o = $p.StandardOutput.ReadToEndAsync(); $e = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit($TimeoutSec * 1000)) { $script:rc = 124; return "TIMEOUT after ${TimeoutSec}s" }
  $p.WaitForExit(); $script:rc = $p.ExitCode
  return (($o.Result + $e.Result) -replace "`r", '').TrimEnd()
}
function Dk { Lab-Docker 300 ([string[]]$args) }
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
function Run-Tests([string]$name, [string]$wbHost, [string[]]$files, [string]$tag) {
  $o = Lab-Docker 900 (@('run', '--rm', '--label', $label, '--network', $net, '-e', "ATTENTION_TEST_BASE=http://${wbHost}:8000", '-e', "ATTENTION_TEST_KEY=$key", '-e', "PROBE_BASE=http://${wbHost}:8000", '-e', "PROBE_KEY=$key", '-e', "PROBE_SVC_KEY=$svcKey",
    '-e', "PROBE_FA_BASE=$(if ($name -eq 'green' -or $name -like 'M*') { "http://$P-wbfa:8000" } else { '' })", '-e', "PROBE_DOOR=$door", '-e', "PROBE_FA_INTERNAL=$key",
    '-e', "PROBE_FA_ISS=$issuer", '-e', "PROBE_FA_CID=$faClient", '-e', "PROBE_FA_SECRET=$faSecret", '-e', "PROBE_FA_USERS=$usersJson",
    '-e', "CONTRACT_TEST_DB_HOST=$db", '-e', 'CONTRACT_TEST_DB_USER=postgres', '-e', "CONTRACT_TEST_DB_PASSWORD=$pw",
    '-v', "$(Join-Path $wb 'src\contracts\insights_b_integration_test.ts'):/app/src/contracts/insights_b_integration_test.ts:ro", '-v', "$(Join-Path $wb 'src\contracts\insights_b_guards_integration_test.ts'):/app/src/contracts/insights_b_guards_integration_test.ts:ro", $wbTestTag, 'deno', 'test', '--allow-net', '--allow-env', '--allow-read') + $files)
  $clean = ($o -replace '\x1b\[[0-9;]*m', '')
  Save "$tag.log" $clean
  foreach ($l in ($clean -split "`n") | Where-Object { $_ -match '\.\.\. (ok|FAILED|ignored)' }) { Write-Host "    $l" }
  return $clean
}

try {
  Write-Host "== rwr-ins-api-b lab  owner=$Id  net=$net  ($($subnets.run))"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  Write-Host "  OB1 $sha"
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  $att = @($chain | Where-Object { $_[0] -match 'init-attention\.sql' })
  Check ($att.Count -eq 1 -and $att[0][1] -eq '792-init-attention.sql') "the chain mounts init-attention.sql exactly once, as 792-init-attention.sql ($($chain.Count) migrations)"
  $slots = @($chain | ForEach-Object { [int]($_[1].Substring(0, 3)) })
  Check (@($slots | Where-Object { $_ -eq 792 }).Count -eq 1 -and (@($chain | Where-Object { $_[1] -like '480-*' }).Count -ge 1)) 'slot 792 is unique and 480 (ob_workbench) is in the chain before it'
  Save 'chain.txt' (($chain | ForEach-Object { $_[1] }) -join "`n")

  Write-Host '[2] the internal network'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true

  Write-Host '[3] prebuilt images'
  foreach ($t in @($wbTag, $wbTestTag)) { $null = Dk image inspect $t; Check ($script:rc -eq 0) "image $t present"; if ($script:rc -ne 0) { throw "image $t" } }
  $rev = (Dk image inspect $wbTag --format '{{index .Config.Labels "org.opencontainers.image.revision"}}').Trim()
  $gate = (Dk run --rm --network none --entrypoint sh $wbTag -c 'ls /app/.test-gate-*').Trim() + "`n" + (Dk run --rm --network none --entrypoint sh $wbTestTag -c 'ls /app/src/contracts | grep -c insights_b_integration_test').Trim()
  Save 'image.txt' "revision label: $rev`ngate + isolation-test count: $gate"
  Check ($gate -match 'test-gate-passed' -and $gate -match '(?m)^1$') "the runtime image passed its full gate and the test image carries the insights-b test ($($gate -replace "`n", ' '))"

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
  $null = Dk cp (Join-Path $dockerDir 'check-attention.sql') "${db}:/tmp/check-attention.sql"
  $chk = Dk exec $db psql -U postgres -d openbrain -X -A -t -F '|' -v ON_ERROR_STOP=1 -f /tmp/check-attention.sql
  Save 'check-attention-fresh.txt' $chk
  $chkRows = @(($chk -split "`n") | Where-Object { $_ -match '\|' })
  Check ($chkRows.Count -eq 6 -and @($chkRows | Where-Object { $_ -notmatch '\|t$' }).Count -eq 0) "check-attention.sql on the fresh chain: $($chkRows.Count) checks, all t"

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
  $hdr = @('-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', "WORKSPACE_SERVICE_KEYS=agent=$svcKey")
  $faArgs = @('-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', "WORKSPACE_DOOR_KEY=$door", '-e', "WORKSPACE_FORWARD_AUTH_ISSUER=$issuer", '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_ID=$faClient",
      '-e', "WORKSPACE_FORWARD_AUTH_CLIENT_SECRET=$faSecret", '-e', 'WORKSPACE_FORWARD_AUTH_ADMIN_GROUP=research-admins', '-e', 'WORKSPACE_FORWARD_AUTH_SIGN_OUT_URL=http://lab.invalid/sign_out')
  $null = Run-Detached "$P-wb" (@('--network-alias', 'openbrain-workbench') + $common + $hdr + @('-v', "${vault}:/wiki", $wbTag))
  $null = Run-Detached "$P-wbfa" ($common + $faArgs + @('-v', "${vault2}:/wiki", $wbTag))
  Check (Wait-Http "http://$P-wb:8000/health" 90) "$P-wb (identity header + a service key) is up"
  Check (Wait-Http "http://$P-wbfa:8000/health" 90) "$P-wbfa (forward-auth, admin group) is up"

  if (-not $MutantsOnly) {
  Write-Host '[5a] the item''s integration test (W1-W12: two identities, controls, pause, windows, owner filters), one run'
  $c = Run-Tests 'green' "$P-wb" @('src/contracts/insights_b_integration_test.ts') 'integration-W1-W12'
  $s = Sum $c
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[3].Value -eq 0 -and [int]$s.Groups[2].Value -eq 13) "insights_b_integration_test.ts ($($s.Value))"

  Write-Host '[5b] the attention suites are still green (T1-T10 and the probes P1-P9)'
  $c = Run-Tests 'green' "$P-wb" @('src/contracts/attention_integration_test.ts', 'src/contracts/attention_isolation_test.ts') 'attention-suites'
  $s = Sum $c
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[3].Value -eq 0 -and [int]$s.Groups[2].Value -eq 19) "attention suites ($($s.Value))"
  $c = Run-Tests 'green' "$P-wb" @('src/contracts/insights_integration_test.ts') 'insights-a-suite'
  $s = Sum $c
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[3].Value -eq 0 -and [int]$s.Groups[2].Value -eq 16) "rwr-ins-api-a's insights suite still green ($($s.Value))"

  Write-Host '[5a2] the adopted tester cases W14-W21 (third identity, hidden synthesis, foreign topics, toggles, act-as, query identity, all-table writes, marker)'
  $c = Run-Tests 'green' "$P-wb" @('src/contracts/insights_b_guards_integration_test.ts') 'integration-W14-W21'
  $s = Sum $c
  Check ($s.Success -and $s.Groups[1].Value -eq 'ok' -and [int]$s.Groups[3].Value -eq 0 -and [int]$s.Groups[2].Value -eq 8) "insights_b_guards_integration_test.ts ($($s.Value))"

  Write-Host '[5c] logs carry no planted data (the marker insmk..., the test subjects)'
  $wl = (Dk logs "$P-wb") + "`n" + (Dk logs "$P-wbfa")
  Save 'workbench-logs.log' $wl
  $mk = @(([regex]'insbmk[0-9a-z-]*').Matches($wl) | ForEach-Object { $_.Value } | Select-Object -Unique)
  $subs = @(([regex]'insb-[a-g]-[0-9a-f]{10}').Matches($wl) | ForEach-Object { $_.Value } | Select-Object -Unique)
  Check ($mk.Count -eq 0 -and $subs.Count -eq 0) "no planted topic or subject in either workbench log (topics: $($mk.Count), subjects: $($subs.Count); $(($wl -split "`n").Count) lines)"
  $dbl = Dk logs $db
  $mkDb = @(([regex]'insbmk[0-9a-z]+').Matches($dbl) | ForEach-Object { $_.Value } | Select-Object -Unique)
  Save 'db-log-markers.txt' (($mkDb -join "`n") + "`n--- db log lines: $(($dbl -split "`n").Count)")
  Check ($mkDb.Count -eq 0) "no planted topic in the database log ($($mkDb.Count))"
  $scan = Dk exec $db psql -U postgres -d openbrain -X -A -t -c "DO `$`$ DECLARE r record; n int; BEGIN FOR r IN SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' LOOP EXECUTE format('SELECT count(*) FROM public.%I x WHERE x::text ~ %L', r.table_name, 'insbmk') INTO n; IF n > 0 THEN RAISE NOTICE 'HIT %=%', r.table_name, n; END IF; END LOOP; END `$`$"
  Save 'marker-table-scan.txt' $scan
  $hitT = @(([regex]'HIT ([a-z_]+)=').Matches($scan) | ForEach-Object { $_.Groups[1].Value })
  Check (@($hitT | Where-Object { $_ -notin @('claims', 'sources', 'research_private_reports', 'user_flags', 'cleanup_suggestions', 'user_document_listings') }).Count -eq 0) "the marker lives only in the test's own plants (claims, sources, the private report, flags, a proposal, documents) (tables hit: $($hitT -join ', '))"

  Write-Host '[5d] Dredd over the four new insights operations'
  $dreddTag = "rw-dredd:wt-$short"
  $null = Dk image inspect $dreddTag
  if ($script:rc -ne 0) { $o = Lab-Docker 900 @('build', '--label', $label, '-t', $dreddTag, '-f', (Join-Path $Ct 'dredd.Dockerfile'), $Ct); Check ($script:rc -eq 0) "built $dreddTag" }
  $gen = Join-Path $wb 'src\contracts\generated'
  $names = Lab-Docker 300 @('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", $dreddTag, '/spec/openapi.json', "http://$P-wb:8000", '--names')
  $insNames = @(($names -replace '\x1b\[[0-9;]*m', '' -split "`n") | Where-Object { $_ -match '^info: (/workbench/contract/attention/insights/(warming|shifted|inlets|adjacent).*)$' } | ForEach-Object { $Matches[1].Trim() })
  Save 'dredd-insights-names.log' ($insNames -join "`n")
  $onlyArgs = @(); foreach ($n in $insNames) { $onlyArgs += @('--only', $n) }
  $o = Lab-Docker 600 (@('run', '--rm', '--label', $label, '--network', $net, '-v', "${gen}:/spec:ro", '-v', "${Ct}:/ct:ro", $dreddTag,
      '/spec/openapi.json', "http://$P-wb:8000", '--header', "X-Brain-Key: $key", '--hookfiles=/ct/dredd-hooks.js') + $onlyArgs)
  $clean = ($o -replace [regex]::Escape($key), '***') -replace '\x1b\[[0-9;]*m', ''
  Save 'dredd-insights.log' $clean
  $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
  Check ($dm.Success -and $insNames.Count -eq 24 -and $dm.Groups[1].Value -eq '4' -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0') "Dredd over the new insights operations: $($dm.Value) (transactions named: $($insNames.Count))"
  }
  if (-not $NoMutants) {
    Write-Host '[5e] mutation proofs (one source file mounted over a workbench; no build): each must turn the insights suite red'
    $dest = @{ insights = '/app/src/contracts/repo/insights.ts'; attention = '/app/src/contracts/repo/attention.ts'; insightsb = '/app/src/contracts/repo/insights_b.ts'; routes = '/app/src/contracts/routes/insights.ts'; library = '/app/src/contracts/repo/library.ts'; logicb = '/app/src/contracts/logic/insights_b.ts' }
    foreach ($mf in Get-ChildItem $MutDir -Filter 'MB*.ts' | Sort-Object Name) {
      $target = ($mf.BaseName -split '\.')[-1]
      foreach ($cname in @("$P-wbm")) { $null = Dk rm -f -v $cname; $script:made.containers = @($script:made.containers | Where-Object { $_ -ne $cname }) }
      $mount = @('-v', "$($mf.FullName):$($dest[$target]):ro")
      $null = Run-Detached "$P-wbm" ($common + $hdr + $mount + @('-v', "${vault}:/wiki", $wbTag))
      $null = Wait-Http "http://$P-wbm:8000/health" 90
      $c = Run-Tests 'mutant' "$P-wbm" @('src/contracts/insights_b_integration_test.ts', 'src/contracts/insights_b_guards_integration_test.ts') "mutant-$($mf.BaseName)"
      $s = Sum $c
      $failed = @(($c -split "`n") | Where-Object { $_ -match '^(W\d+)[^\n]*\.\.\. FAILED' } | ForEach-Object { ($_ -split ':')[0] })
      Check ($s.Success -and $s.Groups[1].Value -eq 'FAILED' -and [int]$s.Groups[3].Value -ge 1) "MUTANT $($mf.BaseName) is caught: $($s.Value); red cases: $($failed -join ' ')"
    }
  }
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

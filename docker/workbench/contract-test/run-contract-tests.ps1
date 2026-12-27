# run-contract-tests.ps1 - the retrieval contract's disposable test run (research-workbench P0,
# rw-p0-contract).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-contract-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner id>] [-Evidence <dir>]
#
# -Subnet is REQUIRED (rw-p0b-purge-door): exactly a /24, never one from Docker's default pools (a
# pool handed out 192.168.0.0/20 and cut the host off its LAN); refused inside 172.16.0.0/12 and
# 192.168.0.0/16 (harness-subnet.ps1). The run's network gets its lower /25, the smoke script's own
# fetch network its upper /25. -Evidence must be absent or empty; it is written only at the end.
#
# What it does, and ONLY this:
#   1. stages the REAL initdb chain from docker-compose.yml (every mounted init*.sql, intake's
#      220 slot and the contract's 230 slot), in compose order
#   2. creates ONE internal docker network; every container and the network are labelled
#      ai-stack.harness.owner=<Id>
#   3. builds the workbench as openbrain-workbench:wt-<id> (NEVER :local) with
#      --build-arg OB1_SHA=<OB1 HEAD>; the build itself runs the image's test gate
#   4. database A: chain + contract-test/fixtures.sql; runs src/contracts/integration_test.ts
#      inside the :wt image as a NON-superuser member of service_role (the production shape)
#   4b. builds openbrain-research:wt-<id>, runs it on database A with two caller keys, and runs
#      integrations/research-service/origin.e2e.test.ts against it (D17 origin binding)
#   5. database B: a fresh chain + fixtures; starts the :wt workbench and a stub embedder; runs
#      (5a) integrations/kubernetes-deployment/contract-scope.e2e.test.ts - the openbrain-mcp
#      adapter calling the workbench under the cloud door's forced {"share":"cloud"} filter
#      (rw-p0-contract2): every cloud tool, with the arguments the REAL gateway policy forwards
#      (contract-scope-calls.py runs openbrain-gateway/app.py _apply_policy on the host, with
#      -Python), checked for every out-of-scope string - then Dredd (rw-dredd:wt-<id>) against every example in
#      generated/openapi.json
#   6. runs the eleven-router smoke (scripts/checks/smoke-workbench-routers.ps1) against the
#      :wt workbench twice and compares (the script works; the routers answer), then against a
#      workbench built from -BaseSha on the same database: the pre-change capture, which must
#      be identical to the post-change one. Both workbenches answer from the same seeded
#      fixture vault (fixture-vault.ts), so notes-list / notes-folders are populated. Every
#      capture names its disposable container (the smoke script refuses its live target
#      without -Live; attempt 3: the script fetches the verified -Target by its address on a network
#      of its own, from a fetch container of its own - no caller container takes part), every compare runs IN-PROCESS with one array argument and must print
#      its 13 PASS rows, and a deliberately altered pair must FAIL (the compare can fail).
#      Captures land in a directory the run owns; the LIVE-DATA GUARD (size cap, fixture-only
#      uuids, fixture-marked notes and notebooks, the recorded target) must pass before any
#      capture is copied into -Evidence - a capture that fails it is deleted, never kept.
#      THE EVIDENCE GATE (rw-p0b-purge-door, tester finding T2-6; evidence-gate.ps1): every log
#      is written to a staging directory the run owns, and NOTHING - no log, no capture, not the
#      directory - is written under -Evidence until the guard has passed for EVERY capture the
#      run made; then the logs are published through Protect-EvidenceText (a FAIL compare's
#      response excerpts redacted to their fixture ids, non-fixture uuids and host paths
#      replaced). A planted live-shaped excerpt proves it in every run (smoke-planted-red.log).
#      Attempt 2 (the tester's network-namespace bypass and near-misses): the smoke script's
#      disposable-target check is unit-tested here (scripts/checks/smoke-workbench-routers.test.ps1:
#      every refusal shape on synthetic docker JSON, a silent docker endpoint, and a revert check
#      that FAILS when either half of the check is reduced to "return ''"), and refused against
#      REAL docker for a never-started container sharing the workbench's network namespace and
#      one on the host network. Every log, not only the smoke logs, is redacted (names in quotes,
#      uuids in any spelling, docker ids, IPs, host paths; planted-nonsmoke.log proves it); a
#      file over 16 KB, a link or a directory is not published and is named (_dropped.txt;
#      planted-oversized.log proves the cap).
#   7. tears down exactly what it created (containers with -v, so no anonymous volume is
#      left); verifies nothing labelled <Id> is left, no NEW dangling volume exists, and no
#      :local image changed
# It never touches the live stack: no compose up/down, no ai-stack_* / open-brain_* network, no
# host port, no live database, no live container, no rm/rmi of anything it did not create.
# Exit code 0 = every check passed.
param(
  [string]$Id = 'wt-rw-p0-contract',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Evidence = '',
  # The disposable network's subnet (required; see the header).
  [string]$Subnet = '',
  [switch]$KeepImages,
  # The OB1 commit the item branched from: the eleven-router smoke runs against a workbench
  # built from it too, and the two captures must be identical (the pre-change capture).
  # rw-p0b-purge-door branched from 0741b36 (P0 + P2a landed).
  [string]$BaseSha = '0741b36',
  # Re-record src/contracts/schemas/examples.ts from the fixture (then: deno task contract:gen,
  # and run again without the switch). Skips Dredd and the smoke.
  [switch]$RecordExamples,
  # rwr-own-thoughts-search-api round 2: -Prebuilt uses the images $tag and $testTag that already exist (no build, no research image, no base-sha
  # build: so it implies no step 4b and no step 6); -DreddOnly stops after Dredd (skips 4, 4b, 5a, 6); -PrivateViewRef names the git ref that holds
  # slot 480 (rw-owner-private-view) when the compose chain does not mount it yet: 530 needs ob_workbench and owner_private_subject_ok.
  [switch]$Prebuilt,
  [switch]$DreddOnly,
  # rw-ref-title-private: -HsOnly builds, starts database A and runs ONLY [4a3] (the hidden-source files); -MutantFilter keeps the [4a3] mutants whose name matches the -like pattern.
  [switch]$HsOnly,
  [string]$MutantFilter = '*',
  [string]$PrivateViewRef = '',
  # The interpreter that loads openbrain-gateway/app.py (needs httpx and starlette) for step 5a.
  # Default: <checkout>\.venv, then the main checkout's .venv (a worktree has none), then python.
  [string]$Python = ''
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
# rw-mutant-runner-align (N4): a -MutantFilter that matches no [4a3] mutant is refused before any docker call (it used to judge nothing and pass).
. (Join-Path $PSScriptRoot 'mutant-verdict.ps1')
$mfp = Get-MutantFilterProblem $MutantFilter (Join-Path $PSScriptRoot 'hidden-source-mutants.json')
if ($mfp) { Write-Host "REFUSED: $mfp"; exit 2 }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
if (-not (Get-Command Test-HarnessSubnet -ErrorAction SilentlyContinue) -or -not (Get-Command Split-HarnessSubnet -ErrorAction SilentlyContinue)) { Write-Host 'REFUSED: harness-subnet.ps1 did not load (the -Subnet rule is not checked; fail closed)'; exit 2 }
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet          # .run = this run's network, .smoke = the smoke script's fetch network
if ($Evidence -and (Test-Path $Evidence) -and @(Get-ChildItem -Force $Evidence).Count) { Write-Host "REFUSED: -Evidence $Evidence is not empty (the run publishes into an empty or absent directory)"; exit 2 }
$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot                                  # .../workbench/contract-test
$wb = Split-Path -Parent $ct                         # .../OB1/docker/workbench
. (Join-Path $ct 'podcast-archive-mount.ps1')
$dockerDir = Split-Path -Parent $wb                  # .../OB1/docker
$ob1 = Split-Path -Parent $dockerDir                 # .../OB1
$repo = Split-Path -Parent $ob1                      # the ai-stack checkout (for the smoke script)
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
# rw-lab-mask-wbrole: every generated secret is made by New-LabSecret (generated AND registered in one call); the mask covers every writer, scanned at the end.
# (the ob_workbench role passwords come from Use-ObWorkbenchRole, which registers them the same way, and are also read from $script:wbRole[*].pw)
. (Join-Path $PSScriptRoot 'lab-secrets.ps1')
$net = "rwp0-net-$rand"
$dbA = "rwp0-dba-$rand"; $dbB = "rwp0-dbb-$rand"; $wbName = "rwp0-wb-$rand"; $embName = "rwp0-embed-$rand"; $resName = "rwp0-res-$rand"; $extName = "rwp0-ext-$rand"; $fsKey = New-LabSecret 'RESEARCH_FILE_SCORER_KEY' 32 hex
$short = ($Id -replace '^wt-', '')
$tag = "openbrain-workbench:wt-$short"
$testTag = "openbrain-workbench:wt-$short-test"
$dreddTag = "rw-dredd:wt-$short"
$pw = New-LabSecret 'POSTGRES_PASSWORD' 24
$appPw = New-LabSecret 'DB_PASSWORD (ob_app_memory)' 24
$key = New-LabSecret 'WORKBENCH_KEY' 32 hex
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "rwp0-evidence-$rand" }
Add-LabLogDir $Evidence   # the directory the evidence gate publishes the logs to: the end-of-run scan must be able to see a canary there
# The evidence gate (T2-6): logs are staged HERE; -Evidence is not touched until the end.
$evStage = Join-Path $env:TEMP "rwp0-evstage-$rand"
$rawDir = Join-Path $env:TEMP "rwp0-hsmut-raw-$rand"   # the raw copy of a failed [4a3] mutant's output: its OWN folder (not %TEMP% itself), masked, and scanned at the end
New-Item -ItemType Directory -Force $evStage | Out-Null
. (Join-Path $PSScriptRoot 'evidence-gate.ps1')
$stage = Join-Path $env:TEMP "rwp0-initdb-$rand"
$callsDir = Join-Path $env:TEMP "rwp0-calls-$rand"

$script:fail = 0
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
. (Join-Path $PSScriptRoot 'lab-docker.ps1')  # rw-lab-engine-retry
function Dk { $a = [string[]]@($args | ForEach-Object { $_ }); Invoke-LabEngineRetry $a { $o = (& docker @a 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o } }
function Save([string]$name, [string]$text) {
  # into the STAGING directory; Publish-Evidence copies it to -Evidence after the guard (T2-6)
  Write-LabLog $evStage $name $text
}
# a log the evidence gate would drop for its size (16384 bytes) is kept whole: colour codes stripped, split in parts of at most 15000 characters
function SaveParts([string]$name, [string]$text) {
  # mask FIRST, then cut: a secret across the 15000-character cut would survive whole over two part files if each part were masked alone
  $plain = Protect-LabText ([regex]::Replace($text, "$([char]27)\[[0-9;]*m", ''))
  $stem = [System.IO.Path]::GetFileNameWithoutExtension($name)
  $n = 1
  for ($i = 0; $i -lt $plain.Length; $i += 15000) { Save ("{0}.part{1}.log" -f $stem, $n) $plain.Substring($i, [Math]::Min(15000, $plain.Length - $i)); $n++ }
}
# rw-p6a-resolve attempt 2 (tester near-miss 8), kept with rw-p0b's required -Subnet: after the
# network is created its subnet is read back and must be the pinned one, outside 192.168.0.0/16.
function Test-SubnetAllowed([string]$s) {
  if ($s -notmatch '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})/(\d{1,2})$') { return $false }
  $o = @([int]$Matches[1], [int]$Matches[2], [int]$Matches[3], [int]$Matches[4]); $len = [int]$Matches[5]
  if (@($o | Where-Object { $_ -gt 255 }).Count -gt 0) { return $false }
  if ($len -lt 16 -or $len -gt 28) { return $false }
  if ($o[0] -eq 192 -and $o[1] -eq 168) { return $false }
  return $true
}
if ($tag -match ':local$' -or $testTag -match ':local$' -or $dreddTag -match ':local$') { throw 'refusing to build a :local tag' }

Write-Host "== rw-p0-contract test run  owner=$Id  net=$net  evidence=$Evidence"
$null = Dk version --format '{{.Server.Version}}'
if ($script:rc -ne 0) { Write-Host 'docker is not reachable'; exit 2 }
function LocalSnapshot { (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim() -split "`r?`n" | Sort-Object }
$localBefore = LocalSnapshot
function DanglingVolumes { @((Dk volume ls -q --filter dangling=true | Out-String).Trim() -split "`r?`n" | Where-Object { $_ }) }
$volBefore = DanglingVolumes
$made = @{ net = $false; containers = @(); images = @(); smokeDir = $null }

$script:wbRole = @{}
function Start-Db([string]$name) {
  $o = Dk run -d --name $name --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain `
    -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  if ($script:rc -ne 0) { Fail "postgres $name did not start: $o"; return $false }
  $script:made.containers += $name
  for ($i = 0; $i -lt 150; $i++) {
    $logs = Dk logs $name
    if ($logs -match 'PostgreSQL init process complete') { break }
    if ((Dk inspect -f '{{.State.Running}}' $name) -ne 'true') { break }
    Start-Sleep -Seconds 2
  }
  $logs = Dk logs $name
  Save "$name-initdb.log" $logs
  Check ($logs -match 'PostgreSQL init process complete') "$name ran the initdb chain to completion"
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "$name initdb logged no ERROR ($($errs.Count))"
  for ($i = 0; $i -lt 60; $i++) {
    $null = Dk exec $name pg_isready -h 127.0.0.1 -U postgres -d openbrain
    if ($script:rc -eq 0) { break }
    Start-Sleep -Seconds 2
  }
  # The production DB user shape: not a superuser, no BYPASSRLS, a member of service_role.
  $o = Dk exec $name psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $PSScriptRoot 'run-owner-slot.ps1'); Use-RunOwnerSlot $name $dockerDir
  Check ($script:rc -eq 0) "$name has ob_app_memory (non-superuser, service_role member)"
  # the workbench logs in as ob_workbench, as compose does (slot 480; slot 600's inlet_connections_of is executable by it only)
  $db = $name
  . (Join-Path $ct 'ob-workbench-role.ps1')
  $script:wbRole[$name] = Use-ObWorkbenchRole $appPw
  $null = Dk cp (Join-Path $ct 'fixtures.sql') "${name}:/tmp/fixtures.sql"
  # rw-inlet-stamp (slot 470): fixtures.sql is legacy-shaped (an unowned idea thought); the LAB switches 470's guards off
  # around this load only and on again right after (the migration has no escape hatch)
  $null = Dk exec $name psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts DISABLE TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources DISABLE TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $o = Dk exec $name psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures.sql
  Save "$name-fixtures.log" $o
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) "$name fixtures applied"
  $null = Dk exec $name psql -U postgres -d openbrain -X -q -c "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE ALWAYS TRIGGER trg_inlet_stamp_thoughts; ALTER TABLE public.sources ENABLE ALWAYS TRIGGER trg_inlet_stamp_sources; END IF; END `$`$"
  $stampState = "$(Dk exec $name psql -U postgres -d openbrain -X -A -t -c "SELECT CASE WHEN to_regclass('public.inlet_connections') IS NULL THEN 'absent' WHEN (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_inlet_stamp_thoughts', 'trg_inlet_stamp_sources') AND tgenabled = 'A') = 2 THEN 'on' ELSE 'off' END")".Trim()
  Check ($stampState -eq 'on' -or ($stampState -eq 'absent' -and @($chain | Where-Object { $_[1] -eq '470-init-inlet-stamp.sql' }).Count -eq 0)) "rw-inlet-stamp: slot 470's guards are PRESENT and ALWAYS-enabled again after the fixture load ($stampState; absent passes only on a chain without slot 470)"
  return $true
}

# The fixture notes vault (F7): the same files, the same fixed commit date, in each disposable
# workbench container's own /tmp vault. Never a live container (the names are this run's).
function Seed-Vault([string]$name) {
  if ($name -notmatch "^rwp0-wb(base)?-$rand$") { throw "refusing to seed a vault in '$name'" }
  $null = Dk cp (Join-Path $ct 'fixture-vault.ts') "${name}:/tmp/fixture-vault.ts"
  $o = Dk exec $name deno run --allow-read --allow-write --allow-run --allow-env /tmp/fixture-vault.ts /tmp/wiki
  Save "$name-vault.log" $o
  return (($script:rc -eq 0) -and ($o -match 'seeded \d+ files'))
}

# The LIVE-DATA GUARD (attempt 2): a capture is kept only if it provably came from this run's
# disposable database and fixture vault. Returns the violations (none = clean).
$FixtureUuids = Get-FixtureUuids (Get-Content -Raw (Join-Path $ct 'fixtures.sql'))   # + the smoke's unknown-job probe
# Every capture the run makes, @(dir, container): ALL must pass Test-Capture before anything is published.
$script:captures = @()
$MaxCaptureBytes = 16384                                          # the live notebooks-list was 156177
function Get-CaptureBody([string]$file) { return (([System.IO.File]::ReadAllText($file)) -split "`n`n", 2)[1] | ConvertFrom-Json }
function Test-Capture([string]$dir, [string]$container) {
  $bad = @()
  $tgt = Join-Path $dir '_target.txt'
  if (-not (Test-Path $tgt)) { return 'no _target.txt (not written by the guarded smoke script)' }
  $t = [System.IO.File]::ReadAllText($tgt)
  if ($t -notmatch "(?m)^container: $([regex]::Escape($container))\s*$") { $bad += "target is not $container`: $t" }
  if ($t -notmatch '(?m)^live: False\s*$') { $bad += 'the capture says live' }
  foreach ($f in Get-ChildItem -File $dir) {
    if ($f.Length -gt $MaxCaptureBytes) { $bad += "$($f.Name) is $($f.Length) bytes (cap $MaxCaptureBytes)" }
    $txt = [System.IO.File]::ReadAllText($f.FullName)
    foreach ($m in [regex]::Matches($txt, '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}')) {
      if (-not $FixtureUuids.ContainsKey($m.Value.ToLower())) { $bad += "$($f.Name) carries a non-fixture uuid $($m.Value)" }
    }
  }
  try {
    $nl = Get-CaptureBody (Join-Path $dir 'notes-list.txt')
    $notes = @(@($nl.user) + @($nl.ai) | Where-Object { $_ })
    if ($notes.Count -lt 1) { $bad += 'notes-list is empty (the fixture vault was not seeded)' }
    foreach ($n in $notes) { if ($n -notmatch 'rwp0-fixture') { $bad += "notes-list carries a non-fixture note '$n'" } }
    $allowed = @('', 'notebooks', 'notebooks/fixture-notebook', 'notebooks/fixture-notebook/rwp0-fixture-drafts', 'rwp0-fixture-empty', 'rwp0-fixture-ideas')
    $folders = @((Get-CaptureBody (Join-Path $dir 'notes-folders.txt')).folders)
    if ($folders.Count -lt 2) { $bad += 'notes-folders lists only the root (the fixture vault was not seeded)' }
    foreach ($d in $folders) { if ($allowed -cnotcontains $d) { $bad += "notes-folders carries a non-fixture folder '$d'" } }
    foreach ($nb in @((Get-CaptureBody (Join-Path $dir 'notebooks-list.txt')).notebooks)) {
      if ($nb.name -cne 'Fixture notebook') { $bad += "notebooks-list carries a non-fixture notebook '$($nb.name)'" }
    }
  } catch { $bad += "a listing capture is missing or unreadable: $_" }
  return $bad
}

try {
  # ---------------------------------------------------------------- 1. the initdb chain
  Write-Host '[1] the initdb chain, derived from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  $has480 = @($chain | Where-Object { $_[1] -eq '480-init-owner-private-view.sql' }).Count -eq 1
  if (-not $has480 -and $PrivateViewRef) {
    $t480 = (& git -C $ob1 show "${PrivateViewRef}:docker/init-owner-private-view.sql" 2>$null) -join "`n"
    if ($t480) { [System.IO.File]::WriteAllText((Join-Path $stage '480-init-owner-private-view.sql'), $t480, (New-Object System.Text.UTF8Encoding $false)); $has480 = $true }
  }
  Check ($chain.Count -ge 30) "staged $($chain.Count) migrations"
  Check (@($chain | Where-Object { $_[1] -eq '230-init-research-contract.sql' }).Count -eq 1) 'the chain mounts 230-init-research-contract.sql'
  Check ($compose -match [regex]::Escape('image: ' + $PgImage)) "compose pins openbrain-db to $PgImage"
  $null = Dk image inspect $PgImage
  if ($script:rc -ne 0) { Fail "$PgImage is not on the host (pull it, or pass -PgImage)"; throw 'pg image' }

  # ---------------------------------------------------------------- 2. network
  Write-Host '[2] disposable internal network'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net created (internal, labelled, subnet $($subnets.run); the smoke's fetch network gets $($subnets.smoke))"
  if ($script:rc -ne 0) { throw 'network' }
  $made.net = $true
  $got = (Dk network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' $net).Trim()
  Check (($got -eq $subnets.run) -and (Test-SubnetAllowed $got)) "the network's subnet is the pinned one, outside 192.168.0.0/16 ($got)"

  # ---------------------------------------------------------------- 3. the :wt image
  if ($Prebuilt) {
    Write-Host "[3] -Prebuilt: $tag and $testTag must exist (built once, by the caller)"
    $null = Dk image inspect $tag
    $r1 = $script:rc
    $null = Dk image inspect $testTag
    Check (($r1 -eq 0) -and ($script:rc -eq 0)) "the prebuilt images $tag and $testTag exist (nothing is built or removed by this run)"
    if (($r1 -ne 0) -or ($script:rc -ne 0)) { throw 'prebuilt images missing' }
    $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  } else {
  Write-Host "[3] build $tag (the build runs the image test gate)"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  $o = Dk build --build-arg "OB1_SHA=$sha" --label $label -t $tag $wb
  Save 'build.log' $o
  Check ($script:rc -eq 0) "image $tag built at OB1 $($sha.Substring(0, 7)) (test gate passed)"
  if ($script:rc -ne 0) { throw 'build' }
  $made.images += $tag
  $labels = (Dk image inspect --format '{{json .Config.Labels}}' $tag) | ConvertFrom-Json
  $lbl = [string]$labels.'org.opencontainers.image.revision'
  Check ($lbl -eq $sha) "label org.opencontainers.image.revision = $lbl"
  # rw-p6a-followups: the runtime image ships no *_test.ts (and no test oracle); the tests run in the
  # image's TEST stage, the one the build gate ran (a cache hit of the build above).
  $o = Dk build --build-arg "OB1_SHA=$sha" --label $label --target test -t $testTag $wb
  Save 'build-test-stage.log' $o
  Check ($script:rc -eq 0) "test stage $testTag built at OB1 $($sha.Substring(0, 7))"
  if ($script:rc -ne 0) { throw 'build test stage' }
  $made.images += $testTag

  }

  # ---------------------------------------------------------------- 4. integration tests
  if (-not $DreddOnly) {
  Write-Host '[4] database A: src/contracts/integration_test.ts as ob_workbench (the workbench login), src/contracts/library_integration_test.ts as ob_app_memory'
  if (-not (Start-Db $dbA)) { throw 'db A' }
  if (-not $HsOnly) {
  # Each file runs as the role that does its work in production. integration_test.ts drives the workbench's routes, and
  # contracts/repo/system.ts writes a setting through admin_setting_write, which slot 730 grants to ob_workbench only (the role Start-Db
  # set up through ob-workbench-role.ps1). library_integration_test.ts also files a private report's claim (private_report_claim_file /
  # _edge), a writer of the research service that slot 570's guard allows only to ob_app_memory (or a superuser): as ob_workbench it
  # fails "private report claims: not for this caller". Neither file asserts anything about the role.
  # rwr-podcast-audio-api: the fixture podcast archive, READ-ONLY as in production, under the test's mounts root (integration_test.ts's audio tests)
  $o = Dk run --rm --label $label --network $net -e "CONTRACT_TEST_DB_HOST=$dbA" -e "CONTRACT_TEST_DB_USER=$($script:wbRole[$dbA].role)" `
    @(Get-PodcastArchiveMountArgs $ct) `
    -e "CONTRACT_TEST_DB_PASSWORD=$($script:wbRole[$dbA].pw)" $testTag deno test --allow-net --allow-env --allow-read src/contracts/integration_test.ts
  Save 'integration-test.log' $o
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match(($o -replace '\x1b\[[0-9;]*m', ''))
  Check (($script:rc -eq 0) -and $sum.Success -and $sum.Groups[3].Value -eq '0') "integration tests (as $($script:wbRole[$dbA].role)): $($sum.Value)"
  $o = Dk run --rm --label $label --network $net -e "CONTRACT_TEST_DB_HOST=$dbA" -e CONTRACT_TEST_DB_USER=ob_app_memory `
    -e "CONTRACT_TEST_DB_PASSWORD=$appPw" $testTag deno test --allow-net --allow-env --allow-read src/contracts/library_integration_test.ts
  Save 'library-integration-test.log' $o
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match(($o -replace '\x1b\[[0-9;]*m', ''))
  Check (($script:rc -eq 0) -and $sum.Success -and $sum.Groups[3].Value -eq '0') "library integration tests (as ob_app_memory): $($sum.Value)"

  # rwr-source-reader-api (slot 520): the source reader's integration test over database A - the workbench side as
  # ob_workbench (the lab role Start-Db set up: $script:wbRole), the planting (the owner-private stores no app role can read) as the superuser; then the migration's
  # round trip: revert drops exactly the two owner read functions and leaves every other function, ACL and column as it
  # was, and forward again puts back the same definitions and grants.
  Write-Host '[4a2] rwr-source-reader-api: the reader integration test + the slot 520 forward/revert round trip (database A)'
  $snapSql = Join-Path $env:TEMP "rwp0-sr-$rand-snap.sql"
  [System.IO.File]::WriteAllText($snapSql, "SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (SELECT p.oid::regprocedure::text || coalesce(p.proacl::text, '') || md5(pg_get_functiondef(p.oid)) AS x FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.proname NOT LIKE 'inlet_private_reader_%' UNION ALL SELECT table_name || '.' || column_name || ':' || data_type FROM information_schema.columns WHERE table_schema = 'public') q;`n", (New-Object System.Text.UTF8Encoding $false))
  $readerSql = Join-Path $env:TEMP "rwp0-sr-$rand-reader.sql"
  [System.IO.File]::WriteAllText($readerSql, "SELECT count(*) || ' ' || coalesce(md5(string_agg(p.oid::regprocedure::text || coalesce(p.proacl::text, '') || md5(pg_get_functiondef(p.oid)), '|' ORDER BY p.proname)), 'none') FROM pg_proc p WHERE p.proname LIKE 'inlet_private_reader_%';`n", (New-Object System.Text.UTF8Encoding $false))
  $null = Dk cp $snapSql "${dbA}:/tmp/sr-snap.sql"; $null = Dk cp $readerSql "${dbA}:/tmp/sr-reader.sql"
  $null = Dk cp (Join-Path $dockerDir 'init-source-reader.sql') "${dbA}:/tmp/sr-fwd.sql"
  $null = Dk cp (Join-Path $dockerDir 'revert-source-reader.sql') "${dbA}:/tmp/sr-rev.sql"
  # Start-Db already re-ran 480 after ob_app_memory existed and set the ob_workbench password ($script:wbRole[$dbA]); do not
  # re-run 480 or reset the password here (a second ALTER ROLE ... PASSWORD would invalidate that pw for any later dbA use).
  # 520 is re-run below (idempotent) so its own grants are in place, then the reader's tests run AS ob_workbench.
  $null = Dk cp (Join-Path $dockerDir 'check-source-reader.sql') "${dbA}:/tmp/sr-check.sql"
  $null = Dk exec $dbA psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/sr-fwd.sql
  $chk = (Dk exec $dbA psql -X -A -t -q -U postgres -d openbrain -f /tmp/sr-check.sql).Trim()
  Save 'source-reader-check.log' $chk
  Check ($chk -match 'check: OK') "check-source-reader.sql: ob_workbench alone executes the two reader functions ($(($chk -split "`n")[-1]))"
  $o = Dk run --rm --label $label --network $net -e "CONTRACT_TEST_DB_HOST=$dbA" -e "CONTRACT_TEST_DB_USER=$($script:wbRole[$dbA].role)" `
    -e "CONTRACT_TEST_DB_PASSWORD=$($script:wbRole[$dbA].pw)" -e SR_ADMIN_USER=postgres -e "SR_ADMIN_PASSWORD=$pw" `
    $testTag deno test --allow-net --allow-env --allow-read src/contracts/source_reader_integration_test.ts
  Save 'source-reader-integration.log' $o
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match(($o -replace '\x1b\[[0-9;]*m', ''))
  Check (($script:rc -eq 0) -and $sum.Success -and $sum.Groups[3].Value -eq '0' -and [int]$sum.Groups[2].Value -ge 7) "source reader integration tests: $($sum.Value)"
  $psql = @('exec', $dbA, 'psql', '-U', 'postgres', '-d', 'openbrain', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1')
  $before = (Dk @psql -f /tmp/sr-snap.sql).Trim(); $readerBefore = (Dk @psql -f /tmp/sr-reader.sql).Trim()
  $o = Dk @psql -f /tmp/sr-rev.sql; Save 'source-reader-revert.log' $o; $rcRev = $script:rc
  $afterRev = (Dk @psql -f /tmp/sr-snap.sql).Trim(); $readerRev = (Dk @psql -f /tmp/sr-reader.sql).Trim()
  $chkRev = (Dk @psql -f /tmp/sr-check.sql).Trim()
  Check ($chkRev -match 'check: FAIL' -and $chkRev -match 'reader function MISSING') 'check-source-reader.sql reports both functions MISSING after the revert (it can fail)'
  Check (($rcRev -eq 0) -and $readerRev -match '^0 ' -and $afterRev -eq $before) "slot 520 revert drops exactly the two reader functions (functions left: $readerRev; every other function, ACL and column unchanged: $($afterRev -eq $before))"
  $o = Dk @psql -f /tmp/sr-fwd.sql; Save 'source-reader-forward.log' $o; $rcFwd = $script:rc
  $afterFwd = (Dk @psql -f /tmp/sr-snap.sql).Trim(); $readerFwd = (Dk @psql -f /tmp/sr-reader.sql).Trim()
  Check (($rcFwd -eq 0) -and $readerFwd -eq $readerBefore -and $afterFwd -eq $before) "slot 520 forward again restores the same two functions and grants (before: $readerBefore; after: $readerFwd) and changes nothing else"
  $o = Dk @psql -f /tmp/sr-fwd.sql; $readerTwice = (Dk @psql -f /tmp/sr-reader.sql).Trim()
  Check (($script:rc -eq 0) -and $readerTwice -eq $readerBefore) 'slot 520 forward is re-runnable (a second run changes nothing)'
  # The triage listing's SQL (openbrain-mcp suggestion-list.ts) over database A (rw-p0b-purge-door,
  # T2-3): one active and one suppressed source; the :wt image's cached deps, offline.
  $k8sDir = Join-Path $ob1 'integrations\kubernetes-deployment'
  $o = Dk run --rm --label $label --network $net -v "${k8sDir}:/k8s:ro" -e "D5_TEST_DB_HOST=$dbA" -e "D5_TEST_DB_PASSWORD=$pw" `
    $testTag deno test --config /app/deno.json --no-lock --cached-only --allow-read --allow-env --allow-net /k8s/d5-consumers.test.ts
  Save 'd5-consumers.log' $o
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match(($o -replace '\x1b\[[0-9;]*m', ''))
  Check (($script:rc -eq 0) -and $sum.Success -and $sum.Groups[2].Value -eq '2' -and $sum.Groups[3].Value -eq '0') "triage listing SQL over database A (d5-consumers.test.ts): $($sum.Value)"

  # rw-claim-read: one claim by its id (contract/claims/{id}) over database A - the workbench side as ob_workbench, the planting as
  # the superuser - then the mutants (claim-read-mutants.json), each a patched copy of src/ that the same test must FAIL on.
  Write-Host '[4a4] rw-claim-read: the claim read integration test + its mutants (database A)'
  $crEnv = @('-e', "CONTRACT_TEST_DB_HOST=$dbA", '-e', "CONTRACT_TEST_DB_USER=$($script:wbRole[$dbA].role)", '-e', "CONTRACT_TEST_DB_PASSWORD=$($script:wbRole[$dbA].pw)",
    '-e', 'CR_ADMIN_USER=postgres', '-e', "CR_ADMIN_PASSWORD=$pw")
  $o = Dk run --rm --label $label --network $net @crEnv $testTag deno test --allow-net --allow-env --allow-read src/contracts/claim_read_integration_test.ts
  Save 'claim-read-integration.log' $o
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match(($o -replace '\x1b\[[0-9;]*m', ''))
  $crGreen = ($script:rc -eq 0) -and $sum.Success -and $sum.Groups[3].Value -eq '0' -and [int]$sum.Groups[2].Value -ge 12
  Check $crGreen "claim read integration tests: $($sum.Value)"
  $crMutants = if ($crGreen) { Get-Content -Raw (Join-Path $ct 'claim-read-mutants.json') | ConvertFrom-Json } else { @() }
  $crLog = @()
  foreach ($m in $crMutants) {
    $mdir = Join-Path $env:TEMP "rwp0-crmut-$rand"
    if (Test-Path $mdir) { Remove-Item -Recurse -Force $mdir }
    Copy-Item -Recurse -Force (Join-Path $wb 'src') $mdir
    $applied = $true
    foreach ($e in $m.edits) {
      $f = Join-Path $mdir ($e.file -replace '/', '\')
      $txt = [System.IO.File]::ReadAllText($f) -replace "`r`n", "`n"
      if (-not $txt.Contains($e.find)) { $applied = $false; break }
      [System.IO.File]::WriteAllText($f, $txt.Replace($e.find, $e.replace), (New-Object System.Text.UTF8Encoding $false))
    }
    if (-not $applied) { Fail "$($m.name): the mutation did not apply (the text it replaces is gone)"; continue }
    $o = Dk run --rm --label $label --network $net @crEnv -v "${mdir}:/app/src:ro" $testTag deno test --no-check --allow-net --allow-env --allow-read src/contracts/claim_read_integration_test.ts
    $vd = Get-MutantVerdict $script:rc $o
    $crLog += "$($m.name) => $($vd.Kind); killed by: $($vd.Failed -join ' | ')"
    Check ($vd.Kind -eq 'killed') "mutant $($vd.Kind) - $($m.name) ($($vd.Failed.Count) test(s) red)"
    Remove-Item -Recurse -Force $mdir
  }
  Save 'claim-read-mutants.log' ($crLog -join "`n")

  }   # (end of -not HsOnly: [4], [4a], [4a2])

  # ---------------------------------------------------------------- 4a3. rw-hidden-source-reads
  # Operator decision 2026-11-30: a hidden (suppressed / cut loose) or erased source is state + reason only to anyone who is not
  # an admin, on every route. The unit test (hidden_test.ts) and the two-identity integration test over database A, run as
  # ob_workbench (the workbench's own role; DB_* name it for the legacy /workbench/sources router's pool), then the MUTANTS:
  # each one (hidden-source-mutants.json) is a patched copy of src/ mounted over the image's, and the same tests must FAIL.
  Write-Host '[4a3] rw-hidden-source-reads: the hidden-source read tests + the mutants (database A, as ob_workbench)'
  $hsEnv = @('-e', "CONTRACT_TEST_DB_HOST=$dbA", '-e', "CONTRACT_TEST_DB_USER=$($script:wbRole[$dbA].role)", '-e', "CONTRACT_TEST_DB_PASSWORD=$($script:wbRole[$dbA].pw)",
    '-e', 'HS_ADMIN_USER=postgres', '-e', "HS_ADMIN_PASSWORD=$pw", '-e', "DB_HOST=$dbA", '-e', "DB_USER=$($script:wbRole[$dbA].role)", '-e', "DB_PASSWORD=$($script:wbRole[$dbA].pw)", '-e', 'WIKI_GIT_DIR=/tmp/hs-wiki')
  $hsFiles = @('src/contracts/hidden_test.ts', 'src/contracts/hidden_source_reads_integration_test.ts', 'src/contracts/ref_title_private_integration_test.ts', 'src/routes/documents_ref_title_private_test.ts')   # (rw-ref-title-private: the cached title of a source that left public.sources; mutants RT-M1/RT-M2 in hidden-source-mutants.json)
  $o = Dk run --rm --label $label --network $net @hsEnv $testTag deno test --allow-net --allow-env --allow-read --allow-write --allow-run @hsFiles
  SaveParts 'hidden-source-reads.log' $o
  $hsClean = ($o -replace '\x1b\[[0-9;]*m', '')
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match($hsClean)
  Check (($script:rc -eq 0) -and $sum.Success -and $sum.Groups[3].Value -eq '0' -and [int]$sum.Groups[2].Value -ge 30) "hidden-source read tests (unit + two identities, an admin, an impersonating admin, the mcp lane, a service, anonymous): $($sum.Value)"
  $hsGreen = ($script:rc -eq 0) -and $sum.Success -and $sum.Groups[3].Value -eq '0'
  if (-not $hsGreen) { Fail 'the hidden-source tests are not green on the tree, so no mutant can be judged (a red baseline kills every mutant)' }
  $mutants = if ($hsGreen) { (Get-Content -Raw (Join-Path $ct 'hidden-source-mutants.json') | ConvertFrom-Json) | Where-Object { $_.name -like $MutantFilter } } else { @() }
  $mutLog = @()
  foreach ($m in $mutants) {
    $mdir = Join-Path $env:TEMP "rwp0-hsmut-$rand"
    if (Test-Path $mdir) { Remove-Item -Recurse -Force $mdir }
    Copy-Item -Recurse -Force (Join-Path $wb 'src') $mdir
    $applied = $true
    foreach ($e in $m.edits) {
      $f = Join-Path $mdir ($e.file -replace '/', '\')
      $txt = [System.IO.File]::ReadAllText($f)
      $txt = $txt -replace "`r`n", "`n"
      if (-not $txt.Contains($e.find)) { $applied = $false; break }
      [System.IO.File]::WriteAllText($f, $txt.Replace($e.find, $e.replace), (New-Object System.Text.UTF8Encoding $false))
    }
    if (-not $applied) { Fail "$($m.name): the mutation did not apply (the text it replaces is gone)"; continue }
    $o = Dk run --rm --label $label --network $net @hsEnv -v "${mdir}:/app/src:ro" $testTag deno test --no-check --allow-net --allow-env --allow-read --allow-write --allow-run @hsFiles
    $rcM = $script:rc
    $vd = Get-MutantVerdict $rcM $o
    $mutLog += "$($m.name) => exit $rcM; $($vd.Kind); killed by: $($vd.Failed -join ' | ')"
    if ($vd.Kind -eq 'killed') {
      Pass "mutant killed - $($m.name) ($($vd.Failed.Count) test(s) went red)"
    } else {
      # landing fix round 1 (rw-ref-title-private): an exit with no failing test is the RUN breaking, not the mutant being caught. Say so,
      # keep the raw output (evidence + a temp file whose path is printed) and fail the run; a survivor fails it too.
      $label2 = if ($vd.Kind -eq 'error') { 'MUTANT ERROR' } else { 'MUTANT SURVIVED' }
      Fail "${label2}: $($m.name) (exit $rcM, $($vd.Failed.Count) failing test(s))"
      $rawPath = Join-Path $rawDir "mutant-$($mutLog.Count).log"
      New-Item -ItemType Directory -Force $rawDir | Out-Null
      Write-LabLog $rawDir (Split-Path -Leaf $rawPath) $vd.Clean   # masked like every log; $rawDir is scanned at the end
      SaveParts ("hidden-source-mutant-{0}-{1}.log" -f $vd.Kind, $mutLog.Count) $vd.Clean
      Write-Host "  raw output kept: $rawPath (and in the evidence as hidden-source-mutant-$($vd.Kind)-$($mutLog.Count).part*.log); the last 30 lines:"
      (($vd.Clean -split "`n") | Select-Object -Last 30) | ForEach-Object { Write-Host "    | $(Protect-LabText $_)" }
    }
    Remove-Item -Recurse -Force $mdir
  }
  Save 'hidden-source-mutants.log' ($mutLog -join "`n")

  if (-not $HsOnly) {
  # ---------------------------------------------------------------- 4b. origin binding e2e
  Write-Host '[4b] research-service origin binding end to end (the :wt research image on database A)'
  $rsTag = "openbrain-research:wt-$short"
  $rsName = "rwp0-rs-$rand"
  $o = Dk build --build-arg "OB1_SHA=$sha" --label $label -t $rsTag (Join-Path $ob1 'integrations\research-service')
  Save 'research-build.log' $o
  Check ($script:rc -eq 0) "image $rsTag built"
  if ($script:rc -eq 0) { $made.images += $rsTag }
  $kOwui = New-LabSecret 'RESEARCH_E2E_OWUI_KEY' 32 hex
  $kAo = New-LabSecret 'RESEARCH_E2E_AO_KEY' 32 hex
  $o = Dk run -d --name $rsName --label $label --network $net -e "DB_HOST=$dbA" -e DB_USER=ob_app_memory `
    -e "DB_PASSWORD=$appPw" -e "MCP_ACCESS_KEY=$key" -e "RESEARCH_CALLERS=owui-tool=owui:$kOwui;agent-org=mattermost:$kAo" `
    -e CHAT_API_BASE=http://unreachable.invalid/v1 -e EMBEDDING_API_BASE=http://unreachable.invalid/v1 `
    -e CURATOR_URL=http://unreachable.invalid -e SEARCH_API_BASE=http://unreachable.invalid $rsTag
  Check ($script:rc -eq 0) "research service $rsName started"
  if ($script:rc -eq 0) { $made.containers += $rsName }
  $up = $false
  for ($i = 0; $i -lt 45; $i++) {
    $null = Dk exec $rsName deno eval "const r=await fetch('http://localhost:8000/health');Deno.exit(r.status<500?0:1)"
    if ($script:rc -eq 0) { $up = $true; break }
    Start-Sleep -Seconds 2
  }
  Check $up 'research service /health answers'
  $o = Dk run --rm --label $label --network $net -v "$(Join-Path $ob1 'integrations\research-service'):/rs:ro" `
    -e "RESEARCH_E2E_URL=http://${rsName}:8000" -e "RESEARCH_E2E_OWUI_KEY=$kOwui" -e "RESEARCH_E2E_AO_KEY=$kAo" `
    -e "RESEARCH_E2E_SHARED_KEY=$key" -e "RESEARCH_E2E_DB_HOST=$dbA" -e "RESEARCH_E2E_DB_PASSWORD=$pw" `
    $testTag deno test --no-lock --allow-net --allow-env --allow-read /rs/origin.e2e.test.ts
  Save 'origin-e2e.log' $o
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match(($o -replace '\x1b\[[0-9;]*m', ''))
  Check (($script:rc -eq 0) -and $sum.Success -and $sum.Groups[3].Value -eq '0') "origin binding e2e: $($sum.Value)"
  $rsLogs = Dk logs $rsName   # masked by Save (every registered secret)
  Save 'research-service.log' $rsLogs
  $mm = @(($rsLogs -split "`n") | Where-Object { $_ -match 'origin mismatch: caller=agent-org claimed=agent recorded=mattermost' })
  Check ($mm.Count -eq 1) "the agent-org mismatch is logged ONCE with the caller named, though sent 3 times ($($mm.Count))"
  $null = Dk rm -f -v $rsName
  }   # (end of -not HsOnly: [4b])

  }

  if (-not $HsOnly) {
  # ---------------------------------------------------------------- 5. Dredd
  Write-Host '[5] database B + the :wt workbench + Dredd over every example'
  if (-not (Start-Db $dbB)) { throw 'db B' }
  $o = Dk run -d --name $embName --label $label --network $net -v "${ct}:/ct:ro" $tag deno run --allow-net /ct/stub-embed.ts
  if ($script:rc -eq 0) { $made.containers += $embName }
  # rw-import-file-score: the rescore Dredd transaction seeds a FILE for Everyone and waits for it to be kept as Only me, which needs an
  # extractor and a file scorer: the same stubs the import-batch lab uses (the stub scorer answers the file-score door only for this key;
  # the D15 scorer address is NOT set, so no other transaction changes)
  $o = Dk run -d --name $extName --label $label --network $net -v "${ct}:/ct:ro" $tag deno run --allow-net /ct/stub-extract.ts
  if ($script:rc -eq 0) { $made.containers += $extName }
  $o = Dk run -d --name $resName --label $label --network $net -v "${ct}:/ct:ro" -e "DB_HOST=$dbB" -e "DB_PASSWORD=$($script:wbRole[$dbB].pw)" -e "STUB_CALLERS=workspace=workspace:$fsKey" $tag deno run --allow-net --allow-env --allow-read --config /app/deno.json /ct/stub-research.ts
  if ($script:rc -eq 0) { $made.containers += $resName }
  $o = Dk run -d --name $wbName --label $label --network $net -e PORT=8000 -e "WORKBENCH_KEY=$key" `
    -e "DB_HOST=$dbB" -e "DB_USER=$($script:wbRole[$dbB].role)" -e "DB_PASSWORD=$($script:wbRole[$dbB].pw)" -e OPEN_BRAIN_URL=http://unreachable.invalid `
    -e "EMBEDDING_API_BASE=http://${embName}:8080/v1" -e WIKI_GIT_DIR=/tmp/wiki -e WIKI_ASSETS_DIR=/tmp/wiki/assets `
    -e CONTRACT_MOUNTS_ROOT=/mounts -e WORKSPACE_IDENTITY_HEADER=X-Test-Sub -v "$(Join-Path $ob1 'recipes'):/recipes:ro" `
    -e "EXTRACT_URL=http://${extName}:8000" -e "RESEARCH_FILE_SCORER_URL=http://${resName}:8000" -e "RESEARCH_FILE_SCORER_KEY=$fsKey" `
    -v "$(Join-Path $ct 'podcast-archive'):/mounts/podcast-archive:ro" $tag
  Check ($script:rc -eq 0) "workbench $wbName started"
  if ($script:rc -eq 0) { $made.containers += $wbName }
  $up = $false
  for ($i = 0; $i -lt 60; $i++) {
    $null = Dk exec $wbName deno eval "const r=await fetch('http://localhost:8000/health');Deno.exit(r.ok?0:1)"
    if ($script:rc -eq 0) { $up = $true; break }
    Start-Sleep -Seconds 2
  }
  Check $up 'workbench /health answers'
  Check (Seed-Vault $wbName) "fixture vault seeded in $wbName"
  # rwr-podcast-audio-api: the archive mount is read-only to the workbench (as compose mounts it): a write fails
  $o = Dk exec $wbName sh -c '(echo x > /mounts/podcast-archive/renders/fixture/write-probe) 2>&1; echo rc=$?'
  Check ((($o -join ' ') -match 'rc=[1-9]') -and (($o -join ' ') -match 'Read-only')) "the podcast archive mount refuses a write: $(($o -join ' ').Trim())"
  # the workbench's start-up reconcile removed the fixture document listings (their files were not there yet):
  # re-list them now the files are (fixtures-documents.sql; the owner of both is the default identity Dredd uses)
  $null = Dk cp (Join-Path $ct 'fixtures-documents.sql') "${dbB}:/tmp/fixtures-documents.sql"
  $o = Dk exec $dbB psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures-documents.sql
  Save "$dbB-fixtures-documents.log" $o
  Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) "fixture document listings re-listed on $dbB"
  $doc = Dk exec $wbName deno eval "const r=await fetch('http://localhost:8000/openapi.json');console.log(r.status)"
  Check ($doc.Trim() -eq '200') 'GET /openapi.json is served (bare path, internal)'
  if ($RecordExamples) {
    $o = Dk run --rm --label $label --network $net -v "${wb}:/w" $tag deno run --allow-net `
      --allow-write=/w/src/contracts/schemas/examples.ts /w/contract-test/record-examples.ts "http://${wbName}:8000" $key `
      /w/src/contracts/schemas/examples.ts
    Save 'record-examples.log' $o
    Check ($script:rc -eq 0) "examples recorded: $o"
    Write-Host '  next: deno task contract:gen, then run again without -RecordExamples'
    throw 'recorded'
  }
  if (-not $DreddOnly) {
  # 5a. the cloud door's forced filter through the adapter (rw-p0-contract2). FIRST the REAL
  # gateway policy (openbrain-gateway/app.py, loaded by contract-scope-calls.py; no server, no
  # network) polices every cloud tool x its argument sets x eight metadata_filter shapes and
  # writes what it would forward; THEN the openbrain-mcp adapter
  # (integrations/kubernetes-deployment/contract-tools.ts, mounted read-only) sends each forwarded
  # call to this :wt workbench, and no answer may carry an out-of-scope string (the test also
  # keeps attempt 1's dependence/tombstone test). Runs in the :wt image with ITS import map
  # (cached deps, offline); the test seeds its own run-unique rows on database B and removes them
  # before Dredd.
  Write-Host '[5a] every cloud-door contract tool through the gateway policy and the adapter under the forced cloud filter'
  $k8s = Join-Path $ob1 'integrations\kubernetes-deployment'
  $py = $Python
  if (-not $py) {
    $common = (& git -C $repo rev-parse --path-format=absolute --git-common-dir 2>$null)
    $cands = @((Join-Path $repo '.venv\Scripts\python.exe'))
    if ($common) { $cands += (Join-Path (Split-Path -Parent ($common.Trim())) '.venv\Scripts\python.exe') }
    $py = @($cands | Where-Object { Test-Path $_ }) | Select-Object -First 1
    if (-not $py) { $py = 'python' }
  }
  New-Item -ItemType Directory -Force $callsDir | Out-Null
  $o = (& $py (Join-Path $k8s 'contract-scope-calls.py') (Join-Path $repo 'openbrain-gateway\app.py') `
      (Join-Path $k8s 'contract-tools.json') $callsDir 2>&1 | ForEach-Object { "$_" }) -join "`n"
  $pyRc = $LASTEXITCODE
  Save 'contract-scope-calls.log' $o
  Check (($pyRc -eq 0) -and (Test-Path (Join-Path $callsDir 'calls.json'))) "gateway policy over the cloud tools ($py): $(($o -split "`n")[0])"
  $o = Dk run --rm --label $label --network $net -v "${k8s}:/k8s:ro" -v "${callsDir}:/calls:ro" `
    -e "CONTRACT_SCOPE_E2E_URL=http://${wbName}:8000" -e "CONTRACT_SCOPE_E2E_KEY=$key" `
    -e "CONTRACT_SCOPE_E2E_DB_HOST=$dbB" -e "CONTRACT_SCOPE_E2E_DB_PASSWORD=$pw" -e CONTRACT_SCOPE_E2E_CALLS=/calls/calls.json `
    $testTag deno test --config /app/deno.json --no-lock --cached-only --allow-net --allow-env --allow-read /k8s/contract-scope.e2e.test.ts
  Save 'contract-scope-e2e.log' $o
  $sum = ([regex]'(ok|FAILED) \| (\d+) passed( \(\d+ steps?\))? \| (\d+) failed').Match(($o -replace '\x1b\[[0-9;]*m', ''))
  $line = @(($o -split "`n") | Where-Object { $_ -match 'SUMMARY calls=' }) | Select-Object -First 1
  Check ($line -match 'leaking_calls=0 ') "cloud scoping probe: $(([string]$line).Trim() -replace ' control_hits_by_tool=.*$', '')"
  Check (($script:rc -eq 0) -and $sum.Success -and $sum.Groups[2].Value -eq '3' -and $sum.Groups[4].Value -eq '0') "cloud scoping e2e (3 tests; rw-p3b-trust2 adds the verdict case): $($sum.Value)"

  }

  $null = Dk image inspect $dreddTag
  if ($script:rc -ne 0) {
    $o = Dk build --label $label -t $dreddTag -f (Join-Path $ct 'dredd.Dockerfile') $ct
    Save 'dredd-build.log' $o
    Check ($script:rc -eq 0) "built $dreddTag"
    $made.images += $dreddTag
  }
  $gen = Join-Path $wb 'src\contracts\generated'
  $o = Dk run --rm --label $label --network $net -v "${gen}:/spec:ro" -v "${ct}:/ct:ro" $dreddTag `
    /spec/openapi.json "http://${wbName}:8000" --header "X-Brain-Key: $key" --hookfiles=/ct/dredd-hooks.js
  Save 'dredd.log' $o
  # the failing transactions alone (dredd.log can exceed the capture cap)
  Save 'dredd-failures.log' (((($o -replace '\x1b\[[0-9;]*m', '') -split "`n") | Where-Object { $_ -match '^(fail|error):|statusCode|expected|real' } | Select-Object -First 60) -join "`n")
  $clean = $o -replace '\x1b\[[0-9;]*m', ''
  $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
  # Every operation's success (or typed 501) example must pass; the documented error shapes are
  # skipped by dredd-hooks.js (an example request cannot produce them).
  $ops = 0
  $docJson = Get-Content -Raw (Join-Path $gen 'openapi.json') | ConvertFrom-Json
  foreach ($p in $docJson.paths.PSObject.Properties) { $ops += @($p.Value.PSObject.Properties).Count }
  # rw-p4b-sessions: dredd-hooks.js skips steer and cancel (they act through the research service, which this
  # lab does not run; contract-test/run-sessions-tests.ps1 exercises them) - every OTHER operation must pass
  # rw-p8a2-cleanup: dredd-hooks.js also skips the cleanup writes and the per-user action read (CLEANUP_WRITE there;
  # cleanup_integration_test.ts exercises them in run-workspace-tests.ps1) - the same five paths, counted here
  # rwr-research-start-api: POST /workbench/research and /workbench/research/preview (one operation each; dredd-hooks.js
  # isResearchStart skips exactly these two - they act through the research service, which this lab does not run)
  # rwr-upload-sessions (fix round 2, D9): nothing of /uploads is skipped by the hooks any more (their by-id transactions are seeded and run),
  # so no entry for it below
  # Expected passing transactions = every 2xx or typed-501 response of every operation the hooks do not skip (Dredd
  # makes one transaction per response example, so an operation with a 200 and a 206 - rwr-podcast-audio-api - is two).
  # Counted from the document, never a hard-coded +N: a skipped or missing transaction still fails this check.
  # Each entry is a path pattern and, when only some of its operations are skipped, their methods.
  . (Join-Path $PSScriptRoot 'dredd-skip-ops.ps1')  # rw-lab-scan-drift: $skipOps, shared with run-references-tests.ps1
  $exp = Get-DreddExpected $docJson  # dredd-skip-ops.ps1: passing = documented 2xx/501 of the run operations minus the transactions the hooks skip on purpose; skipped and total are checked too
  Check (Test-DreddSummary $dm $exp) "Dredd: $($dm.Value) (expected: $($exp.Passing) passing, $($exp.Skipped) skipped, $($exp.Total) total; passing = 2xx/501 transactions of the run operations minus those the hooks skip on purpose; operations in the document: $($exp.Ops), skipped by the hooks: $($exp.OpsSkipped))"

  # ---------------------------------------------------------------- 6. eleven-router smoke
  if (-not $DreddOnly -and -not $Prebuilt) {
  Write-Host '[6] the eleven-router smoke against the :wt workbench (capture twice, compare)'
  $smoke = Join-Path $repo 'scripts\checks\smoke-workbench-routers.ps1'
  if (Test-Path $smoke) {
    # Captures land HERE (owned by this run, fresh) and reach -Evidence only through the guard.
    $own = Join-Path $env:TEMP "rwp0-smoke-$rand"
    if (Test-Path $own) { throw "smoke directory $own already exists" }
    New-Item -ItemType Directory -Force $own | Out-Null
    $made.smokeDir = $own
    # Every smoke call is in-process and can never abort the run: a throw is caught and counted
    # as rc -1 (attempt 2's reverted-copy run aborted at the first refusal and never reached the
    # second; each refusal shape is its own check).
    function Smoke-Run([scriptblock]$call) {
      $global:LASTEXITCODE = 0
      try { $o = (& $call *>&1 | Out-String -Width 4096); $rc = $global:LASTEXITCODE } catch { $o = "THREW: $_"; $rc = -1 }
      return @{ out = $o; rc = $rc }
    }
    function Smoke-Capture([string]$dir, [string]$container) {
      # Every capture names its disposable -Target (never the defaults); the smoke script verifies
      # it, connects it to a network of its own on $subnets.smoke and fetches it by that address
      # from a fetch container of its own (attempt 3). Recorded BEFORE it runs: a capture that
      # fails half-way still has to pass the guard (T2-6).
      $script:captures += , @($dir, $container)
      return (Smoke-Run { & $smoke -Capture $dir -Target $container -Subnet $subnets.smoke -KeyEnv WORKBENCH_KEY })
    }
    function Smoke-Compare([string]$x, [string]$y) {
      # In-process with ONE array argument: attempt 1's '-File ... -Compare $a $b' bound $b to
      # -Capture and captured the LIVE workbench instead of comparing (tester finding F1).
      $r = Smoke-Run { & $smoke -Compare @($x, $y) }
      return @{ out = $r.out; rc = $r.rc; pass = ([regex]::Matches($r.out, '(?m)^\s*PASS\s')).Count; fail = ([regex]::Matches($r.out, '(?m)^\s*FAIL\s')).Count }
    }
    function Smoke-Refused([string]$what, [hashtable]$r, [string]$rx) {
      Check (($r.rc -eq 2) -and ($r.out -match 'REFUSED') -and ($r.out -match $rx) -and -not (Test-Path $probe)) "$what is refused, nothing captured (rc $($r.rc))"
      $script:refusalLog += $r.out
    }
    # The refusals first, each its own check: attempt 1's call shape, a capture with no target, the
    # live workbench named as -Target (read-only docker inspect, refusal expected), the removed
    # -ExecContainer with attempt 2's bypass URL, and a base URL naming another host.
    $probe = Join-Path $own 'refusal-probe'
    $script:refusalLog = @()
    $o0 = (& powershell -NoProfile -File $smoke -Compare (Join-Path $own 'x') $probe 2>&1 | Out-String); $r0 = $LASTEXITCODE
    Check (($r0 -eq 2) -and ($o0 -match 'REFUSED') -and -not (Test-Path $probe)) "attempt 1's call shape '-File ... -Compare a b' is refused, nothing captured (rc $r0)"
    $script:refusalLog += $o0
    Smoke-Refused 'a capture with no target and no -Live' (Smoke-Run { & $smoke -Capture $probe }) 'needs -Target'
    Smoke-Refused 'the live workbench named as -Target without -Live' (Smoke-Run { & $smoke -Capture $probe -Target openbrain-workbench -Subnet $subnets.smoke }) "container 'openbrain-workbench' belongs to compose project"
    Smoke-Refused "attempt 2's bypass (-ExecContainer zz-not-a-container -BaseUrl http://openbrain-workbench:8000; -ExecContainer is gone)" (Smoke-Run { & $smoke -Capture $probe -ExecContainer zz-not-a-container -BaseUrl http://openbrain-workbench:8000 }) 'unknown argument.*-ExecContainer'
    Smoke-Refused "a base URL naming another host (-Target $wbName -BaseUrl http://openbrain-workbench:8000)" (Smoke-Run { & $smoke -Capture $probe -Target $wbName -Subnet $subnets.smoke -BaseUrl http://openbrain-workbench:8000 }) "base URL host 'openbrain-workbench' is not the target"
    Smoke-Refused "a base URL naming loopback (-Target $wbName -BaseUrl http://localhost:8000)" (Smoke-Run { & $smoke -Capture $probe -Target $wbName -Subnet $subnets.smoke -BaseUrl http://localhost:8000 }) "base URL host 'localhost' is not the target"
    Smoke-Refused 'a -Subnet in Docker''s default pools (172.17.0.0/24)' (Smoke-Run { & $smoke -Capture $probe -Target $wbName -Subnet 172.17.0.0/24 }) "inside 172.16.0.0/12"
    # The Docker-free unit test (synthetic docker world: every refusal shape, the owned fetch
    # path's tampering refusals, the accepted shapes, a silent docker endpoint, and its own revert
    # check: each check function reduced to "return ''" must make it FAIL).
    $unit = Join-Path $repo 'scripts\checks\smoke-workbench-routers.test.ps1'
    $ou = (& powershell -NoProfile -File $unit 2>&1 | Out-String -Width 4096); $ru = $LASTEXITCODE
    Save 'smoke-check-unit.log' $ou
    $uPass = ([regex]::Matches($ou, '(?m)^\s*PASS\s')).Count; $uFail = ([regex]::Matches($ou, '(?m)^\s*FAIL\s')).Count
    $reverts = @('Test-DisposableContainer', 'Test-TargetComponent', 'Test-DisposableTarget', 'Test-FetchContainer' | Where-Object { $ou -match "$_ reduced to return '': this test FAILS" })
    Check (($ru -eq 0) -and ($uFail -eq 0) -and ($ou -match 'all checks passed') -and $reverts.Count -eq 4) "smoke check unit test (synthetic docker, every refusal shape, the owned fetch path, revert check x$($reverts.Count)): $uPass PASS, $uFail FAIL, rc $ru"
    # ... and the namespace shapes against REAL docker, on this run's own containers, each its own
    # check: a never-started owner-labelled container sharing the :wt workbench's network namespace,
    # one on the host network - both refused as -Target; and while the first exists, the workbench
    # ITSELF is refused (a container shares its namespace: its listeners would answer on the
    # workbench's address). Both are removed before the captures.
    $nsSide = "rwp0-nsside-$rand"; $nsHost = "rwp0-nshost-$rand"
    $null = Dk create --name $nsSide --label $label --network "container:$wbName" --entrypoint true $tag
    if ($script:rc -eq 0) { $made.containers += $nsSide }
    $null = Dk create --name $nsHost --label $label --network host --entrypoint true $tag
    if ($script:rc -eq 0) { $made.containers += $nsHost }
    Smoke-Refused "a container sharing the workbench's network namespace (--network container:$wbName) as -Target" (Smoke-Run { & $smoke -Capture $probe -Target $nsSide -Subnet $subnets.smoke }) 'shares the network namespace of container'
    Smoke-Refused 'a container on the host network (--network host) as -Target' (Smoke-Run { & $smoke -Capture $probe -Target $nsHost -Subnet $subnets.smoke }) "NetworkMode 'host'"
    Smoke-Refused "the workbench while $nsSide shares its namespace" (Smoke-Run { & $smoke -Capture $probe -Target $wbName -Subnet $subnets.smoke }) 'shares the network namespace of'
    foreach ($x in @($nsSide, $nsHost)) { $null = Dk rm -f -v $x }
    $made.containers = @($made.containers | Where-Object { $_ -ne $nsSide -and $_ -ne $nsHost })
    Save 'smoke-refusals.log' ($script:refusalLog -join "`n")
    $a = Join-Path $own 'smoke-a'; $b = Join-Path $own 'smoke-b'
    $c1 = Smoke-Capture $a $wbName; $c2 = Smoke-Capture $b $wbName
    $cmp = Smoke-Compare $a $b
    Save 'smoke.log' ($c1.out + $c2.out + $cmp.out)
    Check (($c1.rc -eq 0) -and ($c2.rc -eq 0)) "eleven-router smoke: two captures from $wbName"
    Check (($cmp.rc -eq 0) -and ($cmp.pass -eq 13) -and ($cmp.fail -eq 0) -and ($cmp.out -match 'all 13 router responses identical')) "eleven-router smoke: compared in-process: $($cmp.pass) PASS, $($cmp.fail) FAIL, rc $($cmp.rc)"
    # RED: a deliberately altered pair must FAIL, so a green compare means something.
    $red = Join-Path $own 'smoke-a-altered'
    Copy-Item -Recurse $a $red
    [System.IO.File]::AppendAllText((Join-Path $red 'notes-list.txt'), 'altered by the run')
    $cr = Smoke-Compare $a $red
    Save 'smoke-red.log' $cr.out
    Check (($cr.rc -eq 1) -and ($cr.fail -eq 1) -and ($cr.pass -eq 12) -and ($cr.out -match 'notes-list: the response changed')) "eleven-router smoke RED: an altered capture FAILS ($($cr.pass) PASS, $($cr.fail) FAIL, rc $($cr.rc))"
    Remove-Item -Recurse -Force $red
    # The pre-change capture: the same requests against a workbench built from $BaseSha,
    # on the same database, with the same fixture vault. A changed response FAILS.
    $baseSrc = Join-Path $env:TEMP "rwp0-base-$rand"
    $baseTar = Join-Path $env:TEMP "rwp0-base-$rand.zip"
    New-Item -ItemType Directory -Force $baseSrc | Out-Null
    # zip + Expand-Archive: no dependence on which tar is first on PATH (Git's GNU tar reads
    # 'C:' as a remote host)
    & git -C $ob1 archive --format=zip -o $baseTar $BaseSha docker/workbench
    Expand-Archive -Path $baseTar -DestinationPath $baseSrc -Force
    $baseTag = "openbrain-workbench:wt-$short-base"
    $baseName = "rwp0-wbbase-$rand"
    $o = Dk build --label $label -t $baseTag (Join-Path $baseSrc 'docker\workbench')
    Save 'base-build.log' $o
    Check ($script:rc -eq 0) "pre-change workbench $baseTag built from OB1 $BaseSha"
    if ($script:rc -eq 0) { $made.images += $baseTag }
    $o = Dk run -d --name $baseName --label $label --network $net -e PORT=8000 -e "WORKBENCH_KEY=$key" `
      -e "DB_HOST=$dbB" -e "DB_USER=$($script:wbRole[$dbB].role)" -e "DB_PASSWORD=$($script:wbRole[$dbB].pw)" -e OPEN_BRAIN_URL=http://unreachable.invalid `
      -e "EMBEDDING_API_BASE=http://${embName}:8080/v1" -e WIKI_GIT_DIR=/tmp/wiki -e WIKI_ASSETS_DIR=/tmp/wiki/assets `
      -v "$(Join-Path $ob1 'recipes'):/recipes:ro" $baseTag
    if ($script:rc -eq 0) { $made.containers += $baseName }
    for ($i = 0; $i -lt 60; $i++) {
      $null = Dk exec $baseName deno eval "const r=await fetch('http://localhost:8000/health');Deno.exit(r.ok?0:1)"
      if ($script:rc -eq 0) { break }
      Start-Sleep -Seconds 2
    }
    Check (Seed-Vault $baseName) "fixture vault seeded in $baseName"
    $pre = Join-Path $own 'smoke-pre-change'
    $c4 = Smoke-Capture $pre $baseName
    $cmp2 = Smoke-Compare $pre $a
    Save 'smoke-pre-vs-post.log' ($c4.out + $cmp2.out)
    Check (($c4.rc -eq 0) -and ($cmp2.rc -eq 0) -and ($cmp2.pass -eq 13) -and ($cmp2.fail -eq 0) -and ($cmp2.out -match 'all 13 router responses identical')) "eleven-router smoke: pre-change ($BaseSha) vs post-change, compared in-process: $($cmp2.pass) PASS, $($cmp2.fail) FAIL, rc $($cmp2.rc)"
    # The LIVE-DATA GUARD, then - and only then - the copy into -Evidence.
    $guardBad = @()
    foreach ($pair in @(@($a, $wbName), @($b, $wbName), @($pre, $baseName))) {
      foreach ($x in @(Test-Capture $pair[0] $pair[1])) { $guardBad += "$(Split-Path -Leaf $pair[0]): $x" }
    }
    Save 'smoke-guard.log' ($(if ($guardBad.Count) { $guardBad -join "`n" } else { 'clean: smoke-a, smoke-b, smoke-pre-change' }))
    Check ($guardBad.Count -eq 0) "live-data guard: every capture came from this run's fixtures ($($guardBad.Count) violation(s))"
    # RED for the guard: a capture shaped like attempt 1's live one (a notebook that is not a
    # fixture, a random uuid, oversized, captured from the live target) must be caught.
    $fake = Join-Path $own 'smoke-guard-red'
    Copy-Item -Recurse $a $fake
    $big = 'x' * ($MaxCaptureBytes + 1)
    [System.IO.File]::WriteAllText((Join-Path $fake 'notebooks-list.txt'), "status: 200`ntype: application/json`n`n" +
      '{"notebooks":[{"id":"' + [guid]::NewGuid() + '","name":"Not a fixture","pad":"' + $big + '"}]}' + "`n")
    [System.IO.File]::WriteAllText((Join-Path $fake '_target.txt'), "container: openbrain-workbench`nbase: http://caddy:8446`nlive: True`n")
    $redBad = @(Test-Capture $fake $wbName)
    Save 'smoke-guard-red.log' ($redBad -join "`n")
    Check ($redBad.Count -ge 5) "live-data guard RED: a live-shaped capture is caught ($($redBad.Count) violation(s): target, live, size, uuid, notebook)"
    Remove-Item -Recurse -Force $fake
    if ($guardBad.Count) { foreach ($x in $guardBad) { Write-Host "    guard: $x" } }
    $diff = @(Get-ChildItem -File $pre | Where-Object { $_.Name -ne '_target.txt' } | Where-Object {
        [System.IO.File]::ReadAllText($_.FullName) -cne [System.IO.File]::ReadAllText((Join-Path $a $_.Name)) })
    Save 'smoke-diff.txt' ($(if ($diff.Count) { ($diff | ForEach-Object { $_.Name }) -join "`n" } else { '(empty: no response file differs between smoke-pre-change and smoke-a)' }))
    # RED for the evidence gate (T2-6): a FAIL compare against a capture carrying a LIVE-SHAPED
    # response (a uuid that is no fixture's, a notebook name that is not 'Fixture notebook')
    # prints that excerpt; the staged log keeps it, and the published one must not.
    $planted = Join-Path $own 'smoke-planted'
    Copy-Item -Recurse $a $planted
    $script:plantedUuid = [guid]::NewGuid().ToString()
    $script:plantedName = 'Live notebook ' + $rand
    [System.IO.File]::WriteAllText((Join-Path $planted 'notebooks-list.txt'), "status: 200`ntype: application/json`n`n" +
      '{"notebooks":[{"id":"' + $script:plantedUuid + '","name":"' + $script:plantedName + '"}]}' + "`n")
    $cp = Smoke-Compare $a $planted
    Save 'smoke-planted-red.log' $cp.out
    Check (($cp.rc -eq 1) -and ($cp.out -match [regex]::Escape($script:plantedName)) -and ($cp.out -match [regex]::Escape($script:plantedUuid))) "evidence gate RED: a FAIL compare prints the planted live-shaped excerpt into the STAGED log (rc $($cp.rc))"
    # attempt 2 (N7, N8): the same excerpt planted in a NON-smoke log, in every uuid spelling, with a
    # docker id, an IP and a host path; plus an oversized log - published redacted / dropped.
    $script:plantedForms = @($script:plantedName, $script:plantedUuid, $script:plantedUuid.Replace('-', ''), $script:plantedUuid.Replace('-', '%2D'), $script:plantedUuid.ToUpper())
    Save 'planted-nonsmoke.log' ((@(
          ('PROBE {"notebooks":[{"id":"' + $script:plantedUuid + '","name":"' + $script:plantedName + '"}]}'),
          ('error: AssertionError: Values are not equal: { name: "' + $script:plantedName + '" }'),
          ("the notebook '$($script:plantedName)' was listed"),
          ("compact $($script:plantedForms[2]) encoded $($script:plantedForms[3]) upper {$($script:plantedForms[4])}"),
          "at $own on 198.51.100.7") -join "`n"))
    Save 'planted-oversized.log' ('z' * ($EvidenceMaxBytes + 1))
    Remove-Item -Recurse -Force $planted
    Remove-Item $baseSrc, $baseTar -Recurse -Force -ErrorAction SilentlyContinue
  } else {
    Write-Host "  SKIP  $smoke not found (OB1 checked out alone)"
  }
  }
  }   # (end of -not HsOnly: [5], [5a], [6])
} catch {
  if ("$_" -ne 'recorded') { Fail "aborted: $_" }
} finally {
  Write-Host '[7] teardown'
  # -v: a container's ANONYMOUS volumes go with it (attempt 1 left the Postgres data volumes).
  # Each container's volumes are recorded first, so the check below is about OURS: other
  # sessions' disposable runs on the same host create and orphan volumes concurrently.
  $ourVolumes = @()
  foreach ($c in $made.containers) {
    # No double quotes in the template: Windows PowerShell 5.1 strips them from a native argument
    # (a '{{if eq .Type "volume"}}' template fails to parse). Type=Name pairs, filtered here.
    $mounts = Dk inspect -f '{{range .Mounts}}{{.Type}}={{.Name}} {{end}}' $c
    # an already-removed container (the research service) answers an error text, not names
    if ($script:rc -eq 0) {
      $ourVolumes += @(($mounts -split '\s+') | Where-Object { $_ -match '^volume=[A-Za-z0-9][A-Za-z0-9_.-]+$' } | ForEach-Object { $_.Substring(7) })
    }
    $null = Dk rm -f -v $c
  }
  if ($made.net) { $null = Dk network rm $net }
  if (-not $KeepImages) { foreach ($i in $made.images) { $null = Dk rmi $i } }
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item $callsDir -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $env:TEMP "rwp0-sr-$rand-snap.sql"), (Join-Path $env:TEMP "rwp0-sr-$rand-reader.sql") -Force -ErrorAction SilentlyContinue
  # THE EVIDENCE GATE (T2-6): -Evidence has not been touched so far; now the guard runs over EVERY
  # capture the run made, and only if all pass are the staged logs (redacted) and the captures
  # published. A failing guard publishes nothing.
  Write-Host '[8] evidence gate'
  $untouched = -not (Test-Path $Evidence) -or @(Get-ChildItem -Force $Evidence).Count -eq 0
  Check $untouched "nothing was written under -Evidence before the guard passed for every capture ($($script:captures.Count) capture(s))"
  $FixtureText = Get-FixtureText @((Join-Path $ct 'fixtures.sql'), (Join-Path $ct 'fixture-vault.ts'))
  $pub = Publish-Evidence $evStage $Evidence $script:captures ${function:Test-Capture} $FixtureUuids $FixtureText
  if ($pub.published) {
    Pass "evidence published after the guard passed for all $($script:captures.Count) capture(s): $($pub.files) item(s), $(@($pub.dropped).Count) dropped (listed in _dropped.txt)"
    foreach ($x in @($pub.dropped)) { Write-Host "  DROPPED  $x" }
    if ($script:plantedUuid) {
      $evFiles = @(Get-ChildItem -Recurse -File $Evidence)
      $evAll = @($evFiles | ForEach-Object { [System.IO.File]::ReadAllText($_.FullName) }) -join "`n"
      $leak = @($script:plantedForms | Where-Object { $evAll.Contains($_) })
      $foreign = @([regex]::Matches($evAll, $UuidAnyRx) | Where-Object {
          $g = $_.Groups; -not $FixtureUuids.ContainsKey(('{0}-{1}-{2}-{3}-{4}' -f $g[1].Value, $g[3].Value, $g[4].Value, $g[5].Value, $g[6].Value).ToLower()) })
      Check (($leak.Count -eq 0) -and ($foreign.Count -eq 0)) "evidence gate: the planted live-shaped excerpt (smoke and non-smoke logs, every uuid spelling) reached no evidence file (planted strings found: $($leak.Count); non-fixture uuids in any spelling: $($foreign.Count))"
      $pl = Join-Path $Evidence 'smoke-planted-red.log'
      Check ((Test-Path $pl) -and ([System.IO.File]::ReadAllText($pl) -match 'after: \[response excerpt redacted to its fixture ids: none\]')) 'evidence gate: the planted excerpt is published redacted to its fixture ids (none)'
      $pn = Join-Path $Evidence 'planted-nonsmoke.log'
      Check ((Test-Path $pn) -and ([System.IO.File]::ReadAllText($pn) -match '"<non-fixture-text>"') -and ([System.IO.File]::ReadAllText($pn) -notmatch '198\.51\.100\.7')) 'evidence gate: the non-smoke log with the planted excerpt is published redacted (name, uuids, IP, host path)'
      $big = @($evFiles | Where-Object { $_.Length -gt $EvidenceMaxBytes })
      Check ((-not (Test-Path (Join-Path $Evidence 'planted-oversized.log'))) -and (@($pub.dropped) -match '^planted-oversized\.log: ').Count -eq 1 -and $big.Count -eq 0) "evidence gate: no published file is over $EvidenceMaxBytes bytes; the planted oversized log is dropped and named ($($big.Count) over the cap)"
    }
  } else {
    Fail "evidence WITHHELD: the guard failed for $($pub.violations.Count) capture item(s); nothing was written under -Evidence"
    foreach ($x in $pub.violations) { Write-Host "    guard: $x" }
  }
  Remove-Item $evStage -Recurse -Force -ErrorAction SilentlyContinue
  if ($made.smokeDir) { Remove-Item $made.smokeDir -Recurse -Force -ErrorAction SilentlyContinue }
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  $leftNet = (Dk network ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check (($left -eq '') -and ($leftNet -eq '')) "nothing labelled $Id is left (containers: '$left', networks: '$leftNet')"
  $volLeft = @($ourVolumes | Where-Object { $null = Dk volume inspect $_; $script:rc -eq 0 })
  Check (($ourVolumes.Count -gt 0) -and ($volLeft.Count -eq 0)) "no volume of ours is left ($($ourVolumes.Count) recorded, $($volLeft.Count) left: '$($volLeft -join ' ')')"
  # The host-wide view, for the record only (concurrent sessions make it noisy): a new dangling
  # volume that is not one of ours is named, not failed, and never removed by this run.
  $volNew = @(DanglingVolumes | Where-Object { $volBefore -notcontains $_ })
  Write-Host "  INFO  new dangling volumes on the host during the run: $($volNew.Count) (ours among them: $(@($volNew | Where-Object { $ourVolumes -contains $_ }).Count))"
  $localAfter = LocalSnapshot
  Check (-not (Compare-Object $localBefore $localAfter)) 'no :local image changed'
}
# rw-lab-mask-wbrole: the end-of-run secret scan over every log the run published; a hit fails the run
Write-Host '[9] secret scan'
$null = Assert-LabLogsClean @($Evidence, $rawDir)
Write-Host "evidence: $Evidence"
if ($script:fail) { Write-Host "$($script:fail) check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'
exit 0

# run-references-tests.ps1 - the disposable test run for research-workbench P2a (rw-p2a-refs):
# references as first-class records.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-references-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner id>] [-Evidence <dir>]
#
# -Subnet is REQUIRED and -Evidence must be absent or empty (rw-p0b-purge-door attempt 2, tester
# finding F1: this is the same disposable harness as run-contract-tests.ps1, so it gets the same two
# guards): exactly a /24, never one from Docker's default pools (refused inside 172.16.0.0/12 and
# 192.168.0.0/16; harness-subnet.ps1 - the run's network gets the lower /25, the smoke script's own
# fetch network the upper /25), and nothing is written under -Evidence until the live-data guard has passed for
# every capture - logs and client outputs are staged, then published through the shared evidence
# gate (evidence-gate.ps1: every log redacted, regular files of at most 16 KB only, links not
# followed, a drop list).
#
# What it does, and ONLY this:
#   1. stages the REAL initdb chain from docker-compose.yml (every mounted init*.sql, P0's 230
#      slot and P2a's 240 slot), in compose order
#   2. creates ONE internal docker network; every container and the network are labelled
#      ai-stack.harness.owner=<Id>
#   3. builds the workbench as openbrain-workbench:wt-<id> (NEVER :local) with
#      --build-arg OB1_SHA=<OB1 HEAD>; the build runs the image test gate (offline tests)
#   4. database A: chain + fixtures.sql; runs P0's integration_test.ts and P2a's
#      references_integration_test.ts inside the :wt image as a NON-superuser member of
#      service_role (the production shape)
#   5. database B: chain + fixtures; the :wt workbench + a stub embedder; Dredd over every
#      example in generated/openapi.json (P2a's new operations included)
#   6. database C: chain + fixtures + 200 generated sources; a fixture vault of legacy notes
#      (references-vault/, plus a generated note citing the 200 sources):
#        a. the PRE-CHANGE workbench (built from -BaseSha, the P0 tip) answers note-refs and
#           export (txt) for every note: the pre-change capture
#        b. migrate-references.ts runs in the :wt image (the deploy step): exit 0, every note
#           migrated, before == after for every note
#        c. SQL: every legacy-note reference has provenance user and its pinned revision equal to
#           its source's current revision; none lacks a quote selector
#        d. the :wt workbench answers the same requests: the post-change capture; compared with
#           the pre-change one byte for byte (note-refs bodies) - a difference FAILS; the export is
#           captured only (P6a replaced its rendering: run-export-tests.ps1 tests it)
#        e. every one of the 200 sources gets a new revision; diffCheck over the 200-reference
#           note, over HTTP, 5 runs: each under 200 ms, all out of date, and the recorded network
#           log carries no chunk text
#        f. a vault whose one note the legacy reader listed differently (a duplicated frontmatter
#           id) is refused by the migration: exit 1, the note named, nothing written for it
#   7. the eleven-router smoke (scripts/checks/smoke-workbench-routers.ps1) against the
#      pre-change and the :wt workbench on database C: captured with an explicit -Target (the
#      smoke script fetches it by its address on a network of its own; attempt 3),
#      compared IN-PROCESS (-Compare @(a, b)), 13 PASS / 'all 13 router responses identical',
#      plus the built-in RED (an altered copy: 12 PASS, 1 FAIL, rc 1). The LIVE-DATA GUARD
#      (size cap, fixture-only ids and notes, _target.txt 'live: False') runs over every capture
#      BEFORE anything is copied into -Evidence.
#   9. THE EVIDENCE GATE (evidence-gate.ps1, shared with run-contract-tests.ps1): -Evidence is
#      untouched until here; the guard runs over every capture again, and only if all pass are
#      the staged logs (redacted) and the captures published. A failing guard publishes nothing.
#   8. tears down exactly what it created (containers removed with -v, their volumes recorded
#      first); verifies nothing labelled <Id> is left, no volume of ours is left, and no :local
#      image changed
# It never touches the live stack: no compose up/down, no ai-stack_* / open-brain_* network, no
# host port, no live database, no rm/rmi of anything it did not create.
# Exit code 0 = every check passed.
param(
  [string]$Id = 'wt-rw-p2a-refs',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Evidence = '',
  # The disposable network's subnet (required; see the header).
  [string]$Subnet = '',
  [switch]$KeepImages,
  # The pre-change workbench is built from this OB1 commit: P0's FINAL tip (rw-p0-contract2 attempt 2,
  # 5d919e6), which P2a was forward-merged onto on 2026-10-18 (P2a first branched from 29834e3).
  [string]$BaseSha = '5d919e6',
  [switch]$SkipDredd
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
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
# rw-lab-mask-wbrole: every generated secret is made by New-LabSecret (generated AND registered in one call); the ob_workbench role password
# comes from Use-ObWorkbenchRole, which registers it the same way (and Protect-LabText also reads $script:wbRole[*].pw)
. (Join-Path $PSScriptRoot 'lab-secrets.ps1')
$net = "rwp2a-net-$rand"
$dbA = "rwp2a-dba-$rand"; $dbB = "rwp2a-dbb-$rand"; $dbC = "rwp2a-dbc-$rand"
$resName = "rwp2a-res-$rand"; $extName = "rwp2a-ext-$rand"; $fsKey = New-LabSecret 'RESEARCH_FILE_SCORER_KEY' 32 hex
$wbName = "rwp2a-wb-$rand"; $embName = "rwp2a-embed-$rand"; $baseName = "rwp2a-wbbase-$rand"; $postName = "rwp2a-wbpost-$rand"
$short = ($Id -replace '^wt-', '')
$tag = "openbrain-workbench:wt-$short"
$testTag = "openbrain-workbench:wt-$short-test"
$baseTag = "openbrain-workbench:wt-$short-base"
$dreddTag = "rw-dredd:wt-$short"
$pw = New-LabSecret 'POSTGRES_PASSWORD' 24
$appPw = New-LabSecret 'DB_PASSWORD (ob_app_memory)' 24
$key = New-LabSecret 'WORKBENCH_KEY' 32 hex
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "rwp2a-evidence-$rand" }
Add-LabLogDir $Evidence   # the directory the evidence gate publishes the logs to: the end-of-run scan must be able to see a canary there
# The evidence gate: logs and client outputs are staged HERE; -Evidence is not touched until the end.
$evStage = Join-Path $env:TEMP "rwp2a-evstage-$rand"
New-Item -ItemType Directory -Force $evStage | Out-Null
. (Join-Path $PSScriptRoot 'evidence-gate.ps1')
# Every capture the run makes, @(dir, container): ALL must pass Test-Capture before anything is published.
$script:captures = @()
$stage = Join-Path $env:TEMP "rwp2a-initdb-$rand"
$vaultPre = Join-Path $env:TEMP "rwp2a-vault-pre-$rand"
$vaultPost = Join-Path $env:TEMP "rwp2a-vault-post-$rand"
$vaultBad = Join-Path $env:TEMP "rwp2a-vault-bad-$rand"
$sentinel = 'zq-p2a-chunk-text-sentinel'
$twoHundred = 'notes/p2a-vault/two-hundred.md'

$script:fail = 0
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
. (Join-Path $PSScriptRoot 'lab-docker.ps1')  # rw-lab-engine-retry
function Dk { $a = [string[]]@($args | ForEach-Object { $_ }); Invoke-LabEngineRetry $a { $o = (& docker @a 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o } }
# (the ob_workbench role's password is not listed: Protect-LabText reads it from $script:wbRole[*].pw, so a role made later is masked too)
# rw-lab-scan-drift fix round 2: the evidence gate drops every log over its cap (dredd.log, the smoke and migration outputs), so a failed run
# could not be diagnosed. Every saved log and every smoke output is ALSO written, whole, to a directory BESIDE -Evidence ("<Evidence>-full-logs"), with this
# run's secrets masked (lab-secrets.ps1: by value for every generated secret incl. the ob_workbench role passwords, by shape for the rest; scanned at the end). It is not published and not gated: it is for the person debugging a red. Engine snapshots (images, containers) at each step go there too.
$fullDir = ($Evidence.TrimEnd([char]92, '/')) + '-full-logs'
New-Item -ItemType Directory -Force $fullDir | Out-Null
function Save-Full([string]$name, [string]$text) { Write-LabFullLog $fullDir $name $text }
function Save([string]$name, [string]$text) {
  # into the STAGING directory; Publish-Evidence copies it to -Evidence after the guard
  Write-LabLog $evStage $name $text
  Save-Full $name $text
}
# A snapshot of what the engine holds that is ours, written to the full-log directory at the steps where a vanished image or container would show.
function Snap-Engine([string]$when) {
  $imgs = (Dk images --format '{{.Repository}}:{{.Tag}}' | Out-String)
  $ours = @($tag, $testTag, $baseTag, $dreddTag) | ForEach-Object { $null = Dk image inspect $_; "$_ present=$($script:rc -eq 0)" }
  $ctr = (Dk ps -a --filter "label=$label" --format '{{.Names}} {{.Status}}' | Out-String)
  Save-Full 'engine-snapshots.log' ("== $(Get-Date -Format o) $when`n" + ($ours -join "`n") + "`ncontainers:`n$ctr`nimages:`n$imgs")
  return $ours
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
function Psql([string]$db, [string]$sql) {
  # base64 through the shell: PowerShell 5.1 strips embedded double quotes from native arguments
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($sql))
  return Dk exec $db sh -c "echo $b64 | base64 -d | psql -U postgres -d openbrain -X -q -At -v ON_ERROR_STOP=1"
}
# Copy a fixture vault, LF line endings (as the workbench writes notes), into a temp dir.
function Stage-Vault([string]$from, [string]$to) {
  New-Item -ItemType Directory -Force $to | Out-Null
  Get-ChildItem -Recurse -File $from | ForEach-Object {
    $rel = $_.FullName.Substring($from.Length).TrimStart('\', '/')
    $dest = Join-Path $to $rel
    New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
    $text = [System.IO.File]::ReadAllText($_.FullName) -replace "`r`n", "`n"
    [System.IO.File]::WriteAllText($dest, $text, (New-Object System.Text.UTF8Encoding $false))
  }
}
function Wait-Health([string]$name) {
  for ($i = 0; $i -lt 60; $i++) {
    $null = Dk exec $name deno eval "const r=await fetch('http://localhost:8000/health');Deno.exit(r.ok?0:1)"
    if ($script:rc -eq 0) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}
# The role each database's workbench logs in as ($script:wbRole[$db], set by Start-Db -WorkbenchRole through
# ob-workbench-role.ps1, the same seam run-contract-tests.ps1 uses): ob_workbench where slot 480 exists, as compose does.
# A database without an entry keeps ob_app_memory (the smoke databases: the pre-change image predates slot 480).
$script:wbRole = @{}
function Start-Workbench([string]$name, [string]$image, [string]$db, [string]$vault, [switch]$Door) {
  $role = 'ob_app_memory'; $rolePw = $appPw
  if ($script:wbRole.ContainsKey($db)) { $role = $script:wbRole[$db].role; $rolePw = $script:wbRole[$db].pw }
  # -Door (the Dredd workbench): the production-shaped extras run-contract-tests.ps1's Dredd workbench has -
  # WORKSPACE_IDENTITY_HEADER (dredd-hooks.js sends X-Test-Sub) and the read-only fixture podcast archive
  $extra = @()
  # rw-lab-scan-drift: and the extractor and file scorer stubs run-contract-tests.ps1's Dredd workbench has: the rescore transaction (not skipped by the
  # shared list) seeds a FILE for Everyone and waits for it to be kept as Only me, which fails in its before hook ("the file was not kept as Only me in time") without them
  if ($Door) { $extra = @('-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-v', "$(Join-Path $ct 'podcast-archive'):/mounts/podcast-archive:ro",
      '-e', "EXTRACT_URL=http://${extName}:8000", '-e', "RESEARCH_FILE_SCORER_URL=http://${resName}:8000", '-e', "RESEARCH_FILE_SCORER_KEY=$fsKey") }
  $o = Dk run -d --name $name --label $label --network $net -e PORT=8000 -e "WORKBENCH_KEY=$key" `
    -e "DB_HOST=$db" -e "DB_USER=$role" -e "DB_PASSWORD=$rolePw" -e OPEN_BRAIN_URL=http://unreachable.invalid `
    -e "EMBEDDING_API_BASE=http://${embName}:8080/v1" -e WIKI_GIT_DIR=/wiki -e WIKI_ASSETS_DIR=/wiki/assets `
    -e CONTRACT_MOUNTS_ROOT=/mounts @extra -v "${vault}:/wiki" -v "$(Join-Path $ob1 'recipes'):/recipes:ro" $image
  if ($script:rc -ne 0) { Fail "workbench $name did not start: $o"; return $false }
  $script:made.containers += $name
  return (Wait-Health $name)
}
# Run references-client.ts in a throwaway container on the run network (contract-test and the
# STAGING dir mounted: its outputs reach -Evidence only through the gate).
function Client([string[]]$argv, [string[]]$envs = @()) {
  $e = @(); foreach ($x in $envs) { $e += @('-e', $x) }
  return Dk run --rm --label $label --network $net -e "WB_KEY=$key" @e -v "${ct}:/ct:ro" -v "${evStage}:/ev" $tag `
    deno run --allow-net --allow-env --allow-read --allow-write=/ev /ct/references-client.ts @argv
}

if ($tag -match ':local$' -or $dreddTag -match ':local$' -or $baseTag -match ':local$') { throw 'refusing to build a :local tag' }

Write-Host "== rw-p2a-refs test run  owner=$Id  net=$net  evidence=$Evidence"
$null = Dk version --format '{{.Server.Version}}'
if ($script:rc -ne 0) { Write-Host 'docker is not reachable'; exit 2 }
function LocalSnapshot { (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim() -split "`r?`n" | Sort-Object }
$localBefore = LocalSnapshot
function DanglingVolumes { @((Dk volume ls -q --filter dangling=true | Out-String).Trim() -split "`r?`n" | Where-Object { $_ }) }
$volBefore = DanglingVolumes
$made = @{ net = $false; containers = @(); images = @(); smokeDir = $null }

function Start-Db([string]$name, [switch]$WorkbenchRole) {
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
  $o = Dk exec $name psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  . (Join-Path $PSScriptRoot 'run-owner-slot.ps1'); Use-RunOwnerSlot $name $dockerDir
  Check ($script:rc -eq 0) "$name has ob_app_memory (non-superuser, service_role member)"
  if ($WorkbenchRole) {
    # the workbench's own login (slot 480), as run-contract-tests.ps1 sets it up: integration_test.ts writes a setting through
    # admin_setting_write, which slot 730 grants to ob_workbench only
    $db = $name
    . (Join-Path $ct 'ob-workbench-role.ps1')
    $script:wbRole[$name] = Use-ObWorkbenchRole $appPw
  }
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
function TestSummary([string]$o) {
  return ([regex]'(ok|FAILED) \| (\d+) passed \| (\d+) failed').Match(($o -replace '\x1b\[[0-9;]*m', ''))
}

# The LIVE-DATA GUARD (same as run-contract-tests.ps1): a capture is kept only if it provably came
# from this run's disposable database and fixture vault. Returns the violations (none = clean).
# The ids a capture may carry: fixtures.sql's, the smoke's own unknown-job probe, and the 200
# generated sources (f3000000-...); the notes it may list: this run's p2a-vault.
$FixtureUuids = @{}
foreach ($m in [regex]::Matches((Get-Content -Raw (Join-Path $ct 'fixtures.sql')), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')) { $FixtureUuids[$m.Value] = $true }
$FixtureUuids['00000000-0000-4000-8000-000000000000'] = $true   # the smoke's own unknown-job probe
for ($n = 1; $n -le 200; $n++) { $FixtureUuids['f3000000-0000-4000-8000-' + $n.ToString('000000000000')] = $true }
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
    # (unlike P0's runner this one does not require a non-empty listing: the p2a vault is a plain
    # directory, not a git repo, so the notes listing is empty by design; what matters is that
    # nothing listed is anything but this run's p2a-vault)
    foreach ($n in $notes) { if ($n -notmatch 'p2a-vault') { $bad += "notes-list carries a non-fixture note '$n'" } }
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
  Check ($chain.Count -ge 31) "staged $($chain.Count) migrations"
  Check (@($chain | Where-Object { $_[1] -eq '230-init-research-contract.sql' }).Count -eq 1) 'the chain mounts 230-init-research-contract.sql'
  Check (@($chain | Where-Object { $_[1] -eq '240-init-references.sql' }).Count -eq 1) 'the chain mounts 240-init-references.sql'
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
  Write-Host "[3] build $tag (the build runs the image test gate)"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  $dirty = (& git -C $ob1 status --porcelain -- docker/workbench docker/init-references.sql docker/docker-compose.yml | Out-String).Trim()
  if ($dirty) { Write-Host "  NOTE  the OB1 tree has uncommitted changes under test:`n$dirty" }
  $o = Dk build --build-arg "OB1_SHA=$sha" --label $label -t $tag $wb
  Save 'build.log' $o
  Check ($script:rc -eq 0) "image $tag built at OB1 $($sha.Substring(0, 7)) (test gate passed)"
  if ($script:rc -ne 0) { throw 'build' }
  $made.images += $tag
  # rw-p6a-followups: the runtime image ships no *_test.ts (and no test oracle); the tests run in the
  # image's TEST stage, the one the build gate ran (a cache hit of the build above).
  $o = Dk build --build-arg "OB1_SHA=$sha" --label $label --target test -t $testTag $wb
  Save 'build-test-stage.log' $o
  Check ($script:rc -eq 0) "test stage $testTag built at OB1 $($sha.Substring(0, 7))"
  if ($script:rc -ne 0) { throw 'build test stage' }
  $made.images += $testTag
  # The gate line must always be there: a cached gate layer prints no test output, so when the
  # build log carries no count the gate command is re-run in the built image (the same command as
  # the Dockerfile's gate RUN). Attempt 1's tester saw no line at all on a cached build.
  # (default bridge network, as a build step has: search_test/graph_test resolve a DB host name and fail with none).
  $gate = TestSummary $o
  $gateHow = 'from the build log'
  if (-not $gate.Success) {
    # The command is READ from the Dockerfile's gate RUN (the `full)` arm), never copied: a copy went stale after P2a (it
    # lacked --allow-write/--allow-run and most of the test directories, so 29 tests failed that the gate passes).
    $dfText = ([System.IO.File]::ReadAllText((Join-Path $wb 'Dockerfile')) -replace "`r`n", "`n") -replace '[\x5c]\n\s*', ' '
    $gm = [regex]::Match($dfText, 'full\) (deno test [^&;]+?)\s+&& touch /app/\.test-gate-passed')
    Check $gm.Success "the Dockerfile's gate command was read (full arm)"
    if (-not $gm.Success) { throw 'gate command' }
    $o2 = Dk run --rm --label $label $testTag sh -c $gm.Groups[1].Value
    Save 'image-gate.log' $o2
    $gate = TestSummary $o2
    $gateHow = 'build layer cached; gate command re-run in the built image'
  }
  Check ($gate.Success -and $gate.Groups[3].Value -eq '0') "image test gate: $($gate.Value) ($gateHow)"

  # ---------------------------------------------------------------- 4. integration tests
  Write-Host '[4] database A + integration_test.ts (P0) as ob_workbench + references_integration_test.ts (P2a) as ob_app_memory'
  if (-not (Start-Db $dbA -WorkbenchRole)) { throw 'db A' }
  # Each file runs as the role that does its work in production, as run-contract-tests.ps1 does: integration_test.ts drives the
  # workbench's routes, and contracts/repo/system.ts writes a setting through admin_setting_write, which slot 730 grants to
  # ob_workbench only (the archive-destination test, integration_test.ts:47); references_integration_test.ts stays ob_app_memory.
  $roleOf = @{ 'integration_test.ts' = $script:wbRole[$dbA]; 'references_integration_test.ts' = @{ role = 'ob_app_memory'; pw = $appPw } }
  foreach ($f in @('integration_test.ts', 'references_integration_test.ts')) {
    $r = $roleOf[$f]
    $o = Dk run --rm --label $label --network $net -e "CONTRACT_TEST_DB_HOST=$dbA" -e "CONTRACT_TEST_DB_USER=$($r.role)" `
      @(Get-PodcastArchiveMountArgs $ct) -e "CONTRACT_TEST_DB_PASSWORD=$($r.pw)" $testTag deno test --allow-net --allow-env --allow-read "src/contracts/$f"
    Save "$f.log" $o
    $sum = TestSummary $o
    Check (($script:rc -eq 0) -and $sum.Success -and $sum.Groups[3].Value -eq '0') "${f}: $($sum.Value)"
    $timing = ([regex]'diffCheck\(200\) ms: [0-9., ]+').Match($o)
    if ($timing.Success) { Write-Host "        $($timing.Value)" }
  }

  # ---------------------------------------------------------------- 5. Dredd
  $o = Dk run -d --name $embName --label $label --network $net -v "${ct}:/ct:ro" $tag deno run --allow-net /ct/stub-embed.ts
  if ($script:rc -eq 0) { $made.containers += $embName }
  if (-not $SkipDredd) {
    Write-Host '[5] database B + the :wt workbench + Dredd over every example'
    if (-not (Start-Db $dbB -WorkbenchRole)) { throw 'db B' }
    $o = Dk run -d --name $extName --label $label --network $net -v "${ct}:/ct:ro" $tag deno run --allow-net /ct/stub-extract.ts
    if ($script:rc -eq 0) { $made.containers += $extName }
    $o = Dk run -d --name $resName --label $label --network $net -v "${ct}:/ct:ro" -e "DB_HOST=$dbB" -e "DB_PASSWORD=$($script:wbRole[$dbB].pw)" -e "STUB_CALLERS=workspace=workspace:$fsKey" $tag deno run --allow-net --allow-env --allow-read --config /app/deno.json /ct/stub-research.ts
    if ($script:rc -eq 0) { $made.containers += $resName }
    $vB = Join-Path $env:TEMP "rwp2a-vault-b-$rand"; New-Item -ItemType Directory -Force $vB | Out-Null
    # the two fixture documents' files (fixtures.sql lists them): the workbench's start-up reconcile removes a listing
    # whose file is missing, so Dredd's GET /ideas/{id} saw members.document null and the documented POST /references
    # example (holder documents/fixture-refinery.md) got 404 from the ownership gate (rw-p2b-workspace round 4)
    New-Item -ItemType Directory -Force (Join-Path $vB 'documents') | Out-Null
    foreach ($d in @(@('fixture-refinery.md', 'Fixture refinery document'), @('links-suppressed.md', 'Document linking a suppressed source'))) {
      [IO.File]::WriteAllText((Join-Path (Join-Path $vB 'documents') $d[0]), "---`ntitle: $($d[1])`n---`n`nA fixture document.`n")
    }
    Check (Start-Workbench $wbName $tag $dbB $vB -Door) "workbench $wbName answers /health"
    $null = Dk cp (Join-Path $ct 'fixtures-documents.sql') "${dbB}:/tmp/fixtures-documents.sql"
    $o = Dk exec $dbB psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/fixtures-documents.sql
    Check (($script:rc -eq 0) -and ($o -cnotmatch 'ERROR:')) "fixture document listings re-listed on $dbB"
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
    $clean = $o -replace '\x1b\[[0-9;]*m', ''
    # rw-lab-scan-drift: the evidence gate drops dredd.log (over its cap), so name every failing or errored transaction in the run output
    $dFail = @($clean -split "`n" | Where-Object { $_ -match '^\s*(fail|error):' })
    foreach ($l in $dFail) { Write-Host (Protect-LabText "        DREDD $($l.Trim())") }
    $dm = ([regex]'complete: (\d+) passing, (\d+) failing, (\d+) errors, (\d+) skipped, (\d+) total').Match($clean)
    $ops = 0
    $docJson = Get-Content -Raw (Join-Path $gen 'openapi.json') | ConvertFrom-Json
    foreach ($p in $docJson.paths.PSObject.Properties) { $ops += @($p.Value.PSObject.Properties).Count }
    # Expected passing transactions, counted from the document exactly as run-contract-tests.ps1 counts them (V5 landing attempt 2:
    # this runner compared against the operation count, but dredd-hooks.js skips operations and one operation can carry two
    # transactions). The skip list is the one file both runners dot-source (dredd-skip-ops.ps1): lab-throughput.test.ps1 checks that neither carries its own.
    . (Join-Path $PSScriptRoot 'dredd-skip-ops.ps1')  # rw-lab-scan-drift: $skipOps, the contract runner's own list (one file)
    $expected = 0; $hookSkipped = 0
    foreach ($p in $docJson.paths.PSObject.Properties) {
      foreach ($op in $p.Value.PSObject.Properties) {
        $skip = $false
        foreach ($e in $skipOps) { if ($p.Name -match $e.re -and (-not $e.methods -or $e.methods -contains $op.Name)) { $skip = $true } }
        if ($skip) { $hookSkipped++; continue }
        $expected += @($op.Value.responses.PSObject.Properties | Where-Object { $_.Name -match '^2\d\d$' -or $_.Name -eq '501' }).Count
      }
    }
    Check ($dm.Success -and $dm.Groups[2].Value -eq '0' -and $dm.Groups[3].Value -eq '0' -and [int]$dm.Groups[1].Value -eq $expected) "Dredd: $($dm.Value) (expected passing 2xx/501 transactions: $expected; operations in the document: $ops, skipped by the hooks: $hookSkipped)"
    $null = Dk rm -f $wbName
    Remove-Item $vB -Recurse -Force -ErrorAction SilentlyContinue
  }

  # ---------------------------------------------------------------- 6. legacy notes: before, migrate, after
  Write-Host '[6] database C + the fixture vault: pre-change capture, migration, post-change capture, diffCheck'
  if (-not (Start-Db $dbC)) { throw 'db C' }
  # 200 sources at revision 2, three chunks each (chunk 1 carries the sentinel text)
  $gen200 = @"
INSERT INTO public.sources (id, url, title, content)
SELECT ('f3000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'https://example.org/p2a-200/' || n, 'Two hundred ' || n,
       'Opening ' || n || '. Quoted span ' || n || ' $sentinel. Tail.'
  FROM generate_series(1, 200) n;
INSERT INTO public.source_revisions (source_id, revision, content, title, edited_by)
SELECT ('f3000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, v, 'Opening ' || n || '. Quoted span ' || n || ' $sentinel. Tail.', 'Two hundred ' || n, 'fixture'
  FROM generate_series(1, 200) n CROSS JOIN generate_series(1, 2) v;
INSERT INTO public.source_chunks (source_id, idx, content)
SELECT ('f3000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, k,
       CASE k WHEN 0 THEN 'Opening ' || n || '.' WHEN 1 THEN 'Quoted span ' || n || ' $sentinel.' ELSE 'Tail.' END
  FROM generate_series(1, 200) n CROSS JOIN generate_series(0, 2) k;
SELECT count(*) FROM public.sources WHERE id::text LIKE 'f3000000-%';
"@
  $o = Psql $dbC $gen200
  Check (($script:rc -eq 0) -and ($o.Trim() -eq '200')) "200 generated sources at revision 2 ($($o.Trim()))"
  Stage-Vault (Join-Path $ct 'references-vault') $vaultPre
  $lines = @('---', 'title: Two hundred references', '---', '# Two hundred', '')
  for ($n = 1; $n -le 200; $n++) { $lines += ('Point {0} [[content/source/f3000000-0000-4000-8000-{1}|R{0}]].' -f $n, $n.ToString('000000000000')) }
  [System.IO.File]::WriteAllText((Join-Path $vaultPre ($twoHundred -replace '/', '\')), (($lines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding $false))
  Copy-Item $vaultPre $vaultPost -Recurse
  $notes = @(Get-ChildItem -Recurse -File (Join-Path $vaultPre 'notes') | ForEach-Object {
      'notes/' + ($_.FullName.Substring((Join-Path $vaultPre 'notes').Length).TrimStart('\') -replace '\\', '/') }) | Sort-Object
  Save 'vault-notes.txt' ($notes -join "`n")
  Check ($notes.Count -ge 6) "fixture vault: $($notes.Count) legacy notes"
  $notesEnv = "NOTES=$($notes -join ',')"

  # a. the pre-change workbench, built from $BaseSha
  $baseSrc = Join-Path $env:TEMP "rwp2a-base-$rand"
  $baseZip = Join-Path $env:TEMP "rwp2a-base-$rand.zip"
  New-Item -ItemType Directory -Force $baseSrc | Out-Null
  & git -C $ob1 archive --format=zip -o $baseZip $BaseSha docker/workbench
  Expand-Archive -Path $baseZip -DestinationPath $baseSrc -Force
  $o = Dk build --label $label -t $baseTag (Join-Path $baseSrc 'docker\workbench')
  Save 'base-build.log' $o
  Check ($script:rc -eq 0) "pre-change workbench $baseTag built from OB1 $BaseSha"
  if ($script:rc -eq 0) { $made.images += $baseTag }
  Check (Start-Workbench $baseName $baseTag $dbC $vaultPre) "pre-change workbench $baseName answers /health"
  $o = Client @('capture', "http://${baseName}:8000", '/ev/capture-pre-change.json') @($notesEnv)
  Check ($script:rc -eq 0) "pre-change capture: $o"
  $preRows = Psql $dbC "SELECT count(*) FROM public.reference_holders WHERE holder_kind = 'legacy_note' AND holder_ref LIKE 'notes/p2a-vault/%'"
  Check ($preRows.Trim() -eq '0') "the pre-change workbench wrote no reference rows ($($preRows.Trim()))"

  # b. the migration, in the :wt image, against the post-change copy of the vault
  $o = Dk run --rm --label $label --network $net -e "DB_HOST=$dbC" -e DB_USER=ob_app_memory -e "DB_PASSWORD=$appPw" `
    -e WIKI_GIT_DIR=/wiki -v "${vaultPost}:/wiki" $tag deno run --allow-net --allow-env --allow-read src/contracts/migrate-references.ts
  $migRc = $script:rc
  Save 'migration-report.json' $o
  $rep = $null
  try { $rep = ($o.Substring($o.IndexOf('{'))) | ConvertFrom-Json } catch { }
  Check (($migRc -eq 0) -and $rep -ne $null) "migrate-references.ts exited $migRc with a report"
  if ($rep) {
    $t = $rep.totals
    Check (($t.refused -eq 0) -and ($t.migrated -eq $notes.Count)) "migration: $($t.migrated)/$($t.notes) notes migrated, $($t.refused) refused"
    Check ($t.references_before -eq $t.references_after) "migration: references before $($t.references_before) = after $($t.references_after) (created $($t.references_created), unresolved citations kept for numbering $($t.unresolved_citations))"
    $uneq = @($rep.notes | Where-Object { $_.before -and ($_.before.added -ne $_.after.added -or $_.before.cited -ne $_.after.cited) })
    Check ($uneq.Count -eq 0) "migration: per note, before == after ($($uneq.Count) differ)"
  }

  # c. what the migration stored
  $q = @"
SELECT count(*),
       count(*) FILTER (WHERE r.provenance <> 'user'),
       count(*) FILTER (WHERE r.pinned_revision <> COALESCE((SELECT max(sr.revision) FROM public.source_revisions sr WHERE sr.source_id = r.source_id), 1)),
       count(*) FILTER (WHERE NOT (r.selectors ? 'quote') OR length(r.selectors #>> '{quote,exact}') = 0
                          OR NOT (r.selectors -> 'quote' ? 'prefix') OR NOT (r.selectors -> 'quote' ? 'suffix')
                          OR NOT (r.selectors ? 'position')),
       count(*) FILTER (WHERE s.content_type = 'pdf' AND NOT (r.selectors ? 'pdf'))
  FROM public.reference_holders h JOIN public.reference_records r ON r.id = h.reference_id
  LEFT JOIN public.sources s ON s.id = r.source_id
 WHERE h.holder_kind = 'legacy_note' AND h.holder_ref LIKE 'notes/p2a-vault/%';
"@
  $o = (Psql $dbC $q).Trim()
  Save 'migration-rows.txt' "total|not user|pin <> current revision|without quote/prefix/suffix/position|pdf without page+quad`n$o"
  $c = $o -split '\|'
  Check (($c.Count -eq 5) -and ([int]$c[0] -gt 200) -and ($c[1] -eq '0') -and ($c[2] -eq '0') -and ($c[3] -eq '0') -and ($c[4] -eq '0')) `
    "stored references: $($c[0]); provenance not user: $($c[1]); pin <> current revision: $($c[2]); without a full quote/position: $($c[3]); pdf without page+quad: $($c[4])"

  # d. the post-change workbench answers the same requests
  Check (Start-Workbench $postName $tag $dbC $vaultPost) "post-change workbench $postName answers /health"
  $o = Client @('capture', "http://${postName}:8000", '/ev/capture-post-change.json') @($notesEnv)
  Check ($script:rc -eq 0) "post-change capture: $o"
  $o = Client @('compare', '/ev/capture-pre-change.json', '/ev/capture-post-change.json')
  Save 'compare-pre-post.log' $o
  Write-Host (Protect-LabText ($o -split "`n" | ForEach-Object { "        $_" } | Out-String)).TrimEnd()
  # (P6a, rw-p6a-resolve: the export is captured, not compared - its rendering is citeproc now;
  # the numbers are compared by the unit and integration tests, the export by run-export-tests.ps1)
  Check ($script:rc -eq 0) 'note-refs: pre-change == post-change for every note'

  # e. diffCheck over the 200-reference note, after every one of its sources moved to revision 3
  $o = Psql $dbC "INSERT INTO public.source_revisions (source_id, revision, content, title, edited_by) SELECT id, 3, content, title, 'fixture' FROM public.sources WHERE id::text LIKE 'f3000000-%'; SELECT count(*) FROM public.source_revisions WHERE revision = 3 AND source_id::text LIKE 'f3000000-%';"
  Check ($o.Trim() -eq '200') "every one of the 200 sources has a revision 3 ($($o.Trim()))"
  $o = Client @('diffcheck', "http://${postName}:8000", $twoHundred, '/ev/diffcheck-network-log.json') @('RUNS=5', 'EXPECT=200', "SENTINEL=$sentinel")
  Save 'diffcheck.log' $o
  Write-Host (Protect-LabText ($o -split "`n" | ForEach-Object { "        $_" } | Out-String)).TrimEnd()
  Check ($script:rc -eq 0) 'diffCheck over 200 references: 5 runs, each < 200 ms, all out of date, no chunk text in the network log'
  $logText = [System.IO.File]::ReadAllText((Join-Path $evStage 'diffcheck-network-log.json'))
  Check (-not $logText.Contains($sentinel) -and -not $logText.Contains('Quoted span')) 'the recorded network log carries no chunk text'

  # f. a note the legacy reader listed differently is refused
  $null = Snap-Engine 'before the refused-vault migration'
  Stage-Vault (Join-Path $ct 'references-vault-refused') $vaultBad
  $o = Dk run --rm --label $label --network $net -e "DB_HOST=$dbC" -e DB_USER=ob_app_memory -e "DB_PASSWORD=$appPw" `
    -e WIKI_GIT_DIR=/wiki -v "${vaultBad}:/wiki" $tag deno run --allow-net --allow-env --allow-read src/contracts/migrate-references.ts
  $badRc = $script:rc
  Save 'migration-refused-report.json' $o
  Check (($badRc -eq 1) -and ($o -match 'notes/bad/duplicate.md') -and ($o -match 'differ before and after')) "a note whose references would differ FAILS the migration (exit $badRc, named)$(if ($badRc -ne 1) { ': ' + $o.Substring(0, [Math]::Min(300, $o.Length)) })"
  if ($badRc -ne 1) { $null = Snap-Engine "the refused-vault migration exited $badRc" }
  $o = (Psql $dbC "SELECT count(*) FROM public.reference_holders WHERE holder_ref = 'notes/bad/duplicate.md'").Trim()
  Check ($o -eq '0') "nothing was written for the refused note ($o rows)"

  # ---------------------------------------------------------------- 7. eleven-router smoke
  $null = Snap-Engine 'before the smoke'
  Write-Host '[7] the eleven-router smoke: pre-change vs :wt workbench on database C (capture, compare in-process, RED, live-data guard)'
  $smoke = Join-Path $repo 'scripts\checks\smoke-workbench-routers.ps1'
  if (Test-Path $smoke) {
    # Captures land HERE (owned by this run, fresh) and reach -Evidence only through the guard.
    $own = Join-Path $env:TEMP "rwp2a-smoke-$rand"
    if (Test-Path $own) { throw "smoke directory $own already exists" }
    New-Item -ItemType Directory -Force $own | Out-Null
    $made.smokeDir = $own
    function Smoke-Capture([string]$dir, [string]$container) {
      # In-process; every capture names its disposable target explicitly (never the defaults).
      # Recorded BEFORE it runs: a capture that fails half-way still has to pass the guard.
      $script:captures += , @($dir, $container)
      # (attempt 3: -Target, verified and fetched by its address on the smoke script's own network;
      # a throw never aborts the run)
      $global:LASTEXITCODE = 0
      try { $o = (& $smoke -Capture $dir -Target $container -Subnet $subnets.smoke -KeyEnv WORKBENCH_KEY *>&1 | Out-String); $rc = $LASTEXITCODE } catch { $o = "THREW: $_"; $rc = -1 }
      Save-Full ('smoke-capture-' + (Split-Path -Leaf $dir) + '.log') "rc=$rc`n$o"
      return @{ out = $o; rc = $rc }
    }
    function Smoke-Compare([string]$x, [string]$y) {
      # In-process with ONE array argument: '-File ... -Compare $a $b' binds $b to -Capture and the
      # script refuses it (exit 2) - attempt 1 of this item used that shape (tester finding F1).
      $o = (& $smoke -Compare @($x, $y) *>&1 | Out-String)
      Save-Full ('smoke-compare-' + (Split-Path -Leaf $x) + '-' + (Split-Path -Leaf $y) + '.log') $o
      return @{ out = $o; rc = $LASTEXITCODE; pass = ([regex]::Matches($o, '(?m)^\s*PASS\s')).Count; fail = ([regex]::Matches($o, '(?m)^\s*FAIL\s')).Count }
    }
    $pre = Join-Path $own 'smoke-pre-change'; $post = Join-Path $own 'smoke-post-change'
    $c1 = Smoke-Capture $pre $baseName
    $c2 = Smoke-Capture $post $postName
    $cmp = Smoke-Compare $pre $post
    Save 'smoke.log' ($c1.out + $c2.out + $cmp.out)
    Check (($c1.rc -eq 0) -and ($c2.rc -eq 0)) "eleven-router smoke: captured from $baseName (pre-change) and $postName (post-change)"
    Check (($cmp.rc -eq 0) -and ($cmp.pass -eq 13) -and ($cmp.fail -eq 0) -and ($cmp.out -match 'all 13 router responses identical')) "eleven-router smoke: pre-change ($BaseSha) vs post-change, compared in-process: $($cmp.pass) PASS, $($cmp.fail) FAIL, rc $($cmp.rc)"
    # RED: a deliberately altered pair must FAIL, so a green compare means something.
    $red = Join-Path $own 'smoke-post-altered'
    Copy-Item -Recurse $post $red
    [System.IO.File]::AppendAllText((Join-Path $red 'notes-list.txt'), 'altered by the run')
    $cr = Smoke-Compare $post $red
    Save 'smoke-red.log' $cr.out
    Check (($cr.rc -eq 1) -and ($cr.fail -eq 1) -and ($cr.pass -eq 12) -and ($cr.out -match 'notes-list: the response changed')) "eleven-router smoke RED: an altered capture FAILS ($($cr.pass) PASS, $($cr.fail) FAIL, rc $($cr.rc))"
    Remove-Item -Recurse -Force $red
    # The LIVE-DATA GUARD (the copy into -Evidence is the evidence gate's, step 9).
    $guardBad = @()
    foreach ($pair in @(@($pre, $baseName), @($post, $postName))) {
      foreach ($x in @(Test-Capture $pair[0] $pair[1])) { $guardBad += "$(Split-Path -Leaf $pair[0]): $x" }
    }
    Save 'smoke-guard.log' ($(if ($guardBad.Count) { $guardBad -join "`n" } else { 'clean: smoke-pre-change, smoke-post-change' }))
    Check ($guardBad.Count -eq 0) "live-data guard: every capture came from this run's fixtures ($($guardBad.Count) violation(s))"
    # RED for the guard: a capture shaped like a live one (a notebook that is not a fixture, a
    # random uuid, oversized, captured from the live target) must be caught.
    $fake = Join-Path $own 'smoke-guard-red'
    Copy-Item -Recurse $post $fake
    $big = 'x' * ($MaxCaptureBytes + 1)
    [System.IO.File]::WriteAllText((Join-Path $fake 'notebooks-list.txt'), "status: 200`ntype: application/json`n`n" +
      '{"notebooks":[{"id":"' + [guid]::NewGuid() + '","name":"Not a fixture","pad":"' + $big + '"}]}' + "`n")
    [System.IO.File]::WriteAllText((Join-Path $fake '_target.txt'), "container: openbrain-workbench`nbase: http://caddy:8446`nlive: True`n")
    $redBad = @(Test-Capture $fake $postName)
    Save 'smoke-guard-red.log' ($redBad -join "`n")
    Check ($redBad.Count -ge 5) "live-data guard RED: a live-shaped capture is caught ($($redBad.Count) violation(s): target, live, size, uuid, notebook)"
    Remove-Item -Recurse -Force $fake
    if ($guardBad.Count -eq 0) {
      $diff = @(Get-ChildItem -File $pre | Where-Object { $_.Name -ne '_target.txt' } | Where-Object {
          [System.IO.File]::ReadAllText($_.FullName) -cne [System.IO.File]::ReadAllText((Join-Path $post $_.Name)) })
      Save 'smoke-diff.txt' ($(if ($diff.Count) { ($diff | ForEach-Object { $_.Name }) -join "`n" } else { '(empty: no response file differs between smoke-pre-change and smoke-post-change)' }))
    } else {
      foreach ($x in $guardBad) { Write-Host "    guard: $x" }
    }
  } else {
    Write-Host "  SKIP  $smoke not found (OB1 checked out alone)"
  }
  Remove-Item $baseSrc, $baseZip -Recurse -Force -ErrorAction SilentlyContinue
} catch {
  Fail "aborted: $_"
} finally {
  Write-Host '[8] teardown'
  Save-Full 'engine-snapshots.log' "== $(Get-Date -Format o) teardown starts (fail so far: $($script:fail))"
  # -v: a container's ANONYMOUS volumes go with it (attempt 1 left one Postgres data volume per
  # database). Each container's volumes are recorded first, so the check below is about OURS:
  # other sessions' disposable runs on the same host create and orphan volumes concurrently.
  $ourVolumes = @()
  foreach ($c in $made.containers) {
    # No double quotes in the template: Windows PowerShell 5.1 strips them from a native argument.
    # Type=Name pairs, filtered here.
    $mounts = Dk inspect -f '{{range .Mounts}}{{.Type}}={{.Name}} {{end}}' $c
    # an already-removed container answers an error text, not names
    if ($script:rc -eq 0) {
      $ourVolumes += @(($mounts -split '\s+') | Where-Object { $_ -match '^volume=[A-Za-z0-9][A-Za-z0-9_.-]+$' } | ForEach-Object { $_.Substring(7) })
    }
    $null = Dk rm -f -v $c
  }
  if ($made.net) { $null = Dk network rm $net }
  if (-not $KeepImages) { foreach ($i in $made.images) { $null = Dk rmi $i } }
  Remove-Item $stage, $vaultPre, $vaultPost, $vaultBad -Recurse -Force -ErrorAction SilentlyContinue
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  $leftNet = (Dk network ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check (($left -eq '') -and ($leftNet -eq '')) "nothing labelled $Id is left (containers: '$left', networks: '$leftNet')"
  $volLeft = @($ourVolumes | Where-Object { $null = Dk volume inspect $_; $script:rc -eq 0 })
  Check (($ourVolumes.Count -gt 0) -and ($volLeft.Count -eq 0)) "no volume of ours is left ($($ourVolumes.Count) recorded, $($volLeft.Count) left: '$($volLeft -join ' ')')"
  # The host-wide view, for the record only (concurrent sessions make it noisy): a new dangling
  # volume that is not one of ours is named, not failed, and never removed by this run.
  $volNew = @(DanglingVolumes | Where-Object { $volBefore -notcontains $_ })
  Write-Host "  INFO  dangling volumes on the host: $($volBefore.Count) before, $(@(DanglingVolumes).Count) after; new during the run: $($volNew.Count) (ours among them: $(@($volNew | Where-Object { $ourVolumes -contains $_ }).Count))"
  $localAfter = LocalSnapshot
  Check (-not (Compare-Object $localBefore $localAfter)) 'no :local image changed'
  # ---------------------------------------------------------------- 9. the evidence gate
  Write-Host '[9] evidence gate'
  $untouched = -not (Test-Path $Evidence) -or @(Get-ChildItem -Force $Evidence).Count -eq 0
  Check $untouched "nothing was written under -Evidence before the guard passed for every capture ($($script:captures.Count) capture(s))"
  $FixtureText = Get-FixtureText @((Join-Path $ct 'fixtures.sql'), (Join-Path $ct 'fixture-vault.ts'))
  $pub = Publish-Evidence $evStage $Evidence $script:captures ${function:Test-Capture} $FixtureUuids $FixtureText
  if ($pub.published) {
    Pass "evidence published after the guard passed for all $($script:captures.Count) capture(s): $($pub.files) item(s), $(@($pub.dropped).Count) dropped (listed in _dropped.txt)"
    foreach ($x in @($pub.dropped)) { Write-Host "  DROPPED  $x" }
    $big = @(Get-ChildItem -Recurse -File $Evidence | Where-Object { $_.Length -gt $EvidenceMaxBytes })
    Check ($big.Count -eq 0) "evidence gate: no published file is over $EvidenceMaxBytes bytes ($($big.Count))"
  } else {
    Fail "evidence WITHHELD: the guard failed for $($pub.violations.Count) capture item(s); nothing was written under -Evidence"
    foreach ($x in $pub.violations) { Write-Host "    guard: $x" }
  }
  Remove-Item $evStage -Recurse -Force -ErrorAction SilentlyContinue
  # the smoke captures were published (or withheld) by the gate above; only now is their directory removed
  if ($made.smokeDir) { Remove-Item $made.smokeDir -Recurse -Force -ErrorAction SilentlyContinue }
}
# rw-lab-mask-wbrole: the end-of-run secret scan over every log the run wrote; a hit fails the run
Write-Host '[10] secret scan'
$null = Assert-LabLogsClean @($fullDir, $Evidence)
Write-Host "evidence: $Evidence"
Write-Host "full logs (not gated, not published): $fullDir"
if ($script:fail) { Write-Host "$($script:fail) check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'
exit 0

# run-lab-secrets-lab.ps1 - rw-lab-mask-wbrole: a SMALL disposable lab (one Postgres, no image build, a few minutes) that proves the lab
# full-logs and evidence carry no generated secret, with the real Use-ObWorkbenchRole.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-lab-secrets-lab.ps1 -Subnet <x.y.z.0/24> [-Id <owner id>] [-BaseRunner <the OLD run-references-tests.ps1>]
#
# What it does, and ONLY this:
#   1. one internal docker network and one Postgres (the REAL initdb chain from docker-compose.yml), ob_app_memory, then the real
#      Use-ObWorkbenchRole (ob_workbench + its generated password, $script:wbRole[db])
#   2. makes the places a lab log can carry that password appear for real, and checks (in memory) that each really carries it:
#      the Postgres server log (a failed ALTER ROLE ... PASSWORD logs its STATEMENT) and `docker inspect` of a container created
#      with -e DB_PASSWORD (the argv/env a failing `docker run` check echoes)
#   3. writes those texts the way the runner's writers do and scans what was written (lab-secrets.ps1 Find-LabSecretHits: file and line, never the value):
#        RED   (-BaseRunner given) the OLD Save-Full, extracted from that file, with its own mask list ($pw, $appPw, $key, $fsKey): the scan MUST find the wbRole password
#        GREEN the shared writers (Write-LabLog / Write-LabFullLog) over the same texts: zero hits, for the wbRole password, the app-role password, the superuser password and the key
#   4. tears down exactly what it created; nothing labelled <Id> is left; no :local image changes
# No live stack, no ai-stack_* / open-brain_* network, no host port, no secret value is ever printed or written unmasked outside this process.
# Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rw-lab-mask-wbrole',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Subnet = '',
  [string]$BaseRunner = '',
  [string]$Evidence = ''
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot; $wb = Split-Path -Parent $ct; $dockerDir = Split-Path -Parent $wb
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$net = "rwlsl-net-$rand"; $db = "rwlsl-db-$rand"; $ctr = "rwlsl-env-$rand"
$script:fail = 0
. (Join-Path $PSScriptRoot 'lab-secrets.ps1')   # born registered: New-LabSecret generates AND registers
$pw = New-LabSecret 'POSTGRES_PASSWORD' 24
$appPw = New-LabSecret 'DB_PASSWORD (ob_app_memory)' 24
$key = New-LabSecret 'WORKBENCH_KEY' 32 hex
$fsKey = New-LabSecret 'RESEARCH_FILE_SCORER_KEY' 32 hex
$work = Join-Path $env:TEMP "rwlsl-$rand"
if (-not $Evidence) { $Evidence = Join-Path $work 'evidence' }
$fullDir = $Evidence.TrimEnd([char]92, '/') + '-full-logs'
$evStage = Join-Path $work 'stage'; $stage = Join-Path $work 'initdb'; $baseFull = Join-Path $work 'base-full-logs'
New-Item -ItemType Directory -Force $work, $evStage, $stage, $fullDir, $baseFull | Out-Null

function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
. (Join-Path $PSScriptRoot 'lab-docker.ps1')
function Dk { $a = [string[]]@($args | ForEach-Object { $_ }); Invoke-LabEngineRetry $a { $o = (& docker @a 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o } }
$script:wbRole = @{}
function LocalSnapshot { (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim() -split "`r?`n" | Sort-Object }

Write-Host "== rw-lab-mask-wbrole lab  owner=$Id  net=$net"
$null = Dk version --format '{{.Server.Version}}'
if ($script:rc -ne 0) { Write-Host 'docker is not reachable'; exit 2 }
$localBefore = LocalSnapshot
$madeNet = $false; $madeC = @()
try {
  Write-Host '[1] network, Postgres with the real initdb chain, ob_app_memory, Use-ObWorkbenchRole'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  foreach ($m in $rx.Matches($compose)) { Copy-Item (Join-Path $dockerDir $m.Groups[1].Value) (Join-Path $stage $m.Groups[2].Value) }
  $null = Dk network create --driver bridge --internal --subnet $Subnet --label $label $net
  Check ($script:rc -eq 0) "network $net created (internal, labelled, $Subnet)"
  if ($script:rc -ne 0) { throw 'network' }
  $madeNet = $true
  $null = Dk run -d --name $db --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  if ($script:rc -ne 0) { Fail "postgres $db did not start"; throw 'db' }
  $madeC += $db
  for ($i = 0; $i -lt 150; $i++) {
    if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }
    if ((Dk inspect -f '{{.State.Running}}' $db) -ne 'true') { break }
    Start-Sleep -Seconds 2
  }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) "$db has ob_app_memory"
  . (Join-Path $ct 'ob-workbench-role.ps1')
  $script:wbRole[$db] = Use-ObWorkbenchRole $appPw
  $wbPw = $script:wbRole[$db].pw
  Check ($script:wbRole[$db].role -eq 'ob_workbench' -and $wbPw.Length -eq 24) "the lab has an ob_workbench role with a generated password (length $($wbPw.Length)); it is NOT in the runner's own secret list"

  Write-Host '[2] texts a lab log can carry (each verified, in memory, to really carry the password)'
  # (a) a failing ALTER ROLE: the server log's STATEMENT line carries the statement
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c "ALTER ROLE ob_workbench PASSWORD '$wbPw' VALID UNTIL 'not-a-date'"
  $serverLog = Dk logs --tail 60 $db
  Check ($serverLog.Contains($wbPw)) 'the Postgres server log (docker logs) of a failed ALTER ROLE ... PASSWORD echoes the role password (the precondition for a leak)'
  # (b) the env/argv of a container made with -e DB_PASSWORD=<role pw>: what a failing `docker run` check shows
  $null = Dk create --name $ctr --label $label --network $net -e "DB_USER=ob_workbench" -e "DB_PASSWORD=$wbPw" -e "WORKBENCH_KEY=$key" -e "RESEARCH_FILE_SCORER_KEY=$fsKey" $PgImage
  if ($script:rc -eq 0) { $madeC += $ctr }
  $envText = Dk inspect -f '{{.Config.Env}}' $ctr
  Check ($envText.Contains($wbPw)) '`docker inspect` of a container created with -e DB_PASSWORD echoes the role password'
  $texts = [ordered]@{
    'server-log.log'  = $serverLog
    'inspect-env.log' = $envText
    'psql-argv.log'   = "docker exec $db psql -c `"ALTER ROLE ob_workbench PASSWORD '$wbPw'`" ; superuser POSTGRES_PASSWORD=$pw ; app role $appPw ; key $key ; scorer $fsKey"
  }

  Write-Host '[3] RED: the OLD Save-Full (its own mask list) over the same texts'
  if ($BaseRunner) {
    $src = [System.IO.File]::ReadAllText($BaseRunner) -replace "`r`n", "`n"   # a file saved by PowerShell 5.1 has CRLF
    $fm = [regex]::Match($src, '(?s)function Save-Full\(\[string\]\$name, \[string\]\$text\) \{.*?\n\}\n')
    Check $fm.Success 'the old Save-Full was read from -BaseRunner'
    if ($fm.Success) {
      $fullDir0 = $fullDir; $fullDir = $baseFull
      Invoke-Expression $fm.Value
      foreach ($k in $texts.Keys) { Save-Full $k $texts[$k] }
      $fullDir = $fullDir0
      $h = @(Find-LabSecretHits @($baseFull))
      $byRole = @($h | Where-Object { $_.Rule -eq 'value' })
      foreach ($x in $h) { Write-Host "    RED hit: $(Split-Path $x.File -Leaf):$($x.Line) rule=$($x.Rule)" }
      Check ($byRole.Count -ge 1) "RED: the old writer leaves the generated secret(s) in its full-logs directory ($($byRole.Count) by-value hit(s), $($h.Count) in all)"
      # which secret: by value, by name (names only)
      foreach ($pair in @(@('ob_workbench role password', $wbPw), @('ob_app_memory password', $appPw), @('superuser password', $pw), @('WORKBENCH_KEY', $key), @('RESEARCH_FILE_SCORER_KEY', $fsKey))) {
        $inOld = @(Get-ChildItem $baseFull -File | Where-Object { [System.IO.File]::ReadAllText($_.FullName).Contains($pair[1]) }).Count
        Write-Host "    RED detail: old writer, $($pair[0]): present in $inOld file(s)"
      }
    }
  } else { Write-Host '  (no -BaseRunner: the RED step is skipped)' }

  Write-Host '[4] GREEN: the shared writers over the same texts'
  foreach ($k in $texts.Keys) { Write-LabLog $evStage $k $texts[$k]; Write-LabFullLog $fullDir $k $texts[$k] }
  New-Item -ItemType Directory -Force $Evidence | Out-Null
  Add-LabLogDir $Evidence   # the directory published to, as the runners register theirs
  Copy-Item (Join-Path $evStage '*') $Evidence -Recurse -Force
  $files = @(Get-ChildItem $fullDir, $Evidence -File)
  Check ($files.Count -ge 6) "the shared writers wrote $($files.Count) log files (full-logs + evidence)"
  $leakNames = @(@('ob_workbench role password', $wbPw), @('ob_app_memory password', $appPw), @('superuser password', $pw), @('WORKBENCH_KEY', $key), @('RESEARCH_FILE_SCORER_KEY', $fsKey) | Where-Object {
      $v = $_[1]; @($files | Where-Object { [System.IO.File]::ReadAllText($_.FullName).Contains($v) }).Count -gt 0 } | ForEach-Object { $_[0] })
  Check ($leakNames.Count -eq 0) "GREEN: none of the five generated secrets is in any file of the full-logs or evidence directory (leaking: $($leakNames -join ', '))"
  Remove-Item $evStage -Recurse -Force -ErrorAction SilentlyContinue   # as the runners do after the gate: the staging directory is published (copied to $Evidence) and gone
  $null = Assert-LabLogsClean @($fullDir, $Evidence)
  Check ((Get-Content -Raw (Join-Path $fullDir 'server-log.log')) -match 'STATEMENT:\s+ALTER ROLE ob_workbench PASSWORD ''\*\*\*''') 'GREEN: the masked server log still shows the statement (the line is kept, only the value is ***)'
} finally {
  Write-Host '[5] teardown'
  foreach ($c in $madeC) { $null = Dk rm -f -v $c }
  if ($madeNet) { $null = Dk network rm $net }
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  $leftNet = (Dk network ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check (($left -eq '') -and ($leftNet -eq '')) "nothing labelled $Id is left (containers: '$left', networks: '$leftNet')"
  Check (-not (Compare-Object $localBefore (LocalSnapshot))) 'no :local image changed'
  Remove-Item $stage, $evStage -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host "evidence: $Evidence"
Write-Host "full logs: $fullDir"
if ($script:fail) { Write-Host "$($script:fail) check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'
exit 0

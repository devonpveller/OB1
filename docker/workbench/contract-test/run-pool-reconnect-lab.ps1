# run-pool-reconnect-lab.ps1 - rw-wb-db-pool-reconnect: the lab DB restarts under a running workbench; the workbench must recover with NO restart of its own,
# and its container health must follow /health's db field. Cut from run-attention-tests.ps1 (same shim rules, same labels, same initdb chain).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-pool-reconnect-lab.ps1 -Id wt-<id> -Subnet <x.y.z.0/24>
#       [-SrcDir <workbench src dir to run>] [-ComposeFile <docker-compose.yml whose openbrain-workbench healthcheck is used>]
#       [-Overlay <host file>=<path under src, e.g. db/pool.ts> ...: files mounted over the source under test = a mutant]
#       [-HealthCmd <shell string run as the container healthcheck instead of the compose one = a mutant>] [-Bound 30] [-Out <dir>] [-Label green]
#
# Default -SrcDir / -ComposeFile = this tree (the FIX). For the RED run on the base tree: `git -C OB1 archive <base> docker/workbench/src docker/docker-compose.yml`
# into a scratch dir and pass its src and compose file. The image is openbrain-workbench:wt-<short> (contract-test/pool-reconnect-lab.Dockerfile: the dependency
# cache only; the source under test is mounted over /app/src).
#
# What it does, against ONE lab DB container and ONE lab workbench (both labelled ai-stack.harness.owner=<Id>, on an --internal network of its own):
#   [A] baseline: /health db:true, notebooks and settings answer 200, container health "healthy"
#   [B] restart 1 = docker stop (outage held) + docker start: db:false is seen; the container health must go "unhealthy" while db is false and the
#       healthcheck command (the compose one) must exit non-zero; after the DB is ready again db:true + both reads 200 within -Bound seconds, and
#       the container is "healthy" again within 40 s. No request after the first full success may fail (10 further rounds).
#   [C] restart 2 = docker restart, with a request sent at the same moment (in flight): it must answer (any status) within 12 s, then the same recovery.
#   [U] -Phases uploads (rw-upload-pool-reconnect): the UPLOAD STORE's own database connection (its worker thread) and the upload sessions, over HTTP and over the
#       real src/util/upload_store.ts (contract-test/upload-lab-probe.ts runs inside the workbench container): a held outage (docker stop, -OutageSeconds), a silent
#       database (pause), a save whose statement hangs (pause, -HangSeconds: the worker is replaced), a restart in the middle of a 200 MB save (atomic: no job row
#       without its bytes, none twice), upload sessions cut at a piece and while the file is joined, /health's `uploads` field (-NoHealthField on the base tree), and
#       the speed of 10 and 200 MB (-SpeedSizes, -SpeedRuns). The workbench gets --cpus 3 --memory 4g, a tmpfs upload volume and the identity header.
# The healthcheck timing of the lab container is compressed (interval 3 s, retries 2, timeout 5 s) - the COMMAND is the compose one, parsed from -ComposeFile.
# A docker shim refuses published ports, other networks, :local images, 192.168.x, ai-stack_/open-brain_ names, and any stop/start/restart/kill/rm/exec on a
# container that is not this run's. Never touches the live stack. Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rw-wb-db-pool-reconnect',
  [string]$Subnet = '',
  [string]$Ct = $PSScriptRoot,
  [string]$SrcDir = '',
  [string]$ComposeFile = '',
  [string[]]$Overlay = @(),
  [string]$HealthCmd = '',
  [int]$Bound = 30,
  [string[]]$Phases = @('restart', 'burst', 'inflight'),
  [string]$BurstSizes = '30,60',
  [int]$BurstRuns = 3,
  [int]$InflightCycles = 8,
  [int]$SilentSeconds = 60,
  [int]$StartDownSeconds = 30,
  [int]$InflightBoundMs = 25000,   # rw-db-query-timeout: 12500 = the 10 s statement limit, the 1.5 s the client waits for the server, and a second
  [int]$WriteBoundMs = 27000,      # rw-db-query-timeout (v16 landing B1): a WRITE or COMMIT on a frozen database is answered after limits.ts WRITE_ANSWER_MS (25 s), not at 11.5 s: reads keep -InflightBoundMs
  [int]$FrozenCycles = 3,
  [int]$FrozenSeconds = 450,       # the long frozen run: sockets counted over at least 7 minutes
  [int]$OutageSeconds = 60,
  [int]$HangSeconds = 130,
  [int]$SpeedRuns = 3,
  [string]$SpeedSizes = '10,200',
  [string]$UploadSteps = 'U0,U1,U2,U3,U4,U5,U6,U7',
  [string]$AbBaseSrc = '',
  [switch]$NoHealthField,
  [switch]$Trace,
  [string]$Label = 'run',
  [string]$Out = (Join-Path $env:TEMP 'pool-reconnect-lab-out'),
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b'
)
$ErrorActionPreference = 'Continue'
$Phases = @($Phases | ForEach-Object { $_ -split ',' })   # -File passes -Phases burst,inflight as one string
$BurstSizeList = @($BurstSizes -split ',' | ForEach-Object { [int]$_ })
. (Join-Path $Ct 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
$wb = Split-Path -Parent $Ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
if (-not $SrcDir) { $SrcDir = Join-Path $wb 'src' }
if (-not $ComposeFile) { $ComposeFile = Join-Path $dockerDir 'docker-compose.yml' }
$labelKv = "ai-stack.harness.owner=$Id"
$short = ($Id -replace '^wt-', '')
function Rand([int]$n) { -join ((48..57 + 97..102) | Get-Random -Count $n | ForEach-Object { [char]$_ }) }
$Pfx = "rwpool-$(Rand 6)"
$net = "$Pfx-net"; $db = "$Pfx-db"; $wbc = "$Pfx-wb"
$wbTag = "openbrain-workbench:wt-$short"
$pw = Rand 24; $key = Rand 32
New-Item -ItemType Directory -Force $Out | Out-Null
$stage = Join-Path $env:TEMP "$Pfx-initdb"; $vault = Join-Path $env:TEMP "$Pfx-vault"
New-Item -ItemType Directory -Force $vault | Out-Null
$script:fail = 0
$script:made = @{ net = $false; containers = @(); dirs = @($stage, $vault) }
$script:log = New-Object System.Collections.ArrayList
function Say([string]$m) { Write-Host $m; [void]$script:log.Add($m) }
function Pass([string]$m) { Say "  PASS  $m" }
function Fail([string]$m) { Say "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Test-LabDockerArgs([string[]]$a) {
  $all = ($a -join ' ')
  if ($a.Count -and $a[0] -eq 'compose') { return 'compose' }
  if ($all -match '192\.168\.') { return '192.168' }
  if ($all -match '(^|[\s=:/])(ai-stack_|open-brain_)') { return 'ai-stack_/open-brain_ name' }
  for ($i = 0; $i -lt $a.Count; $i++) {
    $x = $a[$i]
    if ($x -match '^(-p|-P|--publish|--publish-all)$' -or $x -match '^--publish(-all)?=' -or $x -match '^-p\d') { return 'published port' }
    if ($x -match '^--net(work)?$') { $v = $a[$i + 1]; if ($v -ne $net -and $v -ne 'none') { return "network $v" } }
    if ($x -match '(^|[/=])[^ ]*:local$' -and $a[0] -notin @('images', 'image')) { return ':local image' }
  }
  # the restart family and exec only ever act on this run's own containers
  if ($a.Count -ge 2 -and $a[0] -in @('stop', 'start', 'restart', 'kill', 'rm', 'exec', 'pause', 'unpause')) {
    $names = @($a[1..($a.Count - 1)] | Where-Object { $_ -notmatch '^-' -and $_ -notmatch '^\d+$' })
    if (-not $names.Count -or $names[0] -notlike "$Pfx-*") { return "container $($names[0]) is not this run's" }
  }
  if ($a.Count -ge 2 -and $a[0] -eq 'network' -and $a[1] -eq 'create') {
    if ($a -notcontains '--internal') { return 'not internal' }
    if ($all -notmatch [regex]::Escape("--subnet $($subnets.run)")) { return 'not the pinned subnet' }
  }
  if ($a.Count -ge 2 -and $a[0] -eq 'network' -and $a[1] -eq 'rm' -and $a[2] -ne $net) { return "network $($a[2]) is not this run's" }
  return ''
}
. (Join-Path $PSScriptRoot 'lab-docker.ps1')
function Lab-Docker([int]$TimeoutSec, [string[]]$a) {
  $why = Test-LabDockerArgs $a
  if ($why) { Say "  SHIM REFUSED: $why  (docker $($a -join ' '))"; $script:rc = 2; $script:fail++; return "REFUSED: $why" }
  return (Invoke-LabDockerProc $TimeoutSec $a)
}
function Dk { Lab-Docker 300 ([string[]]@($args | ForEach-Object { $_ })) }
function Now { [Diagnostics.Stopwatch]::GetTimestamp() }
function Secs($t0) { [Math]::Round(([Diagnostics.Stopwatch]::GetTimestamp() - $t0) / [Diagnostics.Stopwatch]::Frequency, 1) }
function Probe([int]$CapMs = 15000) {
  $o = Lab-Docker (($CapMs / 1000) + 25) @('exec', $wbc, 'env', "PROBE_CAP_MS=$CapMs", 'deno', 'run', '--allow-net', '--allow-env', '/ct/pool-reconnect-probe.js')
  try { return ($o | ConvertFrom-Json) } catch { Say "    probe failed (rc $($script:rc)): $(([string]$o).Substring(0, [Math]::Min(200, ([string]$o).Length)))"; return [pscustomobject]@{ db = $null; h = @{ s = -1; ms = 0; b = "probe failed: $o" }; n = @{ s = -1; ms = 0; b = '' }; s = @{ s = -1; ms = 0; b = '' } } }
}
function Probe-Ok($p) { return ($p.db -eq $true -and $p.n.s -eq 200 -and $p.s.s -eq 200) }
function Probe-Line($p) { "db=$($p.db) health=$($p.h.s)/$($p.h.ms)ms notebooks=$($p.n.s)/$($p.n.ms)ms settings=$($p.s.s)/$($p.s.ms)ms [$(($p.n.b -replace '\s+', ' ').Substring(0, [Math]::Min(70, $p.n.b.Length)))]" }
function Health-State { (Dk inspect --format '{{.State.Health.Status}}' $wbc).Trim() }
function Wait-DbReady([int]$tries = 60) {
  for ($i = 0; $i -lt $tries; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { return $true }; Start-Sleep -Milliseconds 500 }
  return $false
}
# the compose healthcheck command, as a shell string (the lab container runs it through --health-cmd)
function Get-ComposeHealthCmd([string]$File) {
  $txt = Get-Content -Raw $File
  # stays inside the service: no line starting with a two-space key may come between the service header and its healthcheck; comment lines may precede test:
  $m = [regex]::Match($txt, '(?ms)^  openbrain-workbench:[ \t]*\r?\n(?:(?!^  [A-Za-z#]).)*?^    healthcheck:[ \t]*\r?\n(?:[ \t]*#[^\r\n]*\r?\n)*[ \t]*test:[ \t]*(\[[^\r\n]*\])')
  if (-not $m.Success) { return $null }
  $arr = $m.Groups[1].Value | ConvertFrom-Json
  if ($arr[0] -ne 'CMD') { return $null }
  $js = $arr[3]
  if ($js -match '["$`\\]') { return $null }
  return "deno eval `"$js`""
}
# one restart cycle's recovery: from the moment the DB answers again, rounds of Probe until Probe-Ok or the bound; then 10 more rounds that must all be Probe-Ok
function Measure-Recovery([string]$name) {
  $t0 = Now; $ok = $false; $rounds = 0
  while ((Secs $t0) -lt $Bound) {
    $p = Probe; $rounds++
    if ($rounds -le 3 -or (Probe-Ok $p)) { Say "    [$name +$(Secs $t0)s] $(Probe-Line $p)" }
    if (Probe-Ok $p) { $ok = $true; break }
    Start-Sleep -Milliseconds 700
  }
  $took = Secs $t0
  Check $ok "$name : db:true and both authenticated reads 200 within ${Bound}s of the database answering again (took ${took}s, $rounds rounds)"
  if ($ok) {
    $bad = 0
    for ($i = 0; $i -lt 10; $i++) { $p = Probe; if (-not (Probe-Ok $p)) { $bad++; Say "    after recovery: $(Probe-Line $p)" } }
    Check ($bad -eq 0) "$name : no request after the first full success failed (10 further rounds, $bad failed)"
  } else {
    $p = Probe; Say "    still: $(Probe-Line $p)"
  }
  return $ok
}

try {
  Say "== pool-reconnect lab [$Label]  owner=$Id  net=$net  ($($subnets.run))  bound=${Bound}s"
  Say "  OB1 $((& git -C $ob1 rev-parse HEAD).Trim())  src=$SrcDir  compose=$ComposeFile  overlay=$(if ($Overlay.Count) { $Overlay -join ',' } else { '-' })"
  $hc = if ($HealthCmd) { $HealthCmd } else { Get-ComposeHealthCmd $ComposeFile }
  Check ($null -ne $hc) 'the openbrain-workbench healthcheck was parsed from the compose file'
  if ($null -eq $hc) { throw 'healthcheck' }
  Say "  healthcheck command: $hc"
  Check ((Test-Path (Join-Path $SrcDir 'main.ts'))) 'the source dir under test has main.ts'

  Say '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check ($chain.Count -gt 10) "initdb chain staged ($($chain.Count) migrations)"

  Say '[2] the internal network'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $labelKv $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true
  $null = Dk image inspect $wbTag
  Check ($script:rc -eq 0) "image $wbTag present"
  if ($script:rc -ne 0) { throw 'image' }

  Say '[3] the lab database and workbench'
  $dbLimits = if ($Phases -contains 'uploads') { @('--cpus', '3', '--memory', '4g') } else { @('--cpus', '2', '--memory', '3g') }   # rw-db-query-timeout: a limit on every lab container
  $o = Dk run -d --name $db --label $labelKv @dbLimits --network $net --network-alias openbrain-db -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  if ($script:rc -ne 0) { Fail "db did not start: $o"; throw 'db' }
  $script:made.containers += $db
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  Check (Wait-DbReady) 'the lab database ran the initdb chain and answers'
  # the DB's own container restart policy is none: a plain `docker restart` brings it back with its data volume
  $wbArgs = @('run', '-d', '--name', $wbc, '--label', $labelKv, '--network', $net, '--network-alias', 'openbrain-workbench',
    '--health-cmd', $hc, '--health-interval', '3s', '--health-timeout', '5s', '--health-retries', '2', '--health-start-period', '0s',
    '-e', 'PORT=8000', '-e', "WORKBENCH_KEY=$key", '-e', "DB_HOST=$db", '-e', 'DB_USER=postgres', '-e', "DB_PASSWORD=$pw", '-e', 'OPEN_BRAIN_URL=http://unreachable.invalid',
    '-e', 'EMBEDDING_API_BASE=http://unreachable.invalid/v1', '-e', 'EXTRACT_URL=http://unreachable.invalid', '-e', 'WIKI_GIT_DIR=/wiki', '-e', 'WIKI_ASSETS_DIR=/wiki/assets',
    '-e', 'CONTRACT_MOUNTS_ROOT=/mounts', '-e', 'RESEARCH_URL=http://unreachable.invalid', '-e', 'RESEARCH_WORKSPACE_KEY=lab',
    '-v', "${SrcDir}:/app/src:ro", '-v', "${Ct}:/ct:ro", '-v', "$(Join-Path $ob1 'recipes'):/recipes:ro", '-v', "${vault}:/wiki")
  if ($Trace) { $wbArgs += @('-e', 'DB_POOL_TRACE=1') }
  if ($Phases -contains 'uploads') {
    # rw-upload-pool-reconnect: limits for every container of the run's workbench, the identity header the upload routes read, a tmpfs for the pieces (counts against --memory)
    $wbArgs = @($wbArgs[0..1] + @('--cpus', '3', '--memory', '4g', '--tmpfs', '/uploads:rw,size=1500m,mode=1777') + $wbArgs[2..($wbArgs.Count - 1)])
    $wbArgs += @('-e', 'WORKSPACE_IDENTITY_HEADER=X-Test-Sub', '-e', 'UPLOAD_DIR=/uploads')
    if ($AbBaseSrc) { $wbArgs += @('-v', "${AbBaseSrc}:/base/src:ro") }
  }
  foreach ($ov in $Overlay) { $kv = $ov -split '=', 2; $wbArgs += @('-v', "$($kv[0]):/app/src/$($kv[1]):ro") }
  if ($Phases -notcontains 'uploads') { $wbArgs = @($wbArgs[0..1] + @('--cpus', '2', '--memory', '2g') + $wbArgs[2..($wbArgs.Count - 1)]) }   # rw-db-query-timeout
  $wbArgs += @($wbTag, 'deno', 'run', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-run', 'src/main.ts')
  $startDown = $Phases -contains 'startdown'
  if ($startDown) {
    Say '[S0] the workbench will START while the database is down; interrupted work is seeded first'
    $seed = "insert into public.import_jobs (status) values ('embedding'); insert into public.upload_sessions (owner_sub, actor_sub, filename, size, sha256, state) values ('o', 'a', 'f.txt', 1, repeat('0', 64), 'finishing');"
    $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $seed
    Check ($script:rc -eq 0) 'seeded: one import job in "embedding", one upload session "finishing"'
    $null = Dk stop -t 10 $db
  }
  $o = Lab-Docker 120 $wbArgs
  if ($script:rc -ne 0) { Fail "workbench did not start: $o"; throw 'wb' }
  $script:made.containers += $wbc

  if ($startDown) {
    Say "[S] the database stays down for $StartDownSeconds s while the workbench starts"
    $t0 = Now; $unh = $false; $listenedEarly = $false
    while ((Secs $t0) -lt $StartDownSeconds) {
      Start-Sleep -Seconds 3
      $null = Lab-Docker 20 @('exec', $wbc, 'deno', 'eval', "try{await fetch('http://localhost:8000/health');Deno.exit(0)}catch{Deno.exit(1)}")
      if ($script:rc -eq 0) { $listenedEarly = $true }
      if ((Health-State) -eq 'unhealthy') { $unh = $true }
    }
    Check (-not $listenedEarly) 'while the database is down nothing listens (no request can see an interrupted job before the sweep)'
    Check ($unh) 'and the container reads unhealthy meanwhile (not healthy: nobody listens)'
    $lg = (Dk logs $wbc) -join "`n"
    Check ($lg -match 'the database cannot be used yet: .+; waiting for it before the start-up clean-up') 'the log says why the database cannot be used yet, and that the workbench is waiting for it'
    Check (([regex]::Matches($lg, 'the database cannot be used yet')).Count -eq 1) 'and says it once'
    Check ($lg -notmatch [regex]::Escape($pw)) 'and the log holds no password'
    Check ((Dk inspect --format '{{.RestartCount}} {{.State.Running}}' $wbc).Trim() -eq '0 true') 'the container was not restarted while it waited'
    Say '[S2] the database comes back'
    $null = Dk start $db
    Check (Wait-DbReady) 'the lab database is ready again'
    $t1 = Now; $served = $false
    while ((Secs $t1) -lt 40) { $p = Probe; if ($p.db -eq $true) { $served = $true; break }; Start-Sleep -Seconds 1 }
    Check $served "the workbench listens and answers db:true within 40 s of the database ($(Secs $t1) s)"
    $lg = (Dk logs $wbc) -join "`n"
    Check ($lg -match 'the database can be used after') 'the log says the database can be used'
    Check ($lg -match '\[intake\] 1 job\(s\) interrupted by the restart marked failed') 'the clean-up of interrupted imports ran once'
    Check ($lg -match '\[uploads\] 1 finish\(es\) interrupted by the restart reopened') 'the recovery of interrupted uploads ran once'
    Check ($lg -notmatch 'the start-up sweep failed|the start-up recovery failed') 'neither start-up step failed'
    $nj = (Dk exec $db psql -U postgres -d openbrain -X -A -t -c "select count(*) from public.import_jobs where status = 'failed'").Trim()
    $nu = (Dk exec $db psql -U postgres -d openbrain -X -A -t -c "select count(*) from public.upload_sessions where state = 'open'").Trim()
    Check ($nj -eq '1' -and $nu -eq '1') "the interrupted import is failed ($nj) and the interrupted upload is reopened ($nu): Retry / Cancel are offered again"
    Check ((Dk inspect --format '{{.RestartCount}}' $wbc).Trim() -eq '0') 'the container was never restarted'
  }
  if (-not $startDown) {
  Say '[A] baseline'
  $up = $false
  for ($i = 0; $i -lt 60; $i++) { $p = Probe; if (Probe-Ok $p) { $up = $true; break }; Start-Sleep -Seconds 2 }
  Say "    $(Probe-Line $p)"
  Check $up 'baseline: db:true, notebooks 200, settings 200'
  if (-not $up) { Say ((Dk logs --tail 30 $wbc) -join "`n"); throw 'baseline' }
  $st = ''; for ($i = 0; $i -lt 30; $i++) { $st = Health-State; if ($st -eq 'healthy') { break }; Start-Sleep -Seconds 1 }
  Check ($st -eq 'healthy') "baseline: container health is healthy ($st)"
  $wbStart = (Dk inspect --format '{{.State.StartedAt}}' $wbc).Trim()

  if ($Phases -contains 'restart') {
  Say '[B] restart 1: docker restart of the database (down for a moment); NO request is sent while it is down, so the pool still holds the old sockets'
  $null = Dk restart -t 10 $db
  $r = Wait-DbReady
  Check $r 'the lab database is ready again'
  $rec1 = Measure-Recovery 'restart 1'
  $st = ''; $t1 = Now
  while ((Secs $t1) -lt 40) { $st = Health-State; if ($st -eq 'healthy') { break }; Start-Sleep -Seconds 1 }
  Check ($st -eq 'healthy') "the container is healthy after restart 1 (state '$st')"

  Say '[C] restart 2: the database is stopped (a request in flight at that moment) and held down, then started'
  $sw = Now
  $pr = Start-Process -FilePath docker -ArgumentList @('stop', '-t', '10', $db) -PassThru -WindowStyle Hidden
  $inflight = Probe 30000
  $infMs = [Math]::Max([int]$inflight.n.ms, [int]$inflight.s.ms)
  Say "    in flight (+$(Secs $sw)s): $(Probe-Line $inflight)"
  # a query() with no read limit that lands while the database is shutting down can wait until the database's socket closes (seen: up to the end of docker stop, ~16 s); it must not wait for good
  Check ($infMs -lt $InflightBoundMs -and $inflight.n.s -ne -1) "the in-flight request answered (success or clean failure) in ${infMs} ms, i.e. when the database's sockets closed, not never (< $InflightBoundMs ms)"
  $null = $pr.WaitForExit(60000)
  $t0 = Now; $sawFalse = $false
  for ($i = 0; $i -lt 12; $i++) { $p = Probe; if ($p.db -eq $false) { $sawFalse = $true; Say "    [outage +$(Secs $t0)s] $(Probe-Line $p)"; break }; Start-Sleep -Milliseconds 700 }
  Check $sawFalse 'during the outage /health answers db:false'
  $null = Lab-Docker 40 @('exec', $wbc, 'sh', '-c', $hc)
  $hcRcDown = $script:rc
  Check ($hcRcDown -ne 0) "the compose healthcheck command exits non-zero while db is false (exit $hcRcDown)"
  $st = ''; $t1 = Now
  while ((Secs $t1) -lt 30) { $st = Health-State; if ($st -eq 'unhealthy') { break }; Start-Sleep -Seconds 1 }
  Check ($st -eq 'unhealthy') "the container goes unhealthy while db is false (state '$st' after $(Secs $t1)s of polling)"
  # a held outage with requests arriving: more failed connects than the pool has slots (8)
  for ($i = 0; $i -lt 6; $i++) { $null = Probe }
  $null = Dk start $db
  $r = Wait-DbReady
  Check $r 'the lab database is ready again'
  $rec2 = Measure-Recovery 'restart 2'
  $null = Lab-Docker 40 @('exec', $wbc, 'sh', '-c', $hc)
  Check ($script:rc -eq 0) "the compose healthcheck command exits 0 once db is true (exit $($script:rc))"
  $st = ''; $t1 = Now
  while ((Secs $t1) -lt 40) { $st = Health-State; if ($st -eq 'healthy') { break }; Start-Sleep -Seconds 1 }
  Check ($st -eq 'healthy') "the container is healthy again after restart 2 (state '$st' after $(Secs $t1)s)"
  }

  # one burst: N concurrent requests inside the workbench container; returns the parsed JSON (answered/hung/error/maxMs)
  function Burst([int]$n, [int]$capMs, [string]$kind, [string]$outFile) {
    $a = @('exec', $wbc, 'env', "N=$n", "CAP=$capMs", "KIND=$kind", 'deno', 'run', '--allow-net', '--allow-env', '/ct/pool-reconnect-burst.js')
    return (Start-Process -FilePath docker -ArgumentList $a -PassThru -WindowStyle Hidden -RedirectStandardOutput $outFile)
  }
  function Burst-Result($proc, [string]$outFile, [int]$waitMs) {
    $null = $proc.WaitForExit($waitMs)
    try { return ((Get-Content -Raw $outFile) | ConvertFrom-Json) } catch { return [pscustomobject]@{ n = 0; answered = 0; hung = -1; error = -1; maxMs = 0 } }
  }
  if ($Phases -contains 'burst') {
    Say "[F] more concurrent requests than pool slots across an outage: sizes $($BurstSizeList -join ',') x $BurstRuns runs (the database is stopped; started 5 s into the burst)"
    foreach ($n in $BurstSizeList) {
      for ($run = 1; $run -le $BurstRuns; $run++) {
        $null = Dk stop -t 10 $db
        $of = Join-Path $env:TEMP "$Pfx-burst-$n-$run.json"
        $bp = Burst $n 45000 'mix' $of
        Start-Sleep -Seconds 5
        $null = Dk start $db
        $res = Burst-Result $bp $of 60000
        Say "    burst $n run ${run}: answered=$($res.answered) hung=$($res.hung) error=$($res.error) maxMs=$($res.maxMs)"
        Check ($res.n -eq $n -and $res.hung -eq 0 -and $res.maxMs -lt 25000) "burst of $n (run $run): every request answered, none hung, the last in $($res.maxMs) ms (< 25000)"
        $r = Wait-DbReady
        $null = Measure-Recovery "burst $n run $run"
      }
    }
  }
  if ($Phases -contains 'inflight') {
    Say "[G] one request in flight at the moment the database stops, $InflightCycles cycles (the timing varies: 6 ms in some runs, a hang in others)"
    $ms = @()
    for ($cy = 1; $cy -le $InflightCycles; $cy++) {
      $pr = Start-Process -FilePath docker -ArgumentList @('stop', '-t', '10', $db) -PassThru -WindowStyle Hidden
      Start-Sleep -Milliseconds (($cy % 8) * 400)
      # the same three sequential requests the restart phase sends (health, a pool read, a contract read), each capped at 30 s
      $inflight = Probe 30000
      $res = [pscustomobject]@{ hung = @($inflight.h, $inflight.n, $inflight.s | Where-Object { $_.s -eq 0 }).Count; maxMs = [Math]::Max([Math]::Max([int]$inflight.h.ms, [int]$inflight.n.ms), [int]$inflight.s.ms) }
      $ms += [int]$res.maxMs
      Say "    cycle ${cy}: $(Probe-Line $inflight)"
      Check ($res.hung -eq 0 -and $res.maxMs -lt $InflightBoundMs) "in-flight cycle $cy answered in $($res.maxMs) ms (< $InflightBoundMs, not hung)"
      $null = $pr.WaitForExit(60000)
      $null = Dk start $db
      $null = Wait-DbReady
      $null = Measure-Recovery "inflight cycle $cy"
    }
    Say "    in-flight times (ms): $($ms -join ', ')"
  }

  if ($Phases -contains 'frozen') {
    # rw-db-query-timeout. The database PROCESS is frozen (docker pause): sockets stay open, nothing is ever answered. The pool holds warm connections,
    # so a statement is SENT on an open socket and waits: the case the connect bound cannot reach. Every request must be answered within the statement
    # limit (-InflightBoundMs), a write must leave 0 or 1 rows (never 2, never a partial one), and the pool must be normal afterwards.
    function Req([string]$kind, [string]$nm, [int]$cap = 40000) {
      $o = Lab-Docker (($cap / 1000) + 25) @('exec', $wbc, 'env', "PROBE_CAP_MS=$cap", "KIND=$kind", "NAME=$nm", 'deno', 'run', '--allow-net', '--allow-env', '/ct/query-timeout-probe.js')
      try { return ($o | ConvertFrom-Json) } catch { return [pscustomobject]@{ s = -1; ms = 0; b = "probe failed: $o" } }
    }
    function Rows([string]$nm) { [int](Dk exec $db psql -U postgres -d openbrain -X -A -t -c "select count(*) from public.threads where name = '$nm'").Trim() }
    function Sockets { $o = Lab-Docker 30 @('exec', $wbc, 'sh', '-c', "awk '(`$4==`"01`" || `$4==`"02`") && `$3 ~ /:1538`$/' /proc/net/tcp | wc -l"); try { [int]($o | Out-String).Trim() } catch { -1 } }
    Say "[I] the database is frozen (docker pause) with warm connections in the pool: $FrozenCycles cycles of one read and one write"
    for ($cy = 1; $cy -le $FrozenCycles; $cy++) {
      $null = Probe   # warm: at least one idle connection exists
      $nm = "qt-w-$cy-$(Rand 4)"
      $null = Dk pause $db
      $rd = Req 'read' $nm
      $wr = Req 'write' $nm
      Say "    cycle ${cy}: read $($rd.s)/$($rd.ms) ms  write $($wr.s)/$($wr.ms) ms [$(($wr.b -replace '\s+', ' '))]"
      Check ($rd.s -gt 0 -and $rd.ms -lt $InflightBoundMs) "frozen cycle $cy : the read was answered (status $($rd.s)) in $($rd.ms) ms (< $InflightBoundMs)"
      Check ($wr.s -gt 0 -and $wr.ms -lt $WriteBoundMs) "frozen cycle $cy : the write was answered (status $($wr.s)) in $($wr.ms) ms (< $WriteBoundMs)"
      Check ($wr.s -ne 201) "frozen cycle $cy : the caller was NOT told the write succeeded (status $($wr.s))"
      $null = Dk unpause $db
      $null = Wait-DbReady
      Start-Sleep -Seconds 3   # a frozen server executes what it already received, then notices the closed sockets
      $n = Rows $nm
      Say "    cycle ${cy}: rows named $nm after the thaw: $n  (0 = not applied, 1 = applied whole; the caller was told 'may or may not')"
      Check ($n -le 1) "frozen cycle $cy : the write is applied whole or not at all, never twice or in part ($n rows)"
      $wr2 = Req 'write' "$nm-again"
      Check ($wr2.s -eq 201) "frozen cycle $cy : after the thaw a NEW write works at once (status $($wr2.s)): nothing retried the old one, the pool is normal"
      $null = Measure-Recovery "frozen cycle $cy"
    }
    if ($FrozenSeconds -gt 0) {
      Say "[J] the database is frozen for $FrozenSeconds s with a request every second; sockets from the workbench to the database are counted every 30 s (a login that is never answered costs about one more socket per 20 s: not worse than that)"
      $null = Probe
      $null = Dk pause $db
      $t0 = Now; $samples = @(); $nreq = 0; $worst = 0; $hungN = 0; $nextSample = 0
      while ((Secs $t0) -lt $FrozenSeconds) {
        $r = Req ($(if ($nreq % 2) { 'write' } else { 'read' })) "qt-long-$nreq" 30000
        $nreq++; $worst = [Math]::Max($worst, [int]$r.ms); if ($r.s -le 0) { $hungN++ }
        if ((Secs $t0) -ge $nextSample) { $samples += (Sockets); $nextSample += 30 }
        Start-Sleep -Seconds 1
      }
      Say "    $nreq requests, hung $hungN, slowest $worst ms; sockets every 30 s: $($samples -join ' ')"
      Check ($hungN -eq 0 -and $worst -lt $WriteBoundMs) "long freeze: every request answered, none hung, slowest $worst ms (< $WriteBoundMs; a write waits for its answer up to 25 s, a read 11.5 s)"
      $maxS = ($samples | Measure-Object -Maximum).Maximum
      $allowed = 8 + 3 + [Math]::Ceiling($FrozenSeconds / 20) + 2
      Check ($maxS -le $allowed) "long freeze: at most $maxS sockets to the database at once over $FrozenSeconds s (allowed $allowed = the first wave 8 + 3 + one per 20 s + 2)"
      $null = Dk unpause $db
      $null = Wait-DbReady
      $null = Measure-Recovery 'long freeze'
    }
  }

  if ($Phases -contains 'frozenwrites') {
    # rw-db-query-timeout (test 1, D3): a WRITE cut at the statement and at COMMIT on a WARM connection of a frozen database, not while connecting. The script
    # (contract-test/query-timeout-frozen-writes.ts, through the real pool) holds one transaction open after BEGIN and an answered INSERT, the runner pauses the
    # database, then releases the script: W1 sends an autocommit INSERT, W2 sends COMMIT. Both must fail with DbTimeoutError (outcome unknown) after about
    # WRITE_ANSWER_MS (25 s; the 11.5 s of limit + grace before the v16 landing test B1), never with the pool's connect error (10 s); after the thaw each row exists 0 or 1 times, never 2.
    function Rows([string]$nm) { [int](Dk exec $db psql -U postgres -d openbrain -X -A -t -c "select count(*) from public.threads where name = '$nm'").Trim() }
    Say "[K] writes cut at the statement and at COMMIT on warm connections of a frozen database: $FrozenCycles cycles"
    for ($cy = 1; $cy -le $FrozenCycles; $cy++) {
      $nm = "fw$cy$(Rand 3)"
      $outf = Join-Path $env:TEMP "$Pfx-fw-$cy.out"; $errf = Join-Path $env:TEMP "$Pfx-fw-$cy.err"
      $null = Lab-Docker 20 @('exec', $wbc, 'rm', '-f', '/tmp/go')
      $pr2 = Start-Process -FilePath docker -ArgumentList @('exec', '-e', "NAME=$nm", $wbc, 'deno', 'run', '--config', '/app/deno.json', '--allow-all', '/ct/query-timeout-frozen-writes.ts') -PassThru -WindowStyle Hidden -RedirectStandardOutput $outf -RedirectStandardError $errf
      $t1 = Now; $ready = $false
      while ((Secs $t1) -lt 60) { $o = if (Test-Path $outf) { Get-Content -Raw $outf } else { '' }; if ($o -match 'READY W2' -and $o -match 'READY W1') { $ready = $true; break }; Start-Sleep -Milliseconds 300 }
      Check $ready "cycle ${cy}: warm connections and an open transaction (BEGIN + INSERT answered) are in place before the freeze"
      $null = Dk pause $db
      $null = Lab-Docker 20 @('exec', $wbc, 'touch', '/tmp/go')
      $null = $pr2.WaitForExit(120000)
      $lines = @(Get-Content $outf | Where-Object { $_ -like '{*' } | ForEach-Object { $_ | ConvertFrom-Json })
      foreach ($l in $lines) { Say "    cycle ${cy}: $($l.case): $($l.error) outcome=$($l.outcome) after $($l.ms) ms" }
      foreach ($c in @('W1 statement', 'W2 commit')) {
        $l = $lines | Where-Object { $_.case -eq $c }
        Check ($null -ne $l -and $l.error -eq 'DbTimeoutError' -and $l.outcome -eq 'unknown') "cycle ${cy}: $c is cut as a DbTimeoutError, outcome unknown (not a connect error)"
        Check ($null -ne $l -and $l.ms -ge 24500 -and $l.ms -le $WriteBoundMs) "cycle ${cy}: $c ends at the write wait of limits.ts WRITE_ANSWER_MS, 25 s ($($l.ms) ms, between 24500 and $WriteBoundMs; before the write wait it was 11000 to 12500 ms)"
      }
      $null = Dk unpause $db
      $null = Wait-DbReady
      Start-Sleep -Seconds 3   # a frozen server executes what it already received, then notices the closed sockets
      foreach ($w in @('w1', 'w2')) {
        $n = Rows "$nm-$w"
        Say "    cycle ${cy}: rows named $nm-$w after the thaw: $n  (0 = not applied, 1 = applied whole)"
        Check ($n -le 1) "cycle ${cy}: $w is applied whole or not at all, never twice ($n rows)"
      }
      $null = Measure-Recovery "frozenwrites cycle $cy"
    }
  }

  if ($Phases -contains 'silent') {
    Say "[H] a database that accepts connections and never answers (docker pause) for $SilentSeconds s, 6 concurrent requests about every 2 s; then unpause"
    # A statement already sent on a connection that stays open is NOT what this phase measures (it waits for the database for ever: rw-db-query-timeout).
    # So every live backend is terminated first: the pool's idle clients are dead, and every new connect meets the silent database.
    $null = Dk exec $db psql -U postgres -d openbrain -X -A -t -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where datname='openbrain' and pid <> pg_backend_pid()"
    $null = Dk pause $db
    $permitBefore = @((Dk logs $wbc) -split "`n" | Where-Object { $_ -like '*connect: permit after*' }).Count
    $refusedBefore = @((Dk logs $wbc) -split "`n" | Where-Object { $_ -like '*connect: refused at once*' }).Count
    $t0 = Now; $tot = 0; $hung = 0; $maxMs = 0; $bursts = 0
    while ((Secs $t0) -lt $SilentSeconds) {
      $of = Join-Path $env:TEMP "$Pfx-silent-$bursts.json"
      $bp = Burst 6 45000 'mix' $of
      $res = Burst-Result $bp $of 60000
      $tot += [int]$res.n; $hung += [int]$res.hung; $maxMs = [Math]::Max($maxMs, [int]$res.maxMs); $bursts++
      Start-Sleep -Seconds 1
    }
    Say "    $bursts bursts, $tot requests, hung $hung, slowest answer $maxMs ms, over $(Secs $t0) s"
    Check ($hung -eq 0 -and $maxMs -lt 25000) "silent database: every request answered (clean error), none hung, slowest $maxMs ms (< 25000)"
    $lines = @((Dk logs $wbc) -split "`n")
    $permitAfter = @($lines | Where-Object { $_ -like '*connect: permit after*' }).Count
    $refusedAfter = @($lines | Where-Object { $_ -like '*connect: refused at once*' }).Count
    $opened = ($permitAfter - $permitBefore) - ($refusedAfter - $refusedBefore)
    # the first wave (at most the pool size of 8 callers in flight before any times out) + 3 more below the cap of 4 + one probe per 10 s
    $limit = 8 + 3 + [Math]::Ceiling($SilentSeconds / 10) + 1
    Say "    connect attempts opened against the silent database: $opened of $($permitAfter - $permitBefore) callers ($($refusedAfter - $refusedBefore) refused at once); allowed at most about $limit"
    Check (($permitAfter - $permitBefore) -gt 0 -and $opened -le $limit) "sockets opened against the silent database stayed capped: $opened <= $limit (needs -Trace)"
    $null = Dk unpause $db
    $null = Wait-DbReady
    $null = Measure-Recovery 'silent database woke'
  }
  if ($Phases -contains 'uploads') {
    # a phase file that does not parse would be skipped silently and the run would end ALL PASSED having run nothing: refuse it
    $pe = $null; $pt = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile((Join-Path $Ct 'upload-lab-phase.ps1'), [ref]$pt, [ref]$pe)
    Check (-not $pe -or $pe.Count -eq 0) "upload-lab-phase.ps1 parses ($(@($pe | ForEach-Object { $_.Message }) -join '; '))"
    $UpSteps = @($UploadSteps -split ",")
    if (-not $pe -or $pe.Count -eq 0) { . (Join-Path $Ct 'upload-lab-phase.ps1') }
    Check (@($script:log | Where-Object { $_ -like '`[U*' }).Count -gt 0) 'the uploads phase ran at least one step'
  }
  Say '[D] no workbench restart'
  $wbStart2 = (Dk inspect --format '{{.State.StartedAt}}' $wbc).Trim()
  $rcount = (Dk inspect --format '{{.RestartCount}}' $wbc).Trim()
  Check ($wbStart -eq $wbStart2 -and $rcount -eq "0") "the workbench container was never restarted (StartedAt unchanged, RestartCount $rcount)"
  }
} finally {
  Say '[E] teardown'
  if ($Trace) { [System.IO.File]::WriteAllText((Join-Path $Out "pool-reconnect-$Label-wb.log"), ((Dk logs $wbc) | Out-String)) }
  [System.IO.File]::WriteAllText((Join-Path $Out "pool-reconnect-$Label.log"), (($script:log -join "`n") -replace [regex]::Escape($key), '<key>' -replace [regex]::Escape($pw), '<pw>'))
  foreach ($c in @($script:made.containers | Sort-Object -Descending)) { $null = Dk rm -f -v $c }
  if ($script:made.net) { $null = Dk network rm $net }
  $left = (Dk ps -a --filter "label=$labelKv" --format '{{.Names}}' | Out-String).Trim()
  Check (-not $left) "no container labelled $Id is left ($left)"
  $leftNet = (Dk network ls --filter "label=$labelKv" --format '{{.Name}}' | Out-String).Trim()
  Check (-not $leftNet) "no network labelled $Id is left ($leftNet)"
  foreach ($d in $script:made.dirs) { if (Test-Path $d) { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue } }
}
Say "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASSED' })"
exit $(if ($script:fail) { 1 } else { 0 })

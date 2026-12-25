# upload-lab-phase2.ps1 - rw-upload-pool-reconnect, attempt 2: the steps U10-U15 of `-Phases uploads` (dot-sourced by upload-lab-phase.ps1 when one of them is asked for).
#   -UploadSteps U10   peak memory of the container through one 200 MB save (run once per tree and alternate base / tree: the runner starts a fresh container each time)
#   -UploadSteps U11   a save the database makes slow (a proxy with a rate limit): it takes longer than 60 s and is NOT cut
#   -UploadSteps U12   a COMMIT whose answer is lost (the proxy drops it): what the save says, what is stored, and what a resend does
#   -UploadSteps U13   two people uploading in pieces at once while the database is away
#   -UploadSteps U14   the real start-up: a wrong password, a permanent SQL error in one step, and a database that answers the probe and goes away (stopped in the middle too)
#   -UploadSteps U15   the owed write with a second instance and a person who starts the upload again
#   -UploadSteps U16   /health asked for 90 s while the database accepts connections and never answers the login (docker pause): the sockets the proxy sees, the answers, the recovery
# The proxy is contract-test/lab-proxy.ts, started in the run's own network from the lab image; the workbenches it feeds are further containers of the same run
# (names $Pfx-*, removed by the runner's teardown, the shim allows only those).
$script:px = "$Pfx-px"
function Lab-Outage([bool]$on) {
  $null = Dk exec $db psql -U postgres -d postgres -X -q -c "ALTER DATABASE openbrain ALLOW_CONNECTIONS $(if ($on) { 'false' } else { 'true' })"
  if ($on) { $null = Dk exec $db psql -U postgres -d postgres -X -q -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where datname = 'openbrain'" }
}
function Start-LabProxy {
  $o = Lab-Docker 120 @('run', '-d', '--name', $script:px, '--label', $labelKv, '--cpus', '1', '--memory', '512m', '--network', $net, '--network-alias', $script:px,
    '-e', 'LISTEN=5432', '-e', "TARGET=${db}:5432", '-e', 'CTRL=9000', '-v', "${Ct}:/ct:ro", $wbTag, 'deno', 'run', '--allow-net', '--allow-env', '/ct/lab-proxy.ts')
  if ($script:rc -ne 0) { Fail "the proxy did not start: $o"; return $false }
  $script:made.containers += $script:px
  Start-Sleep -Seconds 3
  return $true
}
function Px([string]$q) { return (Lab-Docker 30 @('exec', $script:px, 'deno', 'eval', "console.log(await (await fetch('http://localhost:9000/set?$q')).text())")) }
# another workbench of this run: its own name, the database host and password it is given
function Start-LabWb([string]$name, [string]$dbHost, [string]$password) {
  $a = @($wbArgs)
  for ($i = 0; $i -lt $a.Count; $i++) {
    if ($a[$i] -eq $wbc) { $a[$i] = $name }
    elseif ($a[$i] -like 'DB_HOST=*') { $a[$i] = "DB_HOST=$dbHost" }
    elseif ($a[$i] -like 'DB_PASSWORD=*') { $a[$i] = "DB_PASSWORD=$password" }
    elseif ($a[$i] -eq 'openbrain-workbench' -and $i -gt 0 -and $a[$i - 1] -eq '--network-alias') { $a[$i] = $name }
    elseif ($a[$i] -like '*:/wiki') { $a[$i] = "$(Join-Path $env:TEMP "$Pfx-vault-$name"):/wiki" }
  }
  $v = Join-Path $env:TEMP "$Pfx-vault-$name"; New-Item -ItemType Directory -Force $v | Out-Null; $script:made.dirs += $v
  $o = Lab-Docker 120 $a
  if ($script:rc -ne 0) { Fail "$name did not start: $o"; return $false }
  $script:made.containers += $name
  return $true
}
function Wb-Answers([string]$name, [int]$seconds) {
  $t = Now
  while ((Secs $t) -lt $seconds) {
    $o = Lab-Docker 30 @('exec', $name, 'deno', 'eval', "try{const r=await fetch('http://localhost:8000/health',{signal:AbortSignal.timeout(5000)});const b=await r.json();Deno.exit(b.db===true?0:1)}catch{Deno.exit(1)}")
    if ($script:rc -eq 0) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}
function Wb-Logs([string]$name) { return ((Dk logs $name) | Out-String) }
function Count-Jobs([string]$like) { return [int](Sql "select count(*) from public.import_jobs where filename like '$like'") }

if ($UpSteps -contains 'U10') {
  Say '[U10] peak memory of the container through one 200 MB save (cgroup memory.peak: the container is fresh, so the peak is this save)'
  $b4 = (Lab-Docker 20 @('exec', $wbc, 'sh', '-c', 'cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes 2>/dev/null')).Trim()
  $o = Up-Run 'SCEN=save TAG=u10 MB=200 CAP_MS=280000' 320; $r = (Lines-Json $o | Select-Object -Last 1)
  $af = (Lab-Docker 20 @('exec', $wbc, 'sh', '-c', 'cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes 2>/dev/null')).Trim()
  $mb = { param($v) if ($v -match '^\d+$') { [Math]::Round([double]$v / 1MB) } else { -1 } }
  Say "    MEMORY-PEAK before $(& $mb $b4) MiB, after the 200 MB save $(& $mb $af) MiB (save $($r.ms) ms, ok=$($r.ok))"
  Check ($r.ok -eq $true -and (& $mb $af) -gt 0) 'U10: the save was stored and the peak was read'
}

if (@($UpSteps | Where-Object { $_ -in @('U11', 'U12', 'U14', 'U16') }).Count) { $havePx = Start-LabProxy } else { $havePx = $false }

if ($UpSteps -contains 'U11' -and $havePx) {
  Say '[U11] a save the database makes slow: the proxy lets 300 KB/s through, a 10 MiB save (20 MB of text) takes about 70 s; its limit is 90 s, the base limit alone is 60 s'
  $wbp = "$Pfx-wbp"
  if (Start-LabWb $wbp $script:px $pw) {
    Check (Wb-Answers $wbp 90) 'U11: the second workbench (through the proxy) answers db:true'
    $null = Px 'bps=300000'
    $UpC = $wbp
    $o = Up-Run 'SCEN=save TAG=u11 MB=10 CAP_MS=200000' 260; $r = (Lines-Json $o | Select-Object -Last 1)
    $null = Px 'bps=0'; $UpC = $wbc
    Say "    the slow save said: $($r | ConvertTo-Json -Compress)"
    Check ($r.ok -eq $true -and $r.ms -gt 60000) "U11: a save that took longer than 60 s ($($r.ms) ms) was stored, not cut"
    $null = Check-Atomic 'uplab-u11%' 'U11'
  }
}

if ($UpSteps -contains 'U12' -and $havePx) {
  Say '[U12] a COMMIT whose answer is lost: the proxy forwards the COMMIT, drops the answer and closes the connection'
  $wbq = "$Pfx-wbq"
  if (Start-LabWb $wbq $script:px $pw) {
    Check (Wb-Answers $wbq 90) 'U12: the workbench (through the proxy) answers db:true'
    $UpC = $wbq
    $null = Px 'drop=1'
    $of12 = Join-Path $env:TEMP "$Pfx-u12.out"
    $p12 = Up-Start 'SCEN=save TAG=u12 MB=1 CAP_MS=60000' 120 $of12
    Start-Sleep -Seconds 12
    Say "    after 12 s, the database's view: $((Sql "select state || ' / ' || left(query, 50) from pg_stat_activity where datname = 'openbrain' and pid <> pg_backend_pid()") -replace "`n", ' | ')"
    $null = $p12.WaitForExit(110000)
    $o = Get-Content -Raw $of12; $r1 = (Lines-Json $o | Select-Object -Last 1)
    Say "    probe output: $(([string]$o) -replace "`n", ' | ')"
    Say "    proxy after drop=0: $(Px 'drop=0')"
    $n1 = Count-Jobs 'uplab-u12%'
    Say "    the save said: $($r1 | ConvertTo-Json -Compress); jobs stored now: $n1"
    Say "    proxy log: $((Lab-Docker 20 @('logs', $script:px)) -join ' | ')"
    Check ($r1.ok -eq $false -and $r1.err -ne 'NO ANSWER') "U12: the save said it failed, at once, with a reason ($($r1.err))"
    Say "    FINDING: the job IS stored after the failure answer: $n1 (0 = the COMMIT did not reach the database)"
    $of12b = Join-Path $env:TEMP "$Pfx-u12b.out"
    $p12b = Up-Start 'SCEN=save TAG=u12 MB=1 CAP_MS=100000' 150 $of12b
    Start-Sleep -Seconds 15
    Say "    the resend after 15 s, the database's view: $((Sql "select pid || ' ' || state || ' ' || coalesce(wait_event, '-') || ' / ' || left(query, 40) from pg_stat_activity where datname = 'openbrain' and pid <> pg_backend_pid() and (state <> 'idle' or query not like 'SELECT%')") -replace "`n", ' | ')"
    Say "    proxy: $(Px 'x=1') / log: $((Lab-Docker 20 @('logs', '--tail', '6', $script:px)) -join ' | ')"
    $null = $p12b.WaitForExit(140000)
    $o = Get-Content -Raw $of12b; $r2 = (Lines-Json $o | Select-Object -Last 1)
    Say "    resend output: $(([string]$o) -replace "`n", ' | ')"
    $n2 = Count-Jobs 'uplab-u12%'
    Say "    the resend said ok=$($r2.ok); jobs stored now: $n2 (a resend stores a second job when the first was committed: there is no idempotency key, as on the base)"
    Check ($r2.ok -eq $true -and $n2 -ge 1 -and $n2 -le 2) "U12: the resend works ($n2 job(s) in all, at most 2)"
    $null = Check-Atomic 'uplab-u12%' 'U12'
    $UpC = $wbc
  }
}

if ($UpSteps -contains 'U13') {
  Say '[U13] two people upload 300 MB and 150 MB in pieces at once (the second starts 3 s after the first: two people creating their document at the same instant is a race of the lab, not of the item); the database goes away for 10 s while they do'
  $of1 = Join-Path $env:TEMP "$Pfx-u13a.out"; $of2 = Join-Path $env:TEMP "$Pfx-u13b.out"
  $pa = Up-Start 'SCEN=session TAG=u13a SIZE_MB=300 PIECE_MB=8' 600 $of1
  Start-Sleep -Seconds 3
  $pb = Up-Start 'SCEN=session TAG=u13b SIZE_MB=150 PIECE_MB=8' 600 $of2
  # the outage starts only when BOTH people have finished their set-up (their document and its refinery): a set-up that runs into the outage is the lab's fault, not the item's
  $t = Now
  while ((Secs $t) -lt 180 -and -not ((Get-Content -Raw $of1 -ErrorAction SilentlyContinue) -match '"setup":"done"' -and (Get-Content -Raw $of2 -ErrorAction SilentlyContinue) -match '"setup":"done"')) { Start-Sleep -Milliseconds 300 }
  Check ((Get-Content -Raw $of1) -match '"setup":"done"' -and (Get-Content -Raw $of2) -match '"setup":"done"') 'U13: both people finished their set-up before the outage'
  Start-Sleep -Seconds 1
  Lab-Outage $true; Start-Sleep -Seconds 10; Lab-Outage $false
  $null = $pa.WaitForExit(500000); $null = $pb.WaitForExit(500000)
  foreach ($x in @(@('u13a', $of1), @('u13b', $of2))) {
    $r = (Lines-Json (Get-Content -Raw $x[1]) | Select-Object -Last 1)
    Say "    $($x[0]): ok=$($r.ok) state=$($r.session.state) finish=$($r.finish_status) retries=$($r.retries | ConvertTo-Json -Compress) jobs=$($r.jobs) pieces=$($r.piece_rows)/$($r.expected_pieces)"
    Check ($r.session.state -in @('done', 'open', 'failed')) "U13 $($x[0]): the session is not stuck 'finishing' ($($r.session.state))"
    Check ($r.jobs -le 1 -and ($r.session.state -ne 'done' -or ($r.jobs -eq 1 -and $r.piece_rows -eq $r.expected_pieces))) "U13 $($x[0]): at most one add job, and a finished upload has every piece once"
  }
  Check ([int](Sql "select count(*) from public.upload_sessions where owner_sub like 'uplab-u13%' and state = 'finishing'") -eq 0) 'U13: no session of either person is left finishing'
}

if ($UpSteps -contains 'U14') {
  Say '[U14a] the real start-up with a WRONG password'
  $wbw = "$Pfx-wbw"
  if (Start-LabWb $wbw $db 'not-the-password') {
    Start-Sleep -Seconds 25
    $lg = Wb-Logs $wbw
    Check ($lg -match 'the database cannot be used yet: .*28P01') 'U14a: the log says why (28P01, the server''s answer), not "does not answer"'
    Check (([regex]::Matches($lg, 'the database cannot be used yet')).Count -eq 1) 'U14a: and says it once in 25 s'
    Check ($lg -notmatch 'not-the-password' -and $lg -notmatch [regex]::Escape($pw)) 'U14a: no password, the wrong one or the right one, in the log'
    $null = Lab-Docker 30 @('exec', $wbw, 'deno', 'eval', "try{await fetch('http://localhost:8000/health',{signal:AbortSignal.timeout(3000)});Deno.exit(0)}catch{Deno.exit(1)}")
    Check ($script:rc -ne 0) 'U14a: nothing listens'
    $t = Now; $null = Dk stop -t 10 $wbw; $took = Secs $t
    $ec = (Dk inspect --format '{{.State.ExitCode}}' $wbw).Trim()
    Check ($took -lt 5) "U14a: docker stop took $took s (under 5 s) and the exit code is $ec (143 = ended by the signal)"
  }
  Say '[U14b] the real start-up with a PERMANENT SQL error in one step (the uploads table is renamed away): does it wait for ever?'
  $null = Sql 'alter table public.upload_sessions rename to upload_sessions_off'
  $wbs = "$Pfx-wbs"
  if (Start-LabWb $wbs $db $pw) {
    $up = Wb-Answers $wbs 90
    $lg = Wb-Logs $wbs
    Check $up 'U14b: it started and listens (db:true) within 90 s: a statement error the server answered is not waited for'
    Check ($lg -match '\[uploads\] the start-up recovery failed: .+') "U14b: the log says why the recovery did not run ($((($lg -split "`n") | Where-Object { $_ -match 'start-up recovery failed' } | Select-Object -First 1)))"
    Check ($lg -notmatch 'could not run yet') 'U14b: and it was not retried (a retry would never end)'
  }
  $null = Sql 'alter table public.upload_sessions_off rename to upload_sessions'

  Say '[U14c] the real start-up when the database answers the probe and goes away again (the proxy closes it after SELECT 1 and refuses new connections for 20 s), stopped in the middle'
  if ($havePx) {
    $null = Px 'flap=20'
    $wbf = "$Pfx-wbf"
    if (Start-LabWb $wbf $script:px $pw) {
      $seen = $false
      for ($i = 0; $i -lt 30 -and -not $seen; $i++) { Start-Sleep -Seconds 1; if ((Wb-Logs $wbf) -match 'could not run yet') { $seen = $true } }
      $lg = Wb-Logs $wbf
      Check $seen 'U14c: a step failed after the probe and the log says so'
      Say "    $((($lg -split "`n") | Where-Object { $_ -match 'could not run yet' } | Select-Object -First 1))"
      $t = Now; $null = Dk stop -t 10 $wbf; $took = Secs $t
      $ec = (Dk inspect --format '{{.State.ExitCode}}' $wbf).Trim()
      Check ($took -lt 5) "U14c: stopped in the middle of the retry in $took s (exit code $ec)"
    }
    Start-Sleep -Seconds 21
    $null = Px 'flap=4'
    $wbg = "$Pfx-wbg"
    if (Start-LabWb $wbg $script:px $pw) {
      $up = Wb-Answers $wbg 90
      $lg = Wb-Logs $wbg
      Check $up 'U14c: with a 4 s flap the workbench goes on to listen (db:true)'
      Check (([regex]::Matches($lg, 'could not run yet')).Count -eq 1 -and $lg -match 'done after') 'U14c: the log has one "could not run yet" line and one "done after" line'
      Check ($lg -notmatch 'start-up sweep failed|start-up recovery failed') 'U14c: neither step was skipped'
    }
  }
}

if ($UpSteps -contains 'U15') {
  Say '[U15] the owed write with a second instance and a person who starts the upload again: the database goes away while the file is joined (15 s); a second workbench starts meanwhile; the person starts again'
  $of = Join-Path $env:TEMP "$Pfx-u15.out"
  $lp = Up-Start 'SCEN=session TAG=u15 SIZE_MB=60 PIECE_MB=8 CUT=1 CUT_AT=finish CUT_S=15 AGAIN=1 VERBOSE=1' 500 $of
  $on = $false
  for ($i = 0; $i -lt 150 -and -not $on; $i++) { Start-Sleep -Seconds 1; if ((Get-Content -Raw $of -ErrorAction SilentlyContinue) -match '"outage":"on"') { $on = $true } }
  Check $on 'U15: the outage started while the file was being joined'
  $wb2 = "$Pfx-wb2"
  $started2 = Start-LabWb $wb2 $db $pw
  $null = $lp.WaitForExit(450000)
  if ($started2) { Check (Wb-Answers $wb2 90) 'U15: the second workbench (started during the outage) listens once the database is back' }
  $finals = @(Lines-Json (Get-Content -Raw $of) | Where-Object { $null -ne $_.again })
  foreach ($f in $finals) { Say "    again=$($f.again): ok=$($f.ok) state=$($f.session.state) finish=$($f.finish_status) jobs=$($f.jobs)" }
  Start-Sleep -Seconds 5
  $by = Sql "select state || '=' || count(*) from public.upload_sessions where owner_sub = 'uplab-u15' group by state order by 1"
  Say "    sessions of the person: $(($by -split "`n") -join ', ')"
  Check ([int](Sql "select count(*) from public.upload_sessions where owner_sub = 'uplab-u15' and state = 'finishing'") -eq 0) 'U15: no session is left finishing (the owed write, or the second instance''s start-up recovery, ended it)'
  Check ($finals.Count -ge 2 -and $finals[1].session.state -eq 'done' -and $finals[1].jobs -eq 1) 'U15: the person''s second upload finished with one add job'
  Check ([int](Sql "select count(*) from public.upload_sessions where owner_sub = 'uplab-u15' and state = 'done'") -le 1) 'U15: at most one session of the person made a job'
}

if ($UpSteps -contains 'U16' -and $havePx) {
  Say '[U16] /health asked for 90 s while the database accepts connections and never answers the login (every backend terminated, docker pause); the proxy counts the sockets'
  $wbh = "$Pfx-wbh"
  if (Start-LabWb $wbh $script:px $pw) {
    Check (Wb-Answers $wbh 90) 'U16: the workbench (through the proxy) answers db:true'
    Start-Sleep -Seconds 12
    $acc0 = [int](((Px 'x=1') | ConvertFrom-Json).accepted)
    $null = Dk exec $db psql -U postgres -d openbrain -X -A -t -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where datname='openbrain' and pid <> pg_backend_pid()"
    $null = Dk pause $db
    $t = Now; $calls = 0; $vals = @()
    while ((Secs $t) -lt 90) {
      $o = Lab-Docker 60 @('exec', $wbh, 'deno', 'eval', "const t=performance.now();try{const r=await fetch('http://localhost:8000/health',{signal:AbortSignal.timeout(30000)});const b=await r.json();console.log(JSON.stringify({u:b.uploads,db:b.db,ms:Math.round(performance.now()-t)}))}catch(e){console.log(JSON.stringify({err:String(e)}))}")
      $calls++; try { $vals += ,($o | ConvertFrom-Json) } catch { }
    }
    $acc1 = [int](((Px 'x=1') | ConvertFrom-Json).accepted)
    Say "    $calls /health calls in 90 s; uploads values: $((($vals | ForEach-Object { $_.u }) -join ',')); sockets opened through the proxy meanwhile: $($acc1 - $acc0)"
    $null = Dk unpause $db
    Say "    SOCKETS $($acc1 - $acc0) in 90 s through the proxy (the main pool's own health check and the container's healthcheck are in this number: run the step on the base source too, `-SrcDir <base> -NoHealthField`, and subtract: the difference is the upload store's question)"
    if (-not $NoHealthField) { Check (@($vals | Where-Object { $_.u -eq $false }).Count -ge 1) 'U16: /health said uploads:false while the database was silent' }
    $back = $false; $t = Now
    while ((Secs $t) -lt 60 -and -not $back) { $o = Lab-Docker 60 @('exec', $wbh, 'deno', 'eval', "const r=await fetch('http://localhost:8000/health');const b=await r.json();console.log(b.uploads===true&&b.db===true?'yes':'no')"); if (([string]$o).Trim() -eq 'yes') { $back = $true } else { Start-Sleep -Seconds 2 } }
    if (-not $NoHealthField) { Check $back "U16: after the database woke /health said uploads:true again within 60 s ($(Secs $t) s)" }
  }
}

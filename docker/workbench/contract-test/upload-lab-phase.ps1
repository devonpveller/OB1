# upload-lab-phase.ps1 - rw-upload-pool-reconnect: the `-Phases uploads` part of run-pool-reconnect-lab.ps1. DOT-SOURCED by that runner into its own scope (it uses the
# runner's Say / Check / Dk / Lab-Docker / Now / Secs / Wait-DbReady, its container names $db and $wbc, and its -Bound, -OutageSeconds, -HangSeconds, -SpeedSizes,
# -SpeedRuns, -NoHealthField). Not a program of its own. The probes it runs are contract-test/upload-lab-probe.ts, inside the workbench container.
# which steps run (-UploadSteps U0,U1,...: the speed runs on the base tree use U0,U7 only)
$UpC = $wbc   # the container the probes run in (the second phase file points it at other workbenches)
function Up-Cmd([string]$envs, [int]$timeoutSec) { "cd /app && env $envs timeout $timeoutSec deno run -A --config deno.json /ct/upload-lab-probe.ts" }
function Up-Run([string]$envs, [int]$timeoutSec = 300) { return (Lab-Docker ($timeoutSec + 30) @('exec', $UpC, 'sh', '-c', (Up-Cmd $envs $timeoutSec))) }
function Up-Start([string]$envs, [int]$timeoutSec, [string]$outFile) {
  return (Start-Process -FilePath docker -ArgumentList @('exec', $UpC, 'sh', '-c', ('"' + (Up-Cmd $envs $timeoutSec) + '"')) -PassThru -WindowStyle Hidden -RedirectStandardOutput $outFile)
}
function Lines-Json($text) { @(([string]$text -split "`n") | Where-Object { $_.Trim().StartsWith('{') } | ForEach-Object { try { $_ | ConvertFrom-Json } catch { $null } } | Where-Object { $_ }) }
function Sql([string]$q) { return ((Dk exec $db psql -U postgres -d openbrain -X -A -t -c $q) | Out-String).Trim() }
function Health-Uploads {
  $o = Lab-Docker 40 @('exec', $wbc, 'deno', 'eval', "try{const r=await fetch('http://localhost:8000/health',{signal:AbortSignal.timeout(20000)});console.log(JSON.stringify(await r.json()))}catch(e){console.log('{}')}")
  try { return (([string]$o).Trim() | ConvertFrom-Json) } catch { return [pscustomobject]@{} }
}
# One REAL use of the WORKBENCH's own upload store (the probes' saves run in the probe's own process and are not what /health reports): a small file posted to /workbench/import, which the
# workbench saves through its worker. /health's `uploads` follows what this does: false when it could not reach the database, true when it did.
function Wb-Import { return ([string](Lab-Docker 100 @('exec', $wbc, 'deno', 'eval', "const f=new FormData();f.append('file',new Blob([new Uint8Array(2000).fill(65)]),'uplab-http.txt');try{const r=await fetch('http://localhost:8000/workbench/import',{method:'POST',headers:{'x-brain-key':Deno.env.get('WORKBENCH_KEY')},body:f,signal:AbortSignal.timeout(80000)});console.log(r.status)}catch(e){console.log('err')}")).Trim()) }
# every saved job has its bytes, and no job has two payload rows: the save is atomic (a job without bytes = a half file taken for a whole one)
function Check-Atomic([string]$like, [string]$name) {
  $jobs = [int](Sql "select count(*) from public.import_jobs where filename like '$like'")
  $pl = [int](Sql "select count(*) from public.import_job_payloads p join public.import_jobs j on j.id = p.job_id where j.filename like '$like'")
  $nopl = [int](Sql "select count(*) from public.import_jobs j where j.filename like '$like' and not exists (select 1 from public.import_job_payloads p where p.job_id = j.id)")
  Check ($nopl -eq 0) "$name : no job row without its bytes ($jobs jobs, $pl payload rows, $nopl without bytes)"
  Check ($pl -eq $jobs) "$name : exactly one payload row per job"
  return $jobs
}
# one docker exec that polls inside the database container (50 ms steps): is a backend 'idle in transaction' (the job row is in, the payload statement is on its way)?
function Wait-TxOpen([int]$seconds) {
  $sh = "i=0; while [ `$i -lt $($seconds * 20) ]; do n=`$(psql -U postgres -d openbrain -X -A -t -c ""select count(*) from pg_stat_activity where datname='openbrain' and state = 'idle in transaction'""); if [ ""`$n"" != ""0"" ]; then exit 0; fi; i=`$((i+1)); sleep 0.05; done; exit 1"
  $null = Lab-Docker ($seconds + 30) @('exec', $db, 'sh', '-c', $sh)
  return ($script:rc -eq 0)
}
function Slowest($rows) { $m = ($rows | Measure-Object -Property ms -Maximum).Maximum; if ($null -eq $m) { 0 } else { $m } }

if ($UpSteps -contains 'U0') {
  Say '[U0] baseline: the upload store saves, and /health says so after a real use'
  $o = Up-Run 'SCEN=save TAG=u0 MB=1' 120; $r = (Lines-Json $o | Select-Object -Last 1)
  Say "    $o"
  Check ($r.ok -eq $true) "a 1 MB save through the worker is stored ($($r.ms) ms)"
  $imp = Wb-Import; Say "    the workbench's own import answered $imp"
  $h = Health-Uploads
  if ($NoHealthField) { Say "    (base tree: /health has no uploads field: $($h | ConvertTo-Json -Compress))" } else { Check ($h.uploads -eq $true) "/health says uploads:true while the database is up ($($h | ConvertTo-Json -Compress))" }

}
if ($UpSteps -contains 'U1') {
  Say "[U1] the database is stopped for $OutageSeconds s (docker stop) while a small save is tried every 3 s; then it is started again"
  $loopSecs = $OutageSeconds + 70
  $of = Join-Path $env:TEMP "$Pfx-u1.out"
  $lp = Up-Start "SCEN=loop TAG=u1 EVERY_MS=3000 SECONDS=$loopSecs CAP_MS=60000" ($loopSecs + 100) $of
  Start-Sleep -Seconds 6
  $tl0 = Now
  $null = Dk stop -t 10 $db
  Start-Sleep -Seconds ([Math]::Max(1, $OutageSeconds - [int](Secs $tl0)))
  if (-not $NoHealthField) { $imp = Wb-Import; Say "    an import during the outage answered $imp"; $hOut = Health-Uploads; Check ($hOut.uploads -eq $false -and $hOut.db -eq $false) "/health says uploads:false (and db:false) during the outage ($($hOut | ConvertTo-Json -Compress))" }
  $null = Dk start $db
  $null = Wait-DbReady
  $readyAt = Secs $tl0   # seconds after the outage began
  $null = $lp.WaitForExit(($loopSecs + 60) * 1000)
  $rows = @(Lines-Json (Get-Content -Raw $of) | Where-Object { $null -ne $_.i })
  Say "    saves: $($rows.Count) ($(@($rows | Where-Object { $_.ok }).Count) stored); outage lasted $readyAt s; failed ms: $((($rows | Where-Object { -not $_.ok } | ForEach-Object { $_.ms }) -join ','))"
  Check ($rows.Count -gt 0 -and @($rows | Where-Object { $_.err -eq 'NO ANSWER' }).Count -eq 0) 'U1: every save during the outage ended (a clean error), none waited for good'
  Check (@($rows | Where-Object { $_.ms -ge 25000 }).Count -eq 0) "U1: none took 25 s or more (slowest $(Slowest $rows) ms)"
  # the loop's clock t is seconds since its start; the outage began 6 s after it, and the database was ready again at loop t = 6 + $readyAt
  $okAfter = @($rows | Where-Object { $_.ok -and $_.t -ge (6 + $readyAt - 1) } | Sort-Object { $_.t })
  $firstOk = if ($okAfter.Count) { $okAfter[0] } else { $null }
  $tookAfter = if ($firstOk) { [Math]::Round(($firstOk.t + $firstOk.ms / 1000) - (6 + $readyAt), 1) } else { -1 }
  Check ($null -ne $firstOk -and $tookAfter -lt $Bound) "U1: the first save after the database was ready again was stored within ${Bound}s of it ($tookAfter s; saves after: $($okAfter.Count))"
  $laterFail = @($rows | Where-Object { $_.t -ge (6 + $readyAt + 12) -and -not $_.ok }).Count
  Check ($laterFail -eq 0) "U1: no save failed from 12 s after the database was ready on (failed: $laterFail)"
  if (-not $NoHealthField) { $imp = Wb-Import; Say "    an import after the database was back answered $imp"; $hAfter = Health-Uploads; Check ($hAfter.uploads -eq $true) "/health says uploads:true again, with no restart ($($hAfter | ConvertTo-Json -Compress))" }
  $reads = @($rows | Where-Object { $null -ne $_.rok })
  Check ($reads.Count -gt 0 -and @($reads | Where-Object { $_.rerr -eq 'NO ANSWER' -or $_.rms -ge 25000 }).Count -eq 0) "U1: every read of a stored file during the outage ended too, in under 25 s (slowest $((($reads | Measure-Object -Property rms -Maximum).Maximum)) ms)"
  Check (@($reads | Where-Object { $_.t -ge (6 + $readyAt + 12) -and -not $_.rok }).Count -eq 0 -and @($reads | Where-Object { $_.t -ge (6 + $readyAt + 12) }).Count -gt 0) 'U1: and the stored file is read back whole from 12 s after the database was ready on'
  $null = Check-Atomic 'uplab-u1-%' 'U1'
  $stored = [int](Sql "select count(*) from public.import_jobs where filename like 'uplab-u1-%'")
  Check ($stored -eq @($rows | Where-Object { $_.ok }).Count) "U1: the jobs in the database ($stored) are the saves that said ok ($(@($rows | Where-Object { $_.ok }).Count)): a failed save left nothing, an ok save is there once"

}
if ($UpSteps -contains 'U2') {
  Say "[U2] a database that accepts and never answers (every backend terminated, then docker pause) for $OutageSeconds s; a save every 3 s; then unpause"
  $null = Wait-DbReady
  $of = Join-Path $env:TEMP "$Pfx-u2.out"
  $loopSecs = $OutageSeconds + 60
  $lp = Up-Start "SCEN=loop TAG=u2 EVERY_MS=3000 SECONDS=$loopSecs CAP_MS=60000" ($loopSecs + 100) $of
  Start-Sleep -Seconds 5
  $tl0 = Now
  $null = Dk exec $db psql -U postgres -d openbrain -X -A -t -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where datname='openbrain' and pid <> pg_backend_pid()"
  $null = Dk pause $db
  Start-Sleep -Seconds $OutageSeconds
  if (-not $NoHealthField) { $imp = Wb-Import; Say "    an import while the database was silent answered $imp"; $hOut = Health-Uploads; Say "    /health while silent: $($hOut | ConvertTo-Json -Compress)"; Check ($hOut.uploads -eq $false) '/health says uploads:false while the database is silent' }
  $null = Dk unpause $db
  $readyAt = Secs $tl0
  $null = Wait-DbReady
  $null = $lp.WaitForExit(($loopSecs + 60) * 1000)
  $rows = @(Lines-Json (Get-Content -Raw $of) | Where-Object { $null -ne $_.i })
  Say "    saves: $($rows.Count) ($(@($rows | Where-Object { $_.ok }).Count) stored); silent for $readyAt s; failed ms: $((($rows | Where-Object { -not $_.ok } | ForEach-Object { $_.ms }) -join ','))"
  Check (@($rows | Where-Object { $_.err -eq 'NO ANSWER' }).Count -eq 0 -and @($rows | Where-Object { $_.ms -ge 25000 }).Count -eq 0) "U2: every save ended with an answer in under 25 s while the database was silent (slowest $(Slowest $rows) ms)"
  $okAfter = @($rows | Where-Object { $_.ok -and $_.t -ge (5 + $readyAt - 1) } | Sort-Object { $_.t })
  $firstOk = if ($okAfter.Count) { $okAfter[0] } else { $null }
  $tookAfter = if ($firstOk) { [Math]::Round(($firstOk.t + $firstOk.ms / 1000) - (5 + $readyAt), 1) } else { -1 }
  Check ($null -ne $firstOk -and $tookAfter -lt $Bound) "U2: the first save after the database woke was stored within ${Bound}s ($tookAfter s)"
  Check (@($rows | Where-Object { $_.t -ge (5 + $readyAt + 25) -and -not $_.ok }).Count -eq 0) 'U2: no save failed from 25 s after the database woke on'
  $null = Check-Atomic 'uplab-u2-%' 'U2'

}
if ($UpSteps -contains 'U3') {
  Say "[U3] a save whose statement is already sent when the database goes quiet (docker pause for $HangSeconds s): the request ends at its limit and the worker is replaced"
  $null = Wait-DbReady
  $of = Join-Path $env:TEMP "$Pfx-u3.out"
  $lp = Up-Start 'SCEN=save TAG=u3 MB=20 CAP_MS=240000' 300 $of
  $seen = Wait-TxOpen 10
  Say "    transaction seen open: $seen"
  $null = Dk pause $db
  $tl0 = Now
  # the database stays silent for $HangSeconds s: a request that is cut at its limit (the worker is replaced) ends WHILE it is silent; one with no limit waits for the database
  $endedWhileSilent = $lp.WaitForExit($HangSeconds * 1000)
  $endedAt = Secs $tl0
  $null = Dk unpause $db
  $null = Wait-DbReady
  if (-not $lp.HasExited) { $null = $lp.WaitForExit(200000) }
  $r = (Lines-Json (Get-Content -Raw $of) | Select-Object -Last 1)
  Say "    ended while the database was silent: $endedWhileSilent (after $endedAt s); the save said: $($r | ConvertTo-Json -Compress)"
  Check $endedWhileSilent "U3: the request ended at its limit while the database was still silent, it did not wait for the database (${endedAt}s of $HangSeconds s)"
  Check ($null -ne $r -and $r.err -ne 'NO ANSWER') "U3: it ended with an answer: ok=$($r.ok) err=$($r.err)"
  Check ($r.ok -eq $true -or [string]$r.err -match 'restarted') 'U3: it was stored, or it failed with the message that says the store restarted'
  $null = Check-Atomic 'uplab-u3%' 'U3'
  $o = Up-Run 'SCEN=save TAG=u3b MB=1' 120; $r2 = (Lines-Json $o | Select-Object -Last 1)
  Check ($r2.ok -eq $true) "U3: the next save works (a new worker, its own connection): $($r2.ms) ms"

}
if ($UpSteps -contains 'U4') {
  Say '[U4] the database restarts in the middle of a 200 MB save (found by watching for the open transaction), twice; then the save is sent again'
  foreach ($cy in 1..2) {
    $null = Wait-DbReady
    $of = Join-Path $env:TEMP "$Pfx-u4-$cy.out"
    $lp = Up-Start "SCEN=save TAG=u4-$cy MB=200 CAP_MS=280000" 320 $of
    $seen = Wait-TxOpen 30
    Say "    cycle ${cy}: transaction open: $seen; restarting the database now"
    $null = Dk restart -t 10 $db
    $null = Wait-DbReady
    $null = $lp.WaitForExit(300000)
    $r = (Lines-Json (Get-Content -Raw $of) | Select-Object -Last 1)
    Say "    cycle ${cy}: the save said $($r | ConvertTo-Json -Compress)"
    Check ($seen -and $null -ne $r -and $r.ok -eq $false -and $r.err -ne 'NO ANSWER') "U4 cycle ${cy}: the 200 MB save in flight failed with a clean error (not a hang, not a success)"
    $n = [int](Sql "select count(*) from public.import_jobs where filename like 'uplab-u4-$cy%'")
    Check ($n -eq 0) "U4 cycle ${cy}: the cut save left no job row and no bytes ($n rows)"
    $o = Up-Run "SCEN=save TAG=u4-$cy MB=200 CAP_MS=280000" 320; $r2 = (Lines-Json $o | Select-Object -Last 1)
    Check ($r2.ok -eq $true) "U4 cycle ${cy}: sent again, the 200 MB save is stored ($($r2.ms) ms)"
    $len = Sql "select length(p.bytes) from public.import_job_payloads p join public.import_jobs j on j.id = p.job_id where j.filename like 'uplab-u4-$cy%'"
    $n = Check-Atomic "uplab-u4-$cy%" "U4 cycle $cy"
    Check ($n -eq 1 -and $len -eq '209715200') "U4 cycle ${cy}: exactly one job and one payload of 209715200 bytes ($n job(s), length $len)"
  }

}
if ($UpSteps -contains 'U5') {
  Say '[U5] an upload in pieces: the database goes away just before the second piece (6 s), the failed piece is sent again, the file is finished'
  $null = Wait-DbReady
  $o = Up-Run 'SCEN=session TAG=u5 SIZE_MB=30 PIECE_MB=8 CUT=1 CUT_AT=piece1 CUT_S=6' 240; $r = (Lines-Json $o | Select-Object -Last 1)
  Say "    $(([string]$o).Substring(0, [Math]::Min(1800, ([string]$o).Length)))"
  Check ($r.ok -eq $true -and $r.session.state -eq 'done') "U5: the upload ended 'done' after the retry (state $($r.session.state), finish $($r.finish_status))"
  Check ($r.piece_rows -eq $r.expected_pieces -and $r.distinct_offsets -eq $r.expected_pieces) "U5: every piece was recorded once before the finish ($($r.piece_rows) rows, $($r.distinct_offsets) distinct offsets, $($r.expected_pieces) pieces): none lost, none twice"
  Check ($r.jobs -eq 1) "U5: exactly one add job was made ($($r.jobs))"
  $null = Wait-DbReady

}
if ($UpSteps -contains 'U6') {
  Say '[U6] an upload in pieces: the database goes away while the file is being joined (the finish), 6 s'
  $o = Up-Run 'SCEN=session TAG=u6 SIZE_MB=120 PIECE_MB=8 CUT=1 CUT_AT=finish CUT_S=6' 300; $r = (Lines-Json $o | Select-Object -Last 1)
  Say "    $(([string]$o).Substring(0, [Math]::Min(2500, ([string]$o).Length)))"
  Check ($r.session.state -in @('done', 'open', 'failed')) "U6: the session is not stuck 'finishing' after the outage (state $($r.session.state))"
  Check (-not ($r.session.state -eq 'done' -and $r.jobs -ne 1)) "U6: a finished upload has exactly one add job ($($r.jobs))"

}
if ($UpSteps -contains 'U7') {
  Say "[U7] speed: saves of $SpeedSizes MB x $SpeedRuns runs through the upload store, and the same sizes as upload sessions over HTTP"
  $null = Wait-DbReady
  $o = Up-Run "SCEN=speed TAG=u7 SIZES=$SpeedSizes RUNS=$SpeedRuns CAP_MS=280000" 900
  $sp = @(Lines-Json $o | Where-Object { $null -ne $_.size_mb })
  foreach ($z in ($SpeedSizes -split ',')) { Say "    store $z MB: $((($sp | Where-Object { $_.size_mb -eq [int]$z } | ForEach-Object { $_.ms }) -join ', ')) ms" }
  foreach ($z in ($SpeedSizes -split ',')) {
    $ms = @()
    foreach ($run in 1..$SpeedRuns) { $o = Up-Run "SCEN=session TAG=u7-$z-$run SIZE_MB=$z PIECE_MB=8" 600; $rr = (Lines-Json $o | Select-Object -Last 1); if ($rr.ok) { $ms += [int]$rr.total_ms } else { $ms += -1 } }
    Say "    session $z MB: $($ms -join ', ') ms"
  }
  Check (@($sp | Where-Object { -not $_.ok }).Count -eq 0) 'U7: every timed save was stored'
  $null = Wait-DbReady

}
if ($UpSteps -contains 'U8') {
  Say "[U8] speed, the base's upload store against this tree's in ONE process, alternating (A B A B), $SpeedSizes MB x $SpeedRuns runs each"
  $null = Wait-DbReady
  $o = Up-Run "SCEN=ab TAG=u8 SIZES=$SpeedSizes RUNS=$SpeedRuns CAP_MS=280000" 1500
  $ab = @(Lines-Json $o | Where-Object { $null -ne $_.tree })
  Check ($ab.Count -gt 0 -and @($ab | Where-Object { -not $_.ok }).Count -eq 0) "U8: every timed save was stored ($($ab.Count) saves)"
  function Median($v) { $s = @($v | Sort-Object); if (-not $s.Count) { return 0 }; return $s[[int][Math]::Floor(($s.Count - 1) / 2)] }
  foreach ($z in ($SpeedSizes -split ',')) {
    $b = @($ab | Where-Object { $_.tree -eq 'base' -and $_.size_mb -eq [int]$z } | ForEach-Object { $_.ms })
    $f = @($ab | Where-Object { $_.tree -eq 'fix' -and $_.size_mb -eq [int]$z } | ForEach-Object { $_.ms })
    $mb = Median $b; $mf = Median $f
    Say "    $z MB  base: $($b -join ', ') ms (median $mb)   this tree: $($f -join ', ') ms (median $mf)"
    Check ($mb -gt 0 -and $mf -le ($mb * 1.15)) "U8: $z MB: this tree's median is within 15% of the base's ($mf ms against $mb ms)"
  }
}

if (@($UpSteps | Where-Object { $_ -match '^U1[0-9]$' }).Count) { . (Join-Path $Ct 'upload-lab-phase2.ps1') }

# never the database password, in the workbench's log or in anything this phase printed (the probes' failure lines carry the driver's reason, one per failed request)
$lgAll = (Dk logs $wbc) -join "`n"
Check ($lgAll -notmatch [regex]::Escape($pw)) 'the workbench log holds no password'
Check ((($script:log -join "`n") -notmatch [regex]::Escape($pw))) 'and neither does any line this run printed (the output of the probes included)'

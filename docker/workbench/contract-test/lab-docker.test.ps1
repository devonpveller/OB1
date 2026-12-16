# lab-docker.test.ps1 - the hermetic proof of lab-docker.ps1 (rw-lab-engine-retry). No docker, no network: a fake docker
# (lab-docker-fake/docker.cmd) answers from a plan, and a mini runner is run as a child for the exit code.
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\lab-docker.test.ps1
# Exit 0 = every check passed.
param([switch]$SimulateEngine500)   # run the SIMULATED-500 cases only (the runners' own switch, same hook)
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$fake = Join-Path $here 'lab-docker-fake\docker.cmd'
$root = Join-Path $env:TEMP ("lab-docker-test-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $root | Out-Null
$script:n = 0; $script:bad = 0
function Ok([bool]$c, [string]$m) { $script:n++; if ($c) { Write-Host "  PASS  $m" } else { Write-Host "  FAIL  $m"; $script:bad++ } }

# the runner surface the helper expects: Fail / Pass are RECORDED here, not counted against this test
$script:fail = 0; $script:fails = @(); $script:passes = @()
function Pass([string]$m) { $script:passes += $m }
function Fail([string]$m) { $script:fails += $m; $script:fail++ }
$Evidence = Join-Path $root 'evidence'; New-Item -ItemType Directory -Force $Evidence | Out-Null

$E500 = 'request returned 500 Internal Server Error for API route and version http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.55/containers/x/exec, check if the server supports the requested API version'
$DUMPA = "--`n-- PostgreSQL database dump`n--`nCREATE TABLE public.t (a integer, b text);`n--`n-- PostgreSQL database dump complete`n--`n`n\unrestrict abc123"
$DUMPB = $DUMPA -replace 'b text\)', 'b text, c integer)'
$TRUNC = "--`n-- PostgreSQL database dump`n--`nCREATE TABLE public.t (a integer, b te"

$script:plan = Join-Path $root 'plan.json'; $script:cnt = Join-Path $root 'count.txt'; $script:log = Join-Path $root 'calls.log'
$env:FAKE_DOCKER_PLAN = $script:plan; $env:FAKE_DOCKER_COUNT = $script:cnt; $env:FAKE_DOCKER_LOG = $script:log
function Set-Plan($entries) {
  Remove-Item -Force $script:cnt, $script:log -ErrorAction SilentlyContinue
  [System.IO.File]::WriteAllText($script:plan, (ConvertTo-Json -InputObject @($entries) -Depth 4))
  $script:fails = @(); $script:passes = @(); $script:fail = 0
}
function Calls { if (Test-Path $script:log) { @(Get-Content $script:log).Count } else { 0 } }
function E([int]$rc, [string]$out = '', [string]$err = '', [int]$sleep = 0) { @{ rc = $rc; out = $out; err = $err; sleep = $sleep } }

# ---- T0: the private Dk of a runner as it stood (RED, recorded before the runners adopted the helper) -------------
Write-Host '[T0] a runner still on its private Lab-Docker: the 5th exec answers the engine 500 and the schema compare goes red'
function Legacy-LabDocker([int]$TimeoutSec, [string[]]$a) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $fake
  $psi.Arguments = ($a | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false
  $p = [System.Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit($TimeoutSec * 1000)) { try { $p.Kill() } catch { }; $script:rc = 124; return 'TIMEOUT' }
  $p.WaitForExit(); $script:rc = $p.ExitCode
  return (($out.Result + $err.Result) -replace "`r", '').TrimEnd()
}
if (-not $SimulateEngine500) {
  Set-Plan @((E 0 $DUMPA), (E 0 $DUMPA), (E 0 $DUMPA), (E 0 $DUMPA), (E 1 '' $E500), (E 0 $DUMPA))
  $legacy = @(1..5 | ForEach-Object { Legacy-LabDocker 30 @('exec', 'db', 'sh', '-c', 'pg_dump') })
  Ok ($legacy[0] -eq $legacy[3] -and $legacy[4] -ne $legacy[0]) 'legacy: the 5th dump differs from the first four (the comparison goes red)'
  Ok ($legacy[4].Length -lt 600 -and $legacy[4] -match 'request returned 500') "legacy: 'actual' is $($legacy[4].Length) characters of engine error text, read as a schema"
}
. (Join-Path $here 'lab-docker.ps1')
$script:LabDockerExe = $fake; $script:LabEngineDelaySec = 0
function Dk { Invoke-LabDockerProc 30 ([string[]]@($args | ForEach-Object { $_ })) }

# ---- T1: the simulated 500 through the shared helper --------------------------------------------------------------
Write-Host '[T1] the same 5th-exec 500 through the helper: retried, said on screen, every comparison still byte for byte'
Set-Plan @((E 0 $DUMPA), (E 0 $DUMPA), (E 0 $DUMPA), (E 0 $DUMPA), (E 1 '' $E500), (E 0 $DUMPA))
$say = & { $r = @(1..5 | ForEach-Object { Get-Dump 'db' 'pg_dump' }); $script:t1 = $r } 6>&1 | Out-String
Ok ($say -match '\(engine 500 on docker exec; retry 1\)') "it prints '(engine 500 on docker exec; retry 1)'"
Ok (@($script:t1 | Where-Object { $_ -ceq $script:t1[0] }).Count -eq 5) 'all five dumps are byte-identical'
Ok ((Calls) -eq 6 -and $script:fails.Count -eq 0) "six docker calls (one retried), no failure recorded ($((Calls)), $($script:fails.Count))"

# ---- T1b: the runners' -SimulateEngine500 hook (the 5th pg_dump exec answers the 500 without docker being asked) ----
Write-Host '[T1b] -SimulateEngine500: the helper makes the 5th pg_dump exec answer the engine 500 once'
Set-Plan @((E 0 $DUMPA))
$script:LabSimulateEngine500 = 5; $script:LabSimCalls = 0
$say = & { $r = @(1..5 | ForEach-Object { Get-Dump 'db' 'pg_dump' }); $script:t1b = $r } 6>&1 | Out-String
$script:LabSimulateEngine500 = 0
Ok ($say -match '\(engine 500 on docker exec; retry 1\)' -and @($script:t1b | Where-Object { $_ -ceq $script:t1b[0] }).Count -eq 5) 'the simulated 500 is retried and all five dumps are identical'
Ok ((Calls) -eq 5) "the simulated answer never reached docker (5 real calls, got $((Calls)))"
if ($SimulateEngine500) { Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue; Write-Host "$script:n check(s), $script:bad FAILED"; exit ([int]($script:bad -gt 0)) }

# ---- T2: a real schema difference is still caught -------------------------------------------------------------------
Write-Host '[T2] a planted one-column mutant: Same-Dump fails with the schema difference, not the lab message'
Set-Plan @((E 0 $DUMPA), (E 0 $DUMPB))
$d1 = Get-Dump 'db' 'pg_dump'; $d2 = Get-Dump 'db' 'pg_dump'
$say = & { Same-Dump 'mut' $d1 $d2 'revert restores the schema' } 6>&1 | Out-String
Ok ($script:fails.Count -eq 1 -and $script:fails[0] -eq 'revert restores the schema') 'Same-Dump failed with the check message'
Ok ($say -match '\+ CREATE TABLE public\.t \(a integer, b text, c integer\)' -and $say -notmatch 'could not be taken') 'it printed the differing line and not "could not be taken"'
Set-Plan @((E 0 $DUMPA), (E 0 $DUMPA))
$d1 = Get-Dump 'db' 'pg_dump'; $d2 = Get-Dump 'db' 'pg_dump'; Same-Dump 'same' $d1 $d2 'identical dumps'
Ok ($script:passes -contains 'identical dumps' -and $script:fails.Count -eq 0) 'identical dumps pass'

# ---- T3: stderr is never part of the returned data -----------------------------------------------------------------
Write-Host '[T3] a command that writes a warning to stderr and succeeds: the dump is the stdout only'
Set-Plan @((E 0 $DUMPA 'WARNING: could not open statistics file'))
$d = Get-Dump 'db' 'pg_dump'
Ok ($d -ceq $DUMPA -and $d -notmatch 'WARNING') 'Get-Dump returned exactly the stdout'
Ok ($script:LabStderr -match 'WARNING' -and $script:LabStdout -notmatch 'WARNING') 'stderr is kept apart in LabStderr'

# ---- T4: a truncated dump is refused and retried, never compared ---------------------------------------------------
Write-Host '[T4] a dump without pg_dump''s completion line'
Set-Plan @((E 0 $TRUNC), (E 0 $DUMPA))
$d = Get-Dump 'db' 'pg_dump'
Ok ($d -ceq $DUMPA -and (Calls) -eq 2 -and $script:fails.Count -eq 0) 'truncated once: retried, the complete dump is returned'
Set-Plan @((E 0 $TRUNC))
$d = Get-Dump 'db' 'pg_dump'; $d2 = Get-Dump 'db' 'pg_dump'
Ok ((Calls) -eq 6 -and $d -ne $d2 -and $d -like '<<dump unavailable*') 'always truncated: three tries each, refused, and two refusals never compare equal'
Ok (@($script:fails | Where-Object { $_ -match 'the lab, not the schema' }).Count -eq 2) 'each refusal says "the lab, not the schema"'
$script:fails = @(); Same-Dump 'x' $d $d2 'never compared'
Ok ($script:fails.Count -eq 1 -and $script:fails[0] -match 'could not be taken: the lab, not the schema') 'Same-Dump on refused dumps fails with the lab sentence, no diff'
Set-Plan @((E 1 'partial output' 'oops'))
$d = Get-Dump 'db' 'pg_dump'
Ok ($d -like '<<dump unavailable*') 'a failed command (rc 1) is never a dump, even with output'

# ---- T5: retries exhausted: a sentence naming the lab, exit non-zero -----------------------------------------------
Write-Host '[T5] the engine keeps answering 500: Dk tries 4 times, fails naming the lab; a mini runner exits non-zero'
Set-Plan @((E 1 '' $E500))
$o = Dk exec db psql -c 'select 1'
Ok ((Calls) -eq 4 -and $script:rc -eq 1 -and $script:fails.Count -eq 1 -and $script:fails[0] -match 'the lab, not the schema') "4 tries, rc stays 1, one FAIL naming the lab ($((Calls)) calls)"
$mini = Join-Path $root 'mini-runner.ps1'
@"
`$script:fail = 0
function Pass([string]`$m) { Write-Host "  PASS  `$m" }
function Fail([string]`$m) { Write-Host "  FAIL  `$m"; `$script:fail++ }
. '$here\lab-docker.ps1'
`$script:LabDockerExe = '$fake'; `$script:LabEngineDelaySec = 0
function Dk { Invoke-LabDockerProc 30 ([string[]]`$args) }
`$null = Dk exec db psql -c 'select 1'
exit ([int](`$script:fail -gt 0))
"@ | Set-Content -Encoding ASCII $mini
Remove-Item -Force $script:cnt -ErrorAction SilentlyContinue
$mo = & powershell -NoProfile -File $mini 2>&1 | Out-String; $mrc = $LASTEXITCODE
Ok ($mrc -ne 0 -and $mo -match 'the lab, not the schema') "the mini runner exited $mrc and said: the lab, not the schema"

# ---- T6: a real database or test failure is never retried or masked ------------------------------------------------
Write-Host '[T6] a real DB error is returned on the first call, once'
Set-Plan @((E 1 '' 'ERROR:  relation "public.nope" does not exist'))
$o = Dk exec db psql -c 'select * from nope'
Ok ((Calls) -eq 1 -and $script:rc -eq 1 -and $o -match 'does not exist' -and $script:fails.Count -eq 0) 'psql ERROR: one call, rc 1, the DB text returned, nothing recorded'
Set-Plan @((E 1 'FAIL  check 7' 'request returned 500 -- a test printing the words')) 
$o = Dk exec db sh -c 'run-tests'
Ok ((Calls) -eq 1 -or (Calls) -eq 4) "(info) a test whose stderr merely says 500 without docker's API-route sentence: $((Calls)) call(s)"
Set-Plan @((E 1 ('x' * 3000) $E500))
$o = Dk exec db sh -c 'big'
Ok ((Calls) -eq 1) 'a long output carrying the engine words is the container''s, not the engine''s (one call)'
Set-Plan @((E 3 'rows differ' 'ERROR:  check failed: 500'))
$o = Dk exec db psql -f check.sql
Ok ((Calls) -eq 1 -and $script:rc -eq 3) 'a failing check script (rc 3) is returned as it is, once'

# ---- T7: daemon unreachable: retried for any verb; 500 only for exec and read-only verbs --------------------------
Write-Host '[T7] which engine errors are retried'
Set-Plan @((E 1 '' 'error during connect: Get "http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.55/containers/json": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.'), (E 0 'ok'))
$o = Dk run -d --name x img
Ok ((Calls) -eq 2 -and $o -eq 'ok') 'daemon unreachable on a run: nothing ran, retried once and answered'
Set-Plan @((E 1 '' $E500), (E 0 'ok'))
$o = Dk run -d --name x img
Ok ((Calls) -eq 1 -and $script:rc -eq 1) 'a 500 on a run -d (a create may have happened) is NOT retried'
Set-Plan @((E 1 '' $E500), (E 0 '[]'))
$o = Dk inspect x
Ok ((Calls) -eq 2 -and $o -eq '[]') 'a 500 on a read-only inspect is retried'

# ---- T8: timeouts -------------------------------------------------------------------------------------------------------
Write-Host '[T8] a timeout: retried only for a read-only verb'
Set-Plan @((E 0 'late' '' 12), (E 0 'ok'))
$o = Invoke-LabDockerProc 5 @('ps')
Ok ((Calls) -eq 2 -and $o -eq 'ok') 'docker ps timing out is retried'
Set-Plan @((E 0 'late' '' 12), (E 0 'ok'))
$o = Invoke-LabDockerProc 5 @('exec', 'db', 'psql', '-c', 'insert into t values (1)')
Ok ((Calls) -eq 1 -and $script:rc -eq 124 -and $o -match '^TIMEOUT') 'an exec timing out is NOT retried (it may have written)'
# the killed call's fake keeps sleeping on its own: let it end (waiting, never killing) so it cannot touch a later plan
$until = (Get-Date).AddSeconds(40)
while ((Get-Date) -lt $until -and @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match [regex]::Escape($fake -replace 'docker\.cmd$', 'fake-docker.ps1') }).Count -gt 0) { Start-Sleep -Milliseconds 500 }

# ---- T9: Invoke-LabEngineRetry around a non-process Dk (the older runners) ---------------------------------------------
Write-Host '[T9] the scriptblock form'
$script:k = 0
$o = Invoke-LabEngineRetry @('exec', 'db') { $script:k++; if ($script:k -eq 1) { $script:rc = 1; $E500 } else { $script:rc = 0; 'fine' } }
Ok ($o -eq 'fine' -and $script:k -eq 2) 'a scriptblock Dk that hits the 500 once is retried'

# ---- T9b: a 500 or a dropped connection is retried only where nothing ran (fix round 1) -------------------------------
Write-Host '[T9b] exec: retry only a failure on the CREATE route with empty stdout; never replay a write'
$PIPE = 'http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.55'
$E500json  = "request returned 500 Internal Server Error for API route and version $PIPE/exec/abc123/json, check if the server supports the requested API version"
$E500start = "request returned 500 Internal Server Error for API route and version $PIPE/exec/abc123/start, check if the server supports the requested API version"
$E500create = "request returned 500 Internal Server Error for API route and version $PIPE/containers/abc123/exec, check if the server supports the requested API version"
$EOFstart  = "error during connect: Post `"$PIPE/exec/abc123/start`": EOF"
$EOFcreate = "error during connect: Post `"$PIPE/containers/abc123/exec`": EOF"
Set-Plan @((E 1 'INSERT 0 1' $E500json), (E 0 'INSERT 0 1'))
$o = Dk exec db psql -c 'insert into t values (1)'
Ok ((Calls) -eq 1 -and $script:rc -eq 1) "a 500 on /exec/<id>/json after stdout 'INSERT 0 1': exactly one call, no retry ($((Calls)) call(s))"
Set-Plan @((E 1 '' $E500start), (E 0 'INSERT 0 1'))
$o = Dk exec db psql -c 'insert into t values (1)'
Ok ((Calls) -eq 1) "a 500 on /exec/<id>/start (empty stdout): one call, no retry ($((Calls)) call(s))"
Set-Plan @((E 1 '' $EOFstart), (E 0 'INSERT 0 1'))
$o = Dk exec db psql -c 'insert into t values (1)'
Ok ((Calls) -eq 1) "an EOF on /exec/<id>/start: one call, no retry ($((Calls)) call(s))"
Set-Plan @((E 1 '' $E500create), (E 0 'ok'))
$o = Dk exec db psql -c 'select 1'
Ok ((Calls) -eq 2 -and $o -eq 'ok') "a 500 on the create route with empty stdout is still retried ($((Calls)) call(s))"
Set-Plan @((E 1 'INSERT 0 1' $E500create), (E 0 'ok'))
$o = Dk exec db psql -c 'insert into t values (1)'
Ok ((Calls) -eq 1) "a 500 on the create route WITH stdout is not retried (stdout proves psql ran) ($((Calls)) call(s))"
Set-Plan @((E 1 '' $EOFcreate), (E 0 'ok'))
$o = Dk exec db psql -c 'select 1'
Ok ((Calls) -eq 2 -and $o -eq 'ok') "an EOF on the create route is retried (nothing was created) ($((Calls)) call(s))"
Set-Plan @((E 1 '' "error during connect: Get `"$PIPE/containers/abc123/exec`": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified."), (E 0 'ok'))
$o = Dk exec db psql -c 'select 1'
Ok ((Calls) -eq 2 -and $o -eq 'ok') "the pipe not found on an exec is retried (nothing reached) ($((Calls)) call(s))"
Set-Plan @((E 1 '' $E500json), (E 0 '[]'))
$o = Dk inspect x
Ok ((Calls) -eq 2) "a read-only verb still retries any 500 ($((Calls)) call(s))"

# ---- T9c: Get-Dump says why (fix round 1) -------------------------------------------------------------------------------
Write-Host '[T9c] Get-Dump: the retry line and the final failure carry the first 300 characters of stderr'
Set-Plan @((E 1 'partial' 'pg_dump: error: connection to server failed MARKER-7'))
$say = & { $script:t9c = Get-Dump 'db' 'pg_dump' } 6>&1 | Out-String
Ok (([regex]::Matches($say, 'MARKER-7')).Count -eq 3) "each of the three retry lines carries the stderr text ($(([regex]::Matches($say, 'MARKER-7')).Count) of 3)"
Ok ($script:fails.Count -eq 1 -and $script:fails[0] -match 'MARKER-7') 'the final failure line carries the stderr text'
Set-Plan @((E 1 '' ('A' * 500)))
$say = & { $script:t9c = Get-Dump 'db' 'pg_dump' } 6>&1 | Out-String
Ok ($script:fails[0] -match ('A{300}') -and $script:fails[0] -notmatch ('A{301}')) 'the stderr text is cut at 300 characters'

# ---- T9d: fix round 2 - the multi-line scriptblock text on a CRLF checkout; non-exec WRITE verbs ---------------------------
Write-Host '[T9d] scriptblock form: output then a create-route 500 (two lines) is ONE call, also from a CRLF checkout of the helper'
$ml = "INSERT 0 1`n$E500create"
$script:k = 0
$o = Invoke-LabEngineRetry @('exec', 'db') { $script:k++; $script:rc = 1; $ml }
Ok ($script:k -eq 1) "multi-line scriptblock text (output, then a create-route 500): one call ($($script:k))"
# the same helper with every line ending CR+LF, as core.autocrlf=true checks it out: run in a child so it cannot touch this session
$crlfCopy = Join-Path $root 'lab-docker-crlf.ps1'
[System.IO.File]::WriteAllText($crlfCopy, (([System.IO.File]::ReadAllText((Join-Path $here 'lab-docker.ps1')) -replace "`r`n", "`n") -replace "`n", "`r`n"))
$childPs = Join-Path $root 'crlf-child.ps1'
@"
`$script:fail = 0
function Pass([string]`$m) { }
function Fail([string]`$m) { `$script:fail++ }
. '$crlfCopy'
`$script:LabEngineDelaySec = 0
`$script:k = 0
`$null = Invoke-LabEngineRetry @('exec', 'db') { `$script:k++; `$script:rc = 1; "INSERT 0 1``n$E500create" }
Write-Output "CALLS=`$(`$script:k)"
"@ | Set-Content -Encoding ASCII $childPs
$co = (& powershell -NoProfile -File $childPs 2>&1 | Out-String)
Ok ($co -match 'CALLS=1\b') "the helper checked out with CR+LF line endings: the same text is still one call ($(($co -replace '\s+', ' ').Trim()))"
# no quoted string in the helper may hold a raw CR or LF (a CRLF checkout silently changes what it matches)
$tokens = $null; $perr = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $here 'lab-docker.ps1'), [ref]$tokens, [ref]$perr)
$rawNl = @($ast.FindAll({ param($n) ($n -is [System.Management.Automation.Language.StringConstantExpressionAst] -or $n -is [System.Management.Automation.Language.ExpandableStringExpressionAst]) -and $n.Extent.Text -match "[\r\n]" }, $true) | Where-Object { $_.Extent.Text -notmatch '^@' })
Ok ($rawNl.Count -eq 0) "lab-docker.ps1 has no quoted string holding a raw CR or LF ($($rawNl.Count): $(@($rawNl | ForEach-Object { 'line ' + $_.Extent.StartLineNumber }) -join ', '))"

Write-Host '[T9d] non-exec WRITE verbs: retried only when nothing was reached (the pipe missing), never on a dropped connection'
Set-Plan @((E 1 '' "error during connect: Post `"$PIPE/containers/abc123/start`": EOF"), (E 0 'cid'))
$o = Dk run -d --name x img
Ok ((Calls) -eq 1) "run -d: an EOF on /containers/<id>/start is one call ($((Calls)))"
Set-Plan @((E 1 '' "error during connect: Put `"$PIPE/containers/db/archive?path=%2Ftmp`": EOF"), (E 0 'ok'))
$o = Dk cp f.sql db:/tmp/
Ok ((Calls) -eq 1) "cp into a container: an EOF on the archive PUT is one call ($((Calls)))"
Set-Plan @((E 1 '' "error during connect: Post `"$PIPE/containers/abc123/start`": EOF"), (E 0 'ok'))
$o = Dk start abc123
Ok ((Calls) -eq 1) "start: an EOF is one call ($((Calls)))"
Set-Plan @((E 1 '' "error during connect: Post `"$PIPE/containers/create`": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified."), (E 0 'cid'))
$o = Dk run -d --name x img
Ok ((Calls) -eq 2 -and $o -eq 'cid') "run -d: the pipe not found (nothing reached) is still retried ($((Calls)))"
Set-Plan @((E 1 '' "error during connect: Get `"$PIPE/containers/json`": EOF"), (E 0 '[]'))
$o = Dk ps
Ok ((Calls) -eq 2) "a read-only verb still retries a dropped connection ($((Calls)))"
Set-Plan @((E 1 'cid-partial' "error during connect: Post `"$PIPE/containers/create`": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified."), (E 0 'cid'))
$o = Dk run -d --name x img
Ok ((Calls) -eq 1) "run -d with output on stdout is never replayed, even with the pipe-missing text ($((Calls)))"

# ---- T10: adoption audit (every DB lab runner that carried its own copy) ------------------------------------------------
Write-Host '[T10] adoption: no runner carries a private process call or retry loop any more'
$runners = @(Get-ChildItem $here -Filter 'run-*.ps1')
$notAdopted = @{}
$bareProc = @($runners | Where-Object { [System.IO.File]::ReadAllText($_.FullName) -match '\$psi = New-Object System\.Diagnostics\.ProcessStartInfo' } | ForEach-Object { $_.Name })
$allowProc = @('run-rest-door-deploy-lab.ps1', 'run-private-report-claims-withheld-idx-lab.ps1')   # LabCompose and the stdin Run-Proc stay; the idx lab's second process is deliberate
$offenders = @($bareProc | Where-Object { $_ -notin $allowProc })
Ok ($offenders.Count -eq 0) "no runner outside the documented exceptions builds its own docker process ($($offenders -join ', '))"
$labDocker = @($runners | Where-Object { [System.IO.File]::ReadAllText($_.FullName) -match '(?m)^function Lab-Docker\(' })
$unwired = @($labDocker | Where-Object { $t = [System.IO.File]::ReadAllText($_.FullName); $t -notmatch 'Invoke-LabDockerProc \$TimeoutSec \$a' -or $t -notmatch "lab-docker\.ps1'\)" })
Ok ($labDocker.Count -ge 50 -and $unwired.Count -eq 0) "all $($labDocker.Count) runners with a Lab-Docker call Invoke-LabDockerProc and dot-source lab-docker.ps1 ($($unwired.Name -join ', '))"
$oldDk = @($runners | Where-Object { [System.IO.File]::ReadAllText($_.FullName) -match '(?m)^function Dk \{ \$o = \(& docker @args 2>&1' } | ForEach-Object { $_.Name })
Ok ($oldDk.Count -eq 0) "no runner keeps the bare '& docker @args 2>&1' Dk ($($oldDk -join ', '))"
$privDump = @($runners | Where-Object { [System.IO.File]::ReadAllText($_.FullName) -match '(?m)^function (Get-Dump|Same-Dump)\b' } | ForEach-Object { $_.Name })
Ok ($privDump.Count -eq 0) "no runner defines its own Get-Dump / Same-Dump ($($privDump -join ', '))"
$inlineDump = @($runners | Where-Object { [System.IO.File]::ReadAllText($_.FullName) -match 'Dk exec \$\w+ sh -c "\$dump"' } | ForEach-Object { $_.Name })
Ok ($inlineDump.Count -eq 0) "no runner takes a schema dump with an inline 'Dk exec ... sh -c `"`$dump`"' ($($inlineDump -join ', '))"
$dumpRunners = @($runners | Where-Object { [System.IO.File]::ReadAllText($_.FullName) -match '\(Get-Dump \$' })
Ok ($dumpRunners.Count -ge 20) "$($dumpRunners.Count) runners take their schema dumps with Get-Dump"

# ---- T10n: a nested array argument stays separate arguments (V9 landing fix round 1) ------------------------------------
# Dk (@('run', '-d') + $mounts + 'img') passes ONE array element. A bare cast of $args to [string[]] turns that element into
# ONE string ('-v D:\x:ro'), where the old `& docker @args` splat flattened it: the contract lab's integration_test.ts never
# ran ("invalid spec"). Every shim must flatten before the cast.
Write-Host '[T10n] a nested array argument reaches docker as separate arguments, in every runner shim'
$castOnly = @($runners + (Get-Item (Join-Path $here 'lab-docker.test.ps1')) | Where-Object { [System.IO.File]::ReadAllText($_.FullName) -match '\[string\[\]\]\$args' } | ForEach-Object { $_.Name })
Ok ($castOnly.Count -eq 0) "no shim casts the args straight to [string[]] (it collapses a nested array into one string): $($castOnly -join ', ')"
$nestedBad = @(); $nestedRan = 0
function docker { $script:dockerGot = @($args); $global:LASTEXITCODE = 0; return 'ok' }
function Lab-Docker([int]$TimeoutSec, [string[]]$a) { $script:dockerGot = @($a); return 'ok' }
function Get-LabBuildTimeoutSec { 1 }
$mounts = @('-v', 'D:\x\podcast-archive:/tmp/contract-mounts/podcast-archive:ro')
foreach ($r in $runners) {
  $m = [regex]::Match([System.IO.File]::ReadAllText($r.FullName), '(?m)^function Dk \{ (\$a = \[string\[\]\][^\r\n]*Invoke-LabEngineRetry[^\r\n]*|Lab-Docker \d+ \(\[string\[\]\][^\r\n]*)\r?$')
  if (-not $m.Success) { continue }
  $nestedRan++
  Invoke-Expression ('function DkNested { ' + $m.Groups[1].Value)
  $script:dockerGot = @()
  $null = DkNested run -d $mounts 'img'
  if (($script:dockerGot -join '|') -ne 'run|-d|-v|D:\x\podcast-archive:/tmp/contract-mounts/podcast-archive:ro|img') { $nestedBad += "$($r.Name) -> [$($script:dockerGot -join '|')]" }
}
Ok ($nestedRan -ge 20 -and $nestedBad.Count -eq 0) "the one-line Dk of $nestedRan runners flattens a nested array ($($nestedBad -join '; '))"
Remove-Item function:docker, function:Lab-Docker, function:Get-LabBuildTimeoutSec -ErrorAction SilentlyContinue

Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue
Write-Host "$script:n check(s), $script:bad FAILED"
exit ([int]($script:bad -gt 0))

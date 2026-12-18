# lab-docker.ps1 - the shared Docker-engine rules of the disposable DB lab runners (rw-lab-engine-retry).
# Dot-sourced by a runner BEFORE its own Lab-Docker / Dk shim (the shim keeps its refusals; the process call and the
# engine retry live here), and by lab-docker.test.ps1. Needs the runner's Pass / Fail / Check only for Same-Dump and the
# exhausted-retries sentence (both fall back to Write-Host when the runner has none).
#
# Why: on 12-12 the Docker Desktop engine answered a docker exec with "request returned 500 Internal Server Error" under
# load, and a crash dump made it hang for minutes. A runner then compared the error text as if it were a schema dump
# (red, rwr-docs-fid case 14) or read an engine error as the database's answer.
#
#   Invoke-LabDockerProc   one docker call; returns the merged text the runners always checked; sets $script:rc and keeps
#                          stdout and stderr apart in $script:LabStdout / $script:LabStderr. Retries ENGINE errors only.
#   Invoke-LabEngineRetry  the retry loop for a runner whose Dk is not process based (any scriptblock that returns text
#                          and sets $script:rc).
#   Get-Dump / Same-Dump   a schema dump is accepted only from STDOUT of a command that succeeded and that ends with
#                          pg_dump's own completion line; else it is retried and finally refused (never compared).
#
# What is an ENGINE error (and so retried, a few spaced tries, said on screen): a 500 on the CREATE route of a docker exec
# (".../containers/<id>/exec", "request returned 500 Internal Server Error for API route ..."; nothing ran) with empty
# stdout, and the daemon or pipe not being there (nothing ran). For a read-only verb also any 500, a dropped connection
# and a timeout. A write verb (exec, run, start, cp, rm ...) is NEVER retried on a dropped connection or a 500 past its
# first call (an EOF on /exec/<id>/start, on /containers/<id>/start, on an archive PUT): the work may have been done.
# Never retried either: a real database or test failure (psql ERROR, a failing assertion, a non-zero exit with the
# container's own output) and a timeout of a call that may have changed something.
# Keep every string in this file free of a raw CR or LF (a CRLF checkout changes what it matches): lab-docker.test.ps1 checks.
# $script:LabSimulateEngine500 = N (a runner's -SimulateEngine500 sets 5) makes the Nth pg_dump exec answer that 500 once.

if ($null -eq $script:LabDockerExe) { $script:LabDockerExe = 'docker' }
if ($null -eq $script:LabEngineTries) { $script:LabEngineTries = 4 }
if ($null -eq $script:LabEngineDelaySec) { $script:LabEngineDelaySec = 3 }
if ($null -eq $script:LabSimulateEngine500) { $script:LabSimulateEngine500 = 0 }
if ($null -eq $script:LabSimCalls) { $script:LabSimCalls = 0 }
if ($null -eq $script:LabDumpSeq) { $script:LabDumpSeq = 0 }
$script:LabStdout = $null; $script:LabStderr = $null

function Test-LabReadOnlyVerb([string[]]$a) {
  if (-not $a -or -not $a.Count) { return $false }
  if ($a[0] -in @('version', 'info', 'ps', 'inspect', 'images', 'logs', 'port', 'top', 'stats', 'history')) { return $true }
  if ($a.Count -ge 2 -and $a[0] -in @('network', 'volume', 'image', 'container', 'system') -and $a[1] -in @('ls', 'list', 'inspect', 'df')) { return $true }
  return $false
}
# '' when the text is not an engine error; else a short name for the screen line.
# $Stdout is the call's stdout when known ($null = not kept apart: then only a one-line text counts as "no stdout").
# docker exec is THREE API calls (create on .../containers/<id>/exec, then .../exec/<id>/start, then .../exec/<id>/json);
# psql has already run by the time start or json fail, so for exec only a failure on the create route, or the pipe
# not being there at all, with an empty stdout, proves nothing ran and may be retried.
function Get-LabEngineErrorKind([string]$Text, [string[]]$a, [int]$Rc, $Stdout = $null) {
  if ($Rc -eq 0 -or [string]::IsNullOrEmpty($Text)) { return '' }
  $ro = Test-LabReadOnlyVerb $a
  if ($Rc -eq 124 -and $Text -match '^TIMEOUT after \d+s: docker ') { if ($ro) { return 'timeout' } else { return '' } }
  # docker.exe's own error is one short line; a long output is the container's, never the engine's
  if ($Text.Length -gt 2000) { return '' }
  $isExec = ($a -and $a[0] -eq 'exec')
  $createRoute = ($Text -match 'API route and version \S+/containers/[^/\s]+/exec,' -or $Text -match 'Post "\S+/containers/[^/\s]+/exec"')
  $noStdout = if ($null -ne $Stdout) { [string]::IsNullOrEmpty([string]$Stdout) } else { $Text -notmatch "`n" }
  $pipeMissing = ($Text -match 'pipe/docker[A-Za-z_]*: The system cannot find the file' -or $Text -match 'Cannot connect to the Docker daemon|docker daemon is not running|cannot start docker')
  if ($Text -match 'error during connect|Cannot connect to the Docker daemon|failed to connect to the docker API|docker daemon is not running|pipe/docker[A-Za-z_]*: The system cannot find the file') {
    # a read-only verb may be retried whatever the error; anything else (exec, run, start, cp, rm ...) only when nothing was
    # reached: no stdout, and the pipe/daemon was not there (or, for exec, the failure was on the create route)
    if (-not $ro -and -not ($noStdout -and ($pipeMissing -or ($isExec -and $createRoute)))) { return '' }
    return 'daemon unreachable'
  }
  if ($Text -match 'request returned 500 Internal Server Error for API route') {
    if ($isExec) { if ($createRoute -and $noStdout) { return '500' } else { return '' } }
    if ($ro) { return '500' }
  }
  return ''
}
function Write-LabEngineFail([string]$m) {
  if (Get-Command Fail -CommandType Function -ErrorAction SilentlyContinue) { Fail $m } else { Write-Host "  FAIL  $m"; $script:fail++ }
}
# $Call returns the text of ONE attempt and sets $script:rc (and may set $script:LabStdout / $script:LabStderr).
function Invoke-LabEngineRetry([string[]]$a, [scriptblock]$Call) {
  $tries = [Math]::Max(1, [int]$script:LabEngineTries)
  for ($try = 1; $try -le $tries; $try++) {
    $script:LabStdout = $null; $script:LabStderr = $null
    if ($script:LabSimulateEngine500 -gt 0 -and $try -eq 1 -and $a.Count -and $a[0] -eq 'exec' -and (($a -join ' ') -match 'pg_dump') -and (++$script:LabSimCalls -eq $script:LabSimulateEngine500)) {
      $o = 'docker.exe : request returned 500 Internal Server Error for API route and version http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.55/containers/x/exec, check if the server supports the requested API version'
      $script:rc = 1; $script:LabStdout = ''; $script:LabStderr = $o
    } else {
      $o = & $Call
    }
    if ($script:rc -eq 0) { return $o }
    $kind = Get-LabEngineErrorKind ([string]$o) $a ([int]$script:rc) $script:LabStdout
    if (-not $kind) { return $o }
    if ($try -lt $tries) {
      Write-Host "  (engine $kind on docker $($a[0]); retry $try)"
      if ($script:LabEngineDelaySec -gt 0) { Start-Sleep -Seconds $script:LabEngineDelaySec }
      continue
    }
    Write-LabEngineFail "the Docker engine kept failing ($kind on docker $($a[0]), $tries tries): the lab, not the schema"
    return $o
  }
}
# One docker call as a child process. TimeoutSec <= 0 waits without a bound.
function Invoke-LabDockerProc([int]$TimeoutSec, [string[]]$a) {
  $call = {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $script:LabDockerExe
    $psi.Arguments = ($a | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false
    try { $p = [System.Diagnostics.Process]::Start($psi) } catch { $script:rc = 127; $script:LabStdout = ''; $script:LabStderr = "$($_.Exception.Message)"; return "error during connect: cannot start docker: $($_.Exception.Message)" }
    $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
    if ($TimeoutSec -gt 0) {
      if (-not $p.WaitForExit($TimeoutSec * 1000)) {
        try { $p.Kill() } catch { }
        $script:rc = 124; $script:LabStdout = ''; $script:LabStderr = ''
        return "TIMEOUT after ${TimeoutSec}s: docker $($a[0..([Math]::Min(3, $a.Count - 1))] -join ' ')"
      }
    }
    $p.WaitForExit()
    $script:rc = $p.ExitCode
    $script:LabStdout = ($out.Result -replace "`r", '').TrimEnd(); $script:LabStderr = ($err.Result -replace "`r", '').TrimEnd()
    return (($out.Result + $err.Result) -replace "`r", '').TrimEnd()
  }
  return (Invoke-LabEngineRetry $a $call)
}

# ', stderr: <first 300 characters>' of the last call, or '' when stderr is empty.
function Get-LabStderrHead {
  $e = [string]$script:LabStderr
  if ([string]::IsNullOrWhiteSpace($e)) { return '' }
  return ', stderr: ' + $e.Substring(0, [Math]::Min(300, $e.Length))
}

# A schema dump taken through docker exec: it is a dump only if the command succeeded AND its STDOUT (never stderr) ends
# with pg_dump's own last line. Anything else (an engine error, a cut stream) is NOT a schema and must never be compared
# as one: after the tries it is a failure of the lab, said as such, and the value returned can equal no other dump.
function Get-Dump([string]$c, [string]$cmd) {
  for ($i = 1; $i -le 3; $i++) {
    $null = Dk exec $c sh -c $cmd
    if ($null -eq $script:LabStdout -and $script:rc -eq 0) { throw 'Get-Dump needs a Dk built on Invoke-LabDockerProc (its stdout is not kept apart)' }
    $o = [string]$script:LabStdout
    if ($script:rc -eq 0 -and $o -match 'PostgreSQL database dump complete\s*--\s*(\\unrestrict\s+\S+\s*)?$') { return $o }
    $why = Get-LabStderrHead
    Write-Host "  (dump of $c unusable, rc=$($script:rc), $($o.Length) chars$why; retry $i)"
    if ($script:LabEngineDelaySec -gt 0) { Start-Sleep -Seconds $script:LabEngineDelaySec }
  }
  $script:LabDumpSeq++
  Write-LabEngineFail "a schema dump of $c could not be taken: the lab, not the schema (rc=$($script:rc)$(Get-LabStderrHead))"
  return "<<dump unavailable #$($script:LabDumpSeq)>>"
}
function Same-Dump([string]$label, [string]$a, [string]$b, [string]$msg) {
  if ([string]::IsNullOrEmpty($a) -or [string]::IsNullOrEmpty($b) -or $a -like '<<dump unavailable*' -or $b -like '<<dump unavailable*') { Write-LabEngineFail "$msg (a schema dump could not be taken: the lab, not the schema)"; return }
  if ($a -eq $b) { Pass $msg; return }
  Fail $msg
  $ev = if ($Evidence) { $Evidence } else { $env:TEMP }
  $fa = Join-Path $ev "dump-$label-expected.sql"; $fb = Join-Path $ev "dump-$label-actual.sql"
  [System.IO.File]::WriteAllText($fa, $a); [System.IO.File]::WriteAllText($fb, $b)
  Write-Host "    dumps kept: $fa ($($a.Length) chars), $fb ($($b.Length) chars)"
  $la = $a -split "`n"; $lb = $b -split "`n"
  $d = @(Compare-Object $la $lb | Select-Object -First 20)
  foreach ($x in $d) { Write-Host ("    {0} {1}" -f $(if ($x.SideIndicator -eq '<=') { '-' } else { '+' }), $x.InputObject) }
}

# rw-dump-compare-fix: the "<md5>/<bytes>" signature of a schema-only dump, for the slot runners that compare the schema after
# revert / init steps (chat-subjects 800, doc-changes 790, doc-versions 620). The old inline scriptblock redirected into a file
# and then hashed the file: when pg_dump failed the file was empty and EVERY failed dump read d41d8cd98f00b204e9800998ecf8427e/0,
# a "32-hex" value that equalled every other failed dump. A signature is now only md5 + a NON-ZERO byte count taken from a
# command chain that succeeded (&&, the stale file removed first, pg_dump's own completion line required); anything else is
# 'DUMP-FAILED #n: <text>', unique per call so two failures never compare equal, and is a Fail of its own.
# (The double quotes of the old string were NOT the problem here: Invoke-LabDockerProc escapes them. They are in
# run-own-thoughts-tests.ps1, whose Dk is `& docker @a`.)
$script:LabDumpSigSeq = 0
function ConvertTo-DumpSig([string]$Text, [int]$Rc) {
  $md5 = $null; $size = $null
  foreach ($l in (($Text -replace "`r", '') -split "`n")) {
    $t = $l.Trim()
    if ($t -cmatch '^([0-9a-f]{32})\s+-$') { $md5 = $Matches[1] }
    elseif ($t -match '^(\d+)$') { $size = [long]$Matches[1] }
  }
  if ($Rc -eq 0 -and $md5 -and $size -gt 0) { return "$md5/$size" }
  $script:LabDumpSigSeq++
  $why = ($Text -replace '\s+', ' ').Trim(); if ($why.Length -gt 200) { $why = $why.Substring(0, 200) }
  return "DUMP-FAILED #$($script:LabDumpSigSeq): rc=$Rc $why"
}
function Get-DumpSig([string]$c) {
  $cmd = 'rm -f /tmp/schema.sql /tmp/raw.sql; pg_dump -U postgres -d openbrain --schema-only --no-owner > /tmp/raw.sql && grep -v -E ''^.(un)?restrict '' /tmp/raw.sql > /tmp/schema.sql && grep -q ''dump complete'' /tmp/schema.sql && md5sum < /tmp/schema.sql && wc -c < /tmp/schema.sql'
  $o = Dk exec $c sh -c $cmd
  $txt = if ($null -ne $script:LabStdout -and $script:rc -eq 0) { [string]$script:LabStdout } else { [string]$o }
  $sig = ConvertTo-DumpSig $txt $script:rc
  if ($sig -like 'DUMP-FAILED*') { Write-LabEngineFail "a schema dump signature of $c could not be taken: $sig" }
  return $sig
}

# lab-secrets.ps1 - rw-lab-mask-wbrole: ONE place that masks every secret a disposable lab run generates, in EVERY log the lab writes,
# and the end-of-run scan that proves it. Dot-sourced by the lab runners that keep logs (run-references-tests.ps1, run-contract-tests.ps1)
# and by lab-secrets.test.ps1 (no Docker).
#
# Why it exists: Save-Full masked a hand-kept list ($pw, $appPw, $key, $fsKey) and not the ob_workbench role's generated password
# ($script:wbRole[*].pw, made by Use-ObWorkbenchRole), so a log line that echoed it (a server log's STATEMENT line, a failing check's detail)
# would have landed in <Evidence>-full-logs in clear. Now:
#   - a secret is registered ONCE (Add-LabSecret) where it is generated; the role objects ($script:wbRole[*].pw) are read at mask time,
#     so a new generated role password is masked without anyone adding it to a list;
#   - Write-LabLog / Write-LabFullLog are the only writers: every log file passes through Protect-LabText first;
#   - Protect-LabText masks by VALUE (longest first) and by SHAPE (NAME_PASSWORD=..., PASSWORD '...', x-brain-key, bearer tokens);
#     masking an already masked text changes nothing;
#   - Assert-LabLogsClean scans the full-logs directory AND the evidence directory at the end of the run; a hit FAILS the run. It reports
#     file, line and the rule that hit, never the value.
# A secret shorter than 8 characters cannot be masked by value without mangling ordinary text: registering one FAILS the run (it is never
# silently skipped). Env var NAMES only appear in this file; no value is ever printed.

$script:LabSecrets = New-Object System.Collections.ArrayList
$script:LabMinSecretLength = 8
$script:LabMask = '***'
# every directory a lab log is written to: the writers register theirs, the runner registers the evidence directory it publishes to (Add-LabLogDir)
$script:LabLogDirs = @{}
$script:LabWriteErrors = 0

function Write-LabSecretFail([string]$m) {
  if (Get-Command Fail -CommandType Function -ErrorAction SilentlyContinue) { Fail $m } else { Write-Host "  FAIL  $m"; $script:fail++ }
}

# Register generated secrets. $Name is for the message only (an env var name, never a value). Empty / null is "no secret" and is ignored.
function Add-LabSecret([string]$Name, [string[]]$Value) {
  foreach ($v in @($Value)) {
    if ([string]::IsNullOrEmpty($v)) { continue }
    if ($v.Length -lt $script:LabMinSecretLength) {
      Write-LabSecretFail "lab secret '$Name' is $($v.Length) characters, under $($script:LabMinSecretLength): it cannot be masked by value (the lab must generate a longer one)"
      continue
    }
    if (-not $script:LabSecrets.Contains($v)) { [void]$script:LabSecrets.Add($v) }
  }
}

# Registration at birth: generate a lab secret AND register it in one call. $Alphabet 'hex' (0-9a-f) or 'alnum' (0-9a-z); the value is
# returned and never printed. The runners and Use-ObWorkbenchRole generate secrets ONLY this way (lab-secrets.test.ps1 checks it statically).
function New-LabSecret([string]$Name, [int]$Length = 24, [string]$Alphabet = 'alnum') {
  $set = if ($Alphabet -eq 'hex') { 48..57 + 97..102 } else { 48..57 + 97..122 }
  $v = -join ($set | Get-Random -Count ([Math]::Min($Length, $set.Count)) | ForEach-Object { [char]$_ })
  Add-LabSecret $Name $v
  return $v
}

# Every secret to mask now: the registered ones plus the passwords held by the role objects ($script:wbRole[*].pw, Use-ObWorkbenchRole's
# output) - read live, so a role made after the last Add-LabSecret is covered.
function Get-LabSecretList([string[]]$Extra = @()) {
  $all = New-Object System.Collections.ArrayList
  foreach ($v in @($script:LabSecrets) + @($Extra)) { if ($v) { [void]$all.Add([string]$v) } }
  $wr = Get-Variable -Name wbRole -Scope Script -ErrorAction SilentlyContinue
  if ($wr -and $wr.Value -is [hashtable]) {
    foreach ($r in $wr.Value.Values) {
      if ($r -is [hashtable] -and $r.ContainsKey('pw') -and $r['pw']) {
        $p = [string]$r['pw']
        if ($p.Length -lt $script:LabMinSecretLength) { Write-LabSecretFail "a lab role password is $($p.Length) characters, under $($script:LabMinSecretLength): it cannot be masked by value"; continue }
        [void]$all.Add($p)
      }
    }
  }
  return @($all | Where-Object { $_.Length -ge $script:LabMinSecretLength } | Sort-Object -Unique | Sort-Object -Property Length -Descending)
}

# The secret-shaped patterns (name, regex), ALL case-insensitive. Group 'pre' is kept, group 'val' is the value. An env-style name needs an
# underscore before PASSWORD / SECRET / KEY / TOKEN (DB_PASSWORD, db_password), so a bare fixture "password=hunter2" in a test's own output is not touched.
$script:LabShapes = @(
  @{ Rule = 'env-assignment'; Rx = '(?<pre>(?i:\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:password|secret|key|token)=))(?<val>[^\s"''`]+)' },
  @{ Rule = 'role-password-literal'; Rx = '(?<pre>(?i:\bPASSWORD\s+))(?<val>''[^'']*'')' },
  @{ Rule = 'brain-key-header'; Rx = '(?<pre>(?i:x-brain-key)["'']?\s*[:=]\s*["'']?)(?<val>[^\s"'']+)' },
  @{ Rule = 'bearer-token'; Rx = '(?<pre>(?i:\bbearer\s+))(?<val>[A-Za-z0-9._~+/=-]{16,})' }
)

function Test-LabMaskedValue([string]$v) {
  $t = $v.Trim([char]39, [char]34)
  return ($t -eq '' -or $t -eq $script:LabMask)
}

# Mask a text: by value first, then by shape. Idempotent. Pure.
function Protect-LabText([string]$Text, [string[]]$Extra = @()) {
  if ($null -eq $Text) { return '' }
  $t = [string]$Text
  foreach ($s in (Get-LabSecretList $Extra)) { $t = $t.Replace($s, $script:LabMask) }
  foreach ($sh in $script:LabShapes) {
    $t = [regex]::Replace($t, $sh.Rx, {
        param($m)
        if (Test-LabMaskedValue $m.Groups['val'].Value) { return $m.Value }
        $q = if ($m.Groups['val'].Value.StartsWith("'")) { "'" + $script:LabMask + "'" } else { $script:LabMask }
        return $m.Groups['pre'].Value + $q
      })
  }
  return $t
}

# The writers. Every lab log goes through one of them.
function Add-LabLogDir([string]$Dir) { if ($Dir) { $script:LabLogDirs[[System.IO.Path]::GetFullPath($Dir)] = $true } }
function Write-LabLog([string]$Dir, [string]$Name, [string]$Text, [switch]$Append, [string[]]$Extra = @()) {
  Add-LabLogDir $Dir
  $p = Join-Path $Dir $Name
  $t = Protect-LabText $Text $Extra
  $enc = New-Object System.Text.UTF8Encoding $false
  if ($Append) { [System.IO.File]::AppendAllText($p, $t + "`n", $enc) } else { [System.IO.File]::WriteAllText($p, $t, $enc) }
}
function Write-LabFullLog([string]$Dir, [string]$Name, [string]$Text, [string[]]$Extra = @()) {
  try { Write-LabLog $Dir $Name $Text -Append -Extra $Extra } catch { $script:LabWriteErrors++ }
}

# The scan: every file under the directories, by value (the given secrets, held in memory only) and by shape. Returns
# @{ File; Line; Rule } records - never the value. Rule 'value' = a registered/role secret; the shape rules are the ones above.
function Find-LabSecretHits([string[]]$Dirs, [string[]]$Extra = @()) {
  $secrets = Get-LabSecretList $Extra
  $hits = New-Object System.Collections.ArrayList
  foreach ($d in @($Dirs)) {
    if (-not $d -or -not (Test-Path -LiteralPath $d)) { continue }
    $all = @(Get-ChildItem -LiteralPath $d -Recurse -File -Force)
    # a registered value split across consecutive part files (<stem>.partN.<ext>, SaveParts): join the parts of one stem and look by value
    $groups = @($all | Where-Object { $_.Name -match '\.part\d+\.[^.]+$' } | Group-Object { $_.DirectoryName + '|' + ($_.Name -replace '\.part\d+(\.[^.]+)$', '$1') })
    foreach ($g in $groups) {
      $parts = @($g.Group | Sort-Object { [int]([regex]::Match($_.Name, '\.part(\d+)\.').Groups[1].Value) })
      $joined = (@($parts | ForEach-Object { [System.IO.File]::ReadAllText($_.FullName) }) -join '')
      foreach ($s in $secrets) { if ($joined.Contains($s)) { [void]$hits.Add(@{ File = $parts[0].FullName; Line = 0; Rule = 'value-across-parts' }) } }
    }
    foreach ($f in $all) {
      $i = 0
      foreach ($l in [System.IO.File]::ReadLines($f.FullName)) {
        $i++
        foreach ($s in $secrets) { if ($l.Contains($s)) { [void]$hits.Add(@{ File = $f.FullName; Line = $i; Rule = 'value' }) } }
        foreach ($sh in $script:LabShapes) {
          foreach ($m in [regex]::Matches($l, $sh.Rx)) {
            if (-not (Test-LabMaskedValue $m.Groups['val'].Value)) { [void]$hits.Add(@{ File = $f.FullName; Line = $i; Rule = $sh.Rule }) }
          }
        }
      }
    }
  }
  return $hits.ToArray()
}

# Proof that the scan LOOKS WHERE THE LOGS ARE: a canary file holding a freshly registered fake secret is dropped (raw, hidden, and in a hidden
# sub-directory) into every directory the writers used (the registry above, existing ones only), then the scan runs over $ScanDirs and must report
# every canary by value. The canaries are removed and unregistered before the real scan. Returns @{ Dirs; Missed } (Missed = canaries not reported).
function Invoke-LabScanAim([string[]]$ScanDirs, [string[]]$Extra = @()) {
  $canaries = @(); $subs = @(); $names = @(); $missed = @(); $left = 0
  try {
    foreach ($d in @($script:LabLogDirs.Keys)) {
      if (-not (Test-Path -LiteralPath $d -PathType Container)) { continue }
      $sub = Join-Path $d '.labcanary-dir'
      New-Item -ItemType Directory -Force $sub | Out-Null; $subs += $sub
      foreach ($f in @((Join-Path $d '.labcanary-root.log'), (Join-Path $sub 'canary.log'))) {
        $v = New-LabSecret 'CANARY' 24; $names += $v
        [System.IO.File]::WriteAllText($f, "canary line $v end`n")
        [System.IO.File]::SetAttributes($f, [System.IO.FileAttributes]::Hidden)
        $canaries += @{ File = [System.IO.Path]::GetFullPath($f); Dir = $d }
      }
    }
    $hits = @(Find-LabSecretHits $ScanDirs $Extra)
    $seen = @($hits | Where-Object { $_.Rule -eq 'value' } | ForEach-Object { [System.IO.Path]::GetFullPath($_.File) })
    $missed = @($canaries | Where-Object { $seen -notcontains $_.File })
  } finally {
    # whatever happened above, the canaries are removed and unregistered; then it is CHECKED that they are gone (a leftover fails the run)
    foreach ($c in $canaries) { if (Test-Path -LiteralPath $c.File) { [System.IO.File]::SetAttributes($c.File, [System.IO.FileAttributes]::Normal); Remove-Item -LiteralPath $c.File -Force -ErrorAction SilentlyContinue } }
    foreach ($sd in $subs) { Remove-Item -LiteralPath $sd -Recurse -Force -ErrorAction SilentlyContinue }
    foreach ($v in $names) { [void]$script:LabSecrets.Remove($v) }
    $left = @($canaries | Where-Object { Test-Path -LiteralPath $_.File }).Count + @($subs | Where-Object { Test-Path -LiteralPath $_ }).Count
  }
  return @{ Dirs = @($canaries | ForEach-Object { $_.Dir } | Sort-Object -Unique).Count; Missed = $missed.Count; Left = $left }
}

# End of run: first the aim proof (a canary in every log directory must be seen by the scan, else the run FAILS), then the real scan; a hit
# FAILS the run (Fail), one line per hit; returns the hit count.
function Assert-LabLogsClean([string[]]$Dirs, [string[]]$Extra = @()) {
  $aim = Invoke-LabScanAim $Dirs $Extra
  Check ($script:LabLogDirs.Count -gt 0 -and $aim.Dirs -gt 0 -and $aim.Missed -eq 0) "secret scan aim: a canary secret planted in every log directory the writers used ($($aim.Dirs) existing of $($script:LabLogDirs.Count) registered) was found by the scan ($($aim.Missed) missed)"
  Check ($aim.Left -eq 0) "secret scan aim: the canaries were removed again ($($aim.Left) left behind)"
  Check ($script:LabWriteErrors -eq 0) "secret scan: every full-log write succeeded ($($script:LabWriteErrors) failed)"
  $h = @(Find-LabSecretHits $Dirs $Extra)
  foreach ($x in $h) { Write-Host "    secret scan: $($x.File):$($x.Line) rule=$($x.Rule)" }
  Check ($h.Count -eq 0) "secret scan: no generated secret and no secret-shaped value in any log under the full-logs and evidence directories ($($h.Count) hit(s); by value for $(@(Get-LabSecretList $Extra).Count) secrets, by shape for $($script:LabShapes.Count) rules)"
  return $h.Count
}

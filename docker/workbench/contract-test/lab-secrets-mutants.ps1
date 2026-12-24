# lab-secrets-mutants.ps1 - rw-lab-mask-wbrole: the mutants lab-secrets.test.ps1 must kill (no Docker).
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\lab-secrets-mutants.ps1
#
# Each mutant is a scratch copy of lab-secrets.ps1 (and, for the wiring ones, of the two runners) with ONE change; lab-secrets.test.ps1 is
# run over it and must go red (exit 1). A mutant the test passes SURVIVED and fails this script. The real files are never touched.
param([string[]]$Only = @())   # mutant ids to run, e.g. -Only M1,R5 (default: all)
$ErrorActionPreference = 'Stop'
$ct = $PSScriptRoot
$root = Join-Path $env:TEMP ('lab-secrets-mut-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $root | Out-Null
$fail = 0
function Read-Lf([string]$p) { return ([System.IO.File]::ReadAllText($p) -replace "`r`n", "`n") }
function Write-Lf([string]$p, [string]$t) { [System.IO.File]::WriteAllText($p, $t, (New-Object System.Text.UTF8Encoding $false)) }
$helperSrc = Read-Lf (Join-Path $ct 'lab-secrets.ps1')
$refSrc = Read-Lf (Join-Path $ct 'run-references-tests.ps1')
$conSrc = Read-Lf (Join-Path $ct 'run-contract-tests.ps1')
$roleSrc = Read-Lf (Join-Path $ct 'ob-workbench-role.ps1')
$guardSrc = Read-Lf (Join-Path $ct 'lab-secrets-guard.ps1')
# name, target (helper|references|contract), the text to find (must occur once), the replacement
$mutants = @(
  @('M1 the wbRole password dropped from the mask list', 'helper', 'foreach ($r in $wr.Value.Values) {', 'foreach ($r in @()) {'),
  @('M2 mask applied to Save but not to Save-Full (the full-log writer writes raw text)', 'helper', 'try { Write-LabLog $Dir $Name $Text -Append -Extra $Extra } catch { $script:LabWriteErrors++ }', 'try { [System.IO.File]::AppendAllText((Join-Path $Dir $Name), $Text + "`n") } catch { }'),
  @('M3 the end-of-run scan disabled (finds nothing)', 'helper', '$h = @(Find-LabSecretHits $Dirs $Extra)', '$h = @()'),
  @('M4 a short secret treated as unmaskable without failing', 'helper', 'Write-LabSecretFail "lab secret ''$Name'' is', '$null = "lab secret ''$Name'' is'),
  @('M5 the masking by value dropped (shapes only)', 'helper', 'foreach ($s in (Get-LabSecretList $Extra)) { $t = $t.Replace($s, $script:LabMask) }', ''),
  @('M6 the shape scan blind (by value only)', 'helper', 'if (-not (Test-LabMaskedValue $m.Groups[''val''].Value)) { [void]$hits.Add(@{ File = $f.FullName; Line = $i; Rule = $sh.Rule }) }', ''),
  @('M7 references runner: Save-Full back to a hand-kept list', 'references', 'function Save-Full([string]$name, [string]$text) { Write-LabFullLog $fullDir $name $text }', 'function Save-Full([string]$name, [string]$text) { foreach ($sec in @($pw, $appPw, $key, $fsKey)) { if ($sec) { $text = $text.Replace($sec, ''***'') } }; [System.IO.File]::AppendAllText((Join-Path $fullDir $name), $text + "`n") }'),
  @('M8 references runner: the end-of-run scan removed', 'references', '$null = Assert-LabLogsClean @($fullDir, $Evidence)', ''),
  @('M9 contract runner: Save writes raw text to the staging directory', 'contract', '  Write-LabLog $evStage $name $text', '  [System.IO.File]::WriteAllText((Join-Path $evStage $name), $text, (New-Object System.Text.UTF8Encoding $false))'),
  @('M10 contract runner: the end-of-run scan removed', 'contract', '$null = Assert-LabLogsClean @($Evidence, $rawDir)', ''),
  @('M11 the PASSWORD-literal shape made case-sensitive', 'helper', '(?i:\bPASSWORD\s+)', '\bPASSWORD\s+'),
  @('M12 the bearer shape made case-sensitive', 'helper', '(?i:\bbearer\s+)', '\bbearer\s+'),
  @('M13 the x-brain-key shape made case-sensitive', 'helper', '(?i:x-brain-key)', 'x-brain-key'),
  @('M14 the NAME_PASSWORD= shape made case-sensitive', 'helper', '(?i:\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:password|secret|key|token)=)', '\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:password|secret|key|token)='),
  @('M15 the end scan does not recurse', 'helper', 'Get-ChildItem -LiteralPath $d -Recurse -File -Force', 'Get-ChildItem -LiteralPath $d -File -Force'),
  @('M16 the end scan reads only the first 200 lines', 'helper', 'foreach ($l in [System.IO.File]::ReadLines($f.FullName)) {', 'foreach ($l in ([System.IO.File]::ReadLines($f.FullName) | Select-Object -First 200)) {'),
  @('M17 masking skipped for a text over 4000 characters', 'helper', 'if ($null -eq $Text) { return '''' }', 'if ($null -eq $Text) { return '''' }; if ($Text.Length -gt 4000) { return $Text }'),
  @('M18 the scan no longer joins part files (a value split across parts goes unseen)', 'helper', 'foreach ($s in $secrets) { if ($joined.Contains($s))', 'foreach ($s in @()) { if ($joined.Contains($s))'),
  @('M19 D2: SaveParts splits before it masks', 'contract', '$plain = Protect-LabText ([regex]::Replace($text, "$([char]27)\[[0-9;]*m", ''''))', '$plain = [regex]::Replace($text, "$([char]27)\[[0-9;]*m", '''')'),
  @('M20 D1: a generated key made without the helper (unregistered)', 'contract', '$kAo = New-LabSecret ''RESEARCH_E2E_AO_KEY'' 32 hex', '$kAo = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })'),
  @('M21 D3: the raw mutant log written without the mask', 'contract', 'Write-LabLog $rawDir (Split-Path -Leaf $rawPath) $vd.Clean', '[System.IO.File]::WriteAllText($rawPath, $vd.Clean, (New-Object System.Text.UTF8Encoding $false))'),
  @('M22 references Snap-Engine writes the full log raw', 'references', 'Save-Full ''engine-snapshots.log'' ("== $(Get-Date -Format o) $when', '[System.IO.File]::AppendAllText((Join-Path $fullDir ''engine-snapshots.log''), "== $(Get-Date -Format o) $when'),
  @('M23 Use-ObWorkbenchRole generates the role password without the helper', 'role', 'New-LabSecret ''DB_PASSWORD (ob_workbench)'' 24 } else', '-join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ }) } else'),
  @('M24 a hand-kept -replace of a key comes back in the contract runner', 'contract', "  Save 'dredd.log' `$o`n", "  Save 'dredd.log' (`$o -replace `$key, '***')`n"),
  @('M25 a registered role password generated plainly in the contract runner', 'contract', '$appPw = New-LabSecret ''DB_PASSWORD (ob_app_memory)'' 24', '$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })')
  @('G1 the references scan drops the full-logs directory', 'references', '$null = Assert-LabLogsClean @($fullDir, $Evidence)', '$null = Assert-LabLogsClean @($Evidence)'),
  @('G2 the contract scan looks at the staging directory instead of the evidence directory', 'contract', '$null = Assert-LabLogsClean @($Evidence, $rawDir)', '$null = Assert-LabLogsClean @($evStage, $rawDir)'),
  @('G3 the scan skips hidden files (no -Force)', 'helper', 'Get-ChildItem -LiteralPath $d -Recurse -File -Force', 'Get-ChildItem -LiteralPath $d -Recurse -File'),
  @('G11 Write-LabFullLog writes the raw text when the masked write fails', 'helper', 'catch { $script:LabWriteErrors++ }', 'catch { [System.IO.File]::AppendAllText((Join-Path $Dir $Name), $Text) }'),
  @('G12 the aim proof is switched off (it always reports every canary found)', 'helper', '$aim = Invoke-LabScanAim $Dirs $Extra', '$aim = @{ Dirs = 1; Missed = 0 }'),
  @('G13 the end check no longer counts failed full-log writes', 'helper', '$script:LabWriteErrors -eq 0)', '$true)'),
  @('G14 the runner no longer registers its evidence directory', 'contract', 'Add-LabLogDir $Evidence   # the directory the evidence gate publishes the logs to: the end-of-run scan must be able to see a canary there', ''),
  @('G15 the failed-mutant output is printed raw again', 'contract', 'Write-Host "    | $(Protect-LabText $_)"', 'Write-Host "    | $_"'),
  @('G16 the Dredd failures are printed raw again', 'references', 'Write-Host (Protect-LabText "        DREDD $($l.Trim())")', 'Write-Host "        DREDD $($l.Trim())"'),
  @('GD1 guard: aliases are not resolved (tee, sc, ac)', 'guard', '  $a = Get-Alias -Name $Name -ErrorAction SilentlyContinue', '  $a = $null'),
  @('GD2 guard: file redirections are not looked at', 'guard', "if (`$n -is [System.Management.Automation.Language.FileRedirectionAst]) {", "if (`$false) {"),
  @('GD3 guard: docker cp to a host path is not flagged', 'guard', "Add-Hit `$n 'docker-cp-host' }`n          } else", "}`n          } else"),
  @('GD4 guard: RNGCryptoServiceProvider and System.Random are not random sources', 'guard', "(Random|RandomNumberGenerator|RNGCryptoServiceProvider|Membership|SecureRandom)`$'", "(RandomNumberGenerator)`$'"),
  @('GD5 guard: [guid]::NewGuid() is not a random source', 'guard', "if (`$tn -match '(^|\.)Guid`$' -and `$mem -eq 'NewGuid') { Add-Hit `$n 'random' }", ""),
  @('GD6 guard: Start-Transcript and Tee-Object are not write commands', 'guard', 'Out-File|Set-Content|Add-Content|Tee-Object|Start-Transcript|', 'Out-File|Set-Content|Add-Content|'),
  @('GD7 guard: Start-Process with a redirect is not flagged', 'guard', "if (`$name -eq 'Start-Process' -and", "if (`$false -and"),
  @('P1 planted: a password made by a guid (the tester plant)', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n`$pass = [guid]::NewGuid().ToString('N')"),
  @('P2 planted: a hashtable password made by a guid', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n`$cfg = @{ password = [guid]::NewGuid().ToString() }"),
  @('P3 planted: RNGCryptoServiceProvider bytes', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n`$g = [Security.Cryptography.RNGCryptoServiceProvider]::new()"),
  @('P4 planted: System.Random', 'references', '$net = "rwp2a-net-$rand"', "`$net = `"rwp2a-net-`$rand`"`n`$rr = New-Object System.Random"),
  @('P5 planted: docker cp out to the evidence folder', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n`$null = Dk cp `"`${dbA}:/var/log/x.log`" (Join-Path `$evStage 'x.log')"),
  @('P6 planted: > to a Join-Path target', 'references', '$net = "rwp2a-net-$rand"', "`$net = `"rwp2a-net-`$rand`"`n`"x`" > (Join-Path `$Evidence 'a.log')"),
  @('P7 planted: | tee to a path', 'references', '$net = "rwp2a-net-$rand"', "`$net = `"rwp2a-net-`$rand`"`n`"x`" | tee C:\t\a.log"),
  @('P8 planted: Start-Transcript', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`nStart-Transcript -Path C:\t\x.log"),
  @('P9 planted: a second copy of an allowed statement (over-count)', 'references', 'Copy-Item $vaultPre $vaultPost -Recurse', "Copy-Item `$vaultPre `$vaultPost -Recurse`n  Copy-Item `$vaultPre `$vaultPost -Recurse"),
  @('N4 guard: dot-sourced helpers are not followed', 'guard', '      $queue.Enqueue([System.IO.Path]::GetFullPath($target))', ''),
  @('N5 guard: an unresolvable dot-source is tolerated', 'guard', '[void]$fail.Add("unresolved dot-source in', '$null = ("unresolved dot-source in'),
  @('N6 guard: a dot-sourced file that is missing is tolerated', 'guard', '[void]$fail.Add("dot-sourced file not found in', '$null = ("dot-sourced file not found in'),
  @('N7 the canaries are not removed after the aim proof', 'helper', 'foreach ($c in $canaries) { if (Test-Path -LiteralPath $c.File) {', 'foreach ($c in @()) { if (Test-Path -LiteralPath $c.File) {'),
  @('N8 guard: docker cp to a C:/ destination is read as a container path again', 'guard', '[A-Za-z0-9_.-]{2,}):[/~A-Za-z]', '[A-Za-z0-9_.-]+):[/~A-Za-z]'),
  @('N9 guard: Rename-Item, Compress-Archive and Export-* are not write commands', 'guard', '|Rename-Item|Compress-Archive|Expand-Archive|Export-[A-Za-z]+|Set-Item)$', '|Expand-Archive|Set-Item)$'),
  @('N10 the contract raw log goes back to %TEMP% itself', 'contract', 'Write-LabLog $rawDir (Split-Path -Leaf $rawPath) $vd.Clean', 'Write-LabLog $env:TEMP (Split-Path -Leaf $rawPath) $vd.Clean'),
  @('N11 the contract scan drops the raw-log folder', 'contract', '$null = Assert-LabLogsClean @($Evidence, $rawDir)', '$null = Assert-LabLogsClean @($Evidence)'),
  @('Q1 planted: a dot-sourced helper that writes a secret', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n. (Join-Path `$PSScriptRoot 'planted-helper.ps1')", @{ name = 'planted-helper.ps1'; content = '[System.IO.File]::WriteAllText($p, $secret)' }),
  @('Q2 planted: a dot-source that cannot be resolved statically', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n. `$somewhere"),
  @('Q3 planted: a second git archive (over-count of an allowed native call)', 'references', '$net = "rwp2a-net-$rand"', "`$net = `"rwp2a-net-`$rand`"`n& git -C `$ob1 archive --format=zip -o `$baseZip `$BaseSha docker/workbench"),
  @('Q4 planted: cmd /c writes a file', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n& cmd /c `"echo x > y`""),
  @('Q5 planted: python writes a file', 'references', '$net = "rwp2a-net-$rand"', "`$net = `"rwp2a-net-`$rand`"`n& python x.py"),
  @('Q6 planted: git clone', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n& git clone `$a `$b"),
  @('R1 guard: the read-only list is back (git diff / show / log and docker image are judged harmless by their first word)', 'guard', "if (`$name -and -not `$KnownFunctions.ContainsKey(`$name) -and `$name -ne 'Dk') {", "if (`$name -and -not `$KnownFunctions.ContainsKey(`$name) -and `$name -ne 'Dk' -and -not (`$name -eq 'git' -and `$els[3].Extent.Text -in @('diff','show','log','rev-parse','status')) -and -not (`$name -eq 'docker' -and `$els[1].Extent.Text -in @('image','ps'))) {"),
  @('R2 guard: native-program detection removed altogether', 'guard', "if (-not `$isPs) { Add-Hit `$n 'native' }", ""),
  @('R3 guard: a hyphenated name is taken for a cmdlet without resolving it', 'guard', "`$isPs = [bool](Get-Command -Name `$name -CommandType Cmdlet, Function, Alias -ErrorAction SilentlyContinue)", "`$isPs = `$true"),
  @('R4 guard: docker save / export / -o through the Dk wrapper are not flagged', 'guard', "Add-Hit `$n 'docker-write' }", "}"),
  @('R5 planted: git diff --output writes a file', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n& git -C `$ob1 diff --output=f.txt"),
  @('R6 planted: git show --output writes a file', 'references', '$net = "rwp2a-net-$rand"', "`$net = `"rwp2a-net-`$rand`"`n& git show --output=f.txt HEAD"),
  @('R7 planted: git log --output writes a file', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n& git log --output=f.txt"),
  @('R8 planted: docker image save -o writes a file', 'references', '$net = "rwp2a-net-$rand"', "`$net = `"rwp2a-net-`$rand`"`n& docker image save -o f.tar img"),
  @('R9 planted: docker-compose (a hyphenated program)', 'contract', '$net = "rwp0-net-$rand"', "`$net = `"rwp0-net-`$rand`"`n& docker-compose up"),
  @('R10 planted: Dk image save -o through the wrapper', 'references', '$net = "rwp2a-net-$rand"', "`$net = `"rwp2a-net-`$rand`"`n`$null = Dk image save -o f.tar img")
)
# rw-mutant-runner-align: judged by the shared rule (mutant-verdict.ps1), after a baseline run of the unmutated test. A mutant is KILLED only when the test
# exits non-zero AND prints its own summary "N check(s) FAILED" (N >= 1): a crash, a missing summary or a time-out is a MUTANT ERROR, never a kill.
. (Join-Path $ct 'mutant-verdict.ps1')
function Invoke-SecretsTest([string[]]$TestArgs) {
  $ErrorActionPreference = 'Continue'
  $o = & powershell -NoProfile -File (Join-Path $ct 'lab-secrets.test.ps1') @TestArgs 2>&1 | Out-String
  $rc = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
  $sm = [regex]::Match($o, '(\d+) check\(s\) FAILED')
  [pscustomobject]@{ rc = $rc; out = $o; summary = $sm.Success; failed = $(if ($sm.Success) { [int]$sm.Groups[1].Value } else { 0 }) }
}
$Only = @($Only | ForEach-Object { $_ -split "," } | Where-Object { $_ })   # -File passes "M1,R5" as one string
if ($Only.Count) { $mutants = @($mutants | Where-Object { $m0 = $_[0]; @($Only | Where-Object { $m0 -like "$_ *" }).Count }) }
Assert-MutantsSelected $mutants.Count 'lab-secrets-mutants.ps1'
$b = Invoke-SecretsTest @()
if ($b.rc -ne 0 -or $b.summary -or $b.out -notmatch 'all checks passed') { Write-Host "REFUSED: the unmutated lab-secrets.test.ps1 is not green (exit $($b.rc)); stop"; Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue; exit 2 }
Write-Host '  baseline: green (all checks passed)'
$n = 0
foreach ($m in $mutants) {
  $n++
  $d = Join-Path $root "m$n"; New-Item -ItemType Directory -Force $d | Out-Null
  Copy-Item (Join-Path $ct '*.ps1') $d   # the closure of dot-sourced helpers must resolve inside the scratch directory
  $h = $helperSrc; $r = $refSrc; $c = $conSrc; $ro = $roleSrc; $gd = $guardSrc
  $target = switch ($m[1]) { 'helper' { 'h' } 'references' { 'r' } 'contract' { 'c' } 'role' { 'ro' } 'guard' { 'gd' } }
  $text = Get-Variable -Name $target -ValueOnly
  $idx = $text.IndexOf($m[2])
  if ($idx -lt 0 -or $text.IndexOf($m[2], $idx + 1) -ge 0) { Write-Host "  FAIL  $($m[0]): the text to mutate was not found exactly once (the mutant is stale)"; $fail++; continue }
  $text = $text.Substring(0, $idx) + $m[3] + $text.Substring($idx + $m[2].Length)
  Set-Variable -Name $target -Value $text
  Write-Lf (Join-Path $d 'lab-secrets.ps1') $h; Write-Lf (Join-Path $d 'run-references-tests.ps1') $r; Write-Lf (Join-Path $d 'run-contract-tests.ps1') $c; Write-Lf (Join-Path $d 'ob-workbench-role.ps1') $ro; Write-Lf (Join-Path $d 'lab-secrets-guard.ps1') $gd
  if ($m.Count -ge 5) { Write-Lf (Join-Path $d $m[4].name) $m[4].content }
  $t = Invoke-SecretsTest @('-Helper', (Join-Path $d 'lab-secrets.ps1'), '-Dir', $d, '-Guard', (Join-Path $d 'lab-secrets-guard.ps1'))
  if ($t.rc -eq 0) { Write-Host "  SURVIVED  $($m[0])"; $fail++ }
  elseif ((Get-LabKillVerdict $t.summary $t.failed '' '') -eq 'killed') { Write-Host "  KILLED    $($m[0]) (exit $($t.rc), $($t.failed) failing check(s))" }
  else { Write-Host "  MUTANT ERROR  $($m[0]): exit $($t.rc) with no 'N check(s) FAILED' summary; the run broke, which proves nothing about the mutant"; $fail++ }
}
Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
if ($fail) { Write-Host "$fail mutant problem(s)"; exit 1 }
Write-Host "all $($mutants.Count) mutants killed"
exit 0

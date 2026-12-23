# run-chat-subjects-mutants.ps1 - rwr-chat-subjects-api: applies each mutant of chat-subjects-mutants.json to a COPY of src/ and runs the
# unit tests (src/rooms/subjects_test.ts + chat_test.ts); a mutant is KILLED when they fail. The tree itself is never edited.
#   powershell -NoProfile -File run-chat-subjects-mutants.ps1 [-Only M1,M2] [-Evidence <file>]
# Needs deno on the PATH (the unit tests are pure). Exit 0 = every mutant killed AND the unmutated copy is green.
param([string[]]$Only = @(), [string]$Evidence = '')
$ErrorActionPreference = 'Continue'
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
. (Join-Path $PSScriptRoot 'mutant-verdict.ps1')  # rw-mutant-runner-align: killed = non-zero AND a named failing test; a crash is a MUTANT ERROR
$mut = @(Read-MutantList (Join-Path $ct 'chat-subjects-mutants.json') 'run-chat-subjects-mutants.ps1' -NameKey 'name' -ChangeKeys @('edits'))  # read AND checked: missing / garbage / {} / an entry without a name or a change is refused (exit 2)
Assert-MutantsSelected @($mut | Where-Object { -not $Only.Count -or $Only -contains $_.name }).Count 'run-chat-subjects-mutants.ps1'  # an empty list or a filter that keeps none judges nothing: refused before the baseline
$tmp = Join-Path $env:TEMP ("csm-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $tmp | Out-Null
$lines = @(); $survived = 0
function Run-Tests([string]$root) {
  Push-Location $root
  try { $d = Invoke-DenoJunit (Get-Command deno).Source (Get-Location).Path @('--allow-env', '--allow-read', '--allow-net', 'src/rooms/subjects_test.ts', 'src/rooms/chat_test.ts', 'src/rooms/actas_test.ts'); return @{ rc = $d.rc; out = $d.out; timedOut = $d.timedOut; report = $d.report } } finally { Pop-Location }
}
function Copy-Tree([string]$dst) {
  New-Item -ItemType Directory -Force $dst | Out-Null
  Copy-Item -Recurse -Force (Join-Path $wb 'src') (Join-Path $dst 'src')
  Copy-Item -Force (Join-Path $wb 'deno.json') $dst
  if (Test-Path (Join-Path $wb 'deno.lock')) { Copy-Item -Force (Join-Path $wb 'deno.lock') $dst }
}
try {
  $base = Join-Path $tmp 'base'; Copy-Tree $base
  $r = Run-Tests $base
  $bp = Get-BaselineProblem $r.rc $r.timedOut $r.report
  $lines += "unmutated copy: $(if ($null -eq $bp) { "GREEN ($($r.report.ran) tests ran)" } else { "RED (stop): $bp" })"; Write-Host $lines[-1]
  if ($bp) { Write-Host ($r.out -split "`n" | Select-Object -Last 15); exit 1 }
  $baselineRan = $r.report.ran; $baselineInc = $r.report.incomplete
  foreach ($m in $mut) {
    if ($Only.Count -and $Only -notcontains $m.name) { continue }
    $dir = Join-Path $tmp $m.name; Copy-Tree $dir
    $applied = $true
    foreach ($e in $m.edits) {
      $f = Join-Path (Join-Path $dir 'src') $e.file
      $t = [System.IO.File]::ReadAllText($f)
      $nl = if ($t.Contains("`r`n")) { "`r`n" } else { "`n" }
      $t = $t.Replace("`r`n", "`n")
      if (-not $t.Contains($e.find)) { $applied = $false; break }
      $i = $t.IndexOf($e.find)
      $t = $t.Substring(0, $i) + $e.replace + $t.Substring($i + $e.find.Length)
      [System.IO.File]::WriteAllText($f, $t.Replace("`n", $nl), (New-Object System.Text.UTF8Encoding $false))
    }
    if (-not $applied) { $lines += "$($m.name): NOT APPLIED (find text missing) - $($m.what)"; $survived++; Write-Host $lines[-1]; continue }
    $r = Run-Tests $dir
    $failed = if ($r.report) { (@($r.report.failed) | Select-Object -First 3) -join ' || ' } else { '' }
    $vd = [pscustomobject]@{ Kind = (Get-MutantJudgement $r.rc $r.timedOut $r.report $baselineRan "" $baselineInc); Clean = $r.out }
    if ($vd.Kind -eq 'killed') { $lines += "$($m.name): KILLED - $($m.what)  [$failed]" }
    elseif ($vd.Kind -eq 'survived') { $lines += "$($m.name): SURVIVED - $($m.what)"; $survived++ }
    else { $lines += "$($m.name): MUTANT ERROR - the run broke, a suite did not load or a test did not finish, or the test count differs from the baseline (exit $($r.rc)); this is not a kill - $($m.what)  [$(($vd.Clean -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 3) -join ' || ')]"; $survived++ }
    Write-Host $lines[-1]
    Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue
  }
} finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
$lines += "survivors: $survived"
if ($Evidence) { [System.IO.File]::WriteAllText($Evidence, ($lines -join "`n") + "`n", (New-Object System.Text.UTF8Encoding $false)) }
Write-Host "== $(if ($survived) { "FAILED ($survived survivors)" } else { 'ALL KILLED' })"
exit $(if ($survived) { 1 } else { 0 })

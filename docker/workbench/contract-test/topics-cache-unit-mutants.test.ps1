# topics-cache-unit-mutants.test.ps1 - rw-mutant-runner-align: run-topics-cache-unit-mutants.ps1 must judge a mutant like mutant-verdict.ps1 does.
#   powershell -NoProfile -File topics-cache-unit-mutants.test.ps1 [-Runner <path to a run-topics-cache-unit-mutants.ps1 to judge instead>]
# Hermetic (needs deno, no docker, no database): a scratch workbench with the five test files the runner names (one real, four trivial), a
# one-line source file and its own mutants file. A COPY of the runner is run there, so it mutates only the scratch.
#   killed -> "PASS killed", survived -> FAIL, a run that crashes with no failing test -> MUTANT ERROR, exit 1 (never "PASS killed", never "ALL PASS").
# Pass the BASE copy of the runner (git show 6822aa4f:... is too old; use d2666ac9) to see the crash cases go red.
param([string]$Runner = (Join-Path $PSScriptRoot 'run-topics-cache-unit-mutants.ps1'))
$ErrorActionPreference = 'Continue'
$bad = 0
function Expect([bool]$ok, [string]$m) { if ($ok) { Write-Host "  PASS  $m" } else { Write-Host "  FAIL  $m"; $script:bad++ } }
if (-not (Get-Command deno -ErrorAction SilentlyContinue)) { Write-Host '  FAIL  deno is not on the PATH'; exit 2 }
$utf8 = New-Object System.Text.UTF8Encoding $false
function Run-Scratch($mutants, $extraTests = @{}) {
  $root = Join-Path $env:TEMP ("rwtcu-test-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
  try {
    $ct = Join-Path $root 'contract-test'
    $src = Join-Path $root 'src\contracts'
    New-Item -ItemType Directory -Force $ct, (Join-Path $src 'logic') | Out-Null
    Copy-Item $Runner (Join-Path $ct 'run-topics-cache-unit-mutants.ps1')
    Copy-Item (Join-Path $PSScriptRoot 'mutant-verdict.ps1') $ct
    [System.IO.File]::WriteAllText((Join-Path $ct 'topics-cache-unit-mutants.json'), ($mutants | ConvertTo-Json -Depth 6), $utf8)
    $val = Join-Path $src 'logic\val.ts'
    [System.IO.File]::WriteAllText($val, "export const answer = () => 42;`nexport const gate = Promise.resolve();`n", $utf8)
    [System.IO.File]::WriteAllText((Join-Path $src 'topics_cache_test.ts'), "import { answer, gate } from './logic/val.ts';`nDeno.test('answer is 42', async () => { await gate; await new Promise((r) => setTimeout(r, 80)); if (answer() !== 42) throw new Error('not 42'); });`n", $utf8)
    foreach ($t in 'topics_cache_attack_test.ts', 'db_abandon_test.ts', 'topics_clear_on_error_test.ts', 'topics_writers_test.ts') {
      [System.IO.File]::WriteAllText((Join-Path $src $t), "Deno.test('trivial $t', () => {});`n", $utf8)
    }
    foreach ($k in $extraTests.Keys) { [System.IO.File]::WriteAllText((Join-Path $src $k), $extraTests[$k], $utf8) }
    $o = (& powershell -NoProfile -File (Join-Path $ct 'run-topics-cache-unit-mutants.ps1') 2>&1 | ForEach-Object { "$_" }) -join "`n"
    $rc = $LASTEXITCODE
    $restored = ([System.IO.File]::ReadAllText($val) -eq "export const answer = () => 42;`nexport const gate = Promise.resolve();`n")
    return @{ rc = $rc; out = $o; restored = $restored }
  } finally { Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue }
}
function Mut([string]$name, [string]$to) { @{ name = $name; edits = @(@{ file = 'contracts/logic/val.ts'; find = '42;'; replace = $to }) } }
$killed = Mut 'K killed by a named test' '41;'
$crash = Mut 'C crashes with no failing test' '42 +* ;'
$dangle = Mut 'U14 a mutant the runner names as dying by an uncaught error' '42; setTimeout(() => { throw new Error("dangling"); }, 0);'
$dangleUnnamed = Mut 'X9 the same uncaught error, a mutant the runner does NOT name' '42; setTimeout(() => { throw new Error("dangling"); }, 0);'
$hang = @{ name = 'U1 a mutant the runner names as hanging'; edits = @(@{ file = 'contracts/logic/val.ts'; find = 'Promise.resolve()'; replace = 'new Promise<void>(() => {})' }) }
$hangWrongFile = @{ name = 'P-1 named as hanging in db_abandon_test.ts, but this one hangs in topics_cache_test.ts'; edits = @(@{ file = 'contracts/logic/val.ts'; find = 'Promise.resolve()'; replace = 'new Promise<void>(() => {})' }) }
$hangUnnamed = @{ name = 'H9 the same hang, a mutant the runner does NOT name'; edits = @(@{ file = 'contracts/logic/val.ts'; find = 'Promise.resolve()'; replace = 'new Promise<void>(() => {})' }) }
$survive = @{ name = 'S survives'; edits = @(@{ file = 'contracts/logic/val.ts'; find = 'answer = () =>'; replace = 'answer = (): number =>' }) }

$r = Run-Scratch @($killed)
Expect ($r.rc -eq 0 -and $r.out.Contains('PASS  killed - K killed by a named test') -and $r.out.Contains('ALL PASS')) 'a mutant that fails a named test is killed and the run ends ALL PASS'
Expect $r.restored 'the mutated file is restored'
$r = Run-Scratch @($dangle)
Expect ($r.rc -eq 0 -and $r.out.Contains('PASS  killed - U14 a mutant the runner names') -and -not $r.out.Contains('MUTANT ERROR')) 'an uncaught module error is a kill ONLY for a mutant the runner names (U14, P-1, P-4)'
$r = Run-Scratch @($dangleUnnamed)
Expect ($r.rc -ne 0 -and $r.out.Contains('MUTANT ERROR - X9') -and -not $r.out.Contains('PASS  killed - X9')) 'the same uncaught error from a mutant the runner does not name is a MUTANT ERROR'
$r = Run-Scratch @($hang)
Expect ($r.rc -eq 0 -and $r.out.Contains('PASS  killed - U1 a mutant the runner names') -and -not $r.out.Contains('MUTANT ERROR')) 'a test that never finishes is a kill ONLY for a mutant the runner names (U1)'
$r = Run-Scratch @($hangWrongFile)
Expect ($r.rc -ne 0 -and $r.out.Contains('MUTANT ERROR - P-1') -and $r.out.Contains('the first unfinished test is not in db_abandon_test.ts') -and -not $r.out.Contains('PASS  killed - P-1')) 'a hang is accepted for a named mutant only when the FIRST unfinished test is in the file that guards it (the report names it)'
$r = Run-Scratch @($hangUnnamed)
Expect ($r.rc -ne 0 -and $r.out.Contains('MUTANT ERROR - H9') -and -not $r.out.Contains('PASS  killed - H9')) 'the same hang from a mutant the runner does not name is a MUTANT ERROR'
$red = @{ 'db_abandon_test.ts' = "Deno.test('always red', () => { throw new Error('red'); });`n" }
$r = Run-Scratch @($survive) $red
Expect ($r.rc -ne 0 -and $r.out.Contains('no mutant can be judged') -and -not $r.out.Contains('PASS  killed') -and -not $r.out.Contains('ALL PASS')) 'a RED unmutated tree is refused: no mutant is judged, none reads as killed because a test was red already'
$names = @{ 'topics_writers_test.ts' = "Deno.test('passes although its name says ... FAILED', () => {});`n" }
$r = Run-Scratch @($survive) $names
Expect ($r.rc -ne 0 -and $r.out.Contains('SURVIVED - S survives') -and -not $r.out.Contains('PASS  killed')) 'a passing test with FAILED in its NAME is no failure (text is not read)'
$r = Run-Scratch @($survive)
Expect ($r.rc -ne 0 -and $r.out.Contains('SURVIVED - S survives') -and -not $r.out.Contains('ALL PASS')) 'a mutant no test catches SURVIVED and fails the run'
$r = Run-Scratch @($crash)
Expect ($r.rc -ne 0 -and -not $r.out.Contains('PASS  killed - C crashes') -and -not $r.out.Contains('ALL PASS')) 'a mutant whose run crashes with no failing test is NOT counted killed, the run does not end ALL PASS and its exit code is non-zero'
Expect ($r.out.Contains('MUTANT ERROR') -and $r.out.Contains('C crashes with no failing test')) 'it is reported as MUTANT ERROR, named'
Expect ($r.out -match 'raw output kept: \S+') 'the raw output is kept (its path is printed)'
Expect $r.restored 'the file is restored after a crash run'
$r = Run-Scratch @($killed, $crash, $survive)
Expect ($r.rc -ne 0 -and $r.out.Contains('PASS  killed - K') -and $r.out.Contains('MUTANT ERROR') -and $r.out.Contains('SURVIVED - S') -and $r.out.Contains('FAILED (2)')) 'a mixed run reports all three kinds and fails with 2 problems'
if ($bad) { Write-Host "$bad check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'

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
function Run-Scratch($mutants) {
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
    $o = (& powershell -NoProfile -File (Join-Path $ct 'run-topics-cache-unit-mutants.ps1') 2>&1 | ForEach-Object { "$_" }) -join "`n"
    $rc = $LASTEXITCODE
    $restored = ([System.IO.File]::ReadAllText($val) -eq "export const answer = () => 42;`nexport const gate = Promise.resolve();`n")
    return @{ rc = $rc; out = $o; restored = $restored }
  } finally { Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue }
}
function Mut([string]$name, [string]$to) { @{ name = $name; edits = @(@{ file = 'contracts/logic/val.ts'; find = '42;'; replace = $to }) } }
$killed = Mut 'K killed by a named test' '41;'
$crash = Mut 'C crashes with no failing test' '42 +* ;'
$dangle = Mut 'D killed by an uncaught error in a test module' '42; setTimeout(() => { throw new Error("dangling"); }, 10);'
$hang = @{ name = 'H killed by a test that never finishes'; edits = @(@{ file = 'contracts/logic/val.ts'; find = 'Promise.resolve()'; replace = 'new Promise<void>(() => {})' }) }
$survive = @{ name = 'S survives'; edits = @(@{ file = 'contracts/logic/val.ts'; find = 'answer = () =>'; replace = 'answer = (): number =>' }) }

$r = Run-Scratch @($killed)
Expect ($r.rc -eq 0 -and $r.out.Contains('PASS  killed - K killed by a named test') -and $r.out.Contains('ALL PASS')) 'a mutant that fails a named test is killed and the run ends ALL PASS'
Expect $r.restored 'the mutated file is restored'
$r = Run-Scratch @($dangle)
Expect ($r.rc -eq 0 -and $r.out.Contains('PASS  killed - D killed by an uncaught error') -and -not $r.out.Contains('MUTANT ERROR')) 'a mutant killed by an uncaught error in a named test module (deno prints it under FAILURES) is a kill, as U1/U14/P-1/P-4 are'
$r = Run-Scratch @($hang)
Expect ($r.rc -eq 0 -and $r.out.Contains('PASS  killed - H killed by a test that never finishes') -and -not $r.out.Contains('MUTANT ERROR')) 'a mutant that leaves a test hanging (deno: Promise resolution is still pending) is a kill, as U1 is'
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

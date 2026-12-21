# lab-secrets.test.ps1 - rw-lab-mask-wbrole, without Docker: lab-secrets.ps1 masks every generated secret (the ob_workbench role
# password included) at write time in every writer, masking is idempotent, a short secret FAILS instead of being skipped, and the
# end-of-run scan finds an unmasked value by file and line and fails the run.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\lab-secrets.test.ps1 [-Helper <lab-secrets.ps1>] [-Dir <contract-test dir for the runners>]
#
# -Helper points at another copy of the helper (a RED mutates a scratch copy; see lab-secrets-mutants.ps1). Secrets here are random
# per run and are never printed. Exit 0 = every check passed.
param([string]$Helper = (Join-Path $PSScriptRoot 'lab-secrets.ps1'), [string]$Dir = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
$script:fail = 0
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
. $Helper
function New-Secret([int]$n = 24) { -join ((48..57 + 97..122) | Get-Random -Count $n | ForEach-Object { [char]$_ }) }

$root = Join-Path $env:TEMP ('lab-secrets-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $root | Out-Null
try {
  $pw = New-Secret; $appPw = New-Secret; $key = New-Secret 32; $wbA = New-Secret; $wbB = New-Secret
  Add-LabSecret 'POSTGRES_PASSWORD' $pw; Add-LabSecret 'DB_PASSWORD (ob_app_memory)' $appPw; Add-LabSecret 'WORKBENCH_KEY' $key
  # the role objects exactly as Use-ObWorkbenchRole returns them, one per database; the runner registers NOTHING for them
  $script:wbRole = @{ 'dba' = @{ role = 'ob_workbench'; pw = $wbA }; 'dbb' = @{ role = 'ob_workbench'; pw = $wbB }; 'dbc' = @{ role = 'ob_app_memory'; pw = $appPw } }

  # --- by value
  $line = "psql: ERROR: syntax error`nSTATEMENT:  ALTER ROLE ob_workbench PASSWORD '$wbA' VALID UNTIL 'x'`nargv: -e DB_PASSWORD=$wbB -e POSTGRES_PASSWORD=$pw bare:$appPw/$key"
  $m = Protect-LabText $line
  Check (-not $m.Contains($wbA) -and -not $m.Contains($wbB)) '1 the ob_workbench role passwords ($script:wbRole[*].pw) are masked, though the runner never listed them'
  Check (-not $m.Contains($pw) -and -not $m.Contains($appPw) -and -not $m.Contains($key)) '1 the superuser, app-role and key values are masked wherever they sit (bare, after =, in a literal)'
  Check ($m -match 'STATEMENT:\s+ALTER ROLE ob_workbench PASSWORD ''\*\*\*'' VALID UNTIL') '1 the masked line keeps its shape (only the value changed)'
  Check ((Protect-LabText $m) -ceq $m) '2 a second mask of an already masked text changes nothing'
  $script:wbRole['dbd'] = @{ role = 'ob_workbench'; pw = (New-Secret) }
  $late = $script:wbRole['dbd'].pw
  Check (-not (Protect-LabText "x $late y").Contains($late)) '3 a role made AFTER the first mask is covered with no list edit'

  # --- by shape (values the run does not know)
  $o = Protect-LabText "DB_PASSWORD=$(New-Secret) HS_ADMIN_PASSWORD=$(New-Secret) CONTRACT_TEST_DB_PASSWORD=$(New-Secret) RESEARCH_FILE_SCORER_KEY=$(New-Secret)"
  Check (-not ($o -match '=[0-9a-z]{20}') -and ([regex]::Matches($o, '=\*\*\*')).Count -eq 4) '4 NAME_PASSWORD= / NAME_KEY= assignments are masked by shape'
  $o = Protect-LabText "CREATE ROLE r PASSWORD 'abc123xyz789' ; X-Brain-Key: $(New-Secret 32) ; Authorization: Bearer $(New-Secret 40)"
  Check ($o -match "PASSWORD '\*\*\*'" -and $o -match 'X-Brain-Key: \*\*\*' -and $o -match 'Bearer \*\*\*') '4 PASSWORD literals, x-brain-key and bearer tokens are masked by shape'
  $fx = 'password=hunter2 and secret body, DB_PASSWORD= and WB_KEY=***'
  Check ((Protect-LabText $fx) -ceq $fx) '5 lower-case fixture text and empty / already masked values are left alone'

  # --- short secret
  $before = $script:fail
  Add-LabSecret 'TOO_SHORT' 'abc1234'
  $failedShort = ($script:fail -eq $before + 1)
  $script:fail = $before   # the failure is the expected one; do not count it against this test
  Check $failedShort '6 a secret under 8 characters FAILS the run (not skipped silently)'
  Add-LabSecret 'EMPTY' ''; Check ($script:fail -eq $before) '6 an empty secret is "no secret", not a failure'

  # --- the writers
  $full = Join-Path $root 'full'; $ev = Join-Path $root 'ev'
  New-Item -ItemType Directory -Force $full, $ev | Out-Null
  Write-LabLog $ev 'staged.log' "line one`nDB_PASSWORD=$wbA`nCONTRACT_TEST_DB_PASSWORD=$(New-Secret)"
  Write-LabFullLog $full 'full.log' "first $wbB"; Write-LabFullLog $full 'full.log' "second PASSWORD '$wbA'"
  $txt = [System.IO.File]::ReadAllText((Join-Path $ev 'staged.log')) + [System.IO.File]::ReadAllText((Join-Path $full 'full.log'))
  Check (-not $txt.Contains($wbA) -and -not $txt.Contains($wbB)) '7 Write-LabLog (staged) and Write-LabFullLog (append) both write masked text'
  Check ((Find-LabSecretHits @($full, $ev)).Count -eq 0) '8 the scan over logs written through the writers finds nothing'

  # --- the scan
  $bad = Join-Path $root 'bad'; New-Item -ItemType Directory -Force $bad | Out-Null
  [System.IO.File]::WriteAllText((Join-Path $bad 'a.log'), "ok line`nargv -e DB_PASSWORD=$wbA`n")
  [System.IO.File]::WriteAllText((Join-Path $bad 'b.log'), "fine`nfine`nunknown value: HS_ADMIN_PASSWORD=$(New-Secret)`n")
  $h = @(Find-LabSecretHits @($bad))
  $byVal = @($h | Where-Object { $_.Rule -eq 'value' -and $_.File -like '*a.log' -and $_.Line -eq 2 })
  $byShape = @($h | Where-Object { $_.Rule -eq 'env-assignment' -and $_.File -like '*b.log' -and $_.Line -eq 3 })
  Check ($byVal.Count -eq 1 -and $byShape.Count -ge 1) '9 the scan reports the planted value (file a.log line 2) and the unknown-value shape (b.log line 3)'
  Check (-not (($h | ForEach-Object { "$($_.File) $($_.Line) $($_.Rule)" }) -join ' ').Contains($wbA)) '9 the report names file, line and rule, never the value'
  $before = $script:fail
  $n = Assert-LabLogsClean @($bad)
  $failedRun = ($script:fail -gt $before)
  $script:fail = $before
  Check ($failedRun -and $n -ge 2) '10 a hit fails the run (Assert-LabLogsClean)'

  # --- the runners are wired (static)
  foreach ($r in @('run-references-tests.ps1', 'run-contract-tests.ps1')) {
    $src = [System.IO.File]::ReadAllText((Join-Path $Dir $r))
    Check ($src -match "lab-secrets\.ps1" -and $src -match 'Assert-LabLogsClean' -and $src -match 'Write-LabLog \$evStage') "11 $r uses the shared mask: dot-sources it, writes staged logs through Write-LabLog, runs the end-of-run scan"
    Check ($src -notmatch '\[System\.IO\.File\]::WriteAllText\(\(Join-Path \$evStage \$name\)') "11 $r has no log writer that bypasses the mask"
  }
  $ref = [System.IO.File]::ReadAllText((Join-Path $Dir 'run-references-tests.ps1'))
  Check ($ref -match 'function Save-Full\([^)]*\)\s*\{\s*Write-LabFullLog \$fullDir' -and $ref -notmatch 'foreach \(\$sec in @\(\$pw') '12 Save-Full is the shared writer, not a hand-kept list'
} finally { Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue }
if ($script:fail) { Write-Host "$($script:fail) check(s) FAILED"; exit 1 }
Write-Host 'all checks passed'
exit 0

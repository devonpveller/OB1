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

  # --- shapes are case-insensitive; the scan recurses, reads whole files, and joins part files
  $o = Protect-LabText "db_password=$(New-Secret) Contract_Test_Db_Password=$(New-Secret) PASSWORD 'zzzzzzzzzzzz1' password 'zzzzzzzzzzzz2' BEARER $(New-Secret 40) bearer $(New-Secret 40) x-BRAIN-key: $(New-Secret 32)"
  Check (-not ($o -match '[0-9a-z]{20}') -and -not ($o -match 'zzzzzzzz')) '13 every shape matches whatever the case (db_password=, Contract_Test_Db_Password=, password literal, BEARER, X-BRAIN-KEY)'
  $deep = Join-Path $root 'deep'; New-Item -ItemType Directory -Force (Join-Path $deep 'a\b') | Out-Null
  $filler = (1..400 | ForEach-Object { "an ordinary line $_" }) -join "`n"
  [System.IO.File]::WriteAllText((Join-Path $deep 'a\b\late.log'), "$filler`nlate hit DB_PASSWORD=$wbA`n")
  $h = @(Find-LabSecretHits @($deep))
  Check (@($h | Where-Object { $_.Rule -eq 'value' -and $_.File -like '*late.log' -and $_.Line -eq 401 }).Count -eq 1) '14 the scan recurses into sub-directories and reads past line 200 (hit at a\b\late.log line 401)'
  $big = ('x' * 200000) + " tail PASSWORD '$wbB' end"
  Check (-not (Protect-LabText $big).Contains($wbB)) '15 a text of 200000 characters is masked as much as a short one (no size cut-off)'
  $pd = Join-Path $root 'parts'; New-Item -ItemType Directory -Force $pd | Out-Null
  $half = [int]($wbA.Length / 2)
  [System.IO.File]::WriteAllText((Join-Path $pd 'big.part1.log'), 'start ' + $wbA.Substring(0, $half))
  [System.IO.File]::WriteAllText((Join-Path $pd 'big.part2.log'), $wbA.Substring($half) + ' end')
  Check (@(Find-LabSecretHits @($pd) | Where-Object { $_.Rule -eq 'value-across-parts' }).Count -eq 1) '16 the scan finds a registered value split across consecutive part files'
  $r0 = [System.IO.File]::ReadAllText((Join-Path $Dir 'run-contract-tests.ps1')) -replace "`r`n", "`n"
  $sp = [regex]::Match($r0, '(?s)function SaveParts\(.*?\n\}\n')
  $stg = Join-Path $root 'sp'; New-Item -ItemType Directory -Force $stg | Out-Null
  function Save([string]$name, [string]$text) { Write-LabLog $stg $name $text }
  if ($sp.Success) {
    Invoke-Expression $sp.Value
    $cut = ('y' * 14965) + "ALTER ROLE r PASSWORD '$wbA' x" + ('z' * 20000)
    SaveParts 'cut.log' $cut
    $nParts = @(Get-ChildItem $stg -File | Where-Object { $_.Name -like 'cut.part*' }).Count
    Check ($nParts -ge 2 -and @(Find-LabSecretHits @($stg)).Count -eq 0) '17 SaveParts masks BEFORE it splits: a password across the 15000-character cut is in no part file and the scan finds nothing'
  } else { Fail '17 SaveParts was not found in run-contract-tests.ps1' }
  $nl = New-LabSecret 'TEST_SECRET' 24 'hex'
  Check ($nl.Length -eq 16 -and $nl -match '^[0-9a-f]+$' -and -not (Protect-LabText "v $nl").Contains($nl)) '18 New-LabSecret generates AND registers: the value it returns is masked at once (hex draws 16 distinct characters at most, as the runners always did)'

  # --- the runners are wired (static): secrets are born registered, every write goes through the writer
  $allow = @(
    @('contract', '\$rand = ', 'the container-name suffix, 6 hex characters, not a secret'),
    @('references', '\$rand = ', 'the container-name suffix, 6 hex characters, not a secret'),
    @('contract', '\[guid\]::NewGuid\(\)', 'a planted fixture uuid in a scratch capture (the evidence-gate red), not a secret'),
    @('references', '\[guid\]::NewGuid\(\)', 'a planted fixture uuid in a scratch capture (the evidence-gate red), not a secret'),
    @('role', 'New-LabSecret ''DB_PASSWORD \(ob_workbench\)'' 24 \} else \{ -join \(\(48', 'the fallback for a runner WITHOUT lab-secrets.ps1 (the runners that have not adopted it); with the helper New-LabSecret is used'),
    @('contract', 'Copy-Item \(Join-Path \$dockerDir \$m\[0\]\)', 'copies the repo initdb .sql files into the staging directory (code, no secret)'),
    @('references', 'Copy-Item \(Join-Path \$dockerDir \$m\[0\]\)', 'copies the repo initdb .sql files into the staging directory (code, no secret)'),
    @('contract', '480-init-owner-private-view\.sql', 'a repo .sql file read from git, staged as initdb code'),
    @('contract', 'WriteAllText\(\$snapSql|WriteAllText\(\$readerSql', 'a catalog query (md5 of function definitions) for docker cp; no secret'),
    @('contract', 'Copy-Item -Recurse -Force \(Join-Path \$wb ''src''\) \$mdir', 'the source tree copied to mutate (code)'),
    @('contract', 'WriteAllText\(\$f, \$txt\.Replace', 'a mutant of a source file (code)'),
    @('contract', 'Copy-Item -Recurse \$a \$(red|fake|planted)|AppendAllText\(\(Join-Path \$red|Join-Path \$(fake|planted) ', 'a scratch copy of a smoke capture that the evidence-gate red and planted checks alter; fixture text only, in the run''s own temp directory'),
    @('references', 'Copy-Item -Recurse \$post \$(red|fake)|AppendAllText\(\(Join-Path \$red|Join-Path \$fake ', 'a scratch copy of a smoke capture that the red checks alter; fixture text only'),
    @('references', 'WriteAllText\(\$dest, \$text', 'Stage-Vault: copies a fixture vault note with LF endings (fixture text)'),
    @('references', 'Join-Path \$vB ''documents''', 'a generated fixture document for the vault (fixture text)'),
    @('references', 'WriteAllText\(\(Join-Path \$vaultPre', 'the generated fixture note citing 200 sources (fixture text)'),
    @('references', 'Copy-Item \$vaultPre \$vaultPost', 'a copy of the fixture vault')
  )
  $writeRx = '\[(System\.)?IO\.File\]::(WriteAll|AppendAll|Copy|Move|Create|Open)|Out-File|Set-Content|Add-Content|Tee-Object|Export-[A-Za-z]+|StreamWriter|Copy-Item|(?<![A-Za-z])Move-Item|\s>>?\s*\$'
  $genRx = 'Get-Random|NewGuid|New-Guid|RandomNumberGenerator|Get-SecureRandom'
  $nameRx = '\$(?:script:)?([A-Za-z0-9_]*(?:pw|password|key|secret|token)[A-Za-z0-9_]*|k[A-Z][A-Za-z0-9]*)\s*=\s*(\S.*)$'
  $used = @{}
  foreach ($r in @(@('contract', 'run-contract-tests.ps1'), @('references', 'run-references-tests.ps1'), @('role', 'ob-workbench-role.ps1'))) {
    $lines = [System.IO.File]::ReadAllLines((Join-Path $Dir $r[1]))
    $badGen = @(); $badWrite = @(); $badName = @()
    for ($i = 0; $i -lt $lines.Count; $i++) {
      $l = $lines[$i]; if ($l -match '^\s*#') { continue }
      foreach ($rule in @(@($genRx, 'gen'), @($writeRx, 'write'))) {
        if ($l -match $rule[0]) {
          $hit = $false
          foreach ($a in $allow) { if ($a[0] -eq $r[0] -and $l -match $a[1]) { $hit = $true; $used["$($a[0])|$($a[1])"] = $true } }
          if (-not $hit) { if ($rule[1] -eq 'gen') { $badGen += ($i + 1) } else { $badWrite += ($i + 1) } }
        }
      }
      foreach ($m in [regex]::Matches($l, $nameRx, 'IgnoreCase')) {
        $rhs = $m.Groups[2].Value
        if ($rhs -notmatch 'New-LabSecret' -and $rhs -notmatch '^\$') { $badName += ($i + 1) }
      }
    }
    Check ($badGen.Count -eq 0) "19 $($r[1]): every generated value is made by New-LabSecret or is on the allow-list (offending lines: $($badGen -join ','))"
    Check ($badName.Count -eq 0) "19 $($r[1]): every variable named like a secret (pw, password, key, secret, token, kName) is assigned from New-LabSecret or copied from another variable (offending lines: $($badName -join ','))"
    Check ($badWrite.Count -eq 0) "20 $($r[1]): every file write or copy goes through Write-LabLog / Write-LabFullLog or is on the allow-list (offending lines: $($badWrite -join ','))"
  }
  $stale = @($allow | Where-Object { -not $used["$($_[0])|$($_[1])"] })
  Check ($stale.Count -eq 0) "21 every allow-list entry still matches a line, so none is stale ($($stale.Count) stale)"
  Check (@($allow | Where-Object { -not $_[2] }).Count -eq 0) '21 every allow-list entry has a reason'
  foreach ($r in @('run-references-tests.ps1', 'run-contract-tests.ps1')) {
    $src = [System.IO.File]::ReadAllText((Join-Path $Dir $r))
    Check ($src -notmatch '-replace \$(key|pw|appPw|fsKey|kOwui|kAo)\b') "22 $r has no hand-kept '-replace <secret>' left (the mask is the helper's)"
  }
  Write-Host '  NOTE  checks 19-22 catch ACCIDENTAL use (a secret generated or a file written the plain way). They do not stop deliberate obfuscation (a write call built from strings, a value generated elsewhere and renamed).'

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

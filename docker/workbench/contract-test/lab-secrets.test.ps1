# lab-secrets.test.ps1 - rw-lab-mask-wbrole, without Docker: lab-secrets.ps1 masks every generated secret (the ob_workbench role
# password included) at write time in every writer, masking is idempotent, a short secret FAILS instead of being skipped, and the
# end-of-run scan finds an unmasked value by file and line and fails the run.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\lab-secrets.test.ps1 [-Helper <lab-secrets.ps1>] [-Dir <contract-test dir for the runners>]
#
# -Helper points at another copy of the helper (a RED mutates a scratch copy; see lab-secrets-mutants.ps1). Secrets here are random
# per run and are never printed. Exit 0 = every check passed.
param([string]$Helper = (Join-Path $PSScriptRoot 'lab-secrets.ps1'), [string]$Dir = $PSScriptRoot, [string]$Guard = (Join-Path $PSScriptRoot 'lab-secrets-guard.ps1'))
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

  # --- the scan's AIM: a canary in every directory the writers used must be seen by the scan (round 2: G1, G2, G3)
  $ad = Join-Path $root 'aim'; $ad1 = Join-Path $ad 'full'; $ad2 = Join-Path $ad 'ev'; New-Item -ItemType Directory -Force $ad1, $ad2 | Out-Null
  $script:LabLogDirs = @{}
  Write-LabFullLog $ad1 'a.log' 'plain line'; Write-LabLog $ad2 'b.log' 'plain line'
  $aim = Invoke-LabScanAim @($ad1, $ad2)
  Check ($aim.Dirs -eq 2 -and $aim.Missed -eq 0 -and $aim.Left -eq 0) '23 the aim proof finds a canary (hidden file, and a file in a hidden sub-directory) in every directory the writers used, when the scan covers them'
  Check (@(Get-ChildItem $ad -Recurse -Force -File | Where-Object { $_.Name -like '*canary*' }).Count -eq 0 -and @(Get-ChildItem $ad -Recurse -Force -Directory | Where-Object { $_.Name -like '*canary*' }).Count -eq 0) '23 the canaries are removed afterwards'
  $aim2 = Invoke-LabScanAim @($ad2)
  Check ($aim2.Missed -ge 1) '24 a scan that leaves out a directory the writers used (the full-logs directory) misses its canary: the aim proof reports it'
  $script:LabLogDirs = @{}
  $before = $script:fail
  $r = Assert-LabLogsClean @($ad1)
  $noDirs = ($script:fail -gt $before); $script:fail = $before
  Check $noDirs '24 a run whose writers registered no directory FAILS the aim check (nothing was proven)'
  # the end check as a whole: with the writers' directories registered and a scan that leaves one out, the run FAILS
  $script:LabLogDirs = @{}; Add-LabLogDir $ad1; Add-LabLogDir $ad2
  $before = $script:fail
  $r = Assert-LabLogsClean @($ad2)
  $leftOut = ($script:fail -gt $before); $script:fail = $before
  Check $leftOut '24 Assert-LabLogsClean FAILS the run when its scan leaves out a directory the writers used'
  $script:LabLogDirs = @{}; $script:LabWriteErrors = 0
  $badDir = Join-Path $ad 'nodir'
  Write-LabFullLog $badDir 'x.log' 'text'
  Check ($script:LabWriteErrors -eq 1 -and -not (Test-Path (Join-Path $badDir 'x.log'))) '25 a full-log write that fails is counted (and writes no raw text); the end check fails the run on it'
  $script:LabLogDirs = @{}; Add-LabLogDir $ad1; $script:LabWriteErrors = 1
  $before = $script:fail
  $r = Assert-LabLogsClean @($ad1)
  $errFails = ($script:fail -eq $before + 1); $script:fail = $before
  Check $errFails '25 Assert-LabLogsClean FAILS the run (only that check) when a full-log write failed'
  $script:LabWriteErrors = 0; $script:LabLogDirs = @{}

  # --- the guard walks the PARSED script (lab-secrets-guard.ps1): every form below must be a hit, the plain read-only / container forms must not
  . $Guard
  $forms = @(
    @('random', '$pass = [guid]::NewGuid().ToString(''N'')'),
    @('random', '$cfg = @{ password = [guid]::NewGuid().ToString() }'),
    @('random', '$b = New-Object byte[] 8; $g = [Security.Cryptography.RNGCryptoServiceProvider]::new(); $g.GetBytes($b)'),
    @('random', '$g = New-Object System.Security.Cryptography.RNGCryptoServiceProvider'),
    @('random', '$rr = New-Object System.Random; $cred = $rr.Next()'),
    @('random', '$r2 = [System.Random]::new(); $r2.Next()'),
    @('random', '$k = Get-Random'),
    @('random', '$k = New-Guid'),
    @('write-command', '"$x" | tee C:\t\a.log'),
    @('write-command', '"$x" | sc C:\t\a.log'),
    @('write-command', '"$x" | ac C:\t\a.log'),
    @('write-command', '"$x" | Out-File $p'),
    @('write-command', 'Start-Transcript -Path C:\t\x.log'),
    @('write-command', 'Start-Process docker -RedirectStandardOutput C:\t\o.log'),
    @('write-command', 'New-Item -Path C:\t\n.log -Value $x'),
    @('write-command', 'Copy-Item $a $b'),
    @('redirect', '"x" > "C:\t\a.log"'),
    @('redirect', '"$x" > (Join-Path $evStage ''a.log'')'),
    @('redirect', 'docker logs $dbA > (Join-Path $Evidence ''db.log'')'),
    @('redirect', '"$x" >> $p'),
    @('docker-cp-host', 'Dk cp "${dbA}:/var/log/x.log" (Join-Path $evStage ''x.log'')'),
    @('docker-cp-host', 'Dk cp "${dbA}:/var/log/x.log" $Evidence'),
    @('docker-cp-host', 'docker cp "${dbA}:/x" C:\t\x'),
    @('docker-splat', '& docker @a'),
    @('write-dotnet', '[System.IO.File]::WriteAllLines($p, $x)'),
    @('write-dotnet', '[IO.File]::AppendAllText($p, $x)'),
    @('write-dotnet', '$w = New-Object System.IO.StreamWriter($p)'),
    @('write-dotnet', '$w = [System.IO.StreamWriter]::new($p)'),
    @('write-dotnet', '(Get-Item $a).CopyTo($b)'),
    @('write-command', 'Rename-Item $a $b'),
    @('write-command', 'Compress-Archive -Path $a -DestinationPath $b'),
    @('write-command', '$x | Export-Csv $p'),
    @('write-command', '$x | Export-Clixml $p'),
    @('docker-cp-host', 'docker cp "${dbA}:/x" C:/t/x'),
    @('docker-cp-host', 'Dk cp "${dbA}:/x" "C:/t/x"'),
    @('native', '& git -C $ob1 archive --format=zip -o $z HEAD'),
    @('native', '& git -C $ob1 clone $a $b'),
    @('native', '& cmd /c "echo x > y"'),
    @('native', 'cmd.exe /c dir'),
    @('native', '& python x.py'),
    @('native', '& powershell -NoProfile -File $x'),
    @('native', '& openssl rand -hex 8'),
    @('native', '& docker save -o x.tar img'),
    @('native', '& git -C $r diff --output=f.txt'),
    @('native', '& git show --output=f.txt HEAD'),
    @('native', '& git log --output=f.txt'),
    @('native', '& docker image save -o f.tar img'),
    @('native', '& git -C $ob1 rev-parse HEAD'),
    @('native', '& docker ps'),
    @('native', '& docker-compose up'),
    @('native', '& ssh-keygen -f x'),
    @('docker-write', 'Dk image save -o f.tar img'),
    @('docker-write', 'Dk save img'),
    @('docker-write', 'Dk export c'),
    @('docker-write', 'Dk buildx build -o x .')
  )
  $notForms = @(
    '$t = [System.IO.File]::ReadAllText($p)', 'foreach ($l in [System.IO.File]::ReadLines($p)) { $l }', '"x" > $null',
    'Dk cp (Join-Path $d ''a.sql'') "${db}:/tmp/a.sql"', 'Dk cp $f "${container}:/tmp/x"', 'New-Item -ItemType Directory -Force $d', 'Remove-Item $p -Force', 'Write-Host $x',
    '[System.IO.File]::SetAttributes($p, ''Hidden'')',
    'Dk cp $f "${container}:/tmp/x"', 'Dk cp $f "$($c):/tmp/x"'
  )
  $gd = Join-Path $root 'guardforms'; New-Item -ItemType Directory -Force $gd | Out-Null
  $i = 0; $missedForms = @()
  foreach ($f in $forms) {
    $i++; $pf = Join-Path $gd "f$i.ps1"; [System.IO.File]::WriteAllText($pf, $f[1])
    $hk = @(Get-LabGuardHits $pf | Where-Object { $_.Kind -eq $f[0] })
    if ($hk.Count -lt 1) { $missedForms += $f[1] }
  }
  Check ($missedForms.Count -eq 0) "26 the guard flags every ordinary form that writes a file or makes a random value: $($forms.Count) forms, aliases (tee, sc, ac), redirection to any target, docker cp out, Start-Transcript, -RedirectStandardOutput, New-Item -Value, RNGCryptoServiceProvider, System.Random, a guid in a hashtable ($($missedForms.Count) missed: $($missedForms -join ' | '))"
  $falseForms = @()
  foreach ($f in $notForms) { $i++; $pf = Join-Path $gd "n$i.ps1"; [System.IO.File]::WriteAllText($pf, $f); if (@(Get-LabGuardHits $pf).Count) { $falseForms += $f } }
  Check ($falseForms.Count -eq 0) "26 the guard leaves read-only and container-destination forms alone ($($notForms.Count) forms, $($falseForms.Count) flagged: $($falseForms -join ' | '))"

  # --- deny by default: every hit in the runners, the role file and the helper is an exact allow-list entry (file, kind, hash of the statement, count, reason)
  $allow = @(
    @('run-contract-tests.ps1', 'write-dotnet', '34599295c44f24c7', '[System.IO.File]::WriteAllText((Join-Path $plant', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-contract-tests.ps1', 'write-dotnet', 'effaf309b127b698', '[System.IO.File]::WriteAllText((Join-Path $stage', 1, 'a repo .sql file read from git, staged as initdb code'),
    @('run-contract-tests.ps1', 'native', '651aa64cbbc18de2', '$o = (& docker @a 2>&1 | ForEach-Object { "$_" }', 1, 'Dk, the one docker wrapper (same statement as the docker-splat entry); every other docker call goes through Dk'),
    @('run-references-tests.ps1', 'write-dotnet', 'e0ce997c0fac316c', '[System.IO.File]::WriteAllText($dest, $text, (Ne', 1, 'Stage-Vault: copies a fixture vault note with LF endings (fixture text)'),
    @('run-contract-tests.ps1', 'write-command', 'c25f5d08ed1fc132', 'Copy-Item -Recurse -Force (Join-Path $wb ''src'') ', 1, 'the workbench source tree copied to build a mutant (code)'),
    @('run-contract-tests.ps1', 'write-dotnet', 'cd7d053f327f9358', '[System.IO.File]::WriteAllText((Join-Path $fake ', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-references-tests.ps1', 'write-dotnet', 'e1b32bb87c2fc6cb', '[System.IO.File]::AppendAllText((Join-Path $red ', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('evidence-gate.ps1', 'write-dotnet', '90065f483533c897', '[System.IO.File]::WriteAllText((Join-Path $evide', 1, 'evidence-gate: writes a published log AFTER the gate''s own redaction. Text staged through Write-LabLog was already masked; a file a container writes into the bind-mounted staging folder gets only the gate''s redaction, and the final secret scan is the backstop'),
    @('evidence-gate.ps1', 'write-dotnet', 'c8379d7bb1cd35b5', '[System.IO.File]::WriteAllText((Join-Path $evide', 1, 'evidence-gate: the list of logs NOT published (names and reasons only), written into the evidence directory the gate publishes to'),
    @('run-references-tests.ps1', 'random', '3aa516199a9a865c', '[System.IO.File]::WriteAllText((Join-Path $fake ', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-contract-tests.ps1', 'native', '0f3e0220a3a018ee', '$o0 = (& powershell -NoProfile -File $smoke -Com', 1, 'runs the eleven-router smoke script to compare two captures (in-process comparison; its output goes to the run, which masks it)'),
    @('evidence-gate.ps1', 'write-dotnet', '930b1f2f17c1c277', '[System.IO.File]::WriteAllBytes((Join-Path $dest', 1, 'evidence-gate: copies a guarded capture file byte for byte into the published evidence directory (captures are fixture responses that passed the live-data guard)'),
    @('lab-docker.ps1', 'write-dotnet', 'd23b9329a3694e6d', '[System.IO.File]::WriteAllText($fa, $a)', 1, 'Same-Dump: keeps the two schema dumps that differ in a temp file for the diff (schema text, no generated value)'),
    @('run-contract-tests.ps1', 'random', '3aa516199a9a865c', '[System.IO.File]::WriteAllText((Join-Path $fake ', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-references-tests.ps1', 'docker-splat', '651aa64cbbc18de2', '$o = (& docker @a 2>&1 | ForEach-Object { "$_" }', 1, 'Dk, the one docker door; its arguments are the callers (a cp with a host-path destination, save, export, -o and buildx through Dk are flagged at every caller)'),
    @('run-contract-tests.ps1', 'random', '4be4849af457b734', '$rand = -join ((48..57 + 97..102) | Get-Random -', 1, 'the container-name suffix: 6 hex characters, not a secret'),
    @('lab-secrets.ps1', 'write-dotnet', '9222ee76a1bc5995', '[System.IO.File]::AppendAllText($p, $t + "`n", $', 1, 'Write-LabLog: the one log writer (the text is masked first)'),
    @('run-contract-tests.ps1', 'native', 'fcabe7387fe4c0b3', '$common = (& git -C $repo rev-parse --path-forma', 1, 'git read: a commit id, a file at a ref, or the working-tree status, to stdout captured into a variable (no output option on the command line)'),
    @('run-references-tests.ps1', 'write-command', '54ce07fbdf4b725d', 'Copy-Item (Join-Path $dockerDir $m[0]) (Join-Pat', 1, 'copies the repo initdb .sql files into the staging directory (code, no secret)'),
    @('run-references-tests.ps1', 'write-dotnet', '3aa516199a9a865c', '[System.IO.File]::WriteAllText((Join-Path $fake ', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-references-tests.ps1', 'write-command', '84da26dabc417442', 'Expand-Archive -Path $baseZip -DestinationPath $', 1, 'unpacks the pre-change source archive (git archive of a commit) into a temp directory for the base build (code)'),
    @('run-references-tests.ps1', 'write-dotnet', '0f84e0e536b3bede', '[System.IO.File]::WriteAllText((Join-Path $vault', 1, 'the fixture vault (the generated 200-source note, and its copy)'),
    @('run-contract-tests.ps1', 'write-dotnet', 'ddf9ff94882e1073', '[System.IO.File]::WriteAllText($f, $txt.Replace(', 1, 'a mutant of a copied source file (code)'),
    @('run-contract-tests.ps1', 'write-dotnet', 'e1b32bb87c2fc6cb', '[System.IO.File]::AppendAllText((Join-Path $red ', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('lab-secrets.ps1', 'random', 'c40f7ed231412c49', '$v = -join ($set | Get-Random -Count ([Math]::Mi', 1, 'New-LabSecret: the one generator (generates AND registers)'),
    @('run-references-tests.ps1', 'native', '357996ec6eac65df', '$sha = (& git -C $ob1 rev-parse HEAD).Trim()', 1, 'git read: a commit id, a file at a ref, or the working-tree status, to stdout captured into a variable (no output option on the command line)'),
    @('run-references-tests.ps1', 'write-command', '0475b675ca09cd50', 'Copy-Item $vaultPre $vaultPost -Recurse', 1, 'the fixture vault (the generated 200-source note, and its copy)'),
    @('lab-secrets.ps1', 'write-dotnet', 'f8b93ba6c012974c', '[System.IO.File]::WriteAllText($p, $t, $enc)', 1, 'Write-LabLog: the one log writer (the text is masked first)'),
    @('run-references-tests.ps1', 'write-command', 'f8e3c68a3aec00d1', 'Copy-Item -Recurse $post $fake', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-contract-tests.ps1', 'write-dotnet', '3aa516199a9a865c', '[System.IO.File]::WriteAllText((Join-Path $fake ', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-references-tests.ps1', 'native', '71da1fac6f7d0899', '& git -C $ob1 archive --format=zip -o $baseZip $', 1, 'git archive of tracked repo files at a commit into a zip for the base build: cannot hold a generated secret'),
    @('run-references-tests.ps1', 'write-dotnet', '87f8d9f72258d31a', '[IO.File]::WriteAllText((Join-Path (Join-Path $v', 1, 'a generated fixture document for the vault (fixture text)'),
    @('lab-docker.ps1', 'write-dotnet', 'eaff0058f3f6ceb5', '[System.IO.File]::WriteAllText($fb, $b)', 1, 'Same-Dump: keeps the two schema dumps that differ in a temp file for the diff (schema text, no generated value)'),
    @('run-contract-tests.ps1', 'write-command', '7da027f6e7f95b39', 'Expand-Archive -Path $baseTar -DestinationPath $', 1, 'unpacks the pre-change source archive (git archive of a commit) into a temp directory for the base build (code)'),
    @('ob-workbench-role.ps1', 'random', 'c23feac0366f2915', '-join ((48..57 + 97..122) | Get-Random -Count 24', 1, 'Use-ObWorkbenchRole fallback for a runner WITHOUT lab-secrets.ps1 (this statement is the else branch; the branch before it is New-LabSecret)'),
    @('run-references-tests.ps1', 'native', '92ab1ae1e75cf8b1', '$dirty = (& git -C $ob1 status --porcelain -- do', 1, 'git read: a commit id, a file at a ref, or the working-tree status, to stdout captured into a variable (no output option on the command line)'),
    @('run-contract-tests.ps1', 'write-dotnet', '6e28162ce9cc23bb', '[System.IO.File]::WriteAllText($snapSql, "SELECT', 1, 'a catalog query (md5 of function definitions) written for docker cp into the lab database container; no secret'),
    @('run-contract-tests.ps1', 'write-dotnet', '5f991bb6e32977b4', '[System.IO.File]::WriteAllText($readerSql, "SELE', 1, 'a catalog query (md5 of function definitions) written for docker cp into the lab database container; no secret'),
    @('run-references-tests.ps1', 'random', '4be4849af457b734', '$rand = -join ((48..57 + 97..102) | Get-Random -', 1, 'the container-name suffix: 6 hex characters, not a secret'),
    @('run-references-tests.ps1', 'write-dotnet', 'cd7d053f327f9358', '[System.IO.File]::WriteAllText((Join-Path $fake ', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-references-tests.ps1', 'native', '651aa64cbbc18de2', '$o = (& docker @a 2>&1 | ForEach-Object { "$_" }', 1, 'Dk, the one docker wrapper (same statement as the docker-splat entry); every other docker call goes through Dk'),
    @('run-contract-tests.ps1', 'native', '96ba9df58426589d', '$ou = (& powershell -NoProfile -File $unit 2>&1 ', 1, 'runs a unit script of the repo (research-service unit); its output is captured and saved through Save'),
    @('run-contract-tests.ps1', 'write-command', 'a47518002e98d1da', 'Copy-Item -Recurse $a $planted', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-contract-tests.ps1', 'native', 'dd0eb3742b936d21', '& git -C $ob1 archive --format=zip -o $baseTar $', 1, 'git archive of tracked repo files at a commit into a zip for the base build: cannot hold a generated secret'),
    @('lab-secrets.ps1', 'write-dotnet', 'b296d7c135731784', '[System.IO.File]::WriteAllText($f, "canary line ', 1, 'Invoke-LabScanAim: the canary file, raw on purpose (it holds a freshly registered fake secret the scan must find), removed at once'),
    @('run-contract-tests.ps1', 'write-command', 'b5a066511289c12e', 'Copy-Item -Recurse $a $fake', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-contract-tests.ps1', 'write-command', '54ce07fbdf4b725d', 'Copy-Item (Join-Path $dockerDir $m[0]) (Join-Pat', 1, 'copies the repo initdb .sql files into the staging directory (code, no secret)'),
    @('run-contract-tests.ps1', 'write-command', 'a9d985dfe01c91e5', 'Copy-Item -Recurse $a $red', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-references-tests.ps1', 'write-command', '19d0d507fadf559f', 'Copy-Item -Recurse $post $red', 1, 'a scratch copy/edit of a smoke capture for the evidence-gate red and planted checks: fixture text and a fixture uuid, in the run''s own temp directory'),
    @('run-contract-tests.ps1', 'docker-splat', '651aa64cbbc18de2', '$o = (& docker @a 2>&1 | ForEach-Object { "$_" }', 1, 'Dk, the one docker door; its arguments are the callers (a cp with a host-path destination, save, export, -o and buildx through Dk are flagged at every caller)'),
    @('run-contract-tests.ps1', 'native', 'de56556e565bec97', '$t480 = (& git -C $ob1 show "${PrivateViewRef}:d', 1, 'git read: a commit id, a file at a ref, or the working-tree status, to stdout captured into a variable (no output option on the command line)'),
    @('run-contract-tests.ps1', 'native', '357996ec6eac65df', '$sha = (& git -C $ob1 rev-parse HEAD).Trim()', 2, 'git read: a commit id, a file at a ref, or the working-tree status, to stdout captured into a variable (no output option on the command line)'),
    @('run-contract-tests.ps1', 'random', '4a7b6846a68e1326', '$script:plantedUuid = [guid]::NewGuid().ToString', 1, 'a planted fixture uuid for the evidence-gate red (not a secret)'),
    @('mutant-verdict.ps1', 'random', 'e2d6323e91315873', '$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("mutant-junit-" + ', 1, 'a unit test''s junit folder under %TEMP% (Invoke-DenoJunit): removed in finally, holds only deno test output (junit.xml, stdout, stderr of a test tree), never a lab log'),
    @('mutant-verdict.ps1', 'write-command', '7a2ad82027064dfc', '$p = Start-Process -FilePath $DenoExe -ArgumentList $argLine -WorkingD', 1, 'a unit test''s junit folder under %TEMP% (Invoke-DenoJunit): removed in finally, holds only deno test output (junit.xml, stdout, stderr of a test tree), never a lab log')
  )
  $sha = [System.Security.Cryptography.SHA256]::Create()
  # the closure: the two runners and EVERY script they dot-source, followed to helpers of helpers (a dot-source that cannot be resolved, or a missing file, is a failure)
  $clos = Get-LabGuardClosure @((Join-Path $Dir 'run-contract-tests.ps1'), (Join-Path $Dir 'run-references-tests.ps1'))
  Check ($clos.Failures.Count -eq 0 -and $clos.Files.Count -ge 11) "27 every dot-source in the runners and their helpers resolves statically to an existing file ($($clos.Files.Count) files parsed: $(($clos.Files | ForEach-Object { Split-Path $_ -Leaf }) -join ', '); $($clos.Failures.Count) failure(s): $($clos.Failures -join ' | '))"
  $got = @{}; $texts = @{}
  foreach ($cf in $clos.Files) {
    foreach ($h in @(Get-LabGuardHits $cf $clos.Functions)) {
      $k = '{0}|{1}|{2}' -f $h.File, $h.Kind, ((($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($h.Text)) | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 16))
      $got[$k] = 1 + [int]$got[$k]; $texts[$k] = $h.Text
    }
  }
  # the dot-source resolver itself: a helper that writes is followed; an unresolvable or missing dot-source is a failure
  $dd = Join-Path $root 'dotsrc'; New-Item -ItemType Directory -Force $dd | Out-Null
  [System.IO.File]::WriteAllText((Join-Path $dd 'root1.ps1'), '. (Join-Path $PSScriptRoot ''h1.ps1'')')
  [System.IO.File]::WriteAllText((Join-Path $dd 'h1.ps1'), '. (Join-Path $PSScriptRoot ''h2.ps1'')')
  [System.IO.File]::WriteAllText((Join-Path $dd 'h2.ps1'), '[System.IO.File]::WriteAllText($p, $secret)')
  $c1 = Get-LabGuardClosure @((Join-Path $dd 'root1.ps1'))
  $h2hits = @(Get-LabGuardHits (Join-Path $dd 'h2.ps1') @{})
  Check ($c1.Failures.Count -eq 0 -and @($c1.Files | Where-Object { $_ -like '*h2.ps1' }).Count -eq 1 -and $h2hits.Count -eq 1) '30 a dot-sourced helper of a dot-sourced helper is parsed, and its write is a hit'
  [System.IO.File]::WriteAllText((Join-Path $dd 'root2.ps1'), '. $somewhere')
  [System.IO.File]::WriteAllText((Join-Path $dd 'root3.ps1'), '. (Join-Path $PSScriptRoot ''nope.ps1'')')
  [System.IO.File]::WriteAllText((Join-Path $dd 'root4.ps1'), '. (Join-Path $env:TEMP (Get-Name))')
  Check ((Get-LabGuardClosure @((Join-Path $dd 'root2.ps1'))).Failures.Count -eq 1 -and (Get-LabGuardClosure @((Join-Path $dd 'root3.ps1'))).Failures.Count -eq 1 -and (Get-LabGuardClosure @((Join-Path $dd 'root4.ps1'))).Failures.Count -eq 1) '30 a dot-source that cannot be resolved statically, or whose file is missing, is a failure'
  $listed = @{}; foreach ($a in $allow) { $listed['{0}|{1}|{2}' -f $a[0], $a[1], $a[2]] = $a }
  $unlisted = @($got.Keys | Where-Object { -not $listed.ContainsKey($_) } | ForEach-Object { $_.Split('|')[0] + ' ' + $_.Split('|')[1] + ': ' + $texts[$_].Substring(0, [Math]::Min(70, $texts[$_].Length)) })
  Check ($unlisted.Count -eq 0) "27 every file write, copy and random value in the runners, the role file and the helper is on the allow-list (unlisted: $($unlisted -join ' || '))"
  $wrongCount = @($listed.Keys | Where-Object { $got.ContainsKey($_) -and $got[$_] -ne [int]$listed[$_][4] })
  Check ($wrongCount.Count -eq 0) "27 every allow-list entry matches exactly its expected count ($($wrongCount.Count) over- or under-count)"
  $stale = @($listed.Keys | Where-Object { -not $got.ContainsKey($_) })
  Check ($stale.Count -eq 0) "27 no allow-list entry is stale ($($stale.Count) stale: $(($stale | ForEach-Object { $listed[$_][3] }) -join ' | '))"
  $headBad = @($listed.Keys | Where-Object { $got.ContainsKey($_) -and -not $texts[$_].StartsWith($listed[$_][3]) })
  Check ($headBad.Count -eq 0 -and @($allow | Where-Object { -not $_[5] -or $_[5] -eq 'REASON' }).Count -eq 0) "27 every entry has a reason and its label is the start of the statement it is keyed on ($($allow.Count) entries)"

  # --- the end-of-run scan is called with every directory the writers use (parsed, not text-matched)
  foreach ($rn in @('run-references-tests.ps1', 'run-contract-tests.ps1')) {
    $tk = $null; $er = $null
    $ra = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $Dir $rn), [ref]$tk, [ref]$er)
    $cmds = @($ra.FindAll([Func[System.Management.Automation.Language.Ast, bool]]{ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true))
    $scan = @($cmds | Where-Object { $_.GetCommandName() -eq 'Assert-LabLogsClean' })
    $scanText = ($scan | ForEach-Object { $_.Extent.Text }) -join ' '
    $need = @()
    foreach ($c in @($cmds | Where-Object { $_.GetCommandName() -eq 'Write-LabFullLog' -or ($_.GetCommandName() -eq 'Write-LabLog' -and $_.CommandElements[1].Extent.Text -ne '$evStage') })) { $need += $c.CommandElements[1].Extent.Text }
    $addDirs = @($cmds | Where-Object { $_.GetCommandName() -eq 'Add-LabLogDir' } | ForEach-Object { $_.CommandElements[1].Extent.Text } | Where-Object { $_ -match '^\$' })
    $need += $addDirs
    $need = @($need | Where-Object { $_ -match '^\$' } | Sort-Object -Unique)
    $lack = @($need | Where-Object { $scanText -notmatch [regex]::Escape($_) })
    Check ($scan.Count -eq 1 -and $need.Count -ge 1 -and $addDirs.Count -ge 1 -and $lack.Count -eq 0) "28 $rn calls Assert-LabLogsClean once, with every directory its writers use ($($need -join ', ')); missing: $($lack -join ', ')"
  }
  foreach ($rn in @('run-references-tests.ps1', 'run-contract-tests.ps1')) {
    $tk = $null; $er = $null
    $ra = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $Dir $rn), [ref]$tk, [ref]$er)
    $wh = @($ra.FindAll([Func[System.Management.Automation.Language.Ast, bool]]{ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'Write-Host' }, $true) | Where-Object { $_.Extent.Text -match '\$vd\.Clean|\$o -split|\$_|\$logs|DREDD' })
    $unmasked = @($wh | Where-Object { $_.Extent.Text -notmatch 'Protect-LabText' } | Where-Object { $_.Extent.Text -cmatch '\$vd\.Clean|\$o -split|"\s+\|\s+\$_"|DREDD' })
    Check ($unmasked.Count -eq 0) "29 $rn prints raw container output (a failed mutant's output, the Dredd failures, the diff check) only through Protect-LabText ($($unmasked.Count) unmasked Write-Host)"
  }
  Write-Host '  NOTE  the guard (26-28) walks the parsed script. It cannot see code built from strings, a command named by an expression (& $x), a docker run that lets a container write into a bind mount, or a script run inside a container; those are limits, not coverage.'

  foreach ($rn in @('run-references-tests.ps1', 'run-contract-tests.ps1')) {
    $src = [System.IO.File]::ReadAllText((Join-Path $Dir $rn))
    Check ($src -notmatch '-replace \$(key|pw|appPw|fsKey|kOwui|kAo)') "22 $rn has no hand-kept '-replace <secret>' left (the mask is the helper's)"
  }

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

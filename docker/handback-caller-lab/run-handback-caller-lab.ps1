# run-handback-caller-lab.ps1 - rw-brainstorm-gap-caller (slot 805) lab: a LAB database (the full initdb chain from the compose file, WITHOUT
# slot 805 first = the base), the hijack scenarios as ob_app_memory (handback-caller-lab.sql): RED on slot 420's function, then 805 forward
# twice, check, GREEN, the named SQL mutants (each must turn the lab red), revert twice (pg_get_functiondef byte-identical to the base),
# forward again. One --internal network and one container, both labelled ai-stack.harness.owner=<Id>; torn down in a finally.
# Hold a lease (open-brain / agent-org / coder) before running it.   powershell -NoProfile -File run-handback-caller-lab.ps1 -Evidence <dir>
param(
  [string]$Id = 'wt-rw-brainstorm-gap-caller',
  [string]$PgImage = 'pgvector/pgvector:pg16',
  [string]$Evidence = '',
  [string]$Subnet = '203.0.113.0/24'
)
$ErrorActionPreference = 'Continue'
$label = "ai-stack.harness.owner=$Id"
$labDir = $PSScriptRoot
$dockerDir = Split-Path -Parent $labDir
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$net = "rwhbc-net-$rand"; $db = "rwhbc-db-$rand"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$stage = Join-Path $env:TEMP "rwhbc-initdb-$rand"
$mut = Join-Path $env:TEMP "rwhbc-mut-$rand"
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "rwhbc-evidence-$rand" }
New-Item -ItemType Directory -Force $Evidence, $mut | Out-Null
$script:fail = 0
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Dk { $o = (& docker @args 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $Evidence $name), $text, (New-Object System.Text.UTF8Encoding $false)) }
function Psql([string]$file) { $null = Dk cp $file "${db}:/tmp/q.sql"; return (Dk exec $db psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -f /tmp/q.sql) }
function PsqlC([string]$sql) { return (Dk exec $db psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -A -t -c $sql) }
function Lab { $r = Psql (Join-Path $labDir 'handback-caller-lab.sql'); if (@(($r -split "`n") | Where-Object { $_ -like 'LAB *' }).Count -eq 0) { Save 'lab.last-error.txt' $r }; return $r }
function LabLines([string]$o) { return @(($o -split "`n") | Where-Object { $_ -like 'LAB *' }) }
function Def { return ((PsqlC "SELECT pg_get_functiondef('public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure)") | Out-String) }
function Sha([string]$t) { $b = [System.Text.Encoding]::UTF8.GetBytes($t); return ([System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($b)) -replace '-', '').ToLower() }
function Has([string[]]$lines, [string]$pat) { return (@($lines | Where-Object { $_ -match $pat }).Count -gt 0) }
$initF = Join-Path $dockerDir 'init-handback-caller.sql'; $revF = Join-Path $dockerDir 'revert-handback-caller.sql'; $chkF = Join-Path $dockerDir 'check-handback-caller.sql'
$made = @{ net = $false; db = $false }
Write-Host "== handback caller lab  owner=$Id  net=$net"
try {
  New-Item -ItemType Directory -Force $stage | Out-Null
  $compose = (@(Get-Content (Join-Path $dockerDir 'docker-compose.yml')) | ForEach-Object { $_ -replace '(^|\s)#.*$', '' }) -join "`n"
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  $all = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  $chain = @($all | Where-Object { $_[1] -notlike '805-*' })
  Check ($all.Count -eq $chain.Count + 1) "the compose chain mounts slot 805 once; the lab stages the other $($chain.Count) first (the base)"
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  $null = Dk network create --driver bridge --internal --subnet $Subnet --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $Subnet)"
  if ($script:rc -ne 0) { throw 'net' }
  $made.net = $true
  $o = Dk run -d --name $db --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  if ($script:rc -ne 0) { Fail "db: $o"; throw 'db' }
  $made.db = $true
  for ($i = 0; $i -lt 150; $i++) { $logs = Dk logs $db; if ($logs -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  Check ($logs -match 'PostgreSQL init process complete') 'initdb chain complete (base, no 805)'
  Check (@(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' }).Count -eq 0) 'initdb logged no ERROR'
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN CREATE ROLE ob_app_memory LOGIN NOSUPERUSER NOBYPASSRLS IN ROLE service_role; END IF; END `$`$; ALTER ROLE ob_app_memory LOGIN PASSWORD '$appPw'"
  Check ($script:rc -eq 0) 'ob_app_memory (production shape)'
  # production order: the grants to ob_app_memory (420, 460, 798, 540) after the role exists
  foreach ($f in 'init-request-boundary.sql', 'init-boundary-digest.sql', 'init-handback-result.sql', 'init-research-start.sql') {
    $o = Psql (Join-Path $dockerDir $f)
    Check ($script:rc -eq 0) "$f re-run after the role exists (production order)"
  }
  $defBase = Def
  Save 'handback_open.base.def.sql' $defBase
  $shaBase = Sha $defBase
  Check ($defBase -match 'IF v_id IS NULL THEN' -and $defBase -notmatch 'RW805') "base: slot 420's handback_open is in place (sha256 $($shaBase.Substring(0,16)))"
  $h420 = (Get-FileHash -Algorithm SHA256 (Join-Path $dockerDir 'init-request-boundary.sql')).Hash.ToLower()
  Save 'init-request-boundary.sha256' $h420

  Write-Host '[1] RED: the base (slot 420) - another caller hijacks the hand-back'
  $red = LabLines (Lab); Save 'lab.base.txt' ($red -join "`n")
  Check ($red.Count -ge 40) "the lab ran on the base ($($red.Count) lines)"
  Check (Has $red '^LAB y-reopen-result OK$') 'RED: Y''s re-open of X''s hand-back SUCCEEDED on the base'
  Check (Has $red '^LAB y-reopen-HIJACK deliver->C2/T2$') 'RED: the delivery target now names Y''s channel and thread'
  Check (Has $red '^LAB y-reopen-HIJACK owner=sub-y$') 'RED: the owner is now Y''s'
  Check (Has $red '^LAB y-reopen-row-unchanged false$') 'RED: the row changed'

  Write-Host '[2] slot 805 forward twice, check'
  $o = Psql $initF; Check ($script:rc -eq 0) 'init forward #1'; Save 'init1.log' $o
  $o = Psql $initF; Check ($script:rc -eq 0) 'init forward #2 (idempotent)'
  $o = Psql $chkF; Check ($script:rc -eq 0 -and $o -match 'check 805: ok') 'check-handback-caller.sql ok'; Save 'check.log' $o
  $saved = (PsqlC "SELECT count(*) FROM public.research_handback_caller_saved").Trim()
  Check ($saved -eq '1') "exactly one saved definition after two inits ($saved)"
  $defNew = Def; Save 'handback_open.805.def.sql' $defNew
  Check ($defNew -match 'RW805' -and $defNew -ne $defBase) 'the function now carries the caller rule'
  $sig = (PsqlC "SELECT p.prosecdef, p.proconfig::text, p.proacl::text FROM pg_proc p WHERE p.oid = 'public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure").Trim()
  Save 'handback_open.805.attrs.txt' $sig
  Check ($sig -match '^t\|\{"search_path=public, pg_temp"\}\|') "SECURITY DEFINER, search_path pinned ($sig)"

  Write-Host '[3] GREEN: the same scenarios on slot 805'
  $green = LabLines (Lab); Save 'lab.805.txt' ($green -join "`n")
  Check ($green.Count -eq $red.Count) "the same $($green.Count) facts"
  Check (Has $green '^LAB y-reopen-result ERR RW805$') 'Y''s re-open is refused with the fixed error (SQLSTATE RW805)'
  Check (Has $green '^LAB y-reopen-row-unchanged true$') 'the row is byte-identical afterwards (owner, deliver, job, state, verdict, updated_at)'
  Check ((Has $green 'HIJACK') -eq $false) 'no HIJACK line'
  Check (Has $green '^LAB y-reopen-error-leaks false$') 'the refusal text names no owner, channel, thread, caller or inlet'
  Check (Has $green '^LAB y-reopen-error-text RW805 \[handback_open: not available\] detail=- hint=-$') 'the refusal is the fixed text with no detail or hint'
  Check (Has $green '^LAB result-visible-x true$' -and (Has $green '^LAB result-visible-y false$')) 'the narrow read (798) answers for X only'
  Check (Has $green '^LAB x-reopen OK root=T1b$' -and (Has $green '^LAB one-row 1$')) 'X''s own re-open still updates the one row'
  foreach ($k in 'missing', 'blank', 'spaces', 'null', 'number', 'empty', 'array', 'sqlnull') {
    Check ((Has $green "^LAB nocaller-new-$k ERR RW805$") -and (Has $green "^LAB nocaller-refused-state-$k ERR RW805$")) "no usable caller ($k): refused for an open, in the queued and the refused state"
  }
  Check (Has $green '^LAB nocaller-rows-created 0$') 'no row was created without a caller'
  Check (Has $green '^LAB blank-reopen-of-x ERR RW805$') 'a blank caller cannot re-open X''s row either'
  foreach ($k in 'case', 'upper', 'prefix', 'suffix', 'pad', 'lead') { Check (Has $green "^LAB exact-$k ERR RW805 unchanged=true$") "exact comparison ($k): refused, row unchanged" }
  Check (Has $green '^LAB legacy-no-caller-row-reopen ERR RW805$') 'a stored row with no caller is not re-openable by anyone'
  foreach ($p in 'digest-article', 'digest-gap', 'user-start') {
    Check ((Has $green "^LAB other-$p-reopen-by-other-caller OK owner=sub-b caller=owui-tool$") -and (Has $green "^LAB other-$p-nocaller-open OK$")) "$p unchanged: a different caller re-opens it and moves the owner, and no caller is fine"
  }
  Check (Has $green '^LAB y-own-inlet OK$') 'Y opens a brainstorm-gap hand-back for its own inlet'
  Check ((Has $green '^LAB starve-y-rows-opened 120$') -and (Has $green '^LAB starve-orphan-within-cap-500 true$') -and (Has $green '^LAB starve-orphan-read-by-x true$')) 'STARVE (write side): Y opened 120 rows; X''s orphan is still listed within the 500 cap and readable by X'
  $res = if (Has $green '^LAB starve-orphan-in-first-100 false$') { 'RESIDUAL (accepted, see findings): the refinery''s list of 100 oldest does not reach X''s orphan' } else { 'not hidden' }
  Write-Host "  INFO  $res"
  Check ((Has $green '^LAB exec-ob_app_memory true$') -and (Has $green '^LAB exec-public-grantees 0$') -and (Has $green '^LAB exec-other-roles 0$')) 'EXECUTE: ob_app_memory only, PUBLIC 0, no other role'
  $aclB = ($red | Where-Object { $_ -like 'LAB acl *' }); $aclG = ($green | Where-Object { $_ -like 'LAB acl *' })
  Check ($aclB -eq $aclG) "ACL unchanged by 805 ($aclG)"
  # the facts that must not move between base and 805: everything about other purposes, X's own path
  foreach ($pre in 'LAB other-', 'LAB x-reopen', 'LAB open-x', 'LAB y-own-inlet') {
    Check ((@($red | Where-Object { $_ -like "$pre*" }) -join '|') -eq (@($green | Where-Object { $_ -like "$pre*" }) -join '|')) "base and 805 answer identically: $pre*"
  }

  # the digest lab's own SQL check (slot 460: handback_open for a digest-article row with {"caller":"shared-key"}, then handback_deliver), unchanged, on 805
  $dg = (Resolve-Path (Join-Path $dockerDir '..\recipes\daily-digest\lab\boundary-digest-460-check.sql')).Path
  $o = Psql $dg; Save 'digest-460-check.805.txt' $o
  Check ($script:rc -eq 0 -and @(($o -split "`n") | Where-Object { $_ -match '460-check: .* ok' }).Count -eq 6) 'the digest lab''s 460 check (recipes/daily-digest/lab/boundary-digest-460-check.sql) passes unchanged on slot 805 (6 of 6)'

  Write-Host '[4] the migration gates'
  $null = PsqlC "ALTER FUNCTION public.handback_result_visible(uuid,text) RENAME TO handback_result_visible_off"
  $o = Psql $initF; Check ($script:rc -ne 0 -and $o -match 'slot 798') 'init refuses without slot 798'
  $null = PsqlC "ALTER FUNCTION public.handback_result_visible_off(uuid,text) RENAME TO handback_result_visible"
  $null = PsqlC "ALTER FUNCTION public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb) RENAME TO handback_open_off"
  $o = Psql $initF; Check ($script:rc -ne 0 -and $o -match 'slot 420') 'init refuses without slot 420'
  $null = PsqlC "ALTER FUNCTION public.handback_open_off(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb) RENAME TO handback_open"
  Check ((Def) -eq $defNew) 'both refusals changed nothing'

  Write-Host '[5] the named mutants of the SQL (each must turn the lab red or the check fail), then 805 is restored'
  $src = [System.IO.File]::ReadAllText($initF)
  $mutants = @(
    @{ id = 'M1-caller-check-removed'; from = 'IF v_id IS NOT NULL AND p_purpose = ''brainstorm-gap'' AND v_stored IS DISTINCT FROM v_caller THEN'; to = 'IF FALSE THEN' },
    @{ id = 'M2-blank-caller-accepted'; from = 'IF btrim(v_caller) = '''' THEN'; to = 'IF FALSE THEN' },
    @{ id = 'M2b-missing-caller-accepted'; from = 'IF p_deliver IS NULL OR jsonb_typeof(p_deliver) <> ''object'' OR jsonb_typeof(p_deliver -> ''caller'') IS DISTINCT FROM ''string'' THEN'; to = 'IF FALSE THEN' },
    @{ id = 'M3-compare-case-insensitive'; from = 'v_stored IS DISTINCT FROM v_caller THEN'; to = 'lower(v_stored) IS DISTINCT FROM lower(v_caller) THEN' },
    @{ id = 'M3b-compare-prefix'; from = 'v_stored IS DISTINCT FROM v_caller THEN'; to = 'left(v_stored, length(v_caller)) IS DISTINCT FROM v_caller THEN' },
    @{ id = 'M4-rule-for-every-purpose'; from = 'IF p_purpose = ''brainstorm-gap'' THEN'; to = 'IF TRUE THEN' },
    @{ id = 'M4b-rule-for-every-purpose-reopen'; from = 'IF v_id IS NOT NULL AND p_purpose = ''brainstorm-gap'' AND'; to = 'IF v_id IS NOT NULL AND' },
    @{ id = 'M5-owner-overwritten-on-refusal'; from = "IF v_id IS NOT NULL AND p_purpose = 'brainstorm-gap' AND v_stored IS DISTINCT FROM v_caller THEN`n            RAISE EXCEPTION 'handback_open: not available' USING ERRCODE = 'RW805';"; to = "IF v_id IS NOT NULL AND p_purpose = 'brainstorm-gap' AND v_stored IS DISTINCT FROM v_caller THEN`n            UPDATE public.research_handbacks SET owner_sub = p_owner_sub WHERE id = v_id; RETURN v_id;" },
    @{ id = 'M6-execute-widened'; from = "SET LOCAL client_min_messages = notice;"; to = "GRANT EXECUTE ON FUNCTION public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb) TO PUBLIC;`nSET LOCAL client_min_messages = notice;" }
  )
  $defRestore = $null
  foreach ($m in $mutants) {
    $s = $src.Replace("`r`n", "`n")
    if (-not $s.Contains($m.from)) { Fail "$($m.id): NOT APPLIED"; continue }
    $i0 = $s.IndexOf($m.from); $s = $s.Substring(0, $i0) + $m.to + $s.Substring($i0 + $m.from.Length)
    $mf = Join-Path $mut "$($m.id).sql"; [System.IO.File]::WriteAllText($mf, $s, (New-Object System.Text.UTF8Encoding $false))
    $o = Psql $mf
    $okInit = ($script:rc -eq 0)
    $ml = LabLines (Lab); Save "lab.mutant.$($m.id).txt" ($ml -join "`n")
    $o2 = Psql $chkF; $chkOk = ($script:rc -eq 0)
    $same = ((($ml -join '|') -eq ($green -join '|')))
    # rw-mutant-runner-align: a lab that printed NOTHING (a docker failure) is not 'different from green': the lab must have answered
    Check ($okInit -and (($ml.Count -gt 0 -and -not $same) -or -not $chkOk)) "$($m.id): KILLED (lab differs from green: $(-not $same); check failed: $(-not $chkOk))"
    # restore the real 805 and (for the grant mutant) take the stray grant back, as the real init does not
    $null = PsqlC "REVOKE ALL ON FUNCTION public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb) TO ob_app_memory"
    $o = Psql $initF
  }
  Check ((Def) -eq $defNew) 'the real 805 is back in place after the mutants'
  $g2 = LabLines (Lab); Check (($g2 -join '|') -eq ($green -join '|')) 'and the lab is green again'

  Write-Host '[6] revert twice: byte-identical to the base'
  $o = Psql $revF; Check ($script:rc -eq 0) 'revert #1'; Save 'revert1.log' $o
  $o = Psql $revF; Check ($script:rc -eq 0) 'revert #2 (re-runnable)'
  $defRev = Def; Save 'handback_open.reverted.def.sql' $defRev
  Check ($defRev -eq $defBase) "pg_get_functiondef after the revert is BYTE-IDENTICAL to the base (sha256 $((Sha $defRev).Substring(0,16)) = $($shaBase.Substring(0,16)))"
  Check ((PsqlC "SELECT to_regclass('public.research_handback_caller_saved') IS NULL").Trim() -eq 't') 'the saved-copy table is gone'
  $attr = (PsqlC "SELECT p.prosecdef, p.proconfig::text, p.proacl::text, obj_description(p.oid, 'pg_proc') IS NULL FROM pg_proc p WHERE p.oid = 'public.handback_open(text,text,text,integer,text,uuid,text,jsonb,jsonb,jsonb)'::regprocedure").Trim()
  Save 'handback_open.reverted.attrs.txt' $attr
  Check ($attr -match '^t\|') "reverted function: SECURITY DEFINER, ACL and no comment as 420 left it ($attr)"
  $o = Psql $chkF; Check ($script:rc -ne 0) 'the check refuses (fails) on the reverted function'
  $rr = LabLines (Lab); Check (Has $rr '^LAB y-reopen-result OK$') 'RED again after the revert (the base behaviour is back)'
  Check ((@($rr | Where-Object { $_ -like 'LAB acl *' }) -join '') -eq $aclB) 'ACL after the revert = the base ACL'
  # a mutated revert must not pass the byte comparison
  $o = Psql $initF
  $rs = [System.IO.File]::ReadAllText($revF).Replace('EXECUTE r.def;', 'NULL;')
  $mf = Join-Path $mut 'M7-revert-not-restoring.sql'; [System.IO.File]::WriteAllText($mf, $rs, (New-Object System.Text.UTF8Encoding $false))
  $o = Psql $mf
  Check ((Def) -ne $defBase) 'M7-revert-not-restoring: KILLED (the definition is not the base after the mutated revert)'
  # the real revert refuses (changing nothing) when the saved copy is gone while the 805 function stands; re-running slot 420 restores its definition
  $o = Psql $revF; Check ($script:rc -ne 0 -and $o -match 'saved copy') 'the real revert refuses when the saved copy is missing (nothing changed)'
  $o = Psql (Join-Path $dockerDir 'init-request-boundary.sql'); Check ($script:rc -eq 0 -and (Def) -eq $defBase) 're-running slot 420 puts the base definition back (the documented way out)'
  $o = Psql (Join-Path $dockerDir 'init-handback-result.sql')
  # leave the DB with the real 805 forward again, then once more through the real revert and forward
  $o = Psql $initF; $o = Psql $revF; Check ((Def) -eq $defBase) 'init, revert once more: byte-identical to the base'
  $o = Psql $initF; Check ($script:rc -eq 0) 'forward again'
  $o = Psql $chkF; Check ($script:rc -eq 0 -and $o -match 'check 805: ok') 'check ok after the final forward'
  $fin = LabLines (Lab); Check (($fin -join '|') -eq ($green -join '|')) 'the final lab is green'
  Check ((Get-FileHash -Algorithm SHA256 (Join-Path $dockerDir 'init-request-boundary.sql')).Hash.ToLower() -eq $h420) 'init-request-boundary.sql (slot 420) is byte-unchanged during the run'
}
finally {
  Write-Host '[teardown]'
  if ($made.db) { $null = Dk rm -f -v $db }
  if ($made.net) { $null = Dk network rm $net }
  Remove-Item -Recurse -Force $stage, $mut -ErrorAction SilentlyContinue
  $left = @((Dk ps -a --filter "label=$label" --format '{{.Names}}') -split "`n" | Where-Object { $_ })
  Check ($left.Count -eq 0) "no container labelled $label left ($($left.Count))"
  $leftNet = @((Dk network ls --filter "label=$label" --format '{{.Name}}') -split "`n" | Where-Object { $_ })
  Check ($leftNet.Count -eq 0) "no network labelled $label left ($($leftNet.Count))"
  Write-Host "== $(if ($script:fail) { "FAILED ($script:fail)" } else { 'ALL PASSED' })"
}
exit $script:fail

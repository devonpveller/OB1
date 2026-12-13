# run-podcasts-tab-tests.ps1 - the disposable DB lab for research workbench redesign item rwr-pod-listen: slot 814, the one per-user
# settings key ui.podcasts_tab (which Podcasts tab is open, kept on the server). DATABASE ONLY: slot 814 adds a row and nothing
# else (no route, type or function), so the lab needs no workbench image; it builds two databases from the REAL initdb chain in
# docker-compose.yml (one with 814, one without) and judges them with the shipped check file and the settings functions the routes call.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\run-podcasts-tab-tests.ps1 -Subnet <x.y.z.0/24> [-Id <owner>] [-Evidence <dir>]
#
# -Subnet is REQUIRED (harness-subnet.ps1). Everything is labelled ai-stack.harness.owner=<Id>, on ONE internal network, no published
# port, never a :local image, never an ai-stack_* / open-brain_* name; removed at the end. Exit 0 = every check passed.
#   [A] RED  : on the chain WITHOUT 814, check-podcasts-tab.sql reports every check false, and a write of the key is refused
#   [B] GREEN: on the chain WITH 814, the check reports every check true; each value is accepted or refused as the registry says
#   [C] TWO PEOPLE: A's tab is not B's; a stale version is refused; a delete keeps counting versions
#   [D] ROUND TRIP: init twice = same rows and schema; revert = byte-identical to the chain without 814 (rows, schema, no stored value);
#       revert twice; init again = byte-identical to the first
param(
  [string]$Id = 'wt-rwr-pod-listen',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$InitOverride = '',   # a mutant of slot 814 itself: staged as 814-init-podcasts-tab.sql instead of the tree's
  [string]$RevertOverride = '',  # a mutant of revert-podcasts-tab.sql: run instead of the tree's
  [switch]$SimulateEngine500     # a test of the lab itself: the Docker engine answers the Nth pg_dump exec with the 500 it sometimes gives under load (see Dk)
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
if ($Evidence -and (Test-Path $Evidence) -and @(Get-ChildItem -Force $Evidence).Count) { Write-Host "REFUSED: -Evidence $Evidence is not empty"; exit 2 }
$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot
$dockerDir = Split-Path -Parent (Split-Path -Parent $ct)
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwpt-$rand"; $net = "$P-net"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
$stage = Join-Path $env:TEMP "$P-initdb"; $stage0 = Join-Path $env:TEMP "$P-initdb0"
$script:fail = 0
$script:containers = @(); $script:netMade = $false; $script:dumpCalls = 0
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Refuse([string[]]$a) {
  $all = $a -join ' '
  if ($a.Count -and $a[0] -eq 'compose') { return 'docker compose' }
  if ($all -match '192\.168\.') { return 'a 192.168.x address' }
  if ($all -match '(^|[\s=:/])(ai-stack_|open-brain_)') { return 'an ai-stack_* / open-brain_* name' }
  if ($all -match '(^|\s)(-p|-P|--publish|--publish-all)(\s|=|$)') { return 'a published port' }
  if ($all -match '[^ ]+:local(\s|$)') { return 'a :local image' }
  if ($all -match 'macvlan|ipvlan') { return 'macvlan' }
  for ($i = 0; $i -lt $a.Count; $i++) { if ($a[$i] -match '^--net(work)?$' -and $a[$i + 1] -ne $net) { return "network $($a[$i + 1]) is not this run's" } }
  if ($a.Count -ge 2 -and $a[0] -eq 'network' -and $a[1] -eq 'create' -and (($a -notcontains '--internal') -or $all -notmatch [regex]::Escape("--subnet $($subnets.run)"))) { return 'a network that is not internal on the pinned subnet' }
  return ''
}
function Dk { $a = [string[]]$args; $why = Refuse $a; if ($why) { Write-Host "  SHIM REFUSED: $why"; $script:fail++; $script:rc = 2; return "REFUSED" }
  # The Docker engine sometimes answers an exec with "request returned 500 Internal Server Error" under load (seen with three labs at once):
  # the API call failed before anything ran, and docker.exe's own error text lands in the output. Retry it, a few times, and say so.
  for ($try = 1; $try -le 4; $try++) {
    if ($SimulateEngine500 -and $a[0] -eq 'exec' -and ($a -join ' ') -match 'pg_dump' -and ++$script:dumpCalls -eq 5) {
      $script:rc = 1; $o = 'docker.exe : request returned 500 Internal Server Error for API route and version http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.55/containers/x/exec, check if the server supports the requested API version'
    } else {
      $o = & docker @a 2>&1 | Out-String; $script:rc = $LASTEXITCODE
    }
    if ($script:rc -ne 0 -and $o -match 'request returned 500 Internal Server Error' -and $try -lt 4) { Write-Host "  (engine 500 on docker $($a[0]); retry $try)"; Start-Sleep -Seconds 3; continue }
    break
  }
  return ($o -replace "`r", '').TrimEnd()
}
$shim = @(@('run', '-p', '1:1', 'x'), @('run', '--network', 'ai-stack_llm-net', 'x'), @('network', 'create', 'n'), @('run', 'x:local'), @('compose', 'up'))
Check (@($shim | Where-Object { Refuse $_ }).Count -eq $shim.Count) 'the lab shim refuses every forbidden shape'
function Psql([string]$c, [string]$sql) { Dk exec $c psql -U postgres -d openbrain -X -tA -v ON_ERROR_STOP=1 -c $sql }
function Start-Db([string]$name, [string]$dir, [string[]]$alias) {
  $o = Dk run -d --name $name --label $label --network $net @alias -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${dir}:/docker-entrypoint-initdb.d:ro" $PgImage
  if ($script:rc -ne 0) { Fail "$name did not start: $o"; return $false }
  $script:containers += $name
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $name) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $name pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $errs = @(((Dk logs $name) -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "$name : initdb ran, no ERROR ($($errs.Count))"
  return $true
}
# Same-or-explain: a dump comparison that, when the two differ, KEEPS both dumps under -Evidence and prints a unified-style diff of the first differing lines
$null = New-Item -ItemType Directory -Force $Evidence
# A schema dump taken through docker exec: it is a dump only if the command succeeded AND pg_dump's own last line is there. Anything else (an engine
# error, a cut stream) is NOT a schema and must never be compared as one: it is a failure of the lab, said as such.
function Get-Dump([string]$c, [string]$cmd) {
  for ($i = 1; $i -le 3; $i++) {
    $o = Dk exec $c sh -c $cmd
    if ($script:rc -eq 0 -and $o -match 'PostgreSQL database dump complete') { return $o }
    Write-Host "  (dump of $c unusable, rc=$($script:rc), $($o.Length) chars; retry $i)"; Start-Sleep -Seconds 3
  }
  return $null
}
function Same-Dump([string]$label, [string]$a, [string]$b, [string]$msg) {
  if ($null -eq $a -or $null -eq $b) { Fail "$msg (a schema dump could not be taken: the lab, not the schema)"; return }
  if ($a -eq $b) { Pass $msg; return }
  Fail $msg
  $fa = Join-Path $Evidence "dump-$label-expected.sql"; $fb = Join-Path $Evidence "dump-$label-actual.sql"
  [System.IO.File]::WriteAllText($fa, $a); [System.IO.File]::WriteAllText($fb, $b)
  Write-Host "    dumps kept: $fa ($($a.Length) chars), $fb ($($b.Length) chars)"
  $la = $a -split "`n"; $lb = $b -split "`n"
  $d = @(Compare-Object $la $lb | Select-Object -First 20)
  foreach ($x in $d) { Write-Host ("    {0} {1}" -f $(if ($x.SideIndicator -eq '<=') { '-' } else { '+' }), $x.InputObject) }
}
try {
  Write-Host "== rwr-pod-listen DB lab  owner=$Id  net=$net  evidence=$Evidence"
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage, $stage0 | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) {
    Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1])
    if ($m[1] -ne '814-init-podcasts-tab.sql') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage0 $m[1]) }
  }
  if ($InitOverride) { Copy-Item -Force $InitOverride (Join-Path $stage '814-init-podcasts-tab.sql'); Write-Host "  MUTANT SQL: slot 814 staged from $InitOverride" }
  $after808 = @($chain | ForEach-Object { $_[1] }) -join ' '
  Check (@($chain | Where-Object { $_[1] -eq '814-init-podcasts-tab.sql' }).Count -eq 1) "the compose chain mounts 814-init-podcasts-tab.sql ($($chain.Count) migrations)"
  Check (($chain | ForEach-Object { $_[1] }).IndexOf('814-init-podcasts-tab.sql') -gt ($chain | ForEach-Object { $_[1] }).IndexOf('808-init-kept-queries.sql')) 'slot 814 runs after slot 808 in the chain'
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:netMade = $true
  $db0 = "$P-db0"; $db = "$P-db"
  if (-not (Start-Db $db0 $stage0 @())) { throw 'db0' }
  if (-not (Start-Db $db $stage @())) { throw 'db' }
  $norm = "DO `$`$ BEGIN IF to_regclass('public.inlet_connections') IS NOT NULL THEN ALTER TABLE public.thoughts ENABLE TRIGGER USER; ALTER TABLE public.sources ENABLE TRIGGER USER; END IF; END `$`$"
  $null = Dk exec $db0 psql -U postgres -d openbrain -X -q -c $norm; $null = Dk exec $db psql -U postgres -d openbrain -X -q -c $norm
  foreach ($c in @($db0, $db)) { foreach ($f in 'init', 'check', 'revert') { $null = Dk cp (Join-Path $dockerDir "$f-podcasts-tab.sql") "${c}:/tmp/$f-podcasts-tab.sql" } }
  if ($InitOverride) { $null = Dk cp $InitOverride "${db}:/tmp/init-podcasts-tab.sql" }
  if ($RevertOverride) { $null = Dk cp $RevertOverride "${db}:/tmp/revert-podcasts-tab.sql" }
  $runCheck = { param($c) @((Dk exec $c psql -U postgres -d openbrain -X -tA -F '|' -v ON_ERROR_STOP=1 -f /tmp/check-podcasts-tab.sql) -split "`n" | Where-Object { $_ -ne '' }) }

  Write-Host '[A] RED: the chain WITHOUT 814'
  $r0 = & $runCheck $db0
  Check ($r0.Count -eq 5 -and @($r0 | Where-Object { $_ -match '\|f$' }).Count -eq 5) "check-podcasts-tab.sql on the chain without 814: five checks (V8 landing R10: the labels row), all false ($($r0.Count))"
  $o = Psql $db0 "select public.user_setting_set('alice', 'ui.podcasts_tab', to_jsonb('failed'::text), 'alice')"
  Check ($script:rc -ne 0 -or $o -match 'not a setting|ERROR') 'a write of ui.podcasts_tab is refused without 814'
  $o = Psql $db0 "select public.setting_problem('alice', 'ui.podcasts_tab', to_jsonb('failed'::text))"
  Check ($o -match 'is not a setting') 'setting_problem says "not a setting" without 814'

  Write-Host '[B] GREEN: the chain WITH 814'
  $r1 = & $runCheck $db
  Check ($r1.Count -eq 5 -and @($r1 | Where-Object { $_ -match '\|t$' }).Count -eq 5) "check-podcasts-tab.sql on the chain with 814: five checks (V8 landing R10: the labels row), all true ($($r1.Count))"
  foreach ($v in 'all', 'radios', 'episodes', 'progress', 'failed', 'pinned') {
    Check ((Psql $db "select coalesce(public.setting_problem('alice', 'ui.podcasts_tab', to_jsonb('$v'::text)), 'OK')") -eq 'OK') "setting_problem accepts `"$v`""
  }
  $badSql = [ordered]@{ 'mine' = "to_jsonb('mine'::text)"; 'Failed' = "to_jsonb('Failed'::text)"; 'failed+space' = "to_jsonb('failed '::text)"; 'empty text' = "to_jsonb(''::text)";
    'number' = "to_jsonb(3)"; 'object' = "jsonb_build_object('a', 1)"; 'array' = "jsonb_build_array('failed')"; 'null' = "'null'::jsonb" }
  foreach ($k in $badSql.Keys) {
    $o = Psql $db "select coalesce(public.setting_problem('alice', 'ui.podcasts_tab', $($badSql[$k])), 'OK')"
    Check ($script:rc -eq 0 -and $o -ne 'OK' -and $o -notmatch 'is not a setting') "setting_problem refuses $k ($o)"
  }
  $row = Psql $db "select tier||'|'||section||'|'||type||'|'||tag||'|'||editable||'|'||store from public.settings_keys where key = 'ui.podcasts_tab'"
  Check ($row -eq 'user|ui|enum|only_you|true|settings') "the registry row: $row"

  Write-Host '[C] TWO PEOPLE'
  $null = Psql $db "select public.user_setting_set('alice', 'ui.podcasts_tab', to_jsonb('failed'::text), 'alice')"
  Check ($script:rc -eq 0) 'alice stores failed'
  Check ((Psql $db "select count(*) from public.user_settings where owner_sub = 'bob' and key = 'ui.podcasts_tab'") -eq '0') 'bob has no stored tab (A''s is not B''s)'
  $null = Psql $db "select public.user_setting_set('bob', 'ui.podcasts_tab', to_jsonb('pinned'::text), 'bob')"
  Check ((Psql $db "select value #>> '{}' from public.user_settings where owner_sub = 'alice' and key = 'ui.podcasts_tab'") -eq 'failed') 'bob''s write leaves alice''s failed alone'
  Check ((Psql $db "select value #>> '{}' from public.user_settings where owner_sub = 'bob' and key = 'ui.podcasts_tab'") -eq 'pinned') 'bob keeps pinned'
  $v = Psql $db "select version from public.user_settings where owner_sub = 'alice' and key = 'ui.podcasts_tab'"
  $o = Psql $db "select public.user_setting_set('alice', 'ui.podcasts_tab', to_jsonb('all'::text), 'alice', $([int]$v + 5))"
  Check ($script:rc -ne 0 -and $o -match 'changed since it was read') 'a write with a stale version is refused'
  $null = Psql $db "select public.user_setting_clear('alice', 'ui.podcasts_tab')"
  $o = Psql $db "select public.user_setting_set('alice', 'ui.podcasts_tab', to_jsonb('all'::text), 'alice')"
  Check ((Psql $db "select (version > $v)::text from public.user_settings where owner_sub = 'alice' and key = 'ui.podcasts_tab'") -eq 'true') 'after a delete the version keeps counting (never goes back)'

  # a person who cleared their tab leaves a tombstone: the revert must take it too (and alice's stored value)
  $null = Psql $db "select public.user_setting_clear('bob', 'ui.podcasts_tab')"
  Check ((Psql $db "select count(*) from public.user_setting_tombstones where owner_sub = 'bob' and key = 'ui.podcasts_tab'") -eq '1') 'bob cleared his tab: a tombstone is kept'

  Write-Host '[D] ROUND TRIP'
  $dump = 'pg_dump -U postgres -d openbrain --schema-only --no-owner --no-privileges -n public'
  $dumpF = { param($x) if ($null -eq $x) { return $null }; (($x -split "`n") | Where-Object { $_ -notmatch '^\\(un)?restrict ' }) -join "`n" }
  $rowsSql = "select coalesce(md5(string_agg(k::text, ',' order by key)), '-') || ' ' || count(*)::text from public.settings_keys k"
  $rowsOf = { param($c) (Dk exec $c psql -U postgres -d openbrain -tAc $rowsSql).Trim() }
  $left = { (Dk exec $db psql -U postgres -d openbrain -tAc "select (select count(*) from public.user_settings where key = 'ui.podcasts_tab') + (select count(*) from public.user_setting_tombstones where key = 'ui.podcasts_tab') + (select count(*) from public.settings_keys where key = 'ui.podcasts_tab')").Trim() }
  $dPre = & $dumpF (Get-Dump $db0 $dump); $rPre = & $rowsOf $db0
  $dOrig = & $dumpF (Get-Dump $db $dump); $rOrig = & $rowsOf $db
  Check ($rOrig -ne $rPre) 'slot 814 changes the registry rows'
  Same-Dump 'chain-vs-814' $dPre $dOrig 'slot 814 changes no schema (no type, function or constraint)'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-podcasts-tab.sql
  Check ($script:rc -eq 0 -and (& $rowsOf $db) -eq $rOrig) 'init twice: no error, rows identical'
  Same-Dump 'init-twice' $dOrig (& $dumpF (Get-Dump $db $dump)) 'init twice: schema identical'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-podcasts-tab.sql
  Check ($script:rc -eq 0) 'revert-podcasts-tab.sql applied'
  Check ((& $left) -eq '0') 'the revert leaves no key, stored value or tombstone'
  Check ((& $rowsOf $db) -eq $rPre) 'forward then revert: the registry rows are byte-identical to the chain without 814'
  Same-Dump 'revert' $dPre (& $dumpF (Get-Dump $db $dump)) 'forward then revert: the schema dump is byte-identical to the chain without 814'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/revert-podcasts-tab.sql
  Check ($script:rc -eq 0 -and (& $rowsOf $db) -eq $rPre) 'revert twice: no error, nothing changes'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -f /tmp/init-podcasts-tab.sql
  Check ((& $rowsOf $db) -eq $rOrig) 'init after the revert restores the rows exactly'
  Same-Dump 'reinit' $dOrig (& $dumpF (Get-Dump $db $dump)) 'init after the revert restores the schema exactly'
  $rev = Get-Content -Raw $(if ($RevertOverride) { $RevertOverride } else { Join-Path $dockerDir 'revert-podcasts-tab.sql' })
  Check ($rev -notmatch '(?i)DROP (TABLE|TRIGGER|COLUMN|FUNCTION)' -and $rev -notmatch '(?i)DELETE FROM public\.(sources|claims|thoughts)') 'the revert drops no table, trigger, column or function and deletes nothing of the shared knowledge'
} catch {
  Fail "the run stopped: $_"
} finally {
  Write-Host '[teardown]'
  foreach ($c in $script:containers) { $null = Dk rm -f -v $c }
  if ($script:netMade) { $null = Dk network rm $net }
  Check (-not (Dk ps -a --filter "label=$label" --format '{{.Names}}')) "no container labelled $Id is left"
  Check (-not (Dk network ls --filter "label=$label" --format '{{.Name}}')) "no network labelled $Id is left"
  Check (-not (Dk volume ls --filter "label=$label" --format '{{.Name}}')) "no volume labelled $Id is left"
  foreach ($d in @($stage, $stage0)) { if (Test-Path $d) { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue } }
}
Write-Host "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASSED' })"
exit $(if ($script:fail) { 1 } else { 0 })

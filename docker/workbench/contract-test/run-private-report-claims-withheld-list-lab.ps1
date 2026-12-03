# run-private-report-claims-withheld-list-lab.ps1 - slot 665 (init-private-report-claims-withheld-list.sql, research-workbench
# rw-claims-list-withheld) in a DISPOSABLE lab: the real initdb chain on the pgvector image, with the owner's claim list read as a
# superuser session AND as the production login ob_app_memory. Needs the open-brain lease (the tester holds it). It sits beside
# run-private-report-claims-withheld-lab.ps1 (slot 660) and reuses its docker shim and chain staging.
#
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-private-report-claims-withheld-list-lab.ps1 -Id wt-rw-claims-list-withheld -Subnet 10.x.y.0/24 [-Evidence <empty dir>]
#
# What it does, and ONLY this (every docker call through the shim: the run's --internal network on the pinned /25, the
# ai-stack.harness.owner label, no published port, no :local image, no compose, no build):
#   [1] stages the REAL initdb chain from OB1/docker/docker-compose.yml (665 once, after 660 and 600, before 690) and starts it;
#       the 570, 575, 660 and 665 check scripts say OK on the fresh chain; the production login ob_app_memory is created
#   [2] reverts the chain in the documented order (665, 660, 575, 570: the 390 model); 665 without 660 is refused
#   [3] plants (prc-withheld-list-plant.sql): two identities A and B whose private reports hold the same sentence s (and s2 on
#       other ideas), a no-owner claim n, A's one-owner claim k; hashes every table 570 / 575 / 660 / 665 touch
#   [4] RED: 570 + 575 + 660: A's list of A's idea and B's list of B's idea LACK s (superuser and ob_app_memory); the 665 check FAILS
#   [5] GREEN: 665 (relation locks recorded): A's and B's lists include s, C sees none, an owner asking for another user's idea
#       sees none, another idea's withheld claim shows only on its own idea, the withheld row has the same fields as a one-owner
#       row and the archived claim's confidence; ACL / definer / search_path are 570's; no data hash moved; the checks say OK
#   [6] mutations (scratch copies of the init, each followed by the real init): M1 no idea filter, M2a no owner filter on the
#       idea's reports, M2b every withheld claim, M3 a fixed -1 confidence, M3b a NULL confidence
#   [7] revert 665: 570's claim list text for text, [4]'s answers, no data hash moved; then 660, 575, 570: byte-identical to the
#       planted hashes; all again, then 570's revert ALONE, then 665's revert: exit 0
#   [8] REHEARSAL at live size in the same disposable database: -RehearseWithheld two-owner withheld claims (and -RehearseNoise
#       archive rows), 665's duration and relation locks (no AccessExclusiveLock on a public table), the check on that copy, and
#       the claim list's latency for an owner with all of them
# Exit 0 = every check passed. Counts and states only - never a claim's text. Never the live stack.
param(
  [string]$Id = 'wt-rw-claims-list-withheld',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [int]$RehearseWithheld = 3000,
  [int]$RehearseNoise = 100000,
  [switch]$NoRehearsal
)
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
$subnets = Split-HarnessSubnet $Subnet
if ($Evidence -and (Test-Path $Evidence) -and @(Get-ChildItem -Force $Evidence).Count) { Write-Host "REFUSED: -Evidence $Evidence is not empty"; exit 2 }

$label = "ai-stack.harness.owner=$Id"
$ct = $PSScriptRoot
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$ob1 = Split-Path -Parent $dockerDir
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwprcwl-$rand"
$net = "$P-net"
$db = "$P-db"
$rdb = "$P-rehearse"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$rr = -join ((97..122) | Get-Random -Count 10 | ForEach-Object { [char]$_ })
$subA = "prcwl-ay-$rr"; $subB = "prcwl-bee-$rr"; $subC = "prcwl-cee-$rr"
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
New-Item -ItemType Directory -Force $Evidence | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$scratch = Join-Path $env:TEMP "$P-scratch"
New-Item -ItemType Directory -Force $scratch | Out-Null
$vault = Join-Path $env:TEMP "$P-vault"
$key = -join ((48..57 + 97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$utf8 = New-Object System.Text.UTF8Encoding $false
$script:fail = 0
$script:made = @{ net = $false; containers = @() }
$script:log = @()
function Pass([string]$m) { Write-Host "  PASS  $m"; $script:log += "PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:log += "FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $Evidence $name), $text, $utf8) }
function ReadLf([string]$p) { return ([System.IO.File]::ReadAllText($p, $utf8)) -replace "`r`n", "`n" }

# -- the lab docker shim (the 575 lab's rules; this lab builds nothing) ----------------------------------------------
function Test-LabDockerArgs([string[]]$a) {
  $all = ($a -join ' ')
  if ($a.Count -and $a[0] -eq 'compose') { return 'docker compose is never used by the lab' }
  if ($a.Count -and $a[0] -eq 'build') { return 'this lab builds no image' }
  if ($all -match '192\.168\.') { return 'a 192.168.x address' }
  if ($all -match '(^|[\s=:/])(ai-stack_|open-brain_)') { return 'an ai-stack_* / open-brain_* name' }
  for ($i = 0; $i -lt $a.Count; $i++) {
    $x = $a[$i]
    if ($x -match '^(-p|-P|--publish|--publish-all)$' -or $x -match '^--publish(-all)?=' -or $x -match '^-p\d') { return "a published port ($x)" }
    if ($x -match '^--net(work)?$') { $v = $a[$i + 1]; if ($v -ne $net -and $v -ne 'none') { return "network '$v' is not this run's" } }
    if ($x -match '^--net(work)?=(.+)$') { if ($Matches[2] -ne $net -and $Matches[2] -ne 'none') { return "network '$($Matches[2])' is not this run's" } }
    if ($x -match '(^|[/=])[^ ]*:local$') { return "a :local image ($x)" }
  }
  if ($all -match 'macvlan|ipvlan') { return 'a macvlan / ipvlan driver' }
  if ($a.Count -ge 2 -and $a[0] -eq 'network' -and $a[1] -eq 'create') {
    if ($a -notcontains '--internal') { return 'a network that is not --internal' }
    if (($a -join ' ') -notmatch [regex]::Escape("--subnet $($subnets.run)")) { return 'a network not on the pinned subnet' }
  }
  return ''
}
function Lab-Docker([int]$TimeoutSec, [string[]]$a) {
  $why = Test-LabDockerArgs $a
  if ($why) { Write-Host "  SHIM REFUSED: $why"; $script:rc = 2; $script:fail++; return "REFUSED: $why" }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'docker'
  $psi.Arguments = ($a | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false
  $p = [System.Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit($TimeoutSec * 1000)) { try { $p.Kill() } catch { }; $script:rc = 124; return "TIMEOUT after ${TimeoutSec}s" }
  $p.WaitForExit()
  $script:rc = $p.ExitCode
  return (($out.Result + $err.Result) -replace "`r", '').TrimEnd()
}
function Dk { Lab-Docker 3600 ([string[]]@($args | ForEach-Object { $_ })) }   # flattens a nested array: Dk (@('run',...) + ...) is ONE argument to $args
$script:on = $db
function Q([string]$q) { return ((Dk exec $script:on psql -U postgres -d openbrain -X -A -t -q -c $q) | Out-String).Trim() }
# a migration / revert file (or its text): exit code and its NOTICE / ERROR lines (counts only)
function Psql-File([string]$path, [string]$tag, [string]$text = '') {
  if ($text) { $path = Join-Path $scratch (($tag -replace '[^A-Za-z0-9]+', '-') + '.sql'); [System.IO.File]::WriteAllText($path, $text, $utf8) }
  $null = Dk cp $path "$($script:on):/tmp/prcw.sql"
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $o = Dk exec $script:on psql -U postgres -d openbrain -X -A -t -q -v ON_ERROR_STOP=1 -f /tmp/prcw.sql
  $sw.Stop()
  $rc = $script:rc
  $msg = (($o -split "`n") | Where-Object { $_ -match 'NOTICE|WARNING|ERROR' } | ForEach-Object { $_ -replace '^.*?(NOTICE|WARNING|ERROR):\s*', '$1 ' }) -join ' | '
  Write-Host "    [$tag] exit ${rc} ($($sw.ElapsedMilliseconds) ms): $msg"
  $script:log += "[$tag] exit ${rc} ($($sw.ElapsedMilliseconds) ms): $msg"
  return @{ rc = $rc; msg = $msg; out = $o; ms = $sw.ElapsedMilliseconds }
}
function Psql-Lines([string]$path, [string]$save) {
  $null = Dk cp $path "$($script:on):/tmp/prcwq.sql"
  $o = ((Dk exec $script:on psql -U postgres -d openbrain -X -A -t -q -v ON_ERROR_STOP=1 -v "a=$subA" -v "b=$subB" -v "c=$subC" -v "r=$rr" -f /tmp/prcwq.sql) | Out-String).Trim()
  if ($save) { Save $save $o }
  return $o
}
function Probe([string]$save) {
  $o = Psql-Lines (Join-Path $ct 'prc-withheld-probe.sql') $save
  $h = @{}
  foreach ($l in ($o -split "`n")) { if ($l -match '^([a-z0-9_]+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
  return $h
}
function Check-Probe([hashtable]$got, [hashtable]$want, [string]$phase) {
  $bad = @()
  foreach ($k in ($want.Keys | Sort-Object)) { if ("$($got[$k])" -ne "$($want[$k])") { $bad += "$k=$($got[$k]) (want $($want[$k]))" } }
  Check ($bad.Count -eq 0) "${phase}: $($want.Count) probes as expected$(if ($bad.Count) { ': ' + ($bad -join '; ') })"
}
function Get-Fn([string]$text, [string]$name) {
  $s = $text.IndexOf("CREATE OR REPLACE FUNCTION public.$name(")
  if ($s -lt 0) { throw "no function $name" }
  $e = $text.IndexOf("`n`$`$;", $s)
  return $text.Substring($s, $e + 4 - $s)
}
function With-Locks([string]$text) {
  return $text -replace "`nCOMMIT;\s*$", "`nSELECT 'lock ' || c.relname || ' ' || l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE l.pid = pg_backend_pid() AND ns.nspname = 'public' ORDER BY 1;`nCOMMIT;`n"
}
function Locks-Of($r) { return @(($r.out -split "`n") | Where-Object { $_ -like 'lock *' } | ForEach-Object { $_ -replace '^lock ', '' }) }
function Start-Chain([string]$name, [string[]]$netArgs) {
  $o = Dk (@('run', '-d', '--name', $name, '--label', $label) + $netArgs + @('--shm-size=1g', '-e', "POSTGRES_PASSWORD=$pw", '-e', 'POSTGRES_DB=openbrain', '-v', "${stage}:/docker-entrypoint-initdb.d:ro", $PgImage))
  if ($script:rc -ne 0) { Fail "the database $name did not start: $o"; throw 'db' }
  $script:made.containers += $name
  for ($i = 0; $i -lt 300; $i++) { if ((Dk logs $name) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $name pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  return (Dk logs $name)
}

$init570 = Join-Path $dockerDir 'init-private-report-claims.sql'
$rev570 = Join-Path $dockerDir 'revert-private-report-claims.sql'
$init575 = Join-Path $dockerDir 'init-private-report-claims-scope.sql'
$rev575 = Join-Path $dockerDir 'revert-private-report-claims-scope.sql'
$init660 = Join-Path $dockerDir 'init-private-report-claims-withheld.sql'
$rev660 = Join-Path $dockerDir 'revert-private-report-claims-withheld.sql'
$init665 = Join-Path $dockerDir 'init-private-report-claims-withheld-list.sql'
$rev665 = Join-Path $dockerDir 'revert-private-report-claims-withheld-list.sql'
$check570 = Join-Path $dockerDir 'check-private-report-claims.sql'
$check575 = Join-Path $dockerDir 'check-private-report-claims-scope.sql'
$check660 = Join-Path $dockerDir 'check-private-report-claims-withheld.sql'
$check665 = Join-Path $dockerDir 'check-private-report-claims-withheld-list.sql'
$t570 = ReadLf $init570; $t665 = ReadLf $init665
$of570 = Get-Fn $t570 'private_report_claims_of_idea'
# the probe file without its stub plant: the lab plants its own (prc-withheld-list-plant.sql) under the same keys
$probeFull = ReadLf (Join-Path $ct 'prc-withheld-list-unit.sql')
$probeFile = Join-Path $scratch 'probe-list.sql'
[System.IO.File]::WriteAllText($probeFile, $probeFull.Substring($probeFull.IndexOf("`nBEGIN;") + 1), $utf8)
# every table slot 570 / 575 / 660 / 665 touch, hashed: 665 must move none of them (the archive keeps its rows across a 570 revert by
# design, so the planted-state bars compare every OTHER table)
function NoArch([string]$h) { return ($h -replace 'archive=\S+\s*', '') }
$hashQ = (@"
SELECT string_agg(t || '=' || h, ' ' ORDER BY t) FROM (
  SELECT 'claims' AS t, md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) AS h FROM public.claims x
  UNION ALL SELECT 'claim_sources', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.claim_sources x
  UNION ALL SELECT 'links', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.report_id, x.claim_id), '')) FROM public.research_private_report_claims x
  UNION ALL SELECT 'jobs', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.research_jobs x
  UNION ALL SELECT 'wiki_pages', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.slug), '')) FROM public.wiki_pages x
  UNION ALL SELECT 'private_claims', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.inlet_private_claims x
  UNION ALL SELECT 'private_edges', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.claim_id, x.edge_ref, x.batch), '')) FROM public.inlet_private_claim_sources x
  UNION ALL SELECT 'sources', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.sources x
  UNION ALL SELECT 'private_reports', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.research_private_reports x
  UNION ALL SELECT 'ideas', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.ideas x
  UNION ALL SELECT 'threads', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.threads x
  UNION ALL SELECT 'archive', md5(coalesce((SELECT string_agg(to_jsonb(a)::text, '|' ORDER BY a.id) FROM public.private_report_claims_archive a WHERE to_regclass('public.private_report_claims_archive') IS NOT NULL), ''))
  UNION ALL SELECT 'link_fk', md5(coalesce((SELECT string_agg(conname || ' ' || pg_get_constraintdef(oid), '|' ORDER BY conname) FROM pg_constraint
                                           WHERE conrelid = 'public.research_private_report_claims'::regclass AND contype = 'f'), ''))
) s
"@ -split "`r?`n") -join ' '
$fnQ = "SELECT coalesce((SELECT md5(replace(prosrc, chr(13), '')) || '|' || coalesce(proacl::text, '') || '|' || prosecdef || '|' || coalesce(array_to_string(proconfig, ';'), '') || '|' || proowner::regrole::text FROM pg_proc WHERE oid = to_regprocedure('public.private_report_claims_of_idea(uuid,text)')), 'none')"

# the probe, as a superuser session or as the production login (reader_ok admits ob_app_memory); lines key=value
function Probe-As([string]$who, [string]$save) {
  $null = Dk cp $probeFile "$($script:on):/tmp/prcwlq.sql"
  if ($who -eq 'app') {
    $null = Dk exec $script:on psql -U postgres -d openbrain -X -q -c 'GRANT SELECT ON public.lab_prcwl TO ob_app_memory'
    $o = (Dk exec -e "PGPASSWORD=$appPw" $script:on psql -h 127.0.0.1 -U ob_app_memory -d openbrain -X -A -t -q -f /tmp/prcwlq.sql) | Out-String
  } else {
    $o = (Dk exec $script:on psql -U postgres -d openbrain -X -A -t -q -v ON_ERROR_STOP=1 -f /tmp/prcwlq.sql) | Out-String
  }
  if ($save) { Save $save $o }
  $h = @{}
  foreach ($l in ($o -split "`n")) { if ($l -match '^([a-z0-9_]+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
  return $h
}
$green = [ordered]@{
  a_ia_has_s = '1'; a_ia_has_k = '1'; a_ia_total = '2'; a_ia_has_s2 = '0'; a_ia2_has_s2 = '1'; a_ia2_total = '1'
  b_ib_has_s = '1'; b_ib_total = '1'; b_ib_has_s2 = '0'; b_ib2_has_s2 = '1'
  c_ic_total = '0'; c_ia_total = '0'; c_ib_total = '0'; a_ib_total = '0'; b_ia_total = '0'
  a_ia_has_n = '0'; a_ia_has_d = '0'; a_ia_has_r = '0'; operator_ia_total = '0'; blank_ia_total = '0'; null_ia_total = '0'
  sig = 'TABLE(id uuid, text text, confidence real)'; keys_withheld = 'confidence,id,text'; keys_one_owner = 'confidence,id,text'
  conf_s = '0.62'; conf_s_for_b = '0.62'; conf_k = '0.83'; conf_in_unit_range = 'true'; dups = '0'
  acl = 'ob_app_memory,ob_workbench,service_role'; definer = 'true'; config = 'search_path=public, pg_temp'; app_role_has_execute = 'no_execute'
}
$red = [ordered]@{}; foreach ($k in $green.Keys) { $red[$k] = $green[$k] }
$red['a_ia_has_s'] = '0'; $red['a_ia_total'] = '1'; $red['a_ia2_has_s2'] = '0'; $red['a_ia2_total'] = '0'
$red['b_ib_has_s'] = '0'; $red['b_ib_total'] = '0'; $red['b_ib2_has_s2'] = '0'
$red['keys_withheld'] = 'none'; $red['conf_s'] = 'none'; $red['conf_s_for_b'] = 'none'

try {
  Write-Host "== rw-claims-list-withheld lab  owner=$Id  net=$net  evidence=$Evidence"
  # ---------------------------------------------------------------- [1] the chain
  Write-Host '[1] the initdb chain, from docker-compose.yml'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  $names = @($chain | ForEach-Object { $_[1] } | Sort-Object)
  $i660 = [array]::IndexOf($names, '660-init-private-report-claims-withheld.sql'); $i665 = [array]::IndexOf($names, '665-init-private-report-claims-withheld-list.sql')
  Check ($i660 -ge 0 -and $i665 -eq ($i660 + 1) -and @($names | Where-Object { $_ -like '665-*' }).Count -eq 1) "the chain runs 665-init-private-report-claims-withheld-list.sql once, right after 660 ($($chain.Count) migrations)"
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true
  $logs = Start-Chain $db @('--network', $net, '--network-alias', 'openbrain-db')
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the initdb chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  if ($errs.Count) { Save 'initdb-errors.log' ($errs -join "`n") }
  Check ($logs -match 'private report claims withheld list: 0 withheld claim\(s\) now listed for an owner \(0 owner-idea-claim triple\(s\)\)') 'on a fresh volume 665 finds no withheld claim (counts only)'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  Check ($script:rc -eq 0) 'ob_app_memory (non-superuser, service_role) - the production shape'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -c 'CREATE ROLE prcw_app NOLOGIN'
  $c0 = Psql-Lines $check570 'check570-fresh.log'; $s0 = Psql-Lines $check575 'check575-fresh.log'; $w0 = Psql-Lines $check660 'check660-fresh.log'; $l0 = Psql-Lines $check665 'check665-fresh.log'
  Check ($c0 -match 'check: OK') 'fresh chain: the 570 check says OK'
  Check ($s0 -match 'scope: OK') 'fresh chain: the 575 scope check says OK'
  Check ($w0 -match 'withheld: OK') 'fresh chain: the 660 check says OK'
  Check ($l0 -match 'withheld-list: OK') 'fresh chain: the 665 check says OK'

  # ---------------------------------------------------------------- [2] back to the 390 model
  Write-Host '[2] revert the chain: 665, 660, 575, 570 (the documented order); 665 without 660 is refused'
  $r = Psql-File $rev665 'revert 665'; Check ($r.rc -eq 0) "the chain's 665 reverts (exit $($r.rc))"
  $of570Live = Q $fnQ; Save 'of-idea-570.txt' $of570Live
  $r = Psql-File $rev660 'revert 660'; Check ($r.rc -eq 0) "the chain's 660 reverts (exit $($r.rc))"
  $r = Psql-File $rev575 'revert 575'; Check ($r.rc -eq 0) "the chain's 575 reverts (exit $($r.rc))"
  $r = Psql-File $rev570 'revert 570'; Check ($r.rc -eq 0 -and $r.msg -match 'foreign key restored') 'the chain''s 570 reverts (the 390 model)'
  $r = Psql-File $init665 '665 without 660/570'
  Check ($r.rc -ne 0 -and $r.msg -match 'slot 570 \(init-private-report-claims.sql\) and slot 660') "665 without 570 and 660 is refused, nothing changed (exit $($r.rc))"
  Check ((Q "SELECT count(*) FROM pg_proc WHERE proname IN ('private_report_claims_withheld_of', 'private_report_claims_of_idea')") -eq '0') '... no function left behind'

  # ---------------------------------------------------------------- [3] plant
  Write-Host '[3] plant (390 model)'
  $pl = Psql-Lines (Join-Path $ct 'prc-withheld-list-plant.sql') 'plant.log'
  Check ($pl -match 'planted=14 links=7 claims=5') "the plant landed ($(($pl -split "`n")[-1]))"
  if ($pl -notmatch 'planted=14 links=7 claims=5') { throw 'the plant did not land' }
  $h0 = Q $hashQ; Save 'hash-planted.txt' $h0

  # ---------------------------------------------------------------- [4] RED
  Write-Host '[4] RED: 570 + 575 + 660'
  $r = Psql-File $init570 '570'
  Check ($r.rc -eq 0 -and $r.msg -match '1 claim\(s\) moved to their owner''s store' -and $r.msg -match '3 withheld \(no single owner\)') '570 moves k to A and withholds s, s2 (two owners) and n (no valid owner)'
  $r = Psql-File $init575 '575'; Check ($r.rc -eq 0) "575 applies (exit $($r.rc))"
  $of570Live = Q $fnQ; Save 'of-idea-570-red.txt' $of570Live
  $r = Psql-File $init660 '660'; Check ($r.rc -eq 0) "660 applies (exit $($r.rc))"
  Check ((Q $fnQ) -eq $of570Live) 'the claim list is still 570''s after 660'
  $hRed = Q $hashQ; Save 'hash-red.txt' $hRed
  Check-Probe (Probe-As 'su' 'probe-red-su.txt') $red 'RED as a superuser session (570''s list: the withheld two-owner sentence is missing from A''s and B''s lists)'
  Check-Probe (Probe-As 'app' 'probe-red-app.txt') $red 'RED as ob_app_memory'
  $l1 = Psql-Lines $check665 'check665-red.log'
  Check ($l1 -match 'withheld-list: slot 665 in place=false' -and $l1 -match 'withheld-list: FAIL') 'RED: the 665 check FAILS (not in place)'

  # ---------------------------------------------------------------- [5] GREEN
  Write-Host '[5] GREEN: 665'
  $r = Psql-File '' '665' (With-Locks $t665)
  $locks = Locks-Of $r; Save 'locks-665.txt' ($locks -join "`n")
  Check ($r.rc -eq 0 -and $r.msg -match '2 withheld claim\(s\) now listed for an owner \(4 owner-idea-claim triple\(s\)\)') "665 applies: s and s2 listed for A and B (counts only; $($r.ms) ms)"
  Check (@($locks | Where-Object { $_ -match 'ExclusiveLock' }).Count -eq 0) "665 holds no exclusive lock on a public table ($($locks.Count) relation lock(s): $($locks -join ', '))"
  Check ((Q $hashQ) -eq $hRed) '665 moved no row (every table 570 / 575 / 660 touch, the archive included, byte-identical)'
  $g1 = Q $fnQ
  Check ($g1.Substring($g1.IndexOf('|')) -eq $of570Live.Substring($of570Live.IndexOf('|'))) '665 changed the function body only: ACL, SECURITY DEFINER, search_path and owner are 570''s'
  Check-Probe (Probe-As 'su' 'probe-green-su.txt') $green 'GREEN as a superuser session (665)'
  Check-Probe (Probe-As 'app' 'probe-green-app.txt') $green 'GREEN as ob_app_memory (the production login)'
  Check ((Q $hashQ) -eq $hRed) 'the reads moved no row'
  $c1 = Psql-Lines $check570 'check570-green.log'; $s1 = Psql-Lines $check575 'check575-green.log'; $w2 = Psql-Lines $check660 'check660-green.log'; $l2 = Psql-Lines $check665 'check665-green.log'
  Check ($c1 -match 'check: OK') 'GREEN: the 570 check says OK (no drift)'
  Check ($s1 -match 'scope: OK') 'GREEN: the 575 scope check says OK (no drift)'
  Check ($w2 -match 'withheld: OK') 'GREEN: the 660 check says OK (no drift)'
  Check ($l2 -match 'withheld-list: OK' -and $l2 -match 'triples=4, owners=2' -and $l2 -match 'not listed for their owner=0' -and $l2 -match 'party to nothing=0') 'GREEN: the 665 check says OK (4 triples, every one listed, none for a stranger)'
  $r = Psql-File $init665 '665 again'
  Check ($r.rc -eq 0 -and (Q $fnQ) -eq $g1 -and (Q $hashQ) -eq $hRed) '665 again: the same function, no row moved'

  # ---------------------------------------------------------------- [6] mutations
  Write-Host '[6] mutations (scratch copies of the init)'
  $filt = 'AND p.idea_id = p_idea_id AND p.owner_sub = p_sub)'
  $allx = "(SELECT DISTINCT a2.ref::uuid AS claim_id, a2.row_data ->> 'text' AS text FROM public.private_report_claims_archive a2 WHERE a2.action = 'x' AND a2.restored_at IS NULL) w"
  $conf = 'coalesce(cf.conf, 0)::real'
  $muts = [ordered]@{
    M1  = @{ text = $t665.Replace($filt, 'AND p.owner_sub = p_sub)'); what = 'no idea filter'
             fails = @('a_ia_has_s2', 'a_ia_total', 'a_ia2_total', 'b_ib_has_s2', 'b_ib_total', 'a_ib_total', 'b_ia_total') }
    M2a = @{ text = $t665.Replace($filt, 'AND p.idea_id = p_idea_id)'); what = 'no owner filter on the idea''s reports'
             fails = @('a_ib_total', 'b_ia_total') }
    M2b = @{ text = $t665.Replace($filt, 'AND p.idea_id = p_idea_id)').Replace('public.private_report_claims_withheld_of(p_sub) w', $allx); what = 'every withheld claim of the idea'
             fails = @('c_ia_total', 'c_ib_total', 'a_ib_total', 'b_ia_total', 'a_ia_has_n', 'a_ia_total') }
    M3  = @{ text = $t665.Replace($conf, $conf + ' * 0::real - 1::real'); what = 'a fixed confidence (-1) that marks the withheld rows'
             fails = @('conf_s', 'conf_s_for_b', 'conf_in_unit_range') }
    M3b = @{ text = $t665.Replace($conf, $conf + ' * NULL::real'); what = 'a NULL confidence that marks the withheld rows'
             fails = @('conf_s', 'conf_s_for_b', 'conf_in_unit_range') }
  }
  foreach ($m in $muts.Keys) {
    if ($muts[$m].text -eq $t665) { Fail "${m}: the mutation did not change the file text"; continue }
    $r = Psql-File '' "665 $m" $muts[$m].text
    if ($r.rc -ne 0) { Fail "${m}: the mutated init did not apply"; continue }
    $got = Probe-As 'su' "probe-$m.txt"
    $flipped = @($muts[$m].fails | Where-Object { "$($got[$_])" -ne "$($green[$_])" })
    $others = @($green.Keys | Where-Object { $_ -notin $muts[$m].fails -and "$($got[$_])" -ne "$($green[$_])" })
    Check ($flipped.Count -eq $muts[$m].fails.Count) "${m} ($($muts[$m].what)): the GREEN assertion(s) FAIL - $(($muts[$m].fails | ForEach-Object { "$_=$($got[$_])" }) -join ', ')"
    Check ($others.Count -eq 0) "${m}: no other probe moved$(if ($others.Count) { ': ' + ($others -join ', ') })"
    $r = Psql-File $init665 "665 after $m"
    Check ($r.rc -eq 0 -and (Q $fnQ) -eq $g1) "${m}: the real init put back"
  }

  # ---------------------------------------------------------------- [7] revert
  Write-Host '[7] revert'
  $r = Psql-File $rev665 'revert 665'
  Check ($r.rc -eq 0 -and (Q $fnQ) -eq $of570Live) "665's revert: 570's claim list back text for text (exit $($r.rc))"
  Check ((Q $hashQ) -eq $hRed) 'the revert moved no row'
  Check-Probe (Probe-As 'su' 'probe-reverted.txt') $red 'after the revert: [4]''s answers'
  $r = Psql-File $rev660 'revert 660'; $r1 = Psql-File $rev575 'revert 575'; $r2 = Psql-File $rev570 'revert 570'
  $h1 = Q $hashQ; Save 'hash-reverted.txt' $h1
  Check ($r.rc -eq 0 -and $r1.rc -eq 0 -and $r2.rc -eq 0 -and (NoArch $h1) -eq (NoArch $h0)) '665, 660, 575, 570 reverted in order: byte-identical to the planted hashes'
  $null = Psql-File $init570 '570 again'; $null = Psql-File $init575 '575 again'; $null = Psql-File $init660 '660 again'; $null = Psql-File $init665 '665 again'
  $r = Psql-File $rev570 '570''s revert ALONE'
  Check ($r.rc -eq 0 -and (NoArch (Q $hashQ)) -eq (NoArch $h0)) "570's revert alone (575, 660, 665 applied): byte-identical to the planted hashes (exit $($r.rc))"
  $r = Psql-File $rev665 '665''s revert after 570''s'
  Check ($r.rc -eq 0 -and (Q $fnQ) -eq 'none') "665's revert after 570's: exit 0, no claim list left behind (exit $($r.rc))"
  $null = Psql-File $rev660 '660''s revert after 570''s'; $null = Psql-File $rev575 '575''s revert after 570''s'
  $r = Psql-File $init570 '570 for [8]'; $r = Psql-File $init575 '575 for [8]'; $r = Psql-File $init660 '660 for [8]'

  # ---------------------------------------------------------------- [8] rehearsal at live size
  Write-Host '[8] rehearsal at live size'
  if ($NoRehearsal) { Write-Host '    (skipped: -NoRehearsal)' } else {
    $reh = @"
DO `$r`$
DECLARE x TEXT := 'prcwl-rx-' || substr(md5(random()::text), 1, 6); y TEXT := 'prcwl-ry-' || substr(md5(random()::text), 1, 6);
        ix UUID; iy UUID; rx UUID; ry UUID; b UUID := gen_random_uuid();
BEGIN
    INSERT INTO public.ideas (title) VALUES ('rehearsal X') RETURNING id INTO ix;
    INSERT INTO public.ideas (title) VALUES ('rehearsal Y') RETURNING id INTO iy;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ('rk-rx-' || x, x, ix, 't', 'c') RETURNING id INTO rx;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ('rk-ry-' || y, y, iy, 't', 'c') RETURNING id INTO ry;
    CREATE TEMP TABLE _rc ON COMMIT DROP AS SELECT gen_random_uuid() AS id, g FROM generate_series(1, $RehearseWithheld) g;
    INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
    SELECT b, 'public.claims', 'x', id::text, jsonb_build_object('id', id, 'text', 'The rehearsal withheld claim number ' || g || ' appeared in two private reports alike.', 'confidence', (g % 100) / 100.0) FROM _rc;
    INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT rx, id FROM _rc UNION ALL SELECT ry, id FROM _rc;
    -- noise: archive rows of other kinds and claims, the live archive's bulk
    INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
    SELECT b, 'public.claim_sources', 'e', gen_random_uuid()::text, jsonb_build_object('claim_id', gen_random_uuid(), 'source_id', gen_random_uuid()) FROM generate_series(1, $RehearseNoise);
    INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
    SELECT b, 'public.claims', 'm', gen_random_uuid()::text, jsonb_build_object('id', gen_random_uuid(), 'text', 'noise ' || g, 'confidence', 0.5) FROM generate_series(1, $RehearseNoise / 10) g;
    INSERT INTO public.lab_prcwl (k, v) VALUES ('rx', x), ('ry', y), ('rix', ix), ('riy', iy) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
END `$r`$;
ANALYZE public.private_report_claims_archive; ANALYZE public.research_private_report_claims; ANALYZE public.research_private_reports;
SELECT 'rehearsal archive rows=' || (SELECT count(*) FROM public.private_report_claims_archive) || ' links=' || (SELECT count(*) FROM public.research_private_report_claims);
"@
    $r = Psql-File '' 'rehearsal data' $reh
    Check ($r.rc -eq 0) "the rehearsal data landed (exit $($r.rc))"
    $hR = Q $hashQ
    $r = Psql-File '' '665 rehearsal' (With-Locks $t665)
    $locks = Locks-Of $r; Save 'locks-665-rehearsal.txt' ($locks -join "`n")
    Check ($r.rc -eq 0 -and $r.msg -match "$($RehearseWithheld + 2) withheld claim") "665 applies on the rehearsal copy ($($r.ms) ms; $($r.msg))"
    Check (@($locks | Where-Object { $_ -match 'ExclusiveLock' }).Count -eq 0) "665 holds no exclusive lock on a public table at this size ($($locks.Count) relation lock(s))"
    Check ((Q $hashQ) -eq $hR) '665 moved no row at this size'
    $lo = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "DO `$q`$ DECLARE t0 TIMESTAMPTZ := clock_timestamp(); n BIGINT; BEGIN SELECT count(*) INTO n FROM public.private_report_claims_of_idea((SELECT v FROM public.lab_prcwl WHERE k = 'rix')::uuid, (SELECT v FROM public.lab_prcwl WHERE k = 'rx')); RAISE NOTICE 'LAT % rows, % ms', n, round(extract(epoch FROM clock_timestamp() - t0) * 1000); END `$q`$"
    $lat = if ($lo -match 'LAT (\d+ rows, \d+ ms)') { $Matches[1] } else { "no reading: $lo" }
    Save 'latency.txt' $lat
    Check ($lat -match "^$RehearseWithheld rows") "the claim list of an owner with $RehearseWithheld withheld claims: $lat"
    $l3 = Psql-Lines $check665 'check665-rehearsal.log'
    Check ($l3 -match 'withheld-list: OK') 'the 665 check says OK on the rehearsal copy'
    Check-Probe (Probe-As 'su' 'probe-rehearsal.txt') $green 'the probes after the rehearsal data (the planted identities unchanged)'
  }
}
catch { Fail "aborted: $($_.Exception.Message)" }
finally {
  Save 'psql.log' ($script:log -join "`n")
  foreach ($c in $script:made.containers) { $null = Dk rm -f $c }
  if ($script:made.net) { $null = Dk network rm $net }
  foreach ($d in @($stage, $scratch)) { if (Test-Path $d) { Remove-Item -Recurse -Force $d } }
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  Check (-not $left) "nothing labelled $label is left running ($left)"
}
Write-Host ''
$pass = @($script:log | Where-Object { $_ -like 'PASS*' }).Count
if ($script:fail -eq 0) { Write-Host "ALL PASSED ($pass)  (evidence: $Evidence)"; exit 0 } else { Write-Host "$($script:fail) FAILED, $pass passed  (evidence: $Evidence)"; exit 1 }

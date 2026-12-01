# run-private-report-claims-withheld-idx-lab.ps1 - slot 668 (init-private-report-claims-withheld-idx.sql, research-workbench
# rw-withheld-archive-idx) in a DISPOSABLE lab: the real initdb chain on the pgvector image. Builds no image. Needs a plane
# lease (lease.ps1 -Acquire -Class plane).
#
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-private-report-claims-withheld-idx-lab.ps1 -Id wt-rw-withheld-archive-idx -Subnet 10.x.y.0/24 [-Evidence <empty dir>] [-DerivedGuardInit <path to slot 667's init>]
#
# Every docker call goes through the shim (the run's --internal network on the pinned /25, the ai-stack.harness.owner label,
# no published port, no :local image, no compose, no build). Exit 0 = every check passed. Counts, plans and timings only -
# never a claim's text. Never the live stack.
#   [1] the REAL initdb chain from OB1/docker/docker-compose.yml WITHOUT slot 668 (the base): the 570 / 575 / 660 checks say
#       OK, the 668 check FAILS (index absent)
#   [2] EQUIVALENCE: the 660 lab's plant and probe file on the base (62-key probe), then 668 applied: the probe answers, every
#       table hash and the three checks' output are identical; 668 again (same index oid, nothing moved); a mutated index
#       (another definition) and an INVALID one are detected by the check and repaired by a re-run; the revert drops the index
#       and nothing else (a second revert is a no-op), the probe is unchanged
#   [3] COST at the worst case: -OwnerClaims withheld claims per owner (5 owners, each claim held by two of them), -Background
#       more withheld claims spread over other owners, archive padded to -ArchiveRows. EXPLAIN (ANALYZE, BUFFERS) of the
#       withheld_of join and a timed own-sentence check, BEFORE (no index) and AFTER (668); same answers
#   [4] BUILD SAFETY at that size: 668 built while a second session inserts archive rows (autocommit, timed): the longest
#       insert with the build running against the control run without it; the index is valid
#   [5] (-DerivedGuardInit) slot 667 applied on top: its function body hash is the same with and without 668, its check says OK
#   [6] slot 669 (the cost change to own_text_shows) on that stress state: the answers digest identical to [3]'s, every other function
#       and table byte-identical, the heavy and the party case within max(2 x 570's, 570's + 5 ms) of 570's store-only check measured on the
#       same data (or at least 20x lower than 660's), the checks OK, (with -DerivedGuardInit) 667's probe file gives the identical
#       key / answer set with and without 669; the revert puts 660's function back byte for byte; a 669 again
param(
  [string]$Id = 'wt-rw-withheld-archive-idx',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [int]$OwnerClaims = 1000,
  [int]$Background = 9500,
  [int]$ArchiveRows = 42222,
  [int]$Calls = 20,
  [string]$DerivedGuardInit = ''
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
$wb = Split-Path -Parent $ct
$dockerDir = Split-Path -Parent $wb
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "rwidx-$rand"
$net = "$P-net"
$db = "$P-db"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$rr = -join ((97..122) | Get-Random -Count 10 | ForEach-Object { [char]$_ })
$subA = "prcw-ay-$rr"; $subB = "prcw-bee-$rr"; $subC = "prcw-cee-$rr"
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
New-Item -ItemType Directory -Force $Evidence | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"
$scratch = Join-Path $env:TEMP "$P-scratch"
New-Item -ItemType Directory -Force $scratch | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding $false
$script:fail = 0
$script:made = @{ net = $false; containers = @() }
$script:log = @()
function Pass([string]$m) { Write-Host "  PASS  $m"; $script:log += "PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:log += "FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $Evidence $name), $text, $utf8) }

# -- the lab docker shim (the 660 lab's rules; this lab builds nothing) ------------------------------------------------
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
function Dk { Lab-Docker 3600 ([string[]]@($args | ForEach-Object { $_ })) }
function Q([string]$q) { return ((Dk exec $db psql -U postgres -d openbrain -X -A -t -q -c $q) | Out-String).Trim() }
function Psql-File([string]$path, [string]$tag, [string]$text = '') {
  if ($text) { $path = Join-Path $scratch (($tag -replace '[^A-Za-z0-9]+', '-') + '.sql'); [System.IO.File]::WriteAllText($path, $text, $utf8) }
  $null = Dk cp $path "${db}:/tmp/idx.sql"
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $o = Dk exec $db psql -U postgres -d openbrain -X -A -t -q -v ON_ERROR_STOP=1 -f /tmp/idx.sql
  $sw.Stop()
  $rc = $script:rc
  $msg = (($o -split "`n") | Where-Object { $_ -match 'NOTICE|WARNING|ERROR' } | ForEach-Object { $_ -replace '^.*?(NOTICE|WARNING|ERROR):\s*', '$1 ' }) -join ' | '
  Write-Host "    [$tag] exit ${rc} ($($sw.ElapsedMilliseconds) ms): $msg"
  $script:log += "[$tag] exit ${rc} ($($sw.ElapsedMilliseconds) ms): $msg"
  return @{ rc = $rc; msg = $msg; out = $o; ms = $sw.ElapsedMilliseconds }
}
function Psql-Lines([string]$path, [string]$save) {
  $null = Dk cp $path "${db}:/tmp/idxq.sql"
  $o = ((Dk exec $db psql -U postgres -d openbrain -X -A -t -q -v ON_ERROR_STOP=1 -v "a=$subA" -v "b=$subB" -v "c=$subC" -v "r=$rr" -f /tmp/idxq.sql) | Out-String).Trim()
  if ($save) { Save $save $o }
  return $o
}
function Probe([string]$save) {
  $o = Psql-Lines (Join-Path $ct 'prc-withheld-probe.sql') $save
  $h = @{}
  foreach ($l in ($o -split "`n")) { if ($l -match '^([a-z0-9_]+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
  return $h
}
function Same-Probe([hashtable]$a, [hashtable]$b) {
  $bad = @(($a.Keys + $b.Keys) | Sort-Object -Unique | Where-Object { "$($a[$_])" -ne "$($b[$_])" })
  return $bad
}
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
$init668 = Join-Path $dockerDir 'init-private-report-claims-withheld-idx.sql'
$rev668 = Join-Path $dockerDir 'revert-private-report-claims-withheld-idx.sql'
$check570 = Join-Path $dockerDir 'check-private-report-claims.sql'
$check575 = Join-Path $dockerDir 'check-private-report-claims-scope.sql'
$check660 = Join-Path $dockerDir 'check-private-report-claims-withheld.sql'
$check668 = Join-Path $dockerDir 'check-private-report-claims-withheld-idx.sql'
$init669 = Join-Path $dockerDir 'init-private-report-claims-withheld-cost.sql'
$rev669 = Join-Path $dockerDir 'revert-private-report-claims-withheld-cost.sql'
$check669 = Join-Path $dockerDir 'check-private-report-claims-withheld-cost.sql'
$IDX = 'idx_private_report_claims_archive_withheld'

# every table slot 570 / 575 touch, the archive included: 668 must move none of them
$hashQ = (@"
SELECT string_agg(t || '=' || h, ' ' ORDER BY t) FROM (
  SELECT 'claims' AS t, md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) AS h FROM public.claims x
  UNION ALL SELECT 'claim_sources', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.claim_sources x
  UNION ALL SELECT 'links', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.report_id, x.claim_id), '')) FROM public.research_private_report_claims x
  UNION ALL SELECT 'wiki_pages', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.slug), '')) FROM public.wiki_pages x
  UNION ALL SELECT 'private_claims', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.inlet_private_claims x
  UNION ALL SELECT 'private_reports', md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id), '')) FROM public.research_private_reports x
  UNION ALL SELECT 'archive', md5(coalesce((SELECT string_agg(to_jsonb(a)::text, '|' ORDER BY a.id) FROM public.private_report_claims_archive a), ''))
  UNION ALL SELECT 'functions', md5(coalesce((SELECT string_agg(p.proname || md5(p.prosrc) || coalesce(p.proacl::text, ''), '|' ORDER BY p.proname, p.oid) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'private_report_claim%'), ''))
) s
"@ -split "`r?`n") -join ' '
$hashQ2 = $hashQ.Replace("WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'private_report_claim%'", "WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'private_report_claim%' AND p.proname <> 'private_report_claims_own_text_shows'")
$srcQ = "SELECT coalesce(md5(replace(prosrc, chr(13), '')) || '|' || coalesce(proacl::text, '') || '|' || prosecdef || '|' || coalesce(proconfig::text, '') || '|' || coalesce(obj_description(oid, 'pg_proc'), ''), 'none') FROM pg_proc WHERE oid = to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)')"
$idxQ = "SELECT coalesce((SELECT c.oid::text || ' valid=' || i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = '$IDX'), 'none')"
$nIdxQ = "SELECT count(*) FROM pg_class WHERE relname = '$IDX'"
function Checks3 { return ((Psql-Lines $check570 '') + "`n" + (Psql-Lines $check575 '') + "`n" + (Psql-Lines $check660 '')) }

# the stress queries: the join 660's private_report_claims_withheld_of runs (its text, one subject), and the own-sentence check
function Plan-Q([string]$sub) {
  return "EXPLAIN (ANALYZE, BUFFERS) SELECT DISTINCT pc.claim_id, a.row_data ->> 'text' FROM public.research_private_reports p JOIN public.research_private_report_claims pc ON pc.report_id = p.id JOIN public.private_report_claims_archive a ON a.action = 'x' AND a.restored_at IS NULL AND a.ref = pc.claim_id::text WHERE p.owner_sub = '$sub' AND public.private_report_claim_subject_ok('$sub')"
}
function Time-Q([string]$sub, [int]$n, [string]$fn = 'private_report_claims_own_text_shows') {
  # ms per call of the own-sentence check (a body that carries no claim: every withheld text of the subject is normalised and compared)
  $q = "WITH t AS MATERIALIZED (SELECT clock_timestamp() AS t0), w AS MATERIALIZED (SELECT t0, count(*) FILTER (WHERE public.$fn('$sub', 'a title ' || g, 'A note body without any private sentence ' || g || '. ' || repeat('Filler. ', 20))) AS c FROM t, generate_series(1, $n) g GROUP BY t0) SELECT round(extract(epoch FROM clock_timestamp() - t0) * 1000 / $n, 2) FROM w"
  return (Q $q)
}
function Exec-Ms([string]$plan) { $m = [regex]::Match($plan, 'Execution Time: ([0-9.]+) ms'); if ($m.Success) { return [double]$m.Groups[1].Value } else { return -1 } }
function Split-Q([string]$sub) {
  # (a) the withheld_of join (EXPLAIN ANALYZE execution time) and (b) normalising the texts it returns twice, as own_text_shows does
  $a = Exec-Ms (Q (Plan-Q $sub))
  $b = Exec-Ms (Q "EXPLAIN (ANALYZE) SELECT sum(length(public.private_report_claim_norm(w.text))) FROM public.private_report_claims_withheld_of('$sub') w, generate_series(1, 2) k")
  return "withheld_of join $a ms; (withheld_of + normalising its texts twice) $b ms"
}
function Median([double[]]$v) { $s = @($v | Sort-Object); return $s[[int][Math]::Floor($s.Count / 2)] }
# a digest of many own-sentence answers and the withheld_of rows for every stress owner (the equivalence over the stress data)
function Answers-Q([string[]]$subs) {
  $vals = ($subs | ForEach-Object { "('$_')" }) -join ','
  $txt = "SELECT row_number() OVER (ORDER BY a.ref) AS k, a.row_data ->> 'text' AS txt FROM public.private_report_claims_archive a WHERE a.action = 'x' AND a.restored_at IS NULL AND a.row_data ->> 'text' LIKE 'The idxlab withheld%' AND (hashtext(a.ref) % 97) = 0"
  return "SELECT (SELECT md5(string_agg(s.sub || ':' || t.k || ':' || public.private_report_claims_own_text_shows(s.sub, '', t.txt)::text, ',' ORDER BY s.sub, t.k)) FROM (VALUES $vals) s(sub), ($txt) t) || ' ' || (SELECT md5(string_agg(s.sub || ':' || w.claim_id || ':' || w.text, ',' ORDER BY s.sub, w.claim_id)) FROM (VALUES $vals) s(sub), LATERAL public.private_report_claims_withheld_of(s.sub) w)"
}

try {
  Write-Host "== rw-withheld-archive-idx lab  owner=$Id  net=$net  evidence=$Evidence"
  # ---------------------------------------------------------------- [1] the base chain (no 668)
  Write-Host '[1] the initdb chain from docker-compose.yml WITHOUT slot 668 (the base)'
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  $names = @($chain | ForEach-Object { $_[1] } | Sort-Object)
  $n669 = @($names | Where-Object { $_ -like '669-*' })
  Check ($n669.Count -eq 1 -and $n669[0] -eq '669-init-private-report-claims-withheld-cost.sql' -and [array]::IndexOf($names, $n669[0]) -gt [array]::IndexOf($names, '660-init-private-report-claims-withheld.sql')) 'docker-compose.yml mounts the cost slot once, as 669-init-private-report-claims-withheld-cost.sql, after 660'
  $n668 = @($names | Where-Object { $_ -like '668-*' })
  Check ($n668.Count -eq 1 -and $n668[0] -eq '668-init-private-report-claims-withheld-idx.sql') 'docker-compose.yml mounts the slot once, as 668-init-private-report-claims-withheld-idx.sql'
  $i660 = [array]::IndexOf($names, '660-init-private-report-claims-withheld.sql'); $i668 = [array]::IndexOf($names, $n668[0])
  Check ($i660 -ge 0 -and $i668 -gt $i660) 'the slot sorts after 660'
  $dup = @($names | Group-Object | Where-Object { $_.Count -gt 1 })
  Check ($dup.Count -eq 0) 'no two mounts share a name (no slot-number clash)'
  foreach ($m in $chain) { if ($m[1] -notlike '668-*' -and $m[1] -notlike '669-*') { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) } }
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $script:made.net = $true
  $logs = Start-Chain $db @('--network', $net, '--network-alias', 'openbrain-db')
  Check ($logs -match 'PostgreSQL init process complete') 'the database ran the base chain'
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE ob_app_memory LOGIN PASSWORD '$pw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role"
  $base3 = Checks3; Save 'checks3-base-fresh.log' $base3
  Check ($base3 -match 'check: OK' -and $base3 -match 'scope: OK' -and $base3 -match 'withheld: OK') 'base chain: the 570, 575 and 660 checks say OK'
  $c = Psql-Lines $check668 'check668-red.log'
  Check ($c -match 'withheld-idx: FAIL' -and $c -match 'index present=false') 'RED: the 668 check FAILS on the base (index absent)'
  $r = Psql-File $init668 '668 on a fresh base'
  Check ($r.rc -eq 0 -and $r.msg -match '0 live withheld row') '668 applies on the fresh base (exit 0)'
  Check ((Psql-Lines $check668 'check668-fresh.log') -match 'withheld-idx: OK') 'GREEN: the 668 check says OK'
  $r = Psql-File $rev668 '668 revert (fresh)'
  Check ($r.rc -eq 0 -and (Q $nIdxQ) -eq '0') '668 reverts on the fresh base: the index is gone'

  # ---------------------------------------------------------------- [2] equivalence on the 660 plant and probe
  Write-Host '[2] equivalence: the 660 plant and probe, without and with the index'
  $r = Psql-File $rev660 'revert 660'; $r = Psql-File $rev575 'revert 575'; $r = Psql-File $rev570 'revert 570'
  $pl = Psql-Lines (Join-Path $ct 'prc-withheld-plant.sql') 'plant.log'
  Check ($pl -match 'planted=14 links=5 claims=4') 'the plant landed'
  $null = Psql-File $init570 '570'; $null = Psql-File $init575 '575'; $null = Psql-File $init660 '660'
  $p0 = Probe 'probe-without-index.txt'; $c0 = Checks3; $h0 = Q $hashQ
  Check ($p0.Count -ge 20 -and $p0['sn_a_s'] -eq 'refused' -and $p0['sn_c_s'] -eq 'saves' -and $p0['claim_s'] -eq 'withheld') "no index: the probe answers ($($p0.Count) keys; A refused, C saves, s withheld)"
  Check ($c0 -match 'check: OK' -and $c0 -match 'scope: OK' -and $c0 -match 'withheld: OK') 'no index: the 570, 575 and 660 checks say OK'
  $r = Psql-File $init668 '668'
  Check ($r.rc -eq 0) "668 applies (exit $($r.rc))"
  $p1 = Probe 'probe-with-index.txt'; $c1 = Checks3; $h1 = Q $hashQ
  $diff = Same-Probe $p0 $p1
  Check ($diff.Count -eq 0) "EQUIVALENCE: the probe's $($p1.Count) answers are identical with the index$(if ($diff.Count) { ': ' + ($diff -join ',') })"
  Check ($c0 -eq $c1) 'EQUIVALENCE: the 570, 575 and 660 checks print the same lines with the index'
  Check ($h0 -eq $h1) 'EQUIVALENCE: every table hash and every 570-family function (body and ACL) is identical with the index'
  Check ((Psql-Lines $check668 'check668-green.log') -match 'withheld-idx: OK') 'the 668 check says OK'
  $o1 = Q $idxQ
  $r = Psql-File $init668 '668 again'
  Check ($r.rc -eq 0 -and (Q $idxQ) -eq $o1 -and (Q $nIdxQ) -eq '1' -and (Q $hashQ) -eq $h1) "668 again: one index, the same oid ($o1), nothing moved"
  $null = Psql-File $init570 '570 re-run'; $null = Psql-File $init575 '575 re-run'; $null = Psql-File $init660 '660 re-run'
  $r = Psql-File $init668 '668 after a 570/575/660 re-run'
  Check ($r.rc -eq 0 -and (Q $nIdxQ) -eq '1' -and (Q $hashQ) -eq $h1) '668 after a 570 / 575 / 660 re-run: one index, no error, tables hash equal'
  # a different definition under the same name is detected, then replaced
  $null = Q "DROP INDEX public.$IDX"; $null = Q "CREATE INDEX $IDX ON public.private_report_claims_archive (ref)"
  Check ((Psql-Lines $check668 '') -match 'withheld-idx: FAIL' -and (Psql-Lines $check668 '') -match 'definition is btree \(ref\) WHERE action = ''x'' AND restored_at IS NULL=false') 'MUTATION: an index of that name without the predicate: the check FAILS'
  $r = Psql-File $init668 '668 over a wrong definition'
  Check ($r.rc -eq 0 -and (Psql-Lines $check668 '') -match 'withheld-idx: OK' -and (Q $nIdxQ) -eq '1') 'a re-run replaces it with the real one: the check says OK'
  # an INVALID index (an aborted concurrent build) is detected, then rebuilt
  $null = Q "UPDATE pg_index SET indisvalid = false WHERE indexrelid = to_regclass('public.$IDX')"
  $iv = Psql-Lines $check668 ''
  Check ($iv -match 'withheld-idx: FAIL' -and $iv -match 'valid and ready=false') 'MUTATION: an INVALID index: the check FAILS and says re-run the slot'
  $r = Psql-File $init668 '668 over an invalid index'
  Check ($r.rc -eq 0 -and (Psql-Lines $check668 '') -match 'withheld-idx: OK' -and (Q $idxQ) -match 'valid=true') 'a re-run drops the invalid index and builds a valid one: the check says OK'
  Check ((Q $hashQ) -eq $h1) 'the repairs moved no row and no function'
  # revert
  $r = Psql-File $rev668 '668 revert'
  $p2 = Probe 'probe-reverted.txt'; $c2 = Checks3
  Check ($r.rc -eq 0 -and (Q $nIdxQ) -eq '0' -and (Q $hashQ) -eq $h1) 'REVERT: the index is gone, no row and no function moved'
  Check ((Same-Probe $p0 $p2).Count -eq 0 -and $c0 -eq $c2) 'REVERT: the probe and the 570 / 575 / 660 checks are unchanged'
  Check ((Psql-Lines $check668 '') -match 'withheld-idx: FAIL') 'REVERT: the 668 check reports the index missing'
  $r = Psql-File $rev668 '668 revert again'
  Check ($r.rc -eq 0) 'a second revert is a no-op (exit 0)'

  # ---------------------------------------------------------------- [3] cost at the worst case
  Write-Host "[3] cost: $OwnerClaims withheld claims per owner (5 owners), $Background background withheld, archive padded to $ArchiveRows"
  $own = 0..4 | ForEach-Object { "idxlab-own-$rr-$_" }
  $bulk = @"
SET session_replication_role = replica;
-- 5 owners; claim g is held by owners g%5 and (g+1)%5 (two owners: 570 withholds it), 50 reports per owner each linking its share
WITH o AS (SELECT g, gen_random_uuid() AS cid, 'idxlab-own-$rr-' || (g % 5) AS a, 'idxlab-own-$rr-' || ((g + 1) % 5) AS b, (g / 5) % 50 AS j FROM generate_series(1, $($OwnerClaims * 5 / 2)) g),
rp AS (INSERT INTO public.research_private_reports (research_key, owner_sub, title, content)
       SELECT 'rk-idx-' || i || '-' || j, 'idxlab-own-$rr-' || i, 't', 'c' FROM generate_series(0, 4) i, generate_series(0, 49) j RETURNING id, research_key),
l AS (INSERT INTO public.research_private_report_claims (report_id, claim_id)
      SELECT rp.id, o.cid FROM o JOIN rp ON rp.research_key = 'rk-idx-' || (o.g % 5) || '-' || o.j
      UNION ALL SELECT rp.id, o.cid FROM o JOIN rp ON rp.research_key = 'rk-idx-' || ((o.g + 1) % 5) || '-' || o.j RETURNING 1)
INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
SELECT gen_random_uuid(), 'public.claims', 'x', o.cid::text, jsonb_build_object('id', o.cid, 'text', 'The idxlab withheld finding number ' || o.g || ' appeared in two private reports alike, about topic ' || (o.g % 41) || ' and its sources.') FROM o, (SELECT count(*) FROM l) z;
-- background: other owners, one report each
WITH o AS (SELECT g, gen_random_uuid() AS cid, 'idxlab-bg-$rr-' || (g % 300) AS a FROM generate_series(1, $Background) g),
r AS (INSERT INTO public.research_private_reports (research_key, owner_sub, title, content) SELECT 'rk-idxbg-' || g, a, 't', 'c' FROM o RETURNING id, research_key),
l AS (INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT r.id, o.cid FROM o JOIN r ON r.research_key = 'rk-idxbg-' || o.g RETURNING 1)
INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data)
SELECT gen_random_uuid(), 'public.claims', 'x', o.cid::text, jsonb_build_object('id', o.cid, 'text', 'The idxlab background withheld finding ' || o.g || ' appeared in private reports.') FROM o, (SELECT count(*) FROM l) z;
-- padding: other archive rows (edges, moved claims, wiki pages) and restored withheld rows, up to the archive size
INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data, restored_at)
SELECT gen_random_uuid(), 'public.claim_sources', (ARRAY['e','k','w','m'])[1 + g % 4], gen_random_uuid()::text, jsonb_build_object('pad', g, 'text', 'padding row ' || g), CASE WHEN g % 7 = 0 THEN now() END
  FROM generate_series(1, greatest(0, $ArchiveRows - (SELECT count(*) FROM public.private_report_claims_archive))) g;
SET session_replication_role = origin;
ANALYZE;
SELECT 'stress archive=' || (SELECT count(*) FROM public.private_report_claims_archive) || ' withheld=' || (SELECT count(*) FROM public.private_report_claims_archive WHERE action = 'x' AND restored_at IS NULL AND row_data ->> 'text' LIKE 'The idxlab%') || ' reports=' || (SELECT count(*) FROM public.research_private_reports) || ' links=' || (SELECT count(*) FROM public.research_private_report_claims);
"@
  $r = Psql-File '' 'stress seed' $bulk
  $sz = (($r.out -split "`n") | Where-Object { $_ -like 'stress *' }) -join ''
  Save 'stress-size.txt' $sz
  Check ($r.rc -eq 0 -and $sz -match 'archive=\d+') "the stress state: $sz"
  $partyN = Q "SELECT count(*) FROM public.private_report_claims_withheld_of('$($own[0])')"
  Save 'party-count.txt' "owner 0 party to $partyN withheld claims"
  Check ([int]$partyN -ge $OwnerClaims) "the heavy subject is party to $partyN withheld claims (>= $OwnerClaims)"
  $subjects = @($own) + @("idxlab-bg-$rr-0", "idxlab-stranger-$rr")

  # BEFORE (no index)
  Check ((Q $nIdxQ) -eq '0') 'BEFORE: no 668 index'
  $planB = Q (Plan-Q $own[0]); Save 'explain-before.txt' $planB
  Check ($planB -match 'Seq Scan on private_report_claims_archive|idx_private_report_claims_archive_batch|Parallel Seq Scan') 'BEFORE (plan): the archive is read by a Seq Scan (or the batch index), no index on ref'
  $null = Time-Q $own[0] 2
  $tB = @(1..3 | ForEach-Object { [double](Time-Q $own[0] $Calls) }); $tBs = @(1..3 | ForEach-Object { [double](Time-Q $subjects[5] $Calls) })
  Save 'timing-before.txt' "heavy subject (party to $partyN), own_text_shows ms per call, 3 runs of $Calls : $($tB -join ' ')`nbackground owner (party to ~30), ms per call: $($tBs -join ' ')"
  Write-Host "    BEFORE: heavy subject $($tB -join ' ') ms/call; background owner $($tBs -join ' ') ms/call"
  $spB = Split-Q $own[0]; Write-Host "    BEFORE split: $spB"
  $aB = Q (Answers-Q $subjects); Save 'answers-before.txt' $aB
  $hB = Q $hashQ

  # AFTER (668): the build with a concurrent writer is [4]; here a plain apply, then the same measures
  $r = Psql-File $init668 '668 at stress size'
  Check ($r.rc -eq 0) "668 builds at the stress size in $($r.ms) ms wall (docker exec included): $($r.msg)"
  $null = Q 'ANALYZE public.private_report_claims_archive'
  $planA = Q (Plan-Q $own[0]); Save 'explain-after.txt' $planA
  Check ($planA -match $IDX) 'AFTER (plan): the join uses idx_private_report_claims_archive_withheld'
  Check ($planA -notmatch 'Seq Scan on private_report_claims_archive') 'AFTER (plan): no Seq Scan on the archive'
  $tA = @(1..3 | ForEach-Object { [double](Time-Q $own[0] $Calls) }); $tAs = @(1..3 | ForEach-Object { [double](Time-Q $subjects[5] $Calls) })
  Save 'timing-after.txt' "heavy subject (party to $partyN), own_text_shows ms per call, 3 runs of $Calls : $($tA -join ' ')`nbackground owner (party to ~30), ms per call: $($tAs -join ' ')"
  Write-Host "    AFTER:  heavy subject $($tA -join ' ') ms/call; background owner $($tAs -join ' ') ms/call"
  $spA = Split-Q $own[0]; Write-Host "    AFTER split: $spA"; Save 'timing-split.txt' "before: $spB`nafter:  $spA"
  $mB = Median $tB; $mA = Median $tA
  # the index serves the JOIN; the heavy subject's remaining cost is normalising its own withheld texts (a function body, out of scope), so the heavy total is asserted not to REGRESS (run-to-run noise allowed), the join and the stranger case to improve
  $jB = Exec-Ms $planB; $jA = Exec-Ms $planA; $sB = Median $tBs; $sA = Median $tAs
  Check ($mA -le ($mB * 1.3)) "the heavy subject's own-sentence check does not regress: median $mB ms before, $mA ms after (the join is a small part of it; normalising the texts is the rest)"
  Check ($jA -ge 0 -and $jA -lt ($jB / 2)) "the withheld_of join: $jB ms before, $jA ms after ($([math]::Round($jB / [math]::Max($jA, 0.01), 1))x)"
  Check ($sA -lt ($sB / 1.5)) "a background owner party to ~30 withheld claims (own-sentence check): median $sB ms before, $sA ms after ($([math]::Round($sB / [math]::Max($sA, 0.01), 1))x)"
  $aA = Q (Answers-Q $subjects)
  Check ($aA -eq $aB -and $aA -match '^[0-9a-f]{32} [0-9a-f]{32}$') 'EQUIVALENCE at stress size: every own-sentence answer and every withheld_of row set is identical (digest)'
  Check ((Q $hashQ) -eq $hB) 'EQUIVALENCE at stress size: no row or function moved'
  Check ((Checks3) -match 'check: OK' ) 'the 570 / 575 / 660 checks still say OK at stress size'

  # ---------------------------------------------------------------- [4] build safety under a concurrent writer
  Write-Host '[4] build safety: archive inserts while the index builds'
  $null = Psql-File $rev668 '668 revert for [4]'
  $ins = "INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data) VALUES (gen_random_uuid(), 'public.claims', 'x', gen_random_uuid()::text, '{""text"": ""idx concurrent writer row""}');"
  $wsql = "\timing on`n" + ((1..400 | ForEach-Object { "$ins`nSELECT pg_sleep(0.01);" }) -join "`n") + "`n"
  [System.IO.File]::WriteAllText((Join-Path $scratch 'writer.sql'), $wsql, $utf8)
  $null = Dk cp (Join-Path $scratch 'writer.sql') "${db}:/tmp/writer.sql"
  function Run-Writer { $o = Dk exec $db psql -U postgres -d openbrain -X -A -t -q -f /tmp/writer.sql; return (($o -split "`n") | Where-Object { $_ -match '^Time: ([0-9.]+) ms' } | ForEach-Object { [double]([regex]::Match($_, '([0-9.]+) ms').Groups[1].Value) }) }
  $ctl = @(Run-Writer)
  $ctlMax = ($ctl | Measure-Object -Maximum).Maximum
  # the build in a second process, started first; the writer runs alongside
  $psi = New-Object System.Diagnostics.ProcessStartInfo; $psi.FileName = 'docker'
  $psi.Arguments = "exec $db psql -U postgres -d openbrain -X -A -t -q -v ON_ERROR_STOP=1 -c ""CREATE INDEX CONCURRENTLY $IDX ON public.private_report_claims_archive (ref) WHERE action = 'x' AND restored_at IS NULL"""
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $bp = [System.Diagnostics.Process]::Start($psi)
  $bo = $bp.StandardOutput.ReadToEndAsync(); $be = $bp.StandardError.ReadToEndAsync()
  $during = @(Run-Writer)
  $null = $bp.WaitForExit(600000); $sw.Stop()
  $duringMax = ($during | Measure-Object -Maximum).Maximum
  Save 'concurrent-writer.txt' "control (no build): $($ctl.Count) inserts, max $ctlMax ms, median $(Median $ctl) ms`nwith the concurrent build: $($during.Count) inserts, max $duringMax ms, median $(Median $during) ms; build exit $($bp.ExitCode)"
  Write-Host "    writer control max $ctlMax ms; with the build max $duringMax ms (build exit $($bp.ExitCode))"
  Check ($bp.ExitCode -eq 0 -and $ctl.Count -eq 800 -and $during.Count -eq 800) 'the concurrent build exits 0; all 800 + 800 writer statements (400 inserts and 400 sleeps each) completed (none blocked out)'
  Check ($duringMax -lt 1000 -and $duringMax -lt ($ctlMax + 500)) "no insert was held by the build: longest $duringMax ms with it, $ctlMax ms without (a plain CREATE INDEX would block them for the build's whole duration)"
  Check ((Q $idxQ) -match 'valid=true') 'the index built concurrently is valid'
  $null = Q "DELETE FROM public.private_report_claims_archive WHERE row_data ->> 'text' = 'idx concurrent writer row'"
  Check ((Psql-Lines $check668 '') -match 'withheld-idx: OK') 'the 668 check says OK'

  # ---------------------------------------------------------------- [5] slot 667 on top
  Write-Host '[5] slot 667 (the derived-question guard)'
  if (-not $DerivedGuardInit) { Write-Host '    (skipped: no -DerivedGuardInit)' } elseif (-not (Test-Path $DerivedGuardInit)) { Fail "-DerivedGuardInit $DerivedGuardInit not found" } else {
    $fnHash = "SELECT coalesce((SELECT md5(prosrc) FROM pg_proc WHERE proname = 'trg_private_report_claims_derived_guard' AND pronamespace = 'public'::regnamespace), 'none')"
    $r = Psql-File $rev668 '668 revert for [5]'
    $r = Psql-File $DerivedGuardInit '667'
    Check ($r.rc -eq 0) "667 applies without 668 (exit $($r.rc))"
    $f0 = Q $fnHash
    $r = Psql-File $init668 '668 over 667'
    $f1 = Q $fnHash
    Check ($r.rc -eq 0 -and $f0 -eq $f1 -and $f0 -ne 'none') "667's guard function body is byte-identical with and without 668 ($f0)"
    $c667 = Join-Path $dockerDir 'check-private-report-claims-derived-guard.sql'
    $d = Join-Path (Split-Path -Parent $DerivedGuardInit) 'check-private-report-claims-derived-guard.sql'
    if (Test-Path $d) { $o = Psql-Lines $d 'check667.log'; Check ($o -match 'OK') "667's own check says OK with 668 present" }
    $tD = [double](Time-Q $own[0] $Calls)
    Save 'timing-with-667.txt' "own_text_shows (the call 667's guard makes) with 667 and 668: $tD ms per call"
    Write-Host "    with 667 + 668: heavy subject $tD ms/call"
  }

  # ---------------------------------------------------------------- [6] slot 669 on the stress state
  Write-Host '[6] slot 669: the cost change to own_text_shows'
  $null = Psql-File $init668 '668 for [6]'
  $t570 = ReadLf (Join-Path $dockerDir 'init-private-report-claims.sql')
  $s = $t570.IndexOf('CREATE OR REPLACE FUNCTION public.private_report_claims_own_text_shows(')
  $e = $t570.IndexOf("`n`$`$;", $s)
  $fn570 = $t570.Substring($s, $e + 4 - $s).Replace('private_report_claims_own_text_shows(', 'lab_own_570(')
  $r = Psql-File '' 'lab_own_570' $fn570
  Check ($r.rc -eq 0) 'the 570 reference (store-only own_text_shows) is installed as lab_own_570'
  $hP = Q $hashQ2; $src660 = Q $srcQ; $hFull = Q $hashQ
  $r = Psql-File $init669 '669 at stress size'
  Check ($r.rc -eq 0 -and $r.msg -match 'own_text_shows replaced') "669 applies (exit $($r.rc), $($r.ms) ms wall)"
  Check ((Q $hashQ2) -eq $hP) '669 moved no row and no function but own_text_shows (every table, the archive and every other private_report_claim* function byte-identical)'
  Check ((Q $srcQ) -ne $src660 -and ((Q $srcQ) -split '\|')[1] -eq ($src660 -split '\|')[1] -and ((Q $srcQ) -split '\|')[2] -eq ($src660 -split '\|')[2]) 'own_text_shows: the source changed, the ACL and SECURITY DEFINER did not'
  $aC = Q (Answers-Q $subjects); Save 'answers-669.txt' $aC
  Check ($aC -eq $aB) 'EQUIVALENCE at stress size: the digest of every own-sentence answer and every withheld_of row set is identical to the one before 668 and 669'
  $null = Q 'ANALYZE'
  $tC = @(1..3 | ForEach-Object { [double](Time-Q $own[0] $Calls) }); $tCs = @(1..3 | ForEach-Object { [double](Time-Q $subjects[6] $Calls) })
  $tP = @(1..3 | ForEach-Object { [double](Time-Q $subjects[5] $Calls) })   # a background owner, party to ~30 withheld claims
  $t570h = @(1..3 | ForEach-Object { [double](Time-Q $own[0] $Calls 'lab_own_570') })
  $t570p = @(1..3 | ForEach-Object { [double](Time-Q $subjects[5] $Calls 'lab_own_570') })
  Save 'timing-669.txt' "heavy subject (party to $partyN): 669 $($tC -join ' ') ms/call; 570 store-only $($t570h -join ' '); 660 before everything $($tB -join ' '); 660 + 668 $($tA -join ' ')`nbackground owner (party to ~30): 669 $($tP -join ' '); 570 store-only $($t570p -join ' ')`nstranger: 669 $($tCs -join ' ')"
  Write-Host "    heavy: 669 $($tC -join ' ') | 570 $($t570h -join ' ') | 660 $($tB -join ' ')"
  Write-Host "    party: 669 $($tP -join ' ') | 570 $($t570p -join ' ')"
  $mC = Median $tC; $m570 = Median $t570h; $mP = Median $tP; $mP570 = Median $t570p
  $bound = [Math]::Max(2 * $m570, $m570 + 5); $boundP = [Math]::Max(2 * $mP570, $mP570 + 5)
  Check ($mC -le $bound -or $mC -le ($mB / 20)) "COST, heavy case (party to $partyN): 669 median $mC ms; bound max(2 x 570's $m570, 570's + 5) = $bound ms, or 660's $mB / 20 = $([math]::Round($mB / 20, 2)) ms; measured $([math]::Round($mB / [math]::Max($mC, 0.01), 1))x lower than 660's"
  Check ($mP -le $boundP) "COST, party case (a background owner): 669 median $mP ms; bound $boundP ms (570's store-only $mP570 ms)"
  $c3 = Checks3; $c9 = Psql-Lines $check669 'check669.log'
  Check ($c3 -match 'check: OK' -and $c3 -match 'scope: OK' -and $c3 -match 'withheld: OK') 'the 570, 575 and 660 checks say OK with 669 applied'
  Check ($c9 -match 'withheld-cost: OK') '669''s check says OK'
  Check ((Psql-Lines $check668 '') -match 'withheld-idx: OK') '668''s check says OK'
  if ($DerivedGuardInit -and (Test-Path $DerivedGuardInit)) {
    $dp = Join-Path (Split-Path -Parent (Split-Path -Parent $DerivedGuardInit)) 'docker\workbench\contract-test\prc-derived-guard-unit.sql'
    if (-not (Test-Path $dp)) { $dp = Join-Path (Split-Path -Parent $DerivedGuardInit) 'workbench\contract-test\prc-derived-guard-unit.sql' }
    if (Test-Path $dp) {
      function Derived-Probe([string]$tag) {
        $r = Psql-File $dp "667 probe $tag"
        $h = @{}; foreach ($l in ($r.out -split "`n")) { if ($l -match '^([a-z0-9_]+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
        Save "probe667-$tag.txt" $r.out
        return $h
      }
      $d1 = Derived-Probe 'with-669'
      $null = Psql-File $rev669 '669 revert for the 667 probe'
      $d0 = Derived-Probe 'without-669'
      $null = Psql-File $init669 '669 again after the 667 probe'
      $dd = @(($d0.Keys + $d1.Keys) | Sort-Object -Unique | Where-Object { "$($d0[$_])" -ne "$($d1[$_])" })
      Check ($d0.Count -ge 60 -and $dd.Count -eq 0) "667's probe file: $($d1.Count) probes, the identical RED/GREEN set with and without 669$(if ($dd.Count) { ': ' + ($dd -join ',') })"
    } else { Fail "667's probe file prc-derived-guard-unit.sql not found beside -DerivedGuardInit" }
  } else { Write-Host '    (667 probe: skipped, no -DerivedGuardInit)' }
  # revert
  $r = Psql-File $rev669 '669 revert'
  Check ($r.rc -eq 0 -and (Q $srcQ) -eq $src660 -and (Q $hashQ) -eq $hFull) '669''s revert: 660''s function back byte for byte (source, ACL, definer, config, comment); no table or function moved'
  Check ((Checks3) -match 'withheld: OK' -and (Psql-Lines $check669 '') -match 'withheld-cost: FAIL') 'after the revert 660''s check says OK and 669''s check FAILS'
  $r = Psql-File $rev669 '669 revert again'
  Check ($r.rc -eq 0 -and (Q $srcQ) -eq $src660) 'a second revert is a no-op'
  $r = Psql-File $init669 '669 once more'
  Check ($r.rc -eq 0 -and (Psql-Lines $check669 '') -match 'withheld-cost: OK') '669 applies again, its check says OK'
  $r = Psql-File $init660 '660 re-run'
  Check ((Psql-Lines $check669 '') -match 'withheld-cost: FAIL') 'a 660 re-run puts 660''s function back: 669''s check FAILS (re-run 669)'
  $r = Psql-File $init669 '669 after the 660 re-run'
  Check ((Psql-Lines $check669 '') -match 'withheld-cost: OK') '669 again: OK'
} catch {
  Fail "aborted: $($_.Exception.Message)"
} finally {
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

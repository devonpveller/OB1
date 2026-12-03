# run-private-report-claims-withheld-list-unit.ps1 - slot 665 (init-private-report-claims-withheld-list.sql, research-workbench
# rw-claims-list-withheld) at UNIT level: the function, its revert and its check script on a STUB schema - the tables 570's
# claim list reads, 570's / 575's functions copied VERBATIM from their files, and slot 660 applied from its file - in ONE
# throw-away postgres container on --network none (no network, no port, no volume, no build, no compose, labelled with the
# owner). No plane, no lease. The chain-level lab (the real initdb chain) is run-private-report-claims-withheld-list-lab.ps1.
#
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-private-report-claims-withheld-list-unit.ps1 [-Id wt-rw-claims-list-withheld] [-Evidence <empty dir>]
#
#   [0] the stub; 665 without 660 is refused, nothing changed; 660 applied
#   [1] RED: 570's claim list (store only): A's and B's lists lack the withheld two-owner sentence s
#   [2] GREEN: 665 (relation locks recorded: none exclusive): A's list of A's idea and B's list of B's idea include s;
#       C sees none; an owner asking for another user's idea sees none; another idea's withheld claim (s2) shows only on its
#       own idea; no-owner / unlinked / restored claims list for nobody; the withheld row has the same fields as a
#       one-owner row and the archived claim's confidence (no marker); ACL, SECURITY DEFINER and search_path are 570's;
#       no row moved; the check script says OK; 665 again: the same function
#   [3] MUTATIONS (scratch copies of the init, each then the real init put back): M1 no idea filter; M2a no owner filter on
#       the idea's reports; M2b every withheld claim (no owner filter at all); M3 a fixed confidence (-1) that marks withheld
#       rows; M3b a NULL confidence
#   [4] revert: 570's of_idea text for text (prosrc, ACL, definer, config), the probe is [1]'s again, the check FAILS; the
#       revert again: the same; a 570 re-run makes the check FAIL with "re-run 665"
#   [5] 570 reverted first: 665's revert still exits 0 and leaves no of_idea behind
# Exit 0 = every check passed. States only - never a claim's text.
param(
  [string]$Id = 'wt-rw-claims-list-withheld',
  [string]$Evidence = '',
  [string]$PgImage = 'postgres:16'
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
$ct = $PSScriptRoot
$dockerDir = Split-Path -Parent (Split-Path -Parent $ct)
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$db = "prcwl-unit-$rand"
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$db-evidence" }
if ((Test-Path $Evidence) -and @(Get-ChildItem -Force $Evidence).Count) { Write-Host "REFUSED: -Evidence $Evidence is not empty"; exit 2 }
New-Item -ItemType Directory -Force $Evidence | Out-Null
$scratch = Join-Path $env:TEMP "$db-scratch"
New-Item -ItemType Directory -Force $scratch | Out-Null
$script:fail = 0
$script:log = @()
$utf8 = New-Object System.Text.UTF8Encoding $false
function Pass([string]$m) { Write-Host "  PASS  $m"; $script:log += "PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:log += "FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $Evidence $name), $text, $utf8) }
function ReadLf([string]$p) { return ([System.IO.File]::ReadAllText($p, $utf8)) -replace "`r`n", "`n" }

# every docker call: only this run's container, never a network, a port, a volume, compose or a build
function Dk {
  $a = [string[]]$args
  $all = $a -join ' '
  if ($a[0] -in @('compose', 'build', 'network', 'volume', 'pull')) { throw "unit shim refused: docker $($a[0])" }
  if ($a[0] -eq 'run' -and $all -match '(^|\s)(-p|-P|--publish|--publish-all|-v|--volume|--mount)(\s|=|$)') { throw 'unit shim refused: a port or a mount' }
  if ($a[0] -eq 'run' -and $all -notmatch '--network none') { throw 'unit shim refused: a container not on --network none' }
  if ($a[0] -in @('exec', 'cp', 'rm', 'logs') -and $all -notmatch [regex]::Escape($db)) { throw 'unit shim refused: not this run''s container' }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'docker'
  $psi.Arguments = ($a | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false
  $p = [System.Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit(300000)) { try { $p.Kill() } catch { }; $script:rc = 124; return 'TIMEOUT' }
  $p.WaitForExit(); $script:rc = $p.ExitCode
  return (($out.Result + $err.Result) -replace "`r", '').TrimEnd()
}
function Q([string]$q) { return ((Dk exec $db psql -U postgres -d unit -X -A -t -q -c $q) | Out-String).Trim() }
function Psql-Text([string]$sql, [string]$tag) {
  $f = Join-Path $scratch "$tag.sql"
  [System.IO.File]::WriteAllText($f, $sql, $utf8)
  $null = Dk cp $f "${db}:/tmp/u.sql"
  $o = Dk exec $db psql -U postgres -d unit -X -A -t -q -v ON_ERROR_STOP=1 -f /tmp/u.sql
  $rc = $script:rc
  Save "$tag.out" $o
  return @{ rc = $rc; out = $o }
}
function Probe([string]$tag) {
  $r = Psql-Text (ReadLf (Join-Path $ct 'prc-withheld-list-unit.sql')) "probe-$tag"
  $h = @{}
  foreach ($l in ($r.out -split "`n")) { if ($l -match '^([a-z0-9_]+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
  return $h
}
function Check-Probe([hashtable]$got, [hashtable]$want, [string]$phase) {
  $bad = @()
  foreach ($k in ($want.Keys | Sort-Object)) { if ("$($got[$k])" -ne "$($want[$k])") { $bad += "$k=$($got[$k]) (want $($want[$k]))" } }
  Check ($bad.Count -eq 0) "${phase}: $($want.Count) probes as expected$(if ($bad.Count) { ': ' + ($bad -join '; ') })"
  return $bad
}
# a CREATE OR REPLACE FUNCTION statement of a file, through the "$$;" that closes it
function Get-Fn([string]$text, [string]$name) {
  $s = $text.IndexOf("CREATE OR REPLACE FUNCTION public.$name(")
  if ($s -lt 0) { throw "no function $name" }
  $e = $text.IndexOf("`n`$`$;", $s)
  return $text.Substring($s, $e + 4 - $s)
}

$s570 = ReadLf (Join-Path $dockerDir 'init-private-report-claims.sql')
$s575 = ReadLf (Join-Path $dockerDir 'init-private-report-claims-scope.sql')
$s660 = ReadLf (Join-Path $dockerDir 'init-private-report-claims-withheld.sql')
$init = ReadLf (Join-Path $dockerDir 'init-private-report-claims-withheld-list.sql')
$rev = ReadLf (Join-Path $dockerDir 'revert-private-report-claims-withheld-list.sql')
$chk = ReadLf (Join-Path $dockerDir 'check-private-report-claims-withheld-list.sql')
$of570 = Get-Fn $s570 'private_report_claims_of_idea'

$stub = @"
CREATE ROLE prcw_app NOLOGIN;
CREATE ROLE service_role NOLOGIN; CREATE ROLE ob_app_memory NOLOGIN; CREATE ROLE ob_workbench NOLOGIN;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO prcw_app;
CREATE TABLE public.research_private_reports (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_sub TEXT, idea_id UUID);
CREATE TABLE public.research_private_report_claims (report_id UUID NOT NULL, claim_id UUID NOT NULL, PRIMARY KEY (report_id, claim_id));
CREATE TABLE public.inlet_private_claims (id UUID PRIMARY KEY, text TEXT, inlet_owner_sub TEXT, confidence REAL NOT NULL DEFAULT 0);
CREATE TABLE public.private_report_claims_archive (id BIGSERIAL PRIMARY KEY, batch UUID NOT NULL, tbl TEXT NOT NULL, action TEXT NOT NULL, ref TEXT,
    row_data JSONB NOT NULL, archived_at TIMESTAMPTZ NOT NULL DEFAULT now(), restored_at TIMESTAMPTZ);
CREATE TABLE public.wiki_pages (slug TEXT PRIMARY KEY, page_class TEXT, title TEXT, body TEXT);
CREATE FUNCTION public.wiki_guard_mark_withheld() RETURNS VOID LANGUAGE sql AS 'SELECT NULL::void';
"@
foreach ($n in 'private_report_claim_norm', 'private_report_claim_subject_ok', 'private_report_claims_caller_ok', 'private_report_claims_reader_ok', 'private_report_claims_page_shows', 'private_report_claims_own_text_shows', 'private_report_claims_of_idea') {
  $stub += "`n" + (Get-Fn $s570 $n) + "`n"
}
foreach ($n in 'private_report_claims_person_note', 'trg_private_report_claims_wiki_guard', 'private_report_claims_note_refused') {
  $stub += "`n" + (Get-Fn $s575 $n) + "`n"
}
# 570's own grant rule on what it created: nothing for PUBLIC or the app role; of_idea to its three roles (570's grants)
$stub += "`nDO `$d`$ DECLARE f regprocedure; BEGIN FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, prcw_app', f); END LOOP; END `$d`$;`n"
$stub += "GRANT EXECUTE ON FUNCTION public.private_report_claims_of_idea(UUID, TEXT) TO service_role, ob_app_memory, ob_workbench;`n"
$stub += "`nCREATE TRIGGER trg_private_report_claims_wiki_guard BEFORE INSERT OR UPDATE ON public.wiki_pages FOR EACH ROW EXECUTE FUNCTION public.trg_private_report_claims_wiki_guard();`n"
$fnQ = "SELECT coalesce((SELECT md5(replace(prosrc, chr(13), '')) || '|' || coalesce(proacl::text, '') || '|' || prosecdef || '|' || coalesce(array_to_string(proconfig, ';'), '') || '|' || proowner::regrole::text FROM pg_proc WHERE oid = to_regprocedure('public.private_report_claims_of_idea(uuid,text)')), 'none')"
$hashQ = "SELECT md5(coalesce((SELECT string_agg(to_jsonb(x)::text, '|' ORDER BY x.id) FROM public.private_report_claims_archive x), '')) || md5(coalesce((SELECT string_agg(to_jsonb(x)::text, '|' ORDER BY x.report_id, x.claim_id) FROM public.research_private_report_claims x), '')) || md5(coalesce((SELECT string_agg(to_jsonb(x)::text, '|' ORDER BY x.id) FROM public.inlet_private_claims x), '')) || md5(coalesce((SELECT string_agg(to_jsonb(x)::text, '|' ORDER BY x.id) FROM public.research_private_reports x), ''))"

$green = [ordered]@{
  a_ia_has_s = '1'; a_ia_has_k = '1'; a_ia_total = '2'; a_ia_has_s2 = '0'; a_ia2_has_s2 = '1'; a_ia2_total = '1'
  b_ib_has_s = '1'; b_ib_total = '1'; b_ib_has_s2 = '0'; b_ib2_has_s2 = '1'
  c_ic_total = '0'; c_ia_total = '0'; c_ib_total = '0'; a_ib_total = '0'; b_ia_total = '0'
  a_ia_has_n = '0'; a_ia_has_d = '0'; a_ia_has_r = '0'; operator_ia_total = '0'; blank_ia_total = '0'; null_ia_total = '0'
  sig = 'TABLE(id uuid, text text, confidence real)'; keys_withheld = 'confidence,id,text'; keys_one_owner = 'confidence,id,text'
  conf_s = '0.6'; conf_s_for_b = '0.6'; conf_k = '0.8'; conf_in_unit_range = 'true'; dups = '0'
  acl = 'ob_app_memory,ob_workbench,service_role'; definer = 'true'; config = 'search_path=public, pg_temp'; app_role_has_execute = 'no_execute'
}
# RED (570's store-only list): the withheld sentence is missing from its owners' lists
$red = [ordered]@{}; foreach ($k in $green.Keys) { $red[$k] = $green[$k] }
$red['a_ia_has_s'] = '0'; $red['a_ia_total'] = '1'; $red['a_ia2_has_s2'] = '0'; $red['a_ia2_total'] = '0'
$red['b_ib_has_s'] = '0'; $red['b_ib_total'] = '0'; $red['b_ib2_has_s2'] = '0'
$red['keys_withheld'] = 'none'; $red['conf_s'] = 'none'; $red['conf_s_for_b'] = 'none'

$t0 = Get-Date
try {
  Write-Host "[0] the stub ($PgImage, --network none, container $db)"
  $null = Dk run -d --name $db --network none --label "ai-stack.harness.owner=$Id" -e POSTGRES_PASSWORD=unit -e POSTGRES_DB=unit $PgImage
  if ($script:rc -ne 0) { throw 'the container did not start' }
  $up = $false
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 1000; if ((Q 'SELECT 1') -eq '1') { $up = $true; break } }
  if (-not $up) { throw 'postgres did not come up' }
  Check ((Q 'SHOW server_encoding') -eq 'UTF8') 'the database is UTF8 (the normaliser needs it)'
  $r = Psql-Text $stub 'stub'
  Check ($r.rc -eq 0) "the stub: 570's and 575's functions copied verbatim from their files (exit $($r.rc))"
  if ($r.rc -ne 0) { throw 'stub' }
  $of570Q = Q $fnQ
  $r = Psql-Text $init 'init-without-660'
  Check ($r.rc -ne 0 -and $r.out -match 'slot 570 \(init-private-report-claims.sql\) and slot 660 \(init-private-report-claims-withheld.sql\) must be applied first') "665 without 660 is refused (exit $($r.rc))"
  Check ((Q $fnQ) -eq $of570Q) '... nothing changed (570''s claim list as it was)'
  $r = Psql-Text $s660 'init-660'
  Check ($r.rc -eq 0) "slot 660 applied from its file (exit $($r.rc))"

  Write-Host '[1] RED: 570''s claim list'
  $null = Check-Probe (Probe 'red') $red 'RED (570: the withheld two-owner sentence is missing from A''s and B''s lists)'
  $h0 = Q $hashQ
  $c = Psql-Text $chk 'check-red'
  Check ($c.out -match 'withheld-list: slot 665 in place=false' -and $c.out -match 'withheld-list: FAIL') 'RED: the check script says 665 is not in place and FAILS'

  Write-Host '[2] GREEN: slot 665'
  $initLocks = $init -replace "`nCOMMIT;\s*$", "`nSELECT 'lock ' || c.relname || ' ' || l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE l.pid = pg_backend_pid() AND ns.nspname = 'public' ORDER BY 1;`nCOMMIT;`n"
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $r = Psql-Text $initLocks 'init-665'
  $sw.Stop()
  $locks = @(($r.out -split "`n") | Where-Object { $_ -like 'lock *' })
  Check ($r.rc -eq 0) "665 applies (exit $($r.rc), $($sw.ElapsedMilliseconds) ms)"
  Check ($r.out -match '2 withheld claim\(s\) now listed for an owner \(4 owner-idea-claim triple\(s\)\)') '665''s NOTICE counts: 2 withheld claims, 4 owner-idea-claim triples (s and s2, A and B)'
  Check (@($locks | Where-Object { $_ -match 'AccessExclusiveLock|ExclusiveLock|ShareRowExclusiveLock|RowExclusiveLock' }).Count -eq 0) "665 holds no write or exclusive lock on a public table ($(@($locks).Count) relation lock(s): $(($locks | ForEach-Object { $_ -replace '^lock ', '' }) -join ', '))"
  $g1 = Q $fnQ
  Check ($g1.Split('|')[0] -ne $of570Q.Split('|')[0] -and $g1.Substring($g1.IndexOf('|')) -eq $of570Q.Substring($of570Q.IndexOf('|'))) '665 changed the function body only: ACL, SECURITY DEFINER, search_path and owner are 570''s'
  $null = Check-Probe (Probe 'green') $green 'GREEN (665)'
  Check ((Q $hashQ) -eq $h0) '665 and the reads moved no row (archive, links, store, reports hashed before and after)'
  $c = Psql-Text $chk 'check-green'
  Check ($c.out -match 'withheld-list: OK' -and $c.out -match 'triples=4, owners=2' -and $c.out -match 'not listed for their owner=0' -and $c.out -match 'party to nothing=0' -and $c.out -match "owner's idea=0") 'GREEN: the check script says OK (4 triples, every one listed, none for a stranger or across owners)'
  $r = Psql-Text $init 'init-665-again'
  Check ($r.rc -eq 0 -and (Q $fnQ) -eq $g1) 'idempotent: 665 again gives the same function (source, ACL, definer, config)'
  $null = Check-Probe (Probe 'green-again') $green 'GREEN after the re-run'

  Write-Host '[3] mutations (scratch copies of the init; each followed by the real init)'
  $filt = 'AND p.idea_id = p_idea_id AND p.owner_sub = p_sub)'
  $allx = "(SELECT DISTINCT a2.ref::uuid AS claim_id, a2.row_data ->> 'text' AS text FROM public.private_report_claims_archive a2 WHERE a2.action = 'x' AND a2.restored_at IS NULL) w"
  $conf = 'coalesce(cf.conf, 0)::real'
  $muts = [ordered]@{
    M1  = @{ text = $init.Replace($filt, 'AND p.owner_sub = p_sub)'); what = 'no idea filter: another idea''s withheld claim shows'
             fails = @('a_ia_has_s2', 'a_ia_total', 'a_ia2_total', 'b_ib_has_s2', 'b_ib_total', 'a_ib_total', 'b_ia_total') }
    M2a = @{ text = $init.Replace($filt, 'AND p.idea_id = p_idea_id)'); what = 'no owner filter on the idea''s reports: an owner sees their claim on another owner''s idea'
             fails = @('a_ib_total', 'b_ia_total') }
    M2b = @{ text = $init.Replace($filt, 'AND p.idea_id = p_idea_id)').Replace('public.private_report_claims_withheld_of(p_sub) w', $allx); what = 'no owner filter at all: every withheld claim of the idea'
             fails = @('c_ia_total', 'c_ib_total', 'a_ib_total', 'b_ia_total', 'a_ia_has_n', 'a_ia_total') }
    M3  = @{ text = $init.Replace($conf, $conf + ' * 0::real - 1::real'); what = 'a fixed confidence (-1) that marks the withheld rows'
             fails = @('conf_s', 'conf_s_for_b', 'conf_in_unit_range') }
    M3b = @{ text = $init.Replace($conf, $conf + ' * NULL::real'); what = 'a NULL confidence that marks the withheld rows'
             fails = @('conf_s', 'conf_s_for_b', 'conf_in_unit_range') }
  }
  foreach ($m in $muts.Keys) {
    $t = $muts[$m].text
    if ($t -eq $init) { Fail "${m}: the mutation did not apply to the file text"; continue }
    $r = Psql-Text $t "init-$m"
    if ($r.rc -ne 0) { Fail "${m}: the mutated init did not apply (exit $($r.rc))"; continue }
    $got = Probe $m
    $flipped = @($muts[$m].fails | Where-Object { "$($got[$_])" -ne "$($green[$_])" })
    $others = @($green.Keys | Where-Object { $_ -notin $muts[$m].fails -and "$($got[$_])" -ne "$($green[$_])" })
    Check ($flipped.Count -eq $muts[$m].fails.Count) "${m} ($($muts[$m].what)): the GREEN assertion(s) $($muts[$m].fails -join ', ') FAIL ($(($muts[$m].fails | ForEach-Object { "$_=$($got[$_])" }) -join ', '))"
    Check ($others.Count -eq 0) "${m}: no other probe moved$(if ($others.Count) { ': ' + ($others -join ', ') })"
    $r = Psql-Text $init "init-after-$m"
    Check ($r.rc -eq 0 -and (Q $fnQ) -eq $g1) "${m}: the real init put back"
  }
  $null = Check-Probe (Probe 'green-after-mutations') $green 'GREEN after the mutations'

  Write-Host '[4] revert'
  $r = Psql-Text $rev 'revert-665'
  Check ($r.rc -eq 0 -and $r.out -notmatch 'ERROR') "the revert applies (exit $($r.rc))"
  Check ((Q $fnQ) -eq $of570Q) '570''s claim list is back text for text (source, ACL, definer, config, owner)'
  Check ((Q "SELECT coalesce(obj_description(to_regprocedure('public.private_report_claims_of_idea(uuid,text)'), 'pg_proc'), 'none') LIKE 'rw-private-report-claims (slot 570): the subject''s claims%'") -eq 't') '570''s comment is back on the function'
  $null = Check-Probe (Probe 'reverted') $red 'after the revert: [1]''s answers'
  Check ((Q $hashQ) -eq $h0) 'the revert moved no row'
  $c = Psql-Text $chk 'check-reverted'
  Check ($c.out -match 'withheld-list: slot 665 in place=false' -and $c.out -match 'withheld-list: FAIL') 'after the revert the check FAILS (not in place)'
  $r = Psql-Text $rev 'revert-665-again'
  Check ($r.rc -eq 0 -and (Q $fnQ) -eq $of570Q) 'the revert again: the same'
  # a 570 re-run after 665 puts 570's list back; the check says re-run 665
  $r = Psql-Text $init 'init-665-before-570-rerun'
  $r = Psql-Text ($of570 + "`n") '570-rerun-of-idea'
  $c = Psql-Text $chk 'check-570-rerun'
  Check ($c.out -match 're-run 665' -and $c.out -match 'withheld-list: FAIL') 'after a 570 re-run the check FAILS and says re-run 665'
  $r = Psql-Text $init 'init-665-after-570-rerun'
  $c = Psql-Text $chk 'check-after-rerun'
  Check ($c.out -match 'withheld-list: OK') '665 again: the check says OK'

  Write-Host '[5] 570 reverted first, then 665''s revert'
  $r = Psql-Text "DROP TRIGGER trg_private_report_claims_wiki_guard ON public.wiki_pages; DROP FUNCTION public.private_report_claims_of_idea(UUID, TEXT);" 'revert-570-sim'
  $r = Psql-Text $rev 'revert-665-after-570'
  Check ($r.rc -eq 0) "665's revert after 570's exits 0 (exit $($r.rc))"
  Check ((Q "SELECT count(*) FROM pg_proc WHERE proname = 'private_report_claims_of_idea'") -eq '0') '... and leaves no claim list behind'
}
catch { Fail "the run stopped: $($_.Exception.Message)" }
finally {
  $null = Dk rm -f $db
  Remove-Item -Recurse -Force $scratch -ErrorAction SilentlyContinue
}
$secs = [int]((Get-Date) - $t0).TotalSeconds
$pass = @($script:log | Where-Object { $_ -like 'PASS*' }).Count
Save 'unit-summary.txt' (($script:log -join "`n") + "`n$pass passed, $($script:fail) failed, ${secs} s")
Write-Host "$pass passed, $($script:fail) failed (${secs} s); evidence: $Evidence"
if ($script:fail) { exit 1 } else { exit 0 }

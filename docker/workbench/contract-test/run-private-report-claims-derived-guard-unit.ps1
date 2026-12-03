# run-private-report-claims-derived-guard-unit.ps1 - the derived-question guard slot (init-private-report-claims-derived-guard.sql,
# research-workbench-redesign rw-570-derived-question-guard) at UNIT level: the function, its revert and its check script on a STUB
# schema - the tables 570's guard reads, 570's / 575's functions copied VERBATIM from their files, and slot 660 applied from its
# file - in ONE throw-away postgres container on --network none (no network, no port, no volume, no build, no compose, labelled
# with the owner). No plane, no lease. The chain-level lab (the real initdb chain) needs the slot number the coordinator assigns.
#
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-private-report-claims-derived-guard-unit.ps1 [-Id wt-rw-570-derived-q] [-Evidence <empty dir>]
#
#   [0] the stub; the slot without 660 is refused, nothing changed; 660 applied
#   [1] RED: 570's guard (inline store-only query): A's and B's derived question carrying the withheld two-owner sentence is ACCEPTED
#   [2] GREEN: the slot (relation locks recorded: none exclusive): A and B refused (23514) for the question, the anchor and a
#       split sentence; C, a sentence nobody holds, a restored claim's sentence and a short sentence accepted; the one-owner case
#       refused as before (question, anchor, split); a non-derived job never refused; the trigger fires on INSERT and on UPDATE of
#       job_id / owner_sub and not on an unrelated UPDATE; a derived job with no hand-back matches nothing; name, signature,
#       owner, SECURITY DEFINER, search_path and ACL are 570's; no row moved; the check script says OK; the slot again: same
#   [3] MUTATIONS (scratch copies of the init, each then the real init put back): M1 the inline store-only query back; M2 no party
#       filter (any user's withheld sentence refuses)
#   [4] revert: 570's guard back byte for byte (prosrc, ACL, definer, config, owner), the probe is [1]'s again, the check FAILS; the
#       revert again: the same; a 570 re-run makes the check FAIL with "re-run the slot"
#   [5] 570 reverted first: the revert still exits 0 and leaves no guard behind
# Exit 0 = every check passed. States only - never a claim's text.
param(
  [string]$Id = 'wt-rw-570-derived-q',
  [string]$Evidence = '',
  [string]$PgImage = 'postgres:16'
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
$ct = $PSScriptRoot
$dockerDir = Split-Path -Parent (Split-Path -Parent $ct)
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$db = "prcdg-unit-$rand"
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
  $r = Psql-Text (ReadLf (Join-Path $ct 'prc-derived-guard-unit.sql')) "probe-$tag"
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
$init = ReadLf (Join-Path $dockerDir 'init-private-report-claims-derived-guard.sql')
$rev = ReadLf (Join-Path $dockerDir 'revert-private-report-claims-derived-guard.sql')
$chk = ReadLf (Join-Path $dockerDir 'check-private-report-claims-derived-guard.sql')
$g570 = Get-Fn $s570 'trg_private_report_claims_derived_guard'

$stub = @"
CREATE ROLE prcw_app NOLOGIN;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO prcw_app;
CREATE TABLE public.research_private_reports (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_sub TEXT, idea_id UUID);
CREATE TABLE public.research_private_report_claims (report_id UUID NOT NULL, claim_id UUID NOT NULL, PRIMARY KEY (report_id, claim_id));
CREATE TABLE public.inlet_private_claims (id UUID PRIMARY KEY, text TEXT, inlet_owner_sub TEXT, confidence REAL NOT NULL DEFAULT 0);
CREATE TABLE public.private_report_claims_archive (id BIGSERIAL PRIMARY KEY, batch UUID NOT NULL, tbl TEXT NOT NULL, action TEXT NOT NULL, ref TEXT,
    row_data JSONB NOT NULL, archived_at TIMESTAMPTZ NOT NULL DEFAULT now(), restored_at TIMESTAMPTZ);
CREATE TABLE public.wiki_pages (slug TEXT PRIMARY KEY, page_class TEXT, title TEXT, body TEXT);
CREATE TABLE public.research_jobs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), query TEXT, anchor TEXT, request_kind TEXT);
CREATE TABLE public.research_handbacks (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_sub TEXT NOT NULL, job_id UUID REFERENCES public.research_jobs(id) ON DELETE SET NULL, state TEXT NOT NULL);
CREATE FUNCTION public.wiki_guard_mark_withheld() RETURNS VOID LANGUAGE sql AS 'SELECT NULL::void';
"@
foreach ($n in 'private_report_claim_norm', 'private_report_claim_subject_ok', 'private_report_claims_caller_ok', 'private_report_claims_reader_ok', 'private_report_claims_page_shows', 'private_report_claims_own_text_shows', 'trg_private_report_claims_derived_guard') {
  $stub += "`n" + (Get-Fn $s570 $n) + "`n"
}
foreach ($n in 'private_report_claims_person_note', 'trg_private_report_claims_wiki_guard', 'private_report_claims_note_refused') {
  $stub += "`n" + (Get-Fn $s575 $n) + "`n"
}
# 570's own grant rule on what it created: nothing for PUBLIC or the app role
$stub += "`nDO `$d`$ DECLARE f regprocedure; BEGIN FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, prcw_app', f); END LOOP; END `$d`$;`n"
$stub += "`nCREATE TRIGGER trg_private_report_claims_wiki_guard BEFORE INSERT OR UPDATE ON public.wiki_pages FOR EACH ROW EXECUTE FUNCTION public.trg_private_report_claims_wiki_guard();`n"
# 570's trigger, as 570 creates it
$stub += "CREATE TRIGGER trg_private_report_claims_derived_guard BEFORE INSERT OR UPDATE OF job_id, owner_sub ON public.research_handbacks`n    FOR EACH ROW EXECUTE FUNCTION public.trg_private_report_claims_derived_guard();`n"
$fnQ = "SELECT coalesce((SELECT md5(replace(prosrc, chr(13), '')) || '|' || coalesce(proacl::text, '') || '|' || prosecdef || '|' || coalesce(array_to_string(proconfig, ';'), '') || '|' || proowner::regrole::text FROM pg_proc WHERE oid = to_regprocedure('public.trg_private_report_claims_derived_guard()')), 'none')"
$hashQ = "SELECT md5(coalesce((SELECT string_agg(to_jsonb(x)::text, '|' ORDER BY x.id) FROM public.private_report_claims_archive x), '')) || md5(coalesce((SELECT string_agg(to_jsonb(x)::text, '|' ORDER BY x.report_id, x.claim_id) FROM public.research_private_report_claims x), '')) || md5(coalesce((SELECT string_agg(to_jsonb(x)::text, '|' ORDER BY x.id) FROM public.inlet_private_claims x), '')) || md5(coalesce((SELECT string_agg(to_jsonb(x)::text, '|' ORDER BY x.id) FROM public.research_private_reports x), '')) || (SELECT count(*) FROM public.research_jobs) || '/' || (SELECT count(*) FROM public.research_handbacks)"

$green = [ordered]@{
  a_s_question = '23514'; a_s_anchor = '23514'; a_s_split = '23514'; b_s_question = '23514'; b_s_anchor = '23514'
  c_s_question = 'accepted'; c_s_anchor = 'accepted'
  a_nobody = 'accepted'; a_restored = 'accepted'; b_restored = 'accepted'; a_short = 'accepted'
  a_k_question = '23514'; a_k_anchor = '23514'; a_k_split = '23514'; b_k_question = 'accepted'; c_k_question = 'accepted'
  a_s_nonderived = 'accepted'; a_k_nonderived = 'accepted'
  upd_job_a_s = '23514'; upd_job_c_s = 'accepted'; upd_state_unrelated = 'accepted'; upd_owner_to_a = '23514'; job_only = 'accepted'
  sig = '->trigger'; definer = 'true'; trigger = '1'
}
# RED (570's inline store-only guard): the withheld two-owner sentence is accepted for its owners
$red = [ordered]@{}; foreach ($k in $green.Keys) { $red[$k] = $green[$k] }
foreach ($k in 'a_s_question', 'a_s_anchor', 'a_s_split', 'b_s_question', 'b_s_anchor', 'upd_job_a_s', 'upd_owner_to_a') { $red[$k] = 'accepted' }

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
  $g570Q = Q $fnQ
  $r = Psql-Text $init 'init-without-660'
  Check ($r.rc -ne 0 -and $r.out -match 'slot 570 \(init-private-report-claims.sql\) and slot 660 \(init-private-report-claims-withheld.sql\) must be applied first') "the slot without 660 is refused (exit $($r.rc))"
  Check ((Q $fnQ) -eq $g570Q) '... nothing changed (570''s guard as it was)'
  $r = Psql-Text $s660 'init-660'
  Check ($r.rc -eq 0) "slot 660 applied from its file (exit $($r.rc))"

  Write-Host '[1] RED: 570''s guard'
  $null = Check-Probe (Probe 'red') $red 'RED (570: the withheld two-owner sentence is accepted for A and B; everything else as before)'
  $h0 = Q $hashQ
  $c = Psql-Text $chk 'check-red'
  Check ($c.out -match 'derived-guard: slot in place=false' -and $c.out -match 'derived-guard: FAIL') 'RED: the check script says the slot is not in place and FAILS'

  Write-Host '[2] GREEN: the slot'
  $initLocks = $init -replace "`nCOMMIT;\s*$", "`nSELECT 'lock ' || c.relname || ' ' || l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE l.pid = pg_backend_pid() AND ns.nspname = 'public' ORDER BY 1;`nCOMMIT;`n"
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $r = Psql-Text $initLocks 'init-slot'
  $sw.Stop()
  $locks = @(($r.out -split "`n") | Where-Object { $_ -like 'lock *' })
  Check ($r.rc -eq 0) "the slot applies (exit $($r.rc), $($sw.ElapsedMilliseconds) ms)"
  Check (@($locks | Where-Object { $_ -match 'AccessExclusiveLock|ExclusiveLock|ShareRowExclusiveLock|RowExclusiveLock' }).Count -eq 0) "the slot holds no write or exclusive lock on a public table ($(@($locks).Count) relation lock(s): $(($locks | ForEach-Object { $_ -replace '^lock ', '' }) -join ', '))"
  $g1 = Q $fnQ
  Check ($g1.Split('|')[0] -ne $g570Q.Split('|')[0] -and $g1.Substring($g1.IndexOf('|')) -eq $g570Q.Substring($g570Q.IndexOf('|'))) 'the slot changed the function body only: ACL, SECURITY DEFINER, search_path and owner are 570''s'
  $null = Check-Probe (Probe 'green') $green 'GREEN (the slot)'
  Check ((Q $hashQ) -eq $h0) 'the slot and the probes moved no row (archive, links, store, reports, jobs, hand-backs hashed before and after)'
  $c = Psql-Text $chk 'check-green'
  Check ($c.out -match 'derived-guard: OK' -and $c.out -match 'grants on the guard to anyone but its owner=0' -and $c.out -match 'firing it=1') 'GREEN: the check script says OK (ACL as 570''s, the trigger wired)'
  $r = Psql-Text $init 'init-slot-again'
  Check ($r.rc -eq 0 -and (Q $fnQ) -eq $g1) 'idempotent: the slot again gives the same function (source, ACL, definer, config)'
  $null = Check-Probe (Probe 'green-again') $green 'GREEN after the re-run'

  Write-Host '[3] mutations (scratch copies of the init; each followed by the real init)'
  $call = 'public.private_report_claims_own_text_shows(NEW.owner_sub, v_query, v_anchor)'
  $anyx = "EXISTS (SELECT 1 FROM public.private_report_claims_archive a2 WHERE a2.action = 'x' AND a2.restored_at IS NULL AND length(public.private_report_claim_norm(a2.row_data ->> 'text')) >= 24 AND position(public.private_report_claim_norm(a2.row_data ->> 'text') IN public.private_report_claim_norm(coalesce(v_query, '') || ' ' || coalesce(v_anchor, ''))) > 0) OR $call"
  $muts = [ordered]@{
    M1 = @{ text = $init.Replace((Get-Fn $init 'trg_private_report_claims_derived_guard'), $g570); what = 'the guard back to the inline store-only query'
            fails = @('a_s_question', 'a_s_anchor', 'a_s_split', 'b_s_question', 'b_s_anchor', 'upd_job_a_s', 'upd_owner_to_a') }
    M2 = @{ text = $init.Replace($call, $anyx); what = 'no party filter: any user''s withheld sentence refuses'
            fails = @('c_s_question', 'c_s_anchor', 'upd_job_c_s') }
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
  $r = Psql-Text $rev 'revert-slot'
  Check ($r.rc -eq 0 -and $r.out -notmatch 'ERROR') "the revert applies (exit $($r.rc))"
  Check ((Q $fnQ) -eq $g570Q) '570''s guard is back byte for byte (source, ACL, definer, config, owner)'
  $null = Check-Probe (Probe 'reverted') $red 'after the revert: [1]''s answers'
  Check ((Q $hashQ) -eq $h0) 'the revert moved no row'
  $c = Psql-Text $chk 'check-reverted'
  Check ($c.out -match 'derived-guard: slot in place=false' -and $c.out -match 'derived-guard: FAIL') 'after the revert the check FAILS (not in place)'
  $r = Psql-Text $rev 'revert-slot-again'
  Check ($r.rc -eq 0 -and (Q $fnQ) -eq $g570Q) 'the revert again: the same'
  # a 570 re-run after the slot puts 570's guard back; the check says re-run the slot
  $r = Psql-Text $init 'init-slot-before-570-rerun'
  $r = Psql-Text ($g570 + "`n") '570-rerun-guard'
  $c = Psql-Text $chk 'check-570-rerun'
  Check ($c.out -match 're-run the slot' -and $c.out -match 'derived-guard: FAIL') 'after a 570 re-run the check FAILS and says re-run the slot'
  $r = Psql-Text $init 'init-slot-after-570-rerun'
  $c = Psql-Text $chk 'check-after-rerun'
  Check ($c.out -match 'derived-guard: OK') 'the slot again: the check says OK'

  Write-Host '[5] 570 reverted first, then the slot''s revert'
  $r = Psql-Text "DROP TRIGGER trg_private_report_claims_derived_guard ON public.research_handbacks; DROP FUNCTION public.trg_private_report_claims_derived_guard();" 'revert-570-sim'
  $r = Psql-Text $rev 'revert-slot-after-570'
  Check ($r.rc -eq 0) "the slot's revert after 570's exits 0 (exit $($r.rc))"
  Check ((Q "SELECT count(*) FROM pg_proc WHERE proname = 'trg_private_report_claims_derived_guard'") -eq '0') '... and leaves no guard behind'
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

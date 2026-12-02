# run-private-report-claims-withheld-cost-unit.ps1 - slot 669 (init-private-report-claims-withheld-cost.sql, research-workbench
# rw-withheld-archive-idx, the cost change to private_report_claims_own_text_shows) at UNIT level, on the 660 unit's STUB schema
# (570's / 575's functions copied VERBATIM from their files, 660 and 668 applied from their files) in ONE throw-away postgres
# container on --network none (no network, no port, no volume, no build, no compose, labelled with the owner). No plane, no lease.
#
#   powershell -NoProfile -File OB1/docker/workbench/contract-test/run-private-report-claims-withheld-cost-unit.ps1 [-Id wt-rw-withheld-archive-idx] [-Evidence <empty dir>]
#
#   [0] the stub; 669 without 660 is refused, nothing changed
#   [1] BASELINE (660's function): the probe file prc-withheld-cost-unit.sql - 12 subjects x ~185 pages built from 25 texts (short,
#       24 / 23-letter boundary, accents, full-width, ligatures, sharp s, entities, links, footnotes, tags, Cyrillic and dotted-i
#       look-alikes, digits, control characters, emoji, a very long text, angle brackets, ampersands, brackets): answers digest;
#       the normaliser's call counts (660: three times per row)
#   [2] 669: the same digest (answers identical for every probe), 0 answers differ from 660's formula, the call counts (once per
#       text; none for the ASCII path; the page only for a short page), no exclusive lock, name / signature / owner / definer /
#       search_path / ACL unchanged, the check script OK, 660's check OK, 669 again the same; a 660 re-run puts 660's back (the
#       check says re-run 669)
#   [3] MUTANTS (scratch copies of the init, each then the real init): M1 no early exit, M2 normalise twice, M3 no ASCII path
#       (all three give the same answers: the CALL COUNTS catch them), M4 the ASCII path without the entity / tag / link guard,
#       M5 the early-exit threshold off by one, M6 the ASCII path without the ASCII test (the answers differ: the DIGEST catches them)
#   [4] revert: 660's function back byte for byte (source, ACL, definer, comment), the digest and the counts are [1]'s, the check
#       FAILS; again: the same; with 660 reverted first: 570's function back
#   [6] (when -DerivedGuardDir holds slot 667) 667's own probe file prc-derived-guard-unit.sql, UNEDITED, on this stub (with its research_jobs /
#       research_handbacks, 570's derived guard and its trigger): slot 667 applied on 660 + 669, the probe's answers, then 669 reverted and the
#       probe again: the identical key / answer set, and the GREEN expectations of 667's own unit runner
#   [5] heavy case (informational): 1000 withheld ASCII claims, 1000 with an entity, ms per call under 660's and 669's
# Exit 0 = every check passed. Counts and digests only - never a claim's text.
param(
  [string]$DerivedGuardDir = 'D:\Open WebUI\ai-stack\.claude\worktrees\wt-rw-570-derived-q\OB1\docker',   # slot 667's docker dir (its init and probe file are read, never edited)
  [string]$Id = 'wt-rw-withheld-archive-idx',
  [string]$Evidence = '',
  [string]$PgImage = 'postgres:16'
)
$ErrorActionPreference = 'Continue'
if ($Id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "bad -Id '$Id'" }
$ct = $PSScriptRoot
$dockerDir = Split-Path -Parent (Split-Path -Parent $ct)
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$db = "prcc-unit-$rand"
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
# a CREATE OR REPLACE FUNCTION statement of a file, through the "$$;" that closes it
function Get-Fn([string]$text, [string]$name) {
  $s = $text.IndexOf("CREATE OR REPLACE FUNCTION public.$name(")
  if ($s -lt 0) { throw "no function $name" }
  $e = $text.IndexOf("`n`$`$;", $s)
  return $text.Substring($s, $e + 4 - $s)
}


function Probe([string]$tag) {
  $r = Psql-Text (ReadLf (Join-Path $ct 'prc-withheld-cost-unit.sql')) "probe-$tag"
  $h = @{}
  foreach ($l in ($r.out -split "`n")) { if ($l -match '^([a-z0-9_]+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
  $h['_rc'] = "$($r.rc)"
  return $h
}
# one function's shape: everything but its source (owner, definer, config, ACL, volatility, comment)
$shapeQ = "SELECT md5(proowner::text || '|' || prosecdef || '|' || coalesce(proconfig::text, '') || '|' || coalesce(proacl::text, '') || '|' || provolatile || '|' || pg_get_function_identity_arguments(oid) || '|' || prorettype::regtype::text) FROM pg_proc WHERE oid = to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)')"
$srcQ = "SELECT coalesce(md5(replace(prosrc, chr(13), '')), 'none') FROM pg_proc WHERE oid = to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)')"
$cmtQ = "SELECT md5(coalesce(obj_description(to_regprocedure('public.private_report_claims_own_text_shows(text,text,text)'), 'pg_proc'), 'none'))"
function State { return "$(Q $srcQ)|$(Q $shapeQ)|$(Q $cmtQ)" }
$lockSql = "SELECT 'lock ' || c.relname || ' ' || l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE l.pid = pg_backend_pid() AND ns.nspname = 'public' ORDER BY 1;"

$s570 = ReadLf (Join-Path $dockerDir 'init-private-report-claims.sql')
$s575 = ReadLf (Join-Path $dockerDir 'init-private-report-claims-scope.sql')
$i660 = ReadLf (Join-Path $dockerDir 'init-private-report-claims-withheld.sql')
$r660 = ReadLf (Join-Path $dockerDir 'revert-private-report-claims-withheld.sql')
$c660 = ReadLf (Join-Path $dockerDir 'check-private-report-claims-withheld.sql')
$i668 = ReadLf (Join-Path $dockerDir 'init-private-report-claims-withheld-idx.sql')
$i669 = ReadLf (Join-Path $dockerDir 'init-private-report-claims-withheld-cost.sql')
$r669 = ReadLf (Join-Path $dockerDir 'revert-private-report-claims-withheld-cost.sql')
$c669 = ReadLf (Join-Path $dockerDir 'check-private-report-claims-withheld-cost.sql')
$own570 = Get-Fn $s570 'private_report_claims_own_text_shows'
$own660 = Get-Fn $i660 'private_report_claims_own_text_shows'
$ref = $own660.Replace('private_report_claims_own_text_shows(', 'lab_own_ref(')

$stub = @"
CREATE ROLE prcc_app NOLOGIN;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO prcc_app;
CREATE TABLE public.research_private_reports (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_sub TEXT, idea_id UUID);
CREATE TABLE public.research_private_report_claims (report_id UUID NOT NULL, claim_id UUID NOT NULL, PRIMARY KEY (report_id, claim_id));
CREATE TABLE public.inlet_private_claims (id UUID PRIMARY KEY, text TEXT, inlet_owner_sub TEXT, confidence REAL NOT NULL DEFAULT 0);
CREATE TABLE public.research_jobs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), query TEXT, anchor TEXT, request_kind TEXT);
CREATE TABLE public.research_handbacks (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_sub TEXT NOT NULL, job_id UUID REFERENCES public.research_jobs(id) ON DELETE SET NULL, state TEXT NOT NULL);
CREATE TABLE public.private_report_claims_archive (id BIGSERIAL PRIMARY KEY, batch UUID NOT NULL, tbl TEXT NOT NULL, action TEXT NOT NULL, ref TEXT,
    row_data JSONB NOT NULL, archived_at TIMESTAMPTZ NOT NULL DEFAULT now(), restored_at TIMESTAMPTZ);
CREATE TABLE public.wiki_pages (slug TEXT PRIMARY KEY, page_class TEXT, title TEXT, body TEXT);
CREATE FUNCTION public.wiki_guard_mark_withheld() RETURNS VOID LANGUAGE sql AS 'SELECT NULL::void';
"@
foreach ($n in 'private_report_claim_norm', 'private_report_claim_subject_ok', 'private_report_claims_caller_ok', 'private_report_claims_reader_ok', 'private_report_claims_page_shows', 'private_report_claims_own_text_shows', 'trg_private_report_claims_derived_guard') {
  $stub += "`n" + (Get-Fn $s570 $n) + "`n"
}
foreach ($n in 'private_report_claims_person_note', 'trg_private_report_claims_wiki_guard', 'private_report_claims_note_refused') {
  $stub += "`n" + (Get-Fn $s575 $n) + "`n"
}
$stub += "`nDO `$d`$ DECLARE f regprocedure; BEGIN FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, prcc_app', f); END LOOP; END `$d`$;`n"
$stub += "`nCREATE TRIGGER trg_private_report_claims_wiki_guard BEFORE INSERT OR UPDATE ON public.wiki_pages FOR EACH ROW EXECUTE FUNCTION public.trg_private_report_claims_wiki_guard();`n"
$stub += "CREATE TRIGGER trg_private_report_claims_derived_guard BEFORE INSERT OR UPDATE OF job_id, owner_sub ON public.research_handbacks FOR EACH ROW EXECUTE FUNCTION public.trg_private_report_claims_derived_guard();`n"

# the expectations of the call counts (the probe's measurements)
# 660 normalises the page inline per row too (a non-materialised CTE): 3 calls per row; no rows, no page norm
$want660 = @{ short_page_norm = 150; short_page_withheld_of = 1; ascii_party_norm = 150; nonascii_party_norm = 150; stranger_norm = 0 }
$want669 = @{ short_page_norm = 1; short_page_withheld_of = 0; short_page_title_body_norm = 1; short_page_title_body_withheld_of = 0; ascii_party_norm = 1; ascii_party_withheld_of = 1; nonascii_party_norm = 51; nonascii_party_withheld_of = 1; accent_party_norm = 1; accent_party_withheld_of = 1; stranger_norm = 1 }
function Check-Counts([hashtable]$got, [hashtable]$want, [string]$phase) {
  $bad = @(); foreach ($k in ($want.Keys | Sort-Object)) { if ("$($got[$k])" -ne "$($want[$k])") { $bad += "$k=$($got[$k]) (want $($want[$k]))" } }
  Check ($bad.Count -eq 0) "${phase}: call counts as expected$(if ($bad.Count) { ': ' + ($bad -join '; ') })"
  return $bad
}
function Time-Calls([string]$fn, [string]$sub, [int]$n) {
  $q = "WITH t AS MATERIALIZED (SELECT clock_timestamp() AS t0), w AS MATERIALIZED (SELECT t0, count(*) FILTER (WHERE public.$fn('$sub', 'a title ' || g, 'A note body without any private sentence ' || g || '. ' || repeat('Filler. ', 20))) AS c FROM t, generate_series(1, $n) g GROUP BY t0) SELECT round(extract(epoch FROM clock_timestamp() - t0) * 1000 / $n, 2) FROM w"
  return [double](Q $q)
}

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
  $st570 = State
  $r = Psql-Text $i669 'init-669-without-660'
  Check ($r.rc -ne 0 -and $r.out -match 'slot 660 \(init-private-report-claims-withheld.sql\) must be applied first') "669 without 660 is refused, nothing changed (exit $($r.rc))"
  Check ((State) -eq $st570) '... 570''s function is as it was'
  $r = Psql-Text $i660 'init-660'; Check ($r.rc -eq 0) "660 applies (exit $($r.rc))"
  $st660 = State
  $r = Psql-Text ($ref + "`n") 'ref-fn'; Check ($r.rc -eq 0) 'the reference lab_own_ref (660''s body under another name) is installed'
  $r = Psql-Text $i668 'init-668'; Check ($r.rc -eq 0) "668 applies (CREATE INDEX CONCURRENTLY outside a transaction; exit $($r.rc))"

  $seed = "SET session_replication_role = replica; INSERT INTO public.research_private_reports (owner_sub) VALUES ('cuheavy'), ('cuheavy2'); WITH o AS (SELECT g, gen_random_uuid() AS cid FROM generate_series(1, 1000) g), a AS (INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data) SELECT gen_random_uuid(), 'public.claims', 'x', cid::text, jsonb_build_object('id', cid, 'text', 'The heavy ascii withheld finding number ' || g || ' appeared in two private reports alike.') FROM o RETURNING 1), l AS (INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT r.id, o.cid FROM o, public.research_private_reports r WHERE r.owner_sub = 'cuheavy' RETURNING 1) SELECT count(*) FROM a, l; WITH o AS (SELECT g, gen_random_uuid() AS cid FROM generate_series(1, 1000) g), a AS (INSERT INTO public.private_report_claims_archive (batch, tbl, action, ref, row_data) SELECT gen_random_uuid(), 'public.claims', 'x', cid::text, jsonb_build_object('id', cid, 'text', 'The heavy caf&eacute; withheld finding number ' || g || ' appeared in two private reports alike.') FROM o RETURNING 1), l AS (INSERT INTO public.research_private_report_claims (report_id, claim_id) SELECT r.id, o.cid FROM o, public.research_private_reports r WHERE r.owner_sub = 'cuheavy2' RETURNING 1) SELECT count(*) FROM a, l; SET session_replication_role = origin; ANALYZE;"
  $null = Psql-Text $seed 'seed-heavy'
  Write-Host '[1] BASELINE: 660''s function'
  $p0 = Probe '660'
  Check ($p0['_rc'] -eq '0' -and [int]$p0['pages'] -ge 125 -and [int]$p0['subjects'] -ge 7 -and [int]$p0['calls'] -ge 875) "the probe: $($p0['subjects']) subjects x $($p0['pages']) pages = $($p0['calls']) calls"
  Check ($p0['differ'] -eq '0' -and $p0['null_answers'] -eq '0') '660 against its own formula: 0 differ, no NULL answer'
  Check ([int]$p0['true_answers'] -gt 100 -and $p0['true_cuz'] -eq '0' -and $p0['b24'] -eq 'true' -and $p0['b23'] -eq 'false' -and $p0['b24_title_body'] -eq 'true') "the plant is not vacuous: $($p0['true_answers']) refusals ($($p0['true_cu'])), a stranger refused nowhere, 24 letters match and 23 do not"
  $null = Check-Counts $p0 $want660 'BASELINE (660: normalised three times per row)'
  $c = Psql-Text $c660 'check660-baseline'; Check ($c.out -match 'withheld: OK') '660''s check says OK'

  Write-Host '[2] slot 669'
  $r = Psql-Text ($i669.Replace("`nCOMMIT;", "`n$lockSql`nCOMMIT;")) 'init-669'
  $locks = @(($r.out -split "`n") | Where-Object { $_ -like 'lock *' })
  Check ($r.rc -eq 0) "669 applies (exit $($r.rc))"
  Check (@($locks | Where-Object { $_ -match ' (AccessExclusive|Exclusive|RowExclusive|ShareRowExclusive|ShareUpdateExclusive|Share)Lock$' }).Count -eq 0) "669 holds no write or exclusive lock on a public table ($(@($locks).Count) relation lock(s): $(($locks -replace '^lock ', '') -join ', '))"
  $st669 = State
  $tReal = Time-Calls 'private_report_claims_own_text_shows' 'cuheavy' 10
  $p1 = Probe '669'
  Check ($p1['_rc'] -eq '0' -and $p1['calls'] -eq $p0['calls']) "the probe ran: $($p1['calls']) calls"
  Check ($p1['differ'] -eq '0' -and $p1['null_answers'] -eq '0') 'EQUIVALENCE: 0 of the calls differ from 660''s formula'
  Check ($p1['digest'] -eq $p0['digest'] -and $p1['digest'] -match '^[0-9a-f]{32}$') "EQUIVALENCE: the answers digest is identical to 660's ($($p1['digest']))"
  Check ($p1['true_answers'] -eq $p0['true_answers'] -and $p1['b24'] -eq 'true' -and $p1['b23'] -eq 'false' -and $p1['b24_title_body'] -eq 'true') 'the boundary: 24 letters match, 23 do not, title and body together'
  $null = Check-Counts $p1 $want669 '669 (once per text, none for ASCII, the page only for a short page)'
  $s1 = ($st660 -split '\|'); $s2 = ($st669 -split '\|')
  Check ($s1[1] -eq $s2[1]) 'name, signature, owner, SECURITY DEFINER, search_path, ACL, volatility are 660''s'
  Check ($s1[0] -ne $s2[0]) 'the source changed (it is not a no-op)'
  $c = Psql-Text $c669 'check669'
  Check ($c.out -match 'withheld-cost: OK' -and $c.out -match 'differ from slot 660''s formula=0' -and $c.out -match 'slot 669 in place=true') '669''s check says OK (in place, 0 differ from 660''s formula)'
  $c = Psql-Text $c660 'check660-669'; Check ($c.out -match 'withheld: OK') '660''s check says OK with 669 applied'
  $r = Psql-Text $i669 'init-669-again'; Check ($r.rc -eq 0 -and (State) -eq $st669) '669 again: the same function'
  $r = Psql-Text $i660 'init-660-rerun'
  $c = Psql-Text $c669 'check669-after-660-rerun'
  Check ((State) -eq $st660 -and $c.out -match 'withheld-cost: FAIL' -and $c.out -match 're-run 669') 'a 660 re-run puts 660''s function back; 669''s check FAILS and says re-run 669'
  $r = Psql-Text $i669 'init-669-after-rerun'; Check ((State) -eq $st669) '669 again: the cheaper function is back'

  Write-Host '[3] MUTANTS (scratch copies of the init; each followed by the real init)'
  $muts = [ordered]@{
    M1 = @{ text = $i669.Replace('WHEN length((SELECT t FROM page)) < 24 THEN false', 'WHEN false THEN false'); kind = 'counts'; what = 'no early exit' }
    M2 = @{ text = $i669.Replace("SELECT 1 FROM n`n             WHERE length(n.nt) >= 24`n               AND position(n.nt IN (SELECT t FROM page)) > 0)", "SELECT 1 FROM n`n             WHERE length(public.private_report_claim_norm(n.nt)) >= 24`n               AND position(public.private_report_claim_norm(n.nt) IN (SELECT t FROM page)) > 0)"); kind = 'counts'; what = 'normalised twice per row again' }
    M3 = @{ text = $i669.Replace("CASE WHEN (SELECT k.plain FROM k) AND", "CASE WHEN false AND"); kind = 'timing'; what = 'no ASCII path (the cheaper tier)' }
    M4 = @{ text = $i669.Replace(" AND strpos(o.text, '&') = 0", ''); kind = 'answers'; what = 'the ASCII path without the entity / link / tag guard' }
    M6 = @{ text = $i669.Replace(" AND octet_length(o.text) = length(o.text)", ''); kind = 'answers'; what = 'the ASCII path without the ASCII test (accents take it)' }
    M7 = @{ text = $i669.Replace("WHEN strpos(o.text, '&') = 0 AND strpos(o.text, '<') = 0 AND strpos(o.text, '[') = 0`n                            THEN regexp_replace(normalize(", "WHEN true`n                            THEN regexp_replace(normalize("); kind = 'answers'; what = 'the normaliser''s last step on texts with an entity / link / tag' }
    M5 = @{ text = $i669.Replace('< 24 THEN false', '< 25 THEN false'); kind = 'answers'; what = 'the early-exit threshold off by one' }
  }
  foreach ($m in $muts.Keys) {
    $t = $muts[$m].text
    if ($t -eq $i669) { Fail "${m}: the mutation did not apply to the file text"; continue }
    $r = Psql-Text $t "init-$m"
    if ($r.rc -ne 0) { Fail "${m}: the mutated init did not apply (exit $($r.rc))"; continue }
    $pm = Probe $m
    if ($muts[$m].kind -eq 'timing') {
      $tm = Time-Calls 'private_report_claims_own_text_shows' 'cuheavy' 10
      Check ($pm['digest'] -eq $p0['digest'] -and $pm['differ'] -eq '0') "${m} ($($muts[$m].what)): the answers are still identical (an optimisation only)"
      Check ($tm -gt (1.5 * $tReal)) "${m}: CAUGHT by the timing - the 1000-claim ASCII case $tm ms per call against $tReal ms with the tier"
    } elseif ($muts[$m].kind -eq 'counts') {
      $bad = @(); foreach ($k in $want669.Keys) { if ("$($pm[$k])" -ne "$($want669[$k])") { $bad += "$k=$($pm[$k])" } }
      Check ($pm['digest'] -eq $p0['digest'] -and $pm['differ'] -eq '0') "${m} ($($muts[$m].what)): the answers are still identical (an optimisation only)"
      Check ($bad.Count -gt 0) "${m}: CAUGHT by the call counts - $($bad -join ', ')"
    } else {
      Check ($pm['differ'] -ne '0' -or $pm['digest'] -ne $p0['digest']) "${m} ($($muts[$m].what)): CAUGHT by the equivalence - $($pm['differ']) call(s) differ from 660's formula, digest $(if ($pm['digest'] -eq $p0['digest']) { 'same' } else { 'moved' })"
    }
    $r = Psql-Text $i669 "init-after-$m"
    Check ($r.rc -eq 0 -and (State) -eq $st669) "${m}: the real init put back"
  }
  $pz = Probe 'after-mutants'; Check ($pz['digest'] -eq $p0['digest'] -and $pz['differ'] -eq '0') 'after the mutants: the digest is 660''s again'

  Write-Host '[4] revert'
  $r = Psql-Text $r669 'revert-669'
  Check ($r.rc -eq 0 -and $r.out -notmatch 'ERROR') "the revert applies (exit $($r.rc))"
  Check ((State) -eq $st660) '660''s function is back byte for byte (source, ACL, definer, config, comment)'
  $p2 = Probe 'reverted'
  Check ($p2['digest'] -eq $p0['digest'] -and $p2['differ'] -eq '0') 'the probe digest is 660''s'
  $null = Check-Counts $p2 $want660 'after the revert (660''s counts)'
  $c = Psql-Text $c669 'check669-reverted'; Check ($c.out -match 'withheld-cost: FAIL' -and $c.out -match 'slot 669 in place=false') 'after the revert 669''s check FAILS (not in place)'
  $c = Psql-Text $c660 'check660-reverted'; Check ($c.out -match 'withheld: OK') '660''s check says OK after the revert'
  $r = Psql-Text $r669 'revert-669-again'; Check ($r.rc -eq 0 -and (State) -eq $st660) 'the revert again: the same'
  # 660 reverted first: 669's revert puts 570's function back
  $r = Psql-Text $i669 'init-669-for-order'
  $r = Psql-Text $r660 'revert-660-first'
  $r = Psql-Text $r669 'revert-669-after-660'
  Check ($r.rc -eq 0 -and (State) -eq $st570) '660 reverted first, then 669: 570''s function (the store only) is back byte for byte'
  $r = Psql-Text $i660 'init-660-restore'; $r = Psql-Text $i669 'init-669-restore'
  Check ((State) -eq $st669) '660 and 669 re-applied'

  Write-Host '[6] slot 667''s probe file (unedited) on this stub, with and without 669'
  $d667 = Join-Path $DerivedGuardDir 'init-private-report-claims-derived-guard.sql'
  $p667 = Join-Path (Join-Path $DerivedGuardDir 'workbench\contract-test') 'prc-derived-guard-unit.sql'
  if (-not ((Test-Path $d667) -and (Test-Path $p667))) { Write-Host '    (skipped: slot 667 not found under -DerivedGuardDir)' } else {
    function Probe667([string]$tag) {
      $r = Psql-Text (ReadLf $p667) "probe667-$tag"
      $h = @{}; foreach ($l in ($r.out -split "`n")) { if ($l -match '^([a-z0-9_]+)=(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
      return $h
    }
    $r = Psql-Text $i669 'init-669-for-667'
    $r = Psql-Text (ReadLf $d667) 'init-667'
    Check ($r.rc -eq 0) "slot 667 applies on 660 + 669 (exit $($r.rc))"
    $q1 = Probe667 'with-669'
    $r = Psql-Text $r669 'revert-669-for-667'
    $q0 = Probe667 'without-669'
    $dd = @(($q0.Keys + $q1.Keys) | Sort-Object -Unique | Where-Object { "$($q0[$_])" -ne "$($q1[$_])" })
    Check ($q0.Count -ge 20 -and $dd.Count -eq 0) "667's probe file: $($q1.Count) probes, the identical RED/GREEN set with and without 669$(if ($dd.Count) { ': ' + ($dd -join ',') })"
    $want667 = @{ a_s_question = '23514'; a_s_anchor = '23514'; a_s_split = '23514'; b_s_question = '23514'; b_s_anchor = '23514'; c_s_question = 'accepted'; c_s_anchor = 'accepted'; a_nobody = 'accepted'; a_restored = 'accepted'; a_k_question = '23514'; b_k_question = 'accepted'; a_s_nonderived = 'accepted'; upd_job_a_s = '23514'; upd_job_c_s = 'accepted'; upd_owner_to_a = '23514' }
    $bad = @($want667.Keys | Where-Object { "$($q1[$_])" -ne "$($want667[$_])" })
    Check ($bad.Count -eq 0) "with 669 the probe gives 667's GREEN expectations (A and B refused for the withheld sentence, C accepted, a restored claim accepted)$(if ($bad.Count) { ': ' + ($bad -join ',') })"
    $r = Psql-Text $i669 'init-669-after-667'
    Check ((State) -eq $st669) '669 re-applied'
  }

  Write-Host '[5] heavy case (informational; the lab measures it on the real chain)'

  $tRef = Time-Calls 'lab_own_ref' 'cuheavy' 10; $tNew = Time-Calls 'private_report_claims_own_text_shows' 'cuheavy' 10
  $tRef2 = Time-Calls 'lab_own_ref' 'cuheavy2' 5; $tNew2 = Time-Calls 'private_report_claims_own_text_shows' 'cuheavy2' 5
  Save 'timing-heavy.txt' "1000 withheld ASCII claims: 660 $tRef ms/call, 669 $tNew ms/call`n1000 withheld claims with an entity (non-ASCII path): 660 $tRef2 ms/call, 669 $tNew2 ms/call"
  Write-Host "    ASCII heavy: 660 $tRef ms, 669 $tNew ms; entity heavy: 660 $tRef2 ms, 669 $tNew2 ms"
  Check ($tNew -lt $tRef) "the ASCII heavy case is cheaper: $tRef ms -> $tNew ms per call"
  $a1 = Q "SELECT public.private_report_claims_own_text_shows('cuheavy', '', 'The heavy ascii withheld finding number 77 appeared in two private reports alike.') AND public.private_report_claims_own_text_shows('cuheavy2', '', 'The heavy caf&eacute; withheld finding number 77 appeared in two private reports alike.') AND NOT public.private_report_claims_own_text_shows('cuheavy', '', 'The heavy ascii withheld finding number 77x appeared in two other reports.')"
  Check ($a1 -eq 't') 'the heavy subjects are refused for their own sentence and not for another'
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

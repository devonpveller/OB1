# run-prune-door-thoughts-lab.ps1 - the lab for rw-prune-door-thoughts (init-rest-door-auth.sql, the gmail prune role's
# thoughts read). Modelled on run-rest-door-auth-lab.ps1, but DATABASE ONLY: one plain pgvector container on one
# --internal bridge (-Subnet, a fresh /24), the REAL initdb chain of this tree (from docker-compose.yml), synthetic rows,
# no PostgREST, no Caddy, no image build. Never a live container or database, no published port, nothing on ai-stack_* /
# open-brain_*, no :local image; everything is labelled ai-stack.harness.owner=<Id> and removed (the run checks).
#
#   powershell -NoProfile -File run-prune-door-thoughts-lab.ps1 -Subnet 10.231.41.0/24 -Evidence <empty dir>
#
# Cases (the anchor's acceptance):
#   A  RED, then GREEN: ob_rest_gmail_prune deletes an expired, entity-linked gmail thought (label brain/keep-short-term,
#      thought_entities link) through inlet_connection_mail. With the BASE door file (-BaseSha) the delete is 42501;
#      with this tree's file it succeeds and the entity touch ran (entities.updated_at moved).
#   B  the read bound, counts only: through the role's own SELECT on thoughts it sees exactly the rows of
#      inlet_connection_mail - no other user's mail, no non-gmail thought, no private-plane thought, nothing else.
#   C  the file run twice keeps the grant, the function and the policy (it lives in the map, not in a hand GRANT).
#   D  every OTHER door role's role_table_grants, pg_policies and function EXECUTE are identical before and after; the
#      prune role's own difference is exactly: SELECT on thoughts, EXECUTE on rest_prune_thought_ok, one policy.
#   E  mutation: drop the policy and the delete is red again (refused, or - the SELECT grant stays - the entity touch silently stops); put it back (a re-run) and it succeeds.
# Exit 0 = every check passed.
param(
  [string]$Id = 'wt-rw-prune-door-thoughts',
  [string]$Subnet = '',
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$BaseSha = '15e61fe2',   # OB1 before this item: the door file without the prune's thoughts read
  [switch]$Keep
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
$ob1 = Split-Path -Parent $dockerDir
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "pdt-$rand"
$net = "$P-net"
$db = "$P-db"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
$work = Join-Path $env:TEMP "$P-work"; New-Item -ItemType Directory -Force $work | Out-Null
$stage = Join-Path $env:TEMP "$P-initdb"; New-Item -ItemType Directory -Force $stage | Out-Null
New-Item -ItemType Directory -Force $Evidence | Out-Null
$script:fail = 0
$script:rc = 0
$netMade = $false; $dbMade = $false
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $Evidence $name), $text, (New-Object System.Text.UTF8Encoding $false)) }

# the lab docker shim: this run's network only, internal, pinned subnet, no published port, no :local, no build, no compose
. (Join-Path $PSScriptRoot 'lab-docker.ps1')
function Dk {
  $a = [string[]]@($args | ForEach-Object { $_ })
  $all = ($a -join ' ')
  $why = ''
  if ($a.Count -and $a[0] -in @('compose', 'build')) { $why = "docker $($a[0]) is never used by the lab" }
  elseif ($all -match '192\.168\.') { $why = 'a 192.168.x address' }
  elseif ($all -match '(^|[\s=:/])(ai-stack_|open-brain_)') { $why = 'an ai-stack_* / open-brain_* name' }
  elseif ($all -match '(^|\s)(-p|-P|--publish|--publish-all)(\s|=)') { $why = 'a published port' }
  elseif ($all -match ':local(\s|$)') { $why = 'a :local image' }
  elseif ($a.Count -ge 2 -and $a[0] -eq 'network' -and $a[1] -eq 'create' -and (($a -notcontains '--internal') -or $all -notmatch [regex]::Escape("--subnet $($subnets.run)"))) { $why = 'a network that is not --internal on the pinned subnet' }
  if ($why) { Write-Host "  SHIM REFUSED: $why :: docker $all"; $script:rc = 2; $script:fail++; return "REFUSED: $why" }
  return (Invoke-LabDockerProc 0 $a)
}
function PsqlText([string]$sql, [switch]$Tolerate) {
  $f = Join-Path $work ("q-" + [guid]::NewGuid().ToString('n') + '.sql')
  [System.IO.File]::WriteAllText($f, $sql, (New-Object System.Text.UTF8Encoding $false))
  $null = Dk cp $f "${db}:/tmp/q.sql"
  $o = Dk exec $db psql -U postgres -d openbrain -X -q -tA -v ON_ERROR_STOP=1 -f /tmp/q.sql
  Remove-Item -Force $f
  return $o
}
function PsqlFile([string]$path) {
  $null = Dk cp $path "${db}:/tmp/f.sql"
  return (Dk exec $db psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -f /tmp/f.sql)
}

# the delete the nightly prune makes, as the prune role, through the view, in a transaction that is rolled back (so the
# row stays for the next case). The entity's updated_at is set back to year 2000 first; "touched" = it moved.
$delSql = @'
SELECT v AS pid FROM lab.seed WHERE k = 'prune_linked_id' \gset
SELECT v AS eid FROM lab.seed WHERE k = 'entity_id' \gset
BEGIN;
UPDATE public.entities SET updated_at = '2000-01-01' WHERE id = :eid;
SET LOCAL ROLE ob_rest_gmail_prune;
DELETE FROM public.inlet_connection_mail WHERE inlet_connection = 'gmail' AND id = :pid;
RESET ROLE;
SELECT 'touched=' || ((SELECT updated_at FROM public.entities WHERE id = :eid) > '2001-01-01')::text;
ROLLBACK;
'@

try {
  Write-Host "== rw-prune-door-thoughts lab  owner=$Id  net=$net  evidence=$Evidence"
  $sha = (& git -C $ob1 rev-parse HEAD).Trim()
  # ---------------------------------------------------------------- the chain (live state: without 450 / 990)
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { if ($m[1] -notin @('450-init-rest-door-auth.sql', '990-init-rest-door-auth-final.sql')) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) } }
  Check ($chain.Count -gt 20) "the real initdb chain ($($chain.Count) mounts; 450 and 990 are applied by psql, as the live deploy does)"
  $null = Dk network create --driver bridge --internal --subnet $subnets.run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $($subnets.run))"
  if ($script:rc -ne 0) { throw 'network' }
  $netMade = $true
  $o = Dk run -d --name $db --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  if ($script:rc -ne 0) { throw "db: $o" }
  $dbMade = $true
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  $errs = @(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check (($logs -match 'PostgreSQL init process complete') -and $errs.Count -eq 0) "the database ran the initdb chain, no ERROR ($($errs.Count))"
  $null = PsqlText "DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN CREATE ROLE ob_app_memory LOGIN PASSWORD '$appPw' NOSUPERUSER NOBYPASSRLS IN ROLE service_role; END IF; END `$`$;"
  foreach ($n in @('420-init-request-boundary.sql', '460-init-boundary-digest.sql', '580-init-boundary-ideas.sql', '480-init-owner-private-view.sql')) {
    $m = @($chain | Where-Object { $_[1] -eq $n })
    if ($m.Count -eq 1) { $null = PsqlFile (Join-Path $dockerDir $m[0][0]); Check ($script:rc -eq 0) "$n run again after ob_app_memory exists" }
  }
  Check ((PsqlText "SELECT (to_regclass('public.inlet_connection_mail') IS NOT NULL)::text").Trim() -eq 'true') 'slot 470 is in the chain (the view inlet_connection_mail exists)'

  # ---------------------------------------------------------------- synthetic rows (the door lab's, plus this item's)
  $o = PsqlText (Get-Content -Raw (Join-Path $ct 'rest-door-fixtures.sql'))
  Check ($script:rc -eq 0 -and $o -notmatch 'ERROR') 'the door lab fixtures applied'
  $plant = @'
DO $$
DECLARE e1 BIGINT := (SELECT v::bigint FROM lab.seed WHERE k = 'entity_id'); t BIGINT;
BEGIN
  -- the live shape: an expired gmail thought, label brain/keep-short-term, the operator's connection, linked to an entity
  INSERT INTO public.thoughts (content, metadata, exposure, user_id)
    VALUES ('lab expired labelled mail', '{"source":"gmail","gmail_id":"lab-gmail-linked","email_date":"2001-01-01","exposure":"ops","inlet_connection":"gmail","gmail_labels":["brain/keep-short-term"]}', 'ops', 'lab-operator') RETURNING id INTO t;
  INSERT INTO public.thought_entities (thought_id, entity_id, mention_role, source) VALUES (t, e1, 'mentioned', 'lab');
  INSERT INTO lab.seed VALUES ('prune_linked_id', t::text);
  -- what the role must NOT read: another user's mail (same connection id), a vault-connection note, a gmail thought on the
  -- personal plane, and (already seeded) an ops thought and a personal thought of the operator
  -- slot 470's guard refuses a row whose owner is not its connection's owner, so this one is planted with the table's user triggers off (lab only)
  ALTER TABLE public.thoughts DISABLE TRIGGER USER;
  INSERT INTO public.thoughts (content, metadata, exposure, user_id)
    VALUES ('lab other users mail', '{"source":"gmail","gmail_id":"lab-gmail-other","email_date":"2001-01-01","exposure":"ops","inlet_connection":"gmail","gmail_labels":["brain/keep-short-term"]}', 'ops', 'lab-other');
  ALTER TABLE public.thoughts ENABLE TRIGGER USER;
  INSERT INTO public.thoughts (content, metadata, exposure, user_id)
    VALUES ('lab a vault note', '{"source":"obsidian","exposure":"ops","inlet_connection":"vault"}', 'ops', 'lab-operator');
  INSERT INTO public.thoughts (content, metadata, exposure, user_id)
    VALUES ('lab personal-plane mail', '{"source":"gmail","gmail_id":"lab-gmail-priv","email_date":"2001-01-01","exposure":"personal","inlet_connection":"gmail"}', 'personal', 'lab-operator');
END $$;
'@
  $o = PsqlText $plant
  Check ($script:rc -eq 0 -and $o -notmatch 'ERROR') "planted: an expired entity-linked labelled gmail thought, and four thoughts the role must not read$(if ($script:rc -ne 0) { ": $o" })"
  $tot = [int](PsqlText 'SELECT count(*) FROM public.thoughts').Trim()
  $viewN = [int](PsqlText 'SELECT count(*) FROM public.inlet_connection_mail').Trim()
  Write-Host "    thoughts total $tot, rows of inlet_connection_mail (superuser's count) $viewN"
  Check ($tot -gt $viewN -and $viewN -ge 2) "the planted corpus has rows outside the view ($tot thoughts, $viewN in the view)"

  # ---------------------------------------------------------------- BASE door file (the defect)
  Write-Host '[A] RED: the base door file'
  $baseFile = Join-Path $work 'init-rest-door-auth.base.sql'
  $baseText = (& git -C $ob1 show "${BaseSha}:docker/init-rest-door-auth.sql") -join "`n"
  [System.IO.File]::WriteAllText($baseFile, $baseText + "`n", (New-Object System.Text.UTF8Encoding $false))
  $o = PsqlFile $baseFile
  Check ($script:rc -eq 0) "the BASE (${BaseSha}) init-rest-door-auth.sql ran (exit $($script:rc))"
  $red = PsqlText $delSql
  Save 'red-delete.txt' $red
  Check ($red -match '42501|permission denied for table thoughts') "RED: with the base the prune's delete of the linked, expired thought is refused: $(($red -split "`n" | Select-Object -First 2) -join ' / ')"
  $thoughtPrivBase = (PsqlText "SELECT has_table_privilege('ob_rest_gmail_prune','public.thoughts','SELECT')::text").Trim()
  Check ($thoughtPrivBase -eq 'false') 'RED: the base gives the prune role no SELECT on thoughts'

  # ---------------------------------------------------------------- snapshot, this tree's file twice, snapshot
  $snapSql = @'
SELECT 'grant ' || grantee || ' ' || table_name || ' ' || privilege_type FROM information_schema.role_table_grants
 WHERE grantee ~ '^ob_rest_' AND grantee <> 'ob_rest_gmail_prune' AND table_schema = 'public'
UNION ALL
SELECT 'policy ' || policyname || ' ' || tablename || ' ' || roles::text || ' ' || cmd || ' ' || permissive || ' ' || coalesce(qual, '') || ' | ' || coalesce(with_check, '')
  FROM pg_policies WHERE roles::text ~ 'ob_rest_' AND NOT (roles::text ~ 'ob_rest_gmail_prune')
UNION ALL
SELECT 'exec ' || r.rolname || ' ' || p.oid::regprocedure::text FROM pg_roles r CROSS JOIN pg_proc p
 WHERE r.rolname ~ '^ob_rest_' AND r.rolname <> 'ob_rest_gmail_prune' AND p.pronamespace = 'public'::regnamespace AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
UNION ALL
SELECT 'column ' || grantee || ' ' || table_name || '.' || column_name || ' ' || privilege_type FROM information_schema.column_privileges
 WHERE grantee ~ '^ob_rest_' AND grantee <> 'ob_rest_gmail_prune' AND table_schema = 'public'
ORDER BY 1;
'@
  $ownSql = @'
SELECT 'grant ' || table_name || ' ' || privilege_type FROM information_schema.role_table_grants WHERE grantee = 'ob_rest_gmail_prune' AND table_schema = 'public'
UNION ALL SELECT 'policy ' || policyname || ' ' || tablename || ' ' || cmd || ' ' || coalesce(qual, '') FROM pg_policies WHERE roles::text ~ 'ob_rest_gmail_prune'
UNION ALL SELECT 'column ' || table_name || '.' || column_name || ' ' || privilege_type FROM information_schema.column_privileges WHERE grantee = 'ob_rest_gmail_prune' AND table_schema = 'public' AND table_name = 'thoughts'
UNION ALL SELECT 'exec ' || p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege('ob_rest_gmail_prune', p.oid, 'EXECUTE')
ORDER BY 1;
'@
  $snapBefore = PsqlText $snapSql
  $ownBefore = PsqlText $ownSql
  Save 'others-before.txt' $snapBefore; Save 'prune-before.txt' $ownBefore
  Write-Host '[C] this tree: init-rest-door-auth.sql twice'
  $newFile = Join-Path $dockerDir 'init-rest-door-auth.sql'
  $o1 = PsqlFile $newFile; $rc1 = $script:rc; Save 'door-run1.log' $o1
  Check ($rc1 -eq 0) "this tree's init-rest-door-auth.sql ran (exit $rc1)"
  $own1 = PsqlText $ownSql
  $o2 = PsqlFile $newFile; $rc2 = $script:rc; Save 'door-run2.log' $o2
  Check ($rc2 -eq 0) "and a second time (exit $rc2)"
  $own2 = PsqlText $ownSql
  Save 'prune-after.txt' $own2
  $wantOwn = @('column thoughts.id SELECT', 'policy rest_door_prune_thoughts_inlet_mail thoughts SELECT rest_prune_thought_ok(id)', 'exec rest_prune_thought_ok(bigint)')
  $gotNew = @(($own2 -split "`n") | Where-Object { $_ -and ($ownBefore -split "`n") -notcontains $_ })
  Check (($own1 -eq $own2)) '[C] the prune role holds the same grants, policy and functions after run 2 as after run 1'
  Check (@($wantOwn | Where-Object { $g = $_; -not (@($gotNew) | Where-Object { $_ -eq $g }) }).Count -eq 0 -and $gotNew.Count -eq $wantOwn.Count) "[C] what the prune role gained is exactly: SELECT (id) on thoughts, the one policy, EXECUTE of rest_prune_thought_ok ($($gotNew -join '; '))"
  $lostOwn = @(($ownBefore -split "`n") | Where-Object { $_ -and ($own2 -split "`n") -notcontains $_ })
  Check ($lostOwn.Count -eq 0) "[C] and lost nothing ($($lostOwn.Count))"
  $snapAfter = PsqlText $snapSql
  Save 'others-after.txt' $snapAfter
  Check ($snapBefore -eq $snapAfter -and $snapBefore.Length -gt 100) "[D] every other door role's table grants, column grants, policies and function EXECUTE are identical before and after ($((($snapBefore -split "`n") | Where-Object { $_ }).Count) lines compared)"
  $polCount = [int](PsqlText "SELECT count(*) FROM pg_policies WHERE tablename = 'thoughts' AND roles::text ~ 'ob_rest_gmail_prune'").Trim()
  Check ($polCount -eq 1) "[C] exactly one thoughts policy names the prune role ($polCount)"

  # ---------------------------------------------------------------- A green
  Write-Host '[A] GREEN: this tree'
  $green = PsqlText $delSql
  Save 'green-delete.txt' $green
  Check ( $green -match 'touched=true' -and $green -notmatch 'ERROR|42501') "GREEN: the prune's delete succeeds and the entity touch ran: $(($green -split "`n") -join ' / ')"

  # ---------------------------------------------------------------- B the read bound (counts only)
  Write-Host '[B] the read bound (counts)'
  # the role may read only thoughts.id, so the category counts are taken by the superuser over the ids the role could see
  $boundSql = @'
BEGIN;
SET LOCAL ROLE ob_rest_gmail_prune;
CREATE TEMP TABLE visible AS SELECT id FROM public.thoughts;
CREATE TEMP TABLE viewids AS SELECT id FROM public.inlet_connection_mail;
RESET ROLE;
SELECT 'all_thoughts=' || count(*) FROM visible;
SELECT 'view_rows=' || count(*) FROM viewids;
SELECT 'outside_view=' || count(*) FROM visible v WHERE v.id NOT IN (SELECT id FROM viewids);
SELECT 'other_users=' || count(*) FROM visible v JOIN public.thoughts t ON t.id = v.id WHERE t.user_id IS DISTINCT FROM 'lab-operator';
SELECT 'non_gmail=' || count(*) FROM visible v JOIN public.thoughts t ON t.id = v.id WHERE t.metadata ->> 'source' IS DISTINCT FROM 'gmail';
SELECT 'private_plane=' || count(*) FROM visible v JOIN public.thoughts t ON t.id = v.id WHERE t.exposure IS DISTINCT FROM 'ops';
SELECT 'other_connection=' || count(*) FROM visible v JOIN public.thoughts t ON t.id = v.id WHERE coalesce(t.metadata ->> 'inlet_connection', 'gmail') <> 'gmail';
ROLLBACK;
'@
  $b = @{}
  foreach ($l in ((PsqlText $boundSql) -split "`n")) { if ($l -match '^([a-z_]+)=(\d+)$') { $b[$Matches[1]] = [int]$Matches[2] } }
  Save 'bound-counts.txt' (($b.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join "`n")
  Write-Host "    as the prune role: $(($b.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ' ')  (superuser: thoughts $tot, view $viewN)"
  Check ($b.ContainsKey('all_thoughts') -and $b['all_thoughts'] -eq $b['view_rows'] -and $b['view_rows'] -eq $viewN) "[B] the role reads exactly the rows of inlet_connection_mail ($($b['all_thoughts']) of $tot thoughts)"
  Check ($b['all_thoughts'] -lt $tot) "[B] ... and fewer than the whole table ($($b['all_thoughts']) < $tot)"
  Check ($b['outside_view'] -eq 0) "[B] no readable thought is outside the view's set ($($b['outside_view']))"
  Check ($b['other_users'] -eq 0) "[B] no other user's mail ($($b['other_users']))"
  Check ($b['non_gmail'] -eq 0) "[B] no non-gmail thought ($($b['non_gmail']))"
  Check ($b['private_plane'] -eq 0) "[B] no private-plane thought ($($b['private_plane']))"
  Check ($b['other_connection'] -eq 0) "[B] no other connection's thought ($($b['other_connection']))"
  # [B2] the column bound: SELECT (id) only
  $tblPriv = (PsqlText "SELECT has_table_privilege('ob_rest_gmail_prune','public.thoughts','SELECT')::text || ' ' || has_column_privilege('ob_rest_gmail_prune','public.thoughts','id','SELECT')::text || ' ' || has_column_privilege('ob_rest_gmail_prune','public.thoughts','user_id','SELECT')::text || ' ' || has_column_privilege('ob_rest_gmail_prune','public.thoughts','embedding','SELECT')::text").Trim()
  Check ($tblPriv -eq 'false true false false') "[B2] table-level SELECT on thoughts is false; column SELECT: id true, user_id false, embedding false ($tblPriv)"
  $anyCol = (PsqlText "SELECT count(*) FROM pg_attribute a WHERE a.attrelid = 'public.thoughts'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('ob_rest_gmail_prune', a.attrelid, a.attnum, 'SELECT')").Trim()
  Check ($anyCol -eq '1') "[B2] exactly one column of thoughts is readable by the role ($anyCol)"
  foreach ($q in @('SELECT user_id FROM public.thoughts LIMIT 1', 'SELECT * FROM public.thoughts LIMIT 1', 'SELECT id FROM public.thoughts WHERE user_id IS NOT NULL')) {
    $cr = PsqlText "BEGIN; SET LOCAL ROLE ob_rest_gmail_prune; $q; ROLLBACK;"
    Check ($cr -match 'permission denied for table thoughts') "[B2] as the role, '$q' is refused 42501 ($(($cr -split "`n") | Select-Object -First 1))"
  }
  $fnSc = (PsqlText "SELECT has_function_privilege('service_role','public.rest_prune_thought_ok(bigint)','EXECUTE')::text || ' ' || has_function_privilege('public','public.rest_prune_thought_ok(bigint)','EXECUTE')::text || ' ' || has_function_privilege('ob_rest_gmail_prune','public.rest_prune_thought_ok(bigint)','EXECUTE')::text").Trim()
  Check ($fnSc -eq 'false false true') "[B2] rest_prune_thought_ok: not executable by service_role or PUBLIC, executable by the prune role ($fnSc)"
  # a direct DELETE / UPDATE / INSERT on thoughts is still refused (the grant is SELECT only)
  $w1 = PsqlText "BEGIN; SET LOCAL ROLE ob_rest_gmail_prune; DELETE FROM public.thoughts WHERE false; ROLLBACK;"
  Check ($w1 -match 'permission denied') "[B] a direct DELETE on thoughts is still refused for the role ($(($w1 -split "`n") | Select-Object -First 1))"

  # ---------------------------------------------------------------- E mutation
  Write-Host '[E] mutation: drop the policy'
  $null = PsqlText 'DROP POLICY rest_door_prune_thoughts_inlet_mail ON public.thoughts'
  $mut = PsqlText $delSql
  Save 'mutation-delete.txt' $mut
  # the SELECT grant stays, so RLS (no policy) hides every thought: the delete itself goes through but the entity touch finds nothing
  Check (($mut -match 'ERROR|42501') -or ($mut -match 'touched=false')) "[E] without the policy the fix is gone (refused, or the entity touch no longer runs): $(($mut -split "`n" | Select-Object -First 1))"
  $mutN = (PsqlText "BEGIN; SET LOCAL ROLE ob_rest_gmail_prune; SELECT 'n=' || count(*) FROM public.thoughts; ROLLBACK;").Trim()
  Check ($mutN -match 'n=0') "[E] and the role then reads 0 thoughts ($mutN)"
  $o3 = PsqlFile $newFile
  $back = PsqlText $delSql
  Check ($script:rc -eq 0 -and $back -match 'touched=true') '[E] a re-run of the file puts the policy back and the delete succeeds again'
}
finally {
  if (-not $Keep) {
    if ($dbMade) { $null = Dk rm -f $db }
    if ($netMade) { $null = Dk network rm $net }
    Remove-Item -Recurse -Force $stage, $work -ErrorAction SilentlyContinue
    $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}').Trim()
    $leftN = (Dk network ls --filter "label=$label" --format '{{.Name}}').Trim()
    Check (-not $left -and -not $leftN) 'zero leftovers (no labelled container or network)'
  }
}
Write-Host "== done: $script:fail failure(s); OB1 $sha"
exit $(if ($script:fail) { 1 } else { 0 })

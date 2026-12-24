# rehearse-flag-once.ps1 - rw-flag-once (slot 823) rehearsed at 10,000 rows on a THROWAWAY Postgres, the step the operator will run later.
#
#   powershell -NoProfile -File OB1\docker\workbench\contract-test\rehearse-flag-once.ps1 -Subnet <x.y.z.0/24> [-Rows 10000] [-Evidence <dir>]
#
# What it does (nothing here touches the stack: one database container, one --internal network on the pinned subnet, no published
# port, no ai-stack_* / open-brain_* network, no :local image, --cpus 2 --memory 2g, all removed at the end):
#   1. stages the REAL initdb chain from docker-compose.yml WITHOUT slot 823 (the state of every existing database) and starts it
#   2. plants -Rows flags the way a used database would have them: most single, ~10% of the person/item groups doubled or tripled
#      (open), some withdrawn history, several owners, three kinds
#   3. takes the numbers a person would want first (open flags, groups with more than one open flag)
#   4. runs init-flag-once.sql (psql -f, as the operator will), timed; prints its NOTICE line; runs it again, timed
#   5. checks: no row deleted, the oldest open of every group is the one still open, no note / reason / place changed, the check
#      script says OK, and a direct second open row is refused by the index
#   6. times, on the 10,000 rows with the index: 1,000 inserts the way the server sends them (ON CONFLICT ... DO NOTHING), the
#      read-back, and the list queries (own flags; item_ids of 100; a page with a marker) with EXPLAIN (ANALYZE) summaries
# Exit 0 = every check passed. The timings are printed, not asserted (a loaded host proves nothing; docker must answer < 3 s first).
param(
  [string]$Subnet = '',
  [int]$Rows = 10000,
  [string]$Evidence = '',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b'
)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { Write-Host "REFUSED: $w"; exit 2 }
if ($Subnet -match '^(10\.250\.97\.|10\.251\.88\.|192\.168\.)') { Write-Host "REFUSED: $Subnet is a subnet this host keeps"; exit 2 }
$run = (Split-HarnessSubnet $Subnet).run
$ct = $PSScriptRoot
$dockerDir = Split-Path -Parent (Split-Path -Parent $ct)
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$P = "flagonce-$rand"
$net = "$P-net"; $db = "$P-db"
$label = "ai-stack.harness.owner=wt-rw-flag-once"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$stage = Join-Path $env:TEMP "$P-initdb"
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "$P-evidence" }
New-Item -ItemType Directory -Force $Evidence | Out-Null
$script:fail = 0; $script:log = @()
function Out-Line([string]$m) { Write-Host $m; $script:log += $m }
function Pass([string]$m) { Out-Line "  PASS  $m" }
function Fail([string]$m) { Out-Line "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Dk { $o = & docker @args 2>&1 | Out-String; $script:rc = $LASTEXITCODE; return $o }
function Psql([string]$sql) { Dk exec $db psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -tA -c $sql }

$t0 = Get-Date
$null = Dk version
if (((Get-Date) - $t0).TotalSeconds -gt 3) { Out-Line "docker took $([int](((Get-Date) - $t0).TotalSeconds)) s to answer: the host is loaded; stop here and try later"; exit 3 }
try {
  Out-Line "== rehearsal of slot 823 at $Rows rows ($P)"
  $compose = Get-Content -Raw (Join-Path $dockerDir 'docker-compose.yml')
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  New-Item -ItemType Directory -Force $stage | Out-Null
  $n = 0
  foreach ($m in $rx.Matches($compose)) {
    if ($m.Groups[2].Value -eq '823-init-flag-once.sql') { continue } # the state of an existing database: everything but 823
    Copy-Item (Join-Path $dockerDir $m.Groups[1].Value) (Join-Path $stage $m.Groups[2].Value); $n++
  }
  Out-Line "chain staged without 823: $n migrations"
  $null = Dk network create --driver bridge --internal --subnet $run --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $run)"
  if ($script:rc -ne 0) { throw 'network' }
  $null = Dk run -d --name $db --label $label --network $net --cpus 2 --memory 2g -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  Check ($script:rc -eq 0) 'database container started (--cpus 2 --memory 2g)'
  for ($i = 0; $i -lt 150; $i++) { if ((Dk logs $db) -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $errs = @(((Dk logs $db) -split "`n") | Where-Object { $_ -match 'ERROR:' })
  Check ($errs.Count -eq 0) "initdb logged no ERROR ($($errs.Count))"
  Check ((Psql "select to_regclass('public.uq_user_flags_one_open') is null").Trim() -eq 't') 'the state before: no index (as on a live database that has not had the step)'

  # 2. plant: person p0..p39, items drawn from 3 kinds x 400 ids; the rule (groups doubled or tripled) on ~10% of the groups
  $plant = @"
WITH g AS (
  SELECT n,
         'rehearse-p' || (n % 40) AS owner_sub,
         (ARRAY['source','claim','reference'])[1 + (n % 3)] AS kind,
         md5('item' || (n % 1200))::uuid AS item,
         CASE WHEN n % 10 = 0 THEN 'withdrawn' ELSE 'open' END AS st
    FROM generate_series(1, $Rows) n)
INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, note, from_kind, from_ref, state, created_at, updated_at)
SELECT owner_sub, owner_sub, kind, item, (ARRAY['wrong_claim','low_quality','duplicate','outdated','broken_link','other'])[1 + (n % 6)],
       'note ' || n, 'source', md5('from' || n)::uuid::text, st,
       timestamptz '2026-10-01 00:00:00+00' + (n || ' minutes')::interval, timestamptz '2026-10-01 00:00:00+00' + (n || ' minutes')::interval
  FROM g;
"@
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c $plant
  Check ($script:rc -eq 0) "planted $Rows flags"
  $total = [int](Psql 'select count(*) from public.user_flags').Trim()
  $open0 = [int](Psql "select count(*) from public.user_flags where state = 'open'").Trim()
  $grp0 = [int](Psql "select count(*) from (select 1 from public.user_flags where state = 'open' group by owner_sub, item_kind, item_id having count(*) > 1) d").Trim()
  Out-Line "before: $total rows, $open0 open, $grp0 person/item groups with more than one open flag"
  Check ($total -eq $Rows -and $grp0 -gt 0) 'the plant has rows and has doubled groups'
  $keep0 = (Psql "select md5(string_agg(id::text, ',' order by id)) from (select distinct on (owner_sub, item_kind, item_id) id from public.user_flags where state = 'open' order by owner_sub, item_kind, item_id, created_at, id) k").Trim()
  $text0 = (Psql 'select md5(string_agg(id::text || note || reason || from_ref || from_kind || created_at::text, ''|'' order by id)) from public.user_flags').Trim()

  # 4. the step, as the operator runs it
  $null = Dk cp (Join-Path $dockerDir 'init-flag-once.sql') "${db}:/tmp/init-823.sql"
  $null = Dk cp (Join-Path $dockerDir 'check-flag-once.sql') "${db}:/tmp/check-823.sql"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $o = Dk exec $db sh -c 'psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -f /tmp/init-823.sql 2>&1'
  $sw.Stop()
  Check ($script:rc -eq 0) "init-flag-once.sql ran at $Rows rows in $([int]$sw.ElapsedMilliseconds) ms (the table is locked against writes for about that long)"
  $notice = (($o -split "`n") | Where-Object { $_ -match 'flag-once' }) -join ' '
  Out-Line "  printed: $notice"
  Check ($notice -match "$grp0 person/item group") 'the printed group count is the one counted before'
  $sw.Restart(); $o2 = Dk exec $db sh -c 'psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -f /tmp/init-823.sql 2>&1'; $sw.Stop()
  Check (($script:rc -eq 0) -and ($o2 -match '0 person/item group\(s\).*0 extra open flag\(s\) withdrawn')) "a second run: 0 / 0 in $([int]$sw.ElapsedMilliseconds) ms"

  # 5. checks
  Check ([int](Psql 'select count(*) from public.user_flags').Trim() -eq $total) 'no row deleted'
  Check ((Psql 'select md5(string_agg(id::text || note || reason || from_ref || from_kind || created_at::text, ''|'' order by id)) from public.user_flags').Trim() -eq $text0) 'no note, reason, place or creation time changed'
  Check ((Psql "select count(*) from (select 1 from public.user_flags where state = 'open' group by owner_sub, item_kind, item_id having count(*) > 1) d").Trim() -eq '0') 'no person/item group holds two open flags'
  $stillOpen = (Psql "select md5(string_agg(id::text, ',' order by id)) from public.user_flags where state = 'open'").Trim()
  Check ($stillOpen -eq $keep0) 'the open flags now are exactly the OLDEST open flag of each group (as picked before the step)'
  $chk = (Dk exec $db psql -U postgres -d openbrain -X -tA -f /tmp/check-823.sql) -join "`n"
  Check ($chk -match 'check: OK') 'check-flag-once.sql: OK'
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "insert into public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, from_kind, from_ref) select owner_sub, actor_sub, item_kind, item_id, 'other', 'source', from_ref from public.user_flags where state = 'open' limit 1"
  Check ($script:rc -ne 0) 'a direct second open row is refused by the index'

  # 6. timings with the index
  $ins = "DO `$`$ DECLARE t0 timestamptz := clock_timestamp(); i int; c int := 0; BEGIN FOR i IN 1..1000 LOOP INSERT INTO public.user_flags (owner_sub, actor_sub, item_kind, item_id, reason, note, from_kind, from_ref) VALUES ('rehearse-ins' || (i % 50), 'x', 'source', md5('ins' || (i % 700))::uuid, 'other', '', 'source', 'r') ON CONFLICT (owner_sub, item_kind, item_id) WHERE state = 'open' DO NOTHING; IF FOUND THEN c := c + 1; END IF; END LOOP; RAISE NOTICE 'inserts: 1000 statements, % new, % ms', c, round(extract(milliseconds from clock_timestamp() - t0)::numeric, 1); END `$`$;"
  $o = Dk exec $db psql -U postgres -d openbrain -X -v ON_ERROR_STOP=1 -c $ins
  Out-Line "  $((($o -split "`n") | Where-Object { $_ -match 'inserts:' }) -join ' ')"
  Check ($script:rc -eq 0) '1000 ON CONFLICT inserts ran (new and conflicting)'
  $qs = @(
    @('own list, newest first, limit 100', "select id from public.user_flags where owner_sub = 'rehearse-p7' order by created_at desc, id limit 100"),
    @('item_ids of 100, kind source', "select id from public.user_flags where owner_sub = 'rehearse-p7' and item_kind = 'source' and item_id = any(array(select md5('item' || g)::uuid from generate_series(1,100) g)) order by created_at desc, id limit 101"),
    @('a page after a marker', "select id from public.user_flags where owner_sub = 'rehearse-p7' and (created_at < timestamptz '2026-10-05 00:00:00+00' or (created_at = timestamptz '2026-10-05 00:00:00+00' and id > '00000000-0000-0000-0000-000000000000'::uuid)) order by created_at desc, id limit 101"),
    @('the read-back of the existing flag', "select id from public.user_flags where owner_sub = 'rehearse-p7' and item_kind = 'source' and item_id = md5('item1')::uuid and state = 'open' order by created_at, id limit 1"))
  foreach ($q in $qs) {
    $e = Dk exec $db psql -U postgres -d openbrain -X -tA -c ("explain (analyze, buffers off, summary on) " + $q[1])
    $line = (($e -split "`n") | Where-Object { $_ -match 'Execution Time|Index|Seq Scan|Bitmap' } | Select-Object -First 3) -join ' | '
    Out-Line "  $($q[0]): $($line -replace '\s+',' ')"
  }
} catch {
  Fail "the rehearsal stopped: $_"
} finally {
  $null = Dk rm -f -v $db
  $null = Dk network rm $net
  if (Test-Path $stage) { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue }
  $left = (Dk ps -a --filter "label=$label" --format '{{.Names}}' | Out-String).Trim()
  $leftNet = (Dk network ls --filter "label=$label" --format '{{.Name}}' | Out-String).Trim()
  Check ((-not ($left -match $P)) -and (-not ($leftNet -match $P))) "nothing of this rehearsal is left ($left $leftNet)"
  [System.IO.File]::WriteAllText((Join-Path $Evidence 'rehearsal.log'), ($script:log -join "`n"), (New-Object System.Text.UTF8Encoding $false))
  Out-Line "== $(if ($script:fail) { "FAILED ($($script:fail))" } else { 'ALL PASSED' }); evidence: $Evidence"
}
exit $(if ($script:fail) { 1 } else { 0 })

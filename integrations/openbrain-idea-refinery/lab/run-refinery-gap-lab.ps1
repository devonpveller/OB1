# run-refinery-gap-lab.ps1 - rw-boundary-brainstorm's lab (from the tester's attempt-1 lab, t-bbrain): the REAL refinery index.ts against the
# REAL research service, a lab database with the full initdb chain, stub pages on a documentation range, all on one
# --internal network labelled ai-stack.harness.owner=<Id>. Reuses the test image the boundary lab built
# (openbrain-research-test:wt-<item>: run run-boundary-e2e.ps1 -KeepImage first). Tears down exactly what it made.
#   powershell -NoProfile -File OB1\integrations\openbrain-idea-refinery\lab\run-refinery-gap-lab.ps1 -Evidence <dir>
param(
  [string]$Id = 'wt-rw-boundary-brainstorm-int',
  [string]$Image = 'openbrain-research-test:wt-rw-boundary-brainstorm',
  [string]$PgImage = 'pgvector/pgvector:pg16@sha256:ccc6e83d6e35e931dc7c5def2022729d5a6c370318d099181995567ff1fb4d6b',
  [string]$Evidence = '',
  [string]$Subnet = '198.51.100.0/24'
)
$ErrorActionPreference = 'Continue'
$label = "ai-stack.harness.owner=$Id"
$labDir = $PSScriptRoot
$refDir = Split-Path -Parent $labDir
$ob1 = Split-Path -Parent (Split-Path -Parent $refDir)
$dockerDir = Join-Path $ob1 'docker'
$rand = -join ((48..57 + 97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
$net = "rwbbr-net-$rand"; $db = "rwbbr-db-$rand"; $pages = "rwbbr-pages-$rand"
$pw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$appPw = -join ((48..57 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$stage = Join-Path $env:TEMP "rwbbr-initdb-$rand"
if (-not $Evidence) { $Evidence = Join-Path $env:TEMP "rwbbr-evidence-$rand" }
New-Item -ItemType Directory -Force $Evidence | Out-Null
$script:fail = 0
function Pass([string]$m) { Write-Host "  PASS  $m" }
function Fail([string]$m) { Write-Host "  FAIL  $m"; $script:fail++ }
function Check([bool]$ok, [string]$m) { if ($ok) { Pass $m } else { Fail $m } }
function Dk { $o = (& docker @args 2>&1 | ForEach-Object { "$_" }) -join "`n"; $script:rc = $LASTEXITCODE; return $o }
function Save([string]$name, [string]$text) { [System.IO.File]::WriteAllText((Join-Path $Evidence $name), $text, (New-Object System.Text.UTF8Encoding $false)) }
function LocalSnapshot { (Dk images --filter 'reference=*:local' --format '{{.Repository}}:{{.Tag}} {{.ID}}' | Out-String).Trim() -split "`r?`n" | Sort-Object }
$localBefore = LocalSnapshot
$made = @{ net = $false; containers = @() }
Write-Host "== refinery gap lab  owner=$Id  net=$net  image=$Image"
try {
  $null = Dk image inspect $Image
  if ($script:rc -ne 0) { Fail "$Image missing"; throw 'image' }
  New-Item -ItemType Directory -Force $stage | Out-Null
  $cf = Join-Path $dockerDir 'docker-compose.yml'
  $compose = (@(Get-Content $cf) | ForEach-Object { $_ -replace '(^|\s)#.*$', '' }) -join "`n"
  $rx = [regex]'(\.{1,2}/[A-Za-z0-9_./-]+\.sql):/docker-entrypoint-initdb\.d/([0-9]{3}-[a-z0-9.-]+\.sql)'
  $chain = @($rx.Matches($compose) | ForEach-Object { , @($_.Groups[1].Value, $_.Groups[2].Value) })
  foreach ($m in $chain) { Copy-Item (Join-Path $dockerDir $m[0]) (Join-Path $stage $m[1]) }
  Check ($chain.Count -ge 50) "staged $($chain.Count) migrations"
  $null = Dk network create --driver bridge --internal --subnet $Subnet --label $label $net
  Check ($script:rc -eq 0) "network $net (internal, $Subnet)"
  if ($script:rc -ne 0) { throw 'net' }
  $made.net = $true
  $o = Dk run -d --name $db --label $label --network $net -e "POSTGRES_PASSWORD=$pw" -e POSTGRES_DB=openbrain -v "${stage}:/docker-entrypoint-initdb.d:ro" $PgImage
  if ($script:rc -ne 0) { Fail "db: $o"; throw 'db' }
  $made.containers += $db
  for ($i = 0; $i -lt 150; $i++) { $logs = Dk logs $db; if ($logs -match 'PostgreSQL init process complete') { break }; Start-Sleep -Seconds 2 }
  $logs = Dk logs $db
  Save 'initdb.log' $logs
  Check ($logs -match 'PostgreSQL init process complete') 'initdb chain complete'
  Check (@(($logs -split "`n") | Where-Object { $_ -match 'ERROR:' }).Count -eq 0) 'initdb logged no ERROR'
  for ($i = 0; $i -lt 60; $i++) { $null = Dk exec $db pg_isready -h 127.0.0.1 -U postgres -d openbrain; if ($script:rc -eq 0) { break }; Start-Sleep -Seconds 2 }
  $null = Dk exec $db psql -U postgres -d openbrain -X -q -v ON_ERROR_STOP=1 -c "DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ob_app_memory') THEN CREATE ROLE ob_app_memory LOGIN NOSUPERUSER NOBYPASSRLS IN ROLE service_role; END IF; END `$`$; ALTER ROLE ob_app_memory LOGIN PASSWORD '$appPw'"
  Check ($script:rc -eq 0) 'ob_app_memory (production shape)'
  $null = Dk cp (Join-Path $dockerDir 'init-request-boundary.sql') "${db}:/tmp/b-init0.sql"
  $o = Dk exec $db psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -q -f /tmp/b-init0.sql
  Check ($script:rc -eq 0) "420 re-run (grants)"
  $null = Dk cp (Join-Path $dockerDir 'init-boundary-digest.sql') "${db}:/tmp/s460.sql"
  $o = Dk exec $db psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -q -f /tmp/s460.sql
  Check ($script:rc -eq 0) "460 re-run after the role exists (handback_deliver grant, as production)"
  $null = Dk cp (Join-Path $dockerDir 'init-handback-result.sql') "${db}:/tmp/s798.sql"
  $o = Dk exec $db psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -q -f /tmp/s798.sql
  Check ($script:rc -eq 0) "798 re-run after the role exists (handback_result_visible grant, as production)"
  . (Join-Path $dockerDir 'workbench\contract-test\run-owner-slot.ps1'); Use-RunOwnerSlot $db $dockerDir
  $null = Dk cp (Join-Path $dockerDir 'init-research-start.sql') "${db}:/tmp/s540.sql"
  $o = Dk exec $db psql -v ON_ERROR_STOP=1 -U postgres -d openbrain -X -q -f /tmp/s540.sql
  Check ($script:rc -eq 0) "540 re-run after 420 (production order)"
  $o = Dk run -d --name $pages --label $label --network $net --network-alias news.example.org --network-alias blog.example.org -e PORT=8080 $Image deno run --allow-net --allow-env --allow-read fixtures/boundary-lab-pages.ts
  if ($script:rc -eq 0) { $made.containers += $pages } else { Fail "pages: $o" }
  Start-Sleep -Seconds 3
  $o = Dk run --rm --label $label --network $net -v "${refDir}:/refinery:ro" -v "${labDir}:/lab:ro" `
    -e "BND_E2E_DB_HOST=$db" -e BND_E2E_PAGES_PORT=8080 -e "BND_E2E_DB_PASSWORD=$pw" -e "BND_E2E_APP_PASSWORD=$appPw" -e REFINERY_DIR=/refinery -e NO_COLOR=1 `
    $Image deno test --unstable-net --allow-net --allow-env --allow-read --allow-run --no-lock --config /app/deno.json /lab/refinery-gap.lab.ts
  $trc = $script:rc
  $o = $o -replace [regex]::Escape($pw), '***' -replace [regex]::Escape($appPw), '***'
  Save 'refinery-gap-e2e.log' $o
  Write-Host $o
  Check ($trc -eq 0 -and $o -match 'ok \| 1 passed \| 0 failed') 'refinery gap e2e passed'
}
finally {
  Write-Host '[teardown]'
  foreach ($c in $made.containers) { $null = Dk rm -f -v $c }
  if ($made.net) { $null = Dk network rm $net }
  Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
  $left = @((Dk ps -a --filter "label=$label" --format '{{.Names}}') -split "`n" | Where-Object { $_ })
  Check ($left.Count -eq 0) "no container labelled $label left ($($left.Count))"
  $leftNet = @((Dk network ls --filter "label=$label" --format '{{.Name}}') -split "`n" | Where-Object { $_ })
  Check ($leftNet.Count -eq 0) "no network labelled $label left ($($leftNet.Count))"
  Check (-not (Compare-Object $localBefore (LocalSnapshot))) 'no :local image changed'
  Write-Host "== $(if ($script:fail) { "FAILED ($script:fail)" } else { 'ALL PASSED' })"
}
exit $script:fail

# Headless-Chromium e2e for the workbench app writing surface (rwr-doc-details-fid), in an isolated lab: an --internal docker network (no
# route out, no ai-stack_* network, no live container), a stub workbench, the app image under test, a
# headless Chrome and a node driver. It needs no plane lease (it mutates nothing outside its own lab).
#   .\e2e\run-details-e2e.ps1 -Image openbrain-workbench-app:wt-rwr-doc-details-fid -AxeJs <path to axe.min.js> [-Tag wt-rwr-doc-details-fid]
# axe-core is not part of the app: pass the file (npm pack axe-core, extract package/axe.min.js).
# Every container and the network are removed on the way out, pass or fail.
param(
  [Parameter(Mandatory = $true)][string]$Image,
  [Parameter(Mandatory = $true)][string]$AxeJs,
  [string]$Tag = "wt-rwr-doc-details-fid",
  [int]$TimeoutSec = 600,
  # rw-lab-throughput: the lab /24 (was hard-coded; harness-subnet.ps1 rules: exactly a /24 outside Docker's pools and 192.168/16).
  # Run `docker network ls` first and pick one no network overlaps.
  [string]$Subnet = "10.250.103.0/24",
  # rwr-doc-tools-panel: a folder the driver writes its screenshots into (doc-tools-<width>-<tool>.png); omit for none
  [string]$ShotsDir = ""
)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot '..\..\workbench\contract-test\harness-subnet.ps1')
$w = Test-HarnessSubnet $Subnet
if ($w) { throw "refusing: $w" }
$pfx = $Subnet -replace '\.0/24$', ''
if ($Image -notmatch ':wt-') { throw "refusing: the image must be a :wt-<id> test tag, got $Image" }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$axe = (Resolve-Path $AxeJs).Path
$net = "$Tag-lab"
$names = @("$Tag-stub", "$Tag-app", "$Tag-chrome", "$Tag-driver")
$labKey = -join ((1..48) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })
function Clean { $e = $ErrorActionPreference; $ErrorActionPreference = "Continue"; foreach ($n in $names) { docker rm -f $n 2>$null | Out-Null }; docker network rm $net 2>$null | Out-Null; $ErrorActionPreference = $e }
Clean
$code = 1
try {
  docker network create --internal --subnet $Subnet $net | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "could not create the lab network on $Subnet (another network may overlap it: pass a free -Subnet)" }
  docker run -d --name "$Tag-stub" --network $net --ip "$pfx.20" --network-alias stub -e LAB_KEY=$labKey -v "${here}:/lab:ro" node:22-slim node /lab/docs.stub.mjs | Out-Null
  docker run -d --name "$Tag-app" --network $net --ip "$pfx.10" -e WORKBENCH_URL=http://stub:9000 -e WORKBENCH_KEY=$labKey -e "WIKI_VIEWER_ALLOWED_HOSTS=$pfx.10" $Image | Out-Null
  docker run -d --name "$Tag-chrome" --network $net --ip "$pfx.30" chromedp/headless-shell:latest | Out-Null
  Start-Sleep -Seconds 6
  $shots = @()
  if ($ShotsDir) { New-Item -ItemType Directory -Force $ShotsDir | Out-Null; $shots = @("-v", "$((Resolve-Path $ShotsDir).Path):/shots") }
  docker run --rm --name "$Tag-driver" --network "container:$Tag-chrome" -e "APP_IP=$pfx.10" -e CH=127.0.0.1 -e LAB_KEY=$labKey `
    -v "${here}:/lab:ro" -v "${axe}:/axe/axe.min.js:ro" @shots node:22-slim timeout $TimeoutSec node /lab/details.e2e.mjs
  $code = $LASTEXITCODE
} finally {
  Clean
}
exit $code

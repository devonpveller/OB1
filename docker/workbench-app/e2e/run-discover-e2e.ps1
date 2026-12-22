# Headless-Chromium e2e for the workbench app Discover tab (rwr-lib-discover), in an isolated lab: an --internal docker network (no
# route out, no ai-stack_* network, no live container), a stub workbench, the app image under test, a headless Chrome and a node
# driver. It needs no plane lease (it mutates nothing outside its own lab).
#   .\e2e\run-discover-e2e.ps1 -Image openbrain-workbench-app:wt-rwr-lib-discover -AxeJs <path to axe.min.js> -Octet <free /24 of 10.250.x.0/24>
# axe-core is not part of the app: pass the file (npm pack axe-core@4.14.1, extract package/axe.min.js). 4.14.1 or newer: the e2e fails on an older one
# (in 4.10.2 the WCAG 2.5.3 rule label-content-name-mismatch is experimental and never runs).
# Every container and the network are removed on the way out, pass or fail.
param(
  [Parameter(Mandatory = $true)][string]$Image,
  [Parameter(Mandatory = $true)][string]$AxeJs,
  [string]$Tag = "wt-rwr-lib-discover",
  [string]$Owner = $Tag,  # the harness owner label on everything the lab creates (a tester passes their own id)
  [int]$TimeoutSec = 600,
  [ValidateRange(1,254)][int]$Octet = 118,  # the lab is 10.250.<Octet>.0/24: pick a free one (docker network ls first)
  [int]$StepBudgetMs = 0,                   # rwr-discover-bubble: override the e2e step budget (default 600); a tiny value proves the timed steps can go red
  [string]$ShotsDir = ""                    # rwr-discover-focus: an existing folder; the e2e writes its screenshots of the centre picture there (mounted at /shots)
)
$ErrorActionPreference = "Stop"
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
  docker network create --label "ai-stack.harness.owner=$Owner" --internal --subnet "10.250.${Octet}.0/24" $net | Out-Null
  docker run -d --label "ai-stack.harness.owner=$Owner" --name "$Tag-stub" --network $net --ip 10.250.${Octet}.20 --network-alias stub -e LAB_KEY=$labKey -v "${here}:/lab:ro" node:22-slim node /lab/discover.stub.mjs | Out-Null
  docker run -d --label "ai-stack.harness.owner=$Owner" --name "$Tag-app" --network $net --ip 10.250.${Octet}.10 -e WORKBENCH_URL=http://stub:9000 -e WORKBENCH_KEY=$labKey -e WIKI_VIEWER_ALLOWED_HOSTS=10.250.${Octet}.10 $Image | Out-Null
  docker run -d --label "ai-stack.harness.owner=$Owner" --name "$Tag-chrome" --network $net --ip 10.250.${Octet}.30 chromedp/headless-shell:latest | Out-Null
  Start-Sleep -Seconds 6
  $budget = @(); if ($StepBudgetMs -gt 0) { $budget = @("-e", "E2E_BUDGET_STEP=$StepBudgetMs") }
  $shots = @(); if ($ShotsDir) { $shots = @("-v", "$((Resolve-Path $ShotsDir).Path):/shots") }
  docker run --rm --label "ai-stack.harness.owner=$Owner" --name "$Tag-driver" --network "container:$Tag-chrome" -e APP_IP=10.250.${Octet}.10 -e CH=127.0.0.1 -e LAB_KEY=$labKey @budget `
    -v "${here}:/lab:ro" -v "${axe}:/axe/axe.min.js:ro" @shots node:22-slim timeout $TimeoutSec node /lab/discover.e2e.mjs
  $code = $LASTEXITCODE
} finally {
  Clean
}
exit $code

# Headless-Chromium e2e for the text check window (rw-research-text-check), in an isolated lab: an --internal docker network (no
# route out, no ai-stack_* network, no live container), a stub workbench, the app image under test, a headless Chrome and a node
# driver. It needs no plane lease (it mutates nothing outside its own lab).
#   .\e2e\run-textcheck-e2e.ps1 -Image openbrain-workbench-app:wt-rw-research-text-check -AxeJs <axe.min.js> -Mock <plan store research-text-check\mock.html> [-Out <folder for screenshots>]
# axe-core is not part of the app: pass the file (npm pack axe-core, extract package/axe.min.js). -Mock is the approved picture the
# window is measured against. Every container and the network are removed on the way out, pass or fail.
param(
  [Parameter(Mandatory = $true)][string]$Image,
  [Parameter(Mandatory = $true)][string]$AxeJs,
  [Parameter(Mandatory = $true)][string]$Mock,
  [string]$Out = "",
  [string]$Tag = "wt-rw-research-text-check",
  [string]$Owner = $Tag,  # the harness owner label on everything the lab creates (a tester passes their own id)
  [int]$TimeoutSec = 900,
  [ValidateRange(98,109)][int]$Octet = 104   # the lab is 10.250.<Octet>.0/24: pick a free one (docker network ls first)
)
$ErrorActionPreference = "Stop"
if ($Image -notmatch ':wt-') { throw "refusing: the image must be a :wt-<id> test tag, got $Image" }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$axe = (Resolve-Path $AxeJs).Path
$pic = (Resolve-Path $Mock).Path
$net = "$Tag-lab"
$names = @("$Tag-stub", "$Tag-app", "$Tag-chrome", "$Tag-driver")
$labKey = -join ((1..48) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })
$shots = @()
if ($Out) { New-Item -ItemType Directory -Force $Out | Out-Null; $shots = @("-e", "OUT=/out", "-v", "$((Resolve-Path $Out).Path):/out") }
function Clean { $e = $ErrorActionPreference; $ErrorActionPreference = "Continue"; foreach ($n in $names) { docker rm -f $n 2>$null | Out-Null }; docker network rm $net 2>$null | Out-Null; $ErrorActionPreference = $e }
Clean
$code = 1
try {
  $l = @("--label", "ai-stack.harness.owner=$Owner", "--cpus", "2", "--memory", "1g")
  docker network create --label "ai-stack.harness.owner=$Owner" --internal --subnet "10.250.${Octet}.0/24" $net | Out-Null
  docker run -d @l --name "$Tag-stub" --network $net --ip 10.250.${Octet}.20 --network-alias stub -e LAB_KEY=$labKey -v "${here}:/lab:ro" node:22-slim node /lab/textcheck.stub.mjs | Out-Null
  docker run -d @l --name "$Tag-app" --network $net --ip 10.250.${Octet}.10 -e WORKBENCH_URL=http://stub:9000 -e WORKBENCH_KEY=$labKey -e WIKI_VIEWER_ALLOWED_HOSTS=10.250.${Octet}.10 $Image | Out-Null
  docker run -d @l --name "$Tag-chrome" --network $net --ip 10.250.${Octet}.30 -v "${pic}:/picture/mock.html:ro" chromedp/headless-shell:latest | Out-Null
  Start-Sleep -Seconds 6
  docker run --rm @l --name "$Tag-driver" --network "container:$Tag-chrome" -e APP=http://10.250.${Octet}.10:8080 -e STUB=http://10.250.${Octet}.20:9000 -e CH=127.0.0.1 -e CHP=9222 -e MOCK=file:///picture/mock.html @shots `
    -v "${here}:/lab:ro" -v "${axe}:/axe/axe.min.js:ro" node:22-slim timeout $TimeoutSec node /lab/textcheck.e2e.mjs
  $code = $LASTEXITCODE
} finally {
  Clean
}
exit $code

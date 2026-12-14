# fake-docker.ps1 - answers one fake docker call from the JSON plan in $env:FAKE_DOCKER_PLAN (an array of
# {rc, out, err, sleep}); the Nth call takes the Nth entry, the last entry repeats. Every call's arguments are appended to
# $env:FAKE_DOCKER_LOG, the call counter lives in $env:FAKE_DOCKER_COUNT. It touches nothing else.
$plan = @(); $parsed = ConvertFrom-Json (Get-Content -Raw $env:FAKE_DOCKER_PLAN); foreach ($x in $parsed) { $plan += $x }
$n = 0; if (Test-Path $env:FAKE_DOCKER_COUNT) { $n = [int](Get-Content -Raw $env:FAKE_DOCKER_COUNT) }
$n++; Set-Content -Path $env:FAKE_DOCKER_COUNT -Value $n -Encoding ASCII
Add-Content -Path $env:FAKE_DOCKER_LOG -Value ($args -join ' ') -Encoding ASCII
$e = $plan[[Math]::Min($n, $plan.Count) - 1]
if ($e.sleep) { Start-Sleep -Seconds ([int]$e.sleep) }
if ($e.err) { [Console]::Error.WriteLine([string]$e.err) }
if ($e.out) { [Console]::Out.WriteLine([string]$e.out) }
exit ([int]$e.rc)

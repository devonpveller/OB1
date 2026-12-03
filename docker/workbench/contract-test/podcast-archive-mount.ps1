# rwr-podcast-audio-api: the fixture podcast archive (contract-test/podcast-archive), READ-ONLY as in production, at the
# mounts root src/contracts/integration_test.ts resolves ({"mount": "podcast-archive"} under /tmp/contract-mounts). Every runner
# that runs integration_test.ts takes its docker run arguments from here, so the audio cases cannot 404 in one runner and not
# another (V5 landing attempt 1, Case 5e: run-credibility-e2e.ps1 ran the file without it).
function Get-PodcastArchiveMountArgs([string]$ContractTestDir) {
  $d = Join-Path $ContractTestDir 'podcast-archive'
  if (-not (Test-Path -LiteralPath (Join-Path $d 'renders\fixture\audio.mp3'))) { throw "the podcast fixture archive is missing: $d" }
  return @('-v', "${d}:/tmp/contract-mounts/podcast-archive:ro")
}

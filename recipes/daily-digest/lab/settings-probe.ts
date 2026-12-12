// settings-probe.ts - rw-settings-store lab probe (run-workspace-tests.ps1 [5l]). Over the lab's REAL PostgREST
// (the OB1 rest Caddy) and workbench: the digest's AI-news window and the podcast's team are read through the
// exact functions the services call (digestWindowFor in src/app.ts, podcastTeamFor in link-enrich.ts), per run,
// for the run owner. Nothing stored = the env value; a value stored through the Settings route = what the NEXT
// run reads; another user's value never moves this owner's. Lab only - never point it at a live stack.
// rwr-set-labels-api (slot 811): podcast.team is RETIRED as a setting (no row, 404 at the route, 42501 at the
// database) but the podcast still reads a value stored before. The lab plants PROBE_OWNER's team BY SQL (the
// trigger off, as it stood before 811) and the probe proves the service still reads it, and that the retired key
// cannot be written or deleted through the route (the stored value is untouched by both refusals).
//   deno run --no-config --allow-net --allow-env settings-probe.ts
// Environment: PROBE_REST (http://openbrain-rest), PROBE_WB (the workbench), PROBE_KEY (its door key),
//   PROBE_OWNER / PROBE_OTHER (two subjects, sent as X-Test-Sub), PROBE_TEAM (a podcast team of PROBE_OWNER's).
// rw-rest-door-auth: PROBE_TOKEN_OWNER / PROBE_TOKEN_OTHER - each one's REST token (the digest role, sub = that
//   subject): the door reads a setting for the owner the TOKEN names. OPEN_BRAIN_REST_TOKEN: the token the
//   BrainClient / PresenterStore send (as the services read it from their env).
import { digestWindowFor, podcastTeamFor, SettingReader } from "../src/clients/settings.ts";
import { AiNewsSection } from "../src/sections/ai-news.ts";
import { BrainClient } from "../src/clients/postgrest.ts";
import { PresenterStore } from "../src/podcast/presenter-store.ts";

const env = (k: string) => (Deno.env.get(k) ?? "").trim();
const REST = env("PROBE_REST"), WB = env("PROBE_WB").replace(/\/+$/, ""), KEY = env("PROBE_KEY");
const OWNER = env("PROBE_OWNER"), OTHER = env("PROBE_OTHER"), TEAM = env("PROBE_TEAM");
const TOKEN_OWNER = env("PROBE_TOKEN_OWNER"), TOKEN_OTHER = env("PROBE_TOKEN_OTHER");
// round 2 (T3): each service reads only its own keys - the podcast's team through the PODCAST role's token
const POD_OWNER = env("PROBE_PODCAST_TOKEN_OWNER"), POD_OTHER = env("PROBE_PODCAST_TOKEN_OTHER");
let fails = 0;
const check = (ok: boolean, m: string) => {
  console.log(`${ok ? "PROBE PASS" : "PROBE FAIL"}  ${m}`);
  if (!ok) fails++;
};
const route = async (method: string, key: string, who: string, value?: unknown) => {
  const r = await fetch(`${WB}/workbench/settings/${key}`, {
    method, headers: { "x-brain-key": KEY, "content-type": "application/json", "X-Test-Sub": who },
    body: value === undefined ? undefined : JSON.stringify({ value }),
  });
  await r.body?.cancel();
  return r.status;
};

const reader = new SettingReader(REST, undefined, TOKEN_OWNER || undefined);
const readerOther = new SettingReader(REST, undefined, TOKEN_OTHER || undefined);
const podReader = new SettingReader(REST, undefined, POD_OWNER || undefined);
const podReaderOther = new SettingReader(REST, undefined, POD_OTHER || undefined);
const asked: number[] = [];
const brain = new (class extends BrainClient {
  override fetchRecentThoughts(o: { windowHours: number; limit: number; excludeTypes?: string[] }) {
    asked.push(o.windowHours);
    return super.fetchRecentThoughts(o); // the real PostgREST query, with the window the run read
  }
})({ baseUrl: REST, owner: () => Promise.resolve(OWNER) });
// the digest's section as src/app.ts builds it (DIGEST_WINDOW_HOURS = 24 here)
const news = new AiNewsSection(brain, { windowHours: () => digestWindowFor(reader, OWNER, 24), limit: 5 });

// 1. nothing stored: today's values
await news.produce();
check(asked.at(-1) === 24, `no stored value: the digest's window is DIGEST_WINDOW_HOURS (asked ${asked.at(-1)})`);
check(await podcastTeamFor(podReaderOther, OTHER, "env_team") === "env_team", "no stored value (the other user): the podcast's team is PODCAST_TEAM");
check(await podcastTeamFor(podReader, OWNER, "env_team") === TEAM, "a team stored before the retirement (planted by SQL): the podcast still reads it");
// 2. stored through the Settings route (as the owner), then the NEXT run
check(await route("PUT", "digest.window_hours", OWNER, 48) === 200, "the owner stores digest.window_hours = 48");
check(await route("PUT", "podcast.team", OWNER, TEAM) === 404, "podcast.team is retired: the route refuses to store it (404)");
check(await route("PUT", "digest.window_hours", OTHER, 6) === 200, "another user stores their own window (6)");
await news.produce();
check(asked.at(-1) === 48, `the next digest reads the stored window (asked ${asked.at(-1)})`);
const team = await podcastTeamFor(podReader, OWNER, "env_team");
check(team === TEAM, `the next episode reads the stored team (${team})`);
const resolved = await new PresenterStore(REST).team(OWNER, team);
check(resolved?.id === TEAM, "and that team resolves in the presenter model, as link-enrich then loads it");
check(await digestWindowFor(readerOther, OTHER, 24) === 6 && await podcastTeamFor(podReaderOther, OTHER, "env_team") === "env_team", "the other user reads only their own");
check(await podcastTeamFor(podReaderOther, OWNER, "env_team") === "env_team", "naming the owner does not give the other user's podcast token the owner's team");
check(await digestWindowFor(readerOther, OWNER, 24) === 6, "naming the owner does not give the other user's token the owner's value");
check(await podcastTeamFor(reader, OWNER, "env_team") === "env_team", "the digest's token cannot read the podcast's key (its own keys only)");
// 3. back to the default
check(await route("DELETE", "podcast.team", OWNER) === 404, "podcast.team is retired: the route refuses to delete it (404) and the stored team stays");
check(await route("DELETE", "digest.window_hours", OWNER) === 200 && await route("DELETE", "digest.window_hours", OTHER) === 200, "the digest windows are back to the default");
await news.produce();
check(asked.at(-1) === 24, `after DELETE the next digest reads DIGEST_WINDOW_HOURS again (asked ${asked.at(-1)})`);
check(await podcastTeamFor(podReader, OWNER, "env_team") === TEAM, "after the refused DELETE the next episode still reads the stored team");
console.log(`PROBE ${fails ? "FAILED" : "OK"} (${fails} failed)`);
Deno.exit(fails ? 1 : 0);

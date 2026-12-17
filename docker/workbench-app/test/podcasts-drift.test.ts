// The Podcasts fake (e2e/podcasts-fake.mjs) must not drift from the real server: this reads the server's own source (routes/podcasts.ts,
// repo/podcasts.ts, logic/audio.ts, logic/episode_inputs.ts, schemas/podcasts.ts) and checks the constants, refusal texts and rules the
// screen and the fake depend on. It runs in the repo checkout, where the server source is beside the app; in the app image build (whose
// context holds only the app) the server files are absent and these cases are skipped.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AUDIO_CACHE_CONTROL, AVAILABLE, FAILURE_NEXT, GENERIC_STAGE as FAKE_GENERIC, KINDS, STAGES as FAKE_STAGES, TABS as FAKE_TABS, TAB_KEY as FAKE_TAB_KEY, NO_INPUT, NO_SUCH_EPISODE, NO_SUCH_REQUEST, NO_SUCH_TEAM, parseRange, UUID_RE, PAUSE_SECONDS, GENERIC_LINE as FAKE_GENERIC_LINE, UNTIMED_NOTE as FAKE_UNTIMED, NO_SCRIPT_NOTE as FAKE_NOSCRIPT, NOTE_MAX as FAKE_NOTE_MAX, PINS_PER_EPISODE_MAX, POSITION_CAP_SECONDS, PAST_END_MESSAGE, TOO_MANY_MESSAGE, NOT_FOUND_BODY } from "../e2e/podcasts-fake.mjs";
import { NOTE_MAX } from "../src/screens/podcasts/pins-data";
import { HIDDEN_LINE, NO_SCRIPT_NOTE, UNTIMED_NOTE, DRAWN_KINDS } from "../src/screens/podcasts/now-data";
import { GENERIC_STAGE, KINDS as APP_KINDS, PINS_LIMIT, STAGE_LINES, TAB_KEY, TAB_KEYS, TABS as APP_TABS, TITLE_MAX } from "../src/screens/podcasts/podcasts-data";

const BASE = resolve(__dirname, "../../workbench/src/contracts");
const have = existsSync(resolve(BASE, "routes/podcasts.ts"));
const src = (f: string) => readFileSync(resolve(BASE, f), "utf8").replace(/\r\n/g, "\n");
const FAKE = readFileSync(resolve(__dirname, "../e2e/podcasts-fake.mjs"), "utf8").replace(/\r\n/g, "\n");

describe.skipIf(!have)("the fake matches the server's podcasts source", () => {
  it("the refusal sentences and the one-404 rule", () => {
    expect(src("routes/podcasts.ts")).toContain(`NO_SUCH_EPISODE = "${NO_SUCH_EPISODE}"`);
    expect(src("repo/podcasts.ts")).toContain(`NO_SUCH_REQUEST = "${NO_SUCH_REQUEST}"`);
    expect(src("repo/podcasts.ts")).toContain(`NO_INPUT = "${NO_INPUT}"`);
    expect(src("repo/podcasts.ts")).toContain(`NotFound("${NO_SUCH_TEAM}")`);
    // a non-uuid id is the same 404 as a missing row, for the audio and the retry
    const r = src("routes/podcasts.ts");
    expect(r).toContain("if (!UUID_RE.test(id)) return missing();");
    expect(r).toContain("if (!UUID_RE.test(id)) return c.json({ error: pod.NO_SUCH_REQUEST }, 404);");
    expect(src("schemas/common.ts")).toContain(`UUID_RE = ${UUID_RE.toString()};`);
  });
  it("the three routes the screen calls, and the audio headers", () => {
    const r = src("routes/podcasts.ts");
    expect(r).toContain("`${PREFIX}/podcasts/requests/{id}/retry`");
    expect(r).toContain("`${PREFIX}/podcasts/{id}/audio`");
    expect(r).toContain('method: "post", path: `${PREFIX}/podcasts/requests`');
    expect(src("logic/audio.ts")).toContain(`AUDIO_CACHE_CONTROL = "${AUDIO_CACHE_CONTROL}"`);
    expect(r).toContain('"content-range": `bytes */${file.size}`');
    expect(r).toContain("headers[\"content-range\"] = `bytes ${start}-${end}/${file.size}`;");
  });
  it("the lists: the caller's own and the shared renders; the caller's own requests; the team id only for the owner", () => {
    const p = src("repo/podcasts.ts");
    expect(p).toContain("WHERE e.origin = 'render' AND (e.owner_sub = $1 OR e.shared)");
    expect(p).toContain("CASE WHEN e.owner_sub = $1 THEN e.team_id END AS team_id");
    expect(p).toContain("WHERE r.requester_sub = $1 ORDER BY r.created_at DESC LIMIT $2");
    expect(p).toContain("(e.owner_sub = $1) AS mine");
    expect(p).toContain("WHERE e.id = $1::uuid AND e.origin = 'render' AND (e.owner_sub = $2 OR ($3::boolean AND e.shared))");
    expect(FAKE).toContain("e.origin === \"render\" && (e.owner_sub === sub || e.shared)");
  });
  it("retry: failed -> queued for the requester only, a 409 naming the state otherwise", () => {
    const p = src("repo/podcasts.ts");
    expect(p).toContain("SET state = 'queued', error = NULL, updated_at = now()");
    expect(p).toContain("WHERE r.id = $1::uuid AND r.requester_sub = $2 AND r.state = 'failed'");
    expect(p).toContain("`only a failed request can be retried: this one is ${mine[0].state}`");
    expect(FAKE).toContain("only a failed request can be retried: this one is ${r.state}");
  });
  it("the kinds: the registry's, which are available, and what the screen offers", () => {
    const e = src("logic/episode_inputs.ts");
    for (const k of KINDS) expect(e, k).toMatch(new RegExp(`\\{ id: "${k}", personal: (true|false), available: ${AVAILABLE.includes(k) ? "true" : "false"} \\}`));
    expect(e).toContain('throw new BadRequest("from is {kind, id}")');
    expect(src("repo/podcasts.ts")).toContain("episodes from this kind are not available yet");
    for (const k of APP_KINDS) expect(AVAILABLE, k.key).toContain(k.key);
    expect(src("schemas/podcasts.ts")).toContain("title: z.string().min(1).max(" + TITLE_MAX + ")");
    expect(src("schemas/podcasts.ts")).toContain('state: z.string().openapi({ description: "queued | rendering | done | failed" })');
  });
  it("the byte-range parser is the server's, line for line (the signature's types aside)", () => {
    const NL = String.fromCharCode(10);
    const lines = (s: string) => {
      const from = s.indexOf("function parseRange");
      return s.slice(from, s.indexOf(NL + "}" + NL, from)).split(NL).slice(1).map((l) => l.replace(new RegExp(" // [^\"]*$"), "").trim()).filter(Boolean);
    };
    const server = lines(src("logic/audio.ts"));
    const fake = lines(FAKE);
    expect(fake.length).toBeGreaterThanOrEqual(15);
    expect(fake).toEqual(server.filter((l) => !l.startsWith("//")));
    expect(parseRange("bytes=0-3", 10)).toEqual({ kind: "partial", start: 0, end: 3 });
    expect(parseRange("bytes=20-", 10)).toEqual({ kind: "unsatisfiable" });
  });
  // rwr-pod-failed: the failure class the list gives a failed request
  it("the failure classes: the fake's shapes and sentences are the server's, and the renderer writes the lines the shapes read", () => {
    const f = src("logic/pod_failure.ts");
    for (const [k, v] of Object.entries(FAILURE_NEXT)) expect(f, k).toContain(`${k}: "${v}",`);
    // the whole-line shapes: the same source text in both
    const shapes = (s: string) => s.split(String.fromCharCode(10)).filter((l) => l.includes("^Error:")).map((l) => l.trim());
    expect(shapes(FAKE).length).toBeGreaterThanOrEqual(4);
    expect(shapes(FAKE)).toEqual(shapes(f));
    // what the renderer and the presenter code write is what the shapes read
    expect(readFileSync(resolve(BASE, "../../../../recipes/daily-digest/src/podcast/render-service.ts"), "utf8")).toContain("throw new Error(`team ${row.team_id} is not the requester's`)");
    const pr = readFileSync(resolve(BASE, "../../../../recipes/daily-digest/src/podcast/presenters.ts"), "utf8");
    expect(pr).toContain('is not in team "${team.name}"');
    expect(pr).toContain('but team "${team.name}" has ${team.presenters.length} presenter(s)');
    // the list carries it for a failed row only, and the app's three sentences are the server's
    expect(src("repo/podcasts.ts")).toContain("for (const r of bad) r.failure = failureView(");
    expect(src("schemas/podcasts.ts")).toContain("failure: z.object({");
    const card = readFileSync(resolve(__dirname, "../src/screens/podcasts/FailedCard.tsx"), "utf8");
    for (const v of Object.values(FAILURE_NEXT)) expect(card).toContain(`words("${v}")`);
  });

  // rwr-pod-progress-api: the fixed sentences of a request in progress
  it("the stage sentences, the generic one and the kind-line shapes are the server's (logic/pod_progress.ts); the fake's stageView is its arithmetic", () => {
    const f = src("logic/pod_progress.ts");
    for (const st of FAKE_STAGES) expect(f, st.key).toContain(`{ key: "${st.key}", step: ${st.step}, label: "${st.label}" }`);
    expect(STAGE_LINES.slice(1)).toEqual(FAKE_STAGES.map((st) => st.label));
    expect(f).toContain(`GENERIC_STAGE = "${GENERIC_STAGE}"`);
    expect(FAKE_GENERIC).toBe(GENERIC_STAGE);
    expect(f).toContain("`Radio '${labelOf(i.radio.name)}', this week's episode`");
    expect(f).toContain("`New episode for '${labelOf(title)}'`");
    expect(f).toContain('return "New episode";');
    expect(f).toContain("Math.round(((known.step - 1 + within) / STAGE_COUNT) * 1000) / 1000");
    expect(src("schemas/podcasts.ts")).toContain("ready_in_min: z.number().int().min(1).nullable()");
    expect(src("repo/podcasts.ts")).toContain("...stageView(e, medians, nowMs), kind_line: kindLine(input, title)");
  });
  // rwr-pod-pins-api: the Pinned tab and the pin count come from the caller's own pins
  it("the pins list: the caller's own, on an episode the caller can open now, newest first, with its episode's title; the app's page size is the route's maximum", () => {
    const p = src("repo/pod_pins.ts");
    expect(p).toContain("const OPENABLE = `e.id = p.episode_id AND e.origin = 'render' AND (e.owner_sub = $1 OR e.shared)`;");
    expect(p).toContain("WHERE p.owner_sub = $1 ORDER BY p.created_at DESC, p.id DESC LIMIT $2::int OFFSET $3::int");
    expect(FAKE).toContain("p.owner_sub === sub && openable(p, sub)");
    const r = src("routes/pod_pins.ts");
    expect(r).toContain("`${PREFIX}/podcast-pins`");
    expect(r).toContain("limit(200, 500)");
    expect(PINS_LIMIT).toBe(500);
    const sch = src("schemas/pod_pins.ts");
    for (const k of ["episode_id", "episode_title", "episode_seconds", "position", "note", "created_at"]) expect(sch, k).toContain(`${k}:`);
    expect(sch).toContain("pins: z.array(PodPin)");
  });
  // rwr-pod-player: the timed script the Now playing view reads (rwr-pod-script-api)
  it("the script route: the same door as the audio, its constants, and the words the app shows in place of the server's", () => {
    const r = src("routes/podcasts.ts"), l = src("logic/pod_script.ts");
    expect(r).toContain("`${PREFIX}/podcasts/{id}/script`");
    expect(r).toContain('operationId: "podcastScript"');
    expect(r).toContain("if (!UUID_RE.test(id)) return missing();");
    expect(l).toContain(`PAUSE_SECONDS = ${PAUSE_SECONDS};`);
    expect(l).toContain(`GENERIC_LINE = "${FAKE_GENERIC_LINE}"`);
    expect(l).toContain(`UNTIMED_NOTE = "${FAKE_UNTIMED}"`);
    expect(l).toContain(`NO_SCRIPT_NOTE = "${FAKE_NOSCRIPT}"`);
    // the app's own sentences are the server's (it prints none of the server's, but they must say what the server means)
    expect(HIDDEN_LINE).toBe(FAKE_GENERIC_LINE);
    expect(UNTIMED_NOTE).toBe(FAKE_UNTIMED);
    expect(NO_SCRIPT_NOTE).toBe(FAKE_NOSCRIPT);
  });
  it("the script: times are derived from per-turn seconds plus one pause, a viewer's drawn_from is resolved as the viewer, and the kinds the app can open are the server's", () => {
    const l = src("logic/pod_script.ts"), repo = src("repo/pod_script.ts");
    expect(l).toContain("out.push({ start: r3(at), end: r3(at + s) });");
    expect(l).toContain("at = at + s + PAUSE_SECONDS;");
    expect(l).toContain("if (hidden) out.push({ readable: false, type: null, id: null, label: GENERIC_LINE });");
    expect(repo).toMatch(/resolveFrom/);
    // every kind the server records as a reference is one the app can name and open (or it is shown as the one generic line)
    const kinds = ["idea", "claim", "report", "run", "document", "topic"];
    for (const k of kinds) expect(DRAWN_KINDS as readonly string[], k).toContain(k);
    expect(src("schemas/podcasts.ts")).toContain("PodcastScriptDrawnFrom");
  });
  // rwr-pod-pins-ui: the three pin routes the screen calls, and the rules the fake copies
  it("the pin routes and rules: POST / GET of an episode's pins, PATCH of a note, the 400 / 409 / one-404 answers, the note limit and the position rule", () => {
    const r = src("routes/pod_pins.ts"), l = src("logic/pod_pins.ts"), repo = src("repo/pod_pins.ts");
    expect(r).toContain('method: "post", path: `${PREFIX}/podcasts/{id}/pins`');
    expect(r).toContain('method: "get", path: `${PREFIX}/podcasts/{id}/pins`');
    expect(r).toContain('method: "patch", path: `${PREFIX}/podcast-pins/{id}`');
    expect(r).toContain("if (r.refused === \"past_end\") return c.json({ error: PAST_END_MESSAGE }, 400, NO_STORE);");
    expect(r).toContain("if (r.refused === \"full\") return c.json({ error: TOO_MANY_MESSAGE }, 409, NO_STORE);");
    expect(l).toContain(`NOTE_MAX = ${NOTE_MAX};`);
    expect(FAKE_NOTE_MAX).toBe(NOTE_MAX);
    expect(l).toContain(`PINS_PER_EPISODE_MAX = ${PINS_PER_EPISODE_MAX};`);
    expect(l).toContain("POSITION_CAP_SECONDS = 86_400;");
    expect(POSITION_CAP_SECONDS).toBe(86_400);
    expect(l).toContain(`PAST_END_MESSAGE = "${PAST_END_MESSAGE}"`);
    expect(l).toContain(`TOO_MANY_MESSAGE = "${TOO_MANY_MESSAGE}"`);
    expect(l).toContain(`NOT_FOUND_BODY = ${JSON.stringify(NOT_FOUND_BODY).replace('{"error":"not found"}', '{ error: "not found" }')}`);
    expect(l).toContain("return ms > limitMs ? PAST_END_MESSAGE : null;");
    // the pin is the pinner's own, on an episode the pinner can open now; the caller's own pins of one episode are ordered by moment
    expect(repo).toContain("(e.owner_sub = $1 OR e.shared)");
    expect(repo).toContain("ORDER BY p.position_ms, p.created_at, p.id");
    expect(readFileSync(resolve(BASE, "schemas/pod_pins.ts"), "utf8")).toContain("note: z.string().max(500)");
  });
  // rwr-pod-listen, slot 814: the chosen tab
  it("ui.podcasts_tab: the key, its six words and its tag are the migration's, and the fake and the app offer the same six", () => {
    const sql = readFileSync(resolve(BASE, "../../../init-podcasts-tab.sql"), "utf8").split(String.fromCharCode(13)).join("");
    expect(sql).toContain(`('${TAB_KEY}', 'user', 'enum', 'ui', 67,`);
    // V8 landing R10: each token's words (slot 811's rule) are the words the app's tabs show
    expect(sql).toContain(`'{"enum":${JSON.stringify([...TAB_KEYS])},"labels":${JSON.stringify(Object.fromEntries(APP_TABS.map((t) => [t.key, t.label])))}}'`);
    expect(sql).toContain("'settings', 'only_you')");
    expect(FAKE_TAB_KEY).toBe(TAB_KEY);
    expect(FAKE_TABS).toEqual([...TAB_KEYS]);
    const chk = readFileSync(resolve(BASE, "../../../check-podcasts-tab.sql"), "utf8");
    expect(chk).toContain(JSON.stringify([...TAB_KEYS]));
    // the store the fake copies: a stale version is a 409 naming both versions, and the PUT body is {value, version}
    expect(readFileSync(resolve(BASE, "../settings/settings_test.ts"), "utf8")).toContain("changed since it was read");
    expect(readFileSync(resolve(BASE, "../settings/routes.ts"), "utf8")).toContain("PUT    /:key {value, version?}");
  });
});

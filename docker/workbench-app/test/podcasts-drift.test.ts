// The Podcasts fake (e2e/podcasts-fake.mjs) must not drift from the real server: this reads the server's own source (routes/podcasts.ts,
// repo/podcasts.ts, logic/audio.ts, logic/episode_inputs.ts, schemas/podcasts.ts) and checks the constants, refusal texts and rules the
// screen and the fake depend on. It runs in the repo checkout, where the server source is beside the app; in the app image build (whose
// context holds only the app) the server files are absent and these cases are skipped.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AUDIO_CACHE_CONTROL, AVAILABLE, FAILURE_NEXT, KINDS, NO_INPUT, NO_SUCH_EPISODE, NO_SUCH_REQUEST, NO_SUCH_TEAM, parseRange, UUID_RE } from "../e2e/podcasts-fake.mjs";
import { KINDS as APP_KINDS, TITLE_MAX } from "../src/screens/podcasts/podcasts-data";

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
});

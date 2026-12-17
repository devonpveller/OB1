// The preview the Podcasts fake gives (e2e/podcasts-fake.mjs previewOf / compose / parseOptions) and the app's own tables must not drift from the real
// server: this reads the server's source (logic/pod_about.ts, repo/podcasts.ts, routes/podcasts.ts, schemas/podcasts.ts) and checks the constants, the scopes,
// the refusal sentences, the fields of the answer and the rules the dialog and the fake depend on. It runs in the repo checkout, where the server source is
// beside the app; in the app image build (whose context holds only the app) the server files are absent and these cases are skipped.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CHOSEN_MAX, CLAIMS_LISTED_MAX, FOCUS_MAX, LENGTH_MAX, LENGTH_MIN, LENGTH_PRESETS, PASSAGE_MAX, SCOPES as FAKE_SCOPES, SENTENCES, SOURCES_LISTED_MAX, TEXT_MAX } from "../e2e/podcasts-fake.mjs";
import { SCOPES as APP_SCOPES, SENTENCE, PREVIEW_SENTENCE, TITLE_MAX } from "../src/components/about/about-data";

const BASE = resolve(__dirname, "../../workbench/src/contracts");
const have = existsSync(resolve(BASE, "logic/pod_about.ts"));
const src = (f: string) => readFileSync(resolve(BASE, f), "utf8").replace(/\r\n/g, "\n");
const FAKE = readFileSync(resolve(__dirname, "../e2e/podcasts-fake.mjs"), "utf8").replace(/\r\n/g, "\n");
const APP_DATA = readFileSync(resolve(__dirname, "../src/components/about/about-data.ts"), "utf8").replace(/\r\n/g, "\n");

describe.skipIf(!have)("the fake and the dialog match the server's About source", () => {
  it("the limits are the server's", () => {
    const l = src("logic/pod_about.ts");
    expect(l).toContain(`FOCUS_MAX = ${FOCUS_MAX};`);
    expect(l).toContain(`PASSAGE_MAX = ${PASSAGE_MAX};`);
    expect(l).toContain(`CHOSEN_MAX = ${CHOSEN_MAX};`);
    expect(l).toContain(`LENGTH_MIN = ${LENGTH_MIN};`);
    expect(l).toContain(`LENGTH_MAX = ${LENGTH_MAX};`);
    expect(l).toContain(`LENGTH_PRESETS = [${LENGTH_PRESETS.join(", ")}] as const;`);
    expect(l).toContain(`TEXT_MAX = ${TEXT_MAX};`);
    expect(l).toContain(`SOURCES_LISTED_MAX = ${SOURCES_LISTED_MAX};`);
    expect(src("logic/episode_inputs.ts")).toContain(`CLAIMS_LISTED_MAX = ${CLAIMS_LISTED_MAX};`);
    expect(src("schemas/podcasts.ts")).toContain("title: z.string().min(1).max(" + TITLE_MAX + ")");
  });
  it("the scopes each kind offers: the fake's are the server's, and the dialog offers only those of them the amended anchor allows", () => {
    const l = src("logic/pod_about.ts");
    for (const [k, v] of Object.entries(FAKE_SCOPES)) expect(l, k).toContain(`${k}: [${v.map((s) => `"${s}"`).join(", ")}],`);
    for (const [k, defs] of Object.entries(APP_SCOPES)) for (const s of defs) expect(FAKE_SCOPES[k], `${k} ${s.key}`).toContain(s.key);
    // an idea's 'all' is the old body's meaning (the thing and its claims): the dialog's idea has This idea and Chosen; the deferred ones do not exist on the server yet
    expect(l).not.toMatch(/connections|with-sources/);
    expect(APP_SCOPES.document.some((s) => s.key === "chosen")).toBe(false);
  });
  it("the refusal sentences of a bad request are the server's, word for word", () => {
    const l = src("logic/pod_about.ts");
    for (const [k, v] of Object.entries(SENTENCES)) expect(l, k).toContain(`${k}: "${v}",`);
    expect(src("logic/episode_inputs.ts") + src("repo/podcasts.ts")).toContain('NO_INPUT = "no such input"');
    expect(src("repo/podcasts.ts")).toContain("episodes from this kind are not available yet");
  });
  it("parseOptions and compose: the lines the fake copies are the server's", () => {
    const l = src("logic/pod_about.ts");
    for (const line of [
      'const known = new Set(["scope", "passage", "chosen", "focus", "length_minutes"]);',
      "if (list.length && scope !== \"chosen\") throw new BadRequest(SENTENCES.chosenScope);",
      'if (scope !== "highlight" && scope !== "section") throw new BadRequest(SENTENCES.passageScope);',
      'if (typeof n !== "number" || !Number.isInteger(n) || n < LENGTH_MIN || n > LENGTH_MAX) throw new BadRequest(SENTENCES.length);',
      "if (out.scope === undefined && (out.chosen || out.passage)) out.scope = scope;",
      'if (scope === "chosen") {',
      'else if (scope === "this") {',
      "if (unknown.length) return { m: null, unknown };",
      "picked = all.filter((c) => got.has(keyOf(c)));",
    ]) {
      expect(l, line).toContain(line);
    }
    expect(FAKE).toContain('const known = new Set(["scope", "passage", "chosen", "focus", "length_minutes"]);');
    expect(FAKE).toContain('if (list.length && scope !== "chosen") throw new Bad(SENTENCES.chosenScope);');
    expect(FAKE).toContain("if (unknown.length) return { m: null, unknown };");
    expect(FAKE).toContain("picked = all.filter((c) => got.has(keyOf(c)));");
    expect(FAKE).toContain("if (out.scope === undefined && (out.chosen || out.passage)) out.scope = scope;");
    expect(l).toContain("picked = p.candidates; // what a request has always held: the thing and its claims (never a source)");
  });
  it("the CONTROL set the focus line is cleaned with is the server's, and the dialog takes the same characters out as typed", () => {
    const l = src("logic/pod_about.ts");
    const re = /const CONTROL = (\/.*\/u);/.exec(l)![1];
    expect(FAKE).toContain(`const CONTROL = ${re};`);
    expect(APP_DATA).toContain(`const CONTROL = ${re.replace(/\/u$/, "/gu")};`);
  });
  it("the preview: the route, its answer's fields and what each means are the server's", () => {
    expect(src("routes/podcasts.ts")).toContain("method: \"post\", path: `${PREFIX}/podcasts/inputs-preview`");
    expect(src("routes/podcasts.ts")).toContain('c.header("cache-control", "private, no-store");');
    const p = src("repo/podcasts.ts");
    for (const f of ["kind: from.kind, id: from.id, scope: opts.scope ?? defaultScope(from.kind), scopes: [...scopesOf(from.kind)], items,", "counts: tally(items.filter((i) => i.included)), candidates, cut:", "limit: CLAIMS_LISTED_MAX,",
      "text_chars: Array.from(m.text).length, text_clipped: m.cut, left_out: m.leftOut, sources_limit: SOURCES_LISTED_MAX,",
      "limits: { focus_chars: FOCUS_MAX, passage_chars: PASSAGE_MAX, chosen_max: CHOSEN_MAX, length_min: LENGTH_MIN, length_max: LENGTH_MAX, length_presets: [...LENGTH_PRESETS] },",
      "const items = marked.map((i, n) => ({ ...i, included: n < parts.head.length || m.included.has(key(i)) }));",
      "if (parts.claimsTotal > parts.candidates.length) candidates.claim = parts.claimsTotal;",
      "if (parts.sourcesTotal > parts.sources.length) candidates.source = parts.sourcesTotal;",
      "if (unknown.length || !m) throw new NotFound(NO_INPUT);"]) expect(p, f).toContain(f);
    for (const f of ["items,", "counts: tally(items.filter((i) => i.included)), candidates, cut:", "limit: CLAIMS_LISTED_MAX,", "text_clipped: c.m.cut, left_out: c.m.leftOut, sources_limit: SOURCES_LISTED_MAX,",
      "if (parts.claimsTotal > parts.candidates.length) candidates.claim = parts.claimsTotal;", "if (parts.sourcesTotal > parts.sources.length) candidates.source = parts.sourcesTotal;"]) expect(FAKE, f).toContain(f);
    const s = src("schemas/podcasts.ts");
    for (const k of ["kind", "id", "scope", "scopes", "items", "counts", "candidates", "cut", "limit", "text_clipped", "left_out", "sources_limit", "text_chars", "limits"]) expect(s, k).toContain(`  ${k}: `);
    for (const k of ["focus_chars", "passage_chars", "chosen_max", "length_min", "length_max", "length_presets"]) expect(s, k).toContain(`${k}: `);
    // the app maps exactly these fields
    for (const k of ["items", "scopes", "counts", "candidates", "cut", "limit", "text_clipped", "left_out", "sources_limit", "text_chars", "limits", "focus_chars", "passage_chars", "chosen_max", "length_min", "length_max", "length_presets"]) expect(APP_DATA, k).toContain(k);
  });
  it("the options on the request: the body's field and its description, and only a claim or a source can be ticked", () => {
    const s = src("schemas/podcasts.ts");
    expect(s).toContain("options: PodAboutOptions.optional()");
    for (const k of ["scope", "passage", "chosen", "focus", "length_minutes"]) expect(s, k).toContain(`  ${k}: z.`);
    expect(src("logic/pod_about.ts")).toContain('CHOSEN_TYPES = ["claim", "source"]');
    expect(src("repo/podcasts.ts")).toContain("parseOptions(");
  });
  it("the dialog's fixed sentences name the meanings of 400, 404 and 409 only, and carry no server text", () => {
    for (const k of [400, 404, 409] as const) { expect(SENTENCE[k].length).toBeGreaterThan(20); expect(PREVIEW_SENTENCE[k].length).toBeGreaterThan(20); }
    expect(Object.keys(SENTENCE).sort()).toEqual(["0", "400", "404", "409"]);
    for (const v of Object.values(SENTENCES)) { expect(Object.values(SENTENCE)).not.toContain(v); expect(Object.values(PREVIEW_SENTENCE)).not.toContain(v); }
  });
});

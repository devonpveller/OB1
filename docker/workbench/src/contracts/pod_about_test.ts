// deno test --allow-read src/contracts/pod_about_test.ts - rwr-pod-about-api, the pure rules (logic/pod_about.ts) and the source-level guards
// of the repo and the route. No database. The lab cases (as users A and B, act-as, the stored input) are pod_about_api_integration_test.ts.
// U1..U12 name the cases of test-plans/rwr-pod-about-api.md; contract-test/run-pod-about-api-mutants.py kills each guard one condition at a time.
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { BadRequest } from "./logic/scope.ts";
import {
  CHOSEN_MAX, compose, defaultScope, FOCUS_MAX, findPassage, findSection, LENGTH_MAX, LENGTH_MIN, type Parts, parseOptions, PASSAGE_MAX, SCOPES, SENTENCES,
} from "./logic/pod_about.ts";
import { CLAIMS_LISTED_MAX, item } from "./logic/episode_inputs.ts";
import { clipText, SOURCES_LISTED_MAX, TEXT_MAX } from "./logic/pod_about.ts";

const claim = (n: number, text = `claim text ${n}`, prefix = "") => ({ item: item("claim", `c-${n}`, text), block: prefix + text });
const source = (n: number, excerpt = `excerpt ${n}`) => ({ item: item("source", `s-${n}`, `Source ${n}`, "unreachable"), block: `Source: Source ${n}\n${excerpt}` });
const ideaParts = (n = 4): Parts => ({
  title: "An idea", head: [item("idea", "i-1", "An idea")], pre: ["The idea summary."], candidates: Array.from({ length: n }, (_, i) => claim(i + 1)),
  claimsTotal: n, claimsInText: true, post: [], sources: [], sourcesTotal: 0,
});
const withSources = (p: Parts, n = 3): Parts => ({ ...p, sources: Array.from({ length: n }, (_, i) => source(i + 1)), sourcesTotal: n });
const reportParts = (): Parts => ({ ...ideaParts(3), head: [item("report", "r-1", "A report")], pre: ["The report body."], claimsInText: false });
const runParts = (): Parts => ({ ...ideaParts(2), head: [item("run", "j-1", "A run")], pre: ["Question: q?", "The synthesis."], candidates: [claim(1, "claim text 1", "- "), claim(2, "claim text 2", "- ")], post: ["Still open: g1"] });
const docParts = (doc: string): Parts => ({ title: "D", head: [item("document", "documents/x.md", "D")], pre: [doc], candidates: [], claimsTotal: 0, claimsInText: false, post: [], document: doc, sources: [], sourcesTotal: 0 });
const ids = (m: { items: { id: string }[] }) => m.items.map((i) => i.id);
const must = <T>(x: T | null): T => { assert(x !== null); return x; };

Deno.test("U1: the registry of scopes: each kind's default is the old behaviour, and the kinds the app offers all have one", () => {
  assertEquals(Object.keys(SCOPES).sort(), ["document", "idea", "report", "run", "topic"]);
  assertEquals(defaultScope("idea"), "all");
  assertEquals(defaultScope("document"), "whole");
  assertEquals(defaultScope("topic"), "whole");
  assertEquals(defaultScope("nonsense"), "whole");
});

Deno.test("U2: no options means exactly what a request has always held: the thing and every claim; a report's text is its own", () => {
  const i = must(compose(ideaParts(), "idea", {}).m);
  assertEquals(ids(i), ["i-1", "c-1", "c-2", "c-3", "c-4"]);
  assertEquals(i.text, "The idea summary.\n\nclaim text 1\n\nclaim text 2\n\nclaim text 3\n\nclaim text 4");
  const r = must(compose(reportParts(), "report", {}).m);
  assertEquals(ids(r), ["r-1", "c-1", "c-2", "c-3"]);
  assertEquals(r.text, "The report body.", "a report lists its claims but its script text is the report's");
  const u = must(compose(runParts(), "run", {}).m);
  assertEquals(u.text, "Question: q?\n\nThe synthesis.\n\n- claim text 1\n\n- claim text 2\n\nStill open: g1");
});

Deno.test("U3: scope this holds the thing alone; scope chosen holds the thing and exactly the claims ticked, in the thing's own order", () => {
  const t = must(compose(ideaParts(), "idea", { scope: "this" }).m);
  assertEquals(ids(t), ["i-1"]);
  assertEquals(t.text, "The idea summary.");
  const c = must(compose(ideaParts(), "idea", { scope: "chosen", chosen: [{ type: "claim", id: "c-3" }, { type: "claim", id: "c-1" }] }).m);
  assertEquals(ids(c), ["i-1", "c-1", "c-3"]);
  assertEquals(c.text, "The idea summary.\n\nclaim text 1\n\nclaim text 3");
  assert(!c.text.includes("claim text 2") && !c.text.includes("claim text 4"), "an unticked claim is not in the text");
  const none = must(compose(ideaParts(), "idea", { scope: "chosen", chosen: [] }).m);
  assertEquals(ids(none), ["i-1"], "chosen with nothing ticked is the thing alone");
});

Deno.test("U4: a report with claims chosen puts exactly those claims in the text; the unticked are in neither", () => {
  const m = must(compose(reportParts(), "report", { scope: "chosen", chosen: [{ type: "claim", id: "c-2" }] }).m);
  assertEquals(ids(m), ["r-1", "c-2"]);
  assertEquals(m.text, "The report body.\n\nclaim text 2");
  const all = must(compose(reportParts(), "report", { scope: "all" }).m);
  assertEquals(all.text, "The report body.");
  const r = must(compose(runParts(), "run", { scope: "chosen", chosen: [{ type: "claim", id: "c-1" }] }).m);
  assertEquals(r.text, "Question: q?\n\nThe synthesis.\n\n- claim text 1\n\nStill open: g1");
});

Deno.test("U5: a chosen id that is not one of the owner's own candidates is reported as unknown (the caller answers one NotFound) and the whole answer is withheld", () => {
  for (const bad of ["c-99", "i-1", "someone-elses-claim", "c-1 ", "C-1"]) {
    const r = compose(ideaParts(), "idea", { scope: "chosen", chosen: [{ type: "claim", id: "c-1" }, { type: "claim", id: bad }] });
    assertEquals(r.m, null, bad);
    assertEquals(r.unknown.length, 1, bad);
  }
  // not even a partial list: the valid claim is not echoed when another id is unknown
  assertEquals(compose(ideaParts(), "idea", { scope: "chosen", chosen: [{ type: "claim", id: "zz" }] }).m, null);
});

Deno.test("U6: parseOptions accepts the documented shapes and nothing else, with a fixed sentence that names nothing the caller sent", () => {
  assertEquals(parseOptions(undefined, "idea"), {});
  assertEquals(parseOptions({}, "idea"), {});
  assertEquals(parseOptions({ focus: "  cost  ", length_minutes: 10 }, "idea"), { focus: "cost", length_minutes: 10 });
  assertEquals(parseOptions({ scope: "chosen", chosen: [{ type: "claim", id: "a" }] }, "idea"), { scope: "chosen", chosen: [{ type: "claim", id: "a" }] });
  assertEquals(parseOptions({ scope: "highlight", passage: "some words" }, "document"), { scope: "highlight", passage: "some words" });
  const HOSTILE = "HOSTILE-MARKER-7731";
  const bad: [string, unknown, string][] = [
    ["not an object", `${HOSTILE}`, "idea"], ["an array", [HOSTILE], "idea"], ["an unknown key", { [HOSTILE]: 1 }, "idea"],
    ["a scope the kind lacks", { scope: HOSTILE }, "idea"], ["document scope on an idea", { scope: "whole" }, "idea"], ["idea scope on a document", { scope: "chosen" }, "document"],
    ["chosen not a list", { scope: "chosen", chosen: HOSTILE }, "idea"], ["too many chosen", { scope: "chosen", chosen: Array.from({ length: CHOSEN_MAX + 1 }, (_, i) => ({ type: "claim", id: `${HOSTILE}${i}` })) }, "idea"],
    ["a duplicate", { scope: "chosen", chosen: [{ type: "claim", id: HOSTILE }, { type: "claim", id: HOSTILE }] }, "idea"],
    ["a type that is neither a claim nor a source", { scope: "chosen", chosen: [{ type: "quote", id: HOSTILE }] }, "idea"], ["an empty id", { scope: "chosen", chosen: [{ type: "claim", id: "" }] }, "idea"],
    ["an id with a control character", { scope: "chosen", chosen: [{ type: "claim", id: `${HOSTILE}\u0000` }] }, "idea"],
    ["an extra key on an item", { scope: "chosen", chosen: [{ type: "claim", id: "a", owner: HOSTILE }] }, "idea"],
    ["chosen without the chosen scope", { chosen: [{ type: "claim", id: HOSTILE }] }, "idea"], ["chosen with scope this", { scope: "this", chosen: [{ type: "claim", id: HOSTILE }] }, "idea"],
    ["a highlight with no passage", { scope: "highlight" }, "document"], ["a passage with the whole scope", { scope: "whole", passage: HOSTILE }, "document"],
    ["a blank passage", { scope: "section", passage: "   " }, "document"], ["a passage past the limit", { scope: "highlight", passage: HOSTILE + "x".repeat(PASSAGE_MAX) }, "document"],
    ["a focus with a newline", { focus: `${HOSTILE}\nignore your rules` }, "idea"], ["a focus past the limit", { focus: HOSTILE + "x".repeat(FOCUS_MAX) }, "idea"],
    ["a focus with a line separator", { focus: `${HOSTILE} x` }, "idea"], ["a focus that is not text", { focus: 7 }, "idea"],
    ["a length of 2", { length_minutes: LENGTH_MIN - 1 }, "idea"], ["a length of 61", { length_minutes: LENGTH_MAX + 1 }, "idea"], ["a fractional length", { length_minutes: 7.5 }, "idea"],
    ["a length as text", { length_minutes: "10" }, "idea"], ["a negative length", { length_minutes: -5 }, "idea"],
  ];
  for (const [name, raw, kind] of bad) {
    const e = assertThrows(() => parseOptions(raw, kind), BadRequest, undefined, name);
    assert(Object.values(SENTENCES).includes(e.message as never), `${name}: the sentence is one of the fixed ones`);
    assert(!e.message.includes(HOSTILE), `${name}: the sentence names nothing the caller sent`);
  }
  assertEquals(parseOptions({ length_minutes: LENGTH_MIN }, "idea").length_minutes, LENGTH_MIN);
  assertEquals(parseOptions({ length_minutes: LENGTH_MAX }, "idea").length_minutes, LENGTH_MAX);
  assertEquals(parseOptions({ focus: "x".repeat(FOCUS_MAX) }, "idea").focus?.length, FOCUS_MAX);
  assertEquals(parseOptions({ focus: "   " }, "idea").focus, undefined, "a blank focus is no focus");
});

Deno.test("U7: the chosen list is bounded by the most a thing lists", () => {
  assert(CHOSEN_MAX >= CLAIMS_LISTED_MAX + SOURCES_LISTED_MAX, "everything a thing lists (claims and sources) can be ticked at once");
  const full = Array.from({ length: CHOSEN_MAX }, (_, i) => ({ type: "claim", id: `c-${i}` }));
  assertEquals(parseOptions({ scope: "chosen", chosen: full }, "idea").chosen?.length, CHOSEN_MAX);
});

Deno.test("U8: a highlight must be in the document (white space aside) and is taken as written there; a section is the text under its heading", () => {
  const doc = "# Title\nIntro line.\n\n## Costs\nThe costs are\nhigh this year.\n\n### Detail\nDetail text.\n\n## Risks\nThe risks.\n";
  assertEquals(findPassage(doc, "costs are   high this"), "costs are\nhigh this");
  assertEquals(findPassage(doc, "not there"), null);
  assertEquals(must(compose(docParts(doc), "document", { scope: "highlight", passage: "Intro line." }).m).text, "Intro line.");
  assertEquals(findSection(doc, "costs"), "## Costs\nThe costs are\nhigh this year.\n\n### Detail\nDetail text.");
  assertEquals(findSection(doc, "## Risks"), "## Risks\nThe risks.");
  assertEquals(findSection(doc, "Nothing"), null);
  assertThrows(() => compose(docParts(doc), "document", { scope: "highlight", passage: "absent words" }), BadRequest, SENTENCES.notFoundPassage);
  assertThrows(() => compose(docParts(doc), "document", { scope: "section", passage: "Absent" }), BadRequest, SENTENCES.notFoundSection);
  assertEquals(ids(must(compose(docParts(doc), "document", { scope: "section", passage: "Costs" }).m)), ["documents/x.md"], "the document stays the one item");
  assertEquals(must(compose(docParts(doc), "document", {}).m).text, doc, "no scope is the whole document");
});

Deno.test("U9: the preview and the request are one function: the same parts and options give the same items, order and text, and `included` is exactly the ticked set", () => {
  const o = { scope: "chosen", chosen: [{ type: "claim", id: "c-2" }, { type: "claim", id: "c-4" }] };
  const a = must(compose(ideaParts(), "idea", o).m), b = must(compose(ideaParts(), "idea", o).m);
  assertEquals(a, { ...b, included: a.included });
  assertEquals([...a.included].sort(), ["claim:c-2", "claim:c-4"]);
  assertEquals(ids(a), ["i-1", "c-2", "c-4"]);
});

Deno.test("U10: the repo and the route keep the guards in the source: the act-as rule, the owner-checked candidates, no-store, no error text, no second inference path", async () => {
  const repo = await Deno.readTextFile(new URL("./repo/episode_inputs.ts", import.meta.url));
  assert((repo.match(/actingAsAnother\(who\)/g) ?? []).length >= 3, "the idea, report and run resolvers each withhold private claims under act-as");
  assert(/owner_sub = \$2`, \[id, who\.sub\]/.test(repo), "the idea is read by its owner");
  assert(/throw new UnknownChosen\(\)/.test(repo), "an unknown chosen id is one refusal");
  const route = await Deno.readTextFile(new URL("./routes/podcasts.ts", import.meta.url));
  const at = route.indexOf("podcastInputsPreview");
  const block = route.slice(at, route.indexOf("podcastSharePreview", at));
  assert((block.match(/c\.header\("cache-control", "private, no-store"\)/g) ?? []).length >= 2, "no-store is set on the answer and again on the refusal");
  assert(!/\.message|\.stack/.test(block), "the route puts no error text in a body");
  assert(/return fail\(c, e\)/.test(block));
  const pod = await Deno.readTextFile(new URL("./repo/podcasts.ts", import.meta.url));
  assert(!/fetch\(|chat\/completions|LITELLM/.test(pod + repo), "this item opens no route to a model");
  const mw = await Deno.readTextFile(new URL("../middleware/private_no_store.ts", import.meta.url));
  assert(/podcasts.{1,3}inputs-preview/.test(mw), "the private no-store net covers the preview path, so a refusal before the route is no-store too");
  const logic = await Deno.readTextFile(new URL("./logic/pod_about.ts", import.meta.url));
  assert(!/Deno\.|fetch\(|import .*db/.test(logic), "the logic is pure");
});

Deno.test("U11: the renderer's bounds agree with the workbench's (focus 300, length 3 to 60), read from its source when the recipe is present", async () => {
  let src = "";
  for (const rel of ["../../../../recipes/daily-digest/src/podcast/input-kinds.ts", "/recipes/daily-digest/src/podcast/input-kinds.ts"]) {
    try { src = await Deno.readTextFile(rel.startsWith("/") ? rel : new URL(rel, import.meta.url)); break; } catch { /* not in this image */ }
  }
  if (!src) return;
  assert(new RegExp(`FOCUS_MAX = ${FOCUS_MAX};`).test(src), "FOCUS_MAX agrees");
  assert(new RegExp(`LENGTH_MIN = ${LENGTH_MIN};`).test(src) && new RegExp(`LENGTH_MAX = ${LENGTH_MAX};`).test(src), "the length bounds agree");
});

Deno.test("U12: the route's schema types the options loosely on purpose: a refusal is the logic's fixed sentence, never a schema message that could echo a value", async () => {
  const sch = await Deno.readTextFile(new URL("./schemas/podcasts.ts", import.meta.url));
  const block = sch.slice(sch.indexOf("PodAboutOptions = z.object"), sch.indexOf('.openapi("PodcastAboutOptions")'));
  assert(!/\.(min|max|int|regex|refine|enum)\(/.test(block), "no bound or refinement in the zod schema of the options");
});

// ---- tester attempt 1 (D1 D2 D3) and the operator's decision 2026-12-17: sources are tickable ----
Deno.test("U13: a ticked source is in the items and gives its block to the text; an unticked source gives nothing; under all and this a source is never in", () => {
  const p = withSources(ideaParts(), 3);
  const m = must(compose(p, "idea", { scope: "chosen", chosen: [{ type: "source", id: "s-2" }, { type: "claim", id: "c-1" }] }).m);
  assertEquals(ids(m), ["i-1", "c-1", "s-2"], "the thing, then its claims, then its sources, each in the thing's own order");
  assert(m.text.endsWith("Source: Source 2\nexcerpt 2"));
  assert(!m.text.includes("excerpt 1") && !m.text.includes("excerpt 3") && !m.text.includes("claim text 2"), "an unticked source or claim is not in the text");
  for (const scope of ["all", "this"]) assertEquals(ids(must(compose(p, "idea", { scope }).m)).filter((i) => i.startsWith("s-")), [], scope);
  assertEquals(must(compose(p, "idea", {}).m).text, must(compose(ideaParts(), "idea", {}).m).text, "no options: sources change nothing");
});

Deno.test("U14: a chosen source that is not one of THIS thing's sources (another's, hidden, erased, made up) is unknown, like a claim; the type is part of the key", () => {
  const p = withSources(ideaParts(), 2);
  for (const bad of [{ type: "source", id: "s-9" }, { type: "source", id: "c-1" }, { type: "claim", id: "s-1" }, { type: "source", id: "S-1" }]) {
    const r = compose(p, "idea", { scope: "chosen", chosen: [{ type: "source", id: "s-1" }, bad] });
    assertEquals(r.m, null, JSON.stringify(bad));
    assertEquals(r.unknown.length, 1);
  }
  assertEquals(parseOptions({ scope: "chosen", chosen: [{ type: "source", id: "s-1" }, { type: "claim", id: "s-1" }] }, "idea").chosen?.length, 2, "the same id as a claim and as a source are two items");
});

Deno.test("U15 (D1): the text limit is applied in compose, so the preview and the request agree: text at most TEXT_MAX, an item that does not fit whole is left out of the text AND the items, in order", () => {
  const big = "x".repeat(TEXT_MAX - 100);
  const p: Parts = { ...ideaParts(0), pre: [big], candidates: [claim(1, "c".repeat(60)), claim(2, "d".repeat(60)), claim(3, "e".repeat(10))], claimsTotal: 3 };
  const m = must(compose(p, "idea", { scope: "chosen", chosen: [1, 2, 3].map((n) => ({ type: "claim", id: `c-${n}` })) }).m);
  assert(m.text.length <= TEXT_MAX);
  assertEquals(ids(m), ["i-1", "c-1"], "the second claim does not fit whole: it and the one after it are out, in order");
  assertEquals(m.leftOut, 2);
  assert(m.cut);
  assertEquals([...m.included], ["claim:c-1"]);
  // the same through the legacy all scope
  const all = must(compose(p, "idea", {}).m);
  assertEquals(ids(all), ["i-1", "c-1"]);
  // a thing's own text longer than the limit is cut, and nothing after it is in
  const huge = must(compose({ ...ideaParts(2), pre: ["y".repeat(TEXT_MAX + 5000)] }, "idea", {}).m);
  assertEquals(huge.text.length, TEXT_MAX);
  assertEquals(ids(huge), ["i-1"]);
  assert(huge.cut && huge.leftOut === 2);
  // under the limit nothing is cut
  const small = must(compose(ideaParts(), "idea", {}).m);
  assert(!small.cut && small.leftOut === 0);
  // a cut never splits a surrogate pair
  const emoji = must(compose({ ...ideaParts(0), pre: ["\u{1F600}".repeat(TEXT_MAX)] }, "idea", {}).m);
  assert(!/[\uD800-\uDBFF]$/.test(emoji.text));
});

Deno.test("U16 (D2): a passage is found in linear time: a 4 MiB document and a 4000-character passage that does not match answer in well under a second; a match is returned as written", () => {
  const word = "lorem ";
  const doc = word.repeat(700_000); // ~4 MiB
  const passage = ("lorem ".repeat(660) + "ipsum").slice(0, 4000);
  const t0 = performance.now();
  assertEquals(findPassage(doc, passage), null);
  const ms = performance.now() - t0;
  assert(ms < 1500, `a non-matching highlight took ${Math.round(ms)} ms`);
  assertEquals(findPassage("one  two\nthree   four", "two three"), "two\nthree");
  assertEquals(findPassage("aab aab aac", "aab aac"), "aab aac", "the table backs up: a partial match is not lost");
  assertEquals(findPassage("a b c", "c d"), null);
  assertEquals(findPassage("a b", "a b c"), null);
  assertEquals(findPassage("a x b", "a b"), null, "words must be adjacent: a partial match that is broken starts over");
  assertEquals(findPassage("a a b", "a b"), "a b");
  // the document handed to the search is already cut to TEXT_MAX by the resolver (the only text a request can hold)
  const clipped = clipText(doc);
  const t1 = performance.now();
  assertEquals(findPassage(clipped, passage), null);
  assert(performance.now() - t1 < 300);
});

Deno.test("U17 (D3): a focus (and an id) with a bidi override or isolate, a zero-width space, a byte-order mark or a tag character is refused with the fixed sentence; ordinary text, accents and a joiner stay", () => {
  const bad = ["\u202E", "\u200B", "\u2066", "\u2069", "\uFEFF", "\u200E", "\u00AD", "\u2060", "\u{E0041}", "\u0085"];
  for (const c of bad) {
    const e = assertThrows(() => parseOptions({ focus: `a${c}b` }, "idea"), BadRequest, undefined, c.codePointAt(0)!.toString(16));
    assertEquals(e.message, SENTENCES.focus);
    assertThrows(() => parseOptions({ scope: "chosen", chosen: [{ type: "claim", id: `a${c}b` }] }, "idea"), BadRequest);
  }
  const ok = "caf\u00E9 na\u00EFve \u0645\u06A9\u200C\u062A\u0628 \u{1F468}\u200D\u{1F469}";
  assertEquals(parseOptions({ focus: ok }, "idea").focus, ok);
});

Deno.test("U18 (review 1 blocker): the section search is linear: a heading line of alternating spaces and tabs, or of hashes and spaces, cannot hold the process; the answer is the same as before", () => {
  for (const n of [1500, 4000, 20_000]) {
    const mixed = "# Intro\nhello\n\n# a" + " \t".repeat(n / 2) + "x\nbody\n";
    const hashes = "# Intro\n\n#" + " #".repeat(n / 2) + " \n# Real\nbody\n";
    for (const doc of [mixed, hashes, "#" + " ".repeat(n) + "\n", "# " + "\t".repeat(n) + "\n#### " + " #".repeat(n / 2)]) {
      const t0 = performance.now();
      assertEquals(findSection(doc, "Missing heading"), null);
      findSection(doc, "Real");
      const ms = performance.now() - t0;
      assert(ms < 300, `${n}: a section search took ${Math.round(ms)} ms`);
    }
  }
  // the whole clipped document at the limit, every line a long mixed-whitespace heading
  const line = "## h" + " \t".repeat(500) + "z\n";
  const doc = line.repeat(Math.floor(60000 / line.length));
  const t1 = performance.now();
  assertEquals(findSection(doc, "no such"), null);
  assert(performance.now() - t1 < 500, "a full document of long heading lines");
  // behaviour is unchanged: names are compared without case and spacing, a closing run of hashes is ignored, the section ends at the next heading of the same or a higher level
  const d = "# T\nintro\n## Costs  ##\nthe costs\n### Detail\nd\n## Risks #\nr\n";
  assertEquals(findSection(d, "costs"), "## Costs  ##\nthe costs\n### Detail\nd");
  assertEquals(findSection(d, "## Risks"), "## Risks #\nr");
  assertEquals(findSection(d, "Detail"), "### Detail\nd");
  assertEquals(findSection("#NoSpace\nx", "NoSpace"), null, "a heading needs white space after its hashes");
  assertEquals(findSection("####### seven\nx", "seven"), null, "more than six hashes is not a heading");
  assertEquals(findSection("## a b   c\ntext", "a  b c"), "## a b   c\ntext");
});

// The About dialog's pure rules (rwr-pod-about): the scopes each kind offers (the deferred ones are never offered), what a preview must answer to be
// trusted, the request built from it, the length, the focus line and a document's section.
import { describe, it, expect } from "vitest";
import {
  canChoose, chosenFrom, firstScope, includedKeys, keyOf, makeBody, mapPreview, meaningOf, minutesOf, needsPassage, oneLine, optionsOf, sectionAt, sectionRepeats, snapToWords, SCOPES, SENTENCE, PREVIEW_SENTENCE,
  type Asked, type Preview,
} from "../src/components/about/about-data";

const lim = { focusChars: 300, passageChars: 4000, chosenMax: 200, lengthMin: 3, lengthMax: 60, lengthPresets: [5, 10, 15, 25] };
const answer = (over: Record<string, unknown> = {}) => ({
  kind: "idea", id: "i-1", scope: "this", scopes: ["all", "this", "chosen"],
  items: [{ type: "idea", id: "i-1", label: "An idea", marker: "private", included: true }, { type: "claim", id: "c-1", label: "One", marker: "cloud", included: false }, { type: "source", id: "s-1", label: "Src", marker: "private", included: false }],
  counts: { idea: 1 }, candidates: { idea: 1, claim: 1, source: 1 }, cut: false, limit: 199, text_clipped: false, left_out: 0, sources_limit: 50, text_chars: 10,
  limits: { focus_chars: 300, passage_chars: 4000, chosen_max: 200, length_min: 3, length_max: 60, length_presets: [5, 10, 15, 25] }, ...over,
});
const asked = (over: Partial<Asked> = {}): Asked => ({ scope: "this", passage: null, chosen: [], ...over });

describe("the scopes each kind offers", () => {
  it("idea: this and chosen only; run and report: all, this, chosen; document: highlight, section, whole; topic: whole", () => {
    expect(SCOPES.idea.map((s) => s.key)).toEqual(["this", "chosen"]);
    expect(SCOPES.run.map((s) => s.key)).toEqual(["all", "this", "chosen"]);
    expect(SCOPES.report.map((s) => s.key)).toEqual(["all", "this", "chosen"]);
    expect(SCOPES.document.map((s) => s.key)).toEqual(["highlight", "section", "whole"]);
    expect(SCOPES.topic.map((s) => s.key)).toEqual(["whole"]);
  });
  it("never offers the deferred ones: connections, with-sources, a document's chosen", () => {
    const all = JSON.stringify(SCOPES);
    expect(all).not.toMatch(/connections|with-sources|edges|its sources/i);
    expect(SCOPES.document.some((s) => s.key === "chosen")).toBe(false);
    expect(canChoose("document")).toBe(false);
    expect(canChoose("idea")).toBe(true);
  });
  it("opens on the highlight when there is one, else the section, else the whole; the others on their first scope", () => {
    expect(firstScope("document", { highlight: "words", section: "H" })).toBe("highlight");
    expect(firstScope("document", { highlight: null, section: "H" })).toBe("section");
    expect(firstScope("document", {})).toBe("whole");
    expect(firstScope("idea", {})).toBe("this");
    expect(firstScope("run", {})).toBe("all");
    expect(firstScope("topic", {})).toBe("whole");
    expect(needsPassage("highlight") && needsPassage("section") && !needsPassage("whole") && !needsPassage("chosen")).toBe(true);
  });
});

describe("a preview is trusted only when it answers the question that was asked", () => {
  it("maps a good answer", () => {
    const p = mapPreview(answer(), "idea", "i-1", asked());
    expect(p.items).toHaveLength(3);
    expect(p.items[1]).toMatchObject({ type: "claim", marker: "cloud", included: false });
    expect(p.limits.lengthPresets).toEqual([5, 10, 15, 25]);
  });
  it("refuses another thing, another kind, another scope than the one asked, and a shape that is not the route's", () => {
    expect(() => mapPreview(answer({ id: "other" }), "idea", "i-1", asked())).toThrow();
    expect(() => mapPreview(answer({ kind: "run" }), "idea", "i-1", asked())).toThrow();
    expect(() => mapPreview(answer({ scope: "chosen" }), "idea", "i-1", asked())).toThrow();
    expect(() => mapPreview({ items: "x" }, "idea", "i-1", asked())).toThrow();
    expect(() => mapPreview(null, "idea", "i-1", asked())).toThrow();
    expect(() => mapPreview(answer({ items: [{ type: "", id: "" }] }), "idea", "i-1", asked())).toThrow();
  });
  it("an unknown marker is private, never a softer word", () => {
    expect(mapPreview(answer({ items: [{ type: "idea", id: "i-1", label: "x", marker: "weird", included: true }] }), "idea", "i-1", asked()).items[0].marker).toBe("private");
  });
});

describe("the request is made from what the preview showed", () => {
  const pv = (a: Asked, items = answer().items): Preview => mapPreview(answer({ scope: a.scope, items }), "idea", "i-1", a);
  it("options carry the scope, the passage only for a passage scope, the chosen only for chosen", () => {
    expect(optionsOf(asked())).toEqual({ scope: "this" });
    expect(optionsOf(asked({ scope: "highlight", passage: "p" }))).toEqual({ scope: "highlight", passage: "p" });
    expect(optionsOf(asked({ scope: "whole", passage: "p" }))).toEqual({ scope: "whole" });
    expect(optionsOf(asked({ scope: "chosen", chosen: [{ type: "claim", id: "c-1" }] }))).toEqual({ scope: "chosen", chosen: [{ type: "claim", id: "c-1" }] });
    expect(optionsOf(asked({ scope: "this", chosen: [{ type: "claim", id: "c-1" }] }))).toEqual({ scope: "this" });
  });
  it("the body is the preview's scope and ticked ids plus focus and length; an id the preview did not list is not sent", () => {
    const a = asked({ scope: "chosen", chosen: [{ type: "claim", id: "c-1" }, { type: "claim", id: "ghost" }, { type: "source", id: "s-1" }] });
    const b = makeBody(pv(a), "team-1", "  A title  ", "  steer it  ", 15);
    expect(b).toEqual({ team_id: "team-1", title: "A title", from: { kind: "idea", id: "i-1" }, options: { scope: "chosen", chosen: [{ type: "claim", id: "c-1" }, { type: "source", id: "s-1" }], focus: "steer it", length_minutes: 15 } });
  });
  it("no focus and no length are left out, not sent empty; a long title is cut to 200", () => {
    const b = makeBody(pv(asked()), "t", "x".repeat(300), "   ", null);
    expect(b.options).toEqual({ scope: "this" });
    expect(b.title).toHaveLength(200);
    expect(makeBody(pv(asked()), "t", "   ", "", null).title).toBe("A new episode");
  });
  it("chosenFrom keeps the order the thing lists them and only claims and sources; includedKeys is what is in now", () => {
    const p = pv(asked({ scope: "all" }), [{ type: "idea", id: "i-1", label: "I", marker: "private", included: true }, { type: "claim", id: "c-2", label: "B", marker: "private", included: true }, { type: "claim", id: "c-1", label: "A", marker: "private", included: false }, { type: "source", id: "s-1", label: "S", marker: "private", included: false }] as any);
    expect([...includedKeys(p)]).toEqual(["claim:c-2"]);
    expect(chosenFrom(p.items, new Set(["source:s-1", "claim:c-2", "idea:i-1"]))).toEqual([{ type: "claim", id: "c-2" }, { type: "source", id: "s-1" }]);
    expect(keyOf({ type: "claim", id: "c-2" })).toBe("claim:c-2");
  });
});

describe("length, focus and section", () => {
  it("a preset is its minutes; a custom text is a whole number within the limits, else none", () => {
    expect(minutesOf({ kind: "preset", minutes: 15 }, lim)).toBe(15);
    for (const [t, want] of [["3", 3], ["60", 60], ["7", 7], [" 12 ", 12], ["2", null], ["61", null], ["", null], ["1.5", null], ["1e1", null], ["-5", null], ["abc", null], ["012", 12], ["0012", null], ["1000", null]] as [string, number | null][]) {
      expect(minutesOf({ kind: "custom", text: t }, lim), t).toBe(want);
    }
  });
  it("the focus is one line of plain text: newlines, controls, bidi and format characters go; the cut is the limit", () => {
    expect(oneLine("a\nb\r\nc\td", 300)).toBe("a b c d");
    expect(oneLine("x\u0000y\u202Ez\u200Bw\u2028v\uFEFFu", 300)).toBe("xyzwvu");
    expect(oneLine("a".repeat(400), 300)).toHaveLength(300);
    expect(oneLine("kept \u200D joiner", 300)).toContain("\u200D"); // a ZWJ is kept, as the server keeps it
  });
  it("the focus is cut at a code point: never through an emoji or a surrogate pair, never past the limit", () => {
    const smile = String.fromCodePoint(0x1f600);
    const a = oneLine("a".repeat(299) + smile, 300);
    expect(a).toBe("a".repeat(299));
    expect(a.length).toBe(299);
    expect(oneLine("a".repeat(298) + smile, 300)).toBe("a".repeat(298) + smile);
    expect(oneLine(smile.repeat(200), 300)).toBe(smile.repeat(150));
    for (const s of [a, oneLine("b".repeat(10) + smile, 11)]) expect(/[\uD800-\uDBFF]$/.test(s)).toBe(false);
  });
  it("the section above a place is the nearest heading before it; none above is null", () => {
    const body = "intro\n\n# Top\ntext\n## Part A\nmore words\n### Deep ###\nlast";
    expect(sectionAt(body, body.indexOf("more"))).toBe("Part A");
    expect(sectionAt(body, body.indexOf("last"))).toBe("Deep");
    expect(sectionAt(body, body.indexOf("text"))).toBe("Top");
    expect(sectionAt(body, 3)).toBeNull();
    expect(sectionAt("", 0)).toBeNull();
    expect(sectionAt("# \nx", 4)).toBeNull();
  });
  it("only 400, 404 and 409 mean something; the sentences are the app's own", () => {
    expect([400, 404, 409, 403, 500, 0, 502].map(meaningOf)).toEqual([400, 404, 409, 0, 0, 0, 0]);
    for (const s of [SENTENCE[400], SENTENCE[404], SENTENCE[409], PREVIEW_SENTENCE[400], PREVIEW_SENTENCE[404], PREVIEW_SENTENCE[409]]) expect(s.length).toBeGreaterThan(20);
  });
});

describe("round 5: a highlight is whole words, and a repeated heading is not one section", () => {
  const D = "The quick brown fox jumps over the lazy dog.";
  it("snapToWords widens a selection to the words it touches: a mid-word start and a stop before the full stop", () => {
    const at = (s: string) => D.indexOf(s);
    expect(snapToWords(D, at("uick"), at("uick") + "uick brown".length)).toBe("quick brown");
    expect(snapToWords(D, at("lazy"), at("lazy") + "lazy dog".length)).toBe("lazy dog.");
    expect(snapToWords(D, at("dog"), at("dog") + 3)).toBe("dog.");
    expect(snapToWords(D, at("brown"), at("brown") + 5)).toBe("brown");
    expect(snapToWords(D, 5, 3)).toBe("The quick"); // a backwards selection
    expect(snapToWords(D, 3, 4)).toBeNull(); // only a space
    expect(snapToWords(D, 7, 7)).toBeNull();
    expect(snapToWords("a\nsecond line here", 0, 6)).toBe("a\nsecond");
  });
  it("sectionRepeats: true when two headings read the same (case and spacing ignored), false for a name that occurs once", () => {
    const b = "# Plan\nx\n## Notes\na\n## notes  \nb\n## Power\nc";
    expect(sectionRepeats(b, "Notes")).toBe(true);
    expect(sectionRepeats(b, "Power")).toBe(false);
    expect(sectionRepeats(b, "Plan")).toBe(false);
    expect(sectionRepeats("# A\n## A ##\n", "A")).toBe(true);
  });
  it("sectionAt reads a heading as the server does: a closing run of hashes goes, a hash glued to the text stays", () => {
    expect(sectionAt("## Closed ##\ntext", 20)).toBe("Closed");
    expect(sectionAt("# C#\ntext", 9)).toBe("C#");
    expect(sectionAt("#NoSpace\ntext", 12)).toBeNull();
  });
});

describe("round 6: a heading the server cannot look up by its own name is not offered as a section", () => {
  it("a title that starts with # (the server strips leading hashes from the name it is given, so it would find a different heading)", () => {
    const b = "# Plan\n## #tag\nx\n## tag\ny";
    expect(sectionAt(b, b.indexOf("x") + 1)).toBe("#tag");
    expect(sectionRepeats(b, "#tag")).toBe(true);
    expect(sectionRepeats(b, "tag")).toBe(false);
    expect(sectionRepeats("## #only\nx", "#only")).toBe(true);
  });
});

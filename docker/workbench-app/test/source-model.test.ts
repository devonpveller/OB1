// rwr-source: the one-source screen's pure rules - where claims are underlined, what an overlapped chunk start is, which words a
// section cite pins, what a selection may cite, where the person opened the source from. No network, no DOM.
import { describe, it, expect } from "vitest";
import { chunkText, sectionsFor, placeClaim } from "../e2e/source-logic.mjs";
import { TEXT_1, TEXT_2 } from "../e2e/library-fake.mjs";
import {
  QUOTE_MAX, SECTION_QUOTE_MAX, edgeWords, openedFromOf, overlapLen, pieces, sectionCite, selectionCite, type ReaderChunk, type ReaderSection,
} from "../src/screens/source/source-model";

const chunksOf = (text: string): ReaderChunk[] => {
  const rows = chunkText(text).map((content: string, idx: number) => ({ idx, content }));
  const { chunkSection } = sectionsFor(text, rows);
  return rows.map((c: { idx: number; content: string }, i: number) => ({ ...c, section: chunkSection[i], claims: [] }));
};
const sectionsOf = (text: string): ReaderSection[] => {
  const rows = chunkText(text).map((content: string, idx: number) => ({ idx, content }));
  return sectionsFor(text, rows).sections.map((s: { name: string; level: number; first_chunk_idx: number | null }) => ({ name: s.name, level: s.level, firstChunk: s.first_chunk_idx }));
};
const claim = (id: string, span: { start: number; end: number } | null, overlap: number | null = span ? 1 : 0.8) =>
  ({ claimId: id, text: "t " + id, edge: "states", tag: "sourced", status: "active", span, overlap });

describe("pieces: where the claims are underlined", () => {
  it("a verbatim claim underlines exactly its span, nothing else", () => {
    const c = "The flange needs 12 Nm of torque. Check the bolt pattern.";
    const out = pieces(c, [claim("a", { start: 4, end: 32 })], 0);
    expect(out.map((p) => p.text).join("")).toBe(c);
    expect(out.filter((p) => p.claims.length).map((p) => [p.text, p.claims])).toEqual([[c.slice(4, 32), ["a"]]]);
  });
  it("a claim placed by overlap (no span) underlines nothing: the chunk carries a marker instead", () => {
    const c = "A wet gasket creeps.";
    const out = pieces(c, [claim("b", null)], 0);
    expect(out).toHaveLength(1);
    expect(out[0].claims).toEqual([]);
  });
  it("two claims that share words: the shared stretch names both, in the order their spans start", () => {
    const c = "0123456789ABCDEFGHIJ";
    const out = pieces(c, [claim("x", { start: 2, end: 10 }), claim("y", { start: 6, end: 14 })], 0);
    expect(out.map((p) => p.text).join("")).toBe(c);
    expect(out.map((p) => [p.text, p.claims])).toEqual([
      ["01", []], ["2345", ["x"]], ["6789", ["x", "y"]], ["ABCD", ["y"]], ["EFGHIJ", []],
    ]);
  });
  it("a span the page cannot trust is ignored, never cut or thrown: outside the text, empty, backwards, fractional", () => {
    const c = "short text";
    for (const span of [{ start: 50, end: 60 }, { start: 5, end: 5 }, { start: 8, end: 3 }, { start: -2, end: 4 }, { start: 1.5, end: 4 }, { start: 2, end: 99 }]) {
      const out = pieces(c, [claim("z", span)], 0);
      expect(out.map((p) => p.text).join(""), JSON.stringify(span)).toBe(c);
      expect(out.every((p) => p.claims.length === 0), JSON.stringify(span)).toBe(true);
    }
  });
  it("the part a chunk shares with the one above it is marked dim, and a claim in it is still underlined", () => {
    const c = "tail of the one above. new words here";
    const out = pieces(c, [claim("a", { start: 5, end: 12 })], 22);
    expect(out.map((p) => p.text).join("")).toBe(c);
    expect(out.filter((p) => p.dim).map((p) => p.text).join("")).toBe(c.slice(0, 22));
    expect(out.find((p) => p.claims.includes("a"))?.dim).toBe(true);
    expect(out.filter((p) => !p.dim).every((p) => p.claims.length === 0)).toBe(true);
  });
});

describe("overlapLen: how much of a chunk repeats the end of the one above", () => {
  it("is what the chunker carried (at most 150 characters), and 0 for unrelated text", () => {
    const cs = chunksOf(TEXT_2);
    expect(cs.length).toBeGreaterThan(1);
    for (let i = 1; i < cs.length; i++) {
      const n = overlapLen(cs[i - 1].content, cs[i].content);
      expect(n, `chunk ${i}`).toBeGreaterThan(20);
      expect(n).toBeLessThanOrEqual(150);
      expect(cs[i - 1].content.endsWith(cs[i].content.slice(0, n))).toBe(true);
    }
    expect(overlapLen("alpha beta gamma delta epsilon zeta", "completely different words follow here")).toBe(0);
    expect(overlapLen("", "x")).toBe(0);
  });
  it("a short coincidence is not an overlap", () => {
    expect(overlapLen("the end.", "end. and then more text")).toBe(0);
  });
});

describe("sectionCite: the words a section cite pins", () => {
  it("is the first sentence under the heading, and those words are in the source text exactly", () => {
    const cs = chunksOf(TEXT_1);
    const secs = sectionsOf(TEXT_1);
    const gasket = sectionCite(cs, secs, "Gasket");
    expect(gasket).toEqual({ section: "Gasket", quote: "Seat the gasket dry." });
    for (const s of secs) {
      const c = sectionCite(cs, secs, s.name);
      expect(c, s.name).not.toBeNull();
      expect(TEXT_1.includes(c!.quote), `${s.name}: ${c!.quote}`).toBe(true);
    }
  });
  it("on a long source every section's words are still in the source text, and never longer than the cap", () => {
    const cs = chunksOf(TEXT_2);
    const secs = sectionsOf(TEXT_2);
    expect(secs.length).toBe(5);
    for (const s of secs) {
      const c = sectionCite(cs, secs, s.name)!;
      expect(c.quote.length).toBeGreaterThan(0);
      expect(c.quote.length).toBeLessThanOrEqual(SECTION_QUOTE_MAX);
      expect(TEXT_2.includes(c.quote), `${s.name}: ${c.quote}`).toBe(true);
    }
  });
  it("a heading with nothing after it pins the heading itself", () => {
    const text = "# Only a title";
    expect(sectionCite(chunksOf(text), sectionsOf(text), "Only a title")).toEqual({ section: "Only a title", quote: "Only a title" });
  });
  it("a long first sentence is cut at a word and the cut is still a prefix of the text", () => {
    const long = ("word ".repeat(200)).trim() + ".";
    const text = `## Big\n\n${long}`;
    const c = sectionCite(chunksOf(text), sectionsOf(text), "Big")!;
    expect(c.quote.length).toBeLessThanOrEqual(SECTION_QUOTE_MAX);
    expect(long.startsWith(c.quote)).toBe(true);
    expect(c.quote.endsWith(" ")).toBe(false);
  });
  it("no cite when the heading cannot be found in its chunk, or the section is unknown", () => {
    const cs = chunksOf(TEXT_1);
    expect(sectionCite(cs, [{ name: "Ghost", level: 2, firstChunk: 0 }], "Ghost")).toBeNull();
    expect(sectionCite(cs, [{ name: "Gasket", level: 2, firstChunk: null }], "Gasket")).toBeNull();
    expect(sectionCite(cs, sectionsOf(TEXT_1), "Nope")).toBeNull();
  });
});

describe("selectionCite: what a selected part may pin", () => {
  it("trims the ends and keeps the words as they are", () => {
    expect(selectionCite("  Seat the gasket dry.  ")).toEqual({ ok: true, quote: "Seat the gasket dry." });
  });
  it("refuses nothing selected", () => {
    expect(selectionCite("   ").ok).toBe(false);
    expect(selectionCite("").ok).toBe(false);
  });
  it("refuses more than the queue holds, counting characters not code units", () => {
    expect(selectionCite("a".repeat(QUOTE_MAX)).ok).toBe(true);
    expect(selectionCite("a".repeat(QUOTE_MAX + 1)).ok).toBe(false);
    expect(selectionCite("\u{1F600}".repeat(QUOTE_MAX)).ok).toBe(true);
  });
  it("refuses a control character (the queue would refuse it too)", () => {
    expect(selectionCite("bad\u0000text").ok).toBe(false);
    expect(selectionCite("tab\tis fine").ok).toBe(true);
  });
});

describe("openedFromOf: where the source was opened from", () => {
  it("names a known place, from the address", () => {
    expect(openedFromOf("?source=abc&from=search")).toEqual({ key: "search", label: "Search" });
    expect(openedFromOf("?from=document&source=abc")).toEqual({ key: "document", label: "a document" });
  });
  it("anything else is the Library: an address never carries a title or a path through it", () => {
    for (const s of ["?source=abc", "?source=abc&from=", "?source=abc&from=Some%20Title", "?source=abc&from=../x", "?source=abc&from=search&from=home"]) {
      expect(openedFromOf(s).key, s).toBe(s.endsWith("from=home") ? "search" : "library");
    }
  });
});

describe("edgeWords", () => {
  it("says how the source stands to a claim, in plain words", () => {
    expect(edgeWords("states")).toMatch(/states/i);
    expect(edgeWords("corroborates")).toMatch(/backs/i);
    expect(edgeWords("contradicts")).toMatch(/disagrees/i);
    expect(edgeWords("inferred_from")).toMatch(/inferred/i);
    expect(edgeWords("something_new")).toBe("Linked to this source");
  });
});

describe("the fake's derivation is the server's (placeClaim over the fixtures)", () => {
  it("a verbatim claim has a span and an overlap claim has none", () => {
    const rows = chunkText(TEXT_1).map((content: string, idx: number) => ({ idx, content }));
    expect(placeClaim("The flange needs 12 Nm of torque at assembly.", rows)?.span).not.toBeNull();
    expect(placeClaim("A wet gasket creeps under heat, loses its seal, and a dry gasket seats", rows)?.span).toBeNull();
    expect(placeClaim("Titanium bolts never fatigue in service", rows)).toBeNull();
  });
});

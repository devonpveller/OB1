// rwr-source attempt 1, Case 3: a section cite must pin words that are (1) in the source text exactly, (2) inside ITS OWN section, and
// (3) the section the person clicked - by position, never by name. The cites are computed from the source's own text (the page reads
// it) and the reader's section list, so the property is checked against the REAL chunker and the REAL section derivation on fuzzed texts.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { chunkText as fakeChunk, sectionsFor as fakeSections } from "../e2e/source-logic.mjs";
import { TEXT_3 } from "../e2e/library-fake.mjs";
import { SECTION_QUOTE_MAX, occurrences, sectionCites, type ReaderSection } from "../src/screens/source/source-model";

type Derive = { chunkText: (t: string) => string[]; sectionsFor: (t: string, c: { idx: number; content: string }[]) => { sections: { name: string; level: number; first_chunk_idx: number | null }[] } };
const FAKE: Derive = { chunkText: fakeChunk, sectionsFor: fakeSections };
const SERVER = resolve(__dirname, "../../workbench/src");
const have = existsSync(resolve(SERVER, "util/chunk.ts")) && existsSync(resolve(SERVER, "contracts/logic/source_reader.ts"));
function load(path: string): Record<string, any> {
  const js = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} as Record<string, any> };
  new Function("exports", "module", js)(mod.exports, mod);
  return mod.exports;
}
const sectionsOf = (d: Derive, text: string): ReaderSection[] => {
  const rows = d.chunkText(text).map((content, idx) => ({ idx, content }));
  return d.sectionsFor(text, rows).sections.map((s) => ({ name: s.name, level: s.level, firstChunk: s.first_chunk_idx }));
};
// the text of each section by a line scan: from its heading line to the next heading line
function bodies(text: string): { name: string; body: string }[] {
  const out: { name: string; body: string }[] = [];
  let fenced = false;
  for (const l of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s{0,3}(```|~~~)/.test(l)) { fenced = !fenced; if (out.length) out[out.length - 1].body += l + "\n"; continue; }
    const m = fenced ? null : /^(#{1,6})[ \t]+(.+?)[ \t#]*$/.exec(l);
    if (m && m[2].trim()) out.push({ name: m[2].trim(), body: "" });
    else if (out.length) out[out.length - 1].body += l + "\n";
  }
  return out;
}
const cites = (d: Derive, text: string) => sectionCites(text, sectionsOf(d, text));

describe("section cites by position", () => {
  it("two sections with one name each cite their OWN opening sentence", () => {
    const c = cites(FAKE, TEXT_3);
    const secs = sectionsOf(FAKE, TEXT_3);
    expect(secs.map((s) => s.name)).toEqual(["Guide", "Notes", "Setup", "Notes", "Gasket removal", "Gasket", "Empty", "Sub", "Again"]);
    expect(c.map((x) => x?.quote)).toEqual([
      "Guide", "First notes sentence.", "Do the setup.", "Second notes sentence.", "Pull the old ring out.", "Seat the gasket dry.", "Empty", "Sub body here.", "Seat the gasket dry.",
    ]);
    expect(c.map((x) => x?.section)).toEqual(secs.map((s) => s.name));
  });
  it("a heading whose name is a prefix of an earlier heading cites its own text, not the earlier one's", () => {
    const t = "# Manual\n\n## Gasket removal\nPull the old ring out.\n\n## Gasket\nSeat the gasket dry.\n";
    expect(cites(FAKE, t).map((x) => x?.quote)).toEqual(["Manual", "Pull the old ring out.", "Seat the gasket dry."]);
  });
  it("a heading directly followed by a sub-heading pins its own name, never the next heading line", () => {
    const t = "## torque\n### torque\nTighten evenly.\n";
    expect(cites(FAKE, t).map((x) => x?.quote)).toEqual(["torque", "Tighten evenly."]);
  });
  it("the opening sentence stops at the end of its line, so it never runs into the next paragraph or heading", () => {
    const t = "## A\nfirst words without a stop\n## B\nsecond.\n";
    expect(cites(FAKE, t).map((x) => x?.quote)).toEqual(["first words without a stop", "second."]);
  });
  it("a text whose headings the reader's list does not match gives no cite at all (nothing is guessed)", () => {
    const secs = sectionsOf(FAKE, TEXT_3).slice(0, 3);
    expect(sectionCites(TEXT_3, secs).every((x) => x === null)).toBe(true);
    expect(sectionCites("## Other\n\nx.\n", [{ name: "Notes", level: 2, firstChunk: 0 }])).toEqual([null]);
  });
  it("a long first sentence is cut at a word, still a prefix of its line", () => {
    const long = ("word ".repeat(200)).trim() + ".";
    const c = cites(FAKE, `## Big\n\n${long}`)[0]!;
    expect(c.quote.length).toBeLessThanOrEqual(SECTION_QUOTE_MAX);
    expect(long.startsWith(c.quote)).toBe(true);
    expect(c.quote.endsWith(" ")).toBe(false);
  });
  it("CRLF text and fenced headings: the cites match the server's own headings", () => {
    const t = "# T\r\n\r\n```\r\n# not a heading\r\n```\r\n\r\n## Real\r\n\r\nBody here.\r\n";
    const c = cites(FAKE, t);
    expect(c.map((x) => x?.section)).toEqual(["T", "Real"]);
    expect(c[1]!.quote).toBe("Body here.");
    expect(t.includes(c[0]!.quote)).toBe(true);
  });
});

describe("occurrences: words that appear more than once are said so", () => {
  it("counts every place the words occur, overlapping ones too", () => {
    expect(occurrences("a b a b a", "a")).toBe(3);
    expect(occurrences("aaaa", "aa")).toBe(3);
    expect(occurrences("nothing here", "xyz")).toBe(0);
    expect(occurrences("abc", "")).toBe(0);
  });
});

function fuzz(d: Derive, seed: number, n: number) {
  let rnd = seed;
  const r = (k: number) => { rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; return rnd % k; };
  const W = ["torque", "gasket", "Seat", "the", "dry", "flange", "bolt", "Notes", "e.g.", "Summary", "x", "Gasket", "Gasket removal"];
  let total = 0; const bad: string[] = [];
  for (let k = 0; k < n; k++) {
    let t = "";
    const nh = 1 + r(6);
    for (let h = 0; h < nh; h++) {
      t += "#".repeat(1 + r(3)) + " " + W[r(W.length)] + (r(2) ? " " + W[r(W.length)] : "") + (r(2) ? "\n\n" : "\n");
      const np = r(3);
      for (let p = 0; p < np; p++) {
        const ns = 1 + r(3);
        for (let s = 0; s < ns; s++) t += Array.from({ length: 2 + r(6) }, () => W[r(W.length)]).join(" ") + (r(4) ? ". " : r(2) ? "\n" : " ");
        t += "\n\n";
      }
    }
    if (r(3) === 0) t = t.replace(/\n/g, "\r\n");
    const secs = sectionsOf(d, t);
    const got = sectionCites(t, secs);
    const bs = bodies(t);
    if (got.length !== secs.length || bs.length !== secs.length) { bad.push("shape " + JSON.stringify(t)); continue; }
    got.forEach((c, i) => {
      if (!c) { bad.push("null " + JSON.stringify({ t, i })); return; }
      total++;
      const own = bs[i].body.includes(c.quote) || (bs[i].body.trim() === "" && c.quote === secs[i].name);
      if (!t.includes(c.quote)) bad.push("not in the source " + JSON.stringify({ t, i, q: c.quote }));
      else if (!own) bad.push("not in its own section " + JSON.stringify({ t, i, q: c.quote }));
      else if (c.section !== secs[i].name) bad.push("wrong section label " + JSON.stringify({ t, i }));
    });
  }
  return { total, bad };
}

describe("the property: every section cite is in the source text and inside its own section", () => {
  it("holds over 400 fuzzed texts (the fake's derivation, which the drift test holds to the real one)", () => {
    const { total, bad } = fuzz(FAKE, 7, 400);
    expect(total).toBeGreaterThan(800);
    expect(bad.slice(0, 3)).toEqual([]);
  });
  it.skipIf(!have)("and with the REAL chunker and the REAL section derivation", () => {
    const real = load(resolve(SERVER, "util/chunk.ts"));
    const reader = load(resolve(SERVER, "contracts/logic/source_reader.ts"));
    const { total, bad } = fuzz({ chunkText: real.chunkText, sectionsFor: reader.sectionsFor }, 11, 400);
    expect(total).toBeGreaterThan(800);
    expect(bad.slice(0, 3)).toEqual([]);
  });
});

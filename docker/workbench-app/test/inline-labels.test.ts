// rwr-review-inline-diff: WHERE a part is (src/screens/review/inline-labels.ts). The head's "what" is a caption taken from the drawn segments (test/inline-caption.test.ts),
// not from a parse. A section is named only from a top-level heading; a paragraph number counts top-level paragraphs only; a position only when the part is ONE block.
//   - THE TABLE: shapes of change, each run through the SERVER's splitter (test/support/changes_hunks.ts), with and without the document's text;
//   - THE PROPERTY: over the generators (including every shape the testers found), the section named is CONFIRMED by a second, line-based reading;
//   - THE COST: the document is parsed once per change, each part parses a small window; a count of parses, not only a timing.
import { describe, it, expect } from "vitest";
import { describePart, baseOf, knownOf, type PartIn, type PartView } from "../src/screens/review/inline-diff";
import { parseLog, prepareDoc, labelsOf } from "../src/screens/review/inline-labels";
import { rng, doc, edit, partsOf } from "./inline-diff-gen";

const FENCE = "```";
const DOC = [
  "---", 'title: "T"', "---",
  "# Power", "",
  "First para.", "",
  "## Cooling", "",
  "Second para [3].", "",
  "Third para", "wrapped over two lines.", "",
  "- one", "- two", "",
  "| a | b |", "|---|---|", "| 1 | 2 |", "",
  FENCE, "# not a heading", "x = a[1]", FENCE, "",
  "Setext", "------", "",
  "After setext.", "",
  "<!--", "## hidden heading", "-->", "",
  "Tail para.", "",
].join("\n");

type Row = { name: string; from: string; to: string; where: string; pre?: [string, string] };
// where: "§ section · position"
const S = "§";
const ROWS: Row[] = [
  // ── in the contract ──
  { name: "1 a plain top-level paragraph reworded", from: "First para.", to: "First para, reworded.", where: `${S} Power · ¶1` },
  { name: "1 a line added inside a hard-wrapped paragraph is a reword, not a paragraph added", from: "Third para\nwrapped", to: "Third para\nand more\nwrapped", where: `${S} Cooling · ¶2` },
  { name: "1 a line removed from one", from: "Third para\nwrapped over two lines.", to: "Third para.", where: `${S} Cooling · ¶2` },
  { name: "1 a link [2](url) is not a cite", from: "Third para\n", to: "Third [2](http://x.y) para\n", where: `${S} Cooling · ¶2` },
  { name: "1 a [1] inside inline code is not a cite", from: "Third para\n", to: "Third `a[1]` para\n", where: `${S} Cooling · ¶2` },
  { name: "1 an escaped bracket is not a cite", from: "First para.", to: "First para \\[3].", where: `${S} Power · ¶1` },
  { name: "1 'e.g.' does not end a sentence", from: "First para.", to: "First para, e.g. this one.", where: `${S} Power · ¶1` },
  { name: "1 'U.S.' is an abbreviation, not a sentence end", pre: ["First para.", "Sold in the U.S."], from: "Sold in the U.S.", to: "Sold in the U.S. Army stores.", where: `${S} Power · ¶1` },
  { name: "1 a paragraph after a setext heading names that heading", from: "After setext.", to: "After setext, new.", where: `${S} Setext · ¶1` },
  { name: "1 a heading inside an HTML comment is not the section", from: "Tail para.", to: "Tail para, new.", where: `${S} Setext · ¶2 · end of the document` },
  { name: "1 a heading inside a quote is not the section", pre: ["First para.", "> ## Quoted\n\nFirst para."], from: "First para.", to: "First para, new.", where: `${S} Power · ¶1` },
  { name: "1 list paragraphs do not shift the paragraph number", pre: ["After setext.", "- a list item\n\nAfter setext."], from: "After setext.", to: "After setext, new.", where: `${S} Setext \u00B7 \u00B61` },
  { name: "3 an abbreviation ends no sentence (etc.)", pre: ["First para.", "We sold apples etc."], from: "We sold apples etc.", to: "We sold apples etc. Then we left.", where: `${S} Power \u00B7 \u00B61` },
  { name: "3 a lower-case start is no new sentence", from: "First para.", to: "First para. and then more.", where: `${S} Power \u00B7 \u00B61` },
  { name: "1 a section named by a heading of several lines is not named (nothing independent confirms where it ends)", pre: ["## Cooling", "Cooling\nand more\n-------"], from: "Second para [3].", to: "Second para [3], new.", where: "near line 12" },
  { name: "1 a bare carriage return in the new text is in doubt", from: "First para.", to: "First para.\rand more.", where: "near line 6" },
  { name: "2 a paragraph added", from: "Tail para.\n", to: "Tail para.\n\nNew tail.\n", where: `${S} Setext · new ¶ · end of the document` },
  { name: "2 a paragraph removed (a cite in it is not listed)", from: "Second para [3].\n\n", to: "", where: `${S} Cooling · ¶1` },
  { name: "2 a heading added", from: "Tail para.\n", to: "Tail para.\n\n## Coda\n", where: `${S} Setext · heading · end of the document` },
  { name: "2 a single-paragraph top-level list item added", from: "- two\n", to: "- two\n- three\n", where: `${S} Cooling · list` },
  { name: "3 a sentence added after a sentence", from: "First para.", to: "First para. A second sentence here.", where: `${S} Power · ¶1` },
  { name: "3 a sentence added to a wrapped paragraph", from: "Third para\nwrapped over two lines.", to: "Third para\nwrapped over two lines. Another bit.", where: `${S} Cooling · ¶2` },
  { name: "3 a sentence removed", pre: ["First para.", "First para. Gone soon."], from: "First para. Gone soon.", to: "First para.", where: `${S} Power · ¶1` },
  { name: "4 a cite added", from: "Second para [3].", to: "Second para [3][4].", where: `${S} Cooling · ¶1` },
  { name: "4 a cite taken out", from: "Second para [3].", to: "Second para.", where: `${S} Cooling · ¶1` },
  { name: "4 a reword together with one cite added", from: "Second para [3].", to: "Another paragraph entirely [3][4].", where: `${S} Cooling · ¶1` },
  { name: "5 spacing only", from: "First para.", to: "First  para.", where: `${S} Power · ¶1` },
  { name: "5 line breaks only (two blank lines added)", from: "First para.\n", to: "First para.\n\n\n", where: `${S} Power` },
  { name: "5 a hidden character", from: "First para.", to: "First​ para.", where: `${S} Power · ¶1` },
  { name: "5 a code line's indentation is spacing", from: "x = a[1]\n", to: "  x = a[1]\n", where: `${S} Cooling · code block` },
  { name: "5 spaces doubled either side of an unchanged no-break space are spacing", pre: ["First para.", "First para."], from: "First para.", to: "First     para.", where: `${S} Power · ¶1` },
  // ── not in the contract: the fallback ──
  { name: "a heading and a paragraph added together (more than one block)", from: "Second para [3].\n", to: "Second para [3].\n\n## Heat\n\nIt runs hot.\n", where: `${S} Cooling` },
  { name: "a list item and a paragraph added together", from: "- two\n", to: "- two\n- three\n\nThat is all.\n", where: `${S} Cooling` },
  { name: "a re-wrapped paragraph (line breaks and spaces: two kinds)", from: "Third para\nwrapped over two lines.", to: "Third para wrapped\nover two lines.", where: `${S} Cooling · ¶2` },
  { name: "a space replaced by a no-break space (spacing and hidden: two kinds)", from: "First para.", to: "First para.", where: `${S} Power · ¶1` },
  { name: "code that has a [1] and a [2]", from: "x = a[1]\n", to: "x = a[1] + a[2]\n", where: `${S} Cooling · code block` },
  { name: "a cite taken out and another put in", from: "Second para [3].", to: "Second para [4].", where: `${S} Cooling · ¶1` },
  { name: "two cites added", from: "Second para [3].", to: "Second para [3][4][5].", where: `${S} Cooling · ¶1` },
  { name: "a nested list item", from: "- two\n", to: "- two\n    - child\n", where: `${S} Cooling · list` },
  { name: "a list item reworded", from: "- two", to: "- the second", where: `${S} Cooling · list` },
  { name: "a task item", pre: ["- two", "- [ ] two"], from: "- [ ] two", to: "- [x] two", where: `${S} Cooling` },
  { name: "a table cell", from: "| 1 | 2 |", to: "| 1 | 3 |", where: `${S} Cooling · table` },
  { name: "a heading edited", from: "## Cooling\n", to: "## Cooling down\n", where: `${S} Power · heading` },
  { name: "the front matter", from: 'title: "T"', to: 'title: "T2"', where: "Front matter" },
  { name: "a quoted paragraph added", from: "First para.\n", to: "First para.\n\n> quoted words\n", where: `${S} Power · quote` },
  { name: "a horizontal rule", from: "First para.\n", to: "First para.\n\n---\n", where: `${S} Power` },
  { name: "text inside an HTML comment", from: "## hidden heading", to: "## hidden heading two", where: `${S} Setext` },
  { name: "an unclosed fence swallows what follows", from: "First para.\n", to: "First para.\n\n```\n", where: "near line 8" },
  { name: "an unclosed HTML comment swallows what follows (L7: comments are blocks of the parse)", from: "First para.\n", to: "First para.\n\n<!--\n", where: "near line 8" },
  { name: "a closed HTML comment added is one block: the section, no position", from: "First para.\n", to: "First para.\n\n<!-- a note -->\n", where: `${S} Power` },
  { name: "a paragraph cut in two by a heading", from: "Third para\nwrapped over two lines.", to: "Third para\n\n## New\n\nwrapped over two lines.", where: `${S} Cooling` },
  { name: "two paragraphs reworded in one part", from: "Second para [3].\n\nThird para", to: "Second para [3], new.\n\nThird para, new.", where: `${S} Cooling` },
  { name: "two sentences added (the paragraph is reworded; no sentence is claimed)", from: "First para.", to: "First para. One more here. And another here.", where: `${S} Power · ¶1` },
  { name: "a footnote reference in the paragraph", from: "First para.", to: "First para.[^1]", where: `${S} Power · ¶1` },
  { name: "a link definition added", from: "Tail para.\n", to: "Tail para.\n\n[1]: http://x.y\n", where: `${S} Setext · end of the document` },
];

function run(base: string, proposed: string, withText: boolean): PartView[] {
  const parts = partsOf(base, proposed);
  const lines = withText ? baseOf(parts, base) : null;
  if (withText) expect(lines, "the document must agree with its own parts").not.toBeNull();
  const k = knownOf(parts, lines);
  return parts.map((p) => describePart(p, k));
}

describe("the table of change shapes: where, with and without the document's text", () => {
  for (const r of ROWS) {
    it(r.name, () => {
      const base = r.pre ? DOC.replace(r.pre[0], r.pre[1]) : DOC;
      expect(base.includes(r.from), "the row's `from` must be in the document").toBe(true);
      const proposed = base.replace(r.from, r.to);
      const withText = run(base, proposed, true);
      expect(withText, "one part").toHaveLength(1);
      expect(withText[0].where, "where, with the text").toBe(r.where);
      const without = run(base, proposed, false);
      expect(without[0].where, "where, without the text").toMatch(/^near line \d+( · (start|end) of the document)?$/);
    });
  }
});

describe("without the document's text only what is certain is said (where)", () => {
  const un = (line: number, o: string, n: string, before: string, after = "p\nq\nr\n") => describePart({ index: 0, line, oldText: o, newText: n, before, after }, knownOf([], null));
  it("prose after a code block, a '# comment' in the context, a heading in the context: nothing is claimed", () => {
    expect(un(7, "Text one.\n", "Text two.\n", "npm i\n```\n\n")).toMatchObject({ where: "near line 7" });
    expect(un(9, "npm i\n", "npm ci\n", "```sh\n# install deps\n")).toMatchObject({ where: "near line 9" });
    expect(un(8, "Body.\n", "Body, new.\n", "## Real?\n\n")).toMatchObject({ where: "near line 8" });
  });
  it("the document's start and end are certain from an empty context", () => {
    expect(un(1, "a\n", "b\n", "", "c\nd\ne\n").where).toBe("near line 1 · start of the document");
    expect(un(9, "a\n", "b\n", "x\ny\nz\n", "").where).toBe("near line 9 · end of the document");
  });
});

// ───────────────────────── the property: where is confirmed independently ─────────────────────────
const nl = (t: string) => t.split("\n").map((l) => l.replace(/\r$/, ""));
const MARK = /^( {0,3}(#{1,6}(\s|$)|>|[-*+](\s|$)|\d{1,9}[.)](\s|$)|\||`{3}|~{3}|<)|\t| {4})/;
const prose = (l: string) => l.trim() !== "" && !MARK.test(l) && !/^[ \t]*(=+|-{2,}|\*{3,}|_{3,})[ \t]*$/.test(l) && !/\[\^/.test(l) && !/^\[[ xX]\]/.test(l) && !/^ *\[[^\]]+\]:/.test(l);
// where: a section is named only from a top-level heading line, outside code, comments, quotes and lists (a second, line-based reading of the base text)
function sectionOk(where: string, base: string, p: PartIn): boolean {
  const m = /^§ (.*?)(?: · .*)?$/.exec(where);
  if (!m) return true;
  const name = m[1].replace(/…$/, "");
  const ls = nl(base);
  let fence: { ch: string; n: number } | null = null;
  let comment = false;
  let fm = ls[0]?.trim() === "---" ? ls.findIndex((l, i) => i > 0 && l.trim() === "---") : -1;
  const found: string[] = [];
  for (let i = 0; i < Math.min(p.line - 1, ls.length); i++) {
    const l = ls[i];
    if (i <= fm) continue;
    const fm_ = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(l);
    if (fm_) {
      if (!fence) fence = { ch: fm_[1][0], n: fm_[1].length };
      else if (fm_[1][0] === fence.ch && fm_[1].length >= fence.n && fm_[2].trim() === "") fence = null;
      continue;
    }
    if (fence) continue;
    if (comment) { if (/-->/.test(l)) comment = false; continue; }
    if (/^ {0,3}<!--/.test(l) && !/-->/.test(l)) { comment = true; continue; }
    const atx = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(l);
    if (atx) found.push(atx[1]);
    else if (i + 1 < Math.min(p.line - 1, ls.length) && prose(l) && /^ {0,3}(=+|-+)\s*$/.test(ls[i + 1]) && !/^\s/.test(l)) found.push(l.trim());
  }
  return found.length > 0 && found[found.length - 1].startsWith(name.slice(0, 60));
}

describe("where is never more than what is true (property, an independent line-based check)", () => {
  const N = 900;
  it(`${N} generated changes: with the text the section named is confirmed by a second reading; without it only the plain place`, () => {
    let parts = 0;
    for (let seed = 1; seed <= N; seed++) {
      const r = rng(seed * 104729);
      const base = doc(r);
      const proposed = edit(r, base);
      if (proposed === base) continue;
      const ps = partsOf(base, proposed);
      const lines = baseOf(ps, base);
      for (const known of [knownOf(ps, lines), knownOf(ps, null)]) {
        for (const p of ps) {
          const v = describePart(p, known);
          parts++;
          const where = `seed ${seed} part ${p.index}: ${JSON.stringify({ where: v.where, old: p.oldText, neu: p.newText, before: p.before, after: p.after })}`;
          if (!known.lines) {
            expect(v.where, where).toMatch(/^near line \d+( · (start|end) of the document)?$/);
            continue;
          }
          expect(sectionOk(v.where, base, p), "section: " + where).toBe(true);
          expect(v.where, where).not.toMatch(/undefined|NaN/);
        }
      }
    }
    expect(parts).toBeGreaterThan(1500);
  });
});

// ───────────────────────── the cost ─────────────────────────
describe("the document is parsed ONCE per change; each part parses a small window (a count of parses, not only a timing)", () => {
  const big = () => { const ls: string[] = ["# Doc", ""]; for (let i = 0; i < 700; i++) ls.push(`Paragraph ${i} is a sentence that is long enough to matter, and so on and on.`, ""); return ls.join("\n"); };
  it("60 parts on a 100 KB document: one whole-document parse, then windows far smaller than the document", () => {
    const base = big();
    expect(base.length).toBeGreaterThan(50_000);
    let proposed = base;
    for (let i = 0; i < 60; i++) proposed = proposed.replace(`Paragraph ${i * 10} is`, `Paragraph ${i * 10} was`);
    const ps = partsOf(base, proposed);
    expect(ps).toHaveLength(60);
    const known = knownOf(ps, baseOf(ps, base));
    parseLog.length = 0;
    const t0 = performance.now();
    const views = ps.map((p) => describePart(p, known));
    const ms = performance.now() - t0;
    const whole = parseLog.filter((n) => n > base.length * 0.8);
    expect(whole, "whole-document parses").toHaveLength(1);
    expect(Math.max(...parseLog.filter((n) => n <= base.length * 0.8)), "the largest window").toBeLessThan(base.length * 0.05);
    expect(parseLog.length, "parses in all").toBeLessThanOrEqual(1 + 2 * 60);
    expect(views.every((v) => /^§ Doc · ¶[0-9]+$/.test(v.where)), "every part is placed by its section").toBe(true);
    expect(ms, "all 60 parts (a generous bound: the counts above are the test)").toBeLessThan(2500);
  });
  it("a second ask for the same change and text costs no parse at all (labels are computed once)", () => {
    const base = big();
    const proposed = base.replace("Paragraph 5 is", "Paragraph 5 was");
    const ps = partsOf(base, proposed);
    const known = knownOf(ps, baseOf(ps, base));
    describePart(ps[0], known);
    const n = parseLog.length;
    describePart(ps[0], known);
    expect(parseLog.length - n, "the whole document is not parsed again; only the part's two small windows").toBeLessThanOrEqual(2);
  });
});

describe("the whole-document parse can be done in slices (the page paints between them) and gives the same labels", () => {
  it("prepareDoc yields to the event loop, parses once, and labelsOf then reads the prepared document", async () => {
    const ls: string[] = ["# Doc", ""];
    for (let i = 0; i < 900; i++) ls.push(`Paragraph ${i} is a sentence that is long enough to matter, and so on and on.`, "");
    const base = ls.join("\n");
    const proposed = base.replace("Paragraph 450 is", "Paragraph 450 was");
    const ps = partsOf(base, proposed);
    const sync = labelsOf(ps[0], knownOf(ps, baseOf(ps, base)));
    const k = knownOf(ps, baseOf(ps, base));
    parseLog.length = 0;
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 0);
    await prepareDoc(k, 1);                          // a 1 ms slice: it has to give way many times
    clearInterval(timer);
    expect(ticks, "the event loop ran while the document was parsed").toBeGreaterThan(0);
    expect(parseLog.filter((n) => n > base.length * 0.8), "one whole-document parse").toHaveLength(1);
    const n = parseLog.length;
    const got = labelsOf(ps[0], k);
    expect(got).toEqual(sync);
    expect(parseLog.length - n, "reading the prepared document parses only the part's two windows").toBeLessThanOrEqual(2);
    await prepareDoc(k, 1);                          // already done: nothing again
    expect(parseLog.length - n).toBeLessThanOrEqual(2);
  });
});

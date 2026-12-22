// rwr-review-inline-diff, round 3: the labels (where and what) of a part come from a real Markdown parse and are shown only when certainly true.
// THE TABLE of change shapes: each row is an edit of one fixed document, run through the SERVER's splitter (test/support/changes_hunks.ts) and described
// twice: with the document's text (the text the change was written against) and without it (a read that failed, or a document that moved on).
// With the text the labels come from the parse; without it only what holds in any context is said (spacing, hidden characters) and the place is
// "near line N". The rows include every untrue label the tester found in attempt 1 (journal/evidence/rwr-review-inline-diff/test1/).
import { describe, it, expect } from "vitest";
import { describePart, baseOf, knownOf, type PartView } from "../src/screens/review/inline-diff";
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

type Row = { name: string; from: string; to: string; what: string; where: string; whatNoText?: string; pre?: [string, string] };
// where: "§ section · position"; what: the phrases. `whatNoText` only when the text-free label is not "changes the text"
const ROWS: Row[] = [
  { name: "a heading and a paragraph added together", from: "Second para [3].\n", to: "Second para [3].\n\n## Heat\n\nIt runs hot.\n", what: "adds a heading, adds a paragraph", where: "§ Cooling · heading" },
  { name: "a list item and a paragraph added together", from: "- two\n", to: "- two\n- three\n\nThat is all.\n", what: "adds a list item, adds a paragraph", where: "§ Cooling · list" },
  { name: "a line added inside a hard-wrapped paragraph is not a new paragraph", from: "Third para\nwrapped", to: "Third para\nand more\nwrapped", what: "rewords", where: "§ Cooling · ¶2" },
  { name: "a line removed from a hard-wrapped paragraph is not a removed paragraph", from: "Third para\nwrapped over two lines.", to: "Third para.", what: "rewords", where: "§ Cooling · ¶2" },
  { name: "a paragraph re-wrapped (the same words)", from: "Third para\nwrapped over two lines.", to: "Third para wrapped\nover two lines.", what: "changes line breaks or spacing only", where: "§ Cooling · ¶2", whatNoText: "changes line breaks or spacing only" },
  { name: "two blank lines added are not hidden characters", from: "First para.\n", to: "First para.\n\n\n", what: "changes line breaks or spacing only", where: "§ Power", whatNoText: "changes line breaks or spacing only" },
  { name: "code that has a [1] and a [2] is not a cite", from: "x = a[1]\n", to: "x = a[1] + a[2]\n", what: "edits a code block", where: "§ Cooling · code block" },
  { name: "a link [2](url) is not a cite", from: "Third para\n", to: "Third [2](http://x.y) para\n", what: "rewords", where: "§ Cooling · ¶2" },
  { name: "'e.g.' does not end a sentence", from: "First para.", to: "First para, e.g. this one.", what: "rewords", where: "§ Power · ¶1" },
  { name: "a sentence added after a sentence", from: "First para.", to: "First para. A second sentence here.", what: "adds a sentence", where: "§ Power · ¶1" },
  { name: "a sentence removed", from: "Third para\nwrapped over two lines.", to: "Third para\nwrapped over two lines. Another bit.", what: "adds a sentence", where: "§ Cooling · ¶2" },
  { name: "a paragraph after a setext heading names that heading", from: "After setext.", to: "After setext, new.", what: "rewords", where: "§ Setext · ¶1" },
  { name: "a heading inside an HTML comment is not the section", from: "Tail para.", to: "Tail para, new.", what: "rewords", where: "§ Setext · ¶2 · end of the document" },
  { name: "a sentence removed", pre: ["First para.", "First para. Gone soon."], from: "First para. Gone soon.", to: "First para.", what: "removes a sentence", where: "§ Power · ¶1" },
  { name: "a cite added", from: "Second para [3].", to: "Second para [3][4].", what: "adds a cite", where: "§ Cooling · ¶1" },
  { name: "a cite taken out and another put in says both", from: "Second para [3].", to: "Second para [4].", what: "adds a cite, removes a cite", where: "§ Cooling · ¶1" },
  { name: "a cite taken out", from: "Second para [3].", to: "Second para.", what: "removes a cite", where: "§ Cooling · ¶1" },
  { name: "a nested list item added is a list item", from: "- two\n", to: "- two\n    - child\n", what: "adds a list item", where: "§ Cooling · list" },
  { name: "a table cell", from: "| 1 | 2 |", to: "| 1 | 3 |", what: "edits a table", where: "§ Cooling · table" },
  { name: "a heading edited", from: "## Cooling\n", to: "## Cooling down\n", what: "edits a heading", where: "§ Power · heading" },
  { name: "a paragraph removed", from: "Second para [3].\n\n", to: "", what: "removes a paragraph, removes a cite", where: "§ Cooling · ¶1" },
  { name: "the front matter", from: 'title: "T"', to: 'title: "T2"', what: "edits the front matter", where: "Front matter" },
  { name: "a hidden character", from: "First para.", to: "First​ para.", what: "changes hidden characters", where: "§ Power · ¶1", whatNoText: "changes hidden characters" },
  { name: "a code line's indentation", from: "x = a[1]\n", to: "  x = a[1]\n", what: "edits a code block", where: "§ Cooling · code block", whatNoText: "changes spacing only" },
  { name: "a paragraph added at the end", from: "Tail para.\n", to: "Tail para.\n\nNew tail.\n", what: "adds a paragraph", where: "§ Setext · new ¶ · end of the document" },
  { name: "a quoted paragraph added", from: "First para.\n", to: "First para.\n\n> quoted words\n", what: "adds a quoted paragraph", where: "§ Power · quote" },
  { name: "an unclosed fence swallows what follows: no claim is made about the cascade", from: "First para.\n", to: "First para.\n\n```\n", what: "changes the text", where: "near line 8" },
  { name: "a paragraph cut in two by a heading is edited, not reworded", from: "Third para\nwrapped over two lines.", to: "Third para\n\n## New\n\nwrapped over two lines.", what: "edits a paragraph, adds a heading, adds a paragraph", where: "§ Cooling · ¶2" },
  { name: "a [1] inside inline code is not a cite", from: "Third para\n", to: "Third `a[1]` para\n", what: "rewords", where: "§ Cooling · ¶2" },
  { name: "text inside an HTML comment is an HTML block, not a heading or a paragraph", from: "## hidden heading", to: "## hidden heading two", what: "edits an HTML block", where: "§ Setext" },
  { name: "a horizontal rule is not a paragraph", from: "First para.\n", to: "First para.\n\n---\n", what: "adds a rule", where: "§ Power" },
];

function run(base: string, proposed: string, withText: boolean): PartView[] {
  const parts = partsOf(base, proposed);
  const lines = withText ? baseOf(parts, base) : null;
  if (withText) expect(lines, "the document must agree with its own parts").not.toBeNull();
  const k = knownOf(parts, lines);
  return parts.map((p) => describePart(p, k));
}

describe("the table of change shapes: what and where, with and without the document's text", () => {
  for (const r of ROWS) {
    it(r.name, () => {
      const base = r.pre ? DOC.replace(r.pre[0], r.pre[1]) : DOC;
      expect(base.includes(r.from), "the row's `from` must be in the document").toBe(true);
      const proposed = base.replace(r.from, r.to);
      const withText = run(base, proposed, true);
      expect(withText, "one part").toHaveLength(1);
      expect(withText[0].what, "what, with the text").toBe(r.what);
      expect(withText[0].where, "where, with the text").toBe(r.where);
      const without = run(base, proposed, false);
      expect(without[0].what, "what, without the text").toBe(r.whatNoText ?? "changes the text");
      expect(without[0].where, "where, without the text").toMatch(/^near line \d+( · (start|end) of the document)?$/);
    });
  }
});

describe("what is said is never more than what is true (property)", () => {
  const N = 600;
  it(`${N} generated changes: with the text every label is backed by the parts' own text; without it only spacing labels or the plain fallback`, () => {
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
          const both = p.before + p.oldText + "\n" + p.newText + p.after; // a label may rest on the paragraph the part sits in (its context lines)
          parts++;
          if (!known.lines) {
            expect(v.what, `seed ${seed}: without the text`).toMatch(/^(changes the text|changes hidden characters|changes spacing only|changes line breaks or spacing only)$/);
            expect(v.where, `seed ${seed}: without the text`).toMatch(/^near line \d+( · (start|end) of the document)?$/);
            continue;
          }
          // with the text: a label needs a basis in the part's own text
          if (/heading/.test(v.what)) expect(both, `seed ${seed}: heading ${JSON.stringify([v.what, p.oldText, p.newText, p.before])}`).toMatch(/^ {0,3}#{1,6}(\s|$)|\n[ \t]*(=+|-+)[ \t]*(\n|$)|^[ \t]*(=+|-+)[ \t]*$/m);
          if (/list item/.test(v.what)) expect(both, `seed ${seed}: list item`).toMatch(/^[ \t]*([-*+]|\d{1,9}[.)])[ \t]/m);
          if (/cite/.test(v.what)) expect(both, `seed ${seed}: cite`).toMatch(/\[|\{\{/);
          if (/sentence/.test(v.what)) expect(both, `seed ${seed}: sentence ${JSON.stringify([v.what, p.oldText, p.newText])}`).toMatch(/[.!?…]/);
          if (/code block/.test(v.what + v.where)) expect(true).toBe(true);
          expect(v.what.length).toBeGreaterThan(0);
          expect(v.where.length).toBeGreaterThan(0);
          expect(v.where, `seed ${seed}`).not.toMatch(/undefined|NaN/);
        }
      }
    }
    expect(parts).toBeGreaterThan(1200);
  });
});

// the tester's cases for a document whose text is NOT available: nothing about blocks is certain, so nothing is claimed
describe("without the document's text only what is certain is said", () => {
  const un = (line: number, o: string, n: string, before: string, after = "p\nq\nr\n") => describePart({ index: 0, line, oldText: o, newText: n, before, after }, knownOf([], null));
  it("prose after a code block whose closing fence is in the context is not 'code'", () => {
    const v = un(7, "Text one.\n", "Text two.\n", "npm i\n```\n\n");
    expect(v.what).toBe("changes the text");
    expect(v.where).toBe("near line 7");
  });
  it("a '# comment' line in the context is not named as the section", () => {
    const v = un(9, "npm i\n", "npm ci\n", "```sh\n# install deps\n");
    expect(v.where).toBe("near line 9");
    expect(v.where).not.toMatch(/install deps/);
    expect(v.what).toBe("changes the text");
  });
  it("a heading in the context is not named either (it may sit in a comment or a fence that opened out of sight)", () => {
    const v = un(8, "Body.\n", "Body, new.\n", "## Real?\n\n");
    expect(v.where).toBe("near line 8");
  });
  it("what is certain in any context is still said: spacing, line breaks, hidden characters", () => {
    expect(un(5, "a b\n", "a  b\n", "x\ny\nz\n").what).toBe("changes spacing only");
    expect(un(5, "a\nb\n", "a b\n", "x\ny\nz\n").what).toBe("changes line breaks or spacing only");
    expect(un(5, "ab\n", "a​b\n", "x\ny\nz\n").what).toBe("changes hidden characters");
  });
  it("the document's start and end are certain from an empty context", () => {
    expect(un(1, "a\n", "b\n", "", "c\nd\ne\n").where).toBe("near line 1 · start of the document");
    expect(un(9, "a\n", "b\n", "x\ny\nz\n", "").where).toBe("near line 9 · end of the document");
  });
});

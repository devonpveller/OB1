// rwr-review-inline-diff: the caption in the head of a part is taken from the DRAWN segments, never from a parse, so it is true by construction.
//   "adds text" (nothing struck), "removes text" (nothing inserted), "changes text" (both), "changes spacing or line breaks only",
//   "changes hidden characters only". Nothing about paragraphs, headings, sentences, list items or cites.
// A table of shapes, and a property over generated edits that checks each caption against the DOM the component draws (the struck and inserted elements and
// their text), with a second, simple reading of the two texts that does not call the code under test.
import { describe, it, expect } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { InlineDiff } from "../src/screens/review/InlineDiff";
import { describePart, knownOf, baseOf } from "../src/screens/review/inline-diff";
import { CAPTIONS, captionOfTexts } from "../src/screens/review/inline-caption";
import { rng, doc, edit, partsOf } from "./inline-diff-gen";

const aux = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll("[data-aux]").forEach((x) => x.remove()); return c.textContent ?? ""; };
const cap = (o: string, n: string, before = "x\n", after = "y\n") => describePart({ index: 0, line: 5, oldText: o, newText: n, before, after }, knownOf([], null)).what;

describe("the caption: a table of shapes", () => {
  const ROWS: [string, string, string, string][] = [
    ["a paragraph reworded", "First para.\n", "First para, reworded.\n", "changes text"],
    ["a sentence added after a sentence", "First para.\n", "First para. A second sentence here.\n", "adds text"],
    ["a sentence taken out", "First para. Gone soon.\n", "First para.\n", "removes text"],
    ["a cite added", "Second para [3].\n", "Second para [3][4].\n", "changes text"],
    ["a paragraph added", "", "A new paragraph.\n\n", "adds text"],
    ["a heading removed", "## Cooling\n\n", "", "removes text"],
    ["a list item added", "- two\n", "- two\n- three\n", "adds text"],
    ["a table cell changed", "| 1 | 2 |\n", "| 1 | 3 |\n", "changes text"],
    ["a space doubled", "First para.\n", "First  para.\n", "changes spacing or line breaks only"],
    ["a tab put in", "First para.\n", "First\tpara.\n", "changes spacing or line breaks only"],
    ["indentation", "x = 1\n", "  x = 1\n", "changes spacing or line breaks only"],
    ["blank lines added", "First para.\n", "First para.\n\n\n", "changes spacing or line breaks only"],
    ["a paragraph re-wrapped", "Third para\nwrapped over two lines.\n", "Third para wrapped\nover two lines.\n", "changes spacing or line breaks only"],
    ["a zero-width space put in", "First para.\n", "First​ para.\n", "changes hidden characters only"],
    ["a space made a no-break space", "First para.\n", "First para.\n", "changes text"],
    ["a space and a hidden character", "First para.\n", "First​  para.\n", "changes text"],
    ["a word moved", "alpha beta\n", "beta alpha\n", "changes text"],
    ["a sentence moved to its own line", "Zed. Alpha one. Beta two.\n", "Zed. Beta two.\nAlpha one.\n", "changes text"],
    ["a sentence moved to a new paragraph", "Zed. Alpha one. Beta two.\n", "Zed. Beta two.\n\nAlpha one.\n", "changes text"],
    ["a line moved up past another", "one\ntwo\n", "two\none\n", "changes text"],
    ["only the blank between two sentences moved", "A. B.\n", "A.\nB.\n", "changes spacing or line breaks only"],
    ["the text is the same", "same\n", "same\n", "changes text"],
  ];
  for (const [name, o, n, want] of ROWS) {
    it(`${name}: ${want}`, () => {
      expect(cap(o, n), "with the plain parts only").toBe(want);
      const v = describePart({ index: 0, line: 5, oldText: o, newText: n, before: "x\n", after: "y\n" }, knownOf([], null));
      expect(v.what).toBe(want);
    });
  }
  it("every line ending of a long file changed (LF to CRLF): the true caption, however long", () => {
    const l = Array.from({ length: 300 }, (_, i) => "Line " + i + " of the file is a sentence that is long enough to matter.");
    const t0 = performance.now();
    expect(cap(l.join("\n") + "\n", l.join("\r\n") + "\r\n")).toBe("changes spacing or line breaks only");
    expect(performance.now() - t0, "ms").toBeLessThan(1500);
  });
  it("a part shown raw is captioned from its two texts", () => {
    expect(captionOfTexts("", "a", "", "a")).toBe("adds text");
    expect(captionOfTexts("a", "", "a", "")).toBe("removes text");
    expect(captionOfTexts("a", "b", "a", "b")).toBe("changes text");
    expect(captionOfTexts("a b", "a  b", "a b", "a  b")).toBe("changes spacing or line breaks only");
  });
  it("a part too large for prose is captioned too (adds text, removes text)", () => {
    const big = "x ".repeat(60000) + "\n";
    const a = describePart({ index: 0, line: 1, oldText: "", newText: big, before: "", after: "" }, knownOf([], null));
    expect(a.mode).toBe("raw");
    expect(a.what).toBe("adds text");
    const b = describePart({ index: 0, line: 1, oldText: big, newText: "", before: "", after: "" }, knownOf([], null));
    expect(b.mode).toBe("raw");
    expect(b.what).toBe("removes text");
  });
  it("it never names a paragraph, a heading, a sentence, a list item or a cite", () => {
    for (const c of CAPTIONS) expect(c).not.toMatch(/paragraph|heading|sentence|list|cite|reword/);
  });
});

describe("property: every caption is true of what is drawn", () => {
  it("800 generated changes, every part drawn by the component", () => {
    const seen = new Map<string, number>();
    let n = 0;
    for (let seed = 1; seed <= 800; seed++) {
      const r = rng(seed * 15485863);
      const base = doc(r, 3 + r.int(20));
      const proposed = edit(r, base);
      if (proposed === base) continue;
      const ps = partsOf(base, proposed);
      for (const lines of [baseOf(ps, base), null]) {
        const k = knownOf(ps, lines);
        for (const p of ps) {
          const v = describePart(p, k);
          const { container, unmount } = render(<InlineDiff v={v} n={p.index + 1} />);
          const dels = [...container.querySelectorAll("[data-seg=del]")];
          const inss = [...container.querySelectorAll("[data-seg=ins]")];
          const D = dels.map(aux).join("");
          const N = inss.map(aux).join("");
          // the WHOLE part, rebuilt from what is drawn: the old text is every same and struck text, the new text every same and inserted text
          let oldAll = "";
          let newAll = "";
          for (const el of container.querySelectorAll("[data-seg]")) { const k = el.getAttribute("data-seg"); if (k !== "ins") oldAll += aux(el); if (k !== "del") newAll += aux(el); }
          const subseq = (a: string, b: string) => { const x = Array.from(a); let i = 0; for (const c of Array.from(b)) if (c === x[i]) i++; return i === x.length; };
          const why = `seed ${seed} part ${p.index} ${v.what}: ${JSON.stringify([p.oldText, p.newText])}`;
          expect(CAPTIONS as readonly string[], why).toContain(v.what);
          seen.set(v.what, (seen.get(v.what) ?? 0) + 1);
          // a second, simple reading: the same texts without plain blanks, and without invisible characters
          const noBlank = (t: string) => t.replace(/[ \t\r\n]/g, "");
          const noHidden = (t: string) => t.replace(/[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}︀-️͏᠋-᠍ᅟᅠㅤﾠ⠀]/gu, (c) => (/[ \t\r\n]/.test(c) ? c : ""));
          switch (v.what) {
            case "adds text": expect(dels.length === 0 && inss.length > 0 && D === "" && N !== "" && subseq(oldAll, newAll), why).toBe(true); break;
            case "removes text": expect(inss.length === 0 && dels.length > 0 && N === "" && D !== "" && subseq(newAll, oldAll), why).toBe(true); break;
            case "changes text": expect(dels.length > 0 && inss.length > 0, why).toBe(true); break;
            case "changes spacing or line breaks only": expect(oldAll !== newAll && noBlank(oldAll) === noBlank(newAll), why).toBe(true); break;
            case "changes hidden characters only": expect(oldAll !== newAll && noHidden(oldAll) === noHidden(newAll), why).toBe(true); break;
          }
          unmount();
          n++;
        }
      }
    }
    cleanup();
    expect(n).toBeGreaterThan(1000);
    for (const c of CAPTIONS) expect(seen.get(c) ?? 0, `the generators reach "${c}": ${JSON.stringify([...seen])}`).toBeGreaterThan(0);
  });
});

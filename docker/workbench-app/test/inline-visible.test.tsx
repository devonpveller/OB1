// rwr-review-inline-diff: every inserted or removed character is VISIBLE, as text or as a mark (the anchor, amended 2026-12-22). The line breaks that end (or start)
// a wholly added or wholly removed block are drawn as small inline marks at the end (start) of its last (first) line: they take no line of their own, so no
// empty coloured line, and an ordinary part keeps its height. In a struck/inserted PAIR the line breaks both sides end with are matched (not a difference) and
// take no room; every extra one is a mark. A property over generated edits, in the DOM, plus the tester's pairs.
import { describe, it, expect } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { InlineDiff } from "../src/screens/review/InlineDiff";
import { describePart, knownOf, baseOf } from "../src/screens/review/inline-diff";
import { rng, doc, edit, partsOf } from "./inline-diff-gen";

const aux = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll("[data-aux]").forEach((x) => x.remove()); return c.textContent ?? ""; };
const hiddenOf = (el: Element) => [...el.querySelectorAll(".rev-eol")].map((x) => x.textContent).join("");   // exact: a pair may hide only breaks that are the SAME characters on both sides
const marks = (el: Element) => [...el.querySelectorAll(".rev-vis")].map((x) => x.getAttribute("data-show")).join("");
const all = (c: Element, k: "del" | "ins") => [...c.querySelectorAll(`[data-seg=${k}]`)];
const marksOf = (c: Element, k: "del" | "ins") => all(c, k).map(marks).join("");
const textOf = (c: Element, k: "del" | "ins") => all(c, k).map(aux).join("");
// the text of a block without its marks and without the hidden (matched) breaks: what a person reads as plain text; its leading and trailing line breaks
const plainEnds = (el: Element): [string, string] => {
  const c = el.cloneNode(true) as Element;
  c.querySelectorAll("[data-aux], .rev-eol").forEach((x) => x.remove());
  c.querySelectorAll(".rev-vis").forEach((x) => x.replaceWith("@"));   // a mark is something in the line, so a break before it is not at the end
  const t = c.textContent ?? "";
  return [/^\n*/.exec(t)![0], /\n*$/.exec(t)![0]];
};
const drawn = (o: string, n: string, before = "x\n", after = "y\n") => {
  const v = describePart({ index: 0, line: 5, oldText: o, newText: n, before, after }, knownOf([], null));
  return render(<InlineDiff v={v} n={1} />);
};

// what a person can see of a drawn part: pairs (a struck block straight followed by an inserted one) and single blocks
function check(container: Element, why: string) {
  const els = [...container.querySelectorAll("[data-seg=del], [data-seg=ins]")];
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    const next = els[i + 1];
    if (el.hasAttribute("data-pair") && el.getAttribute("data-seg") === "del" && next && next.getAttribute("data-seg") === "ins") {
      expect(hiddenOf(el), `${why}: a pair hides the same line breaks on both sides`).toBe(hiddenOf(next));
      expect(plainEnds(el)[1] + plainEnds(next)[1], `${why}: no plain line break ends a pair's block`).toBe("");
      i++;
    } else {
      expect(hiddenOf(el), `${why}: nothing is hidden in a wholly added or removed block`).toBe("");
      expect(plainEnds(el), `${why}: no plain line break starts or ends a wholly added or removed block`).toEqual(["", ""]);
    }
  }
}

describe("every line break or space that is a difference is drawn (the tester's shapes)", () => {
  it("three line breaks added after a reworded paragraph are marks, and the line break both sides end with is not", () => {
    const { container } = drawn("Intro paragraph before the first section.\n", "Opening words\n\n\n\n");
    expect(marksOf(container, "ins")).toBe("↵↵↵");
    expect(marksOf(container, "del")).toBe("");
    let neu = "";
    for (const el of container.querySelectorAll("[data-seg]")) if (el.getAttribute("data-seg") !== "del") neu += aux(el);
    expect(neu, "the new text is still all there").toBe("Opening words\n\n\n\n");
    check(container, "reword plus breaks");
  });
  it("a blank line put into a paragraph beside a changed word is a mark", () => {
    const { container } = drawn("foo old\nbaz more\n", "bar new\n\nbaz more\n");
    expect(marksOf(container, "ins")).toContain("↵");
    check(container, "split");
  });
  it("breaks taken out beside a changed word are marks on the struck side", () => {
    const { container } = drawn("Opening words\n\n\n\n", "Intro paragraph.\n");
    expect(marksOf(container, "del")).toBe("↵↵↵");
    check(container, "join");
  });
  it("two paragraphs joined, and a final line break added", () => {
    const a = drawn("One old.\n\nTwo old.\n", "One new Two new.\n");
    expect(textOf(a.container, "del"), "a line break inside the struck text is a real line break in it").toContain("\n\n");
    check(a.container, "joined");
    a.unmount();
    const b = drawn("The end", "The end\n\n");
    expect(marksOf(b.container, "ins").length).toBeGreaterThan(0);
    check(b.container, "final");
  });
  it("a wholly added paragraph: its line breaks are marks at the end of its line, not an empty line (and nothing is hidden)", () => {
    const { container } = drawn("", "Boards throttle.\n\n");
    const ins = container.querySelector("ins")!;
    expect(ins.querySelector(".rev-eol")).toBeNull();
    expect(marks(ins)).toBe("↵↵");
    expect([...ins.querySelectorAll(".rev-vis")].every((m) => m.classList.contains("rev-br")), "each is an inline break mark").toBe(true);
    expect(aux(ins)).toBe("Boards throttle.\n\n");
    check(container, "added paragraph");
  });
  it("the tester's pairs: with and without the blank line after a block are drawn differently", () => {
    const rm = (o: string) => marksOf(drawn(o, "").container, "del");
    expect(rm("- b\n"), "a removed list item").toBe("↵");
    expect(rm("- b\n\n"), "the same with its blank line").toBe("↵↵");
    expect(rm("Two.\n"), "a removed paragraph").toBe("↵");
    expect(rm("Two.\n\n"), "the same with its blank line").toBe("↵↵");
    const add = (n: string) => marksOf(drawn("", n).container, "ins");
    expect(add("Two.\n"), "a paragraph added glued to the next").toBe("↵");
    expect(add("Two.\n\n"), "the same apart").toBe("↵↵");
  });
  it("three blank lines after a code line are four marks", () => {
    const { container } = drawn("", "x\n\n\n\n");
    expect(marksOf(container, "ins")).toBe("↵↵↵↵");
    expect(aux(container.querySelector("ins")!)).toBe("x\n\n\n\n");
    check(container, "code line");
  });
  it("a block at the very end of a document starts with a break: marks in front, no empty line above it", () => {
    const { container } = drawn("One.", "One.\n\nTwo.", "x\n", "");
    const ins = container.querySelector("ins")!;
    expect(marksOf(container, "ins")).toBe("↵↵");
    expect(plainEnds(ins)).toEqual(["", ""]);
    expect(aux(ins).startsWith("\n\nTwo.")).toBe(true);
    check(container, "end of document");
  });
  it("a block of nothing but line breaks is drawn as marks", () => {
    const { container } = drawn("", "\n\n");
    expect(marks(container.querySelector("ins")!)).toBe("↵↵");
    expect(container.querySelector("ins .rev-eol")).toBeNull();
    check(container, "breaks only");
  });
});

describe("a changed line ending is drawn: a pair hides breaks only when they are the SAME characters on both sides", () => {
  const CR = "␍";
  const BR = "↵";
  it("a line ending changed from CRLF to LF, the text the same: the red and the green line differ by a carriage return mark", () => {
    const { container } = drawn("Windows line.\r\n", "Windows line.\n");
    expect(marksOf(container, "del")).toBe(CR + BR);
    expect(marksOf(container, "ins")).toBe(BR);
    expect(hiddenOf(container.querySelector("del")!) + hiddenOf(container.querySelector("ins")!)).toBe("");
    const v = describePart({ index: 0, line: 5, oldText: "Windows line.\r\n", newText: "Windows line.\n", before: "x\n", after: "y\n" }, knownOf([], null));
    expect(v.what, "the true caption").toBe("changes spacing or line breaks only");
    check(container, "crlf to lf");
  });
  it("a carriage return has a mark of its own (not the break mark), named on hovering; like a break mark its control character takes no line", () => {
    const { container } = drawn("a\r\n", "a\n");
    const cr = [...container.querySelectorAll(".rev-vis")].find((m) => m.getAttribute("data-show") === CR)!;
    expect(cr.getAttribute("title")).toBe("carriage return");
    expect(cr.getAttribute("data-show")).not.toBe(BR);
    expect(cr.classList.contains("rev-br"), "its own control character must not start a line in a pre-wrap block").toBe(true);
  });
  it("a word changed and its carriage return lost: the lost return is drawn", () => {
    const { container } = drawn("Old words.\r\n", "New text\n");
    expect(marksOf(container, "del")).toBe(CR + BR);
    expect(marksOf(container, "ins")).toBe(BR);
    check(container, "word and ending");
  });
  it("the same ending on both sides is matched and takes no room (a table line is one unit with its ending)", () => {
    const { container } = drawn("| a |\r\n", "| b |\r\n");
    expect(hiddenOf(container.querySelector("del")!)).toBe("\r\n");
    expect(hiddenOf(container.querySelector("ins")!)).toBe("\r\n");
    expect(marks(container)).toBe("");
    check(container, "same crlf");
  });
  it("LF to CRLF in a whole file: every line shows the changed ending", () => {
    const lines = Array.from({ length: 6 }, (_, i) => "Line " + i + " of the file.");
    const { container } = drawn(lines.join("\n") + "\n", lines.join("\r\n") + "\r\n");
    expect(all(container, "del")).toHaveLength(6);
    expect(marksOf(container, "ins")).toBe((CR + BR).repeat(6));
    expect(marksOf(container, "del")).toBe(BR.repeat(6));
    check(container, "whole file");
  });
});

describe("property: for every generated change every difference in line breaks is drawn", () => {
  it("600 generated changes, every part drawn by the component", () => {
    let n = 0;
    let withBreaks = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const r = rng(seed * 104729);
      const base = doc(r, 3 + r.int(20));
      let proposed = edit(r, base);
      // extra shapes that moved line breaks next to changed words
      if (r.chance(0.5)) proposed = proposed.replace(/([A-Za-z])\n/, r.pick(["$1\n\n", "$1\n\n\n", "$1"]));
      if (r.chance(0.2)) proposed = proposed.replace(/\n\n/, "\n");
      // line endings changed on purpose: some lines LF to CRLF or back
      if (r.chance(0.3)) proposed = proposed.replace(/\r?\n/g, () => (r.chance(0.5) ? "\r\n" : "\n"));
      if (proposed === base) continue;
      const ps = partsOf(base, proposed);
      const k = knownOf(ps, baseOf(ps, base));
      for (const p of ps) {
        const v = describePart(p, k);
        const { container, unmount } = render(<InlineDiff v={v} n={p.index + 1} />);
        check(container, `seed ${seed} part ${p.index}`);
        if (/↵/.test(marks(container))) withBreaks++;
        unmount();
        n++;
      }
    }
    cleanup();
    expect(n).toBeGreaterThan(400);
    expect(withBreaks, "the generator reaches drawn line-break marks").toBeGreaterThan(20);
  });
});

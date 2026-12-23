// rwr-review-inline-diff: every whitespace or line-break change is VISIBLE. Only the line breaks that end a wholly added or wholly removed block take no
// room (no empty green line under an added paragraph); in a struck/inserted PAIR the line breaks that both sides end with are not a difference and take no
// room, and every line break one side has more than the other is drawn as a mark. A property over generated edits, in the DOM, plus the tester's shapes.
import { describe, it, expect } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { InlineDiff } from "../src/screens/review/InlineDiff";
import { describePart, knownOf, baseOf } from "../src/screens/review/inline-diff";
import { rng, doc, edit, partsOf } from "./inline-diff-gen";

const aux = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll("[data-aux]").forEach((x) => x.remove()); return c.textContent ?? ""; };
const hiddenOf = (el: Element) => [...el.querySelectorAll(".rev-eol")].map((x) => x.textContent).join("");
const marks = (el: Element) => [...el.querySelectorAll(".rev-vis")].map((x) => x.getAttribute("data-show")).join("");
const all = (c: Element, k: "del" | "ins") => [...c.querySelectorAll(`[data-seg=${k}]`)];
const marksOf = (c: Element, k: "del" | "ins") => all(c, k).map(marks).join("");
const textOf = (c: Element, k: "del" | "ins") => all(c, k).map(aux).join("");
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
      i++;
    } else {
      const h = hiddenOf(el);
      expect(h, `${why}: only line breaks are hidden`).toMatch(/^\n*$/);
      if (h !== "") expect(/\S/.test(aux(el).slice(0, aux(el).length - h.length)), `${why}: a block of nothing but line breaks is drawn`).toBe(true);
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
  it("only the empty line under a wholly added paragraph takes no room (and stays in the text)", () => {
    const { container } = drawn("", "Boards throttle.\n\n");
    expect(container.querySelector("ins .rev-eol")!.textContent).toBe("\n\n");
    expect(marks(container.querySelector("ins")!)).toBe("");
    check(container, "added paragraph");
  });
  it("a block of nothing but line breaks is drawn as marks", () => {
    const { container } = drawn("", "\n\n");
    expect(marks(container.querySelector("ins")!)).toBe("↵↵");
    expect(container.querySelector("ins .rev-eol")).toBeNull();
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

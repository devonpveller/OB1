// rwr-doc-review: every rule in the Review stylesheet applies only inside .rev, so a bare .f / .opt / .order / .sample / .vrow
// never reaches another screen (the same rule as settings-css-scope.test.ts). A selector is in scope only as `.rev <descendant ...>`;
// sibling combinators, a child combinator right after the root, `.rev.x` and every at-rule but @media are refused.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

export function violations(raw: string): string[] {
  const css = strip(raw);
  const out: string[] = [];
  for (const m of css.matchAll(/@([a-zA-Z-]+)/g)) if (m[1] !== "media") out.push(`@${m[1]} is not allowed`);
  const selectors = [...css.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);
  for (const sel of selectors) {
    const flat = sel.replace(/\[[^\]]*\]/g, "[]").replace(/\([^)]*\)/g, "()");
    if (!/^\.rev(\s+\S|$)/.test(flat)) out.push(`not .rev + descendant: ${sel}`);
    else if (/^\.rev\s+[>+~]/.test(flat)) out.push(`a combinator right after .rev: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}

const css = readFileSync("src/screens/review/review.css", "utf8");
const selectors = [...strip(css).matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);

describe("review.css is scoped to the Review screen", () => {
  it("has rules to check", () => expect(selectors.length).toBeGreaterThan(20));
  it("the shipped stylesheet has no way out of .rev", () => expect(violations(css)).toEqual([]));
  it("every inner flex row wraps and text never outgrows its card (no sideways scroll inside main at 400 px)", () => {
    const rules = strip(css).split("}");
    for (const sel of [".rev .rev-head", ".rev .rev-line", ".rev .rev-acts", ".rev .rev-picks", ".rev .rev-h", ".rev .rev-bar-row", ".rev .rev-seg"]) {
      const rule = rules.find((r) => r.trim().startsWith(sel + " {")) ?? "";
      expect(rule, sel).toMatch(/flex-wrap:\s*wrap/);
    }
    expect(css).toMatch(/\.rev \.rev-diff \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.rev \.rev-diff \{[^}]*overflow-x: hidden/);
    expect(css).toMatch(/\.rev \.rev-title \{[^}]*overflow-wrap: anywhere/);
  });
  it("on a phone the page scrolls (main does not), so the sticky Merge bar stays in view", () => {
    expect(readFileSync("src/styles.css", "utf8")).toMatch(/@media \(max-width: 520px\)[\s\S]*\.main:has\(> \[data-sticky-bar\]\) \{ overflow: visible; \}/);
  });
  describe("mutants: each of these added to the stylesheet is caught", () => {
    const base = ".rev .ok { color: red; }\n";
    const mutants: Record<string, string> = {
      "a bare rule": ".opt { gap: 4px; }", "sibling ~": ".rev ~ .f { gap: 4px; }", "sibling +": ".rev + .f { gap: 4px; }",
      "child right after the root": ".rev > .f { gap: 4px; }", "compound root": ".rev.f { gap: 4px; }", "a longer class": ".revx .f { gap: 4px; }",
      "@import": '@import url("x.css");', "@font-face": "@font-face { font-family: x; }", "a bare rule inside @media": "@media (max-width: 700px) { .f { gap: 1px; } }",
      "a list where one is bare": ".rev .a, .f { gap: 4px; }", "sibling inside the rule": ".rev .a ~ .b { gap: 4px; }",
    };
    for (const [name, m] of Object.entries(mutants)) it(name, () => expect(violations(base + m).length, name).toBeGreaterThan(0));
  });
});

// rwr-review-inline-diff: the key values of the lab's fidelity table (e2e/review.e2e.mjs section 8), from the canvas v116 (Review.dc.html), mirrored here.
describe("the inline diff keeps the canvas's measures", () => {
  const rule = (sel: string) => (strip(css).split("}").find((r) => r.trim().startsWith(sel + " {")) ?? "");
  it("a hunk card: radius 10, a hairline, a head of 8 12 padding on the panel-2 ground", () => {
    expect(rule(".rev .rev-hunk")).toMatch(/border-radius: 10px/);
    expect(rule(".rev .rev-hunk")).toMatch(/overflow: hidden/);
    expect(rule(".rev .rev-hhead")).toMatch(/padding: 8px 12px/);
    expect(rule(".rev .rev-hhead")).toMatch(/background: var\(--panel-2\)/);
  });
  it("the hairline and head rule are the canvas's #ece9e1; the three decision buttons are 26 px / 10 px padding / 11 px type; decision states are the canvas's tokens", () => {
    expect(rule(".rev .rev-hunk")).toMatch(/border: 1px solid var\(--hair\)/);
    expect(rule(".rev .rev-hhead")).toMatch(/border-bottom: 1px solid var\(--hair\)/);
    expect(rule(".rev .rev-seg-b")).toMatch(/height: 26px; padding: 0 10px/);
    expect(rule(".rev .rev-seg-b")).toMatch(/font-size: 11px/);
    expect(rule('.rev .rev-seg-b[data-pick="accepted"][aria-pressed="true"]')).toMatch(/background: var\(--ok\)/);
    expect(rule('.rev .rev-seg-b[data-pick="rejected"][aria-pressed="true"]')).toMatch(/background: var\(--del-ink\)/);
    expect(rule('.rev .rev-part[data-decision="accepted"]')).toMatch(/var\(--ok-line\)/);
    expect(rule('.rev .rev-part[data-decision="rejected"]')).toMatch(/var\(--rej-line\)/);
    const tokens = readFileSync("src/theme/tokens.css", "utf8");
    for (const [n, v] of [["--hair", "#ece9e1"], ["--del-ink", "#8a2a1d"], ["--ok-line", "#a9cfa9"], ["--rej-line", "#e8b7ae"], ["--ok", "#1f5a2a"]]) expect(tokens, n).toMatch(new RegExp(`^  ${n}: ${v};`, "m"));
    for (const n of ["--hair", "--del-ink", "--ok-line", "--rej-line"]) expect((tokens.match(new RegExp(`^ +${n}: #`, "gm")) ?? []).length, n + " has a light and two dark values").toBe(3);
  });
  it("the where label is the canvas's .lab (mono 11, spaced .08em, upper case); the what is 12 muted", () => {
    expect(rule(".rev .rev-where")).toMatch(/font-family: var\(--font-mono\); font-size: 11px; letter-spacing: 0\.08em; text-transform: uppercase/);
    expect(rule(".rev .rev-what")).toMatch(/font-size: 12px; color: var\(--muted\)/);
  });
  it("the body is serif 14 / 1.55 and each block pads 6 12 6 30", () => {
    expect(rule(".rev .rev-ix")).toMatch(/font-family: var\(--font-serif\); font-size: 14px; line-height: 1\.55/);
    expect(rule(".rev .rev-idel, .rev .rev-iins")).toMatch(/padding: 6px 12px 6px 30px/);
    expect(rule(".rev .rev-ictx, .rev .rev-isame")).toMatch(/padding: 6px 12px 6px 30px/);
  });
  it("struck is a line-through on the danger-soft ground; inserted is underlined on ok-soft (told apart without colour)", () => {
    expect(rule(".rev .rev-idel")).toMatch(/background: var\(--danger-soft\); color: var\(--del-ink\); text-decoration: line-through/);
    expect(rule(".rev .rev-iins")).toMatch(/background: var\(--ok-soft\); color: var\(--ok\); text-decoration: underline/);
  });
  it("the note line is the canvas's: tool-head ground, a dashed hairline, 12 px", () => {
    expect(rule(".rev .rev-hunk .rev-comment")).toMatch(/display: flex; gap: 8px; padding: 8px 12px; border-top: 1px dashed var\(--hair\); background: var\(--tool-head\); font-size: 12px/);
  });
  it("the strike line is the canvas's: the same red at 50 %; the line breaks that end a block take no room", () => {
    expect(rule(".rev .rev-idel")).toMatch(/text-decoration-color: color-mix\(in srgb, var\(--del-ink\) 50%, transparent\)/);
    expect(rule(".rev .rev-eol")).toMatch(/white-space: normal/);
  });
  it("a line-break mark takes no line of its own: its break collapses and the mark keeps its own size", () => {
    expect(rule(".rev .rev-br")).toMatch(/white-space: normal; font-size: 0/);
  });
  it("round 3: hunks are 12 px apart; the hint sits at the right of the label row; the decision word is spoken, not drawn", () => {
    expect(rule(".rev .rev-parts")).toMatch(/gap: 12px/);
    expect(rule(".rev .rev-lab .rev-hint")).toMatch(/margin-left: auto; text-align: right/);
  });
  it("the changed-word emphasis (bold on a tint) is ONE rule, so it and its pins can be dropped if the operator says so", () => {
    const uses = strip(css).split("}").filter((r) => r.includes(".rev-hot"));
    expect(uses).toHaveLength(1);
  });
  it("a hunk is a positioned box: the spoken labels in its head (absolute, clipped) stay inside it and never lengthen the page (the sticky Merge bar stays in view)", () => {
    expect(rule(".rev .rev-hunk")).toMatch(/position: relative/);
  });
  it("the head's items wrap instead of shrinking to a sliver, and one wider than the card is held to its width", () => {
    expect(rule(".rev .rev-hhead > *")).toMatch(/flex: 0 0 auto; max-width: 100%/);
  });
  it("the diff is a positioned box, so its spoken labels (absolute, clipped) stay inside it and never widen or lengthen the page", () => {
    expect(rule(".rev .rev-ix")).toMatch(/position: relative/);
    expect(rule(".rev .rev-sr")).toMatch(/position: absolute; width: 1px; height: 1px/);
  });
  it("the stylesheet never turns document text into content: no attr() of anything but the fixed marker label", () => {
    const uses = [...strip(css).matchAll(/attr\(([^)]*)\)/g)].map((m) => m[1]);
    expect(uses).toEqual(["data-show"]);
  });
});

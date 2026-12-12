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

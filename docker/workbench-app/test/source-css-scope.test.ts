// rwr-source: every rule of the one-source screen's stylesheet applies only inside .library .source (so a bare .chunk / .panel / .head
// never reaches another screen), and nothing in it can push the screen sideways at 400 px: the two columns become one, the reader's
// text and every list item wrap, and a long word breaks. The scope check is the one library-css-scope.test.ts uses.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
function violations(raw: string): string[] {
  const css = strip(raw);
  const out: string[] = [];
  for (const m of css.matchAll(/@([a-zA-Z-]+)/g)) if (m[1] !== "media") out.push(`@${m[1]} is not allowed`);
  const selectors = [...css.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);
  for (const sel of selectors) {
    const flat = sel.replace(/\[[^\]]*\]/g, "[]").replace(/\([^)]*\)/g, "()");
    if (!/^\.library\s+\.source(\s|$)/.test(flat)) out.push(`not .library .source + descendant: ${sel}`);
    if (/[+~>]/.test(flat)) out.push(`a combinator: ${sel}`);
  }
  return out;
}
const css = readFileSync("src/screens/source/source.css", "utf8");
const selectors = [...strip(css).matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);

describe("source.css is scoped to the source screen", () => {
  it("has rules to check", () => expect(selectors.length).toBeGreaterThan(25));
  it("the shipped stylesheet has no way out of .library .source", () => expect(violations(css)).toEqual([]));
  it("mutants: a bare rule, a sibling, an @import, a child combinator and a rule on .library alone are each caught", () => {
    const base = ".library .source .ok { color: red; }\n";
    for (const m of [".chunk { gap: 4px; }", ".library .source ~ .x { gap: 4px; }", '@import url("x.css");', ".library .source > .x { gap: 1px; }", ".library .x { gap: 1px; }", "@media (max-width: 700px) { .chunk { gap: 1px; } }"]) {
      expect(violations(base + m).length, m).toBeGreaterThan(0);
    }
  });
  it("at 400 px nothing is wider than main: the columns stack, the text wraps and breaks long words, the head and panels can shrink", () => {
    expect(css).toMatch(/@media \(max-width: 760px\)\s*\{[^}]*\.library \.source \.body\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.library \.source \.body\s*\{[^}]*minmax\(0, 2fr\)[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.library \.source \.sr-text\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.library \.source \.head dd\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.library \.source \.panel\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.library \.source \.chunk\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.library \.source \.quote\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.library \.source \.linkish\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
  it("a claim is underlined and not by colour alone", () => {
    expect(css).toMatch(/\.library \.source \.sr-claim\s*\{[^}]*text-decoration:\s*underline/);
  });
});

// rwr-ins-ui-a: every rule of the Insights stylesheet applies only inside .library (same check as library-css-scope.test.ts), and the
// screen cannot push main sideways at 400 px: rows wrap, the heatmap's label and week columns shrink, text breaks.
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
    if (!/^\.library\s+\S/.test(flat)) out.push(`not .library + descendant: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}
const css = readFileSync("src/screens/insights/insights.css", "utf8");

describe("insights.css is scoped to the Library screen", () => {
  it("the shipped stylesheet has no way out of .library", () => expect(violations(css)).toEqual([]));
  it("mutants: a bare rule, a sibling and an @import are each caught", () => {
    const base = ".library .ok { color: red; }\n";
    for (const m of [".ins { gap: 4px; }", ".library ~ .ins { gap: 4px; }", '@import url("x.css");']) expect(violations(base + m).length, m).toBeGreaterThan(0);
  });
  it("rows wrap and columns can shrink, so nothing inside main is wider than main at 400 px", () => {
    expect(css).toMatch(/\.library \.ins-row\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.library \.ins-head\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.library \.ins-heatgrid\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.library \.ins-heatlab\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/\.library \.ins-topic\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
  it("the heatmap is 18 px cells with 3 px gaps and a 200 px label column (the artboard)", () => {
    expect(css).toMatch(/\.ins-cell\s*\{[^}]*height:\s*18px/);
    expect(css).toMatch(/\.ins-heatgrid\s*\{[^}]*gap:\s*3px/);
    expect(readFileSync("src/screens/insights/Insights.tsx", "utf8")).toMatch(/minmax\(0, 200px\) repeat/);
  });
});

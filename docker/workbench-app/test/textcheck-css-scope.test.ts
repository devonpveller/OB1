// rw-research-text-check: every rule of the text check window's stylesheet applies only inside .tc, so a bare .btn / h2 / p never reaches another
// screen (the same rule as about-css-scope.test.ts), and colour comes from the tokens only.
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
    if (!/^\.tc(\s+\S|$)/.test(flat)) out.push(`not .tc + descendant: ${sel}`);
    else if (/^\.tc\s+[>+~]/.test(flat)) out.push(`a combinator right after .tc: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}

const css = readFileSync("src/components/textcheck/textcheck.css", "utf8");
describe("textcheck.css is scoped to the text check window", () => {
  it("has no way out of .tc", () => {
    expect([...strip(css).matchAll(/\{/g)].length).toBeGreaterThan(20);
    // the high contrast block names the system's own colours; nothing else may name a colour
    expect(violations(css)).toEqual([]);
    expect(strip(css)).not.toMatch(/#[0-9a-f]{3,8}|rgba?\(/i);
  });
  it("the drawing and the text box share every property that moves a letter", () => {
    const shared = strip(css).split("}").find((r) => r.trim().startsWith(".tc .tc-draw, .tc .tc-type {")) ?? "";
    for (const p of ["padding", "font: inherit", "font-size", "line-height", "letter-spacing", "white-space", "overflow-wrap", "word-break", "tab-size", "border: 0"]) expect(shared, p).toContain(p);
    expect(strip(css)).toMatch(/\.tc \.tc-out, \.tc \.tc-in \{[^}]*padding: 1px; margin: 0 -1px;/); // a mark takes no room of its own
  });
});

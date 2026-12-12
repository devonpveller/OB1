// rwr-lib-discover: every rule of the Discover stylesheet applies only inside .library .discover (so a bare .dv-node never reaches
// another screen), and nothing in it can push main sideways at 400 px: the map is as wide as its box and no wider, and every list wraps.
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
    if (!/^\.library \.discover(\s|$)/.test(flat)) out.push(`not .library .discover + descendant: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}
const css = readFileSync("src/screens/discover/discover.css", "utf8");
describe("discover.css is scoped to the Discover tab", () => {
  it("has rules to check", () => expect([...strip(css).matchAll(/\{/g)].length).toBeGreaterThan(12));
  it("the shipped stylesheet has no way out of .library .discover", () => expect(violations(css)).toEqual([]));
  it("mutants: a bare rule, a sibling, an @import and a compound root are each caught", () => {
    const base = ".library .discover .ok { color: red; }\n";
    for (const m of [".dv-node { gap: 4px; }", ".library .discover ~ .x { gap: 4px; }", '@import url("x.css");', ".library .other { gap: 1px; }", "@media (max-width: 700px) { .dv-x { gap: 1px; } }"]) {
      expect(violations(base + m).length, m).toBeGreaterThan(0);
    }
  });
  it("the map is no wider than its box, and the lists wrap, so nothing inside main is wider than main at 400 px", () => {
    expect(css).toMatch(/\.library \.discover \.dv-svg\s*\{[^}]*max-width:\s*100%/);
    expect(css).toMatch(/\.library \.discover \.dv-svg\s*\{[^}]*width:\s*100%/);
    expect(css).toMatch(/\.library \.discover \.dv-members\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.library \.discover \.dv-crumbs\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.library \.discover \.dv-row\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.library \.discover \.dv-text\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});

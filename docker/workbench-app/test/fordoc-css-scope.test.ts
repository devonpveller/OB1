// rwr-lib-fordoc: every rule of the For my document stylesheet applies only inside .library .fordoc (a bare .fd-node never reaches another
// screen), and nothing in it can push main sideways at 400 px: the picture is as wide as its box and no wider, the side column wraps under
// it, and every list and button wraps.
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
    if (!/^\.library \.fordoc(\s|\.|$)/.test(flat)) out.push(`not .library .fordoc + descendant: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}
const css = readFileSync("src/screens/library/fordoc.css", "utf8");
describe("fordoc.css is scoped to the For my document tab", () => {
  it("has rules to check", () => expect([...strip(css).matchAll(/\{/g)].length).toBeGreaterThan(12));
  it("the shipped stylesheet has no way out of .library .fordoc", () => expect(violations(css)).toEqual([]));
  it("mutants: a bare rule, a sibling, an @import and another root are each caught", () => {
    const base = ".library .fordoc .ok { color: red; }\n";
    for (const m of [".fd-node { gap: 4px; }", ".library .fordoc ~ .x { gap: 4px; }", '@import url("x.css");', ".library .other { gap: 1px; }", "@media (max-width: 700px) { .fd-x { gap: 1px; } }"]) {
      expect(violations(base + m).length, m).toBeGreaterThan(0);
    }
  });
  it("the picture is no wider than its box, the columns wrap, and the lists break long words, so nothing inside main is wider than main at 400 px", () => {
    expect(css).toMatch(/\.library \.fordoc \.fd-svg\s*\{[^}]*max-width:\s*100%/);
    expect(css).toMatch(/\.library \.fordoc \.fd-svg\s*\{[^}]*width:\s*100%/);
    expect(css).toMatch(/\.library \.fordoc \.fd-body\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.library \.fordoc \.fd-map\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.library \.fordoc \.fd-side\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.library \.fordoc \.fd-list li\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.library \.fordoc \.fd-list button\s*\{[^}]*white-space:\s*normal/);
    expect(css).toMatch(/\.library \.fordoc \.fd-bar\s*\{[^}]*flex-wrap:\s*wrap/);
  });
});

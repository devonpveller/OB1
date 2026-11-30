// rwr-saved: every rule of the Saved tab's and the Save buttons' stylesheets applies only inside .saved / .svb (a bare .sv-row or .btn rule never
// reaches another screen), and nothing in them can push main sideways at 400 px: rows, buttons and the confirmation wrap, text breaks anywhere.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

export function violations(raw: string, root: string): string[] {
  const css = strip(raw);
  const out: string[] = [];
  for (const m of css.matchAll(/@([a-zA-Z-]+)/g)) if (m[1] !== "media") out.push(`@${m[1]} is not allowed`);
  const selectors = [...css.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);
  const rx = new RegExp(`^\\.${root}(\\s+\\S|$)`);
  for (const sel of selectors) {
    const flat = sel.replace(/\[[^\]]*\]/g, "[]").replace(/\([^)]*\)/g, "()");
    if (!rx.test(flat)) out.push(`not .${root} + descendant: ${sel}`);
    else if (new RegExp(`^\\.${root}\\s+[>+~]`).test(flat)) out.push(`a combinator right after .${root}: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}

const saved = readFileSync("src/screens/saved/saved.css", "utf8");
const svb = readFileSync("src/components/saved/saved-buttons.css", "utf8");

describe("saved.css and saved-buttons.css are scoped", () => {
  it("the shipped stylesheets have no way out of .saved / .svb", () => {
    expect(violations(saved, "saved")).toEqual([]);
    expect(violations(svb, "svb")).toEqual([]);
  });
  it("mutants: a bare rule, a sibling, an @import and a compound root are each caught", () => {
    const base = ".saved .ok { color: red; }\n";
    for (const m of [".sv-row { gap: 4px; }", ".saved ~ .x { gap: 4px; }", '@import url("x.css");', ".saved.x { gap: 4px; }", "@media (max-width: 700px) { .x { gap: 1px; } }"]) {
      expect(violations(base + m, "saved").length, m).toBeGreaterThan(0);
    }
  });
  it("rows, actions, the confirmation and the button group wrap and can shrink (nothing wider than main at 400 px)", () => {
    expect(saved).toMatch(/\.saved \.sv-row\s*\{[^}]*min-width:\s*0/);
    expect(saved).toMatch(/\.saved \.sv-main\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(saved).toMatch(/\.saved \.sv-actions\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(saved).toMatch(/\.saved \.sv-title\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(saved).toMatch(/\.saved \.sv-confirm p\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(svb).toMatch(/\.svb\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(svb).toMatch(/\.svb \.btn\s*\{[^}]*white-space:\s*normal/);
  });
  it("colour only through the app's tokens (no literal colour)", () => {
    for (const css of [saved, svb]) expect(strip(css)).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
});

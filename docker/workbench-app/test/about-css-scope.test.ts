// rwr-pod-about: every rule of the About dialog's stylesheet applies only inside .about, so a bare .opt / .f / .about-item never reaches another
// screen (the same rule as podcasts-css-scope.test.ts), and the dialog's rows wrap so nothing inside main spills sideways at 400 px.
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
    if (!/^\.about(\s+\S|$)/.test(flat)) out.push(`not .about + descendant: ${sel}`);
    else if (/^\.about\s+[>+~]/.test(flat)) out.push(`a combinator right after .about: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}

const css = readFileSync("src/components/about/about.css", "utf8");
const selectors = [...strip(css).matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);

describe("about.css is scoped to the About dialog", () => {
  it("has rules to check", () => expect(selectors.length).toBeGreaterThan(20));
  it("the shipped stylesheet has no way out of .about", () => expect(violations(css)).toEqual([]));
  it("every inner flex row wraps and the dialog never scrolls sideways (no sideways scroll inside main at 400 px)", () => {
    const rules = strip(css).split("}");
    for (const sel of [".about .about-top", ".about .about-goes-head", ".about .about-item", ".about .about-custom", ".about .about-foot", ".about fieldset"]) {
      const rule = rules.find((r) => r.trim().startsWith(sel + " {")) ?? "";
      expect(rule, sel).toMatch(/flex-wrap:\s*wrap/);
    }
    expect(css).toMatch(/\.about \.about-dlg \{[^}]*overflow-x: hidden/);
    expect(css).toMatch(/\.about \.about-dlg \{[^}]*width: min\(640px, 100%\)/);
    expect(css).toMatch(/\.about \.about-label \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.about \.about-name \{[^}]*overflow-wrap: anywhere/);
    for (const sel of [".about .about-main", ".about .about-tick", ".about .about-item", ".about .about-group"]) expect(css, sel).toMatch(new RegExp(sel.replace(/\./g, "\\.") + " \\{[^}]*min-width: 0"));
  });
  it("the dialog has its own group-label style and its own tick box, so no host screen's .lab decides how it looks", () => {
    expect(css).toMatch(/\.about \.lab \{[^}]*font-family: var\(--font-mono\)[^}]*text-transform: uppercase/);
    expect(css).toMatch(/\.about input\.tkb \{[^}]*width: 20px; height: 20px/);
    expect(css).toMatch(/\.about input\.tkb:checked \{ background: var\(--accent\)/);
    expect(css).toMatch(/\.about \.about-card\.on \{/);
    expect(css).toContain('.about input.tkb:checked::after { content: "'+String.fromCharCode(0x2713)+'";'); // a tick mark, not an escape that reads as digits
    expect(css).not.toMatch(/\.about fieldset \{[^}]*border: 1px/);
  });
  describe("mutants: each of these added to the stylesheet is caught", () => {
    const base = ".about .ok { color: red; }\n";
    const mutants: Record<string, string> = {
      "a bare rule": ".opt { gap: 4px; }", "sibling ~": ".about ~ .f { gap: 4px; }", "sibling +": ".about + .f { gap: 4px; }",
      "child right after the root": ".about > .f { gap: 4px; }", "compound root": ".about.f { gap: 4px; }", "a longer class": ".aboutx .f { gap: 4px; }",
      "@import": '@import url("x.css");', "@font-face": "@font-face { font-family: x; }", "a bare rule inside @media": "@media (max-width: 700px) { .f { gap: 1px; } }",
      "a list where one is bare": ".about .a, .f { gap: 4px; }",
    };
    for (const [name, m] of Object.entries(mutants)) it(name, () => expect(violations(base + m).length, name).toBeGreaterThan(0));
  });
});

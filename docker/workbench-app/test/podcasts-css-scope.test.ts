// rwr-podcasts: every rule in the Cast and voices stylesheet applies only inside .podcasts, so a bare .f / .opt / .order / .sample / .vrow
// never reaches another screen (the same rule as settings-css-scope.test.ts). A selector is in scope only as `.podcasts <descendant ...>`;
// sibling combinators, a child combinator right after the root, `.podcasts.x` and every at-rule but @media are refused.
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
    if (!/^\.podcasts(\s+\S|$)/.test(flat)) out.push(`not .podcasts + descendant: ${sel}`);
    else if (/^\.podcasts\s+[>+~]/.test(flat)) out.push(`a combinator right after .podcasts: ${sel}`);
    if (/[+~]/.test(flat)) out.push(`sibling combinator: ${sel}`);
  }
  return out;
}

const css = readFileSync("src/screens/podcasts/podcasts.css", "utf8");
const selectors = [...strip(css).matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);

describe("voices.css is scoped to the Podcasts screen", () => {
  it("has rules to check", () => expect(selectors.length).toBeGreaterThan(20));
  it("the shipped stylesheet has no way out of .podcasts", () => expect(violations(css)).toEqual([]));
  it("every inner flex row wraps and the player never outgrows its card (no sideways scroll inside main at 400 px)", () => {
    const rules = strip(css).split("}");
    for (const sel of [".podcasts .pc-head", ".podcasts .pc-row", ".podcasts .pc-tabs", ".podcasts .pc-foot", ".podcasts .pc-teamlist", ".podcasts .pc-switch", ".podcasts .pc-body", ".podcasts .pc-cards", ".podcasts .pc-bar-line", ".podcasts .pc-player-row", ".podcasts .np", ".podcasts .np-top", ".podcasts .np-ctl", ".podcasts .np-line", ".podcasts .np-dlink", ".podcasts .np-foot"]) {
      const rule = rules.find((r) => r.trim().startsWith(sel + " {")) ?? "";
      expect(rule, sel).toMatch(/flex-wrap:\s*wrap/);
    }
    // rwr-pod-player: Now playing's columns shrink to the screen, its text breaks anywhere, and its transcript scrolls down inside its own box only
    for (const sel of [".podcasts .np-rail", ".podcasts .np-strip", ".podcasts .np-main", ".podcasts .np-box", ".podcasts .np-text", ".podcasts .np-ep", ".podcasts .np-banner"]) expect(css, sel).toMatch(new RegExp(sel.replace(/\./g, "\.") + " \{[^}]*min-width: 0"));
    expect(css).toMatch(/\.podcasts \.np-lines\.follow \.np-li:not\(\.on\) \.np-text, [^{]*\.np-name \{ opacity: \.75; \}/); // canvas: while following, the other lines are at 75%
    expect(css).toMatch(/\.podcasts \.np-rail \{ order: 3; flex: 0 1 340px; \}/); // canvas: the rail is 340 px
    expect(css).toMatch(/\.podcasts \.np-lines \{[^}]*list-style: none/); // the lines are an ordered list in the DOM but carry no numbers
    expect(css).toMatch(/\.podcasts \.np-box \{[^}]*overflow-y: auto; overflow-x: hidden/);
    expect(css).toMatch(/\.podcasts \.np-text \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.podcasts \.np-text \{[^}]*font-size: 18px[^}]*serif/);
    expect(css).toMatch(/\.podcasts \.pc-title \{[^}]*overflow-wrap: anywhere/);
    // rwr-pod-listen: the side panel, the main column and the cards can shrink to the screen (min-width: 0), and the bar is as wide as its row at most
    for (const sel of [".podcasts .pc-side", ".podcasts .pc-main", ".podcasts .pc-card", ".podcasts .pc-timeline", ".podcasts .pc-bar"]) expect(css, sel).toMatch(new RegExp(sel.replace(/\./g, "\.") + " \{[^}]*min-width: 0"));
  });
  describe("mutants: each of these added to the stylesheet is caught", () => {
    const base = ".podcasts .ok { color: red; }\n";
    const mutants: Record<string, string> = {
      "a bare rule": ".opt { gap: 4px; }", "sibling ~": ".podcasts ~ .f { gap: 4px; }", "sibling +": ".podcasts + .f { gap: 4px; }",
      "child right after the root": ".podcasts > .f { gap: 4px; }", "compound root": ".podcasts.f { gap: 4px; }", "a longer class": ".podcastsx .f { gap: 4px; }",
      "@import": '@import url("x.css");', "@font-face": "@font-face { font-family: x; }", "a bare rule inside @media": "@media (max-width: 700px) { .f { gap: 1px; } }",
      "a list where one is bare": ".podcasts .a, .f { gap: 4px; }", "sibling inside the rule": ".podcasts .a ~ .b { gap: 4px; }",
    };
    for (const [name, m] of Object.entries(mutants)) it(name, () => expect(violations(base + m).length, name).toBeGreaterThan(0));
  });
});

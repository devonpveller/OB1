// rwr-lib-timeline: every rule of the time strip's stylesheet applies only inside .tl, colour comes only from the app's tokens, and nothing in it
// can push main sideways at 400 px: the three columns wrap into rows, the segmented control and the chips wrap, text breaks anywhere, the calendar
// is never wider than its container.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { violations } from "./saved-css-scope.test";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const css = readFileSync("src/components/timeline/timeline.css", "utf8");

describe("timeline.css is scoped and wraps", () => {
  it("the shipped stylesheet has no way out of .tl", () => {
    expect(violations(css, "tl")).toEqual([]);
  });
  it("mutants: a bare rule, a sibling and an @import are each caught", () => {
    const base = ".tl .ok { color: red; }\n";
    for (const m of [".tl-col { gap: 4px; }", ".tl ~ .x { gap: 4px; }", '@import url("x.css");', ".tl.x { gap: 4px; }"]) {
      expect(violations(base + m, "tl").length, m).toBeGreaterThan(0);
    }
  });
  it("colour only through the app's tokens (no literal colour)", () => {
    expect(strip(css)).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
  it("the strip, its columns, the segmented control and the notes wrap and can shrink (nothing wider than main at 400 px)", () => {
    expect(css).toMatch(/\.tl\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.tl \.tl-mid\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.tl \.tl-side\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.tl \.tl-what\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.tl \.tl-seg\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.tl \.tl-row\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.tl \.tl-note\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.tl \.tl-cal\s*\{[^}]*max-width:\s*100%/);
    expect(css).toMatch(/\.tl \.tl-grid\s*\{[^}]*minmax\(0,\s*1fr\)/);
  });
});

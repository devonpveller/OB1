// rwr-lib-private: the "Only me" tab's stylesheet applies only inside .library .priv, and the Research screen's private section only
// inside .research .rs-priv, so a bare .priv-row never reaches another screen; nothing in either can push the screen sideways at 400 px:
// the filters and rows wrap, a row's text breaks anywhere and every flex child can shrink. The scope check is source-css-scope's.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
function violations(raw: string, root: RegExp): string[] {
  const css = strip(raw);
  const out: string[] = [];
  for (const m of css.matchAll(/@([a-zA-Z-]+)/g)) if (m[1] !== "media") out.push(`@${m[1]} is not allowed`);
  const selectors = [...css.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap((m) => m[1].split(",").map((s) => s.trim())).filter(Boolean);
  for (const sel of selectors) {
    const flat = sel.replace(/\[[^\]]*\]/g, "[]").replace(/\([^)]*\)/g, "()");
    if (!root.test(flat)) out.push(`outside the root: ${sel}`);
    if (/[+~>]/.test(flat)) out.push(`a combinator: ${sel}`);
  }
  return out;
}
const libCss = readFileSync("src/screens/library/private.css", "utf8");
const LIB = /^\.library\s+\.priv(\s|$)/;
const researchFull = readFileSync("src/screens/research/research.css", "utf8");
const researchPriv = researchFull.slice(researchFull.indexOf("/* My private research"));

describe("private.css is scoped to the Only me tab", () => {
  it("has rules to check", () => expect([...strip(libCss).matchAll(/\{/g)].length).toBeGreaterThan(15));
  it("the shipped stylesheet has no way out of .library .priv", () => expect(violations(libCss, LIB)).toEqual([]));
  it("mutants: a bare rule, a sibling, an @import, a child combinator and a rule on .library alone are each caught", () => {
    const base = ".library .priv .ok { color: red; }\n";
    for (const m of [".priv-row { gap: 4px; }", ".library .priv ~ .x { gap: 4px; }", '@import url("x.css");', ".library .priv > .x { gap: 1px; }", ".library .x { gap: 1px; }"]) {
      expect(violations(base + m, LIB).length, m).toBeGreaterThan(0);
    }
  });
  it("at 400 px nothing is wider than main: rows, radios and the search form shrink and wrap, long words break", () => {
    expect(libCss).toMatch(/\.library \.priv \.priv-row\s*\{[^}]*min-width:\s*0/);
    expect(libCss).toMatch(/\.library \.priv \.priv-text\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(libCss).toMatch(/\.library \.priv \.priv-links li\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(libCss).toMatch(/\.library \.priv \.priv-radios\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(libCss).toMatch(/\.library \.priv \.priv-radio\s*\{[^}]*max-width:\s*100%/);
    expect(libCss).toMatch(/\.library \.priv \.priv-find\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(libCss).toMatch(/\.library \.priv \.priv-find input\s*\{[^}]*min-width:\s*0/);
    expect(libCss).toMatch(/\.library \.priv \.priv-badge\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});

describe("the Research screen's private section is scoped to .research .rs-priv", () => {
  it("is found", () => expect(researchPriv.length).toBeGreaterThan(100));
  it("every rule is under .research .rs-priv", () => expect(violations(researchPriv, /^\.research\s+\.rs-priv/)).toEqual([]));
  it("a long question, a long error and the JSON wrap inside main", () => {
    expect(researchPriv).toMatch(/\.rs-priv-q\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(researchPriv).toMatch(/\.rs-priv-json\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/);
    expect(researchPriv).toMatch(/\.rs-priv-row\s*\{[^}]*min-width:\s*0/);
  });
});

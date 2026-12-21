// rwr-fordoc-refocus: each line colour of the For my document picture is pinned to its token, and each token to the canvas v95's own colour
// (Library.dc.html relStyle :887-893): supports teal, contradicts #a33b2b dashed, gap amber #b06a00 dashed, same claim plum #7d3a72 dotted.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync("src/screens/library/fordoc.css", "utf8");
const tokens = readFileSync("src/theme/tokens.css", "utf8");
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rule = (sel: string) => {
  const m = new RegExp(esc(".library .fordoc " + sel) + "\\s*\\{([^}]*)\\}").exec(css);
  expect(m, sel).toBeTruthy();
  return m![1];
};
const light = (name: string) => new RegExp("^  " + esc(name) + ": (#[0-9a-f]{6});", "m").exec(tokens)?.[1];
const declared = (name: string) => (tokens.match(new RegExp("^\\s+" + esc(name) + ": #", "gm")) ?? []).length;

describe("line colours follow the canvas's relStyle, through tokens", () => {
  const cases: [string, string, string][] = [
    [".fd-e-supports", "stroke: var(--accent)", "--accent"],
    [".fd-e-contradicts", "stroke: var(--edge-contradicts)", "--edge-contradicts"],
    [".fd-e-same", "stroke: var(--plum)", "--plum"],
    [".fd-gap-line", "stroke: var(--amber)", "--amber"],
    [".fd-lg-contradicts", "border-top: 2px dashed var(--edge-contradicts)", "--edge-contradicts"],
    [".fd-lg-same", "border-top: 2px dotted var(--plum)", "--plum"],
    [".fd-lg-gap", "border-top: 2px dashed var(--amber)", "--amber"],
    [".fd-sh-diamond", "fill: var(--plum)", "--plum"],
    [".fd-sh-leaf", "fill: var(--report-blue)", "--report-blue"],
  ];
  for (const [sel, decl, tok] of cases) {
    it(`${sel} uses ${tok}`, () => {
      expect(rule(sel)).toContain(decl);
      expect(light(tok), tok).toBeTruthy();
    });
  }
  it("the tokens are the canvas's own colours (light) and each has a dark value in both dark blocks", () => {
    expect(light("--plum")).toBe("#7d3a72");
    expect(light("--edge-contradicts")).toBe("#a33b2b");
    expect(light("--amber")).toBe("#b06a00");
    expect(light("--report-blue")).toBe("#2a5fa0");
    for (const t of ["--plum", "--report-blue", "--edge-contradicts"]) expect(declared(t), t).toBe(3);
  });
  it("--plum and --report-blue sit right after --lock-btn, in that order (as on rwr-discover-focus, so the two merge without duplicates)", () => {
    expect((tokens.match(/--lock-btn: #\w+;\n\s+--plum: #\w+;\n\s+--report-blue: #\w+;/g) ?? []).length).toBe(3);
  });
  it("opacities match the canvas: the amber cites line and its swatch, and the supports line and its swatch, at .6", () => {
    expect(rule(".fd-e-cites")).toMatch(/stroke-opacity: 0\.6/);
    expect(rule(".fd-e-supports")).toMatch(/stroke-opacity: 0\.6/);
    expect(rule(".fd-lg-cites")).toMatch(/var\(--amber\);[^}]*opacity: 0\.6/);
    expect(rule(".fd-lg-supports")).toMatch(/opacity: 0\.6/);
    expect(rule(".fd-lg-cites")).not.toMatch(/amber-text/);
  });
  it("no line rule falls back to indigo, the amber TEXT colour or --danger", () => {
    for (const sel of [".fd-e-same", ".fd-gap-line", ".fd-lg-same", ".fd-lg-gap", ".fd-e-contradicts", ".fd-lg-contradicts"]) {
      expect(rule(sel)).not.toMatch(/swatch-indigo|amber-text|var\(--danger\)/);
    }
  });
});

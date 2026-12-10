// rwr-r3-memory: the kept search boxes' styles are the .kq-* rules at the end of styles.css. Each starts with .kq- (so none reaches another part of
// the page), and every flex row there can shrink and wrap (nothing inside main sticks out at 400 px).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync("src/styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = css.split("}").map((chunk) => { const i = chunk.indexOf("{"); return i < 0 ? null : { sel: chunk.slice(0, i).trim(), body: chunk.slice(i + 1) }; })
  .filter((r): r is { sel: string; body: string } => r !== null && /\.kq-/.test(r.sel));

describe("the kept search boxes' styles", () => {
  it("has the rules, each one scoped to a .kq- class", () => {
    expect(rules.length).toBeGreaterThanOrEqual(8);
    for (const r of rules) for (const part of r.sel.split(",")) expect(part.trim(), r.sel).toMatch(/^\.kq-[a-z-]+(\s+\S.*)?(:hover)?$|^\.kq-overlay \.kq-line$/);
  });
  it("every flex row shrinks and wraps: min-width 0, and the line and the chips wrap", () => {
    for (const cls of [".kq-box", ".kq-row", ".kq-line", ".kq-recent"]) {
      const r = rules.find((x) => x.sel === cls);
      expect(r, cls).toBeTruthy();
      expect(r!.body, cls).toMatch(/min-width:\s*0/);
    }
    expect(rules.find((x) => x.sel === ".kq-line")!.body).toMatch(/flex-wrap:\s*wrap/);
    expect(rules.find((x) => x.sel === ".kq-recent")!.body).toMatch(/flex-wrap:\s*wrap/);
    expect(rules.find((x) => x.sel === ".kq-chip")!.body).toMatch(/max-width:\s*100%/);
    expect(rules.find((x) => x.sel === ".kq-input")!.body).toMatch(/min-width:\s*0/);
  });
});

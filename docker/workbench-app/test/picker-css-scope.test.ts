// rwr-search-source (review F2 of rwr-search-fid): the Ctrl K overlay's search-row flex rules are scoped under .ip-search.has-x, so the other
// pickers (Library, Podcasts, Removals, Home: no searchExtra, so no has-x) keep the base layout. A computed-style test over the real picker.css
// in jsdom: the row with has-x is a flex row with a shrinking input; the row without has none of it. A mutant that unscopes the rules is red.
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync("src/components/picker/picker.css", "utf8");
const unscoped = css.split(".ip-search.has-x").join(".ip-search"); // the mutant: the overlay's rules reach every picker

function probe(sheet: string) {
  const st = document.createElement("style");
  st.textContent = sheet;
  document.head.appendChild(st);
  document.body.innerHTML = `
    <div class="ip"><div id="overlay" class="ip-search has-x"><input type="search"/><button class="kq-x"></button><span class="kbd">Esc</span></div></div>
    <div class="ip"><div id="other" class="ip-search"><input type="search"/></div></div>`;
  const cs = (sel: string) => getComputedStyle(document.querySelector(sel) as Element);
  const out = {
    overlayDisplay: cs("#overlay").display, otherDisplay: cs("#other").display,
    overlayInputMin: cs("#overlay input").minWidth, otherInputMin: cs("#other input").minWidth,
    overlayInputWidth: cs("#overlay input").width, otherInputWidth: cs("#other input").width,
    overlayGap: cs("#overlay").gap, otherGap: cs("#other").gap,
  };
  st.remove();
  return out;
}
afterEach(() => { document.head.innerHTML = ""; document.body.innerHTML = ""; });

describe("the picker's search-row layout is the Ctrl K overlay's alone", () => {
  it("the overlay row (has-x) is a flex row with a shrinking input; a plain picker's row is neither", () => {
    const r = probe(css);
    expect(r.overlayDisplay).toBe("flex");
    expect(["0", "0px"]).toContain(r.overlayInputMin);
    expect(r.overlayInputWidth).toBe("auto");
    expect(r.overlayGap).toBe("8px");
    expect(r.otherDisplay).not.toBe("flex");
    expect(r.otherInputWidth).toBe("100%"); // the base rule (.ip-search input { width: 100% })
    expect(["0", "0px"]).not.toContain(r.otherInputMin);
    expect(r.otherGap).not.toBe("8px");
  });
  it("the plain picker's row equals the base: the same answer as with the overlay rules removed from the sheet", () => {
    const withoutOverlay = css.split("\n").filter((l) => !l.startsWith(".ip-search.has-x")).join("\n");
    const a = probe(css), b = probe(withoutOverlay);
    expect({ d: a.otherDisplay, m: a.otherInputMin, w: a.otherInputWidth, g: a.otherGap }).toEqual({ d: b.otherDisplay, m: b.otherInputMin, w: b.otherInputWidth, g: b.otherGap });
  });
  it("MUTANT: with the rules unscoped the plain picker turns flex, so the test above would be red", () => {
    const r = probe(unscoped);
    expect(r.otherDisplay).toBe("flex");
    expect(r.otherInputWidth).not.toBe("100%");
  });
  it("only the overlay passes searchExtra: no other caller can reach has-x", () => {
    const hits = ["src/screens", "src/shell", "src/components"].flatMap((d) => grep(d)).filter((f) => !f.endsWith("ItemPicker.tsx"));
    expect(hits.map((f) => f.split(sep).join("/"))).toEqual(["src/shell/SearchOverlay.tsx"]);
  });
});

import { readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
function grep(dir: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...grep(p));
    else if (/\.tsx?$/.test(n) && /searchExtra=/.test(readFileSync(p, "utf8"))) out.push(p);
  }
  return out;
}

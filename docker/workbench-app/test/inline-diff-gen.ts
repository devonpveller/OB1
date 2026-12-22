// Generators for the inline diff's tests (rwr-review-inline-diff): seeded, so a failure names its seed and replays. No package: a small PRNG.
// A change is made the way the server makes it: a base text, a proposed text, and the SERVER's own splitter (workbench/src/documents/changes_hunks.ts)
// cuts it into parts, so the parts here have the shapes the server really produces (line hunks with their terminators, three lines of context).
import { splitHunks, applyAll } from "./support/changes_hunks";
import type { PartIn } from "../src/screens/review/inline-diff";

export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(a: readonly T[]): T => a[Math.floor(next() * a.length)],
    chance: (p: number) => next() < p,
  };
}
export type Rng = ReturnType<typeof rng>;

const WORDS = ["power", "cooling", "the", "board", "draws", "about", "165", "W", "more", "than", "under", "all-core", "load", "reviews", "agree", "don't", "x299", "10980XE", "Cascade", "Lake-X", "naïve", "café", "日本語", "🙂", "e.g.", "A.", "[3]", "[4]", "[@ref:0a1b2c3d-0000-4000-8000-000000000001]", "[@ref:0a1b2c3d-0000-4000-8000-000000000002]", "[[wiki|alias]]", "{{ref:0a1b2c3d-0000-4000-8000-000000000003}}", "{{/ref}}", "<b>bold</b>", "&amp;", "<script>x</script>", "á"];
const SPACES = [" ", " ", " ", "  ", " ", "\t", " ​", "​", "‍", "﻿", " ", "　", "‮", "­", "️"];
const END = [".", ".", "!", "?", "…", ". ", "", "。"];

export function sentence(r: Rng): string {
  const n = 1 + r.int(8);
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(r.pick(WORDS));
  let t = out.join(" ");
  if (r.chance(0.15)) t = t.replace(" ", r.pick(SPACES));
  return t + r.pick(END);
}
export function line(r: Rng): string {
  const x = r.next();
  if (x < 0.5) { const n = 1 + r.int(4); return Array.from({ length: n }, () => sentence(r)).join(r.chance(0.2) ? "  " : " "); }
  if (x < 0.6) return "#".repeat(1 + r.int(3)) + " " + sentence(r).replace(/[.!?…]+$/, "");
  if (x < 0.7) return r.pick(["- ", "* ", "1. ", "2) ", "  - "]) + sentence(r);
  if (x < 0.78) return "| " + sentence(r).replace(/[|]/g, "") + " | " + sentence(r).replace(/[|]/g, "") + " |";
  if (x < 0.84) return "> " + sentence(r);
  if (x < 0.9) return r.pick(["```", "```ts", "~~~", "    indented code"]);
  if (x < 0.94) return "";
  if (x < 0.97) return r.pick(SPACES) + sentence(r);
  return sentence(r) + r.pick(SPACES);
}
// multi-line shapes the tester's generator found (attempt 1): setext headings, fences of both kinds with the other kind inside, HTML comments holding a heading,
// tables without outer pipes, nested lists, wrapped paragraphs, quotes, rules, indented code
export function shape(r: Rng): string[] {
  switch (r.int(12)) {
    case 0: return ["Setext " + sentence(r).replace(/[.!?]+$/, ""), r.pick(["=====", "-----"])];
    case 1: return ["```py", "# comment", "x = a[1] + a[2]", "```"];
    case 2: return ["~~~~", "```", "## inside", "~~~", "~~~~"];
    case 3: return ["<!--", "## in a comment", "-->"];
    case 4: return ["a | b", "--- | ---", "1 | 2"];
    case 5: return ["- " + sentence(r), "    - " + sentence(r), "  continued " + sentence(r)];
    case 6: return [sentence(r), sentence(r), sentence(r)];   // one wrapped paragraph
    case 7: return ["> " + sentence(r), "> > " + sentence(r)];
    case 8: return ["---"];
    case 9: return ["    indented code", "    more"];
    case 10: return ["1. " + sentence(r), "2) " + sentence(r)];
    default: return ["[1]: http://x.y", "[2](http://x.y) and `a[1]` and [3]."];
  }
}
export function doc(r: Rng, lines = 4 + r.int(40)): string {
  const out: string[] = [];
  if (r.chance(0.3)) out.push("---", `title: ${JSON.stringify(sentence(r))}`, "---");
  for (let i = 0; i < lines; i++) { if (r.chance(0.3)) out.push("", ...shape(r), ""); else out.push(line(r)); }
  const eol = r.chance(0.1) ? "\r\n" : "\n";
  return out.join(eol) + (r.chance(0.9) ? eol : "");
}
// edit a text: change, add, remove, move whitespace, add or take out a cite or an invisible character
export function edit(r: Rng, t: string): string {
  const ls = t.split("\n");
  const n = 1 + r.int(5);
  for (let k = 0; k < n; k++) {
    const i = r.int(ls.length);
    const x = r.next();
    if (x < 0.2) ls[i] = line(r);
    else if (x < 0.3) ls.splice(i, 0, line(r), ...(r.chance(0.5) ? [""] : []));
    else if (x < 0.4) ls.splice(i, 1 + r.int(2));
    else if (x < 0.5) ls[i] = ls[i] + " " + sentence(r);
    else if (x < 0.6) ls[i] = ls[i].replace(/ /, r.pick(SPACES));
    else if (x < 0.7) ls[i] = ls[i] + r.pick(SPACES);
    else if (x < 0.8) ls[i] = ls[i].replace(/\[@ref:[^\]]+\]|\[\d+\]/, "") || line(r);
    else if (x < 0.9) ls[i] = ls[i].replace(/\. /, ".  ");
    else ls[i] = ls[i].replace(/[A-Za-z]/, (c) => c + r.pick(SPACES.filter((s) => /[​-‍﻿­️‮]/.test(s)) as string[]));
    if (ls.length === 0) ls.push("");
  }
  return ls.join("\n");
}

// the parts of a change from `base` to `proposed`, in the server's response shape (changes.ts fullChange: line = base_start + 1, text = lines joined)
export function partsOf(base: string, proposed: string): PartIn[] {
  const hunks = splitHunks(base, proposed);
  if (applyAll(base, hunks) !== proposed) throw new Error("the splitter's own guarantee failed");
  return hunks.map((h) => ({ index: h.idx, line: h.start + 1, oldText: h.old.join(""), newText: h.neu.join(""), before: h.before.join(""), after: h.after.join("") }));
}

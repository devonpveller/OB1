// rwr-review-inline-diff, round 4: the labels of a part are an ALLOW-LIST (src/screens/review/inline-labels.ts, the contract is its header and the findings
// file). A specific "what" is given only when the whole part is exactly ONE of: one plain top-level paragraph reworded; one whole block added or removed
// (a top-level paragraph, a heading, a single-paragraph top-level list item); one whole sentence added or removed inside one paragraph; one cite added or
// removed (alone, or with a reword of that paragraph); spacing only, line breaks only, or hidden characters only. Anything else says "changes the text".
// New shapes land in the fallback until they are added to the contract.
//   - THE TABLE: shapes of change, each run through the SERVER's splitter (test/support/changes_hunks.ts), with and without the document's text;
//   - THE PROPERTY: over the generators (including every shape the testers found), every specific label is in the list, and its claim is CONFIRMED
//     independently of the code under test (from the part's two texts and its context, by a second, simple, line-based method); what cannot be
//     confirmed must be the fallback;
//   - THE COST: the document is parsed once per change, each part parses a small window; a count of parses, not only a timing.
import { describe, it, expect } from "vitest";
import { describePart, baseOf, knownOf, type PartIn, type PartView } from "../src/screens/review/inline-diff";
import { parseLog, spacingWhat, prepareDoc, labelsOf } from "../src/screens/review/inline-labels";
import { rng, doc, edit, partsOf } from "./inline-diff-gen";

const FENCE = "```";
const DOC = [
  "---", 'title: "T"', "---",
  "# Power", "",
  "First para.", "",
  "## Cooling", "",
  "Second para [3].", "",
  "Third para", "wrapped over two lines.", "",
  "- one", "- two", "",
  "| a | b |", "|---|---|", "| 1 | 2 |", "",
  FENCE, "# not a heading", "x = a[1]", FENCE, "",
  "Setext", "------", "",
  "After setext.", "",
  "<!--", "## hidden heading", "-->", "",
  "Tail para.", "",
].join("\n");

const FB = "changes the text";
type Row = { name: string; from: string; to: string; what: string; where: string; whatNoText?: string; pre?: [string, string] };
// where: "§ section · position"; what: one phrase of the contract. `whatNoText` only when the text-free label is not the fallback
const S = "§";
const ROWS: Row[] = [
  // ── in the contract ──
  { name: "1 a plain top-level paragraph reworded", from: "First para.", to: "First para, reworded.", what: "rewords", where: `${S} Power · ¶1` },
  { name: "1 a line added inside a hard-wrapped paragraph is a reword, not a paragraph added", from: "Third para\nwrapped", to: "Third para\nand more\nwrapped", what: "rewords", where: `${S} Cooling · ¶2` },
  { name: "1 a line removed from one", from: "Third para\nwrapped over two lines.", to: "Third para.", what: "rewords", where: `${S} Cooling · ¶2` },
  { name: "1 a link [2](url) is not a cite", from: "Third para\n", to: "Third [2](http://x.y) para\n", what: "rewords", where: `${S} Cooling · ¶2` },
  { name: "1 a [1] inside inline code is not a cite", from: "Third para\n", to: "Third `a[1]` para\n", what: "rewords", where: `${S} Cooling · ¶2` },
  { name: "1 an escaped bracket is not a cite", from: "First para.", to: "First para \\[3].", what: "rewords", where: `${S} Power · ¶1` },
  { name: "1 'e.g.' does not end a sentence", from: "First para.", to: "First para, e.g. this one.", what: "rewords", where: `${S} Power · ¶1` },
  { name: "1 'U.S.' is an abbreviation, not a sentence end", pre: ["First para.", "Sold in the U.S."], from: "Sold in the U.S.", to: "Sold in the U.S. Army stores.", what: "rewords", where: `${S} Power · ¶1` },
  { name: "1 a paragraph after a setext heading names that heading", from: "After setext.", to: "After setext, new.", what: "rewords", where: `${S} Setext · ¶1` },
  { name: "1 a heading inside an HTML comment is not the section", from: "Tail para.", to: "Tail para, new.", what: "rewords", where: `${S} Setext · ¶2 · end of the document` },
  { name: "1 a heading inside a quote is not the section", pre: ["First para.", "> ## Quoted\n\nFirst para."], from: "First para.", to: "First para, new.", what: "rewords", where: `${S} Power · ¶1` },
  { name: "1 list paragraphs do not shift the paragraph number", pre: ["After setext.", "- a list item\n\nAfter setext."], from: "After setext.", to: "After setext, new.", what: "rewords", where: `${S} Setext \u00B7 \u00B61` },
  { name: "3 an abbreviation ends no sentence (etc.)", pre: ["First para.", "We sold apples etc."], from: "We sold apples etc.", to: "We sold apples etc. Then we left.", what: "rewords", where: `${S} Power \u00B7 \u00B61` },
  { name: "3 a lower-case start is no new sentence", from: "First para.", to: "First para. and then more.", what: "rewords", where: `${S} Power \u00B7 \u00B61` },
  { name: "1 a section named by a heading of several lines is not named (nothing independent confirms where it ends)", pre: ["## Cooling", "Cooling\nand more\n-------"], from: "Second para [3].", to: "Second para [3], new.", what: "rewords", where: "near line 12" },
  { name: "1 a bare carriage return in the new text is in doubt", from: "First para.", to: "First para.\rand more.", what: FB, where: "near line 6" },
  { name: "2 a paragraph added", from: "Tail para.\n", to: "Tail para.\n\nNew tail.\n", what: "adds a paragraph", where: `${S} Setext · new ¶ · end of the document` },
  { name: "2 a paragraph removed (a cite in it is not listed)", from: "Second para [3].\n\n", to: "", what: "removes a paragraph", where: `${S} Cooling · ¶1` },
  { name: "2 a heading added", from: "Tail para.\n", to: "Tail para.\n\n## Coda\n", what: "adds a heading", where: `${S} Setext · heading · end of the document` },
  { name: "2 a single-paragraph top-level list item added", from: "- two\n", to: "- two\n- three\n", what: "adds a list item", where: `${S} Cooling · list` },
  { name: "3 a sentence added after a sentence", from: "First para.", to: "First para. A second sentence here.", what: "adds a sentence", where: `${S} Power · ¶1` },
  { name: "3 a sentence added to a wrapped paragraph", from: "Third para\nwrapped over two lines.", to: "Third para\nwrapped over two lines. Another bit.", what: "adds a sentence", where: `${S} Cooling · ¶2` },
  { name: "3 a sentence removed", pre: ["First para.", "First para. Gone soon."], from: "First para. Gone soon.", to: "First para.", what: "removes a sentence", where: `${S} Power · ¶1` },
  { name: "4 a cite added", from: "Second para [3].", to: "Second para [3][4].", what: "adds a cite", where: `${S} Cooling · ¶1` },
  { name: "4 a cite taken out", from: "Second para [3].", to: "Second para.", what: "removes a cite", where: `${S} Cooling · ¶1` },
  { name: "4 a reword together with one cite added", from: "Second para [3].", to: "Another paragraph entirely [3][4].", what: "rewords, adds a cite", where: `${S} Cooling · ¶1` },
  { name: "5 spacing only", from: "First para.", to: "First  para.", what: "changes spacing only", where: `${S} Power · ¶1`, whatNoText: "changes spacing only" },
  { name: "5 line breaks only (two blank lines added)", from: "First para.\n", to: "First para.\n\n\n", what: "changes line breaks only", where: `${S} Power`, whatNoText: "changes line breaks only" },
  { name: "5 a hidden character", from: "First para.", to: "First​ para.", what: "changes hidden characters", where: `${S} Power · ¶1`, whatNoText: "changes hidden characters" },
  { name: "5 a code line's indentation is spacing", from: "x = a[1]\n", to: "  x = a[1]\n", what: "changes spacing only", where: `${S} Cooling · code block`, whatNoText: "changes spacing only" },
  { name: "5 spaces doubled either side of an unchanged no-break space are spacing", pre: ["First para.", "First para."], from: "First para.", to: "First     para.", what: "changes spacing only", where: `${S} Power · ¶1`, whatNoText: "changes spacing only" },
  // ── not in the contract: the fallback ──
  { name: "a heading and a paragraph added together (more than one block)", from: "Second para [3].\n", to: "Second para [3].\n\n## Heat\n\nIt runs hot.\n", what: FB, where: `${S} Cooling` },
  { name: "a list item and a paragraph added together", from: "- two\n", to: "- two\n- three\n\nThat is all.\n", what: FB, where: `${S} Cooling` },
  { name: "a re-wrapped paragraph (line breaks and spaces: two kinds)", from: "Third para\nwrapped over two lines.", to: "Third para wrapped\nover two lines.", what: FB, where: `${S} Cooling · ¶2` },
  { name: "a space replaced by a no-break space (spacing and hidden: two kinds)", from: "First para.", to: "First para.", what: FB, where: `${S} Power · ¶1` },
  { name: "code that has a [1] and a [2]", from: "x = a[1]\n", to: "x = a[1] + a[2]\n", what: FB, where: `${S} Cooling · code block` },
  { name: "a cite taken out and another put in", from: "Second para [3].", to: "Second para [4].", what: FB, where: `${S} Cooling · ¶1` },
  { name: "two cites added", from: "Second para [3].", to: "Second para [3][4][5].", what: FB, where: `${S} Cooling · ¶1` },
  { name: "a nested list item", from: "- two\n", to: "- two\n    - child\n", what: FB, where: `${S} Cooling · list` },
  { name: "a list item reworded", from: "- two", to: "- the second", what: FB, where: `${S} Cooling · list` },
  { name: "a task item", pre: ["- two", "- [ ] two"], from: "- [ ] two", to: "- [x] two", what: FB, where: `${S} Cooling` },
  { name: "a table cell", from: "| 1 | 2 |", to: "| 1 | 3 |", what: FB, where: `${S} Cooling · table` },
  { name: "a heading edited", from: "## Cooling\n", to: "## Cooling down\n", what: FB, where: `${S} Power · heading` },
  { name: "the front matter", from: 'title: "T"', to: 'title: "T2"', what: FB, where: "Front matter" },
  { name: "a quoted paragraph added", from: "First para.\n", to: "First para.\n\n> quoted words\n", what: FB, where: `${S} Power · quote` },
  { name: "a horizontal rule", from: "First para.\n", to: "First para.\n\n---\n", what: FB, where: `${S} Power` },
  { name: "text inside an HTML comment", from: "## hidden heading", to: "## hidden heading two", what: FB, where: `${S} Setext` },
  { name: "an unclosed fence swallows what follows", from: "First para.\n", to: "First para.\n\n```\n", what: FB, where: "near line 8" },
  { name: "a paragraph cut in two by a heading", from: "Third para\nwrapped over two lines.", to: "Third para\n\n## New\n\nwrapped over two lines.", what: FB, where: `${S} Cooling` },
  { name: "two paragraphs reworded in one part", from: "Second para [3].\n\nThird para", to: "Second para [3], new.\n\nThird para, new.", what: FB, where: `${S} Cooling` },
  { name: "two sentences added (the paragraph is reworded; no sentence is claimed)", from: "First para.", to: "First para. One more here. And another here.", what: "rewords", where: `${S} Power · ¶1` },
  { name: "a footnote reference in the paragraph", from: "First para.", to: "First para.[^1]", what: FB, where: `${S} Power · ¶1` },
  { name: "a link definition added", from: "Tail para.\n", to: "Tail para.\n\n[1]: http://x.y\n", what: FB, where: `${S} Setext · end of the document` },
];

function run(base: string, proposed: string, withText: boolean): PartView[] {
  const parts = partsOf(base, proposed);
  const lines = withText ? baseOf(parts, base) : null;
  if (withText) expect(lines, "the document must agree with its own parts").not.toBeNull();
  const k = knownOf(parts, lines);
  return parts.map((p) => describePart(p, k));
}

describe("the table of change shapes: what and where, with and without the document's text", () => {
  for (const r of ROWS) {
    it(r.name, () => {
      const base = r.pre ? DOC.replace(r.pre[0], r.pre[1]) : DOC;
      expect(base.includes(r.from), "the row's `from` must be in the document").toBe(true);
      const proposed = base.replace(r.from, r.to);
      const withText = run(base, proposed, true);
      expect(withText, "one part").toHaveLength(1);
      expect(withText[0].what, "what, with the text").toBe(r.what);
      expect(withText[0].where, "where, with the text").toBe(r.where);
      const without = run(base, proposed, false);
      expect(without[0].what, "what, without the text").toBe(r.whatNoText ?? FB);
      expect(without[0].where, "where, without the text").toMatch(/^near line \d+( · (start|end) of the document)?$/);
    });
  }
});

describe("without the document's text only what is certain is said", () => {
  const un = (line: number, o: string, n: string, before: string, after = "p\nq\nr\n") => describePart({ index: 0, line, oldText: o, newText: n, before, after }, knownOf([], null));
  it("prose after a code block, a '# comment' in the context, a heading in the context: nothing is claimed", () => {
    expect(un(7, "Text one.\n", "Text two.\n", "npm i\n```\n\n")).toMatchObject({ what: FB, where: "near line 7" });
    expect(un(9, "npm i\n", "npm ci\n", "```sh\n# install deps\n")).toMatchObject({ what: FB, where: "near line 9" });
    expect(un(8, "Body.\n", "Body, new.\n", "## Real?\n\n")).toMatchObject({ where: "near line 8" });
  });
  it("what is certain in any context is still said", () => {
    expect(un(5, "a b\n", "a  b\n", "x\ny\nz\n").what).toBe("changes spacing only");
    expect(un(5, "a\n", "a\n\n", "x\ny\nz\n").what).toBe("changes line breaks only");
    expect(un(5, "ab\n", "a​b\n", "x\ny\nz\n").what).toBe("changes hidden characters");
    expect(spacingWhat("a", "a")).toBeNull();
    expect(spacingWhat("a b", "a​  b")).toBe(FB);
  });
  it("the document's start and end are certain from an empty context", () => {
    expect(un(1, "a\n", "b\n", "", "c\nd\ne\n").where).toBe("near line 1 · start of the document");
    expect(un(9, "a\n", "b\n", "x\ny\nz\n", "").where).toBe("near line 9 · end of the document");
  });
});

// ───────────────────────── the property: every specific label is in the list and CONFIRMED independently ─────────────────────────
const SPECIFIC = new Set(["rewords", "adds a paragraph", "removes a paragraph", "adds a heading", "removes a heading", "adds a list item", "removes a list item",
  "adds a sentence", "removes a sentence", "adds a cite", "removes a cite", "rewords, adds a cite", "rewords, removes a cite",
  "changes spacing only", "changes line breaks only", "changes hidden characters"]);
const nl = (t: string) => t.split("\n").map((l) => l.replace(/\r$/, ""));
const MARK = /^( {0,3}(#{1,6}(\s|$)|>|[-*+](\s|$)|\d{1,9}[.)](\s|$)|\||`{3}|~{3}|<)|\t| {4})/;
const prose = (l: string) => l.trim() !== "" && !MARK.test(l) && !/^[ \t]*(=+|-{2,}|\*{3,}|_{3,})[ \t]*$/.test(l) && !/\[\^/.test(l) && !/^\[[ xX]\]/.test(l) && !/^ *\[[^\]]+\]:/.test(l);
const collapse = (t: string) => t.replace(/\s+/g, " ").trim();
const citeRe = /\[@ref:[0-9a-fA-F-]{36}\]|\{\{ref:[0-9a-fA-F-]{36}\}\}|\[\d{1,4}\]/g;
const citesIn = (t: string) => { const noCode = t.replace(/`[^`]*`/g, ""); return (noCode.match(citeRe) ?? []).filter((c) => { const at = noCode.indexOf(c); return at < 0 || noCode[at - 1] !== "\\"; }).length; };
const hasEscapedBracket = (t: string) => /\\\[/.test(t);
const hasLinkLike = (t: string) => /\]\(|\]:|\]\[/.test(t.replace(/\]\[\d{1,4}\]/g, ""));
const sentenceEnd = (t: string) => { const x = t.replace(citeRe, "").trimEnd().replace(/["'”’)\]]+$/, ""); const m = /(\S+)[.!?]$/.exec(x); if (!m) return false; const w = m[1]; return w.length >= 2 && !/\./.test(w) && !/^\d+$/.test(w) && !/^(e\.g|i\.e|etc|vs|cf|dr|mr|mrs|ms|prof|fig|no|st|inc|ltd|jr|sr)$/i.test(w); };
// The independent check. It never calls the code under test and does not parse Markdown: it reads LINES, with the whole base text, and agrees only with what a
// plain reader can confirm. `base` is the document's lines (no terminators); the part is applied to it by hand.
const lines0 = (t: string) => (t === "" ? [] : nl(t.endsWith("\n") ? t.slice(0, -1) : t));
const blankL = (l: string) => l.trim() === "";
const apply = (base: string[], p: PartIn) => [...base.slice(0, p.line - 1), ...lines0(p.newText), ...base.slice(p.line - 1 + lines0(p.oldText).length)];
// the maximal run of non-blank lines that overlaps or touches [lo, hi) of seq (the part's own lines; empty = a point)
function runAround(seq: string[], lo: number, hi: number): string[] {
  let a = lo;
  let b = hi;
  while (a > 0 && !blankL(seq[a - 1])) a--;
  while (b < seq.length && !blankL(seq[b])) b++;
  // blank lines inside the part's own lines do not belong to a run: trim them from the ends of the own region first
  return seq.slice(a, b).filter(() => true);
}
const ownRegion = (seq: string[], lo: number, hi: number) => { let a = lo; let b = hi; while (a < b && blankL(seq[a])) a++; while (b > a && blankL(seq[b - 1])) b--; return [a, b] as const; };
const hasInnerBlank = (seq: string[], a: number, b: number) => seq.slice(a, b).some(blankL);

// the front matter is not text of the document body: its lines count as blank
const blankFm = (ls: string[]) => { if (ls[0]?.trim() !== "---") return ls; const e = ls.findIndex((l, i) => i > 0 && l.trim() === "---"); return e < 0 ? ls : ls.map((l, i) => (i <= e ? "" : l)); };
function confirm(what: string, p: PartIn, base: string[]): boolean {
  if (what === "changes spacing only" || what === "changes line breaks only" || what === "changes hidden characters") {
    const cnt = (t: string) => { const m = new Map<string, number>(); for (const c of Array.from(t)) m.set(c, (m.get(c) ?? 0) + 1); return m; };
    const a = cnt(p.oldText);
    const b = cnt(p.newText);
    const kinds = new Set<string>();
    for (const k of new Set([...a.keys(), ...b.keys()])) if ((a.get(k) ?? 0) !== (b.get(k) ?? 0)) kinds.add(k === " " || k === "\t" ? "sp" : k === "\n" || k === "\r" ? "br" : /[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}︀-️͏᠋-᠍ᅟᅠㅤﾠ⠀]/u.test(k) ? "hid" : "other");
    const stripAll = (t: string) => t.replace(/[\s\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}︀-️͏᠋-᠍ᅟᅠㅤﾠ⠀]/gu, "");
    if (stripAll(p.oldText) !== stripAll(p.newText) || p.oldText === p.newText) return false;
    if (kinds.has("other") || kinds.size > 1) return false;
    const want = what === "changes spacing only" ? "sp" : what === "changes line breaks only" ? "br" : "hid";
    return kinds.size === 0 || kinds.has(want);
  }
  const oldN = lines0(p.oldText).length;
  const newSeq = apply(base, p);
  const newN = lines0(p.newText).length;
  const s = p.line - 1;
  const [oa, ob] = ownRegion(base, s, s + oldN);
  const [na, nb] = ownRegion(newSeq, s, s + newN);
  if (hasInnerBlank(base, oa, ob) || hasInnerBlank(newSeq, na, nb)) { /* two paragraphs in one part are not one of the contract's shapes */ if (!/a (paragraph|heading|list item)$/.test(what)) return false; }
  if (/(rewords|cite|sentence)/.test(what)) {
    const oldRun = runAround(base, oa, ob);
    const newRun = runAround(newSeq, na, nb);
    if (!oldRun.length || !newRun.length) return false;
    if (![...oldRun, ...newRun].every(prose)) return false;
    // exactly one paragraph on each side: the part's own non-blank lines lie in ONE run
    if (hasInnerBlank(base, oa, ob) || hasInnerBlank(newSeq, na, nb)) return false;
    const ot = collapse(oldRun.join(" "));
    const nt = collapse(newRun.join(" "));
    const raw = [...oldRun, ...newRun].join("\n");
    if (/cite/.test(what) && (hasEscapedBracket(raw) || hasLinkLike(raw) || /`/.test(raw))) return false;
    const oc = citesIn(oldRun.join("\n"));
    const nc = citesIn(newRun.join("\n"));
    const noCite = (t: string) => collapse(t.replace(citeRe, "")).replace(/ ([.,;:!?])/g, "$1");
    if (what === "rewords") return oc === nc && ot !== nt;
    if (what === "adds a cite") return nc === oc + 1 && noCite(ot) === noCite(nt);
    if (what === "removes a cite") return oc === nc + 1 && noCite(ot) === noCite(nt);
    if (what === "rewords, adds a cite") return nc === oc + 1 && noCite(ot) !== noCite(nt);
    if (what === "rewords, removes a cite") return oc === nc + 1 && noCite(ot) !== noCite(nt);
    const [big, small] = what === "adds a sentence" ? [nt, ot] : [ot, nt];
    if (oc !== nc) return false;
    const rest = big.startsWith(small + " ") ? big.slice(small.length + 1) : big.endsWith(" " + small) ? big.slice(0, big.length - small.length - 1) : null;
    if (rest === null) return false;
    const lead = big.startsWith(small + " ") ? rest : small;
    return sentenceEnd(rest) && sentenceEnd(small) && /^["'“‘(\[]*\p{Lu}/u.test(lead) && !/[.!?…]["'”’)\]]*\s/.test(rest);
  }
  // whole blocks: one run of lines with a blank line (or the edge) on each side
  const add = what.startsWith("adds");
  const seq = add ? newSeq : base;
  const [a, b] = add ? [na, nb] : [oa, ob];
  const other = add ? base.slice(s, s + oldN) : newSeq.slice(s, s + newN);
  if (other.some((l) => !blankL(l))) return false;
  if (a === b || hasInnerBlank(seq, a, b)) return false;
  const run = seq.slice(a, b);
  const prev = seq[a - 1];
  const next = seq[b];
  const listAdj = (l: string | undefined) => l === undefined || blankL(l) || (what.endsWith("a list item") && /^([-*+]|\d{1,9}[.)])\s/.test(l));
  if (!listAdj(prev) || !listAdj(next)) return false;
  if (what.endsWith("a paragraph")) return run.every(prose);
  if (what.endsWith("a heading")) return (run.length === 1 && /^ {0,3}#{1,6}\s+\S/.test(run[0])) || (run.length === 2 && prose(run[0]) && /^ {0,3}(=+|-+)\s*$/.test(run[1]));
  if (what.endsWith("a list item")) return run.length === 1 && /^([-*+]|\d{1,9}[.)])\s+\S/.test(run[0]) && !/^([-*+]|\d{1,9}[.)])\s+\[[ xX]\]/.test(run[0]);
  return false;
}

// where: a section is named only from a top-level heading line, outside code, comments, quotes and lists (a second, line-based reading of the base text)
function sectionOk(where: string, base: string, p: PartIn): boolean {
  const m = /^§ (.*?)(?: · .*)?$/.exec(where);
  if (!m) return true;
  const name = m[1].replace(/…$/, "");
  const ls = nl(base);
  let fence: { ch: string; n: number } | null = null;
  let comment = false;
  let fm = ls[0]?.trim() === "---" ? ls.findIndex((l, i) => i > 0 && l.trim() === "---") : -1;
  const found: string[] = [];
  for (let i = 0; i < Math.min(p.line - 1, ls.length); i++) {
    const l = ls[i];
    if (i <= fm) continue;
    const fm_ = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(l);
    if (fm_) {
      if (!fence) fence = { ch: fm_[1][0], n: fm_[1].length };
      else if (fm_[1][0] === fence.ch && fm_[1].length >= fence.n && fm_[2].trim() === "") fence = null;
      continue;
    }
    if (fence) continue;
    if (comment) { if (/-->/.test(l)) comment = false; continue; }
    if (/^ {0,3}<!--/.test(l) && !/-->/.test(l)) { comment = true; continue; }
    const atx = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(l);
    if (atx) found.push(atx[1]);
    else if (i + 1 < Math.min(p.line - 1, ls.length) && prose(l) && /^ {0,3}(=+|-+)\s*$/.test(ls[i + 1]) && !/^\s/.test(l)) found.push(l.trim());
  }
  return found.length > 0 && found[found.length - 1].startsWith(name.slice(0, 60));
}

describe("what is said is never more than what is true (property, an independent check)", () => {
  const N = 900;
  it(`${N} generated changes: with the text every specific label is in the list and confirmed; without it only the plain labels`, () => {
    let parts = 0;
    let specific = 0;
    const counts = new Map<string, number>();
    for (let seed = 1; seed <= N; seed++) {
      const r = rng(seed * 104729);
      const base = doc(r);
      const proposed = edit(r, base);
      if (proposed === base) continue;
      const ps = partsOf(base, proposed);
      const lines = baseOf(ps, base);
      for (const known of [knownOf(ps, lines), knownOf(ps, null)]) {
        for (const p of ps) {
          const v = describePart(p, known);
          parts++;
          const where = `seed ${seed} part ${p.index}: ${JSON.stringify({ what: v.what, where: v.where, old: p.oldText, neu: p.newText, before: p.before, after: p.after })}`;
          if (v.what !== FB) { expect(SPECIFIC.has(v.what), "in the list: " + where).toBe(true); specific++; counts.set(v.what, (counts.get(v.what) ?? 0) + 1); }
          if (!known.lines) {
            expect(["changes spacing only", "changes line breaks only", "changes hidden characters", FB], where).toContain(v.what);
            expect(v.where, where).toMatch(/^near line \d+( · (start|end) of the document)?$/);
            if (v.what !== FB) expect(confirm(v.what, p, blankFm(nl(base))), "confirmed (no text): " + where).toBe(true);
            continue;
          }
          if (v.what !== FB) expect(confirm(v.what, p, blankFm(nl(base))), "confirmed: " + where).toBe(true);
          expect(sectionOk(v.where, base, p), "section: " + where).toBe(true);
          expect(v.where, where).not.toMatch(/undefined|NaN/);
        }
      }
    }
    expect(parts).toBeGreaterThan(1500);
    expect(specific, "the generators reach the specific labels").toBeGreaterThan(150);
    expect(counts.size, "and several different ones: " + JSON.stringify([...counts])).toBeGreaterThanOrEqual(6);
  });
});

// ───────────────────────── the cost ─────────────────────────
describe("the document is parsed ONCE per change; each part parses a small window (a count of parses, not only a timing)", () => {
  const big = () => { const ls: string[] = ["# Doc", ""]; for (let i = 0; i < 700; i++) ls.push(`Paragraph ${i} is a sentence that is long enough to matter, and so on and on.`, ""); return ls.join("\n"); };
  it("60 parts on a 100 KB document: one whole-document parse, then windows far smaller than the document", () => {
    const base = big();
    expect(base.length).toBeGreaterThan(50_000);
    let proposed = base;
    for (let i = 0; i < 60; i++) proposed = proposed.replace(`Paragraph ${i * 10} is`, `Paragraph ${i * 10} was`);
    const ps = partsOf(base, proposed);
    expect(ps).toHaveLength(60);
    const known = knownOf(ps, baseOf(ps, base));
    parseLog.length = 0;
    const t0 = performance.now();
    const views = ps.map((p) => describePart(p, known));
    const ms = performance.now() - t0;
    const whole = parseLog.filter((n) => n > base.length * 0.8);
    expect(whole, "whole-document parses").toHaveLength(1);
    expect(Math.max(...parseLog.filter((n) => n <= base.length * 0.8)), "the largest window").toBeLessThan(base.length * 0.05);
    expect(parseLog.length, "parses in all").toBeLessThanOrEqual(1 + 2 * 60);
    expect(views.every((v) => v.what === "rewords")).toBe(true);
    expect(ms, "all 60 parts (a generous bound: the counts above are the test)").toBeLessThan(2500);
  });
  it("a second ask for the same change and text costs no parse at all (labels are computed once)", () => {
    const base = big();
    const proposed = base.replace("Paragraph 5 is", "Paragraph 5 was");
    const ps = partsOf(base, proposed);
    const known = knownOf(ps, baseOf(ps, base));
    describePart(ps[0], known);
    const n = parseLog.length;
    describePart(ps[0], known);
    expect(parseLog.length - n, "the whole document is not parsed again; only the part's two small windows").toBeLessThanOrEqual(2);
  });
});

describe("the whole-document parse can be done in slices (the page paints between them) and gives the same labels", () => {
  it("prepareDoc yields to the event loop, parses once, and labelsOf then reads the prepared document", async () => {
    const ls: string[] = ["# Doc", ""];
    for (let i = 0; i < 900; i++) ls.push(`Paragraph ${i} is a sentence that is long enough to matter, and so on and on.`, "");
    const base = ls.join("\n");
    const proposed = base.replace("Paragraph 450 is", "Paragraph 450 was");
    const ps = partsOf(base, proposed);
    const sync = labelsOf(ps[0], knownOf(ps, baseOf(ps, base)));
    const k = knownOf(ps, baseOf(ps, base));
    parseLog.length = 0;
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 0);
    await prepareDoc(k, 1);                          // a 1 ms slice: it has to give way many times
    clearInterval(timer);
    expect(ticks, "the event loop ran while the document was parsed").toBeGreaterThan(0);
    expect(parseLog.filter((n) => n > base.length * 0.8), "one whole-document parse").toHaveLength(1);
    const n = parseLog.length;
    const got = labelsOf(ps[0], k);
    expect(got).toEqual(sync);
    expect(parseLog.length - n, "reading the prepared document parses only the part's two windows").toBeLessThanOrEqual(2);
    await prepareDoc(k, 1);                          // already done: nothing again
    expect(parseLog.length - n).toBeLessThanOrEqual(2);
  });
});

// The labels of a part (rwr-review-inline-diff): WHERE it is and WHAT it does. PURE.
//
// THE CONTRACT (an ALLOW-LIST, round 4). A specific "what" is given only when the whole part is exactly ONE of the shapes below, proven from two
// parses of the document (the base text and the base text with this part applied; @lezer/markdown with GFM, already shipped for the editor).
// Anything else says "changes the text". Never a count, never a list of extra effects. A new shape lands in the fallback until it is added HERE.
//   1. one plain top-level paragraph reworded                                   -> "rewords"
//   2. one whole block added or removed: a top-level paragraph, a heading,
//      or a single-paragraph top-level list item                                -> "adds / removes a paragraph | a heading | a list item"
//   3. one whole sentence added or removed inside one top-level paragraph, both
//      neighbours ending in a sentence end that cannot be an abbreviation, an
//      initial or a number, the sentence itself holding no other boundary,
//      no cite changed                                                           -> "adds / removes a sentence"
//   4. one cite added or removed (a real, unescaped `[n]` or `[@ref:id]` in text,
//      not in code or a link), alone, or with a reword of that same paragraph  -> "adds / removes a cite" | "rewords, adds / removes a cite"
//   5. spacing only, line breaks only, or hidden characters only, every changed
//      character of that kind (the text without those characters is unchanged) -> "changes spacing only" | "changes line breaks only" | "changes hidden characters"
// Not in the list, so "changes the text": more than one of anything, mixed kinds, quotes, nested lists, tables, code, HTML, task items, footnotes,
// link definitions, a block that moved the parse of its neighbours (an unclosed fence), or any doubt.
//
// WHERE: a section is named only from a top-level heading (not in a quote or a list, not in code or a comment: the parse says so); a paragraph number
// counts top-level paragraphs only (list and quote paragraphs cannot shift it). Without the document's text the place is "near line N" (+ start / end of the
// document from an empty context, which is certain).
//
// COST: the document is parsed ONCE per change (`docOf`, cached per Known); each part parses only a small window of top-level blocks around itself
// (base and patched). `parseLog` records every parse so a test can count them.
import { parser, GFM } from "@lezer/markdown";
import type { Known, PartIn } from "./inline-diff";

const MD = parser.configure([GFM]);
const TEXT_CAP = 400_000;       // characters of document text above which no parse is made (the plain labels are used)
const LEAF_CELLS = 1_000_000;   // largest leaf table (n * m) that is matched
const CHAR_CELLS = 1_000_000;   // the same, for the characters of a spacing change

export type Labels = { where: string; whereFull: string; what: string };
export const FALLBACK = "changes the text";
// every parse made, as the number of characters parsed (a test counts them: one whole document per change, small windows per part)
export const parseLog: number[] = [];

const bare = (l: string) => l.replace(/\r?\n$/, "");
const toLines = (text: string): string[] => {
  if (text === "") return [];
  const out: string[] = [];
  let from = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", from)) { out.push(text.slice(from, i + 1)); from = i + 1; }
  if (from < text.length) out.push(text.slice(from));
  return out;
};

// ── 5. spacing, line breaks, hidden characters ──
const INVIS_SRC = "\\p{Cc}\\p{Cf}\\p{Zs}\\p{Zl}\\p{Zp}\\uFE00-\\uFE0F\\u034F\\u180B-\\u180D\\u115F\\u1160\\u3164\\uFFA0\\u2800";
const STRIP = new RegExp(`[${INVIS_SRC}]`, "gu");
const strip = (t: string) => t.replace(STRIP, "");

// null: not a change of this kind (the texts differ in more than spaces, line breaks and invisible characters).
// Else the label, or the fallback when the changed characters are of more than one kind.
export function spacingWhat(a: string, b: string): string | null {
  if (a === b || strip(a) !== strip(b)) return null;
  const ca = Array.from(a);
  const cb = Array.from(b);
  const pairs = lcsChars(ca, cb);
  if (!pairs) return FALLBACK;
  const ma = new Set(pairs.map((x) => x[0]));
  const mb = new Set(pairs.map((x) => x[1]));
  const kinds = new Set<string>();
  const kind = (c: string) => (c === " " || c === "\t" ? "spacing" : c === "\n" || c === "\r" ? "breaks" : "hidden");
  ca.forEach((c, i) => { if (!ma.has(i)) kinds.add(kind(c)); });
  cb.forEach((c, i) => { if (!mb.has(i)) kinds.add(kind(c)); });
  if (kinds.size !== 1) return FALLBACK;
  const k = [...kinds][0];
  return k === "spacing" ? "changes spacing only" : k === "breaks" ? "changes line breaks only" : "changes hidden characters";
}

function lcsChars(a: string[], b: string[]): [number, number][] | null {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  if ((am.length + 1) * (bm.length + 1) > CHAR_CELLS) return null;
  const out: [number, number][] = [];
  for (let i = 0; i < pre; i++) out.push([i, i]);
  const n = am.length;
  const m = bm.length;
  const w = m + 1;
  const L = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = am[i] === bm[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (am[i] === bm[j]) { out.push([pre + i, pre + j]); i++; j++; } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) i++; else j++;
  }
  for (let k = suf; k > 0; k--) out.push([a.length - k, b.length - k]);
  return out;
}

// ── cites ──
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const CITE = new RegExp(`\\[@ref:${UUID}\\]|\\{\\{ref:${UUID}\\}\\}|\\[\\d{1,4}\\]`, "g");

// ── leaf blocks ──
type LeafType = "paragraph" | "heading" | "code" | "html" | "table" | "rule" | "ref";
type Leaf = {
  type: LeafType; cont: "none" | "list" | "quote"; depth: number; item: number; itemLeaves: number; line0: number; line1: number;
  text: string; sig: string; heading: string; cites: string[]; closed: boolean; odd: boolean;
};
type Parsed = { leaves: Leaf[]; tops: [number, number][] };
type Doc = { lines: string[]; body: string[]; fm: number; base: Parsed | null };

const LEAVES: Record<string, LeafType> = {
  Paragraph: "paragraph", FencedCode: "code", CodeBlock: "code", HTMLBlock: "html", CommentBlock: "html", ProcessingInstructionBlock: "html",
  Table: "table", HorizontalRule: "rule", LinkReference: "ref",
};
const isHeading = (n: string) => /^(ATXHeading[1-6]|SetextHeading[12])$/.test(n);

function frontEnd(lines: string[]): number {      // the last line (1-based) of the front matter, 0 = none
  if (!/^---[ \t]*$/.test(lines[0] ?? "")) return 0;
  for (let i = 1; i < lines.length; i++) if (/^---[ \t]*$/.test(lines[i])) return i + 1;
  return 0;
}

// Parse lines (their numbers are `offset` + index). The front matter is blanked by the caller.
type NodeRef = Parameters<Parameters<ReturnType<typeof MD.parse>["iterate"]>[0]["enter"]>[0];
// A generator: it yields between slices of work (a few milliseconds of parsing, or one group of top-level blocks to walk) when `sliceMs` is given, so a caller can
// let the page paint between them; run to the end at once (`sliceMs` unset) it is a plain parse.
function* parseSteps(lines: string[], offset: number, sliceMs?: number): Generator<void, Parsed | null> {
  const text = lines.join("\n");
  if (text.length > TEXT_CAP) return null;
  parseLog.push(text.length);
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) { starts.push(at); at += l.length + 1; }
  const lineOf = (pos: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return offset + lo;
  };
  const pp = MD.startParse(text);
  let tree: ReturnType<typeof MD.parse> | null;
  let t0 = performance.now();
  while (!(tree = pp.advance())) { if (sliceMs && performance.now() - t0 > sliceMs) { yield; t0 = performance.now(); } }
  const leaves: Leaf[] = [];
  const tops: [number, number][] = [];
  const stack: { kind: "list" | "quote"; from: number; n: number }[] = [];
  const itemCount = new Map<number, number>();
  const visit: { enter: (n: NodeRef) => boolean | void; leave: (n: NodeRef) => void } = {
    enter(n) {
      if (n.name === "Document") return;
      const isTop = stack.length === 0 && n.node.parent !== null && n.node.parent.name === "Document";
      if (isTop) tops.push([lineOf(n.from), lineOf(Math.max(n.from, n.to - 1))]);
      if (n.name === "ListItem") { stack.push({ kind: "list", from: n.from, n: 0 }); return; }
      if (n.name === "Blockquote") { stack.push({ kind: "quote", from: n.from, n: 0 }); return; }
      const type: LeafType | null = isHeading(n.name) ? "heading" : LEAVES[n.name] ?? null;
      if (!type) return;
      for (const s of stack) s.n++;
      const top = stack[stack.length - 1];
      const raw = text.slice(n.from, n.to);
      const rawLines = raw.split("\n").map((l) => (stack.some((s) => s.kind === "quote") ? l.replace(/^[ \t]*(?:>[ \t]?)+/, "") : l));
      const t = rawLines.join("\n");
      const collapsed = t.replace(/\s+/g, " ").trim();
      let heading = "";
      if (type === "heading") {
        heading = /^ {0,3}#/.test(rawLines[0]) ? rawLines[0].replace(/^ {0,3}#{1,6}[ \t]*/, "").replace(/[ \t]+#+[ \t]*$/, "").replace(/^#+$/, "").replace(/^[ 	]+|[ 	]+$/g, "")
          : rawLines.slice(0, -1).map((x) => x.replace(/^[ 	]+|[ 	]+$/g, "")).join(" ");   // the text exactly as written (only the spaces at the ends of its lines go)
      }
      // cites: only in running text of a paragraph, never in code, a link destination or a link definition, never escaped
      const cites: string[] = [];
      let odd = false;
      if (type === "paragraph") {
        const dead: [number, number][] = [];
        const c = n.node.cursor();
        const walk = (): void => {
          do {
            const nm = c.name;
            if (nm === "InlineCode" || nm === "URL" || nm === "Image" || nm === "HTMLTag" || nm === "Autolink" || nm === "Comment" || nm === "ProcessingInstruction") dead.push([c.from, c.to]);
            else if (nm === "Link" && ((c.node.getChild("LinkLabel") && !/^(\[\d{1,4}\])+$/.test(text.slice(c.from, c.to))) || /^[(:]/.test(text.slice(c.to, c.to + 1)))) dead.push([c.from, c.to]);
            if (c.firstChild()) { walk(); c.parent(); }
          } while (c.nextSibling());
        };
        if (c.firstChild()) walk();
        for (const m of raw.matchAll(CITE)) {
          const a = n.from + (m.index ?? 0);
          const b = a + m[0].length;
          if (dead.some(([x, y]) => a < y && b > x)) continue;
          if (/^[(:]/.test(text.slice(b, b + 1))) continue;
          if (/(?:^|[^\\])(?:\\\\)*\\$/.test(text.slice(Math.max(0, a - 8), a))) continue;   // an odd number of backslashes before it: escaped
          cites.push(m[0].toLowerCase().replace(/^\{\{ref:(.*)\}\}$/, "[@ref:$1]"));
        }
        // footnotes and task markers are outside the contract
        // (and a paragraph with a line that looks like another kind of block - a list marker, a quote, a heading, a table row, an indented or fenced line, HTML - is in doubt)
        odd = /\[\^[^\]\n]+\]/.test(raw) || /^\[[ xX]\](?:\s|$)/.test(raw) || rawLines.some((l) => BLOCKISH.test(l));
      }
      let closed = true;
      if (type === "code" && n.name === "FencedCode") closed = (n.node.getChildren("CodeMark").length >= 2);
      if (type === "html" && /^\s*<!--/.test(t)) closed = /-->\s*$/.test(t);
      leaves.push({
        type, cont: top ? top.kind : "none", depth: stack.length, item: top && top.kind === "list" ? top.from : -1, itemLeaves: 0, line0: lineOf(n.from), line1: lineOf(Math.max(n.from, n.to - 1)),
        text: t, sig: type + "|" + (top ? top.kind : "none") + "|" + (type === "code" || type === "html" ? t : collapsed), heading, cites, closed, odd,
      });
      return false;
    },
    leave(n) {
      if (n.name === "ListItem" || n.name === "Blockquote") { const s = stack.pop(); if (s && s.kind === "list") itemCount.set(s.from, s.n); }
    },
  };
  // walk the top-level blocks in groups (a group never splits a block), yielding between groups
  const kids: [number, number][] = [];
  for (let c = tree.topNode.firstChild; c; c = c.nextSibling) kids.push([c.from, c.to]);
  let gi = 0;
  while (gi < kids.length) {
    const g0 = kids[gi][0];
    let g1 = kids[gi][1];
    gi++;
    while (gi < kids.length && g1 - g0 < 8000) { g1 = kids[gi][1]; gi++; }
    tree.iterate({ from: g0, to: g1, ...visit });
    if (sliceMs && performance.now() - t0 > sliceMs) { yield; t0 = performance.now(); }
  }
  for (const l of leaves) if (l.item >= 0) l.itemLeaves = itemCount.get(l.item) ?? 0;
  return { leaves, tops };
}
function parse(lines: string[], offset: number): Parsed | null {
  const g = parseSteps(lines, offset);
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}

// ── matching ──
function lcs(a: string[], b: string[]): [number, number][] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const out: [number, number][] = [];
  for (let i = 0; i < pre; i++) out.push([i, i]);
  if (am.length && bm.length && (am.length + 1) * (bm.length + 1) <= LEAF_CELLS) {
    const n = am.length;
    const m = bm.length;
    const w = m + 1;
    const L = new Int32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = am[i] === bm[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) { out.push([pre + i, pre + j]); i++; j++; } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) i++; else j++;
    }
  }
  for (let k = suf; k > 0; k--) out.push([a.length - k, b.length - k]);
  return out;
}

// ── 3. a whole sentence ──
const ABBREV = new Set(["e.g", "i.e", "etc", "vs", "cf", "dr", "mr", "mrs", "ms", "prof", "fig", "no", "st", "approx", "inc", "ltd", "jr", "sr", "al", "ca", "est", "vol", "pp", "ch", "sec", "dept"]);
// does the text end in a sentence end that cannot be an abbreviation, an initial or a number? (cites and closing quotes / brackets before the full stop are looked through)
function strictEnd(t: string): boolean {
  const x = t.replace(CITE, "").trimEnd().replace(/["'”’)\]]+$/, "");
  const m = /(\S+)([.!?…])$/.exec(x);
  if (!m) return false;
  const word = m[1].replace(/^["'“‘(\[]+/, "");
  if (m[2] === "." && (ABBREV.has(word.toLowerCase()) || word.includes(".") || word.length < 2 || /^\d+$/.test(word) || !/\p{L}{2}/u.test(word))) return false;
  return word.length >= 1 && !/^\d+$/.test(word);
}
const startsStrict = (t: string) => /^["'“‘(\[]*\p{Lu}/u.test(t);
const noBoundary = (t: string) => !/[.!?…]["'”’)\]]*\s/.test(t.trim());   // no other place a sentence could split: any full stop followed by a space is a doubt

// the one sentence added to (or, with the arguments swapped, removed from) the paragraph o, or null
function wholeSentence(o: string, n: string): boolean {
  const oc = o.replace(/\s+/g, " ").trim();
  const nc = n.replace(/\s+/g, " ").trim();
  if (nc.startsWith(oc + " ")) { const r = nc.slice(oc.length + 1); return strictEnd(oc) && strictEnd(r) && startsStrict(r) && noBoundary(r); }
  if (nc.endsWith(" " + oc)) { const r = nc.slice(0, nc.length - oc.length - 1); return strictEnd(r) && startsStrict(oc) && noBoundary(r); }
  return false;
}

const cut = (t: string, n = 70) => (Array.from(t).length > n ? Array.from(t).slice(0, n - 1).join("") + "…" : t);
// the items of a beyond those of b (as multisets)
const msDiff = (a: string[], b: string[]) => { const left = [...b]; const out: string[] = []; for (const x of a) { const i = left.indexOf(x); if (i >= 0) left.splice(i, 1); else out.push(x); } return out; };

// ── the document, parsed once ──
const docs = new WeakMap<Known, Doc>();
function docShell(lines: string[]): { body: string[]; fm: number; doubt: boolean } {
  const fm = frontEnd(lines);
  // a bare carriage return inside a line is a line break to some readers and not to others: the document is in doubt, no block is claimed
  return { body: lines.map((l, i) => (i < fm ? "" : l)), fm, doubt: lines.some((l) => l.includes("\r")) };
}
function docOf(k: Known): Doc | null {
  if (!k.lines) return null;
  let d = docs.get(k);
  if (!d) {
    const sh = docShell(k.lines);
    d = { lines: k.lines, body: sh.body, fm: sh.fm, base: sh.doubt ? null : parse(sh.body, 0) };
    docs.set(k, d);
  }
  return d;
}
// Parse the document ONCE, in slices of a few milliseconds with the page free to paint between them (a 100 KB document is one parse of over 100 ms in one go).
// Afterwards `labelsOf` finds it ready. Without the text, or already done, it returns at once.
export async function prepareDoc(k: Known, sliceMs = 20): Promise<void> {
  if (!k.lines || docs.has(k)) return;
  const sh = docShell(k.lines);
  if (sh.doubt) { docs.set(k, { lines: k.lines, body: sh.body, fm: sh.fm, base: null }); return; }
  const g = parseSteps(sh.body, 0, sliceMs);
  for (;;) {
    const r = g.next();
    if (r.done) { docs.set(k, { lines: k.lines, body: sh.body, fm: sh.fm, base: r.value }); return; }
    await new Promise<void>((res) => setTimeout(res, 0));
  }
}

// The text of the heading that ENDS on line n (1-based) of the document, when the document's parse says so: an ATX heading of one line, or a setext heading of one line of
// text and its underline (top level, not in code, a comment, a quote or a list); else null. Used for the line shown before a change.
export function headingTextAt(k: Known, n: number): string | null {
  const d = docOf(k);
  if (!d || !d.base) return null;
  // the heading's LAST line is line n: an ATX heading is one line; a setext heading counts only when it is one line of text and its underline
  const l = d.base.leaves.find((x) => x.type === "heading" && x.line1 === n - 1);
  if (!l || l.cont !== "none") return null;
  const atx = /^ {0,3}#/.test(d.lines[l.line0] ?? "");
  return (atx ? l.line0 === l.line1 : l.line1 - l.line0 === 1) ? l.heading : null;
}

// the labels of a part
export function labelsOf(p: PartIn, k: Known): Labels {
  const nearLine = `near line ${p.line}`;
  const edge = p.before === "" ? "start of the document" : p.after === "" ? "end of the document" : "";
  const plainPlace = edge ? `${nearLine} · ${edge}` : nearLine;
  const spacing = spacingWhat(p.oldText, p.newText);
  const plain = (what = spacing ?? FALLBACK): Labels => ({ where: plainPlace, whereFull: plainPlace, what });
  if (p.oldText === p.newText) return plain();
  if (/\r(?!\n)/.test(p.oldText + p.newText)) return plain();   // a bare carriage return: doubt
  const d = docOf(k);
  if (!d || !d.base) return plain();
  const oldLines = toLines(p.oldText).map(bare);
  const newLines = toLines(p.newText).map(bare);
  const s = p.line - 1;
  const withEdge = (w: string) => (edge ? `${w} · ${edge}` : w);
  // a part inside the front matter
  if (d.fm && s < d.fm && s + oldLines.length <= d.fm) { const w = withEdge("Front matter"); return { where: w, whereFull: w, what: spacing ?? FALLBACK }; }
  if (d.fm && s < d.fm) return plain();
  // the window: the top-level blocks the part touches, and one more each side
  const tops = d.base.tops;
  const nT = tops.length;
  let a = tops.findIndex((t) => t[1] >= s - 1);
  if (a < 0) a = nT - 1;
  let b = -1;
  for (let i = 0; i < nT; i++) if (tops[i][0] <= s + oldLines.length) b = i;
  if (b < 0) b = 0;
  const a2 = Math.max(0, a - 1);
  const b2 = Math.min(nT - 1, b + 1);
  const wl0 = nT ? tops[a2][0] : 0;
  const wl1 = nT ? tops[b2][1] : d.lines.length - 1;
  const lines = d.body;
  const baseW = lines.slice(wl0, wl1 + 1);
  const patchedW = [...lines.slice(wl0, s), ...newLines, ...lines.slice(s + oldLines.length, wl1 + 1)];
  const bw = parse(baseW, wl0);
  const pw = parse(patchedW, wl0);
  if (!bw || !pw) return plain();
  // the window must read the way the whole document does (else: doubt)
  const globalIn = d.base.leaves.filter((l) => l.line0 >= wl0 && l.line1 <= wl1).map((l) => l.sig).join("\n");
  if (globalIn !== bw.leaves.map((l) => l.sig).join("\n")) return plain();
  // a block left open (a fence, a comment) that the base did not leave open would run on in the document: a cascade
  if (pw.leaves.filter((l) => !l.closed).length !== bw.leaves.filter((l) => !l.closed).length) return plain();
  const pairs = lcs(bw.leaves.map((l) => l.sig), pw.leaves.map((l) => l.sig));
  const mo = new Set(pairs.map((x) => x[0]));
  const mn = new Set(pairs.map((x) => x[1]));
  const O = bw.leaves.filter((_, i) => !mo.has(i));
  const N = pw.leaves.filter((_, i) => !mn.has(i));
  // where
  const baseLeaves = d.base.leaves;
  const sectionAt = (line0: number): { heading: Leaf | null; paras: number } => {
    let heading: Leaf | null = null;
    let paras = 0;
    for (const l of baseLeaves) {
      if (l.line0 >= line0) break;
      if (l.type === "heading" && l.cont === "none") { heading = l; paras = 0; } else if (l.type === "paragraph" && l.cont === "none") paras++;
    }
    return { heading, paras };
  };
  const place = (line0: number, pos: string): { where: string; whereFull: string } => {
    const { heading } = sectionAt(line0);
    // a heading that spans several lines of text (a setext heading) is not named: nothing independent confirms where it ends
    if (heading && heading.line1 - heading.line0 > 1) return { where: plainPlace, whereFull: plainPlace };
    const mk = (sec: string) => withEdge([sec, pos].filter(Boolean).join(" · "));
    return { where: mk(heading ? `§ ${cut(heading.heading)}` : "Before any heading"), whereFull: mk(heading ? `§ ${heading.heading}` : "Before any heading") };
  };
  const posOf = (l: Leaf, line0: number): string => {
    if (l.cont === "list") return "list";
    if (l.cont === "quote") return "quote";
    if (l.type === "table") return "table";
    if (l.type === "code") return "code block";
    if (l.type === "heading") return "heading";
    if (l.type === "paragraph") return `¶${sectionAt(line0).paras + 1}`;
    return "";
  };
  if (!O.length && !N.length) {
    // the blocks are the same: only spacing, blank lines or hidden characters differ
    const at = oldLines.length === 0 ? null : baseLeaves.find((l) => l.line0 <= s && s <= l.line1) ?? null;
    return { ...place(at ? at.line0 : s, at ? posOf(at, at.line0) : ""), what: spacing ?? FALLBACK };
  }
  // WHAT: the allow-list
  let what = spacing ?? FALLBACK;
  if (spacing === null) {
    what = FALLBACK;
    const top = (l: Leaf) => l.type === "paragraph" && l.cont === "none" && !l.odd;
    // the lines straight above and below a paragraph (in its own text, the document's) are blank, or do not look like another kind of block
    const bounded = (l: Leaf, ls: string[]) => { const up = ls[l.line0 - wl0 - 1]; const down = ls[l.line1 - wl0 + 1]; return (up === undefined || up.trim() === "" || !BLOCKISH.test(up)) && (down === undefined || down.trim() === "" || !BLOCKISH.test(down)); };
    if (O.length === 1 && N.length === 1 && top(O[0]) && top(N[0]) && bounded(O[0], baseW) && bounded(N[0], patchedW)) {
      const co = O[0].cites;
      const cn = N[0].cites;
      const noCites = (t: string) => t.replace(CITE, "").replace(/\s+/g, " ").replace(/ ([.,;:!?])/g, "$1").trim();
      const textSame = noCites(O[0].text) === noCites(N[0].text);
      const plus = msDiff(cn, co);
      const minus = msDiff(co, cn);
      if (plus.length === 0 && minus.length === 0) what = wholeSentence(O[0].text, N[0].text) ? "adds a sentence" : wholeSentence(N[0].text, O[0].text) ? "removes a sentence" : "rewords";
      else if (plus.length === 1 && minus.length === 0) what = textSame ? "adds a cite" : "rewords, adds a cite";
      else if (minus.length === 1 && plus.length === 0) what = textSame ? "removes a cite" : "rewords, removes a cite";
    } else if (O.length === 0 && N.length === 1) what = blockWord(N[0], "adds", p, "new");
    else if (N.length === 0 && O.length === 1) what = blockWord(O[0], "removes", p, "old");
  }
  // the where: a position only when the change is ONE block (added, removed, or one block against one of its own kind); several blocks: the section only
  const one = (O.length === 1 && N.length === 0) || (O.length === 0 && N.length === 1) || (O.length === 1 && N.length === 1 && O[0].type === N[0].type && O[0].cont === N[0].cont);
  if (!one) return { ...place(Math.min((N[0] ?? O[0]).line0, s), ""), what };
  if (O.length === 1 && N.length === 1) return { ...place(O[0].line0, posOf(O[0], O[0].line0)), what };
  if (N.length === 1) return { ...place(Math.min(N[0].line0, s), N[0].type === "paragraph" && N[0].cont === "none" ? "new \u00B6" : posOf(N[0], N[0].line0)), what };
  return { ...place(O[0].line0, posOf(O[0], O[0].line0)), what };
}

// the lines just before and just after the part, when not blank, must not look like another kind of block (a fence, a list marker, a quote, a heading, HTML ...):
// a paragraph that runs straight into one is in doubt
const BLOCKISH = /^( {0,3}(#{1,6}(\s|$)|>|[-*+](\s|$)|\d{1,9}[.)](\s|$)|\||`{3}|~{3}|<|\[[^\]\n]+\]:)|\t| {4})/;

// the part's own lines (the new ones of an addition, the old ones of a removal) are one run set apart from the text around them by blank lines or the
// document's edge: a block put straight against its neighbour may change how the neighbour reads
function isolated(p: PartIn, side: "new" | "old", listOk = false): boolean {
  const own = toLines(side === "new" ? p.newText : p.oldText).map(bare);
  const b = toLines(p.before).map(bare);
  const a = toLines(p.after).map(bare);
  let from = 0;
  while (from < own.length && own[from].trim() === "") from++;
  let to = own.length;
  while (to > from && own[to - 1].trim() === "") to--;
  const prev = from > 0 ? own[from - 1] : b[b.length - 1];
  const next = to < own.length ? own[to] : a[0];
  const ok = (l: string | undefined) => l === undefined || l.trim() === "" || (listOk && /^([-*+]|\d{1,9}[.)])\s/.test(l));
  return ok(prev) && ok(next);
}

// "adds / removes a paragraph | a heading | a list item" for ONE whole block; else the fallback
// the item's marker starts the line (an indented marker is a top-level item too, but only by a rule the reader would have to know)
function markerAtColumn0(p: PartIn, side: "new" | "old"): boolean {
  const first = toLines(side === "new" ? p.newText : p.oldText).map(bare).find((l) => l.trim() !== "");
  return first !== undefined && /^([-*+]|\d{1,9}[.)])\s/.test(first);
}

function blockWord(l: Leaf, verb: string, p: PartIn, side: "new" | "old"): string {
  if (l.type === "paragraph" && l.cont === "none" && !l.odd) return isolated(p, side) ? `${verb} a paragraph` : FALLBACK;
  if (l.type === "heading" && l.cont === "none") return isolated(p, side) ? `${verb} a heading` : FALLBACK;
  if (l.type === "paragraph" && l.cont === "list" && l.depth === 1 && l.itemLeaves === 1 && !l.odd && markerAtColumn0(p, side)) return isolated(p, side, true) ? `${verb} a list item` : FALLBACK;
  return FALLBACK;
}

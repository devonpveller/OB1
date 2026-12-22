// The labels of a part (rwr-review-inline-diff): WHERE it is and WHAT it does. PURE.
//
// THE RULE: a label is shown only when it is certainly true; otherwise the plain fallback ("changes the text", or a plain place, "near line N").
// A missing label is fine; a wrong one is a defect.
//
// HOW: the labels come from a real Markdown parse (@lezer/markdown with GFM, already shipped for the editor), never from looking at lines:
//   - with the document's text (the text the change was written against, every part where it says it is): the base text and the base text with THIS
//     part applied are both parsed into leaf blocks (paragraph, heading, code, HTML, table, rule, link definition; each with its container: list item,
//     quote); the two block lists are matched; what did not match is what the part changed. A heading, a list item, a wrapped paragraph, a fence, an
//     HTML comment, a setext heading, a table without outer pipes are all what the parser says they are;
//   - without it the part's window (three lines each side) is cut out of a document of unknown state: a line may sit in a fence or a comment that
//     opened out of sight, so nothing about blocks is certain. Only what holds in any context is said: a change of spacing or of hidden characters;
//     otherwise "changes the text", and the place is "near line N" (start / end of the document when the context is empty there).
// Where the parser and the server's splitter disagree about a block (the splitter works on lines; a part may begin inside a paragraph) the part's
// own lines are matched against the parse as a whole, so the change is described as the paragraph that changed, not as a paragraph added.
import { parser, GFM } from "@lezer/markdown";
import type { Known, PartIn } from "./inline-diff";

const MD = parser.configure([GFM]);
const TEXT_CAP = 400_000;       // characters of document text above which no parse is made (the plain labels are used)
const LEAF_CELLS = 1_000_000;   // largest leaf table (n * m) that is matched

export type Labels = { where: string; whereFull: string; what: string };

const bare = (l: string) => l.replace(/\r?\n$/, "");
const toLines = (text: string): string[] => {
  if (text === "") return [];
  const out: string[] = [];
  let from = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", from)) { out.push(text.slice(from, i + 1)); from = i + 1; }
  if (from < text.length) out.push(text.slice(from));
  return out;
};
const INVIS_SRC = "\\p{Cc}\\p{Cf}\\p{Zs}\\p{Zl}\\p{Zp}\\uFE00-\\uFE0F\\u034F\\u180B-\\u180D\\u115F\\u1160\\u3164\\uFFA0\\u2800";
const strip = (t: string) => t.replace(new RegExp(`[${INVIS_SRC}]`, "gu"), "");
// invisible characters that are not ordinary spacing (a line break, a tab and a space are spacing)
const HIDDEN = new RegExp(`(?![\\t\\n\\r ])[${INVIS_SRC}]`, "u");

// "changes spacing only" / "changes hidden characters": null unless the two texts differ in nothing but spaces, line breaks and invisible characters
export function spacingWhat(a: string, b: string): string | null {
  if (a === b || strip(a) !== strip(b)) return null;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const diff = a.slice(i, a.length - j) + b.slice(i, b.length - j);
  if (HIDDEN.test(diff)) return "changes hidden characters";
  return /[\n\r]/.test(diff) ? "changes line breaks or spacing only" : "changes spacing only";
}

// ── cites ──
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const CITE = new RegExp(`\\[@ref:${UUID}\\]|\\{\\{ref:${UUID}\\}\\}|\\[\\d{1,4}\\]`, "g");

// ── leaf blocks ──
type LeafType = "paragraph" | "heading" | "code" | "html" | "table" | "rule" | "ref";
type Leaf = { type: LeafType; cont: "none" | "list" | "quote"; item: number; line0: number; line1: number; text: string; sig: string; heading: string; cites: string[] };
type Parsed = { leaves: Leaf[]; fm: number };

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

function parse(lines: string[]): Parsed | null {
  const fm = frontEnd(lines);
  const body = lines.map((l, i) => (i < fm ? "" : l));     // the front matter is not Markdown: blank lines keep every line number
  const text = body.join("\n");
  if (text.length > TEXT_CAP) return null;
  const starts: number[] = [];
  let at = 0;
  for (const l of body) { starts.push(at); at += l.length + 1; }
  const lineOf = (pos: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const tree = MD.parse(text);
  const leaves: Leaf[] = [];
  const stack: { kind: "list" | "quote"; from: number }[] = [];
  tree.iterate({
    enter(n) {
      if (n.name === "ListItem") { stack.push({ kind: "list", from: n.from }); return; }
      if (n.name === "Blockquote") { stack.push({ kind: "quote", from: n.from }); return; }
      const type: LeafType | null = isHeading(n.name) ? "heading" : LEAVES[n.name] ?? null;
      if (!type) return;
      const top = stack[stack.length - 1];
      const raw = text.slice(n.from, n.to);
      const rawLines = raw.split("\n").map((l) => (top?.kind === "quote" ? l.replace(/^[ \t]*(?:>[ \t]?)+/, "") : l));
      const t = rawLines.join("\n");
      const collapsed = t.replace(/\s+/g, " ").trim();
      let heading = "";
      if (type === "heading") {
        heading = /^ {0,3}#/.test(rawLines[0]) ? rawLines[0].replace(/^ {0,3}#{1,6}[ \t]*/, "").replace(/[ \t]+#+[ \t]*$/, "").replace(/^#+$/, "").trim()
          : rawLines.slice(0, -1).join(" ").replace(/\s+/g, " ").trim();
      }
      // cites: the plain `[n]`, `[@ref:...]` and `{{ref:...}}` forms in running text; never inside code, a link with a destination or a link definition
      const cites: string[] = [];
      if (type === "paragraph" || type === "heading" || type === "table") {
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
        if (c.firstChild()) { walk(); }
        for (const m of raw.matchAll(CITE)) {
          const a = n.from + (m.index ?? 0);
          const b = a + m[0].length;
          if (dead.some(([x, y]) => a < y && b > x)) continue;
          if (/^[(:]/.test(text.slice(b, b + 1))) continue;   // [2](url), [2]: definition (adjacent [3][4] are two cites)
          cites.push(m[0].toLowerCase().replace(/^\{\{ref:(.*)\}\}$/, "[@ref:$1]"));
        }
      }
      leaves.push({
        type, cont: top ? top.kind : "none", item: top && top.kind === "list" ? top.from : -1, line0: lineOf(n.from), line1: lineOf(Math.max(n.from, n.to - 1)),
        text: t, sig: type + "|" + (top ? top.kind : "none") + "|" + (type === "code" || type === "html" ? t : collapsed), heading, cites,
      });
      return false;
    },
    leave(n) { if (n.name === "ListItem" || n.name === "Blockquote") stack.pop(); },
  });
  return { leaves, fm };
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

// ── words ──
const NOUN: Record<string, [string, string]> = {
  "paragraph|none": ["paragraph", "paragraphs"], "paragraph|list": ["list item", "list items"], "paragraph|quote": ["quoted paragraph", "quoted paragraphs"],
  heading: ["heading", "headings"], code: ["code block", "code blocks"], html: ["HTML block", "HTML blocks"], table: ["table", "tables"], rule: ["rule", "rules"], ref: ["link definition", "link definitions"],
};
const nounKey = (l: Leaf) => (l.type === "paragraph" ? `paragraph|${l.cont}` : l.type);
const countNoun = (key: string, n: number) => { const one = NOUN[key]?.[0] ?? "block"; return n === 1 ? `${/^(HTML|[aeiou])/i.test(one) ? "an" : "a"} ${one}` : `${n} ${NOUN[key]?.[1] ?? "blocks"}`; };
const ABBREV = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|dr|mr|mrs|ms|prof|fig|no|st|approx|[a-z])\.$/i;
const SENT_END = /[.!?…]["'”’)\]]*$/;

// two versions of one paragraph (their text as one line): "rewords", or only a sentence added / removed, or only spacing / hidden characters
// `alone`: this pair is the whole change (nothing else was added or removed); only then may it be called a reword or a sentence added / removed: a
// paragraph that was cut in two, or had a block put in it, is "edited", which is all that is certain.
function paragraphWhat(o: string, n: string, alone: boolean): string[] {
  const sp = spacingWhat(o, n);
  if (sp) return [sp];
  const oc = o.replace(/\s+/g, " ").trim();
  const nc = n.replace(/\s+/g, " ").trim();
  const noCites = (t: string) => t.replace(CITE, "").replace(/\s+/g, " ").replace(/ ([.,;:!?])/g, "$1").trim();
  const citeOnly = noCites(oc) === noCites(nc);
  const endsSentence = (t: string) => { const x = t.replace(CITE, "").trimEnd(); return SENT_END.test(x) && !ABBREV.test(x); };
  const startsSentence = (t: string) => !/^\p{Ll}/u.test(t);
  if (!citeOnly && !alone) return ["edits a paragraph"];
  if (!citeOnly) {
    if (nc.startsWith(oc + " ") && endsSentence(oc) && endsSentence(nc.slice(oc.length + 1)) && startsSentence(nc.slice(oc.length + 1))) return ["adds a sentence"];
    if (nc.endsWith(" " + oc) && endsSentence(nc.slice(0, nc.length - oc.length - 1)) && startsSentence(oc)) return ["adds a sentence"];
    if (oc.startsWith(nc + " ") && endsSentence(nc) && endsSentence(oc.slice(nc.length + 1)) && startsSentence(oc.slice(nc.length + 1))) return ["removes a sentence"];
    if (oc.endsWith(" " + nc) && endsSentence(oc.slice(0, oc.length - nc.length - 1)) && startsSentence(nc)) return ["removes a sentence"];
    return ["rewords"];
  }
  return [];
}

const cut = (t: string, n = 70) => (Array.from(t).length > n ? Array.from(t).slice(0, n - 1).join("") + "…" : t);
const multiset = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };

// The labels of a part. `k.lines` is the base text when it is known to be the text the change was written against.
export function labelsOf(p: PartIn, k: Known): Labels {
  const nearLine = `near line ${p.line}`;
  const edge = p.before === "" ? "start of the document" : p.after === "" ? "end of the document" : "";
  const plainWhat = spacingWhat(p.oldText, p.newText) ?? "changes the text";
  const plain = (): Labels => ({ where: edge ? `${nearLine} · ${edge}` : nearLine, whereFull: edge ? `${nearLine} · ${edge}` : nearLine, what: plainWhat });
  if (p.oldText === p.newText) return plain();
  const lines = k.lines;
  if (!lines) return plain();
  const oldLines = toLines(p.oldText).map(bare);
  const newLines = toLines(p.newText).map(bare);
  const s = p.line - 1;
  const base = parse(lines);
  const patchedLines = [...lines.slice(0, s), ...newLines, ...lines.slice(s + oldLines.length)];
  const patched = base ? parse(patchedLines) : null;
  if (!base || !patched) return plain();
  const withEdge = (w: string) => (edge ? `${w} · ${edge}` : w);
  const fe = base.fm;
  // a part inside the front matter
  if (fe && s < fe && s + oldLines.length <= fe) {
    const w = withEdge("Front matter");
    return { where: w, whereFull: w, what: spacingWhat(p.oldText, p.newText) ?? "edits the front matter" };
  }
  // the blocks that did not match
  const pairsAll = lcs(base.leaves.map((l) => l.sig), patched.leaves.map((l) => l.sig));
  const mo = new Set(pairsAll.map((x) => x[0]));
  const mn = new Set(pairsAll.map((x) => x[1]));
  const O = base.leaves.map((l, i) => ({ l, i })).filter((x) => !mo.has(x.i));
  const N = patched.leaves.map((l, i) => ({ l, i })).filter((x) => !mn.has(x.i));
  if (!O.length && !N.length) {
    // the blocks are the same: only spacing, blank lines or hidden characters differ (or nothing the parse can tell apart)
    const at = oldLines.length === 0 ? -1 : base.leaves.findIndex((l) => l.line0 <= s && s <= l.line1);   // the block the part sits in (none: it is between blocks)
    return { ...sectionWhere(base.leaves, at < 0 ? null : at, s, withEdge, ""), what: plainWhat };
  }
  // a change that moved blocks far from the part's own lines (a fence opened and never closed swallows what follows; a comment too) is a cascade of
  // the parse, not something the part says: no claim is made about it
  const near = (l: Leaf, lo: number, hi: number) => l.line1 >= lo - 1 && l.line0 <= hi + 1;
  if (O.some((x) => !near(x.l, s, s + oldLines.length)) || N.some((x) => !near(x.l, s, s + newLines.length))) return plain();
  // align the two sides by kind: a pair is an edited block, the rest are added or removed
  const classPairs = lcs(O.map((x) => nounKey(x.l)), N.map((x) => nounKey(x.l)));
  const po = new Set(classPairs.map((x) => x[0]));
  const pn = new Set(classPairs.map((x) => x[1]));
  const phrases: string[] = [];
  const edited = new Map<string, number>();
  const added = new Map<string, number>();
  const removed = new Map<string, number>();
  let rewords = 0;
  const extra: string[] = [];
  for (const [a, b] of classPairs) {
    const lo = O[a].l;
    const ln = N[b].l;
    if (lo.type === "paragraph") {
      const ph = paragraphWhat(lo.text, ln.text, O.length === 1 && N.length === 1);
      for (const x of ph) { if (x === "rewords") rewords++; else extra.push(x); }
    } else edited.set(nounKey(ln), (edited.get(nounKey(ln)) ?? 0) + 1);
  }
  const itemsOf = (xs: { l: Leaf }[], keep: (i: number) => boolean) => {
    const out = new Map<string, number>();
    const seen = new Set<number>();
    xs.forEach((x, i) => {
      if (!keep(i)) return;
      const key = nounKey(x.l);
      if (x.l.type === "paragraph" && x.l.cont === "list") { if (seen.has(x.l.item)) return; seen.add(x.l.item); }
      out.set(key, (out.get(key) ?? 0) + 1);
    });
    return out;
  };
  for (const [key, n] of itemsOf(N, (i) => !pn.has(i))) added.set(key, n);
  for (const [key, n] of itemsOf(O, (i) => !po.has(i))) removed.set(key, n);
  if (rewords) phrases.push(rewords === 1 ? "rewords" : `rewords ${rewords} paragraphs`);
  phrases.push(...new Set(extra));
  for (const [key, n] of edited) phrases.push(`edits ${countNoun(key, n)}`);
  for (const [key, n] of added) phrases.push(`adds ${countNoun(key, n)}`);
  for (const [key, n] of removed) phrases.push(`removes ${countNoun(key, n)}`);
  // cites that came or went (a cite taken out is said even when another is put in)
  const co = multiset(O.flatMap((x) => x.l.cites));
  const cn = multiset(N.flatMap((x) => x.l.cites));
  let ca = 0;
  let cr = 0;
  for (const [key, n] of cn) ca += Math.max(0, n - (co.get(key) ?? 0));
  for (const [key, n] of co) cr += Math.max(0, n - (cn.get(key) ?? 0));
  if (ca) phrases.push(`adds ${ca === 1 ? "a cite" : `${ca} cites`}`);
  if (cr) phrases.push(`removes ${cr === 1 ? "a cite" : `${cr} cites`}`);
  const what = phrases.length ? phrases.join(", ") : plainWhat;
  // where: the first block that changed, in the document it lives in
  const useNew = N.length > 0;
  const first = useNew ? N[0] : O[0];
  const doc = useNew ? patched.leaves : base.leaves;
  const pureNewParagraph = useNew && !pn.has(0) && first.l.type === "paragraph" && first.l.cont === "none";
  return { ...sectionWhere(doc, first.i, s, withEdge, pureNewParagraph ? "new ¶" : ""), what };
}

// the section (nearest heading above) and the position of a block in it. `idx` is the index of the changed leaf in `doc`, or null when no block
// changed (then only the section, for the first block at or after `line0`)
function sectionWhere(doc: Leaf[], idx: number | null, line0: number, withEdge: (w: string) => string, forced: string): { where: string; whereFull: string } {
  const limit = idx !== null ? idx : (() => { const i = doc.findIndex((l) => l.line0 >= line0); return i < 0 ? doc.length : i; })();
  const target = idx !== null ? doc[idx] : null;
  let heading: Leaf | null = null;
  let paras = 0;
  for (let i = 0; i < limit; i++) {
    const l = doc[i];
    if (l.type === "heading") { heading = l; paras = 0; } else if (l.type === "paragraph" && l.cont === "none") paras++;
  }
  let pos = forced;
  if (!pos && target) {
    if (target.cont === "list") pos = "list";
    else if (target.cont === "quote") pos = "quote";
    else if (target.type === "table") pos = "table";
    else if (target.type === "code") pos = "code block";
    else if (target.type === "heading") pos = "heading";
    else if (target.type === "paragraph") pos = `¶${paras + 1}`;
  }
  const mk = (sec: string) => withEdge([sec, pos].filter(Boolean).join(" · "));
  return { where: mk(heading ? `§ ${cut(heading.heading)}` : "Before any heading"), whereFull: mk(heading ? `§ ${heading.heading}` : "Before any heading") };
}

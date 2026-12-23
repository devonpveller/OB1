// The note's markdown as a PARSED DOCUMENT (rw-p6a-resolve attempt 3). PURE: no file, no process.
//
// Attempt 2's defences were regular expressions over the raw markdown text, and pandoc's grammar is
// wider than every one of them: a link whose text ran over two lines, held a code span or a nested
// parenthesis, a reference definition or a destination on the next line all reached the DOCX and
// the PDF as `javascript:` targets; a `{onclick=..}` after a link survived into the MD; `$..$`
// stripped from the raw text hid a character inside a code span from the glyph check. Here the note
// is parsed into a syntax tree (mdast, by micromark - CommonMark + the GFM table, footnote,
// strikethrough and task-list extensions + `$` math; MIT, pinned in deno.json/deno.lock, noticed in
// THIRD-PARTY-NOTICES.md), the tree is cleaned NODE BY NODE, and the tree is written back to
// markdown for pandoc by mdast-util-to-markdown, which escapes every character of a text node that
// could start markup. pandoc stays a separate process that reads markdown and writes a file
// (acceptance 5): no filter, no JSON AST.
//
// What the cleaning guarantees about the markdown pandoc reads:
//   - every link, autolink and reference target is http(s) or mailto (attempt 4: a fragment or a
//     relative path link is rendered as its text), an image's a relative path inside the vault or
//     an inline raster `data:image/...`; any other target is dropped and the link keeps its text
//     (an image its alt text, an autolink "(link removed)"); reference
//     definitions are resolved here and removed, so pandoc sees no definition at all;
//   - no raw HTML node (dropped, its text kept where it was text), no attribute block: a `{...}` right
//     after a link, an image or a code span, a heading's trailing `{...}` and a fenced code block's
//     info string other than a plain language name are removed;
//   - text is TEXT: `[`, `<`, `*`, `_`, `` ` ``, `$`, `@` and `{` are escaped, so pandoc cannot build
//     a link, a raw node, a citation or an attribute from it; `$...$` stays math only where pandoc
//     itself reads math (no space inside the dollars, no digit after, no `$` inside), otherwise it is
//     text; display math holds no blank line;
//   - text never opens an attribute block or a fenced div for a reader of the MD, also where a dropped or
//     replaced node leaves two texts side by side (joinText, schemes.ts noAttrOpen and noColonRuns);
//   - an unsafe-scheme string written as text (`javascript:`, `vbscript:`, `data:<type>/`, `file://`)
//     is defanged to `javascript[:]` so no reader can make it a link;
//   - the source wikilinks become citations of their reference keys (the only `[@key]` pandoc sees),
//     other wikilinks their text; inside code a wikilink stays as written.
// Limits (attempt 3, the tester's near-miss 1: 20 000 nested brackets held pandoc for 180 s): the
// note's size, its bracket nesting, and the tree's depth and list depth are checked BEFORE pandoc
// runs; past a limit the export is refused 422 `too-complex`, naming the limit.
import { fromMarkdown } from "mdast-util-from-markdown";
import { type Handle as ToMarkdownHandle, toMarkdown } from "mdast-util-to-markdown";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { gfmStrikethrough } from "micromark-extension-gfm-strikethrough";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTaskListItem } from "micromark-extension-gfm-task-list-item";
import { gfmFootnoteFromMarkdown, gfmFootnoteToMarkdown } from "mdast-util-gfm-footnote";
import { gfmStrikethroughFromMarkdown, gfmStrikethroughToMarkdown } from "mdast-util-gfm-strikethrough";
import { gfmTableFromMarkdown, gfmTableToMarkdown } from "mdast-util-gfm-table";
import { gfmTaskListItemFromMarkdown, gfmTaskListItemToMarkdown } from "mdast-util-gfm-task-list-item";
import { math } from "micromark-extension-math";
import { mathFromMarkdown, mathToMarkdown } from "mdast-util-math";
import { defang, noAttrEnd, noAttrOpen, noColonRuns, noTagInAddress, spaceTags, UNSAFE_SCHEME_TEXT } from "./schemes.ts";
import { decodeEntities } from "./credentials.ts";
import { INLINE_IMAGE, LANG, normaliseTarget, readTarget, safeTarget } from "./targets.ts";

// deno-lint-ignore no-explicit-any
export type MdNode = { type: string; children?: MdNode[]; value?: string; url?: string; title?: string | null; alt?: string | null; [k: string]: any };

export function parseMarkdown(md: string): MdNode {
  return fromMarkdown(md, {
    extensions: [gfmFootnote(), gfmStrikethrough({ singleTilde: false }), gfmTable(), gfmTaskListItem(), math()],
    mdastExtensions: [gfmFootnoteFromMarkdown(), gfmStrikethroughFromMarkdown(), gfmTableFromMarkdown(), gfmTaskListItemFromMarkdown(), mathFromMarkdown()],
  }) as unknown as MdNode;
}

// Text is escaped where it could start markup for CommonMark (the library's own list) and for
// pandoc (`@` a citation, `{` an attribute block); link destinations and autolinks are not text.
// A numbered item that begins with code: pandoc looks for a table before it looks for a list, and to it `1. ``` ` over a
// line of dashes in the item's column is a table's head - the code, and all it holds, would be the table's text. Its
// content begins at the next tab stop instead, where such a line is too far in to be one.
const listItem: ToMarkdownHandle = (node, parent, state, info) => {
  const was = state.options;
  const tab = (parent as MdNode | undefined)?.ordered && (node as MdNode).children?.[0]?.type === "code";
  state.options = { ...was, listItemIndent: tab ? "tab" : "one" };
  try {
    return TASK_ITEM(node, parent, state, info);
  } finally {
    state.options = was;
  }
};
const TASK_ITEM = gfmTaskListItemToMarkdown().handlers!.listItem!;
const NOT_TEXT = ["autolink", "destinationLiteral", "destinationRaw", "reference", "titleQuote", "titleApostrophe"] as const;
export function serialiseMarkdown(tree: MdNode): string {
  return toMarkdown(tree as never, {
    bullet: "-",
    fences: true,
    listItemIndent: "one",
    rule: "-",
    handlers: { listItem },
    extensions: [gfmFootnoteToMarkdown(), gfmStrikethroughToMarkdown(), gfmTableToMarkdown(), gfmTaskListItemToMarkdown(), mathToMarkdown()],
    unsafe: [
      { character: "@", inConstruct: "phrasing", notInConstruct: [...NOT_TEXT] },
      { character: "{", inConstruct: "phrasing", notInConstruct: [...NOT_TEXT] },
      { character: "$", inConstruct: "phrasing", notInConstruct: [...NOT_TEXT] }, // (the library leaves some, and two of them are maths)
      { character: "}", inConstruct: "phrasing", notInConstruct: [...NOT_TEXT] },
      { atBreak: true, character: ":" }, // a line of colons would open a fenced div for a reader with fenced_divs on
    ],
  });
}

// ── link targets ─────────────────────────────────────────────────────────────────────────────
// normaliseTarget and safeTarget, the one rule for a target, are in targets.ts (rw-md-fence-linebreaks: a worker
// that only judges a parsed tree does not load the markdown parser for them).
export { safeTarget };

// What an image may load (rw-p6a-resolve attempt 3, found while verifying the DOCX): pandoc READS a
// local image path and embeds the bytes, and FETCHES an http(s) one, from the workbench itself - so
// `![x](/proc/self/environ)` or `![x](../../../etc/passwd)` put the workbench's environment (the API
// key) or any file into a DOCX, and `![x](http://internal-host/)` made a request from inside. An image
// may be: an inline raster `data:image/...` ("data"); a RELATIVE path inside the resource path - no
// leading `/`, no `..` or hidden (`.x`) segment, no `%`, `:`, `?`, `#`, `&` or backslash, ending in a
// raster image extension ("local"). An http(s) image becomes a link ("remote"); anything else, its alt.
export function imageSource(dest: string): "data" | "local" | "remote" | null {
  if (typeof dest !== "string") return null;
  const d = normaliseTarget(dest);
  if (/^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]*$/i.test(d)) return "data";
  if (!safeTarget(dest)) return null;
  if (/^https?:\/\//.test(d)) return "remote";
  if (d.startsWith("/") || /[%:?#&\\]/.test(d)) return null;
  const parts = d.split("/");
  if (parts.some((p) => p === "" || p.startsWith("."))) return null;
  return /\.(png|jpe?g|gif|webp)$/.test(d) ? "local" : null;
}

// A link target that stays a link in the export: http(s) or mailto (safeTarget also passes it).
export const absoluteLink = (dest: string) => /^(https?:\/\/|mailto:)/.test(normaliseTarget(dest));

export { defang, UNSAFE_SCHEME_TEXT };

// rw-md-fence-linebreaks: the parser here reads a lone CR as a line end and pandoc DELETES it (CRLF is
// one break for both), so a note's lone CRs mean one thing to the cleaning and another to pandoc - a
// fence split by one (`:` CR `:: {..}`) slipped past every line-based step. They are made LF once, before
// anything reads the note: the cleaning then sees what the parser saw, no CR reaches pandoc as a
// deletion, and a CR in a code block stays what CommonMark says it is, a line break. CRLF is untouched.
export const normaliseLineBreaks = (s: string) => s.replace(/\r(?!\n)/g, "\n");

// Text (not code): defanged, never three colons in a row, never an attribute block's opening (schemes.ts).
// Applied to each text as it is cleaned and AGAIN to the text the neighbours make once dropped and replaced
// nodes are resolved (cleanChildren joinText); it changes nothing the second time where nothing joined.
// A lone CR here was written as an entity (`&#13;`; the note's own are LF by now): pandoc's reader deletes it,
// so it is deleted first, or what stood on its two sides would join after the guards.
export const textSafe = (s: string) => noTagInAddress(noAttrOpen(noColonRuns(defang(s.replace(/\r(?!\n)/g, "")))));

// Maths, for a reader that has none and reads its source as text (round 4): a SPACE after a `<` it would take for
// markup (schemes.ts spaceTags), and between `]` and `(` where they would make a link to a target the export
// refuses. TeX ignores both in maths mode; inside `\text{..}` the space is printed. (A backtick: quoteTicks.)
export const mathSafe = (s: string, display: boolean) =>
  spaceTags(defang(s), display, (t) => !safeTarget(t)).replace(/\]\((?=\s*([^()\s]*))/g, (m, target) => safeTarget(target) ? m : "] (");

// ── attribute blocks ───────────────────────────────────────────────────────────────────────────
// `{...}` from the brace to its matching close (quotes respected); the index after it, or -1.
function attrEnd(s: string, at: number): number {
  let q: string | null = null;
  for (let i = at + 1; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "}") return i + 1;
  }
  return -1;
}
// The brace a text node starts with right after a link, an image or a code span: removed to its
// matching close, or alone when it has none (no attribute can open without it).
function stripLeadingAttr(s: string): string {
  if (!s.startsWith("{")) return s;
  const e = attrEnd(s, 0);
  return e < 0 ? s.slice(1) : s.slice(e);
}

// ── limits ─────────────────────────────────────────────────────────────────────────────────────
export interface Limits {
  maxBytes: number; // the note's size
  maxBracketDepth: number; // `[` nested inside `[` (outside code)
  maxDepth: number; // the tree's depth
  maxListDepth: number; // lists nested in lists
  maxDelimiters: number; // `*`, `_`, `~` in one paragraph
  maxBrackets: number; // `[`, `]` in one paragraph
}
export const DEFAULT_LIMITS: Limits = { maxBytes: 1_000_000, maxBracketDepth: 32, maxDepth: 64, maxListDepth: 16, maxDelimiters: 1000, maxBrackets: 1000 };

export function limitsFromEnv(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): Limits {
  const n = (k: string, d: number) => {
    const v = parseInt(env(k) ?? "", 10);
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  return {
    maxBytes: n("EXPORT_MAX_NOTE_BYTES", DEFAULT_LIMITS.maxBytes),
    maxBracketDepth: n("EXPORT_MAX_BRACKET_DEPTH", DEFAULT_LIMITS.maxBracketDepth),
    maxDepth: n("EXPORT_MAX_DEPTH", DEFAULT_LIMITS.maxDepth),
    maxListDepth: n("EXPORT_MAX_LIST_DEPTH", DEFAULT_LIMITS.maxListDepth),
    maxDelimiters: n("EXPORT_MAX_PARAGRAPH_DELIMITERS", DEFAULT_LIMITS.maxDelimiters),
    maxBrackets: n("EXPORT_MAX_PARAGRAPH_BRACKETS", DEFAULT_LIMITS.maxBrackets),
  };
}

export class TooComplex extends Error {
  constructor(public limit: string, public value: number, public max: number) {
    super(`the document is too complex to export: ${limit} is ${value}, the limit is ${max}`);
  }
}

// Before the parser: the size and the bracket nesting (a backslash-escaped bracket is text; a
// blank line ends a paragraph, and with it any open bracket).
export function checkSourceLimits(md: string, lim: Limits) {
  const bytes = new TextEncoder().encode(md).byteLength;
  if (bytes > lim.maxBytes) throw new TooComplex("the note's size in bytes", bytes, lim.maxBytes);
  let depth = 0, max = 0, esc = false, nl = 0;
  for (let i = 0; i < md.length; i++) {
    const c = md[i];
    if (c === "\n") {
      nl++;
      if (nl >= 2) depth = 0;
      esc = false;
      continue;
    }
    if (c !== " " && c !== "\t" && c !== "\r") nl = 0;
    if (esc) {
      esc = false;
      continue;
    }
    if (c === "\\") esc = true;
    else if (c === "[") {
      depth++;
      if (depth > max) max = depth;
      if (max > lim.maxBracketDepth) throw new TooComplex("the bracket nesting depth", max, lim.maxBracketDepth);
    } else if (c === "]" && depth > 0) depth--;
  }
  // the containers a line opens before its text (the parser's cost grows with them): list markers
  // and quote markers in the line's prefix, and the indentation in front of a list marker
  for (const line of md.split("\n")) {
    const prefix = /^(?:[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)|[ \t]*>[ \t]?)*/.exec(line)![0];
    if (!prefix) continue;
    const lists = (prefix.match(/(?:^|[ \t>])(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/g) ?? []).length;
    const quotes = (prefix.match(/>/g) ?? []).length;
    const indent = /^[ \t]*/.exec(line)![0].replace(/\t/g, "    ").length;
    if (lists > lim.maxListDepth) throw new TooComplex("the list nesting depth", lists, lim.maxListDepth);
    if (quotes + lists > lim.maxDepth) throw new TooComplex("the document's nesting depth", quotes + lists, lim.maxDepth);
    if (lists && indent > 4 * (lim.maxListDepth + 1)) throw new TooComplex("the list indentation in columns", indent, 4 * (lim.maxListDepth + 1));
  }
  // per paragraph (a run of lines up to a blank line or a line that opens a new block), the emphasis
  // and strikethrough delimiters and the brackets: the parser pairs them in time that grows with the
  // square of their number (25 KB of `*a` took it 9 s), so a paragraph holds at most so many; fenced
  // code is skipped (its characters are not delimiters)
  let delims = 0, brackets = 0, fence: string | null = null;
  for (const line of md.split("\n")) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      delims = brackets = 0;
      continue;
    }
    if (/^\s*$/.test(line) || /^ {0,3}(?:[-*+]\s|\d{1,9}[.)]\s|#{1,6}\s|>|\|)/.test(line)) delims = brackets = 0;
    for (const ch of line.replace(/\[\[[^\[\]]*\]\]/g, "")) { // a wikilink becomes a word before the parser
      if (ch === "*" || ch === "_" || ch === "~") delims++;
      else if (ch === "[" || ch === "]") brackets++;
    }
    if (delims > lim.maxDelimiters) throw new TooComplex("the emphasis delimiters in one paragraph", delims, lim.maxDelimiters);
    if (brackets > lim.maxBrackets) throw new TooComplex("the brackets in one paragraph", brackets, lim.maxBrackets);
  }
}

// After the parser, without recursion: the tree's depth and its list depth.
export function checkTreeLimits(tree: MdNode, lim: Limits) {
  const stack: [MdNode, number, number][] = [[tree, 1, 0]];
  while (stack.length) {
    const [n, d, l] = stack.pop()!;
    if (d > lim.maxDepth) throw new TooComplex("the document's nesting depth", d, lim.maxDepth);
    const ld = n.type === "list" ? l + 1 : l;
    if (ld > lim.maxListDepth) throw new TooComplex("the list nesting depth", ld, lim.maxListDepth);
    for (const k of n.children ?? []) stack.push([k, d + 1, ld]);
  }
}

// ── wikilinks ──────────────────────────────────────────────────────────────────────────────────
export interface Wikilink {
  original: string; // as written
  cite?: string; // the citation key (a source wikilink)
  text: string; // the alias, or the text a plain wikilink degrades to
}

// ── the cleaning ───────────────────────────────────────────────────────────────────────────────
const KNOWN = new Set([
  "root", "paragraph", "heading", "thematicBreak", "blockquote", "list", "listItem", "code", "html", "definition",
  "text", "emphasis", "strong", "delete", "inlineCode", "break", "link", "image", "linkReference", "imageReference",
  "footnoteDefinition", "footnoteReference", "table", "tableRow", "tableCell", "math", "inlineMath",
]);
const PHRASING_CONTAINERS = new Set(["paragraph", "heading", "emphasis", "strong", "delete", "link", "tableCell"]);
const STYLED = new Set(["emphasis", "strong", "delete"]);

// The children of a cleaned node as they will be WRITTEN (rw-md-fence-linebreaks, test 1): a node the
// cleaning dropped or replaced leaves its neighbours side by side, and two harmless texts make markup
// together (`::` + a dropped tag + `:` is a fence, `java` + `script:` a scheme, `{` + `onclick=".."}` an
// attribute block). So an empty text, and an emphasis with nothing left in it, are taken out first, texts
// that then touch become ONE text, and that text is guarded again (each piece was, as it was made). Every drop and replacement passes here:
// cleanChildren ends with it, for every parent.
function joinText(kids: MdNode[]): MdNode[] {
  const out: MdNode[] = [], joined = new Set<number>();
  for (const k of kids) {
    if (k.type === "text" && !k.value) continue;
    if (STYLED.has(k.type) && !k.children?.length) continue;
    const prev = out[out.length - 1];
    if (k.type === "text" && prev?.type === "text") {
      out[out.length - 1] = { type: "text", value: prev.value! + k.value! };
      joined.add(out.length - 1);
    } else out.push(k);
  }
  for (const i of joined) out[i].value = textSafe(out[i].value!);
  return out;
}

export interface Cleaned {
  tree: MdNode;
  cited: string[]; // citation keys in document order (first appearance)
  markers: Map<string, string>; // marker text in the serialised markdown -> `[@key]`
  text: string[]; // every string the document will draw: text, code, math, alt, link titles
  dropped: { links: number; images: number; html: number; attributes: number };
  images: PlannedImage[]; // the note's own images, once each
}

// The text of an HTML block: comments and the elements whose content is not text (script, style,
// iframe, object, embed, noscript, textarea, title, template, svg, math) dropped with their content,
// every other tag stripped, entities decoded, whitespace collapsed.
export function htmlText(html: string): string {
  return decodeEntities(
    html.replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
      .replace(/<(script|style|iframe|object|embed|noscript|textarea|title|template|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
      .replace(/<\/?[A-Za-z][^>]*>?/g, " ")
      .replace(/<[!?][^>]*>?/g, " "),
  ).replace(/\s+/g, " ").trim();
}

const toText = (n: MdNode): string =>
  n.type === "text" || n.type === "inlineCode" || n.type === "inlineMath" ? n.value ?? "" : n.type === "image" ? n.alt ?? "" : (n.children ?? []).map(toText).join("");

// Two things put a reader one backtick out of step, so that what stands IN a later code span is text and TAGS to it:
//   - gfm makes a link of a bare address, and the link takes in everything up to the next space or `<`, the backtick
//     that opens a code span among it: a space is put before a span that directly follows an address;
//   - to commonmark, which has no maths, a backtick in maths opens a span that ends at the next one's first
//     backtick: it is written as the quote TeX prints for it (U+2018). `\`` is TeX's grave accent and an escape to
//     every reader: never changed.
// Both only where a code span at or after that place, in what such a reader takes for one paragraph (a table is
// one to it), holds anything it would act on; and a backtick only where a run of as many follows in such a span or
// its delimiters (runs of different lengths never pair).
const ADDRESS = /:\/\/|www\.|@|mailto:|xmpp:/i;
const acts = (code: MdNode) => /[<\[]/.test(code.value ?? "");
const runs = (s: string) => (s.match(/`+/g) ?? []).map((x) => x.length);
// the runs of a span as the writer writes it: its own, and a delimiter one longer than the longest
const written = (code: string) => [...runs(code), Math.max(0, ...runs(code)) + 1];
const quoteTicks = (s: string, lengths: Set<number>) => s.replace(/\\[^]|`+/g, (m) => m[0] === "`" && lengths.has(m.length) ? "‘".repeat(m.length) : m);
function keepStep(block: MdNode) {
  const seen: { parent: MdNode; node: MdNode; joined: boolean }[] = [];
  let word = ""; // the word so far, across every inline node, since the last space
  const walk = (n: MdNode) => {
    for (const k of n.children ?? []) {
      if (k.type === "tableCell") word = "";
      if (k.type === "inlineCode") {
        seen.push({ parent: n, node: k, joined: ADDRESS.test(word) });
        word = "";
      } else if (k.type === "inlineMath") {
        seen.push({ parent: n, node: k, joined: false });
        word = (word + k.value).split(/\s/).pop()!;
      } else if (k.type === "break") word = "";
      else if (k.children) walk(k);
      else word = (word + (k.value ?? k.alt ?? "")).split(/\s/).pop()!;
    }
  };
  walk(block);
  let later = false; // a span that acts, from here to the block's end
  const lengths = new Set<number>(); // the runs of backticks written in the spans after this place
  for (const x of seen.reverse()) {
    if (x.node.type === "inlineCode") {
      later = later || acts(x.node);
      for (const k of written(x.node.value ?? "")) lengths.add(k);
    }
    if (!later) continue;
    if (x.node.type === "inlineMath") x.node.value = quoteTicks(x.node.value!, lengths);
    else if (x.joined) x.parent.children!.splice(x.parent.children!.indexOf(x.node), 0, { type: "text", value: " " });
  }
}

// What becomes of the note's own (local) images. `embeds`: the format draws them, so each is given a name of our own,
// the copy's name in the scratch directory (images.ts); else its target stays. `leaveOut`: those that could not be
// read for this person - their alt text stands in their place.
export interface ImagePlan { embeds: boolean; leaveOut: string[] }
export interface PlannedImage { src: string; name: string }

// Clean the parsed note. `src` is the exact string that was parsed (positions index it), `links`
// the wikilinks its tokens stand for, `token` the token pattern.
export function cleanTree(tree: MdNode, src: string, links: Wikilink[], token: RegExp, markerOf: (i: number) => string, plan: ImagePlan = { embeds: false, leaveOut: [] }): Cleaned {
  const images = new Map<string, string>();
  const dropped = { links: 0, images: 0, html: 0, attributes: 0 };
  const cited: string[] = [];
  const markers = new Map<string, string>();
  const text: string[] = [];
  const restore = (s: string) => s.replace(token, (_m, i) => links[Number(i)]?.original ?? "");

  // the reference definitions, resolved here (first definition of a label wins, as CommonMark)
  const defs = new Map<string, { url: string; title: string | null }>();
  const collect = (n: MdNode) => {
    if (n.type === "definition" && !defs.has(n.identifier)) defs.set(n.identifier, { url: restore(n.url ?? ""), title: n.title ? restore(n.title) : null });
    for (const k of n.children ?? []) collect(k);
  };
  collect(tree);

  // text with tokens -> text nodes (and citation markers)
  const textNodes = (value: string): MdNode[] => {
    const out: MdNode[] = [];
    let last = 0;
    for (const m of value.matchAll(new RegExp(token.source, "g"))) {
      if (m.index! > last) out.push({ type: "text", value: textSafe(value.slice(last, m.index)) });
      const w = links[Number(m[1])];
      if (w?.cite) {
        if (!cited.includes(w.cite)) cited.push(w.cite);
        const marker = markerOf(Number(m[1]));
        markers.set(marker, `[@${w.cite}]`);
        out.push({ type: "text", value: (w.text ? textSafe(w.text) + " " : "") + marker });
      } else if (w) out.push({ type: "text", value: textSafe(w.text) });
      last = m.index! + m[0].length;
    }
    if (last < value.length) out.push({ type: "text", value: textSafe(value.slice(last)) });
    return out;
  };

  const inlineMathOk = (n: MdNode): boolean => {
    const v = n.value ?? "";
    const s = n.position?.start?.offset, e = n.position?.end?.offset;
    if (typeof s !== "number" || typeof e !== "number") return false;
    const raw = src.slice(s, e);
    return v.length > 0 && v.trim() === v && !v.includes("$") && !v.endsWith("\\") && !/\n\s*\n/.test(v) &&
      (raw === `$${v}$` || raw === `$$${v}$$`) && !/[0-9]/.test(src[e] ?? "");
  };

  const clean = (n: MdNode, parent: MdNode | null): MdNode[] => {
    if (!KNOWN.has(n.type)) { // never expected: keep its text, never its syntax
      const t = toText(n);
      return t ? [{ type: "text", value: textSafe(restore(t)) }] : [];
    }
    switch (n.type) {
      case "html": {
        // raw HTML never passes; a block keeps its TEXT (tags stripped, script-like elements and
        // comments dropped with their content) as a plain paragraph, an inline tag is dropped (the
        // text around it is its own node)
        dropped.html++;
        if (parent && PHRASING_CONTAINERS.has(parent.type)) return [];
        const t = htmlText(restore(n.value ?? ""));
        return t ? [{ type: "paragraph", children: textNodes(t) }] : [];
      }
      case "definition":
        return [];
      case "text":
        return textNodes(n.value ?? "");
      case "inlineCode":
        // (a line end in a code span is a space to every reader; left in, a second line `a. ..` in a list item is a list
        // to pandoc, and the code's content markup)
        return [{ type: "inlineCode", value: defang(restore(n.value ?? "")).replace(/\r?\n|\r/g, " ") }];
      case "code":
        if (n.meta || (n.lang && !LANG.test(n.lang))) dropped.attributes++;
        return [{ type: "code", lang: n.lang && LANG.test(n.lang) ? n.lang : null, meta: null, value: defang(restore(n.value ?? "")) }];
      case "inlineMath":
        if (inlineMathOk(n)) return [{ type: "inlineMath", value: mathSafe(restore(n.value ?? ""), false) }];
        return textNodes(src.slice(n.position.start.offset, n.position.end.offset));
      case "math": {
        // rw-export-no-fetch: pandoc must read the formula as one, or its raw content is markup. A blank line at its end
        // or its beginning parts it from its `$$` (removed: TeX ignores it), and a first line like `: x`, `~ x` or `---`
        // makes `$$` a term, a heading or a table's head: an empty group, which draws nothing, is put before it.
        const v = defang(restore(n.value ?? "")).replace(/(?:\n[ \t]*)+$/, "").replace(/^(?:[ \t]*\n)+/, "")
          .replace(/^[ \t]*(?=[:~](?:[ \t]|\n|$)|[-|+:= \t]+(?:\n|$))/, "{}");
        if (v.includes("$$") || /\n\s*\n/.test(v) || !v.trim()) return [{ type: "code", lang: null, meta: null, value: v }];
        return [{ type: "math", meta: null, value: mathSafe(v, true) }];
      }
      case "image":
      case "imageReference": {
        const def = n.type === "imageReference" ? defs.get(n.identifier) : { url: restore(n.url ?? ""), title: n.title ? restore(n.title) : null };
        const alt = textSafe(restore(n.alt ?? "")); // pandoc reads an alt text as inline markdown
        let kind = def ? imageSource(def.url) : null;
        if ((kind === "data" && !INLINE_IMAGE.test(def!.url)) || (kind === "local" && plan.leaveOut.includes(def!.url))) kind = null;
        if (kind === "remote") { // pandoc would FETCH it from the workbench: a link instead, never a request
          dropped.images++;
          return [{ type: "link", url: def!.url, title: def!.title ? textSafe(def!.title) : null, children: [{ type: "text", value: textSafe(alt || def!.url) }] }];
        }
        if (!def || !kind) {
          dropped.images++;
          return alt ? [{ type: "text", value: textSafe(alt) }] : [];
        }
        if (kind === "local" && !images.has(def.url)) {
          images.set(def.url, plan.embeds ? `ob-image-${images.size + 1}.${/[^.]+$/.exec(def.url)![0].toLowerCase()}` : def.url);
        }
        return [{ type: "image", url: images.get(def.url) ?? def.url, title: def.title ? textSafe(def.title) : null, alt }];
      }
      case "link":
      case "linkReference": {
        const def = n.type === "linkReference" ? defs.get(n.identifier) : { url: restore(n.url ?? ""), title: n.title ? restore(n.title) : null };
        const kids = cleanChildren(n);
        // attempt 4 (tester N4): a relative path (`notes/other.md`) or an in-note anchor (`#part`)
        // has no target in an exported file - the DOCX would carry it as an external relationship
        // the verification refuses (503) and Typst refuses a label it cannot find (422) - so such a
        // link is rendered as its TEXT in every format, never refused; only an http(s) or mailto
        // target stays a link (and a mailto carrying the configured mailto is refused 503
        // `credential` by the output verification, as any text carrying it).
        if (!def || !safeTarget(def.url) || !absoluteLink(def.url)) {
          if (def) dropped.links++;
          const shown = toText(n);
          const autolink = def && (shown === def.url || `mailto:${shown}` === def.url);
          return autolink ? [{ type: "text", value: "(link removed)" }] : kids;
        }
        return [{ type: "link", url: def.url, title: def.title ? textSafe(def.title) : null, children: kids }];
      }
      default: {
        const out: MdNode = { ...n, children: n.children ? cleanChildren(n) : undefined };
        delete out.position;
        if (out.children === undefined) delete out.children;
        if (n.type === "footnoteDefinition") guardDefinition(out);
        return [out];
      }
    }
  };

  // `[^1]: doi:10.1/x`, a footnote of one word (or one word and a quoted title), is a link DEFINITION for a
  // reader without footnotes (commonmark), and every `[^1]` a link to that word (round 4). Where the word is a
  // target the export refuses, a joiner and a space stand before it: the line then defines nothing.
  // One that begins with a code block is worse: the code stands on the definition's own lines, so its first word
  // is the target and the rest is read as text and TAGS. Where the code holds anything such a reader would act
  // on, a paragraph of a joiner alone stands before it, and the code is code again.
  const guardDefinition = (f: MdNode) => {
    let first = f.children?.[0];
    while (first && ["list", "listItem", "blockquote"].includes(first.type)) first = first.children?.[0];
    if (first?.type === "code" && (/[<\[\]]/.test(first.value ?? "") || !safeTarget((first.value ?? "").trim().split(/\s/)[0]))) {
      f.children!.unshift({ type: "paragraph", children: [{ type: "text", value: "⁠" }] });
      return;
    }
    const p = f.children?.[0];
    if (p?.type !== "paragraph" || !p.children?.length) return;
    const whole = serialiseMarkdown({ type: "root", children: [p] }).trim(); // as written: `[x](https://..)` is one word
    for (const t of [whole, whole.split("\n")[0]]) {
      const m = /^(\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*$/.exec(t);
      if (m && !readTarget(m[1])) {
        p.children = joinText([{ type: "text", value: "\u2060 " }, ...p.children]);
        return;
      }
    }
  };

  const cleanChildren = (n: MdNode): MdNode[] => {
    const kids = n.children ?? [];
    let out: MdNode[] = [];
    for (let i = 0; i < kids.length; i++) {
      let k = kids[i];
      // an attribute block right after a link, an image or a code span (pandoc's link_attributes,
      // inline_code_attributes): removed
      const prev = kids[i - 1];
      if (k.type === "text" && prev && ["link", "linkReference", "image", "imageReference", "inlineCode"].includes(prev.type) && (k.value ?? "").startsWith("{")) {
        k = { ...k, value: stripLeadingAttr(k.value ?? "") };
        dropped.attributes++;
      }
      out.push(...clean(k, n));
    }
    out = joinText(out); // before the attribute rules below: they judge what will stand side by side
    // a heading's trailing attribute block (pandoc's header_attributes)
    if (n.type === "heading") {
      const lastText = [...out].reverse().find((x) => x.type === "text");
      if (lastText && out[out.length - 1] === lastText && /\}\s*$/.test(lastText.value ?? "")) {
        const v = lastText.value!;
        const open = v.lastIndexOf("{");
        lastText.value = open >= 0 ? v.slice(0, open).replace(/\s+$/, "") : v.replace(/\}\s*$/, "");
        dropped.attributes++;
      }
    }
    // the same after the cleaning (a dropped link's text can now precede a brace)
    for (let i = 1; i < out.length; i++) {
      if (out[i].type === "text" && ["link", "image", "inlineCode"].includes(out[i - 1].type) && (out[i].value ?? "").startsWith("{")) {
        out[i] = { ...out[i], value: stripLeadingAttr(out[i].value ?? "") };
      }
    }
    out = joinText(out); // what the two rules above cut can leave an empty text
    // the text that ends a block: what a reader reads on into, and a caption's own attribute block (a heading's was cut above)
    const last = out[out.length - 1];
    if (last?.type === "text") {
      const whole = out.length === 1 && n.type === "paragraph" && /^\s*\{/.test(last.value!);
      const caption = n.type === "paragraph" && /^\s*(?:table)?\s*:/i.test(toText({ type: "paragraph", children: out }));
      last.value = noAttrEnd(last.value!, { caption, runsOn: whole || n.type === "tableCell" });
    }
    return out;
  };

  const root: MdNode = { type: "root", children: cleanChildren(tree) };
  const steps = (n: MdNode) => {
    if (["paragraph", "heading", "table"].includes(n.type)) keepStep(n);
    else for (const k of n.children ?? []) steps(k);
  };
  steps(root);
  // every string the PDF will draw
  const gather = (n: MdNode) => {
    for (const v of [n.value, n.alt, n.title]) if (typeof v === "string" && v) text.push(v);
    for (const k of n.children ?? []) gather(k);
  };
  gather(root);
  return { tree: root, cited, markers, text: text.map((t) => [...markers.keys()].reduce((s, m) => s.replaceAll(m, ""), t)), dropped, images: [...images].map(([src, name]) => ({ src, name })) };
}

// ── what pandoc's own reader and writer do to escaped text ──────────────────────────────────────────
// Two places where a text written with its escapes does not come out as that text (measured, pandoc 3.11):
//   - THE READER parses what stands between two carets TWICE, so there the escapes are undone and escaped text is
//     markup again: `x^!\[a\](http://host/x.png)^` was an IMAGE, which pandoc fetched and embedded (round 5);
//     `^\[a\](..)^` a link, and so on. No other construct does it (RB-27 holds every one of them to it);
//   - THE MARKDOWN WRITER (raw_tex off, as the md format has it) writes a backslash of the text once: before a letter
//     that is a raw TeX command to its reader, and before punctuation it DROPS the character that follows. Handed
//     two it writes two, and every reader reads one.
// So, in the cleaned tree, a pair of carets pandoc would read as a superscript stays one - with its text's escapes
// written so that they outlive both parses, or as it is where nothing in it is escaped - and every other caret is
// escaped.
//
// AND EVERY BACKSLASH OF THE TEXT IS WRITTEN AS TWO, whatever follows it (rw-export-no-fetch). An escape is right only
// if the character before it cannot turn it round: after a single backslash the `\^` written for a caret is an escaped
// backslash and a LIVE caret. The serialiser doubles a backslash only where it sees punctuation after it, and it does
// not see what a mark, a citation or the next node will become; doubled always, a run of them is even and nothing after
// it is touched. pandoc reads two as one. Where markdown is written, there are four: two for the reader, and each of
// what it reads once more for the writer.
//
// Each of these characters is carried through the serialiser by a MARK: one symbol the note does not contain, a
// symbol because the characters are punctuation themselves (beside an emphasis the serialiser writes a LETTER as an
// entity), and one, so that a table's rows keep their length.
const IN_SUPER = "\\`*_[]{}<>$@&!~#"; // what an escape is written for, or what would start markup without one
function unused(tree: MdNode, n: number): string[] {
  const has = new Set(JSON.stringify(tree)), out: string[] = [];
  for (const [from, to] of [[0x2e00, 0x2e5d], [0x2800, 0x28ff], [0x2300, 0x23ff], [0x2500, 0x25ff]]) {
    for (let c = from; c <= to && out.length < n; c++) {
      const x = String.fromCharCode(c);
      if (/[\p{P}\p{S}]/u.test(x) && !has.has(x)) out.push(x);
    }
  }
  if (out.length < n) throw new TooComplex("the number of different rare symbols", has.size, has.size - 1);
  return out;
}
// Is this text, written without a single escape, that same text to a markdown reader (the note's parser, and what only
// pandoc reads as markup: a citation, maths, a subscript, a tag, an entity, TeX)?
function readsPlain(x: string): boolean {
  if (/[\\@`]|\$.*\$|~.*~|<[A-Za-z\/!?]|&#?[A-Za-z0-9]+;/.test(x)) return false;
  const p = parseMarkdown(`a${x}a`).children ?? [], t = p[0]?.children ?? [];
  return p.length === 1 && t.length === 1 && t[0].type === "text" && t[0].value === `a${x}a`;
}
// Marks the tree; the function it returns puts the marks' text into the serialised markdown.
export function carryText(tree: MdNode, toMarkdownFormat: boolean): (s: string) => string {
  const [slash, keep, literal, ...supers] = unused(tree, 3 + IN_SUPER.length);
  const three = "\\\\\\"; // an escaped escape: the first parse leaves `\x`, the second x
  const back = new Map([[slash, "\\".repeat(toMarkdownFormat ? 4 : 2)], [keep, "^"], [literal, "\\^"]]);
  [...IN_SUPER].forEach((c, i) => back.set(supers[i], c === "\\" ? "\\".repeat(4) : three + c));
  const inSuper = (s: string) => [...s].map((c) => IN_SUPER.includes(c) ? supers[IN_SUPER.indexOf(c)] : c).join("");
  // the siblings between two carets, written: nothing in it may depend on an escape or an entity
  const plain = (kids: MdNode[]) => {
    const w = serialiseMarkdown({ type: "root", children: [{ type: "paragraph", children: kids }] }).replace(/\n$/, "")
      .replace(/\\&(?!#?[A-Za-z0-9]+;)/g, "&"); // (an address's `&` that begins no entity)
    return w !== "" && !/[\\\s^]|&#?[A-Za-z0-9]+;/.test(w);
  };
  const walk = (n: MdNode) => {
    const kids = n.children ?? [];
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (k.type === "image" && k.alt) k.alt = k.alt.replaceAll("^", literal);
      if (k.type !== "text" || !k.value?.includes("^")) continue;
      // within one text. Where markdown is written, only around a text that is plain even without its escapes: the writer
      // writes them for ONE parse, and pandoc's reader, parsing twice, would read `\d` as TeX, `*a*` as emphasis and
      // `[a](u)` as a link. Around any other text the carets are text there
      k.value = k.value.replace(/\^([^\s^]+)\^/g, (m, x) => toMarkdownFormat && !readsPlain(x) ? m : keep + inSuper(x) + keep);
      // from this text's last caret over whole nodes to a later text's first
      const at = k.value.lastIndexOf("^");
      const j = at < 0 ? -1 : kids.findIndex((x, q) => q > i && x.type === "text" && !!x.value?.includes("^"));
      if (j > i) {
        const head = k.value.slice(at + 1), z = kids[j].value!, to = z.indexOf("^");
        const between = [{ type: "text", value: head }, ...kids.slice(i + 1, j), { type: "text", value: z.slice(0, to) }].filter((x) => x.type !== "text" || x.value);
        if (plain(between)) {
          k.value = k.value.slice(0, at) + keep + head;
          kids[j].value = z.slice(0, to) + keep + z.slice(to + 1);
        }
      }
      k.value = k.value.replaceAll("^", literal);
    }
    for (const k of kids) walk(k);
    for (const k of kids) {
      if (k.type === "text") k.value = k.value!.replaceAll("\\", slash);
      if (k.type === "image" && k.alt) k.alt = k.alt.replaceAll("\\", slash);
    }
  };
  walk(tree);
  const marks = new RegExp(`[${[...back.keys()].join("")}]`, "g");
  return (s) => s.replace(marks, (m) => back.get(m)!);
}
export const doubleBackslashes = (s: string) => s.replaceAll("\\", "\\\\"); // a reference's fields: JSON, no escapes

// ── the output check (the MD export, read back by the same parser) ───────────────────────────────
// What a markdown reader could still build from the produced MD: a link, image or definition with
// an unsafe target, a raw HTML node, an attribute block (after a link, an image or a code span; a
// heading's trailing one; a fenced code info string with a brace; a bracketed span), a fenced-div
// line, or a raw-TeX command outside code and math. The first offence is returned, or null.
// rw-md-fence-linebreaks: this is the cheap FIRST pass, by another parser and by patterns, and it is known to
// miss what they cannot see (a fence in a container, a caption, `{..}` after plain text, a lone CR before an
// attribute); the check that decides is pandoc's own reading (pandoc_read.ts).
export function markdownOffence(md: string): string | null {
  const tree = parseMarkdown(md);
  const codeLines = new Set<number>();
  let found: string | null = null;
  const visit = (n: MdNode, parent: MdNode | null, i: number) => {
    if (found) return;
    const s = n.position?.start, e = n.position?.end;
    if (["code", "math", "inlineCode", "inlineMath"].includes(n.type) && s && e) for (let l = s.line; l <= e.line; l++) codeLines.add(l);
    if ((n.type === "link" || n.type === "definition") && !safeTarget(n.url ?? "")) found = `a link to '${n.url}'`;
    else if (n.type === "image" && !safeTarget(n.url ?? "", true)) found = `an image from '${n.url}'`;
    else if (n.type === "html") found = `raw HTML '${(n.value ?? "").slice(0, 60)}'`;
    else if (n.type === "code" && /[{}]/.test(`${n.lang ?? ""} ${n.meta ?? ""}`)) found = `a code block attribute '${n.lang ?? ""} ${n.meta ?? ""}'`;
    else if (n.type === "text" && parent && i > 0 && ["link", "image", "inlineCode", "linkReference", "imageReference"].includes(parent.children![i - 1].type) && (n.value ?? "").startsWith("{")) {
      found = `an attribute block '${(n.value ?? "").slice(0, 60)}'`;
    } else if (n.type === "heading" && /\}\s*$/.test(toText(n))) found = `a heading attribute block '${toText(n).slice(-60)}'`;
    else if (n.type === "text" && s && e) {
      const raw = md.slice(s.offset, e.offset);
      if (/(?<!\\)\]\{/.test(raw)) found = `a bracketed span '${raw.slice(0, 60)}'`;
      else if (/(?<!\\)\\[A-Za-z]{2,}/.test(raw)) found = `a raw TeX command '${/(?<!\\)\\[A-Za-z]+/.exec(raw)![0]}'`;
    }
    (n.children ?? []).forEach((k, j) => visit(k, n, j));
  };
  visit(tree, null, 0);
  if (found) return found;
  // A fenced div is pandoc's own reference list (citeproc's `#refs` and `.csl-entry` divs, the MD
  // writer keeps fenced_divs on so that a note's `:::` text is escaped): an opening fence may carry
  // only ids, classes and the CSL spacing keys; anything else is an attribute a reader would apply.
  //
  // rw-md-fence-linebreaks: the lines are cut where the READERS cut them, and a line is tested whole.
  // The pass used to split on LF and test with a pattern ending in `(.*)$`, but `.` does not match CR,
  // U+2028 or U+2029, so a fence line holding one (and every line of a CRLF file) was never reported.
  // Two readers, two views (measured with pandoc 3.11):
  //   - CommonMark, and the parser here: a line ends at LF, CR or CRLF and nothing else (U+2028, U+2029,
  //     U+0085, form feed and vertical tab stay inside the line). These lines carry the parser's line
  //     numbers, which is how a fence inside a code block is skipped (codeLines).
  //   - pandoc: CRLF is one break and a lone CR is DELETED, so `:` CR `:: {onclick=..}` is a fence for
  //     it, and so is `:::` CR `{onclick=..}`. A pandoc line is the parser's lines joined across each
  //     lone CR; it is skipped only when every parser line it holds is code.
  // The rest of a fence line is `[^]*`: whatever it holds is judged by inertDivAttributes.
  const lines: string[] = [], seps: string[] = [];
  md.split(/(\r\n|\r|\n)/).forEach((x, i) => (i % 2 ? seps.push(x) : lines.push(x)));
  const fenceOffence = (line: string): string | null => {
    const m = /^[\s\u0085]{0,3}:{3,}([^]*)$/.exec(line);
    return m && !inertDivAttributes(m[1]) ? `a fenced div '${line.slice(0, 60)}'` : null;
  };
  let joined = "", parts = 0, allCode = true;
  for (let l = 0; l < lines.length; l++) {
    const code = codeLines.has(l + 1);
    if (!code) {
      const f = fenceOffence(lines[l]);
      if (f) return f;
    }
    joined += lines[l];
    parts++;
    allCode = allCode && code;
    if (seps[l] === "\r") continue; // pandoc deletes this CR: the next line continues this one
    if (parts > 1 && !allCode) {
      const f = fenceOffence(joined);
      if (f) return f;
    }
    joined = "";
    parts = 0;
    allCode = true;
  }
  return null;
}

function inertDivAttributes(rest: string): boolean {
  const r = rest.trim().replace(/:+$/, "").trim();
  if (r === "" || /^[A-Za-z][\w-]*$/.test(r)) return true; // a closing fence, or one class
  const m = /^\{([^{}]*)\}$/.exec(r);
  if (!m) return false;
  return m[1].trim().split(/\s+/).every((t) => /^[#.][A-Za-z][\w:.-]*$/.test(t) || /^(entry-spacing|line-spacing)="[0-9]+"$/.test(t));
}

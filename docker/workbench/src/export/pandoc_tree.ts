// The MD export's last check, the rules (rw-md-fence-linebreaks): what pandoc's OWN readers make of the
// written file, as a parsed document. PURE: no file, no process (pandoc_read.ts runs pandoc; this runs in
// a judge worker). Two rounds of patterns over the text were beaten - a character `.` does not match, a
// fence behind a quote marker, a table's caption, a plain sentence before `{..}` - because each guessed how
// a reader would read; here the reader has already said.
//
// FAIL CLOSED, by shape: every node kind of pandoc-types 1.23 is listed below with the shape its content
// must have, and everything in it is walked (table cells, captions, footnotes, definition lists, citations,
// image texts). A kind that is not listed, or a listed one of another shape, is an offence. So are:
//   - document metadata of any key: the exporter writes none (`---` and `%` lines are written escaped);
//   - an attribute (id, class, key) outside ALLOWED, per node kind;
//   - a raw block or raw inline, but for oneLetterTex;
//   - a link or image target targets.ts safeTarget refuses.
//
// ALLOWED is what the exporter and citeproc write, found by reading back every fixture, the three
// registered styles and the generated ordinary notes (findings rw-md-fence-linebreaks lists each source):
//   Link       class `uri` (`<https://..>`; the vancouver and apa DOIs) and `email` (`<me@..>`), put there
//              by pandoc's markdown reader itself
//   CodeBlock  one class, a plain language name (targets.ts LANG, the rule the cleaning keeps a name by)
//   Span       class `emoji` with `data-emoji="name"`: commonmark_x's reading of `:smile:`
//   Div        citeproc's reference list - `#refs`, `#ref-..`, `references csl-bib-body hanging-indent`,
//              `csl-entry`, entry-spacing / line-spacing numbers - for a format row that writes divs (the
//              registered one does not); and ONE plain class alone, no id, no key, as a code block's language:
//              commonmark_x reads a plain code block that follows a list and a table as the list's text, so a
//              code sample's `::: note` is a div for it (found by the generated ordinary notes)
// Header ids are not here: the readers run without auto_identifiers, so an id a header has was written.
import { LANG, safeTarget } from "./targets.ts";

// deno-lint-ignore no-explicit-any
type J = any;

export class Unreadable extends Error {}
const bad = (what: string) => new Unreadable(what);

interface Allow { id?: RegExp; classes?: RegExp; maxClasses?: number; keys?: Record<string, RegExp> }
export const ALLOWED: Record<string, Allow> = {
  Link: { classes: /^(uri|email)$/, maxClasses: 1 },
  CodeBlock: { classes: LANG, maxClasses: 1 },
  Span: { classes: /^emoji$/, maxClasses: 1, keys: { "data-emoji": /^[A-Za-z0-9_+-]{1,64}$/ } },
  Div: {
    id: /^(refs|ref-[\w:.-]{1,200})$/,
    classes: /^(references|csl-bib-body|hanging-indent|csl-entry)$/,
    keys: { "entry-spacing": /^[0-9]{1,3}$/, "line-spacing": /^[0-9]{1,3}$/ },
  },
};

// A backslash and ONE letter written as text (`D:\a`): the MD writer leaves it as it is and pandoc's
// markdown reader calls it a raw TeX command. One-letter commands are TeX's accents: they name no file and
// run nothing. The same line as markdownOffence's (a name of two letters or more is refused), on all that the
// reader took with it (`\x{y}`), and no `^^` in it (TeX's own escape, which could spell a longer name).
export const oneLetterTex = (s: string) => /^\\[A-Za-z]/.test(s) && !/\\[A-Za-z]{2}|\^\^/.test(s);

const PLAIN_CLASS = /^[A-Za-z][\w-]{0,39}$/;

const show = (s: unknown) => String(s).replace(/\s+/g, " ").slice(0, 60);

function attrOffence(kind: string, a: J): string | null {
  if (!Array.isArray(a) || a.length !== 3 || typeof a[0] !== "string" || !Array.isArray(a[1]) || !Array.isArray(a[2])) throw bad(`the attributes of a ${kind}`);
  const [id, classes, keys] = a;
  if (!id && !classes.length && !keys.length) return null;
  const ok = Object.hasOwn(ALLOWED, kind) ? ALLOWED[kind] : {};
  for (const kv of keys) {
    if (!Array.isArray(kv) || kv.length !== 2 || typeof kv[0] !== "string" || typeof kv[1] !== "string") throw bad(`the attributes of a ${kind}`);
    const rule = ok.keys && Object.hasOwn(ok.keys, kv[0]) ? ok.keys[kv[0]] : null;
    if (!rule || !rule.test(kv[1])) return `an attribute '${show(kv[0])}=${show(kv[1])}' on a ${kind}`;
  }
  if (kind === "Div" && !id && !keys.length && classes.length === 1 && PLAIN_CLASS.test(classes[0])) return null;
  if (classes.length > (ok.maxClasses ?? Infinity)) return `the classes '${show(classes.join(" "))}' on a ${kind}`;
  for (const c of classes) if (typeof c !== "string" || !ok.classes?.test(c)) return `a class '${show(c)}' on a ${kind}`;
  if (id && !ok.id?.test(id)) return `an id '${show(id)}' on a ${kind}`;
  return null;
}

// The document, walked in reading order without recursion (nesting is the note's). Returns the first
// offence, or null; throws Unreadable for anything that is not a pandoc document of the known shape.
export function treeOffence(doc: J): string | null {
  if (!doc || typeof doc !== "object" || !Array.isArray(doc["pandoc-api-version"]) || !Array.isArray(doc.blocks) || !doc.meta || typeof doc.meta !== "object" || Array.isArray(doc.meta)) {
    throw bad("a document");
  }
  const v = doc["pandoc-api-version"];
  if (v[0] !== 1 || v[1] !== 23) throw bad(`document version ${v.join(".")} (known: 1.23)`);
  if (Object.keys(doc).some((k) => !["pandoc-api-version", "meta", "blocks"].includes(k))) throw bad("a document part");
  const meta = Object.keys(doc.meta);
  if (meta.length) return `document metadata '${show(meta[0])}'`;

  type Kind = "block" | "inline";
  const stack: [Kind, J][] = [];
  let next: [Kind, J][] = []; // what the node being read holds, in reading order
  const many = (kind: Kind, xs: J, where: string) => {
    if (!Array.isArray(xs)) throw bad(where);
    for (const x of xs) next.push([kind, x]);
  };
  const lists = (xs: J, where: string) => {
    if (!Array.isArray(xs)) throw bad(where);
    for (const x of xs) many("block", x, where);
  };
  const shape = (c: J, n: number, kind: string) => {
    if (!Array.isArray(c) || c.length !== n) throw bad(`the content of a ${kind}`);
    return c;
  };
  const text = (x: J, kind: string): string => {
    if (typeof x !== "string") throw bad(`the text of a ${kind}`);
    return x;
  };
  const none = (n: J) => {
    if (n.c !== undefined) throw bad(`the content of a ${n.t}`);
    return null;
  };
  const raw = (n: J) => {
    const [format, s] = shape(n.c, 2, n.t);
    if (n.t === "RawInline" && format === "tex" && oneLetterTex(text(s, n.t))) return null;
    return `${n.t === "RawBlock" ? "a raw block" : "raw text"} (${show(format)}) '${show(text(s, n.t))}'`;
  };
  const target = (n: J, image: boolean) => {
    const [a, kids, t] = shape(n.c, 3, n.t);
    const [url, title] = shape(t, 2, n.t);
    text(title, n.t);
    const o = attrOffence(n.t, a);
    if (o) return o;
    if (!safeTarget(text(url, n.t), image)) return `${image ? "an image from" : "a link to"} '${show(url)}'`;
    many("inline", kids, n.t);
    return null;
  };
  const caption = (c: J, kind: string) => {
    const [short, long] = shape(c, 2, kind);
    if (short !== null) many("inline", short, kind);
    many("block", long, kind);
  };
  const rows = (xs: J): string | null => {
    if (!Array.isArray(xs)) throw bad("the rows of a Table");
    for (const r of xs) {
      const [ra, cells] = shape(r, 2, "Table");
      const o = attrOffence("Table row", ra);
      if (o) return o;
      if (!Array.isArray(cells)) throw bad("the cells of a Table");
      for (const cell of cells) {
        const [ca, , , , blocks] = shape(cell, 5, "Table");
        const p = attrOffence("Table cell", ca);
        if (p) return p;
        many("block", blocks, "Table");
      }
    }
    return null;
  };

  const BLOCK: Record<string, (n: J) => string | null> = {
    Plain: (n) => (many("inline", n.c, "Plain"), null),
    Para: (n) => (many("inline", n.c, "Para"), null),
    LineBlock: (n) => {
      if (!Array.isArray(n.c)) throw bad("the content of a LineBlock");
      for (const l of n.c) many("inline", l, "LineBlock");
      return null;
    },
    CodeBlock: (n) => (text(shape(n.c, 2, "CodeBlock")[1], "CodeBlock"), attrOffence("CodeBlock", n.c[0])),
    RawBlock: raw,
    BlockQuote: (n) => (many("block", n.c, "BlockQuote"), null),
    OrderedList: (n) => (lists(shape(n.c, 2, "OrderedList")[1], "OrderedList"), null),
    BulletList: (n) => (lists(n.c, "BulletList"), null),
    DefinitionList: (n) => {
      if (!Array.isArray(n.c)) throw bad("the content of a DefinitionList");
      for (const item of n.c) {
        const [term, defs] = shape(item, 2, "DefinitionList");
        many("inline", term, "DefinitionList");
        lists(defs, "DefinitionList");
      }
      return null;
    },
    Header: (n) => (many("inline", shape(n.c, 3, "Header")[2], "Header"), attrOffence("Header", n.c[1])),
    HorizontalRule: none,
    Table: (n) => {
      const [a, cap, , head, bodies, foot] = shape(n.c, 6, "Table");
      const o = attrOffence("Table", a);
      if (o) return o;
      caption(cap, "Table");
      const [ha, hr] = shape(head, 2, "Table");
      const h = attrOffence("Table head", ha) ?? rows(hr);
      if (h) return h;
      if (!Array.isArray(bodies)) throw bad("the bodies of a Table");
      for (const b of bodies) {
        const [ba, , r1, r2] = shape(b, 4, "Table");
        const p = attrOffence("Table body", ba) ?? rows(r1) ?? rows(r2);
        if (p) return p;
      }
      const [fa, fr] = shape(foot, 2, "Table");
      return attrOffence("Table foot", fa) ?? rows(fr);
    },
    Figure: (n) => {
      const [a, cap, blocks] = shape(n.c, 3, "Figure");
      caption(cap, "Figure");
      many("block", blocks, "Figure");
      return attrOffence("Figure", a);
    },
    Div: (n) => (many("block", shape(n.c, 2, "Div")[1], "Div"), attrOffence("Div", n.c[0])),
  };
  const styled = (n: J) => (many("inline", n.c, n.t), null);
  const INLINE: Record<string, (n: J) => string | null> = {
    Str: (n) => (text(n.c, "Str"), null),
    Emph: styled, Underline: styled, Strong: styled, Strikeout: styled, Superscript: styled, Subscript: styled, SmallCaps: styled,
    Quoted: (n) => (many("inline", shape(n.c, 2, "Quoted")[1], "Quoted"), null),
    Cite: (n) => {
      const [cites, kids] = shape(n.c, 2, "Cite");
      if (!Array.isArray(cites)) throw bad("the citations of a Cite");
      for (const c of cites) {
        if (!c || typeof c !== "object") throw bad("the citations of a Cite");
        many("inline", c.citationPrefix, "Cite");
        many("inline", c.citationSuffix, "Cite");
      }
      many("inline", kids, "Cite");
      return null;
    },
    Code: (n) => (text(shape(n.c, 2, "Code")[1], "Code"), attrOffence("Code", n.c[0])),
    Space: none, SoftBreak: none, LineBreak: none,
    Math: (n) => (text(shape(n.c, 2, "Math")[1], "Math"), null),
    RawInline: raw,
    Link: (n) => target(n, false),
    Image: (n) => target(n, true),
    Note: (n) => (many("block", n.c, "Note"), null),
    Span: (n) => (many("inline", shape(n.c, 2, "Span")[1], "Span"), attrOffence("Span", n.c[0])),
  };

  many("block", doc.blocks, "the document");
  for (;;) {
    for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]);
    next = [];
    const top = stack.pop();
    if (!top) return null;
    const [kind, n] = top;
    const table = kind === "block" ? BLOCK : INLINE;
    if (!n || typeof n !== "object" || typeof n.t !== "string") throw bad(`a ${kind}`);
    if (!Object.hasOwn(table, n.t)) return `a ${kind} of a kind the check does not know ('${show(n.t)}')`;
    const o = table[n.t](n);
    if (o) return o;
  }
}

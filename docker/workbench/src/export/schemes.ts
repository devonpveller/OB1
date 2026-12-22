// Text that names an unsafe URL scheme (rw-p6a-resolve attempt 3). PURE.
//
// Written as text, `javascript:...` is inert, but a reader that auto-links would make it a link, and
// the output verification (verify.ts) refuses these strings in every output. So no text the export
// writes carries one: the note's text, its code and math, its title and every reference field are
// defanged - the colon becomes `[:]`, the defanging convention, visibly. Invisible characters
// (zero-width, soft hyphen, BOM) between the letters do not hide a scheme from either side.
const I = "[\\u00ad\\u034f\\u180e\\u200b-\\u200f\\u2060-\\u2064\\ufeff]*";
const word = (w: string) => w.split("").join(I);
const SCHEME = `(?:${["javascript", "vbscript", "livescript"].map(word).join("|")})${I}\\s*${I}`;
const DATA = `${word("data")}${I}\\s*`;
const FILE = `${word("file")}${I}\\s*`;

// (an inline raster image, data:image/png|jpeg|gif|webp, is inert and may stay)
const MIME = "\\s*(?!image/(?:png|jpe?g|gif|webp)[;,])[a-z-]+/";
export const UNSAFE_SCHEME_TEXT = new RegExp(`${SCHEME}:|${DATA}:${MIME}|${FILE}:\\s*//`, "i");

// (built once: a dense note has a hundred thousand texts)
const DEFANG: [RegExp, string][] = [
  [new RegExp(`(${SCHEME}):`, "gi"), "$1[:]"],
  [new RegExp(`(${DATA}):(${MIME})`, "gi"), "$1[:]$2"],
  [new RegExp(`(${FILE}):(\\s*//)`, "gi"), "$1[:]$2"],
];
export const defang = (s: string) => s.includes(":") ? DEFANG.reduce((t, [re, to]) => t.replace(re, to), s) : s;

// Text (not code) never holds three colons in a row: pandoc's markdown writer does not escape a line of
// colons, and a reader with fenced divs would open a div - with attributes - on one (the MD export
// re-read by pandoc's default reader). A word joiner (U+2060, invisible, no glyph drawn) goes between
// the second and the third colon.
const WJ = String.fromCharCode(0x2060);
// rw-md-fence-linebreaks: pandoc's reader DELETES a lone CR (CRLF is one line break), so `:` CR `:: {..}`
// is a fence for it. A run is therefore judged with CRs ignored: the joiner goes after the second colon
// of any three that only CRs separate, and the CRs stay where they were.
export const noColonRuns = (s: string) => s.replace(/(:\r*:)(?=\r*:)/g, "$1" + WJ);

// Text (not code) never opens an attribute block (rw-md-fence-linebreaks, test 1 and after). pandoc's
// markdown writer does not escape a `{` in text, and a reader gives the attributes of `{onclick=".."}` to
// what stands before it, so a plain sentence `hello {onclick="x"}` came back as an active element. A word joiner
// goes after a `{` that a reader takes for one, and only there (measured with pandoc 3.11, 61 forms in four
// places: md_readback_test.ts RB-20); template text such as `{{ .Values.x }}`, `{# note #}` or `{#if x}` keeps its
// bytes. There are two readers' grammars:
//   ANYWHERE  commonmark_x, on any text, over spaces and line ends: `#id`, `.class`, `key=value`, `key="value"`,
//             a space between them;
//   AT_END    pandoc's markdown, only for the braces that END a table's caption (or a heading, whose are cut): names may hold `.`
//             and `:`, a value may be empty or in single quotes, no space is needed between them, and `-`.
// (A name that begins with `_` is not here: the writer escapes that character.)
const ANYWHERE = /\s*(?:[#.][\p{L}\p{N}_-]+|[A-Za-z:][\w:.-]*=(?:"[^"]*"|[^\s"'=<>`}]+))(?=[\s}]|$)/uy;
const AT_END = /\s*(?:[#.][\p{L}\p{N}_:.-]+|-|[\p{L}:][\p{L}\p{N}_:.-]*=(?:"[^"]*"|'[^']*'|[^\s}]*))/uy;
const QUOTE_LEFT_OPEN = /\s*[A-Za-z:][\w:.-]*="[^"]*$/y; // it may close in another node of the text
// `cut`: also where the text ends before the braces do and the reader reads on.
function takes(s: string, at: number, one: RegExp, cut: boolean): boolean {
  let i = at, n = 0;
  for (;; n++) {
    one.lastIndex = i;
    if (!one.test(s)) break;
    i = one.lastIndex;
  }
  QUOTE_LEFT_OPEN.lastIndex = i;
  if (QUOTE_LEFT_OPEN.test(s)) return true;
  const rest = /\s*(\}?)/y;
  rest.lastIndex = i;
  const m = rest.exec(s)!;
  return m[1] === "}" ? n > 0 : cut && rest.lastIndex === s.length;
}
export const noAttrOpen = (s: string) => s.includes("{") ? s.replace(/\{/g, (m, at) => takes(s, at + 1, ANYWHERE, false) ? m + WJ : m) : s;
// The text that ends a block. `caption`: a paragraph that is a table's caption, whose last braces
// are read by AT_END. `runsOn`: a paragraph that is nothing but the opening of a block (commonmark_x reads that on
// over the blank line, into the next paragraph) or a table's cell (without simple tables, into the next row's).
export function noAttrEnd(s: string, { caption = false, runsOn = false }): string {
  const at = s.lastIndexOf("{");
  if (at < 0 || s[at + 1] === WJ) return s;
  const guard = (caption && /[^}]\}\s*$/.test(s) && takes(s, at + 1, AT_END, false)) || (runsOn && takes(s, at + 1, ANYWHERE, true));
  return guard ? s.slice(0, at + 1) + WJ + s.slice(at + 1) : s;
}

// Where a reader WITHOUT maths (commonmark, the base of most viewers) takes a `<` in the maths' source for markup
// (round 4: `$a<b onclick="x">$` is text and a live tag to it): `mark` goes after that `<`, and only there. The
// forms are CommonMark's own (measured: md_readback_test.ts RB-23):
//   - a whole tag, closing tag, comment, processing instruction, declaration or CDATA section;
//   - a tag cut off inside a quoted value (`$a<b x="$ .. `: it closes later in the paragraph, if at all);
//   - at the start of a line, what opens an HTML block, closed or not;
//   - an autolink whose target `unsafe` refuses.
// Anything else (`a<b`, `a<b, c>d`, `x<y z`, `n<!m`) keeps its bytes.
const ATTR = "(?:\\s+[A-Za-z_:][\\w.:-]*(?:\\s*=\\s*(?:[^\\s\"'=<>`]+|'[^']*'|\"[^\"]*\"))?)";
const MARKUP = new RegExp(`<(?:[A-Za-z][A-Za-z0-9-]*${ATTR}*\\s*/?>|/[A-Za-z][A-Za-z0-9-]*\\s*>|!--[^]*?-->|\\?[^]*?\\?>|![A-Za-z]+\\s[^>]*>|!\\[CDATA\\[[^]*?\\]\\]>` +
  `|[A-Za-z][A-Za-z0-9-]*${ATTR}*\\s+[A-Za-z_:][\\w.:-]*\\s*=\\s*(?:"[^"]*|'[^']*)$)`, "y");
const HTML_BLOCK = new RegExp("<(?:(?:script|pre|style|textarea)(?:\\s|>)|!--|\\?|![A-Za-z]|!\\[CDATA\\[|/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|" +
  "h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\\s|/?>))", "iy");
const AUTOLINK = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/y;
export function spaceTags(s: string, display: boolean, unsafe: (target: string) => boolean): string {
  if (!s.includes("<")) return s;
  const last = Math.max(s.lastIndexOf(">"), s.lastIndexOf('"'), s.lastIndexOf("'")); // no whole or cut-off form begins after it
  const next = s + (display ? "\n" : "$"); // what stands after it in the file
  const at = (re: RegExp, i: number, t = s) => (re.lastIndex = i, re.exec(t));
  return s.replace(/</g, (m, i) => {
    const line = s.slice(s.lastIndexOf("\n", i) + 1, i), starts = /^ {0,3}$/.test(line) && (display || s.lastIndexOf("\n", i) >= 0);
    if (starts && at(HTML_BLOCK, i, next)) return "< ";
    if (i >= last) return m;
    const link = at(AUTOLINK, i);
    return at(MARKUP, i) || (link && unsafe(link[1])) ? "< " : m;
  });
}

// The same for TEXT, where every reader of the four sees `\<` as an escape but in one place: a bare address, which
// gfm makes a link that takes in the backslash. A joiner goes after a `<` there that would open a tag.
export const noTagInAddress = (s: string) =>
  s.includes("<") ? s.replace(/((?::\/\/|www\.|@|mailto:|xmpp:)[^\s<]*)<(?=[A-Za-z\/!?])/gi, "$1<" + WJ) : s;

// A CSL string keeps citeproc's own tags (csl.ts), and a tag that prints nothing (`<span class="nocase">`)
// joins its neighbours when the reference is written: the two guards look through tags. A `{` that ends a
// field is guarded too (the next field is not in sight).
const TAGS = "(?:\\r|<[^<>]*>)*";
export function guardAcrossTags(s: string): string {
  const t = s.replace(new RegExp(`(:${TAGS}:)(?=${TAGS}:)`, "g"), "$1" + WJ);
  return t.replace(/\{/g, (m, at) => {
    const rest = t.slice(at + 1, at + 4000).replace(/<[^<>]*>/g, ""); // no field needs more to be judged
    return takes(rest, 0, ANYWHERE, true) ? m + WJ : m;
  });
}

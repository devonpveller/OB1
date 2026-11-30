// The one-source screen's pure rules (rwr-source). No network, no DOM, nothing stored.
//
// What the reader route gives (rwr-source-reader-api) and what that means for the page:
//  - the text arrives as CHUNKS in order, each with the claims found in it. A claim carries a `span` (a character range of the chunk's
//    own text) only when its own words are found there verbatim; a claim placed by word overlap has none; a claim found in no chunk is
//    `unplaced`. The page underlines a span, marks the chunk for a claim without one, and lists the unplaced ones - none is dropped.
//  - consecutive chunks overlap (the chunker carries up to 150 characters of the one above into the next), so the start of a chunk
//    repeats the end of the one above. The page shows that part dim ("also in the part above") instead of reading it twice.
//  - a chunk's text is the source text with each paragraph break turned into a space, so words taken across a break are not the
//    source's own words: a cite of them is refused when it is placed. The page cites a section by its opening sentence (one unit of
//    the chunker, never across a break) and a person's selection as selected, saying so.

export type Span = { start: number; end: number };
export type ReaderClaim = { claimId: string; text: string; edge: string; tag: string; status: string; span: Span | null; overlap: number | null };
export type ReaderChunk = { idx: number; content: string; section: string | null; claims: ReaderClaim[] };
export type ReaderSection = { name: string; level: number; firstChunk: number | null };

export const QUOTE_MAX = 4000; // the queue's limit, in characters (code points)
export const SECTION_QUOTE_MAX = 400; // a section cite is its opening sentence, never more than this
export const OVERLAP_MIN = 20; // a shorter repeat is a coincidence, not the chunker's carry
export const OVERLAP_MAX = 300;

// ---- underlines ----
export type Piece = { text: string; claims: string[]; dim: boolean };

export const validSpan = (s: Span | null, len: number): s is Span =>
  !!s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.end > s.start && s.end <= len;

// The chunk's text cut where a span starts or ends (and where the part shared with the chunk above ends). Each piece names the
// claims whose span covers it, in the order their spans start. A span that is not a clean range of the text is ignored: the page
// never cuts, shifts or throws on a number it cannot trust.
export function pieces(content: string, claims: ReaderClaim[], ov: number): Piece[] {
  const len = content.length;
  const spans = claims.filter((c) => validSpan(c.span, len)).map((c, i) => ({ id: c.claimId, start: c.span!.start, end: c.span!.end, i }));
  spans.sort((a, b) => a.start - b.start || a.i - b.i);
  const dimTo = Number.isInteger(ov) && ov > 0 ? Math.min(ov, len) : 0;
  const cuts = new Set<number>([0, len]);
  if (dimTo > 0) cuts.add(dimTo);
  for (const s of spans) { cuts.add(s.start); cuts.add(s.end); }
  const at = [...cuts].sort((a, b) => a - b);
  const out: Piece[] = [];
  for (let k = 0; k + 1 < at.length; k++) {
    const a = at[k], b = at[k + 1];
    if (b <= a) continue;
    out.push({ text: content.slice(a, b), claims: spans.filter((s) => s.start <= a && b <= s.end).map((s) => s.id), dim: a < dimTo });
  }
  return out.length ? out : [{ text: content, claims: [], dim: false }];
}

// How many characters at the start of `cur` repeat the end of `prev` (the chunker's carry). 0 when it is not a real repeat.
export function overlapLen(prev: string, cur: string): number {
  const top = Math.min(prev.length, cur.length, OVERLAP_MAX);
  for (let k = top; k >= OVERLAP_MIN; k--) if (prev.endsWith(cur.slice(0, k))) return k;
  return 0;
}

// ---- cite exactly the part you mean ----
const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The words a section cite pins: the first sentence under the heading (as the chunker's own sentence unit, so it never runs across
// a paragraph break unless the paragraph has no full stop), at most SECTION_QUOTE_MAX characters, cut at a word; a heading with
// nothing after it pins the heading. null when the heading cannot be found in the chunk it falls in: nothing is guessed.
export function sectionCite(chunks: ReaderChunk[], sections: ReaderSection[], name: string): { section: string; quote: string } | null {
  const sec = sections.find((s) => s.name === name);
  if (!sec || sec.firstChunk === null) return null;
  const chunk = chunks.find((c) => c.idx === sec.firstChunk);
  if (!chunk) return null;
  const text = chunk.content;
  const mark = new RegExp("(^|\\s)#{1,6}[ \\t]+" + escapeRe(name)).exec(text);
  let end = -1;
  if (mark) end = mark.index + mark[0].length;
  else {
    const plain = text.indexOf(name);
    if (plain >= 0) end = plain + name.length;
  }
  if (end < 0) return null;
  const rest = text.slice(end).replace(/^\s+/, "");
  let quote = rest === "" ? name : (/^[\s\S]*?[.!?](?=\s|$)/.exec(rest)?.[0] ?? rest);
  if (quote.length > SECTION_QUOTE_MAX) {
    const cut = quote.slice(0, SECTION_QUOTE_MAX);
    const sp = cut.lastIndexOf(" ");
    quote = (sp > 0 ? cut.slice(0, sp) : cut).trimEnd();
  }
  return quote === "" ? null : { section: name, quote };
}

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
export function selectionCite(raw: string): { ok: true; quote: string } | { ok: false; why: string } {
  const quote = String(raw ?? "").trim();
  if (quote === "") return { ok: false, why: "Select the part of the text you want to cite." };
  if (Array.from(quote).length > QUOTE_MAX) return { ok: false, why: `That is more than ${QUOTE_MAX} characters. Select a shorter part.` };
  if (CONTROL.test(quote)) return { ok: false, why: "That selection holds a character that cannot be cited. Select a different part." };
  return { ok: true, quote };
}

// ---- where the person opened it from ----
export const OPENED_FROM: Record<string, string> = {
  library: "Library", search: "Search", home: "Home", document: "a document", research: "a research run", source: "another source",
};
// Only a known word is read from the address: it never carries a title, a path or a name.
export function openedFromOf(search: string): { key: string; label: string } {
  const v = new URLSearchParams(search).get("from") ?? "";
  return Object.prototype.hasOwnProperty.call(OPENED_FROM, v) ? { key: v, label: OPENED_FROM[v] } : { key: "library", label: OPENED_FROM.library };
}

// ---- plain words ----
export function edgeWords(edge: string): string {
  switch (edge) {
    case "states": return "This source states it";
    case "corroborates": return "This source backs it up";
    case "contradicts": return "This source disagrees with it";
    case "inferred_from": return "Inferred from this source";
    default: return "Linked to this source";
  }
}

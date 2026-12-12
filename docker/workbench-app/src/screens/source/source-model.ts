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
export type ReaderClaim = { claimId: string; text: string; edges: string[]; tag: string; status: string; span: Span | null; overlap: number | null };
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
// The cites are worked out from the source's OWN text (the page reads it), not from the chunks: a chunk is the text with paragraph
// breaks turned into spaces and its neighbours' words carried in, so words taken from it are not always the source's words, and a
// heading cannot be told from the words after it. The headings are parsed the way the server parses them (logic/source_reader.ts:
// a markdown heading line outside a code fence), and the reader's section LIST must agree with them name for name: section i is the
// i-th heading, never "the heading called X". If the two disagree nothing is cited (nothing is guessed).
const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/;
const FENCE = /^\s{0,3}(```|~~~)/;
const MAX_NAME = 200;
export type SectionCite = { section: string; quote: string };

// One entry per reader section, in order. A section's cite is the opening sentence of its first body line (so it is a piece of ONE
// line: never across a paragraph break, never across a heading, never into the next section); a section with no body line before the
// next heading pins its own heading words. The words are an exact substring of `text`.
export function sectionCites(text: string, sections: ReaderSection[]): (SectionCite | null)[] {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const heads: { name: string; line: number }[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (FENCE.test(line)) { fenced = !fenced; return; }
    if (fenced) return;
    const m = HEADING.exec(line);
    if (m && m[2].trim()) heads.push({ name: m[2].trim().slice(0, MAX_NAME), line: i });
  });
  if (heads.length !== sections.length || heads.some((h, i) => h.name !== sections[i].name)) return sections.map(() => null);
  return heads.map((h, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].line : lines.length;
    let first = "";
    for (let l = h.line + 1; l < end; l++) {
      const t = lines[l].trim();
      if (t !== "" && !FENCE.test(lines[l])) { first = t; break; }
    }
    let quote = first === "" ? h.name : (/^[\s\S]*?[.!?](?=\s|$)/.exec(first)?.[0] ?? first);
    if (quote.length > SECTION_QUOTE_MAX) {
      const cut = quote.slice(0, SECTION_QUOTE_MAX);
      const sp = cut.lastIndexOf(" ");
      quote = (sp > 0 ? cut.slice(0, sp) : cut).trimEnd();
    }
    return quote === "" ? null : { section: h.name, quote };
  });
}

// How many times these words occur in the text (overlapping ones too). The queue pins the FIRST one, so more than one is said aloud.
export function occurrences(text: string, words: string): number {
  if (!words) return 0;
  let n = 0;
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) n++;
  return n;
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
  library: "Library", search: "Search", home: "Home", document: "a document", research: "a research run", source: "another source", private: "Only me",
};
// Only a known word is read from the address: it never carries a title, a path or a name.
export function openedFromOf(search: string): { key: string; label: string } {
  const v = new URLSearchParams(search).get("from") ?? "";
  return Object.prototype.hasOwnProperty.call(OPENED_FROM, v) ? { key: v, label: OPENED_FROM[v] } : { key: "library", label: OPENED_FROM.library };
}

// ---- plain words ----
const EDGE_ORDER = ["states", "corroborates", "contradicts", "inferred_from"];
const EDGE_WORDS: Record<string, string> = {
  states: "This source states it", corroborates: "This source backs it up", contradicts: "This source disagrees with it", inferred_from: "Inferred from this source",
};
// One claim can reach a source by more than one edge (it can state AND be backed up): each is said once, in a fixed order.
export function edgeWords(edges: string[]): string {
  const known = EDGE_ORDER.filter((e) => edges.includes(e));
  if (known.length === 0) return "Linked to this source";
  return known.map((e, i) => (i === 0 ? EDGE_WORDS[e] : EDGE_WORDS[e][0].toLowerCase() + EDGE_WORDS[e].slice(1))).join("; ");
}

// ── the two badges (rwr-lib-saved-fid): Credibility is about the SOURCE (its rating); Currency is whether what it says still stands. ──
// Currency is read from the one thing the reader returns about it: the source's own `state`. The reader does not (yet) say a source was
// superseded or contradicted (rwr-shift-states-api), so this page names no such state: an active source is "Current"; a staged
// retraction is "Being retracted"; any other word the server sends is "Not known" (never a state this page made up).
export type Badge = { label: string; why: string };
export function currencyOf(state: string, reason: string | null): Badge {
  if (state === "active" || state === "current") return { label: "Current", why: "Nothing in the library marks this source as replaced or overturned. Newer versions are not tracked on this page yet." };
  if (state === "redaction") return { label: "Being retracted", why: `A retraction is staged for this source${reason ? `: ${reason}` : ""}. It is removed at the next compile.` };
  return { label: "Not known", why: "The server did not say whether what this source says still stands." };
}
export type QualityRead = { value: number | null; family: string; reason: string };
export function credibilityOf(q: QualityRead | null, opts: { isPrivate?: boolean; loading?: boolean; failed?: boolean } = {}): Badge {
  if (opts.isPrivate) return { label: "Not rated", why: "This source is not in the shared library, so it is not rated." };
  if (opts.loading) return { label: "Reading", why: "Reading the rating." };
  if (opts.failed) return { label: "Could not be read", why: "The rating could not be read. Reload the page to try again." };
  if (!q || q.value === null) return { label: "Not rated", why: "No rating is recorded for this source." };
  return { label: `${q.value.toFixed(2)}${q.family ? ` (${q.family})` : ""}`, why: q.reason || "No reason was recorded." };
}

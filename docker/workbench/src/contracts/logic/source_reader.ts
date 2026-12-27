// rwr-source-reader-api: the two derivations the reader needs, as pure functions.
//
// The database stores neither a section name nor a claim-to-passage link nor a quote span (see the findings):
//   source_chunks (source_id, idx, content, embedding)       - no heading, no offset
//   claim_sources (claim, source, edge_type, weight)         - the claim is tied to the source, never to a chunk
// So both are DERIVED, deterministically and with no model call, from the text itself:
//   sectionsFor - the markdown headings of the source text, and the heading in force at each chunk's start;
//   placeClaim  - the chunk a claim's own words are found in: verbatim (with a span) or by word overlap (no span).
// A span, when given, is a character range of THAT CHUNK'S content as returned (start inclusive, end exclusive).

export interface ReaderChunk {
  idx: number;
  content: string;
}
export interface SectionInfo {
  name: string;
  level: number;
  first_chunk_idx: number | null;
}
export interface Placement {
  idx: number;
  span: { start: number; end: number } | null;
  overlap: number; // the share of the claim's words found in the chunk (1 for a verbatim match)
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/;
const FENCE = /^\s{0,3}(```|~~~)/;
const MAX_NAME = 200;

// whitespace runs -> one space; returns the collapsed text and, for each original index, its collapsed index
function collapse(s: string): { text: string; at: number[] } {
  const at = new Array<number>(s.length + 1);
  let out = "";
  let space = true; // leading whitespace is dropped
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    at[i] = out.length;
    if (/\s/.test(ch)) {
      if (!space) {
        out += " ";
        space = true;
      }
    } else {
      out += ch;
      space = false;
    }
  }
  at[s.length] = out.length;
  return { text: out.trimEnd(), at };
}

export function sectionsFor(content: string, chunks: ReaderChunk[]): { sections: SectionInfo[]; chunkSection: (string | null)[] } {
  const text = String(content ?? "").replace(/\r\n/g, "\n");
  const col = collapse(text);
  // headings with their collapsed position, outside code fences
  const heads: { name: string; level: number; pos: number }[] = [];
  let off = 0;
  let fenced = false;
  for (const line of text.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    else if (!fenced) {
      const m = HEADING.exec(line);
      if (m && m[2].trim()) heads.push({ name: m[2].trim().slice(0, MAX_NAME), level: m[1].length, pos: col.at[off] });
    }
    off += line.length + 1;
  }
  // where each chunk starts in the collapsed text (chunks are slices of the text; consecutive chunks overlap)
  const starts: (number | null)[] = [];
  const lens: number[] = [];
  let cursor = 0;
  let last: number | null = null;
  for (const ch of chunks) {
    const c = collapse(ch.content).text;
    let p = c ? col.text.indexOf(c, cursor) : -1;
    if (p < 0 && c) p = col.text.indexOf(c); // the cursor lost its place (a repeated phrase earlier)
    starts.push(p < 0 ? null : p);
    lens.push(c.length);
    if (p >= 0) {
      last = p;
      cursor = p + 1;
    }
  }
  void last;
  const chunkSection: (string | null)[] = [];
  let carried: string | null = null;
  for (const s of starts) {
    if (s !== null) {
      let cur: string | null = null;
      for (const h of heads) if (h.pos <= s) cur = h.name;
      carried = cur;
    }
    chunkSection.push(carried);
  }
  const sections: SectionInfo[] = heads.map((h) => {
    let first: number | null = null;
    for (let i = 0; i < chunks.length; i++) {
      const s = starts[i];
      if (s !== null && s <= h.pos && h.pos < s + Math.max(1, lens[i])) {
        first = i;
        break;
      }
    }
    return { name: h.name, level: h.level, first_chunk_idx: first === null ? null : chunks[first].idx };
  });
  return { sections, chunkSection };
}

const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
const OVERLAP_FLOOR = 0.6;
const MIN_WORDS = 3;

export function placeClaim(claimText: string, chunks: ReaderChunk[]): Placement | null {
  const claim = String(claimText ?? "").trim();
  if (!claim || !chunks.length) return null;
  const re = new RegExp(claim.split(/\s+/).map(escapeRe).join("\\s+"), "iu");
  for (const ch of chunks) {
    const m = re.exec(ch.content);
    if (m) return { idx: ch.idx, span: { start: m.index, end: m.index + m[0].length }, overlap: 1 };
  }
  const want = [...new Set(words(claim))];
  if (want.length < MIN_WORDS) return null;
  let best: Placement | null = null;
  for (const ch of chunks) {
    const have = new Set(words(ch.content));
    const share = want.filter((w) => have.has(w)).length / want.length;
    if (share >= OVERLAP_FLOOR && (!best || share > best.overlap)) best = { idx: ch.idx, span: null, overlap: Math.round(share * 1000) / 1000 };
  }
  return best;
}

// rw-claim-read: the source's own words for one claim - a passage of at most QUOTE_MAX characters cut out of the chunk placeClaim
// puts the claim in (the reader's own placement, so both say the same passage). `exact` is true only when the chunk holds the
// claim word for word: placeClaim's verbatim match ignores case and the width of white space, and can begin or end inside a word
// or a number ("rates rose 5" in "rates rose 50"), so an occurrence counts only when it starts and ends on a word of its own.
export const QUOTE_MAX = 400;
export interface Quote {
  text: string;
  exact: boolean;
  passage: number; // the chunk's idx
}

// what may not lie directly before / after a word-for-word match: more of the same word or number (a hyphen, apostrophe,
// decimal point or comma that joins it to more), a sign or currency before a number, a unit mark after one
const GLUED_BEFORE = /[\p{L}\p{N}\p{M}_](?:[-\u2010\u2011'\u2019.,])?$/u;
const SIGN_BEFORE = /[-\u2212$\u20ac\u00a3]$/u;
const GLUED_AFTER = /^(?:[-\u2010\u2011'\u2019.,])?[\p{L}\p{N}\p{M}_]/u;

function wholeWords(content: string, start: number, end: number): boolean {
  const m = content.slice(start, end);
  const before = content.slice(Math.max(0, start - 3), start);
  const after = content.slice(end, end + 3);
  if (/^[\p{L}\p{N}]/u.test(m) && GLUED_BEFORE.test(before)) return false;
  if (/^\p{N}/u.test(m) && SIGN_BEFORE.test(before)) return false;
  if (/[\p{L}\p{N}\p{M}]$/u.test(m) && GLUED_AFTER.test(after)) return false;
  if (/\p{N}$/u.test(m) && /^[%\u00b0]/u.test(after)) return false;
  if (/\p{N}[.,]$/u.test(m) && /^\p{N}/u.test(after)) return false;
  return true;
}

const SENTENCE_END = /[.!?]["'\u201d\u2019)\]]*(?=\s|$)|\n/g;
const space = (c: string | undefined) => c === undefined || /\s/.test(c);

// the range [from, to) of at most QUOTE_MAX around [start, end): the sentences that hold it when they fit, else as much of
// their text as fits, cut between words. A range longer than the limit keeps its start.
function passageAround(content: string, start: number, end: number): [number, number] {
  let from = 0;
  let to = content.length;
  for (const m of content.matchAll(SENTENCE_END)) {
    const stop = m.index + m[0].length;
    if (stop <= start) from = stop;
    else if (stop >= end) {
      to = stop;
      break;
    }
  }
  while (from < start && space(content[from])) from++;
  if (to - from <= QUOTE_MAX) return [from, to];
  const room = Math.max(0, QUOTE_MAX - (end - start));
  let a = Math.max(from, Math.min(start - Math.floor(room / 2), to - QUOTE_MAX));
  if (end - start >= QUOTE_MAX) a = start;
  const b = Math.min(to, a + QUOTE_MAX);
  // cut between words: never back past the words that were found, unless they alone are too long
  let x = a;
  while (x > from && x < start && !space(content[x - 1])) x++;
  let y = b;
  if (y < content.length && !space(content[y])) {
    while (y > x && !space(content[y - 1])) y--;
    if (y <= x + QUOTE_MAX / 2 && y < end) y = b; // one very long word: cut inside it
    if (y < end && end - x <= QUOTE_MAX) y = end; // the last word found stays whole
  }
  return [x, y];
}

// the stretch of at most QUOTE_MAX characters that holds the most of the claim's words (the first of equals)
function densest(content: string, claimText: string): [number, number] {
  const want = new Set(words(claimText));
  const hits: { w: string; at: number; end: number }[] = [];
  for (const m of content.matchAll(/[\p{L}\p{N}]{3,}/gu)) {
    const w = m[0].toLowerCase();
    if (want.has(w)) hits.push({ w, at: m.index, end: m.index + m[0].length });
  }
  const have = new Map<string, number>();
  let best: [number, number] = [0, 0];
  let score = 0;
  for (let i = 0, j = 0; i < hits.length; i++) {
    while (j < hits.length && hits[j].end - hits[i].at <= QUOTE_MAX) {
      have.set(hits[j].w, (have.get(hits[j].w) ?? 0) + 1);
      j++;
    }
    if (j > i && have.size > score) {
      score = have.size;
      best = [hits[i].at, hits[j - 1].end];
    }
    if (j > i) {
      const n = have.get(hits[i].w)! - 1;
      if (n) have.set(hits[i].w, n);
      else have.delete(hits[i].w);
    } else j = i + 1;
  }
  return best;
}

export function quoteFor(claimText: string, chunks: ReaderChunk[]): Quote | null {
  const p = placeClaim(claimText, chunks);
  if (!p) return null;
  const content = chunks.find((c) => c.idx === p.idx)!.content;
  let range: [number, number];
  let exact = false;
  if (p.span) {
    let found: [number, number] = [p.span.start, p.span.end];
    const re = new RegExp(String(claimText).trim().split(/\s+/).map(escapeRe).join("\\s+"), "giu");
    for (let m = re.exec(content); m; m = re.exec(content)) {
      if (wholeWords(content, m.index, m.index + m[0].length)) {
        found = [m.index, m.index + m[0].length];
        exact = true;
        break;
      }
      re.lastIndex = m.index + (content.codePointAt(m.index)! > 0xffff ? 2 : 1); // on a whole character, or it matches here again
    }
    range = found;
  } else range = densest(content, claimText);
  const [from, to] = passageAround(content, range[0], range[1]);
  // never half of a two-unit character at either edge
  const text = content.slice(from, to).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "").trim();
  return text ? { text, exact, passage: p.idx } : null;
}

// The server's two pure pieces behind GET /contract/sources/{id}/reader, as plain JavaScript for the fake
// (e2e/library-fake.mjs), so the fake answers what the real route answers:
//   chunkText     = workbench/src/util/chunk.ts          (how a source's text becomes its chunks)
//   sectionsFor   = workbench/src/contracts/logic/source_reader.ts   (the headings and the heading in force at each chunk)
//   placeClaim    = the same file                         (the chunk a claim's own words are found in)
// test/source-drift.test.ts runs these against the real files whenever the repo checkout is there, so a copy cannot drift.
const CHUNK_CHARS = 1200;
const OVERLAP_CHARS = 150;

export function chunkText(text) {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const units = clean.split(/\n{2,}|(?<=[.!?])\s+/).filter((s) => s.trim());
  const chunks = [];
  let cur = "";
  for (const u of units) {
    if (u.length > CHUNK_CHARS) {
      if (cur.trim()) { chunks.push(cur.trim()); cur = ""; }
      for (let i = 0; i < u.length; i += CHUNK_CHARS - OVERLAP_CHARS) chunks.push(u.slice(i, i + CHUNK_CHARS));
      continue;
    }
    if ((cur + " " + u).length > CHUNK_CHARS && cur) {
      chunks.push(cur.trim());
      cur = cur.slice(Math.max(0, cur.length - OVERLAP_CHARS));
    }
    cur += (cur ? " " : "") + u;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/;
const FENCE = /^\s{0,3}(```|~~~)/;
const MAX_NAME = 200;

function collapse(s) {
  const at = new Array(s.length + 1);
  let out = "";
  let space = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    at[i] = out.length;
    if (/\s/.test(ch)) {
      if (!space) { out += " "; space = true; }
    } else { out += ch; space = false; }
  }
  at[s.length] = out.length;
  return { text: out.trimEnd(), at };
}

export function sectionsFor(content, chunks) {
  const text = String(content ?? "").replace(/\r\n/g, "\n");
  const col = collapse(text);
  const heads = [];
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
  const starts = [];
  const lens = [];
  let cursor = 0;
  for (const ch of chunks) {
    const c = collapse(ch.content).text;
    let p = c ? col.text.indexOf(c, cursor) : -1;
    if (p < 0 && c) p = col.text.indexOf(c);
    starts.push(p < 0 ? null : p);
    lens.push(c.length);
    if (p >= 0) cursor = p + 1;
  }
  const chunkSection = [];
  let carried = null;
  for (const s of starts) {
    if (s !== null) {
      let cur = null;
      for (const h of heads) if (h.pos <= s) cur = h.name;
      carried = cur;
    }
    chunkSection.push(carried);
  }
  const sections = heads.map((h) => {
    let first = null;
    for (let i = 0; i < chunks.length; i++) {
      const s = starts[i];
      if (s !== null && s <= h.pos && h.pos < s + Math.max(1, lens[i])) { first = i; break; }
    }
    return { name: h.name, level: h.level, first_chunk_idx: first === null ? null : chunks[first].idx };
  });
  return { sections, chunkSection };
}

const escapeRe = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (s) => s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
const OVERLAP_FLOOR = 0.6;
const MIN_WORDS = 3;

export function placeClaim(claimText, chunks) {
  const claim = String(claimText ?? "").trim();
  if (!claim || !chunks.length) return null;
  const re = new RegExp(claim.split(/\s+/).map(escapeRe).join("\\s+"), "iu");
  for (const ch of chunks) {
    const m = re.exec(ch.content);
    if (m) return { idx: ch.idx, span: { start: m.index, end: m.index + m[0].length }, overlap: 1 };
  }
  const want = [...new Set(words(claim))];
  if (want.length < MIN_WORDS) return null;
  let best = null;
  for (const ch of chunks) {
    const have = new Set(words(ch.content));
    const share = want.filter((w) => have.has(w)).length / want.length;
    if (share >= OVERLAP_FLOOR && (!best || share > best.overlap)) best = { idx: ch.idx, span: null, overlap: Math.round(share * 1000) / 1000 };
  }
  return best;
}

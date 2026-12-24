// The hunk splitter and the part locator for proposed document changes (rwr-doc-changes-api). PURE: no DB, no vault, no env,
// no imports - the unit and property tests (changes_hunks_test.ts) run it alone.
//
// A change arrives as a full proposed text. The server splits it against the base text (the document as it was when the change
// was made) into PARTS: line hunks. Lines keep their terminators (the last line may have none), so "a" and "a\n" differ and an
// exact reproduction is possible.
//
// THE SPLITTER'S GUARANTEES (the property tests pin them):
//   1. applying EVERY part to the base text reproduces the proposed text exactly (applyAll);
//   2. no two parts overlap: sorted by start, a part begins at least one unchanged line after the one before it ends, so no two
//      parts touch the same base line and no two insertions sit at the same point;
//   3. no part is empty (it replaces or adds at least one line);
//   4. it is deterministic: the same two texts give the same parts.
//
// THE LOCATOR'S RULE (merging into a text that has moved on): a part is applied only where it can be found with certainty.
//   - the text is the base text byte for byte: the part is where the splitter put it;
//   - otherwise a part that REPLACES lines is found where those exact lines occur; it fits only when they occur ONCE, or when
//     several places match and exactly one of them also matches the context around it; and the lines around the one place must
//     still match at least one side of the saved context (a unique match with both sides changed is not "the same place");
//   - a pure insertion has no lines of its own to find, so BOTH sides of its saved context must be there, adjacent, in one place.
//   Anything else does not fit and is FLAGGED, never applied. applyParts also refuses two located parts that would touch each
//   other (they are flagged too), so a merge never writes a guess.

export const CONTEXT_LINES = 3;
// the largest middle section the line diff is computed for (cells of the table, n * m): above it the whole middle is one part
// (still exact, only coarser). 2000 x 2000 lines is far above a normal document.
export const DIFF_CELL_CAP = 4_000_000;

export interface Hunk {
  idx: number;
  start: number; // the first base line the part covers (for an insertion: the line it goes before)
  old: string[]; // base lines it replaces (empty = a pure insertion)
  neu: string[]; // lines it puts there (empty = a pure deletion)
  before: string[]; // up to CONTEXT_LINES base lines before it
  after: string[]; // up to CONTEXT_LINES base lines after it
}

// Split keeping each line's terminator; "" is no lines.
export function toLines(text: string): string[] {
  if (text === "") return [];
  const out: string[] = [];
  let from = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", from)) {
    out.push(text.slice(from, i + 1));
    from = i + 1;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

const eq = (a: string[], i: number, b: string[], j: number, n: number) => {
  for (let k = 0; k < n; k++) if (a[i + k] !== b[j + k]) return false;
  return true;
};

interface Group {
  start: number;
  old: string[];
  neu: string[];
}

// The changed groups of a line diff, in order: base start line and the lines each side of the group.
function diffGroups(a: string[], b: string[]): Group[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  if (!am.length && !bm.length) return [];
  const n = am.length;
  const m = bm.length;
  if (n === 0 || m === 0 || (n + 1) * (m + 1) > DIFF_CELL_CAP) return [{ start: pre, old: am, neu: bm }];
  // L[i][j] = the length of the longest common subsequence of am[i..] and bm[j..]
  const w = m + 1;
  const L = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * w + j] = am[i] === bm[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    }
  }
  const groups: Group[] = [];
  let cur: Group | null = null;
  let i = 0;
  let j = 0;
  const close = () => {
    if (cur) groups.push(cur);
    cur = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) {
      close();
      i++;
      j++;
    } else {
      if (!cur) cur = { start: pre + i, old: [], neu: [] };
      // deletions first on a tie: the same two texts always give the same parts
      if (j >= m || (i < n && L[(i + 1) * w + j] >= L[i * w + j + 1])) cur.old.push(am[i++]);
      else cur.neu.push(bm[j++]);
    }
  }
  close();
  return groups;
}

const blank = (l: string) => l.trim() === "";

// Split `proposed` against `base` into parts. Two changed groups with only ONE blank line between them are one part (a rewritten
// paragraph stays one part); the blank line rides along on both sides, so applying the part is still exact.
export function splitHunks(base: string, proposed: string): Hunk[] {
  if (base === proposed) return [];
  const a = toLines(base);
  const b = toLines(proposed);
  const merged: Group[] = [];
  for (const g of diffGroups(a, b)) {
    const last = merged[merged.length - 1];
    if (last) {
      const end = last.start + last.old.length;
      if (g.start - end === 1 && blank(a[end])) {
        last.old = [...last.old, a[end], ...g.old];
        last.neu = [...last.neu, a[end], ...g.neu];
        continue;
      }
    }
    merged.push({ start: g.start, old: [...g.old], neu: [...g.neu] });
  }
  return merged.map((g, idx) => ({
    idx, start: g.start, old: g.old, neu: g.neu,
    before: a.slice(Math.max(0, g.start - CONTEXT_LINES), g.start),
    after: a.slice(g.start + g.old.length, g.start + g.old.length + CONTEXT_LINES),
  }));
}

// Apply parts to the base text they were split against (every part: the proposed text again).
export function applyAll(base: string, hunks: Hunk[]): string {
  const lines = toLines(base);
  const out: string[] = [];
  let at = 0;
  for (const h of [...hunks].sort((x, y) => x.start - y.start)) {
    out.push(...lines.slice(at, h.start), ...h.neu);
    at = h.start + h.old.length;
  }
  out.push(...lines.slice(at));
  return out.join("");
}

// Do the parts (as base ranges) keep the splitter's promise: in order, no overlap, at least one unchanged line between two?
export function disjoint(hunks: Hunk[]): boolean {
  const s = [...hunks].sort((x, y) => x.start - y.start);
  for (let i = 1; i < s.length; i++) if (s[i].start < s[i - 1].start + s[i - 1].old.length + 1) return false;
  return true;
}

// ── finding a part in a text that has moved on ───────────────────────────────────────────────
export interface Place {
  start: number; // first line of the place (for an insertion: the line it goes before)
  end: number; // one past the last line replaced (= start for an insertion)
}

export type Fit = "fits" | "no_longer_fits";

function ctxBeforeMatches(cur: string[], at: number, before: string[]): boolean {
  return at >= before.length && eq(cur, at - before.length, before, 0, before.length);
}
function ctxAfterMatches(cur: string[], at: number, after: string[]): boolean {
  return at + after.length <= cur.length && eq(cur, at, after, 0, after.length);
}

// Where does the part go in `cur`? `same` = the text is the base text byte for byte (the splitter's place is exact).
export function locate(cur: string[], h: Hunk, same: boolean): Place | null {
  if (same) return { start: h.start, end: h.start + h.old.length };
  const k = h.old.length;
  if (k === 0) {
    // an insertion: both sides of its context, adjacent, in exactly one place; the document's own start / end counts as context
    // only when the part was saved there (an empty side means the start or the end of the base text)
    const hits: number[] = [];
    for (let at = h.before.length; at + h.after.length <= cur.length; at++) {
      if (!ctxBeforeMatches(cur, at, h.before) || !ctxAfterMatches(cur, at, h.after)) continue;
      if (h.before.length === 0 && at !== 0) continue; // saved at the very start
      if (h.after.length === 0 && at !== cur.length) continue; // saved at the very end
      hits.push(at);
    }
    return hits.length === 1 ? { start: hits[0], end: hits[0] } : null;
  }
  const hits: number[] = [];
  for (let at = 0; at + k <= cur.length; at++) if (cur[at] === h.old[0] && eq(cur, at, h.old, 0, k)) hits.push(at);
  const sideOk = (at: number) => {
    const b = h.before.length === 0 ? at === 0 : ctxBeforeMatches(cur, at, h.before);
    const a = h.after.length === 0 ? at + k === cur.length : ctxAfterMatches(cur, at + k, h.after);
    return { b, a };
  };
  if (hits.length > 1) {
    const both = hits.filter((at) => {
      const s = sideOk(at);
      return s.b && s.a;
    });
    return both.length === 1 ? { start: both[0], end: both[0] + k } : null;
  }
  if (hits.length === 1) {
    const s = sideOk(hits[0]);
    // a unique match whose surroundings no longer match either side is not "the same place": flagged
    const bothEmpty = h.before.length === 0 && h.after.length === 0;
    if (s.b || s.a || bothEmpty) return { start: hits[0], end: hits[0] + k };
  }
  return null;
}

// Two places collide when they overlap, or an insertion sits at or inside the other's lines (touching ends do not collide).
export function collide(p: Place, q: Place): boolean {
  if (p.start === p.end && q.start === q.end) return p.start === q.start;
  if (p.start === p.end) return p.start >= q.start && p.start < q.end;
  if (q.start === q.end) return q.start >= p.start && q.start < p.end;
  return p.start < q.end && q.start < p.end;
}

export interface Applied {
  text: string;
  applied: number[]; // idx of the parts written
  unfit: number[]; // idx of the parts that could not be placed with certainty (flagged, never applied)
}

// Apply the chosen parts to `current` (the document as it is now). A part that does not fit, or that would touch another chosen
// part's place, is reported in `unfit` and not applied. `same` = `current` is the text the parts were split against, byte for byte
// (the caller compares the saved hash; the splitter's places are then exact).
export function applyParts(current: string, same: boolean, chosen: Hunk[]): Applied {
  const cur = toLines(current);
  const placed: { h: Hunk; p: Place }[] = [];
  const unfit: number[] = [];
  for (const h of [...chosen].sort((x, y) => x.idx - y.idx)) {
    const p = locate(cur, h, same);
    if (!p || placed.some((o) => collide(o.p, p))) unfit.push(h.idx);
    else placed.push({ h, p });
  }
  placed.sort((x, y) => x.p.start - y.p.start);
  const out: string[] = [];
  let at = 0;
  for (const { h, p } of placed) {
    out.push(...cur.slice(at, p.start), ...h.neu);
    at = p.end;
  }
  out.push(...cur.slice(at));
  return { text: out.join(""), applied: placed.map((x) => x.h.idx), unfit: unfit.sort((x, y) => x - y) };
}

// The places of every part of one change in `current` (null = it does not fit); used for the overlap check between changes.
export function placesOf(current: string, same: boolean, hunks: Hunk[]): Map<number, Place | null> {
  const cur = toLines(current);
  return new Map(hunks.map((h) => [h.idx, locate(cur, h, same)]));
}

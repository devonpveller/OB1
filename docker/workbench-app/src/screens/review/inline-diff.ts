// The Review screen's inline diff (rwr-review-inline-diff): one part of a proposed change as readable prose instead of a +/- line diff.
// PURE: no DOM, no network, no storage; the unit and property tests (test/inline-diff.test.ts) run it alone.
//
// A part is a LINE hunk (the server's splitter: OB1/docker/workbench/src/documents/changes_hunks.ts): the lines it replaces (oldText), the
// lines it puts there (newText) and up to three lines either side (before, after). Every line keeps its terminator, so "a" and "a\n" differ.
//
// WHAT THIS FILE PROMISES (the property tests pin it, on generated edits):
//   1. FIDELITY: the old text is `rebuild(view).old` and the new text is `rebuild(view).neu`, byte for byte, from what the view displays
//      (every segment is a verbatim piece of the text; whitespace-only and invisible-character changes included). A part that cannot be
//      shown as prose (too large, or the self-check above fails) is returned as mode "raw": both texts whole, and `rawWhy` says so.
//   2. NOTHING HIDDEN: no text is dropped, shortened or reordered. Context (the sentence before) is shown beside the change and is never
//      part of the old or the new text.
//   3. `where` is derived from the part and what is known of the document; `what` is a caption taken from the drawn segments (inline-caption.ts). Neither
//      replaces the text. When nothing is known of the document, `where` is "near line N".
// The display text is data: this file returns strings, the component renders them as text nodes (never as HTML).

export type Kind = "paragraph" | "heading" | "list" | "table" | "code" | "quote" | "front";
export type Seg = { t: string; diff: boolean };
// `lead`: the single space that separated this text from the sentence before it on the same line (see InlineDiff: it takes no room). Never set for a
// text at the start of a line, so an indentation is always drawn.
export type Row = { k: "same"; t: string; lead: boolean } | { k: "chg"; del: Seg[] | null; ins: Seg[] | null; emph: boolean; leadDel: boolean; leadIns: boolean };
export type PartIn = { index: number; line: number; oldText: string; newText: string; before: string; after: string };
export type PartView = {
  where: string; whereFull: string; what: string;
  before: string;                 // the sentence before the change ("" = nothing before it)
  mode: "prose" | "raw"; rows: Row[]; rawWhy: string; old: string; neu: string;
};

export const RAW_LIMIT = 100_000;          // characters (old + new) above which a part is shown as raw text
const UNIT_CELLS = 1_000_000;              // the largest sentence table (n * m) that is matched; above it the group is one removal and one insertion
const TOKEN_CELLS = 400_000;               // the same, for the words inside a changed pair
const NOISY = 0.6;                         // above this share of changed words the emphasis is dropped (everything differs: it would mark everything)

// ── pieces of text ──
export function toLines(text: string): string[] {
  if (text === "") return [];
  const out: string[] = [];
  let from = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", from)) { out.push(text.slice(from, i + 1)); from = i + 1; }
  if (from < text.length) out.push(text.slice(from));
  return out;
}
const bare = (l: string) => l.replace(/\r?\n$/, "");
const blank = (l: string) => /^[ \t\r\n]*$/.test(l);
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const CITE_SRC = `\\[@ref:${UUID}\\]|\\{\\{ref:${UUID}\\}\\}|\\[\\d{1,4}\\]`;
const TOKEN = new RegExp(`\\s+|\\[@ref:${UUID}\\]|\\{\\{\\/?ref(?::${UUID})?\\}\\}|\\[\\[[^\\]\\n]*\\]\\]|\\[\\d{1,4}\\]|[\\p{L}\\p{N}\\p{M}_]+(?:['\u2019][\\p{L}\\p{N}\\p{M}_]+)*|[\\s\\S]`, "gu");
export function tokens(text: string): string[] { return text.match(TOKEN) ?? []; }
const SENTENCE_END = new RegExp(`[.!?\u2026\u3002\uFF01\uFF1F]+(?:["'\u201D\u2019)\\]]|${CITE_SRC})*(?=[ \t\u00A0]+[^ \t\u00A0])`, "gu");

// A line is the unit for code, tables, headings and front matter; prose lines (paragraphs, list items, quotes) split into sentences.
// The whitespace between two sentences starts the next one, and the line terminator is a unit of its own: the units joined are the
// text again, and "a. b." against "a." differs by exactly the sentence " b.".
function sentences(line: string): string[] {
  const m = /\r?\n$/.exec(line);
  const term = m ? m[0] : "";
  const body = m ? line.slice(0, line.length - term.length) : line;
  const out: string[] = [];
  let last = 0;
  const re = new RegExp(SENTENCE_END.source, "gu");
  for (let x = re.exec(body); x; x = re.exec(body)) { out.push(body.slice(last, re.lastIndex)); last = re.lastIndex; }
  if (last < body.length) out.push(body.slice(last));
  if (term) out.push(term);
  return out;
}

type Fence = { ch: string; n: number } | null;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
function fenceNext(state: Fence, line: string): Fence {
  const m = FENCE.exec(bare(line));
  if (!m) return state;
  const ch = m[1][0];
  if (!state) return ch === "`" && m[2].includes("`") ? state : { ch, n: m[1].length };
  return ch === state.ch && m[1].length >= state.n && m[2].trim() === "" ? null : state;
}
const isFenceLine = (line: string) => FENCE.test(bare(line));
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+|$)/;
const LIST = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;
export function kindOfLine(line: string, fence: Fence, front = false): Kind | "blank" {
  const l = bare(line);
  if (blank(l)) return "blank";
  if (front) return "front";
  if (fence || isFenceLine(l)) return "code";
  if (HEADING.test(l)) return "heading";
  if (/^ {0,3}\|/.test(l)) return "table";
  if (LIST.test(l)) return "list";
  if (/^ {0,3}>/.test(l)) return "quote";
  return "paragraph";
}

// units of a text, given the fence state it starts in (null = not in code) and whether it starts in front matter
function unitsOf(text: string, fence0: Fence, front: boolean): { units: string[]; kinds: (Kind | "blank")[] } {
  const units: string[] = [];
  const kinds: (Kind | "blank")[] = [];
  let fence = fence0;
  let fm = front;
  for (const line of toLines(text)) {
    const startsFront = fm;
    const k = kindOfLine(line, fence, startsFront);
    if (k === "blank" || k === "paragraph" || k === "list" || k === "quote") {
      for (const u of sentences(line)) { units.push(u); kinds.push(k); }
    } else { units.push(line); kinds.push(k); }
    if (startsFront && /^---[ \t]*\r?\n?$/.test(line)) fm = false;
    fence = fenceNext(fence, line);
  }
  return { units, kinds };
}

// ── matching ──
// The longest common subsequence of two string lists, as index pairs; null when the table would be over `cap` cells (then nothing is matched).
function lcs(a: string[], b: string[], cap: number): [number, number][] | null {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const out: [number, number][] = [];
  for (let i = 0; i < pre; i++) out.push([i, i]);
  if (am.length && bm.length) {
    const n = am.length;
    const m = bm.length;
    if ((n + 1) * (m + 1) > cap) return null;
    const w = m + 1;
    const L = new Int32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = am[i] === bm[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) { out.push([pre + i, pre + j]); i++; j++; }
      else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) i++;
      else j++;
    }
  }
  for (let k = suf; k > 0; k--) out.push([a.length - k, b.length - k]);
  return out;
}

// mark which tokens of a changed pair differ (diff = not matched by the other side)
function marked(a: string, b: string): { del: Seg[]; ins: Seg[]; share: number } {
  const ta = tokens(a);
  const tb = tokens(b);
  const pairs = lcs(ta, tb, TOKEN_CELLS);
  const ma = new Set((pairs ?? []).map((p) => p[0]));
  const mb = new Set((pairs ?? []).map((p) => p[1]));
  const seg = (ts: string[], m: Set<number>): Seg[] => {
    const out: Seg[] = [];
    ts.forEach((t, i) => {
      const diff = !m.has(i);
      const last = out[out.length - 1];
      if (last && last.diff === diff) last.t += t; else out.push({ t, diff });
    });
    return out;
  };
  const words = (ts: string[], m: Set<number>) => ts.reduce((n, t, i) => (/\S/.test(t) && !m.has(i) ? n + 1 : n), 0);
  const total = ta.filter((t) => /\S/.test(t)).length + tb.filter((t) => /\S/.test(t)).length;
  const share = total === 0 ? 0 : (words(ta, ma) + words(tb, mb)) / total;
  return { del: seg(ta, ma), ins: seg(tb, mb), share };
}

import { labelsOf, headingTextAt } from "./inline-labels";
import { captionOf } from "./inline-caption";

// ── what the document is known to hold ──
// `lines` are the base text's lines (terminators dropped), or null; `known` is what the change's own parts show of it.
export type Known = { get(n: number): string | undefined; complete: boolean; count: number; lines: string[] | null };

// The document's lines when its text is the base text this change was written against: every part must sit where it says it does.
// (A text that has moved on, or one that does not agree with a part, gives null and the labels fall back to what the parts show.)
export function baseOf(parts: PartIn[], text: string | null): string[] | null {
  if (text === null) return null;
  const lines = toLines(text).map(bare);
  for (const p of parts) {
    const o = toLines(p.oldText).map(bare);
    const b = toLines(p.before).map(bare);
    const a = toLines(p.after).map(bare);
    const at = p.line - 1;
    if (at < 0 || at > lines.length) return null;
    const same = (from: number, want: string[]) => from >= 0 && want.every((l, i) => lines[from + i] === l) && from + want.length <= lines.length;
    if (!same(at, o) || !same(at - b.length, b) || !same(at + o.length, a)) return null;
    if (b.length < 3 && at - b.length !== 0) return null;                  // a short context means the very start of the text
    if (a.length < 3 && at + o.length + a.length !== lines.length) return null; // ... or the very end
  }
  return lines;
}
export function knownOf(parts: PartIn[], base: string[] | null): Known {
  if (base) return { get: (n) => base[n - 1], complete: true, count: base.length, lines: base };
  const m = new Map<number, string>();
  for (const p of parts) {
    const o = toLines(p.oldText).map(bare);
    const b = toLines(p.before).map(bare);
    const a = toLines(p.after).map(bare);
    b.forEach((l, i) => m.set(p.line - b.length + i, l));
    o.forEach((l, i) => m.set(p.line + i, l));
    a.forEach((l, i) => m.set(p.line + o.length + i, l));
  }
  return { get: (n) => m.get(n), complete: false, count: 0, lines: null };
}

// the fence state just before line n (1-based), from the longest run of known lines that ends at n - 1
function fenceBefore(k: Known, n: number): Fence {
  let s = n;
  while (s > 1 && k.get(s - 1) !== undefined) s--;
  let f: Fence = null;
  for (let i = s; i < n; i++) f = fenceNext(f, k.get(i)!);
  return f;
}
function frontEnd(k: Known): number {              // the last line of the front matter (0 = none)
  if (k.get(1) === undefined || !/^---[ \t]*$/.test(k.get(1)!)) return 0;
  for (let i = 2; k.get(i) !== undefined; i++) if (/^---[ \t]*$/.test(k.get(i)!)) return i;
  return 0;
}
// ── the view of one part ──
export function rebuild(v: PartView): { old: string; neu: string } {
  if (v.mode === "raw") return { old: v.old, neu: v.neu };
  let old = "";
  let neu = "";
  for (const r of v.rows) {
    if (r.k === "same") { old += r.t; neu += r.t; continue; }
    if (r.del) old += r.del.map((s) => s.t).join("");
    if (r.ins) neu += r.ins.map((s) => s.t).join("");
  }
  return { old, neu };
}

// The line before the change: a real heading (the document's parse says so) as its text, without its marks, as the canvas shows it; everything else exactly as
// written (a "# line" in code stays "# line"). Without the document's text nothing is known to be a heading: as written.
function sentenceBefore(before: string, line: number, k: Known): string {
  const all = toLines(before).map(bare);
  let at = all.length - 1;
  while (at >= 0 && blank(all[at])) at--;
  if (at < 0) return "";
  const last = all[at];
  if (k.lines) { const h = headingTextAt(k, line - all.length + at); if (h !== null && h !== "") return h; }
  const text = last;   // exactly as it is in the text (a "# line" in code stays "# line")
  const us = sentences(text).map((u) => u.trim()).filter((u) => u !== "");
  return us[us.length - 1] ?? text;
}

export function describePart(p: PartIn, k: Known): PartView {
  const fe = frontEnd(k);
  const labels = labelsOf(p, k);
  const base: PartView = { where: labels.where, whereFull: labels.whereFull, what: "changes text", before: sentenceBefore(p.before, p.line, k), mode: "prose", rows: [], rawWhy: "", old: p.oldText, neu: p.newText };
  const raw = (why: string): PartView => { const v: PartView = { ...base, mode: "raw", rows: [], rawWhy: why }; v.what = captionOf(v); return v; };
  if (p.oldText.length + p.newText.length > RAW_LIMIT) return raw("This part is too large to show as prose, so the full old text and the full new text are shown as they are.");
  try {
    const f0 = fenceBefore(k, p.line);
    const front = !!fe && p.line <= fe;
    const A = unitsOf(p.oldText, f0, front);
    const B = unitsOf(p.newText, f0, front);
    const pairs = lcs(A.units, B.units, UNIT_CELLS) ?? [];
    const rows: Row[] = [];
    let i = 0;
    let j = 0;
    // is the stream (old, new) at the start of a line? a part always begins at one
    let atOld = true;
    let atNew = true;
    const after = (was: boolean, t: string) => (t === "" ? was : t.endsWith("\n"));
    const flush = (ai: number, bj: number) => {
      const d = A.units.slice(i, ai).join("");
      const n = B.units.slice(j, bj).join("");
      if (d === "" && n === "") return;
      const leadDel = !atOld;
      const leadIns = !atNew;
      if (d !== "" && n !== "") {
        const m = marked(d, n);
        rows.push({ k: "chg", del: m.del, ins: m.ins, emph: m.share <= NOISY, leadDel, leadIns });
      } else rows.push({ k: "chg", del: d !== "" ? [{ t: d, diff: true }] : null, ins: n !== "" ? [{ t: n, diff: true }] : null, emph: false, leadDel, leadIns });
      atOld = after(atOld, d);
      atNew = after(atNew, n);
    };
    for (const [ai, bj] of pairs) {
      flush(ai, bj);
      const t = A.units[ai];
      const last = rows[rows.length - 1];
      const lead = !atOld && !atNew;
      if (last && last.k === "same") { last.t += t; } else rows.push({ k: "same", t, lead });
      atOld = after(atOld, t);
      atNew = after(atNew, t);
      i = ai + 1; j = bj + 1;
    }
    flush(A.units.length, B.units.length);
    // an unchanged sentence at the start of the part already is the context line: no second grey line above it
    const r0 = rows[0];
    const view: PartView = { ...base, rows, before: r0 && r0.k === "same" && !isBlank(r0.t) ? "" : base.before };
    view.what = captionOf(view);
    const back = rebuild(view);
    if (back.old !== p.oldText || back.neu !== p.newText) return raw("This part could not be split into sentences without a doubt, so the full old text and the full new text are shown as they are.");
    return view;
  } catch {
    return raw("This part could not be shown as prose, so the full old text and the full new text are shown as they are.");
  }
}

// describePart that cannot throw: whatever goes wrong inside, the part is shown raw, whole, with the reason
export function describeSafe(p: PartIn, k: Known): PartView {
  try { return describePart(p, k); } catch {
    return { where: `near line ${p.line}`, whereFull: `near line ${p.line}`, what: captionOf({ mode: "raw", rows: [], old: p.oldText, neu: p.newText }), before: "", mode: "raw", rows: [], old: p.oldText, neu: p.newText,
      rawWhy: "This part could not be shown as prose, so the full old text and the full new text are shown as they are." };
  }
}

// ── making invisible characters visible (render side) ──
export type Piece = { t: string; mark?: { show: string; name: string } };
const NAMES: Record<number, string> = {
  0x09: "tab", 0x0d: "carriage return", 0xa0: "no-break space", 0xad: "soft hyphen", 0x200b: "zero-width space", 0x200c: "zero-width non-joiner", 0x200d: "zero-width joiner",
  0x200e: "left-to-right mark", 0x200f: "right-to-left mark", 0x2028: "line separator", 0x2029: "paragraph separator", 0x202f: "narrow no-break space", 0x2060: "word joiner",
  0x3000: "ideographic space", 0xfeff: "zero-width no-break space", 0x034f: "combining grapheme joiner", 0x20: "space", 0x0a: "line break",
};
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Co}\p{Cn}\uFE00-\uFE0F\u034F\u180B-\u180D\u115F\u1160\u3164\uFFA0\u2800\u{E0100}-\u{E01EF}]/u;
const hex = (c: number) => "U+" + c.toString(16).toUpperCase().padStart(4, "0");
// Pieces of a text whose parts the person could not otherwise see: invisible characters always; a plain space or line break only when
// `spaces` (the text is a changed whitespace, or a changed word in a pair). The pieces joined are the text again.
export function pieces(text: string, spaces: boolean): Piece[] {
  const out: Piece[] = [];
  let run = "";
  const flush = () => { if (run) { out.push({ t: run }); run = ""; } };
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    const plain = c === 0x20 || c === 0x0a;
    if (plain ? spaces : INVISIBLE.test(ch)) {
      flush();
      const show = c === 0x20 ? "\u00B7" : c === 0x0a ? "\u21B5" : c === 0x09 ? "\u2192" : c === 0x0d ? "\u240D" : `\u27E8${hex(c)}\u27E9`;
      out.push({ t: ch, mark: { show, name: NAMES[c] ?? "invisible character " + hex(c) } });
    } else run += ch;
  }
  flush();
  return out;
}
export const isBlank = (t: string) => t !== "" && /^[\s\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}]*$/u.test(t);

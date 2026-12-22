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
//   3. `where` and `what` are labels derived from the part and what is known of the document; they never replace the text. When nothing
//      fits, `what` is "changes the text" and `where` is "near line N".
// The display text is data: this file returns strings, the component renders them as text nodes (never as HTML).

export type Kind = "paragraph" | "heading" | "list" | "table" | "code" | "quote" | "front";
export type Seg = { t: string; diff: boolean };
export type Row = { k: "same"; t: string } | { k: "chg"; del: Seg[] | null; ins: Seg[] | null; emph: boolean; ws: boolean }; // ws: the pair differs only in spaces or invisible characters
export type PartIn = { index: number; line: number; oldText: string; newText: string; before: string; after: string };
export type PartView = {
  where: string; whereFull: string; what: string; kind: Kind;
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
const headingText = (l: string) => bare(l).replace(/^ {0,3}#{1,6}[ \t]*/, "").replace(/[ \t]+#+[ \t]*$/, "").trim();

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

// ── cites ──
const citeKeys = (t: string): Map<string, number> => {
  const m = new Map<string, number>();
  for (const x of t.match(new RegExp(CITE_SRC, "g")) ?? []) {
    const k = x.toLowerCase().replace(/^\{\{ref:(.*)\}\}$/, "[@ref:$1]");
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
};
const withoutCites = (t: string) => t.replace(new RegExp(CITE_SRC, "g"), "").replace(/[ \t]+/g, " ").replace(/ ([.,;:!?])/g, "$1");

// ── what the document is known to hold ──
// `lines` are the base text's lines (terminators dropped), or null; `known` is what the change's own parts show of it.
export type Known = { get(n: number): string | undefined; complete: boolean; count: number };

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
  if (base) return { get: (n) => base[n - 1], complete: true, count: base.length };
  const m = new Map<number, string>();
  for (const p of parts) {
    const o = toLines(p.oldText).map(bare);
    const b = toLines(p.before).map(bare);
    const a = toLines(p.after).map(bare);
    b.forEach((l, i) => m.set(p.line - b.length + i, l));
    o.forEach((l, i) => m.set(p.line + i, l));
    a.forEach((l, i) => m.set(p.line + o.length + i, l));
  }
  return { get: (n) => m.get(n), complete: false, count: 0 };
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
// the heading above line n: { text } found; { none: true } = certainly none (every line above is known); null = not known
function headingAbove(k: Known, n: number, fe: number): { text: string } | { none: true } | null {
  let s = n;
  while (s > 1 && k.get(s - 1) !== undefined) s--;
  let f: Fence = null;
  const heads: { at: number; text: string }[] = [];
  for (let i = s; i < n; i++) {
    const l = k.get(i)!;
    if (!f && !(fe && i <= fe) && HEADING.test(l)) heads.push({ at: i, text: headingText(l) });
    f = fenceNext(f, l);
  }
  if (heads.length) return { text: heads[heads.length - 1].text };
  return s === 1 ? { none: true } : null;
}

// ── the label of a place ──
const cut = (t: string, n = 70) => (Array.from(t).length > n ? Array.from(t).slice(0, n - 1).join("") + "\u2026" : t);

type Place = { where: string; whereFull: string; kind: Kind };
// the number of the paragraph that holds line n in its section (complete text only): runs of text lines, counted from the last heading
function paraNumber(k: Known, target: number, fe: number): number {
  let n = 0;
  let prevBreak = true;
  let f: Fence = null;
  for (let i = fe + 1; i <= target && i <= k.count; i++) {
    const l = k.get(i)!;
    const kd = kindOfLine(l, f);
    if (kd === "heading") n = 0;
    else if (kd === "paragraph" && prevBreak) n++;
    prevBreak = kd === "blank" || kd === "heading";
    f = fenceNext(f, l);
  }
  return n;
}
function placeOf(p: PartIn, k: Known, kind: Kind, newParagraph: boolean): Place {
  const fe = frontEnd(k);
  const near = `near line ${p.line}`;
  let sec = "";
  let secFull = "";
  let pos = "";
  if (kind === "front" || (fe && p.line <= fe)) { sec = secFull = "Front matter"; }
  else {
    const h = headingAbove(k, p.line, fe);
    if (h && "text" in h) { sec = "§ " + cut(h.text); secFull = "§ " + h.text; }
    else if (h && "none" in h) { sec = secFull = "Before any heading"; }
    if (kind === "list") pos = "list";
    else if (kind === "table") pos = "table";
    else if (kind === "code") pos = "code block";
    else if (kind === "quote") pos = "quote";
    else if (kind === "heading") pos = "heading";
    else if (newParagraph) pos = "new ¶";
    else if (k.complete) {
      const first = toLines(p.oldText).findIndex((l) => !blank(bare(l)));
      const n = paraNumber(k, p.line + Math.max(0, first), fe);
      if (n > 0) pos = "¶" + n;
    }
  }
  const edge = p.before === "" ? "start of the document" : p.after === "" ? "end of the document" : "";
  const compose = (s: string) => {
    const bits = [s, pos].filter(Boolean);
    if (edge) bits.push(edge);
    if (!bits.length || (!k.complete && !/^Front/.test(s))) bits.push(near); // a part's own line is named whenever the document's text is not known
    return bits.join(" · ");
  };
  return { where: compose(sec), whereFull: compose(secFull), kind };
}

// ── what a part does, in words ──
const plural = (n: number, one: string, many: string) => (n === 1 ? `a ${one}` : `${n} ${many}`);
function nounPhrase(kind: Kind, n: number): string {
  switch (kind) {
    case "heading": return plural(n, "heading", "headings");
    case "list": return plural(n, "list item", "list items");
    case "table": return plural(n, "table row", "table rows");
    case "code": return n === 1 ? "a line of code" : `${n} lines of code`;
    case "quote": return plural(n, "quoted line", "quoted lines");
    case "front": return plural(n, "front matter line", "front matter lines");
    default: return plural(n, "paragraph", "paragraphs");
  }
}
const strip = (t: string) => t.replace(/[\s\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\uFE00-\uFE0F\u034F\u180B-\u180D\u115F\u1160\u3164\uFFA0\u2800]/gu, "");
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFE00-\uFE0F\u034F\u180B-\u180D\u115F\u1160\u3164\uFFA0\u2800\u00A0\u2000-\u200A\u202F\u3000]/u;

function whatOf(p: PartIn, rows: Row[], kind: Kind): string {
  const old = p.oldText;
  const neu = p.newText;
  if (old === neu) return "changes the text";
  if (strip(old) === strip(neu)) {
    const diffText = rows.flatMap((r) => (r.k === "chg" ? [...(r.del ?? []), ...(r.ins ?? [])].filter((s) => s.diff).map((s) => s.t) : [])).join("");
    return HIDDEN.test(diffText) ? "changes hidden characters" : "changes spacing only";
  }
  const phrases: string[] = [];
  const oldLines = toLines(old).filter((l) => !blank(bare(l)));
  const newLines = toLines(neu).filter((l) => !blank(bare(l)));
  if (!oldLines.length || !newLines.length) {
    const lines = oldLines.length ? oldLines : newLines;
    const n = kind === "paragraph" ? Math.max(1, runs(lines.join(""))) : lines.length;
    phrases.push(`${oldLines.length ? "removes" : "adds"} ${nounPhrase(kind, n)}`);
  } else {
    let d = 0;
    let i = 0;
    for (const r of rows) if (r.k === "chg") { d += r.del ? unitCount(r.del.map((s) => s.t).join("")) : 0; i += r.ins ? unitCount(r.ins.map((s) => s.t).join("")) : 0; }
    const lineDiff = newLines.length - oldLines.length;
    const paired = Math.min(d, i);
    if (kind === "paragraph" || kind === "list" || kind === "quote") {
      if (paired > 0 && strip(withoutCites(old)) !== strip(withoutCites(neu))) phrases.push(paired === 1 ? "rewords" : `rewords ${paired} sentences`);
      if (lineDiff > 0) phrases.push(`adds ${nounPhrase(kind, lineDiff)}`);
      else if (lineDiff < 0) phrases.push(`removes ${nounPhrase(kind, -lineDiff)}`);
      else if (i > d) phrases.push(`adds ${plural(i - d, "sentence", "sentences")}`);
      else if (d > i) phrases.push(`removes ${plural(d - i, "sentence", "sentences")}`);
    } else {
      if (paired > 0) phrases.push(`edits ${nounPhrase(kind, paired)}`);
      if (lineDiff > 0) phrases.push(`adds ${nounPhrase(kind, lineDiff)}`);
      else if (lineDiff < 0) phrases.push(`removes ${nounPhrase(kind, -lineDiff)}`);
    }
  }
  const co = citeKeys(old);
  const cn = citeKeys(neu);
  let added = 0;
  let removed = 0;
  for (const [key, n] of cn) added += Math.max(0, n - (co.get(key) ?? 0));
  for (const [key, n] of co) removed += Math.max(0, n - (cn.get(key) ?? 0));
  if (added) phrases.push(`adds ${plural(added, "cite", "cites")}`);
  if (removed) phrases.push(`removes ${plural(removed, "cite", "cites")}`);
  return phrases.length ? phrases.join(", ") : "changes the text";
}
// runs of non-blank lines in a text (= paragraphs)
function runs(t: string): number {
  let n = 0;
  let prev = true;
  for (const l of toLines(t)) { const b = blank(bare(l)); if (!b && prev) n++; prev = b; }
  return n;
}
// the non-blank units (sentences, or lines for code, tables, headings) of a text
const unitCount = (t: string) => toLines(t).filter((l) => !blank(bare(l))).reduce((n, l) => n + (kindOfLine(l, null) === "paragraph" || kindOfLine(l, null) === "list" || kindOfLine(l, null) === "quote" ? sentences(l).filter((u) => !blank(u)).length : 1), 0);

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

function sentenceBefore(before: string): string {
  const lines = toLines(before).map(bare).filter((l) => !blank(l));
  const last = lines[lines.length - 1];
  if (last === undefined) return "";
  const text = HEADING.test(last) ? headingText(last) : last;
  const us = sentences(text).map((u) => u.trimEnd()).filter((u) => u !== "");
  return us[us.length - 1] ?? text;
}

function kindOfPart(p: PartIn, k: Known, fe: number): Kind {
  const pick = (t: string): Kind | null => {
    let f: Fence = fenceBefore(k, p.line);
    let fm = !!fe && p.line <= fe;
    for (const l of toLines(t)) {
      const kk = kindOfLine(l, f, fm);
      if (kk !== "blank") return kk;
      f = fenceNext(f, l);
    }
    return null;
  };
  return pick(p.newText) ?? pick(p.oldText) ?? "paragraph";
}

export function describePart(p: PartIn, k: Known): PartView {
  const fe = frontEnd(k);
  const kind = kindOfPart(p, k, fe);
  const place = placeOf(p, k, kind, p.oldText === "" && p.newText !== "" && kind === "paragraph");
  const base: PartView = { where: place.where, whereFull: place.whereFull, what: "changes the text", kind, before: sentenceBefore(p.before), mode: "prose", rows: [], rawWhy: "", old: p.oldText, neu: p.newText };
  const raw = (why: string): PartView => ({ ...base, mode: "raw", rows: [], rawWhy: why, what: base.what });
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
    const flush = (ai: number, bj: number) => {
      const d = A.units.slice(i, ai).join("");
      const n = B.units.slice(j, bj).join("");
      if (d === "" && n === "") return;
      if (d !== "" && n !== "") {
        const m = marked(d, n);
        rows.push({ k: "chg", del: m.del, ins: m.ins, emph: m.share <= NOISY, ws: strip(d) === strip(n) });
      } else rows.push({ k: "chg", del: d !== "" ? [{ t: d, diff: true }] : null, ins: n !== "" ? [{ t: n, diff: true }] : null, emph: false, ws: false });
    };
    for (const [ai, bj] of pairs) {
      flush(ai, bj);
      const t = A.units[ai];
      const last = rows[rows.length - 1];
      if (last && last.k === "same") last.t += t; else rows.push({ k: "same", t });
      i = ai + 1; j = bj + 1;
    }
    flush(A.units.length, B.units.length);
    const view: PartView = { ...base, rows };
    const back = rebuild(view);
    if (back.old !== p.oldText || back.neu !== p.newText) return raw("This part could not be split into sentences without a doubt, so the full old text and the full new text are shown as they are.");
    return { ...view, what: whatOf(p, rows, kind) };
  } catch {
    return raw("This part could not be shown as prose, so the full old text and the full new text are shown as they are.");
  }
}

// describePart that cannot throw: whatever goes wrong inside, the part is shown raw, whole, with the reason
export function describeSafe(p: PartIn, k: Known): PartView {
  try { return describePart(p, k); } catch {
    return { where: `near line ${p.line}`, whereFull: `near line ${p.line}`, what: "changes the text", kind: "paragraph", before: "", mode: "raw", rows: [], old: p.oldText, neu: p.newText,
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

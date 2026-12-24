// The caption in the head of a part (rwr-review-inline-diff): WHAT the part does, taken from the drawn segments themselves (the struck text and the inserted text), never from a
// parse of the document. True by construction:
//   "adds text"        nothing is struck, something is inserted
//   "removes text"     something is struck, nothing is inserted
//   "changes text"     both
//   "changes spacing or line breaks only"   the struck and the inserted text are the same but for spaces, tabs and line breaks
//   "changes hidden characters only"        ... but for invisible characters (zero-width, no-break space, soft hyphen, ...)
// Nothing about paragraphs, headings, sentences, list items or cites.
import type { PartView } from "./inline-diff";

const INVIS = "\\p{Cc}\\p{Cf}\\p{Zs}\\p{Zl}\\p{Zp}\\uFE00-\\uFE0F\\u034F\\u180B-\\u180D\\u115F\\u1160\\u3164\\uFFA0\\u2800";
const STRIP = new RegExp(`[${INVIS}]`, "gu");
const CHAR_CELLS = 1_000_000;
const strip = (t: string) => t.replace(STRIP, "");
const plainBlank = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r";

export const CAPTIONS = ["adds text", "removes text", "changes text", "changes spacing or line breaks only", "changes hidden characters only"] as const;
export type Caption = (typeof CAPTIONS)[number];

// the characters that one text has and the other has not, by a longest-common-subsequence of the characters; null when the table would be too large
function changedChars(a: string[], b: string[]): string[] | null {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  if ((am.length + 1) * (bm.length + 1) > CHAR_CELLS) return null;
  const n = am.length;
  const m = bm.length;
  const w = m + 1;
  const L = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = am[i] === bm[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (am[i] === bm[j]) { i++; j++; } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) out.push(am[i++]); else out.push(bm[j++]);
  }
  while (i < n) out.push(am[i++]);
  while (j < m) out.push(bm[j++]);
  return out;
}

// Two texts that are equal once the blanks and invisible characters are taken out differ only in the GAPS between their kept characters. Compare gap by gap (each is
// short, so the table is tiny however long the text): the characters that one gap has and the other has not. null when a gap is too large to compare.
const STRIP1 = new RegExp(`[${INVIS}]`, "u");
function changedInGaps(a: string, b: string): string[] | null {
  const split = (t: string) => { const gaps: string[] = [""]; for (const c of Array.from(t)) { if (STRIP1.test(c)) gaps[gaps.length - 1] += c; else gaps.push(""); } return gaps; };
  const ga = split(a);
  const gb = split(b);
  if (ga.length !== gb.length) return null;
  const out: string[] = [];
  for (let i = 0; i < ga.length; i++) {
    if (ga[i] === gb[i]) continue;
    const ch = changedChars(Array.from(ga[i]), Array.from(gb[i]));
    if (!ch) return null;
    out.push(...ch);
  }
  return out;
}

// The statement each caption makes is checked on the right thing:
//   "adds text" / "removes text" / "changes text": about what is DRAWN struck and inserted (nothing struck / nothing inserted / both);
//   "changes spacing or line breaks only" / "changes hidden characters only": about the WHOLE part, its old text against its new text. They are equal once the blanks (or the
//   invisible characters) are taken out, and the characters that differ are all of that kind. A sentence moved to another line is NOT this: the whole texts differ in order.
export function captionOfTexts(oldAll: string, newAll: string, struck: string, inserted: string): Caption {
  if (oldAll !== newAll && strip(oldAll) === strip(newAll)) {
    const ch = changedInGaps(oldAll, newAll);
    if (ch && ch.length > 0) {
      if (ch.every(plainBlank)) return "changes spacing or line breaks only";
      if (!ch.some(plainBlank)) return "changes hidden characters only";
    }
  }
  if (struck === "") return inserted === "" ? "changes text" : "adds text";
  return inserted === "" ? "removes text" : "changes text";
}

export function captionOf(v: Pick<PartView, "mode" | "rows" | "old" | "neu">): Caption {
  if (v.mode === "raw") return captionOfTexts(v.old, v.neu, v.old, v.neu);
  let struck = "";
  let inserted = "";
  for (const r of v.rows) {
    if (r.k !== "chg") continue;
    if (r.del) struck += r.del.map((s) => s.t).join("");
    if (r.ins) inserted += r.ins.map((s) => s.t).join("");
  }
  return captionOfTexts(v.old, v.neu, struck, inserted);
}

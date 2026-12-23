// The text in the window (rw-research-text-check), pure: the person's words with each found detail replaced by its neutral word,
// where those words stand while the person edits around them, and putting one back or taking it out again. What `text` holds is
// exactly what is sent; everything on the screen is drawn from it.
export type Part = { start: number; end: number; kind: string; word: string };
export type Row = { id: string; kind: string; word: string; original: string; state: "out" | "in" | "changed"; start: number; end: number; was?: "out" | "in" };
// start and end: where the part stands; of a changed one, the stretch of text that was touched. was: what a changed part was before
export type Draft = { text: string; rows: Row[] };

/** One way to write a text: line ends as \n, nothing around it (the server's sameWords). A text sent as it was selected and the same
 *  text confirmed in the window are then one text, and one research. */
export const sameWords = (t: string): string => t.replace(/\r\n?/g, "\n").trim();

/** The first `cap` characters, never half of a two-unit one (the server's cutText). */
export const cutText = (t: string, cap: number) => {
  if (t.length <= cap) return t;
  const c = t.charCodeAt(cap - 1);
  return t.slice(0, c >= 0xd800 && c <= 0xdbff ? cap - 1 : cap);
};

/** `cut`: only this many characters of the original go; a detail that reaches past it is taken out whole. */
export function draftOf(original: string, parts: Part[], cut?: number): Draft {
  const to = cut === undefined ? original.length : cutText(original, cut).length;
  let text = "", at = 0;
  const rows: Row[] = [];
  parts.forEach((p, i) => {
    if (p.start >= to) return;
    text += original.slice(at, p.start);
    rows.push({ id: `d${i}`, kind: p.kind, word: p.word, original: original.slice(p.start, p.end), state: "out", start: text.length, end: text.length + p.word.length });
    text += p.word;
    at = p.end;
  });
  return { text: text + original.slice(at, Math.max(at, to)), rows };
}

/** The rows after old[head, to) became next[head, to + by). A row whose words were touched is "changed": it is the person's own text
 *  from then on - until its words stand again in the stretch that was touched (a wrong key taken back, undo, pasted back): then it
 *  is what it was. */
function moved(rows: Row[], old: string, next: string, head: number, to: number): Row[] {
  const by = next.length - old.length;
  const after = rows.map((r): Row => {
    const off = r.state === "changed"; // of a changed part the edges belong to it: its words can come back right there
    if (off ? r.end < head : r.end <= head) return r;
    if (off ? r.start > to : r.start >= to) return { ...r, start: r.start + by, end: r.end + by };
    return { ...r, state: "changed", was: r.was ?? (r.state as "out" | "in"), start: Math.min(r.start, head), end: Math.max(r.end, to) + by };
  });
  for (let i = 0; i < after.length; i++) {
    const { was, ...r } = after[i];
    if (r.state !== "changed" || !was) continue;
    const words = was === "out" ? r.word : r.original;
    for (let at = next.indexOf(words, r.start); at >= 0 && at + words.length <= r.end; at = next.indexOf(words, at + 1)) {
      if (after.some((x) => x.state !== "changed" && x.start < at + words.length && x.end > at)) continue; // another part stands there
      after[i] = { ...r, state: was, start: at, end: at + words.length };
      break;
    }
  }
  return after;
}

export function toggle(d: Draft, id: string): Draft {
  const r = d.rows.find((x) => x.id === id);
  if (!r || r.state === "changed") return d;
  const into = r.state === "out" ? r.original : r.word;
  const text = d.text.slice(0, r.start) + into + d.text.slice(r.end);
  const others = moved(d.rows.filter((x) => x !== r), d.text, text, r.start, r.end);
  return { text, rows: d.rows.map((x): Row => (x === r ? { ...x, state: r.state === "out" ? "in" : "out", end: r.start + into.length } : others.find((y) => y.id === x.id)!)) };
}

/** The person typed: `next` is the whole new text, `caret` where the caret stands after it (it tells which of two equal letters
 *  is the new one). */
export function typed(d: Draft, next: string, caret: number = next.length): Draft {
  const old = d.text;
  if (next === old) return d;
  const room = Math.min(old.length, next.length);
  let tail = 0;
  while (tail < Math.min(room, next.length - caret) && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  let head = 0;
  while (head < room - tail && old[head] === next[head]) head++;
  return { text: next, rows: moved(d.rows, old, next, head, old.length - tail) };
}

/** The text in pieces, for drawing: a marked piece names its row. */
export function pieces(d: Draft): { text: string; row?: Row }[] {
  const out: { text: string; row?: Row }[] = [];
  let at = 0;
  for (const r of d.rows.filter((x) => x.state !== "changed").sort((a, b) => a.start - b.start)) {
    if (r.start > at) out.push({ text: d.text.slice(at, r.start) });
    out.push({ text: d.text.slice(r.start, r.end), row: r });
    at = r.end;
  }
  if (at < d.text.length) out.push({ text: d.text.slice(at) });
  return out;
}

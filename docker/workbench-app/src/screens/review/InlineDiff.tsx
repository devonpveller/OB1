// One part of a change as prose (rwr-review-inline-diff): the sentence before, then each changed group as the old text struck through
// (<del>) and the new text inserted (<ins>), the canvas's "Inline diff" (Review.dc.html). Everything here is TEXT: the document's words
// reach the page only as React text nodes, never as HTML.
// Told apart without colour: <del> is struck through with a "-" and the spoken label "Removed:"; <ins> is underlined with a "+" and
// "Added:". The labels, the sign and the markers for invisible characters carry data-aux, so a test (or a person copying) can rebuild the
// old and the new text from the data-seg elements alone: same + del = the old text, same + ins = the new text.
import { memo } from "react";
import type { PartView, Piece, Row, Seg } from "./inline-diff";
import { isBlank, pieces } from "./inline-diff";

// `lead`: ONE plain space followed by a letter, standing between two sentences on a line, takes no room (it stays in the text), so the first letter
// lines up with the one above. Never an indentation, a tab, two spaces or a line's first space (the row says so): whitespace that means something is drawn.
function Text({ t, spaces, lead = false }: { t: string; spaces: boolean; lead?: boolean }) {
  if (lead && !spaces && /^ (?=\S)/.test(t)) return <><span className="rev-lead"> </span><Text t={t.slice(1)} spaces={spaces} /></>;
  const ps: Piece[] = pieces(t, spaces);
  return <>{ps.map((x, i) => (x.mark ? <span key={i} className={x.t === "\n" || x.t === "\r" ? "rev-vis rev-br" : "rev-vis"} data-show={x.mark.show} title={x.mark.name} data-vis={x.mark.name}>{x.t}</span> : x.t))}</>;
}

// Line breaks. Every inserted or removed character is drawn, as text or as a mark. The line breaks that END (or START) a wholly added or wholly removed block are
// small inline marks at the end (start) of its last (first) line (`rev-br`: a mark that takes no line of its own, so no empty coloured line and an ordinary part keeps
// its height). In a struck/inserted PAIR the line breaks both sides end with are matched, not a difference: they take no room and stay in the text (`rev-eol`); every
// extra one is a mark. A block of nothing but line breaks is drawn whole, as marks.
// A line break is one unit: an LF or a CRLF, as written. Two breaks are the SAME only when they are the same characters: a CRLF against an LF is a difference.
const unitsOf = (t: string): string[] => t.match(/\r?\n/g) ?? [];
const trailingBreaks = (segs: Seg[] | null, needText = true): string[] => {
  if (!segs) return [];
  const all = segs.map((s) => s.t).join("");
  const m = /(?:\r?\n)+$/.exec(all);
  return m && (!needText || /\S/.test(all.slice(0, all.length - m[0].length))) ? unitsOf(m[0]) : [];
};
const leadingBreaks = (segs: Seg[] | null): string[] => {
  if (!segs) return [];
  const all = segs.map((s) => s.t).join("");
  const m = /^(?:\r?\n)+/.exec(all);
  return m && /\S/.test(all.slice(m[0].length)) ? unitsOf(m[0]) : [];
};
// the segments without their last (or first) `n` line breaks
function cutBreaks(segs: Seg[], n: number, fromStart = false): [Seg[], string] {
  const out = segs.map((s) => ({ ...s }));
  let cut = "";
  for (let left = n; left > 0 && out.length; left--) {
    const at = fromStart ? out[0] : out[out.length - 1];
    const m = (fromStart ? /^(?:\r?\n)/ : /(?:\r?\n)$/).exec(at.t);
    if (!m) break;
    cut = fromStart ? cut + m[0] : m[0] + cut;
    at.t = fromStart ? at.t.slice(m[0].length) : at.t.slice(0, at.t.length - m[0].length);
    if (at.t === "") { if (fromStart) out.shift(); else out.pop(); }
  }
  return [out, cut];
}

// `head` line breaks at the start and `mark` at the end are drawn as marks; `hide` more at the end (matched in a pair) take no room
function Segs({ segs, emph, lead, hide = 0, mark = 0, head = 0 }: { segs: Seg[]; emph: boolean; lead: boolean; hide?: number; mark?: number; head?: number }) {
  let shown = segs;
  let tail = "";
  let front = "";
  if (hide + mark > 0) [shown, tail] = cutBreaks(shown, hide + mark);
  if (head > 0) [shown, front] = cutBreaks(shown, head, true);
  // the last `hide` line breaks of the cut tail (units: a CRLF is one) take no room; the ones before them are marks
  let hiddenLen = 0;
  for (let k = 0, at = tail.length; k < hide && at > 0; k++) { const m = /\r?\n$/.exec(tail.slice(0, at)); if (!m) break; at -= m[0].length; hiddenLen += m[0].length; }
  const brk = (t: string) => <span className={emph ? "rev-hot" : undefined} data-hot={emph ? "" : undefined}><Text t={t} spaces={true} /></span>;
  return (
    <>
      {front !== "" && brk(front)}
      {shown.map((s, i) => {
        // a plain space or line break is drawn only where it IS the difference: a changed text of nothing else
        const spaces = s.diff && isBlank(s.t);
        const inner = <Text t={s.t} spaces={spaces} lead={lead && i === 0 && front === ""} />;
        return s.diff && emph ? <span key={i} className="rev-hot" data-hot="">{inner}</span> : <span key={i}>{inner}</span>;
      })}
      {mark > 0 && brk(tail.slice(0, tail.length - hiddenLen))}
      {hide > 0 && <span className="rev-eol">{tail.slice(tail.length - hiddenLen)}</span>}
    </>
  );
}

type SideProps = { segs: Seg[]; emph: boolean; lead: boolean; hide: number; mark: number; head: number; paired: boolean };
function Del({ segs, emph, lead, hide, mark, head, paired }: SideProps) {
  return (
    <del className="rev-idel" data-seg="del" data-pair={paired ? "" : undefined} data-testid="rev-del">
      <span className="rev-sr" data-aux="">Removed: </span><span className="rev-sign" aria-hidden="true" data-aux="">{"−"}</span>
      <Segs segs={segs} emph={emph} lead={lead} hide={hide} mark={mark} head={head} />
    </del>
  );
}
function Ins({ segs, emph, lead, hide, mark, head, paired }: SideProps) {
  return (
    <ins className="rev-iins" data-seg="ins" data-pair={paired ? "" : undefined} data-testid="rev-ins">
      <span className="rev-sr" data-aux="">Added: </span><span className="rev-sign" aria-hidden="true" data-aux="">+</span>
      <Segs segs={segs} emph={emph} lead={lead} hide={hide} mark={mark} head={head} />
    </ins>
  );
}

function RowView({ r }: { r: Row }) {
  if (r.k === "same") return <span className="rev-isame" data-seg="same" data-blank={isBlank(r.t) ? "" : undefined}><Text t={r.t} spaces={false} lead={r.lead} /></span>;
  const both = !!r.del && !!r.ins;
  // a pair counts every trailing break (a side of nothing but breaks too); a lone block only after some text
  const td = trailingBreaks(r.del, !both);
  const ti = trailingBreaks(r.ins, !both);
  // matched in a pair, so not a difference and taking no room: only the breaks that are the SAME characters on both sides, counted from the end
  let h = 0;
  if (both) while (h < td.length && h < ti.length && td[td.length - 1 - h] === ti[ti.length - 1 - h]) h++;
  return (
    <>
      {r.del && <Del segs={r.del} emph={r.emph} lead={r.leadDel} hide={h} mark={td.length - h} head={both ? 0 : leadingBreaks(r.del).length} paired={both} />}
      {r.ins && <Ins segs={r.ins} emph={r.emph} lead={r.leadIns} hide={h} mark={ti.length - h} head={both ? 0 : leadingBreaks(r.ins).length} paired={both} />}
    </>
  );
}

// how many times a part has been drawn (a test counts them: a decision must not draw the other parts again)
export const drawn = { n: 0 };
function InlineDiffView({ v, n }: { v: PartView; n: number }) {
  drawn.n++;
  return (
    <div className="rev-ix" data-testid="rev-diff" data-mode={v.mode} role="group" aria-label={`The change in part ${n}`}>
      {v.before && <p className="rev-ictx" data-testid="rev-before"><span className="rev-sr" data-aux="">The sentence before: </span><Text t={v.before} spaces={false} /></p>}
      {v.mode === "raw" ? (
        <>
          <p className="rev-iraw-note" data-testid="rev-raw" role="note"><strong>Shown as raw text.</strong> {v.rawWhy}</p>
          {v.old !== "" && (
            <del className="rev-idel" data-seg="del" data-testid="rev-del">
              <span className="rev-sr" data-aux="">Removed: </span><span className="rev-sign" aria-hidden="true" data-aux="">{"−"}</span>
              <pre className="rev-ipre" role="region" tabIndex={0} aria-label={`The old text of part ${n}, whole`}><Text t={v.old} spaces={false} /></pre>
            </del>
          )}
          {v.neu !== "" && (
            <ins className="rev-iins" data-seg="ins" data-testid="rev-ins">
              <span className="rev-sr" data-aux="">Added: </span><span className="rev-sign" aria-hidden="true" data-aux="">+</span>
              <pre className="rev-ipre" role="region" tabIndex={0} aria-label={`The new text of part ${n}, whole`}><Text t={v.neu} spaces={false} /></pre>
            </ins>
          )}
        </>
      ) : v.rows.map((r, i) => <RowView key={i} r={r} />)}
    </div>
  );
}
export const InlineDiff = memo(InlineDiffView);
